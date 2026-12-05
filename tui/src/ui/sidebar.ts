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
import { drawPane } from "./layout.ts";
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
    }
  | {
      readonly kind: "thread";
      readonly value: string;
      readonly label: string;
      readonly depth: 1;
      readonly project: ProjectSummary;
      readonly thread: ThreadSummary;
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

interface SidebarFilterMemory {
  filter: Filter;
  signature: string;
  collapsedProjectIds: Set<string>;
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
  return `${entry.project.title} ${entry.thread.title} ${entry.thread.branch ?? ""} ${resolveSidebarThreadStatus(entry.thread)}`;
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

  const projects = new Set<string>();
  const threads = new Set<string>();
  for (let index = 0; index < memory.filter.count; index++) {
    const entry = entries[memory.filter.at(index)];
    if (!entry) continue;
    if (entry.kind === "project") projects.add(entry.project.id);
    else threads.add(entry.thread.id);
  }

  const out: SidebarEntry[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!entry || entry.kind !== "project") continue;
    const children: SidebarEntry[] = [];
    let next = index + 1;
    while (next < entries.length) {
      const child = entries[next];
      if (!child || child.kind !== "thread") break;
      if (projects.has(entry.project.id) || threads.has(child.thread.id)) {
        children.push(child);
      }
      next++;
    }
    if (projects.has(entry.project.id) || children.length > 0) {
      out.push(entry, ...children);
    }
    index = next - 1;
  }
  return out;
}

const WORKSPACE_VIEWS: readonly { readonly view: WorkspaceViewKind; readonly label: string }[] = [
  { view: "threads", label: "Threads" },
  { view: "pull-requests", label: "PRs" },
  { view: "issues", label: "Issues" },
  { view: "usage", label: "Usage" },
];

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
        const gap = list.rect.columns >= 25 ? 1 : 0;
        for (const [index, item] of list.api.items().entries()) {
          const width = widthOf(item.label) + (index > 0 ? gap : 0);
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
        const gap = columns >= 25 ? 1 : 0;
        let column = x;
        for (const [index, item] of list.api.items().entries()) {
          const width = widthOf(item.label) + (index > 0 ? gap : 0);
          if (column + width > right) break;
          const active = item.view === list.api.active();
          const style = active
            ? list.props.styles.sidebarSelected
            : list.focused
              ? list.props.styles.sidebarActive
              : list.props.styles.muted;
          column = text(list.frame, column + (index > 0 ? gap : 0), y, item.label, style, list.rect);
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
      if (entry.kind === "project") {
        props.onSelectProject(entry.project.id);
        const mouseToggle =
          key?.mouse?.action === "press" &&
          key.mouse.button === "left" &&
          (props.collapseOnProjectClick || (anchor !== undefined && key.mouse.x <= anchor.x + 1));
        if (mouseToggle) props.onToggleProject(entry.project.id);
      } else {
        props.onSelectProject(entry.project.id);
        props.onSelectThread(entry.thread.id, entry.project.id);
      }
    }
    function toggleProject(value: string) {
      const entry = entryOf(value);
      if (entry?.kind === "project") context.props().onToggleProject(entry.project.id);
    }
    function createThread() {
      const props = context.props();
      const currentEntry = entryOf(current());
      const projectId =
        props.activeProjectId ??
        (currentEntry?.kind === "project" ? currentEntry.project.id : currentEntry?.project.id) ??
        entries().find((entry) => entry.kind === "project")?.project.id;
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
          drawMatches(
            item.frame,
            x + 1,
            y,
            truncate(`${chevron} ${entry.project.title}`, Math.max(0, columns - 2 - countWidth)),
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
        const branch = entry.thread.branch ? ` [${entry.thread.branch}]` : "";
        const unread = entry.thread.unreadCount > 0 ? ` •${entry.thread.unreadCount}` : "";
        const available = Math.max(0, x + columns - titleX);
        const title = truncate(entry.thread.title, available);
        const metadataWidth = Math.max(0, available - widthOf(title));
        const metadata = metadataWidth > 0 ? truncate(`${branch}${unread}`, metadataWidth) : "";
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

export function renderSidebar(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.columns < 4 || rect.rows < 4) return;
  const focused = frame.focused.startsWith("t3-sidebar");
  const inner = drawPane(frame, rect, {
    title: "Projects & Threads",
    focused,
    styles,
  });
  if (inner.columns < 3 || inner.rows < 2) return;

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
    let visibleEntries: SidebarEntry[] = [];
    const activateFirstEntry = () => {
      const entry = visibleEntries.find((candidate) => candidate.kind === "thread") ?? visibleEntries[0];
      if (!entry) return;
      actions.selectProject(entry.project.id);
      if (entry.kind === "thread") actions.selectThread(entry.thread.id);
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
        const sidebarMemory = sidebarState.state;
        if (sidebarMemory.showArchived || sidebarMemory.sortMode !== "recent") {
          const indicator = `${sidebarMemory.showArchived ? "all" : ""}${sidebarMemory.showArchived && sidebarMemory.sortMode !== "recent" ? " · " : ""}${sidebarMemory.sortMode !== "recent" ? sidebarMemory.sortMode : ""}`;
          const shown = truncate(indicator, Math.max(0, inner.columns - 2));
          if (shown) {
            text(frame, inner.x + inner.columns - widthOf(shown) - 1, separatorY, shown, styles.muted, inner);
          }
        }

        const allEntries = flattenSidebarEntries(state.projects, state.threads, {
          collapsedProjectIds: sidebarMemory.collapsedProjectIds,
          showArchived: sidebarMemory.showArchived,
          ...(sidebarV2Enabled || sidebarMemory.sortModeExplicit ? { sortMode: sidebarMemory.sortMode } : {}),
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
            onToggleArchived: () => {
              sidebarMemory.showArchived = !sidebarMemory.showArchived;
              frame.redraw();
            },
            onCycleSortMode: () => {
              sidebarMemory.sortMode = nextSidebarSortMode(sidebarMemory.sortMode);
              sidebarMemory.sortModeExplicit = true;
              frame.redraw();
            },
            onPinThread: (thread) => actions.pinThread?.(thread.id, thread.pinned !== true),
            onSettleThread: (thread) => actions.settleThread?.(thread.id, thread.status !== "settled"),
            onArchiveThread: (thread) => actions.archiveThread?.(thread.id, thread.archived !== true),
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
            threads: state.threads,
            actions,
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
