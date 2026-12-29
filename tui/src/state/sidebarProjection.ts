import { Atom } from "effect/reactivity";
import { T3State } from "../t3-bridge/index.ts";
import type {
  ProjectSummary,
  ThreadSummary,
  TuiAppState,
} from "../ui/types.ts";
import { projectThreadShellSummary } from "./projections/threadShells.ts";
import { optimisticDropOverride, orderItemsByPreferredIds } from "./sidebarDrop.ts";

export type SidebarMode = "inbox" | "projects";
export type SidebarSectionKind = T3State.ThreadListState.ThreadListSection;
export type SidebarRawThread = T3State.ModelsState.EnvironmentThreadShell;
export type SidebarRawProject = T3State.ModelsState.EnvironmentProject;

export interface SidebarProjectionOptions {
  readonly inboxMode?: boolean;
  readonly now?: string;
  readonly activeThreadId?: string | null;
  readonly pinnedShelfExpanded?: boolean;
  readonly activeShelfExpanded?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly settledLimit?: number;
  readonly isListedSettled?: (thread: SidebarRawThread) => boolean;
  readonly unloadedSettledCount?: number | ((threads: readonly SidebarRawThread[]) => number);
  readonly inboxReturnTracker?: ReturnType<typeof T3State.ThreadInboxState.createInboxReturnTracker>;
}

export interface SidebarThreadRow {
  readonly key: string;
  readonly id: string;
  readonly environmentId: string;
  readonly projectId: string;
  readonly section: SidebarSectionKind;
  readonly title: string;
  readonly branch?: string;
  readonly projectTitle: string;
  readonly projectPill: string;
  readonly status: ThreadSummary["status"];
  readonly listStatus?: ThreadSummary["listStatus"];
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly snoozedUntil?: string | null;
  readonly snoozeWakeLabel?: string;
  readonly unseenCompletion: boolean;
  readonly unreadCount: number;
  readonly updatedAt: string;
  readonly raw?: SidebarRawThread;
  readonly summary: ThreadSummary;
}

export interface SidebarSectionModel {
  readonly kind: SidebarSectionKind;
  readonly title: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly threads: readonly SidebarRawThread[];
  readonly visibleThreads: readonly SidebarRawThread[];
  readonly rows: readonly SidebarThreadRow[];
}

export interface SidebarInboxModel {
  readonly visibleThreads: readonly SidebarRawThread[];
  readonly pinnedThreads: readonly SidebarRawThread[];
  readonly activeThreads: readonly SidebarRawThread[];
  readonly workingThreads: readonly SidebarRawThread[];
  readonly snoozedThreads: readonly SidebarRawThread[];
  readonly settledThreads: readonly SidebarRawThread[];
  readonly listedSettledThreads: readonly SidebarRawThread[];
  readonly sections: Readonly<Record<SidebarSectionKind, SidebarSectionModel>>;
  readonly orderedThreads: readonly SidebarRawThread[];
  readonly orderedRows: readonly SidebarThreadRow[];
  readonly hiddenSettledCount: number;
  readonly settledCount: number;
  readonly settledLimit: number;
  readonly showMoreCount: number;
  readonly showMoreLabel: string | null;
  readonly nextSnoozeWakeAt: string | null;
  readonly workingShelfEnabled: boolean;
  /** The stored `pinOrderKey` of every thread: what a drop's plan reads (`Sidebar.tsx` `pinnedKeysById`). */
  readonly pinnedKeysById: () => ReadonlyMap<string, string | null>;
  /**
   * The stored `activeOrderKey` of every thread, overlaid with the sort key of each listed Active thread
   * (`Sidebar.tsx` `activeKeysById`).
   */
  readonly activeKeysById: () => ReadonlyMap<string, string | null>;
}

export interface SidebarProjectGroupModel {
  readonly key: string;
  readonly label: string;
  readonly representative: SidebarRawProject;
  readonly members: readonly SidebarRawProject[];
  readonly memberProjectIds: readonly string[];
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly threads: readonly SidebarRawThread[];
  readonly rows: readonly SidebarThreadRow[];
}

export interface SidebarProjectGroupingSettingsModel {
  readonly sidebarProjectGroupingMode: "repository" | "repository_path" | "separate";
  readonly sidebarProjectGroupingOverrides: Record<string, "repository" | "repository_path" | "separate">;
}

export interface SidebarModel {
  readonly mode: SidebarMode;
  readonly boringSidebarEnabled: boolean;
  readonly usesLegacyProjectRows: boolean;
  readonly groupingSettings: SidebarProjectGroupingSettingsModel;
  readonly projects: readonly SidebarRawProject[];
  readonly threads: readonly SidebarRawThread[];
  readonly rowsByThreadId: ReadonlyMap<string, SidebarThreadRow>;
  readonly inbox: SidebarInboxModel;
  readonly projectGroups: readonly SidebarProjectGroupModel[];
}

const SECTION_TITLES: Readonly<Record<SidebarSectionKind, string>> = {
  pinned: "Pinned",
  active: "Active",
  working: "Working",
  snoozed: "Snoozed",
  settled: "Settled",
};

const DEFAULT_GROUPING_SETTINGS: SidebarProjectGroupingSettingsModel = {
  sidebarProjectGroupingMode: "repository",
  sidebarProjectGroupingOverrides: {},
};

function scopedThreadKeyOf(thread: Pick<SidebarRawThread, "environmentId" | "id">): string {
  return `${thread.environmentId}:${thread.id}`;
}

function entityThreadKeyOf(thread: Pick<SidebarRawThread, "environmentId" | "id">): string {
  return `${thread.environmentId}\u0000${thread.id}`;
}

function scopedProjectKeyOf(project: Pick<SidebarRawProject, "environmentId" | "id">): string {
  return `${project.environmentId}:${project.id}`;
}

function isoOrFallback(value: string | undefined, fallback = "1970-01-01T00:00:00.000Z"): string {
  return value !== undefined && Number.isFinite(Date.parse(value)) ? value : fallback;
}

function legacyProjectShell(project: ProjectSummary): SidebarRawProject {
  return {
    id: project.id,
    environmentId: project.environmentId,
    title: project.title,
    workspaceRoot: project.workspaceRoot ?? "/",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: project.pinned === true ? "1970-01-01T00:00:00.000Z" : null,
    archivedAt: project.archived === true ? "1970-01-01T00:00:00.000Z" : null,
    createdAt: "1970-01-01T00:00:00.000Z",
    updatedAt: "1970-01-01T00:00:00.000Z",
  } as unknown as SidebarRawProject;
}

function legacyThreadShell(thread: ThreadSummary): SidebarRawThread {
  const updatedAt = isoOrFallback(thread.updatedAt, new Date(0).toISOString());
  const failed = thread.status === "error";
  const running = thread.status === "working";
  return {
    environmentId: thread.environmentId,
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    branch: thread.branch ?? null,
    worktreePath: thread.worktreePath ?? null,
    lineage: {
      rootThreadId: thread.id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    delegatedFrom: null,
    handoff: null,
    latestRun: null,
    runtime: running || failed
      ? {
          status: running ? "running" : "failed",
          activeRunId: null,
          providerInstanceId: thread.provider ?? "unknown",
          providerName: thread.provider ?? null,
          lastError: failed ? "error" : null,
          updatedAt,
        }
      : null,
    latestUserMessageAt: updatedAt,
    latestUserAuthoredMessageAt: updatedAt,
    hasPendingApprovals: thread.status === "waiting_approval",
    hasPendingUserInput: thread.status === "waiting_input",
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    createdAt: updatedAt,
    updatedAt,
    archivedAt: thread.archived === true ? updatedAt : null,
    settledOverride: thread.status === "settled" ? "settled" : "active",
    settledAt: thread.status === "settled" ? updatedAt : null,
    unsettledAt: thread.status === "settled" ? null : updatedAt,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedUntil != null ? updatedAt : null,
    pinnedAt: thread.pinned === true ? updatedAt : null,
    pinOrderKey: null,
    activeOrderKey: null,
    deletedAt: null,
  } as unknown as SidebarRawThread;
}

function groupingSettingsOf(state: TuiAppState): SidebarProjectGroupingSettingsModel {
  const selected = state.clientSettings === undefined
    ? undefined
    : T3State.ProjectGroupingState.selectProjectGroupingSettings(state.clientSettings);
  return {
    sidebarProjectGroupingMode:
      selected?.sidebarProjectGroupingMode ?? DEFAULT_GROUPING_SETTINGS.sidebarProjectGroupingMode,
    sidebarProjectGroupingOverrides:
      selected?.sidebarProjectGroupingOverrides ?? DEFAULT_GROUPING_SETTINGS.sidebarProjectGroupingOverrides,
  };
}

function rawProjectsOf(state: TuiAppState): readonly SidebarRawProject[] {
  return state.rawProjects ?? state.projects.map(legacyProjectShell);
}

function rawThreadsOf(state: TuiAppState): readonly SidebarRawThread[] {
  return state.rawThreadShells ?? state.threads.map(legacyThreadShell);
}

export function deriveDelegatedUnderParent(threads: readonly SidebarRawThread[]): ReadonlySet<string> {
  const unarchivedKeys = new Set(
    threads
      .filter((thread) => thread.archivedAt === null)
      .map((thread) => entityThreadKeyOf(thread)),
  );
  const result = new Set<string>();
  for (const thread of threads) {
    const parent = thread.delegatedFrom;
    if (parent == null) continue;
    const parentKey = `${parent.environmentId}\u0000${parent.threadId}`;
    if (unarchivedKeys.has(parentKey)) result.add(entityThreadKeyOf(thread));
  }
  return result;
}

function resolveMode(state: TuiAppState, options: SidebarProjectionOptions): SidebarMode {
  if (options.inboxMode !== undefined) return options.inboxMode ? "inbox" : "projects";
  if (state.clientSettings?.boringSidebarEnabled === true) return "projects";
  return state.rawThreadShells !== undefined ? "inbox" : "projects";
}

function projectDisplayTitle(
  project: SidebarRawProject | undefined,
  projects: readonly SidebarRawProject[],
  settings: SidebarProjectGroupingSettingsModel,
  fallback: string,
): string {
  if (project === undefined) return fallback;
  try {
    return T3State.ProjectGroupingState.resolveProjectDisplayTitle(project, projects, settings);
  } catch {
    return project.title;
  }
}

function summaryFor(
  thread: SidebarRawThread,
  legacyById: ReadonlyMap<string, ThreadSummary>,
): ThreadSummary {
  const legacy = legacyById.get(thread.id);
  if (legacy !== undefined && legacy.projectId === thread.projectId) return legacy;
  return projectThreadShellSummary(thread).summary;
}

function rowFor(
  thread: SidebarRawThread,
  section: SidebarSectionKind,
  input: {
    readonly projects: readonly SidebarRawProject[];
    readonly projectByKey: ReadonlyMap<string, SidebarRawProject>;
    readonly groupingSettings: SidebarProjectGroupingSettingsModel;
    readonly legacyById: ReadonlyMap<string, ThreadSummary>;
    readonly projectTitleByKey: Map<string, string>;
    readonly now: string;
  },
): SidebarThreadRow {
  const summary = summaryFor(thread, input.legacyById);
  const projectKey = `${thread.environmentId}:${thread.projectId}`;
  const project = input.projectByKey.get(projectKey);
  let title = input.projectTitleByKey.get(projectKey);
  if (title === undefined) {
    title = projectDisplayTitle(
      project,
      input.projects,
      input.groupingSettings,
      project?.title ?? String(thread.projectId),
    );
    input.projectTitleByKey.set(projectKey, title);
  }
  const unseenCompletion = summary.unseenCompletion === true;
  const effectivelySnoozed =
    thread.snoozedUntil != null && T3State.ThreadSettledState.effectiveSnoozed(thread, { now: input.now });
  return {
    key: scopedThreadKeyOf(thread),
    id: String(thread.id),
    environmentId: String(thread.environmentId),
    projectId: String(thread.projectId),
    section,
    title: thread.title,
    ...(thread.branch == null ? {} : { branch: thread.branch }),
    projectTitle: title,
    projectPill: title,
    status: summary.status,
    ...(summary.listStatus === undefined ? {} : { listStatus: summary.listStatus }),
    pinned: thread.pinnedAt != null,
    archived: thread.archivedAt != null,
    ...(thread.snoozedUntil === undefined ? {} : { snoozedUntil: thread.snoozedUntil }),
    ...(thread.snoozedUntil == null || !effectivelySnoozed
      ? {}
      : { snoozeWakeLabel: T3State.ThreadSettledState.snoozeWakeLabel(thread.snoozedUntil, { now: input.now }) }),
    unseenCompletion,
    unreadCount: unseenCompletion ? Math.max(1, summary.unreadCount) : summary.unreadCount,
    updatedAt: thread.updatedAt,
    raw: thread,
    summary,
  };
}

function sectionModel(
  kind: SidebarSectionKind,
  threads: readonly SidebarRawThread[],
  visibleThreads: readonly SidebarRawThread[],
  expanded: boolean,
  count: number,
  rows: readonly SidebarThreadRow[],
): SidebarSectionModel {
  return {
    kind,
    title: SECTION_TITLES[kind],
    count,
    expanded,
    threads,
    visibleThreads,
    rows,
  };
}

function orderProjectGroups(
  projects: readonly SidebarRawProject[],
  groups: ReadonlyArray<T3State.ProjectGroupingState.ProjectGroup<SidebarRawProject>>,
): ReadonlyArray<T3State.ProjectGroupingState.ProjectGroup<SidebarRawProject>> {
  const sortedProjects = T3State.ProjectGroupingState.sortProjectsByGroupOrder(projects, groups);
  const rankByProject = new Map<string, number>();
  sortedProjects.forEach((project, index) => {
    const key = scopedProjectKeyOf(project);
    if (!rankByProject.has(key)) rankByProject.set(key, index);
  });
  const rankOf = (group: T3State.ProjectGroupingState.ProjectGroup<SidebarRawProject>) =>
    Math.min(
      ...group.memberProjectRefs.map(
        (ref) => rankByProject.get(`${ref.environmentId}:${ref.projectId}`) ?? Number.MAX_SAFE_INTEGER,
      ),
    );
  return [...groups].sort((left, right) => rankOf(left) - rankOf(right));
}

type ProjectSortOrder = "updated_at" | "created_at" | "manual";
type ThreadSortOrder = "updated_at" | "created_at";

function projectSortOrderOf(state: TuiAppState): ProjectSortOrder {
  const value = (state.clientSettings as { readonly sidebarProjectSortOrder?: unknown } | undefined)?.sidebarProjectSortOrder;
  return value === "created_at" || value === "manual" ? value : "updated_at";
}

function threadSortOrderOf(state: TuiAppState): ThreadSortOrder {
  const value = (state.clientSettings as { readonly sidebarThreadSortOrder?: unknown } | undefined)?.sidebarThreadSortOrder;
  return value === "created_at" ? "created_at" : "updated_at";
}

/**
 * Upstream `sortThreads` ordering (newest activity first) that keeps the partition's own order on exact
 * timestamp ties, so `activeOrderKey` ordering still decides between threads with identical timestamps.
 */
function sortThreadsByActivity<T extends SidebarRawThread>(threads: readonly T[], sortOrder: ThreadSortOrder): T[] {
  return threads
    .map((thread, index) => ({
      thread,
      index,
      timestamp: T3State.ThreadSortState.getThreadSortTimestamp(thread, sortOrder),
    }))
    .sort((left, right) => right.timestamp - left.timestamp || left.index - right.index)
    .map(({ thread }) => thread);
}

/** Upstream `sortProjectsByActivity`: newest activity first (project dates when it has no threads); `manual` keeps order. */
function sortGroupsBySidebarOrder<
  T extends { readonly label: string; readonly key: string; readonly representative: SidebarRawProject; readonly threads: readonly SidebarRawThread[] },
>(groups: readonly T[], sortOrder: ProjectSortOrder): T[] {
  if (sortOrder === "manual") return [...groups];
  const projectTimestamp = (project: SidebarRawProject) =>
    T3State.ThreadSortState.toSortableTimestamp(
      sortOrder === "created_at" ? project.createdAt : (project.updatedAt ?? project.createdAt),
    ) ?? Number.NEGATIVE_INFINITY;
  return groups
    .map((group) => {
      const live = group.threads.filter((thread) => thread.archivedAt == null);
      const timestamp = live.length > 0
        ? live.reduce(
            (latest, thread) => Math.max(latest, T3State.ThreadSortState.getThreadSortTimestamp(thread, sortOrder)),
            Number.NEGATIVE_INFINITY,
          )
        : projectTimestamp(group.representative);
      return { group, timestamp };
    })
    .sort((left, right) => {
      const byTimestamp = right.timestamp === left.timestamp ? 0 : right.timestamp > left.timestamp ? 1 : -1;
      return byTimestamp || left.group.label.localeCompare(right.group.label) || left.group.key.localeCompare(right.group.key);
    })
    .map(({ group }) => group);
}

export function deriveSidebarModel(
  state: TuiAppState,
  options: SidebarProjectionOptions = {},
): SidebarModel {
  const now = options.now ?? new Date().toISOString();
  const mode = resolveMode(state, options);
  const boringSidebarEnabled = state.clientSettings?.boringSidebarEnabled === true;
  const groupingSettings = groupingSettingsOf(state);
  const projects = rawProjectsOf(state);
  const threads = rawThreadsOf(state);
  const legacyById = new Map(state.threads.map((thread) => [thread.id, thread] as const));
  const projectByKey = new Map(projects.map((project) => [scopedProjectKeyOf(project), project] as const));

  const workingShelfEnabled =
    mode === "inbox" && state.clientSettings?.sidebarWorkingShelfEnabled !== false;
  const tracker = options.inboxReturnTracker ?? sharedInboxReturnTracker;
  const inboxObservation = tracker.observe(workingShelfEnabled ? threads : null);
  const delegatedUnderParent = deriveDelegatedUnderParent(threads);
  const visibleInputThreads = T3State.ThreadListState.filterVisibleThreadListThreads(threads, {
    delegatedUnderParent,
  });
  // A drop in flight lists its thread where it was dropped until the server's rows catch up (web's `optimisticDrop`).
  const optimisticDrop = mode === "inbox" ? (state.optimisticThreadDrop ?? null) : null;
  const partition = T3State.ThreadListState.partitionThreadList({
    threads: visibleInputThreads,
    now,
    delegatedUnderParent,
    workingShelfEnabled,
    sortActiveBySend: mode === "projects",
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    ...(optimisticDrop === null ? {} : { overrideThread: optimisticDropOverride(optimisticDrop, workingShelfEnabled) }),
  });

  // A move in flight holds the moved row at its new place until the server's keys confirm it.
  const pendingOrder = mode === "inbox" ? (state.pendingThreadOrder ?? null) : null;
  const heldOrder = (section: "pinned" | "active", ordered: readonly SidebarRawThread[]) =>
    T3State.ThreadOrderState.applyPendingThreadOrder(
      ordered,
      section,
      pendingOrder?.section === section
        ? T3State.ThreadOrderState.reconcilePendingThreadOrder(pendingOrder, ordered)
        : null,
    );
  const droppedOrder = (section: "pinned" | "active", ordered: readonly SidebarRawThread[]) =>
    optimisticDrop?.section !== section || optimisticDrop.order === null
      ? ordered
      : orderItemsByPreferredIds({ items: ordered, preferredIds: optimisticDrop.order, getId: scopedThreadKeyOf });
  const pinnedThreads = heldOrder("pinned", droppedOrder("pinned", partition.pinnedThreads));
  const activeThreads = heldOrder("active", droppedOrder("active", partition.activeThreads));

  const activeThreadId = options.activeThreadId === undefined
    ? state.activeThreadId
    : options.activeThreadId;
  const routeThread = activeThreadId === null || activeThreadId === undefined
    ? undefined
    : partition.visibleThreads.find((thread) => String(thread.id) === activeThreadId) ??
      threads.find((thread) => String(thread.id) === activeThreadId);
  const routeThreadKey = routeThread === undefined ? null : scopedThreadKeyOf(routeThread);
  const parkedRouteThreadKey = routeThread?.handoff?.state === "departed" ? null : routeThreadKey;
  const settledLimit = Math.max(
    T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT,
    options.settledLimit ?? T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT,
  );
  const shelves = T3State.ThreadListState.deriveThreadListShelves({
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    workingShelfExpanded: options.workingShelfExpanded ?? false,
    snoozedShelfExpanded: options.snoozedShelfExpanded ?? false,
    settledShelfExpanded: options.settledShelfExpanded ?? false,
    workingRouteThreadKey: routeThreadKey,
    parkedRouteThreadKey,
    settledLimit,
    ...(options.isListedSettled === undefined ? {} : { isListedSettled: options.isListedSettled }),
    ...(options.unloadedSettledCount === undefined
      ? {}
      : {
          unloadedSettledCount:
            typeof options.unloadedSettledCount === "function"
              ? options.unloadedSettledCount(partition.visibleThreads)
              : options.unloadedSettledCount,
        }),
  });

  const rowInput = {
    projects,
    projectByKey,
    groupingSettings,
    legacyById,
    projectTitleByKey: new Map<string, string>(),
    now,
  };
  const rowCache = new Map<SidebarRawThread, SidebarThreadRow>();
  const cachedRowFor = (thread: SidebarRawThread, section: SidebarSectionKind) => {
    const cached = rowCache.get(thread);
    if (cached !== undefined && cached.section === section) return cached;
    const row = rowFor(thread, section, rowInput);
    rowCache.set(thread, row);
    return row;
  };
  const rowsFor = (section: SidebarSectionKind, list: readonly SidebarRawThread[]) =>
    list.map((thread) => cachedRowFor(thread, section));
  const sections: Record<SidebarSectionKind, SidebarSectionModel> = {
    pinned: sectionModel(
      "pinned",
      pinnedThreads,
      pinnedThreads,
      options.pinnedShelfExpanded ?? true,
      pinnedThreads.length,
      rowsFor("pinned", pinnedThreads),
    ),
    active: sectionModel(
      "active",
      activeThreads,
      activeThreads,
      options.activeShelfExpanded ?? true,
      activeThreads.length,
      rowsFor("active", activeThreads),
    ),
    working: sectionModel(
      "working",
      partition.workingThreads,
      shelves.visibleWorkingThreads,
      options.workingShelfExpanded ?? false,
      shelves.workingCount,
      rowsFor("working", shelves.visibleWorkingThreads),
    ),
    snoozed: sectionModel(
      "snoozed",
      partition.snoozedThreads,
      shelves.visibleSnoozedThreads,
      options.snoozedShelfExpanded ?? false,
      shelves.snoozedCount,
      rowsFor("snoozed", shelves.visibleSnoozedThreads),
    ),
    settled: sectionModel(
      "settled",
      partition.settledThreads,
      shelves.renderedSettledThreads,
      options.settledShelfExpanded ?? false,
      shelves.settledCount,
      rowsFor("settled", shelves.renderedSettledThreads),
    ),
  };
  const sectionByThread = new Map<SidebarRawThread, SidebarSectionKind>();
  for (const thread of pinnedThreads) sectionByThread.set(thread, "pinned");
  for (const thread of activeThreads) sectionByThread.set(thread, "active");
  for (const thread of partition.workingThreads) sectionByThread.set(thread, "working");
  for (const thread of partition.snoozedThreads) sectionByThread.set(thread, "snoozed");
  for (const thread of partition.settledThreads) sectionByThread.set(thread, "settled");
  const orderedThreads = [
    ...pinnedThreads,
    ...activeThreads,
    ...shelves.visibleWorkingThreads,
    ...shelves.visibleSnoozedThreads,
    ...shelves.renderedSettledThreads,
  ];
  const orderedRows = orderedThreads.map((thread) =>
    cachedRowFor(thread, sectionByThread.get(thread) ?? "active"),
  );
  const rowsByThreadId = new Map<string, SidebarThreadRow>();
  for (const thread of partition.searchableThreads) {
    rowsByThreadId.set(
      String(thread.id),
      cachedRowFor(thread, sectionByThread.get(thread) ?? "active"),
    );
  }
  for (const row of orderedRows) rowsByThreadId.set(row.id, row);
  const showMoreCount = Math.min(
    shelves.hiddenSettledCount,
    T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT,
  );
  const inbox: SidebarInboxModel = {
    visibleThreads: partition.visibleThreads,
    pinnedThreads,
    activeThreads,
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    listedSettledThreads: shelves.listedSettledThreads,
    sections,
    orderedThreads,
    orderedRows,
    hiddenSettledCount: shelves.hiddenSettledCount,
    settledCount: shelves.settledCount,
    settledLimit,
    showMoreCount,
    showMoreLabel: showMoreCount > 0 ? `Show ${showMoreCount} more` : null,
    nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
    workingShelfEnabled,
    pinnedKeysById: () => new Map(threads.map((thread) => [scopedThreadKeyOf(thread), thread.pinOrderKey ?? null] as const)),
    activeKeysById: () =>
      new Map([
        ...threads.map((thread) => [scopedThreadKeyOf(thread), thread.activeOrderKey ?? null] as const),
        ...[
          ...T3State.ThreadSortState.activeSortKeys(
            activeThreads,
            workingShelfEnabled ? T3State.ThreadInboxState.inboxActiveOrder(inboxObservation.returnedAt) : undefined,
            partition.visibleThreads,
          ),
        ].map(([thread, key]) => [scopedThreadKeyOf(thread), key] as const),
      ]),
  };

  const usesLegacyProjectRows = state.rawThreadShells === undefined || state.rawProjects === undefined;
  const projectSortOrder = projectSortOrderOf(state);
  const threadSortOrder = threadSortOrderOf(state);
  let projectGroups: SidebarProjectGroupModel[] = [];
  if (usesLegacyProjectRows) {
    projectGroups = state.projects.map((project) => {
      const member = projectByKey.get(`${project.environmentId}:${project.id}`) ?? legacyProjectShell(project);
      const orderedIds = new Set(project.threadIds);
      const groupThreads = [
        ...project.threadIds.flatMap((id) => {
          const thread = threads.find((candidate) => String(candidate.id) === id);
          return thread === undefined ? [] : [thread];
        }),
        ...threads.filter(
          (thread) =>
            thread.projectId === project.id &&
            thread.environmentId === project.environmentId &&
            !orderedIds.has(String(thread.id)),
        ),
      ];
      const rows = groupThreads.map((thread) => cachedRowFor(thread, "active"));
      return {
        key: `${project.environmentId}:${project.id}`,
        label: project.title,
        representative: member,
        members: [member],
        memberProjectIds: [project.id],
        pinned: project.pinned === true,
        archived: project.archived === true,
        threads: groupThreads,
        rows,
      };
    });
  } else {
    const built = T3State.ProjectGroupingState.buildProjectGroups({
      projects,
      settings: groupingSettings,
      preferredEnvironmentId: projects[0]?.environmentId ?? null,
    });
    projectGroups = orderProjectGroups(projects, built).map((group) => {
      const memberKeys = new Set(
        group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
      );
      const groupThreads = sortThreadsByActivity(
        activeThreads.filter((thread) => memberKeys.has(`${thread.environmentId}:${thread.projectId}`)),
        threadSortOrder,
      );
      return {
        key: group.key,
        label: group.label,
        representative: group.representative,
        members: group.members.map((member) => member.project),
        memberProjectIds: group.memberProjectRefs.map((ref) => String(ref.projectId)),
        pinned: group.pinned,
        archived: group.archived,
        threads: groupThreads,
        rows: groupThreads.map((thread) => cachedRowFor(thread, "active")),
      };
    });
  }

  if (!usesLegacyProjectRows && projectSortOrder !== "manual") {
    const byActivity = sortGroupsBySidebarOrder(projectGroups, projectSortOrder);
    // Pinned projects stay on top and archived ones at the bottom, as in the grouped project order.
    projectGroups = [
      ...byActivity.filter((group) => group.pinned && !group.archived),
      ...byActivity.filter((group) => !group.pinned && !group.archived),
      ...byActivity.filter((group) => group.archived),
    ];
  }

  return {
    mode,
    boringSidebarEnabled,
    usesLegacyProjectRows,
    groupingSettings,
    projects,
    threads,
    rowsByThreadId,
    inbox,
    projectGroups,
  };
}

/** Holds a thread that just stopped working on the Working shelf for a moment; it notifies its subscribers when that ends. */
export const sharedInboxReturnTracker = T3State.ThreadInboxState.createInboxReturnTracker();

export function createSidebarProjectionAtom(
  stateAtom: Atom.Atom<TuiAppState>,
  options: SidebarProjectionOptions = {},
): Atom.Atom<SidebarModel> {
  const inboxReturnTracker = options.inboxReturnTracker ??
    T3State.ThreadInboxState.createInboxReturnTracker();
  return Atom.make((get) =>
    deriveSidebarModel(get(stateAtom), { ...options, inboxReturnTracker }),
  ).pipe(Atom.withLabel("tui-sidebar-projection"));
}
