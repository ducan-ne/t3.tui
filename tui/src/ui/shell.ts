import {
  definePrimitive,
  drawBox,
  type Frame,
  type Key,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";

import { joinableGroups } from "../state/threadGroups.ts";
import { T3State } from "../t3-bridge/index.ts";
import { uiIcons, type UiIcons } from "./icons.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import {
  SidebarThreadMenu,
  sidebarMenuRowCount,
  sidebarThreadMenuRect,
  type SidebarThreadMenuApi,
} from "./sidebarMenu.ts";
import { connectionKind, type T3Styles } from "./theme.ts";
import { renderThreadToast } from "./threadToast.ts";
import { isThreadDetailsCurrentlyOpen, toggleThreadDetailsOpen } from "./threadDetails/index.ts";
import type { ThreadSummary, TuiAppActions, TuiAppState, WorkspaceViewKind } from "./types.ts";

export interface TopBarActionRects {
  readonly sidebar: Rect;
  readonly terminal: Rect | null;
  readonly details: Rect | null;
  readonly panel: Rect;
  readonly settings: Rect;
}

export interface TopBarBreadcrumbSegment {
  readonly kind: "project" | "parent" | "thread" | "more";
  readonly id: string;
  readonly label: string;
  readonly rect: Rect;
}

export interface TopBarOriginBadge {
  readonly label: string;
  readonly rect: Rect;
}

export interface TopBarLayout {
  readonly brand: string;
  readonly center: string;
  readonly centerX: number;
  readonly centerColumns: number;
  readonly breadcrumbs: readonly TopBarBreadcrumbSegment[];
  readonly breadcrumbOverflow: boolean;
  readonly moreAnchor: Rect | null;
  /** Compact `From <origin>` badge after the breadcrumbs, when the thread has a linked origin. */
  readonly origin: TopBarOriginBadge | null;
  readonly actions: TopBarActionRects;
}

const WORKSPACE_VIEW_TITLES: Readonly<Record<Exclude<WorkspaceViewKind, "threads">, string>> = {
  "pull-requests": "Pull Requests",
  issues: "Issues",
  usage: "Usage",
  workflows: "Workflows",
};

function workspaceViewTitle(state: TuiAppState): string | null {
  const view = state.activeView;
  return view === undefined || view === "threads" ? null : WORKSPACE_VIEW_TITLES[view];
}

interface BreadcrumbOrigin {
  /** The thread it leads to; unused for a workflow run. */
  readonly id: string;
  readonly title: string;
  /** How this thread came from there, ahead of the title in the narrow header's menu. */
  readonly how: "Parent:" | "Forked from" | "Started by" | "Workflow run:";
}

/** Web's header origin link (`resolveThreadOrigin`): the side chat's subject, the parent, the fork's source, the launcher or the workflow run. */
function breadcrumbOrigin(state: TuiAppState, thread: ThreadSummary | null): BreadcrumbOrigin | null {
  const shell = thread === null ? undefined : state.rawThreadShells?.find((candidate) => String(candidate.id) === thread.id);
  if (shell === undefined) return null;
  const detail = state.activeThreadProjection?.thread;
  const origin = T3State.ThreadOriginState.resolveThreadOrigin(
    { ...shell, launchedFrom: detail !== undefined && String(detail.id) === thread!.id ? detail.launchedFrom : null },
    shell.environmentId,
  );
  if (origin === null) return null;
  if (origin.kind === "workflow") return { id: "workflow", title: `${origin.run.workflow} · ${origin.run.step}`, how: "Workflow run:" };
  const id = String(origin.ref.threadId);
  const isSource = origin.kind === "fork" || origin.kind === "launched";
  return {
    id,
    title: state.threads.find((candidate) => candidate.id === id)?.title || origin.title?.trim() || (isSource ? "Source thread" : "Parent thread"),
    how: origin.kind === "fork" ? "Forked from" : origin.kind === "launched" ? "Started by" : "Parent:",
  };
}

function fitWidth(columns: number): number {
  return Math.max(0, columns);
}

function placeLeft(x: number, label: string, y: number): Rect {
  return { x, y, columns: widthOf(label), rows: 1 };
}

interface BreadcrumbFitEntry {
  readonly kind: "project" | "parent" | "thread" | "more";
  readonly id: string;
  readonly label: string;
  columns: number;
}

function fittedBreadcrumbEntries(
  project: { readonly id: string; readonly title: string } | null,
  parentThread: BreadcrumbOrigin | null,
  thread: { readonly id: string; readonly title: string } | null,
  columns: number,
  icons: UiIcons,
): { readonly entries: readonly BreadcrumbFitEntry[]; readonly overflow: boolean } {
  if (columns <= 0) return { entries: [], overflow: false };
  const full: BreadcrumbFitEntry[] = [];
  if (project !== null) full.push({ kind: "project", id: project.id, label: project.title, columns: widthOf(project.title) });
  if (parentThread !== null) full.push({ kind: "parent", id: parentThread.id, label: parentThread.title, columns: widthOf(parentThread.title) });
  if (thread !== null) full.push({ kind: "thread", id: thread.id, label: thread.title, columns: widthOf(thread.title) });
  if (full.length === 0) return { entries: [], overflow: false };

  const totalWidth = (list: readonly BreadcrumbFitEntry[]) =>
    list.reduce((sum, entry) => sum + entry.columns, 0) + Math.max(0, list.length - 1) * 3;

  if (totalWidth(full) <= columns) {
    return { entries: full, overflow: false };
  }

  const fullMoreLabel = `[${icons.more} more]`;
  const compactMoreLabel = `[${icons.more} ▾]`;
  const moreLabel = columns >= 26 ? fullMoreLabel : compactMoreLabel;
  const moreWidth = widthOf(moreLabel);
  if (columns < widthOf(compactMoreLabel)) {
    return { entries: [], overflow: true };
  }
  if (columns < moreWidth + 4) {
    return {
      entries: [{ kind: "more", id: "more", label: compactMoreLabel, columns: widthOf(compactMoreLabel) }],
      overflow: true,
    };
  }

  const moreEntry: BreadcrumbFitEntry = { kind: "more", id: "more", label: moreLabel, columns: moreWidth };

  if (thread !== null) {
    if (project !== null && parentThread !== null && columns >= 6 + 3 + moreWidth + 3 + 10) {
      const budget = columns - moreWidth - 6;
      const desiredThread = Math.min(widthOf(thread.title), Math.max(10, budget - Math.min(widthOf(project.title), 14)));
      const projectColumns = Math.max(6, Math.min(widthOf(project.title), budget - desiredThread));
      const threadColumns = Math.max(1, budget - projectColumns);
      return {
        entries: [
          { kind: "project", id: project.id, label: project.title, columns: projectColumns },
          moreEntry,
          { kind: "thread", id: thread.id, label: thread.title, columns: threadColumns },
        ],
        overflow: true,
      };
    }
    const threadColumns = Math.max(1, columns - moreWidth - 3);
    return {
      entries: [
        moreEntry,
        { kind: "thread", id: thread.id, label: thread.title, columns: Math.min(widthOf(thread.title), threadColumns) },
      ],
      overflow: true,
    };
  }

  if (project !== null) {
    const projectColumns = Math.max(1, columns - moreWidth - 3);
    return {
      entries: [
        { kind: "project", id: project.id, label: project.title, columns: Math.min(widthOf(project.title), projectColumns) },
        moreEntry,
      ],
      overflow: true,
    };
  }

  return { entries: [moreEntry], overflow: true };
}

export function layoutTopBar(
  rect: Rect,
  state: TuiAppState,
  options: { readonly terminalAvailable?: boolean } = {},
): TopBarLayout {
  const icons = uiIcons();
  const rightEdge = rect.x + rect.columns;
  const viewTitle = workspaceViewTitle(state);
  const thread = viewTitle === null ? (state.threads.find((candidate) => candidate.id === state.activeThreadId) ?? null) : null;
  const draft = viewTitle === null ? (state.activeDraft ?? null) : null;
  const project =
    viewTitle !== null
      ? null
      : (state.projects.find((candidate) => candidate.id === (draft?.projectId ?? state.activeProjectId ?? thread?.projectId ?? null)) ??
        (draft
          ? {
              id: draft.projectId,
              environmentId: draft.environmentId,
              title: draft.projectTitle,
              threadIds: [] as readonly string[],
            }
          : null));
  const terminalAvailable = project !== null && options.terminalAvailable !== false && rect.columns >= 48;
  const panelLabel = state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]";
  const terminalLabel = "[Term]";
  const detailsLabel = "[Details ▾]";
  let actionX = rightEdge - 1;
  const settings = { x: rightEdge, y: rect.y, columns: 0, rows: 1 };
  const panel =
    project !== null
      ? { x: actionX - widthOf(panelLabel) + 1, y: rect.y, columns: widthOf(panelLabel), rows: 1 }
      : { x: actionX + 1, y: rect.y, columns: 0, rows: 1 };
  if (project !== null) actionX -= widthOf(panelLabel) + 1;
  const terminal = terminalAvailable
    ? { x: actionX - widthOf(terminalLabel) + 1, y: rect.y, columns: widthOf(terminalLabel), rows: 1 }
    : null;
  if (terminal !== null) actionX -= widthOf(terminalLabel) + 1;
  const detailsAvailable =
    (thread !== null || draft !== null) && rect.columns >= 60 && actionX - rect.x >= widthOf(detailsLabel) + 20;
  const details = detailsAvailable
    ? { x: actionX - widthOf(detailsLabel) + 1, y: rect.y, columns: widthOf(detailsLabel), rows: 1 }
    : null;
  if (details !== null) actionX -= widthOf(detailsLabel) + 1;

  let x = rect.x + 1;
  const sidebarLabel = `[${icons.menu}]`;
  const sidebar = x + widthOf(sidebarLabel) + 1 <= actionX - 1
    ? placeLeft(x, sidebarLabel, rect.y)
    : { x, y: rect.y, columns: 0, rows: 1 };
  x += widthOf(sidebarLabel) + 1;
  const brand = rect.columns >= 44 ? "T3 Code" : "T3";
  const showBrand = x + widthOf(brand) + 1 <= actionX - 1;
  if (showBrand) x += widthOf(brand) + 1;

  const parentThread = breadcrumbOrigin(state, thread);
  const effectiveThread =
    thread ??
    (draft
      ? {
          id: draft.draftId,
          projectId: draft.projectId,
          environmentId: draft.environmentId,
          title: "New thread",
          status: "idle" as const,
          updatedAt: "",
          unreadCount: 0,
        }
      : null);
  const subject = [project?.title, parentThread?.title, effectiveThread?.title].filter(Boolean).join(" / ");
  const center = viewTitle ?? subject;
  const centerX = x;
  const centerColumns = x < actionX ? fitWidth(actionX - centerX - 1) : 0;
  const { entries: fitted, overflow } = fittedBreadcrumbEntries(project, parentThread, effectiveThread, centerColumns, icons);
  const breadcrumbs: TopBarBreadcrumbSegment[] = [];
  let moreAnchor: Rect | null = null;
  let breadcrumbX = centerX;
  for (const [index, entry] of fitted.entries()) {
    const shown = entry.kind === "more" ? entry.label : truncate(entry.label, entry.columns);
    const segmentRect = { x: breadcrumbX, y: rect.y, columns: widthOf(shown), rows: 1 };
    breadcrumbs.push({ kind: entry.kind, id: entry.id, label: shown, rect: segmentRect });
    if (entry.kind === "more") moreAnchor = segmentRect;
    breadcrumbX += segmentRect.columns;
    if (index < fitted.length - 1) breadcrumbX += 3;
  }
  let origin: TopBarOriginBadge | null = null;
  const originLabel = thread?.linkedOriginLabel;
  if (originLabel && breadcrumbs.length > 0 && !overflow) {
    const available = centerX + centerColumns - breadcrumbX - 2;
    if (available >= 8) {
      const label = truncate(`From ${originLabel}`, available);
      origin = { label, rect: { x: breadcrumbX + 2, y: rect.y, columns: widthOf(label), rows: 1 } };
    }
  }
  return {
    brand: showBrand ? brand : "",
    center,
    centerX,
    centerColumns,
    breadcrumbs,
    breadcrumbOverflow: overflow,
    moreAnchor,
    origin,
    actions: { sidebar, terminal, details, panel, settings },
  };
}

interface TopBarButtonProps extends RootProps {
  readonly labelText: string;
  readonly active?: boolean;
  readonly muted?: boolean;
  readonly styleOverride?: number;
  readonly styles: T3Styles;
  onPress(rect: Rect): void;
}

const TopBarButton = definePrimitive({
  name: "t3-topbar-button",
  state: (_context: PrimitiveContext<TopBarButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      focusable: false,
      press: (button) => button.props.onPress(button.rect),
      draw: (button) => {
        const style = button.props.styleOverride !== undefined
          ? button.props.styleOverride
          : button.props.active === true
            ? button.props.styles.sidebarActive
            : button.focused
              ? button.props.styles.selected
              : button.props.muted === true
                ? button.props.styles.headerMuted
                : button.props.styles.accent;
        text(button.frame, button.rect.x, button.rect.y, button.props.labelText, style, button.rect);
      },
    });
    return { Root, Button };
  },
});

function pointInside(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function wrapBreadcrumbLine(value: string, columns: number): readonly string[] {
  if (columns <= 0 || value.length === 0) return [];
  if (widthOf(value) <= columns) return [value];
  const lines: string[] = [];
  let remaining = value;
  while (remaining.length > 0) {
    if (widthOf(remaining) <= columns) {
      lines.push(remaining);
      break;
    }
    let end = 0;
    let width = 0;
    for (const ch of remaining) {
      const chWidth = widthOf(ch);
      if (width + chWidth > columns && end > 0) break;
      width += chWidth;
      end += ch.length;
    }
    if (end === 0) break;
    lines.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  return lines;
}

type BreadcrumbPopoverAction = "project" | "parent" | "active";

interface BreadcrumbPopoverItemSpec {
  readonly id: BreadcrumbPopoverAction;
  readonly lines: readonly string[];
}

interface BreadcrumbPopoverApi {
  open(anchor: Rect, frame?: Frame): void;
  close(frame?: Frame): void;
  isOpen(): boolean;
  anchor(): Rect | null;
  items(): readonly BreadcrumbPopoverItemSpec[];
  current(): BreadcrumbPopoverAction | null;
  move(key: Key): boolean;
  execute(id: BreadcrumbPopoverAction | null, frame?: Frame): boolean;
}

interface BreadcrumbPopoverState {
  open: boolean;
  anchor: Rect | null;
  highlighted: BreadcrumbPopoverAction | null;
}

interface BreadcrumbPopoverProps extends RootProps {
  readonly environmentName: string;
  readonly project: { readonly id: string; readonly title: string; readonly workspaceRoot?: string } | null;
  readonly parentThread: BreadcrumbOrigin | null;
  readonly activeThread: {
    readonly id: string;
    readonly title: string;
    readonly branch?: string;
    readonly worktreePath?: string;
  } | null;
  readonly styles: T3Styles;
  onSelectProject(projectId: string): void;
  onSelectThread(threadId: string): void;
  onOpenWorkflows(): void;
  onOpenThreadMenu(threadId: string): void;
}

const BreadcrumbPopover = definePrimitive({
  name: "t3-breadcrumb-popover",
  state: (_context: PrimitiveContext<BreadcrumbPopoverProps>): BreadcrumbPopoverState => ({
    open: false,
    anchor: null,
    highlighted: null,
  }),
  api: (context, state): BreadcrumbPopoverApi => {
    const items = (): readonly BreadcrumbPopoverItemSpec[] => {
      const props = context.props();
      const icons = uiIcons();
      const out: BreadcrumbPopoverItemSpec[] = [];
      if (props.project !== null) {
        out.push({ id: "project", lines: [`${icons.folderOpen} Project: ${props.project.title}`] });
      }
      if (props.parentThread !== null) {
        out.push({ id: "parent", lines: [`${icons.thread} ${props.parentThread.how} ${props.parentThread.title}`] });
      }
      if (props.activeThread !== null) {
        out.push({ id: "active", lines: [`${icons.thread} Thread: ${props.activeThread.title}`] });
      }
      return out;
    };
    const current = (): BreadcrumbPopoverAction | null => {
      const all = items();
      if (all.some((item) => item.id === state.highlighted)) return state.highlighted;
      return all[0]?.id ?? null;
    };
    const finish = (frame?: Frame) => {
      state.open = false;
      state.anchor = null;
      state.highlighted = null;
      context.redraw();
      if (frame) frame.redraw();
    };
    return {
      open(anchor, frame) {
        state.open = true;
        state.anchor = { ...anchor };
        state.highlighted = current();
        if (frame) frame.focused = `${context.id}/content`;
        context.redraw();
      },
      close: finish,
      isOpen: () => state.open,
      anchor: () => (state.anchor === null ? null : { ...state.anchor }),
      items,
      current,
      move(key) {
        const all = items();
        if (all.length === 0 || key.ctrl || key.alt) return false;
        const at = Math.max(0, all.findIndex((item) => item.id === current()));
        let index = -1;
        if (key.name === "up") index = at <= 0 ? all.length - 1 : at - 1;
        else if (key.name === "down") index = at >= all.length - 1 ? 0 : at + 1;
        else if (key.name === "home") index = 0;
        else if (key.name === "end") index = all.length - 1;
        else return false;
        state.highlighted = all[index]?.id ?? null;
        context.redraw();
        return true;
      },
      execute(id, frame) {
        if (id === null) return false;
        const props = context.props();
        if (id === "project" && props.project !== null) {
          props.onSelectProject(props.project.id);
          finish(frame);
          return true;
        }
        if (id === "parent" && props.parentThread !== null) {
          if (props.parentThread.how === "Workflow run:") props.onOpenWorkflows();
          else props.onSelectThread(props.parentThread.id);
          finish(frame);
          return true;
        }
        if (id === "active" && props.activeThread !== null) {
          finish(frame);
          props.onOpenThreadMenu(props.activeThread.id);
          return true;
        }
        return false;
      },
    };
  },
  slots: (slot, Root) => {
    const Item = slot("item", {
      press: (item) => {
        item.api.execute(item.value as BreadcrumbPopoverAction, item.frame);
      },
      draw: (item) => {
        const styles = item.props.styles;
        const highlighted = item.api.current() === item.value;
        if (highlighted) paint(item.frame, item.rect, styles.popoverSelected);
        const rowStyle = highlighted ? styles.popoverSelected : styles.surfaces.popover.text;
        const icons = uiIcons();
        const raw =
          item.value === "project" && item.props.project !== null
            ? `${icons.folderOpen} Project: ${item.props.project.title}`
            : item.value === "parent" && item.props.parentThread !== null
              ? `${icons.thread} ${item.props.parentThread.how} ${item.props.parentThread.title}`
              : item.value === "active" && item.props.activeThread !== null
                ? `${icons.thread} Thread: ${item.props.activeThread.title}`
                : "";
        const lines = wrapBreadcrumbLine(raw, Math.max(1, item.rect.columns - 2));
        for (let row = 0; row < item.rect.rows && row < lines.length; row += 1) {
          text(item.frame, item.rect.x + 1, item.rect.y + row, lines[row] ?? "", rowStyle, item.rect);
        }
      },
    });
    const ContentSlot = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, content) => {
        if (key.name === "escape" && key.alone) {
          content.api.close(content.frame);
          return true;
        }
        if (content.api.move(key)) return true;
        if (key.name === "enter" && key.alone) {
          return content.api.execute(content.api.current(), content.frame);
        }
        return false;
      },
      draw: (content) => {
        const styles = content.props.styles;
        const icons = uiIcons();
        paint(content.frame, content.rect, styles.popoverSurface);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
          title: "Breadcrumb Path",
          titleStyle: styles.surfaces.popover.bold,
        });
        let y = body.y;
        const maxY = body.y + body.rows;
        if (y < maxY) {
          text(
            content.frame,
            body.x + 1,
            y,
            truncate(`Env: ${content.props.environmentName}`, Math.max(0, body.columns - 2)),
            styles.surfaces.popover.muted,
            body,
          );
          y += 1;
        }
        const innerWidth = Math.max(1, body.columns - 2);
        const itemSpecs = content.api.items();
        for (const item of itemSpecs) {
          if (y >= maxY) break;
          const raw = item.lines[0] ?? "";
          const wrapped = wrapBreadcrumbLine(raw, innerWidth);
          const itemRows = Math.min(Math.max(1, wrapped.length), maxY - y);
          Item(
            content,
            { x: body.x, y, columns: body.columns, rows: itemRows },
            null,
            { value: item.id, label: raw },
          );
          y += itemRows;
        }
        const branch = content.props.activeThread?.branch;
        const workspacePath = content.props.activeThread?.worktreePath ?? content.props.project?.workspaceRoot;
        const metaParts = [
          ...(branch ? [`${icons.branch} ${branch}`] : []),
          ...(workspacePath ? [`${icons.folder} ${workspacePath}`] : []),
        ];
        if (metaParts.length > 0 && y < maxY) {
          for (const metaLine of wrapBreadcrumbLine(metaParts.join(" · "), innerWidth)) {
            if (y >= maxY) break;
            text(content.frame, body.x + 1, y, metaLine, styles.surfaces.popover.muted, body);
            y += 1;
          }
        }
        const closeRect: Rect = {
          x: content.rect.x + Math.max(0, content.rect.columns - 4),
          y: content.rect.y,
          columns: Math.min(3, content.rect.columns),
          rows: 1,
        };
        if (closeRect.columns > 0 && closeRect.rows > 0) {
          TopBarButton.Root(
            content.frame,
            {
              id: "t3-breadcrumb-popover-close",
              label: "Close breadcrumb popover",
              labelText: "[×]",
              styleOverride: styles.surfaces.popover.muted,
              styles,
              onPress: () => content.api.close(content.frame),
            },
            (btn) => TopBarButton.Button(btn, closeRect, null, { value: "close", label: "Close breadcrumb popover" }),
          );
        }
      },
    });
    const Content = (...args: Parameters<typeof ContentSlot>): ReturnType<typeof ContentSlot> => {
      const [popover, rect] = args;
      renderOverlayBackdrop(
        popover.frame,
        "t3-breadcrumb-popover-backdrop",
        () => {
          if (!pointInside(popover.frame, rect)) popover.api.close(popover.frame);
        },
        {
          label: "Dismiss breadcrumb popover",
          onKey: (key) => {
            if (popover.api.move(key)) return true;
            if (key.name === "enter" && key.alone) return popover.api.execute(popover.api.current(), popover.frame);
            if (key.name !== "escape" || !key.alone) return false;
            popover.api.close(popover.frame);
            return true;
          },
        },
      );
      return ContentSlot(...args);
    };
    return { Root, Content, Item };
  },
});

function breadcrumbPopoverRect(
  boundary: Rect,
  anchor: Rect | null,
  projectTitle: string | null,
  parentTitle: string | null,
  activeTitle: string,
  metaText: string | null,
): Rect {
  const icons = uiIcons();
  const maxWidth = Math.max(1, boundary.columns);
  const columns = Math.min(maxWidth, Math.max(20, Math.min(68, boundary.columns - 4)));
  const innerWidth = Math.max(1, columns - 4);
  const projectLines = projectTitle === null ? 0 : Math.max(1, wrapBreadcrumbLine(`${icons.folderOpen} Project: ${projectTitle}`, innerWidth).length);
  const parentLines = parentTitle === null ? 0 : Math.max(1, wrapBreadcrumbLine(`${icons.thread} ${parentTitle}`, innerWidth).length);
  const activeLines = activeTitle.length === 0 ? 0 : Math.max(1, wrapBreadcrumbLine(`${icons.thread} Thread: ${activeTitle}`, innerWidth).length);
  const metaLines = metaText === null ? 0 : Math.max(1, wrapBreadcrumbLine(metaText, innerWidth).length);
  const contentRows = 1 + projectLines + parentLines + activeLines + metaLines;
  const rows = Math.min(Math.max(4, contentRows + 2), Math.max(4, boundary.rows - 2));
  const preferredX = anchor === null ? boundary.x + 1 : anchor.x;
  const x = Math.max(boundary.x, Math.min(preferredX, boundary.x + boundary.columns - columns));
  const bottom = boundary.y + boundary.rows;
  let y = anchor === null ? boundary.y + 1 : anchor.y + 1;
  if (y + rows > bottom) y = Math.max(boundary.y, (anchor?.y ?? bottom) - rows);
  return { x, y, columns, rows };
}

export interface RenderTopBarOptions {
  readonly terminalAvailable?: boolean;
  readonly deferOverlays?: boolean;
}

const deferredTopBarOverlays = new WeakMap<Frame, { generation: number; render: () => void }>();

/** Renders any deferred TopBar popovers (BreadcrumbPopover) on top of body panes. */
export function renderDeferredTopBarOverlays(frame: Frame): void {
  const entry = deferredTopBarOverlays.get(frame);
  if (!entry || entry.generation !== frame.generation) return;
  deferredTopBarOverlays.delete(frame);
  entry.render();
}

export function renderTopBar(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: RenderTopBarOptions = {},
): void {
  if (rect.rows <= 0 || rect.columns <= 0) return;
  paint(frame, rect, styles.header);
  const icons = uiIcons();
  let breadcrumbPopoverApi: BreadcrumbPopoverApi | null = null;
  let topBarThreadMenuApi: SidebarThreadMenuApi | null = null;
  let drawTopBarThreadMenu: (() => void) | null = null;
  const activeThread = state.threads.find((candidate) => candidate.id === state.activeThreadId) ?? null;
  const activeProject =
    state.projects.find((candidate) => candidate.id === (state.activeProjectId ?? activeThread?.projectId ?? null)) ?? null;
  const parentThread = breadcrumbOrigin(state, activeThread);
  const environmentName = state.connection.environmentName ?? state.connection.serverOrigin ?? "local";

  SidebarThreadMenu.Root(
    frame,
    {
      id: "t3-topbar-thread-menu",
      label: "Thread actions",
      threads: activeThread ? [activeThread] : [],
      projects: activeProject ? [activeProject] : [...state.projects],
      actions,
      surface: "header",
      clientSettings: state.clientSettings,
      threadOptions: (thread) => {
        const project = state.projects.find(
          (candidate) => candidate.id === thread.projectId && candidate.environmentId === thread.environmentId,
        );
        const shell = (state.rawThreadShells ?? []).find((candidate) => String(candidate.id) === thread.id);
        const groups = shell === undefined
          ? null
          : joinableGroups([shell], state.rawThreadShells ?? [], (environmentId) => actions.threadGroupsEnabled?.(environmentId) === true);
        return {
          workspaceRoot: project?.workspaceRoot ?? null,
          ...(groups === null || shell === undefined ? {} : { groupMenu: { current: shell.group ?? null, groups } }),
        };
      },
      styles,
      listFocusId: "t3-composer/field",
    },
    (menu) => {
      topBarThreadMenuApi = menu.api;
      if (!menu.api.isOpen()) return;
      const items = menu.api.items();
      const anchor = menu.api.anchor();
      if (items.length === 0 || !anchor) {
        menu.api.close(frame);
        return;
      }
      drawTopBarThreadMenu = () => {
        SidebarThreadMenu.Content(
          menu,
          sidebarThreadMenuRect(frame.rect, anchor, sidebarMenuRowCount(items)),
        );
      };
    },
  );

  BreadcrumbPopover.Root(
    frame,
    {
      id: "t3-breadcrumb-popover",
      label: "Breadcrumb path",
      environmentName,
      project: activeProject,
      parentThread,
      activeThread,
      styles,
      onSelectProject: (projectId) => {
        actions.selectProject(projectId);
        actions.setActiveView?.("threads");
      },
      onOpenWorkflows: () => actions.setActiveView?.("workflows"),
      onSelectThread: (threadId) => {
        actions.selectThread(threadId);
        actions.setActiveView?.("threads");
      },
      onOpenThreadMenu: (threadId) => {
        if (actions.openThreadMenu) actions.openThreadMenu(threadId);
        else topBarThreadMenuApi?.open(threadId, { x: rect.x + 2, y: rect.y, columns: 24, rows: 1 }, frame);
      },
    },
    (breadcrumbPopover) => {
      breadcrumbPopoverApi = breadcrumbPopover.api;
      const layout = layoutTopBar(rect, state, {
        terminalAvailable: options.terminalAvailable ?? (actions.toggleTerminalDrawer !== undefined && rect.columns >= 48),
      });
      const brandX = layout.actions.sidebar.x + layout.actions.sidebar.columns + 1;
      // Web's `SidebarBrand` is a link to `/`: the T3 logo returns home.
      if (layout.brand !== "") {
        const brandRect = { x: brandX, y: rect.y, columns: widthOf(layout.brand), rows: 1 };
        TopBarButton.Root(
          frame,
          {
            id: "t3-topbar-home",
            label: "T3 Code home",
            labelText: layout.brand,
            styleOverride: styles.headerAccent,
            styles,
            onPress: () => {
              actions.setActiveView?.("threads");
              actions.openIndex?.();
            },
          },
          (root) => TopBarButton.Button(root, brandRect, null, { value: "home", label: "T3 Code home" }),
        );
      }

      const button = (
        key: string,
        label: string,
        actionRect: Rect | null,
        onPress: (buttonRect: Rect) => void,
        active = false,
        muted = false,
      ) => {
        if (actionRect === null || actionRect.columns <= 0) return;
        TopBarButton.Root(
          frame,
          {
            id: `t3-topbar-${key}`,
            label,
            labelText: label,
            active,
            muted,
            styles,
            onPress,
          },
          (root) => TopBarButton.Button(root, actionRect, null, { value: key, label }),
        );
      };

      if (layout.breadcrumbs.length === 0 && layout.centerColumns > 0 && layout.center.length > 0) {
        const style = state.activeView !== undefined && state.activeView !== "threads" ? styles.header : styles.headerMuted;
        text(frame, layout.centerX, rect.y, truncate(layout.center, layout.centerColumns), style, rect);
      }
      for (const [index, segment] of layout.breadcrumbs.entries()) {
        button(
          `breadcrumb-${segment.kind}`,
          segment.label,
          segment.rect,
          (anchor) => {
            if (segment.kind === "more") {
              if (breadcrumbPopoverApi?.isOpen()) breadcrumbPopoverApi.close(frame);
              else breadcrumbPopoverApi?.open(anchor, frame);
            } else if (segment.kind === "project") {
              if (actions.openDraftThread) actions.openDraftThread(segment.id);
              else actions.createThread(segment.id);
              actions.setActiveView?.("threads");
            } else if (segment.kind === "parent") {
              if (parentThread?.how === "Workflow run:") {
                actions.setActiveView?.("workflows");
                return;
              }
              actions.selectThread(segment.id);
              actions.setActiveView?.("threads");
            } else if (activeThread !== null) {
              if (actions.openThreadMenu) actions.openThreadMenu(activeThread.id);
              else topBarThreadMenuApi?.open(activeThread.id, anchor, frame);
            }
          },
          segment.kind === "more" && breadcrumbPopover.api.isOpen(),
          segment.kind !== "more",
        );
        if (index < layout.breadcrumbs.length - 1) {
          const separatorX = segment.rect.x + segment.rect.columns;
          text(frame, separatorX, rect.y, " / ", styles.headerMuted, rect);
        }
      }
      if (layout.origin !== null) {
        text(frame, layout.origin.rect.x, rect.y, layout.origin.label, styles.headerMuted, rect);
      }

      button("sidebar", `[${icons.menu}]`, layout.actions.sidebar, () => actions.toggleSidebar());
      const detailsOpen = isThreadDetailsCurrentlyOpen(state, actions, frame);
      button(
        "details",
        detailsOpen ? "[Details ▾]" : "[Details ▸]",
        layout.actions.details,
        () => toggleThreadDetailsOpen(state, actions, frame),
        detailsOpen,
      );
      button("terminal", "[Term]", layout.actions.terminal, () => actions.toggleTerminalDrawer?.(), state.terminalDrawerVisible === true);
      button(
        "panel",
        state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]",
        layout.actions.panel,
        () => actions.toggleDiffDrawer(),
        state.diffDrawerVisible,
      );

      const drawOverlays = () => {
        if (breadcrumbPopover.api.isOpen()) {
          const branch = activeThread?.branch;
          const workspacePath = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
          const metaParts = [
            ...(branch ? [`${icons.branch} ${branch}`] : []),
            ...(workspacePath ? [`${icons.folder} ${workspacePath}`] : []),
          ];
          BreadcrumbPopover.Content(
            breadcrumbPopover,
            breadcrumbPopoverRect(
              frame.rect,
              breadcrumbPopover.api.anchor() ?? layout.moreAnchor,
              activeProject?.title ?? null,
              parentThread === null ? null : `${parentThread.how} ${parentThread.title}`,
              activeThread?.title ?? "",
              metaParts.length > 0 ? metaParts.join(" · ") : null,
            ),
          );
        }
        drawTopBarThreadMenu?.();
      };
      if (options.deferOverlays) {
        deferredTopBarOverlays.set(frame, { generation: frame.generation, render: drawOverlays });
      } else {
        drawOverlays();
      }
    },
  );
}

/**
 * Renders the single-line bottom status toast only when `state.statusMessage` is non-empty, or the thread toast
 * (`threadNotifications.ts`), which comes first while it shows.
 * No redundant action pills are rendered at rest.
 */
export function renderMouseFooter(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  rect?: Rect,
): void {
  const toast = state.threadToast ?? null;
  const status = state.statusMessage?.trim() ?? "";
  if (toast === null && status.length === 0) return;
  const row = rect ?? { x: frame.rect.x, y: frame.rect.y + frame.rect.rows - 1, columns: frame.rect.columns, rows: 1 };
  if (row.rows <= 0 || row.columns < 8 || row.y < frame.rect.y) return;
  paint(frame, row, styles.header);
  if (toast !== null) {
    renderThreadToast(frame, row, toast, styles, () => actions.openThreadToast?.());
    return;
  }
  const shown = truncate(status, Math.max(0, row.columns - 2));
  text(frame, row.x + 1, row.y, shown, styles.headerMuted, row);
}
