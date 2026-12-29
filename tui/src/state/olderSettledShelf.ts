import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import {
  EnvironmentId,
  T3Connection,
  T3State,
  type OrchestrationV2OlderSettledCursor,
  type OrchestrationV2ThreadShell,
} from "../t3-bridge/index.ts";

export type OlderSettledScope = T3State.ThreadsState.OlderSettledScope;
export type OlderSettledShelfEnvironment = T3State.ThreadsState.OlderSettledShelfEnvironment;
export type OlderSettledThreadsAtoms = ReturnType<typeof T3State.ThreadsState.createOlderSettledThreadAtoms>;
export type ThreadFamilyAtoms = ReturnType<typeof T3State.ThreadsState.createThreadFamilyAtoms>;

export interface OlderSettledShelfUpstream {
  readonly olderSettledThreads: Pick<
    OlderSettledThreadsAtoms,
    "pageRowsAtom" | "retryPages" | "rowsKey" | "shelfAtom"
  >;
  readonly threadFamilies: Pick<ThreadFamilyAtoms, "mountRows">;
}

export interface OlderSettledShelfThreadsService {
  readonly navigationThreadShellsAtom: Atom.Atom<readonly T3State.ModelsState.EnvironmentThreadShell[]>;
}

export interface OlderSettledShelfScopeInput {
  readonly environmentIds: readonly (EnvironmentId | string)[];
  readonly scopedProjectKeys?: ReadonlySet<string> | null | undefined;
}

export interface CreateOlderSettledShelfControllerOptions extends OlderSettledShelfScopeInput {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadsService: OlderSettledShelfThreadsService;
  readonly upstream: OlderSettledShelfUpstream;
  readonly expanded?: boolean;
  readonly visibleCount?: number;
  readonly now?: () => string;
}

export interface OlderSettledShelfState {
  readonly scopes: readonly OlderSettledScope[];
  readonly scopeKey: string;
  readonly expanded: boolean;
  readonly visibleCount: number;
  readonly requestedPages: ReadonlyMap<EnvironmentId, number>;
  readonly pages: ReadonlyMap<EnvironmentId, number>;
  readonly environments: ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>;
  readonly frontier: OrchestrationV2OlderSettledCursor | null;
  readonly listedCount: number;
  readonly loading: boolean;
  readonly failed: boolean;
}

export interface OlderSettledShelfThread {
  readonly source: Pick<OrchestrationV2ThreadShell, "id" | "settledAt">;
}

export interface OlderSettledShelfSnapshot {
  readonly stateAtom: Atom.Atom<OlderSettledShelfState>;
  readonly navigationThreadShellsAtom: Atom.Atom<readonly T3State.ModelsState.EnvironmentThreadShell[]>;
  readonly threads: readonly T3State.ModelsState.EnvironmentThreadShell[];
  readonly scopes: readonly OlderSettledScope[];
  readonly pages: ReadonlyMap<EnvironmentId, number>;
  readonly environments: ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>;
  readonly frontier: OrchestrationV2OlderSettledCursor | null;
  readonly listedCount: number;
  readonly loading: boolean;
  readonly failed: boolean;
  isListed(thread: OlderSettledShelfThread): boolean;
  unloadedCount(threads: readonly T3State.ModelsState.EnvironmentThreadShell[]): number;
  retry(): void;
  setScope(input: OlderSettledShelfScopeInput): void;
  setExpanded(expanded: boolean): void;
  setVisibleCount(visibleCount: number): void;
  dispose(): void;
}

interface ScopeState {
  readonly environmentIds: readonly EnvironmentId[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
}

interface RequestedPagesState {
  readonly scopeKey: string;
  readonly pages: ReadonlyMap<EnvironmentId, number>;
}

const NO_PAGES: ReadonlyMap<EnvironmentId, number> = new Map();
const EMPTY_ENVIRONMENTS: ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment> = new Map();

function normalizeScope(input: OlderSettledShelfScopeInput): ScopeState {
  const environmentIds: EnvironmentId[] = [];
  const seen = new Set<string>();
  for (const value of input.environmentIds) {
    const environmentId = EnvironmentId.make(String(value));
    if (seen.has(environmentId)) continue;
    seen.add(environmentId);
    environmentIds.push(environmentId);
  }
  return {
    environmentIds,
    scopedProjectKeys:
      input.scopedProjectKeys === undefined || input.scopedProjectKeys === null
        ? null
        : new Set(input.scopedProjectKeys),
  };
}

function resolveScopes(state: ScopeState): readonly OlderSettledScope[] {
  return T3State.ThreadsState.sortOlderSettledScopes(
    T3State.ThreadListState.resolveOlderSettledScopes({
      environmentIds: state.environmentIds,
      scopedProjectKeys: state.scopedProjectKeys,
    }),
  );
}

function encodeScopes(scopes: readonly OlderSettledScope[]): string {
  return JSON.stringify(scopes);
}

function sameScopeState(left: ScopeState, right: ScopeState): boolean {
  if (
    left.environmentIds.length !== right.environmentIds.length ||
    left.environmentIds.some((environmentId) => !right.environmentIds.includes(environmentId))
  ) {
    return false;
  }
  if (left.scopedProjectKeys === null || right.scopedProjectKeys === null) {
    return left.scopedProjectKeys === right.scopedProjectKeys;
  }
  return (
    left.scopedProjectKeys.size === right.scopedProjectKeys.size &&
    [...left.scopedProjectKeys].every((key) => right.scopedProjectKeys?.has(key) === true)
  );
}

function samePageCounts(
  left: ReadonlyMap<EnvironmentId, number>,
  right: ReadonlyMap<EnvironmentId, number>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [environmentId, pages] of left) {
    if (right.get(environmentId) !== pages) return false;
  }
  return true;
}

function threadSource(thread: OlderSettledShelfThread): Pick<OrchestrationV2ThreadShell, "id" | "settledAt"> {
  return thread.source;
}

export function createOlderSettledShelfUpstream<R, ER, E>(input: {
  readonly runtime: Atom.AtomRuntime<T3Connection.EnvironmentRegistry.EnvironmentRegistry | R, ER>;
  readonly shellStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<T3State.ShellState.EnvironmentShellState, E>>;
}): OlderSettledShelfUpstream & {
  /** Also read by the project removal confirm, for the threads this client does not hold. */
  readonly olderSettledThreads: Pick<OlderSettledThreadsAtoms, "olderSettledAtom">;
  /** Also the snapshot the thread commands and shells build on (web's `threadFamilies.snapshotAtom`). */
  readonly threadFamilies: Pick<ThreadFamilyAtoms, "snapshotAtom" | "familyAtom">;
} {
  const olderSettledThreads = T3State.ThreadsState.createOlderSettledThreadAtoms(
    input.runtime,
    input.shellStateAtom,
  );
  const threadFamilies = T3State.ThreadsState.createThreadFamilyAtoms(
    input.runtime,
    input.shellStateAtom,
  );
  return { olderSettledThreads, threadFamilies };
}

export function createOlderSettledShelfController(
  input: CreateOlderSettledShelfControllerOptions,
): OlderSettledShelfSnapshot {
  const registry = input.registry;
  const initialVisibleCount = Math.max(
    T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT,
    input.visibleCount ?? T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT,
  );
  const scopeStateAtom = Atom.make<ScopeState>(normalizeScope(input));
  const expandedAtom = Atom.make(input.expanded === true);
  const visibleCountAtom = Atom.make(initialVisibleCount);
  const requestedPagesAtom = Atom.make<RequestedPagesState>({ scopeKey: "", pages: NO_PAGES });

  const scopesAtom = Atom.make((get) => resolveScopes(get(scopeStateAtom))).pipe(
    Atom.withLabel("tui:older-settled-shelf:scopes"),
  );
  const scopeKeyAtom = Atom.make((get) => encodeScopes(get(scopesAtom))).pipe(
    Atom.withLabel("tui:older-settled-shelf:scope-key"),
  );
  const shelfScopesAtom = Atom.make((get) => {
    const scopes = get(scopesAtom);
    const requested = get(requestedPagesAtom);
    const active =
      requested.scopeKey === get(scopeKeyAtom) && get(expandedAtom) ? requested.pages : NO_PAGES;
    return scopes.map((scope) => ({
      scope,
      pages: active.get(scope.environmentId) ?? 0,
    }));
  }).pipe(Atom.withLabel("tui:older-settled-shelf:shelf-scopes"));

  const environmentsAtom = Atom.make((get) =>
    get(input.upstream.olderSettledThreads.shelfAtom(get(shelfScopesAtom))),
  ).pipe(Atom.withLabel("tui:older-settled-shelf:environments"));

  const pageThreadRowsAtom = Atom.make((get) => {
    const shelfScopes = get(shelfScopesAtom);
    const environments = get(environmentsAtom);
    const rows: Array<{ readonly scope: OlderSettledScope; readonly thread: OrchestrationV2ThreadShell }> = [];
    for (const { scope, pages } of shelfScopes) {
      if (pages === 0) continue;
      const environment = environments.get(scope.environmentId);
      if (environment === undefined) continue;
      for (const read of environment.pages.reads) {
        for (const thread of read.threads) {
          if (scope.projectIds !== null && !scope.projectIds.includes(thread.projectId)) continue;
          rows.push({ scope, thread });
        }
      }
    }
    return rows;
  }).pipe(Atom.withLabel("tui:older-settled-shelf:page-rows"));

  const navigationThreadShellsAtom = Atom.make((get) => {
    const base = get(input.threadsService.navigationThreadShellsAtom);
    const pageRows = get(pageThreadRowsAtom);
    if (pageRows.length === 0) return base;
    const seen = new Set(base.map((thread) => `${String(thread.environmentId)}:${String(thread.id)}`));
    const merged = [...base];
    for (const { scope, thread } of pageRows) {
      const key = `${String(scope.environmentId)}:${String(thread.id)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(T3State.ModelsState.presentThreadShell(scope.environmentId, thread));
    }
    return merged;
  }).pipe(Atom.withLabel("tui:older-settled-shelf:navigation-threads"));

  const partitionAtom = Atom.make((get) => {
    const scope = get(scopeStateAtom);
    const enabled = new Set<EnvironmentId>(scope.environmentIds);
    const threads = get(navigationThreadShellsAtom).filter((thread) =>
      enabled.has(thread.environmentId),
    );
    return T3State.ThreadListState.partitionThreadList({
      threads,
      now: input.now?.() ?? new Date().toISOString(),
      scopedProjectKeys: scope.scopedProjectKeys,
    });
  }).pipe(Atom.withLabel("tui:older-settled-shelf:partition"));

  const stateAtom = Atom.make((get): OlderSettledShelfState => {
    const scopes = get(scopesAtom);
    const shelfScopes = get(shelfScopesAtom);
    const environments = get(environmentsAtom);
    const expanded = get(expandedAtom);
    const visibleCount = expanded ? get(visibleCountAtom) : 0;
    const frontier = T3State.ThreadsState.settledShelfFrontier([...environments.values()]);
    const partition = get(partitionAtom);
    const listedCount = partition.settledThreads.filter((thread) =>
      T3State.ThreadsState.isListedSettledThread(threadSource(thread), frontier),
    ).length;
    const pages = new Map<EnvironmentId, number>();
    for (const { scope, pages: count } of shelfScopes) {
      if (count > 0) pages.set(scope.environmentId, count);
    }
    const requested = get(requestedPagesAtom);
    const requestedPages = requested.scopeKey === get(scopeKeyAtom) ? requested.pages : NO_PAGES;
    const loaded = shelfScopes.filter(({ pages: count }) => count > 0);
    return {
      scopes,
      scopeKey: get(scopeKeyAtom),
      expanded,
      visibleCount,
      requestedPages,
      pages,
      environments,
      frontier,
      listedCount,
      loading: loaded.some(
        ({ scope }) => environments.get(scope.environmentId)?.pages.status === "pending",
      ),
      failed: loaded.some(
        ({ scope }) => environments.get(scope.environmentId)?.pages.status === "failed",
      ),
    };
  }).pipe(Atom.withLabel("tui:older-settled-shelf:state"));

  let disposed = false;
  let growing = false;
  const mounted = new Map<string, () => void>();

  const syncMounts = () => {
    if (disposed) return;
    const desired = new Map<
      string,
      { readonly scope: OlderSettledScope; readonly pages: number; readonly rowsKey: string }
    >();
    for (const { scope, pages } of registry.get(shelfScopesAtom)) {
      if (pages === 0) continue;
      const rowsKey = input.upstream.olderSettledThreads.rowsKey(scope, pages);
      desired.set(rowsKey, { scope, pages, rowsKey });
    }
    for (const [key, entry] of desired) {
      if (mounted.has(key)) continue;
      mounted.set(
        key,
        input.upstream.threadFamilies.mountRows(
          registry,
          entry.scope.environmentId,
          entry.rowsKey,
          input.upstream.olderSettledThreads.pageRowsAtom(entry.scope, entry.pages),
        ),
      );
    }
    for (const [key, release] of [...mounted]) {
      if (desired.has(key)) continue;
      release();
      mounted.delete(key);
    }
  };

  const syncGrowth = () => {
    if (disposed || growing) return;
    growing = true;
    try {
      const initial = registry.get(stateAtom);
      const maxSteps =
        Math.ceil(Math.max(1, initial.visibleCount) / T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT) +
        initial.scopes.length +
        1;
      for (let step = 0; step < maxSteps; step += 1) {
        const current = registry.get(stateAtom);
        const wanted = T3State.ThreadsState.wantedOlderSettledPages({
          requested: current.requestedPages,
          environments: current.environments,
          listedCount: current.listedCount,
          visibleCount: current.visibleCount,
        });
        if (samePageCounts(wanted, current.requestedPages)) return;
        registry.set(requestedPagesAtom, { scopeKey: current.scopeKey, pages: wanted });
        syncMounts();
      }
    } finally {
      growing = false;
    }
  };

  const unsubscribeMounts = registry.subscribe(shelfScopesAtom, syncMounts);
  const unsubscribeGrowth = registry.subscribe(stateAtom, syncGrowth);
  syncMounts();
  syncGrowth();

  const state = () => registry.get(stateAtom);
  const updateScope = (scopeInput: OlderSettledShelfScopeInput) => {
    if (disposed) return;
    const next = normalizeScope(scopeInput);
    if (sameScopeState(registry.get(scopeStateAtom), next)) return;
    registry.set(scopeStateAtom, next);
  };

  return {
    stateAtom,
    navigationThreadShellsAtom,
    get threads() {
      return registry.get(navigationThreadShellsAtom);
    },
    get scopes() {
      return state().scopes;
    },
    get pages() {
      return state().pages;
    },
    get environments() {
      return state().environments;
    },
    get frontier() {
      return state().frontier;
    },
    get listedCount() {
      return state().listedCount;
    },
    get loading() {
      return state().loading;
    },
    get failed() {
      return state().failed;
    },
    isListed(thread) {
      return T3State.ThreadsState.isListedSettledThread(threadSource(thread), state().frontier);
    },
    unloadedCount(threads) {
      const current = state();
      return T3State.ThreadsState.unloadedOlderSettledCount({
        olderSettled: (environmentId) => current.environments.get(environmentId)?.older ?? null,
        scopes: current.scopes,
        threads,
      });
    },
    retry() {
      if (disposed) return;
      for (const { scope, pages } of registry.get(shelfScopesAtom)) {
        if (pages === 0) continue;
        input.upstream.olderSettledThreads.retryPages(registry, scope, pages);
      }
    },
    setScope: updateScope,
    setExpanded(expanded) {
      if (!disposed && registry.get(expandedAtom) !== expanded) registry.set(expandedAtom, expanded);
    },
    setVisibleCount(visibleCount) {
      const normalized = Number.isFinite(visibleCount)
        ? Math.trunc(visibleCount)
        : T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT;
      const next = Math.max(T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT, normalized);
      if (!disposed && registry.get(visibleCountAtom) !== next) registry.set(visibleCountAtom, next);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribeMounts();
      unsubscribeGrowth();
      for (const release of mounted.values()) release();
      mounted.clear();
    },
  };
}

export const EMPTY_OLDER_SETTLED_ENVIRONMENTS = EMPTY_ENVIRONMENTS;
