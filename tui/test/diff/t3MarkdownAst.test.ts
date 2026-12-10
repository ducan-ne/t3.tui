import { describe, expect, test } from "bun:test";
import { dlopen, toArrayBuffer } from "bun:ffi";
import { spawnSync } from "node:child_process";
import { resolveRuneHighlightsLibPath } from "../../src/diff/runeBackend.ts";
import {
  parseT3MarkdownAstDocument,
  parseT3MarkdownAstJson,
  resolveT3InlineCodeLinkTarget,
  resolveT3MarkdownLinkTarget,
  type T3MarkdownAstDocument,
  type T3MarkdownBlock,
  type T3MarkdownSpan,
} from "../../src/diff/t3MarkdownLinks.ts";

const resolvedLibraryPath = resolveRuneHighlightsLibPath();
if (resolvedLibraryPath === null) throw new Error("rune-highlights native library not found; run `bun run build:highlights`");
const libraryPath: string = resolvedLibraryPath;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const library = dlopen(libraryPath, {
  t3_tty_winsize: { args: ["i32", "ptr", "ptr"], returns: "i32" },
  t3_md_render_ast_json: { args: ["ptr", "usize", "u32", "u8", "ptr"], returns: "ptr" },
  t3_hl_free: { args: ["ptr", "usize"], returns: "void" },
});

function readUsizeOut(out: Uint8Array): number {
  return Number(new DataView(out.buffer, out.byteOffset, out.byteLength).getBigUint64(0, true));
}

function renderAst(source: string, options: { readonly streaming?: boolean } = {}): T3MarkdownAstDocument {
  const sourceBytes = encoder.encode(source);
  const outLength = new Uint8Array(8);
  const pointer = library.symbols.t3_md_render_ast_json(
    sourceBytes,
    sourceBytes.byteLength,
    80,
    options.streaming === true ? 1 : 0,
    outLength,
  );
  if (pointer === null || pointer === 0) {
    throw new Error("t3_md_render_ast_json returned a null pointer");
  }
  const length = readUsizeOut(outLength);
  if (length <= 0) throw new Error("t3_md_render_ast_json returned an empty buffer");

  let json: string;
  try {
    json = decoder.decode(new Uint8Array(toArrayBuffer(pointer, 0, length)));
  } finally {
    library.symbols.t3_hl_free(pointer, length);
  }
  const document = parseT3MarkdownAstJson(json);
  if (document === null) throw new Error(`invalid markdown AST JSON: ${json}`);
  return document;
}

function blocksOfKind<Kind extends T3MarkdownBlock["kind"]>(
  document: T3MarkdownAstDocument,
  kind: Kind,
): Extract<T3MarkdownBlock, { readonly kind: Kind }>[] {
  return document.blocks.filter((block): block is Extract<T3MarkdownBlock, { readonly kind: Kind }> => block.kind === kind);
}

function spanText(spans: readonly T3MarkdownSpan[]): string {
  return spans.map((span) => span.text).join("");
}

function flattenBlockText(blocks: readonly T3MarkdownBlock[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case "heading":
      case "paragraph":
        parts.push(spanText(block.spans));
        break;
      case "blockquote":
      case "footnote":
        parts.push(flattenBlockText(block.blocks));
        break;
      case "list":
        for (const item of block.items) parts.push(flattenBlockText(item.blocks));
        break;
      case "code_block":
        parts.push(block.rawCode);
        break;
      case "table":
        parts.push(block.header.map(spanText).join("|"));
        for (const row of block.rows) parts.push(row.map(spanText).join("|"));
        break;
      case "rule":
        break;
    }
  }
  return parts.join("\n");
}

function readRealPtyWinsize(): { readonly result: number; readonly columns: number; readonly rows: number } {
  const python = String.raw`
import fcntl
import json
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time

library_path = sys.argv[1]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 33, 111, 0, 0))
code = (
    'import { dlopen } from "bun:ffi";'
    + 'const lib=dlopen(' + json.dumps(library_path) + ',{t3_tty_winsize:{args:["i32","ptr","ptr"],returns:"i32"}});'
    + 'const c=new Uint16Array(1),r=new Uint16Array(1);'
    + 'const result=lib.symbols.t3_tty_winsize(1,c,r);'
    + 'console.log(JSON.stringify({result,cols:c[0],rows:r[0]}));'
)
process = subprocess.Popen(
    ["bun", "-e", code],
    stdin=subprocess.DEVNULL,
    stdout=slave,
    stderr=subprocess.PIPE,
    close_fds=True,
)
output = b""
deadline = time.time() + 8
while time.time() < deadline:
    ready, _, _ = select.select([master], [], [], 0.2)
    if ready:
        try:
            output += os.read(master, 4096)
        except OSError:
            break
    if process.poll() is not None and not ready:
        break
returncode = process.wait(timeout=2)
stderr = process.stderr.read().decode("utf-8", "replace")
os.close(slave)
os.close(master)
if returncode != 0:
    raise SystemExit(f"bun pty helper exited {returncode}: {stderr}")
sys.stdout.write(output.decode("utf-8", "replace"))
`;
  const completed = spawnSync("python3", ["-c", python, libraryPath], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (completed.status !== 0) {
    throw new Error(`pty winsize helper failed: ${completed.stderr || completed.error?.message || "unknown error"}`);
  }
  const line = completed.stdout.trim().split(/\r?\n/).at(-1);
  if (!line) throw new Error("pty winsize helper produced no output");
  const parsed: unknown = JSON.parse(line);
  if (typeof parsed !== "object" || parsed === null) throw new Error("pty winsize helper returned non-object JSON");
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.result !== "number" ||
    typeof record.cols !== "number" ||
    typeof record.rows !== "number"
  ) {
    throw new Error(`pty winsize helper returned malformed JSON: ${line}`);
  }
  return { result: record.result, columns: record.cols, rows: record.rows };
}

describe("t3_tty_winsize POSIX FFI", () => {
  test("returns 0 for invalid fd -1 without crashing", () => {
    const columns = new Uint16Array(1);
    const rows = new Uint16Array(1);
    expect(library.symbols.t3_tty_winsize(-1, columns, rows)).toBe(0);
    expect(columns[0]).toBe(0);
    expect(rows[0]).toBe(0);
  });

  test("reads columns and rows from a real pseudo-terminal fd", () => {
    expect(readRealPtyWinsize()).toEqual({ result: 1, columns: 111, rows: 33 });
  });
});

describe("t3_md_render_ast_json", () => {
  test("emits heading levels, inline styles, and preserves explicit and bare link hrefs", () => {
    const document = renderAst([
      "# Heading one",
      "",
      "###### Heading six",
      "",
      "Hello **bold** *italic* ~~strike~~ `code` [file](file:///tmp/a.ts:4:9) [thread](t3-thread://v2/env/thread) https://example.com/docs.",
    ].join("\n"));

    expect(document.blocks[0]).toMatchObject({ kind: "heading", level: 1 });
    expect(document.blocks[1]).toMatchObject({ kind: "heading", level: 6 });
    const paragraph = blocksOfKind(document, "paragraph")[0];
    expect(paragraph).toBeDefined();
    if (!paragraph) return;
    expect(spanText(paragraph.spans)).toBe(
      "Hello bold italic strike code file thread https://example.com/docs.",
    );
    expect(paragraph.spans.some((span) => span.text === "bold" && span.bold === true)).toBe(true);
    expect(paragraph.spans.some((span) => span.text === "italic" && span.italic === true)).toBe(true);
    expect(paragraph.spans.some((span) => span.text === "strike" && span.strike === true)).toBe(true);
    expect(paragraph.spans.some((span) => span.text === "code" && span.code === true)).toBe(true);
    expect(paragraph.spans.some((span) => span.text === "file" && span.href === "file:///tmp/a.ts:4:9")).toBe(true);
    expect(
      paragraph.spans.some((span) => span.text === "thread" && span.href === "t3-thread://v2/env/thread"),
    ).toBe(true);
    expect(
      paragraph.spans.some(
        (span) => span.text === "https://example.com/docs" && span.href === "https://example.com/docs",
      ),
    ).toBe(true);
  });

  test("parses every GitHub blockquote alert kind", () => {
    const source = [
      "> [!NOTE]",
      "> note body",
      "",
      "> [!TIP]",
      "> tip body",
      "",
      "> [!IMPORTANT]",
      "> important body",
      "",
      "> [!WARNING]",
      "> warning body",
      "",
      "> [!CAUTION]",
      "> caution body",
    ].join("\n");
    const document = renderAst(source);
    const quotes = blocksOfKind(document, "blockquote");
    expect(quotes.map((quote) => quote.alert)).toEqual(["note", "tip", "important", "warning", "caution"]);
    expect(flattenBlockText(quotes[0]?.blocks ?? [])).toBe("note body");
    expect(flattenBlockText(quotes[4]?.blocks ?? [])).toBe("caution body");
  });

  test("emits table alignments and rich header/cell spans", () => {
    const document = renderAst([
      "| Name | Center | Right | None |",
      "| :--- | :----: | ----: | --- |",
      "| **a** | `b` | [c](https://example.com) | d |",
    ].join("\n"));
    const table = blocksOfKind(document, "table")[0];
    expect(table).toBeDefined();
    if (!table) return;
    expect(table.alignments).toEqual(["left", "center", "right", "none"]);
    expect(table.header.map(spanText)).toEqual(["Name", "Center", "Right", "None"]);
    expect(table.rows).toHaveLength(1);
    const row = table.rows[0];
    expect(row?.map(spanText)).toEqual(["a", "b", "c", "d"]);
    expect(row?.[0]?.[0]?.bold).toBe(true);
    expect(row?.[1]?.[0]?.code).toBe(true);
    expect(row?.[2]?.[0]?.href).toBe("https://example.com");
  });

  test("emits ordered starts, task states, and nested list blocks", () => {
    const document = renderAst([
      "3. third",
      "4. fourth",
      "",
      "- [x] done",
      "- [ ] pending",
      "  - nested **bold**",
    ].join("\n"));
    const lists = blocksOfKind(document, "list");
    expect(lists).toHaveLength(2);

    const ordered = lists[0];
    expect(ordered?.ordered).toBe(true);
    expect(ordered?.start).toBe(3);
    expect(ordered?.items).toHaveLength(2);
    expect(ordered?.items[0]?.checked).toBeUndefined();

    const unordered = lists[1];
    expect(unordered?.ordered).toBe(false);
    expect(unordered?.items[0]?.checked).toBe(true);
    expect(unordered?.items[1]?.checked).toBe(false);
    expect(unordered?.items[1]?.blocks.some((block) => block.kind === "list")).toBe(true);
    expect(flattenBlockText(unordered?.items[1]?.blocks ?? [])).toContain("nested bold");

    const loose = renderAst("- [x] done\n\n  continuation\n- [ ] next");
    const looseList = blocksOfKind(loose, "list")[0];
    expect(looseList?.items[0]?.checked).toBe(true);
    expect(looseList?.items[1]?.checked).toBe(false);
    expect(flattenBlockText(looseList?.items[0]?.blocks ?? [])).toContain("continuation");
  });

  test("emits footnote references and footnote definition blocks", () => {
    const document = renderAst("A Vietnamese note[^n1] here.\n\n[^n1]: Chú thích **đậm**");
    const paragraph = blocksOfKind(document, "paragraph")[0];
    expect(paragraph?.spans.some((span) => span.text === "[^n1]" && span.footnoteRef === "n1")).toBe(true);
    const footnote = blocksOfKind(document, "footnote")[0];
    expect(footnote?.label).toBe("n1");
    expect(flattenBlockText(footnote?.blocks ?? [])).toBe("Chú thích đậm");
  });

  test("masks YAML frontmatter before block parsing", () => {
    for (const closing of ["---", "..."]) {
      const document = renderAst(`---\ntitle: masked\ntags: [x, y]\n${closing}\n\n# Visible`);
      expect(document.blocks).toHaveLength(1);
      expect(document.blocks[0]).toMatchObject({ kind: "heading", level: 1 });
      expect(flattenBlockText(document.blocks)).toBe("Visible");
    }
    const bom = renderAst("\uFEFF---\ntitle: masked\n---\n\n# Visible");
    expect(bom.blocks).toHaveLength(1);
    expect(flattenBlockText(bom.blocks)).toBe("Visible");
  });

  test("emits rawCode and multiline syntax-highlighted token lines", () => {
    const code = "const answer: number = 42;\nexport default answer;";
    const document = renderAst(`\`\`\`ts\n${code}\n\`\`\``);
    const block = blocksOfKind(document, "code_block")[0];
    expect(block).toBeDefined();
    if (!block) return;
    expect(block.lang).toBe("ts");
    expect(block.rawCode).toBe(code);
    expect(block.highlightedLines.map((line) => line.map((token) => token.text).join(""))).toEqual(code.split("\n"));
    const colors = new Set(
      block.highlightedLines.flatMap((line) => line.map((token) => token.fg).filter((fg) => fg !== undefined)),
    );
    expect(colors.size).toBeGreaterThanOrEqual(2);
    for (const color of colors) expect(color).toMatch(/^#[0-9a-f]{6}$/);
  });

  test("falls back to plain highlightedLines for unknown code languages", () => {
    const document = renderAst("```not-a-real-language\nplain <code>\n```");
    const block = blocksOfKind(document, "code_block")[0];
    expect(block?.lang).toBe("not-a-real-language");
    expect(block?.rawCode).toBe("plain <code>");
    expect(block?.highlightedLines).toEqual([[{ text: "plain <code>" }]]);
  });

  test("streaming mode stabilizes unclosed inline markup and unclosed fences", () => {
    const inline = renderAst("hello **wor", { streaming: true });
    const paragraph = blocksOfKind(inline, "paragraph")[0];
    expect(spanText(paragraph?.spans ?? [])).toBe("hello wor");
    expect(paragraph?.spans.some((span) => span.text === "wor" && span.bold === true)).toBe(true);

    const fence = renderAst("```ts\nconst x: number = 1;\n", { streaming: true });
    const code = blocksOfKind(fence, "code_block")[0];
    expect(code?.rawCode).toBe("const x: number = 1;");
    expect(code?.highlightedLines.flat().some((token) => token.fg !== undefined)).toBe(true);
  });

  test("preserves Vietnamese, CJK, emoji, images, and image titles", () => {
    const document = renderAst(
      "Xin chào 世界 👨‍👩‍👧‍👦 — đây là kiểm tra ![alt *text*](images/a.png \"image title\")",
    );
    const paragraph = blocksOfKind(document, "paragraph")[0];
    expect(spanText(paragraph?.spans ?? [])).toContain("Xin chào 世界 👨‍👩‍👧‍👦");
    const image = paragraph?.spans.find((span) => span.imageSrc === "images/a.png");
    expect(image).toMatchObject({
      text: "alt text",
      imageSrc: "images/a.png",
      imageAlt: "alt text",
      title: "image title",
    });
  });

  test("validates malformed AST JSON at the TypeScript boundary", () => {
    expect(parseT3MarkdownAstJson("not json")).toBeNull();
    expect(parseT3MarkdownAstDocument({ blocks: [{ kind: "paragraph", spans: [{ text: 1 }] }] })).toBeNull();
    expect(parseT3MarkdownAstDocument({ blocks: [{ kind: "unknown" }] })).toBeNull();
    expect(parseT3MarkdownAstDocument({ blocks: [] })).toEqual({ blocks: [] });
  });
});

describe("T3 markdown link resolvers", () => {
  const cwd = "/workspace/repo";

  test("resolves external URLs with their host", () => {
    expect(resolveT3MarkdownLinkTarget("https://example.com/docs?q=1")).toEqual({
      kind: "external-url",
      url: "https://example.com/docs?q=1",
      host: "example.com",
    });
  });

  test("resolves markdown workspace paths with line and column positions", () => {
    expect(resolveT3MarkdownLinkTarget({ href: "src/main.ts:42:7", workspaceCwd: cwd })).toEqual({
      kind: "workspace-file",
      path: "/workspace/repo/src/main.ts",
      line: 42,
      column: 7,
      label: "main.ts · L42:C7",
    });
    expect(resolveT3MarkdownLinkTarget({ href: "./docs/guide.md:12", cwd })).toEqual({
      kind: "workspace-file",
      path: "/workspace/repo/docs/guide.md",
      line: 12,
      label: "guide.md · L12",
    });
  });

  test("resolves file:// and sandbox file URIs", () => {
    expect(resolveT3MarkdownLinkTarget({ href: "file:///workspace/repo/src/main.ts#L12C3", workspaceCwd: cwd })).toEqual({
      kind: "workspace-file",
      path: "/workspace/repo/src/main.ts",
      line: 12,
      column: 3,
      label: "main.ts · L12:C3",
    });
    expect(resolveT3MarkdownLinkTarget({ href: "sandbox:/tmp/a.ts:3", workspaceCwd: cwd })).toEqual({
      kind: "workspace-file",
      path: "/tmp/a.ts",
      line: 3,
      label: "a.ts · L3",
    });
  });

  test("resolves t3-thread v1 and v2 links", () => {
    const v1 = resolveT3MarkdownLinkTarget("t3-thread://v1/thread-id");
    expect(v1.kind).toBe("thread");
    if (v1.kind === "thread") {
      expect(v1.href).toBe("t3-thread://v1/thread-id");
      expect(v1.threadId).toBe("thread-id");
      expect(v1.environmentId).toBeUndefined();
    }

    const v2 = resolveT3MarkdownLinkTarget("t3-thread://v2/environment-id/thread-id");
    expect(v2.kind).toBe("thread");
    if (v2.kind === "thread") {
      expect(v2.href).toBe("t3-thread://v2/environment-id/thread-id");
      expect(v2.environmentId).toBe("environment-id");
      expect(v2.threadId).toBe("thread-id");
    }
  });

  test("resolves assistant citations with citation payload and label", () => {
    const href = "t3-citation://v1/env/thread/message?text=hello&start=0&end=5&prefix=&suffix=";
    const target = resolveT3MarkdownLinkTarget({ href, label: "quoted label" });
    expect(target.kind).toBe("citation");
    if (target.kind !== "citation") return;
    expect(target.href).toBe(href);
    expect(target.label).toBe("quoted label");
    expect(target.citation).toMatchObject({
      environmentId: "env",
      threadId: "thread",
      messageId: "message",
      text: "hello",
      start: 0,
      end: 5,
    });
  });

  test("resolves composer context links", () => {
    const target = resolveT3MarkdownLinkTarget("t3-context://v1/file/context_id");
    expect(target.kind).toBe("composer-context");
    if (target.kind !== "composer-context") return;
    expect(target.href).toBe("t3-context://v1/file/context_id");
    expect(target.contextKind).toBe("file");
    expect(target.contextId).toBe("context_id");
    expect(target.label).toBe("context_id");
  });

  test("resolves inline code workspace paths and rejects commands, hosts, and URLs", () => {
    expect(resolveT3InlineCodeLinkTarget("src/main.ts:42:7", cwd)).toEqual({
      kind: "workspace-file",
      path: "/workspace/repo/src/main.ts",
      line: 42,
      column: 7,
      label: "main.ts · L42:C7",
    });
    expect(resolveT3InlineCodeLinkTarget("/tmp/a b/file name.md:2", cwd)).toEqual({
      kind: "workspace-file",
      path: "/tmp/a b/file name.md",
      line: 2,
      label: "file name.md · L2",
    });
    expect(resolveT3InlineCodeLinkTarget("https://example.com/x.ts", cwd)).toEqual({ kind: "none" });
    expect(resolveT3InlineCodeLinkTarget("example.com", cwd)).toEqual({ kind: "none" });
    expect(resolveT3InlineCodeLinkTarget("/usr/bin/python3 -m venv .venv", cwd)).toEqual({ kind: "none" });
  });

  test("returns none for non-web schemes and unresolved paths", () => {
    expect(resolveT3MarkdownLinkTarget("mailto:test@example.com")).toEqual({ kind: "none" });
    expect(resolveT3MarkdownLinkTarget({ href: "src/main.ts:42" })).toEqual({ kind: "none" });
    expect(resolveT3MarkdownLinkTarget("")).toEqual({ kind: "none" });
  });
});
