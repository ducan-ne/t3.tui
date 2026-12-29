/**
 * `state/queuedRuns.ts` on its own: web's `canSendRun`, the context a saved edit keeps, and the controller's
 * edges that the runtime wiring tests do not reach (a blocked edit, a save in flight, typing during a save).
 */
import { describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import {
  canSendQueuedRun,
  createQueuedRuns,
  queuedRunEditComposerKey,
  queuedRunEditContext,
  type QueuedRunsDependencies,
} from "../../src/state/queuedRuns.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";

const workflow = (overrides: Record<string, unknown> = {}) =>
  ({ activeRun: null, queuedRuns: [], isHeld: false, canPromoteToSteer: false, promoteSkipsCompaction: false, canSendNow: false, ...overrides }) as never;

describe("canSendQueuedRun (QueuedRunsControl canSendRun)", () => {
  const plain = { startsOwnTurn: false, stopBlocksPromotion: false };
  test("an idle thread can send anything it holds", () => {
    expect(canSendQueuedRun(workflow({ canSendNow: true }), { startsOwnTurn: true, stopBlocksPromotion: true })).toBe(true);
  });
  test("a steerable active run takes a plain message, not one that Stop blocked", () => {
    const steerable = workflow({ canPromoteToSteer: true, activeRun: { id: "r" } });
    expect(canSendQueuedRun(steerable, plain)).toBe(true);
    expect(canSendQueuedRun(steerable, { startsOwnTurn: false, stopBlocksPromotion: true })).toBe(false);
  });
  test("a message that needs its own turn steers only by skipping a compaction", () => {
    const own = { startsOwnTurn: true, stopBlocksPromotion: false };
    expect(canSendQueuedRun(workflow({ canPromoteToSteer: true }), own)).toBe(false);
    expect(canSendQueuedRun(workflow({ canPromoteToSteer: true, promoteSkipsCompaction: true }), own)).toBe(true);
  });
  test("a thread that can neither start nor steer sends nothing, and no workflow sends nothing", () => {
    expect(canSendQueuedRun(workflow(), plain)).toBe(false);
    expect(canSendQueuedRun(null, plain)).toBe(false);
  });
});

describe("queuedRunEditContext (submitQueuedRunEdit keptRecords)", () => {
  const reference = (kind: "thread" | "environment", contextId: string) =>
    T3Shared.ComposerContextReferences.formatComposerContextReference({ kind, contextId: contextId as never, label: contextId });
  const context = {
    version: 1,
    records: [
      { kind: "terminal", contextId: "terminal-1" },
      { kind: "thread", contextId: "thread-kept" },
      { kind: "thread", contextId: "thread-gone" },
      { kind: "environment", contextId: "environment-kept" },
      { kind: "environment", contextId: "environment-gone" },
    ],
  } as never;

  test("keeps every record but the thread and machine mentions the edited text dropped", () => {
    const text = `a ${reference("thread", "thread-kept")} b ${reference("environment", "environment-kept")}`;
    expect(queuedRunEditContext(context, text, text)).toEqual({
      version: 1,
      records: [
        { kind: "terminal", contextId: "terminal-1" },
        { kind: "thread", contextId: "thread-kept" },
        { kind: "environment", contextId: "environment-kept" },
      ] as never,
    });
  });

  test("a terminal, review-comment, preview or element chip removed from the text is dropped, with its screenshot's link", () => {
    const chip = (kind: string, contextId: string) =>
      T3Shared.ComposerContextReferences.formatComposerContextReference({ kind: kind as never, contextId: contextId as never, label: contextId });
    const records = [
      { kind: "terminal", contextId: "terminal-1" },
      { kind: "review-comment", contextId: "review-1" },
      { kind: "preview-annotation", contextId: "preview-1", screenshotContextId: "image-1" },
      { kind: "image", contextId: "image-1" },
      { kind: "element", contextId: "element-1" },
      { kind: "file", contextId: "file-never-referenced" },
    ] as never;
    const original = [chip("terminal", "terminal-1"), chip("review-comment", "review-1"), chip("element", "element-1"), chip("preview-annotation", "preview-1")].join(" ");
    expect(queuedRunEditContext({ version: 1, records } as never, chip("preview-annotation", "preview-1"), original).records.map((record) => record.contextId)).toEqual(
      ["preview-1", "image-1", "file-never-referenced"] as never,
    );
    // A record the message never showed inline cannot have been removed.
    expect(queuedRunEditContext({ version: 1, records } as never, "plain", "plain").records).toHaveLength(6);
  });

  test("a message with no context saves an empty one", () => {
    expect(queuedRunEditContext(undefined, "text", "text")).toEqual({ version: 1, records: [] });
  });

  test("an edit has its own composer draft key, per thread and run", () => {
    expect(queuedRunEditComposerKey("t1", "r1")).not.toBe("t1");
    expect(queuedRunEditComposerKey("t1", "r1")).not.toBe(queuedRunEditComposerKey("t1", "r2"));
    expect(queuedRunEditComposerKey("t1", "r1")).not.toBe(queuedRunEditComposerKey("t2", "r1"));
  });
});

/** A controller over fake commands; `commandReply` answers every command, `release` lets a held one finish. */
function controller(options: { workflow?: unknown; openQuestions?: number; mode?: string } = {}) {
  const registry = AtomRegistry.make();
  const thread = { environmentId: "env-a", id: "thread-a" } as never;
  const requests: Array<{ readonly name: string; readonly request: unknown }> = [];
  const notices: string[] = [];
  let release: () => void = () => undefined;
  let hold = false;
  const command = (name: string) => ({
    run: (_registry: unknown, request: unknown) => {
      requests.push({ name, request });
      return hold
        ? Effect.callback<unknown>((done) => {
            release = () => done(Effect.succeed({}));
          })
        : Effect.succeed({});
    },
  });
  const state = {
    workflow: (options.workflow ?? workflow({
      canSendNow: true,
      queuedRuns: [
        { run: { id: "q1" }, text: "one", attachments: [], messageId: "m1", stopBlocksPromotion: false, startsOwnTurn: false },
        { run: { id: "q2" }, text: "two", attachments: [], messageId: "m2", stopBlocksPromotion: false, startsOwnTurn: false },
      ],
    })) as never,
  };
  const deps: QueuedRunsDependencies = {
    registry,
    commands: {
      resumeThreadQueue: command("resume"),
      promoteQueuedRun: command("promote"),
      cancelQueuedRun: command("cancel"),
      reorderQueuedRun: command("cancel"),
      editQueuedRun: command("edit"),
    },
    run: async (cmd, request) => {
      const exit = await Effect.runPromiseExit((cmd as never as { run: (r: unknown, q: unknown) => Effect.Effect<unknown> }).run(registry, request));
      return exit._tag === "Success" ? { _tag: "Success", value: exit.value as never } : { _tag: "Failure", cause: exit.cause };
    },
    activeThread: () => thread,
    readWorkflow: () => state.workflow,
    snapshotAtom: () => Atom.make(null),
    statusAtom: () => Atom.make("ready"),
    runsAtom: () => Atom.make([{ id: "q1", status: "queued" }, { id: "q2", status: "queued" }] as never) as never,
    openQuestionCount: () => options.openQuestions ?? 0,
    dispatchMode: () => options.mode ?? "queue",
    notify: (message) => notices.push(message),
    publishBusy: () => undefined,
  };
  return {
    queuedRuns: createQueuedRuns(deps),
    requests,
    notices,
    registry,
    hold: () => {
      hold = true;
    },
    release: () => release(),
    state,
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("the edit controller", () => {
  test("an open question blocks opening a queued message, and says why", () => {
    const { queuedRuns, notices } = controller({ openQuestions: 1 });
    expect(queuedRuns.beginEdit("q1")).toBe(false);
    expect(queuedRuns.editLatest(false)).toBe(false);
    expect(notices).toEqual(["Answer the question to edit queued messages"]);
  });

  test("a held edit chord takes the key but opens nothing", () => {
    const { queuedRuns, registry } = controller();
    expect(queuedRuns.editLatest(true)).toBe(true);
    expect(registry.get(queuedRuns.editsAtom)).toEqual({});
    expect(queuedRuns.editLatest(false)).toBe(true);
    expect(Object.keys(registry.get(queuedRuns.editsAtom))).toHaveLength(1);
  });

  test("a second save while one is in flight is dropped", async () => {
    const { queuedRuns, requests, hold, release } = controller();
    hold();
    queuedRuns.beginEdit("q1");
    const first = queuedRuns.save("one edited");
    await queuedRuns.save("one edited again");
    release();
    await first;
    expect(requests.filter((entry) => entry.name === "edit")).toHaveLength(1);
  });

  test("typing during a save keeps the edit open and says to save again", async () => {
    const { queuedRuns, notices, hold, release, registry } = controller();
    hold();
    queuedRuns.beginEdit("q1");
    const saving = queuedRuns.save("first words");
    queuedRuns.noteDraft("first words and more");
    release();
    await saving;
    expect(notices).toEqual(["The earlier edit was saved. Review your newer changes and save again."]);
    expect(Object.keys(registry.get(queuedRuns.editsAtom))).toHaveLength(1);
  });

  test("Cancel edit with no edit open does nothing", async () => {
    const { queuedRuns, requests } = controller();
    queuedRuns.cancelEdit();
    await flush();
    expect(requests).toEqual([]);
  });
});
