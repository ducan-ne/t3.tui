/**
 * The queue's keys and the composer in queued-message edit mode, through the whole app (real key routing,
 * real composer): the steer chord (ChatView `thread.steerQueuedMessage`), the edit chord
 * (`thread.editQueuedMessage`, only with the caret at the start of the composer), and Enter saving an edit.
 */
import { describe, expect, test } from "bun:test";

import { composerCalls, createParityHarness, mountParityApp, screenText } from "../parity/harness.ts";

const queuedRuns = [
  { run: { id: "q1" }, text: "first queued", attachments: [], messageId: "m1", stopBlocksPromotion: false, startsOwnTurn: false },
  { run: { id: "q2" }, text: "second queued", attachments: [], messageId: "m2", stopBlocksPromotion: false, startsOwnTurn: false },
];

/** The composer swaps its draft while it draws, and the field shows the new text on the draw after. */
function draw(app: ReturnType<typeof mountParityApp>): void {
  for (let pass = 0; pass < 2; pass += 1) {
    app.frame.redraw();
    app.screen();
  }
}

function mounted(overrides: Parameters<typeof createParityHarness>[0] = {}, focusComposer = true) {
  const harness = createParityHarness({
    activeQueueWorkflow: { activeRun: null, queuedRuns, isHeld: false, canPromoteToSteer: false, promoteSkipsCompaction: false, canSendNow: true } as never,
    ...overrides,
  });
  const app = mountParityApp(harness, { columns: 140, rows: 32 });
  // The first focusable is the tray's; the composer takes focus when its field is clicked.
  if (focusComposer) {
    const field = app.find("Ask anything");
    expect(field).not.toBeNull();
    app.click(field!.x + 1, field!.y);
    expect(app.focused()).toBe("t3-composer/field");
  }
  return { harness, app };
}

describe("the steer chord", () => {
  test("Ctrl+Enter in the focused composer steers the next queued message instead of sending the draft", () => {
    const { harness, app } = mounted();
    harness.actions.steerNextQueuedRun = (repeat) => {
      harness.calls.push(["steerNextQueuedRun", repeat]);
      return true;
    };
    app.press("ctrl+enter");
    expect(harness.calls).toContainEqual(["steerNextQueuedRun", false]);
    expect(composerCalls(harness.calls)).toEqual([]);
  });

  test("with no queued message the chord is the composer's own send", () => {
    const { harness, app } = mounted();
    harness.actions.steerNextQueuedRun = (repeat) => {
      harness.calls.push(["steerNextQueuedRun", repeat]);
      return false;
    };
    app.type("hello");
    app.press("ctrl+enter");
    expect(composerCalls(harness.calls)).toEqual(["hello"]);
  });
});

describe("the edit chord", () => {
  test("Alt+Up edits the latest queued message while the caret is at the start of the composer", () => {
    const { harness, app } = mounted();
    harness.actions.editLatestQueuedRun = (repeat) => {
      harness.calls.push(["editLatestQueuedRun", repeat]);
      return true;
    };
    app.press("alt+up");
    expect(harness.calls).toContainEqual(["editLatestQueuedRun", false]);
  });

  test("with the caret elsewhere in the draft the key is left alone", () => {
    const { harness, app } = mounted();
    harness.actions.editLatestQueuedRun = (repeat) => {
      harness.calls.push(["editLatestQueuedRun", repeat]);
      return true;
    };
    app.type("a draft");
    app.press("alt+up");
    expect(harness.calls.filter((call) => call[0] === "editLatestQueuedRun")).toEqual([]);
  });
});

describe("a queued message open in the composer", () => {
  const edit = { runId: "q1", messageId: "m1", originalText: "first queued", token: 1 } as never;

  test("holds the message's text, Enter saves it with the edits instead of sending, and the thread's draft comes back after", () => {
    const { harness, app } = mounted();
    harness.actions.saveQueuedRunEdit = (text, options) => {
      harness.calls.push(["saveQueuedRunEdit", text, options?.alternate ?? false]);
    };
    app.type("my own draft");
    expect(harness.state.composerDraft).toBe("my own draft");

    harness.setState((state) => ({ ...state, queuedRunEdit: edit }));
    draw(app);
    expect(harness.state.composerDraft).toBe("first queued");
    expect(screenText(app)).toContain("first queued");

    app.type(" edited");
    app.press("enter");
    expect(harness.calls).toContainEqual(["saveQueuedRunEdit", "first queued edited", false]);
    expect(composerCalls(harness.calls)).toEqual([]);

    harness.setState((state) => ({ ...state, queuedRunEdit: null }));
    draw(app);
    expect(harness.state.composerDraft).toBe("my own draft");
  });

  test("the composer takes focus when the edit begins and when it ends", () => {
    const { harness, app } = mounted({}, false);
    expect(app.focused()).toBe("t3-queued-run-moveDown-0/focusable");
    harness.setState((state) => ({ ...state, queuedRunEdit: edit }));
    draw(app);
    expect(app.focused()).toBe("t3-composer/field");
    app.press("tab");
    expect(app.focused()).not.toBe("t3-composer/field");
    harness.setState((state) => ({ ...state, queuedRunEdit: null }));
    draw(app);
    expect(app.focused()).toBe("t3-composer/field");
  });

  test("a second edit of the same run starts again from the message's text", () => {
    const { harness, app } = mounted();
    harness.setState((state) => ({ ...state, queuedRunEdit: edit }));
    draw(app);
    app.type(" and abandoned");
    expect(harness.state.composerDraft).toBe("first queued and abandoned");
    harness.setState((state) => ({ ...state, queuedRunEdit: null }));
    draw(app);
    harness.setState((state) => ({ ...state, queuedRunEdit: { ...(edit as object), token: 2 } as never }));
    draw(app);
    expect(harness.state.composerDraft).toBe("first queued");
  });
});
