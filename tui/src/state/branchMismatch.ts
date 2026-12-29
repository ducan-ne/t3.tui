/**
 * The checkout moved off the branch a thread last ran on: when the banner shows and what Restore branch does.
 * Ported from web where it lives only in `apps/web`: `BranchToolbar.logic.ts` `resolveLocalCheckoutBranchMismatch`,
 * `ChatView.logic.ts` `branchMismatchKey` / `shouldShowBranchMismatchBanner` / the session dismiss set, and
 * `useThreadLifecycle.tsx` `handleSwitchCheckoutToThread` (`vcs.switchRef`, then the thread's branch).
 * Neither logic module loads under `importWebLogic` (they need zustand and the app's atom registry), so the
 * tests pin web's own cases.
 */
import * as Cause from "effect/Cause";

import { T3State, type EnvironmentId, type ThreadId } from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

export interface BranchMismatch {
  readonly threadBranch: string;
  readonly currentBranch: string;
}

/** Web's `resolveLocalCheckoutBranchMismatch`: only a local thread (no worktree of its own) can be left behind. */
export function resolveLocalCheckoutBranchMismatch(input: {
  readonly effectiveEnvMode: "local" | "worktree";
  readonly activeWorktreePath: string | null;
  readonly activeThreadBranch: string | null;
  readonly currentGitBranch: string | null;
}): BranchMismatch | null {
  const { effectiveEnvMode, activeWorktreePath, activeThreadBranch, currentGitBranch } = input;
  if (effectiveEnvMode !== "local" || activeWorktreePath !== null) return null;
  if (!activeThreadBranch || !currentGitBranch || activeThreadBranch === currentGitBranch) return null;
  return { threadBranch: activeThreadBranch, currentBranch: currentGitBranch };
}

/** Web's `branchMismatchKey`. */
export function branchMismatchKey(threadId: string | null, mismatch: BranchMismatch | null): string | null {
  if (!threadId || !mismatch) return null;
  return `${threadId}:${mismatch.threadBranch}:${mismatch.currentBranch}`;
}

/** Web's `shouldShowBranchMismatchBanner`: composer autofocus makes focus unreliable as draft intent, so content decides. */
export function shouldShowBranchMismatchBanner(input: {
  readonly hasMismatch: boolean;
  readonly isDismissed: boolean;
  readonly composerHasContent: boolean;
  readonly wasShownForCurrentMismatch: boolean;
}): boolean {
  if (!input.hasMismatch || input.isDismissed) return false;
  return input.composerHasContent || input.wasShownForCurrentMismatch;
}

const sessionDismissedKeys = new Set<string>();
const revealedKeys = new Map<string, string>();

/** Web's `dismissBranchMismatchForSession`. */
export function dismissBranchMismatchForSession(key: string): void {
  sessionDismissedKeys.add(key);
}

export function isBranchMismatchDismissedForSession(key: string | null): boolean {
  return key !== null && sessionDismissedKeys.has(key);
}

/** What the banner shows for a thread, or null: web's `showBranchMismatchBanner` with its revealed-key memory. */
export function branchMismatchBannerFor(input: {
  readonly threadId: string | null;
  readonly mismatch: BranchMismatch | null;
  readonly composerHasContent: boolean;
}): { readonly key: string; readonly mismatch: BranchMismatch } | null {
  const key = branchMismatchKey(input.threadId, input.mismatch);
  const show = shouldShowBranchMismatchBanner({
    hasMismatch: input.mismatch !== null,
    isDismissed: isBranchMismatchDismissedForSession(key),
    composerHasContent: input.composerHasContent,
    wasShownForCurrentMismatch: key !== null && revealedKeys.get(input.threadId ?? "") === key,
  });
  if (input.threadId !== null) {
    if (show && key !== null) revealedKeys.set(input.threadId, key);
    else if (revealedKeys.get(input.threadId) !== key) revealedKeys.delete(input.threadId);
  }
  return show && key !== null && input.mismatch !== null ? { key, mismatch: input.mismatch } : null;
}

/** Web's `BranchRestoreConfirmHost` copy. */
export const branchRestoreConfirm = (threadBranch: string) => ({
  title: `Switch to ${threadBranch}?`,
  message: "You have uncommitted changes. They'll carry over to the other branch, or block the switch if they conflict.",
  confirmLabel: "Switch branch",
  destructive: false,
});

type Command<Input, Output = unknown> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<ProviderCommandResult<Output>>;

export interface BranchRestoreDeps {
  /** Web's `canWriteSourceControl`: `AuthSourceControlWriteScope`. */
  readonly canWriteSourceControl: (environmentId: EnvironmentId) => boolean;
  /** `vcs.switchRef`. */
  readonly switchRef: Command<{ readonly cwd: string; readonly refName: string }, { readonly refName?: string | null }>;
  /** `commands.updateMetadata`. */
  readonly updateMetadata: Command<{ readonly threadId: ThreadId; readonly branch: string; readonly worktreePath: null }>;
  readonly refreshStatus: (environmentId: EnvironmentId, cwd: string) => void;
  readonly confirm: (request: ReturnType<typeof branchRestoreConfirm>) => Promise<boolean>;
  /** Web's error toasts. */
  readonly notify: (title: string, description: string) => void;
  readonly publishRestoring: (threadKeys: readonly string[]) => void;
}

export interface BranchRestoreTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The thread's recorded branch. */
  readonly branch: string | null;
  /** The project folder the checkout lives in (`activeProjectCwd`). */
  readonly projectCwd: string;
  readonly mismatch: BranchMismatch;
  readonly hasWorkingTreeChanges: boolean;
}

function failureText(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return (
    T3State.ClientErrors.gitCommandErrorDetail(error) ??
    (error instanceof Error ? T3State.ClientErrors.thrownErrorMessage(error) : null) ??
    "An error occurred."
  );
}

export function createBranchRestore(deps: BranchRestoreDeps) {
  const restoring = new Set<string>();
  const publish = () => deps.publishRestoring([...restoring]);
  const keyOf = (target: BranchRestoreTarget) => `${target.environmentId}:${target.threadId}`;

  async function switchCheckout(target: BranchRestoreTarget): Promise<void> {
    const { environmentId, threadId, mismatch } = target;
    if (!deps.canWriteSourceControl(environmentId)) return;
    const key = keyOf(target);
    if (restoring.has(key)) return;
    restoring.add(key);
    publish();
    const finish = () => {
      restoring.delete(key);
      publish();
    };
    const switched = await deps.switchRef({ environmentId, input: { cwd: target.projectCwd, refName: mismatch.threadBranch } });
    if (switched._tag === "Failure") {
      finish();
      if (switched.interrupted !== true) deps.notify("Failed to switch checkout", failureText(switched.cause));
      return;
    }
    if (!deps.canWriteSourceControl(environmentId)) {
      finish();
      return;
    }
    const nextBranch = switched.value.refName ?? mismatch.threadBranch;
    if (nextBranch !== target.branch) {
      const updated = await deps.updateMetadata({ environmentId, input: { threadId, branch: nextBranch, worktreePath: null } });
      if (updated._tag === "Failure") {
        finish();
        if (updated.interrupted !== true) deps.notify("Checkout switched, but the thread could not be updated", failureText(updated.cause));
        deps.refreshStatus(environmentId, target.projectCwd);
        return;
      }
    }
    deps.refreshStatus(environmentId, target.projectCwd);
    finish();
  }

  return {
    isRestoring: (environmentId: EnvironmentId, threadId: ThreadId) => restoring.has(`${environmentId}:${threadId}`),
    /** Web's `handleRestoreThreadBranch`: a dirty checkout asks first. */
    async restore(target: BranchRestoreTarget): Promise<void> {
      if (!deps.canWriteSourceControl(target.environmentId)) return;
      if (target.hasWorkingTreeChanges && !(await deps.confirm(branchRestoreConfirm(target.mismatch.threadBranch)))) return;
      await switchCheckout(target);
    },
  };
}
