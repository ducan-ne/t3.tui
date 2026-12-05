import {
  createFilter,
  createListNavigation,
  createTypeahead,
  definePrimitive,
  drawMatches,
  type Filter,
  type Frame,
  Input,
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
import { statusGlyph, type T3Styles } from "./theme.ts";
import type { ProjectSummary, ThreadSummary, TuiAppActions, TuiAppState } from "./types.ts";

export type SidebarEntry =
  | {
      readonly kind: "project";
      readonly value: string;
      readonly label: string;
      readonly depth: 0;
      readonly project: ProjectSummary;
      readonly threadCount: number;
    }
  | {
      readonly kind: "thread";
      readonly value: string;
      readonly label: string;
      readonly depth: 1;
      readonly project: ProjectSummary;
      readonly thread: ThreadSummary;
    };

export function flattenSidebarEntries(
  projects: readonly ProjectSummary[],
  threads: readonly ThreadSummary[],
): SidebarEntry[] {
  const out: SidebarEntry[] = [];
  for (const project of projects) {
    out.push({
      kind: "project",
      value: `project:${project.id}`,
      label: project.title,
      depth: 0,
      project,
      threadCount: 0,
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
    for (const thread of ordered) {
      out.push({
        kind: "thread",
        value: `thread:${thread.id}`,
        label: thread.title,
        depth: 1,
        project,
        thread,
      });
    }
    const projectEntry = out[projectIndex];
    if (projectEntry?.kind === "project") {
      out[projectIndex] = { ...projectEntry, threadCount: ordered.length };
    }
  }
  return out;
}

interface SidebarFilterMemory {
  filter: Filter;
  signature: string;
}

const SidebarState = definePrimitive({
  name: "t3-sidebar-state",
  state: (_context: PrimitiveContext<RootProps>): SidebarFilterMemory => ({ filter: createFilter(), signature: "" }),
  api: () => ({}),
  slots: (_slot, Root) => ({ Root }),
});

function entrySearchText(entry: SidebarEntry): string {
  if (entry.kind === "project") {
    return `${entry.project.title} ${entry.project.workspaceRoot ?? ""}`;
  }
  return `${entry.project.title} ${entry.thread.title} ${entry.thread.branch ?? ""} ${entry.thread.status}`;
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

interface SidebarListProps extends RootProps {
  entries: readonly SidebarEntry[];
  query: string;
  activeProjectId: string | null;
  activeThreadId: string | null;
  filterFocusId: string;
  styles: T3Styles;
  onSelectProject(projectId: string): void;
  onSelectThread(threadId: string, projectId: string): void;
  onCreateThread(projectId: string): void;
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
    function activate(value: string) {
      const entry = entryOf(value);
      const props = context.props();
      if (!entry) return;
      if (entry.kind === "project") {
        props.onSelectProject(entry.project.id);
      } else {
        props.onSelectProject(entry.project.id);
        props.onSelectThread(entry.thread.id, entry.project.id);
      }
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
    return {
      entries,
      values,
      current,
      activate,
      navigate(key: Parameters<typeof navigation.move>[2], part: { frame: Frame }) {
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
        const pressed =
          key.name === "enter" ||
          ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
        if (pressed && key.alone && at) {
          activate(at);
          return true;
        }
        return false;
      },
    };
  },
  slots: (slot, Root) => {
    const Item = slot("item", {
      press: (item) => item.api.activate(item.value),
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
          drawMatches(
            item.frame,
            x + 1,
            y,
            truncate(`▾ ${entry.project.title}`, Math.max(0, columns - 2 - countWidth)),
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

        const rowStyle = highlighted && item.focusWithin ? styles.sidebarSelected : active ? styles.sidebarActive : styles.text;
        const glyph = statusGlyph(entry.thread.status, item.frame);
        text(item.frame, x + 1, y, glyph, styles.status[entry.thread.status], item.rect);
        const branch = entry.thread.branch ? ` [${entry.thread.branch}]` : "";
        const unread = entry.thread.unreadCount > 0 ? ` •${entry.thread.unreadCount}` : "";
        drawMatches(
          item.frame,
          x + 3,
          y,
          truncate(`${entry.thread.title}${branch}${unread}`, Math.max(0, columns - 4)),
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
        const filterY = inner.y;
        text(frame, inner.x, filterY, "/", styles.accent, inner);
        Input.Field(input, {
          x: inner.x + 2,
          y: filterY,
          columns: Math.max(1, inner.columns - 2),
          rows: 1,
        });
        text(frame, inner.x, inner.y + 1, "─".repeat(inner.columns), styles.paneBorder, inner);

        const allEntries = flattenSidebarEntries(state.projects, state.threads);
        const entries = filterSidebarEntries(allEntries, query, sidebarState.state);
        visibleEntries = entries;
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
            onSelectProject: (projectId) => actions.selectProject(projectId),
            onSelectThread: (threadId) => actions.selectThread(threadId),
            onCreateThread: (projectId) => actions.createThread(projectId),
          },
          (list) =>
            SidebarList.Content(list, {
              x: inner.x,
              y: inner.y + 2,
              columns: inner.columns,
              rows: Math.max(0, inner.rows - 2),
            }),
        );
      },
    );
  });
}
