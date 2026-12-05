import { type Frame, paint, text, truncate, widthOf } from "tui";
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
  const hint = state.statusHint ?? "Ctrl+K palette · Ctrl+B sidebar · Ctrl+D diff · Ctrl+C quit";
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
  renderThreadView(frame, layout.thread, state, actions, styles, options);
  if (layout.diffMode !== "hidden") {
    renderDiffDrawer(frame, layout.diff, state, actions, styles, options);
  }
  if (layout.sidebarMode !== "hidden") {
    renderSidebar(frame, layout.sidebar, state, actions, styles);
  }
  renderFooter(frame, state, styles);
  renderActiveModal(frame, state, actions, styles, options);
}
