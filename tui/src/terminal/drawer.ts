import {
  definePrimitive,
  paint,
  text,
  truncate,
  widthOf,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
} from "tui";
import { createT3Styles } from "../ui/theme.ts";
import { encodeKeyToVt } from "./keyEncoder.ts";
import type { TerminalDrawerActions, TerminalDrawerState, TerminalSpanStyle } from "./types.ts";

export const TERMINAL_SURFACE_FOCUS_ID = "t3-terminal-drawer/viewport";
export const COMPOSER_FALLBACK_FOCUS_ID = "t3-composer/field";

export interface TerminalFocusCoordinator {
  readonly previousFocusId: string | null;
  observe(frame: Frame, open: boolean, surfaceFocusId?: string): void;
  restore(frame: Frame, fallbackFocusId?: string): void;
}

export function createTerminalFocusCoordinator(): TerminalFocusCoordinator {
  let wasOpen = false;
  let previousFocusId: string | null = null;
  return {
    get previousFocusId() {
      return previousFocusId;
    },
    observe(frame, open, surfaceFocusId = TERMINAL_SURFACE_FOCUS_ID) {
      if (open && !wasOpen) {
        if (frame.focused !== surfaceFocusId) previousFocusId = frame.focused || null;
        frame.focused = surfaceFocusId;
      } else if (!open && wasOpen && frame.focused === surfaceFocusId) {
        frame.focused = previousFocusId ?? COMPOSER_FALLBACK_FOCUS_ID;
      }
      wasOpen = open;
    },
    restore(frame, fallbackFocusId = COMPOSER_FALLBACK_FOCUS_ID) {
      frame.focused = previousFocusId ?? fallbackFocusId;
      wasOpen = false;
    },
  };
}

export interface TerminalDrawerProps extends RootProps {
  readonly state: TerminalDrawerState;
  readonly actions: TerminalDrawerActions;
}

type Hit = {
  readonly x0: number;
  readonly x1: number;
  readonly action: "new" | "close" | "clear" | "select" | "restart" | "drawer-close";
  readonly tabId?: string;
};

type DrawerState = {
  rowsVisible: number;
  columns: number;
  hits: Hit[];
  scrollOffsets: Map<string, number>;
  resizeByTab: Map<string, string>;
  focusCoordinator: TerminalFocusCoordinator;
};

function digit(key: Key): number | null {
  if (key.name !== "char" || !/^[1-9]$/u.test(key.text)) return null;
  return Number(key.text);
}

function isNewTab(key: Key): boolean {
  return key.name === "char" && key.ctrl && key.shift && !key.alt && key.text.toLowerCase() === "t";
}

function terminalStyle(style: TerminalSpanStyle | undefined): StyleInput {
  if (!style) return {};
  return { ...style };
}

function activeTab(props: TerminalDrawerProps) {
  return props.state.tabs.find((tab) => tab.id === props.state.activeTabId) ?? props.state.tabs[0];
}

function notifyResize(part: { api: { resize: (cols: number, rows: number) => void } }, columns: number, rows: number): void {
  part.api.resize(columns, rows);
}

function tabMarker(tab: { readonly status?: string; readonly hasRunningSubprocess?: boolean }): string {
  if (tab.hasRunningSubprocess === true) return "●";
  if (tab.status === "running") return "•";
  if (tab.status === "exited" || tab.status === "closed" || tab.status === "error") return "×";
  return "";
}

export const TerminalDrawer = definePrimitive({
  name: "terminal-drawer",
  state: (_context: PrimitiveContext<TerminalDrawerProps>): DrawerState => ({
    rowsVisible: 0,
    columns: 0,
    hits: [],
    scrollOffsets: new Map(),
    resizeByTab: new Map(),
    focusCoordinator: createTerminalFocusCoordinator(),
  }),
  api: (context, state) => {
    function props() {
      return context.props();
    }
    function tab() {
      return activeTab(props());
    }
    function resize(columns: number, rows: number): void {
      const current = tab();
      if (!current) return;
      const dimensions = `${columns}x${rows}`;
      if (state.resizeByTab.get(current.id) === dimensions) return;
      state.resizeByTab.set(current.id, dimensions);
      state.columns = columns;
      state.rowsVisible = rows;
      props().actions.onResize(current.id, columns, rows);
    }
    function scroll(tabId: string, delta: number): boolean {
      const current = props().state.tabs.find((candidate) => candidate.id === tabId);
      if (!current) return false;
      const scrollable = current.emulator as unknown as { scrollViewport?: (delta: number) => void };
      if (typeof scrollable.scrollViewport === "function") {
        scrollable.scrollViewport(delta);
        return true;
      }
      const before = state.scrollOffsets.get(tabId) ?? 0;
      state.scrollOffsets.set(tabId, Math.max(0, before + delta));
      return true;
    }
    function handleKey(key: Key, frame: Frame): boolean {
      void frame;
      const current = tab();
      const actions = props().actions;
      if (key.name === "escape" || (key.name === "newline" && key.ctrl && !key.alt) || (key.name === "char" && key.text.toLowerCase() === "j" && key.ctrl && !key.alt)) {
        state.focusCoordinator.restore(frame);
        actions.onToggleDrawer();
        return true;
      }
      if (isNewTab(key)) {
        actions.onCreateTab();
        return true;
      }
      if (!current) return false;
      if (key.alt && !key.ctrl) {
        const number = digit(key);
        if (number !== null) {
          const target = props().state.tabs[number - 1];
          if (target) actions.onSelectTab(target.id);
          return true;
        }
      }
      const sequence = encodeKeyToVt(key);
      if (sequence === null) return false;
      if (sequence.length > 0) actions.onInput(current.id, sequence);
      return true;
    }
    function hitAt(x: number, y: number, rect: Rect): Hit | undefined {
      if (y !== rect.y) return undefined;
      for (let index = state.hits.length - 1; index >= 0; index -= 1) {
        const hit = state.hits[index];
        if (hit && x >= hit.x0 && x < hit.x1) return hit;
      }
      return undefined;
    }
    function mouse(key: Key, rect: Rect, frame: Frame): boolean {
      const mouse = key.mouse;
      if (!mouse) return false;
      const current = tab();
      if (mouse.action === "scroll-up") return current ? scroll(current.id, 3) : false;
      if (mouse.action === "scroll-down") return current ? scroll(current.id, -3) : false;
      if (mouse.action !== "press" || mouse.button !== "left") return false;
      const hit = hitAt(mouse.x, mouse.y, rect);
      if (!hit) return false;
      const actions = props().actions;
      if (hit.action === "new") actions.onCreateTab();
      else if (hit.action === "drawer-close") {
        state.focusCoordinator.restore(frame);
        actions.onToggleDrawer();
      }
      else if (hit.action === "clear" && current) actions.onClear(current.id);
      else if (hit.action === "restart" && current) actions.onRestart?.(current.id);
      else if (hit.action === "close" && hit.tabId) actions.onCloseTab(hit.tabId);
      else if (hit.action === "select" && hit.tabId) actions.onSelectTab(hit.tabId);
      return true;
    }
    return { resize, scroll, handleKey, mouse, tab };
  },
  keys: (key, part) => part.api.handleKey(key, part.frame),
  slots: (slot, Root) => {
    const Viewport = slot("viewport", {
      focusable: true,
      keys: (key, viewport) => viewport.api.handleKey(key, viewport.frame),
      mouse: (key, viewport) => viewport.api.mouse(key, viewport.rect, viewport.frame),
      draw: (viewport) => {
        const { frame, rect, props, state } = viewport;
        state.focusCoordinator.observe(frame, props.state.open, `${viewport.core.id}/viewport`);
        if (!props.state.open || rect.rows <= 0 || rect.columns <= 0) return;
        const height = Math.max(1, Math.min(rect.rows, props.state.heightRows));
        const drawerRect: Rect = { x: rect.x, y: rect.y, columns: rect.columns, rows: height };
        const bodyRect: Rect = { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: Math.max(0, height - 1) };
        const current = viewport.api.tab();
        const errorMessage = current?.error ?? props.state.error ?? null;
        const bannerRows = errorMessage === null || errorMessage.length === 0 ? 0 : 1;
        const terminalRect: Rect = {
          x: bodyRect.x,
          y: bodyRect.y + bannerRows,
          columns: bodyRect.columns,
          rows: Math.max(0, bodyRect.rows - bannerRows),
        };
        notifyResize(viewport, terminalRect.columns, terminalRect.rows);
        state.hits = [];

        paint(frame, { x: drawerRect.x, y: drawerRect.y, columns: drawerRect.columns, rows: 1 }, {});
        const closeLabel = "[×]";
        const closeWidth = widthOf(closeLabel);
        // The rightmost columns belong to [×]; tabs and buttons never paint into them.
        const contentRight = drawerRect.x + Math.max(0, drawerRect.columns - closeWidth);
        let x = drawerRect.x;
        const t3Styles = createT3Styles(frame);
        const put = (value: string, style: StyleInput | number, hit?: Omit<Hit, "x0" | "x1">) => {
          if (x >= contentRight) return;
          const clipped = truncate(value, contentRight - x);
          text(frame, x, drawerRect.y, clipped, style, drawerRect);
          const width = widthOf(clipped);
          if (hit && width > 0) state.hits.push({ ...hit, x0: x, x1: x + width });
          x += width;
        };
        put("[+]", { bold: true }, { action: "new" });
        put(" ", {});
        for (const tab of props.state.tabs) {
          const active = tab.id === current?.id;
          const style: StyleInput | number = active ? t3Styles.surfaces.popoverSelected.bold : { dim: true };
          const closeStyle: StyleInput | number = active ? t3Styles.surfaces.popoverSelected.muted : { dim: true };
          const marker = tabMarker(tab);
          const label = `${marker === "" ? "" : `${marker} `}${truncate(tab.title, 18)}`;
          put(` ${label} `, style, { action: "select", tabId: tab.id });
          put("x", closeStyle, { action: "close", tabId: tab.id });
          put(" ", {});
        }
        put("[clear]", { dim: true }, { action: "clear" });
        put(" ", {});
        if (current?.mode === "observe") {
          put("[observe]", { fg: 6, bold: true });
          put(" ", {});
        }
        if (current?.mode === "offline") {
          put("[offline]", { dim: true, bold: true });
          put(" ", {});
        }
        if (current?.canRestart === true) {
          put("[Restart]", { fg: 2, bold: true }, { action: "restart" });
          put(" ", {});
        }
        const backend = current?.emulator.backendName === "libghostty-vt" ? "ghostty-vt" : "vt";
        const closeX = contentRight;
        const hint = ` ${backend}  Esc/Ctrl+J close `;
        const start = Math.max(x, closeX - widthOf(hint) - 1);
        if (start > x) {
          text(frame, start, drawerRect.y, truncate(hint, Math.max(0, closeX - start - 1)), { dim: true }, drawerRect);
        }
        if (drawerRect.columns >= closeWidth) {
          text(frame, closeX, drawerRect.y, closeLabel, { dim: true, bold: true }, drawerRect);
          state.hits.push({ action: "drawer-close", x0: closeX, x1: closeX + closeWidth });
        }

        if (!current) {
          text(frame, bodyRect.x + 1, bodyRect.y, "(no terminal tabs)", { dim: true }, bodyRect);
          return;
        }
        if (bannerRows > 0 && bodyRect.rows > 0) {
          text(
            frame,
            bodyRect.x + 1,
            bodyRect.y,
            truncate(`terminal error: ${errorMessage}`, Math.max(1, bodyRect.columns - 2)),
            { fg: 1, bold: true },
            bodyRect,
          );
        }
        if (terminalRect.rows <= 0) return;
        const snapshot = current.emulator.snapshot();
        for (let row = 0; row < terminalRect.rows; row += 1) {
          const line = snapshot.lines[row] ?? [];
          let column = terminalRect.x;
          const right = terminalRect.x + terminalRect.columns;
          for (const span of line) {
            if (column >= right) break;
            const room = right - column;
            const value = truncate(span.text, room, "");
            if (value.length === 0) break;
            text(frame, column, terminalRect.y + row, value, terminalStyle(span.style), terminalRect);
            column += widthOf(value);
          }
        }
        if (snapshot.cursor.visible && snapshot.cursor.y < terminalRect.rows && snapshot.cursor.x < terminalRect.columns) {
          frame.cursor = { x: terminalRect.x + snapshot.cursor.x, y: terminalRect.y + snapshot.cursor.y };
        }
      },
    });

    return {
      Viewport,
      Root: (
        frame: Frame,
        props: TerminalDrawerProps,
        body?: (root: Parameters<typeof Viewport>[0]) => void,
      ) => Root(frame, props, (root) => {
        if (body) {
          body(root);
          return;
        }
        const rows = Math.max(1, Math.min(frame.rect.rows, props.state.heightRows));
        Viewport(root, { x: frame.rect.x, y: frame.rect.y, columns: frame.rect.columns, rows });
      }),
    };
  },
});
