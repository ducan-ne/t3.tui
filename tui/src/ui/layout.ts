import { drawBox, type Border, type Frame, paint, type Rect, split } from "tui";
import type { T3Styles } from "./theme.ts";
import type { TuiAppState } from "./types.ts";

export const EMPTY_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 };
export const SIDEBAR_NARROW_BREAKPOINT = 70;
export const THREE_PANE_BREAKPOINT = 120;
export const SIDEBAR_MIN_WIDTH = 18;
export const SIDEBAR_MAX_WIDTH = 56;
export const DIFF_MIN_WIDTH = 32;
export const DIFF_MAX_WIDTH = 120;

export function split2(
  rect: Rect,
  axis: "rows" | "columns",
  sizes: readonly [number, number],
  gap = 0,
): [Rect, Rect] {
  const parts = split(rect, axis, sizes, gap);
  return [parts[0] ?? EMPTY_RECT, parts[1] ?? EMPTY_RECT];
}

export function split3(
  rect: Rect,
  axis: "rows" | "columns",
  sizes: readonly [number, number, number],
  gap = 0,
): [Rect, Rect, Rect] {
  const parts = split(rect, axis, sizes, gap);
  return [parts[0] ?? EMPTY_RECT, parts[1] ?? EMPTY_RECT, parts[2] ?? EMPTY_RECT];
}

export interface PaneOptions {
  title?: string;
  focused?: boolean;
  border?: Border;
  styles: T3Styles;
}

export function drawPane(frame: Frame, rect: Rect, options: PaneOptions): Rect {
  if (rect.columns < 2 || rect.rows < 2) {
    return EMPTY_RECT;
  }
  paint(frame, rect, options.styles.pane);
  return drawBox(frame.cells, rect, {
    border: options.border ?? "rounded",
    style: options.focused ? options.styles.paneBorderFocused : options.styles.paneBorder,
    ...(options.title ? { title: options.title, titleStyle: options.styles.paneTitle } : {}),
  });
}

export type PaneMode = "hidden" | "pane" | "overlay";

export interface T3AppLayout {
  header: Rect;
  body: Rect;
  footer: Rect;
  sidebar: Rect;
  sidebarDivider: Rect;
  thread: Rect;
  diffDivider: Rect;
  diff: Rect;
  terminal: Rect;
  narrow: boolean;
  wide: boolean;
  sidebarMode: PaneMode;
  diffMode: PaneMode;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function resolveAppLayout(rect: Rect, state: TuiAppState): T3AppLayout {
  const hasFooter = state.threadToast != null || Boolean(state.statusMessage && state.statusMessage.trim().length > 0);
  const [header, body, footer] = hasFooter
    ? split3(rect, "rows", [1, -1, 1])
    : [...split2(rect, "rows", [1, -1]), EMPTY_RECT] as [Rect, Rect, Rect];
  const narrow = rect.columns < SIDEBAR_NARROW_BREAKPOINT;
  const wide = rect.columns >= THREE_PANE_BREAKPOINT;
  const sidebarMode: PaneMode = !state.sidebarVisible ? "hidden" : narrow ? "overlay" : "pane";
  const diffMode: PaneMode = !state.diffDrawerVisible ? "hidden" : wide ? "pane" : "overlay";

  let mainBody = body;
  let terminal = EMPTY_RECT;
  if (state.terminalDrawerVisible === true && body.rows >= 10) {
    const desiredRows = state.terminalHeightRows ?? Math.floor(body.rows * 0.32);
    const terminalRows = clamp(desiredRows, 5, Math.max(5, body.rows - 6));
    [mainBody, terminal] = split2(body, "rows", [-1, terminalRows], 0);
  }

  let rest = mainBody;
  let sidebar = EMPTY_RECT;
  let sidebarDivider = EMPTY_RECT;
  if (sidebarMode === "pane") {
    const defaultWidth = clamp(Math.floor(rect.columns * 0.24), 24, 32);
    const maxSidebar = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, mainBody.columns - 36));
    const width =
      state.sidebarWidth === undefined
        ? defaultWidth
        : clamp(Math.round(state.sidebarWidth), SIDEBAR_MIN_WIDTH, maxSidebar);
    [sidebar, rest] = split2(rest, "columns", [width, -1], 1);
    sidebarDivider = {
      x: sidebar.x + sidebar.columns,
      y: mainBody.y,
      columns: 1,
      rows: mainBody.rows,
    };
  }

  let diff = EMPTY_RECT;
  let diffDivider = EMPTY_RECT;
  if (diffMode === "pane") {
    const wantsSplit = state.settings.diffLayout === "split";
    const maxDefault = wantsSplit
      ? Math.max(54, Math.min(110, rest.columns - 40))
      : 54;
    const defaultDesired = wantsSplit
      ? Math.max(102, Math.floor(rect.columns * 0.56))
      : Math.floor(rect.columns * 0.32);
    const maxCustom = Math.max(DIFF_MIN_WIDTH, Math.min(DIFF_MAX_WIDTH, rest.columns - 32));
    const width =
      state.diffDrawerWidth === undefined
        ? clamp(defaultDesired, 38, Math.max(38, maxDefault))
        : clamp(Math.round(state.diffDrawerWidth), DIFF_MIN_WIDTH, maxCustom);
    const parts = split2(rest, "columns", [-1, width], 1);
    rest = parts[0];
    diff = parts[1];
    diffDivider = {
      x: rest.x + rest.columns,
      y: mainBody.y,
      columns: 1,
      rows: mainBody.rows,
    };
  }

  const thread = rest;
  if (sidebarMode === "overlay") {
    sidebar = {
      x: mainBody.x,
      y: mainBody.y,
      columns: Math.max(0, Math.min(34, mainBody.columns - 4)),
      rows: mainBody.rows,
    };
  }
  if (diffMode === "overlay") {
    const width = Math.max(0, Math.min(wide ? 54 : 48, mainBody.columns - 6));
    diff = {
      x: mainBody.x + Math.max(0, mainBody.columns - width),
      y: mainBody.y,
      columns: width,
      rows: mainBody.rows,
    };
  }

  return {
    header,
    body,
    footer,
    sidebar,
    sidebarDivider,
    thread,
    diffDivider,
    diff,
    terminal,
    narrow,
    wide,
    sidebarMode,
    diffMode,
  };
}
