/**
 * Thread groups and the bulk operations through the real runtime (`createLiveTuiStore`) with recorded commands. Each
 * test names the web call site it mirrors: `components/ThreadGroupDialog.tsx` (`useSetThreadGroups`, the dialog's
 * `apply`), `components/Sidebar.tsx` (`pinThreadGroup`, the group heading's callbacks, `snoozeThreads`,
 * `handleMultiSelectContextMenu`) and `lib/draftThreadGroup.ts` (`draftSendGroup`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const GROUP = { id: "g1", name: "Auth work" };

const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});

const project = (environmentId: string, id: string) => ({
  environmentId, id, title: id, workspaceRoot: `/work/${id}`, repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
});

const config = (threadGroupsEnabled = true) => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: { ...DEFAULT_SERVER_SETTINGS, threadGroupsEnabled }, keybindings: [], issues: [], providers: [],
});

const COMMANDS = [
  "setGroup", "pin", "unpin", "settle", "unsettle", "snooze", "unsnooze", "delete", "markUnread", "regenerateTitle",
  "stopSession", "visit", "startTurn", "create",
] as const;

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const flush = async () => {
  for (let tick = 0; tick < 6; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function mounted(options: {
  readonly permissions?: readonly string[];
  readonly threads?: readonly Record<string, unknown>[];
  readonly replies?: Partial<Record<(typeof COMMANDS)[number], (request: any) => Effect.Effect<unknown, unknown>>>;
} = {}) {
  live = isolatedLiveStore("t3-thread-groups");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config(), "env-b": config() }, options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.server, "threadGroupsEnabledAtom", () => Atom.make(true));
  Reflect.set(services.projects, "projectsAtom", Atom.make([project("env-a", "p-a"), project("env-b", "p-b")] as unknown[]));
  Reflect.set(
    services.threads,
    "navigationThreadShellsAtom",
    Atom.make((options.threads ?? [shell("t1", { group: GROUP }), shell("t2", { group: GROUP }), shell("t3")]) as never),
  );
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  for (const command of COMMANDS) {
    recordCommand(services.commands, command, (request) => {
      calls.push({ command, request });
      return options.replies?.[command]?.(request) ?? Effect.succeed(undefined);
    });
  }
  refreshProjection(store);
  const sent = (command: string) => calls.filter((call) => call.command === command);
  const status = () => store.getState().statusMessage;
  return { store, services, calls, sent, status };
}

describe("thread.group.set (useSetThreadGroups, ThreadGroupDialog.tsx)", () => {
  test("each change is a thread.group.set on the thread's own environment with its expectedGroup", async () => {
    const { store, sent } = mounted({
      threads: [shell("t1", { group: GROUP }), shell("tb", { environmentId: "env-b", projectId: "p-b" })],
    });
    await store.actions.setThreadGroups?.([
      { threadId: "t1", group: { id: "g2", name: "Search" }, expectedGroup: GROUP },
      { threadId: "tb", group: { id: "g2", name: "Search" }, expectedGroup: null },
    ]);
    expect(sent("setGroup").map((call) => call.request)).toEqual([
      { environmentId: "env-a", input: { threadId: "t1", group: { id: "g2", name: "Search" }, expectedGroup: GROUP } },
      { environmentId: "env-b", input: { threadId: "tb", group: { id: "g2", name: "Search" }, expectedGroup: null } },
    ]);
  });

  test("Remove from group sends group: null", async () => {
    const { store, sent } = mounted();
    await store.actions.setThreadGroups?.([{ threadId: "t1", group: null, expectedGroup: GROUP }]);
    expect(sent("setGroup")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", group: null, expectedGroup: GROUP } });
  });

  test("a read-only connection sends nothing and says some threads could not be updated", async () => {
    const { store, sent, status } = mounted({ permissions: [] });
    await store.actions.setThreadGroups?.([{ threadId: "t1", group: null, expectedGroup: GROUP }]);
    expect(sent("setGroup")).toHaveLength(0);
    expect(status()).toBe("Some threads could not be updated: This connection cannot change threads or projects.");
  });

  test("one failed thread reports 'Some threads could not be updated' with the server's message; the others still write", async () => {
    const { store, sent, status } = mounted({
      replies: { setGroup: (request) => (request.input.threadId === "t1" ? Effect.fail(new Error("group moved")) : Effect.succeed(undefined)) },
    });
    await store.actions.setThreadGroups?.([
      { threadId: "t1", group: null, expectedGroup: GROUP },
      { threadId: "t2", group: null, expectedGroup: GROUP },
    ]);
    expect(sent("setGroup")).toHaveLength(2);
    expect(status()).toBe("Some threads could not be updated: group moved");
  });

  test("Ungroup threads asks, then clears the group of every member, archived ones too (ThreadGroupDialog apply)", async () => {
    const { store, sent } = mounted({
      threads: [shell("t1", { group: GROUP }), shell("t2", { group: GROUP, archivedAt: BASE }), shell("t3")],
    });
    const done = store.actions.dissolveThreadGroup?.(GROUP);
    await flush();
    expect(store.getState().modal).toMatchObject({ kind: "confirm", title: "Ungroup threads", message: "Threads stay in their current lists.", confirmLabel: "Ungroup threads" });
    expect(sent("setGroup")).toHaveLength(0);
    const confirmId = (store.getState().modal as { confirmId: string }).confirmId;
    store.actions.resolveConfirm?.(confirmId, true);
    await done;
    expect(sent("setGroup").map((call) => call.request.input)).toEqual([
      { threadId: "t1", group: null, expectedGroup: GROUP },
      { threadId: "t2", group: null, expectedGroup: GROUP },
    ]);
  });

  test("declining the Ungroup confirmation writes nothing", async () => {
    const { store, sent } = mounted();
    const done = store.actions.dissolveThreadGroup?.(GROUP);
    await flush();
    store.actions.resolveConfirm?.((store.getState().modal as { confirmId: string }).confirmId, false);
    await done;
    expect(sent("setGroup")).toHaveLength(0);
  });

  test("Rename group sets the new name on every member under the same id (ThreadGroupDialog rename)", async () => {
    const { store, sent } = mounted();
    store.actions.openThreadGroupDialog?.({ kind: "rename", group: GROUP });
    const modal = store.getState().modal;
    expect(modal.kind).toBe("thread-group-dialog");
    if (modal.kind !== "thread-group-dialog") return;
    expect(modal.session.name).toBe("Auth work");
    await store.actions.submitThreadGroupDialog?.(modal.session, { id: GROUP.id, name: "Login" });
    expect(sent("setGroup").map((call) => call.request.input)).toEqual([
      { threadId: "t1", group: { id: "g1", name: "Login" }, expectedGroup: GROUP },
      { threadId: "t2", group: { id: "g1", name: "Login" }, expectedGroup: GROUP },
    ]);
    expect(store.getState().modal.kind).toBe("none");
  });

  test("Add to group keeps the group each thread had when the dialog opened as its expectedGroup", async () => {
    const { store, sent } = mounted();
    store.actions.openThreadGroupDialog?.({ kind: "add", threadIds: ["t1", "t3"] });
    const modal = store.getState().modal;
    if (modal.kind !== "thread-group-dialog") throw new Error("no dialog");
    await store.actions.submitThreadGroupDialog?.(modal.session, { id: "g9", name: "New" });
    expect(sent("setGroup").map((call) => call.request.input)).toEqual([
      { threadId: "t1", group: { id: "g9", name: "New" }, expectedGroup: GROUP },
      { threadId: "t3", group: { id: "g9", name: "New" }, expectedGroup: null },
    ]);
  });

  test("a read-only connection cannot open the Rename dialog (Sidebar onEdit > checkThreadOperations)", () => {
    const { store, status } = mounted({ permissions: [] });
    store.actions.openThreadGroupDialog?.({ kind: "rename", group: GROUP });
    expect(store.getState().modal.kind).toBe("none");
    expect(status()).toBe("Thread action unavailable: This connection cannot change one or more selected threads.");
  });

  test("threadGroupsEnabled reads the environment's Thread groups setting", () => {
    const { store } = mounted();
    expect(store.actions.threadGroupsEnabled?.("env-a")).toBe(true);
  });
});

describe("group heading actions (Sidebar.tsx pinThreadGroup, onSettle, onWake, onSnooze)", () => {
  test("Pin group pins the last thread first, so the first ends on top (pinThreadGroup)", async () => {
    const { store, sent } = mounted();
    await store.actions.pinThreadGroup?.(["t1", "t2"], true, GROUP.name);
    await flush();
    expect(sent("pin").map((call) => call.request.input.threadId)).toEqual(["t2", "t1"]);
  });

  test("Unpin group asks once for the group, then unpins every member (requestThreadGroupUnpinConfirmation)", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { group: GROUP, pinnedAt: BASE }), shell("t2", { group: GROUP, pinnedAt: BASE })] });
    store.actions.updateClientSettings?.({ confirmThreadUnpin: true });
    const done = store.actions.pinThreadGroup?.(["t1", "t2"], false, GROUP.name);
    await flush();
    expect(store.getState().modal).toMatchObject({
      kind: "confirm",
      message: `Unpin group "Auth work"?\nThis will move the group's threads out of your pinned section.`,
    });
    store.actions.resolveConfirm?.((store.getState().modal as { confirmId: string }).confirmId, true);
    await done;
    await flush();
    expect(sent("unpin").map((call) => call.request.input.threadId)).toEqual(["t1", "t2"]);
  });

  test("Unpin group without the confirmation setting unpins at once", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { group: GROUP, pinnedAt: BASE })] });
    store.actions.updateClientSettings?.({ confirmThreadUnpin: false });
    await store.actions.pinThreadGroup?.(["t1"], false, GROUP.name);
    await flush();
    expect(sent("unpin")).toHaveLength(1);
  });

  test("Settle group settles every member; Reopen group un-settles them (onSettle)", async () => {
    const { store, sent } = mounted();
    store.actions.settleThreadGroup?.(["t1", "t2"], false);
    await flush();
    expect(sent("settle").map((call) => call.request.input.threadId).sort()).toEqual(["t1", "t2"]);
    store.actions.settleThreadGroup?.(["t1", "t2"], true);
    await flush();
    expect(sent("unsettle").map((call) => call.request)).toEqual([
      { environmentId: "env-a", input: { threadId: "t1", reason: "user" } },
      { environmentId: "env-a", input: { threadId: "t2", reason: "user" } },
    ]);
  });

  test("Wake group unsnoozes every member (onWake)", async () => {
    const { store, sent } = mounted();
    store.actions.wakeThreads?.(["t1", "t2"]);
    await flush();
    expect(sent("unsnooze").map((call) => call.request.input.threadId)).toEqual(["t1", "t2"]);
  });

  test("a connection that denies the operate scope gets one notice and no writes (checkThreadOperations)", async () => {
    const { store, sent, status } = mounted({ permissions: [] });
    store.actions.settleThreadGroup?.(["t1", "t2"], false);
    store.actions.wakeThreads?.(["t1"]);
    await flush();
    expect(sent("settle")).toHaveLength(0);
    expect(sent("unsnooze")).toHaveLength(0);
    expect(status()).toBe("Thread action unavailable: This connection cannot change one or more selected threads.");
  });

  test("Snooze group snoozes every member until the picked time (snoozeThreads > performSnooze)", async () => {
    const { store, sent } = mounted();
    const until = new Date(Date.now() + 3_600_000).toISOString();
    await store.actions.snoozeThreads?.(["t1", "t2"], until);
    expect(sent("snooze").map((call) => call.request)).toEqual([
      { environmentId: "env-a", input: { threadId: "t1", snoozedUntil: until } },
      { environmentId: "env-a", input: { threadId: "t2", snoozedUntil: until } },
    ]);
  });

  test("failed snoozes are one notice: 'Failed to snooze N threads' when some succeeded, else 'Failed to snooze threads'", async () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const some = mounted({ replies: { snooze: (request) => (request.input.threadId === "t1" ? Effect.fail(new Error("nope")) : Effect.succeed(undefined)) } });
    await some.store.actions.snoozeThreads?.(["t1", "t2"], until);
    expect(some.status()).toBe("Failed to snooze 1 thread: nope");
    live?.cleanup();
    const all = mounted({ replies: { snooze: () => Effect.fail(new Error("offline")) } });
    await all.store.actions.snoozeThreads?.(["t1", "t2"], until);
    expect(all.status()).toBe("Failed to snooze threads: offline");
  });
});

describe("bulk menu actions (Sidebar.tsx handleMultiSelectContextMenu)", () => {
  test("Settle (N) settles the unsettled threads of the selection together", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), shell("t2", { settledOverride: "settled", settledAt: BASE }), shell("t3")] });
    store.actions.settleThreads?.(["t1", "t2", "t3"]);
    await flush();
    expect(sent("settle").map((call) => call.request.input.threadId).sort()).toEqual(["t1", "t3"]);
  });

  test("Unpin (N) asks about each pinned thread in turn, then unpins it", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { pinnedAt: BASE }), shell("t2", { pinnedAt: BASE }), shell("t3")] });
    store.actions.updateClientSettings?.({ confirmThreadUnpin: true });
    const done = store.actions.unpinThreads?.(["t1", "t2", "t3"]);
    await flush();
    expect(store.getState().modal).toMatchObject({ kind: "confirm", message: `Unpin thread "Thread t1"?\nThis will move the thread out of your pinned section.` });
    store.actions.resolveConfirm?.((store.getState().modal as { confirmId: string }).confirmId, true);
    await flush();
    store.actions.resolveConfirm?.((store.getState().modal as { confirmId: string }).confirmId, false);
    await done;
    await flush();
    expect(sent("unpin").map((call) => call.request.input.threadId)).toEqual(["t1"]);
  });

  test("Regenerate titles sends thread.regenerateTitle for each thread without one under way, and reports a kept title", async () => {
    const { store, sent, status } = mounted({
      threads: [shell("t1"), shell("t2", { titleRegeneration: { startedAt: BASE } }), shell("t3")],
      replies: { regenerateTitle: () => Effect.succeed({ status: "unchanged" }) },
    });
    await store.actions.regenerateThreadTitles?.(["t1", "t2", "t3"]);
    expect(sent("regenerateTitle").map((call) => call.request)).toEqual([
      { environmentId: "env-a", input: { threadId: "t1" } },
      { environmentId: "env-a", input: { threadId: "t3" } },
    ]);
    expect(status()).toBe("Titles kept: The current titles already fit these threads.");
  });

  test("a failed regeneration reports 'Failed to regenerate N of M thread titles'", async () => {
    const { store, status } = mounted({
      replies: { regenerateTitle: (request) => (request.input.threadId === "t1" ? Effect.succeed({ status: "failed", message: "model off" }) : Effect.succeed({ status: "updated" })) },
    });
    await store.actions.regenerateThreadTitles?.(["t1", "t2"]);
    expect(status()).toBe("Failed to regenerate 1 of 2 thread titles: model off");
  });

  test("Mark unread (N) sends thread.markUnread for each thread", async () => {
    const { store, sent } = mounted();
    store.actions.markThreadsUnread?.(["t1", "t3"]);
    await flush();
    expect(sent("markUnread").map((call) => call.request.input.threadId)).toEqual(["t1", "t3"]);
  });

  test("Delete (N) asks once, then deletes each thread in turn and reports the keys deleted", async () => {
    const { store, sent } = mounted();
    store.actions.updateClientSettings?.({ confirmThreadDelete: true });
    const done = store.actions.deleteThreads?.(["t1", "t2"]);
    await flush();
    expect(store.getState().modal).toMatchObject({
      kind: "confirm",
      title: "Delete 2 threads?",
      message: "This permanently clears conversation history for these threads.",
      destructive: true,
    });
    expect(sent("delete")).toHaveLength(0);
    store.actions.resolveConfirm?.((store.getState().modal as { confirmId: string }).confirmId, true);
    const deleted = await done;
    expect(sent("delete").map((call) => call.request)).toEqual([
      { environmentId: "env-a", input: { threadId: "t1" } },
      { environmentId: "env-a", input: { threadId: "t2" } },
    ]);
    expect([...(deleted ?? [])].sort()).toEqual(["env-a:t1", "env-a:t2"]);
  });

  test("declining the delete confirmation deletes nothing", async () => {
    const { store, sent } = mounted();
    store.actions.updateClientSettings?.({ confirmThreadDelete: true });
    const done = store.actions.deleteThreads?.(["t1", "t2"]);
    await flush();
    store.actions.resolveConfirm?.((store.getState().modal as { confirmId: string }).confirmId, false);
    expect([...((await done) ?? [])]).toEqual([]);
    expect(sent("delete")).toHaveLength(0);
  });

  test("a failed delete is one 'Failed to delete threads' notice; the others are still deleted", async () => {
    const { store, sent, status } = mounted({
      replies: { delete: (request) => (request.input.threadId === "t1" ? Effect.fail(new Error("locked")) : Effect.succeed(undefined)) },
    });
    store.actions.updateClientSettings?.({ confirmThreadDelete: false });
    const deleted = await store.actions.deleteThreads?.(["t1", "t2"]);
    expect(sent("delete")).toHaveLength(2);
    expect([...(deleted ?? [])]).toEqual(["env-a:t2"]);
    expect(status()).toBe("Failed to delete threads: locked");
  });
});

describe("New thread in group (useHandleNewThread group option, draftSendGroup)", () => {
  test("the draft joins the group: the first send's thread.create carries the group under its current name", async () => {
    const { store, sent } = mounted({
      threads: [shell("t1", { group: { id: "g1", name: "Auth work (renamed)" } })],
    });
    store.actions.startThreadInGroup?.({ environmentId: "env-a", projectId: "p-a" }, GROUP);
    expect(store.getState().activeDraft).toMatchObject({ projectId: "p-a", group: GROUP });
    store.actions.createThreadWithOptions?.({ projectId: "p-a", environmentId: "env-a", initialPrompt: "hello", modelSelection: { instanceId: "codex", model: "gpt-5" } as never });
    await flush();
    const request = sent("startTurn")[0]?.request ?? sent("create")[0]?.request;
    const created = request.input.bootstrap?.createThread ?? request.input;
    expect(created.group).toEqual({ id: "g1", name: "Auth work (renamed)" });
  });

  test("a group draft reopened from its draft row (setActiveDraft with the group) still sends into the group", async () => {
    const { store, sent } = mounted();
    store.actions.setActiveDraft?.({ draftId: "dg", projectId: "p-a", environmentId: "env-a", projectTitle: "p-a", envMode: "local", branch: null, worktreePath: null, group: GROUP });
    store.actions.createThreadWithOptions?.({ projectId: "p-a", environmentId: "env-a", initialPrompt: "hello", modelSelection: { instanceId: "codex", model: "gpt-5" } as never });
    await flush();
    const request = sent("startTurn")[0]?.request ?? sent("create")[0]?.request;
    expect((request.input.bootstrap?.createThread ?? request.input).group).toEqual(GROUP);
  });

  test("an ordinary draft sends no group", async () => {
    const { store, sent } = mounted();
    store.actions.openDraftThread?.("p-a");
    store.actions.createThreadWithOptions?.({ projectId: "p-a", environmentId: "env-a", initialPrompt: "hello", modelSelection: { instanceId: "codex", model: "gpt-5" } as never });
    await flush();
    const request = sent("startTurn")[0]?.request ?? sent("create")[0]?.request;
    const created = request.input.bootstrap?.createThread ?? request.input;
    expect(created.group).toBeUndefined();
  });
});

void AsyncResult;

describe("what ends the sidebar selection (Sidebar.tsx navigateToThread; useThreadActions' fallback goes through the router)", () => {
  const trio = [shell("t1", { updatedAt: "2026-01-03T00:00:00.000Z" }), shell("t2", { updatedAt: "2026-01-02T00:00:00.000Z" })];

  test("the fallback after deleting the open thread keeps the selection", async () => {
    const { store } = mounted({ threads: trio });
    store.actions.updateClientSettings?.({ confirmThreadDelete: false });
    store.actions.selectThread("t1");
    const before = (store.getState().sidebarNavigations ?? 0);
    await store.actions.deleteThreads?.(["t1"]);
    await flush();
    expect(store.getState().activeThreadId).toBe("t2");
    expect((store.getState().sidebarNavigations ?? 0)).toBe(before);
  });

  test("settling the open thread and moving on to the next thread ends it (planForwardNavigation > navigateToThread)", async () => {
    const { store, services } = mounted({ threads: trio });
    recordCommand(services.commands, "settle", () => Effect.sync(() => {
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1", { settledOverride: "settled", settledAt: BASE }), trio[1]] as never));
      refreshProjection(store);
    }));
    store.actions.selectThread("t1");
    const before = (store.getState().sidebarNavigations ?? 0);
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(store.getState().activeThreadId).toBe("t2");
    expect((store.getState().sidebarNavigations ?? 0)).toBe(before + 1);
  });

  test("a park that ends in a new draft keeps it", async () => {
    const { store, services } = mounted({ threads: [shell("t1")] });
    recordCommand(services.commands, "settle", () => Effect.sync(() => {
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1", { settledOverride: "settled", settledAt: BASE })] as never));
      refreshProjection(store);
    }));
    store.actions.selectThread("t1");
    const before = (store.getState().sidebarNavigations ?? 0);
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(store.getState().activeDraft).not.toBeNull();
    expect((store.getState().sidebarNavigations ?? 0)).toBe(before);
  });
});
