import {
  createListNavigation,
  createTypeahead,
  definePrimitive,
  drawBox,
  drawMatches,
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
import { effectiveSidebarRowLayout } from "../state/sidebarRowLayoutDefault.ts";
import { T3Features, T3State, resolveEnvironmentMachineKind } from "../t3-bridge/index.ts";
import { createMemorySearchQueryHistory, type SearchQueryHistory } from "../platform/searchQueryHistory.ts";
import { effectiveShortcutsForCommand, shortcutLabelForCommand, threadJumpCommandForIndex } from "../composer/keybindings.ts";
import { liveKeyFocus } from "../platform/keyFocus.ts";
import { effectiveTuiKeybindings } from "../platform/keybindings.ts";
import type { SidebarDraft, SidebarDraftsHost } from "../state/sidebarDrafts.ts";
import { createSidebarDraftList } from "../state/sidebarDrafts.ts";
import { publishSidebarRowOrder, sidebarDraftRowKey, sidebarThreadRowKey, type SidebarRowRef } from "../state/sidebarOrder.ts";
import { createSidebarSearch, type SidebarSearch, type SidebarSearchHost } from "./sidebarSearch.ts";
import {
  buildSidebarDraftMenuItems,
  drawSidebarDraftRow,
  drawSidebarJumpLabel,
  SIDEBAR_DRAFT_ROW_HEIGHT,
  sidebarDraftDiscardRect,
} from "./sidebarDraftRow.ts";
import type { ThreadSearchResultEntry, ThreadSearchRow, ThreadSearchView } from "./threadSearch.ts";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { visibleCloneRows } from "../state/projectClones.ts";
import { renderProjectCloneLines } from "./projectClonesList.ts";
import { deriveSidebarModel, sharedInboxReturnTracker, type SidebarModel, type SidebarRawThread, type SidebarSectionKind, type SidebarThreadRow } from "../state/sidebarProjection.ts";
import { isThreadWoke, projectThreadShellSummary } from "../state/projections/threadShells.ts";
import type { OlderSettledShelfSnapshot } from "../state/olderSettledShelf.ts";
import type { ViewHistoryAvailability } from "../state/viewHistory.ts";
import { findForMessageMatch, type PendingThreadFind } from "../state/threadFindStart.ts";
import type { ProviderUpdateSidebarPillView } from "../state/providerUpdates.ts";
import { drawPane } from "./layout.ts";
import { selectSettingsCategory } from "./settings/twoPane.ts";
import { drawProjectIcon } from "./graphics/projectIcons.ts";
import { uiIcons } from "./icons.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import { trapCovers } from "./trapCover.ts";
import {
  SidebarThreadMenu,
  sidebarMenuRowCount,
  sidebarThreadMenuRect,
  type SidebarMenuItem,
  type SidebarThreadMenuApi,
} from "./sidebarMenu.ts";
import type { T3Styles } from "./theme.ts";
import { renderThreadUndoNotice } from "./threadUndoNotice.ts";
import { togglePinWithConfirm } from "../state/threadActionLogic.ts";
import { joinableGroups, scopedThreadKeyOf, shellThreadKey, threadGroupOutlines, type GroupSection, type ThreadGroupOutline } from "../state/threadGroups.ts";
import { createThreadSelection, type ThreadSelection } from "../state/threadSelection.ts";
import { createMemoryCollapsedGroups, type CollapsedGroups } from "../platform/collapsedGroups.ts";
import { drawSidebarGroupHeading, groupTriggerHit, type SidebarGroupEntry } from "./sidebarGroupRow.ts";
import { buildSidebarBulkMenuItems, buildSidebarGroupMenuItems } from "./sidebarGroupMenu.ts";
import { getThreadKeysToDeselectAfterDelete } from "../state/threadSelection.ts";
import { dragMarkFor, dragOver, pressQuickAction, pressThreadRow, releaseDrag, withDragBoundaries, type SidebarDragHolder } from "./sidebarDrag.ts";
import { commitRenameOnBlur, createThreadRenameState, drawThreadRenameEditor, threadRenameHandle, type ThreadRenameState } from "./threadRename.ts";
import {
  drawSidebarThreadRow,
  measureProjectIconWidth,
  resolveSidebarRowLayout as resolveSidebarThreadCardLayout,
  sidebarThreadQuickActionRects,
  sidebarThreadTitleRowOffset,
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
  ThreadDropRequest,
  ThreadSweepAction,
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
      /** A search result listed for a message: the matching text, drawn under the row. */
      readonly snippet?: string;
      /** The find opening this result starts (web's `findForMessageMatch`), for a message-only result. */
      readonly find?: PendingThreadFind;
    }
  | {
      /** An unsent draft (web's `SidebarDraftBlock` row): its own click, `[x]` and menu. */
      readonly kind: "draft";
      readonly value: string;
      readonly label: string;
      readonly depth: 1;
      readonly draft: SidebarDraft;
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
    }
  /** A recent search, listed while the empty search field has focus (web's `SidebarRecentSearches`). */
  | {
      readonly kind: "recent-search";
      readonly value: string;
      readonly label: string;
      readonly depth: 0;
      /** The query picking the row searches; null on `Clear search history`. */
      readonly query: string | null;
    }
  /** A thread group's heading: its member threads follow it (web's `SidebarThreadGroup`). */
  | SidebarGroupEntry;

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
  const woke = isThreadWoke(raw, now);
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
  /** The thread groups toggled from how their section starts. A search draws no headings, so it folds nothing either. */
  readonly toggledGroupKeys?: ReadonlySet<string>;
  readonly now?: string;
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
  // Thread groups: one heading before each group's first row, and a folded group lists only the open thread.
  const rawRowsOf = (kind: SidebarSectionKind) => model.inbox.sections[kind].rows.flatMap((row) => (row.raw === undefined ? [] : [row.raw]));
  const activeShell = flattenOptions.activeThreadId == null
    ? undefined
    : model.threads.find((thread) => String(thread.id) === flattenOptions.activeThreadId);
  const groupOutlines: ReadonlyMap<string, ThreadGroupOutline> | null = flattenOptions.expandAll === true
    ? null
    : threadGroupOutlines({
        sections: [
          ["pinned", rawRowsOf("pinned")],
          ...(model.mode === "inbox"
            ? ([["active", rawRowsOf("active")], ["working", model.inbox.workingShelfEnabled ? rawRowsOf("working") : []]] as const)
            : []),
          ["snoozed", rawRowsOf("snoozed")],
          ["settled", rawRowsOf("settled")],
        ],
        toggled: flattenOptions.toggledGroupKeys ?? new Set<string>(),
        activeKey: activeShell === undefined ? null : shellThreadKey(activeShell),
        settledThreads: model.inbox.settledThreads,
        loadedThreads: model.threads,
      });
  const pushThreadRow = (row: SidebarThreadRow, options: Parameters<typeof threadEntryFromRow>[2]) => {
    const outline = row.raw === undefined ? undefined : groupOutlines?.get(shellThreadKey(row.raw));
    if (outline !== undefined && outline.members[0] === row.raw) {
      out.push({
        kind: "group",
        value: outline.id,
        label: outline.group.name,
        depth: 0,
        outline,
        wakeLabel: outline.sharedWakeAt === null
          ? null
          : T3State.ThreadSettledState.snoozeWakeLabel(outline.sharedWakeAt, { now: flattenOptions.now ?? new Date().toISOString() }),
      });
    }
    // A folded group keeps the open thread's row, so the user can see where they are.
    if (outline?.collapsed === true && row.id !== flattenOptions.activeThreadId) return;
    out.push(threadEntryFromRow(row, projectForRow(row), options));
  };
  /** Pinned and active threads are plain rows: the web draws no `Pinned` / `Active` header for them. */
  const pushRows = (kind: "pinned" | "active") => {
    for (const row of model.inbox.sections[kind].rows) {
      pushThreadRow(row, { inboxRow: true });
    }
  };
  /** `Working`, `Snoozed` and `Settled` shelves; the first two only exist while they hold threads. */
  const pushShelf = (kind: "working" | "snoozed" | "settled", options: { readonly force?: boolean } = {}) => {
    const section = model.inbox.sections[kind];
    if (section.count === 0 && options.force !== true) return;
    out.push(sectionEntry(section));
    for (const row of section.rows) {
      pushThreadRow(row, { inboxRow: true });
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
  readonly inboxReturnsVersion: number;
  readonly pendingThreadOrder: TuiAppState["pendingThreadOrder"];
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

interface SidebarFilterMemory {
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
  /** Web's `useSidebarDrafts`: the open draft keeps the row it arrived with. */
  drafts: ReturnType<typeof createSidebarDraftList>;
  /** The entries with the draft rows on top, kept while neither the drafts nor the entries change. */
  composedEntries: { readonly base: readonly SidebarEntry[]; readonly signature: string; readonly entries: SidebarEntry[] } | null;
  /** Whether this sidebar draws again when a thread's time on the Working shelf runs out. */
  followsInboxReturns: boolean;
  /** The thread search, made for the host that serves it. */
  search: SidebarSearch | null;
  /** The host `search` was made for: the app draws with its offline options until the connection is up. */
  searchHost: SidebarSearchHost | undefined;
  /** The remembered search queries; in memory unless the host keeps them. */
  searchHistory: SearchQueryHistory | null;
  /** What the search field's keys reach, set on each draw. */
  searchKeys: SearchFieldKeys | null;
  /** When the jump modifier was first seen held, for the labels' show delay. */
  jumpHeldSince: number | null;
  olderScoped: { readonly source: readonly SidebarRawThread[]; readonly scope: ReadonlySet<string> | null; readonly result: readonly SidebarRawThread[] } | null;
  /** The threads the search ranks, rebuilt when the sidebar's threads change. */
  /** The recent search the arrows are on; -1 for none. */
  recentSearchIndex: number;
  searchRows: {
    readonly threads: TuiAppState["threads"];
    readonly projects: TuiAppState["projects"];
    readonly environments: readonly TuiEnvironmentSummary[];
    readonly older: readonly SidebarRawThread[];
    readonly rows: readonly ThreadSearchRow[];
  } | null;
  /** The inline thread rename (F2, double-click, menu > Rename thread). */
  rename: ThreadRenameState;
  /** The thread drag or action sweep under way (`sidebarDrag.ts`). */
  drag: SidebarDragHolder;
  hover: SidebarHoverHolder;
  /** Where the toggled thread groups (oldest first) are kept. Toggling one bumps `collapsedProjectVersion`. */
  collapsedGroups: CollapsedGroups | null;
  /** The multi-selection (web's `threadSelectionStore`). */
  readonly selection: ThreadSelection;
  /** `state.sidebarNavigations` as the selection last saw it (null before the first draw): a new count ends the selection. */
  navigationCount: number | null;
}

/**
 * The row the pointer is on. A terminal draws only when a handler asks, and a plain pointer move asks for nothing, so the
 * list asks for a draw when the pointer enters a row or leaves it: its hover buttons show as web's `:hover` shows them.
 */
interface SidebarHoverHolder {
  current: { readonly value: string; readonly rect: Rect } | null;
}

function insideRect(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

const SidebarState = definePrimitive({
  name: "t3-sidebar-state",
  state: (_context: PrimitiveContext<RootProps>): SidebarFilterMemory => ({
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
    drafts: createSidebarDraftList(),
    composedEntries: null,
    followsInboxReturns: false,
    search: null,
    searchHost: undefined,
    searchHistory: null,
    searchKeys: null,
    recentSearchIndex: -1,
    searchRows: null,
    olderScoped: null,
    jumpHeldSince: null,
    rename: createThreadRenameState(),
    drag: { current: null },
    hover: { current: null },
    collapsedGroups: null,
    selection: createThreadSelection(),
    navigationCount: null,
  }),
  api: () => ({}),
  slots: (_slot, Root) => ({ Root }),
});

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

/** The draft rows above `base`, kept as long as neither the drafts nor `base` change. */
function composeDraftEntries(
  memory: SidebarFilterMemory,
  drafts: readonly SidebarDraft[],
  base: readonly SidebarEntry[],
): SidebarEntry[] {
  if (drafts.length === 0) return base as SidebarEntry[];
  const signature = drafts.map((draft) => `${draft.draftId}\u0000${draft.preview}\u0000${draft.projectTitle}\u0000${JSON.stringify(draft.view)}`).join("\u0001");
  const cached = memory.composedEntries;
  if (cached !== null && cached.base === base && cached.signature === signature) return cached.entries;
  const entries: SidebarEntry[] = [
    ...drafts.map((draft): SidebarEntry => ({ kind: "draft", value: sidebarDraftRowKey(draft.draftId), label: draft.preview, depth: 1, draft })),
    ...base,
  ];
  memory.composedEntries = { base, signature, entries };
  return entries;
}

/** The rows the sidebar lists, in drawing order (web's `orderedRowKeys`): drafts, then every listed thread. */
function sidebarRowRefs(entries: readonly SidebarEntry[]): SidebarRowRef[] {
  return entries.flatMap((entry): SidebarRowRef[] => {
    if (entry.kind === "draft") return [{ kind: "draft", key: entry.value, draftId: entry.draft.draftId, view: entry.draft.view }];
    if (entry.kind !== "thread") return [];
    return [{
      kind: "thread",
      key: sidebarThreadRowKey(entry.thread.id),
      threadId: entry.thread.id,
      projectId: entry.thread.projectId,
      environmentId: entry.thread.environmentId,
    }];
  });
}

/** Web's `THREAD_JUMP_HINT_SHOW_DELAY_MS`: the jump modifier is held this long before the labels show. */
const THREAD_JUMP_HINT_SHOW_DELAY_MS = 200;

const JUMP_MODIFIER_KEYS = ["ctrl", "alt", "shift"] as const;

/**
 * Web's `useThreadJumpHintsVisible`: the labels show once the jump chord's modifiers have been held for a
 * moment, and hide when they are released. A terminal can only say so when it reports key releases (kitty's
 * keyboard protocol); in others the chords work and the labels do not show.
 */
function threadJumpHintsVisible(
  memory: SidebarFilterMemory,
  frame: Frame,
  keybindings: ReturnType<typeof effectiveTuiKeybindings>,
): boolean {
  const shortcut = effectiveShortcutsForCommand(keybindings, "thread.jump.1", { context: { isDesktop: true, modelPickerOpen: false } })[0];
  const held = (name: (typeof JUMP_MODIFIER_KEYS)[number]) => frame.held?.(name) === true;
  // `mod` is the terminal's Ctrl.
  const wanted = shortcut === undefined
    ? null
    : { ctrl: shortcut.ctrlKey || shortcut.modKey, alt: shortcut.altKey, shift: shortcut.shiftKey };
  if (wanted === null || liveKeyFocus.focused.startsWith("t3-terminal") || !JUMP_MODIFIER_KEYS.every((name) => held(name) === wanted[name])) {
    memory.jumpHeldSince = null;
    return false;
  }
  const now = Date.now();
  memory.jumpHeldSince ??= now;
  const remaining = THREAD_JUMP_HINT_SHOW_DELAY_MS - (now - memory.jumpHeldSince);
  if (remaining <= 0) return true;
  const timer = setTimeout(() => frame.redraw(), remaining);
  timer.unref?.();
  return false;
}

/** Web's `jumpLabelByKey`: the shortcut of `thread.jump.N` on the Nth row, while the binding exists. */
function sidebarJumpLabels(
  memory: SidebarFilterMemory,
  frame: Frame,
  state: TuiAppState,
  rows: readonly SidebarRowRef[],
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  if (rows.length === 0) return labels;
  const keybindings = effectiveTuiKeybindings(state.resolvedKeybindings);
  if (!threadJumpHintsVisible(memory, frame, keybindings)) return labels;
  for (const [index, row] of rows.entries()) {
    const command = threadJumpCommandForIndex(index);
    if (command === null) break;
    const label = shortcutLabelForCommand(keybindings, command, { context: { isDesktop: true, modelPickerOpen: false } });
    if (label !== null) labels.set(row.key, label);
  }
  return labels;
}

/** The threads the search ranks: the sidebar's own, with the project's title (and the environment's, when there are several). */
const NO_OLDER_THREADS: readonly SidebarRawThread[] = [];

/** The shelf's loaded threads inside the sidebar's scope, the same array while neither changes. */
function scopedOlderThreads(
  memory: SidebarFilterMemory,
  threads: readonly SidebarRawThread[] | undefined,
  scope: ReadonlySet<string> | null,
): readonly SidebarRawThread[] {
  if (threads === undefined) return NO_OLDER_THREADS;
  const cached = memory.olderScoped;
  if (cached !== null && cached.source === threads && cached.scope === scope) return cached.result;
  const result = threads.filter(
    (thread) => scope == null || scope.size === 0 || scope.has(`${String(thread.environmentId)}:${String(thread.projectId)}`),
  );
  memory.olderScoped = { source: threads, scope, result };
  return result;
}

function sidebarSearchRows(
  memory: SidebarFilterMemory,
  state: TuiAppState,
  environments: readonly TuiEnvironmentSummary[],
  older: readonly SidebarRawThread[],
): readonly ThreadSearchRow[] {
  const cached = memory.searchRows;
  if (
    cached !== null &&
    cached.threads === state.threads &&
    cached.projects === state.projects &&
    cached.environments === environments &&
    cached.older === older
  ) {
    return cached.rows;
  }
  const multipleEnvironments = environments.length > 1;
  const projectTitleOf = (environmentId: string, projectId: string) =>
    state.projects.find((project) => project.id === projectId && project.environmentId === environmentId)?.title ??
    state.rawProjects?.find((project) => String(project.id) === projectId && String(project.environmentId) === environmentId)?.title ??
    null;
  const environmentLabelOf = (environmentId: string) =>
    multipleEnvironments ? (environments.find((environment) => environment.environmentId === environmentId)?.label ?? null) : null;
  const listed = new Set(state.threads.map((thread) => `${thread.environmentId}:${thread.id}`));
  // Web's `searchableThreads` hold Settled's older pages as far as the shelf has loaded them.
  const olderRows = older
    .filter((thread) => thread.archivedAt == null && !listed.has(`${String(thread.environmentId)}:${String(thread.id)}`))
    .map((thread) => ({
      ...thread,
      projectTitle: projectTitleOf(String(thread.environmentId), String(thread.projectId)),
      environmentLabel: environmentLabelOf(String(thread.environmentId)),
    }));
  const rows = [
    ...state.threads
      .filter((thread) => thread.archived !== true)
      .map((thread) => ({
        ...thread,
        projectTitle: projectTitleOf(thread.environmentId, thread.projectId),
        environmentLabel: environmentLabelOf(thread.environmentId),
      })),
    ...olderRows,
  ] as unknown as readonly ThreadSearchRow[];
  memory.searchRows = { threads: state.threads, projects: state.projects, environments, older, rows };
  return rows;
}

/**
 * What opening a result does besides opening the thread: a row listed for its messages opens find on the hit
 * (web's `findForMessageMatch(match, threadSearch.query)`, the query the match was found for).
 */
function searchResultFind(result: ThreadSearchResultEntry, matchedQuery: string): PendingThreadFind | null {
  return result.kind === "message" && result.message !== undefined ? findForMessageMatch(result.message, matchedQuery) : null;
}

/** Web's result rows: title matches first, then threads listed for their messages; or the line that says why there are none. */
function searchResultEntries(
  view: ThreadSearchView,
  state: TuiAppState,
  projects: readonly ProjectSummary[],
  older: readonly SidebarRawThread[],
): SidebarEntry[] {
  if (view.entries.length === 0) {
    const label = view.isPending
      ? "Searching thread messages…"
      : view.failed
        ? "Couldn't search thread messages"
        : "No threads found";
    return [{ kind: "empty", value: "empty:no-results", label, depth: 0 }];
  }
  const threadById = new Map<string, ThreadSummary>(state.threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread] as const));
  const olderById = new Map<string, SidebarRawThread>(older.map((thread) => [`${String(thread.environmentId)}:${String(thread.id)}`, thread] as const));
  return view.entries.flatMap((result): SidebarEntry[] => {
    const key: string = `${result.thread.environmentId}:${result.thread.id}`;
    const olderThread = olderById.get(key);
    const thread = threadById.get(key) ?? (olderThread === undefined ? undefined : projectThreadShellSummary(olderThread).summary);
    if (thread === undefined) return [];
    const project = projects.find((candidate) => candidate.id === thread.projectId && candidate.environmentId === thread.environmentId) ?? {
      id: thread.projectId,
      environmentId: thread.environmentId,
      title: result.thread.projectTitle ?? thread.projectId,
      threadIds: [thread.id],
    };
    const snippet = result.kind === "message" ? result.message?.snippet : undefined;
    const find = searchResultFind(result, view.serverQuery);
    return [{
      kind: "thread",
      value: `thread:${thread.id}`,
      label: thread.title,
      depth: 1,
      project,
      thread,
      rowVariant: "card",
      ...(snippet === undefined || snippet.length === 0 ? {} : { snippet }),
      ...(find === null ? {} : { find }),
    }];
  });
}

/** The rows the empty, focused search field lists in place of the threads; arrows reach `Clear search history` too. */
function recentSearchEntries(queries: readonly string[]): SidebarEntry[] {
  return [
    ...queries.map((query): SidebarEntry => ({ kind: "recent-search", value: `search:${query}`, label: query, depth: 0, query })),
    { kind: "recent-search", value: "search-clear", label: "Clear search history", depth: 0, query: null },
  ];
}

/** What the search field's keys reach: set on each draw, read when the key arrives. */
interface SearchFieldKeys {
  /** Esc: forgets the query, remembering it first (web's `clearThreadSearch`), or leaves the recent searches. */
  clear(): boolean;
  /** ArrowUp / ArrowDown: over the results, or over the recent searches. */
  move(direction: 1 | -1): boolean;
  /** Enter on a highlighted recent search. */
  submitRecent(index: number): void;
}

const searchFieldKeysInstalled = new WeakSet<object>();

/** `Input` has no key hook, so the field's own `edit` is wrapped once. */
function installSearchFieldKeys(api: { edit(key: Key): boolean }, keys: () => SearchFieldKeys | null): void {
  if (searchFieldKeysInstalled.has(api)) return;
  searchFieldKeysInstalled.add(api);
  const edit = api.edit;
  api.edit = (key) => {
    if (key.alone && !key.ctrl && !key.alt) {
      if (key.name === "escape" && keys()?.clear() === true) return true;
      if ((key.name === "up" || key.name === "down") && keys()?.move(key.name === "down" ? 1 : -1) === true) return true;
    }
    return edit(key);
  };
}

interface FooterNavItem {
  readonly id: "settings" | "back" | "history-back" | "history-forward" | WorkspaceViewKind;
  readonly view?: WorkspaceViewKind;
  /** Web's Go back / Go forward buttons: one step through the view history. */
  readonly history?: "back" | "forward";
  /** Nowhere to go: drawn dimmed, and a press does nothing. */
  readonly disabled?: boolean;
  readonly label: string;
  readonly buttonText: string;
  readonly active: boolean;
  /** The button's hit area spans the whole footer row. */
  readonly fullWidth?: boolean;
}

function footerNavItems(
  activeView: WorkspaceViewKind,
  canSwitchViews: boolean,
  history: ViewHistoryAvailability | undefined,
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
  if (history !== undefined) {
    const forwardIcon = icons.style === "nerd" ? "\uF061" : "→";
    items.push(
      { id: "history-back", history: "back", label: "Go back", buttonText: `[${backIcon}]`, active: false, disabled: !history.canGoBack },
      { id: "history-forward", history: "forward", label: "Go forward", buttonText: `[${forwardIcon}]`, active: false, disabled: !history.canGoForward },
    );
  }
  return items;
}

interface SidebarFooterNavProps extends RootProps {
  readonly activeView: WorkspaceViewKind;
  readonly canSwitchViews: boolean;
  readonly history: ViewHistoryAvailability | undefined;
  readonly styles: T3Styles;
  onNavigateHistory(direction: "back" | "forward"): void;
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
    items: () => footerNavItems(context.props().activeView, context.props().canSwitchViews, context.props().history),
    active: () => context.props().activeView,
    highlightedIndex: () => state.highlightedIndex,
    setHighlightedIndex: (index: number) => {
      state.highlightedIndex = index;
    },
    activate: (item: FooterNavItem) => {
      if (item.history !== undefined) {
        if (item.disabled !== true) context.props().onNavigateHistory(item.history);
      } else if (item.id === "settings") {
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
            : item.disabled === true
              ? list.props.styles.muted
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

interface SidebarProviderUpdatePillProps extends RootProps {
  readonly view: ProviderUpdateSidebarPillView;
  readonly styles: T3Styles;
  onOpen(): void;
  onDismiss(): void;
}

const PROVIDER_UPDATE_PILL_GLYPHS = { loading: "◌", success: "✓", warning: "↓", error: "!" } as const;
const PROVIDER_UPDATE_PILL_DISMISS = " ×";

/** Web's SidebarProviderUpdatePill: one row above the footer, Enter or a click opens Providers, × dismisses. */
const SidebarProviderUpdatePill = definePrimitive({
  name: "t3-sidebar-provider-update-pill",
  state: (_context: PrimitiveContext<SidebarProviderUpdatePillProps>) => ({}),
  api: (context) => ({ view: () => context.props().view }),
  slots: (slot, Root) => {
    const Pill = slot("pill", {
      focusable: true,
      keys: (key, pill) => {
        if (key.ctrl || key.alt || !key.alone) return false;
        if (key.name === "enter" || (key.name === "char" && key.text === " ")) {
          pill.props.onOpen();
          return true;
        }
        if (pill.props.view.dismissible === true && (key.name === "delete" || key.name === "backspace" || (key.name === "char" && key.text === "x"))) {
          pill.props.onDismiss();
          return true;
        }
        return false;
      },
      mouse: (key, pill) => {
        const mouse = key.mouse;
        if (!mouse || mouse.action !== "press" || mouse.button !== "left" || mouse.y !== pill.rect.y) return false;
        const dismissX = pill.rect.x + pill.rect.columns - widthOf(PROVIDER_UPDATE_PILL_DISMISS);
        if (pill.props.view.dismissible === true && mouse.x >= dismissX) pill.props.onDismiss();
        else pill.props.onOpen();
        return true;
      },
      draw: (pill) => {
        const { x, y, columns } = pill.rect;
        const { view, styles } = pill.props;
        const tone =
          view.tone === "error" ? styles.connection.error
          : view.tone === "warning" ? styles.approval
          : view.tone === "success" ? styles.connection.connected
          : styles.connection.pending;
        const dismissWidth = view.dismissible === true ? widthOf(PROVIDER_UPDATE_PILL_DISMISS) : 0;
        if (pill.focused) paint(pill.frame, pill.rect, styles.surfaces.pill.base);
        text(pill.frame, x, y, truncate(`${PROVIDER_UPDATE_PILL_GLYPHS[view.tone]} ${view.title}`, Math.max(0, columns - dismissWidth)), tone, pill.rect);
        if (dismissWidth > 0) text(pill.frame, x + columns - dismissWidth, y, PROVIDER_UPDATE_PILL_DISMISS, styles.muted, pill.rect);
      },
    });
    return { Root, Pill };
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
    entry.snippet === undefined ? "" : "snippet",
  ].join("\u0000");
}

function sidebarEntryRows(
  entry: SidebarEntry,
  props: Pick<SidebarListProps, "environments" | "rowLayout">,
  columns: number,
  graphics: boolean,
): number {
  if (entry.kind === "draft") return SIDEBAR_DRAFT_ROW_HEIGHT;
  if (entry.kind !== "thread") return 1;
  const rows = sidebarThreadVariantRows(
    entry.thread,
    entry.rowVariant,
    props.rowLayout,
    columns,
    sidebarCardContext(entry, props),
    graphics,
  );
  // A result listed for a message shows the matching text on a line of its own.
  return entry.snippet === undefined ? rows : rows + 1;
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
  /** The open draft: its row is the open one, as the open thread's. */
  activeDraftId: string | null;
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
  onSelectThread(threadId: string, projectId: string, find?: PendingThreadFind): void;
  onCreateThread(projectId: string): void;
  onToggleProject(projectId: string): void;
  onToggleSection(section: SidebarSectionKind): void;
  onShowMoreSettled(): void;
  onToggleFolderShowAll(folderKey: string): void;
  onEmptyAction(action: SidebarEmptyAction): void;
  onPickRecentSearch(query: string | null, frame?: Frame): void;
  onToggleSidebarMode(): void;
  onPinThread(thread: ThreadSummary): void;
  onSettleThread(thread: ThreadSummary): void;
  onArchiveThread(thread: ThreadSummary): void;
  onSnoozeThread(thread: ThreadSummary): void;
  onWakeThread(thread: ThreadSummary): void;
  /** Thread drag and the action sweep (`sidebarDrag.ts`). A drag reorders only in the inbox, with no search filtering the list. */
  drag: SidebarDragHolder;
  hover: SidebarHoverHolder;
  dragEnabled: boolean;
  /** Web's `sortableDisabled`, but for the rename: the row's environment is connected with its config loaded, and no drop is pending. */
  canDrag(threadId: string): boolean;
  onDropThread(drop: ThreadDropRequest): void;
  onMoveThread(threadId: string, direction: "up" | "down"): void;
  onSweepThreads(action: ThreadSweepAction, threadIds: readonly string[], section: string): void;
  onOpenThreadMenu(threadId: string, anchor: Rect, frame: Frame): void;
  onOpenProjectMenu(projectId: string, anchor: Rect, frame: Frame): void;
  /** Click, Enter or Space on a draft row: opens the draft. */
  onOpenDraft(draft: SidebarDraft): void;
  /** The row's `[x]` and the `delete` key. */
  onDiscardDraft(draft: SidebarDraft): void;
  onOpenDraftMenu(draftId: string, anchor: Rect, frame: Frame): void;
  /** The row's jump label (web's `jumpLabel`), by entry value. */
  jumpLabels: ReadonlyMap<string, string>;
  /** The search result the arrows moved to, drawn highlighted while focus is in the search field. */
  searchHighlight: string | null;
  rename: ReturnType<typeof threadRenameHandle>;
  /** `f`: opens the Projects scope popover, as clicking its button does. */
  onOpenProjectScope(frame: Frame): void;
  /** Folds or unfolds a thread group's heading. */
  onToggleGroup(section: SidebarSectionKind, groupId: string): void;
  onOpenGroupMenu(groupValue: string, anchor: Rect, frame: Frame): void;
  /** The selected threads' scoped keys, to draw their marks. */
  selectedThreadKeys: ReadonlySet<string>;
  /** `v` or Ctrl+click: toggles the thread into the selection (the open thread starts a new one). */
  onToggleSelect(threadKey: string, openThreadKey: string | null): void;
  /** Shift+up/down or Shift+click: extends the selection from its anchor to `threadKey`. */
  onRangeSelect(threadKey: string, orderedThreadKeys: readonly string[], openThreadKey: string | null): void;
  /** Esc in the list: clears the selection. False when there was none. */
  onClearSelection(): boolean;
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
  readonly reorderTransitions: Map<string, ReorderTransition>;
  readonly activeVisualRows: Map<string, { readonly y: number; readonly pulse: boolean }>;
  animTimer: ReturnType<typeof setTimeout> | null;
}

/** The key that opens a row's menu: `m` or `.`, and web's Shift+F10 (the terminal sends no ContextMenu key). */
function isMenuKey(key: Key): boolean {
  if (key.ctrl || key.alt) return false;
  if (key.name === "f10") return key.shift && key.alone;
  return key.name === "char" && key.alone && (key.text === "m" || key.text === ".");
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
      const searchHighlight = context.props().searchHighlight;
      if (searchHighlight !== null && all.includes(searchHighlight)) return searchHighlight;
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
      if (entry.kind === "group") {
        props.onToggleGroup(entry.outline.section, entry.outline.group.id);
      } else if (entry.kind === "section") {
        // An empty shelf has nothing to fold (web's `SidebarShelfHeader`).
        if (entry.count > 0) props.onToggleSection(entry.section);
      } else if (entry.kind === "recent-search") {
        props.onPickRecentSearch(entry.query, frame);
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
      } else if (entry.kind === "draft") {
        props.onOpenDraft(entry.draft);
      } else {
        props.onSelectProject(entry.project.id);
        props.onSelectThread(entry.thread.id, entry.project.id, entry.find);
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
    const threadKeyOf = (entry: Extract<SidebarEntry, { kind: "thread" }>) =>
      scopedThreadKeyOf(entry.thread.environmentId, entry.thread.id);
    /** The listed threads' keys in order: what a Shift range runs over. */
    function orderedThreadKeys(): string[] {
      return entries().flatMap((entry) => (entry.kind === "thread" ? [threadKeyOf(entry)] : []));
    }
    /** The open thread, when the list shows it: a new selection starts from it. */
    function openThreadKey(): string | null {
      const open = entries().find((entry) => entry.kind === "thread" && entry.thread.id === context.props().activeThreadId);
      return open?.kind === "thread" ? threadKeyOf(open) : null;
    }
    /** `shift+up` / `shift+down`: selects from the anchor to the next listed thread and moves the cursor there. */
    function extendSelection(direction: 1 | -1, from: string): boolean {
      const all = entries();
      const start = all.findIndex((entry) => entry.value === from);
      for (let index = start + direction; index >= 0 && index < all.length; index += direction) {
        const target = all[index];
        if (target?.kind !== "thread") continue;
        context.props().onRangeSelect(threadKeyOf(target), orderedThreadKeys(), openThreadKey());
        state.highlighted = target.value;
        state.follow = true;
        return true;
      }
      return true;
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
        props.rename.forgetPress();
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
        if (key.name === "escape" && props.drag.current !== null) {
          props.drag.current = null;
          return true;
        }
        const at = current();
        const currentEntry = entryOf(at);
        // One place up or down in Pinned or Active: the keyboard form of dragging a row.
        if (
          key.alt &&
          !key.ctrl &&
          !key.shift &&
          (key.name === "up" || key.name === "down") &&
          currentEntry?.kind === "thread" &&
          props.dragEnabled &&
          (currentEntry.section === "pinned" || currentEntry.section === "active")
        ) {
          props.onMoveThread(currentEntry.thread.id, key.name);
          part.state.follow = true;
          return true;
        }
        const plainChar = key.name === "char" && key.alone && !key.ctrl && !key.alt;
        // Selection: `v` toggles the row in, shift+up/down extend the range, Esc clears.
        if (plainChar && key.text === "v" && currentEntry?.kind === "thread") {
          props.onToggleSelect(threadKeyOf(currentEntry), openThreadKey());
          return true;
        }
        if (key.shift && !key.ctrl && !key.alt && (key.name === "up" || key.name === "down") && currentEntry?.kind === "thread") {
          return extendSelection(key.name === "down" ? 1 : -1, at);
        }
        if (key.name === "escape" && key.alone && props.onClearSelection()) return true;
        if (isMenuKey(key) && currentEntry?.kind === "group") {
          props.onOpenGroupMenu(currentEntry.value, currentAnchor(part, at), part.frame);
          return true;
        }
        if (plainChar && key.text === "g") {
          props.onToggleSidebarMode();
          return true;
        }
        if (plainChar && key.text === "f") {
          props.onOpenProjectScope(part.frame);
          return true;
        }
        if (isMenuKey(key) && currentEntry?.kind === "project") {
          props.onOpenProjectMenu(currentEntry.project.id, currentAnchor(part, at), part.frame);
          return true;
        }
        if (currentEntry?.kind === "draft") {
          if (isMenuKey(key)) {
            props.onOpenDraftMenu(currentEntry.draft.draftId, currentAnchor(part, at), part.frame);
            return true;
          }
          if (key.name === "delete" && key.alone) {
            props.onDiscardDraft(currentEntry.draft);
            return true;
          }
        }
        if (key.name === "f2" && !key.ctrl && !key.alt && !key.shift && currentEntry?.kind === "thread") {
          props.rename.start(currentEntry.thread, part.frame);
          return true;
        }
        if (plainChar && currentEntry?.kind === "thread" && runDirectThreadAction(key, currentEntry)) return true;
        if (isMenuKey(key) && currentEntry?.kind === "thread") {
          openThreadMenu(currentEntry, currentAnchor(part, at), part.frame);
          return true;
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
        if ((mouse.action === "drag" || mouse.action === "release") && item.props.drag.current !== null) {
          if (mouse.action === "drag") return dragOver(item.props.drag, item.value);
          const outcome = releaseDrag(item.props.drag, item.props.entries, item.value);
          if (outcome.kind === "drop") item.props.onDropThread(outcome.request);
          else if (outcome.kind === "sweep") item.props.onSweepThreads(outcome.action, outcome.threadIds, outcome.section);
          else if (outcome.kind === "click" && outcome.drag.kind === "reorder") {
            item.state.highlighted = item.value;
            item.state.follow = true;
            item.api.activate(item.value, key, logicalRectFor(item, item.value), item.frame);
          } else if (outcome.kind === "click") {
            const pressed = item.props.entries.find((candidate) => candidate.value === item.value);
            if (pressed?.kind === "thread") {
              if (outcome.drag.kind === "sweep" && outcome.drag.action === "unsnooze") item.props.onWakeThread(pressed.thread);
              else item.props.onSettleThread(pressed.thread);
            }
          }
          return true;
        }
        if (mouse.action === "move") {
          const hover = item.props.hover;
          if (hover.current?.value !== item.value) {
            hover.current = { value: item.value, rect: item.rect };
            item.frame.redraw();
          }
          return false;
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
          !trapCovers(item.frame) &&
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
              // Settle, Un-settle and Wake start a sweep: released on the same row they are the plain click.
              else pressQuickAction(item.props.drag, entry, quick.id === "wake" ? "unsnooze" : quick.id === "unsettle" ? "unsettle" : "settle");
              return true;
            }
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
        if (
          entry.kind === "thread" &&
          mouse.button === "left" &&
          topVisible &&
          mouse.y === logical.y + sidebarThreadTitleRowOffset(entry.thread, item.props.rowLayout, logical.columns, sidebarCardContext(entry, item.props), entry.rowVariant, item.frame.graphics) &&
          item.props.rename.pressTitle(entry.thread, item.frame)
        ) {
          return true;
        }
        if (mouse.button === "right" && entry.kind === "thread") {
          item.state.highlighted = item.value;
          item.props.onOpenThreadMenu(entry.thread.id, logical, item.frame);
          return true;
        }
        if (entry.kind === "draft" && topVisible) {
          if (mouse.button === "right") {
            item.state.highlighted = item.value;
            item.props.onOpenDraftMenu(entry.draft.draftId, logical, item.frame);
            return true;
          }
          const discard = sidebarDraftDiscardRect(logical);
          if (
            mouse.button === "left" &&
            (hovered || selected || entry.draft.draftId === item.props.activeDraftId) &&
            mouse.y === discard.y &&
            mouse.x >= discard.x &&
            mouse.x < discard.x + discard.columns
          ) {
            item.props.onDiscardDraft(entry.draft);
            return true;
          }
        }
        if (entry.kind === "group" && topVisible && (mouse.button === "right" || (mouse.button === "left" && (hovered || selected) && groupTriggerHit(logical, mouse.x)))) {
          item.state.highlighted = item.value;
          item.props.onOpenGroupMenu(entry.value, logical, item.frame);
          return true;
        }
        // Ctrl+click toggles a thread into the selection and Shift+click extends it (web's `handleThreadClick`).
        if (entry.kind === "thread" && mouse.button === "left" && topVisible && (key.ctrl || key.shift)) {
          const keys = item.props.entries.flatMap((candidate) =>
            candidate.kind === "thread" ? [scopedThreadKeyOf(candidate.thread.environmentId, candidate.thread.id)] : [],
          );
          const open = item.props.entries.find((candidate) => candidate.kind === "thread" && candidate.thread.id === item.props.activeThreadId);
          const openKey = open?.kind === "thread" ? scopedThreadKeyOf(open.thread.environmentId, open.thread.id) : null;
          const threadKey = scopedThreadKeyOf(entry.thread.environmentId, entry.thread.id);
          item.state.highlighted = item.value;
          if (key.ctrl) item.props.onToggleSelect(threadKey, openKey);
          else item.props.onRangeSelect(threadKey, keys, openKey);
          return true;
        }
        // The press is the start of a drag: opening the thread waits for the release, as web's click does.
        if (
          mouse.button === "left" &&
          item.props.dragEnabled &&
          entry.kind === "thread" &&
          !item.props.rename.isRenaming(entry.thread.id) &&
          item.props.canDrag(entry.thread.id) &&
          pressThreadRow(item.props.drag, entry)
        ) {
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
          (entry.kind === "thread" && entry.thread.id === item.props.activeThreadId) ||
          (entry.kind === "draft" && entry.draft.draftId === item.props.activeDraftId);
        const hovered =
          item.props.disableHover !== true &&
          !trapCovers(item.frame) &&
          item.frame.mouse &&
          item.frame.pointer.x >= x &&
          item.frame.pointer.x < x + columns &&
          item.frame.pointer.y >= y &&
          item.frame.pointer.y < y + drawRect.rows &&
          item.frame.pointer.y >= item.props.viewport.y &&
          item.frame.pointer.y < item.props.viewport.y + item.props.viewport.rows;
        const pulsed = visual?.pulse === true;
        const dragMark = dragMarkFor(item.props.drag.current, item.props.entries, item.value);
        // The arrows move the result's highlight while focus stays in the search field.
        const focusedHighlight = highlighted && (item.focusWithin || item.props.searchHighlight !== null);
        const surface = focusedHighlight
          ? styles.surfaces.popoverSelected
          : active || hovered || pulsed || dragMark !== null
            ? styles.surfaces.pill
            : null;
        const surfaceBase = surface?.base ?? styles.pane;
        const surfaceText = surface?.text ?? styles.sidebarProject;
        const surfaceMuted = surface?.muted ?? styles.muted;
        const surfaceAccent = surface?.accent ?? styles.accent;
        const surfaceMatch = surface?.match ?? styles.sidebarMatch;
        const clip = item.props.viewport;
        if (entry.kind === "group") {
          drawSidebarGroupHeading(item.frame, drawRect, { entry, styles, selected: highlighted && item.focusWithin, hovered, clip });
          return;
        }
        // A drop target takes a bar down its left edge and names the verb a drop applies; swept rows name theirs.
        const drawDragMark = () => {
          if (dragMark === null) return;
          if (dragMark.target) {
            for (let row = 0; row < drawRect.rows; row += 1) text(item.frame, x, y + row, "▌", styles.accent, clip);
          }
          if (dragMark.verb !== null) {
            const label = ` ${dragMark.verb} `;
            // A card's first line carries its status, time and buttons; the title's line has room at its right.
            text(item.frame, x + columns - widthOf(label) - 1, drawRect.rows > 1 ? y + 1 : y, label, styles.accent, clip);
          }
        };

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
          // Web's folder header marks a pinned project after its name; a folded folder's dot follows.
          const nameEndX = textX + widthOf(titlePrefix) + widthOf(project.title) + 1;
          const pinned = boringFolder && project.pinned === true && nameEndX < x + columns - tailWidth;
          if (pinned) text(item.frame, nameEndX, y, icons.pin, surfaceMuted, clip);
          if (collapsed && entry.threadCount > 0) {
            const threads = item.props.projectThreadsByKey.get(entry.value) ?? [];
            const statuses = new Set(threads.map(resolveSidebarThreadStatus));
            const dot = statuses.has("input") || statuses.has("action") || statuses.has("approval") || statuses.has("request") || statuses.has("limited")
              ? (surface?.accent ?? styles.status.waiting_input)
              : statuses.has("failed")
                ? (surface?.danger ?? styles.status.error)
                : threads.some((thread) => thread.unseenCompletion === true)
                  ? (surface?.success ?? styles.status.settled)
                  : statuses.has("working") || statuses.has("preparing")
                    ? (surface?.accent ?? styles.status.working)
                    : null;
            if (dot !== null) {
              const dotX = Math.min(x + columns - tailWidth - 1, nameEndX + (pinned ? widthOf(icons.pin) + 1 : 0));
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
          const chevron = entry.count === 0 ? "" : `${entry.expanded ? icons.folderOpen : icons.folder} `;
          const shown = truncate(`${chevron}${entry.label}`, Math.max(0, columns - 2));
          drawMatches(item.frame, x + 1, y, shown, item.props.query, style, clip, surfaceMatch);
          // The count trails the label as muted text, as the web's `CollapsibleSectionHeader` accessory.
          const countX = x + 1 + widthOf(shown) + 2;
          // The boundaries a drag shows name their section and count nothing.
          if (countX < x + columns - 1 && !entry.value.startsWith("drag:")) {
            text(item.frame, countX, y, truncate(String(entry.count), x + columns - 1 - countX), surfaceMuted, clip);
          }
          drawDragMark();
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
        if (entry.kind === "recent-search") {
          paint(item.frame, { x, y, columns, rows: 1 }, surfaceBase);
          const label = entry.query === null ? `[${entry.label}]` : `${icons.search} ${entry.label}`;
          text(item.frame, x + 2, y, truncate(label, Math.max(0, columns - 3)), entry.query === null ? surfaceMuted : surfaceText, clip);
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

        if (entry.kind === "draft") {
          drawSidebarDraftRow(item.frame, drawRect, {
            draft: entry.draft,
            styles,
            surface,
            showDiscard: active || hovered || focusedHighlight,
            active,
            clip,
          });
          const label = item.props.jumpLabels.get(entry.value);
          if (label !== undefined) {
            drawSidebarJumpLabel(item.frame, drawRect, label, { styles, surface, triggerShown: active || hovered || focusedHighlight, clip });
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
          focusWithin: item.focusWithin || item.props.searchHighlight !== null,
          ...(item.props.disableHover === true ? { disableHover: true } : {}),
          clip,
          variant: entry.rowVariant,
        });
        drawDragMark();
        const jumpLabel = item.props.jumpLabels.get(entry.value);
        if (jumpLabel !== undefined) {
          drawSidebarJumpLabel(item.frame, drawRect, jumpLabel, { styles, surface, triggerShown: active || hovered || focusedHighlight, clip });
        }
        if (entry.snippet !== undefined && drawRect.rows >= 2) {
          drawMatches(item.frame, x + 3, y + drawRect.rows - 1, truncate(entry.snippet, Math.max(0, columns - 4)), item.props.query, surfaceMuted, clip, surfaceMatch);
        }
        if (item.props.selectedThreadKeys.has(scopedThreadKeyOf(entry.thread.environmentId, entry.thread.id)) && y >= clip.y && y < clip.y + clip.rows) {
          text(item.frame, x, y, "✓", surfaceAccent, clip);
        }
        if (item.props.rename.isRenaming(entry.thread.id)) {
          const titleRow = sidebarThreadTitleRowOffset(entry.thread, item.props.rowLayout, drawRect.columns, sidebarCardContext(entry, item.props), entry.rowVariant, item.frame.graphics);
          drawThreadRenameEditor(item.frame, { ...drawRect, y: drawRect.y + titleRow }, item.props.rename, styles, clip);
        }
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
  /** Any checkout of the project's group is pinned. */
  readonly pinned?: boolean;
  /** Every checkout may be pinned: operate scope and `projectOrganization` (web's `canPinProjectGroup`). */
  readonly canPin?: boolean;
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
  /** The row's pin button, and the `thread.pin` chord on the highlighted row (web's `toggleProjectGroupPin`). */
  onTogglePin?(project: ProjectScopeItem): void;
  /** The row's settings button and its right-click (web's `onOpenProjectSettings`). */
  onProjectSettings?(project: ProjectScopeItem): void;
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
            // Web's shift+click: the search field would take Shift+Enter as a plain Enter, so the chord is caught before it.
            shortcuts.registerDrawn(
              popover.frame,
              {},
              {
                capture: true,
                onKeyDown: (key) => {
                  if (key.name !== "enter" || !key.shift || key.ctrl || key.alt) return false;
                  const project = popover.state.addHighlighted ? undefined : filteredProjects[highlighted - 1];
                  if (project === undefined) return false;
                  props.onToggleScope(project.key);
                  popover.frame.redraw();
                  return true;
                },
              },
            );
            // Web's `isProjectPinShortcut`: the thread pin chord pins the highlighted project, even from the search field.
            shortcuts.registerDrawn(popover.frame, {
              "thread.pin": () => {
                const highlightedProject = popover.state.addHighlighted ? undefined : filteredProjects[highlighted - 1];
                if (highlightedProject === undefined || highlightedProject.canPin !== true || props.onTogglePin === undefined) return false;
                props.onTogglePin(highlightedProject);
                return true;
              },
            });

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
              // Web's `ProjectRowActions`: a pinned project always shows its pin, an unpinned one only when highlighted.
              const showPin = project.canPin === true && props.onTogglePin !== undefined && (project.pinned === true || isHighlighted);
              const showSettings = isHighlighted && props.onProjectSettings !== undefined;
              const settingsX = body.x + body.columns - 2;
              const pinX = showSettings ? settingsX - 2 : settingsX;
              const titleX = iconX + iconWidth + (iconWidth > 0 ? 1 : 0);
              const reserved = (showPin ? 2 : 0) + (showSettings ? 2 : 0);
              const titleWidth = Math.max(0, body.x + body.columns - titleX - 1 - reserved);
              if (titleWidth > 0) {
                text(popover.frame, titleX, rowY, truncate(project.title, titleWidth), rowSurface.text, rowRect);
              }
              if (showPin) text(popover.frame, pinX, rowY, icons.pin, project.pinned === true ? rowSurface.accent : rowSurface.muted, rowRect);
              if (showSettings) text(popover.frame, settingsX, rowY, icons.settings, rowSurface.muted, rowRect);
              SidebarMouseArea.Root(
                popover.frame,
                {
                  id: `t3-sidebar-project-scope-item-${projectIndex}`,
                  label: project.title,
                  onMouse: (key, _areaRect, areaFrame) => {
                    const mouse = key.mouse;
                    if (!mouse || mouse.action !== "press") return false;
                    if (mouse.button === "right" && props.onProjectSettings !== undefined) {
                      popover.api.close(areaFrame);
                      props.onProjectSettings(project);
                      return true;
                    }
                    if (mouse.button !== "left") return false;
                    if (mouse.x < body.x + 4) {
                      props.onToggleScope(project.key);
                      popover.frame.redraw();
                      return true;
                    }
                    if (showSettings && mouse.x === settingsX) {
                      popover.api.close(areaFrame);
                      props.onProjectSettings?.(project);
                      return true;
                    }
                    if (showPin && mouse.x === pinX) {
                      props.onTogglePin?.(project);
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
  /** The unsent drafts the host keeps; without it no draft row is listed. */
  readonly drafts?: SidebarDraftsHost;
  /** Serves the search's message matches; without it the search ranks titles only. */
  readonly threadSearch?: SidebarSearchHost;
  /** Where the search's remembered queries live; they are kept in memory when omitted. */
  readonly searchHistory?: SearchQueryHistory;
  /** Where the folded thread groups live; they are kept in memory when omitted. */
  readonly collapsedGroups?: CollapsedGroups;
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
    sidebarMemory.searchHistory ??= integration.searchHistory ?? createMemorySearchQueryHistory();
    sidebarMemory.collapsedGroups ??= integration.collapsedGroups ?? createMemoryCollapsedGroups();
    const collapsedGroups = sidebarMemory.collapsedGroups;
    const hovered = sidebarMemory.hover.current;
    if (hovered !== null && !insideRect(hovered.rect, frame.pointer.x, frame.pointer.y)) sidebarMemory.hover.current = null;
    // The jump and traversal keys open a row through the sidebar, as web's `navigateToThread` / `navigateToDraft`.
    const navigations = state.sidebarNavigations ?? 0;
    if (sidebarMemory.navigationCount !== navigations) {
      if (sidebarMemory.navigationCount !== null) sidebarMemory.selection.clearSelection();
      sidebarMemory.navigationCount = navigations;
    }
    if (sidebarMemory.search === null || sidebarMemory.searchHost !== integration.threadSearch) {
      sidebarMemory.search?.dispose();
      sidebarMemory.searchHost = integration.threadSearch;
      sidebarMemory.search = createSidebarSearch({
        ...(integration.threadSearch === undefined ? {} : { host: integration.threadSearch }),
        onChange: () => frame.redraw(),
      });
    }
    if (!sidebarMemory.followsInboxReturns) {
      sidebarMemory.followsInboxReturns = true;
      sharedInboxReturnTracker.subscribe(() => frame.redraw());
    }
    const searchHistory = sidebarMemory.searchHistory;
    const sidebarSearch = sidebarMemory.search;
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

    // A drag goes on after the pointer leaves the rows: off the rows it has no target, and its release drops nothing.
    // Drawn before the list, so the rows take their own events first.
    SidebarMouseArea.Root(
      frame,
      {
        id: "t3-sidebar-drag-capture",
        label: "Sidebar drag",
        onMouse: (key) => {
          const mouse = key.mouse;
          if (mouse?.action === "move") {
            const hovered = sidebarMemory.hover.current;
            if (hovered !== null && !insideRect(hovered.rect, mouse.x, mouse.y)) {
              sidebarMemory.hover.current = null;
              frame.redraw();
            }
            return false;
          }
          if (sidebarMemory.drag.current === null || (mouse?.action !== "drag" && mouse?.action !== "release")) return false;
          if (mouse.action === "drag") return dragOver(sidebarMemory.drag, null);
          sidebarMemory.drag.current = null;
          return true;
        },
      },
      (capture) => SidebarMouseArea.Area(capture, frame.rect, null, { value: "drag", label: "Sidebar drag" }),
    );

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
          ...(summary?.pinned === undefined ? {} : { pinned: summary.pinned }),
          ...(summary?.canPin === undefined ? {} : { canPin: summary.canPin }),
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
          ...(project.pinned === undefined ? {} : { pinned: project.pinned }),
          ...(project.canPin === undefined ? {} : { canPin: project.canPin }),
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
    /** Web's `selectThreadSearchResult`: the query is remembered and the thread opens. */
    const openSearchResult = (result: ThreadSearchResultEntry, searchQuery: string) => {
      searchHistory.remember(searchQuery);
      if (result.thread.projectId !== undefined) actions.selectProject(String(result.thread.projectId));
      // A search result opens through the sidebar's `navigateToThread`: the selection ends.
      sidebarMemory.selection.clearSelection();
      actions.selectThread(result.thread.id);
      const find = searchResultFind(result, sidebarSearch.view().serverQuery);
      if (find !== null) actions.openThreadFindOnQuery?.(result.thread.id, find);
      frame.focused = "t3-sidebar-list/content";
    };
    /** Enter in the field opens the highlighted result; with none, web only remembers the query. */
    const submitSearch = (value: string) => {
      const result = sidebarSearch.highlighted();
      if (result === null) searchHistory.remember(value);
      else openSearchResult(result, value);
    };
    let draftsListed: readonly SidebarDraft[] = [];
    // A selection made under one scope can hold threads the next scope hides (web's `setProjectScopeKeys`).
    const endSelection = () => sidebarMemory.selection.clearSelection();
    const clearScope = () => {
      endSelection();
      if (actions.clearProjectScope) {
        actions.clearProjectScope();
      } else {
        sidebarMemory.localProjectScope = null;
        frame.redraw();
      }
    };
    const setSingleScope = (projectKey: string) => {
      endSelection();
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
    // Project summaries for the project context menu and the thread menu's `Copy path`.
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
        ...(actions.pinProject === undefined
          ? {}
          : { onTogglePin: (project: ProjectScopeItem) => actions.pinProject?.(project.id, project.pinned !== true) }),
        ...(actions.openProjectSettings === undefined
          ? {}
          : { onProjectSettings: (project: ProjectScopeItem) => actions.openProjectSettings?.(project.id) }),
        onToggleScope: (projectKey) => {
          endSelection();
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
        onSubmit: (value) => {
          const picked = sidebarMemory.recentSearchIndex;
          if (value.trim().length === 0 && picked >= 0) sidebarMemory.searchKeys?.submitRecent(picked);
          else submitSearch(value);
        },
      },
      (input) => {
        installSearchFieldKeys(input.api, () => sidebarMemory.searchKeys);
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
          cachedModel.inboxReturnsVersion === sharedInboxReturnTracker.getSnapshot() &&
          cachedModel.rawProjects === state.rawProjects &&
          cachedModel.rawThreadShells === state.rawThreadShells &&
          cachedModel.pendingThreadOrder === state.pendingThreadOrder &&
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
            inboxReturnsVersion: sharedInboxReturnTracker.getSnapshot(),
            pendingThreadOrder: state.pendingThreadOrder,
            model: sidebarModel,
          };
        }
        const useLegacyProjectTree =
          sidebarModel.mode === "projects" && sidebarModel.usesLegacyProjectRows;
        const folderMultiline = state.clientSettings?.boringSidebarMultilineRows === true;
        // Web: a query that is not blank replaces the list with the search's results.
        const searching = query.trim().length > 0;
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
                    collapsedProjectIds: sidebarMemory.collapsedProjectIds,
                  })
                : flattenSidebarModelEntries(sidebarModel, {
                    collapsedProjectKeys: sidebarMemory.collapsedProjectIds,
                    showAllFolderKeys: sidebarMemory.showAllFolderKeys,
                    activeThreadId: state.activeThreadId,
                    folderMultiline,
                    toggledGroupKeys: new Set(collapsedGroups.ids()),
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
        // Draft rows sit above the threads (web's `SidebarDraftBlock`); a search hides them.
        const draftsHost = integration.drafts;
        const scopedProjectKeys = effectiveScope !== null && effectiveScope.size > 0 ? effectiveScope : null;
        draftsListed = draftsHost === undefined || searching
          ? []
          : sidebarMemory.drafts.list({
              source: draftsHost.source(state),
              scopedProjectKeys,
              routeDraftId: state.activeDraft?.draftId ?? null,
            });
        const listedEntries = composeDraftEntries(sidebarMemory, draftsListed, allEntries);
        // The order the rows are drawn in is what the jump chords, `thread.previous` / `thread.next` and the labels follow.
        const rowOrder = sidebarRowRefs(listedEntries);
        publishSidebarRowOrder(actions, rowOrder);
        const jumpLabels = sidebarJumpLabels(sidebarMemory, frame, state, searching ? [] : rowOrder);
        // What the Settled shelf has loaded beyond the shell list's first page (web's older settled pages).
        const loadedOlderThreads = scopedOlderThreads(sidebarMemory, olderSettledShelf?.threads, effectiveScope);
        const searchRows = sidebarSearchRows(sidebarMemory, scopedState, state.environments ?? [], loadedOlderThreads);
        sidebarSearch.sync({
          query: searching ? query : "",
          threads: searchRows,
          environmentIds: [
            ...new Set(
              (scopedState.environments ?? []).length > 0
                ? (scopedState.environments ?? []).map((environment) => environment.environmentId)
                : scopedState.threads.map((thread) => thread.environmentId),
            ),
          ],
          scopedProjectKeys,
          openThreadKey: (() => {
            const open = scopedState.threads.find((thread) => thread.id === state.activeThreadId);
            return open === undefined ? null : scopedThreadKeyOf(open.environmentId, open.id);
          })(),
        });
        const searchView = searching ? sidebarSearch.view() : null;
        const searchFieldFocus = `${input.core.id}/field`;
        const remembered = searching || frame.focused !== searchFieldFocus ? [] : searchHistory.queries();
        const recents = remembered.length === 0 ? null : recentSearchEntries(remembered);
        if (recents === null) sidebarMemory.recentSearchIndex = -1;
        const entries = searchView !== null
          ? searchResultEntries(searchView, scopedState, menuProjects, loadedOlderThreads)
          : (recents ?? listedEntries);
        const searchHighlight = searchView !== null
          ? (searchView.entries.length > 0 ? (entries[searchView.highlightedIndex]?.value ?? null) : null)
          : (recents?.[sidebarMemory.recentSearchIndex]?.value ?? null);
        const pickRecentSearch = (picked: string | null, at: Frame = frame) => {
          if (picked === null) searchHistory.clear();
          input.api.setValue(picked ?? "");
          at.focused = searchFieldFocus;
          at.redraw();
        };
        sidebarMemory.searchKeys = {
          clear: () => {
            if (recents !== null) {
              frame.focused = "t3-sidebar-list/content";
              frame.redraw();
              return true;
            }
            const had = input.api.clear();
            if (had) searchHistory.remember(query);
            return had;
          },
          move: (direction) => {
            if (searching) return sidebarSearch.move(direction);
            if (recents === null) return false;
            const at = sidebarMemory.recentSearchIndex;
            const from = at < 0 && direction < 0 ? 0 : at;
            sidebarMemory.recentSearchIndex = (from + direction + recents.length) % recents.length;
            frame.redraw();
            return true;
          },
          submitRecent: (index) => {
            const entry = recents?.[index];
            if (entry?.kind === "recent-search") pickRecentSearch(entry.query);
          },
        };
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
        // Web's undo notice sits above the list, so the list starts a row lower while it shows.
        const undoNotice = hasFooter ? (state.threadUndoNotice ?? null) : null;
        // Web's `Show all projects` chip under the header while the list is scoped to projects.
        const scopeChip = scopedTitles.length > 0 && !showEmpty ? scopedTitles.join(", ") : null;
        const noticeY = separatorY + 1 + (scopeChip === null ? 0 : 1);
        const listY = noticeY + (undoNotice === null ? 0 : 1);
        if (scopeChip !== null) {
          const chipRect = { x: inner.x, y: separatorY + 1, columns: inner.columns, rows: 1 };
          text(frame, chipRect.x + 1, chipRect.y, `${truncate(scopeChip, Math.max(0, chipRect.columns - 5))} ${icons.close}`, styles.accent, inner);
          SidebarMouseArea.Root(
            frame,
            {
              id: "t3-sidebar-scope-clear",
              label: "Show all projects",
              onMouse: (key) => {
                if (key.mouse?.action !== "press" || key.mouse.button !== "left") return false;
                clearScope();
                return true;
              },
            },
            (area) => SidebarMouseArea.Area(area, chipRect, null, { value: "scope-clear", label: "Show all projects" }),
          );
        }
        if (undoNotice !== null) {
          renderThreadUndoNotice(frame, { x: inner.x, y: noticeY, columns: inner.columns, rows: 1 }, undoNotice, styles, () => {
            actions.undoThreadAction?.();
          });
        }
        // Web's provider update pill sits above the footer; a short pane keeps the list instead.
        const providerUpdatePill = hasFooter && inner.rows >= 8 ? (state.providerUpdates?.pill ?? null) : null;
        const pillY = footerRuleY - 1;
        // Web's clone progress toasts: one line per unfinished clone above the footer, and above the update pill.
        const cloneRows = hasFooter && inner.rows >= 8 ? visibleCloneRows(state.projectClones ?? []).slice(0, 3) : [];
        const cloneTopY = footerRuleY - (providerUpdatePill === null ? 0 : 1) - cloneRows.length;
        const listRows = Math.max(0, (hasFooter ? cloneTopY : inner.y + inner.rows) - listY);
        const rowLayout = resolveSidebarThreadCardLayout(effectiveSidebarRowLayout(state.clientSettings, state.serverConfig ?? null));
        // Thread groups (the heading menu) and the multi-selection (the bulk menu).
        const threadGroupMenuOption = (threadId: string) => {
          const shell = (state.rawThreadShells ?? []).find((candidate) => String(candidate.id) === threadId);
          const groups = shell === undefined
            ? null
            : joinableGroups([shell], state.rawThreadShells ?? [], (environmentId) => actions.threadGroupsEnabled?.(environmentId) === true);
          return groups === null || shell === undefined ? {} : { groupMenu: { current: shell.group ?? null, groups } };
        };
        const selection = sidebarMemory.selection;
        const rawShells = state.rawThreadShells ?? [];
        const groupsEnabled = (environmentId: string) => actions.threadGroupsEnabled?.(environmentId) === true;
        const listedThreadKeys = () =>
          new Set(entries.flatMap((entry) => (entry.kind === "thread" ? [scopedThreadKeyOf(entry.thread.environmentId, entry.thread.id)] : [])));
        /** The selected threads that are still listed: web's bulk menu acts on `threadByKey` rows only. */
        const selectedShells = () => {
          const selected = selection.state().selectedThreadKeys;
          const listed = listedThreadKeys();
          return rawShells.filter((shell) => {
            const key = shellThreadKey(shell);
            return selected.has(key) && listed.has(key) && shell.archivedAt === null;
          });
        };
        const groupMenuItems = (value: string) => {
          const entry = entries.find((candidate) => candidate.kind === "group" && candidate.value === value);
          if (entry?.kind !== "group") return [];
          const { outline } = entry;
          const groupId = outline.group.id;
          const memberIds = outline.members.map((member) => String(member.id));
          const pinTargetIds = T3State.ThreadGroupsState.threadGroupPinTargets(
            { section: outline.section, groupId },
            outline.members,
            T3State.ThreadGroupsState.pinnedThreadsByGroup(rawShells),
          ).map((t) => String(t.id));
          const destinations = T3State.ThreadGroupsState.threadGroupDestinations({
            members: rawShells.filter((t) => t.group?.id === groupId && t.archivedAt === null),
            projectLabel: (ref) => {
              const project = state.rawProjects?.find((p) => p.environmentId === ref.environmentId && p.id === ref.projectId);
              const environment = state.environments?.find((candidate) => candidate.environmentId === ref.environmentId);
              return project !== undefined &&
                project.archivedAt == null &&
                environment?.phase === "connected" &&
                environment.orchestrationOperateAllowed === true &&
                groupsEnabled(ref.environmentId)
                ? project.title
                : null;
            },
            environmentLabel: (environmentId) => state.environments?.find((candidate) => candidate.environmentId === environmentId)?.label ?? null,
          });
          return buildSidebarGroupMenuItems({ outline, memberIds, pinTargetIds, destinations, now: new Date().toISOString() }, actions);
        };
        const bulkMenuItems = () => {
          const selected = selectedShells();
          return buildSidebarBulkMenuItems(
            {
              selected,
              groups: joinableGroups(selected, rawShells, groupsEnabled),
              now: new Date().toISOString(),
              clearSelection: () => {
                selection.clearSelection();
                frame.redraw();
              },
              afterDelete: (deleted) => {
                const keys = [...selection.state().selectedThreadKeys];
                selection.removeFromSelection(
                  getThreadKeysToDeselectAfterDelete(keys, deleted, (key) => rawShells.some((shell) => shellThreadKey(shell) === key)),
                );
                frame.redraw();
              },
            },
            actions,
          );
        };
        const threadRename = threadRenameHandle(sidebarMemory.rename, {
          rename: (threadId, title) => actions.renameThread?.(threadId, title),
          listFocusId: "t3-sidebar-list/content",
        });
        // A drag shows the Pinned and Active boundaries as rows, and an empty section's placeholder.
        const listEntries = withDragBoundaries(entries, sidebarMemory.drag.current);
        SidebarList.Root(
          frame,
          {
            id: "t3-sidebar-list",
            label: "Projects and threads",
            entries: listEntries,
            query,
            activeProjectId: state.activeProjectId,
            activeThreadId: state.activeThreadId,
            activeDraftId: state.activeDraft?.draftId ?? null,
            jumpLabels,
            searchHighlight,
            onOpenDraft: (draft) => {
              // A draft row opens through the sidebar's `navigateToDraft`: the selection ends.
              sidebarMemory.selection.clearSelection();
              actions.setActiveDraft?.(draft.view);
            },
            onDiscardDraft: (draft) => draftsHost?.discard(draft.draftId),
            onOpenDraftMenu: (draftId, anchor, menuFrame) => {
              const draft = draftsListed.find((candidate) => candidate.draftId === draftId);
              if (draft === undefined || draftsHost === undefined) return;
              menuApi?.openItems(buildSidebarDraftMenuItems(draft, actions, () => draftsHost.discard(draftId)), anchor, menuFrame);
            },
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
            onSelectThread: (threadId, _projectId, find) => {
              // Opening a thread ends the selection, as web's `navigateToThread`.
              selection.clearSelection();
              if (searching) searchHistory.remember(query);
              actions.selectThread(threadId);
              if (find !== undefined) actions.openThreadFindOnQuery?.(threadId, find);
            },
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
            onPickRecentSearch: pickRecentSearch,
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
            onPinThread: (thread) => togglePinWithConfirm(state.clientSettings, actions, thread),
            onSettleThread: (thread) => actions.settleThread?.(thread.id, thread.status !== "settled"),
            onArchiveThread: (thread) => {
              // A running thread cannot be archived: skip the question and let the action say why.
              const running = actions.threadMenuContext?.(thread.id)?.isRunning === true;
              if (!running && thread.archived !== true && state.clientSettings?.confirmThreadArchive === true && actions.confirmThreadOperation) {
                actions.confirmThreadOperation(thread.id, "archive");
              } else {
                actions.archiveThread?.(thread.id, thread.archived !== true);
              }
            },
            onSnoozeThread: (thread) => actions.openSnoozeMenu?.(thread.id),
            onWakeThread: (thread) => actions.unsnoozeThread?.(thread.id),
            drag: sidebarMemory.drag,
            hover: sidebarMemory.hover,
            dragEnabled: actions.dropThread !== undefined && sidebarModel.mode === "inbox" && !useLegacyProjectTree && !searching,
            canDrag: (threadId) => actions.isThreadDraggable?.(threadId) ?? true,
            onDropThread: (drop) => actions.dropThread?.(drop),
            onMoveThread: (threadId, direction) => actions.moveThread?.(threadId, direction),
            onSweepThreads: (action, threadIds, section) => actions.sweepThreads?.(action, threadIds, section),
            onOpenThreadMenu: (threadId, anchor, menuFrame) => {
              // A selected row opens the bulk menu over the selection; any other row its own menu.
              const shell = rawShells.find((candidate) => String(candidate.id) === threadId);
              if (shell !== undefined && selection.hasSelection() && selection.state().selectedThreadKeys.has(shellThreadKey(shell))) {
                menuApi?.openBulk(anchor, menuFrame);
              } else {
                menuApi?.open(threadId, anchor, menuFrame);
              }
            },
            onOpenProjectMenu: (projectId, anchor, menuFrame) => {
              menuApi?.openProject(projectId, anchor, menuFrame);
            },
            rename: threadRename,
            onOpenProjectScope: (scopeFrame) => {
              if (scopeRect !== null) scopePopoverApi?.open(scopeRect, scopeFrame);
            },
            onToggleGroup: (section, groupId) => {
              collapsedGroups.save(T3State.ThreadGroupsState.toggleThreadGroupCollapse(collapsedGroups.ids(), section, groupId));
              sidebarMemory.collapsedProjectVersion += 1;
              frame.redraw();
            },
            onOpenGroupMenu: (groupValue, anchor, menuFrame) => menuApi?.openGroup(groupValue, anchor, menuFrame),
            selectedThreadKeys: selection.state().selectedThreadKeys,
            onToggleSelect: (threadKey, openThreadKey) => {
              selection.toggleThread(threadKey, openThreadKey);
              frame.redraw();
            },
            onRangeSelect: (threadKey, orderedThreadKeys, openThreadKey) => {
              selection.rangeSelectTo(threadKey, orderedThreadKeys, openThreadKey);
              frame.redraw();
            },
            onClearSelection: () => {
              if (!selection.hasSelection()) return false;
              selection.clearSelection();
              frame.redraw();
              return true;
            },
          },
          (list) => {
            commitRenameOnBlur(frame, sidebarMemory.rename, threadRename);
            SidebarList.Content(list, {
              x: inner.x,
              y: listY,
              columns: inner.columns,
              rows: listRows,
            });
            scrollPaneWheel = (direction) => {
              scrollVariableWheel(
                list.state,
                listEntries,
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
              history: actions.navigateBack === undefined ? undefined : state.viewHistory,
              styles,
              onNavigateHistory: (direction) => (direction === "back" ? actions.navigateBack : actions.navigateForward)?.(),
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

        if (cloneRows.length > 0) {
          renderProjectCloneLines(frame, { x: inner.x, y: cloneTopY, columns: inner.columns, rows: cloneRows.length }, cloneRows, actions, styles);
        }

        if (providerUpdatePill !== null) {
          SidebarProviderUpdatePill.Root(
            frame,
            {
              id: "t3-sidebar-provider-update-pill",
              label: providerUpdatePill.title,
              view: providerUpdatePill,
              styles,
              onOpen: () => {
                selectSettingsCategory(actions, "providers");
                if (actions.openSettings) actions.openSettings();
                else actions.setModal({ kind: "settings" });
              },
              onDismiss: () => actions.providerUpdates?.dismissPill(),
            },
            (pill) => SidebarProviderUpdatePill.Pill(pill, { x: inner.x, y: pillY, columns: inner.columns, rows: 1 }),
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
              return {
                workspaceRoot: project?.workspaceRoot ?? null,
                autoSettleDisabled: autoSettleDisabledIds.has(thread.id),
                ...threadGroupMenuOption(thread.id),
              };
            },
            styles,
            listFocusId: "t3-sidebar-list/content",
            onStartRename: (thread, menuFrame) => threadRename.start(thread, menuFrame),
            groupMenuItems,
            bulkMenuItems,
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
