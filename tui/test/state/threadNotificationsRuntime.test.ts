/**
 * Thread alerts through the real runtime (`createLiveTuiStore`) with a fake shell and terminal: the saved settings
 * drive them, the toast reaches the state, and "Open thread" opens its thread.
 */
import { afterEach, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { getRightPanelStoreForIntegrationKey } from "../../src/state/rightPanelStore.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const AT = "2026-01-01T00:00:00.000Z";
const shellState = (...threads: unknown[]) => ({
  status: "live", snapshot: Option.some({ threads }), error: Option.none(), commandHistory: [],
});

const row = (id: string) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: AT, updatedAt: AT,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [],
});

const wire = (id: string, done: boolean) => {
  const at = DateTime.makeUnsafe(AT);
  return {
    ...row(id), providerInstanceId: "codex",
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    status: done ? "completed" : "running", latestRunId: "run-1", activeRunId: done ? null : "run-1",
    latestRunCompletedAt: done ? DateTime.makeUnsafe("2026-01-01T00:01:00.000Z") : null,
    pendingRuntimeRequest: null, activeProviderThreadId: null, hasActionableProposedPlan: false,
    latestUserMessageAt: null, itemCount: 0, visibleItemCount: 0, createdAt: at, updatedAt: at,
    settledOverride: null, deletedAt: null,
  };
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const flush = async () => {
  for (let tick = 0; tick < 8; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

const sideChat = (done: boolean) => ({
  ...wire("s1", done),
  lineage: { rootThreadId: "t1", parentThreadId: "t1", relationshipToParent: "fork", sideChat: true },
});

/** The store on threads `t1` (open), `t2` and `t1`'s side chat, all working. `finish` completes the named ones. */
async function mounted() {
  const written: string[] = [];
  live = isolatedLiveStore("t3-thread-notifications", {
    terminalAlerts: { protocol: "osc9", focused: () => null, write: (data) => written.push(data), dispose: () => {} },
  });
  const { store, services } = live;
  connectEnvironments(
    services,
    { "env-a": { environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } }, settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [] } },
    ["orchestration:operate"],
  );
  const shell = Atom.make(shellState(wire("t1", false), wire("t2", false), sideChat(false)));
  Reflect.set(services.shell, "stateValueAtom", () => shell);
  Reflect.set(services.projects, "projectsAtom", Atom.make([{ environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null, defaultModelSelection: null, scripts: [], createdAt: AT, updatedAt: AT }] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([row("t1"), row("t2")] as never));
  refreshProjection(store);
  store.actions.updateClientSettings?.({ notificationMode: "sound", inAppNotificationsEnabled: true });
  store.actions.selectThread("t1");
  await flush();
  return {
    store,
    written,
    async finish(t2: boolean, s1: boolean) {
      store.registry.set(shell, shellState(wire("t1", false), wire("t2", t2), sideChat(s1)));
      await flush();
    },
  };
}

test("another thread finishing rings, toasts, and the toast opens it", async () => {
  const { store, written, finish } = await mounted();
  expect(written).toEqual([]);

  await finish(true, false);
  expect(written).toEqual(["\x07"]);
  expect(store.getState().threadToast).toMatchObject({ title: "Thread completed", threadTitle: "Thread t2" });

  store.actions.openThreadToast?.();
  await flush();
  expect(store.getState().activeThreadId).toBe("t2");
  expect(store.getState().threadToast ?? null).toBeNull();
});

test("a side chat's toast opens its parent with the side chat in the right panel", async () => {
  const { store, finish } = await mounted();
  store.actions.selectThread("t2");
  await finish(false, true);
  expect(store.getState().threadToast).toMatchObject({ threadId: "s1", parentThreadId: "t1" });

  store.actions.openThreadToast?.();
  await flush();
  expect(store.getState().activeThreadId).toBe("t1");
  expect(store.getState().diffDrawerVisible).toBe(true);
  expect(getRightPanelStoreForIntegrationKey(store.actions).activeSurface("env-a:t1")).toMatchObject({ kind: "thread", threadId: "s1" });
});
