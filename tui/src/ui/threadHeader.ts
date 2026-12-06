import {
  definePrimitive,
  text,
  truncate,
  widthOf,
  type Frame,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";

import { uiIcons } from "./icons.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export interface ThreadHeaderActionRects {
  readonly details: Rect | null;
  readonly diff: Rect | null;
  readonly stop: Rect | null;
  readonly panel: Rect | null;
  readonly project: Rect | null;
  readonly parentThread: Rect | null;
  readonly activeThread: Rect | null;
  readonly more?: Rect | null;
}

interface HeaderHitAreaProps extends RootProps {
  onPress(): void;
}

const HeaderHitArea = definePrimitive({
  name: "t3-thread-header-hit-area",
  state: (_context: PrimitiveContext<HeaderHitAreaProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      focusable: false,
      mouse: (key, area) => {
        const mouse = key.mouse;
        if (mouse?.action === "press" && mouse.button === "left") {
          area.props.onPress();
          return true;
        }
        return false;
      },
    });
    return { Root, Area };
  },
});

function compactTokens(value: number): string {
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}m`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}k`;
  return `${Math.round(value)}`;
}

export function formatContextWindowGauge(snapshot: TuiAppState["activeContextWindow"]): string | null {
  if (!snapshot?.usedTokens) return null;
  const used = compactTokens(snapshot.usedTokens);
  if (!snapshot.maxTokens) return `[ctx ${used}]`;
  const percent = snapshot.usedPercentage === null ? "" : ` ${Math.round(snapshot.usedPercentage)}%`;
  return `[ctx ${used}/${compactTokens(snapshot.maxTokens)}${percent}]`;
}

function drawHitArea(
  frame: Frame,
  id: string,
  label: string,
  rect: Rect,
  onPress: (() => void) | null,
  draw: () => void,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  if (onPress === null) {
    draw();
    return;
  }
  HeaderHitArea.Root(frame, { id, label, onPress }, (hit) => {
    HeaderHitArea.Area(hit, rect, draw, { value: id, label });
  });
}

export function drawThreadHeader(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  styles: T3Styles,
  actions?: TuiAppActions,
  options: { readonly detailsOpen?: boolean } = {},
): ThreadHeaderActionRects | null {
  if (rect.rows <= 0 || rect.columns <= 0) return null;
  const activeThread =
    state.threads.find((thread) => thread.id === state.activeThreadId) ?? null;
  const hasActiveThread = activeThread !== null;
  const additions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
  const deletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);

  let actionX = rect.x + rect.columns;
  const placeAction = (
    label: string,
    options: { readonly required?: boolean } = {},
  ): { readonly rect: Rect; readonly label: string } | null => {
    const available = actionX - rect.x;
    if (available <= 0) return null;
    const columns = Math.min(widthOf(label), available);
    if (columns < widthOf(label) && options.required !== true) return null;
    if (columns <= 0) return null;
    actionX -= columns;
    const actionRect = { x: actionX, y: rect.y, columns, rows: 1 };
    actionX -= 1;
    return { rect: actionRect, label: truncate(label, columns) };
  };

  const stopAction = state.canStopRun === true ? placeAction("[■ Stop]") : null;
  const diffAction = state.diffFiles.length > 0 ? placeAction(`[+${additions} -${deletions}]`) : null;
  const actionRects = [stopAction, diffAction]
    .filter((action) => action !== null)
    .map((action) => action.rect);
  const leftmostActionX = actionRects.length === 0 ? rect.x + rect.columns : Math.min(...actionRects.map((actionRect) => actionRect.x));
  const metaBudget = Math.max(0, leftmostActionX - rect.x - 1);
  const icons = uiIcons();

  if (!hasActiveThread) {
    if (metaBudget > 0) {
      text(frame, rect.x, rect.y, truncate("No thread selected", metaBudget), styles.muted, rect);
    }
  } else if (metaBudget > 0) {
    const metaParts: string[] = [];
    const statusLabel =
      activeThread.status === "working"
        ? "● working"
        : activeThread.status === "waiting_approval"
          ? "! approval"
          : activeThread.status === "waiting_input"
            ? "◉ input"
            : activeThread.status === "error"
              ? "● error"
              : activeThread.status === "settled"
                ? `${icons.check} settled`
                : null;
    if (statusLabel !== null) {
      metaParts.push(statusLabel);
    }
    let linkedPrNumber: number | null = null;
    for (const candidate of state.pullRequestEntries ?? []) {
      if (typeof candidate !== "object" || candidate === null) continue;
      const pr = candidate as {
        readonly threadId?: unknown;
        readonly headBranch?: unknown;
        readonly number?: unknown;
      };
      if (
        (pr.threadId === activeThread.id || (activeThread.branch != null && pr.headBranch === activeThread.branch)) &&
        typeof pr.number === "number"
      ) {
        linkedPrNumber = pr.number;
        break;
      }
    }
    if (linkedPrNumber !== null) {
      metaParts.push(`${icons.pullRequest} #${linkedPrNumber}`);
    }
    if (metaParts.length > 0) {
      const metaText = truncate(metaParts.join(" · "), metaBudget);
      const metaStyle =
        activeThread.status === "error"
          ? styles.status.error
          : activeThread.status === "waiting_approval"
            ? styles.approval
            : activeThread.status === "working"
              ? styles.accent
              : styles.muted;
      text(frame, rect.x, rect.y, metaText, metaStyle, rect);
    }
  }

  const drawAction = (
    key: string,
    action: { readonly rect: Rect; readonly label: string } | null,
    style: number,
    onPress: (() => void) | null,
  ) => {
    if (action === null) return;
    drawHitArea(frame, `t3-thread-header-${key}`, action.label, action.rect, onPress, () => {
      text(frame, action.rect.x, rect.y, action.label, style, rect);
    });
  };
  drawAction(
    "diff",
    diffAction,
    styles.diffAddition,
    actions ? () => actions.toggleDiffDrawer() : null,
  );
  drawAction(
    "stop",
    stopAction,
    styles.status.error,
    actions ? () => actions.stopActiveRun?.() : null,
  );

  return {
    details: null,
    diff: diffAction?.rect ?? null,
    stop: stopAction?.rect ?? null,
    panel: null,
    project: null,
    parentThread: null,
    activeThread: null,
    more: null,
  };
}
