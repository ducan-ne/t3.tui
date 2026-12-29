/**
 * The queued runs tray and queued-message edit through the real runtime (`createLiveTuiStore`): each action
 * must reach the client-runtime command web's `QueuedRunsControl` / `useQueuedRunEdit` call, with its payload.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { T3Shared } from "../../src/t3-bridge/index.ts";
import { isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const shell = {
  environmentId: "env-a",
  id: "thread-a",
  projectId: "project-a",
  title: "Queue thread",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" },
  runtimeMode: "approval-required",
  runtime: null,
  providerInstanceHistory: [],
  pendingBackgroundTasks: [],
  issues: [],
  pullRequests: [],
  linkedPullRequest: null,
  branchPullRequest: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  lastVisitedAt: null,
  latestRun: null,
  lineage: { parentThreadId: null },
  forkedFrom: null,
  worktreePath: null,
  branch: null,
  activeOrderKey: "a",
  pinOrderKey: "a",
  tags: [],
  archivedAt: null,
  pinnedAt: null,
};

function queued(id: string, overrides: Record<string, unknown> = {}) {
  return {
    run: { id, status: "queued" },
    text: `message ${id}`,
    attachments: [],
    messageId: `msg-${id}`,
    stopBlocksPromotion: false,
    startsOwnTurn: false,
    ...overrides,
  };
}

function workflow(overrides: Record<string, unknown> = {}) {
  return {
    activeRun: null,
    queuedRuns: [queued("q1"), queued("q2")],
    isHeld: false,
    canPromoteToSteer: false,
    promoteSkipsCompaction: false,
    canSendNow: true,
    ...overrides,
  };
}

/** One thread with a queue; `set` swaps the workflow, `setRuns` the runs the edit's exit watch reads. */
function mounted(initial: Record<string, unknown> = {}) {
  live = isolatedLiveStore("t3-queued-runs-runtime");
  const { store, services } = live;
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell]));
  const workflowAtom = Atom.make(workflow(initial) as unknown);
  Reflect.set(services.threadDetails, "queueWorkflowAtom", () => workflowAtom);
  const runsAtom = Atom.make({ projection: { runs: [{ id: "q1", status: "queued" }, { id: "q2", status: "queued" }] } } as unknown);
  Reflect.set(services.threadDetails, "quietThreadAtom", () => runsAtom);
  Reflect.set(services.threadDetails, "statusAtom", () => Atom.make("ready"));
  refreshProjection(store);
  return {
    store,
    services,
    set: (next: Record<string, unknown>) => {
      services.registry.set(workflowAtom, workflow(next) as unknown);
      refreshProjection(store);
    },
    setRuns: (runs: ReadonlyArray<{ id: string; status: string }>) => {
      services.registry.set(runsAtom, { projection: { runs } } as unknown);
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("Send now (QueuedRunsControl.sendQueuedMessage)", () => {
  test("starts the run with queued-run.start when no run is active (resumeThreadQueue with a runId)", async () => {
    const { store, services } = mounted();
    const resume = recordCommand(services.commands, "resumeThreadQueue");
    const promote = recordCommand(services.commands, "promoteQueuedRun");
    store.actions.sendQueuedRun!("q2");
    await flush();
    expect(resume).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", runId: "q2" } }]);
    expect(promote).toEqual([]);
  });

  test("promotes the message to steer the active run when one runs", async () => {
    const { store, services } = mounted({ canSendNow: false, canPromoteToSteer: true, activeRun: { id: "run-active", status: "running" } });
    const resume = recordCommand(services.commands, "resumeThreadQueue");
    const promote = recordCommand(services.commands, "promoteQueuedRun");
    store.actions.sendQueuedRun!("q2");
    await flush();
    expect(promote).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", queuedRunId: "q2", targetRunId: "run-active" } }]);
    expect(resume).toEqual([]);
  });

  test("sends nothing when the active run cannot be steered, or Stop was requested for it", async () => {
    const blocked = mounted({
      canSendNow: false,
      canPromoteToSteer: true,
      activeRun: { id: "run-active", status: "running" },
      queuedRuns: [queued("q1", { stopBlocksPromotion: true }), queued("q2", { startsOwnTurn: true })],
    });
    const resume = recordCommand(blocked.services.commands, "resumeThreadQueue");
    const promote = recordCommand(blocked.services.commands, "promoteQueuedRun");
    blocked.store.actions.sendQueuedRun!("q1");
    blocked.store.actions.sendQueuedRun!("q2");
    await flush();
    expect([...resume, ...promote]).toEqual([]);
  });

  test("shows the busy state until the command settles, and sends one message at a time", async () => {
    const { store, services } = mounted();
    let release: () => void = () => undefined;
    const resume = recordCommand(services.commands, "resumeThreadQueue", () =>
      Effect.callback<unknown>((done) => {
        release = () => done(Effect.succeed({}));
      }),
    );
    store.actions.sendQueuedRun!("q1");
    expect(store.getState().queuedRunBusyId).toBe("q1");
    store.actions.sendQueuedRun!("q2");
    expect(resume).toHaveLength(1);
    release();
    await flush();
    expect(store.getState().queuedRunBusyId).toBeNull();
    store.actions.sendQueuedRun!("q2");
    expect(resume).toHaveLength(2);
  });

  test("a failure becomes the notice 'Could not send queued message: <reason>'", async () => {
    const { store, services } = mounted();
    recordCommand(services.commands, "resumeThreadQueue", () => Effect.fail(new Error("the server refused")));
    store.actions.sendQueuedRun!("q1");
    await flush();
    expect(store.getState().statusMessage).toBe("Could not send queued message: the server refused");
    expect(store.getState().queuedRunBusyId).toBeNull();
  });

  test("an interrupted command is not reported", async () => {
    const { store, services } = mounted();
    recordCommand(services.commands, "resumeThreadQueue", () => Effect.interrupt);
    store.actions.sendQueuedRun!("q1");
    await flush();
    expect(store.getState().statusMessage).toBeUndefined();
  });
});

describe("the steer chord (ChatView thread.steerQueuedMessage → steerNext)", () => {
  test("sends the head of the queue, once for a held key, and is taken whenever a queued message exists", async () => {
    const { store, services } = mounted();
    const resume = recordCommand(services.commands, "resumeThreadQueue");
    expect(store.actions.steerNextQueuedRun!(false)).toBe(true);
    await flush();
    expect(resume).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", runId: "q1" } }]);
    expect(store.actions.steerNextQueuedRun!(true)).toBe(true);
    await flush();
    expect(resume).toHaveLength(1);
  });

  test("a blocked head keeps the chord without sending", async () => {
    const { store, services } = mounted({
      canSendNow: false,
      canPromoteToSteer: true,
      activeRun: { id: "run-active", status: "running" },
      queuedRuns: [queued("q1", { stopBlocksPromotion: true })],
    });
    const promote = recordCommand(services.commands, "promoteQueuedRun");
    expect(store.actions.steerNextQueuedRun!(false)).toBe(true);
    await flush();
    expect(promote).toEqual([]);
  });

  test("an empty queue leaves the chord to the composer", () => {
    const { store } = mounted({ queuedRuns: [] });
    expect(store.actions.steerNextQueuedRun!(false)).toBe(false);
  });
});

describe("Cancel (QueuedRunsControl.remove)", () => {
  test("sends queued-run.cancel for the run, busy until it settles", async () => {
    const { store, services } = mounted();
    let release: () => void = () => undefined;
    const cancel = recordCommand(services.commands, "cancelQueuedRun", () =>
      Effect.callback<unknown>((done) => {
        release = () => done(Effect.succeed({}));
      }),
    );
    store.actions.cancelQueuedRun!("q2");
    expect(cancel).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", runId: "q2" } }]);
    expect(store.getState().queuedRunBusyId).toBe("q2");
    release();
    await flush();
    expect(store.getState().queuedRunBusyId).toBeNull();
  });
});

describe("queued message edit (useQueuedRunEdit)", () => {
  const records = [
    { kind: "terminal", contextId: "ctx-terminal", label: "term" },
    { kind: "thread", contextId: "ctx-kept-thread", label: "kept" },
    { kind: "thread", contextId: "ctx-dropped-thread", label: "dropped" },
  ];
  const keptReference = T3Shared.ComposerContextReferences.formatComposerContextReference({ kind: "thread", contextId: "ctx-kept-thread" as never, label: "kept" });
  const attachments = [{ type: "image", id: "att-1", name: "a.png", mimeType: "image/png", sizeBytes: 3 }];
  const withContext = () =>
    mounted({
      queuedRuns: [
        queued("q1"),
        queued("q2", { text: `edit me ${keptReference}`, attachments, context: { version: 1, records } }),
      ],
    });

  test("opens the message in an edit that keeps the run in the queue", async () => {
    const { store, services } = withContext();
    const cancel = recordCommand(services.commands, "cancelQueuedRun");
    store.actions.editQueuedRun!("q2");
    const edit = store.getState().queuedRunEdit;
    expect(edit).toMatchObject({ runId: "q2", messageId: "msg-q2", originalText: `edit me ${keptReference}` });
    expect(cancel).toEqual([]);
  });

  test("Save writes queued-run.edit with the run, text, attachments and the context the text still references", async () => {
    const { store, services } = withContext();
    const edits = recordCommand(services.commands, "editQueuedRun");
    const cancel = recordCommand(services.commands, "cancelQueuedRun");
    const start = recordCommand(services.commands, "startTurn");
    store.actions.editQueuedRun!("q2");
    store.actions.saveQueuedRunEdit!(`  edited ${keptReference}  `);
    await flush();
    expect(edits).toEqual([
      {
        environmentId: "env-a",
        input: {
          threadId: "thread-a",
          runId: "q2",
          text: `edited ${keptReference}`,
          edit: {
            messageId: "msg-q2",
            attachments,
            context: { version: 1, records: [records[0], records[1]] },
          },
        },
      },
    ]);
    // The run stays queued, in place: nothing is cancelled and nothing is sent as a new message.
    expect(cancel).toEqual([]);
    expect(start).toEqual([]);
    expect(store.getState().queuedRunEdit).toBeNull();
    expect(store.getState().statusMessage).toBeUndefined();
  });

  test("a save that fails keeps the edit open and says so", async () => {
    const { store, services } = withContext();
    recordCommand(services.commands, "editQueuedRun", () => Effect.fail(new Error("nope")));
    store.actions.editQueuedRun!("q2");
    store.actions.saveQueuedRunEdit!("edited");
    await flush();
    expect(store.getState().statusMessage).toBe("Could not save the edited queued message.");
    expect(String(store.getState().queuedRunEdit?.runId)).toBe("q2");
    expect(store.getState().queuedRunSaving).toBe(false);
  });

  test("a blank text with no attachment is not a message: nothing is saved", async () => {
    const { store, services } = mounted();
    const edits = recordCommand(services.commands, "editQueuedRun");
    store.actions.editQueuedRun!("q1");
    store.actions.saveQueuedRunEdit!("   ");
    await flush();
    expect(edits).toEqual([]);
    expect(String(store.getState().queuedRunEdit?.runId)).toBe("q1");
  });

  test("Cancel edit leaves without saving", async () => {
    const { store, services } = mounted();
    const edits = recordCommand(services.commands, "editQueuedRun");
    store.actions.editQueuedRun!("q1");
    store.actions.cancelQueuedRunEdit!();
    await flush();
    expect(edits).toEqual([]);
    expect(store.getState().queuedRunEdit).toBeNull();
  });

  test("the edit ends when its run leaves the queue, and says so", async () => {
    const { store, setRuns } = mounted();
    store.actions.editQueuedRun!("q1");
    store.actions.updateComposerDraft("something else");
    setRuns([{ id: "q1", status: "running" }, { id: "q2", status: "queued" }]);
    refreshProjection(store);
    expect(store.getState().queuedRunEdit).toBeNull();
    expect(store.getState().statusMessage).toBe("Queued message is no longer queued. Your unsaved edit was discarded.");
  });

  test("an edit chord on the latest queued message opens it; with an edit open it leaves the key alone", () => {
    const { store } = mounted();
    expect(store.actions.editLatestQueuedRun!(false)).toBe(true);
    expect(String(store.getState().queuedRunEdit?.runId)).toBe("q2");
    expect(store.actions.editLatestQueuedRun!(false)).toBe(false);
  });

  test("a guest's message cannot be edited", () => {
    const { store } = mounted({ queuedRuns: [queued("q1", { context: { version: 1, records: [], guest: { text: "hi" } } })] });
    store.actions.editQueuedRun!("q1");
    expect(store.getState().queuedRunEdit).toBeNull();
    expect(store.actions.editLatestQueuedRun!(false)).toBe(false);
  });

  test("an alternate save steers the saved run into the active run when the other action is steer (steerSavedRun)", async () => {
    const { store, services } = mounted({ canSendNow: false, canPromoteToSteer: true, activeRun: { id: "run-active", status: "running" } });
    store.actions.updateClientSettings!({ followUpBehavior: "queue" });
    const edits = recordCommand(services.commands, "editQueuedRun");
    const promote = recordCommand(services.commands, "promoteQueuedRun");
    store.actions.editQueuedRun!("q1");
    store.actions.saveQueuedRunEdit!("edited", { alternate: true });
    await flush();
    expect(edits).toHaveLength(1);
    expect(promote).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", queuedRunId: "q1", targetRunId: "run-active" } }]);
  });

  test("a plain save never steers", async () => {
    const { store, services } = mounted({ canSendNow: false, canPromoteToSteer: true, activeRun: { id: "run-active", status: "running" } });
    store.actions.updateClientSettings!({ followUpBehavior: "queue" });
    recordCommand(services.commands, "editQueuedRun");
    const promote = recordCommand(services.commands, "promoteQueuedRun");
    store.actions.editQueuedRun!("q1");
    store.actions.saveQueuedRunEdit!("edited");
    await flush();
    expect(promote).toEqual([]);
  });
});

describe("Move up / Move down (QueuedRunsControl `move`)", () => {
  test("writes queued-run.reorder with the destination, and shows why it failed", async () => {
    const { store, services } = mounted();
    const reorder = recordCommand(services.commands, "reorderQueuedRun");
    store.actions.moveQueuedRun!("q2", "q1");
    await flush();
    expect(reorder).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", runId: "q2", beforeRunId: "q1" } }]);
    recordCommand(services.commands, "reorderQueuedRun", () => Effect.fail(new Error("the server refused")));
    store.actions.moveQueuedRun!("q1", null);
    await flush();
    await flush();
    expect(store.getState().statusMessage).toBe("the server refused");
  });
});
