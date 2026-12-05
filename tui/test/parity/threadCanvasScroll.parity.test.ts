import { describe, expect, test } from "bun:test";

import {
  isTranscriptScrolledUp,
  scrollTranscriptByPage,
  transcriptScrollController,
} from "../../src/ui/threadView.ts";
import { createHarness, createUiTestApp, screenText } from "../ui/testUtils.ts";

function longTranscriptHarness() {
  const lines = Array.from({ length: 80 }, (_, index) => `transcript row ${index}`).join("\n");
  return createHarness({
    sidebarVisible: false,
    messages: [
      { id: "long-user", role: "user", text: lines },
      {
        id: "long-assistant",
        role: "assistant",
        text: "done",
        tools: [
          {
            id: "wheel-tool",
            kind: "read",
            title: "Wheel target tool",
            target: "src/file.ts",
            status: "completed",
            detail: "tool detail",
            collapsed: true,
          },
        ],
      },
    ],
  });
}

describe("thread canvas smooth scrolling parity", () => {
  test("wheel over a tool card scrolls the transcript by three rows instead of being stolen", () => {
    const harness = longTranscriptHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 24 });
    const controller = transcriptScrollController("t1");
    expect(controller).not.toBeNull();
    const atEnd = controller!.offset();
    const tool = app.find("Wheel target tool");
    expect(tool).not.toBeNull();

    app.wheel(tool!.x + 1, tool!.y, "up");
    expect(controller!.offset()).toBe(Math.max(0, atEnd - 3));
    expect(isTranscriptScrolledUp("t1")).toBe(true);
    expect(screenText(app)).toContain("[↓ Jump to latest]");
  });

  test("jump-to-latest pill returns to the live edge", () => {
    const harness = longTranscriptHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 24 });
    const controller = transcriptScrollController("t1")!;
    app.wheel(20, 8, "up");
    expect(isTranscriptScrolledUp("t1")).toBe(true);

    const pill = app.find("[↓ Jump to latest]");
    expect(pill).not.toBeNull();
    app.click(pill!.x + 1, pill!.y);
    expect(isTranscriptScrolledUp("t1")).toBe(false);
    expect(screenText(app)).not.toContain("[↓ Jump to latest]");
    expect(controller.isScrolledUp()).toBe(false);
  });

  test("PageUp and PageDown scroll without moving composer focus", () => {
    const harness = longTranscriptHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 24 });
    expect(app.focused()).toBe("composer/field");
    const controller = transcriptScrollController("t1")!;
    const end = controller.offset();

    app.press("pageup");
    expect(controller.offset()).toBeLessThan(end);
    expect(app.focused()).toBe("composer/field");
    const up = controller.offset();
    app.press("pagedown");
    expect(controller.offset()).toBeGreaterThan(up);
    expect(app.focused()).toBe("composer/field");
  });

  test("per-thread scroll memory restores offsets when switching away and back", () => {
    const harness = longTranscriptHarness();
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) =>
        thread.id === "t2" ? { ...thread, status: "settled" as const } : thread,
      ),
    };
    const app = createUiTestApp(harness, { columns: 110, rows: 24 });
    const first = transcriptScrollController("t1")!;
    app.wheel(20, 8, "up");
    const remembered = first.offset();
    expect(remembered).toBeGreaterThan(0);

    harness.actions.selectThread("t2");
    app.press("x");
    harness.actions.selectThread("t1");
    app.press("x");
    expect(transcriptScrollController("t1")!.offset()).toBe(remembered);
  });

  test("exported imperative page helper scrolls while preserving focus", () => {
    const harness = longTranscriptHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 24 });
    const controller = transcriptScrollController("t1")!;
    const end = controller.offset();
    expect(scrollTranscriptByPage(-1, "t1")).toBe(true);
    expect(controller.offset()).toBeLessThan(end);
    expect(app.focused()).toBe("composer/field");
  });
});
