import { describe, expect, test } from "bun:test";

import { measureInlineThreadDetailsRect } from "../../src/ui/threadDetails/index.ts";
import { createHarness, createUiTestApp } from "./testUtils.ts";

/** The `[column, row]` of the first cell of `needle` on the screen. */
function locate(screen: readonly string[], needle: string): { x: number; y: number } | null {
  for (const [y, row] of screen.entries()) {
    const x = row.indexOf(needle);
    if (x >= 0) return { x, y };
  }
  return null;
}

describe("Thread Details is a static content-sized top-right card (ThreadDetailsCard + chatCanvasLayout)", () => {
  test("measureInlineThreadDetailsRect shrink-wraps its rows and pins to the top-right corner below the find bar", () => {
    const harness = createHarness({ sidebarVisible: false });
    const container = { x: 1, y: 1, columns: 118, rows: 30 };

    const rect = measureInlineThreadDetailsRect(container, harness.state, harness.actions, 0);
    expect(rect).not.toBeNull();
    expect(rect!.rows).toBeLessThan(container.rows);
    expect(rect!.rows).toBeGreaterThanOrEqual(3);
    expect(rect!.x + rect!.columns).toBe(container.x + container.columns);
    expect(rect!.y).toBe(container.y);

    const belowFind = measureInlineThreadDetailsRect(container, harness.state, harness.actions, 1);
    expect(belowFind!.y).toBe(container.y + 1);
    expect(belowFind!.rows).toBe(rect!.rows);

    // Too narrow for an inline card, and an explicitly closed card, both have no rect.
    expect(
      measureInlineThreadDetailsRect({ x: 0, y: 0, columns: 80, rows: 30 }, harness.state, harness.actions, 0),
    ).toBeNull();
    expect(
      measureInlineThreadDetailsRect(
        container,
        { ...harness.state, threadDetailsInlineOpen: false },
        harness.actions,
        0,
      ),
    ).toBeNull();
  });

  test("the rendered card is shorter than the canvas, sits top-right, and never reaches the composer", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    const screen = app.screen();

    const top = locate(screen, "╭───────────────────────────────╮");
    const bottom = locate(screen, "╰───────────────────────────────╯");
    expect(top).not.toBeNull();
    expect(bottom).not.toBeNull();
    // Pinned to the top-right: the first row under the header, flush with the right edge.
    expect(top!.y).toBe(1);
    expect(top!.x + 33).toBeGreaterThanOrEqual(118);
    // Content-sized: far shorter than the 30-row canvas.
    expect(bottom!.y - top!.y + 1).toBeLessThan(15);
    expect(bottom!.y).toBeLessThan(screen.length - 10);
    // Nothing of the card remains below its own bottom border.
    for (const row of screen.slice(bottom!.y + 1)) {
      expect(row.slice(top!.x)).not.toMatch(/[│╭╰]/);
    }
  });

  test("the composer stays aligned and centered with the active chat lane", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    const screen = app.screen();
    const prompt = locate(screen, "Ask anything...");
    expect(prompt).not.toBeNull();
    const separator = screen[prompt!.y - 1] ?? "";
    const barStart = separator.indexOf("─");
    const barLength = separator.match(/─+/)?.[0].length ?? 0;
    // Aligned with the active chat lane left of the 33-column card (120 - 2 inset - 33 card - 2 clearance = 83).
    expect(barLength).toBe(83);
    // Web parity: no "❯ user" role header, so the user message starts on row 1 aligned with the composer lane.
    const transcriptRow = screen[1] ?? "";
    expect(transcriptRow.slice(0, 85)).toContain("Please implement the shell.");
    expect(transcriptRow.indexOf("▌")).toBe(barStart);
    // The transcript itself yields to the card: nothing of it runs under the card's columns.
    expect(screen.slice(1, 10).every((row) => !/Please implement the shell\.\s{0,3}│/.test(row))).toBe(true);
  });

  test("opening Thread Find pushes the card down by one row instead of covering the find bar", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    expect(locate(app.screen(), "╭───────────────────────────────╮")!.y).toBe(1);
    app.press("ctrl+f");
    expect(locate(app.screen(), "╭───────────────────────────────╮")!.y).toBe(2);
  });

  test("toggling the card off gives the transcript the whole lane back", () => {
    const harness = createHarness({ sidebarVisible: false });
    harness.actions.setThreadDetailsInlineOpen = (open) => {
      harness.state = { ...harness.state, threadDetailsInlineOpen: open };
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    expect(locate(app.screen(), "Run on · test-env")).not.toBeNull();
    app.press("ctrl+i");
    expect(locate(app.screen(), "Run on · test-env")).toBeNull();
  });
});
