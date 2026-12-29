/**
 * Every thread operation of the sidebar, the thread menu and the keymap, as web's `hooks/useThreadActions.ts`
 * and `hooks/useThreadActionMenu.ts` run them: the same command and payload, the same permission gates and
 * guards, the same undo, navigation and failure notices. `createLiveTuiStore` wires the dependencies and exposes
 * `actions` as its `TuiAppActions` entries.
 *
 * Web call sites, by function: `archiveThread`, `unarchiveThread`, `deleteThread` (stop the session, delete, drop
 * local state, open the fallback thread, remove an orphaned worktree), `settleThread`, `unsettleThread`,
 * `snoozeThread`, `unsnoozeThread`, `sendPin`/`pinThread`, `unpinThread`, `setThreadAutoSettle`,
 * `useAcknowledgeThreadWoke`, `useMarkThreadUnread`, `runUndoPlan` are `useThreadActions.ts`; `attemptSettle`,
 * `performSnooze` and `planForwardNavigation` are `Sidebar.tsx`; the title commit is `Sidebar.tsx`
 * `commitRename`; `menuContext` and the regenerate/turn-into-project cases are `useThreadActionMenu.ts`.
 */
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import type { AsyncResult } from "effect/reactivity";

import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
  T3Shared,
  T3State,
  type AuthSessionState,
  type EnvironmentId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type { ConfirmRequest } from "./archivedThreads.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { sessionHasScope } from "./settingsWrites.ts";
import { deriveSidebarModel } from "./sidebarProjection.ts";
import {
  canMarkLatestRunUnread,
  formatWorktreePathForDisplay,
  getFallbackThreadIdAfterDelete,
  getOrphanedWorktreePathForThread,
  isThreadTriageAction,
  shouldNavigateAfterThreadPark,
  threadActionRequiresOperate,
  topOfPinnedRunOrderKey,
} from "./threadActionLogic.ts";
import type { ThreadReorderDependencies } from "./threadReorder.ts";
import type { ThreadUndoNotices } from "./threadUndoNotice.ts";
import type { ThreadMenuContext, TuiAppActions, TuiAppState } from "../ui/types.ts";

const ThreadUndo = T3State.ThreadUndoState;
const { scopedThreadKey, scopeThreadRef, parseScopedThreadKey } = T3State.EnvironmentScope;

type Shell = T3State.ModelsState.EnvironmentThreadShell;
type Ref = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type Result<T = unknown> = ProviderCommandResult<T>;

/** The thread commands this module sends (`createThreadEnvironmentAtoms`' names). */
export type ThreadCommandName =
  | "archive"
  | "unarchive"
  | "delete"
  | "settle"
  | "unsettle"
  | "snooze"
  | "unsnooze"
  | "pin"
  | "unpin"
  | "setAutoSettle"
  | "markUnread"
  | "visit"
  | "stopSession"
  | "updateMetadata"
  | "regenerateTitle"
  | "reorderActive"
  | "reorderPin";

/** The slice of an environment's server config these actions read. */
export interface ThreadActionsServerConfig {
  readonly environment?: { readonly capabilities?: Readonly<Record<string, unknown>> };
  readonly settings?: unknown;
  readonly shellThreadFamilies?: boolean;
  readonly scratchWorkspaceRoot?: string | null;
}

export interface ThreadActionsDependencies {
  readonly state: () => TuiAppState;
  /** Sends `commands[name]` for one environment; looked up on every call. */
  readonly command: (name: ThreadCommandName, request: { readonly environmentId: EnvironmentId; readonly input: object }) => Promise<Result<any>>;
  readonly session: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  /** The environment's server config; null until it has loaded. */
  readonly serverConfig: (environmentId: EnvironmentId) => ThreadActionsServerConfig | null;
  readonly worktreeThreadIds: (environmentId: EnvironmentId, worktreePath: string) => Promise<Result<{ readonly threadIds: readonly string[] }>>;
  readonly threadFamily: (environmentId: EnvironmentId, threadId: ThreadId) => Promise<Result<{ readonly threads: readonly Shell[] }>>;
  /** `orchestration.archivedShellSnapshot`, fetched fresh. */
  readonly archivedSnapshot: (environmentId: EnvironmentId) => Promise<Result<ArchivedSnapshot>>;
  readonly removeWorktree: (request: { readonly environmentId: EnvironmentId; readonly input: { readonly cwd: string; readonly path: string; readonly force: boolean } }) => Promise<Result>;
  readonly refreshVcsStatus: (request: { readonly environmentId: EnvironmentId; readonly input: { readonly cwd: string } }) => Promise<Result>;
  readonly createProjectFromThread: (request: { readonly environmentId: EnvironmentId; readonly input: { readonly threadId: ThreadId } }) => Promise<Result>;
  readonly confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Web's toast: shown in the status line as `title: description`. */
  readonly notify: (title: string, description?: string) => void;
  readonly delegatedUnderParent: () => ReadonlySet<string>;
  readonly navigateToThread: (ref: Ref, options?: { readonly replace?: boolean }) => void;
  /** Web's `router.navigate({ to: "/" })`: no thread open. */
  readonly navigateHome: (options?: { readonly replace?: boolean }) => void;
  /** Web's sidebar `navigateToThread` clears the thread selection; router navigations keep it. */
  readonly endSidebarSelection: () => void;
  /** Web's `handleNewThread(projectRef)`: a new draft in the project. */
  readonly openDraft: (environmentId: EnvironmentId, projectId: string) => void;
  /** Web's `waitForThreadShell`: resolves once the shell lists the thread. */
  readonly waitForThread: (ref: Ref) => Promise<boolean>;
  /** Drops the thread's composer draft, uploads and per-thread panel state (web `clearDeletedThreadPanelState` and friends). */
  readonly clearLocalThreadState: (ref: Ref) => void;
  /** Web's `refreshArchivedThreadsForEnvironment`. */
  readonly refreshArchived: (environmentId: EnvironmentId) => void;
  readonly undoNotices: ThreadUndoNotices;
  readonly now?: () => Date;
}

export class ThreadArchiveBlockedError extends Schema.TaggedError<ThreadArchiveBlockedError>()(
  "ThreadArchiveBlockedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "Cannot archive while the provider is active.";
  }
}

export class ThreadSettlementUnsupportedError extends Schema.TaggedError<ThreadSettlementUnsupportedError>()(
  "ThreadSettlementUnsupportedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "This environment's server does not support settling yet. Update the server to use Settle.";
  }
}

export class ThreadSnoozeUnsupportedError extends Schema.TaggedError<ThreadSnoozeUnsupportedError>()(
  "ThreadSnoozeUnsupportedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "This environment's server does not support snoozing yet. Update the server to use Snooze.";
  }
}

export class ThreadSnoozeBlockedError extends Schema.TaggedError<ThreadSnoozeBlockedError>()(
  "ThreadSnoozeBlockedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "This thread is waiting on you. Respond to the pending request before snoozing it.";
  }
}

export class ThreadAutoSettleOptOutUnsupportedError extends Schema.TaggedError<ThreadAutoSettleOptOutUnsupportedError>()(
  "ThreadAutoSettleOptOutUnsupportedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "This environment's server does not support turning auto-settle off per thread yet. Update the server to use it.";
  }
}

export class ThreadPinningUnsupportedError extends Schema.TaggedError<ThreadPinningUnsupportedError>()(
  "ThreadPinningUnsupportedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "This environment's server does not support pinning yet. Update the server to use Pin.";
  }
}

export class ThreadPinReorderUnsupportedError extends Schema.TaggedError<ThreadPinReorderUnsupportedError>()(
  "ThreadPinReorderUnsupportedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "This environment's server does not support reordering pinned threads yet. Update the server to reorder pins.";
  }
}

export class ThreadActiveReorderUnsupportedError extends Schema.TaggedError<ThreadActiveReorderUnsupportedError>()(
  "ThreadActiveReorderUnsupportedError",
  { environmentId: Schema.String, threadId: Schema.String },
) {
  override get message(): string {
    return "Update this environment's server to reorder active threads.";
  }
}

// These Undos restore a thread's place in the list, which archiving or deleting it ends.
const LIST_PLACEMENT_UNDO_KINDS = ["settle", "snooze", "pin"];

const failure = (error: unknown): Result<never> => ({ _tag: "Failure", cause: Cause.fail(error) });
const success = <T>(value: T): Result<T> => ({ _tag: "Success", value });
const isInterrupted = (result: Result<unknown>) =>
  result._tag === "Failure" && (result.interrupted === true || Cause.hasInterruptsOnly(result.cause));

/** The message web shows for a failed command (`thrownErrorMessage(squashAtomCommandFailure(result))`). */
export function commandFailureMessage(result: Result<unknown>): string {
  if (result._tag !== "Failure") return "An error occurred.";
  const error = T3State.RuntimeState.squashAtomCommandFailure(result as never);
  return T3State.ClientErrors.thrownErrorMessage(error) ?? "An error occurred.";
}

/** An environment's archived threads and their projects; the rows do not name their environment. */
export interface ArchivedSnapshot {
  readonly threads: readonly Shell[];
  readonly projects: readonly { readonly id: string; readonly workspaceRoot: string }[];
}

export interface ThreadActionsController {
  /** The thread entries of `TuiAppActions`. */
  readonly actions: Pick<
    TuiAppActions,
    | "pinThread"
    | "archiveThread"
    | "settleThread"
    | "deleteThread"
    | "snoozeThread"
    | "unsnoozeThread"
    | "renameThread"
    | "markThreadUnread"
    | "toggleThreadRead"
    | "regenerateThreadTitle"
    | "dismissWoke"
    | "reorderPinnedThread"
    | "reorderActiveThread"
    | "sweepThreads"
    | "setAutoSettleBehavior"
    | "turnThreadIntoProject"
    | "undoThreadAction"
    | "releaseThreadUndoShortcut"
    | "threadMenuContext"
  >;
  /** Web's `unarchiveThread`, for callers that need its result (`navigate` follows the thread afterwards). */
  unarchiveThread(ref: Ref, options?: { readonly navigate?: boolean }): Promise<Result>;
  /** Web `attemptSettle`, with the threads settling together (`settleThreads`). Null when the thread is already settling. */
  attemptSettle(ref: Ref, options?: { readonly coSettlingKeys?: ReadonlySet<string> }): Promise<Result<any> | null>;
  /** Web `performSnooze`: the outcome, for a caller that reports several at once (`snoozeThreads`). */
  performSnooze(
    ref: Ref,
    snoozedUntil: string,
    options?: { readonly coSnoozingKeys?: ReadonlySet<string> },
  ): Promise<{ readonly status: "skipped" | "success" } | { readonly status: "interrupted" } | { readonly status: "failure"; readonly result: Result<unknown> }>;
  /** Web `deleteThread`, with the keys already deleted by a bulk delete. */
  deleteThread(ref: Ref, options?: { readonly deletedThreadKeys?: ReadonlySet<string> }): Promise<Result>;
  /** The writes a thread move runs (`threadReorder.ts`), with web's gates and notices. */
  readonly moves: Pick<
    ThreadReorderDependencies,
    | "configLoaded"
    | "operateGranted"
    | "pin"
    | "unpin"
    | "unsettle"
    | "unsnooze"
    | "settle"
    | "settling"
    | "reorderPinned"
    | "reorderActive"
    | "notify"
    | "failureMessage"
    | "isInterrupted"
  >;
}

export function createThreadActions(deps: ThreadActionsDependencies): ThreadActionsController {
  const nowIso = () => (deps.now?.() ?? new Date()).toISOString();
  const settling = new Set<string>();
  const snoozing = new Set<string>();

  // -- Reads -----------------------------------------------------------------------------------------------------
  const shells = (): readonly Shell[] => deps.state().rawThreadShells ?? [];
  const readShell = (ref: Ref): Shell | null =>
    shells().find((shell) => String(shell.id) === String(ref.threadId) && String(shell.environmentId) === String(ref.environmentId)) ?? null;
  const refOf = (shell: Pick<Shell, "environmentId" | "id">): Ref => ({
    environmentId: shell.environmentId as EnvironmentId,
    threadId: shell.id as ThreadId,
  });
  const refById = (threadId: string): Ref | null => {
    const shell = shells().find((candidate) => String(candidate.id) === threadId);
    return shell === undefined ? null : refOf(shell);
  };
  const keyOf = (ref: Ref) => scopedThreadKey(scopeThreadRef(ref.environmentId, ref.threadId));
  /** Web's `getCurrentRouteThreadRef`. */
  const routeRef = (): Ref | null => {
    const activeThreadId = deps.state().activeThreadId;
    if (activeThreadId === null || activeThreadId === undefined) return null;
    const shell = shells().find((candidate) => String(candidate.id) === activeThreadId);
    return shell === undefined ? null : refOf(shell);
  };
  const isRoute = (ref: Ref) => {
    const route = routeRef();
    return route !== null && route.threadId === ref.threadId && route.environmentId === ref.environmentId;
  };
  /** The user moved elsewhere while a write was pending: web's "any non-REPLACE history action". */
  const navigatedAway = (ref: Ref, draftBefore: boolean) => {
    const state = deps.state();
    if (state.activeThreadId !== null && state.activeThreadId !== undefined && state.activeThreadId !== ref.threadId) return true;
    return !draftBefore && state.activeDraft != null;
  };
  const config = (environmentId: EnvironmentId) => deps.serverConfig(environmentId);
  const configLoaded = (environmentId: EnvironmentId) => config(environmentId) !== null;
  const supportsAutoSettleOptOut = (environmentId: EnvironmentId) =>
    config(environmentId)?.environment?.capabilities?.threadAutoSettleOptOut === true;

  // -- Permission gates (`use-orchestration-command.ts`) ------------------------------------------------------------
  const operateGranted = (environmentId: EnvironmentId) =>
    sessionHasScope(deps.session(environmentId), AuthOrchestrationOperateScope);
  /** Settle, snooze and their undo queue offline: allowed until the host answered without the scope. */
  const triagePermitted = (environmentId: EnvironmentId) =>
    !T3State.SessionState.sessionDeniesScope(deps.session(environmentId), AuthOrchestrationOperateScope);
  const operateDenied = (message: string): Result<never> =>
    failure(new EnvironmentAuthorizationError({ requiredScope: AuthOrchestrationOperateScope, message }));
  const gated = async (
    name: ThreadCommandName,
    ref: Ref,
    input: object,
    permitted: (environmentId: EnvironmentId) => boolean = operateGranted,
  ): Promise<Result<any>> => {
    if (!permitted(ref.environmentId)) return operateDenied("This connection cannot change threads or projects.");
    return deps.command(name, { environmentId: ref.environmentId, input: { threadId: ref.threadId, ...input } });
  };
  /** Web's `threadOperationFailure`. */
  const threadOperationFailure = (ref: Ref): Result<never> | null =>
    operateGranted(ref.environmentId) ? null : operateDenied("This connection cannot change threads.");

  const reportFailure = (title: string, result: Result<unknown>) => {
    if (result._tag !== "Failure" || isInterrupted(result)) return;
    deps.notify(title, commandFailureMessage(result));
  };

  // -- Undo ------------------------------------------------------------------------------------------------------
  const expireThreadUndos = (ref: Ref, kinds: readonly string[]) => {
    for (const kind of kinds) ThreadUndo.invalidate(kind, keyOf(ref));
  };

  const runUndoPlan = (ref: Ref, plan: T3State.ThreadUndoState.ThreadUndoPlan): Promise<Result<any>> => {
    let cancelledOnDevice = false;
    return ThreadUndo.executeThreadUndo(
      plan,
      async (step): Promise<Result<any>> => {
        if (cancelledOnDevice && !ThreadUndo.restoresAfterDeviceCancel(step, readShell(ref))) return success(undefined);
        switch (step.action) {
          case "unsettle": {
            const result = await unsettleThread(ref, step.restoreUnsettledAt);
            cancelledOnDevice = result._tag === "Success" && ThreadUndo.cancelledOnDevice(result.value);
            return result;
          }
          case "unsnooze":
            return unsnoozeThread(ref);
          case "pin":
            return sendPin(ref, step.orderKey === undefined ? {} : { orderKey: step.orderKey });
          case "reorderActive":
            return reorderActiveThread(ref, step.orderKey);
          case "snooze": {
            const result = await ThreadUndo.restoreSnooze(plan, step, async () => {
              const sent = await gated("snooze", ref, { snoozedUntil: step.snoozedUntil }, triagePermitted);
              return sent as never;
            });
            if (result === "wake") return unsnoozeThread(ref);
            return result === "skip" ? success(undefined) : (result as unknown as Result<any>);
          }
        }
      },
      (result) => result._tag === "Success",
    );
  };

  // -- Archive and delete ----------------------------------------------------------------------------------------
  const markWokeVisited = (ref: Ref, shell: Shell) => {
    const wokeAt = T3State.ThreadSettledState.threadWokeAt(shell as never, { now: nowIso() });
    if (wokeAt === null || !configLoaded(ref.environmentId)) return;
    void deps.command("visit", { environmentId: ref.environmentId, input: { threadId: ref.threadId, visitedAt: wokeAt } });
  };

  /** The environment's archive as it is now; null when it cannot be read. */
  const readArchivedSnapshot = async (environmentId: EnvironmentId): Promise<ArchivedSnapshot | null> => {
    const result = await deps.archivedSnapshot(environmentId);
    return result._tag === "Success" ? result.value : null;
  };

  async function unarchiveThread(ref: Ref, options: { readonly navigate?: boolean } = {}): Promise<Result> {
    ThreadUndo.invalidate("archive", keyOf(ref));
    const requestingThreadId = deps.state().activeThreadId;
    const result = await gated("unarchive", ref, {});
    if (result._tag === "Failure") return result;
    deps.refreshArchived(ref.environmentId);
    if (options.navigate === true) {
      // The reply arrives before the shell stream, and an unlisted thread cannot be opened.
      await deps.waitForThread(ref);
      if (deps.state().activeThreadId !== requestingThreadId) return result;
      deps.navigateToThread(ref);
    }
    return result;
  }

  async function archiveThread(ref: Ref, options: { readonly onArchived?: () => void } = {}): Promise<Result> {
    const thread = readShell(ref);
    if (thread === null) return success(undefined);
    if (!T3State.ModelsState.threadRuntimeCanArchive(thread.runtime)) {
      return failure(new ThreadArchiveBlockedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    const shouldNavigateToDraft = isRoute(ref);
    const draftBefore = deps.state().activeDraft != null;
    const action = ThreadUndo.begin("archive", keyOf(ref));
    const archiveResult = await gated("archive", ref, {});
    if (archiveResult._tag === "Failure") {
      action.finish();
      return archiveResult;
    }
    const navigatedDuringArchive = navigatedAway(ref, draftBefore);
    expireThreadUndos(ref, LIST_PLACEMENT_UNDO_KINDS);
    markWokeVisited(ref, thread);
    deps.refreshArchived(ref.environmentId);
    options.onArchived?.();
    deps.undoNotices.show({
      action: "Archived",
      claim: action,
      undo: () => unarchiveThread(ref, { navigate: shouldNavigateToDraft }),
      failureTitle: "Failed to undo archive",
    });
    if (shouldNavigateToDraft && !navigatedDuringArchive) deps.openDraft(ref.environmentId, String(thread.projectId));
    return archiveResult;
  }

  async function deleteThread(target: Ref, options: { readonly deletedThreadKeys?: ReadonlySet<string> } = {}): Promise<Result> {
    const permissionFailure = threadOperationFailure(target);
    if (permissionFailure) return permissionFailure;
    const liveThread = readShell(target);
    const archivedSnapshot = liveThread === null ? await readArchivedSnapshot(target.environmentId) : null;
    const archivedThread = archivedSnapshot?.threads.find((shell) => shell.id === target.threadId) ?? null;
    const thread = liveThread ?? (archivedThread === null ? null : ({ ...archivedThread, environmentId: target.environmentId } as Shell));
    const environmentConfig = config(target.environmentId);
    if (thread === null) {
      let threads: readonly Pick<Shell, "id" | "lineage">[] = shells().filter((shell) => shell.environmentId === target.environmentId);
      if (environmentConfig?.shellThreadFamilies === true) {
        const family = await deps.threadFamily(target.environmentId, target.threadId);
        if (family._tag === "Success") threads = [...family.value.threads];
      }
      const result = await deps.command("delete", { environmentId: target.environmentId, input: { threadId: target.threadId } });
      if (result._tag === "Success") {
        for (const sideChat of [
          target,
          ...threads
            .filter((entry) => entry.lineage.sideChat === true && entry.lineage.parentThreadId === target.threadId)
            .map((entry) => ({ environmentId: target.environmentId, threadId: entry.id as ThreadId })),
        ]) {
          deps.clearLocalThreadState(sideChat);
        }
        expireThreadUndos(target, [...LIST_PLACEMENT_UNDO_KINDS, "archive"]);
        deps.refreshArchived(target.environmentId);
      }
      return result;
    }
    const environmentThreads = shells().filter((shell) => shell.environmentId === target.environmentId);
    const liveThreadIds = new Set(environmentThreads.map((shell) => shell.id));
    const archivedShells = (snapshot: ArchivedSnapshot | null): readonly Shell[] =>
      (snapshot?.threads ?? []).map((shell) => ({ ...shell, environmentId: target.environmentId }) as Shell);
    const knownThreads = [
      ...environmentThreads,
      ...(archivedThread === null ? [] : archivedShells(archivedSnapshot).filter((shell) => !liveThreadIds.has(shell.id))),
    ];
    const state = deps.state();
    const threadProject =
      state.rawProjects?.find((project) => project.environmentId === target.environmentId && project.id === thread.projectId) ??
      (archivedThread === null ? undefined : archivedSnapshot?.projects.find((project) => project.id === thread.projectId)) ??
      null;
    const deletedIds = options.deletedThreadKeys !== undefined && options.deletedThreadKeys.size > 0
      ? new Set<string>(
          [...options.deletedThreadKeys].flatMap((threadKey) => {
            const parsed = parseScopedThreadKey(threadKey);
            return parsed !== null && parsed.environmentId === target.environmentId ? [String(parsed.threadId)] : [];
          }),
        )
      : undefined;
    const family =
      environmentConfig?.shellThreadFamilies === true && thread.worktreePath !== null
        ? await deps.threadFamily(target.environmentId, target.threadId)
        : null;
    const entries: readonly Pick<Shell, "id" | "lineage">[] =
      family?._tag === "Success" ? [...knownThreads, ...family.value.threads] : knownThreads;
    const removedIds = new Set<string>(deletedIds);
    const visited = new Set<string>([String(target.threadId), ...removedIds]);
    // Mirrors Orchestrator.liveDeletionCascadeIds: side chats and subagents cascade.
    for (const parentId of visited) {
      for (const { id, lineage } of entries) {
        if (lineage.parentThreadId !== parentId) continue;
        if (lineage.sideChat === true || lineage.relationshipToParent === "subagent") {
          visited.add(String(id));
          removedIds.add(String(id));
        }
      }
    }
    const survivingThreads = knownThreads.filter((entry) => entry.id === target.threadId || !removedIds.has(String(entry.id)));
    const environmentProjects = (state.rawProjects ?? []).filter((project) => project.environmentId === target.environmentId);
    const orphanedAmong = (
      candidates: ReadonlyArray<Pick<Shell, "id" | "worktreePath">>,
      projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
    ) =>
      getOrphanedWorktreePathForThread(
        candidates.map((candidate) => ({ id: String(candidate.id), worktreePath: candidate.worktreePath })),
        String(target.threadId),
        projects,
      );
    const findOrphanedWorktreePath = async (candidates: ReadonlyArray<Pick<Shell, "id" | "worktreePath">>) => {
      const knownProjects = [...environmentProjects, ...(archivedThread === null ? [] : (archivedSnapshot?.projects ?? []))];
      const worktreePath = orphanedAmong(candidates, knownProjects);
      if (worktreePath === null) return null;
      // A shell that leaves idle subagent children out cannot prove nobody else uses the worktree, so the server's
      // list decides. A failed read keeps the worktree.
      if (environmentConfig?.shellThreadFamilies !== true) {
        // Without that list, deleting an archived thread re-reads the archive, so a concurrent archive on another
        // client keeps its checkout.
        if (archivedThread === null) return worktreePath;
        const fresh = await readArchivedSnapshot(target.environmentId);
        if (fresh === null) return null;
        const surviving = (shell: Shell) => shell.id !== target.threadId && !removedIds.has(String(shell.id));
        return orphanedAmong(
          [
            ...candidates,
            ...shells().filter((shell) => shell.environmentId === target.environmentId && surviving(shell)),
            ...archivedShells(fresh).filter(surviving),
          ],
          [...knownProjects, ...fresh.projects],
        );
      }
      const occupants = await deps.worktreeThreadIds(target.environmentId, worktreePath);
      return occupants._tag === "Success" &&
        !occupants.value.threadIds.some((threadId) => threadId !== target.threadId && !removedIds.has(threadId))
        ? worktreePath
        : null;
    };
    const orphanedWorktreePath = await findOrphanedWorktreePath(survivingThreads);
    const displayWorktreePath = orphanedWorktreePath ? formatWorktreePathForDisplay(orphanedWorktreePath) : null;
    let canDeleteWorktree = false;
    if (
      orphanedWorktreePath !== null &&
      threadProject !== null &&
      !T3State.ProjectsState.isScratchProject(threadProject, environmentConfig?.scratchWorkspaceRoot)
    ) {
      const permissionFailureAfterSession = threadOperationFailure(target);
      if (permissionFailureAfterSession) return permissionFailureAfterSession;
      canDeleteWorktree = sessionHasScope(deps.session(target.environmentId), AuthSourceControlWriteScope);
    }
    let shouldDeleteWorktree = false;
    const environmentSettings = environmentConfig?.settings;
    const automaticWorktreeCleanup = environmentSettings
      ? T3Shared.ProjectSettings.resolveWorktreeCleanup(environmentSettings as never, thread.projectId as never).worktreeOnDelete
      : false;
    if (canDeleteWorktree && !automaticWorktreeCleanup) {
      try {
        shouldDeleteWorktree = await deps.confirm({
          title: "Delete worktree",
          message: [
            "This thread is the only one linked to this worktree:",
            displayWorktreePath ?? orphanedWorktreePath ?? "",
            "",
            "Delete the worktree too?",
          ].join("\n"),
          confirmLabel: "Delete",
          destructive: true,
        });
      } catch (error) {
        return failure(error);
      }
    }

    // Not awaited: a thread's commands run in order, and the delete hides the row at once.
    if (thread.runtime !== null) void deps.command("stopSession", { environmentId: target.environmentId, input: { threadId: target.threadId } });

    const shouldNavigateToFallback = isRoute(target);
    const draftBefore = deps.state().activeDraft != null;
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: environmentThreads as never,
      deletedThreadId: String(target.threadId),
      deletedThreadIds: deletedIds ?? new Set<string>(),
      sortOrder: sortOrderOf(state),
      now: nowIso(),
      delegatedUnderParent: deps.delegatedUnderParent(),
    });
    const deleteResult = await deps.command("delete", { environmentId: target.environmentId, input: { threadId: target.threadId } });
    if (deleteResult._tag === "Failure") return deleteResult;
    const navigatedDuringDelete = navigatedAway(target, draftBefore);
    expireThreadUndos(target, [...LIST_PLACEMENT_UNDO_KINDS, "archive"]);
    deps.refreshArchived(target.environmentId);
    deps.clearLocalThreadState(target);
    // The server deletes the thread's side chats with it.
    const sideChats = entries.filter((entry) => entry.lineage.sideChat === true && entry.lineage.parentThreadId === target.threadId);
    for (const id of new Set(sideChats.map((entry) => entry.id))) {
      deps.clearLocalThreadState({ environmentId: target.environmentId, threadId: id as ThreadId });
    }

    if (shouldNavigateToFallback && !navigatedDuringDelete) {
      const fallback = fallbackThreadId === null ? null : readShell({ environmentId: target.environmentId, threadId: fallbackThreadId as ThreadId });
      // Web's delete navigates with `replace: true`: the fallback or the index takes the deleted thread's history entry.
      if (fallback === null) deps.navigateHome({ replace: true });
      else deps.navigateToThread(refOf(fallback), { replace: true });
    }

    if (!shouldDeleteWorktree || orphanedWorktreePath === null || threadProject === null) return deleteResult;
    // Another thread may have joined the worktree while the confirmation was open.
    const stillOrphaned = await findOrphanedWorktreePath([
      { id: target.threadId, worktreePath: orphanedWorktreePath } as never,
      ...shells().filter(
        (shell) => shell.environmentId === target.environmentId && shell.id !== target.threadId && !removedIds.has(String(shell.id)),
      ),
      ...(archivedThread === null
        ? []
        : archivedShells(archivedSnapshot).filter((shell) => shell.id !== target.threadId && !removedIds.has(String(shell.id)))),
    ]);
    if (stillOrphaned === null) return deleteResult;

    const removeResult: Result = sessionHasScope(deps.session(target.environmentId), AuthSourceControlWriteScope)
      ? await deps.removeWorktree({
          environmentId: target.environmentId,
          input: { cwd: threadProject.workspaceRoot, path: orphanedWorktreePath, force: true },
        })
      : failure(
          new EnvironmentAuthorizationError({
            requiredScope: AuthSourceControlWriteScope,
            message: "This connection can no longer remove worktrees.",
          }),
        );
    const refreshResult = removeResult._tag === "Success"
      ? await deps.refreshVcsStatus({ environmentId: target.environmentId, input: { cwd: threadProject.workspaceRoot } })
      : null;
    const cleanupFailure = removeResult._tag === "Failure" ? removeResult : refreshResult?._tag === "Failure" ? refreshResult : null;
    if (cleanupFailure !== null) {
      const removalFailed = removeResult._tag === "Failure";
      const message =
        T3State.ClientErrors.gitCommandErrorDetail(T3State.RuntimeState.squashAtomCommandFailure(cleanupFailure as never)) ??
        commandFailureMessage(cleanupFailure);
      deps.notify(
        removalFailed ? "Failed to delete worktree" : "Worktree deleted, but Git status refresh failed",
        removalFailed ? `Could not remove ${displayWorktreePath ?? orphanedWorktreePath}. ${message}` : message,
      );
      // Cleanup has its own notice; reporting its failure would falsely imply deletion failed.
    }
    return deleteResult;
  }

  // -- Settle, snooze, pin ---------------------------------------------------------------------------------------
  async function unsettleThread(ref: Ref, restoreUnsettledAt?: string | null): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadSettlementUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    ThreadUndo.invalidate("settle", keyOf(ref));
    // reason "user" pins active until real activity, suppressing auto-settle.
    return gated(
      "unsettle",
      ref,
      { reason: "user", ...(restoreUnsettledAt === undefined ? {} : { restoreUnsettledAt }) },
      triagePermitted,
    );
  }

  async function settleThread(ref: Ref): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadSettlementUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    const thread = readShell(ref);
    const undoPlan = ThreadUndo.planThreadUndo("settle", thread as never, { now: nowIso() });
    // An older unpin/snooze Undo would re-pin or re-snooze, and the server treats either as a promotion that
    // un-settles; settling supersedes them.
    ThreadUndo.invalidate("pin", keyOf(ref));
    ThreadUndo.invalidate("snooze", keyOf(ref));
    const action = ThreadUndo.begin("settle", keyOf(ref));
    const result = await gated("settle", ref, {}, triagePermitted);
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    if (thread !== null) markWokeVisited(ref, thread);
    deps.undoNotices.show({
      action: "Settled",
      claim: action,
      undo: () => runUndoPlan(ref, undoPlan),
      failureTitle: "Failed to undo settle",
    });
    return result;
  }

  async function unsnoozeThread(ref: Ref): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadSnoozeUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    ThreadUndo.invalidate("snooze", keyOf(ref));
    return gated("unsnooze", ref, { reason: "user" }, triagePermitted);
  }

  async function snoozeThread(ref: Ref, snoozedUntil: string): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadSnoozeUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    const thread = readShell(ref);
    if (thread !== null && !T3State.ThreadSettledState.canSnooze(thread as never, { now: nowIso() })) {
      return failure(new ThreadSnoozeBlockedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    // Read before the snooze replaces it: Undo puts an earlier wake time back.
    const undoPlan = ThreadUndo.planThreadUndo("snooze", thread as never, { now: nowIso() });
    const action = ThreadUndo.begin("snooze", keyOf(ref));
    const result = await gated("snooze", ref, { snoozedUntil }, triagePermitted);
    if (result._tag !== "Success") {
      action.finish();
      return result;
    }
    deps.undoNotices.show({
      action: "Snoozed",
      claim: action,
      undo: () => runUndoPlan(ref, undoPlan),
      failureTitle: undoPlan[0].action === "snooze" ? "Failed to undo snooze" : "Failed to wake thread",
    });
    return result;
  }

  async function sendPin(ref: Ref, options: { readonly orderKey?: string | null } = {}): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadPinningUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    const orderKey = options.orderKey === undefined ? topOfPinnedRunOrderKey(shells()) : (options.orderKey ?? undefined);
    ThreadUndo.invalidate("pin", keyOf(ref));
    // Pinning clears snooze, so older Settled or Snoozed undos would fight this pin.
    ThreadUndo.invalidate("settle", keyOf(ref));
    ThreadUndo.invalidate("snooze", keyOf(ref));
    return gated("pin", ref, orderKey !== undefined ? { orderKey } : {});
  }

  async function unpinThread(ref: Ref): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadPinningUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    const undoPlan = ThreadUndo.planThreadUndo("unpin", readShell(ref) as never, { now: nowIso() });
    const action = ThreadUndo.begin("pin", keyOf(ref));
    const result = await gated("unpin", ref, {});
    if (result._tag === "Success" && action.isCurrent()) {
      deps.undoNotices.show({
        action: "Unpinned",
        claim: action,
        undo: () => runUndoPlan(ref, undoPlan),
        failureTitle: "Failed to undo unpin",
      });
    } else {
      action.finish();
    }
    return result;
  }

  /** Web `reorderPinnedThread`: `thread.pin.reorder`. */
  async function reorderPinnedThread(ref: Ref, orderKey: string): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadPinReorderUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    ThreadUndo.invalidate("pin", keyOf(ref));
    return gated("reorderPin", ref, { orderKey });
  }

  /** Web `reorderActiveThread`: `thread.active.reorder`. */
  async function reorderActiveThread(ref: Ref, orderKey: string): Promise<Result<any>> {
    if (!configLoaded(ref.environmentId)) {
      return failure(new ThreadActiveReorderUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    return gated("reorderActive", ref, { orderKey });
  }

  async function setThreadAutoSettle(ref: Ref, enabled: boolean): Promise<Result<any>> {
    if (!supportsAutoSettleOptOut(ref.environmentId)) {
      return failure(new ThreadAutoSettleOptOutUnsupportedError({ environmentId: ref.environmentId, threadId: ref.threadId }));
    }
    return gated("setAutoSettle", ref, { enabled });
  }

  // -- Sidebar flows (`Sidebar.tsx`) -----------------------------------------------------------------------------
  /** Web `planForwardNavigation`: the next unsettled, awake thread after `ref` in the sidebar order; a new draft when none is left. */
  const planForwardNavigation = (ref: Ref, coParkingKeys?: ReadonlySet<string>, wrap = true): (() => void) | null => {
    if (!isRoute(ref)) return null;
    const shell = readShell(ref);
    const model = deriveSidebarModel(deps.state());
    const rows = model.mode === "inbox" ? model.inbox.orderedRows : model.projectGroups.flatMap((group) => group.rows);
    const currentIndex = rows.findIndex((row) => row.id === String(ref.threadId));
    const nextRefs = currentIndex === -1
      ? []
      : [...rows.slice(currentIndex + 1), ...(wrap ? rows.slice(0, currentIndex) : [])].flatMap((row) => {
          const candidate = { environmentId: row.environmentId as EnvironmentId, threadId: row.id as ThreadId };
          return row.section !== "settled" && row.section !== "snoozed" && !coParkingKeys?.has(keyOf(candidate)) ? [candidate] : [];
        });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = nowIso();
      const next = nextRefs.find((candidate) => {
        const thread = readShell(candidate);
        return thread !== null && thread.settledOverride !== "settled" && !T3State.ThreadSettledState.effectiveSnoozed(thread as never, { now });
      });
      if (next !== undefined) {
        // Web's `navigateToThread` clears the sidebar selection; a park that ends in a draft or the index (`router`) keeps it.
        deps.endSidebarSelection();
        deps.navigateToThread(next);
      } else if (shell !== null) deps.openDraft(ref.environmentId, String(shell.projectId));
      else deps.navigateHome();
    };
  };

  const currentThreadKey = (): string | null => {
    const route = routeRef();
    return route === null ? null : keyOf(route);
  };

  /** Web `attemptSettle`: settle, then leave the open thread for the next one. */
  const attemptSettle = async (ref: Ref, options: { readonly coSettlingKeys?: ReadonlySet<string> } = {}): Promise<Result<any> | null> => {
    const threadKey = keyOf(ref);
    if (settling.has(threadKey)) return null;
    settling.add(threadKey);
    const navigateAfterSettle = planForwardNavigation(ref, options.coSettlingKeys);
    const result = await settleThread(ref);
    settling.delete(threadKey);
    if (result._tag === "Failure") {
      reportFailure("Failed to settle thread", result);
      return result;
    }
    if (shouldNavigateAfterThreadPark({ threadKey, currentThreadKey: currentThreadKey(), action: "settle", now: nowIso(), thread: readShell(ref) })) {
      navigateAfterSettle?.();
    }
    return result;
  };

  /** Web `performSnooze`: snooze, then leave the open thread for the next one. The caller reports a failure. */
  const performSnooze = async (
    ref: Ref,
    snoozedUntil: string,
    options: { readonly coSnoozingKeys?: ReadonlySet<string> } = {},
  ): Promise<{ readonly status: "skipped" | "success" } | { readonly status: "interrupted" } | { readonly status: "failure"; readonly result: Result<unknown> }> => {
    const threadKey = keyOf(ref);
    if (snoozing.has(threadKey)) return { status: "skipped" };
    snoozing.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(ref, options.coSnoozingKeys);
    const result = await snoozeThread(ref, snoozedUntil);
    snoozing.delete(threadKey);
    if (result._tag === "Failure") return isInterrupted(result) ? { status: "interrupted" } : { status: "failure", result };
    if (shouldNavigateAfterThreadPark({ threadKey, currentThreadKey: currentThreadKey(), action: "snooze", now: nowIso(), thread: readShell(ref) })) {
      navigateAfterSnooze?.();
    }
    return { status: "success" };
  };

  /** Web `attemptSnooze`. */
  const attemptSnooze = async (ref: Ref, snoozedUntil: string): Promise<void> => {
    const outcome = await performSnooze(ref, snoozedUntil);
    if (outcome.status === "failure") reportFailure("Failed to snooze thread", outcome.result);
  };

  // -- Menu context (`useThreadActionMenu.readMenu`) ------------------------------------------------------------
  const menuContext = (threadId: string): ThreadMenuContext | null => {
    const ref = refById(threadId);
    const thread = ref === null ? null : readShell(ref);
    if (ref === null || thread === null) return null;
    const loaded = configLoaded(ref.environmentId);
    const now = nowIso();
    return {
      canOperate: operateGranted(ref.environmentId),
      canTriage: triagePermitted(ref.environmentId),
      supports: {
        settlement: loaded,
        autoSettleOptOut: supportsAutoSettleOptOut(ref.environmentId),
        snooze: loaded,
        pinning: loaded,
        titleRegeneration: loaded,
      },
      isSettled: loaded && thread.settledOverride === "settled",
      isSnoozed: loaded && T3State.ThreadSettledState.effectiveSnoozed(thread as never, { now }),
      canSnoozeNow: T3State.ThreadSettledState.canSnooze(thread as never, { now }),
      isRegeneratingTitle: thread.titleRegeneration != null,
      isRunning: !T3State.ModelsState.threadRuntimeCanArchive(thread.runtime),
      hasCompletedRun: canMarkLatestRunUnread(thread.latestRun as never, thread.source),
      autoSettleEnabled: thread.autoSettleDisabledAt == null,
      canTurnIntoProject: canTurnThreadIntoProject(ref, thread),
    };
  };

  /** Web `canTurnThreadIntoProject`: a No project thread that already has its own folder, on a server that can promote it. */
  const canTurnThreadIntoProject = (ref: Ref, thread: Shell): boolean => {
    const environmentConfig = config(ref.environmentId);
    if (!thread.worktreePath || thread.lineage.sideChat || environmentConfig?.environment?.capabilities?.threadProjectFromScratch !== true) return false;
    const project = deps.state().rawProjects?.find(
      (candidate) => candidate.environmentId === ref.environmentId && candidate.id === thread.projectId,
    );
    return project !== undefined && T3State.ProjectsState.isScratchProject(project, environmentConfig.scratchWorkspaceRoot);
  };

  /** The menu's operate gate (`useThreadActionMenu.run`): a read-only connection gets a notice instead of the write. */
  const menuActionPermitted = (ref: Ref, action: string): boolean => {
    if (!threadActionRequiresOperate(action)) return true;
    const permitted = isThreadTriageAction(action) ? triagePermitted(ref.environmentId) : operateGranted(ref.environmentId);
    if (!permitted) deps.notify("Thread action unavailable", "This connection cannot change threads.");
    return permitted;
  };

  const actions: ThreadActionsController["actions"] = {
    pinThread(threadId, pinned) {
      const ref = refById(threadId);
      if (ref === null) return;
      void (pinned ? sendPin(ref) : unpinThread(ref)).then((result) =>
        reportFailure(pinned ? "Failed to pin thread" : "Failed to unpin thread", result),
      );
    },
    archiveThread(threadId, archived) {
      const ref = refById(threadId);
      if (ref === null) return;
      if (!archived) {
        void unarchiveThread(ref).then((result) => reportFailure("Failed to unarchive thread", result));
        return;
      }
      let didArchive = false;
      void archiveThread(ref, { onArchived: () => (didArchive = true) }).then((result) =>
        reportFailure(didArchive ? "Thread archived, but navigation failed" : "Failed to archive thread", result),
      );
    },
    settleThread(threadId, settled) {
      const ref = refById(threadId);
      if (ref === null) return;
      if (settled) {
        void attemptSettle(ref);
        return;
      }
      void unsettleThread(ref).then((result) => reportFailure("Failed to un-settle thread", result));
    },
    deleteThread(threadId) {
      const ref = refById(threadId);
      if (ref === null) return;
      void deleteThread(ref).then((result) => {
        // A missing thread means cleanup failed after deletion; deleteThread already reported that.
        if (result._tag === "Failure" && !isInterrupted(result) && readShell(ref) !== null) reportFailure("Failed to delete thread", result);
      });
    },
    snoozeThread(threadId, snoozedUntil) {
      const ref = refById(threadId);
      if (ref === null) return;
      void attemptSnooze(ref, snoozedUntil);
    },
    unsnoozeThread(threadId) {
      const ref = refById(threadId);
      if (ref === null) return;
      void unsnoozeThread(ref).then((result) => reportFailure("Failed to wake thread", result));
    },
    renameThread(threadId, title) {
      const ref = refById(threadId);
      const thread = ref === null ? null : readShell(ref);
      if (ref === null || thread === null) return;
      if (!operateGranted(ref.environmentId)) return;
      const trimmed = title.trim();
      if (trimmed.length === 0) {
        deps.notify("Thread title cannot be empty");
        return;
      }
      if (trimmed === thread.title) return;
      void deps.command("updateMetadata", { environmentId: ref.environmentId, input: { threadId: ref.threadId, title: trimmed } }).then((result) =>
        reportFailure("Failed to rename thread", result),
      );
    },
    markThreadUnread(threadId) {
      const ref = refById(threadId);
      // The server refuses a read-only client, whose row must not change and then go back.
      if (ref === null || !configLoaded(ref.environmentId) || !operateGranted(ref.environmentId)) return;
      void deps.command("markUnread", { environmentId: ref.environmentId, input: { threadId: ref.threadId } }).then((result) =>
        reportFailure("Could not mark thread unread", result),
      );
    },
    /** Web's `thread.toggleRead`: false when the open thread has no result of its own to mark, so the key passes on. */
    toggleThreadRead(threadId) {
      const ref = refById(threadId);
      const thread = ref === null ? null : readShell(ref);
      if (
        ref === null ||
        thread === null ||
        !configLoaded(ref.environmentId) ||
        !operateGranted(ref.environmentId) ||
        !canMarkLatestRunUnread(thread.latestRun as never, thread.source) ||
        !T3State.ModelsState.threadRuntimeCanArchive(thread.runtime)
      ) {
        return false;
      }
      if (T3State.ThreadStatusState.hasUnseenCompletion(thread)) {
        const completedAt = thread.latestRun?.completedAt ?? thread.updatedAt;
        const visitedAt = Date.parse(thread.updatedAt) > Date.parse(completedAt) ? thread.updatedAt : completedAt;
        void deps.command("visit", { environmentId: ref.environmentId, input: { threadId: ref.threadId, visitedAt } });
      } else {
        this.markThreadUnread?.(threadId);
      }
      return true;
    },
    regenerateThreadTitle(threadId) {
      const ref = refById(threadId);
      const thread = ref === null ? null : readShell(ref);
      if (ref === null || thread === null) return;
      if (!menuActionPermitted(ref, "regenerate-title")) return;
      if (thread.titleRegeneration != null) return;
      void gated("regenerateTitle", ref, {}).then((result) => {
        if (result._tag === "Failure") {
          reportFailure("Failed to regenerate thread title", result);
          return;
        }
        const outcome = result.value as { readonly status?: string; readonly message?: string | null } | null;
        if (outcome?.status === "failed") deps.notify("Failed to regenerate thread title", outcome.message ?? "Title generation failed.");
        else if (outcome?.status === "unchanged") deps.notify("Title kept", "The current title already fits this thread.");
      });
    },
    reorderPinnedThread(threadId, orderKey) {
      const ref = refById(threadId);
      if (ref === null) return;
      void reorderPinnedThread(ref, orderKey).then((result) => reportFailure("Failed to reorder pinned threads", result));
    },
    reorderActiveThread(threadId, orderKey) {
      const ref = refById(threadId);
      if (ref === null) return;
      void reorderActiveThread(ref, orderKey).then((result) => reportFailure("Failed to reorder active threads", result));
    },
    /** Web `startActionSweep`'s `onEnd`: Settle runs `settleThreads`, the others one `attemptUnsettle` / `attemptUnsnooze` each. */
    sweepThreads(action, threadIds, section) {
      // `startActionSweep` `canApply`, run again at the release: the pressed row's section and a loaded server config.
      const sections = deriveSidebarModel(deps.state(), { inboxMode: true, now: nowIso() }).rowsByThreadId;
      const refs = threadIds.flatMap((threadId) => {
        const ref = refById(threadId);
        return ref !== null && configLoaded(ref.environmentId) && sections.get(threadId)?.section === section ? [ref] : [];
      });
      if (action === "settle") {
        const coSettlingKeys = new Set(refs.map(keyOf));
        for (const ref of refs) {
          const thread = readShell(ref);
          if (thread === null || thread.settledOverride === "settled") continue;
          void attemptSettle(ref, { coSettlingKeys });
        }
        return;
      }
      for (const ref of refs) {
        if (action === "unsettle") void unsettleThread(ref).then((result) => reportFailure("Failed to un-settle thread", result));
        else void unsnoozeThread(ref).then((result) => reportFailure("Failed to wake thread", result));
      }
    },
    dismissWoke(threadId) {
      const ref = refById(threadId);
      const thread = ref === null ? null : readShell(ref);
      if (ref === null || thread === null) return;
      const wokeAt = T3State.ThreadSettledState.threadWokeAt(thread as never, { now: nowIso() });
      if (wokeAt === null || !configLoaded(ref.environmentId)) return;
      void deps.command("visit", { environmentId: ref.environmentId, input: { threadId: ref.threadId, visitedAt: wokeAt } });
    },
    setAutoSettleBehavior(threadId, mode) {
      const ref = refById(threadId);
      if (ref === null) return;
      if (!menuActionPermitted(ref, "auto-settle")) return;
      void setThreadAutoSettle(ref, mode === "default").then((result) => reportFailure("Failed to update auto-settle", result));
    },
    turnThreadIntoProject(threadId) {
      const ref = refById(threadId);
      const thread = ref === null ? null : readShell(ref);
      if (ref === null || thread === null) return;
      if (!menuActionPermitted(ref, "turn-into-project")) return;
      void deps.createProjectFromThread({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }).then((result) => {
        if (result._tag === "Success") deps.notify("Project created", thread.title);
        else if (!isInterrupted(result)) reportFailure("Could not turn thread into a project", result);
      });
    },
    undoThreadAction: () => deps.undoNotices.undoLatest(),
    releaseThreadUndoShortcut: () => deps.undoNotices.releaseShortcut(),
    threadMenuContext: menuContext,
  };

  const moves: ThreadActionsController["moves"] = {
    configLoaded,
    operateGranted,
    pin: (ref, orderKey) => sendPin(ref, orderKey === undefined ? {} : { orderKey }),
    unpin: unpinThread,
    unsettle: (ref) => unsettleThread(ref),
    unsnooze: unsnoozeThread,
    settle: (ref) => attemptSettle(ref),
    settling: (ref) => settling.has(keyOf(ref)),
    reorderPinned: reorderPinnedThread,
    reorderActive: reorderActiveThread,
    notify: deps.notify,
    failureMessage: commandFailureMessage,
    isInterrupted,
  };

  return { actions, unarchiveThread, attemptSettle, performSnooze, deleteThread, moves };
}

function sortOrderOf(state: TuiAppState): "updated_at" | "created_at" {
  return (state.clientSettings as { readonly sidebarThreadSortOrder?: unknown } | undefined)?.sidebarThreadSortOrder === "created_at"
    ? "created_at"
    : "updated_at";
}
