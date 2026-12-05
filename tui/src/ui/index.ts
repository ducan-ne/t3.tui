import {
  definePrimitive,
  type Frame,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";
import { resolveAppLayout } from "./layout.ts";
import { renderActiveModal, renderDiffDrawer } from "./modals.ts";
import { renderSidebar } from "./sidebar.ts";
import { connectionKind, createT3Styles, ensureT3Theme, type T3Styles } from "./theme.ts";
import { renderThreadView } from "./threadView.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState } from "./types.ts";

export * from "./types.ts";
export * from "./theme.ts";
export * from "./layout.ts";
export * from "./sidebar.ts";
export * from "./threadView.ts";
export * from "./prompts.ts";
export * from "./modals.ts";
export * from "./workspaceViews.ts";
export * from "./snoozeMenu.ts";
export * from "./threadSearch.ts";
export * from "./newThreadDialog.ts";
export * from "./composerContext.ts";
export * from "./threadHeader.ts";


interface PaneSplitterProps extends RootProps {
  bodyRect: Rect;
  styles: T3Styles;
  onResizeSidebar?: (columns: number) => void;
  onResizeDiff?: (columns: number) => void;
}

interface PaneSplitterState {
  dragging: "sidebar" | "diff" | null;
}

/**
 * Interactive mouse-draggable pane divider matching T3 Code Desktop's resizable sidebar/thread/diff
 * panes. Captures pointer drags across the whole body once pressed so fast drags never drop.
 */
const PaneSplitter = definePrimitive({
  name: "t3-pane-splitter",
  state: (_context: PrimitiveContext<PaneSplitterProps>): PaneSplitterState => ({
    dragging: null,
  }),
  api: (_context, state) => ({
    dragging: () => state.dragging,
  }),
  slots: (slot, Root) => {
    const Handle = slot("handle", {
      mouse: (key, part) => {
        const mouse = key.mouse;
        if (!mouse) return false;
        const kind = part.value === "diff" ? "diff" : "sidebar";
        if (mouse.action === "press" && mouse.button === "left") {
          part.state.dragging = kind;
          return true;
        }
        if (mouse.action === "release" && part.state.dragging === kind) {
          part.state.dragging = null;
          return true;
        }
        return false;
      },
      draw: (part) => {
        if (part.rect.columns <= 0 || part.rect.rows <= 0) return;
        const kind = part.value === "diff" ? "diff" : "sidebar";
        const active = part.state.dragging === kind;
        const style = active ? part.props.styles.paneBorderFocused : part.props.styles.paneBorder;
        const glyph = active ? "┃" : "│";
        for (let row = 0; row < part.rect.rows; row += 1) {
          text(part.frame, part.rect.x, part.rect.y + row, glyph, style, part.rect);
        }
      },
    });

    const DragCapture = slot("drag-capture", {
      mouse: (key, part) => {
        const mouse = key.mouse;
        const dragging = part.state.dragging;
        if (!mouse || dragging === null) return false;
        if (mouse.action === "drag") {
          const body = part.props.bodyRect;
          if (dragging === "sidebar") {
            part.props.onResizeSidebar?.(mouse.x - body.x);
          } else {
            part.props.onResizeDiff?.(body.x + body.columns - mouse.x - 1);
          }
          return true;
        }
        if (mouse.action === "release") {
          part.state.dragging = null;
          return true;
        }
        return false;
      },
    });

    return { Root, Handle, DragCapture };
  },
});

function renderHeader(frame: Frame, state: TuiAppState, styles: T3Styles): void {
  const rect = { x: frame.rect.x, y: frame.rect.y, columns: frame.rect.columns, rows: 1 };
  if (rect.rows <= 0) return;
  paint(frame, rect, styles.header);
  const brand = "◆ t3.tui";
  text(frame, rect.x + 1, rect.y, brand, styles.headerAccent, rect);
  const environment = state.connection.environmentName ?? state.connection.serverOrigin ?? "local";
  const connection = connectionKind(state.connection.phase);
  const center = `${environment} · ${state.connection.phase}`;
  const project = state.projects.find((candidate) => candidate.id === state.activeProjectId);
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const right = [project?.title, thread?.title].filter(Boolean).join(" / ") || "T3 Code";
  const centerX = rect.x + widthOf(brand) + 3;
  const minimumCenterWidth = 10;
  const rightWidth = Math.max(0, Math.min(widthOf(right), rect.columns - (centerX - rect.x) - minimumCenterWidth - 2));
  const shownRight = truncate(right, rightWidth);
  const rightX = rect.x + Math.max(0, rect.columns - widthOf(shownRight) - 1);
  const centerWidth = Math.max(0, rightX - centerX - 1);
  if (centerWidth > 0) {
    text(frame, centerX, rect.y, truncate(center, centerWidth), styles.connection[connection], rect);
  }
  if (widthOf(shownRight) > 0) {
    text(frame, rightX, rect.y, shownRight, styles.headerMuted, rect);
  }
}

function renderFooter(frame: Frame, state: TuiAppState, styles: T3Styles): void {
  const y = frame.rect.y + frame.rect.rows - 1;
  if (y < frame.rect.y) return;
  const rect = { x: frame.rect.x, y, columns: frame.rect.columns, rows: 1 };
  paint(frame, rect, styles.header);
  const hint = state.statusMessage ?? state.statusHint ?? "Ctrl+K palette · Ctrl+B sidebar · Ctrl+D diff · Ctrl+J term · Alt+←/→ resize · Ctrl+C quit";
  text(frame, rect.x + 1, rect.y, truncate(hint, Math.max(0, rect.columns - 2)), styles.headerMuted, rect);
}

export function renderT3App(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  options: T3AppRenderOptions = {},
): void {
  ensureT3Theme(frame);
  const styles = createT3Styles(frame);
  paint(frame, frame.rect, styles.background);
  const layout = resolveAppLayout(frame.rect, state);

  renderHeader(frame, state, styles);

  if (state.activeView && state.activeView !== "threads" && options.renderWorkspaceView) {
    options.renderWorkspaceView(frame, layout.thread, state, actions);
  } else {
    renderThreadView(frame, layout.thread, state, actions, styles, options);
  }

  if (layout.diffMode !== "hidden") {
    renderDiffDrawer(frame, layout.diff, state, actions, styles, options);
  }
  if (layout.sidebarMode !== "hidden") {
    renderSidebar(frame, layout.sidebar, state, actions, styles);
  }
  if (layout.terminal.rows > 0 && options.renderTerminal) {
    options.renderTerminal(frame, layout.terminal, state, actions);
  }

  PaneSplitter.Root(
    frame,
    {
      id: "t3-pane-splitter",
      label: "Pane resizer",
      bodyRect: layout.body,
      styles,
      ...(actions.resizeSidebar ? { onResizeSidebar: actions.resizeSidebar } : {}),
      ...(actions.resizeDiffDrawer ? { onResizeDiff: actions.resizeDiffDrawer } : {}),
    },
    (splitter) => {
      if (layout.sidebarDivider.columns > 0 && actions.resizeSidebar) {
        PaneSplitter.Handle(splitter, layout.sidebarDivider, null, {
          value: "sidebar",
          label: "Resize sidebar",
        });
      }
      if (layout.diffDivider.columns > 0 && actions.resizeDiffDrawer) {
        PaneSplitter.Handle(splitter, layout.diffDivider, null, {
          value: "diff",
          label: "Resize diff drawer",
        });
      }
      if (splitter.api.dragging() !== null) {
        PaneSplitter.DragCapture(splitter, layout.body);
      }
    },
  );

  renderFooter(frame, state, styles);
  renderActiveModal(frame, state, actions, styles, options);
  options.renderOverlays?.(frame, state, actions);
}
