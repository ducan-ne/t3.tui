import { describe, expect, test } from "bun:test";
import { resolveAdaptiveDiffPalette } from "../../src/diff/adaptiveDiffColors.ts";
import {
  clickDiffViewport,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

describe("diff drawer and modal behavior parity", () => {
  test("opens the diff drawer with Ctrl+D and /diff, rendering gutters and intraline emphasis", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 140, rows: 20 });

    app.press("ctrl+d");
    expect(harness.state.diffDrawerVisible).toBe(true);
    let screen = screenText(app);
    expect(screen).toContain("[1/2] src/example.ts");
    expect(screen).toContain("@@ -2,7 +2,7 @@");
    expect(screen).toContain("export const line5 = 5;");
    expect(screen).toContain("export const line5 = 500;");
    expect(screen).toContain("2  2");

    const palette = resolveAdaptiveDiffPalette("dark");
    const deletion = app.find("= 5;");
    const addition = app.find("= 500;");
    expect(deletion).not.toBeNull();
    expect(addition).not.toBeNull();
    expect(app.cell(deletion!.x + 2, deletion!.y).bg).toBe(palette.deletionEmphasisBackground!);
    expect(app.cell(addition!.x + 2, addition!.y).bg).toBe(palette.additionEmphasisBackground!);

    app.press("ctrl+d");
    expect(harness.state.diffDrawerVisible).toBe(false);
    app.type("/diff");
    app.press("enter");
    expect(harness.state.diffDrawerVisible).toBe(true);
    screen = screenText(app);
    expect(screen).toContain("src/example.ts");
  });

  test("switches multiple diff files with bracket keys", () => {
    const harness = createParityHarness({ diffDrawerVisible: true });
    const app = mountParityApp(harness, { columns: 140, rows: 20 });

    clickDiffViewport(app);
    expect(app.focused()).toBe("t3/body");
    expect(screenText(app)).toContain("[1/2] src/example.ts");

    app.press("]");
    expect(screenText(app)).toContain("[2/2] lib/answer.py");
    expect(screenText(app)).toContain("return 42");

    app.press("[");
    expect(screenText(app)).toContain("[1/2] src/example.ts");
    expect(screenText(app)).toContain("export const line5 = 500;");
  });

  test("navigates hunks with n and p in the integrated drawer", () => {
    const harness = createParityHarness({ diffDrawerVisible: true });
    const app = mountParityApp(harness, { columns: 140, rows: 20 });

    clickDiffViewport(app);
    expect(screenText(app)).toContain("@@ -2,7 +2,7 @@");
    app.press("n");
    expect(screenText(app)).not.toContain("@@ -2,7 +2,7 @@");
    expect(screenText(app)).toContain("@@ -27,7 +27,7 @@");
    expect(screenText(app)).toContain("@@ -40,3 +40,4 @@");

    app.press("p");
    expect(screenText(app)).toContain("@@ -2,7 +2,7 @@");
  });

  test("v records the split layout preference while the narrow drawer correctly falls back to unified", () => {
    const harness = createParityHarness({ diffDrawerVisible: true });
    const app = mountParityApp(harness, { columns: 140, rows: 20 });

    clickDiffViewport(app);
    let deletion = app.find("export const line5 = 5;");
    let addition = app.find("export const line5 = 500;");
    expect(deletion).not.toBeNull();
    expect(addition).not.toBeNull();
    expect(deletion!.y).not.toBe(addition!.y);
    app.press("v");

    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.state.settings.diffLayout).toBe("split");
    deletion = app.find("export const line5 = 5;");
    addition = app.find("export const line5 = 500;");
    expect(deletion).not.toBeNull();
    expect(addition).not.toBeNull();
    expect(deletion!.y).not.toBe(addition!.y);
  });

  test("copies the current hunk with y", () => {
    const harness = createParityHarness({ diffDrawerVisible: true });
    const app = mountParityApp(harness, { columns: 140, rows: 20 });

    clickDiffViewport(app);
    app.press("y");
    expect(app.copied().at(-1)).toContain("@@ -2,7 +2,7 @@");
    expect(app.copied().at(-1)).toContain("-export const line5 = 5;");
    expect(app.copied().at(-1)).toContain("+export const line5 = 500;");
  });

  test("renders split diffs in the wide modal, falls back to unified when narrow, and recovers on resize", () => {
    const harness = createParityHarness({
      modal: { kind: "diff", filePath: "src/example.ts" },
      settings: { diffLayout: "split" },
    });
    const app = mountParityApp(harness, { columns: 140, rows: 24 });

    expect(app.focused()).toBe("t3-diff-view:src/example.ts/viewport");
    expect(screenText(app)).toContain(" split ");
    let deletion = app.find("export const line5 = 5;");
    let addition = app.find("export const line5 = 500;");
    expect(deletion).not.toBeNull();
    expect(addition).not.toBeNull();
    expect(deletion!.y).toBe(addition!.y);

    app.resize(96, 24);
    expect(screenText(app)).toContain("unified");
    deletion = app.find("export const line5 = 5;");
    addition = app.find("export const line5 = 500;");
    expect(deletion).not.toBeNull();
    expect(addition).not.toBeNull();
    expect(deletion!.y).not.toBe(addition!.y);

    app.resize(140, 24);
    expect(screenText(app)).toContain(" split ");
    deletion = app.find("export const line5 = 5;");
    addition = app.find("export const line5 = 500;");
    expect(deletion!.y).toBe(addition!.y);
  });

  test("opens a targeted diff modal for a requested file and Escape closes it", () => {
    const harness = createParityHarness({
      modal: { kind: "diff", filePath: "lib/answer.py" },
    });
    const app = mountParityApp(harness, { columns: 130, rows: 24 });

    expect(screenText(app)).toContain("Diff — lib/answer.py");
    expect(screenText(app)).toContain("[2/2] lib/answer.py");
    expect(screenText(app)).toContain("return 42");
    app.press("escape");

    expect(harness.state.modal.kind).toBe("none");
    expect(app.focused()).toBe("t3-composer/field");
  });

  // Bug/parity repro for the coordinator: the drawer's width is capped at 54 columns while
  // DiffView only renders split at >=100 columns, so the drawer can never show split mode.
  test("shows split layout in a wide diff drawer after pressing v", () => {
    const harness = createParityHarness({ diffDrawerVisible: true });
    const app = mountParityApp(harness, { columns: 180, rows: 24 });
    clickDiffViewport(app);
    app.press("v");
    const deletion = app.find("export const line5 = 5;");
    const addition = app.find("export const line5 = 500;");
    expect(deletion).not.toBeNull();
    expect(addition).not.toBeNull();
    expect(deletion!.y).toBe(addition!.y);
  });
});
