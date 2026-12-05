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
import { encodeKeyToVt } from "./keyEncoder.ts";
import type { TerminalDrawerActions, TerminalDrawerState, TerminalSpanStyle } from "./types.ts";

export interface TerminalDrawerProps extends RootProps {
  readonly state: TerminalDrawerState;
  readonly actions: TerminalDrawerActions;
}

type Hit = {
  readonly x0: number;
  readonly x1: number;
  readonly action: "new" | "close" | "clear" | "select";
  readonly tabId?: string;
};

type DrawerState = {
  rowsVisible: number;
  columns: number;
  hits: Hit[];
  scrollOffsets: Map<string, number>;
  resizeByTab: Map<string, string>;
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

function spanWidth(line: readonly { readonly text: string }[]): number {
  return line.reduce((total, span) => total + widthOf(span.text), 0);
}

function activeTab(props: TerminalDrawerProps) {
  return props.state.tabs.find((tab) => tab.id === props.state.activeTabId) ?? props.state.tabs[0];
}

function notifyResize(part: { api: { resize: (cols: number, rows: number) => void } }, columns: number, rows: number): void {
  part.api.resize(columns, rows);
}

export const TerminalDrawer = definePrimitive({
  name: "terminal-drawer",
  state: (_context: PrimitiveContext<TerminalDrawerProps>): DrawerState => ({
    rowsVisible: 0,
    columns: 0,
    hits: [],
    scrollOffsets: new Map(),
    resizeByTab: new Map(),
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
      if (!current) return false;
      const actions = props().actions;
      if (key.name === "escape" || (key.name === "newline" && key.ctrl && !key.alt) || (key.name === "char" && key.text === "j" && key.ctrl && !key.alt)) {
        actions.onToggleDrawer();
        return true;
      }
      if (isNewTab(key)) {
        actions.onCreateTab();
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
      if (sequence.length > 0) actions.onInput(current.id, sequence);
      return true;
    }
    function hitAt(x: number, y: number, rect: Rect): Hit | undefined {
      if (y !== rect.y) return undefined;
      return state.hits.find((hit) => x >= hit.x0 && x < hit.x1);
    }
    function mouse(key: Key, rect: Rect): boolean {
      const mouse = key.mouse;
      const current = tab();
      if (!mouse || !current) return false;
      if (mouse.action === "scroll-up") return scroll(current.id, 3);
      if (mouse.action === "scroll-down") return scroll(current.id, -3);
      if (mouse.action !== "press" || mouse.button !== "left") return false;
      const hit = hitAt(mouse.x, mouse.y, rect);
      if (!hit) return false;
      const actions = props().actions;
      if (hit.action === "new") actions.onCreateTab();
      else if (hit.action === "clear") actions.onClear(current.id);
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
      mouse: (key, viewport) => viewport.api.mouse(key, viewport.rect),
      draw: (viewport) => {
        const { frame, rect, props, state } = viewport;
        if (!props.state.open || rect.rows <= 0 || rect.columns <= 0) return;
        const height = Math.max(1, Math.min(rect.rows, props.state.heightRows));
        const drawerRect: Rect = { x: rect.x, y: rect.y, columns: rect.columns, rows: height };
        const bodyRect: Rect = { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: Math.max(0, height - 1) };
        const current = viewport.api.tab();
        notifyResize(viewport, bodyRect.columns, bodyRect.rows);
        state.hits = [];

        paint(frame, { x: drawerRect.x, y: drawerRect.y, columns: drawerRect.columns, rows: 1 }, { bg: 8, fg: 15 });
        let x = drawerRect.x;
        const put = (value: string, style: StyleInput, hit?: Omit<Hit, "x0" | "x1">) => {
          if (x >= drawerRect.x + drawerRect.columns) return;
          const clipped = truncate(value, drawerRect.x + drawerRect.columns - x);
          text(frame, x, drawerRect.y, clipped, style, drawerRect);
          const width = widthOf(clipped);
          if (hit && width > 0) state.hits.push({ ...hit, x0: x, x1: x + width });
          x += width;
        };
        put("[+]", { fg: 15, bg: 8, bold: true }, { action: "new" });
        put(" ", { bg: 8 });
        for (const tab of props.state.tabs) {
          const active = tab.id === current?.id;
          const style: StyleInput = active ? { fg: 16, bg: 15, bold: true } : { fg: 15, bg: 8 };
          put(` ${truncate(tab.title, 18)} `, style, { action: "select", tabId: tab.id });
          put("x", { ...style, dim: !active }, { action: "close", tabId: tab.id });
          put(" ", { bg: 8 });
        }
        put("[clear]", { fg: 15, bg: 8 }, { action: "clear" });
        put(" ", { bg: 8 });
        const backend = current?.emulator.backendName === "libghostty-vt" ? "ghostty-vt" : "vt";
        const hint = ` ${backend}  Esc/Ctrl+J close `;
        const start = Math.max(x, drawerRect.x + drawerRect.columns - widthOf(hint));
        text(frame, start, drawerRect.y, truncate(hint, drawerRect.x + drawerRect.columns - start), { fg: 8, bg: 15 }, drawerRect);

        if (!current) {
          text(frame, bodyRect.x + 1, bodyRect.y, "(no terminal tabs)", { fg: 8 }, bodyRect);
          return;
        }
        const snapshot = current.emulator.snapshot();
        for (let row = 0; row < bodyRect.rows; row += 1) {
          const line = snapshot.lines[row] ?? [];
          let column = bodyRect.x;
          const right = bodyRect.x + bodyRect.columns;
          for (const span of line) {
            if (column >= right) break;
            const room = right - column;
            const value = truncate(span.text, room, "");
            if (value.length === 0) break;
            text(frame, column, bodyRect.y + row, value, terminalStyle(span.style), bodyRect);
            column += widthOf(value);
          }
        }
        if (snapshot.cursor.visible && snapshot.cursor.y < bodyRect.rows && snapshot.cursor.x < bodyRect.columns) {
          frame.cursor = { x: bodyRect.x + snapshot.cursor.x, y: bodyRect.y + snapshot.cursor.y };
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
