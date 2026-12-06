import {
  createFilter,
  createListNavigation,
  createTypeahead,
  definePrimitive,
  drawBox,
  drawMatches,
  type Filter,
  type Frame,
  Input,
  type Key,
  paint,
  type Rect,
  type PrimitiveContext,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";
import { T3Features, T3State, resolveEnvironmentMachineKind } from "../t3-bridge/index.ts";
import { deriveSidebarModel, type SidebarModel, type SidebarSectionKind, type SidebarThreadRow } from "../state/sidebarProjection.ts";
import type { OlderSettledShelfSnapshot } from "../state/olderSettledShelf.ts";
import { drawPane } from "./layout.ts";
import { drawProjectIcon } from "./graphics/projectIcons.ts";
import { uiIcons } from "./icons.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import {
  SidebarThreadMenu,
  sidebarMenuRowCount,
  sidebarThreadMenuRect,
  type SidebarThreadMenuApi,
} from "./sidebarMenu.ts";
import type { T3Styles } from "./theme.ts";
import {
  drawSidebarThreadRow,
  measureProjectIconWidth,
  resolveSidebarRowLayout as resolveSidebarThreadCardLayout,
  sidebarThreadQuickActionRects,
  sidebarThreadVariantRows,
  type SidebarQuickActionAvailability,
  type SidebarQuickActionId,
  type SidebarRowLayout,
  type SidebarThreadCardContext,
  type SidebarThreadRowVariant,
} from "./sidebarRow.ts";
import type {
  ProjectSummary,
  ThreadActivityStatus,
  ThreadSummary,
  TuiAppActions,
  TuiAppState,
  TuiEnvironmentSummary,
  WorkspaceViewKind,
} from "./types.ts";

export interface FlattenSidebarEntriesOptions {
  readonly collapsedProjectIds?: ReadonlySet<string>;
}

/** What the sidebar shows when no thread rows exist: the web's empty-state message and its button. */
export type SidebarEmptyAction = "add-project" | "show-all-projects";

export type SidebarEntry =
  | {
      readonly kind: "project";
      readonly value: string;
      readonly label: string;
      readonly depth: 0;
      readonly project: ProjectSummary;
      readonly threadCount: number;
      readonly collapsed?: boolean;
      readonly collapseKey?: string;
    }
  | {
      readonly kind: "section";
      readonly value: string;
      readonly label: string;
      readonly depth: 0;
      readonly section: SidebarSectionKind;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "thread";
      readonly value: string;
      readonly label: string;
      readonly depth: 1;
      readonly project: ProjectSummary;
      readonly thread: ThreadSummary;
      readonly section?: SidebarSectionKind;
      readonly projectPill?: string;
      readonly snoozeWakeHint?: string;
      readonly omitProjectName?: boolean;
      readonly rowVariant: SidebarThreadRowVariant;
      readonly legacyStatusPresentation?: boolean;
    }
  | {
      readonly kind: "show-more";
      readonly value: string;
      readonly label: string;
      readonly depth: 1;
      readonly count: number;
      readonly status?: "ready" | "loading" | "failed";
      /** A folder's `Show N more` / `Show less` row toggles that folder's preview instead of paging settled threads. */
      readonly folderKey?: string;
    }
  | {
      readonly kind: "empty";
      readonly value: string;
      readonly label: string;
      readonly depth: 0;
      /** Present on the message's button row (`[Add project]`, `[Show all projects]`). */
      readonly action?: SidebarEmptyAction;
    };

export type SidebarEffectiveThreadStatus =
  | NonNullable<ThreadSummary["listStatus"]>
  | "idle"
  | "settled";

export function resolveSidebarThreadStatus(thread: ThreadSummary): SidebarEffectiveThreadStatus {
  // Upstream list status has no settled row state; `ThreadActivityStatus` carries it in the TUI.
  if (thread.status === "settled" && (thread.listStatus === undefined || thread.listStatus === "ready")) {
    return "settled";
  }
  if (thread.listStatus !== undefined) return thread.listStatus;
  switch (thread.status) {
    case "waiting_approval":
      return "approval";
    case "waiting_input":
      return "input";
    case "error":
      return "failed";
    case "working":
      return "working";
    case "settled":
      return "settled";
    default:
      return "idle";
  }
}

export function flattenSidebarEntries(
  projects: readonly ProjectSummary[],
  threads: readonly ThreadSummary[],
  options: FlattenSidebarEntriesOptions = {},
): SidebarEntry[] {
  const out: SidebarEntry[] = [];
  const collapsedProjectIds = options.collapsedProjectIds ?? new Set<string>();
  const byId = new Map<string, ThreadSummary>();
  const threadsByProjectId = new Map<string, ThreadSummary[]>();
  for (const thread of threads) {
    byId.set(thread.id, thread);
    const list = threadsByProjectId.get(thread.projectId);
    if (list === undefined) threadsByProjectId.set(thread.projectId, [thread]);
    else list.push(thread);
  }
  for (const project of projects) {
    const collapsed = collapsedProjectIds.has(project.id);
    out.push({
      kind: "project",
      value: `project:${project.id}`,
      label: project.title,
      depth: 0,
      project,
      threadCount: 0,
      collapsed,
    });
    const projectIndex = out.length - 1;
    const projectThreads = threadsByProjectId.get(project.id) ?? [];
    const ordered: ThreadSummary[] = [];
    const orderedIds = new Set<string>();
    for (const id of project.threadIds) {
      const thread = byId.get(id);
      if (thread && thread.projectId === project.id && !orderedIds.has(thread.id)) {
        ordered.push(thread);
        orderedIds.add(thread.id);
      }
    }
    for (const thread of projectThreads) {
      if (!orderedIds.has(thread.id)) {
        ordered.push(thread);
        orderedIds.add(thread.id);
      }
    }
    // Pinned threads lead; everything else keeps the project's own order.
    const visible = [
      ...ordered.filter((thread) => thread.archived !== true && thread.pinned === true),
      ...ordered.filter((thread) => thread.archived !== true && thread.pinned !== true),
    ];
    if (!collapsed) {
      for (const thread of visible) {
        out.push({
          kind: "thread",
          value: `thread:${thread.id}`,
          label: thread.title,
          depth: 1,
          project,
          thread,
          omitProjectName: true,
          rowVariant: "card",
          legacyStatusPresentation: true,
        });
      }
    }
    const projectEntry = out[projectIndex];
    if (projectEntry?.kind === "project") {
      out[projectIndex] = { ...projectEntry, threadCount: visible.length };
    }
  }
  return out;
}

function projectIconMetadata(icon: unknown): ProjectSummary["projectIcon"] | undefined {
  if (icon === null || typeof icon !== "object") return undefined;
  const record = icon as {
    readonly kind?: unknown;
    readonly value?: unknown;
    readonly text?: unknown;
    readonly name?: unknown;
    readonly emoji?: unknown;
    readonly color?: unknown;
  };
  const value = [record.value, record.text, record.emoji, record.name].find(
    (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
  );
  return {
    ...(typeof record.kind === "string" ? { kind: record.kind } : {}),
    ...(value === undefined ? {} : { value }),
    ...(typeof record.color === "string" ? { color: record.color } : {}),
  };
}

function projectShellMetadata(project: {
  readonly faviconPath?: string | null;
  readonly projectIcon?: unknown;
  readonly iconUrl?: string | null;
}): Pick<ProjectSummary, "faviconPath" | "projectIcon" | "iconUrl"> {
  const icon = projectIconMetadata(project.projectIcon);
  return {
    ...(project.faviconPath !== undefined ? { faviconPath: project.faviconPath } : {}),
    ...(icon === undefined ? {} : { projectIcon: icon }),
    ...(project.iconUrl !== undefined ? { iconUrl: project.iconUrl } : {}),
  };
}

function projectSummaryFromRaw(
  project: SidebarModel["projects"][number],
  threadIds: readonly string[],
): ProjectSummary {
  return {
    id: String(project.id),
    environmentId: String(project.environmentId),
    title: project.title,
    workspaceRoot: project.workspaceRoot,
    ...projectShellMetadata(project),
    pinned: project.pinnedAt != null,
    archived: project.archivedAt != null,
    threadIds: [...threadIds],
  };
}

function threadSummaryWithRowMetadata(row: SidebarThreadRow): ThreadSummary {
  const base: ThreadSummary = {
    ...row.summary,
    id: row.id,
    projectId: row.projectId,
    environmentId: row.environmentId,
    title: row.title,
    unreadCount: row.unreadCount,
  };
  const raw = row.raw;
  if (raw === undefined) return base;
  const providerStack = T3State.ModelsState.resolveThreadProviderStack(raw).map(String);
  const provider = providerStack.at(-1) ?? String(raw.providerInstanceId);
  const pullRequest = T3Features.ThreadPullRequestsRuntime.resolveThreadCurrentPullRequestLink(raw.pullRequests);
  const pullRequestNumber = pullRequest?.number ?? raw.branchPullRequest?.number ?? raw.linkedPullRequest?.number;
  const pullRequestState = pullRequest?.snapshot?.state;
  const runningSubagentCount = raw.pendingBackgroundTasks.filter((task) => task.kind === "subagent").length;
  const linkedIssueCount = raw.issues?.length ?? 0;
  const workingStartedAt = T3State.ModelsState.resolveThreadWorkingStartedAt(raw);
  const completedAt = raw.latestRun?.completedAt ?? raw.settledAt ?? null;
  const latestUserMessageAt = raw.latestUserMessageAt ?? null;
  const now = new Date().toISOString();
  const woke = raw.settledOverride !== "settled" && T3State.ThreadSettledState.threadWokeAt(raw, { now }) !== null;
  return {
    ...base,
    ...(base.completedAt === undefined && completedAt !== null ? { completedAt } : {}),
    ...(base.latestUserMessageAt === undefined && latestUserMessageAt !== null ? { latestUserMessageAt } : {}),
    ...(base.woke === undefined && woke ? { woke: true } : {}),
    ...(base.provider === undefined && provider !== undefined ? { provider } : {}),
    ...(base.providerStack === undefined && providerStack.length > 0 ? { providerStack } : {}),
    ...(base.pullRequestNumber === undefined && pullRequestNumber !== undefined
      ? { pullRequestNumber }
      : {}),
    ...(base.pullRequestState === undefined && pullRequestState !== undefined
      ? { pullRequestState }
      : {}),
    ...(base.linkedIssueCount === undefined && linkedIssueCount > 0 ? { linkedIssueCount } : {}),
    ...(base.runningSubagentCount === undefined && runningSubagentCount > 0
      ? { runningSubagentCount }
      : {}),
    ...(base.workingStartedAt === undefined && workingStartedAt !== null ? { workingStartedAt } : {}),
  };
}

function threadEntryFromRow(
  row: SidebarThreadRow,
  project: ProjectSummary,
  options: {
    readonly inboxRow?: boolean;
    readonly omitProjectName?: boolean;
    readonly rowVariant?: SidebarThreadRowVariant;
  } = {},
): Extract<SidebarEntry, { kind: "thread" }> {
  return {
    kind: "thread",
    value: `thread:${row.id}`,
    label: row.title,
    depth: 1,
    project,
    thread: threadSummaryWithRowMetadata(row),
    section: row.section,
    rowVariant: options.rowVariant ?? (
      row.section === "pinned" || row.section === "active" || row.section === "working" ? "card" : "slim"
    ),
    ...(options.inboxRow === true ? { projectPill: row.projectPill } : {}),
    ...(row.snoozeWakeLabel === undefined ? {} : { snoozeWakeHint: row.snoozeWakeLabel }),
    ...(options.omitProjectName === true ? { omitProjectName: true } : {}),
  };
}

function sectionEntry(
  section: SidebarModel["inbox"]["sections"][SidebarSectionKind],
): Extract<SidebarEntry, { kind: "section" }> {
  return {
    kind: "section",
    value: `section:${section.kind}`,
    label: section.title,
    depth: 0,
    section: section.kind,
    count: section.count,
    expanded: section.expanded,
  };
}

/** Threads a project folder previews before `Show N more`, as the web's `FOLDER_PREVIEW_COUNT`. */
export const FOLDER_PREVIEW_COUNT = 6;

export interface FlattenSidebarModelOptions {
  readonly collapsedProjectKeys?: ReadonlySet<string>;
  readonly olderSettledShelf?: OlderSettledShelfSnapshot;
  readonly folderMultiline?: boolean;
  /** The open thread stays listed in a collapsed or previewed folder. */
  readonly activeThreadId?: string | null;
  /** Folders showing every thread (`Show N more` was pressed). */
  readonly showAllFolderKeys?: ReadonlySet<string>;
  /** Ignore folder collapse and previews, so a search sees every thread. */
  readonly expandAll?: boolean;
}

export function flattenSidebarModelEntries(
  model: SidebarModel,
  flattenOptions: FlattenSidebarModelOptions = {},
): SidebarEntry[] {
  const out: SidebarEntry[] = [];
  const projectsByKey = new Map<string, SidebarModel["projects"][number]>(
    model.projects.map((project) => [`${String(project.environmentId)}:${String(project.id)}`, project] as const),
  );
  const threadIdsByProjectKey = new Map<string, string[]>();
  for (const thread of model.threads) {
    const key = `${String(thread.environmentId)}:${String(thread.projectId)}`;
    const existing = threadIdsByProjectKey.get(key);
    if (existing === undefined) threadIdsByProjectKey.set(key, [String(thread.id)]);
    else existing.push(String(thread.id));
  }
  const projectSummaryCache = new Map<string, ProjectSummary>();
  const projectForRow = (row: SidebarThreadRow): ProjectSummary => {
    const key = `${row.environmentId}:${row.projectId}`;
    const cached = projectSummaryCache.get(key);
    if (cached !== undefined) return cached;
    const raw = projectsByKey.get(key);
    const summary = raw === undefined
      ? {
          id: row.projectId,
          environmentId: row.environmentId,
          title: row.projectTitle,
          threadIds: [row.id],
        }
      : {
          id: String(raw.id),
          environmentId: String(raw.environmentId),
          title: raw.title,
          workspaceRoot: raw.workspaceRoot,
          ...projectShellMetadata(raw),
          pinned: raw.pinnedAt != null,
          archived: raw.archivedAt != null,
          threadIds: threadIdsByProjectKey.get(`${String(raw.environmentId)}:${String(raw.id)}`) ?? [],
        };
    projectSummaryCache.set(key, summary);
    return summary;
  };
  /** Pinned and active threads are plain rows: the web draws no `Pinned` / `Active` header for them. */
  const pushRows = (kind: "pinned" | "active") => {
    for (const row of model.inbox.sections[kind].rows) {
      out.push(threadEntryFromRow(row, projectForRow(row), { inboxRow: true }));
    }
  };
  /** `Working`, `Snoozed` and `Settled` shelves; the first two only exist while they hold threads. */
  const pushShelf = (kind: "working" | "snoozed" | "settled", options: { readonly force?: boolean } = {}) => {
    const section = model.inbox.sections[kind];
    if (section.count === 0 && options.force !== true) return;
    out.push(sectionEntry(section));
    for (const row of section.rows) {
      out.push(threadEntryFromRow(row, projectForRow(row), { inboxRow: true }));
    }
    if (kind === "settled" && section.expanded) {
      const loading = flattenOptions.olderSettledShelf?.loading === true;
      const failed = flattenOptions.olderSettledShelf?.failed === true;
      const label = loading
        ? "Loading"
        : failed
          ? "Could not load older threads. Retry"
          : model.inbox.showMoreLabel;
      if (label !== null) {
        out.push({
          kind: "show-more",
          value: "settled:more",
          label,
          depth: 1,
          count: model.inbox.showMoreCount,
          status: loading ? "loading" : failed ? "failed" : "ready",
        });
      }
    }
  };

  if (model.mode === "inbox") {
    pushRows("pinned");
    pushRows("active");
    if (model.inbox.workingShelfEnabled) pushShelf("working");
    pushShelf("snoozed");
    pushShelf("settled", { force: true });
    return out;
  }

  pushRows("pinned");
  const expandAll = flattenOptions.expandAll === true;
  for (const group of model.projectGroups) {
    const groupThreadIds = threadIdsByProjectKey.get(`${String(group.representative.environmentId)}:${String(group.representative.id)}`) ?? [];
    const project = projectSummaryFromRaw(group.representative, groupThreadIds);
    const collapsed = !expandAll && flattenOptions.collapsedProjectKeys?.has(group.key) === true;
    out.push({
      kind: "project",
      value: `project-group:${group.key}`,
      label: group.label,
      depth: 0,
      project: { ...project, ...projectShellMetadata(group.representative), title: group.label },
      threadCount: group.rows.length,
      collapsed,
      collapseKey: group.key,
    });
    // A closed folder previews nothing; either way the open thread stays listed.
    const activeThreadId = flattenOptions.activeThreadId ?? null;
    const showAll = !collapsed && (expandAll || flattenOptions.showAllFolderKeys?.has(group.key) === true);
    const previewCount = collapsed ? 0 : FOLDER_PREVIEW_COUNT;
    const tail = group.rows.slice(previewCount);
    const hidden = tail.filter((row) => row.id !== activeThreadId);
    const listsAll = showAll || hidden.length === 0;
    const listed = listsAll
      ? group.rows
      : [...group.rows.slice(0, previewCount), ...tail.filter((row) => row.id === activeThreadId)];
    for (const row of listed) {
      out.push(threadEntryFromRow(row, projectForRow(row), {
        omitProjectName: true,
        rowVariant: flattenOptions.folderMultiline === true ? "folder-multiline" : "folder",
      }));
    }
    if (!collapsed && !listsAll) {
      out.push({
        kind: "show-more",
        value: `folder-more:${group.key}`,
        label: `Show ${hidden.length} more`,
        depth: 1,
        count: hidden.length,
        status: "ready",
        folderKey: group.key,
      });
    } else if (showAll && !expandAll && hidden.length > 0) {
      out.push({
        kind: "show-more",
        value: `folder-more:${group.key}`,
        label: "Show less",
        depth: 1,
        count: hidden.length,
        status: "ready",
        folderKey: group.key,
      });
    }
  }
  pushShelf("snoozed");
  pushShelf("settled", { force: true });
  return out;
}

interface SidebarModelCache {
  readonly rawProjects: TuiAppState["rawProjects"];
  readonly rawThreadShells: TuiAppState["rawThreadShells"];
  readonly projects: TuiAppState["projects"];
  readonly threads: TuiAppState["threads"];
  readonly clientSettings: TuiAppState["clientSettings"];
  readonly activeThreadId: TuiAppState["activeThreadId"];
  readonly activeProjectScope: TuiAppState["activeProjectScope"];
  readonly modeOverride: "inbox" | "projects" | null;
  readonly collapsedSectionVersion: number;
  readonly settledLimit: number;
  readonly olderThreads: OlderSettledShelfSnapshot["threads"] | undefined;
  readonly olderLoading: boolean | undefined;
  readonly olderFailed: boolean | undefined;
  readonly olderListedCount: number | undefined;
  readonly nextSnoozeExpiryMs: number;
  readonly model: SidebarModel;
}

function nextSnoozeExpiryMsFor(
  state: TuiAppState,
  olderThreads: OlderSettledShelfSnapshot["threads"] | undefined,
  nowMs: number,
): number {
  let earliest = Number.POSITIVE_INFINITY;
  const consider = (snoozedUntil: string | null | undefined) => {
    if (snoozedUntil == null) return;
    const parsed = Date.parse(snoozedUntil);
    if (Number.isFinite(parsed) && parsed > nowMs && parsed < earliest) {
      earliest = parsed;
    }
  };
  for (const thread of state.threads) consider(thread.snoozedUntil);
  if (state.rawThreadShells !== undefined) {
    for (const thread of state.rawThreadShells) consider(thread.snoozedUntil);
  }
  if (olderThreads !== undefined) {
    for (const thread of olderThreads) consider(thread.snoozedUntil);
  }
  return earliest;
}

interface SidebarEntriesCache {
  readonly model: SidebarModel;
  readonly useLegacyProjectTree: boolean;
  readonly projects: readonly ProjectSummary[];
  readonly threads: readonly ThreadSummary[];
  readonly collapsedProjectVersion: number;
  readonly activeThreadId: string | null;
  readonly searching: boolean;
  readonly emptySignature: string;
  readonly folderMultiline: boolean;
  readonly olderThreads: OlderSettledShelfSnapshot["threads"] | undefined;
  readonly olderLoading: boolean | undefined;
  readonly olderFailed: boolean | undefined;
  readonly olderListedCount: number | undefined;
  readonly entries: SidebarEntry[];
}

interface SidebarFilterCache {
  readonly allEntries: readonly SidebarEntry[];
  readonly query: string;
  readonly entries: SidebarEntry[];
}

interface SidebarFilterMemory {
  filter: Filter;
  signature: string;
  collapsedProjectIds: Set<string>;
  collapsedSectionKinds: Set<SidebarSectionKind>;
  collapsedProjectVersion: number;
  collapsedSectionVersion: number;
  settledLimit: number;
  modeOverride: "inbox" | "projects" | null;
  localProjectScope: Set<string> | null;
  /** Folders showing every thread instead of the first `FOLDER_PREVIEW_COUNT`. */
  showAllFolderKeys: Set<string>;
  modelCache: SidebarModelCache | null;
  entriesCache: SidebarEntriesCache | null;
  filterCache: SidebarFilterCache | null;
}

const SidebarState = definePrimitive({
  name: "t3-sidebar-state",
  state: (_context: PrimitiveContext<RootProps>): SidebarFilterMemory => ({
    filter: createFilter(),
    signature: "",
    collapsedProjectIds: new Set<string>(),
    collapsedSectionKinds: new Set<SidebarSectionKind>(["settled"]),
    collapsedProjectVersion: 0,
    collapsedSectionVersion: 0,
    settledLimit: T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT,
    modeOverride: null,
    localProjectScope: null,
    showAllFolderKeys: new Set<string>(),
    modelCache: null,
    entriesCache: null,
    filterCache: null,
  }),
  api: () => ({}),
  slots: (_slot, Root) => ({ Root }),
});

function entrySearchText(entry: SidebarEntry): string {
  if (entry.kind === "project") {
    return `${entry.project.title} ${entry.project.workspaceRoot ?? ""}`;
  }
  if (entry.kind === "section" || entry.kind === "show-more" || entry.kind === "empty") return entry.label;
  return `${entry.project.title} ${entry.projectPill ?? ""} ${entry.thread.title} ${entry.thread.branch ?? ""} ${entry.snoozeWakeHint ?? ""}`;
}

export interface SidebarEmptyState {
  /** No project exists at all. */
  readonly noProjects: boolean;
  /** Titles of the projects the scope narrows to. */
  readonly scopedTitles: readonly string[];
  /** Settled threads exist even though no active ones do. */
  readonly hasSettled: boolean;
  readonly canAddProject: boolean;
}

/** The web's empty states: the message row and, when it offers one, its button row. */
export function sidebarEmptyEntries(empty: SidebarEmptyState): SidebarEntry[] {
  const message = (label: string): SidebarEntry => ({ kind: "empty", value: "empty:message", label, depth: 0 });
  const button = (label: string, action: SidebarEmptyAction): SidebarEntry => ({
    kind: "empty",
    value: "empty:action",
    label,
    depth: 0,
    action,
  });
  if (empty.noProjects) {
    return [message("No projects yet"), ...(empty.canAddProject ? [button("Add project", "add-project")] : [])];
  }
  if (empty.scopedTitles.length > 0) {
    const several = empty.scopedTitles.length > 1;
    const title = empty.scopedTitles[0] ?? "";
    const label = empty.hasSettled
      ? several
        ? "No active threads in these projects"
        : `No active threads in ${title}`
      : several
        ? "No threads in these projects yet"
        : `No threads in ${title} yet`;
    return [message(label), button("Show all projects", "show-all-projects")];
  }
  return [message("No threads yet")];
}

function withNoResults(entries: SidebarEntry[], searching: boolean): SidebarEntry[] {
  return searching && entries.length === 0
    ? [{ kind: "empty", value: "empty:no-results", label: "No threads found", depth: 0 }]
    : entries;
}

export function filterSidebarEntries(
  entries: readonly SidebarEntry[],
  query: string,
  memory: SidebarFilterMemory,
): SidebarEntry[] {
  if (!query) return [...entries];
  const labels = entries.map(entrySearchText);
  const signature = entries.map((entry, index) => `${entry.value}\u0000${labels[index] ?? ""}`).join("\u0001");
  if (memory.signature !== signature) {
    memory.filter = createFilter();
    memory.signature = signature;
  }
  memory.filter.update(labels, query);

  const matched = new Set<number>();
  for (let index = 0; index < memory.filter.count; index++) {
    matched.add(memory.filter.at(index));
  }

  const includeParent = new Set<number>();
  const includeChild = new Set<number>();
  let parentIndex = -1;
  let parentMatches = false;
  let childMatches = false;
  const children: number[] = [];
  const flush = () => {
    if (parentIndex >= 0 && (parentMatches || childMatches)) {
      includeParent.add(parentIndex);
      if (parentMatches) for (const child of children) includeChild.add(child);
      else for (const child of children) if (matched.has(child)) includeChild.add(child);
    }
  };
  entries.forEach((entry, index) => {
    if (entry.kind === "project" || entry.kind === "section") {
      flush();
      parentIndex = index;
      parentMatches = matched.has(index);
      childMatches = false;
      children.length = 0;
      return;
    }
    if (entry.kind === "show-more" || entry.kind === "empty") return;
    if (parentIndex < 0) {
      if (matched.has(index)) includeChild.add(index);
      return;
    }
    children.push(index);
    if (matched.has(index)) childMatches = true;
  });
  flush();

  const out: SidebarEntry[] = [];
  entries.forEach((entry, index) => {
    if (entry.kind === "project" || entry.kind === "section") {
      if (includeParent.has(index)) out.push(entry);
    } else if (includeChild.has(index)) {
      out.push(entry);
    }
  });
  return out;
}

const escapeClearsSearch = new WeakSet<object>();

/**
 * `Esc` in the thread search clears it (the web's `clearThreadSearch`); with nothing typed it falls through,
 * as before. `Input` has no key hook, so the field's own `edit` is wrapped once.
 */
function clearSearchOnEscape(api: { edit(key: Key): boolean; clear(): boolean }): void {
  if (escapeClearsSearch.has(api)) return;
  escapeClearsSearch.add(api);
  const edit = api.edit;
  api.edit = (key) => (key.name === "escape" && key.alone && api.clear()) || edit(key);
}

interface FooterNavItem {
  readonly id: "settings" | "back" | WorkspaceViewKind;
  readonly view?: WorkspaceViewKind;
  readonly label: string;
  readonly buttonText: string;
  readonly active: boolean;
  /** The button's hit area spans the whole footer row. */
  readonly fullWidth?: boolean;
}

function footerNavItems(
  activeView: WorkspaceViewKind,
  canSwitchViews: boolean,
): readonly FooterNavItem[] {
  const icons = uiIcons();
  const usageIcon = icons.style === "nerd" ? "\uEA7A" : "▤";
  const backIcon = icons.style === "nerd" ? "\uF060" : "←";
  // A utility view replaces the footer icons with one full-width Back button.
  if (canSwitchViews && activeView !== "threads") {
    return [{ id: "back", view: "threads", label: "Back", buttonText: `[${backIcon} Back]`, active: false, fullWidth: true }];
  }
  const items: FooterNavItem[] = [
    { id: "settings", label: "Settings", buttonText: `[${icons.settings}]`, active: false },
  ];
  if (canSwitchViews) {
    items.push(
      { id: "pull-requests", view: "pull-requests", label: "PRs", buttonText: `[${icons.pullRequest}]`, active: false },
      { id: "issues", view: "issues", label: "Issues", buttonText: `[${icons.issue}]`, active: false },
      { id: "usage", view: "usage", label: "Usage", buttonText: `[${usageIcon}]`, active: false },
    );
  }
  return items;
}

interface SidebarFooterNavProps extends RootProps {
  readonly activeView: WorkspaceViewKind;
  readonly canSwitchViews: boolean;
  readonly styles: T3Styles;
  onSelectView(view: WorkspaceViewKind): void;
  onOpenSettings(): void;
}

interface SidebarFooterNavState {
  highlightedIndex: number;
}

const SidebarFooterNav = definePrimitive({
  name: "t3-sidebar-view-switcher",
  state: (_context: PrimitiveContext<SidebarFooterNavProps>): SidebarFooterNavState => ({
    highlightedIndex: 0,
  }),
  api: (context, state) => ({
    items: () => footerNavItems(context.props().activeView, context.props().canSwitchViews),
    active: () => context.props().activeView,
    highlightedIndex: () => state.highlightedIndex,
    setHighlightedIndex: (index: number) => {
      state.highlightedIndex = index;
    },
    activate: (item: FooterNavItem) => {
      if (item.id === "settings") {
        context.props().onOpenSettings();
      } else if (item.view !== undefined) {
        context.props().onSelectView(item.view);
      }
    },
  }),
  slots: (slot, Root) => {
    const List = slot("list", {
      focusable: true,
      keys: (key, list) => {
        if (key.ctrl || key.alt || !key.alone) return false;
        const items = list.api.items();
        if (items.length === 0) return false;
        const activeIndex = items.findIndex((item) => item.active);
        const current = Math.max(0, Math.min(items.length - 1, activeIndex >= 0 ? activeIndex : list.api.highlightedIndex()));
        if (key.name === "enter" || (key.name === "char" && key.text === " ")) {
          const item = items[current];
          if (!item) return false;
          list.api.activate(item);
          return true;
        }
        if (items.length === 1) return false;
        let next = -1;
        if (key.name === "left") next = current <= 0 ? items.length - 1 : current - 1;
        else if (key.name === "right") next = current >= items.length - 1 ? 0 : current + 1;
        else if (key.name === "home") next = 0;
        else if (key.name === "end") next = items.length - 1;
        else return false;
        list.api.setHighlightedIndex(next);
        const item = items[next];
        if (item && item.view !== undefined) {
          list.api.activate(item);
        } else {
          list.frame.redraw();
        }
        return true;
      },
      mouse: (key, list) => {
        const mouse = key.mouse;
        if (!mouse || mouse.action !== "press" || mouse.button !== "left" || mouse.y !== list.rect.y) {
          return false;
        }
        let column = list.rect.x;
        const right = list.rect.x + list.rect.columns;
        const gap = 1;
        for (const [index, item] of list.api.items().entries()) {
          const prefixGap = index > 0 ? gap : 0;
          const buttonWidth = item.fullWidth === true ? right - column : widthOf(item.buttonText);
          const buttonX = column + prefixGap;
          if (buttonX + buttonWidth > right) break;
          if (mouse.x >= buttonX && mouse.x < buttonX + buttonWidth) {
            list.api.setHighlightedIndex(index);
            list.api.activate(item);
            return true;
          }
          column = buttonX + buttonWidth;
        }
        return false;
      },
      draw: (list) => {
        const { x, y, columns } = list.rect;
        const right = x + columns;
        const gap = 1;
        let column = x;
        const items = list.api.items();
        const highlighted = list.api.highlightedIndex();
        for (const [index, item] of items.entries()) {
          const prefixGap = index > 0 ? gap : 0;
          const buttonWidth = widthOf(item.buttonText);
          const buttonX = column + prefixGap;
          if (buttonX + buttonWidth > right) break;
          if (item.fullWidth === true && list.focused) {
            paint(list.frame, { x: buttonX, y, columns: right - buttonX, rows: 1 }, list.props.styles.surfaces.pill.base);
          }
          const style = item.active
            ? list.props.styles.sidebarSelected
            : list.focused && highlighted === index
              ? list.props.styles.sidebarActive
              : list.props.styles.accent;
          column = text(list.frame, buttonX, y, item.buttonText, style, list.rect);
        }
      },
    });
    return { Root, List };
  },
});

function sidebarCardContext(
  entry: Extract<SidebarEntry, { kind: "thread" }>,
  props: Pick<SidebarListProps, "environments"> & Partial<Pick<SidebarListProps, "quickActions">>,
): SidebarThreadCardContext {
  const environments = props.environments ?? [];
  const environment = environments.find((candidate) => candidate.environmentId === entry.thread.environmentId);
  const multipleEnvironments = new Set(environments.map((candidate) => candidate.environmentId)).size > 1;
  const machine = environment?.serverConfig === undefined || environment.serverConfig === null
    ? null
    : resolveEnvironmentMachineKind(environment.serverConfig);
  const nonLocal = machine === "server" || machine === "cloud" || machine === "linux";
  const environmentLabel = entry.legacyStatusPresentation === true && !multipleEnvironments && !nonLocal
    ? null
    : environment?.label ?? entry.thread.environmentId;
  return {
    projectTitle: entry.projectPill ?? entry.project.title,
    environmentLabel,
    omitProjectName: entry.omitProjectName === true,
    project: entry.project,
    legacyStatusPresentation: entry.legacyStatusPresentation === true,
    ...(entry.snoozeWakeHint === undefined ? {} : { timeLabel: `${uiIcons().snooze} ${entry.snoozeWakeHint}` }),
    ...(props.quickActions === undefined ? {} : { quickActions: props.quickActions }),
  };
}

interface SidebarHeightMetrics {
  readonly signature: string;
  readonly heights: readonly number[];
  readonly gapBefore: readonly number[];
  readonly starts: readonly number[];
  readonly total: number;
  readonly bottomShelfIndex: number;
}

interface SidebarHeightCacheState {
  readonly heightCache: Map<string, number>;
  heightModel: SidebarHeightMetrics | null;
}

function sidebarLayoutFingerprint(layout: SidebarRowLayout): string {
  const line = (tokens: readonly SidebarRowLayout["top"][number][]) =>
    tokens.map((token) => `${token.key}:${token.id}:${token.form ?? ""}`).join(",");
  return [line(layout.top), line(layout.middle), line(layout.bottom), line(layout.hidden), layout.keepLines.join(",")].join("|");
}

function entryHeightKey(
  entry: SidebarEntry,
  props: Pick<SidebarListProps, "environments" | "rowLayout">,
  columns: number,
  graphics: boolean,
  layoutFingerprint: string,
): string {
  if (entry.kind !== "thread") return `${entry.value}:fixed`;
  const thread = entry.thread;
  const context = sidebarCardContext(entry, props);
  const projectIcon = entry.project.projectIcon
    ? `${entry.project.projectIcon.kind ?? ""}:${entry.project.projectIcon.value ?? ""}:${entry.project.projectIcon.color ?? ""}`
    : "";
  return [
    entry.value, entry.rowVariant, layoutFingerprint, columns, graphics ? "g" : "t",
    thread.title, resolveSidebarThreadStatus(thread), thread.updatedAt,
    thread.completedAt ?? "", thread.latestUserMessageAt ?? "", thread.workingStartedAt ?? "",
    thread.branch ?? "", thread.provider ?? "", thread.providerStack?.join(",") ?? "", thread.modelLabel ?? "",
    thread.pullRequestNumber ?? "", thread.pullRequestState ?? "",
    thread.runningTerminalCount ?? 0, thread.runningSubagentCount ?? 0, thread.linkedIssueCount ?? 0,
    thread.pinned === true ? "p" : "", thread.archived === true ? "a" : "",
    thread.unseenCompletion === true ? "u" : "", thread.woke === true ? "w" : "",
    entry.project.title, projectIcon, entry.projectPill ?? "", entry.snoozeWakeHint ?? "",
    context.environmentLabel ?? "",
    entry.omitProjectName === true ? "omit" : "",
    entry.legacyStatusPresentation === true ? "legacy" : "",
  ].join("\u0000");
}

function sidebarEntryRows(
  entry: SidebarEntry,
  props: Pick<SidebarListProps, "environments" | "rowLayout">,
  columns: number,
  graphics: boolean,
): number {
  if (entry.kind !== "thread") return 1;
  return sidebarThreadVariantRows(
    entry.thread,
    entry.rowVariant,
    props.rowLayout,
    columns,
    sidebarCardContext(entry, props),
    graphics,
  );
}

function sidebarMetricsFor(
  state: SidebarHeightCacheState,
  entries: readonly SidebarEntry[],
  props: Pick<SidebarListProps, "environments" | "rowLayout">,
  columns: number,
  graphics: boolean,
): SidebarHeightMetrics {
  const layoutFingerprint = sidebarLayoutFingerprint(props.rowLayout);
  const keys = entries.map((entry) => entryHeightKey(entry, props, columns, graphics, layoutFingerprint));
  const signature = keys.join("");
  if (state.heightModel?.signature === signature) return state.heightModel;
  if (state.heightCache.size > 5000) state.heightCache.clear();
  const heights = entries.map((entry, index) => {
    const key = keys[index] ?? entry.value;
    const cached = state.heightCache.get(key);
    if (cached !== undefined) return cached;
    const height = Math.max(1, sidebarEntryRows(entry, props, columns, graphics));
    state.heightCache.set(key, height);
    return height;
  });
  const gapBefore: number[] = [];
  const starts: number[] = [];
  let position = 0;
  let previousCard = false;
  entries.forEach((entry, index) => {
    const isCard = entry.kind === "thread" && entry.rowVariant === "card" && entry.legacyStatusPresentation !== true;
    const gap = index > 0 && isCard && previousCard ? 1 : 0;
    gapBefore.push(gap);
    position += gap;
    starts.push(position);
    position += Math.max(1, heights[index] ?? 1);
    previousCard = isCard;
  });
  const metrics = {
    signature,
    heights,
    gapBefore,
    starts,
    total: position,
    bottomShelfIndex: bottomShelfIndex(entries),
  };
  state.heightModel = metrics;
  return metrics;
}

function bottomShelfIndex(entries: readonly SidebarEntry[]): number {
  return entries.findIndex((entry) =>
    entry.kind === "section" &&
    (entry.section === "working" || entry.section === "snoozed" || entry.section === "settled"),
  );
}

function sidebarPositionFor(
  metrics: SidebarHeightMetrics,
  _entries: readonly SidebarEntry[],
  index: number,
  viewportRows: number,
): number {
  const base = metrics.starts[index] ?? 0;
  if (metrics.total >= viewportRows) return base;
  const shelf = metrics.bottomShelfIndex;
  if (shelf < 0 || index < shelf) return base;
  return base + Math.max(0, viewportRows - metrics.total);
}

function logicalSidebarItemRect(
  metrics: SidebarHeightMetrics,
  entries: readonly SidebarEntry[],
  viewport: Rect,
  offset: number,
  index: number,
): Rect {
  return {
    x: viewport.x,
    y: viewport.y + sidebarPositionFor(metrics, entries, index, viewport.rows) - offset,
    columns: viewport.columns,
    rows: Math.max(1, metrics.heights[index] ?? 1),
  };
}

function intersectRect(first: Rect, second: Rect): Rect | null {
  const x = Math.max(first.x, second.x);
  const y = Math.max(first.y, second.y);
  const right = Math.min(first.x + first.columns, second.x + second.columns);
  const bottom = Math.min(first.y + first.rows, second.y + second.rows);
  if (right <= x || bottom <= y) return null;
  return { x, y, columns: right - x, rows: bottom - y };
}

function maxVariableOffset(metrics: SidebarHeightMetrics, rows: number): number {
  return Math.max(0, metrics.total - Math.max(0, rows));
}

function scrollVariableIntoView(
  offset: number,
  index: number,
  rows: number,
  metrics: SidebarHeightMetrics,
): number {
  if (metrics.heights.length === 0) return 0;
  const clampedIndex = Math.max(0, Math.min(index, metrics.heights.length - 1));
  const maximum = maxVariableOffset(metrics, rows);
  const next = Math.max(0, Math.min(offset, maximum));
  const start = metrics.starts[clampedIndex] ?? 0;
  const end = start + Math.max(1, metrics.heights[clampedIndex] ?? 1);
  if (start < next) return Math.min(start, maximum);
  if (end > next + rows) return Math.min(Math.max(0, end - rows), maximum);
  return next;
}

function scrollVariableWheel(
  state: { offset: number; follow?: boolean; userScrolled?: boolean } & SidebarHeightCacheState,
  entries: readonly SidebarEntry[],
  props: Pick<SidebarListProps, "environments" | "rowLayout">,
  columns: number,
  rows: number,
  direction: "up" | "down",
  graphics: boolean,
): void {
  if ("follow" in state) state.follow = false;
  if ("userScrolled" in state) state.userScrolled = true;
  const metrics = sidebarMetricsFor(state, entries, props, columns, graphics);
  const maximum = maxVariableOffset(metrics, rows);
  const delta = direction === "down" ? 3 : -3;
  state.offset = Math.max(0, Math.min(maximum, state.offset + delta));
}

interface SidebarListProps extends RootProps {
  entries: readonly SidebarEntry[];
  query: string;
  activeProjectId: string | null;
  activeThreadId: string | null;
  filterFocusId: string;
  styles: T3Styles;
  rowLayout: SidebarRowLayout;
  environments: readonly TuiEnvironmentSummary[];
  projectThreadsByKey: ReadonlyMap<string, readonly ThreadSummary[]>;
  viewport: Rect;
  collapseOnProjectClick: boolean;
  disableHover?: boolean;
  /** Hover buttons on thread rows the host can run (`[◷]` snooze, `[✓]` settle, `[↶]` un-settle, `[◷✕]` wake). */
  quickActions: SidebarQuickActionAvailability;
  onSelectProject(projectId: string): void;
  onSelectThread(threadId: string, projectId: string): void;
  onCreateThread(projectId: string): void;
  onToggleProject(projectId: string): void;
  onToggleSection(section: SidebarSectionKind): void;
  onShowMoreSettled(): void;
  onToggleFolderShowAll(folderKey: string): void;
  onEmptyAction(action: SidebarEmptyAction): void;
  onToggleSidebarMode(): void;
  onPinThread(thread: ThreadSummary): void;
  onSettleThread(thread: ThreadSummary): void;
  onArchiveThread(thread: ThreadSummary): void;
  onSnoozeThread(thread: ThreadSummary): void;
  onWakeThread(thread: ThreadSummary): void;
  onDismissWoke(thread: ThreadSummary): void;
  onOpenThreadMenu(threadId: string, anchor: Rect, frame: Frame): void;
  onOpenProjectMenu(projectId: string, anchor: Rect, frame: Frame): void;
}

interface ReorderTransition {
  readonly fromY: number;
  readonly toY: number;
  readonly startMs: number;
  readonly durationMs: number;
}

interface SidebarListState {
  highlighted: string;
  offset: number;
  follow: boolean;
  userScrolled: boolean;
  showMoreAnchor: {
    readonly afterValue: string | null;
    readonly offset: number;
  } | null;
  readonly heightCache: Map<string, number>;
  heightModel: SidebarHeightMetrics | null;
  cachedEntries: readonly SidebarEntry[] | null;
  entryIndexByValue: Map<string, number>;
  frameMetrics: SidebarHeightMetrics | null;
  previousThreadY: Map<string, number>;
  lastThreadOrderKey: string;
  /** Where each thread's status label was last drawn: `Woke` is a button. */
  readonly statusRects: Map<string, Rect>;
  readonly reorderTransitions: Map<string, ReorderTransition>;
  readonly activeVisualRows: Map<string, { readonly y: number; readonly pulse: boolean }>;
  animTimer: ReturnType<typeof setTimeout> | null;
}

function entryIndexMap(state: SidebarListState, entries: readonly SidebarEntry[]): Map<string, number> {
  if (state.cachedEntries !== entries) {
    state.cachedEntries = entries;
    const next = new Map<string, number>();
    entries.forEach((entry, index) => next.set(entry.value, index));
    state.entryIndexByValue = next;
  }
  return state.entryIndexByValue;
}

const SidebarList = definePrimitive({
  name: "t3-sidebar-list",
  state: (_context: PrimitiveContext<SidebarListProps>): SidebarListState => ({
    highlighted: "",
    offset: 0,
    follow: true,
    userScrolled: false,
    showMoreAnchor: null,
    heightCache: new Map<string, number>(),
    heightModel: null,
    cachedEntries: null,
    entryIndexByValue: new Map<string, number>(),
    frameMetrics: null,
    previousThreadY: new Map<string, number>(),
    lastThreadOrderKey: "",
    statusRects: new Map<string, Rect>(),
    reorderTransitions: new Map<string, ReorderTransition>(),
    activeVisualRows: new Map<string, { readonly y: number; readonly pulse: boolean }>(),
    animTimer: null,
  }),
  api: (context, state) => {
    const navigation = createListNavigation({ loop: true });
    const typeahead = createTypeahead();

    function entries() {
      return context.props().entries;
    }
    function values() {
      return entries().map((entry) => entry.value);
    }
    function entryOf(value: string) {
      return entries().find((entry) => entry.value === value);
    }
    function current() {
      const all = values();
      if (all.includes(state.highlighted)) return state.highlighted;
      const active = entries().find(
        (entry) => entry.kind === "thread" && entry.thread.id === context.props().activeThreadId,
      );
      return active?.value ?? all[0] ?? "";
    }
    function activate(value: string, key?: Key | null, anchor?: Rect, frame?: Frame) {
      const entry = entryOf(value);
      const props = context.props();
      if (!entry) return;
      if (entry.kind === "section") {
        props.onToggleSection(entry.section);
      } else if (entry.kind === "empty") {
        if (entry.action !== undefined) props.onEmptyAction(entry.action);
      } else if (entry.kind === "show-more" && entry.folderKey !== undefined) {
        props.onToggleFolderShowAll(entry.folderKey);
      } else if (entry.kind === "show-more") {
        const all = entries();
        const showMoreIndex = all.findIndex((candidate) => candidate.value === value);
        let afterValue: string | null = null;
        for (let at = showMoreIndex - 1; at >= 0; at -= 1) {
          if (all[at]?.kind === "thread") {
            afterValue = all[at]?.value ?? null;
            break;
          }
        }
        state.showMoreAnchor = { afterValue, offset: state.offset };
        props.onShowMoreSettled();
        state.follow = false;
      } else if (entry.kind === "project") {
        const boringFolder = entry.collapseKey !== undefined;
        const plusStart = anchor === undefined
          ? null
          : anchor.x + anchor.columns - (boringFolder ? 5 : 3);
        const mouseCreate =
          key?.mouse?.action === "press" &&
          key.mouse.button === "left" &&
          anchor !== undefined &&
          anchor.columns >= 12 &&
          plusStart !== null &&
          key.mouse.x >= plusStart &&
          key.mouse.x < plusStart + 3;
        if (mouseCreate) {
          props.onSelectProject(entry.project.id);
          props.onCreateThread(entry.project.id);
          return;
        }
        props.onSelectProject(entry.project.id);
        const iconWidth = anchor !== undefined && anchor.columns >= 8 && frame !== undefined
          ? measureProjectIconWidth(frame.graphics, entry.project.title, entry.project)
          : 0;
        const chevronX = anchor === undefined
          ? null
          : boringFolder
            ? anchor.x + anchor.columns - 1
            : anchor.x + 1 + (iconWidth > 0 ? iconWidth + 1 : 0);
        const mouseToggle =
          key?.mouse?.action === "press" &&
          key.mouse.button === "left" &&
          (props.collapseOnProjectClick || (chevronX !== null && key.mouse.x === chevronX));
        if (mouseToggle) props.onToggleProject(entry.collapseKey ?? entry.project.id);
      } else {
        props.onSelectProject(entry.project.id);
        props.onSelectThread(entry.thread.id, entry.project.id);
      }
    }
    function toggleProject(value: string) {
      const entry = entryOf(value);
      if (entry?.kind === "project") context.props().onToggleProject(entry.collapseKey ?? entry.project.id);
    }
    function createThread() {
      const props = context.props();
      const currentEntry = entryOf(current());
      const currentProjectId =
        currentEntry?.kind === "project" || currentEntry?.kind === "thread"
          ? currentEntry.project.id
          : undefined;
      const projectId =
        currentProjectId ??
        props.activeProjectId ??
        entries().find((entry) => entry.kind === "project" || entry.kind === "thread")?.project.id;
      if (projectId) props.onCreateThread(projectId);
    }
    function openThreadMenu(entry: Extract<SidebarEntry, { kind: "thread" }>, anchor: Rect, frame: Frame) {
      context.props().onOpenThreadMenu(entry.thread.id, anchor, frame);
    }
    function currentAnchor(content: { frame: Frame; rect: Rect; state: SidebarListState }, value: string): Rect {
      const index = Math.max(0, entries().findIndex((entry) => entry.value === value));
      const metrics = sidebarMetricsFor(content.state, entries(), context.props(), content.rect.columns, content.frame.graphics);
      return logicalSidebarItemRect(metrics, entries(), content.rect, content.state.offset, index);
    }
    function runDirectThreadAction(key: Key, entry: Extract<SidebarEntry, { kind: "thread" }>): boolean {
      const props = context.props();
      if (key.text === "p") {
        props.onPinThread(entry.thread);
        return true;
      }
      if (key.text === "e") {
        props.onSettleThread(entry.thread);
        return true;
      }
      if (key.text === "x") {
        props.onArchiveThread(entry.thread);
        return true;
      }
      return false;
    }
    return {
      entries,
      values,
      current,
      activate,
      navigate(key: Key, part: { frame: Frame; rect: Rect; state: SidebarListState }) {
        const props = context.props();
        if (
          key.name === "char" &&
          key.text === "/" &&
          !key.ctrl &&
          !key.alt &&
          key.alone
        ) {
          part.frame.focused = props.filterFocusId;
          return true;
        }
        if (key.name === "char" && key.text === "n" && !key.ctrl && !key.alt && key.alone) {
          createThread();
          return true;
        }
        const at = current();
        const currentEntry = entryOf(at);
        const plainChar = key.name === "char" && key.alone && !key.ctrl && !key.alt;
        if (plainChar && key.text === "g") {
          props.onToggleSidebarMode();
          return true;
        }
        if (plainChar && currentEntry?.kind === "thread") {
          if (runDirectThreadAction(key, currentEntry)) return true;
          if (key.text === "m" || key.text === ".") {
            openThreadMenu(currentEntry, currentAnchor(part, at), part.frame);
            return true;
          }
        }
        const moved = navigation.move(values(), at, key);
        if (moved !== null) {
          state.highlighted = moved;
          state.follow = true;
          return true;
        }
        const found = typeahead.find(values(), (value) => entryOf(value)?.label ?? value, at, key);
        if (found !== null) {
          state.highlighted = found;
          state.follow = true;
          return true;
        }
        const enter = key.name === "enter";
        const space =
          (key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt;
        if ((enter || space) && key.alone && at) {
          if (space && entryOf(at)?.kind === "project") toggleProject(at);
          else activate(at, key);
          return true;
        }
        return false;
      },
    };
  },
  slots: (slot, Root) => {
    const logicalRectFor = (part: {
      readonly frame: Frame;
      readonly props: SidebarListProps;
      readonly state: SidebarListState;
    }, value: string, metricsOverride?: SidebarHeightMetrics | null): Rect => {
      const entries = part.props.entries;
      const index = entryIndexMap(part.state, entries).get(value) ?? 0;
      const metrics = metricsOverride ?? sidebarMetricsFor(
        part.state,
        entries,
        part.props,
        part.props.viewport.columns,
        part.frame.graphics,
      );
      return logicalSidebarItemRect(metrics, entries, part.props.viewport, part.state.offset, index);
    };
    const Item = slot("item", {
      press: (item, key) => {
        item.state.highlighted = item.value;
        item.state.follow = true;
        item.api.activate(item.value, key, logicalRectFor(item, item.value), item.frame);
      },
      mouse: (key, item) => {
        const mouse = key.mouse;
        if (!mouse) return false;
        if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
          scrollVariableWheel(
            item.state,
            item.props.entries,
            item.props,
            item.props.viewport.columns,
            item.props.viewport.rows,
            mouse.action === "scroll-down" ? "down" : "up",
            item.frame.graphics,
          );
          return true;
        }
        if (mouse.action !== "press") return false;
        const entryIndex = entryIndexMap(item.state, item.props.entries).get(item.value);
        const entry = entryIndex === undefined ? undefined : item.props.entries[entryIndex];
        if (!entry) return false;
        const logical = logicalRectFor(item, item.value);
        const topVisible =
          logical.y >= item.props.viewport.y &&
          logical.y < item.props.viewport.y + item.props.viewport.rows;
        const active = entry.kind === "thread" && entry.thread.id === item.props.activeThreadId;
        const selected = item.api.current() === item.value && item.focusWithin;
        const hovered =
          item.props.disableHover !== true &&
          item.frame.traps.length === 0 &&
          item.frame.mouse &&
          item.frame.pointer.x >= logical.x &&
          item.frame.pointer.x < logical.x + logical.columns &&
          item.frame.pointer.y >= logical.y &&
          item.frame.pointer.y < logical.y + logical.rows &&
          item.frame.pointer.y >= item.props.viewport.y &&
          item.frame.pointer.y < item.props.viewport.y + item.props.viewport.rows;
        if (entry.kind === "thread" && mouse.button === "left" && mouse.y === logical.y && topVisible) {
          if (hovered || selected) {
            const quick = sidebarThreadQuickActionRects(logical, entry.thread, item.props.quickActions).find(
              (candidate) => mouse.x >= candidate.rect.x && mouse.x < candidate.rect.x + candidate.rect.columns,
            );
            if (quick !== undefined) {
              item.state.highlighted = item.value;
              if (quick.id === "snooze") item.props.onSnoozeThread(entry.thread);
              else if (quick.id === "wake") item.props.onWakeThread(entry.thread);
              else item.props.onSettleThread(entry.thread);
              return true;
            }
          }
          const status = entry.thread.woke === true ? item.state.statusRects.get(entry.thread.id) : undefined;
          if (
            status !== undefined &&
            mouse.y === status.y &&
            mouse.x >= status.x &&
            mouse.x < status.x + status.columns
          ) {
            item.props.onDismissWoke(entry.thread);
            return true;
          }
          if (
            (active || selected || hovered) &&
            mouse.x >= logical.x + logical.columns - 3 &&
            mouse.x < logical.x + logical.columns
          ) {
            item.state.highlighted = item.value;
            item.props.onOpenThreadMenu(entry.thread.id, logical, item.frame);
            return true;
          }
        }
        if (mouse.button === "right" && entry.kind === "thread") {
          item.state.highlighted = item.value;
          item.props.onOpenThreadMenu(entry.thread.id, logical, item.frame);
          return true;
        }
        if (mouse.button === "right" && entry.kind === "project") {
          item.state.highlighted = item.value;
          item.props.onOpenProjectMenu(entry.project.id, logical, item.frame);
          return true;
        }
        return false;
      },
      draw: (item) => {
        const entryIndex = entryIndexMap(item.state, item.props.entries).get(item.value);
        const entry = entryIndex === undefined ? undefined : item.props.entries[entryIndex];
        if (!entry) return;
        const logical = logicalRectFor(item, item.value, item.state.frameMetrics);
        const visual = entry.kind === "thread" ? item.state.activeVisualRows.get(entry.thread.id) : undefined;
        const drawRect = visual === undefined ? logical : { ...logical, y: visual.y };
        const { x, y, columns } = drawRect;
        if (y >= item.props.viewport.y + item.props.viewport.rows || y + drawRect.rows <= item.props.viewport.y) return;
        const icons = uiIcons();
        const styles = item.props.styles;
        const highlighted = item.api.current() === item.value;
        const active =
          (entry.kind === "project" && entry.project.id === item.props.activeProjectId) ||
          (entry.kind === "thread" && entry.thread.id === item.props.activeThreadId);
        const hovered =
          item.props.disableHover !== true &&
          item.frame.traps.length === 0 &&
          item.frame.mouse &&
          item.frame.pointer.x >= x &&
          item.frame.pointer.x < x + columns &&
          item.frame.pointer.y >= y &&
          item.frame.pointer.y < y + drawRect.rows &&
          item.frame.pointer.y >= item.props.viewport.y &&
          item.frame.pointer.y < item.props.viewport.y + item.props.viewport.rows;
        const pulsed = visual?.pulse === true;
        const surface = highlighted && item.focusWithin
          ? styles.surfaces.popoverSelected
          : active || hovered || pulsed
            ? styles.surfaces.pill
            : null;
        const surfaceBase = surface?.base ?? styles.pane;
        const surfaceText = surface?.text ?? styles.sidebarProject;
        const surfaceMuted = surface?.muted ?? styles.muted;
        const surfaceAccent = surface?.accent ?? styles.accent;
        const surfaceMatch = surface?.match ?? styles.sidebarMatch;
        const clip = item.props.viewport;

        if (entry.kind === "project") {
          paint(item.frame, { x, y, columns, rows: 1 }, surfaceBase);
          const collapsed = entry.collapsed === true;
          const boringFolder = entry.collapseKey !== undefined;
          const count = collapsed && entry.threadCount > 0 ? `${entry.threadCount}` : "";
          const countWidth = count ? widthOf(count) + 1 : 0;
          const createWidth = columns >= 12 ? 4 : 0;
          const chevron = collapsed ? icons.folder : icons.folderOpen;
          const tailWidth = countWidth + createWidth + (boringFolder ? 2 : 0);
          const project = entry.project;
          const iconOptions = {
            polarity: styles.polarity,
            preferPixelImage: item.frame.graphics === true,
            ...(project.workspaceRoot === undefined ? {} : { workspaceRoot: project.workspaceRoot }),
            ...(project.faviconPath === undefined ? {} : { faviconPath: project.faviconPath }),
            ...(project.projectIcon === undefined ? {} : { projectIcon: project.projectIcon }),
            ...(project.iconUrl === undefined ? {} : { iconUrl: project.iconUrl }),
            ...(surface === null ? {} : { surfaceBg: surface.bg }),
          };
          const measuredIconWidth = columns >= 8
            ? measureProjectIconWidth(item.frame.graphics, project.title, project)
            : 0;
          const drawnIconWidth = columns >= 8
            ? drawProjectIcon(item.frame, { x: x + 1, y, columns: Math.max(1, measuredIconWidth), rows: 1 }, project.title, iconOptions)
            : 0;
          const iconWidth = Math.max(measuredIconWidth, drawnIconWidth);
          const textX = x + 1 + (iconWidth > 0 ? iconWidth + 1 : 0);
          const titlePrefix = boringFolder ? "" : `${chevron} `;
          const style = surface?.bold ?? (active ? styles.sidebarActive : styles.sidebarProject);
          drawMatches(
            item.frame,
            textX,
            y,
            truncate(`${titlePrefix}${project.title}`, Math.max(0, columns - (textX - x) - 1 - tailWidth)),
            item.props.query,
            style,
            clip,
            surfaceMatch,
          );
          let tailX = x + columns - 1;
          if (boringFolder) {
            text(item.frame, tailX, y, chevron, surfaceMuted, clip);
            tailX -= 1;
          }
          if (createWidth > 0) {
            // The slot stays reserved so the title never reflows; the button itself shows on hover/selection.
            const showCreate = active || hovered || pulsed || (highlighted && item.focusWithin);
            if (boringFolder) {
              tailX -= 3;
              if (showCreate) text(item.frame, tailX, y, "[+]", surfaceAccent, clip);
              tailX -= 2;
            } else {
              if (showCreate) text(item.frame, x + columns - 3, y, "[+]", surfaceAccent, clip);
              tailX -= 4;
            }
          }
          if (count) {
            text(item.frame, tailX - countWidth + 1, y, ` ${count}`, surfaceMuted, clip);
          }
          if (collapsed && entry.threadCount > 0) {
            const threads = item.props.projectThreadsByKey.get(entry.value) ?? [];
            const statuses = new Set(threads.map(resolveSidebarThreadStatus));
            const dot = statuses.has("input") || statuses.has("approval") || statuses.has("request") || statuses.has("limited")
              ? (surface?.accent ?? styles.status.waiting_input)
              : statuses.has("failed")
                ? (surface?.danger ?? styles.status.error)
                : threads.some((thread) => thread.unseenCompletion === true)
                  ? (surface?.success ?? styles.status.settled)
                  : statuses.has("working") || statuses.has("preparing")
                    ? (surface?.accent ?? styles.status.working)
                    : null;
            if (dot !== null) {
              const titleWidth = widthOf(titlePrefix) + widthOf(project.title);
              const dotX = Math.min(x + columns - tailWidth - 1, textX + titleWidth + 1);
              if (dotX > textX) {
                text(item.frame, dotX, y, "●", dot, clip);
              }
            }
          }
          return;
        }

        if (entry.kind === "section") {
          paint(item.frame, { x, y, columns, rows: 1 }, surfaceBase);
          const style = surface?.bold ?? styles.sidebarProject;
          const chevron = entry.expanded ? icons.folderOpen : icons.folder;
          const shown = truncate(`${chevron} ${entry.label}`, Math.max(0, columns - 2));
          drawMatches(item.frame, x + 1, y, shown, item.props.query, style, clip, surfaceMatch);
          // The count trails the label as muted text, as the web's `CollapsibleSectionHeader` accessory.
          const countX = x + 1 + widthOf(shown) + 2;
          if (countX < x + columns - 1) {
            text(item.frame, countX, y, truncate(String(entry.count), x + columns - 1 - countX), surfaceMuted, clip);
          }
          return;
        }
        if (entry.kind === "show-more") {
          paint(item.frame, { x, y, columns, rows: 1 }, surfaceBase);
          const style = surface?.text ?? (
            entry.status === "failed"
              ? styles.status.error
              : entry.status === "loading"
                ? styles.muted
                : styles.accent
          );
          // A chevron, not a plus: revealing more is not "add".
          const chevron = entry.label === "Show less" ? "▴" : "▾";
          text(
            item.frame,
            x + 2,
            y,
            truncate(`${chevron} ${entry.label}`, Math.max(0, columns - 3)),
            style,
            clip,
          );
          return;
        }
        if (entry.kind === "empty") {
          paint(item.frame, { x, y, columns, rows: 1 }, surfaceBase);
          if (entry.action !== undefined) {
            text(item.frame, x + 2, y, truncate(`[${entry.label}]`, Math.max(0, columns - 3)), surface?.accent ?? styles.accent, clip);
          } else {
            text(item.frame, x + 2, y, truncate(entry.label, Math.max(0, columns - 3)), surface?.muted ?? styles.muted, clip);
          }
          return;
        }

        drawSidebarThreadRow(item.frame, drawRect, {
          thread: entry.thread,
          layout: item.props.rowLayout,
          context: sidebarCardContext(entry, item.props),
          styles,
          query: item.props.query,
          active: active || pulsed,
          highlighted,
          focusWithin: item.focusWithin,
          ...(item.props.disableHover === true ? { disableHover: true } : {}),
          clip,
          variant: entry.rowVariant,
          onStatusRect: (statusRect) => item.state.statusRects.set(entry.thread.id, statusRect),
        });
      },
    });
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key, content),
      mouse: (key, content) => {
        const mouse = key.mouse;
        if (mouse?.action !== "scroll-up" && mouse?.action !== "scroll-down") return false;
        scrollVariableWheel(
          content.state,
          content.props.entries,
          content.props,
          content.rect.columns,
          content.rect.rows,
          mouse.action === "scroll-down" ? "down" : "up",
          content.frame.graphics,
        );
        return true;
      },
      draw: (content) => {
        const entries = content.api.entries();
        if (entries.length === 0) return;
        const current = content.api.current();
        const index = Math.max(0, entries.findIndex((entry) => entry.value === current));
        const metrics = sidebarMetricsFor(
          content.state,
          entries,
          content.props,
          content.rect.columns,
          content.frame.graphics,
        );
        content.state.frameMetrics = metrics;
        const maximumOffset = maxVariableOffset(metrics, content.rect.rows);
        let offset = content.state.offset;
        const showMoreAnchor = content.state.showMoreAnchor;
        if (showMoreAnchor !== null) {
          content.state.showMoreAnchor = null;
          const showMoreIndex = entries.findIndex((entry) => entry.kind === "show-more");
          const previousIndex = showMoreAnchor.afterValue === null
            ? -1
            : entries.findIndex((entry) => entry.value === showMoreAnchor.afterValue);
          const firstNewIndex = previousIndex >= 0 ? previousIndex + 1 : showMoreIndex;
          const desiredOffset = showMoreIndex >= 0
            ? scrollVariableIntoView(showMoreAnchor.offset, showMoreIndex, content.rect.rows, metrics)
            : showMoreAnchor.offset;
          const firstNewStart = firstNewIndex >= 0 ? metrics.starts[firstNewIndex] : undefined;
          offset = firstNewStart === undefined || desiredOffset <= firstNewStart
            ? desiredOffset
            : showMoreAnchor.offset;
        } else if (content.state.follow) {
          offset = scrollVariableIntoView(content.state.offset, index, content.rect.rows, metrics);
        }
        content.state.offset = Math.max(0, Math.min(offset, maximumOffset));
        const now = Date.now();
        const currentThreadY = new Map<string, number>();
        const orderParts: string[] = [];
        for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
          const entry = entries[entryIndex];
          if (entry?.kind !== "thread") continue;
          const start = metrics.starts[entryIndex] ?? 0;
          currentThreadY.set(entry.thread.id, content.rect.y + start - content.state.offset);
          orderParts.push(entry.value);
        }
        const currentThreadOrderKey = orderParts.join("|");
        const orderChanged =
          content.state.lastThreadOrderKey !== "" &&
          content.state.lastThreadOrderKey !== currentThreadOrderKey;
        const sameThreadSet =
          content.state.previousThreadY.size === currentThreadY.size &&
          [...currentThreadY.keys()].every((threadId) => content.state.previousThreadY.has(threadId));
        if (
          content.state.previousThreadY.size > 0 &&
          orderChanged &&
          sameThreadSet &&
          !content.state.userScrolled &&
          process.env.REDUCE_MOTION !== "1"
        ) {
          for (const [threadId, newY] of currentThreadY.entries()) {
            const oldY = content.state.previousThreadY.get(threadId);
            if (oldY === undefined || Math.abs(newY - oldY) < 1) continue;
            if (content.state.reorderTransitions.size >= 32 && !content.state.reorderTransitions.has(threadId)) continue;
            content.state.reorderTransitions.set(threadId, {
              fromY: oldY,
              toY: newY,
              startMs: now,
              durationMs: 240,
            });
          }
        }
        for (const [threadId, transition] of content.state.reorderTransitions.entries()) {
          if (now - transition.startMs >= transition.durationMs) {
            content.state.reorderTransitions.delete(threadId);
          }
        }
        content.state.previousThreadY = currentThreadY;
        content.state.lastThreadOrderKey = currentThreadOrderKey;
        content.state.userScrolled = false;

        content.state.activeVisualRows.clear();
        for (const [threadId, transition] of content.state.reorderTransitions.entries()) {
          const elapsed = Math.max(0, now - transition.startMs);
          const progress = Math.min(1, elapsed / transition.durationMs);
          const eased = 1 - Math.pow(1 - progress, 3);
          const visualY = Math.round(transition.fromY + (transition.toY - transition.fromY) * eased);
          content.state.activeVisualRows.set(threadId, { y: visualY, pulse: elapsed < 160 });
        }

        const bottom = content.rect.y + content.rect.rows;
        const renderedValues = new Set<string>();
        for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
          const entry = entries[entryIndex];
          if (!entry) continue;
          const logical = logicalSidebarItemRect(metrics, entries, content.rect, content.state.offset, entryIndex);
          const visual = entry.kind === "thread" ? content.state.activeVisualRows.get(entry.thread.id) : undefined;
          const targetRect = visual === undefined ? logical : { ...logical, y: visual.y };
          if (targetRect.y + targetRect.rows <= content.rect.y || targetRect.y >= bottom) {
            if (visual === undefined && logical.y >= bottom && content.state.activeVisualRows.size === 0) break;
            continue;
          }
          const hit = intersectRect(targetRect, content.rect);
          if (hit === null) continue;
          renderedValues.add(entry.value);
          Item(
            content,
            hit,
            null,
            { value: entry.value, label: entry.label },
          );
        }

        if (content.state.reorderTransitions.size > 0) {
          if (content.state.animTimer === null) {
            const timer = setTimeout(() => {
              content.state.animTimer = null;
              content.frame.redraw();
            }, 32);
            timer.unref?.();
            content.state.animTimer = timer;
          }
        } else if (content.state.animTimer !== null) {
          clearTimeout(content.state.animTimer);
          content.state.animTimer = null;
        }
      },
    });
    return { Root, Content, Item };
  },
});

interface SidebarMouseAreaProps extends RootProps {
  readonly onMouse: (key: Key, rect: Rect, frame: Frame) => boolean;
}

const SidebarMouseArea = definePrimitive({
  name: "t3-sidebar-mouse-area",
  state: (_context: PrimitiveContext<SidebarMouseAreaProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      mouse: (key, area) => area.props.onMouse(key, area.rect, area.frame),
      draw: () => {},
    });
    return { Root, Area };
  },
});

interface ProjectScopeItem {
  readonly key: string;
  readonly id: string;
  readonly environmentId: string;
  readonly title: string;
  readonly projectIcon?: ProjectSummary["projectIcon"] | null;
}

interface ProjectScopePopoverProps extends RootProps {
  readonly projects: readonly ProjectScopeItem[];
  readonly activeScope: ReadonlySet<string> | null;
  readonly mode: "inbox" | "projects" | null;
  readonly styles: T3Styles;
  onClearScope(): void;
  onSetSingleScope(projectKey: string): void;
  onToggleScope(projectKey: string): void;
  onSetMode(mode: "inbox" | "projects"): void;
  /** Upstream's pinned `Add project` row: always first, never filtered out by the search. */
  onAddProject?(): void;
  /** Right-click on a project row: the project context menu, anchored at the row. */
  onProjectMenu?(project: ProjectScopeItem, anchor: Rect, frame: Frame): void;
}

interface ProjectScopePopoverState {
  open: boolean;
  /** Keyboard focus sits on the pinned add-project row instead of the filtered list. */
  addHighlighted: boolean;
  hasAddProject: boolean;
  anchor: Rect | null;
  highlightedIndex: number;
  lastTotalItems: number;
  lastVisibleRows: number;
  scrollOffset: number;
  followHighlight: boolean;
  lastQuery: string;
  previousFocus: string | null;
  clearSearch: (() => void) | null;
  executeHighlighted: (() => void) | null;
}

interface ProjectScopePopoverApi {
  open(anchor: Rect, frame?: Frame): void;
  close(frame?: Frame): void;
  isOpen(): boolean;
  anchor(): Rect | null;
  highlightedIndex(): number;
  setHighlightedIndex(index: number): void;
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function projectScopePopoverRect(
  boundary: Rect,
  anchor: Rect | null,
  projectCount: number,
  hasModeToggle: boolean,
  hasAddProject = false,
): Rect {
  const columns = Math.max(24, Math.min(36, boundary.columns - 2));
  const extraFooterRows = hasModeToggle ? 2 : 0;
  const contentRows = 2 + 1 + Math.max(1, projectCount) + extraFooterRows + (hasAddProject ? 1 : 0);
  const maxRows = Math.max(6, Math.min(boundary.rows - 2, boundary.rows >= 10 ? boundary.rows - 4 : boundary.rows - 2));
  const rows = Math.min(Math.max(6, contentRows + 2), maxRows);
  const preferredX = anchor === null ? boundary.x + 1 : Math.max(boundary.x, anchor.x - Math.floor(columns / 2));
  const x = Math.max(boundary.x, Math.min(preferredX, boundary.x + boundary.columns - columns));
  const bottom = boundary.y + boundary.rows - (boundary.rows >= 10 ? 1 : 0);
  let y = anchor === null ? boundary.y + 1 : anchor.y + 1;
  if (y + rows > bottom) y = Math.max(boundary.y, Math.min((anchor?.y ?? bottom) - rows, bottom - rows));
  return { x, y, columns, rows };
}

const ProjectScopePopover = definePrimitive({
  name: "t3-sidebar-project-scope",
  state: (_context: PrimitiveContext<ProjectScopePopoverProps>): ProjectScopePopoverState => ({
    open: false,
    addHighlighted: false,
    hasAddProject: false,
    anchor: null,
    highlightedIndex: 0,
    lastTotalItems: 1,
    lastVisibleRows: 1,
    scrollOffset: 0,
    followHighlight: true,
    lastQuery: "",
    previousFocus: null,
    clearSearch: null,
    executeHighlighted: null,
  }),
  api: (context, state): ProjectScopePopoverApi => ({
    open(anchor, frame) {
      state.previousFocus = frame ? frame.focused : null;
      state.open = true;
      state.anchor = { ...anchor };
      state.highlightedIndex = 0;
      state.addHighlighted = false;
      state.scrollOffset = 0;
      state.followHighlight = true;
      state.lastQuery = "";
      if (frame) frame.focused = "t3-sidebar-project-scope-search/field";
      context.redraw();
    },
    close(frame) {
      const previousFocus = state.previousFocus;
      state.open = false;
      state.anchor = null;
      state.highlightedIndex = 0;
      state.scrollOffset = 0;
      state.followHighlight = true;
      state.lastQuery = "";
      state.previousFocus = null;
      state.clearSearch?.();
      if (frame && previousFocus !== null && frame.focused.startsWith("t3-sidebar-project-scope")) {
        frame.focused = previousFocus;
      }
      context.redraw();
      if (frame) frame.redraw();
    },
    isOpen: () => state.open,
    anchor: () => (state.anchor === null ? null : { ...state.anchor }),
    highlightedIndex: () => state.highlightedIndex,
    setHighlightedIndex(index) {
      state.highlightedIndex = Math.max(0, index);
      state.followHighlight = true;
      context.redraw();
    },
  }),
  slots: (slot, Root) => {
    const ContentSlot = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, popover) => {
        if (key.name === "escape" && key.alone) {
          popover.api.close(popover.frame);
          return true;
        }
        const total = Math.max(1, popover.state.lastTotalItems);
        const current = Math.max(0, Math.min(total - 1, popover.api.highlightedIndex()));
        if (key.name === "up" && key.alone) {
          if (popover.state.addHighlighted) {
            popover.state.addHighlighted = false;
            popover.api.setHighlightedIndex(total - 1);
          } else if (current <= 0 && popover.state.hasAddProject) {
            popover.state.addHighlighted = true;
            popover.frame.redraw();
          } else {
            popover.api.setHighlightedIndex(current <= 0 ? total - 1 : current - 1);
          }
          return true;
        }
        if (key.name === "down" && key.alone) {
          if (popover.state.addHighlighted) {
            popover.state.addHighlighted = false;
            popover.api.setHighlightedIndex(0);
          } else {
            popover.api.setHighlightedIndex(current >= total - 1 ? 0 : current + 1);
          }
          return true;
        }
        if (key.name === "enter" && key.alone) {
          popover.state.executeHighlighted?.();
          return true;
        }
        return false;
      },
      mouse: (key, popover) => {
        const mouse = key.mouse;
        if (!mouse) return false;
        if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
          const total = Math.max(1, popover.state.lastTotalItems);
          const visible = Math.max(1, popover.state.lastVisibleRows);
          const maxOffset = Math.max(0, total - visible);
          const delta = mouse.action === "scroll-down" ? 1 : -1;
          popover.state.followHighlight = false;
          popover.state.scrollOffset = Math.max(0, Math.min(maxOffset, popover.state.scrollOffset + delta));
          popover.frame.redraw();
          return true;
        }
        return false;
      },
      draw: () => {},
    });
    const Content = (popover: Parameters<typeof ContentSlot>[0], rect: Rect) => {
      const props = popover.props;
      const styles = props.styles;
      const icons = uiIcons();
      renderOverlayBackdrop(
        popover.frame,
        "t3-sidebar-project-scope-backdrop",
        () => {
          if (!pointInsideRect(popover.frame, rect)) popover.api.close(popover.frame);
        },
        {
          label: "Dismiss projects filter",
          onKey: (key) => {
            if (key.name === "escape" && key.alone) {
              popover.api.close(popover.frame);
              return true;
            }
            return false;
          },
        },
      );
      return ContentSlot(popover, rect, () => {
        paint(popover.frame, rect, styles.popoverSurface);
        const body = drawBox(popover.frame.cells, rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
          title: "Projects",
          titleStyle: styles.surfaces.popover.bold,
        });
        const closeRect: Rect = {
          x: rect.x + Math.max(0, rect.columns - 4),
          y: rect.y,
          columns: Math.min(3, rect.columns),
          rows: 1,
        };
        if (closeRect.columns > 0 && closeRect.rows > 0) {
          text(popover.frame, closeRect.x, closeRect.y, "[×]", styles.surfaces.popover.muted, closeRect);
          SidebarMouseArea.Root(
            popover.frame,
            {
              id: "t3-sidebar-project-scope-close",
              label: "Close projects filter",
              onMouse: (key) => {
                if (key.mouse?.action !== "press" || key.mouse.button !== "left") return false;
                popover.api.close(popover.frame);
                return true;
              },
            },
            (area) => SidebarMouseArea.Area(area, closeRect, null, { value: "close", label: "Close projects filter" }),
          );
        }
        if (body.columns < 4 || body.rows < 2) return;

        Input.Root(
          popover.frame,
          {
            id: "t3-sidebar-project-scope-search",
            label: "Search projects",
            placeholder: "",
            onSubmit: () => popover.state.executeHighlighted?.(),
          },
          (searchInput) => {
            popover.state.hasAddProject = props.onAddProject !== undefined;
            popover.state.clearSearch = () => searchInput.api.clear();
            const rawQuery = searchInput.state.value.get();
            const query = rawQuery.trim().toLowerCase();
            const filteredProjects = query.length === 0
              ? props.projects
              : props.projects.filter((project) => project.title.toLowerCase().includes(query));
            const totalItems = 1 + filteredProjects.length;
            if (query !== popover.state.lastQuery) {
              popover.state.lastQuery = query;
              popover.state.addHighlighted = false;
              popover.state.highlightedIndex = query.length > 0 && filteredProjects.length > 0 ? 1 : 0;
              popover.state.scrollOffset = 0;
              popover.state.followHighlight = true;
            }
            const highlighted = Math.max(0, Math.min(totalItems - 1, popover.api.highlightedIndex()));

            const executeAt = (index: number) => {
              if (popover.state.addHighlighted) {
                props.onAddProject?.();
                popover.api.close(popover.frame);
                return;
              }
              if (index <= 0) {
                props.onClearScope();
                popover.api.close(popover.frame);
                return;
              }
              const project = filteredProjects[index - 1];
              if (!project) return;
              props.onSetSingleScope(project.key);
              popover.api.close(popover.frame);
            };
            popover.state.lastTotalItems = totalItems;
            popover.state.executeHighlighted = () => executeAt(highlighted);

            const searchRowRect: Rect = { x: body.x, y: body.y, columns: body.columns, rows: 1 };
            paint(popover.frame, searchRowRect, styles.surfaces.popover.base);
            text(popover.frame, body.x + 1, body.y, icons.search, styles.surfaces.popover.muted, searchRowRect);
            const searchFieldRect: Rect = {
              x: body.x + 3,
              y: body.y,
              columns: Math.max(1, body.columns - 4),
              rows: 1,
            };
            if (rawQuery.length === 0) {
              text(
                popover.frame,
                searchFieldRect.x,
                searchFieldRect.y,
                truncate("Search projects...", searchFieldRect.columns),
                styles.surfaces.popover.muted,
                searchFieldRect,
              );
            }
            Input.Field(searchInput, searchFieldRect, (field) => {
              const value = field.state.value.get();
              const cursor = Math.max(0, Math.min(value.length, field.state.cursor));
              field.state.cursor = cursor;
              if (value.length > 0) {
                const cursorCol = widthOf(value.slice(0, cursor));
                const maxOffset = Math.max(0, cursorCol - Math.max(1, field.rect.columns) + 1);
                const offset = Math.max(0, Math.min(field.state.offset, cursorCol));
                const nextOffset = cursorCol >= offset + field.rect.columns ? maxOffset : offset;
                field.state.offset = nextOffset;
                const shown = truncate(value.slice(nextOffset), field.rect.columns);
                text(field.frame, field.rect.x, field.rect.y, shown, styles.surfaces.popover.text, field.rect);
                if (field.focused) {
                  field.frame.cursor = { x: field.rect.x + Math.max(0, cursorCol - nextOffset), y: field.rect.y };
                }
              } else if (field.focused) {
                field.frame.cursor = { x: field.rect.x, y: field.rect.y };
              }
            });
            if (body.rows >= 2) {
              text(popover.frame, body.x, body.y + 1, "─".repeat(body.columns), styles.surfaces.popover.border, body);
            }

            const hasModeToggle = props.mode !== null && body.rows >= 5;
            const modeRows = hasModeToggle ? 2 : 0;
            const hasAddRow = props.onAddProject !== undefined && body.rows >= 4;
            if (hasAddRow) {
              const addRect: Rect = { x: body.x, y: body.y + 2, columns: body.columns, rows: 1 };
              const addSurface = popover.state.addHighlighted ? styles.surfaces.popoverSelected : styles.surfaces.popover;
              if (popover.state.addHighlighted) paint(popover.frame, addRect, addSurface.base);
              text(popover.frame, body.x + 1, addRect.y, truncate("Add project", Math.max(1, body.columns - 2)), addSurface.accent, addRect);
              SidebarMouseArea.Root(
                popover.frame,
                {
                  id: "t3-sidebar-project-scope-add-project",
                  label: "Add project",
                  onMouse: (key) => {
                    const mouse = key.mouse;
                    if (!mouse || mouse.action !== "press" || mouse.button !== "left") return false;
                    props.onAddProject?.();
                    popover.api.close(popover.frame);
                    return true;
                  },
                },
                (area) => SidebarMouseArea.Area(area, addRect, null, { value: "add-project", label: "Add project" }),
              );
            }
            const listStartY = body.y + 2 + (hasAddRow ? 1 : 0);
            const listEndY = body.y + body.rows - modeRows;
            const visibleRows = Math.max(0, listEndY - listStartY);
            popover.state.lastVisibleRows = Math.max(1, visibleRows);
            const maxScroll = Math.max(0, totalItems - visibleRows);
            if (popover.state.followHighlight && visibleRows > 0) {
              if (highlighted < popover.state.scrollOffset) {
                popover.state.scrollOffset = highlighted;
              } else if (highlighted >= popover.state.scrollOffset + visibleRows) {
                popover.state.scrollOffset = highlighted - visibleRows + 1;
              }
            }
            popover.state.scrollOffset = Math.max(0, Math.min(maxScroll, popover.state.scrollOffset));

            for (let rowOffset = 0; rowOffset < visibleRows; rowOffset += 1) {
              const itemIndex = popover.state.scrollOffset + rowOffset;
              if (itemIndex >= totalItems) break;
              const rowY = listStartY + rowOffset;
              const rowRect: Rect = { x: body.x, y: rowY, columns: body.columns, rows: 1 };
              const isHighlighted = highlighted === itemIndex;
              const rowSurface = isHighlighted ? styles.surfaces.popoverSelected : styles.surfaces.popover;
              if (isHighlighted) paint(popover.frame, rowRect, rowSurface.base);

              if (itemIndex === 0) {
                const isAll = props.activeScope === null || props.activeScope.size === 0;
                text(
                  popover.frame,
                  body.x + 1,
                  rowY,
                  truncate("All projects", Math.max(1, body.columns - 4)),
                  rowSurface.text,
                  rowRect,
                );
                if (isAll && body.columns >= 4) {
                  text(popover.frame, body.x + body.columns - 2, rowY, icons.check, rowSurface.accent, rowRect);
                }
                SidebarMouseArea.Root(
                  popover.frame,
                  {
                    id: "t3-sidebar-project-scope-all",
                    label: "All projects",
                    onMouse: (key) => {
                      const mouse = key.mouse;
                      if (!mouse || mouse.action !== "press" || mouse.button !== "left") return false;
                      props.onClearScope();
                      popover.api.close(popover.frame);
                      return true;
                    },
                  },
                  (area) => SidebarMouseArea.Area(area, rowRect, null, { value: "all", label: "All projects" }),
                );
                continue;
              }

              const projectIndex = itemIndex - 1;
              const project = filteredProjects[projectIndex];
              if (!project) continue;
              const isScoped = props.activeScope?.has(project.key) === true;
              const checkbox = isScoped ? `[${icons.check}]` : "[ ]";
              text(
                popover.frame,
                body.x + 1,
                rowY,
                checkbox,
                isScoped ? rowSurface.accent : rowSurface.muted,
                rowRect,
              );
              const iconX = body.x + 5;
              const iconWidth = drawProjectIcon(
                popover.frame,
                { x: iconX, y: rowY, columns: Math.min(2, Math.max(0, body.x + body.columns - iconX)), rows: 1 },
                project.title,
                {
                  polarity: styles.polarity,
                  surfaceBg: rowSurface.bg,
                  ...(project.projectIcon == null ? {} : { projectIcon: project.projectIcon }),
                },
              );
              const titleX = iconX + iconWidth + (iconWidth > 0 ? 1 : 0);
              const titleWidth = Math.max(0, body.x + body.columns - titleX - 1);
              if (titleWidth > 0) {
                text(popover.frame, titleX, rowY, truncate(project.title, titleWidth), rowSurface.text, rowRect);
              }
              SidebarMouseArea.Root(
                popover.frame,
                {
                  id: `t3-sidebar-project-scope-item-${projectIndex}`,
                  label: project.title,
                  onMouse: (key, _areaRect, areaFrame) => {
                    const mouse = key.mouse;
                    if (!mouse || mouse.action !== "press") return false;
                    if (mouse.button === "right" && props.onProjectMenu !== undefined) {
                      popover.api.close(areaFrame);
                      props.onProjectMenu(project, rowRect, areaFrame);
                      return true;
                    }
                    if (mouse.button !== "left") return false;
                    if (mouse.x < body.x + 4) {
                      props.onToggleScope(project.key);
                      popover.frame.redraw();
                      return true;
                    }
                    props.onSetSingleScope(project.key);
                    popover.api.close(popover.frame);
                    return true;
                  },
                },
                (area) => SidebarMouseArea.Area(area, rowRect, null, { value: project.key, label: project.title }),
              );
            }

            if (query.length > 0 && filteredProjects.length === 0 && visibleRows > 1) {
              text(
                popover.frame,
                body.x + 1,
                listStartY + 1,
                truncate("No matching projects.", Math.max(1, body.columns - 2)),
                styles.surfaces.popover.muted,
                body,
              );
            }

            if (hasModeToggle && props.mode !== null) {
              const dividerY = body.y + body.rows - 2;
              const modeY = body.y + body.rows - 1;
              text(popover.frame, body.x, dividerY, "─".repeat(body.columns), styles.surfaces.popover.border, body);
              const inboxLabel = "[Inbox]";
              const foldersLabel = "[Folders]";
              const inboxX = body.x + 1;
              const foldersX = inboxX + widthOf(inboxLabel) + 1;
              const inboxStyle = props.mode === "inbox" ? styles.surfaces.popoverSelected.bold : styles.surfaces.popover.muted;
              const foldersStyle = props.mode === "projects" ? styles.surfaces.popoverSelected.bold : styles.surfaces.popover.muted;
              text(popover.frame, inboxX, modeY, inboxLabel, inboxStyle, body);
              text(popover.frame, foldersX, modeY, foldersLabel, foldersStyle, body);
              SidebarMouseArea.Root(
                popover.frame,
                {
                  id: "t3-sidebar-project-scope-mode-inbox",
                  label: "Inbox mode",
                  onMouse: (key) => {
                    const mouse = key.mouse;
                    if (!mouse || mouse.action !== "press" || mouse.button !== "left") return false;
                    props.onSetMode("inbox");
                    return true;
                  },
                },
                (area) => SidebarMouseArea.Area(area, { x: inboxX, y: modeY, columns: widthOf(inboxLabel), rows: 1 }, null, { value: "inbox", label: "Inbox mode" }),
              );
              SidebarMouseArea.Root(
                popover.frame,
                {
                  id: "t3-sidebar-project-scope-mode-folders",
                  label: "Folders mode",
                  onMouse: (key) => {
                    const mouse = key.mouse;
                    if (!mouse || mouse.action !== "press" || mouse.button !== "left") return false;
                    props.onSetMode("projects");
                    return true;
                  },
                },
                (area) => SidebarMouseArea.Area(area, { x: foldersX, y: modeY, columns: widthOf(foldersLabel), rows: 1 }, null, { value: "folders", label: "Folders mode" }),
              );
            }
          },
        );
      });
    };
    return { Root, Content };
  },
});

function scopedSidebarState(
  state: TuiAppState,
  scopeOverride?: ReadonlySet<string> | null,
): TuiAppState {
  const scope = scopeOverride ?? state.activeProjectScope;
  if (scope == null || scope.size === 0) return state;
  const inScope = (environmentId: string, projectId: string) => scope.has(`${environmentId}:${projectId}`);
  return {
    ...state,
    projects: state.projects.filter((project) => inScope(String(project.environmentId), String(project.id))),
    threads: state.threads.filter((thread) => inScope(String(thread.environmentId), String(thread.projectId))),
    ...(state.rawProjects === undefined ? {} : {
      rawProjects: state.rawProjects.filter((project) => inScope(String(project.environmentId), String(project.id))),
    }),
    ...(state.rawThreadShells === undefined ? {} : {
      rawThreadShells: state.rawThreadShells.filter((thread) => inScope(String(thread.environmentId), String(thread.projectId))),
    }),
  };
}

export interface SidebarRenderIntegration {
  readonly olderSettledShelf?: OlderSettledShelfSnapshot;
  readonly deferOverlays?: boolean;
}

const deferredSidebarOverlays = new WeakMap<Frame, { readonly generation: number; readonly render: () => void }>();

export function renderDeferredSidebarOverlays(frame: Frame): void {
  const pending = deferredSidebarOverlays.get(frame);
  if (!pending || pending.generation !== frame.generation) return;
  deferredSidebarOverlays.delete(frame);
  pending.render();
}

type SidebarStateWithOlderSettledShelf = TuiAppState & {
  readonly olderSettledShelf?: OlderSettledShelfSnapshot;
};

export function renderSidebar(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  integration: SidebarRenderIntegration = {},
): void {
  if (rect.columns < 4 || rect.rows < 4) return;
  const focused = frame.focused.startsWith("t3-sidebar");
  const olderSettledShelf =
    integration.olderSettledShelf ?? (state as SidebarStateWithOlderSettledShelf).olderSettledShelf;
  const setActiveView = actions.setActiveView;
  const sidebarV2Enabled = Boolean(
    setActiveView ||
      actions.pinThread ||
      actions.archiveThread ||
      actions.settleThread ||
      actions.deleteThread ||
      actions.regenerateThreadTitle,
  );
  let menuApi: SidebarThreadMenuApi | null = null;
  let scopePopoverApi: ProjectScopePopoverApi | null = null;

  SidebarState.Root(frame, { id: "t3-sidebar-state", label: "Sidebar state" }, (sidebarState) => {
    const sidebarMemory = sidebarState.state;
    const effectiveScope = actions.toggleProjectScope
      ? (state.activeProjectScope ?? null)
      : (sidebarMemory.localProjectScope ?? state.activeProjectScope ?? null);
    const mode = sidebarMemory.modeOverride ?? (
      state.rawThreadShells === undefined
        ? null
        : state.clientSettings?.boringSidebarEnabled === true
          ? "projects"
          : "inbox"
    );
    const inner = drawPane(frame, rect, {
      title: mode === null ? "Projects & Threads" : mode === "projects" ? "Projects" : "Inbox",
      focused,
      styles,
    });
    if (inner.columns < 3 || inner.rows < 2) return;

    const projectItemsMap = new Map<string, ProjectScopeItem>();
    for (const rawProject of state.rawProjects ?? []) {
      const key = `${String(rawProject.environmentId)}:${String(rawProject.id)}`;
      if (!projectItemsMap.has(key)) {
        const summary = state.projects.find((p) => String(p.id) === String(rawProject.id));
        projectItemsMap.set(key, {
          key,
          id: String(rawProject.id),
          environmentId: String(rawProject.environmentId),
          title: rawProject.title,
          projectIcon: summary?.projectIcon ?? projectIconMetadata((rawProject as { readonly icon?: unknown }).icon),
        });
      }
    }
    for (const project of state.projects) {
      const key = `${String(project.environmentId)}:${String(project.id)}`;
      if (!projectItemsMap.has(key)) {
        projectItemsMap.set(key, {
          key,
          id: String(project.id),
          environmentId: String(project.environmentId),
          title: project.title,
          projectIcon: project.projectIcon,
        });
      }
    }
    const projectScopeItems = [...projectItemsMap.values()];

    let scrollPaneWheel: ((direction: "up" | "down") => void) | null = null;
    SidebarMouseArea.Root(
      frame,
      {
        id: "t3-sidebar-pane-mouse",
        label: "Sidebar mouse area",
        onMouse: (key) => {
          const mouse = key.mouse;
          if (mouse?.action !== "scroll-up" && mouse?.action !== "scroll-down") return false;
          scrollPaneWheel?.(mouse.action === "scroll-down" ? "down" : "up");
          return scrollPaneWheel !== null;
        },
      },
      (paneMouseArea) => {
        SidebarMouseArea.Area(paneMouseArea, inner, null, { value: "pane", label: "Sidebar pane" });
    let visibleEntries: SidebarEntry[] = [];
    const activateFirstEntry = () => {
      const entry = visibleEntries.find((candidate) => candidate.kind === "thread") ?? visibleEntries[0];
      if (!entry) return;
      if (entry.kind === "project" || entry.kind === "thread") {
        actions.selectProject(entry.project.id);
        if (entry.kind === "thread") actions.selectThread(entry.thread.id);
      }
      frame.focused = "t3-sidebar-list/content";
    };
    const clearScope = () => {
      if (actions.clearProjectScope) {
        actions.clearProjectScope();
      } else {
        sidebarMemory.localProjectScope = null;
        frame.redraw();
      }
    };
    const setSingleScope = (projectKey: string) => {
      if (actions.toggleProjectScope) {
        if (actions.clearProjectScope) {
          actions.clearProjectScope();
          actions.toggleProjectScope(projectKey);
        } else {
          for (const existing of effectiveScope ?? []) {
            if (existing !== projectKey) actions.toggleProjectScope(existing);
          }
          if (!effectiveScope?.has(projectKey)) {
            actions.toggleProjectScope(projectKey);
          }
        }
      } else {
        sidebarMemory.localProjectScope = new Set([projectKey]);
        frame.redraw();
      }
    };
    // Project summaries for the project context menu and the thread menu's `Filter by` / `Copy path`.
    const menuProjects: ProjectSummary[] = [
      ...state.projects,
      ...(state.rawProjects ?? [])
        .filter((raw) => !state.projects.some((project) => project.id === String(raw.id)))
        .map((raw) => projectSummaryFromRaw(raw, [])),
    ];
    const autoSettleDisabledIds = new Set(
      (state.rawThreadShells ?? [])
        .filter((thread) => thread.autoSettleDisabledAt != null)
        .map((thread) => String(thread.id)),
    );
    ProjectScopePopover.Root(
      frame,
      {
        id: "t3-sidebar-project-scope",
        label: "Projects filter",
        projects: projectScopeItems,
        activeScope: effectiveScope,
        mode,
        styles,
        onClearScope: clearScope,
        onSetSingleScope: setSingleScope,
        onProjectMenu: (project, anchor, menuFrame) => menuApi?.openProject(project.id, anchor, menuFrame),
        onToggleScope: (projectKey) => {
          if (actions.toggleProjectScope) {
            actions.toggleProjectScope(projectKey);
          } else {
            const next = new Set(sidebarMemory.localProjectScope ?? []);
            if (!next.delete(projectKey)) next.add(projectKey);
            sidebarMemory.localProjectScope = next.size === 0 ? null : next;
            frame.redraw();
          }
        },
        ...(actions.openAddProjectModal === undefined
          ? {}
          : { onAddProject: () => actions.openAddProjectModal?.() }),
        onSetMode: (nextMode) => {
          sidebarMemory.modeOverride = nextMode;
          if (actions.updateClientSettings) {
            actions.updateClientSettings({ boringSidebarEnabled: nextMode === "projects" });
          }
          frame.redraw();
        },
      },
      (scopePopover) => {
        scopePopoverApi = scopePopover.api;
    Input.Root(
      frame,
      {
        id: "t3-sidebar-filter",
        label: "Search threads",
        placeholder: "Search",
        onSubmit: activateFirstEntry,
      },
      (input) => {
        clearSearchOnEscape(input.api);
        const query = input.state.value.get();
        const icons = uiIcons();
        const topRowY = inner.y;
        const separatorY = topRowY + 1;
        const hasFooter = inner.rows >= 5;
        const footerRuleY = inner.y + inner.rows - 2;
        const footerY = inner.y + inner.rows - 1;

        const createFromControls = (shiftKey = false) => {
          if (actions.openNewThreadDialog) {
            actions.openNewThreadDialog({ shiftKey });
            return;
          }
          const projectId = state.activeProjectId
            ?? scopedSidebarState(state, effectiveScope).projects[0]?.id
            ?? scopedSidebarState(state, effectiveScope).rawProjects?.[0]?.id;
          if (projectId) actions.createThread(String(projectId));
        };

        // 1-row upstream top bar: [⌕ Search... ] [◫] [+]
        const createBtnLabel = icons.style === "nerd" ? "[\uEA60]" : "[+]";
        const createBtnWidth = widthOf(createBtnLabel);
        const createBtnX = inner.x + inner.columns - createBtnWidth;
        const createRect: Rect | null = inner.columns >= createBtnWidth + 4
          ? { x: createBtnX, y: topRowY, columns: createBtnWidth, rows: 1 }
          : null;

        const scopeCount = effectiveScope?.size ?? 0;
        const scopedSingle = scopeCount === 1
          ? projectScopeItems.find((item) => effectiveScope?.has(item.key)) ?? null
          : null;
        const scopeBtnWidth = scopeCount > 1 ? 5 : 3;
        const scopeRightBoundary = createRect ? createRect.x - 1 : inner.x + inner.columns;
        const scopeBtnX = scopeRightBoundary - scopeBtnWidth;
        const scopeRect: Rect | null = projectScopeItems.length > 0 && scopeBtnX >= inner.x + 6
          ? { x: scopeBtnX, y: topRowY, columns: scopeBtnWidth, rows: 1 }
          : null;

        const searchRightLimit = scopeRect ? scopeRect.x - 1 : (createRect ? createRect.x - 1 : inner.x + inner.columns);
        const clearWidth = query.length > 0 && searchRightLimit - inner.x >= 7 ? 3 : 0;
        const searchFieldX = inner.x + 2;
        const searchFieldColumns = Math.max(1, searchRightLimit - searchFieldX - clearWidth);

        text(frame, inner.x, topRowY, `${icons.search} `, styles.muted, inner);
        SidebarMouseArea.Root(
          frame,
          {
            id: "t3-sidebar-filter-mouse",
            label: "Search threads",
            onMouse: (key, _areaRect, areaFrame) => {
              const mouse = key.mouse;
              if (mouse?.action !== "press" || mouse.button !== "left") return false;
              areaFrame.focused = `${input.core.id}/field`;
              return true;
            },
          },
          (filterMouseArea) =>
            SidebarMouseArea.Area(filterMouseArea, {
              x: inner.x,
              y: topRowY,
              columns: Math.min(2, inner.columns),
              rows: 1,
            }, null, { value: "filter-prefix", label: "Search threads" }),
        );
        Input.Field(input, {
          x: searchFieldX,
          y: topRowY,
          columns: searchFieldColumns,
          rows: 1,
        });
        if (clearWidth > 0) {
          const clearX = searchFieldX + searchFieldColumns;
          text(frame, clearX, topRowY, `[${icons.close}]`, styles.accent, inner);
          SidebarMouseArea.Root(
            frame,
            {
              id: "t3-sidebar-filter-clear",
              label: "Clear thread search",
              onMouse: (key, _areaRect, areaFrame) => {
                const mouse = key.mouse;
                if (mouse?.action !== "press" || mouse.button !== "left") return false;
                input.api.clear();
                areaFrame.focused = `${input.core.id}/field`;
                return true;
              },
            },
            (clearMouseArea) =>
              SidebarMouseArea.Area(clearMouseArea, {
                x: clearX,
                y: topRowY,
                columns: 3,
                rows: 1,
              }, null, { value: "filter-clear", label: "Clear thread search" }),
          );
        }

        if (scopeRect !== null) {
          const scopeStyle = scopePopover.api.isOpen()
            ? styles.sidebarSelected
            : scopeCount > 0
              ? styles.sidebarActive
              : styles.accent;
          if (scopeCount > 1) {
            text(frame, scopeRect.x, topRowY, `[${icons.file} ${scopeCount}]`, scopeStyle, inner);
          } else if (scopedSingle !== null) {
            text(frame, scopeRect.x, topRowY, "[", scopeStyle, inner);
            drawProjectIcon(
              frame,
              { x: scopeRect.x + 1, y: topRowY, columns: 1, rows: 1 },
              scopedSingle.title,
              { polarity: styles.polarity, ...(scopedSingle.projectIcon == null ? {} : { projectIcon: scopedSingle.projectIcon }) },
            );
            text(frame, scopeRect.x + 2, topRowY, "]", scopeStyle, inner);
          } else {
            text(frame, scopeRect.x, topRowY, `[${icons.file}]`, scopeStyle, inner);
          }
          SidebarMouseArea.Root(
            frame,
            {
              id: "t3-sidebar-project-scope-trigger",
              label: "Filter projects",
              onMouse: (key, _areaRect, areaFrame) => {
                const mouse = key.mouse;
                if (mouse?.action !== "press" || mouse.button !== "left") return false;
                if (scopePopoverApi?.isOpen()) scopePopoverApi.close(areaFrame);
                else scopePopoverApi?.open(scopeRect, areaFrame);
                return true;
              },
            },
            (scopeTrigger) =>
              SidebarMouseArea.Area(scopeTrigger, scopeRect, null, { value: "project-scope", label: "Filter projects" }),
          );
        }

        if (createRect !== null) {
          text(frame, createRect.x, topRowY, createBtnLabel, styles.accent, inner);
          SidebarMouseArea.Root(
            frame,
            {
              id: "t3-sidebar-new-thread",
              label: "New thread",
              onMouse: (key) => {
                const mouse = key.mouse;
                if (mouse?.action !== "press" || mouse.button !== "left") return false;
                createFromControls(Boolean(key.shift));
                return true;
              },
            },
            (createTrigger) =>
              SidebarMouseArea.Area(createTrigger, createRect, null, { value: "new-thread", label: "New thread" }),
          );
        }

        text(frame, inner.x, separatorY, "─".repeat(inner.columns), styles.paneBorder, inner);
        const sectionExpanded = (kind: SidebarSectionKind) => !sidebarMemory.collapsedSectionKinds.has(kind);
        const scopedState = scopedSidebarState(state, effectiveScope);
        if (olderSettledShelf !== undefined) {
          const environmentIds = scopedState.environments?.map((environment) => environment.environmentId) ?? [
            ...new Set([
              ...(scopedState.rawProjects?.map((project) => String(project.environmentId)) ?? []),
              ...(scopedState.rawThreadShells?.map((thread) => String(thread.environmentId)) ?? []),
              ...scopedState.projects.map((project) => String(project.environmentId)),
            ]),
          ];
          olderSettledShelf.setScope({
            environmentIds,
            scopedProjectKeys: effectiveScope,
          });
          olderSettledShelf.setExpanded(sectionExpanded("settled"));
          olderSettledShelf.setVisibleCount(sidebarMemory.settledLimit);
        }
        const projectionState = olderSettledShelf === undefined
          ? scopedState
          : {
              ...scopedState,
              rawThreadShells: olderSettledShelf.threads.filter((thread) => {
                return effectiveScope == null || effectiveScope.size === 0 || effectiveScope.has(`${String(thread.environmentId)}:${String(thread.projectId)}`);
              }),
            };
        const nowMs = Date.now();
        const cachedModel = sidebarMemory.modelCache;
        const modelCacheHit =
          cachedModel !== null &&
          nowMs < cachedModel.nextSnoozeExpiryMs &&
          cachedModel.rawProjects === state.rawProjects &&
          cachedModel.rawThreadShells === state.rawThreadShells &&
          cachedModel.projects === state.projects &&
          cachedModel.threads === state.threads &&
          cachedModel.clientSettings === state.clientSettings &&
          cachedModel.activeThreadId === state.activeThreadId &&
          cachedModel.activeProjectScope === effectiveScope &&
          cachedModel.modeOverride === sidebarMemory.modeOverride &&
          cachedModel.collapsedSectionVersion === sidebarMemory.collapsedSectionVersion &&
          cachedModel.settledLimit === sidebarMemory.settledLimit &&
          cachedModel.olderThreads === olderSettledShelf?.threads &&
          cachedModel.olderLoading === olderSettledShelf?.loading &&
          cachedModel.olderFailed === olderSettledShelf?.failed &&
          cachedModel.olderListedCount === olderSettledShelf?.listedCount;
        const sidebarModel = modelCacheHit
          ? cachedModel.model
          : deriveSidebarModel(projectionState, {
              ...(sidebarMemory.modeOverride === null
                ? {}
                : { inboxMode: sidebarMemory.modeOverride === "inbox" }),
              settledLimit: sidebarMemory.settledLimit,
              workingShelfExpanded: sectionExpanded("working"),
              snoozedShelfExpanded: sectionExpanded("snoozed"),
              settledShelfExpanded: sectionExpanded("settled"),
              ...(olderSettledShelf === undefined
                ? {}
                : {
                    isListedSettled: (thread: Parameters<OlderSettledShelfSnapshot["isListed"]>[0]) =>
                      olderSettledShelf.isListed(thread),
                    unloadedSettledCount: (threads: Parameters<OlderSettledShelfSnapshot["unloadedCount"]>[0]) =>
                      olderSettledShelf.unloadedCount(threads),
                  }),
            });
        if (!modelCacheHit) {
          sidebarMemory.modelCache = {
            rawProjects: state.rawProjects,
            rawThreadShells: state.rawThreadShells,
            projects: state.projects,
            threads: state.threads,
            clientSettings: state.clientSettings,
            activeThreadId: state.activeThreadId,
            activeProjectScope: effectiveScope,
            modeOverride: sidebarMemory.modeOverride,
            collapsedSectionVersion: sidebarMemory.collapsedSectionVersion,
            settledLimit: sidebarMemory.settledLimit,
            olderThreads: olderSettledShelf?.threads,
            olderLoading: olderSettledShelf?.loading,
            olderFailed: olderSettledShelf?.failed,
            olderListedCount: olderSettledShelf?.listedCount,
            nextSnoozeExpiryMs: nextSnoozeExpiryMsFor(state, olderSettledShelf?.threads, nowMs),
            model: sidebarModel,
          };
        }
        const useLegacyProjectTree =
          sidebarModel.mode === "projects" && sidebarModel.usesLegacyProjectRows;
        const folderMultiline = state.clientSettings?.boringSidebarMultilineRows === true;
        // A search sees every thread: no collapsed folders and no `Show N more` previews.
        const searching = query.length > 0;
        const settledTotal = sidebarModel.inbox.settledCount;
        const unsettledTotal =
          sidebarModel.inbox.pinnedThreads.length +
          sidebarModel.inbox.activeThreads.length +
          sidebarModel.inbox.workingThreads.length +
          sidebarModel.inbox.snoozedThreads.length;
        const scopedTitles = scopeCount === 0
          ? []
          : projectScopeItems.filter((item) => effectiveScope?.has(item.key) === true).map((item) => item.title);
        const hasFolders = sidebarModel.mode === "projects" &&
          (useLegacyProjectTree ? projectionState.projects.length > 0 : sidebarModel.projectGroups.length > 0);
        const showEmpty = !searching && !hasFolders && unsettledTotal === 0 && (settledTotal === 0 || scopedTitles.length > 0);
        const emptySignature = showEmpty
          ? `${projectScopeItems.length}|${scopedTitles.join("\u0000")}|${settledTotal > 0}|${actions.openAddProjectModal !== undefined}`
          : "";
        const cachedEntries = sidebarMemory.entriesCache;
        const entriesCacheHit =
          cachedEntries !== null &&
          cachedEntries.model === sidebarModel &&
          cachedEntries.useLegacyProjectTree === useLegacyProjectTree &&
          cachedEntries.projects === projectionState.projects &&
          cachedEntries.threads === projectionState.threads &&
          cachedEntries.collapsedProjectVersion === sidebarMemory.collapsedProjectVersion &&
          cachedEntries.activeThreadId === state.activeThreadId &&
          cachedEntries.searching === searching &&
          cachedEntries.emptySignature === emptySignature &&
          cachedEntries.folderMultiline === folderMultiline &&
          cachedEntries.olderThreads === olderSettledShelf?.threads &&
          cachedEntries.olderLoading === olderSettledShelf?.loading &&
          cachedEntries.olderFailed === olderSettledShelf?.failed &&
          cachedEntries.olderListedCount === olderSettledShelf?.listedCount;
        const allEntries = entriesCacheHit
          ? cachedEntries.entries
          : [
              ...(showEmpty
                ? sidebarEmptyEntries({
                    noProjects: projectScopeItems.length === 0,
                    scopedTitles,
                    hasSettled: settledTotal > 0,
                    canAddProject: actions.openAddProjectModal !== undefined,
                  })
                : []),
              ...(useLegacyProjectTree
                ? flattenSidebarEntries(projectionState.projects, projectionState.threads, {
                    collapsedProjectIds: searching ? new Set<string>() : sidebarMemory.collapsedProjectIds,
                  })
                : flattenSidebarModelEntries(sidebarModel, {
                    collapsedProjectKeys: sidebarMemory.collapsedProjectIds,
                    showAllFolderKeys: sidebarMemory.showAllFolderKeys,
                    activeThreadId: state.activeThreadId,
                    expandAll: searching,
                    folderMultiline,
                    ...(olderSettledShelf === undefined ? {} : { olderSettledShelf }),
                  })),
            ];
        if (!entriesCacheHit) {
          sidebarMemory.entriesCache = {
            model: sidebarModel,
            useLegacyProjectTree,
            projects: projectionState.projects,
            threads: projectionState.threads,
            collapsedProjectVersion: sidebarMemory.collapsedProjectVersion,
            activeThreadId: state.activeThreadId,
            searching,
            emptySignature,
            folderMultiline,
            olderThreads: olderSettledShelf?.threads,
            olderLoading: olderSettledShelf?.loading,
            olderFailed: olderSettledShelf?.failed,
            olderListedCount: olderSettledShelf?.listedCount,
            entries: allEntries,
          };
        }
        const cachedFilter = sidebarMemory.filterCache;
        const filterCacheHit =
          cachedFilter !== null &&
          cachedFilter.allEntries === allEntries &&
          cachedFilter.query === query;
        const entries = filterCacheHit
          ? cachedFilter.entries
          : withNoResults(filterSidebarEntries(allEntries, query, sidebarMemory), searching);
        if (!filterCacheHit) {
          sidebarMemory.filterCache = {
            allEntries,
            query,
            entries,
          };
        }
        visibleEntries = entries;
        const projectThreadsByKey = new Map<string, ThreadSummary[]>();
        if (useLegacyProjectTree) {
          for (const thread of projectionState.threads) {
            if (thread.archived === true) continue;
            const key = `project:${thread.projectId}`;
            const list = projectThreadsByKey.get(key);
            if (list === undefined) projectThreadsByKey.set(key, [thread]);
            else list.push(thread);
          }
        } else {
          for (const group of sidebarModel.projectGroups) {
            projectThreadsByKey.set(
              `project-group:${group.key}`,
              group.rows.map((row) => threadSummaryWithRowMetadata(row)),
            );
          }
        }
        const listY = separatorY + 1;
        const listRows = Math.max(0, (hasFooter ? footerRuleY : inner.y + inner.rows) - listY);
        const rowLayout = resolveSidebarThreadCardLayout(state.clientSettings?.sidebarRowLayout ?? {});
        SidebarList.Root(
          frame,
          {
            id: "t3-sidebar-list",
            label: "Projects and threads",
            entries,
            query,
            activeProjectId: state.activeProjectId,
            activeThreadId: state.activeThreadId,
            filterFocusId: `${input.core.id}/field`,
            styles,
            rowLayout,
            environments: scopedState.environments ?? [],
            projectThreadsByKey,
            viewport: {
              x: inner.x,
              y: listY,
              columns: inner.columns,
              rows: listRows,
            },
            collapseOnProjectClick: sidebarV2Enabled,
            disableHover: state.modal.kind !== "none",
            quickActions: {
              snooze: actions.snoozeThread !== undefined,
              settle: actions.settleThread !== undefined,
              wake: actions.unsnoozeThread !== undefined,
            },
            onSelectProject: (projectId) => actions.selectProject(projectId),
            onSelectThread: (threadId) => actions.selectThread(threadId),
            onCreateThread: (projectId) => actions.createThread(projectId),
            onToggleProject: (projectId) => {
              if (sidebarMemory.collapsedProjectIds.has(projectId)) {
                sidebarMemory.collapsedProjectIds.delete(projectId);
              } else {
                sidebarMemory.collapsedProjectIds.add(projectId);
              }
              sidebarMemory.collapsedProjectVersion += 1;
              frame.redraw();
            },
            onToggleSection: (section) => {
              if (sidebarMemory.collapsedSectionKinds.has(section)) {
                sidebarMemory.collapsedSectionKinds.delete(section);
              } else {
                sidebarMemory.collapsedSectionKinds.add(section);
              }
              sidebarMemory.collapsedSectionVersion += 1;
              if (section === "settled") olderSettledShelf?.setExpanded(sectionExpanded("settled"));
              frame.redraw();
            },
            onShowMoreSettled: () => {
              if (olderSettledShelf?.loading === true) return;
              if (olderSettledShelf?.failed === true) {
                olderSettledShelf.retry();
                frame.redraw();
                return;
              }
              sidebarMemory.settledLimit += T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT;
              olderSettledShelf?.setVisibleCount(sidebarMemory.settledLimit);
              frame.redraw();
            },
            onToggleFolderShowAll: (folderKey) => {
              if (!sidebarMemory.showAllFolderKeys.delete(folderKey)) sidebarMemory.showAllFolderKeys.add(folderKey);
              sidebarMemory.collapsedProjectVersion += 1;
              frame.redraw();
            },
            onEmptyAction: (action) => {
              if (action === "add-project") actions.openAddProjectModal?.();
              else clearScope();
            },
            onToggleSidebarMode: () => {
              const nextMode = sidebarModel.mode === "inbox" ? "projects" : "inbox";
              sidebarMemory.modeOverride = nextMode;
              if (actions.updateClientSettings) {
                actions.updateClientSettings({ boringSidebarEnabled: nextMode === "projects" });
              }
              frame.redraw();
            },
            onPinThread: (thread) => {
              if (thread.pinned === true && state.clientSettings?.confirmThreadUnpin === true && actions.confirmThreadOperation) {
                actions.confirmThreadOperation(thread.id, "unpin");
              } else {
                actions.pinThread?.(thread.id, thread.pinned !== true);
              }
            },
            onSettleThread: (thread) => actions.settleThread?.(thread.id, thread.status !== "settled"),
            onArchiveThread: (thread) => {
              if (thread.archived !== true && state.clientSettings?.confirmThreadArchive === true && actions.confirmThreadOperation) {
                actions.confirmThreadOperation(thread.id, "archive");
              } else {
                actions.archiveThread?.(thread.id, thread.archived !== true);
              }
            },
            onSnoozeThread: (thread) => {
              if (actions.openSnoozeMenu) actions.openSnoozeMenu(thread.id);
              else actions.snoozeThread?.(thread.id, T3State.ThreadSettledState.INDEFINITE_SNOOZE_UNTIL);
            },
            onWakeThread: (thread) => actions.unsnoozeThread?.(thread.id),
            onDismissWoke: (thread) => actions.dismissWoke?.(thread.id),
            onOpenThreadMenu: (threadId, anchor, menuFrame) => {
              menuApi?.open(threadId, anchor, menuFrame);
            },
            onOpenProjectMenu: (projectId, anchor, menuFrame) => {
              menuApi?.openProject(projectId, anchor, menuFrame);
            },
          },
          (list) => {
            SidebarList.Content(list, {
              x: inner.x,
              y: listY,
              columns: inner.columns,
              rows: listRows,
            });
            scrollPaneWheel = (direction) => {
              scrollVariableWheel(
                list.state,
                entries,
                list.props,
                inner.columns,
                listRows,
                direction,
                frame.graphics,
              );
            };
          },
        );

        if (hasFooter) {
          text(frame, inner.x, footerRuleY, "─".repeat(inner.columns), styles.paneBorder, inner);
          SidebarFooterNav.Root(
            frame,
            {
              id: "t3-sidebar-view-switcher",
              label: "Sidebar navigation",
              activeView: state.activeView ?? "threads",
              canSwitchViews: Boolean(setActiveView),
              styles,
              onSelectView: (view) => setActiveView?.(view),
              onOpenSettings: () => {
                if (actions.openSettings) actions.openSettings();
                else actions.setModal({ kind: "settings" });
              },
            },
            (footerNav) =>
              SidebarFooterNav.List(footerNav, {
                x: inner.x,
                y: footerY,
                columns: inner.columns,
                rows: 1,
              }),
          );
        }

        let drawThreadMenu: (() => void) | null = null;
        SidebarThreadMenu.Root(
          frame,
          {
            id: "t3-sidebar-thread-menu",
            label: "Thread actions",
            threads: [...new Map(entries.flatMap((entry) => entry.kind === "thread" ? [[entry.thread.id, entry.thread] as const] : [])).values()],
            projects: menuProjects,
            actions,
            clientSettings: state.clientSettings,
            threadOptions: (thread) => {
              const project = menuProjects.find(
                (candidate) => candidate.id === thread.projectId && candidate.environmentId === thread.environmentId,
              );
              const scopeKey = `${thread.environmentId}:${thread.projectId}`;
              const filterActive = effectiveScope?.size === 1 && effectiveScope.has(scopeKey);
              return {
                workspaceRoot: project?.workspaceRoot ?? null,
                projectFilter: project === undefined
                  ? null
                  : {
                      label: project.title,
                      isActive: filterActive,
                      run: () => (filterActive ? clearScope() : setSingleScope(scopeKey)),
                    },
                autoSettleDisabled: autoSettleDisabledIds.has(thread.id),
              };
            },
            styles,
            listFocusId: "t3-sidebar-list/content",
          },
          (menu) => {
            menuApi = menu.api;
            if (!menu.api.isOpen()) return;
            const items = menu.api.items();
            const anchor = menu.api.anchor();
            if (items.length === 0 || !anchor) {
              menu.api.close(frame);
              return;
            }
            drawThreadMenu = () => {
              SidebarThreadMenu.Content(
                menu,
                sidebarThreadMenuRect(
                  { x: inner.x, y: frame.rect.y, columns: inner.columns, rows: frame.rect.rows },
                  anchor,
                  sidebarMenuRowCount(items),
                ),
              );
            };
          },
        );

        const drawOverlays = () => {
          if (scopePopover.api.isOpen()) {
            ProjectScopePopover.Content(
              scopePopover,
              projectScopePopoverRect(
                frame.rect,
                scopePopover.api.anchor(),
                projectScopeItems.length,
                mode !== null,
                actions.openAddProjectModal !== undefined,
              ),
            );
          }
          drawThreadMenu?.();
        };
        if (integration.deferOverlays) {
          deferredSidebarOverlays.set(frame, { generation: frame.generation, render: drawOverlays });
        } else {
          drawOverlays();
        }
      },
    );
      },
    );
      },
    );
  });
}
