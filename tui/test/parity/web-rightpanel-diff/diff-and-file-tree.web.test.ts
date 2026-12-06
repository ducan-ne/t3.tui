/**
 * @ported-from t3/apps/web/src/lib/diffRendering.test.ts — partial (gaps: ignore-whitespace patch filtering, review-line positions, virtual render keys, and hydration offsets are not implemented by the TUI)
 * @ported-from t3/apps/web/src/lib/diffFileContents.test.ts — partial (gaps: server-side file content retrieval and review-patch hydration are not implemented by the TUI)
 * @ported-from t3/apps/web/src/lib/diffCollapse.test.ts — partial (gap: persistent per-file fold/collapse state is not implemented by the TUI)
 * @ported-from t3/apps/web/src/components/diffs/diffFileTree.logic.test.ts — partial (gaps: nested tree aggregation, directory add/remove updates, and symlink type-change folding are not implemented by the TUI)
 * @ported-from t3/apps/web/src/components/diffs/DiffFileTree.browser.test.tsx — partial (gap: browser tree expansion and virtualized row interaction)
 * @ported-from t3/apps/web/src/components/files/filePath.test.ts — partial (gaps: host-path breadcrumbs, Windows/UNC/home paths, and retained breadcrumb trail logic are not implemented by the TUI)
 * @ported-from t3/apps/web/src/components/files/fullFileText.test.ts — partial (adapted to local workspace reads; browser streaming download and line-count protocol are not implemented)
 * @ported-from t3/apps/web/src/components/files/fileLineReveal.test.ts — partial (adapted to terminal row-centered reveal rather than browser pixel geometry)
 * @ported-from t3/apps/web/src/components/files/projectFilesQueryState.test.ts — partial (gap: optimistic dirty editor state and save coordination are not implemented by the TUI)
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import {
  createDiffFromContents,
  createPlainHighlighter,
  DiffView,
  parsePatch,
  patchFingerprint,
  type DiffLayoutMode,
  type ParsedDiffFile,
} from "../../../src/diff/index.ts";
import {
  diffFileBadge,
  orderRightPanelDiffFiles,
  renderRightPanel,
} from "../../../src/diff/rightPanel.ts";
import {
  createFileViewerState,
  drawFileViewer,
  handleFileViewerKey,
  highlightedFileLines,
  languageForPath,
  readWorkspaceFile,
} from "../../../src/diff/fileViewer.ts";
import { createParityHarness, screenText } from "../harness.ts";

function renderDiff(file: ParsedDiffFile, options: { readonly columns?: number; readonly rows?: number; readonly layout?: DiffLayoutMode } = {}) {
  return createTestApp({
    columns: options.columns ?? 110,
    rows: options.rows ?? 12,
    mouse: true,
    view: (frame) => {
      DiffView.Root(frame, {
        files: [file],
        defaultLayout: options.layout ?? "unified",
        highlighter: createPlainHighlighter(),
      }, (root) => DiffView.Viewport(root, frame.rect));
    },
  });
}

function patchFor(before: string, after: string): string {
  return [
    "diff --git a/example.ts b/example.ts",
    "--- a/example.ts",
    "+++ b/example.ts",
    "@@ -1 +1 @@",
    `-${before}`,
    `+${after}`,
    "",
  ].join("\n");
}

describe("web diff rendering parity", () => {
  test("parses whitespace exactly, preserves trailing whitespace in content, and fingerprints it distinctly", () => {
    const whitespaceOnly = parsePatch(patchFor("  const x = 1;\t", "\tconst x=1;"));
    const file = whitespaceOnly[0];
    expect(file?.additions).toBe(1);
    expect(file?.deletions).toBe(1);
    expect(file?.hunks[0]?.lines.find((line) => line.kind === "deletion")?.text).toBe("  const x = 1;\t");
    expect(file?.hunks[0]?.lines.find((line) => line.kind === "addition")?.text).toBe("\tconst x=1;");

    const plain = patchFor("a", "b");
    const tabbed = patchFor("a", "b\t");
    expect(patchFingerprint(tabbed)).not.toBe(patchFingerprint(plain));
    expect(parsePatch(tabbed)[0]?.hunks[0]?.lines.find((line) => line.kind === "addition")?.text).toBe("b\t");
  });

  test("keeps repository paths, rename direction, stats, and excerpt cut markers in parsed patches", () => {
    const renamePatch = [
      "diff --git a/before.ts b/after.ts",
      "similarity index 50%",
      "rename from before.ts",
      "rename to after.ts",
      "--- a/before.ts",
      "+++ b/after.ts",
      "@@ -1 +1 @@",
      "-before",
      "+after",
    ].join("\n");
    const renamed = parsePatch(renamePatch)[0];
    expect(renamed).toMatchObject({ path: "after.ts", oldPath: "before.ts", changeType: "rename-changed", additions: 1, deletions: 1 });

    const excerpt = parsePatch(patchFor("const short = 1", "const long = 1 …[1,000 more characters]"))[0];
    const addition = excerpt?.hunks[0]?.lines.find((line) => line.kind === "addition");
    expect(addition?.cutNoteStart).toBe(15);
  });

  test("renders unified rows vertically and split rows side-by-side with narrow-terminal fallback", () => {
    const file = createDiffFromContents("const answer = 41\n", "const answer = 42\n", "src/answer.ts");
    const unified = renderDiff(file, { columns: 120, layout: "unified" });
    const unifiedOld = unified.find("const answer = 41");
    const unifiedNew = unified.find("const answer = 42");
    expect(unifiedOld).not.toBeNull();
    expect(unifiedNew).not.toBeNull();
    expect(unifiedOld!.y).not.toBe(unifiedNew!.y);

    const split = renderDiff(file, { columns: 120, rows: 10, layout: "split" });
    const splitOld = split.find("const answer = 41");
    const splitNew = split.find("const answer = 42");
    expect(splitOld).not.toBeNull();
    expect(splitNew).not.toBeNull();
    expect(splitOld!.y).toBe(splitNew!.y);
    expect(splitNew!.x).toBeGreaterThan(splitOld!.x + 35);

    split.resize(88, 10);
    expect(split.screen()[0]).toContain("unified");
    expect(split.find("const answer = 41")!.y).not.toBe(split.find("const answer = 42")!.y);
  });
});

describe("web diff file-tree and git-status parity", () => {
  test("orders changed files canonically for review independently of input order", () => {
    const patch = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
    const files = [
      { path: "src/zeta.ts", additions: 1, deletions: 1, patch: patch("src/zeta.ts") },
      { path: "src/lib/file10.ts", additions: 1, deletions: 1, patch: patch("src/lib/file10.ts") },
      { path: "src/lib/file2.ts", additions: 1, deletions: 1, patch: patch("src/lib/file2.ts") },
      { path: "README.md", additions: 1, deletions: 1, patch: patch("README.md") },
    ];
    expect(orderRightPanelDiffFiles(files).map((file) => file.path)).toEqual([
      "README.md",
      "src/lib/file10.ts",
      "src/lib/file2.ts",
      "src/zeta.ts",
    ]);
  });

  test("projects added, deleted, modified, and renamed patch states to compact git-status badges", () => {
    expect(diffFileBadge({ path: "new.ts", patch: "diff --git a/new.ts b/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/new.ts\n" })).toBe("A");
    expect(diffFileBadge({ path: "old.ts", patch: "diff --git a/old.ts b/old.ts\ndeleted file mode 100644\n--- a/old.ts\n+++ /dev/null\n" })).toBe("D");
    expect(diffFileBadge({ path: "after.ts", oldPath: "before.ts", patch: "rename from before.ts\nrename to after.ts\n" })).toBe("R");
    expect(diffFileBadge({ path: "mod.ts", patch: "diff --git a/mod.ts b/mod.ts\n--- a/mod.ts\n+++ b/mod.ts\n" })).toBe("M");
  });

  test("file tab navigation filters nested paths and exposes a workspace breadcrumb for the focused file", () => {
    const harness = createParityHarness({
      workspaceFiles: ["README.md", "src/lib/file10.ts", "src/lib/file2.ts", "src/app.ts"],
    });
    const app = createTestApp({
      columns: 96,
      rows: 24,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        defaultActiveTab: "files",
      }),
    });
    expect(screenText(app)).toContain("Changed (2)");
    expect(screenText(app)).toContain("Workspace (4)");

    app.press("/");
    app.type("file");
    let screen = screenText(app);
    expect(screen).toContain("/file");
    expect(screen).toContain("src/lib/file2.ts");
    expect(screen).toContain("src/lib/file10.ts");
    expect(screen).not.toContain("src/app.ts");
    app.press("escape");

    for (let index = 0; index < 4; index += 1) app.press("down");
    screen = screenText(app);
    expect(screen).toContain("workspace / src / lib");
  });
});

describe("web workspace file preview parity", () => {
  test("normalizes language, reads nested workspace files, bounds large reads, and blocks traversal", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-tui-file-preview-"));
    try {
      mkdirSync(join(root, "src/lib"), { recursive: true });
      writeFileSync(join(root, "src/lib/sample.ts"), "one\r\ntwo\r\nthree\n");
      writeFileSync(join(root, "large.txt"), "x".repeat(513 * 1024));
      mkdirSync(join(root, "outside"), { recursive: true });

      expect(languageForPath("src/lib/sample.ts")).toBe("typescript");
      const nested = readWorkspaceFile(root, "src/lib/sample.ts");
      expect(nested).toMatchObject({ path: "src/lib/sample.ts", language: "typescript" });
      expect(nested?.truncated).toBeUndefined();
      expect(nested?.text).toBe("one\r\ntwo\r\nthree\n");
      expect(readWorkspaceFile(root, "large.txt")?.truncated).toBe(true);
      expect(readWorkspaceFile(root, "large.txt")?.text.length).toBe(512 * 1024);
      expect(readWorkspaceFile(root, "../outside-secret")).toBeNull();
      expect(readWorkspaceFile(root, "src/lib/../lib/sample.ts")).not.toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("centers reveal requests, clamps out-of-range lines, and copies line or file content", () => {
    const source = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    const state = createFileViewerState();
    const app = createTestApp({
      columns: 70,
      rows: 12,
      view: (frame) => drawFileViewer(frame, frame.rect, {
        content: { path: "src/long.ts", text: source },
        styles: { background: 0, text: 0, muted: 0, subtle: 0, accent: 0, selected: 0 },
        state,
        revealLine: 30,
        revealRequestId: 1,
      }),
    });
    expect(state.cursorLine).toBe(30);
    expect(screenText(app)).toContain("line 30");
    const first = screenText(app).indexOf("line 1");
    const thirty = screenText(app).indexOf("line 30");
    expect(thirty).toBeGreaterThan(-1);
    expect(first).toBe(-1);

    const press = (name: "home" | "end" | "down") => handleFileViewerKey({
      name,
      text: "",
      base: name,
      event: "press",
      ctrl: false,
      alt: false,
      shift: false,
      alone: true,
    }, app.frame, { path: "src/long.ts", text: source }, state);
    expect(press("end")).toBe(true);
    expect(state.cursorLine).toBe(40);
    expect(press("down")).toBe(true);
    expect(state.cursorLine).toBe(40);
    expect(press("home")).toBe(true);
    expect(state.cursorLine).toBe(1);
    expect(handleFileViewerKey({
      name: "char",
      text: "y",
      base: "char",
      event: "press",
      ctrl: false,
      alt: false,
      shift: false,
      alone: true,
    }, app.frame, { path: "src/long.ts", text: source }, state)).toBe(true);
    expect(app.copied().at(-1)).toBe("line 1");
    expect(handleFileViewerKey({
      name: "char",
      text: "c",
      base: "char",
      event: "press",
      ctrl: false,
      alt: false,
      shift: false,
      alone: true,
    }, app.frame, { path: "src/long.ts", text: source }, state)).toBe(true);
    expect(app.copied().at(-1)).toBe(source);
  });

  test("highlight cache invalidates when file text changes", () => {
    const state = createFileViewerState();
    const app = createTestApp({
      columns: 40,
      rows: 6,
      view: () => {},
    });
    const frame = app.frame;
    const before = highlightedFileLines(frame, { path: "a.ts", text: "before" }, undefined, state);
    const same = highlightedFileLines(frame, { path: "a.ts", text: "before" }, undefined, state);
    const after = highlightedFileLines(frame, { path: "a.ts", text: "after" }, undefined, state);
    expect(same).toBe(before);
    expect(after).not.toBe(before);
    expect(after[0]?.map((span) => span.text).join("")).toBe("after");
  });
});
