/**
 * `useWorktreeSetup.ts` and `ChatView.logic.ts` `resolveWorktreeSetupProgress` (neither loads under
 * `importWebLogic`), on `@t3tools/client-runtime/worktree-setup`, which the TUI reuses as it is.
 */
import { describe, expect, test } from "bun:test";

import { createWorktreeSetupTracker, resolveWorktreeSetupProgress } from "../../src/state/worktreeSetup.ts";

const stage = (id: string, status: string) => ({ id, status, startedAt: null, endedAt: null, percent: null, detail: null, tail: [] });
const snapshot = (overrides: Record<string, unknown> = {}) =>
  ({
    threadId: "t1", phase: "running", startedAt: "2026-01-01T00:00:00.000Z", endedAt: null, branch: null, baseRef: null, worktreePath: null,
    setupScript: null, stages: [stage("fetch", "running")], error: null, sequence: 1, ...overrides,
  }) as never;

describe("resolveWorktreeSetupProgress", () => {
  test("takes the newer of the live and held snapshots, only for its own thread", () => {
    const held = snapshot({ sequence: 5 });
    expect(resolveWorktreeSetupProgress({ threadId: "t1", localPreparing: false, runStatus: undefined, latest: snapshot({ sequence: 2 }), held }).snapshot).toBe(held);
    const live = snapshot({ sequence: 7 });
    expect(resolveWorktreeSetupProgress({ threadId: "t1", localPreparing: false, runStatus: undefined, latest: live, held }).snapshot).toBe(live);
    expect(resolveWorktreeSetupProgress({ threadId: "other", localPreparing: false, runStatus: undefined, latest: live, held }).snapshot).toBeNull();
  });

  test("a worktree is being prepared while a run is preparing, or setup runs before the agent starts", () => {
    const base = { threadId: "t1", localPreparing: false, latest: null, held: null } as const;
    expect(resolveWorktreeSetupProgress({ ...base, runStatus: "preparing" }).isPreparingWorktree).toBe(true);
    expect(resolveWorktreeSetupProgress({ ...base, runStatus: "running" }).isPreparingWorktree).toBe(false);
    expect(resolveWorktreeSetupProgress({ ...base, runStatus: undefined, latest: snapshot() }).isPreparingWorktree).toBe(true);
    expect(resolveWorktreeSetupProgress({ ...base, runStatus: undefined, latest: snapshot({ stages: [stage("agent", "done")] }) }).isPreparingWorktree).toBe(false);
  });
});

describe("worktree setup tracker", () => {
  const inputs = (overrides: Record<string, unknown> = {}) => ({ threadId: "t1" as never, runs: [], userMessages: [], runStatus: undefined, hasWorktreePath: false, ...overrides });

  test("subscribes once this client started the setup, a run is preparing or the thread has a worktree", () => {
    const tracker = createWorktreeSetupTracker();
    expect(tracker.wantsSnapshot("env:t1", inputs())).toBe(false);
    expect(tracker.wantsSnapshot("env:t1", inputs({ runStatus: "preparing" }))).toBe(true);
    expect(tracker.wantsSnapshot("env:t1", inputs({ hasWorktreePath: true }))).toBe(true);
    tracker.begin("env:t1");
    expect(tracker.wantsSnapshot("env:t1", inputs())).toBe(true);
  });

  test("blocks a send while setup runs before the agent starts, and shows the running snapshot", () => {
    const tracker = createWorktreeSetupTracker();
    const view = tracker.resolve("env:t1", inputs(), snapshot());
    expect(view.snapshot).toMatchObject({ phase: "running" });
    expect(view.blocksSend).toBe(true);
    const handed = tracker.resolve("env:t1", inputs(), snapshot({ sequence: 2, stages: [stage("agent", "done")] }));
    expect(handed.blocksSend).toBe(false);
  });

  test("keeps a held running snapshot subscribed and remembers the message Work locally resends", () => {
    const tracker = createWorktreeSetupTracker();
    tracker.resolve("env:t1", inputs(), snapshot());
    expect(tracker.wantsSnapshot("env:t1", inputs())).toBe(true);
    expect(tracker.pendingSend("env:t1")).toBeUndefined();
    const send = { input: { projectId: "p", initialPrompt: "hi" } };
    tracker.begin("env:t1", send);
    expect(tracker.pendingSend("env:t1")).toBe(send);
    tracker.forgetPendingSend("env:t1");
    expect(tracker.pendingSend("env:t1")).toBeUndefined();
  });
});
