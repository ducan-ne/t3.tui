/**
 * Restore branch through the real runtime: `vcs.switchRef {cwd, refName}` on the thread's environment, gated by
 * the source control write scope, then the thread's metadata (web `useThreadLifecycle.tsx`
 * `handleSwitchCheckoutToThread`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { AuthSourceControlWriteScope, DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const shell = {
  environmentId: "env-a", id: "thread-a", projectId: "p-a", title: "Local thread",
  createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"), updatedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
  modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" }, runtimeMode: "approval-required", runtime: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], linkedPullRequest: null, branchPullRequest: null,
  settledOverride: null, settledAt: null, snoozedUntil: null, lastVisitedAt: null, latestRun: null, lineage: { parentThreadId: null },
  forkedFrom: null, worktreePath: null, branch: "feature/thread", activeOrderKey: "a", pinOrderKey: "a", tags: [], archivedAt: null, pinnedAt: null,
};
const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" }, scripts: [],
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mounted(options: { permissions?: readonly string[]; dirty?: boolean; current?: string } = {}) {
  live = isolatedLiveStore("t3-branch-mismatch-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, options.permissions ?? [AuthSourceControlWriteScope]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell] as unknown[]));
  Reflect.set(services.vcs, "status", () =>
    Atom.make(AsyncResult.success({ isRepo: true, refName: options.current ?? "feature/current", hasWorkingTreeChanges: options.dirty ?? false }) as unknown),
  );
  store.actions.selectThread("thread-a");
  refreshProjection(store);
  const switches = recordCommand(services.vcs, "switchRef", () => Effect.succeed({ refName: "feature/thread" }));
  const updates = recordCommand(services.commands, "updateMetadata");
  return { store, switches, updates };
}

describe("Restore branch in the runtime", () => {
  test("projects the mismatch of a local thread whose checkout moved", () => {
    const { store } = mounted();
    expect(store.getState().branchMismatch).toMatchObject({
      threadId: "thread-a",
      mismatch: { threadBranch: "feature/thread", currentBranch: "feature/current" },
      canWriteSourceControl: true,
      hasWorkingTreeChanges: false,
    });
  });

  test("no mismatch while the checkout is on the thread's branch", () => {
    const { store } = mounted({ current: "feature/thread" });
    expect(store.getState().branchMismatch).toBeNull();
  });

  test("a clean checkout is switched with vcs.switchRef {cwd, refName} and the thread's branch is already right", async () => {
    const { store, switches, updates } = mounted();
    await store.actions.restoreThreadBranch!();
    expect(switches).toEqual([{ environmentId: "env-a", input: { cwd: "/work/repo", refName: "feature/thread" } }]);
    expect(updates).toEqual([]);
  });

  test("a dirty checkout asks 'Switch to feature/thread?' first and switches only on Switch branch", async () => {
    const { store, switches } = mounted({ dirty: true });
    const restoring = store.actions.restoreThreadBranch!();
    for (let tries = 0; tries < 100 && store.getState().modal.kind !== "confirm"; tries++) await Bun.sleep(1);
    const modal = store.getState().modal;
    if (modal.kind !== "confirm") throw new Error("no confirmation");
    expect(modal).toMatchObject({ title: "Switch to feature/thread?", confirmLabel: "Switch branch" });
    expect(switches).toEqual([]);
    store.actions.resolveConfirm!(modal.confirmId, true);
    await restoring;
    expect(switches).toHaveLength(1);
  });

  test("a connection without the source control write scope switches nothing and cannot press Restore", async () => {
    const { store, switches } = mounted({ permissions: [] });
    expect(store.getState().branchMismatch?.canWriteSourceControl).toBe(false);
    await store.actions.restoreThreadBranch!();
    expect(switches).toEqual([]);
  });
});
