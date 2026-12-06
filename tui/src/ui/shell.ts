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

import {
  EnvironmentMenu,
  environmentMenuRect,
  type EnvironmentMenuApi,
} from "./environmentMenu.ts";
import { uiIcons, type UiIcons } from "./icons.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import { connectionKind, type T3Styles } from "./theme.ts";
import { isThreadDetailsCurrentlyOpen, toggleThreadDetailsOpen } from "./threadDetails/index.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export interface TopBarActionRects {
  readonly sidebar: Rect;
  readonly environment: Rect;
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

export interface TopBarLayout {
  readonly brand: string;
  readonly environmentLabel: string;
  readonly center: string;
  readonly centerX: number;
  readonly centerColumns: number;
  readonly breadcrumbs: readonly TopBarBreadcrumbSegment[];
  readonly breadcrumbOverflow: boolean;
  readonly moreAnchor: Rect | null;
  readonly actions: TopBarActionRects;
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
  parentThread: { readonly id: string; readonly title: string } | null,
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
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId) ?? null;
  const terminalAvailable = options.terminalAvailable !== false && rect.columns >= 48;
  const settingsLabel = `[${icons.settings}]`;
  const panelLabel = state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]";
  const terminalLabel = "[Term]";
  const detailsLabel = "[Details ▾]";
  let actionX = rightEdge - 1;
  const settings = { x: actionX - widthOf(settingsLabel) + 1, y: rect.y, columns: widthOf(settingsLabel), rows: 1 };
  actionX -= widthOf(settingsLabel) + 1;
  const panel = { x: actionX - widthOf(panelLabel) + 1, y: rect.y, columns: widthOf(panelLabel), rows: 1 };
  actionX -= widthOf(panelLabel) + 1;
  const terminal = terminalAvailable
    ? { x: actionX - widthOf(terminalLabel) + 1, y: rect.y, columns: widthOf(terminalLabel), rows: 1 }
    : null;
  if (terminal !== null) actionX -= widthOf(terminalLabel) + 1;
  const detailsAvailable = thread !== null && rect.columns >= 60 && actionX - rect.x >= widthOf(detailsLabel) + 20;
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
  const brand = rect.columns >= 44 ? "◆ t3.tui" : rect.columns >= 24 ? "◆ t3" : "◆";
  const showBrand = x + widthOf(brand) + 1 <= actionX - 1;
  if (showBrand) x += widthOf(brand) + 1;
  const environmentName = state.connection.environmentName ?? state.connection.serverOrigin ?? "local";
  const fullLabel = `[Env: ${environmentName} ▾]`;
  const compactLabel = `[${environmentName} ▾]`;
  const minimumEnvWidth = widthOf("[·· ▾]");
  const availableEnv = Math.min(28, actionX - x - 2);
  const environmentFits = availableEnv >= minimumEnvWidth;
  const environmentLabel = !environmentFits
    ? ""
    : rect.columns < 34
      ? truncate(compactLabel, availableEnv)
      : widthOf(fullLabel) <= availableEnv
        ? fullLabel
        : truncate(compactLabel, availableEnv);
  const environment = environmentFits
    ? placeLeft(x, environmentLabel, rect.y)
    : { x, y: rect.y, columns: 0, rows: 1 };
  if (environmentFits) x += widthOf(environmentLabel) + 3;

  const draft = state.activeDraft ?? null;
  const project =
    state.projects.find((candidate) => candidate.id === (draft?.projectId ?? state.activeProjectId ?? thread?.projectId ?? null)) ??
    (draft
      ? {
          id: draft.projectId,
          environmentId: draft.environmentId,
          title: draft.projectTitle,
          threadIds: [] as readonly string[],
        }
      : null);
  const parentThread =
    thread?.parentThreadId != null
      ? state.threads.find((candidate) => candidate.id === thread.parentThreadId) ?? null
      : null;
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
  const center = subject || "T3 Code";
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
  return {
    brand: showBrand ? brand : "",
    environmentLabel,
    center,
    centerX,
    centerColumns,
    breadcrumbs,
    breadcrumbOverflow: overflow,
    moreAnchor,
    actions: { sidebar, environment, terminal, details, panel, settings },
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
  readonly parentThread: { readonly id: string; readonly title: string } | null;
  readonly activeThread: {
    readonly id: string;
    readonly title: string;
    readonly branch?: string;
    readonly worktreePath?: string;
  } | null;
  readonly styles: T3Styles;
  onSelectProject(projectId: string): void;
  onSelectThread(threadId: string): void;
  onOpenThreadDetails(frame?: Frame): void;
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
        out.push({ id: "parent", lines: [`${icons.thread} Parent: ${props.parentThread.title}`] });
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
          props.onSelectThread(props.parentThread.id);
          finish(frame);
          return true;
        }
        if (id === "active" && props.activeThread !== null) {
          finish(frame);
          props.onOpenThreadDetails(frame);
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
              ? `${icons.thread} Parent: ${item.props.parentThread.title}`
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
  const parentLines = parentTitle === null ? 0 : Math.max(1, wrapBreadcrumbLine(`${icons.thread} Parent: ${parentTitle}`, innerWidth).length);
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
  readonly activeEnvironmentId?: string | null;
  readonly terminalAvailable?: boolean;
  readonly menuId?: string;
  readonly deferOverlays?: boolean;
  onSelectEnvironment?(environmentId: string): void;
}

const deferredTopBarOverlays = new WeakMap<Frame, { generation: number; render: () => void }>();

/** Renders any deferred TopBar popovers (EnvironmentMenu, BreadcrumbPopover) on top of body panes. */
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
  const fallbackEnvironments = state.environments ?? [
    {
      environmentId: state.connection.environmentName ?? "local",
      ...(state.connection.environmentName === undefined ? {} : { label: state.connection.environmentName }),
      phase: state.connection.phase,
      ...(state.serverConfig === undefined ? {} : { serverConfig: state.serverConfig }),
    },
  ];
  const activeEnvironmentId =
    options.activeEnvironmentId ??
    fallbackEnvironments.find((environment) => environment.label === state.connection.environmentName)?.environmentId ??
    fallbackEnvironments[0]?.environmentId ??
    null;
  const icons = uiIcons();
  let menuApi: EnvironmentMenuApi | null = null;
  let breadcrumbPopoverApi: BreadcrumbPopoverApi | null = null;
  const activeThread = state.threads.find((candidate) => candidate.id === state.activeThreadId) ?? null;
  const activeProject =
    state.projects.find((candidate) => candidate.id === (state.activeProjectId ?? activeThread?.projectId ?? null)) ?? null;
  const parentThread =
    activeThread?.parentThreadId != null
      ? state.threads.find((candidate) => candidate.id === activeThread.parentThreadId) ?? null
      : null;
  const environmentName = state.connection.environmentName ?? state.connection.serverOrigin ?? "local";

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
      onSelectThread: (threadId) => {
        actions.selectThread(threadId);
        actions.setActiveView?.("threads");
      },
      onOpenThreadDetails: (popoverFrame) => {
        toggleThreadDetailsOpen(state, actions, popoverFrame ?? frame);
      },
    },
    (breadcrumbPopover) => {
      breadcrumbPopoverApi = breadcrumbPopover.api;
      EnvironmentMenu.Root(
        frame,
        {
          id: options.menuId ?? "t3-environment-menu",
          label: "Environment switcher",
          environments: fallbackEnvironments,
          threads: state.threads,
          activeEnvironmentId,
          styles,
          onSelectEnvironment: (environmentId) => options.onSelectEnvironment?.(environmentId),
          onSelectThread: (threadId) => actions.selectThread(threadId),
          onOpenConnect: () => actions.setModal({ kind: "connect" }),
        },
        (menu) => {
          menuApi = menu.api;
          const layout = layoutTopBar(rect, state, {
            terminalAvailable: options.terminalAvailable ?? (actions.toggleTerminalDrawer !== undefined && rect.columns >= 48),
          });
          const brandX = layout.actions.sidebar.x + layout.actions.sidebar.columns + 1;
          text(frame, brandX, rect.y, layout.brand, styles.headerAccent, rect);
          if (layout.actions.environment.columns > 0) {
            const dotX = layout.actions.environment.x + layout.actions.environment.columns + 1;
            text(frame, dotX, rect.y, "●", styles.connection[connectionKind(state.connection.phase)], rect);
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

          if (layout.breadcrumbs.length === 0 && layout.centerColumns > 0) {
            text(frame, layout.centerX, rect.y, truncate(layout.center, layout.centerColumns), styles.headerMuted, rect);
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
                  actions.selectProject(segment.id);
                  actions.setActiveView?.("threads");
                } else if (segment.kind === "parent") {
                  actions.selectThread(segment.id);
                  actions.setActiveView?.("threads");
                } else if (actions.toggleThreadDetails !== undefined || state.threadDetailsOpen === undefined) {
                  toggleThreadDetailsOpen(state, actions, frame);
                } else {
                  actions.setActiveView?.("threads");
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

          button("sidebar", `[${icons.menu}]`, layout.actions.sidebar, () => actions.toggleSidebar());
          button(
            "environment",
            layout.environmentLabel,
            layout.actions.environment,
            (anchor) => menuApi?.open(anchor, frame),
          );
          button(
            "details",
            "[Details ▾]",
            layout.actions.details,
            () => toggleThreadDetailsOpen(state, actions, frame),
            isThreadDetailsCurrentlyOpen(state, actions, frame),
          );
          button("terminal", "[Term]", layout.actions.terminal, () => actions.toggleTerminalDrawer?.(), state.terminalDrawerVisible === true);
          button(
            "panel",
            state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]",
            layout.actions.panel,
            () => actions.toggleDiffDrawer(),
            state.diffDrawerVisible,
          );
          button("settings", `[${icons.settings}]`, layout.actions.settings, () => actions.setModal({ kind: "settings" }));

          const drawOverlays = () => {
            if (menu.api.isOpen()) {
              EnvironmentMenu.Content(menu, environmentMenuRect(frame.rect, menu.api.anchor(), menu.api.items().length));
            }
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
                  parentThread?.title ?? null,
                  activeThread?.title ?? "",
                  metaParts.length > 0 ? metaParts.join(" · ") : null,
                ),
              );
            }
          };
          if (options.deferOverlays) {
            deferredTopBarOverlays.set(frame, { generation: frame.generation, render: drawOverlays });
          } else {
            drawOverlays();
          }
        },
      );
    },
  );
}

interface FooterPillSpec {
  readonly key: string;
  readonly label: string;
  readonly active: boolean;
  readonly onPress: () => void;
}

/**
 * Mouse-first footer action pills. Rendered at the bottom row of the shell:
 * every pill activates with a single left click and mouse movement over the
 * footer never consumes events. Status text stays right-aligned and subtle.
 */
export function renderMouseFooter(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  rect?: Rect,
): void {
  const row = rect ?? { x: frame.rect.x, y: frame.rect.y + frame.rect.rows - 1, columns: frame.rect.columns, rows: 1 };
  if (row.rows <= 0 || row.columns < 8 || row.y < frame.rect.y) return;
  paint(frame, row, styles.header);

  const status = state.statusMessage ?? "";
  const statusWidth = status ? Math.min(widthOf(status), Math.max(0, row.columns - 30)) : 0;
  const reserve = statusWidth > 0 ? statusWidth + 2 : 0;
  let x = row.x + 1;
  const rightLimit = row.x + row.columns - reserve - 1;

  const pills: FooterPillSpec[] = [
    { key: "commands", label: "[Commands]", active: false, onPress: () => actions.setModal({ kind: "command-palette" }) },
    { key: "sidebar", label: "[Sidebar]", active: state.sidebarVisible !== false, onPress: () => actions.toggleSidebar() },
    { key: "panel", label: "[Panel]", active: state.diffDrawerVisible === true, onPress: () => actions.toggleDiffDrawer() },
    ...(actions.toggleTerminalDrawer
      ? [{ key: "terminal", label: "[Terminal]", active: state.terminalDrawerVisible === true, onPress: () => actions.toggleTerminalDrawer?.() } as const]
      : []),
    { key: "settings", label: "[Settings]", active: false, onPress: () => (actions.openSettings ? actions.openSettings() : actions.setModal({ kind: "settings" })) },
  ];

  for (const pill of pills) {
    const width = widthOf(pill.label);
    if (x + width > rightLimit) continue;
    const pillRect = { x, y: row.y, columns: width, rows: 1 };
    TopBarButton.Root(
      frame,
      {
        id: `t3-footer-${pill.key}`,
        label: pill.label,
        labelText: pill.label,
        active: pill.active,
        muted: false,
        styles,
        onPress: () => pill.onPress(),
      },
      (root) => TopBarButton.Button(root, pillRect, null, { value: pill.key, label: pill.label }),
    );
    x += width + 1;
  }

  if (statusWidth > 0) {
    const shown = truncate(status, statusWidth);
    text(frame, row.x + row.columns - widthOf(shown) - 1, row.y, shown, styles.headerMuted, row);
  }
}
