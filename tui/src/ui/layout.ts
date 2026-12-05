import { drawBox, type Border, type Frame, paint, type Rect, split } from "tui";
import type { T3Styles } from "./theme.ts";
import type { TuiAppState } from "./types.ts";

export const EMPTY_RECT: Rect = { x: 0, y: 0, columns: 0, rows: 0 };
export const SIDEBAR_NARROW_BREAKPOINT = 70;
export const THREE_PANE_BREAKPOINT = 120;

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
  thread: Rect;
  diff: Rect;
  narrow: boolean;
  wide: boolean;
  sidebarMode: PaneMode;
  diffMode: PaneMode;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

export function resolveAppLayout(rect: Rect, state: TuiAppState): T3AppLayout {
  const [header, body, footer] = split3(rect, "rows", [1, -1, 1]);
  const narrow = rect.columns < SIDEBAR_NARROW_BREAKPOINT;
  const wide = rect.columns >= THREE_PANE_BREAKPOINT;
  const sidebarMode: PaneMode = !state.sidebarVisible ? "hidden" : narrow ? "overlay" : "pane";
  const diffMode: PaneMode = !state.diffDrawerVisible ? "hidden" : wide ? "pane" : "overlay";

  let rest = body;
  let sidebar = EMPTY_RECT;
  if (sidebarMode === "pane") {
    const width = clamp(Math.floor(rect.columns * 0.24), 24, 32);
    [sidebar, rest] = split2(rest, "columns", [width, -1], 1);
  }

  let diff = EMPTY_RECT;
  if (diffMode === "pane") {
    const wantsSplit = state.settings.diffLayout === "split";
    const maxWidth = wantsSplit
      ? Math.max(54, Math.min(110, rest.columns - 40))
      : 54;
    const desired = wantsSplit
      ? Math.max(102, Math.floor(rect.columns * 0.56))
      : Math.floor(rect.columns * 0.32);
    const width = clamp(desired, 38, Math.max(38, maxWidth));
    const parts = split2(rest, "columns", [-1, width], 1);
    rest = parts[0];
    diff = parts[1];
  }

  const thread = rest;
  if (sidebarMode === "overlay") {
    sidebar = {
      x: body.x,
      y: body.y,
      columns: Math.max(0, Math.min(34, body.columns - 4)),
      rows: body.rows,
    };
  }
  if (diffMode === "overlay") {
    const width = Math.max(0, Math.min(wide ? 54 : 48, body.columns - 6));
    diff = {
      x: body.x + Math.max(0, body.columns - width),
      y: body.y,
      columns: width,
      rows: body.rows,
    };
  }

  return {
    header,
    body,
    footer,
    sidebar,
    thread,
    diff,
    narrow,
    wide,
    sidebarMode,
    diffMode,
  };
}
