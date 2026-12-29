/**
 * The composer's branch toolbar pickers as web runs them: `BranchToolbarBranchSelector.tsx` (the ref
 * list, checkout, create, status refresh), `BranchPicker.tsx` (search, paging, Start from remote),
 * `BranchToolbarEnvModeSelector.tsx` / `BranchToolbar.tsx` (Workspace, previous worktree) and
 * `BranchToolbarEnvironmentSelector.tsx` (Run on, pinned order). One picker is open at a time; its list is
 * published as `BranchToolbarPickerView` for the modal. Every write goes where web's does: `vcs.switchRef`
 * or `vcs.createRef` and then `thread.metadata.update` for a started thread, or the draft for a new one.
 */
import * as Cause from "effect/Cause";
import { Atom, AsyncResult, type AtomRegistry } from "effect/reactivity";

import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  T3State,
  type EnvironmentId,
  type VcsListRefsResult,
  type VcsRef,
} from "../t3-bridge/index.ts";
import type { ActiveDraftViewState, TuiAppState } from "../ui/types.ts";
import {
  isPaginatedBranchesNextPagePending,
  isPinnedSectionBoundary,
  isWorktreeChangeBlocked,
  keepOrder,
  mergeBranchRefPages,
  resolveBranchSelectionTarget,
  resolveBranchToolbarValue,
  resolveCheckoutBranch,
  resolveConfirmedSelectedRef,
  resolveCurrentWorkspaceLabel,
  resolveDefaultWorktreeBaseBranch,
  resolveDraftEnvModeAfterBranchChange,
  resolveEnvModeLabel,
  resolvePreviousWorktreeLabel,
  sanitizeNewRefName,
  shouldIncludeBranchPickerItem,
  toBranchActionErrorMessage,
  trimmedRefQuery,
  deriveLocalBranchNameFromRemoteRef,
  WORKTREE_CHANGE_BLOCKED_MESSAGE,
  type EnvMode,
  type EnvironmentOption,
} from "./branchToolbar.ts";
import {
  canPickEnvironment,
  deriveBranchToolbarContext,
  deriveEnvironmentOptions,
  previousWorktreeSeedOf,
  type BranchToolbarContext,
} from "./branchToolbarView.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { sessionHasScope } from "./settingsWrites.ts";

export type ToolbarPicker = "branch" | "workspace" | "host";

/** Web `VCS_REF_LIST_LIMIT`. */
const VCS_REF_LIST_LIMIT = 100;

export interface ToolbarPickerItem {
  readonly value: string;
  readonly label: string;
  /** Web's ref badge (current, worktree, remote, default) or a secondary line. */
  readonly detail: string | null;
  readonly selected: boolean;
  readonly disabled: boolean;
  /** Run on: the machine is pinned. */
  readonly pinned: boolean;
  /** A separator draws above this row (the first unpinned machine after pinned ones). */
  readonly separatorBefore: boolean;
  readonly kind: "ref" | "create" | "mode" | "host";
}

export interface BranchToolbarPickerView {
  readonly picker: ToolbarPicker;
  readonly title: string;
  readonly searchable: boolean;
  readonly query: string;
  readonly items: readonly ToolbarPickerItem[];
  /** Web's combobox status line ("Loading refs...", "Showing 100 of 240 refs"). */
  readonly status: string | null;
  readonly notice: string | null;
  readonly emptyText: string;
  /** The worktree base picker's Start from remote switch; null where it does not apply. */
  readonly startFromOrigin: boolean | null;
  readonly hasNextPage: boolean;
  readonly loading: boolean;
}

export interface BranchToolbarActions {
  /** Opens a picker as web's trigger or `composer.branch` / `composer.workspace` / `composer.host` do; false when it does not apply. */
  open(picker: ToolbarPicker): boolean;
  close(): void;
  setQuery(query: string): void;
  /** Picks the row with this value. */
  select(value: string): void;
  /** The list scrolled to its end: web's `onEndReached`. */
  loadMore(): void;
  toggleStartFromOrigin(): void;
  /** Run on's pin button. */
  togglePin(value: string): void;
  copyBranchName(name: string): void;
  /** `composer.previousWorktree`. */
  usePreviousWorktree(): boolean;
  /** `composer.cycleHost`. */
  cycleHost(): boolean;
  /** Whether a draft's worktree send has the base branch web requires; says so when not. */
  checkDraftSendReady(): boolean;
}

type Command = { readonly run: (registry: AtomRegistry.AtomRegistry, request: never) => import("effect/Effect").Effect<unknown, unknown> };

export interface BranchToolbarVcs {
  listRefs(target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> }): Atom.Atom<AsyncResult.AsyncResult<VcsListRefsResult, unknown>>;
  readonly readRefs: Command;
  readonly switchRef: Command;
  readonly createRef: Command;
  readonly refreshLocalStatusForPicker: Command;
}

export interface BranchToolbarDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly getState: () => TuiAppState;
  readonly vcs: BranchToolbarVcs;
  readonly commands: { readonly updateMetadata: Command };
  readonly run: <T>(command: Command, request: object) => Promise<ProviderCommandResult<T>>;
  readonly session: (environmentId: string) => Parameters<typeof sessionHasScope>[0];
  readonly setPinned: (environmentId: EnvironmentId, pinned: boolean) => Promise<ProviderCommandResult<unknown>>;
  readonly updateDraft: (patch: Partial<ActiveDraftViewState>) => void;
  readonly publish: (view: BranchToolbarPickerView | null) => void;
  readonly setModalOpen: (open: boolean) => void;
  readonly notify: (message: string) => void;
  readonly copy: (text: string) => void;
  /** The project's `newWorktreesStartFromOrigin` (web `activeProjectSettings`). */
  readonly newWorktreesStartFromOrigin: (environmentId: string, projectId: string) => boolean;
}

interface Session {
  readonly picker: ToolbarPicker;
  query: string;
  cursors: ReadonlyArray<number | undefined>;
  /** Run on keeps the order it had when it opened, so a pin does not move a row under the highlight. */
  order: ReadonlyArray<string> | null;
  unsubscribe: (() => void) | null;
  results: ReadonlyArray<AsyncResult.AsyncResult<VcsListRefsResult, unknown>>;
  /** The last data from this checkout, shown while a new search loads its first page. */
  settled: { readonly cwd: string; readonly data: VcsListRefsResult } | null;
}

const failureOf = (result: ProviderCommandResult<unknown>): unknown =>
  result._tag === "Failure" ? Cause.squash(result.cause) : undefined;

export function createBranchToolbarController(deps: BranchToolbarDeps): {
  readonly actions: BranchToolbarActions;
  /** Re-reads the state: refreshes an open picker and writes a new worktree draft's default base. */
  onState(): void;
  dispose(): void;
} {
  const { registry } = deps;
  let session: Session | null = null;
  let actionPending = false;
  let pickToken: symbol | null = null;
  const baseLookups = new Set<string>();

  const hasScope = (environmentId: string, scope: typeof AuthSourceControlWriteScope | typeof AuthOrchestrationOperateScope) =>
    sessionHasScope(deps.session(environmentId), scope);

  const stopSubscription = () => {
    session?.unsubscribe?.();
    if (session !== null) session.unsubscribe = null;
  };

  const branchCwdOf = (context: BranchToolbarContext) => context.worktreePath ?? context.projectCwd;

  // ---- the ref list (web `usePaginatedBranches`)
  const pageRequest = (context: BranchToolbarContext, cwd: string, query: string, cursor: number | undefined) => ({
    environmentId: context.environmentId as EnvironmentId,
    input: {
      cwd,
      ...(query.length > 0 ? { query } : {}),
      ...(cursor === undefined ? {} : { cursor }),
      limit: VCS_REF_LIST_LIMIT,
    },
  });
  const subscribePages = (current: Session, context: BranchToolbarContext, cwd: string) => {
    current.unsubscribe?.();
    // Web sends the sanitized, trimmed query: refs cannot contain spaces.
    const query = sanitizeNewRefName(trimmedRefQuery(current.query));
    const pages = Atom.make((get) => current.cursors.map((cursor) => get(deps.vcs.listRefs(pageRequest(context, cwd, query, cursor)))));
    current.unsubscribe = registry.subscribe(
      pages,
      (results) => {
        if (session !== current) return;
        current.results = results;
        const values = results.flatMap((result) => {
          const value = AsyncResult.getOrElse(result, () => null);
          return value === null ? [] : [value];
        });
        const first = values[0];
        const last = values.at(-1);
        if (first !== undefined && last !== undefined) {
          current.settled = {
            cwd,
            data: {
              refs: mergeBranchRefPages(values),
              isRepo: first.isRepo,
              hasPrimaryRemote: first.hasPrimaryRemote,
              nextCursor: last.nextCursor,
              totalCount: Math.max(...values.map((value) => value.totalCount)),
            },
          };
        }
        publishView();
      },
      { immediate: true },
    );
  };

  const refsOf = (current: Session) => current.settled?.data ?? null;

  // ---- the views
  const refBadge = (ref: VcsRef, projectCwd: string | null): string | null => {
    const secondaryWorktree = ref.worktreePath && projectCwd && ref.worktreePath !== projectCwd;
    return ref.current ? "current" : secondaryWorktree ? "worktree" : ref.isRemote ? "remote" : ref.isDefault ? "default" : null;
  };

  const blockedFor = (context: BranchToolbarContext, projectCheckoutRoot: string | undefined, ref: VcsRef, selectingBase: boolean) =>
    context.projectCwd !== null &&
    isWorktreeChangeBlocked({
      runtime: context.runtime as never,
      currentWorktreePath: context.worktreePath,
      nextWorktreePath: selectingBase
        ? null
        : resolveBranchSelectionTarget({
            activeProjectCwd: context.projectCwd,
            activeProjectCheckoutRoot: projectCheckoutRoot,
            activeWorktreePath: context.worktreePath,
            refName: ref,
          }).nextWorktreePath,
    });

  const projectCheckoutRootOf = (state: TuiAppState, context: BranchToolbarContext): string | undefined => {
    const status = state.activeVcsStatus as { workingTree?: { rootPath?: string } } | null;
    // The active status is the thread's own checkout; the project's is the same unless a worktree is active.
    return context.worktreePath === null ? status?.workingTree?.rootPath : undefined;
  };

  const isSelectingWorktreeBase = (context: BranchToolbarContext) =>
    context.envMode === "worktree" && !context.envLocked && context.worktreePath === null;

  const branchView = (current: Session, state: TuiAppState, context: BranchToolbarContext): BranchToolbarPickerView => {
    const canWriteSourceControl = hasScope(context.environmentId, AuthSourceControlWriteScope);
    const canOperateThread = context.thread === null || hasScope(context.environmentId, AuthOrchestrationOperateScope);
    const canChangeThreadBranch = canWriteSourceControl && canOperateThread;
    const selectingBase = isSelectingWorktreeBase(context);
    const data = refsOf(current);
    const refs = data?.refs ?? [];
    const trimmed = trimmedRefQuery(current.query);
    const normalized = trimmed.toLowerCase();
    const branchByName = new Map(refs.map((ref) => [ref.name, ref] as const));
    const newRefName = sanitizeNewRefName(trimmed);
    const createValue =
      canChangeThreadBranch && !selectingBase && trimmed.length > 0 && !branchByName.has(newRefName)
        ? `__create_new_branch__:${trimmed}`
        : null;
    const projectCheckoutRoot = projectCheckoutRootOf(state, context);
    const active = resolveBranchToolbarValue({
      envMode: context.envMode,
      activeWorktreePath: context.worktreePath,
      activeThreadBranch: context.threadBranch,
      // Web falls back to the listed current ref before the thread's branch while the status is unknown.
      currentGitBranch: resolveCheckoutBranch(
        state.activeVcsStatus as never,
        refs.find((ref) => ref.current)?.name ?? context.threadBranch,
      ),
    });
    const values = [...refs.map((ref) => ref.name), ...(createValue === null ? [] : [createValue])];
    const shown = normalized.length === 0
      ? values
      : values.filter((itemValue) =>
          shouldIncludeBranchPickerItem({
            itemValue,
            normalizedQuery: normalized,
            createBranchItemValue: createValue,
            checkoutPullRequestItemValue: null,
          }),
        );
    const items: ToolbarPickerItem[] = shown.flatMap((value): ToolbarPickerItem[] => {
      if (value === createValue) {
        return [{ value, label: `Create new ref "${newRefName}"`, detail: null, selected: false, disabled: false, pinned: false, separatorBefore: false, kind: "create" }];
      }
      const ref = branchByName.get(value);
      if (ref === undefined) return [];
      const disabled =
        !canOperateThread ||
        (!canWriteSourceControl &&
          !selectingBase &&
          (context.projectCwd === null ||
            !resolveBranchSelectionTarget({
              activeProjectCwd: context.projectCwd,
              activeProjectCheckoutRoot: projectCheckoutRoot,
              activeWorktreePath: context.worktreePath,
              refName: ref,
            }).reuseExistingWorktree)) ||
        blockedFor(context, projectCheckoutRoot, ref, selectingBase);
      return [{ value, label: ref.name, detail: refBadge(ref, context.projectCwd), selected: ref.name === active, disabled, pinned: false, separatorBefore: false, kind: "ref" }];
    });
    const hasNextPage = data?.nextCursor !== null && data?.nextCursor !== undefined;
    const failed = current.results.find((result) => result._tag === "Failure");
    const isPending = current.results.some((result) => result.waiting);
    const loadingFirst = data === null && isPending && failed === undefined;
    const fetchingNext = isPaginatedBranchesNextPagePending(current.results);
    const error =
      failed?._tag === "Failure"
        ? (() => {
            const cause = Cause.squash(failed.cause);
            return (cause instanceof Error ? T3State.ClientErrors.errorDisplayMessage(cause) : null) ?? "Failed to load refs.";
          })()
        : null;
    const total = data?.totalCount ?? 0;
    const status = error ?? (fetchingNext ? "Loading more refs..." : hasNextPage ? `Showing ${refs.length} of ${total} refs` : null);
    return {
      picker: "branch",
      title: selectingBase ? "Base branch" : "Branch",
      searchable: true,
      query: current.query,
      items,
      status,
      notice: refs.some((ref) => blockedFor(context, projectCheckoutRoot, ref, selectingBase)) ? WORKTREE_CHANGE_BLOCKED_MESSAGE : null,
      emptyText: loadingFirst ? "Loading refs..." : "No refs found.",
      startFromOrigin: selectingBase ? context.startFromOrigin : null,
      hasNextPage,
      loading: loadingFirst,
    };
  };

  const workspaceView = (state: TuiAppState, context: BranchToolbarContext): BranchToolbarPickerView => {
    const seed = previousWorktreeSeedOf(state, context);
    const items: ToolbarPickerItem[] = [
      { value: "local", label: resolveCurrentWorkspaceLabel(context.worktreePath), detail: null, selected: context.envMode === "local", disabled: context.envModeLocked, pinned: false, separatorBefore: false, kind: "mode" },
      { value: "worktree", label: resolveEnvModeLabel("worktree"), detail: null, selected: context.envMode === "worktree", disabled: context.envModeLocked, pinned: false, separatorBefore: false, kind: "mode" },
      ...(seed === null
        ? []
        : [{ value: "previous-worktree", label: "Previous worktree", detail: seed.branch, selected: false, disabled: context.envModeLocked, pinned: false, separatorBefore: false, kind: "mode" as const }]),
    ];
    return { picker: "workspace", title: "Workspace", searchable: false, query: "", items, status: null, notice: null, emptyText: "", startFromOrigin: null, hasNextPage: false, loading: false };
  };

  const hostView = (current: Session, state: TuiAppState, context: BranchToolbarContext): BranchToolbarPickerView => {
    const options = deriveEnvironmentOptions(state, context);
    const ordered = keepOrder(options, current.order, (option) => option.environmentId);
    const pinnedOf = (option: EnvironmentOption) => option.pinned;
    const items = ordered.map((option, index): ToolbarPickerItem => ({
      value: option.environmentId,
      label: option.label,
      detail: null,
      selected: option.environmentId === context.environmentId,
      disabled: context.envLocked,
      pinned: option.pinned,
      separatorBefore: isPinnedSectionBoundary(ordered, index, pinnedOf),
      kind: "host",
    }));
    return { picker: "host", title: "Run on", searchable: false, query: "", items, status: null, notice: null, emptyText: "", startFromOrigin: null, hasNextPage: false, loading: false };
  };

  const viewFor = (current: Session): BranchToolbarPickerView | null => {
    const state = deps.getState();
    const context = deriveBranchToolbarContext(state);
    if (context === null) return null;
    if (current.picker === "branch") return branchView(current, state, context);
    if (current.picker === "workspace") return workspaceView(state, context);
    return hostView(current, state, context);
  };

  /** A published view changes the state, which calls `onState` again: an unchanged view is not published twice. */
  let published: string | null = null;
  const publish = (view: BranchToolbarPickerView | null) => {
    const key = JSON.stringify(view);
    if (key === published) return;
    published = key;
    deps.publish(view);
  };

  function publishView() {
    if (session === null) return;
    const view = viewFor(session);
    if (view === null) {
      close();
      return;
    }
    publish(view);
  }

  function end(closeModal: boolean) {
    if (session === null) return;
    stopSubscription();
    session = null;
    publish(null);
    if (closeModal) deps.setModalOpen(false);
  }
  function close() {
    end(true);
  }

  // ---- thread and draft writes (web `setThreadBranch`)
  const reportSwitchFailure = (result: ProviderCommandResult<unknown>) => {
    if (result._tag === "Success" || result.interrupted === true) return;
    deps.notify(`Failed to switch ref. ${toBranchActionErrorMessage(failureOf(result))}`);
  };

  /** Web `moveServerThread`: moves a started thread's branch and checkout; false when the server refuses. */
  const moveServerThread = async (
    context: BranchToolbarContext,
    branch: string | null,
    worktreePath: string | null,
    expectedBranch?: string,
  ): Promise<boolean> => {
    const result = await deps.run(deps.commands.updateMetadata, {
      environmentId: context.environmentId,
      input: { threadId: context.threadId!, branch, worktreePath, ...(expectedBranch === undefined ? {} : { expectedBranch }) },
    });
    // Once a later pick moved the thread on, the server rightly refuses to move it back.
    const movedOn =
      expectedBranch !== undefined &&
      deps.getState().rawThreadShells?.find((thread) => String(thread.id) === context.threadId)?.branch !== expectedBranch;
    if (!movedOn) reportSwitchFailure(result);
    return result._tag === "Success";
  };

  const setThreadBranch = (
    context: BranchToolbarContext,
    branch: string | null,
    worktreePath: string | null,
    options: { readonly automatic?: boolean } = {},
  ): boolean => {
    const hasServerThread = context.thread !== null;
    if (hasServerThread && !hasScope(context.environmentId, AuthOrchestrationOperateScope)) return false;
    const state = deps.getState();
    const latest = deriveBranchToolbarContext(state) ?? context;
    if (options.automatic === true && (latest.runtime !== null || latest.worktreePath !== null)) return false;
    if (isWorktreeChangeBlocked({ runtime: latest.runtime as never, currentWorktreePath: latest.worktreePath, nextWorktreePath: worktreePath })) {
      deps.notify(WORKTREE_CHANGE_BLOCKED_MESSAGE);
      return false;
    }
    if (hasServerThread) {
      const threadId = context.threadId!;
      void deps
        .run(deps.commands.updateMetadata, {
          environmentId: context.environmentId,
          input: { threadId, branch, worktreePath, ...(options.automatic === true ? { expectedEmpty: true } : {}) },
        })
        .then((result) => {
          if (options.automatic !== true) reportSwitchFailure(result);
        });
      return true;
    }
    deps.updateDraft({
      branch,
      worktreePath,
      envMode: resolveDraftEnvModeAfterBranchChange({
        nextWorktreePath: worktreePath,
        currentWorktreePath: context.worktreePath,
        effectiveEnvMode: context.envMode,
      }),
    });
    return true;
  };

  /** Web `beginBranchPick`: the latest pick wins, and a draft whose workspace moved drops its pending pick. */
  const beginBranchPick = (context: BranchToolbarContext) => {
    const token = Symbol("branch-pick");
    pickToken = token;
    const draft = context.draft;
    return () => {
      if (pickToken !== token) return false;
      if (draft === null) return true;
      const current = deps.getState().activeDraft ?? null;
      return (
        current !== null &&
        current.draftId === draft.draftId &&
        current.environmentId === draft.environmentId &&
        current.projectId === draft.projectId &&
        current.envMode === draft.envMode &&
        current.worktreePath === draft.worktreePath
      );
    };
  };

  /** Web `runBranchAction`: needs source-control:write, and orchestration:operate for a started thread. */
  const runBranchAction = (context: BranchToolbarContext, action: () => Promise<void>) => {
    if (
      !hasScope(context.environmentId, AuthSourceControlWriteScope) ||
      (context.thread !== null && !hasScope(context.environmentId, AuthOrchestrationOperateScope))
    ) {
      deps.notify("Action unavailable: this connection cannot change the thread's branch.");
      return Promise.resolve();
    }
    actionPending = true;
    return action().finally(() => {
      actionPending = false;
    });
  };

  const selectBranch = async (listedRef: VcsRef, context: BranchToolbarContext, projectCheckoutRoot: string | undefined): Promise<void> => {
    const branchCwd = branchCwdOf(context);
    const projectCwd = context.projectCwd;
    const canUpdateThreadBranch = context.thread === null || hasScope(context.environmentId, AuthOrchestrationOperateScope);
    if (!canUpdateThreadBranch || branchCwd === null || projectCwd === null || actionPending) return;
    const isCurrentPick = beginBranchPick(context);
    let latest = deriveBranchToolbarContext(deps.getState()) ?? context;
    if (isSelectingWorktreeBase(context)) {
      if (latest.worktreePath !== null) return;
      close();
      setThreadBranch(context, listedRef.name, null);
      return;
    }
    close();

    let refName = listedRef;
    if (listedRef.worktreePath) {
      // The picker's list can predate a checkout an agent ran itself: only the claimed worktree's live HEAD confirms the claim.
      const read = await deps.run<VcsListRefsResult>(deps.vcs.readRefs, {
        environmentId: context.environmentId,
        input: { cwd: listedRef.worktreePath, query: listedRef.name, refKind: "local", limit: 1 },
      });
      refName = resolveConfirmedSelectedRef(listedRef, read._tag === "Success" ? read.value : null);
    }
    if (!isCurrentPick()) return;
    latest = deriveBranchToolbarContext(deps.getState()) ?? context;
    const target = resolveBranchSelectionTarget({
      activeProjectCwd: projectCwd,
      activeProjectCheckoutRoot: projectCheckoutRoot,
      activeWorktreePath: latest.worktreePath,
      refName,
    });
    if (isWorktreeChangeBlocked({ runtime: latest.runtime as never, currentWorktreePath: latest.worktreePath, nextWorktreePath: target.nextWorktreePath })) return;

    const canWriteSourceControl = hasScope(context.environmentId, AuthSourceControlWriteScope);
    if (target.reuseExistingWorktree && !(target.staysInActiveCheckout && canWriteSourceControl)) {
      setThreadBranch(context, refName.name, target.nextWorktreePath);
      return;
    }
    const selectedBranchName = refName.isRemote
      ? deriveLocalBranchNameFromRemoteRef(refName.name, refName.remoteName)
      : refName.name;

    await runBranchAction(context, async () => {
      // The server refuses a move that would end background work, so ask it before Git changes
      // the project's checkout, which other threads can share.
      const movesThread = context.thread !== null && target.nextWorktreePath !== latest.worktreePath;
      if (movesThread && !(await moveServerThread(context, selectedBranchName, target.nextWorktreePath))) return;
      const result = await deps.run<{ readonly refName?: string }>(deps.vcs.switchRef, {
        environmentId: context.environmentId,
        input: { cwd: target.checkoutCwd, refName: refName.name },
      });
      if (result._tag === "Success") {
        const nextBranchName = refName.isRemote ? (result.value.refName ?? selectedBranchName) : selectedBranchName;
        // The move saved this branch, and saving it again could undo a later pick.
        if (movesThread && nextBranchName === selectedBranchName) return;
        if (context.thread !== null || isCurrentPick()) setThreadBranch(context, nextBranchName, target.nextWorktreePath);
        return;
      }
      reportSwitchFailure(result);
      if (movesThread) await moveServerThread(context, latest.threadBranch, latest.worktreePath, selectedBranchName);
    });
  };

  const createRef = async (rawName: string, context: BranchToolbarContext): Promise<void> => {
    const canWriteSourceControl = hasScope(context.environmentId, AuthSourceControlWriteScope);
    const canOperate = context.thread === null || hasScope(context.environmentId, AuthOrchestrationOperateScope);
    if (!canWriteSourceControl || !canOperate) return;
    const name = sanitizeNewRefName(rawName);
    const branchCwd = branchCwdOf(context);
    if (branchCwd === null || name.length === 0 || actionPending) return;
    const isCurrentPick = beginBranchPick(context);
    close();
    await runBranchAction(context, async () => {
      // Web's `vcs.createRef` request names the checkout flag `switchRef`.
      const result = await deps.run<{ readonly refName: string }>(deps.vcs.createRef, {
        environmentId: context.environmentId,
        input: { cwd: branchCwd, refName: name, switchRef: true },
      });
      if (result._tag === "Success") {
        if (context.thread !== null || isCurrentPick()) setThreadBranch(context, result.value.refName, context.worktreePath);
        return;
      }
      if (result.interrupted !== true) deps.notify(`Failed to create and switch ref. ${toBranchActionErrorMessage(failureOf(result))}`);
    });
  };

  // ---- Workspace
  const pickWorkspaceMode = (mode: EnvMode, context: BranchToolbarContext) => {
    if (context.draft === null || context.envModeLocked) return;
    deps.updateDraft({
      envMode: mode,
      startFromOrigin: mode === "worktree" && deps.newWorktreesStartFromOrigin(context.environmentId, context.projectId),
      ...(mode === "worktree" && context.draft.worktreePath !== null ? { worktreePath: null } : {}),
    });
  };

  const usePreviousWorktree = (): boolean => {
    const state = deps.getState();
    const context = deriveBranchToolbarContext(state);
    if (context === null || context.draft === null) return false;
    // Web: `showGitControls && canUsePreviousWorktree && previousWorktreeSeed`.
    const seed = previousWorktreeSeedOf(state, context);
    if (seed === null) return false;
    deps.updateDraft({ branch: seed.branch, worktreePath: seed.worktreePath, envMode: "worktree" });
    return true;
  };

  // ---- Run on
  let pendingEnvironmentChange: string | null = null;
  const changeEnvironment = (nextEnvironmentId: string, context: BranchToolbarContext): boolean => {
    const state = deps.getState();
    const draft = context.draft;
    if (draft === null || context.envLocked) return false;
    const options = deriveEnvironmentOptions(state, context);
    const target = options.find((option) => option.environmentId === nextEnvironmentId);
    if (target === undefined || target.projectId === null) return false;
    const project = state.rawProjects?.find((candidate) => String(candidate.id) === target.projectId && String(candidate.environmentId) === nextEnvironmentId);
    const summary = state.projects.find((candidate) => candidate.id === target.projectId && candidate.environmentId === nextEnvironmentId);
    // The base branch follows the draft to the other machine when it exists there.
    const base = draft.envMode === "worktree" && draft.worktreePath === null ? draft.branch : null;
    pendingEnvironmentChange = nextEnvironmentId;
    void (async () => {
      let branch: string | null = null;
      if (base !== null && project?.workspaceRoot != null) {
        const exists = await T3State.VcsState.readRefExists(registry, deps.vcs.readRefs as never, {
          environmentId: nextEnvironmentId as EnvironmentId,
          cwd: project.workspaceRoot,
          name: base,
        });
        branch = exists === true ? base : null;
      }
      if (pendingEnvironmentChange !== nextEnvironmentId) return;
      pendingEnvironmentChange = null;
      const current = deps.getState().activeDraft ?? null;
      if (current === null || current.draftId !== draft.draftId || current.environmentId !== draft.environmentId || current.projectId !== draft.projectId) return;
      deps.updateDraft({
        environmentId: nextEnvironmentId,
        projectId: target.projectId!,
        projectTitle: summary?.title ?? current.projectTitle,
        workspaceRoot: project?.workspaceRoot ?? summary?.workspaceRoot ?? null,
        worktreePath: null,
        branch,
      });
    })();
    return true;
  };

  const cycleHost = (): boolean => {
    const state = deps.getState();
    const context = deriveBranchToolbarContext(state);
    if (context === null) return false;
    const options = deriveEnvironmentOptions(state, context);
    if (!canPickEnvironment(options, context)) return false;
    const currentId = pendingEnvironmentChange ?? context.environmentId;
    const index = options.findIndex((option) => option.environmentId === currentId);
    const next = options[(index + 1) % options.length];
    return next === undefined ? false : changeEnvironment(next.environmentId, context);
  };

  // ---- the default base of a New worktree draft (web's effect in `BranchToolbarBranchSelector`)
  const syncDefaultBase = () => {
    const state = deps.getState();
    const context = deriveBranchToolbarContext(state);
    if (context === null || context.draft === null) return;
    const cwd = context.projectCwd;
    if (
      context.envMode !== "worktree" ||
      context.worktreePath !== null ||
      context.threadBranch !== null ||
      !context.isGitRepo ||
      !context.offersWorkspaceModes ||
      cwd === null
    ) {
      return;
    }
    const key = `${context.draft.draftId}\u0000${context.environmentId}\u0000${cwd}`;
    if (baseLookups.has(key)) return;
    baseLookups.add(key);
    const atom = deps.vcs.listRefs(pageRequest(context, cwd, "", undefined));
    let stop: (() => void) | null = null;
    let done = false;
    const finish = () => {
      done = true;
      stop?.();
      baseLookups.delete(key);
    };
    stop = registry.subscribe(
      atom,
      (result) => {
        if (done) return;
        const value = AsyncResult.getOrElse(result, () => null);
        if (value === null) {
          if (result._tag === "Failure") finish();
          return;
        }
        finish();
        const base = resolveDefaultWorktreeBaseBranch(value.refs);
        const latest = deriveBranchToolbarContext(deps.getState());
        if (base === null || latest === null || latest.draft === null || latest.draft.draftId !== context.draft!.draftId) return;
        setThreadBranch(latest, base, null, { automatic: true });
      },
      { immediate: true },
    );
    if (done) stop();
  };

  const actions: BranchToolbarActions = {
    open(picker) {
      const state = deps.getState();
      const context = deriveBranchToolbarContext(state);
      if (context === null || session !== null || actionPending) return false;
      let order: ReadonlyArray<string> | null = null;
      if (picker === "branch") {
        if (!context.offersWorkspaceModes || !context.isGitRepo || branchCwdOf(context) === null) return false;
      } else if (picker === "workspace") {
        if (!context.offersWorkspaceModes || context.envModeLocked) return false;
      } else {
        const options = deriveEnvironmentOptions(state, context);
        if (!canPickEnvironment(options, context)) return false;
        order = options.map((option) => option.environmentId);
      }
      session = { picker, query: "", cursors: [undefined], order, unsubscribe: null, results: [], settled: null };
      deps.setModalOpen(true);
      if (picker === "branch") {
        const cwd = branchCwdOf(context)!;
        // Web refreshes the checkout's status as the picker opens, so branch, dirty state and refs are current.
        void deps.run(deps.vcs.refreshLocalStatusForPicker, { environmentId: context.environmentId, input: { cwd } });
        subscribePages(session, context, cwd);
      }
      publishView();
      return true;
    },
    close,
    setQuery(query) {
      if (session === null || session.picker !== "branch" || query === session.query) return;
      session.query = query;
      session.cursors = [undefined];
      const context = deriveBranchToolbarContext(deps.getState());
      const cwd = context === null ? null : branchCwdOf(context);
      if (context === null || cwd === null) return;
      subscribePages(session, context, cwd);
      publishView();
    },
    select(value) {
      if (session === null) return;
      const current = session;
      const state = deps.getState();
      const context = deriveBranchToolbarContext(state);
      if (context === null) return;
      const view = viewFor(current);
      const item = view?.items.find((candidate) => candidate.value === value);
      if (item === undefined || item.disabled) return;
      if (current.picker === "branch") {
        if (item.kind === "create") {
          void createRef(current.query.trim(), context);
          return;
        }
        const ref = refsOf(current)?.refs.find((candidate) => candidate.name === value);
        if (ref !== undefined) void selectBranch(ref, context, projectCheckoutRootOf(state, context));
        return;
      }
      close();
      if (current.picker === "workspace") {
        if (value === "previous-worktree") usePreviousWorktree();
        else pickWorkspaceMode(value as EnvMode, context);
        return;
      }
      if (value !== context.environmentId) changeEnvironment(value, context);
    },
    loadMore() {
      if (session === null || session.picker !== "branch") return;
      const next = refsOf(session)?.nextCursor;
      // Web's `fetchNextBranchPage`: nothing while a page is on its way.
      if (next === null || next === undefined || isPaginatedBranchesNextPagePending(session.results)) return;
      if (session.cursors.includes(next)) return;
      session.cursors = [...session.cursors, next];
      const context = deriveBranchToolbarContext(deps.getState());
      const cwd = context === null ? null : branchCwdOf(context);
      if (context === null || cwd === null) return;
      subscribePages(session, context, cwd);
    },
    toggleStartFromOrigin() {
      const context = deriveBranchToolbarContext(deps.getState());
      if (context === null || context.draft === null || !isSelectingWorktreeBase(context)) return;
      deps.updateDraft({ startFromOrigin: !context.startFromOrigin });
    },
    togglePin(value) {
      if (session === null || session.picker !== "host") return;
      const context = deriveBranchToolbarContext(deps.getState());
      if (context === null) return;
      const option = deriveEnvironmentOptions(deps.getState(), context).find((candidate) => candidate.environmentId === value);
      if (option === undefined) return;
      const pinned = !option.pinned;
      void deps.setPinned(option.environmentId, pinned).then((result) => {
        if (result._tag === "Failure" && result.interrupted !== true) {
          deps.notify(`${pinned ? "Could not pin environment" : "Could not unpin environment"}. ${toBranchActionErrorMessage(failureOf(result))}`);
        }
      });
    },
    copyBranchName(name) {
      deps.copy(name);
    },
    usePreviousWorktree,
    cycleHost,
    checkDraftSendReady() {
      const context = deriveBranchToolbarContext(deps.getState());
      if (context === null || context.draft === null) return true;
      // Web `planComposerTurn`: a New worktree send in a Git project needs a picked base branch.
      const needsBase =
        context.envMode === "worktree" && context.worktreePath === null && context.requiresWorktreeBase && context.threadBranch === null && !context.isScratchProject;
      if (needsBase) deps.notify("Select a base branch before sending in New worktree mode.");
      return !needsBase;
    },
  };

  return {
    actions,
    onState() {
      // Another dialog took the modal: this picker is over.
      if (session !== null && deps.getState().modal.kind !== "branch-toolbar") end(false);
      if (session !== null) publishView();
      syncDefaultBase();
    },
    dispose() {
      stopSubscription();
      session = null;
    },
  };
}
