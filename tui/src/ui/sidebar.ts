import {
  createFilter,
  createListNavigation,
  createTypeahead,
  definePrimitive,
  drawMatches,
  type Filter,
  type Frame,
  Input,
  type Key,
  paint,
  type Rect,
  type PrimitiveContext,
  type RootProps,
  scrollIntoView,
  text,
  truncate,
  widthOf,
} from "tui";
import { T3State } from "../t3-bridge/index.ts";
import { deriveSidebarModel, type SidebarModel, type SidebarSectionKind, type SidebarThreadRow } from "../state/sidebarProjection.ts";
import type { OlderSettledShelfSnapshot } from "../state/olderSettledShelf.ts";
import { drawPane } from "./layout.ts";
import { drawProjectIcon } from "./graphics/projectIcons.ts";
import {
  SidebarThreadMenu,
  sidebarThreadMenuRect,
  type SidebarThreadMenuApi,
} from "./sidebarMenu.ts";
import { statusGlyph, type T3Styles } from "./theme.ts";
import type {
  ProjectSummary,
  ThreadActivityStatus,
  ThreadSummary,
  TuiAppActions,
  TuiAppState,
  WorkspaceViewKind,
} from "./types.ts";

export type SidebarSortMode = "recent" | "status" | "title";

export interface FlattenSidebarEntriesOptions {
  readonly collapsedProjectIds?: ReadonlySet<string>;
  readonly showArchived?: boolean;
  readonly sortMode?: SidebarSortMode;
}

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
    }
  | {
      readonly kind: "show-more";
      readonly value: string;
      readonly label: string;
      readonly depth: 1;
      readonly count: number;
      readonly status?: "ready" | "loading" | "failed";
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

export function sidebarThreadGlyph(thread: ThreadSummary, frame?: Frame): string {
  const status = resolveSidebarThreadStatus(thread);
  if ((status === "ready" || status === "idle") && thread.unseenCompletion === true) return "●";
  switch (status) {
    case "working":
    case "preparing":
    case "connecting":
    case "reconnecting":
      return statusGlyph("working", frame);
    case "approval":
      return "!";
    case "input":
    case "request":
      return "?";
    case "failed":
    case "limited":
      return "✗";
    case "waiting":
      return "…";
    case "settled":
      return "✓";
    case "ready":
    case "offline":
    case "idle":
    default:
      return "○";
  }
}

function sidebarThreadStatusStyleKey(thread: ThreadSummary): ThreadActivityStatus {
  const status = resolveSidebarThreadStatus(thread);
  switch (status) {
    case "working":
    case "preparing":
    case "connecting":
    case "reconnecting":
      return "working";
    case "approval":
      return "waiting_approval";
    case "input":
    case "request":
    case "waiting":
      return "waiting_input";
    case "failed":
    case "limited":
      return "error";
    case "settled":
      return "settled";
    case "ready":
      return thread.unseenCompletion === true ? "settled" : "idle";
    case "offline":
    case "idle":
    default:
      return "idle";
  }
}

function sidebarStatusRank(thread: ThreadSummary): number {
  switch (resolveSidebarThreadStatus(thread)) {
    case "working":
      return 0;
    case "preparing":
      return 1;
    case "approval":
      return 2;
    case "input":
      return 3;
    case "request":
      return 4;
    case "failed":
      return 5;
    case "limited":
      return 6;
    case "ready":
      return 7;
    case "waiting":
      return 8;
    case "connecting":
      return 9;
    case "reconnecting":
      return 10;
    case "idle":
      return 11;
    case "offline":
      return 12;
    case "settled":
      return 13;
    default:
      return 14;
  }
}

function timestampOf(thread: ThreadSummary): number {
  const parsed = Date.parse(thread.updatedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareSidebarThreads(
  left: ThreadSummary,
  right: ThreadSummary,
  sortMode: SidebarSortMode | undefined,
  inputOrder: ReadonlyMap<string, number>,
): number {
  const leftPinned = left.pinned === true;
  const rightPinned = right.pinned === true;
  if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;

  let compared = 0;
  if (sortMode === "recent") {
    compared = timestampOf(right) - timestampOf(left);
  } else if (sortMode === "status") {
    compared =
      sidebarStatusRank(left) - sidebarStatusRank(right) || timestampOf(right) - timestampOf(left);
  } else if (sortMode === "title") {
    compared = left.title.localeCompare(right.title);
  }
  if (compared !== 0) return compared;
  return (inputOrder.get(left.id) ?? 0) - (inputOrder.get(right.id) ?? 0);
}

export function flattenSidebarEntries(
  projects: readonly ProjectSummary[],
  threads: readonly ThreadSummary[],
  options: FlattenSidebarEntriesOptions = {},
): SidebarEntry[] {
  const out: SidebarEntry[] = [];
  const collapsedProjectIds = options.collapsedProjectIds ?? new Set<string>();
  const showArchived = options.showArchived === true;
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
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    const ordered: ThreadSummary[] = [];
    for (const id of project.threadIds) {
      const thread = byId.get(id);
      if (thread && thread.projectId === project.id) ordered.push(thread);
    }
    for (const thread of threads) {
      if (thread.projectId === project.id && !ordered.some((candidate) => candidate.id === thread.id)) {
        ordered.push(thread);
      }
    }
    const inputOrder = new Map(ordered.map((thread, index) => [thread.id, index]));
    const visible = ordered
      .filter((thread) => showArchived || thread.archived !== true)
      .sort((left, right) => compareSidebarThreads(left, right, options.sortMode, inputOrder));
    if (!collapsed) {
      for (const thread of visible) {
        out.push({
          kind: "thread",
          value: `thread:${thread.id}`,
          label: thread.title,
          depth: 1,
          project,
          thread,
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

function projectSummaryFromRaw(
  project: SidebarModel["projects"][number],
  threads: readonly SidebarModel["threads"][number][],
): ProjectSummary {
  return {
    id: String(project.id),
    environmentId: String(project.environmentId),
    title: project.title,
    workspaceRoot: project.workspaceRoot,
    pinned: project.pinnedAt != null,
    archived: project.archivedAt != null,
    threadIds: threads
      .filter((thread) => thread.projectId === project.id && thread.environmentId === project.environmentId)
      .map((thread) => String(thread.id)),
  };
}

function threadEntryFromRow(
  row: SidebarThreadRow,
  project: ProjectSummary,
  options: { readonly inboxRow?: boolean } = {},
): Extract<SidebarEntry, { kind: "thread" }> {
  return {
    kind: "thread",
    value: `thread:${row.id}`,
    label: row.title,
    depth: 1,
    project,
    thread: {
      ...row.summary,
      id: row.id,
      projectId: row.projectId,
      environmentId: row.environmentId,
      title: row.title,
      unreadCount: row.unreadCount,
    },
    section: row.section,
    ...(options.inboxRow === true ? { projectPill: row.projectPill } : {}),
    ...(row.snoozeWakeLabel === undefined ? {} : { snoozeWakeHint: row.snoozeWakeLabel }),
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

export function flattenSidebarModelEntries(
  model: SidebarModel,
  flattenOptions: {
    readonly collapsedProjectKeys?: ReadonlySet<string>;
    readonly olderSettledShelf?: OlderSettledShelfSnapshot;
  } = {},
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
          pinned: raw.pinnedAt != null,
          archived: raw.archivedAt != null,
          threadIds: threadIdsByProjectKey.get(`${String(raw.environmentId)}:${String(raw.id)}`) ?? [],
        };
    projectSummaryCache.set(key, summary);
    return summary;
  };
  const pushSection = (kind: SidebarSectionKind, options: { readonly force?: boolean } = {}) => {
    const section = model.inbox.sections[kind];
    if (section.count === 0 && options.force !== true) return;
    out.push(sectionEntry(section));
    if (!section.expanded && (kind === "pinned" || kind === "active")) return;
    for (const row of section.rows) {
      out.push(threadEntryFromRow(row, projectForRow(row), { inboxRow: true }));
    }
    if (kind === "settled" && section.expanded) {
      const loading = flattenOptions.olderSettledShelf?.loading === true;
      const failed = flattenOptions.olderSettledShelf?.failed === true;
      const label = loading
        ? "Loading older threads…"
        : failed
          ? "Retry loading older threads"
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
    pushSection("pinned");
    pushSection("active", { force: true });
    if (model.inbox.workingShelfEnabled) pushSection("working");
    pushSection("snoozed");
    pushSection("settled", { force: true });
    return out;
  }

  pushSection("pinned");
  for (const group of model.projectGroups) {
    const project = projectSummaryFromRaw(group.representative, model.threads);
    const collapsed = flattenOptions.collapsedProjectKeys?.has(group.key) === true;
    out.push({
      kind: "project",
      value: `project-group:${group.key}`,
      label: group.label,
      depth: 0,
      project: { ...project, title: group.label },
      threadCount: group.rows.length,
      collapsed,
      collapseKey: group.key,
    });
    if (!collapsed) {
      for (const row of group.rows) {
        out.push(threadEntryFromRow(row, projectForRow(row)));
      }
    }
  }
  pushSection("snoozed");
  pushSection("settled", { force: true });
  return out;
}

interface SidebarFilterMemory {
  filter: Filter;
  signature: string;
  collapsedProjectIds: Set<string>;
  collapsedSectionKinds: Set<SidebarSectionKind>;
  settledLimit: number;
  modeOverride: "inbox" | "projects" | null;
  showArchived: boolean;
  sortMode: SidebarSortMode;
  sortModeExplicit: boolean;
}

const SidebarState = definePrimitive({
  name: "t3-sidebar-state",
  state: (_context: PrimitiveContext<RootProps>): SidebarFilterMemory => ({
    filter: createFilter(),
    signature: "",
    collapsedProjectIds: new Set<string>(),
    collapsedSectionKinds: new Set<SidebarSectionKind>(["working", "snoozed", "settled"]),
    settledLimit: T3State.ThreadListState.THREAD_LIST_SETTLED_INITIAL_COUNT,
    modeOverride: null,
    showArchived: false,
    sortMode: "recent",
    sortModeExplicit: false,
  }),
  api: () => ({}),
  slots: (_slot, Root) => ({ Root }),
});

function entrySearchText(entry: SidebarEntry): string {
  if (entry.kind === "project") {
    return `${entry.project.title} ${entry.project.workspaceRoot ?? ""}`;
  }
  if (entry.kind === "section") return entry.label;
  if (entry.kind === "show-more") return entry.label;
  return `${entry.project.title} ${entry.projectPill ?? ""} ${entry.thread.title} ${entry.thread.branch ?? ""} ${entry.snoozeWakeHint ?? ""} ${resolveSidebarThreadStatus(entry.thread)}`;
}

export function filterSidebarEntries(
  entries: readonly SidebarEntry[],
  query: string,
  memory: SidebarFilterMemory,
): SidebarEntry[] {
  const labels = entries.map(entrySearchText);
  const signature = entries.map((entry, index) => `${entry.value}\u0000${labels[index] ?? ""}`).join("\u0001");
  if (memory.signature !== signature) {
    memory.filter = createFilter();
    memory.signature = signature;
  }
  memory.filter.update(labels, query);
  if (!query) return [...entries];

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
    if (entry.kind === "show-more") return;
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

const WORKSPACE_VIEWS: readonly {
  readonly view: WorkspaceViewKind;
  readonly label: string;
  readonly compactLabel: string;
  readonly shortLabel: string;
}[] = [
  { view: "threads", label: "Threads", compactLabel: "Chats", shortLabel: "T" },
  { view: "pull-requests", label: "PRs", compactLabel: "PRs", shortLabel: "P" },
  { view: "issues", label: "Issues", compactLabel: "Iss", shortLabel: "I" },
  { view: "usage", label: "Usage", compactLabel: "Use", shortLabel: "U" },
  { view: "workflows", label: "Workflows", compactLabel: "Flow", shortLabel: "W" },
];

function workspaceViewLabel(item: (typeof WORKSPACE_VIEWS)[number], columns: number): string {
  if (columns >= 34) return item.label;
  if (columns >= 22) return item.compactLabel;
  return item.shortLabel;
}

interface WorkspaceViewSwitcherProps extends RootProps {
  readonly activeView: WorkspaceViewKind;
  readonly styles: T3Styles;
  onSelect(view: WorkspaceViewKind): void;
}

const WorkspaceViewSwitcher = definePrimitive({
  name: "t3-sidebar-view-switcher",
  state: (_context: PrimitiveContext<WorkspaceViewSwitcherProps>) => ({}),
  api: (context) => ({
    items: () => WORKSPACE_VIEWS,
    active: () => context.props().activeView,
    select: (view: WorkspaceViewKind) => context.props().onSelect(view),
  }),
  slots: (slot, Root) => {
    const List = slot("list", {
      focusable: true,
      keys: (key, list) => {
        if (key.ctrl || key.alt || !key.alone) return false;
        const items = list.api.items();
        const at = Math.max(0, items.findIndex((item) => item.view === list.api.active()));
        let index = -1;
        if (key.name === "left") index = at <= 0 ? items.length - 1 : at - 1;
        else if (key.name === "right") index = at >= items.length - 1 ? 0 : at + 1;
        else if (key.name === "home") index = 0;
        else if (key.name === "end") index = items.length - 1;
        else return false;
        const item = items[index];
        if (!item) return false;
        list.api.select(item.view);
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
          const width = widthOf(workspaceViewLabel(item, list.rect.columns)) + (index > 0 ? gap : 0);
          if (column + width > right) break;
          if (mouse.x >= column && mouse.x < column + width) {
            list.api.select(item.view);
            return true;
          }
          column += width;
        }
        return false;
      },
      draw: (list) => {
        const { x, y, columns } = list.rect;
        const right = x + columns;
        const gap = 1;
        let column = x;
        for (const [index, item] of list.api.items().entries()) {
          const label = workspaceViewLabel(item, columns);
          const width = widthOf(label) + (index > 0 ? gap : 0);
          if (column + width > right) break;
          const active = item.view === list.api.active();
          const style = active
            ? list.props.styles.sidebarSelected
            : list.focused
              ? list.props.styles.sidebarActive
              : list.props.styles.muted;
          column = text(list.frame, column + (index > 0 ? gap : 0), y, label, style, list.rect);
        }
      },
    });
    return { Root, List };
  },
});

interface SidebarListProps extends RootProps {
  entries: readonly SidebarEntry[];
  query: string;
  activeProjectId: string | null;
  activeThreadId: string | null;
  filterFocusId: string;
  styles: T3Styles;
  collapseOnProjectClick: boolean;
  onSelectProject(projectId: string): void;
  onSelectThread(threadId: string, projectId: string): void;
  onCreateThread(projectId: string): void;
  onToggleProject(projectId: string): void;
  onToggleSection(section: SidebarSectionKind): void;
  onShowMoreSettled(): void;
  onToggleSidebarMode(): void;
  onToggleArchived(): void;
  onCycleSortMode(): void;
  onPinThread(thread: ThreadSummary): void;
  onSettleThread(thread: ThreadSummary): void;
  onArchiveThread(thread: ThreadSummary): void;
  onOpenThreadMenu(threadId: string, anchor: Rect, frame: Frame): void;
}

const SidebarList = definePrimitive({
  name: "t3-sidebar-list",
  state: (_context: PrimitiveContext<SidebarListProps>) => ({ highlighted: "", offset: 0 }),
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
    function activate(value: string, key?: Key | null, anchor?: Rect) {
      const entry = entryOf(value);
      const props = context.props();
      if (!entry) return;
      if (entry.kind === "section") {
        props.onToggleSection(entry.section);
      } else if (entry.kind === "show-more") {
        props.onShowMoreSettled();
      } else if (entry.kind === "project") {
        props.onSelectProject(entry.project.id);
        const mouseToggle =
          key?.mouse?.action === "press" &&
          key.mouse.button === "left" &&
          (props.collapseOnProjectClick || (anchor !== undefined && key.mouse.x <= anchor.x + 1));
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
        props.activeProjectId ??
        currentProjectId ??
        entries().find((entry) => entry.kind === "project" || entry.kind === "thread")?.project.id;
      if (projectId) props.onCreateThread(projectId);
    }
    function openThreadMenu(entry: Extract<SidebarEntry, { kind: "thread" }>, anchor: Rect, frame: Frame) {
      context.props().onOpenThreadMenu(entry.thread.id, anchor, frame);
    }
    function currentAnchor(content: { rect: Rect; state: { offset: number } }, value: string): Rect {
      const index = Math.max(0, entries().findIndex((entry) => entry.value === value));
      return {
        x: content.rect.x,
        y: content.rect.y + Math.max(0, index - content.state.offset),
        columns: content.rect.columns,
        rows: 1,
      };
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
      navigate(key: Key, part: { frame: Frame; rect: Rect; state: { offset: number } }) {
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
        if (plainChar && key.text === "a") {
          props.onToggleArchived();
          return true;
        }
        if (plainChar && key.text === "s") {
          props.onCycleSortMode();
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
          return true;
        }
        const found = typeahead.find(values(), (value) => entryOf(value)?.label ?? value, at, key);
        if (found !== null) {
          state.highlighted = found;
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
    const Item = slot("item", {
      press: (item, key) => item.api.activate(item.value, key, item.rect),
      mouse: (key, item) => {
        const mouse = key.mouse;
        if (!mouse || mouse.action !== "press") return false;
        const entry = item.props.entries.find((candidate) => candidate.value === item.value);
        if (!entry) return false;
        if (mouse.button === "right" && entry.kind === "thread") {
          item.state.highlighted = item.value;
          item.props.onOpenThreadMenu(entry.thread.id, item.rect, item.frame);
          return true;
        }
        return false;
      },
      draw: (item) => {
        const entry = item.props.entries.find((candidate) => candidate.value === item.value);
        if (!entry) return;
        const { x, y, columns } = item.rect;
        const styles = item.props.styles;
        const highlighted = item.api.current() === item.value;
        const active =
          (entry.kind === "project" && entry.project.id === item.props.activeProjectId) ||
          (entry.kind === "thread" && entry.thread.id === item.props.activeThreadId);
        if (highlighted && item.focusWithin) {
          paint(item.frame, item.rect, styles.sidebarSelected);
        }
        if (entry.kind === "project") {
          const style = highlighted && item.focusWithin ? styles.sidebarSelected : active ? styles.sidebarActive : styles.sidebarProject;
          const count = entry.threadCount > 0 ? `${entry.threadCount}` : "";
          const countWidth = count ? widthOf(count) + 1 : 0;
          const chevron = entry.collapsed === true ? "▸" : "▾";
          const iconWidth = columns >= 8
            ? drawProjectIcon(item.frame, { x: x + 1, y, columns: 2, rows: 1 }, entry.project.title, {
                polarity: styles.polarity,
              })
            : 0;
          const textX = x + 1 + (iconWidth > 0 ? iconWidth + 1 : 0);
          drawMatches(
            item.frame,
            textX,
            y,
            truncate(`${chevron} ${entry.project.title}`, Math.max(0, columns - (textX - x) - 1 - countWidth)),
            item.props.query,
            style,
            item.rect,
            styles.sidebarMatch,
          );
          if (count) {
            text(item.frame, x + columns - countWidth, y, ` ${count}`, styles.muted, item.rect);
          }
          return;
        }

        if (entry.kind === "section") {
          const style = highlighted && item.focusWithin ? styles.sidebarSelected : styles.sidebarProject;
          const chevron = entry.expanded ? "▾" : "▸";
          drawMatches(
            item.frame,
            x + 1,
            y,
            truncate(`${chevron} ${entry.label} (${entry.count})`, Math.max(0, columns - 2)),
            item.props.query,
            style,
            item.rect,
            styles.sidebarMatch,
          );
          return;
        }
        if (entry.kind === "show-more") {
          const style = highlighted && item.focusWithin
            ? styles.sidebarSelected
            : entry.status === "failed"
              ? styles.status.error
              : entry.status === "loading"
                ? styles.muted
                : styles.accent;
          text(
            item.frame,
            x + 2,
            y,
            truncate(entry.label, Math.max(0, columns - 3)),
            style,
            item.rect,
          );
          return;
        }

        const archived = entry.thread.archived === true;
        const rowStyle = highlighted && item.focusWithin
          ? styles.sidebarSelected
          : active
            ? styles.sidebarActive
            : archived
              ? styles.muted
              : styles.text;
        const glyph = sidebarThreadGlyph(entry.thread, item.frame);
        text(item.frame, x + 1, y, glyph, styles.status[sidebarThreadStatusStyleKey(entry.thread)], item.rect);
        let titleX = x + 3;
        if (entry.thread.pinned === true) {
          text(item.frame, titleX, y, "★", styles.accent, item.rect);
          titleX += 2;
        }
        const projectPill = entry.projectPill ? ` [${entry.projectPill}]` : "";
        const contextHint = entry.snoozeWakeHint
          ? ` ${entry.snoozeWakeHint}`
          : entry.thread.branch
            ? ` [${entry.thread.branch}]`
            : "";
        const unread = entry.projectPill
          ? entry.thread.unreadCount > 0
            ? " ●"
            : ""
          : entry.thread.unreadCount > 0
            ? ` •${entry.thread.unreadCount}`
            : "";
        const available = Math.max(0, x + columns - titleX);
        const fullMetadata = `${projectPill}${contextHint}${unread}`;
        const fullMetadataWidth = widthOf(fullMetadata);
        const fullTitleWidth = widthOf(entry.thread.title);
        const reservedMetadataWidth =
          projectPill.length > 0 && fullMetadataWidth > 0 && fullTitleWidth + fullMetadataWidth > available
            ? Math.min(fullMetadataWidth, Math.max(0, available - 8))
            : 0;
        const title = truncate(entry.thread.title, Math.max(0, available - reservedMetadataWidth));
        const metadataWidth = Math.max(0, available - widthOf(title));
        const metadata = metadataWidth > 0 ? truncate(fullMetadata, metadataWidth) : "";
        drawMatches(
          item.frame,
          titleX,
          y,
          truncate(`${title}${metadata}`, available),
          item.props.query,
          rowStyle,
          item.rect,
          styles.sidebarMatch,
        );
      },
    });
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key, content),
      draw: (content) => {
        const entries = content.api.entries();
        if (entries.length === 0) {
          text(content.frame, content.rect.x + 1, content.rect.y, "(no projects loaded)", content.props.styles.muted, content.rect);
          return;
        }
        const current = content.api.current();
        const index = Math.max(0, entries.findIndex((entry) => entry.value === current));
        const offset = scrollIntoView(content.state.offset, index, content.rect.rows, entries.length);
        content.state.offset = offset;
        for (let row = 0; row < content.rect.rows && offset + row < entries.length; row++) {
          const entry = entries[offset + row];
          if (!entry) continue;
          Item(
            content,
            {
              x: content.rect.x,
              y: content.rect.y + row,
              columns: content.rect.columns,
              rows: 1,
            },
            null,
            { value: entry.value, label: entry.label },
          );
        }
      },
    });
    return { Root, Content, Item };
  },
});

function nextSidebarSortMode(mode: SidebarSortMode): SidebarSortMode {
  if (mode === "recent") return "status";
  if (mode === "status") return "title";
  return "recent";
}

function scopedSidebarState(state: TuiAppState): TuiAppState {
  const scope = state.activeProjectScope;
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

  SidebarState.Root(frame, { id: "t3-sidebar-state", label: "Sidebar state" }, (sidebarState) => {
    const sidebarMemory = sidebarState.state;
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
    Input.Root(
      frame,
      {
        id: "t3-sidebar-filter",
        label: "Filter projects and threads",
        placeholder: "Filter…",
        onSubmit: activateFirstEntry,
      },
      (input) => {
        const query = input.state.value.get();
        const viewSwitcherRows = setActiveView ? 1 : 0;
        const filterY = inner.y + viewSwitcherRows;
        if (setActiveView) {
          WorkspaceViewSwitcher.Root(
            frame,
            {
              id: "t3-sidebar-view-switcher",
              label: "Workspace views",
              activeView: state.activeView ?? "threads",
              styles,
              onSelect: (view) => setActiveView(view),
            },
            (switcher) =>
              WorkspaceViewSwitcher.List(switcher, {
                x: inner.x,
                y: inner.y,
                columns: inner.columns,
                rows: 1,
              }),
          );
        }
        text(frame, inner.x, filterY, "/", styles.accent, inner);
        Input.Field(input, {
          x: inner.x + 2,
          y: filterY,
          columns: Math.max(1, inner.columns - 2),
          rows: 1,
        });
        const separatorY = filterY + 1;
        text(frame, inner.x, separatorY, "─".repeat(inner.columns), styles.paneBorder, inner);
        if (sidebarMemory.showArchived || sidebarMemory.sortMode !== "recent") {
          const indicator = `${sidebarMemory.showArchived ? "all" : ""}${sidebarMemory.showArchived && sidebarMemory.sortMode !== "recent" ? " · " : ""}${sidebarMemory.sortMode !== "recent" ? sidebarMemory.sortMode : ""}`;
          const shown = truncate(indicator, Math.max(0, inner.columns - 2));
          if (shown) {
            text(frame, inner.x + inner.columns - widthOf(shown) - 1, separatorY, shown, styles.muted, inner);
          }
        }

        const sectionExpanded = (kind: SidebarSectionKind) => !sidebarMemory.collapsedSectionKinds.has(kind);
        const scopedState = scopedSidebarState(state);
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
            scopedProjectKeys: state.activeProjectScope ?? null,
          });
          olderSettledShelf.setExpanded(sectionExpanded("settled"));
          olderSettledShelf.setVisibleCount(sidebarMemory.settledLimit);
        }
        const projectionState = olderSettledShelf === undefined
          ? scopedState
          : {
              ...scopedState,
              rawThreadShells: olderSettledShelf.threads.filter((thread) => {
                const scope = state.activeProjectScope;
                return scope == null || scope.size === 0 || scope.has(`${String(thread.environmentId)}:${String(thread.projectId)}`);
              }),
            };
        const sidebarModel = deriveSidebarModel(projectionState, {
          ...(sidebarMemory.modeOverride === null
            ? {}
            : { inboxMode: sidebarMemory.modeOverride === "inbox" }),
          settledLimit: sidebarMemory.settledLimit,
          pinnedShelfExpanded: sectionExpanded("pinned"),
          activeShelfExpanded: sectionExpanded("active"),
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
        const useLegacyProjectTree =
          sidebarModel.mode === "projects" && sidebarModel.usesLegacyProjectRows;
        const allEntries = useLegacyProjectTree
          ? flattenSidebarEntries(projectionState.projects, projectionState.threads, {
              collapsedProjectIds: sidebarMemory.collapsedProjectIds,
              showArchived: sidebarMemory.showArchived,
              ...(sidebarV2Enabled || sidebarMemory.sortModeExplicit ? { sortMode: sidebarMemory.sortMode } : {}),
            })
          : flattenSidebarModelEntries(sidebarModel, {
              collapsedProjectKeys: sidebarMemory.collapsedProjectIds,
              ...(olderSettledShelf === undefined ? {} : { olderSettledShelf }),
            });
        const entries = filterSidebarEntries(allEntries, query, sidebarMemory);
        visibleEntries = entries;
        const listY = filterY + 2;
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
            collapseOnProjectClick: sidebarV2Enabled,
            onSelectProject: (projectId) => actions.selectProject(projectId),
            onSelectThread: (threadId) => actions.selectThread(threadId),
            onCreateThread: (projectId) => actions.createThread(projectId),
            onToggleProject: (projectId) => {
              if (sidebarMemory.collapsedProjectIds.has(projectId)) {
                sidebarMemory.collapsedProjectIds.delete(projectId);
              } else {
                sidebarMemory.collapsedProjectIds.add(projectId);
              }
              frame.redraw();
            },
            onToggleSection: (section) => {
              if (sidebarMemory.collapsedSectionKinds.has(section)) {
                sidebarMemory.collapsedSectionKinds.delete(section);
              } else {
                sidebarMemory.collapsedSectionKinds.add(section);
              }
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
            onToggleSidebarMode: () => {
              const nextMode = sidebarModel.mode === "inbox" ? "projects" : "inbox";
              sidebarMemory.modeOverride = nextMode;
              if (actions.updateClientSettings) {
                actions.updateClientSettings({ boringSidebarEnabled: nextMode === "projects" });
              }
              frame.redraw();
            },
            onToggleArchived: () => {
              sidebarMemory.showArchived = !sidebarMemory.showArchived;
              frame.redraw();
            },
            onCycleSortMode: () => {
              sidebarMemory.sortMode = nextSidebarSortMode(sidebarMemory.sortMode);
              sidebarMemory.sortModeExplicit = true;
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
            onOpenThreadMenu: (threadId, anchor, menuFrame) => {
              menuApi?.open(threadId, anchor, menuFrame);
            },
          },
          (list) =>
            SidebarList.Content(list, {
              x: inner.x,
              y: listY,
              columns: inner.columns,
              rows: Math.max(0, inner.y + inner.rows - listY),
            }),
        );

        SidebarThreadMenu.Root(
          frame,
          {
            id: "t3-sidebar-thread-menu",
            label: "Thread actions",
            threads: [...new Map(entries.flatMap((entry) => entry.kind === "thread" ? [[entry.thread.id, entry.thread] as const] : [])).values()],
            actions,
            clientSettings: state.clientSettings,
            styles,
            listFocusId: "t3-sidebar-list/content",
          },
          (menu) => {
            menuApi = menu.api;
            if (!menu.api.isOpen()) return;
            const thread = menu.api.thread();
            const items = menu.api.items();
            const anchor = menu.api.anchor();
            if (!thread || items.length === 0 || !anchor) {
              menu.api.close(frame);
              return;
            }
            SidebarThreadMenu.Content(menu, sidebarThreadMenuRect(inner, anchor, items.length));
          },
        );
      },
    );
  });
}
