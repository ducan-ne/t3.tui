import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import {
  createDiffFromContents,
  createPlainHighlighter,
  DiffView,
  parsePatch,
  resolveAdaptiveDiffPalette,
  type AdaptiveDiffColorModeInput,
  type DiffColorScheme,
  type DiffLayoutMode,
  type DiffViewInputFile,
  type ParsedDiffFile,
} from "../../src/diff/index.ts";

const SIMPLE_PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@ function alpha
 context one
-old value alpha
+new value alpha
 context two
 context three
`;

function simpleFile(): ParsedDiffFile {
  const file = parsePatch(SIMPLE_PATCH)[0];
  if (!file) throw new Error("missing fixture diff");
  return file;
}

function manyHunksFile(): ParsedDiffFile {
  const oldLines: string[] = [];
  for (let index = 1; index <= 40; index += 1) oldLines.push(`line ${index}`);
  const newLines = [...oldLines];
  newLines[4] = "line five new";
  newLines[29] = "line thirty new";
  return createDiffFromContents(`${oldLines.join("\n")}\n`, `${newLines.join("\n")}\n`, "src/many.ts");
}

function renderDiff(
  files: readonly DiffViewInputFile[],
  options: {
    columns?: number;
    rows?: number;
    layout?: DiffLayoutMode;
    colorMode?: AdaptiveDiffColorModeInput;
    colorScheme?: DiffColorScheme;
  } = {},
) {
  return createTestApp({
    columns: options.columns ?? 100,
    rows: options.rows ?? 12,
    mouse: true,
    view: (frame) => {
      DiffView.Root(
        frame,
        {
          files,
          defaultLayout: options.layout ?? "unified",
          colorMode: options.colorMode ?? "dark",
          colorScheme: options.colorScheme ?? "red-green",
          highlighter: createPlainHighlighter(),
        },
        (root) => DiffView.Viewport(root, frame.rect),
      );
    },
  });
}

describe("DiffView", () => {
  test("renders a unified diff with gutters, hunk headers, tinted rows, and intraline emphasis", () => {
    const dark = resolveAdaptiveDiffPalette("dark");
    const app = renderDiff([simpleFile()], { colorMode: "dark" });
    const screen = app.screen().join("\n");
    expect(screen).toContain("src/a.ts");
    expect(screen).toContain("+1 -1");
    expect(screen).toContain("@@ -1,4 +1,4 @@ function alpha");
    expect(screen).toContain("context one");
    expect(screen).toContain("old value alpha");
    expect(screen).toContain("new value alpha");

    const oldPos = app.find("old value");
    const newPos = app.find("new value");
    expect(oldPos).not.toBeNull();
    expect(newPos).not.toBeNull();
    expect(oldPos!.y).toBe(3);
    expect(newPos!.y).toBe(4);
    expect(app.cell(oldPos!.x, oldPos!.y).bg).toBe(dark.deletionEmphasisBackground!);
    expect(app.cell(newPos!.x, newPos!.y).bg).toBe(dark.additionEmphasisBackground!);
    expect(app.cell(oldPos!.x + 4, oldPos!.y).bg).toBe(dark.deletionBackground!);
    expect(app.cell(newPos!.x + 4, newPos!.y).bg).toBe(dark.additionBackground!);
  });

  test("renders split side-by-side rows on wide terminals", () => {
    const dark = resolveAdaptiveDiffPalette("dark");
    const app = renderDiff([simpleFile()], { columns: 120, layout: "split", colorMode: "dark" });
    expect(app.screen()[0]).toContain("split");
    const oldPos = app.find("old value");
    const newPos = app.find("new value");
    expect(oldPos).not.toBeNull();
    expect(newPos).not.toBeNull();
    expect(oldPos!.y).toBe(newPos!.y);
    expect(newPos!.x).toBeGreaterThan(oldPos!.x + 40);
    expect(app.cell(oldPos!.x, oldPos!.y).bg).toBe(dark.deletionEmphasisBackground!);
    expect(app.cell(newPos!.x, newPos!.y).bg).toBe(dark.additionEmphasisBackground!);
  });

  test("renders light theme and blue-orange color scheme using adaptive palette", () => {
    const light = resolveAdaptiveDiffPalette({ mode: "light", colorScheme: "blue-orange" });
    const app = renderDiff([simpleFile()], { colorMode: "light", colorScheme: "blue-orange" });
    const oldPos = app.find("old value");
    const newPos = app.find("new value");
    expect(oldPos).not.toBeNull();
    expect(newPos).not.toBeNull();
    expect(app.cell(oldPos!.x, oldPos!.y).bg).toBe(light.deletionEmphasisBackground!);
    expect(app.cell(newPos!.x, newPos!.y).bg).toBe(light.additionEmphasisBackground!);
  });

  test("falls back to unified layout when narrower than 100 columns and recovers after resize", () => {
    const app = renderDiff([simpleFile()], { columns: 120, rows: 10, layout: "split" });
    expect(app.find("old value")!.y).toBe(app.find("new value")!.y);

    app.resize(90, 10);
    expect(app.screen()[0]).toContain("unified");
    expect(app.find("old value")!.y).not.toBe(app.find("new value")!.y);

    app.resize(120, 10);
    expect(app.screen()[0]).toContain("split");
    expect(app.find("old value")!.y).toBe(app.find("new value")!.y);
  });

  test("scrolls with keys and mouse wheel and jumps between hunks with n and p", () => {
    const file = manyHunksFile();
    expect(file.hunks).toHaveLength(2);
    const app = renderDiff([file], { rows: 8 });
    expect(app.screen()[1]).toContain("@@ -1,9 +1,9 @@");

    app.press("n");
    expect(app.screen()[1]).toContain("@@ -26,9 +26,9 @@");
    app.press("p");
    expect(app.screen()[1]).toContain("@@ -1,9 +1,9 @@");

    app.press("j");
    expect(app.screen()[1]).toContain("line 1");
    expect(app.screen()[1]).not.toContain("@@ -1,9");
    app.press("k");
    expect(app.screen()[1]).toContain("@@ -1,9 +1,9 @@");

    app.wheel(10, 3, "down");
    expect(app.screen()[1]).toContain("line 1");
    app.wheel(10, 3, "up");
    expect(app.screen()[1]).toContain("@@ -1,9 +1,9 @@");

    app.press("pagedown");
    expect(app.screen()[1]).not.toContain("@@ -1,9 +1,9 @@");
    app.press("home");
    expect(app.screen()[1]).toContain("@@ -1,9 +1,9 @@");
    app.press("end");
    expect(app.screen()[7]).toContain("line 34");
  });

  test("toggles unified and split layouts with v", () => {
    const app = renderDiff([simpleFile()], { columns: 120 });
    expect(app.screen()[0]).toContain("unified");
    app.press("v");
    expect(app.screen()[0]).toContain("split");
    expect(app.find("old value")!.y).toBe(app.find("new value")!.y);
    app.press("v");
    expect(app.screen()[0]).toContain("unified");
    expect(app.find("old value")!.y).not.toBe(app.find("new value")!.y);
  });


  test("accepts raw DiffFileEntry patches and parses them internally", () => {
    const app = renderDiff([{ path: "src/a.ts", additions: 1, deletions: 1, patch: SIMPLE_PATCH }]);
    expect(app.screen()[0]).toContain("src/a.ts");
    expect(app.screen().join("\n")).toContain("old value alpha");
    expect(app.screen().join("\n")).toContain("new value alpha");
  });

  test("copies the current hunk with y", () => {
    const app = renderDiff([simpleFile()]);
    app.press("y");
    expect(app.copied()).toHaveLength(1);
    expect(app.copied()[0]).toContain("@@ -1,4 +1,4 @@ function alpha");
    expect(app.copied()[0]).toContain("-old value alpha");
    expect(app.copied()[0]).toContain("+new value alpha");
  });

  test("switches multiple files with brackets and ctrl+p/ctrl+n", () => {
    const first = simpleFile();
    const second = createDiffFromContents("print('old')\n", "print('new')\n", "lib/b.py");
    const app = renderDiff([first, second], { columns: 110 });
    expect(app.screen()[0]).toContain("[1/2] src/a.ts");

    app.press("]");
    expect(app.screen()[0]).toContain("[2/2] lib/b.py");
    expect(app.screen().join("\n")).toContain("print('new')");

    app.press("ctrl+p");
    expect(app.screen()[0]).toContain("[1/2] src/a.ts");
    app.press("ctrl+n");
    expect(app.screen()[0]).toContain("[2/2] lib/b.py");
    app.press("[");
    expect(app.screen()[0]).toContain("[1/2] src/a.ts");
  });
});
