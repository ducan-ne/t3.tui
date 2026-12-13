/**
 * The worktree setup card's writes through the real runtime: Cancel sends `worktreeSetup.cancel {threadId}`
 * (web `useWorktreeSetup.ts` `cancel`), and Work locally sends the held message again as a local thread only
 * when that cancel answered `cancelled: true` (web `ChatView.tsx` `onWorktreeSetupWorkLocally`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const shellOf = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a",
  id,
  projectId: "p-a",
  title: "Setup thread",
  createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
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
  worktreePath: "/wt/feature",
  branch: "feature",
  activeOrderKey: "a",
  pinOrderKey: "a",
  tags: [],
  archivedAt: null,
  pinnedAt: null,
  ...overrides,
});

const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null, defaultModelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" }, scripts: [],
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};

const running = (threadId: string) => ({
  threadId,
  phase: "running",
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: null,
  branch: "feature",
  baseRef: "main",
  worktreePath: "/wt/feature",
  setupScript: { name: "Install", command: "bun install", terminalId: "setup-1" },
  stages: [
    { id: "fetch", status: "done", startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:01.000Z", percent: null, detail: null, tail: [] },
    { id: "setup-script", status: "running", startedAt: "2026-01-01T00:00:01.000Z", endedAt: null, percent: null, detail: null, tail: ["installing"] },
  ],
  error: null,
  sequence: 3,
});

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
};

function mounted() {
  live = isolatedLiveStore("t3-worktree-setup-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, ["orchestration:operate"]);
  const shells = Atom.make([shellOf("thread-a")] as unknown[]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", shells);
  Reflect.set(services.threadDetails, "threadAtom", () => Atom.make({ projection: { runs: [], messages: [], providerThreads: [], providerTurns: [], checkpoints: [], subagents: [], thread: { updatedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"), title: "Setup thread", projectId: "p-a", lineage: { parentThreadId: null } } } } as unknown));
  const snapshots = Atom.make(AsyncResult.success(running("thread-a")) as unknown);
  const subscriptions: unknown[] = [];
  Reflect.set(services.vcs, "worktreeSetup", (request: unknown) => {
    subscriptions.push(request);
    return snapshots;
  });
  store.actions.selectThread("thread-a");
  refreshProjection(store);
  return { store, services, shells, snapshots, subscriptions };
}

describe("worktree setup in the runtime", () => {
  test("subscribes for the active thread with a worktree and projects the running setup", () => {
    const { store, subscriptions } = mounted();
    expect(subscriptions[0]).toEqual({ environmentId: "env-a", input: { threadId: "thread-a" } });
    expect(store.getState().worktreeSetup?.snapshot).toMatchObject({ threadId: "thread-a", phase: "running", branch: "feature" });
    expect(store.getState().worktreeSetup?.canWorkLocally).toBe(false);
  });

  test("Cancel sends worktreeSetup.cancel {threadId} to the thread's environment and answers whether it stopped", async () => {
    const { store, services } = mounted();
    const cancels = recordCommand(services.vcs, "cancelWorktreeSetup", () => Effect.succeed({ cancelled: true }));
    expect(await store.actions.cancelWorktreeSetup!("thread-a")).toBe(true);
    expect(cancels).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a" } }]);
  });

  test("Cancel does nothing for a setup that is not running", async () => {
    const { store, services, snapshots } = mounted();
    const cancels = recordCommand(services.vcs, "cancelWorktreeSetup", () => Effect.succeed({ cancelled: true }));
    services.registry.set(snapshots, AsyncResult.success({ ...running("thread-a"), phase: "failed", endedAt: "2026-01-01T00:01:00.000Z", sequence: 9 }) as unknown);
    refreshProjection(store);
    expect(await store.actions.cancelWorktreeSetup!("thread-a")).toBe(false);
    expect(cancels).toEqual([]);
  });

  async function startWorktreeSend(ctx: ReturnType<typeof mounted>) {
    const starts = recordCommand(ctx.services.commands, "startTurn");
    ctx.store.actions.createThreadWithOptions!({
      projectId: "p-a",
      environmentId: "env-a",
      envMode: "worktree",
      branch: "main",
      initialPrompt: "build the thing",
      titleSeed: "build the thing",
    });
    const request = starts[0] as { environmentId: string; input: { threadId: string; bootstrap: Record<string, unknown> } };
    expect(request.input.bootstrap.prepareWorktree).toMatchObject({ projectCwd: "/work/repo", baseBranch: "main" });
    // The server now knows the thread: show it with its running setup.
    ctx.services.registry.set(ctx.shells, [shellOf(request.input.threadId)] as unknown[]);
    ctx.services.registry.set(ctx.snapshots, AsyncResult.success(running(request.input.threadId)) as unknown);
    ctx.store.actions.selectThread(request.input.threadId);
    refreshProjection(ctx.store);
    return { starts, threadId: request.input.threadId };
  }

  test("Work locally cancels, then sends the same message as a local thread when the cancel answered cancelled:true", async () => {
    const ctx = mounted();
    const { starts, threadId } = await startWorktreeSend(ctx);
    expect(ctx.store.getState().worktreeSetup?.canWorkLocally).toBe(true);
    const cancels = recordCommand(ctx.services.vcs, "cancelWorktreeSetup", () => Effect.succeed({ cancelled: true }));
    await ctx.store.actions.worktreeSetupWorkLocally!(threadId);
    expect(cancels).toEqual([{ environmentId: "env-a", input: { threadId } }]);
    expect(starts).toHaveLength(2);
    const resend = starts[1] as { input: { message: { text: string }; bootstrap: Record<string, unknown> } };
    expect(resend.input.message.text).toBe("build the thing");
    expect(resend.input.bootstrap.prepareWorktree).toBeUndefined();
    expect(resend.input.bootstrap.createThread).toMatchObject({ projectId: "p-a", branch: "main", worktreePath: null });
  });

  test("Work locally sends nothing again when the cancel did not stop the setup", async () => {
    const ctx = mounted();
    const { starts, threadId } = await startWorktreeSend(ctx);
    recordCommand(ctx.services.vcs, "cancelWorktreeSetup", () => Effect.succeed({ cancelled: false }));
    await ctx.store.actions.worktreeSetupWorkLocally!(threadId);
    expect(starts).toHaveLength(1);
  });
});
