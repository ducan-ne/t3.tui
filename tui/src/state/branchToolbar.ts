/**
 * The composer's branch toolbar rules, ported from web where they live only in `apps/web`:
 * `components/BranchToolbar.logic.ts`, `state/paginatedBranches.ts`, `hooks/useOrderWhileOpen.ts` and the
 * ordering in `hooks/useLogicalProjectEnvironments.ts`. `tui/test/differential/branchToolbar.test.ts` runs
 * each function against web's own module. The helpers web already shares (`refSearchMatches`,
 * `sanitizeNewRefName`, `mergeBranchRefPages`) come from `@t3tools/shared` and `@t3tools/client-runtime`.
 */
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import {
  T3Shared,
  T3State,
  trimAsciiWhitespace,
  type EnvironmentId,
  type VcsListRefsResult,
  type VcsRef,
} from "../t3-bridge/index.ts";

export const { deriveLocalBranchNameFromRemoteRef, refSearchMatches, sanitizeNewRefName } = T3Shared.GitShared;
export const { mergeBranchRefPages, resolveDefaultWorktreeBaseBranch } = T3State.VcsState;
export const { resolveCheckoutBranch } = T3State.CheckoutBranch;

export type EnvMode = "local" | "worktree";

/** Web `toBranchActionErrorMessage`: a toast shows a Git failure's detail, not its operation and cwd prefix. */
export function toBranchActionErrorMessage(error: unknown): string {
  return T3State.ClientErrors.gitCommandErrorDetail(error) ?? T3State.ClientErrors.thrownErrorMessage(error) ?? "An error occurred.";
}

/**
 * Web `useComposerSend`'s `projectIsGitRepo`: unknown until the checkout's status arrives, except that a server
 * which requires a base in every worktree launch is treated as a repository.
 */
export function worktreeRepositoryIsGit(
  knownIsGitRepo: boolean | undefined,
  serverConfig: { readonly environment: { readonly capabilities: { readonly worktreeLaunchWithoutBaseRef?: boolean } } } | null | undefined,
): boolean | undefined {
  return knownIsGitRepo ?? (serverConfig?.environment.capabilities.worktreeLaunchWithoutBaseRef === true ? undefined : true);
}

/** Web `offersWorkspaceModes`: whether a new thread may choose between Current checkout and New worktree. */
export function offersWorkspaceModes(input: {
  isScratchProject: boolean;
  isGitRepo: boolean;
  tracksGitRepositories: boolean;
}): boolean {
  return !input.isScratchProject && (input.isGitRepo || input.tracksGitRepositories);
}

export function resolveEnvModeLabel(mode: EnvMode): string {
  return mode === "worktree" ? "New worktree" : "Current checkout";
}

export function resolveCurrentWorkspaceLabel(activeWorktreePath: string | null): string {
  return activeWorktreePath ? "Current worktree" : resolveEnvModeLabel("local");
}

export function resolveLockedWorkspaceLabel(activeWorktreePath: string | null, effectiveEnvMode: EnvMode): string {
  if (activeWorktreePath) return activeWorktreePath.split(/[\\/]/).findLast(Boolean) ?? "Worktree";
  return effectiveEnvMode === "worktree" ? resolveEnvModeLabel("worktree") : "Local checkout";
}

export interface PreviousWorktreeSeed {
  branch: string | null;
  worktreePath: string;
}

export function resolvePreviousWorktreeSeed(input: {
  threads: ReadonlyArray<{
    branch: string | null;
    worktreePath: string | null;
    updatedAt: string;
    archivedAt?: string | null;
  }>;
  currentWorktreePath: string | null;
}): PreviousWorktreeSeed | null {
  let latest: { branch: string | null; worktreePath: string; updatedAt: number } | null = null;
  for (const thread of input.threads) {
    if (!thread.worktreePath || thread.worktreePath === input.currentWorktreePath || (thread.archivedAt ?? null) !== null) {
      continue;
    }
    const updatedAt = T3State.ThreadSortState.toSortableTimestamp(thread.updatedAt);
    if (updatedAt === null) continue;
    if (latest === null || updatedAt > latest.updatedAt) {
      latest = { branch: thread.branch, worktreePath: thread.worktreePath, updatedAt };
    }
  }
  return latest === null ? null : { branch: latest.branch, worktreePath: latest.worktreePath };
}

export function resolvePreviousWorktreeLabel(seed: PreviousWorktreeSeed): string {
  return seed.branch ? `Previous worktree (${seed.branch})` : "Previous worktree";
}

export function resolveEffectiveEnvMode(input: {
  activeWorktreePath: string | null;
  hasServerThread: boolean;
  draftThreadEnvMode: EnvMode | undefined;
  preparingWorktree?: boolean;
}): EnvMode {
  const { activeWorktreePath, hasServerThread, draftThreadEnvMode, preparingWorktree } = input;
  if (!hasServerThread) {
    if (activeWorktreePath) return "local";
    return draftThreadEnvMode === "worktree" ? "worktree" : "local";
  }
  return activeWorktreePath || preparingWorktree ? "worktree" : "local";
}

export function resolveDraftEnvModeAfterBranchChange(input: {
  nextWorktreePath: string | null;
  currentWorktreePath: string | null;
  effectiveEnvMode: EnvMode;
}): EnvMode {
  const { nextWorktreePath, currentWorktreePath, effectiveEnvMode } = input;
  if (nextWorktreePath) return "worktree";
  if (effectiveEnvMode === "worktree" && !currentWorktreePath) return "worktree";
  return "local";
}

export function resolveBranchToolbarValue(input: {
  envMode: EnvMode;
  activeWorktreePath: string | null;
  activeThreadBranch: string | null;
  /** From `resolveCheckoutBranch`: `null` when the checkout has a detached HEAD. */
  currentGitBranch: string | null;
}): string | null {
  const { envMode, activeWorktreePath, activeThreadBranch, currentGitBranch } = input;
  if (envMode === "worktree" && !activeWorktreePath) {
    return activeThreadBranch ?? currentGitBranch;
  }
  return currentGitBranch;
}

export function resolveBranchTriggerLabel(input: {
  activeWorktreePath: string | null;
  effectiveEnvMode: EnvMode;
  resolvedActiveBranch: string | null;
  resolvedActiveBranchIsRemote: boolean | null;
  startFromOrigin: boolean;
}): string {
  const { activeWorktreePath, effectiveEnvMode, resolvedActiveBranch, resolvedActiveBranchIsRemote, startFromOrigin } = input;
  if (!resolvedActiveBranch) return "Select ref";
  if (effectiveEnvMode === "worktree" && !activeWorktreePath) {
    return startFromOrigin && resolvedActiveBranchIsRemote === false
      ? `From ${resolvedActiveBranch} (remote)`
      : `From ${resolvedActiveBranch}`;
  }
  return resolvedActiveBranch;
}

/** Keeps a picked ref's worktree claim only when a read in that worktree still finds it held there. */
export function resolveConfirmedSelectedRef(
  listedRef: VcsRef,
  freshRead: { readonly refs: ReadonlyArray<VcsRef> } | null,
): VcsRef {
  const checkedOut =
    freshRead?.refs.some(
      (ref) => ref.name === listedRef.name && !ref.isRemote && (ref.current || ref.worktreePath === listedRef.worktreePath),
    ) ?? false;
  return checkedOut ? listedRef : { ...listedRef, worktreePath: null };
}

export function resolveBranchSelectionTarget(input: {
  activeProjectCwd: string;
  activeProjectCheckoutRoot?: string | undefined;
  activeWorktreePath: string | null;
  refName: Pick<VcsRef, "isDefault" | "worktreePath">;
}): {
  checkoutCwd: string;
  nextWorktreePath: string | null;
  reuseExistingWorktree: boolean;
  staysInActiveCheckout: boolean;
} {
  const { activeProjectCwd, activeWorktreePath, refName } = input;
  const { workspaceRelativeFilePath } = T3Shared.PathShared;

  if (refName.worktreePath) {
    const isProjectCheckout =
      input.activeProjectCheckoutRoot === undefined
        ? workspaceRelativeFilePath(activeProjectCwd, refName.worktreePath) !== null
        : workspaceRelativeFilePath(input.activeProjectCheckoutRoot, refName.worktreePath) === ".";
    const nextWorktreePath = isProjectCheckout ? null : refName.worktreePath;
    return {
      checkoutCwd: refName.worktreePath,
      nextWorktreePath,
      reuseExistingWorktree: true,
      staysInActiveCheckout: nextWorktreePath === activeWorktreePath,
    };
  }

  const nextWorktreePath = activeWorktreePath !== null && refName.isDefault ? null : activeWorktreePath;
  return {
    checkoutCwd: nextWorktreePath ?? activeProjectCwd,
    nextWorktreePath,
    reuseExistingWorktree: false,
    staysInActiveCheckout: nextWorktreePath === activeWorktreePath,
  };
}

type ThreadStructureRuntime = NonNullable<Parameters<typeof T3State.ThreadExecutionState.threadRuntimeHasInterruptibleRun>[0]> | null;

/** Web `derivePhase` + `deriveCanInterruptRunningThread(true, runtime)`: preparing and starting runs can be interrupted. */
function canInterruptRunningThread(runtime: ThreadStructureRuntime): boolean {
  const phase =
    runtime === null
      ? "disconnected"
      : runtime.status === "preparing" || runtime.status === "starting" || runtime.status === "queued"
        ? "connecting"
        : runtime.status === "running" || runtime.status === "waiting"
          ? "running"
          : "ready";
  return phase === "running" || T3State.ThreadExecutionState.threadRuntimeHasInterruptibleRun(runtime);
}

export function isWorktreeChangeBlocked(input: {
  runtime: ThreadStructureRuntime;
  currentWorktreePath: string | null;
  nextWorktreePath: string | null;
}): boolean {
  return input.nextWorktreePath !== input.currentWorktreePath && canInterruptRunningThread(input.runtime);
}

export const WORKTREE_CHANGE_BLOCKED_MESSAGE = "Stop the current turn to switch worktrees.";

export function shouldIncludeBranchPickerItem(input: {
  itemValue: string;
  normalizedQuery: string;
  createBranchItemValue: string | null;
  checkoutPullRequestItemValue: string | null;
}): boolean {
  const { itemValue, normalizedQuery, createBranchItemValue, checkoutPullRequestItemValue } = input;
  if (normalizedQuery.length === 0) return true;
  if (createBranchItemValue && itemValue === createBranchItemValue) return true;
  if (checkoutPullRequestItemValue && itemValue === checkoutPullRequestItemValue) return true;
  if (refSearchMatches(itemValue, normalizedQuery)) return true;
  const sanitizedQuery = sanitizeNewRefName(normalizedQuery);
  return sanitizedQuery.length > 0 && sanitizedQuery !== normalizedQuery && refSearchMatches(itemValue, sanitizedQuery);
}

/** Web `isPaginatedBranchesNextPagePending`. */
export function isPaginatedBranchesNextPagePending<E>(
  results: ReadonlyArray<AsyncResult.AsyncResult<VcsListRefsResult, E>>,
): boolean {
  const lastResult = results.at(-1);
  return results.length > 1 && lastResult?.waiting === true && Option.isNone(AsyncResult.value(lastResult));
}

/** The list a Run on or branch picker shows: the query's trim, as web's `usePaginatedBranches` sends it. */
export function trimmedRefQuery(query: string): string {
  return trimAsciiWhitespace(query);
}

export interface EnvironmentOption {
  readonly environmentId: EnvironmentId;
  readonly projectId: string | null;
  readonly label: string;
  readonly isPrimary: boolean;
  readonly pinned: boolean;
}

/** Web `useLogicalProjectEnvironments`' order: pinned first, then the primary machine, then by label. */
export function sortEnvironmentOptions<T extends Pick<EnvironmentOption, "label" | "isPrimary" | "pinned"> & { readonly environmentId: string }>(
  options: readonly T[],
): T[] {
  return options.toSorted((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId);
  });
}

/** Web `isPinnedSectionBoundary`: the first unpinned row after a pinned run gets a separator. */
export function isPinnedSectionBoundary<T>(items: ReadonlyArray<T>, index: number, isPinned: (item: T) => boolean): boolean {
  if (index <= 0 || isPinned(items[index]!)) return false;
  for (let i = 0; i < index; i += 1) {
    if (!isPinned(items[i]!)) return false;
  }
  return true;
}

/** Web `keepOrder` of `useOrderWhileOpen`: items in `order` by key, unseen ones after in their own order. */
export function keepOrder<T>(items: ReadonlyArray<T>, order: ReadonlyArray<string> | null, key: (item: T) => string): T[] {
  if (order === null) return [...items];
  const rank = new Map(order.map((itemKey, index) => [itemKey, index]));
  return items
    .map((item, index) => ({ item, rank: rank.get(key(item)) ?? order.length + index }))
    .toSorted((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

/** Web `shouldShowEnvironmentIndicator`. */
export function shouldShowEnvironmentIndicator(input: {
  activeEnvironment: { readonly isPrimary: boolean } | null;
  canPickEnvironment: boolean;
}): boolean {
  if (input.canPickEnvironment) return true;
  return input.activeEnvironment !== null && !input.activeEnvironment.isPrimary;
}

/** Web `shouldShowComposerContextStrip`. */
export function shouldShowComposerContextStrip(input: {
  isDraftHeroState: boolean;
  persistInActiveThreads: boolean;
  hasActiveProject: boolean;
  workspaceModesOffered: boolean;
  showEnvironmentIndicator: boolean;
}): boolean {
  return (
    input.hasActiveProject &&
    (input.isDraftHeroState || (input.persistInActiveThreads && (input.workspaceModesOffered || input.showEnvironmentIndicator)))
  );
}

/** Web `isThreadEnvironmentLocked` (ChatView.logic.ts): a conversation, a session or an imported native session fixes the environment. */
export function isThreadEnvironmentLocked(input: {
  readonly messageCount: number;
  readonly hasRuntime: boolean;
  readonly activeProviderThreadId: unknown | null;
}): boolean {
  return input.messageCount > 0 || input.hasRuntime || input.activeProviderThreadId !== null;
}
