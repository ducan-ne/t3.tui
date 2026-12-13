/**
 * The worktree setup a thread shows while its worktree is made: web's `useWorktreeSetup.ts` (which snapshots
 * to subscribe to and hold) and `ChatView.logic.ts` `resolveWorktreeSetupProgress`, on top of
 * `@t3tools/client-runtime/worktree-setup` (`resolveVisibleWorktreeSetup`, `holdWorktreeSetupSnapshot`,
 * `worktreeSetupAgentStarted`), which is reused as it is. `ChatView.logic.ts` cannot load under
 * `importWebLogic` (it needs zustand and react), so `resolveWorktreeSetupProgress` is pinned against its
 * definition in the tests.
 */
import { T3WorkLog, type ThreadId, type WorktreeSetupSnapshot } from "../t3-bridge/index.ts";
import type { CreateThreadOptionsInput } from "../ui/types.ts";

type HeldWorktreeSetup = T3WorkLog.WorktreeSetup.HeldWorktreeSetup;
type VisibleSetupInput = Parameters<typeof T3WorkLog.WorktreeSetup.resolveVisibleWorktreeSetup>[0];

/** Web's `resolveWorktreeSetupProgress`: the newer of the live and held snapshots, and whether a worktree is still being made. */
export function resolveWorktreeSetupProgress(input: {
  readonly threadId: string;
  readonly localPreparing: boolean;
  readonly runStatus: string | undefined;
  readonly latest: WorktreeSetupSnapshot | null | undefined;
  readonly held: WorktreeSetupSnapshot | null;
}): { readonly snapshot: WorktreeSetupSnapshot | null; readonly isPreparingWorktree: boolean } {
  const latest = input.latest?.threadId === input.threadId ? input.latest : null;
  const held = input.held?.threadId === input.threadId ? input.held : null;
  const snapshot = latest && (!held || latest.sequence >= held.sequence) ? latest : held;
  return {
    snapshot,
    isPreparingWorktree:
      input.localPreparing ||
      input.runStatus === "preparing" ||
      (snapshot?.phase === "running" && !T3WorkLog.WorktreeSetup.worktreeSetupAgentStarted(snapshot)),
  };
}

export interface WorktreeSetupInputs {
  readonly threadId: ThreadId;
  readonly runs: VisibleSetupInput["runs"];
  readonly userMessages: VisibleSetupInput["userMessages"];
  readonly runStatus: string | undefined;
  /** Web's `activeThread.worktreePath !== null`. */
  readonly hasWorktreePath: boolean;
}

export interface WorktreeSetupView {
  /** What the card shows: null once the setup is settled and the thread's own activity says the rest. */
  readonly snapshot: WorktreeSetupSnapshot | null;
  readonly isPreparingWorktree: boolean;
  /** Web's `blocksSend`: a send waits while setup runs before the agent starts. */
  readonly blocksSend: boolean;
}

export interface PendingWorktreeSend {
  readonly input: CreateThreadOptionsInput;
}

/**
 * Per-thread bookkeeping around the subscription. `begin` marks a thread this client just started a worktree
 * for (web's `startedSetup`), which subscribes before the server has any other sign of it; the snapshot a
 * finished setup leaves is held until the thread's settled activity reaches the projection.
 */
export function createWorktreeSetupTracker() {
  const started = new Set<string>();
  const held = new Map<string, HeldWorktreeSetup | null>();
  const pendingSends = new Map<string, PendingWorktreeSend>();
  return {
    /** A worktree send started this thread; `send` is what Work locally sends again in local mode. */
    begin(threadKey: string, send?: PendingWorktreeSend): void {
      started.add(threadKey);
      if (send !== undefined) pendingSends.set(threadKey, send);
    },
    pendingSend: (threadKey: string): PendingWorktreeSend | undefined => pendingSends.get(threadKey),
    forgetPendingSend(threadKey: string): void {
      pendingSends.delete(threadKey);
    },
    /** Web's `useEnvironmentQuery(started || held running || (thread && (preparing || worktreePath || retry)) ? ...)`. */
    wantsSnapshot(threadKey: string, inputs: Pick<WorktreeSetupInputs, "runStatus" | "hasWorktreePath">): boolean {
      return (
        started.has(threadKey) ||
        held.get(threadKey)?.snapshot.phase === "running" ||
        inputs.runStatus === "preparing" ||
        inputs.hasWorktreePath
      );
    },
    /** `latest` is the subscription's newest value: undefined before the first one, null when the server has none. */
    resolve(threadKey: string, inputs: WorktreeSetupInputs, latest: WorktreeSetupSnapshot | null | undefined): WorktreeSetupView {
      if (latest !== undefined) {
        held.set(threadKey, T3WorkLog.WorktreeSetup.holdWorktreeSetupSnapshot(held.get(threadKey) ?? null, latest));
      }
      const heldSnapshot = held.get(threadKey)?.snapshot ?? null;
      const { snapshot: live, isPreparingWorktree } = resolveWorktreeSetupProgress({
        threadId: inputs.threadId,
        localPreparing: false,
        runStatus: inputs.runStatus,
        latest,
        held: heldSnapshot,
      });
      const snapshot = T3WorkLog.WorktreeSetup.resolveVisibleWorktreeSetup({
        live,
        recorded: null,
        runs: inputs.runs,
        userMessages: inputs.userMessages,
      });
      const blocksSend =
        snapshot !== null
          ? snapshot.phase === "running" && !T3WorkLog.WorktreeSetup.worktreeSetupAgentStarted(snapshot)
          : isPreparingWorktree;
      return { snapshot, isPreparingWorktree, blocksSend };
    },
  };
}
