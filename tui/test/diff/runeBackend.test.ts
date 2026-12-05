import { describe, expect, test } from "bun:test";
import { createStyles } from "tui";
import { createCachedHighlighter, type HighlightBackend } from "../../src/diff/index.ts";
import {
  createRuneHighlightBackend,
  createRuneHighlightBackendSync,
  loadRuneHighlightBackend,
  resolveRuneHighlightsLibPath,
} from "../../src/diff/runeBackend.ts";

function requireBackend(): HighlightBackend {
  const backend = createRuneHighlightBackend();
  if (!backend) {
    throw new Error(`rune-highlights backend did not load; library path: ${resolveRuneHighlightsLibPath() ?? "missing"}`);
  }
  return backend;
}

function lineText(lines: readonly (readonly { readonly text: string }[])[]): string[] {
  return lines.map((line) => line.map((token) => token.text).join(""));
}

function tokenColors(lines: readonly (readonly { readonly fg?: string }[])[]): Set<string> {
  const colors = new Set<string>();
  for (const line of lines) {
    for (const token of line) {
      if (token.fg) colors.add(token.fg);
    }
  }
  return colors;
}

describe("rune-highlights native backend", () => {
  test("resolves and loads the compiled shared library synchronously and asynchronously", async () => {
    const libraryPath = resolveRuneHighlightsLibPath();
    expect(libraryPath).not.toBeNull();
    expect(libraryPath).toContain("rune_highlights_ffi");

    const backend = requireBackend();
    expect(backend.name).toBe("rune-highlights");
    expect(createRuneHighlightBackendSync()).toBe(backend);
    await expect(loadRuneHighlightBackend()).resolves.toBe(backend);
  });

  const multicolorCases: Array<{ readonly lang: string; readonly code: string }> = [
    {
      lang: "typescript",
      code: "const answer: number = 42;\nexport default answer;",
    },
    {
      lang: "rust",
      code: "fn main() {\n    let msg = \"hi\";\n    println!(\"{msg}\");\n}",
    },
    {
      lang: "json",
      code: "{\n  \"name\": \"t3\",\n  \"enabled\": true\n}",
    },
    {
      lang: "bash",
      code: "#!/usr/bin/env bash\nname=\"world\"\necho \"$name\"",
    },
  ];

  for (const { lang, code } of multicolorCases) {
    test(`returns real multi-color syntax tokens for ${lang}`, () => {
      const backend = requireBackend();
      const lines = backend.tokenizeToLines(code, lang);
      expect(lines).not.toBeNull();
      if (!lines) return;

      expect(lineText(lines)).toEqual(code.split("\n"));
      const colors = tokenColors(lines);
      expect(colors.size).toBeGreaterThanOrEqual(2);
      for (const color of colors) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/);
      }
    });
  }

  test("returns null for unsupported languages and cached highlighting falls back to plain lines", () => {
    const backend = requireBackend();
    expect(backend.tokenizeToLines("plain text", "not-a-real-language")).toBeNull();

    const styles = createStyles();
    const highlighter = createCachedHighlighter({ backend });
    const lines = highlighter.highlightCodeToLines("plain text", "not-a-real-language", styles);
    expect(highlighter.backendName).toBe("rune-highlights");
    expect(lines.length).toBe(1);
    expect(lines[0]?.length).toBe(1);
    expect(lines[0]?.[0]?.text).toBe("plain text");
  });

  test("missing explicit library paths fail cleanly without a regex fallback", () => {
    expect(createRuneHighlightBackend({ libraryPath: "/definitely/missing/librune_highlights_ffi.dylib" })).toBeNull();
    expect(resolveRuneHighlightsLibPath("/definitely/missing")).toBeNull();
  });
});
