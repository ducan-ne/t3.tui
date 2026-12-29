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
import { findNavigationDelta, formatThreadFindCount, renderFindBar } from "../ui/threadFind.ts";
import {
  closeTerminalFind,
  createTerminalFind,
  isTerminalFindKey,
  openTerminalFind,
  setTerminalFindQuery,
  stepTerminalFind,
  terminalLineText,
  terminalMatchSpan,
  type TerminalFind,
} from "./find.ts";
import { encodeKeyToVt } from "./keyEncoder.ts";
import type { TerminalDrawerActions, TerminalDrawerState, TerminalEmulator, TerminalSpanStyle } from "./types.ts";

export const TERMINAL_SURFACE_FOCUS_ID = "t3-terminal-drawer/viewport";
/** Under `t3-terminal`, so the find field keeps the terminal's keybinding context, as web's bar does. */
const FIND_ID = "t3-terminal-find";
const FIND_FIELD_ID = `${FIND_ID}/field`;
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

/** Drawer actions plus the optional height hook wired to `TuiAppActions.setTerminalDrawerHeight`. */
export type TerminalDrawerHostActions = TerminalDrawerActions & {
  onSetHeight?(rows: number): void;
};

export interface TerminalDrawerProps extends RootProps {
  readonly state: TerminalDrawerState;
  readonly actions: TerminalDrawerHostActions;
}

/** Row count requested by `[⤢]`; the host clamps it to the available screen. */
export const TERMINAL_DRAWER_MAXIMIZED_ROWS = 60;
const TERMINAL_DRAWER_MIN_ROWS = 6;
const TERMINAL_DRAWER_HEIGHT_STEP = 2;
const LATEST_BADGE = "[↑ scrolled · End for latest]";
const EMPTY_MESSAGE = "No terminal sessions for this thread yet.";
const NEW_TERMINAL_LABEL = "[New Terminal]";

type Hit = {
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
  readonly action:
    | "new"
    | "close"
    | "clear"
    | "select"
    | "restart"
    | "drawer-close"
    | "height-down"
    | "height-up"
    | "maximize"
    | "latest"
    | "find"
    | "resize-border";
  readonly tabId?: string;
};

type DrawerState = {
  rowsVisible: number;
  columns: number;
  hits: Hit[];
  dragging: boolean;
  restoreHeight: number | null;
  find: TerminalFind;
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
    dragging: false,
    restoreHeight: null,
    find: createTerminalFind(),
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
    function scroll(emulator: TerminalEmulator, delta: number): boolean {
      emulator.scrollViewport(delta);
      return true;
    }
    function scrollToLatest(emulator: TerminalEmulator): void {
      if (emulator.viewportOffset > 0) emulator.scrollViewport(-emulator.viewportOffset);
    }
    function openFind(frame: Frame): void {
      const current = tab();
      if (!current) return;
      openTerminalFind(state.find, current.emulator);
      frame.focused = FIND_FIELD_ID;
    }
    function setHeight(rows: number): void {
      props().actions.onSetHeight?.(Math.max(TERMINAL_DRAWER_MIN_ROWS, Math.round(rows)));
    }
    function handleKey(key: Key, frame: Frame): boolean {
      // The find field is drawn inside the drawer and inherits these keys: none of its keys are the shell's.
      if (frame.focused === FIND_FIELD_ID) return false;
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
      if (isTerminalFindKey(key)) {
        openFind(frame);
        return true;
      }
      if (key.name === "end" && !key.ctrl && !key.alt && !key.shift && current.emulator.viewportOffset > 0) {
        scrollToLatest(current.emulator);
        return true;
      }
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
      if (sequence.length > 0) {
        scrollToLatest(current.emulator);
        actions.onInput(current.id, sequence);
      }
      return true;
    }
    function hitAt(x: number, y: number): Hit | undefined {
      for (let index = state.hits.length - 1; index >= 0; index -= 1) {
        const hit = state.hits[index];
        if (hit && y === hit.y && x >= hit.x0 && x < hit.x1) return hit;
      }
      return undefined;
    }
    function mouse(key: Key, rect: Rect, frame: Frame): boolean {
      const mouse = key.mouse;
      if (!mouse) return false;
      const current = tab();
      if (mouse.action === "scroll-up") return current ? scroll(current.emulator, 3) : false;
      if (mouse.action === "scroll-down") return current ? scroll(current.emulator, -3) : false;
      if (mouse.action === "drag" && state.dragging) {
        setHeight(rect.y + rect.rows - mouse.y);
        return true;
      }
      if (mouse.action === "release" && state.dragging) {
        state.dragging = false;
        return true;
      }
      if (mouse.action !== "press" || mouse.button !== "left") return false;
      const hit = hitAt(mouse.x, mouse.y);
      if (!hit) return false;
      const actions = props().actions;
      const height = Math.max(1, Math.min(rect.rows, props().state.heightRows));
      if (hit.action === "resize-border") {
        state.dragging = true;
        state.restoreHeight = null;
      } else if (hit.action === "height-down") {
        state.restoreHeight = null;
        setHeight(height - TERMINAL_DRAWER_HEIGHT_STEP);
      } else if (hit.action === "height-up") {
        state.restoreHeight = null;
        setHeight(height + TERMINAL_DRAWER_HEIGHT_STEP);
      } else if (hit.action === "maximize") {
        if (state.restoreHeight !== null) {
          setHeight(state.restoreHeight);
          state.restoreHeight = null;
        } else {
          state.restoreHeight = height;
          setHeight(TERMINAL_DRAWER_MAXIMIZED_ROWS);
        }
      } else if (hit.action === "latest" && current) scrollToLatest(current.emulator);
      else if (hit.action === "find") openFind(frame);
      else if (hit.action === "new") actions.onCreateTab();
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
    return { resize, handleKey, mouse, tab };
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
        // Find belongs to one terminal: hiding the drawer or showing another closes it.
        const find = state.find;
        if (find.emulator && (!props.state.open || viewport.api.tab()?.emulator !== find.emulator)) {
          closeTerminalFind(find);
          if (frame.focused === FIND_FIELD_ID) frame.focused = `${viewport.core.id}/viewport`;
        }
        if (!props.state.open || rect.rows <= 0 || rect.columns <= 0) return;
        const height = Math.max(1, Math.min(rect.rows, props.state.heightRows));
        const drawerRect: Rect = { x: rect.x, y: rect.y, columns: rect.columns, rows: height };
        const t3Styles = createT3Styles(frame);
        const hasBorder = height >= 3;
        const headerY = drawerRect.y + (hasBorder ? 1 : 0);
        const bodyRect: Rect = { x: rect.x, y: headerY + 1, columns: rect.columns, rows: Math.max(0, drawerRect.y + height - headerY - 1) };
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

        if (hasBorder) {
          const focused = frame.focused.startsWith(viewport.core.id);
          const borderStyle = focused ? t3Styles.paneBorderFocused : t3Styles.paneBorder;
          const borderRect: Rect = { x: drawerRect.x, y: drawerRect.y, columns: drawerRect.columns, rows: 1 };
          text(frame, drawerRect.x, drawerRect.y, "─".repeat(Math.max(0, drawerRect.columns)), borderStyle, borderRect);
          state.hits.push({ action: "resize-border", y: drawerRect.y, x0: drawerRect.x, x1: drawerRect.x + drawerRect.columns });
          if (props.actions.onSetHeight !== undefined) {
            const maximized = state.restoreHeight !== null;
            const controls = [
              ["[-]", "height-down"],
              ["[+]", "height-up"],
              [maximized ? "[⤡]" : "[⤢]", "maximize"],
            ] as const;
            const controlsWidth = controls.reduce((total, [label]) => total + widthOf(label) + 1, 0);
            let controlX = drawerRect.x + drawerRect.columns - controlsWidth - 1;
            if (controlX > drawerRect.x + 2) {
              for (const [label, action] of controls) {
                text(frame, controlX, drawerRect.y, label, focused ? t3Styles.accent : t3Styles.muted, borderRect);
                state.hits.push({ action, y: drawerRect.y, x0: controlX, x1: controlX + widthOf(label) });
                controlX += widthOf(label) + 1;
              }
            }
          }
        }

        paint(frame, { x: drawerRect.x, y: headerY, columns: drawerRect.columns, rows: 1 }, {});
        const closeLabel = "[×]";
        const closeWidth = widthOf(closeLabel);
        // The rightmost columns belong to [×]; tabs and buttons never paint into them.
        const contentRight = drawerRect.x + Math.max(0, drawerRect.columns - closeWidth);
        let x = drawerRect.x;
        const headerRect: Rect = { x: drawerRect.x, y: headerY, columns: drawerRect.columns, rows: 1 };
        const put = (value: string, style: StyleInput | number, hit?: Omit<Hit, "x0" | "x1" | "y">) => {
          if (x >= contentRight) return;
          const clipped = truncate(value, contentRight - x);
          text(frame, x, headerY, clipped, style, headerRect);
          const width = widthOf(clipped);
          if (hit && width > 0) state.hits.push({ ...hit, y: headerY, x0: x, x1: x + width });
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
        put("[find]", { dim: true }, { action: "find" });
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
          text(frame, start, headerY, truncate(hint, Math.max(0, closeX - start - 1)), { dim: true }, headerRect);
        }
        if (drawerRect.columns >= closeWidth) {
          text(frame, closeX, headerY, closeLabel, { dim: true, bold: true }, headerRect);
          state.hits.push({ action: "drawer-close", y: headerY, x0: closeX, x1: closeX + closeWidth });
        }

        // Over the border row, which leaves every terminal row readable; a drawer too short for one uses the header.
        const renderBar = () => {
          if (!find.emulator) return;
          const y = hasBorder ? drawerRect.y : headerY;
          const controls = hasBorder ? state.hits.filter((hit) => hit.y === y && hit.action !== "resize-border") : [];
          const right = Math.min(drawerRect.x + drawerRect.columns, ...controls.map((hit) => hit.x0 - 1));
          const barRect: Rect = { x: drawerRect.x, y, columns: right - drawerRect.x, rows: 1 };
          paint(frame, barRect, {});
          const total = find.matches.length;
          const close = () => {
            closeTerminalFind(find);
            frame.focused = `${viewport.core.id}/viewport`;
          };
          renderFindBar(
            frame,
            barRect,
            {
              id: FIND_ID,
              label: "Find in terminal",
              query: find.query,
              countLabel: find.query ? formatThreadFindCount(find.active, total) : "",
              noResults: find.query.length > 0 && total === 0,
              navigationDisabled: total === 0,
              onQueryChange: (query) => setTerminalFindQuery(find, query),
              onStep: (delta) => stepTerminalFind(find, delta > 0),
              onClose: close,
            },
            t3Styles,
          );
          const field = frame.focusables.find((part) => part.id === FIND_FIELD_ID);
          if (!field) return;
          // Tab would move on to the terminal, where the next key goes to the shell.
          field.acceptsTab = true;
          const fieldKeys = field.keys;
          field.keys = (key: Key) => {
            if (key.name === "escape") {
              close();
              return true;
            }
            if (key.name === "tab" || isTerminalFindKey(key)) return true;
            const delta = findNavigationDelta(key, true, find.stepped);
            if (delta !== null) {
              stepTerminalFind(find, delta > 0);
              return true;
            }
            return fieldKeys(key);
          };
        };

        renderBar();

        if (!current) {
          if (bodyRect.rows > 0) text(frame, bodyRect.x + 1, bodyRect.y, truncate(EMPTY_MESSAGE, Math.max(1, bodyRect.columns - 2)), { dim: true }, bodyRect);
          if (bodyRect.rows > 1 && bodyRect.columns > widthOf(NEW_TERMINAL_LABEL) + 1) {
            const buttonY = bodyRect.y + 1;
            text(frame, bodyRect.x + 1, buttonY, NEW_TERMINAL_LABEL, t3Styles.accent, bodyRect);
            state.hits.push({ action: "new", y: buttonY, x0: bodyRect.x + 1, x1: bodyRect.x + 1 + widthOf(NEW_TERMINAL_LABEL) });
          }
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
        find.rows = terminalRect.rows;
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
        const offset = current.emulator.viewportOffset;
        const match = find.matches[find.active];
        if (match) {
          const row = match.row - (snapshot.scrollbackLines - offset);
          const line = row >= 0 && row < terminalRect.rows ? terminalLineText(snapshot.lines[row] ?? []) : null;
          const span = line === find.activeLine ? terminalMatchSpan(line, find.query, match.index) : null;
          if (span && span.column < terminalRect.columns) {
            const active = frame.styles.style({ inverse: true, bold: true });
            const value = truncate(span.text, terminalRect.columns - span.column, "");
            text(frame, terminalRect.x + span.column, terminalRect.y + row, value, active, terminalRect);
          }
        }
        // The cursor is a screen position, which scrolling moves down the viewport.
        const cursorY = snapshot.cursor.y + offset;
        const typing = frame.focused !== FIND_FIELD_ID;
        if (typing && snapshot.cursor.visible && cursorY < terminalRect.rows && snapshot.cursor.x < terminalRect.columns) {
          frame.cursor = { x: terminalRect.x + snapshot.cursor.x, y: terminalRect.y + cursorY };
        }
        if (offset > 0 && terminalRect.columns > widthOf(LATEST_BADGE) + 1) {
          const badgeX = terminalRect.x + terminalRect.columns - widthOf(LATEST_BADGE) - 1;
          const badgeY = terminalRect.y + terminalRect.rows - 1;
          text(frame, badgeX, badgeY, LATEST_BADGE, t3Styles.accent, terminalRect);
          state.hits.push({ action: "latest", y: badgeY, x0: badgeX, x1: badgeX + widthOf(LATEST_BADGE) });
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
