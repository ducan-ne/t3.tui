/**
 * Thread operations through the real runtime (`createLiveTuiStore`) with recorded commands. Each test names the web
 * call site it mirrors: `hooks/useThreadActions.ts` (`archiveThread`, `deleteThread`, `settleThread`, `unsettleThread`,
 * `snoozeThread`, `unsnoozeThread`, `sendPin`, `unpinThread`, `setThreadAutoSettle`, `useAcknowledgeThreadWoke`,
 * `runUndoPlan`), `hooks/useThreadActionMenu.ts` (regenerate, turn into project, operate gate) and `components/Sidebar.tsx`
 * (`attemptSettle`, `performSnooze`, `commitRename`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import { AsyncResult } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS, T3Shared } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const PAST = "2026-01-02T00:00:00.000Z";

const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});

const project = (overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE, ...overrides,
});

const config = (capabilities: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [], ...extra,
});

const COMMANDS = [
  "archive", "unarchive", "delete", "settle", "unsettle", "snooze", "unsnooze", "pin", "unpin", "setAutoSettle",
  "markUnread", "visit", "stopSession", "updateMetadata", "regenerateTitle", "reorderActive",
] as const;

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const flush = async () => {
  for (let tick = 0; tick < 4; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function mounted(options: {
  readonly permissions?: readonly string[];
  readonly capabilities?: Record<string, unknown>;
  readonly configExtra?: Record<string, unknown>;
  readonly threads?: readonly Record<string, unknown>[];
  readonly projects?: readonly Record<string, unknown>[];
  readonly select?: string | null;
  readonly replies?: Partial<Record<(typeof COMMANDS)[number], (request: any) => Effect.Effect<unknown, unknown>>>;
} = {}) {
  live = isolatedLiveStore("t3-thread-actions");
  const { store, services } = live;
  connectEnvironments(
    services,
    { "env-a": config(options.capabilities, options.configExtra) },
    options.permissions ?? ["orchestration:operate"],
  );
  Reflect.set(services.projects, "projectsAtom", Atom.make((options.projects ?? [project()]) as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make((options.threads ?? [shell("t1")]) as never));
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  for (const command of COMMANDS) {
    recordCommand(services.commands, command, (request) => {
      calls.push({ command, request });
      return options.replies?.[command]?.(request) ?? Effect.succeed(undefined);
    });
  }
  refreshProjection(store);
  if (options.select !== null) store.actions.selectThread(options.select ?? "t1");
  const sent = (command: string) => calls.filter((call) => call.command === command);
  return { store, services, calls, sent };
}

describe("settle and un-settle (useThreadActions settleThread / unsettleThread)", () => {
  test("un-settle sends reason: 'user' to thread.unsettle", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { settledOverride: "settled", settledAt: PAST })] });
    store.actions.settleThread?.("t1", false);
    await flush();
    expect(sent("unsettle")).toHaveLength(1);
    expect(sent("unsettle")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", reason: "user" } });
  });

  test("settle sends thread.settle and shows the Settled undo notice; Undo sends thread.unsettle with restoreUnsettledAt", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { unsettledAt: "2026-01-01T12:00:00.000Z" }), shell("t2")] });
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(sent("settle")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Settled", count: 1, summary: "Settled," });
    expect(store.actions.undoThreadAction?.()).toBe(true);
    await flush();
    expect(sent("unsettle")[0]!.request).toEqual({
      environmentId: "env-a",
      input: { threadId: "t1", reason: "user", restoreUnsettledAt: "2026-01-01T12:00:00.000Z" },
    });
    expect(store.getState().threadUndoNotice).toBeNull();
    expect(store.actions.undoThreadAction?.()).toBe(false);
  });

  test("settling the open thread advances to the next unsettled thread (Sidebar attemptSettle > planForwardNavigation)", async () => {
    const threads = [shell("t1", { updatedAt: "2026-01-03T00:00:00.000Z" }), shell("t2", { updatedAt: "2026-01-02T00:00:00.000Z" }), shell("t3", { updatedAt: "2026-01-01T00:00:00.000Z" })];
    const { store, services } = mounted({
      threads,
      replies: { settle: () => Effect.sync(() => undefined) },
    });
    // The server's reply moves the thread to Settled.
    recordCommand(services.commands, "settle", () => Effect.sync(() => {
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1", { updatedAt: "2026-01-03T00:00:00.000Z", settledOverride: "settled", settledAt: PAST }), threads[1], threads[2]] as never));
      refreshProjection(store);
    }));
    expect(store.getState().activeThreadId).toBe("t1");
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(store.getState().activeThreadId).toBe("t2");
  });

  test("settling the last open thread starts a new draft in its project", async () => {
    const { store, services } = mounted({ threads: [shell("t1")] });
    recordCommand(services.commands, "settle", () => Effect.sync(() => {
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1", { settledOverride: "settled", settledAt: PAST })] as never));
      refreshProjection(store);
    }));
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft?.projectId).toBe("p-a");
  });

  test("settle failure keeps the thread open and reports 'Failed to settle thread'", async () => {
    const { store } = mounted({
      threads: [shell("t1"), shell("t2")],
      replies: { settle: () => Effect.fail(new Error("server said no")) },
    });
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(store.getState().activeThreadId).toBe("t1");
    expect(store.getState().statusMessage).toContain("Failed to settle thread");
    expect(store.getState().statusMessage).toContain("server said no");
    expect(store.getState().threadUndoNotice).toBeNull();
  });

  test("settle and un-settle are allowed until the host denies the operate scope, and denied once it does (threadTriagePermitted)", async () => {
    const denied = mounted({ permissions: [] });
    denied.store.actions.settleThread?.("t1", true);
    await flush();
    expect(denied.sent("settle")).toHaveLength(0);
    expect(denied.store.getState().statusMessage).toContain("This connection cannot change threads or projects.");
  });
});

describe("pin and unpin (useThreadActions sendPin / unpinThread)", () => {
  const pinned = (id: string, key: string) => shell(id, { pinnedAt: BASE, pinOrderKey: key });

  test("pin sends the order key of the top of the pinned run", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), pinned("t2", "e"), pinned("t3", "h")] });
    store.actions.pinThread?.("t1", true);
    await flush();
    const expected = T3Shared.PinOrderKey.pinOrderKeyBetween(null, "e");
    expect(typeof expected).toBe("string");
    expect(sent("pin")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", orderKey: expected } });
  });

  test("pin with nothing pinned sends the first key", async () => {
    const { store, sent } = mounted();
    store.actions.pinThread?.("t1", true);
    await flush();
    expect(sent("pin")[0]!.request.input.orderKey).toBe(T3Shared.PinOrderKey.pinOrderKeyBetween(null, null) ?? undefined);
  });

  test("unpin sends thread.unpin and shows the Unpinned notice; Undo pins it back at its old key", async () => {
    const { store, sent } = mounted({ threads: [pinned("t1", "g")] });
    store.actions.pinThread?.("t1", false);
    await flush();
    expect(sent("unpin")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Unpinned", summary: "Unpinned," });
    store.actions.undoThreadAction?.();
    await flush();
    expect(sent("pin")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", orderKey: "g" } });
  });

  test("settling after an unpin drops the Unpinned undo: undoing the settle leaves nothing that would pin it back", async () => {
    const { store, services, sent } = mounted({ threads: [pinned("t1", "g"), shell("t2")] });
    store.actions.pinThread?.("t1", false);
    await flush();
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Unpinned" });
    // The server's unpin reaches the shell before the settle, so the settle's own undo has no pin to restore.
    Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1"), shell("t2")] as never));
    refreshProjection(store);
    store.actions.settleThread?.("t1", true);
    await flush();
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Settled", count: 1 });
    expect(store.actions.undoThreadAction?.()).toBe(true);
    await flush();
    expect(sent("unsettle")).toHaveLength(1);
    expect(store.getState().threadUndoNotice).toBeNull();
    expect(store.actions.undoThreadAction?.()).toBe(false);
    await flush();
    expect(sent("pin")).toEqual([]);
  });

  test("pin and unpin need the operate scope (useOrchestrationCommand's default gate)", async () => {
    const { store, sent } = mounted({ permissions: [] });
    store.actions.pinThread?.("t1", true);
    await flush();
    expect(sent("pin")).toHaveLength(0);
    expect(store.getState().statusMessage).toContain("Failed to pin thread");
  });
});

describe("archive (useThreadActions archiveThread / unarchiveThread)", () => {
  test("a running thread cannot be archived: nothing is sent and the notice says why", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { runtime: { status: "running", activeRunId: "r1" } })] });
    store.actions.archiveThread?.("t1", true);
    await flush();
    expect(sent("archive")).toHaveLength(0);
    expect(store.getState().statusMessage).toBe("Failed to archive thread: Cannot archive while the provider is active.");
  });

  test("archive sends thread.archive, offers Undo, and opens a new draft when the thread was open", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), shell("t2")] });
    store.actions.archiveThread?.("t1", true);
    await flush();
    expect(sent("archive")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Archived", summary: "Archived," });
    expect(store.getState().activeDraft?.projectId).toBe("p-a");
  });

  test("archiving a thread that is not open leaves the open thread alone", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), shell("t2")], select: "t2" });
    store.actions.archiveThread?.("t1", true);
    await flush();
    expect(sent("archive")).toHaveLength(1);
    expect(store.getState().activeThreadId).toBe("t2");
  });

  test("Undo of an archive sends thread.unarchive", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), shell("t2")], select: "t2" });
    store.actions.archiveThread?.("t1", true);
    await flush();
    store.actions.undoThreadAction?.();
    await flush();
    expect(sent("unarchive")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
  });

  test("Undo of the archive of the open thread brings it back and opens it again (unarchiveThread with navigate)", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), shell("t2")] });
    store.actions.archiveThread?.("t1", true);
    await flush();
    expect(store.getState().activeThreadId).toBeNull();
    store.actions.undoThreadAction?.();
    await flush();
    expect(sent("unarchive")).toHaveLength(1);
    expect(store.getState().activeThreadId).toBe("t1");
  });

  test("archive needs the operate scope", async () => {
    const { store, sent } = mounted({ permissions: [] });
    store.actions.archiveThread?.("t1", true);
    await flush();
    expect(sent("archive")).toHaveLength(0);
    expect(store.getState().statusMessage).toContain("Failed to archive thread");
  });

  test("archiving a woke thread marks the wake as visited (visitedAt = wokeAt)", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { snoozedUntil: PAST }), shell("t2")], select: "t2" });
    store.actions.archiveThread?.("t1", true);
    await flush();
    expect(sent("visit")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", visitedAt: PAST } });
  });
});

describe("snooze and wake (useThreadActions snoozeThread / unsnoozeThread)", () => {
  const FUTURE = "2999-01-01T00:00:00.000Z";

  test("snooze sends thread.snooze with snoozedUntil and shows the Snoozed notice; Undo sends thread.unsnooze with reason 'user'", async () => {
    const { store, sent } = mounted({ threads: [shell("t1"), shell("t2")], select: "t2" });
    store.actions.snoozeThread?.("t1", FUTURE);
    await flush();
    expect(sent("snooze")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", snoozedUntil: FUTURE } });
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Snoozed", summary: "Snoozed," });
    store.actions.undoThreadAction?.();
    await flush();
    expect(sent("unsnooze")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", reason: "user" } });
  });

  test("a thread waiting on an approval cannot be snoozed (canSnooze): nothing is sent", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { hasPendingApprovals: true })] });
    store.actions.snoozeThread?.("t1", FUTURE);
    await flush();
    expect(sent("snooze")).toHaveLength(0);
    expect(store.getState().statusMessage).toBe(
      "Failed to snooze thread: This thread is waiting on you. Respond to the pending request before snoozing it.",
    );
  });

  test("snoozing the open thread advances like settle does", async () => {
    const threads = [shell("t1", { updatedAt: "2026-01-03T00:00:00.000Z" }), shell("t2", { updatedAt: "2026-01-02T00:00:00.000Z" })];
    const { store, services } = mounted({ threads });
    recordCommand(services.commands, "snooze", () => Effect.sync(() => {
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([{ ...threads[0], snoozedUntil: FUTURE }, threads[1]] as never));
      refreshProjection(store);
    }));
    store.actions.snoozeThread?.("t1", FUTURE);
    await flush();
    expect(store.getState().activeThreadId).toBe("t2");
  });

  test("wake sends thread.unsnooze with reason 'user'", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { snoozedUntil: FUTURE })] });
    store.actions.unsnoozeThread?.("t1");
    await flush();
    expect(sent("unsnooze")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", reason: "user" } });
  });
});

describe("Woke, auto-settle, rename, mark unread", () => {
  test("dismissing Woke sends thread.visit with visitedAt = the woke time (useAcknowledgeThreadWoke)", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { snoozedUntil: PAST })] });
    store.actions.dismissWoke?.("t1");
    await flush();
    expect(sent("visit")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", visitedAt: PAST } });
  });

  test("dismissing Woke on a thread that is not woke sends nothing", async () => {
    const { store, sent } = mounted();
    store.actions.dismissWoke?.("t1");
    await flush();
    expect(sent("visit")).toHaveLength(0);
  });

  test("auto-settle writes thread.auto-settle.set {enabled} when the server has the opt-out capability", async () => {
    const { store, sent } = mounted({ capabilities: { threadAutoSettleOptOut: true } });
    store.actions.setAutoSettleBehavior?.("t1", "never");
    await flush();
    expect(sent("setAutoSettle")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", enabled: false } });
    store.actions.setAutoSettleBehavior?.("t1", "default");
    await flush();
    expect(sent("setAutoSettle")[1]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", enabled: true } });
  });

  test("auto-settle without the capability sends nothing and says the server must update", async () => {
    const { store, sent } = mounted();
    store.actions.setAutoSettleBehavior?.("t1", "never");
    await flush();
    expect(sent("setAutoSettle")).toHaveLength(0);
    expect(store.getState().statusMessage).toContain("does not support turning auto-settle off per thread yet");
  });

  test("rename trims the title and writes thread.metadata.update {title}", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { title: "Old" })] });
    store.actions.renameThread?.("t1", "  New name  ");
    await flush();
    expect(sent("updateMetadata")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", title: "New name" } });
  });

  test("rename to the same title writes nothing; an empty title warns", async () => {
    const { store, sent } = mounted({ threads: [shell("t1", { title: "Old" })] });
    store.actions.renameThread?.("t1", " Old ");
    await flush();
    expect(sent("updateMetadata")).toHaveLength(0);
    store.actions.renameThread?.("t1", "   ");
    await flush();
    expect(sent("updateMetadata")).toHaveLength(0);
    expect(store.getState().statusMessage).toBe("Thread title cannot be empty");
  });

  test("rename needs the operate scope", async () => {
    const { store, sent } = mounted({ permissions: [], threads: [shell("t1", { title: "Old" })] });
    store.actions.renameThread?.("t1", "New");
    await flush();
    expect(sent("updateMetadata")).toHaveLength(0);
  });

  test("a failed rename reports 'Failed to rename thread'", async () => {
    const { store } = mounted({ threads: [shell("t1", { title: "Old" })], replies: { updateMetadata: () => Effect.fail(new Error("nope")) } });
    store.actions.renameThread?.("t1", "New");
    await flush();
    expect(store.getState().statusMessage).toBe("Failed to rename thread: nope");
  });

  test("mark unread writes thread.mark-unread", async () => {
    const { store, sent } = mounted();
    store.actions.markThreadUnread?.("t1");
    await flush();
    expect(sent("markUnread")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
  });

  test("thread.toggleRead marks a finished result unread, and visits one already unread (useThreadLifecycle)", async () => {
    const latestRun = { id: "r1", status: "completed", completedAt: PAST };
    const read = mounted({ threads: [shell("t1", { latestRun, lastVisitedAt: "2026-01-03T00:00:00.000Z", updatedAt: PAST })] });
    expect(read.store.actions.toggleThreadRead?.("t1")).toBe(true);
    await flush();
    expect(read.sent("markUnread")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
    expect(read.sent("visit")).toHaveLength(0);

    const unread = mounted({ select: null, threads: [shell("t1", { latestRun, lastVisitedAt: BASE, updatedAt: "2026-01-04T00:00:00.000Z" })] });
    expect(unread.store.actions.toggleThreadRead?.("t1")).toBe(true);
    await flush();
    expect(unread.sent("visit")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1", visitedAt: "2026-01-04T00:00:00.000Z" } });
    expect(unread.sent("markUnread")).toHaveLength(0);
  });

  test("thread.toggleRead passes the key on for a quiet, stopped or missing result", async () => {
    const completed = { id: "r1", status: "completed", completedAt: PAST };
    for (const overrides of [{}, { latestRun: { ...completed, status: "interrupted" } }, { latestRun: completed, source: { latestRunQuiet: true } }]) {
      const { store, calls } = mounted({ select: null, threads: [shell("t1", overrides)] });
      expect(store.actions.toggleThreadRead?.("t1")).toBe(false);
      await flush();
      expect(calls.filter((call) => call.command === "markUnread" || call.command === "visit")).toEqual([]);
    }
  });

  test("Undo of a re-snooze puts the earlier wake time back (planThreadUndo, restoreSnooze)", async () => {
    const earlier = new Date(Date.now() + 3_600_000).toISOString();
    const later = new Date(Date.now() + 7_200_000).toISOString();
    const { store, sent } = mounted({ select: null, threads: [shell("t1", { snoozedUntil: earlier, snoozedAt: BASE })] });
    store.actions.snoozeThread?.("t1", later);
    await flush();
    expect(store.actions.undoThreadAction?.()).toBe(true);
    await flush();
    expect(sent("snooze").map((call) => call.request.input.snoozedUntil)).toEqual([later, earlier]);
    expect(sent("unsnooze")).toHaveLength(0);
  });

  test("regenerate title sends the command; a 'failed' outcome is reported, and one already running is not asked again", async () => {
    const { store, sent } = mounted({ replies: { regenerateTitle: () => Effect.succeed({ status: "failed", message: "model offline" }) } });
    store.actions.regenerateThreadTitle?.("t1");
    await flush();
    expect(sent("regenerateTitle")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
    expect(store.getState().statusMessage).toBe("Failed to regenerate thread title: model offline");

    const running = mounted({ threads: [shell("t1", { titleRegeneration: { startedAt: BASE } })] });
    running.store.actions.regenerateThreadTitle?.("t1");
    await flush();
    expect(running.sent("regenerateTitle")).toHaveLength(0);
  });
});

describe("delete (useThreadActions deleteThread)", () => {
  test("stops the session of a thread that has one, then deletes it", async () => {
    const { store, calls } = mounted({ threads: [shell("t1", { runtime: { status: "ready", activeRunId: null } }), shell("t2")], select: "t2" });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["stopSession", "delete"]);
    expect(calls[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
    expect(calls[1]!.request).toEqual({ environmentId: "env-a", input: { threadId: "t1" } });
  });

  test("a thread with no session is deleted without stopping one", async () => {
    const { store, calls } = mounted({ threads: [shell("t1"), shell("t2")], select: "t2" });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["delete"]);
  });

  test("deleting the open thread opens the project's next unsettled, awake thread", async () => {
    const threads = [
      shell("t1", { updatedAt: "2026-01-05T00:00:00.000Z" }),
      shell("t2", { updatedAt: "2026-01-04T00:00:00.000Z", settledOverride: "settled", settledAt: PAST }),
      shell("t3", { updatedAt: "2026-01-03T00:00:00.000Z" }),
      shell("t4", { updatedAt: "2026-01-06T00:00:00.000Z", projectId: "p-other" }),
    ];
    const { store } = mounted({ threads });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().activeThreadId).toBe("t3");
  });

  test("deleting the only thread goes to the index: a draft in the most recent project (navigate({ to: '/' }))", async () => {
    const { store, services } = mounted({
      threads: [shell("t1")],
      projects: [
        project({ updatedAt: "2026-01-01T00:00:00.000Z" }),
        project({ id: "p-b", title: "website", workspaceRoot: "/work/website", updatedAt: "2026-01-04T00:00:00.000Z" }),
      ],
    });
    recordCommand(services.commands, "delete", () => Effect.sync(() => {
      Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([] as never));
      refreshProjection(store);
    }));
    expect(store.getState().composerControls?.interactionMode).toBe("plan");
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft).toMatchObject({ projectId: "p-b", environmentId: "env-a", interactionMode: "default" });
  });

  test("a failed delete keeps the thread open and reports 'Failed to delete thread'", async () => {
    const { store } = mounted({ threads: [shell("t1"), shell("t2")], replies: { delete: () => Effect.fail(new Error("locked")) } });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().activeThreadId).toBe("t1");
    expect(store.getState().statusMessage).toBe("Failed to delete thread: locked");
  });

  test("delete needs the operate scope: nothing is stopped or deleted", async () => {
    const { store, calls } = mounted({ permissions: [] });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(calls).toHaveLength(0);
    expect(store.getState().statusMessage).toContain("This connection cannot change threads.");
  });
});

describe("worktree cleanup after delete (deleteThread, getWorktreeThreadIds, vcs.removeWorktree)", () => {
  const WORKTREE = "/work/wt/feature";

  function withWorktree(options: { readonly permissions?: readonly string[]; readonly settings?: unknown; readonly others?: readonly Record<string, unknown>[]; readonly occupants?: readonly string[] } = {}) {
    const harness = mounted({
      permissions: options.permissions ?? ["orchestration:operate", "source-control:write"],
      threads: [shell("t1", { worktreePath: WORKTREE }), shell("t2"), ...(options.others ?? [])],
      select: "t2",
      configExtra: { shellThreadFamilies: true, ...(options.settings === undefined ? {} : { settings: options.settings }) },
    });
    const removals: unknown[] = [];
    const refreshes: unknown[] = [];
    const occupantQueries: unknown[] = [];
    Reflect.set(harness.services.vcs, "removeWorktree", {
      run: (_registry: unknown, request: unknown) => { removals.push(request); return Effect.succeed(undefined); },
    });
    Reflect.set(harness.services.vcs, "refreshStatus", {
      run: (_registry: unknown, request: unknown) => { refreshes.push(request); return Effect.succeed(undefined); },
    });
    Reflect.set(harness.services.orchestration, "worktreeThreadIds", (target: unknown) => {
      occupantQueries.push(target);
      return Atom.make(AsyncResult.success({ threadIds: options.occupants ?? ["t1"] }));
    });
    Reflect.set(harness.services.orchestration, "threadFamily", () => Atom.make(AsyncResult.success({ threads: [] })));
    return { ...harness, removals, refreshes, occupantQueries };
  }

  const answerConfirm = async (store: ReturnType<typeof mounted>["store"], confirmed: boolean) => {
    await flush();
    const modal = store.getState().modal as { kind: string; confirmId?: string; message?: string };
    expect(modal.kind).toBe("confirm");
    store.actions.resolveConfirm?.(modal.confirmId!, confirmed);
    await flush();
    return modal;
  };

  test("the last thread of a worktree asks 'Delete the worktree too?' and removes it with {cwd, path, force: true}", async () => {
    const { store, removals, refreshes, occupantQueries, sent } = withWorktree();
    store.actions.deleteThread?.("t1");
    const modal = await answerConfirm(store, true);
    expect(modal.message).toBe(["This thread is the only one linked to this worktree:", "feature", "", "Delete the worktree too?"].join("\n"));
    expect(occupantQueries.length).toBeGreaterThan(0);
    expect(sent("delete")).toHaveLength(1);
    expect(removals).toEqual([{ environmentId: "env-a", input: { cwd: "/work/repo", path: WORKTREE, force: true } }]);
    expect(refreshes).toEqual([{ environmentId: "env-a", input: { cwd: "/work/repo" } }]);
  });

  test("deleting an archived thread offers its worktree too (useThreadActions deleteThread)", async () => {
    const { store, services, removals, sent } = withWorktree();
    const archived = shell("gone", { worktreePath: "/work/.t3/worktrees/repo/old", archivedAt: PAST });
    Reflect.set(services.orchestration, "archivedShellSnapshot", () =>
      Atom.make(AsyncResult.success({ threads: [archived], projects: [project()] })));
    Reflect.set(services.orchestration, "worktreeThreadIds", () => Atom.make(AsyncResult.success({ threadIds: ["gone"] })));
    // Settings > Archive > Delete: the confirm for the thread, then the one for its worktree.
    void store.actions.archivedThreads?.delete("env-a", "gone", "Thread gone");
    await answerConfirm(store, true);
    const modal = await answerConfirm(store, true);
    expect(modal.message).toContain("old");
    expect(sent("delete")).toHaveLength(1);
    expect(removals).toEqual([{ environmentId: "env-a", input: { cwd: "/work/repo", path: "/work/.t3/worktrees/repo/old", force: true } }]);
  });

  test("declining keeps the worktree but still deletes the thread", async () => {
    const { store, removals, sent } = withWorktree();
    store.actions.deleteThread?.("t1");
    await answerConfirm(store, false);
    expect(sent("delete")).toHaveLength(1);
    expect(removals).toHaveLength(0);
  });

  test("another thread in the same worktree means no question and no removal", async () => {
    const { store, removals, sent } = withWorktree({ others: [shell("t3", { worktreePath: WORKTREE })], occupants: ["t1", "t3"] });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().modal.kind).not.toBe("confirm");
    expect(sent("delete")).toHaveLength(1);
    expect(removals).toHaveLength(0);
  });

  test("the server's occupant list keeps the worktree when a thread the shell hides still uses it", async () => {
    const { store, removals, sent } = withWorktree({ occupants: ["t1", "hidden-subagent"] });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(sent("delete")).toHaveLength(1);
    expect(store.getState().modal.kind).not.toBe("confirm");
    expect(removals).toHaveLength(0);
  });

  test("without the source-control:write scope the worktree is left alone and nothing is asked", async () => {
    const { store, removals, sent } = withWorktree({ permissions: ["orchestration:operate"] });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().modal.kind).not.toBe("confirm");
    expect(sent("delete")).toHaveLength(1);
    expect(removals).toHaveLength(0);
  });

  test("with worktreeOnDelete the server removes the worktree itself: no question and no client removal", async () => {
    const settings = { ...DEFAULT_SERVER_SETTINGS, storageCleanup: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeOnDelete: true } };
    const { store, removals, sent } = withWorktree({ settings });
    store.actions.deleteThread?.("t1");
    await flush();
    expect(store.getState().modal.kind).not.toBe("confirm");
    expect(sent("delete")).toHaveLength(1);
    expect(removals).toHaveLength(0);
  });
});

describe("turn into project (useThreadActionMenu 'turn-into-project')", () => {
  test("calls projects.createFromThread {threadId} and reports 'Project created'", async () => {
    const { store, services } = mounted({
      capabilities: { threadProjectFromScratch: true },
      configExtra: { scratchWorkspaceRoot: "/scratch" },
      projects: [project({ workspaceRoot: "/scratch" })],
      threads: [shell("t1", { worktreePath: "/scratch/p1", title: "Notes" })],
    });
    const requests: unknown[] = [];
    Reflect.set(services.projectCommands, "createFromThread", { run: (_registry: unknown, request: unknown) => { requests.push(request); return Effect.succeed(undefined); } });
    expect(store.actions.threadMenuContext?.("t1")?.canTurnIntoProject).toBe(true);
    store.actions.turnThreadIntoProject?.("t1");
    await flush();
    expect(requests).toEqual([{ environmentId: "env-a", input: { threadId: "t1" } }]);
    expect(store.getState().statusMessage).toBe("Project created: Notes");
  });

  test("only a scratch-project thread with its own folder on a capable server can be turned into a project", () => {
    const base = { projects: [project({ workspaceRoot: "/scratch" })], configExtra: { scratchWorkspaceRoot: "/scratch" } };
    const capable = mounted({ ...base, capabilities: { threadProjectFromScratch: true }, threads: [shell("t1", { worktreePath: "/scratch/p1" })] });
    expect(capable.store.actions.threadMenuContext?.("t1")?.canTurnIntoProject).toBe(true);
    live?.cleanup();
    const incapable = mounted({ ...base, threads: [shell("t1", { worktreePath: "/scratch/p1" })] });
    expect(incapable.store.actions.threadMenuContext?.("t1")?.canTurnIntoProject).toBe(false);
    live?.cleanup();
    const noFolder = mounted({ ...base, capabilities: { threadProjectFromScratch: true }, threads: [shell("t1")] });
    expect(noFolder.store.actions.threadMenuContext?.("t1")?.canTurnIntoProject).toBe(false);
    live?.cleanup();
    const ordinary = mounted({ capabilities: { threadProjectFromScratch: true }, threads: [shell("t1", { worktreePath: "/work/wt" })] });
    expect(ordinary.store.actions.threadMenuContext?.("t1")?.canTurnIntoProject).toBe(false);
  });

  test("a read-only connection cannot turn a thread into a project", async () => {
    const { store, services } = mounted({
      permissions: [],
      capabilities: { threadProjectFromScratch: true },
      configExtra: { scratchWorkspaceRoot: "/scratch" },
      projects: [project({ workspaceRoot: "/scratch" })],
      threads: [shell("t1", { worktreePath: "/scratch/p1" })],
    });
    const requests: unknown[] = [];
    Reflect.set(services.projectCommands, "createFromThread", { run: (_registry: unknown, request: unknown) => { requests.push(request); return Effect.succeed(undefined); } });
    store.actions.turnThreadIntoProject?.("t1");
    await flush();
    expect(requests).toHaveLength(0);
    expect(store.getState().statusMessage).toBe("Thread action unavailable: This connection cannot change threads.");
  });
});

describe("the menu's permission context (useThreadActionMenu readMenu)", () => {
  test("a read-only connection can neither operate nor triage once the host answered without the scope", () => {
    const { store } = mounted({ permissions: [] });
    expect(store.actions.threadMenuContext?.("t1")).toMatchObject({ canOperate: false, canTriage: false });
  });

  test("an operator can do both; capabilities follow the server config", () => {
    const { store } = mounted({ capabilities: { threadAutoSettleOptOut: true } });
    expect(store.actions.threadMenuContext?.("t1")).toMatchObject({
      canOperate: true,
      canTriage: true,
      supports: { settlement: true, snooze: true, pinning: true, titleRegeneration: true, autoSettleOptOut: true },
      isRunning: false,
      hasCompletedRun: false,
    });
  });

  test("Mark unread needs a run that finished on its own (canMarkLatestRunUnread)", () => {
    const run = (status: string, completedAt: string | null) => ({ runId: "r", status, state: status, requestedAt: BASE, startedAt: BASE, completedAt });
    const { store } = mounted({ threads: [shell("done", { latestRun: run("completed", BASE) }), shell("stopped", { latestRun: run("interrupted", BASE) }), shell("open", { latestRun: run("running", null) })] });
    expect(store.actions.threadMenuContext?.("done")?.hasCompletedRun).toBe(true);
    expect(store.actions.threadMenuContext?.("stopped")?.hasCompletedRun).toBe(false);
    expect(store.actions.threadMenuContext?.("open")?.hasCompletedRun).toBe(false);
  });
});

describe("the confirmation texts (confirmAndDeleteThread, the menu's archive confirm, confirmAndUnpinThread)", () => {
  test("delete, archive and unpin ask with web's words", () => {
    const { store } = mounted({ threads: [shell("t1", { title: "Fix the build" })] });
    const messageOf = (operation: "delete" | "archive" | "unpin") => {
      store.actions.confirmThreadOperation?.("t1", operation);
      return (store.getState().modal as { message?: string }).message;
    };
    expect(messageOf("delete")).toBe('Delete thread "Fix the build"?\nThis permanently clears conversation history for this thread.');
    expect(messageOf("archive")).toBe('Archive thread "Fix the build"?');
    expect(messageOf("unpin")).toBe('Unpin thread "Fix the build"?\nThis will move the thread out of your pinned section.');
  });
});
