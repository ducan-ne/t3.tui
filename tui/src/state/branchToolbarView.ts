/**
 * What the composer's branch toolbar shows for the active draft or thread, derived from `TuiAppState`:
 * web's `BranchToolbar.tsx` (which controls exist and which are locked), `ChatView.tsx` (`envLocked`, the
 * effective env mode, the strip's visibility) and `useLogicalProjectEnvironments` (the Run on list).
 * The rules themselves live in `./branchToolbar.ts`.
 */
import { DEFAULT_CLIENT_SETTINGS, T3State, type EnvironmentId } from "../t3-bridge/index.ts";
import type { ActiveDraftViewState, TuiAppState } from "../ui/types.ts";
import {
  isThreadEnvironmentLocked,
  offersWorkspaceModes,
  resolveCheckoutBranch,
  resolveBranchToolbarValue,
  resolveBranchTriggerLabel,
  resolveCurrentWorkspaceLabel,
  resolveEffectiveEnvMode,
  resolveEnvModeLabel,
  resolveLockedWorkspaceLabel,
  resolvePreviousWorktreeSeed,
  worktreeRepositoryIsGit,
  shouldShowComposerContextStrip,
  shouldShowEnvironmentIndicator,
  sortEnvironmentOptions,
  type EnvMode,
  type EnvironmentOption,
  type PreviousWorktreeSeed,
} from "./branchToolbar.ts";

type RawThreadShell = NonNullable<TuiAppState["rawThreadShells"]>[number];
type ThreadRuntime = RawThreadShell["runtime"];

export interface BranchToolbarContext {
  readonly environmentId: string;
  readonly projectId: string;
  /** The project's checkout root; `null` until the project loads. */
  readonly projectCwd: string | null;
  readonly draft: ActiveDraftViewState | null;
  readonly thread: RawThreadShell | null;
  readonly threadId: string | null;
  readonly worktreePath: string | null;
  readonly threadBranch: string | null;
  readonly runtime: ThreadRuntime | null;
  readonly isScratchProject: boolean;
  readonly isGitRepo: boolean;
  /** Whether a New worktree send needs a picked base branch (web `planComposerTurn`). */
  readonly requiresWorktreeBase: boolean;
  /** `null` for a detached HEAD; the thread's branch until the checkout's status is known. */
  readonly currentGitBranch: string | null;
  readonly envMode: EnvMode;
  readonly startFromOrigin: boolean;
  /** Web `envLocked`: a conversation, a session or an imported native session fixes the environment. */
  readonly envLocked: boolean;
  /** Web `envModeLocked`. */
  readonly envModeLocked: boolean;
  readonly offersWorkspaceModes: boolean;
}

function vcsStatusOf(state: TuiAppState): { readonly isRepo?: boolean; readonly refName?: string | null } | null {
  const status = state.activeVcsStatus;
  return typeof status === "object" && status !== null ? (status as { isRepo?: boolean; refName?: string | null }) : null;
}

/** The thread or draft the toolbar acts on, with web's `ChatView` derivations. Null with neither. */
export function deriveBranchToolbarContext(state: TuiAppState): BranchToolbarContext | null {
  const draft = state.activeDraft ?? null;
  const thread =
    draft === null && state.activeThreadId !== null
      ? (state.rawThreadShells?.find((candidate) => String(candidate.id) === state.activeThreadId) ?? null)
      : null;
  if (draft === null && thread === null) return null;
  const environmentId = draft !== null ? draft.environmentId : String(thread!.environmentId);
  const projectId = draft !== null ? draft.projectId : String(thread!.projectId);
  const project = state.rawProjects?.find(
    (candidate) => String(candidate.id) === projectId && String(candidate.environmentId) === environmentId,
  );
  const projectCwd = project?.workspaceRoot ?? draft?.workspaceRoot ?? null;
  const status = vcsStatusOf(state);
  const isGitRepo = status?.isRepo !== false;
  const worktreePath = draft !== null ? draft.worktreePath : (thread!.worktreePath ?? null);
  const runtime = thread?.runtime ?? null;
  const projection = state.activeThreadProjection?.thread ?? null;
  const envLocked =
    thread !== null &&
    isThreadEnvironmentLocked({
      messageCount: Math.max(state.messages.length, state.activeThreadProjection?.messages?.length ?? 0),
      hasRuntime: runtime !== null,
      activeProviderThreadId: projection?.activeProviderThreadId ?? null,
    });
  const isScratchProject = project?.isScratch === true;
  const workspaceModes = offersWorkspaceModes({ isScratchProject, isGitRepo, tracksGitRepositories: false });
  return {
    environmentId,
    projectId,
    projectCwd,
    draft,
    thread,
    threadId: thread === null ? null : String(thread.id),
    worktreePath,
    threadBranch: draft !== null ? draft.branch : (thread!.branch ?? null),
    runtime,
    isScratchProject,
    isGitRepo,
    requiresWorktreeBase:
      worktreeRepositoryIsGit(
        status?.isRepo,
        state.environments?.find((entry) => entry.environmentId === environmentId)?.serverConfig ?? state.serverConfig,
      ) === true,
    currentGitBranch: resolveCheckoutBranch(status as never, draft !== null ? draft.branch : (thread!.branch ?? null)),
    envMode: resolveEffectiveEnvMode({
      activeWorktreePath: worktreePath,
      hasServerThread: thread !== null,
      draftThreadEnvMode: draft?.envMode,
    }),
    startFromOrigin: draft?.startFromOrigin ?? false,
    envLocked,
    // A started or server thread never changes workspace mode (no `canOverrideServerThreadEnvMode`).
    envModeLocked: envLocked || thread !== null,
    offersWorkspaceModes: workspaceModes,
  };
}

/** Web `useLogicalProjectEnvironments`: the machines holding the project's logical checkout, pinned first. */
export function deriveEnvironmentOptions(state: TuiAppState, context: BranchToolbarContext): readonly EnvironmentOption[] {
  const project = state.rawProjects?.find(
    (candidate) => String(candidate.id) === context.projectId && String(candidate.environmentId) === context.environmentId,
  );
  if (project === undefined) return [];
  const grouping = T3State.ProjectGroupingState.selectProjectGroupingSettings(state.clientSettings ?? DEFAULT_CLIENT_SETTINGS);
  const logicalKey = T3State.ProjectGroupingState.deriveLogicalProjectKeyFromSettings(project, grouping);
  const environments = state.environments ?? [];
  const primaryEnvironmentId = environments[0]?.environmentId;
  const seen = new Set<string>();
  const options: EnvironmentOption[] = [];
  for (const candidate of state.rawProjects ?? []) {
    const environmentId = String(candidate.environmentId);
    if (seen.has(environmentId)) continue;
    if (T3State.ProjectGroupingState.deriveLogicalProjectKeyFromSettings(candidate, grouping) !== logicalKey) continue;
    seen.add(environmentId);
    const environment = environments.find((entry) => entry.environmentId === environmentId);
    options.push({
      environmentId: environmentId as EnvironmentId,
      projectId: String(candidate.id),
      label: environment?.label ?? environmentId,
      isPrimary: environmentId === primaryEnvironmentId,
      pinned: environment?.pinned === true,
    });
  }
  return sortEnvironmentOptions(options);
}

export interface BranchToolbarLine {
  readonly host: { readonly label: string; readonly interactive: boolean } | null;
  readonly workspace: { readonly label: string; readonly interactive: boolean } | null;
  readonly branch: { readonly label: string; readonly interactive: boolean } | null;
  readonly previousWorktree: PreviousWorktreeSeed | null;
}

export function previousWorktreeSeedOf(state: TuiAppState, context: BranchToolbarContext): PreviousWorktreeSeed | null {
  // Web offers it to an unsent draft whose workspace is not locked.
  if (context.thread !== null || context.envModeLocked || !context.offersWorkspaceModes) return null;
  const threads = (state.rawThreadShells ?? []).filter(
    (thread) => String(thread.projectId) === context.projectId && String(thread.environmentId) === context.environmentId,
  );
  return resolvePreviousWorktreeSeed({
    threads: threads.map((thread) => ({
      branch: thread.branch ?? null,
      worktreePath: thread.worktreePath ?? null,
      updatedAt: String(thread.updatedAt),
      archivedAt: thread.archivedAt == null ? null : String(thread.archivedAt),
    })),
    currentWorktreePath: context.worktreePath,
  });
}

export function canPickEnvironment(options: readonly EnvironmentOption[], context: BranchToolbarContext): boolean {
  // Web: `canChangeEnvironment` also needs an unsent draft.
  return options.length > 1 && !context.envLocked && context.draft !== null;
}

/** Web `BranchToolbar`: which of Run on, Workspace and Branch show, and which of them open a picker. */
export function deriveBranchToolbarLine(state: TuiAppState): BranchToolbarLine | null {
  const context = deriveBranchToolbarContext(state);
  if (context === null) return null;
  const options = deriveEnvironmentOptions(state, context);
  const activeEnvironment = options.find((option) => option.environmentId === context.environmentId) ?? null;
  const pickable = canPickEnvironment(options, context);
  const showEnvironmentIndicator = shouldShowEnvironmentIndicator({
    activeEnvironment,
    canPickEnvironment: options.length > 1,
  });
  const showGitControls = context.offersWorkspaceModes;
  const strip = shouldShowComposerContextStrip({
    isDraftHeroState: context.draft !== null,
    persistInActiveThreads: state.clientSettings?.persistComposerContextStrip === true,
    hasActiveProject: context.projectCwd !== null,
    workspaceModesOffered: context.offersWorkspaceModes,
    showEnvironmentIndicator,
  });
  if (!strip) return null;
  const hostLabel = activeEnvironment?.label ?? state.environments?.find((entry) => entry.environmentId === context.environmentId)?.label ?? "This device";
  const workspaceLabel = context.envModeLocked
    ? resolveLockedWorkspaceLabel(context.worktreePath, context.envMode)
    : context.envMode === "worktree"
      ? resolveEnvModeLabel("worktree")
      : resolveCurrentWorkspaceLabel(context.worktreePath);
  const seed = previousWorktreeSeedOf(state, context);
  const branchLabel = resolveBranchTriggerLabel({
    activeWorktreePath: context.worktreePath,
    effectiveEnvMode: context.envMode,
    resolvedActiveBranch: resolveBranchToolbarValue({
      envMode: context.envMode,
      activeWorktreePath: context.worktreePath,
      activeThreadBranch: context.threadBranch,
      currentGitBranch: context.currentGitBranch,
    }),
    resolvedActiveBranchIsRemote: null,
    startFromOrigin: context.startFromOrigin,
  });
  return {
    host: showEnvironmentIndicator ? { label: hostLabel, interactive: pickable } : null,
    workspace: showGitControls ? { label: workspaceLabel, interactive: !context.envModeLocked } : null,
    branch: showGitControls && context.isGitRepo ? { label: branchLabel, interactive: true } : null,
    previousWorktree: seed,
  };
}
