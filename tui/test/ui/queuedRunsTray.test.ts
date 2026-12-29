/**
 * The queued runs tray as `QueuedRunsControl` draws it: Send now where the thread can send, Edit and Cancel,
 * the row open in the composer with its Cancel edit, and the buttons off while a send or cancel is in flight.
 */
import { describe, expect, test } from "bun:test";

import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function queued(count: number, overrides: Record<number, Record<string, unknown>> = {}) {
  return Array.from({ length: count }, (_, index) => ({
    run: { id: `qr-${index + 1}` },
    text: `queued prompt ${index + 1}`,
    attachments: [],
    messageId: `qm-${index + 1}`,
    stopBlocksPromotion: false,
    startsOwnTurn: false,
    ...(overrides[index] ?? {}),
  }));
}

function workflow(queuedRuns: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    activeRun: null,
    queuedRuns,
    isHeld: false,
    canPromoteToSteer: false,
    promoteSkipsCompaction: false,
    canSendNow: true,
    ...overrides,
  } as never;
}

function tray(initial: Partial<TuiAppState>) {
  const harness: UiHarness = createHarness({ sidebarVisible: false, ...initial });
  harness.actions.sendQueuedRun = (runId) => harness.calls.push(["sendQueuedRun", runId]);
  harness.actions.cancelQueuedRun = (runId) => harness.calls.push(["cancelQueuedRun", runId]);
  harness.actions.editQueuedRun = (runId) => harness.calls.push(["editQueuedRun", runId]);
  harness.actions.cancelQueuedRunEdit = () => harness.calls.push(["cancelQueuedRunEdit"]);
  harness.actions.moveQueuedRun = (runId, beforeRunId) => harness.calls.push(["moveQueuedRun", runId, beforeRunId]);
  return { harness, app: createUiTestApp(harness, { columns: 130, rows: 30 }) };
}

function positions(app: ReturnType<typeof createUiTestApp>, needle: string): { x: number; y: number }[] {
  const found: { x: number; y: number }[] = [];
  for (const [y, row] of app.screen().entries()) {
    let from = 0;
    for (;;) {
      const x = row.indexOf(needle, from);
      if (x < 0) break;
      found.push({ x, y });
      from = x + needle.length;
    }
  }
  return found;
}

function clickLabel(app: ReturnType<typeof createUiTestApp>, label: string, index = 0): void {
  const at = positions(app, label)[index];
  expect(at).toBeDefined();
  app.click(at!.x + 1, at!.y);
}

describe("Send now", () => {
  test("is offered on an idle thread, where it starts the run (canSendNow)", () => {
    const { harness, app } = tray({ activeQueueWorkflow: workflow(queued(2)) });
    expect(positions(app, "[Send now]")).toHaveLength(2);
    clickLabel(app, "[Send now]", 1);
    expect(harness.calls).toEqual([["sendQueuedRun", "qr-2"]]);
  });

  test("is not offered for a run that Stop blocked, nor one that needs its own turn while another runs", () => {
    const { app } = tray({
      activeQueueWorkflow: workflow(queued(3, { 0: { stopBlocksPromotion: true }, 1: { startsOwnTurn: true } }), {
        canSendNow: false,
        canPromoteToSteer: true,
        activeRun: { id: "run-active" },
      }),
    });
    // Only the third message can steer into the active run.
    expect(positions(app, "[Send now]")).toHaveLength(1);
    expect(positions(app, "[Edit]")).toHaveLength(3);
    expect(positions(app, "[Cancel]")).toHaveLength(3);
  });

  test("a run that starts its own turn is offered when the active run is a compaction that Send now skips", () => {
    const { app } = tray({
      activeQueueWorkflow: workflow(queued(1, { 0: { startsOwnTurn: true } }), {
        canSendNow: false,
        canPromoteToSteer: true,
        promoteSkipsCompaction: true,
        activeRun: { id: "run-compaction" },
      }),
    });
    expect(positions(app, "[Send now]")).toHaveLength(1);
  });

  test("is not offered when the thread can neither start nor steer", () => {
    const { app } = tray({ activeQueueWorkflow: workflow(queued(1), { canSendNow: false, canPromoteToSteer: false, activeRun: { id: "run-active" } }) });
    expect(positions(app, "[Send now]")).toHaveLength(0);
  });
});

describe("busy state", () => {
  test("while a send is in flight, every button of the tray is off", () => {
    const { harness, app } = tray({ activeQueueWorkflow: workflow(queued(2)), queuedRunBusyId: "qr-1" });
    expect(positions(app, "[Send now]")).toHaveLength(2);
    clickLabel(app, "[Send now]", 0);
    clickLabel(app, "[Send now]", 1);
    clickLabel(app, "[Edit]", 0);
    clickLabel(app, "[Cancel]", 1);
    expect(harness.calls).toEqual([]);
  });

  test("a save in flight turns the buttons off too", () => {
    const { harness, app } = tray({
      activeQueueWorkflow: workflow(queued(2)),
      queuedRunEdit: { runId: "qr-1", messageId: "qm-1", originalText: "queued prompt 1" } as never,
      queuedRunSaving: true,
    });
    clickLabel(app, "[Cancel edit]");
    clickLabel(app, "[Edit]");
    expect(harness.calls).toEqual([]);
  });
});

describe("Edit and Cancel edit", () => {
  test("Edit opens the message in the composer; Cancel removes it from the queue", () => {
    const { harness, app } = tray({ activeQueueWorkflow: workflow(queued(2)) });
    clickLabel(app, "[Edit]", 1);
    clickLabel(app, "[Cancel]", 0);
    expect(harness.calls).toEqual([["editQueuedRun", "qr-2"], ["cancelQueuedRun", "qr-1"]]);
  });

  test("the row open in the composer says so and offers Cancel edit instead of Send now, Edit and Cancel", () => {
    const { harness, app } = tray({
      activeQueueWorkflow: workflow(queued(2)),
      queuedRunEdit: { runId: "qr-1", messageId: "qm-1", originalText: "queued prompt 1" } as never,
    });
    expect(screenText(app)).toContain("Editing in the composer");
    expect(positions(app, "[Cancel edit]")).toHaveLength(1);
    // The other row keeps its own buttons.
    expect(positions(app, "[Send now]")).toHaveLength(1);
    expect(positions(app, "[Edit]")).toHaveLength(1);
    expect(positions(app, "[Cancel]")).toHaveLength(1);
    clickLabel(app, "[Cancel edit]");
    expect(harness.calls).toEqual([["cancelQueuedRunEdit"]]);
  });

  test("a guest's message cannot be edited, only cancelled", () => {
    const { harness, app } = tray({
      activeQueueWorkflow: workflow(queued(1, { 0: { context: { version: 1, records: [], guest: { text: "from a guest" } } } })),
    });
    clickLabel(app, "[Edit]");
    expect(harness.calls).toEqual([]);
    clickLabel(app, "[Cancel]");
    expect(harness.calls).toEqual([["cancelQueuedRun", "qr-1"]]);
  });

  test("an Edit blocked by an open question stays pressable, so the runtime can say why", () => {
    const { harness, app } = tray({
      activeQueueWorkflow: workflow(queued(1)),
      pendingUserInput: { id: "input-1", questions: [] } as never,
    });
    clickLabel(app, "[Edit]");
    expect(harness.calls).toEqual([["editQueuedRun", "qr-1"]]);
  });

  test("a message being edited is never hidden behind Show all", () => {
    const { app } = tray({
      activeQueueWorkflow: workflow(queued(5)),
      queuedRunEdit: { runId: "qr-5", messageId: "qm-5", originalText: "queued prompt 5" } as never,
    });
    expect(screenText(app)).toContain("queued prompt 5");
    expect(screenText(app)).toContain("Editing in the composer");
  });
});

describe("Move up / Move down (web `queuedRunMoves`)", () => {
  test("a row moves before the one above, or before the successor of the one below; the ends do nothing", () => {
    const { harness, app } = tray({ activeQueueWorkflow: workflow(queued(3)) });
    expect(positions(app, "[↑]")).toHaveLength(3);
    clickLabel(app, "[↑]", 0);
    clickLabel(app, "[↓]", 2);
    expect(harness.calls).toEqual([]);
    clickLabel(app, "[↑]", 1);
    clickLabel(app, "[↓]", 0);
    clickLabel(app, "[↓]", 1);
    expect(harness.calls).toEqual([
      ["moveQueuedRun", "qr-2", "qr-1"],
      ["moveQueuedRun", "qr-1", "qr-3"],
      ["moveQueuedRun", "qr-2", null],
    ]);
  });

  test("a single queued message has nothing to move", () => {
    const { app } = tray({ activeQueueWorkflow: workflow(queued(1)) });
    expect(positions(app, "[↑]")).toHaveLength(0);
  });
});
