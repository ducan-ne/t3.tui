import { describe, expect, test } from "bun:test";
import { createStyles, defaultTheme, widthOf, type Line, type Styles } from "tui";
import {
  createNativeHighlightedMarkdown,
  createNativeMarkdownBackend,
  type NativeMarkdownBackend,
  type RenderedTerminalLine,
} from "../../src/diff/nativeMarkdown.ts";
import type { HighlightedMarkdown } from "../../src/diff/markdown.ts";

const BOLD = 1;
const ITALIC = 4;
const UNDERLINE = 8;
const STRIKETHROUGH = 32;

function requireBackend(): NativeMarkdownBackend {
  const backend = createNativeMarkdownBackend();
  if (!backend) throw new Error("native Markdown backend did not load");
  return backend;
}

function lineText(lines: readonly Line[]): string[] {
  return lines.map((line) => line.map((span) => span.text).join(""));
}

function renderedText(lines: readonly Line[]): string {
  return lineText(lines).join("\n");
}

function rawText(lines: readonly RenderedTerminalLine[]): string {
  return lines.map((line) => line.map((span) => span.text).join("")).join("\n");
}

function flattened(lines: readonly Line[]) {
  return lines.flatMap((line) => line);
}

function attributesOf(styles: Styles, style: number): number {
  return styles.attributes[style] ?? 0;
}

describe("native Rust Markdown backend", () => {
  test("loads t3_md_render_json from the shared rune-highlights library and caches FFI renders", () => {
    const backend = requireBackend();
    expect(backend.name).toBe("rune-markdown");
    expect(createNativeMarkdownBackend()).toBe(backend);

    const first = backend.renderToLines("hello **native** markdown", 60);
    const second = backend.renderToLines("hello **native** markdown", 60);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(backend.cacheStats()).toEqual({ size: 1, hits: 1, misses: 1 });
    expect(rawText(first ?? [])).toBe("hello native markdown");
    backend.clearCache();
    expect(backend.cacheStats()).toEqual({ size: 0, hits: 0, misses: 0 });
  });

  test("renders GFM tables, task lists, quotes, footnotes, rules, links, and autolinks", () => {
    const backend = requireBackend();
    const source = [
      "# Native Markdown",
      "",
      "Hello **bold** *italic* ~~strike~~ `code` [link](https://example.com).",
      "Autolink https://example.com/docs.",
      "",
      "- [x] done",
      "- [ ] pending",
      "  - nested item",
      "1. first",
      "2. second",
      "",
      "> quoted text",
      "",
      "| Name | Value |",
      "| :--- | ----: |",
      "| abc | 12 |",
      "",
      "---",
      "",
      "A note[^n].",
      "",
      "[^n]: footnote text",
    ].join("\n");
    const raw = backend.renderToLines(source, 72);
    expect(raw).not.toBeNull();
    const rawRendered = rawText(raw ?? []);
    expect(rawRendered).toContain("Native Markdown");
    expect(rawRendered).toContain("Hello bold italic strike code link.");
    expect(rawRendered).toContain("☑ done");
    expect(rawRendered).toContain("☐ pending");
    expect(rawRendered).toContain("nested item");
    expect(rawRendered).toContain("1. first");
    expect(rawRendered).toContain("│ quoted text");
    expect(rawRendered).toContain("┌");
    expect(rawRendered).toContain("┬");
    expect(rawRendered).toContain("├");
    expect(rawRendered).toContain("└");
    expect(rawRendered).toContain("───");
    expect(rawRendered).toContain("[^n]");
    expect(rawRendered).toContain("footnote text");
    expect(rawRendered).not.toContain("**");
    expect(rawRendered).not.toContain("~~strike~~");

    const roles = new Set((raw ?? []).flatMap((line) => line.map((span) => span.role).filter(Boolean)));
    expect(roles.has("heading")).toBe(true);
    expect(roles.has("link")).toBe(true);
    expect(roles.has("code")).toBe(true);
    expect(roles.has("success")).toBe(true);
    expect(roles.has("warning")).toBe(true);
    expect(roles.has("quote")).toBe(true);
    expect(roles.has("table_border")).toBe(true);
  });

  test("maps native roles and flags into terminal-adaptive tui styles without backgrounds", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme);
    const lines = markdown.lines("Hello **bold** *italic* ~~strike~~ `code` [link](https://example.com)", 80);
    const spans = flattened(lines);
    const bold = spans.find((span) => span.text === "bold");
    const italic = spans.find((span) => span.text === "italic");
    const strike = spans.find((span) => span.text === "strike");
    const code = spans.find((span) => span.text === "code");
    const link = spans.find((span) => span.text === "link");

    expect(bold).toBeDefined();
    expect(italic).toBeDefined();
    expect(strike).toBeDefined();
    expect(code).toBeDefined();
    expect(link).toBeDefined();
    expect(attributesOf(styles, bold!.style) & BOLD).not.toBe(0);
    expect(attributesOf(styles, italic!.style) & ITALIC).not.toBe(0);
    expect(attributesOf(styles, strike!.style) & STRIKETHROUGH).not.toBe(0);
    expect(attributesOf(styles, link!.style) & UNDERLINE).not.toBe(0);
    for (const span of [bold!, italic!, strike!, code!, link!]) {
      expect(styles.backgrounds[span.style]).toBe(-1);
    }
  });

  test("highlights fenced TypeScript and Rust code with hex token colors and plain fallback for unknown languages", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme);
    const lines = markdown.lines("```ts\nconst x: number = 1;\n```\n\n```rust\nfn main() {}\n```", 70);
    const rendered = renderedText(lines);
    expect(rendered).toContain("const x: number = 1;");
    expect(rendered).toContain("fn main() {}");

    const codeSpans = flattened(lines).filter((span) => span.text.trim().length > 0 && span.text !== "  ");
    const rgbForegrounds = new Set(
      codeSpans.map((span) => styles.foregrounds[span.style]).filter((fg) => fg !== undefined && fg >= 0x1000000),
    );
    expect(rgbForegrounds.size).toBeGreaterThanOrEqual(2);

    const plain = markdown.lines("```not-a-real-language\nplain <code>\n```", 70);
    expect(renderedText(plain)).toContain("plain <code>");
    const plainBodyLine = plain.find((line) => line.map((span) => span.text).join("").includes("plain <code>"));
    expect(new Set((plainBodyLine ?? []).map((span) => span.style)).size).toBe(1);
  });

  test("wraps narrow CJK and emoji text by terminal display width", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme);
    const source = "\u4f60\u597d\u4e16\u754c\uff0c\u8fd9\u662f\u4e2d\u6587\u6d4b\u8bd5\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67\u200d\ud83d\udc67";
    const columns = 10;
    const lines = markdown.lines(source, columns);
    expect(lines.length).toBeGreaterThan(1);
    expect(lineText(lines).join("")).toBe(source);
    for (const line of lineText(lines)) {
      expect(widthOf(line)).toBeLessThanOrEqual(columns);
    }

    const narrowTable = markdown.lines("| Name | Very long value |\n| --- | --- |\n| abc | def ghij klmn |", 18);
    for (const line of lineText(narrowTable)) {
      expect(widthOf(line)).toBeLessThanOrEqual(18);
    }
    expect(renderedText(narrowTable)).toContain("┌");
  });

  test("streaming mode stabilizes incomplete inline markup and links", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme);

    const bold = markdown.lines("hello **wor", 60, { streaming: true });
    expect(renderedText(bold)).toBe("hello wor");
    expect(renderedText(bold)).not.toContain("**");
    const boldSpan = flattened(bold).find((span) => span.text === "wor");
    expect(boldSpan).toBeDefined();
    expect(attributesOf(styles, boldSpan!.style) & BOLD).not.toBe(0);

    const code = markdown.lines("hello `cod", 60, { streaming: true });
    expect(renderedText(code)).toBe("hello cod");
    expect(renderedText(code)).not.toContain("`");

    const label = markdown.lines("see [link text", 60, { streaming: true });
    expect(renderedText(label)).toBe("see link text");
    expect(renderedText(label)).not.toContain("[");

    const destination = markdown.lines("see [link](https://ex", 60, { streaming: true });
    expect(renderedText(destination)).toBe("see link");
    expect(renderedText(destination)).not.toContain("https://ex");
    expect(renderedText(destination)).not.toContain("[");

    const ambiguous = markdown.lines("and **", 60, { streaming: true });
    expect(renderedText(ambiguous)).toBe("and");
  });

  test("streaming mode preserves partial tables and still highlights unclosed fenced code", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme);

    const headerOnly = markdown.lines("| Name | Value\n", 60, { streaming: true });
    expect(renderedText(headerOnly)).toContain("Name");
    expect(renderedText(headerOnly)).toContain("Value");
    const delimiterOpen = markdown.lines("| Name | Value |\n| --- | ---", 60, { streaming: true });
    expect(renderedText(delimiterOpen)).toContain("Name");
    expect(renderedText(delimiterOpen)).toContain("Value");

    const partialRow = markdown.lines("| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 |", 30, { streaming: true });
    const partialRendered = renderedText(partialRow);
    expect(partialRendered).toContain("│ 1");
    expect(partialRendered).toContain("3");

    const openFence = markdown.lines("```ts\nconst x: number = 1;\n", 60, { streaming: true });
    expect(renderedText(openFence)).toContain("const x: number = 1;");
    const fgColors = flattened(openFence).map((span) => styles.foregrounds[span.style]);
    expect(fgColors.some((fg) => fg !== undefined && fg >= 0x1000000)).toBe(true);
  });

  test("highlighted markdown uses bounded LRU caching and distinct streaming keys", () => {
    const styles = createStyles();
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, undefined, { maxCacheEntries: 2 });
    const first = markdown.lines("cache **me**", 40);
    const second = markdown.lines("cache **me**", 40);
    expect(second).toBe(first);
    expect(markdown.cacheStats()).toEqual({ size: 1, hits: 1, misses: 1 });

    const streaming = markdown.lines("cache **me**", 40, { streaming: true });
    expect(streaming).not.toBe(first);
    markdown.lines("other", 40);
    expect(markdown.cacheStats().size).toBe(2);
    markdown.clearCache();
    expect(markdown.cacheStats()).toEqual({ size: 0, hits: 0, misses: 0 });
  });

  test("uses an explicit fallback only when native rendering is unavailable", () => {
    expect(createNativeMarkdownBackend({ libraryPath: "/definitely/missing/librune_highlights_ffi.dylib" })).toBeNull();
    const styles = createStyles();
    const fallback: HighlightedMarkdown = {
      lines(source) {
        return [[{ text: `fallback:${source}`, style: styles.style({}) }]];
      },
    };
    const markdown = createNativeHighlightedMarkdown(styles, defaultTheme, fallback, { backend: null });
    expect(markdown.backendName).toBe("fallback");
    expect(renderedText(markdown.lines("plain", 40))).toBe("fallback:plain");
  });
});

describe("native Rust Markdown fence and <details> robustness", () => {
  const KEYWORD_FG = "#ff7b72";

  function tsFenceHighlighted(lines: readonly RenderedTerminalLine[]): boolean {
    return lines.flat().some((span) => span.text.startsWith("const") && span.fg === KEYWORD_FG);
  }

  test("multibyte UTF-8 after an unclosed <details> never splits a char boundary", () => {
    const backend = requireBackend();
    const bodies = ["こんにちは 🎉 wörld", "éééééééééé", "日本語日本語日本語", "🎉🎉🎉🎉🎉"];
    for (const body of bodies) {
      // every prefix length around the 9-byte `</details` probe lands inside a multibyte sequence
      for (const source of [
        `<details>\n<summary>S</summary>\n\n${body}\n\n\`\`\`ts\nconst é = 1;`,
        `<details>\n\n${body}`,
        `<details>\n\n${body}</details`,
        `<details><summary>${body}</summary>\n\n${body}`,
      ]) {
        for (const streaming of [true, false]) {
          const rendered = backend.renderToLines(source, 40, { streaming });
          expect(rendered).not.toBeNull();
          expect(rawText(rendered ?? [])).toContain(body.slice(0, 2));
        }
      }
    }
    const withFence = backend.renderToLines(
      "<details>\n<summary>日本語 ✓ résumé</summary>\n\nこんにちは 🎉 wörld\n\n```ts\nconst é = 1;",
      60,
      { streaming: true },
    );
    expect(rawText(withFence ?? [])).toContain("こんにちは 🎉 wörld");
    expect(tsFenceHighlighted(withFence ?? [])).toBe(true);
  });

  test("a stray multibyte char directly after `</` is not mistaken for a details close", () => {
    const backend = requireBackend();
    const rendered = backend.renderToLines("<details>\n\n</é日本語é>\n\nstill inside\n", 60, { streaming: true });
    expect(rendered).not.toBeNull();
    expect(rawText(rendered ?? [])).toContain("still inside");
  });

  test("backticks inside indented code or <pre> do not count as fences before an unclosed ts fence", () => {
    const backend = requireBackend();
    const indented = backend.renderToLines("    indented ```\n    code\n\n```ts\nconst é = 1;", 60, { streaming: true }) ?? [];
    expect(rawText(indented)).toContain("indented ```");
    expect(rawText(indented)).toContain("const é = 1;");
    expect(tsFenceHighlighted(indented)).toBe(true);

    const pre = backend.renderToLines("<pre>\n```\nraw\n</pre>\n\n```ts\nconst é = 1;", 60, { streaming: true }) ?? [];
    expect(rawText(pre)).toContain("const é = 1;");
    expect(tsFenceHighlighted(pre)).toBe(true);
  });

  test("a closed fence followed by an unclosed one keeps only the last as streaming code", () => {
    const backend = requireBackend();
    const rendered = backend.renderToLines("```\nplain closed\n```\n\n```ts\nconst é = 1;", 60, { streaming: true }) ?? [];
    expect(rawText(rendered)).toContain("plain closed");
    expect(tsFenceHighlighted(rendered)).toBe(true);
  });
});
