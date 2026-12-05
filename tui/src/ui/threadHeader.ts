import { text, truncate, widthOf, type Frame, type Rect } from "tui";

import type { TuiAppState } from "./types.ts";
import { connectionKind, statusGlyph, type T3Styles } from "./theme.ts";

export interface ThreadHeaderActionRects {
  readonly diff: Rect;
  readonly stop: Rect | null;
  readonly copy: Rect | null;
  readonly panel: Rect | null;
  readonly git: Rect | null;
}

function latestAssistantText(state: TuiAppState): string {
  for (let index = state.messages.length - 1; index >= 0; index--) {
    const message = state.messages[index];
    if (message?.role === "assistant" && message.text) return message.text;
  }
  for (let index = (state.feedEntries?.length ?? 0) - 1; index >= 0; index--) {
    const entry = state.feedEntries?.[index];
    if (entry?.type === "message" && entry.message.role === "assistant" && entry.message.text) {
      return entry.message.text;
    }
  }
  return "";
}

function statusStyle(styles: T3Styles, status: NonNullable<TuiAppState["threads"][number]["status"]>): number {
  return styles.status[status] ?? styles.muted;
}

function worktreeBadge(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).filter(Boolean).at(-1) ?? trimmed;
  return `[wt:${name}]`;
}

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

export function drawThreadHeader(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  styles: T3Styles,
): ThreadHeaderActionRects | null {
  if (rect.rows <= 0) return null;
  const activeThread =
    state.threads.find((thread) => thread.id === state.activeThreadId) ??
    state.threads.find((thread) => thread.projectId === state.activeProjectId) ??
    null;
  const title = activeThread?.title ?? "No thread selected";
  const additions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
  const deletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);
  const latest = latestAssistantText(state);
  const stats = state.diffFiles.length > 0 ? `+${additions} -${deletions}` : "±0";
  const connection = connectionKind(state.connection.phase);

  let actionX = rect.x + rect.columns;
  const placeAction = (label: string, options: { readonly required?: boolean } = {}): { readonly rect: Rect; readonly label: string } | null => {
    const available = actionX - rect.x + 1;
    if (available <= 0) return null;
    const columns = Math.min(widthOf(label), available);
    if (columns < widthOf(label) && options.required !== true) return null;
    const shown = truncate(label, columns);
    actionX -= columns;
    const actionRect = { x: actionX, y: rect.y, columns, rows: 1 };
    actionX -= 1;
    return { rect: actionRect, label: shown };
  };
  const panelLabel = state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]";
  const panelAction = placeAction(panelLabel, { required: true });
  const diffAction = placeAction(`[${stats}]`, { required: true });
  const copyAction = latest ? placeAction("[copy]") : null;
  const stopAction = state.canStopRun === true ? placeAction("[stop]") : null;
  const panelRect = panelAction?.rect ?? null;
  const diffRect = diffAction?.rect ?? { x: rect.x + rect.columns, y: rect.y, columns: 0, rows: 1 };
  const copyRect = copyAction?.rect ?? null;
  const stopRect = stopAction?.rect ?? null;

  const vcs = (state.activeVcsStatus ?? null) as { readonly refName?: string | null } | null;
  const branch = activeThread?.branch ?? vcs?.refName ?? null;
  const branchMismatch = Boolean(branch && vcs?.refName && branch !== vcs.refName);
  const gitLabel = branch ? `[${branchMismatch ? "!" : ""}${branch}]` : "";
  const gitAction = gitLabel ? placeAction(gitLabel) : null;
  const gitRect = gitAction?.rect ?? null;

  const provider = activeThread?.provider ?? state.composerControls?.provider ?? state.settings.defaultProvider ?? "";
  const model = activeThread?.modelLabel ?? state.composerControls?.model ?? state.settings.defaultModel ?? "";
  const providerPill = provider && model ? `[${provider}·${model}]` : model ? `[${model}]` : provider ? `[${provider}]` : "";
  const contextGauge = formatContextWindowGauge(state.activeContextWindow);
  const infoParts = [state.connection.phase, providerPill, contextGauge].filter(Boolean);
  const info = infoParts.join(" · ");
  const leftmostActionX = Math.min(
    ...[gitRect, stopRect, copyRect, diffRect, panelRect].filter((actionRect) => actionRect !== null).map((actionRect) => actionRect.x),
    rect.x + rect.columns,
  );
  const infoRight = Math.max(rect.x, leftmostActionX - 2);
  const infoWidth = widthOf(info) + 2;
  const infoX = Math.max(rect.x + 8, infoRight - infoWidth);
  const shownInfo = truncate(info, Math.max(0, infoRight - infoX - 2));

  let x = rect.x;
  if (activeThread) {
    text(frame, x, rect.y, statusGlyph(activeThread.status, frame), statusStyle(styles, activeThread.status), rect);
    x += 2;
  }
  const titleLimit = shownInfo ? infoX - 1 : infoRight;
  const titleWidth = Math.max(0, titleLimit - x);
  x = text(frame, x, rect.y, truncate(title, titleWidth), styles.text, rect);
  const badges = [
    ...(branch ? [`[${branch}]`] : []),
    ...(activeThread?.worktreePath ? [worktreeBadge(activeThread.worktreePath)] : []),
  ];
  for (const badge of badges) {
    if (x + widthOf(badge) + 1 >= titleLimit) break;
    x = text(frame, x, rect.y, ` ${badge}`, styles.muted, rect);
  }
  if (branchMismatch && x + 12 < titleLimit) {
    x = text(frame, x, rect.y, " branch mismatch", styles.approval, rect);
  }

  if (shownInfo) {
    text(frame, infoX, rect.y, "●", styles.connection[connection], rect);
    text(frame, infoX + 2, rect.y, shownInfo, styles.muted, rect);
  }
  if (diffAction) text(frame, diffAction.rect.x, rect.y, diffAction.label, styles.diffAddition, rect);
  if (copyAction) text(frame, copyAction.rect.x, rect.y, copyAction.label, styles.muted, rect);
  if (stopAction) text(frame, stopAction.rect.x, rect.y, stopAction.label, styles.status.error, rect);
  if (gitAction) text(frame, gitAction.rect.x, rect.y, gitAction.label, branchMismatch ? styles.approval : styles.muted, rect);
  if (panelAction) {
    text(
      frame,
      panelAction.rect.x,
      rect.y,
      panelAction.label,
      state.diffDrawerVisible ? styles.sidebarActive : styles.accent,
      rect,
    );
  }
  return { diff: diffRect, stop: stopRect, copy: copyRect, panel: panelRect, git: gitRect };
}
