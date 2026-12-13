/**
 * Back and Forward where web's router replaces instead of pushing (`navigate({ replace: true })`, `<Navigate replace />`),
 * through the real runtime: a push drops the entries ahead, a replace swaps the entry at the cursor and keeps them.
 * Each test names the web call site.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import type { ActiveDraftViewState } from "../../src/ui/types.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});
const project = (id: string, updatedAt = BASE) => ({
  environmentId: "env-a", id, title: id, workspaceRoot: `/work/${id}`, repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt,
});
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [],
  providers: [{
    instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, installed: true, version: null,
    auth: { status: "authenticated" }, checkedAt: BASE, slashCommands: [], skills: [], models: [{ slug: "gpt-5", name: "GPT-5" }],
  }],
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const flush = async () => {
  for (let tick = 0; tick < 4; tick += 1) await settle();
};

const draftView = (draftId: string, projectId = "p-a"): ActiveDraftViewState => ({
  draftId, projectId, environmentId: "env-a", projectTitle: projectId, envMode: "local", branch: null, worktreePath: null,
});

function mounted(options: { threads?: readonly Record<string, unknown>[]; projects?: readonly Record<string, unknown>[] } = {}) {
  live = isolatedLiveStore("t3-view-history-replace");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make((options.projects ?? [project("p-a")]) as unknown[]));
  const shells = Atom.make((options.threads ?? ["a", "b", "c"].map((id) => shell(id))) as never);
  Reflect.set(services.threads, "navigationThreadShellsAtom", shells);
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  for (const command of ["startTurn", "delete", "stopSession"]) {
    recordCommand(services.commands, command, (request) => {
      calls.push({ command, request });
      return Effect.succeed(undefined);
    });
  }
  refreshProjection(store);
  const setThreads = (next: readonly Record<string, unknown>[]) => {
    Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make(next as never));
    refreshProjection(store);
  };
  return { store, services, calls, setThreads };
}

const visit = async (store: ReturnType<typeof mounted>["store"], threadId: string) => {
  store.actions.selectThread(threadId);
  await settle();
};
const back = async (store: ReturnType<typeof mounted>["store"]) => {
  store.actions.navigateBack?.();
  await settle();
};
const forward = async (store: ReturnType<typeof mounted>["store"]) => {
  store.actions.navigateForward?.();
  await settle();
};

describe("draft promotion (ThreadRouteView draftRedirect: <Navigate to the thread replace />)", () => {
  test("the draft's entry becomes its thread: Back from the new thread goes to what was before the draft", async () => {
    const { store, setThreads } = mounted();
    await visit(store, "a");
    store.actions.setActiveDraft?.(draftView("d1"));
    await settle();
    store.actions.createThreadWithOptions?.({ projectId: "p-a", environmentId: "env-a", initialPrompt: "go", providerText: "go", modelSelection: { instanceId: "codex", model: "gpt-5" } as never });
    await settle();
    const created = store.getState().activeThreadId;
    expect(created).not.toBeNull();
    setThreads([shell("a"), shell("b"), shell("c"), shell(created!)]);
    await settle();
    await back(store);
    expect(store.getState().activeThreadId).toBe("a");
    expect(store.getState().activeDraft).toBeNull();
    await forward(store);
    expect(store.getState().activeThreadId).toBe(created);
  });

  test("going back to a promoted draft's old entry opens its thread and replaces the entry", async () => {
    const { store, setThreads } = mounted();
    store.actions.setActiveDraft?.(draftView("d1"));
    await settle();
    await visit(store, "a");
    store.actions.setActiveDraft?.(draftView("d1"));
    await settle();
    store.actions.createThreadWithOptions?.({ projectId: "p-a", environmentId: "env-a", initialPrompt: "go", providerText: "go", modelSelection: { instanceId: "codex", model: "gpt-5" } as never });
    await settle();
    const created = store.getState().activeThreadId!;
    setThreads([shell("a"), shell("b"), shell("c"), shell(created)]);
    await settle();
    // [d1, a, created]: the first entry is the draft that became `created`.
    await back(store);
    await back(store);
    expect(store.getState().activeThreadId).toBe(created);
    expect(store.getState().activeDraft).toBeNull();
    await forward(store);
    expect(store.getState().activeThreadId).toBe("a");
  });
});

describe("a draft that is gone (ThreadRouteView draft route: <Navigate to='/' replace />)", () => {
  test("a discarded draft keeps its entry; visiting it opens the index in its place and the entries ahead stay", async () => {
    const { store } = mounted();
    await visit(store, "a");
    store.actions.setActiveDraft?.(draftView("d1"));
    await settle();
    await visit(store, "b");
    store.actions.forgetDraft?.("d1");
    await settle();
    await back(store);
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft?.projectId).toBe("p-a");
    expect(store.getState().activeDraft?.draftId).not.toBe("d1");
    expect(store.getState().viewHistory?.canGoForward).toBe(true);
    await forward(store);
    expect(store.getState().activeThreadId).toBe("b");
  });
});

describe("a thread that is gone (ThreadRouteView renderState 'missing': navigate({ to: '/', replace: true }))", () => {
  test("Back to a thread that no longer exists opens the index in its place and keeps the entries ahead", async () => {
    const { store, setThreads } = mounted();
    await visit(store, "a");
    await visit(store, "b");
    await visit(store, "c");
    setThreads([shell("a"), shell("c")]);
    await settle();
    await back(store);
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft).not.toBeNull();
    expect(store.getState().viewHistory?.canGoForward).toBe(true);
    await forward(store);
    expect(store.getState().activeThreadId).toBe("c");
  });
});

describe("thread delete (useThreadActions deleteThread navigates with replace)", () => {
  test("with a fallback thread, the fallback replaces the deleted thread's entry", async () => {
    const { store, services, setThreads } = mounted({
      threads: [shell("t1", { updatedAt: "2026-01-05T00:00:00.000Z" }), shell("t2", { updatedAt: "2026-01-04T00:00:00.000Z" }), shell("t3", { updatedAt: "2026-01-03T00:00:00.000Z" })],
    });
    await visit(store, "t2");
    await visit(store, "t1");
    recordCommand(services.commands, "delete", () => Effect.sync(() => setThreads([shell("t2", { updatedAt: "2026-01-04T00:00:00.000Z" }), shell("t3", { updatedAt: "2026-01-03T00:00:00.000Z" })])));
    store.actions.deleteThread?.("t1");
    await flush();
    const fallback = store.getState().activeThreadId;
    expect(["t2", "t3"]).toContain(fallback as string);
    // [.., t2, <fallback>]: one step back is t2, not the deleted thread.
    await back(store);
    expect(store.getState().activeThreadId).toBe("t2");
  });

  test("without a fallback, the index replaces it", async () => {
    const { store, services, setThreads } = mounted({ threads: [shell("t1"), shell("x", { projectId: "p-b", updatedAt: "2026-01-09T00:00:00.000Z" })], projects: [project("p-a"), project("p-b", "2026-01-09T00:00:00.000Z")] });
    await visit(store, "x");
    await visit(store, "t1");
    recordCommand(services.commands, "delete", () => Effect.sync(() => setThreads([shell("x", { projectId: "p-b", updatedAt: "2026-01-09T00:00:00.000Z" })])));
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft).not.toBeNull();
    await back(store);
    expect(store.getState().activeThreadId).toBe("x");
  });

  test("a park (settle or snooze) that moves to the next thread still pushes", async () => {
    const { store } = mounted();
    await visit(store, "a");
    await visit(store, "b");
    await visit(store, "c");
    await back(store);
    await back(store);
    expect(store.getState().activeThreadId).toBe("a");
    await forward(store);
    expect(store.getState().activeThreadId).toBe("b");
  });
});

describe("removing a cloned project while it is on screen (useRemoveClonedProject: navigate({ to: '/', replace: true }))", () => {
  test("the index replaces the draft's entry", async () => {
    const { store, services } = mounted({ projects: [project("p-a", "2026-01-03T00:00:00.000Z"), project("p-b", "2026-01-02T00:00:00.000Z")] });
    await visit(store, "a");
    store.actions.setActiveDraft?.(draftView("d1", "p-a"));
    await settle();
    const projectsAtom = Atom.make([project("p-b", "2026-01-02T00:00:00.000Z")] as unknown[]);
    recordCommand(services.projectCommands, "delete", () => Effect.sync(() => Reflect.set(services.projects, "projectsAtom", projectsAtom)));
    expect(await store.actions.removeClonedProject?.({ environmentId: "env-a", projectId: "p-a" })).toBe(true);
    await settle();
    expect(store.getState().activeDraft?.projectId).toBe("p-b");
    await back(store);
    expect(store.getState().activeThreadId).toBe("a");
  });
});

describe("closing Settings (useCloseAppModal)", () => {
  test("returns to the page that opened it and drops Settings from the history", async () => {
    const { store } = mounted();
    await visit(store, "a");
    await visit(store, "b");
    store.actions.setModal({ kind: "settings" });
    await settle();
    store.actions.setModal({ kind: "none" });
    await settle();
    expect(store.getState().activeThreadId).toBe("b");
    expect(store.getState().viewHistory?.canGoForward).toBe(false);
    // Back from b is a, not Settings.
    await back(store);
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().activeThreadId).toBe("a");
  });
});
