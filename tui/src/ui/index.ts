import {
  capturePointer,
  definePrimitive,
  type Frame,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
} from "tui";
import { resolveRightPanelDockMode } from "../diff/rightPanel.ts";
import { resolveAppLayout } from "./layout.ts";
import { renderActiveModal, renderDiffDrawer } from "./modals.ts";
import { renderDeferredSidebarOverlays, renderSidebar } from "./sidebar.ts";
import { renderDeferredTopBarOverlays, renderMouseFooter, renderTopBar } from "./shell.ts";
import { paintHeaderGradientBg } from "./graphics/headerGradient.ts";
import { createT3Styles, ensureT3Theme, type T3Styles } from "./theme.ts";
import { liveKeyFocus } from "../platform/keyFocus.ts";
import { routeShortcuts } from "./shortcutRouting.ts";
import { settleTrapCover } from "./trapCover.ts";
import { resolveT3ThemeMode } from "../platform/terminalTheme.ts";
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
export * from "./shell.ts";
export * from "./graphics/index.ts";


interface PaneSplitterProps extends RootProps {
  bodyRect: Rect;
  styles: T3Styles;
  /** While a modal is open nothing underneath may show hover feedback. */
  modalOpen?: boolean;
  onResizeSidebar?: (columns: number) => void;
  onResizeDiff?: (columns: number) => void;
}

type SplitterKind = "sidebar" | "diff";

interface PaneSplitterState {
  dragging: SplitterKind | null;
  /** The handle under an idle pointer. Only hover enter/leave redraws, never plain movement. */
  hovered: SplitterKind | null;
  sidebarRect: Rect | null;
  diffRect: Rect | null;
  /** The props of the latest draw, so a pointer capture outliving its press frame reads live layout. */
  current: {
    readonly bodyRect: Rect;
    readonly onResizeSidebar?: (columns: number) => void;
    readonly onResizeDiff?: (columns: number) => void;
  } | null;
}

/** Rows of the centered hover/drag indicator pill. */
const SPLITTER_INDICATOR_ROWS = 5;

function pointInRect(rect: Rect | null, x: number, y: number): boolean {
  return rect !== null && x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

/**
 * Interactive mouse-draggable pane divider matching T3 Code Desktop's resizable sidebar/thread/diff
 * panes. Invisible at rest; a centered indicator pill appears on hover or drag. Captures pointer
 * drags across the whole body once pressed so fast drags never drop.
 */
const PaneSplitter = definePrimitive({
  name: "t3-pane-splitter",
  state: (_context: PrimitiveContext<PaneSplitterProps>): PaneSplitterState => ({
    dragging: null,
    hovered: null,
    sidebarRect: null,
    diffRect: null,
    current: null,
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
        if (mouse.action === "move") {
          if (part.state.hovered === kind) return false;
          part.state.hovered = kind;
          return true;
        }
        if (mouse.action === "press" && mouse.button === "left") {
          const state = part.state;
          state.dragging = kind;
          // The capture follows the pointer wherever it goes until release: a fast drag off the
          // handle keeps resizing, the release always lands, and losing terminal focus ends it.
          capturePointer(part.frame, (captured) => {
            const cm = captured.mouse;
            if (!cm) return false;
            if (cm.action === "drag") {
              const current = state.current;
              if (!current) return false;
              const body = current.bodyRect;
              if (kind === "sidebar") {
                current.onResizeSidebar?.(cm.x - body.x);
              } else {
                current.onResizeDiff?.(body.x + body.columns - cm.x - 1);
              }
              return true;
            }
            if (cm.action === "release") {
              state.dragging = null;
              return true;
            }
            return true;
          }, {
            onCancel: () => {
              state.dragging = null;
            },
          });
          return true;
        }
        return false;
      },
      draw: (part) => {
        const kind = part.value === "diff" ? "diff" : "sidebar";
        if (kind === "diff") part.state.diffRect = part.rect;
        else part.state.sidebarRect = part.rect;
        if (part.props.modalOpen === true) part.state.hovered = null;
        if (part.rect.columns <= 0 || part.rect.rows <= 0) return;
        const dragging = part.state.dragging === kind;
        if (!dragging && part.state.hovered !== kind) return;
        const style = dragging ? part.props.styles.accent : part.props.styles.paneBorderFocused;
        const middle = part.rect.y + Math.floor(part.rect.rows / 2);
        const first = Math.max(part.rect.y, middle - Math.floor(SPLITTER_INDICATOR_ROWS / 2));
        const last = Math.min(part.rect.y + part.rect.rows - 1, middle + Math.floor(SPLITTER_INDICATOR_ROWS / 2));
        for (let y = first; y <= last; y += 1) text(part.frame, part.rect.x, y, "┃", style, part.rect);
      },
    });

    const DragCapture = slot("drag-capture", {
      mouse: (key, part) => {
        const mouse = key.mouse;
        if (!mouse) return false;
        if (mouse.action === "move") {
          const hovered = part.state.hovered;
          if (hovered === null) return false;
          const handle = hovered === "sidebar" ? part.state.sidebarRect : part.state.diffRect;
          if (pointInRect(handle, mouse.x, mouse.y) && !part.frame.layers.some((layer) => layer.modal)) return false;
          part.state.hovered = null;
          return true;
        }
        return false;
      },
      draw: (part) => {
        part.state.current = {
          bodyRect: part.props.bodyRect,
          ...(part.props.onResizeSidebar === undefined ? {} : { onResizeSidebar: part.props.onResizeSidebar }),
          ...(part.props.onResizeDiff === undefined ? {} : { onResizeDiff: part.props.onResizeDiff }),
        };
      },
    });

    return { Root, Handle, DragCapture };
  },
});

export function renderT3App(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  options: T3AppRenderOptions = {},
): void {
  liveKeyFocus.focused = frame.focused;
  ensureT3Theme(frame);
  const styles = createT3Styles(frame, resolveT3ThemeMode({ theme: (state.clientSettings as { readonly theme?: unknown } | undefined)?.theme }));
  paint(frame, frame.rect, styles.background);
  const layout = resolveAppLayout(frame.rect, state);

  const topBarRect = { x: frame.rect.x, y: frame.rect.y, columns: frame.rect.columns, rows: 1 };
  paintHeaderGradientBg(frame, topBarRect, styles.polarity);
  renderTopBar(frame, topBarRect, state, actions, styles, {
    deferOverlays: true,
  });

  if (state.activeView && state.activeView !== "threads" && options.renderWorkspaceView) {
    options.renderWorkspaceView(frame, layout.thread, state, actions);
  } else {
    renderThreadView(frame, layout.thread, state, actions, styles, options);
  }

  const rightPanelDockMode = layout.diffMode !== "hidden"
    ? resolveRightPanelDockMode(state, actions, state.rightPanelStore)
    : "inline";
  const rightPanelOverlay = layout.diffMode !== "hidden" && (rightPanelDockMode === "sheet" || rightPanelDockMode === "maximized");

  if (layout.diffMode !== "hidden" && !rightPanelOverlay) {
    renderDiffDrawer(frame, layout.diff, state, actions, styles, options);
  }
  if (layout.sidebarMode !== "hidden") {
    renderSidebar(frame, layout.sidebar, state, actions, styles, {
      ...(options.olderSettledShelf === undefined ? {} : { olderSettledShelf: options.olderSettledShelf }),
      ...(options.sidebarDrafts === undefined ? {} : { drafts: options.sidebarDrafts }),
      ...(options.sidebarSearch === undefined ? {} : { threadSearch: options.sidebarSearch }),
      ...(options.searchHistory === undefined ? {} : { searchHistory: options.searchHistory }),
      ...(options.collapsedGroups === undefined ? {} : { collapsedGroups: options.collapsedGroups }),
      deferOverlays: true,
    });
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
      modalOpen: state.modal.kind !== "none",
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
      PaneSplitter.DragCapture(splitter, splitter.frame.rect);
    },
  );

  if (layout.footer.rows > 0) {
    renderMouseFooter(frame, state, actions, styles, layout.footer);
  }
  renderDeferredTopBarOverlays(frame);
  renderDeferredSidebarOverlays(frame);
  options.renderFloatingPopover?.(frame, state, actions);
  if (rightPanelOverlay) {
    if (options.renderDiff) {
      options.renderDiff(frame, layout.diff, state, actions);
    } else {
      renderDiffDrawer(frame, layout.diff, state, actions, styles, options);
    }
  }
  // While a modal is open nothing underneath (sidebar, thread, top bar, footer, splitter) may receive
  // mouse events: drop every region drawn so far so only the modal's own regions exist.
  if (state.modal.kind !== "none") frame.regions.length = 0;
  renderActiveModal(frame, state, actions, styles, options);
  options.renderOverlays?.(frame, state, actions);
  routeShortcuts(frame, state);
  settleTrapCover(frame);
}
