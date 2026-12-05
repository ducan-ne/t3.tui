import { describe, expect, test } from "bun:test";
import { createStyles, defaultTheme } from "tui";
import {
  createCachedHighlighter,
  createHighlightedMarkdown,
  createPlainHighlighter,
  type HighlightBackend,
} from "../../src/diff/index.ts";

describe("SyntaxHighlighter & HighlightedMarkdown", () => {
  test("createPlainHighlighter renders clean single-style code lines without regex guessing", () => {
    const styles = createStyles();
    const highlighter = createPlainHighlighter();
    const lines = highlighter.highlightCodeToLines("const x = 1;\n\nreturn x;", "typescript", styles);

    expect(lines.length).toBe(3);
    expect(lines[0]?.map((s) => s.text).join("")).toBe("const x = 1;");
    expect(lines[1]).toEqual([]);
    expect(lines[2]?.map((s) => s.text).join("")).toBe("return x;");
  });

  test("createCachedHighlighter delegates to a real HighlightBackend and caches with LRU bound", () => {
    let calls = 0;
    const backend: HighlightBackend = {
      name: "mock-rune-highlights",
      tokenizeToLines(code, lang) {
        calls += 1;
        if (lang !== "ts") return null;
        return code.split("\n").map((line) => [
          { text: line.slice(0, 5), fg: "#ff678d", bold: true },
          { text: line.slice(5), fg: "#c9d1d9" },
        ]);
      },
    };

    const styles = createStyles();
    const highlighter = createCachedHighlighter({ backend, maxCacheEntries: 2 });

    const first = highlighter.highlightCodeToLines("const a = 1;", "ts", styles);
    const second = highlighter.highlightCodeToLines("const a = 1;", "ts", styles);
    expect(first).toBe(second);
    expect(calls).toBe(1);
    expect(highlighter.cacheStats()).toEqual({ size: 1, hits: 1, misses: 1 });
    expect(first[0]?.length).toBe(2);
    expect(first[0]?.[0]?.text).toBe("const");

    // Evict oldest when exceeding maxCacheEntries=2
    highlighter.highlightCodeToLines("const b = 2;", "ts", styles);
    highlighter.highlightCodeToLines("const c = 3;", "ts", styles);
    expect(highlighter.cacheStats().size).toBe(2);

    // Unsupported language falls back cleanly to plain lines (no regex guessing)
    const unknown = highlighter.highlightCodeToLines("plain text", "unknown-lang", styles);
    expect(unknown[0]?.length).toBe(1);
    expect(unknown[0]?.[0]?.text).toBe("plain text");
  });

  test("createHighlightedMarkdown routes fenced code blocks through the configured highlighter", () => {
    const styles = createStyles();
    const backend: HighlightBackend = {
      name: "mock-native",
      tokenizeToLines(code) {
        return code.split("\n").map((line) => [{ text: line, fg: "#7aa2ff", italic: true }]);
      },
    };
    const highlighter = createCachedHighlighter({ backend });
    const md = createHighlightedMarkdown(styles, defaultTheme, highlighter);
    const lines = md.lines("# Title\n\n```ts\nconst ok = true;\n```\n\n- item", 60);

    const rendered = lines.map((line) => line.map((span) => span.text).join("")).join("\n");
    expect(rendered).toContain("Title");
    expect(rendered).toContain("const ok = true;");
    expect(rendered).toContain("item");
  });
});
