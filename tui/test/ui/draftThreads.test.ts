import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import {
  createDraftThreadStore,
  type DraftThreadPromotionInput,
} from "../../src/state/draftThreads.ts";

function makeStore() {
  const registry = AtomRegistry.make();
  let draft = 0;
  let thread = 0;
  const store = createDraftThreadStore(registry, {
    now: () => new Date("2026-12-05T12:00:00.000Z"),
    makeDraftId: () => `draft-${++draft}`,
    makeThreadId: () => `thread-${++thread}` as never,
    defaultRuntimeMode: "approval-required",
  });
  return { registry, store };
}

describe("draft-first thread lifecycle", () => {
  test("opening a new thread creates a local draft without calling createThreadWithOptions", async () => {
    const { registry, store } = makeStore();
    const creates: DraftThreadPromotionInput[] = [];
    const draft = await Effect.runPromise(
      store.openDraft({ projectId: "p1", environmentId: "env", initialPrompt: "seed" }),
    );
    expect(draft.draftId).toBe("draft-1");
    expect(draft.threadId).toBe("thread-1" as never);
    expect(creates).toEqual([]);
    expect(registry.get(store.sessionsAtom)).toHaveLength(1);
    registry.dispose();
  });

  test("an empty draft for the same project/environment is reused instead of duplicated", async () => {
    const { registry, store } = makeStore();
    const first = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env" }));
    const reused = await Effect.runPromise(
      store.openDraft({ projectId: "p1", environmentId: "env", branch: "feature" }),
    );
    expect(reused.draftId).toBe(first.draftId);
    expect(reused.threadId).toBe(first.threadId);
    expect(reused.branch).toBe("feature");
    expect(registry.get(store.sessionsAtom)).toHaveLength(1);

    await Effect.runPromise(store.setDraftPrompt(first.draftId, "user text"));
    const second = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env" }));
    expect(second.draftId).not.toBe(first.draftId);
    expect(registry.get(store.sessionsAtom)).toHaveLength(2);
    registry.dispose();
  });

  test("configuring project, branch, worktree, model, runtime, and interaction mode updates the draft", async () => {
    const { store } = makeStore();
    const draft = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env" }));
    const modelSelection = { instanceId: "codex", model: "gpt-5.4" } as never;
    const configured = await Effect.runPromise(
      store.configureDraft(draft.draftId, {
        projectId: "p2",
        environmentId: "env-remote",
        branch: "feature/search",
        worktreePath: "/worktrees/feature-search",
        modelSelection,
        runtimeMode: "auto-accept-edits",
        interactionMode: "plan",
      }),
    );
    expect(configured).toMatchObject({
      projectId: "p2",
      environmentId: "env-remote",
      branch: "feature/search",
      worktreePath: "/worktrees/feature-search",
      envMode: "worktree",
      modelSelection,
      runtimeMode: "auto-accept-edits",
      interactionMode: "plan",
    });
  });

  test("submitting the first prompt promotes with the exact configured context and retires the draft", async () => {
    const { registry, store } = makeStore();
    const draft = await Effect.runPromise(
      store.openDraft({
        projectId: "p1",
        environmentId: "env",
        branch: "topic",
        worktreePath: "/worktrees/topic",
        envMode: "worktree",
        startFromOrigin: true,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        modelSelection: { instanceId: "claude", model: "claude-opus-5-5" } as never,
      }),
    );
    const calls: DraftThreadPromotionInput[] = [];
    const result = await Effect.runPromise(
      store.promoteDraftToThread(draft.draftId, "implement search", (input) => {
        calls.push(input);
        return Effect.succeed("created");
      }),
    );
    expect(result).toBe("created");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      draftId: draft.draftId,
      threadId: draft.threadId,
      projectId: "p1",
      environmentId: "env",
      branch: "topic",
      worktreePath: "/worktrees/topic",
      envMode: "worktree",
      startFromOrigin: true,
      runtimeMode: "approval-required",
      interactionMode: "plan",
      initialPrompt: "implement search",
      modelSelection: { instanceId: "claude", model: "claude-opus-5-5" },
    });
    expect(registry.get(store.draftAtom(draft.draftId))).toBeNull();
    expect(registry.get(store.sessionsAtom)).toEqual([]);
    expect(registry.get(store.promotionsAtom)[draft.draftId]).toEqual(calls[0]);
    registry.dispose();
  });

  test("a failed promotion keeps the draft active for retry", async () => {
    const { registry, store } = makeStore();
    const draft = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env" }));
    const error = new Error("offline");
    const exit = await Effect.runPromiseExit(
      store.promoteDraftToThread(draft.draftId, "hello", () => Effect.fail(error)),
    );
    expect(exit._tag).toBe("Failure");
    expect(registry.get(store.draftAtom(draft.draftId))?.status).toBe("active");
    registry.dispose();
  });
});
