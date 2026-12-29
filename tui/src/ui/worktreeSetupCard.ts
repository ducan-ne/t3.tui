/**
 * Web's `WorktreeSetupCard.tsx` as feed rows: the stages of a worktree being made (fetch, checkout,
 * submodules, setup script, agent) with their durations, the setup script's output tail, and a row of
 * Details, Open terminal, Work locally and Cancel. A setup that handed over to the agent and still runs
 * its script is `embedded`: no Cancel or Work locally, and its progress sits behind the Background setup
 * chip (`TimelineWorkGroupRows.tsx` `BackgroundWorktreeSetupChip`).
 */
import { type Line, truncate, widthOf } from "tui";

import { T3Shared, T3State, T3WorkLog, type ThreadId, type WorktreeSetupSnapshot } from "../t3-bridge/index.ts";
import type { T3Styles } from "./theme.ts";
import type { ThreadFeedAction, ThreadFeedActionRow } from "./threadFeed/types.ts";

type Stage = WorktreeSetupSnapshot["stages"][number];
export type WorktreeSetupOp = Extract<ThreadFeedAction, { readonly kind: "worktree-setup" }>["op"];

export interface WorktreeSetupCardOptions {
  readonly columns: number;
  readonly styles: T3Styles;
  /** The frame's spinner glyph for a running stage. */
  readonly spinner: string;
  readonly nowMs: number;
  readonly embedded: boolean;
  readonly detailsOpen: boolean;
  /** The setup terminal can be opened: the thread is the active one and the setup has a script. */
  readonly canOpenTerminal: boolean;
  /** This client holds the message the setup was started for, so it can send it again in local mode. */
  /** Shown under Details while the server still checks the project. */
  readonly projectRoot?: string | undefined;
  readonly canWorkLocally: boolean;
}

const OUTPUT_TAIL_LINES = 4;

/** Web's `headerLabel`. */
export function worktreeSetupHeaderLabel(snapshot: WorktreeSetupSnapshot): string {
  switch (snapshot.phase) {
    case "running":
      return "Setting up worktree…";
    case "done":
      return snapshot.stages.some((stage) => stage.status === "failed")
        ? "Worktree ready, setup script failed"
        : "Worktree ready";
    case "failed":
      return "Worktree setup failed";
    case "cancelled":
      return "Worktree setup cancelled";
  }
}

function elapsedLabel(startedAt: string | null, endedAt: string | null, running: boolean, nowMs: number): string {
  if (startedAt === null) return "";
  const start = Date.parse(startedAt);
  const end = endedAt !== null ? Date.parse(endedAt) : running ? nowMs : Number.NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  return T3Shared.OrchestrationTimingCopy.formatDuration(Math.max(0, end - start));
}

function stageGlyph(status: Stage["status"], spinner: string): string {
  switch (status) {
    case "done":
      return "✓";
    case "running":
      return spinner;
    case "failed":
      return "✗";
    case "warning":
      return "⚠";
    case "skipped":
      return "−";
    case "pending":
      return "○";
  }
}

function stageStyle(status: Stage["status"], styles: T3Styles): number {
  switch (status) {
    case "failed":
      return styles.status.error;
    case "warning":
      return styles.status.waiting_approval;
    case "pending":
      return styles.subtle;
    case "running":
      return styles.status.working;
    default:
      return styles.muted;
  }
}

/** Web's `StageRow` trailing text: the percent while checking out, a skipped stage's reason, else its detail. */
function stageTrailing(stage: Stage): string {
  if (stage.status === "pending") return "";
  if (stage.status === "skipped") return stage.detail ?? "skipped";
  if (stage.id === "checkout" && stage.status === "running" && stage.percent !== null) return `${stage.percent}%`;
  return stage.detail ?? "";
}

function row(out: Line[], columns: number, left: string, leftStyle: number, right: string, rightStyle: number, indent = 2): void {
  const rightWidth = widthOf(right);
  const room = Math.max(4, columns - indent - rightWidth - (rightWidth > 0 ? 2 : 0));
  const label = truncate(left, room);
  const gap = Math.max(1, columns - indent - widthOf(label) - rightWidth);
  out.push([
    { text: " ".repeat(indent), style: 0 },
    { text: label, style: leftStyle },
    ...(rightWidth > 0 ? [{ text: " ".repeat(gap), style: 0 }, { text: right, style: rightStyle }] : []),
  ]);
}

function tailRows(out: Line[], stage: Stage, columns: number, styles: T3Styles): void {
  for (const tailLine of stage.tail.slice(-OUTPUT_TAIL_LINES)) {
    out.push([
      { text: "    │ ", style: styles.muted },
      { text: truncate(tailLine, Math.max(4, columns - 6)), style: stage.status === "failed" ? styles.status.error : styles.muted },
    ]);
  }
}

/** The server is still checking the project: nothing can be cancelled or moved to the checkout yet. */
const isCheckingProject = (snapshot: WorktreeSetupSnapshot) =>
  snapshot.stages.some((stage) => stage.id === "check-project" && stage.status === "running");

function detailRows(out: Line[], snapshot: WorktreeSetupSnapshot, options: WorktreeSetupCardOptions): void {
  const entries: readonly (readonly [string, string | null | undefined])[] = [
    ["Project", isCheckingProject(snapshot) ? options.projectRoot : undefined],
    ["Branch", snapshot.branch],
    ["Base", snapshot.baseRef],
    ["Path", snapshot.worktreePath],
    ["Setup", snapshot.setupScript?.command],
  ];
  for (const [label, value] of entries) {
    if (value === null || value === undefined || value === "") continue;
    const head = `${label.padEnd(8)}`;
    out.push([
      { text: `    ${head}`, style: options.styles.muted },
      { text: truncate(value, Math.max(4, options.columns - 4 - head.length)), style: options.styles.text },
    ]);
  }
}

/** Appends the card for `snapshot` to `out`, recording each button's target in `actions`. */
export function appendWorktreeSetupCard(
  out: Line[],
  actions: ThreadFeedActionRow[],
  snapshot: WorktreeSetupSnapshot,
  options: WorktreeSetupCardOptions,
): void {
  const { styles, columns } = options;
  const running = snapshot.phase === "running";
  const threadId: ThreadId = snapshot.threadId;
  const setupStage = snapshot.stages.find((stage) => stage.id === "setup-script");
  const collapsed = options.embedded && !running;
  const showHeader = !options.embedded && !running && snapshot.phase !== "done";
  if (showHeader) {
    const tone = snapshot.phase === "failed" ? styles.status.error : styles.muted;
    row(out, columns, worktreeSetupHeaderLabel(snapshot), tone, elapsedLabel(snapshot.startedAt, snapshot.endedAt, false, options.nowMs), styles.muted, 1);
  }
  if (collapsed) {
    const failed =
      snapshot.phase === "failed" ||
      snapshot.phase === "cancelled" ||
      snapshot.stages.some((stage) => stage.id === "setup-script" && stage.status === "failed");
    const status: Stage["status"] = failed ? "failed" : "done";
    row(
      out,
      columns,
      `${stageGlyph(status, options.spinner)} ${worktreeSetupHeaderLabel(snapshot)}`,
      stageStyle(status, styles),
      elapsedLabel(snapshot.startedAt, snapshot.endedAt, false, options.nowMs),
      styles.muted,
    );
  } else {
    for (const stage of snapshot.stages) {
      const label =
        stage.id === "setup-script" && snapshot.setupScript?.name
          ? snapshot.setupScript.name
          : T3State.ContractLabels.worktreeSetupStageLabel(stage.id);
      const elapsed =
        stage.status === "skipped" || stage.status === "pending"
          ? ""
          : elapsedLabel(stage.startedAt, stage.endedAt ?? snapshot.endedAt, running, options.nowMs);
      const trailing = [stageTrailing(stage), elapsed].filter((part) => part.length > 0).join("  ");
      row(out, columns, `${stageGlyph(stage.status, options.spinner)} ${label}`, stageStyle(stage.status, styles), trailing, styles.muted);
      const showTail = stage.id === "setup-script" && (stage.status === "failed" || (stage.status === "running" && stage.tail.length > 0));
      if (showTail) tailRows(out, stage, columns, styles);
    }
  }
  if (snapshot.phase === "failed" && snapshot.error) {
    out.push([{ text: `    ${truncate(snapshot.error, Math.max(4, columns - 4))}`, style: styles.muted }]);
  }

  const buttons: { readonly label: string; readonly op: WorktreeSetupOp; readonly terminalId?: string }[] = [
    { label: `[${options.detailsOpen ? "▾" : "▸"} Details]`, op: "details" },
  ];
  const terminalId = snapshot.setupScript?.terminalId;
  if (options.canOpenTerminal && terminalId !== undefined && setupStage !== undefined && setupStage.status !== "pending") {
    buttons.push({ label: "[Open terminal]", op: "open-terminal", terminalId });
  }
  const checkingProject = isCheckingProject(snapshot);
  if (!options.embedded && running && !checkingProject && options.canWorkLocally) buttons.push({ label: "[Work locally]", op: "work-locally" });
  if (!options.embedded && running && !checkingProject) buttons.push({ label: "[Cancel]", op: "cancel" });
  const rowIndex = out.length;
  const parts: Line = [{ text: "  ", style: 0 }];
  let column = 2;
  for (const button of buttons) {
    if (column > 2) {
      parts.push({ text: "  ", style: 0 });
      column += 2;
    }
    parts.push({ text: button.label, style: styles.muted });
    actions.push({
      action: { kind: "worktree-setup", op: button.op, threadId, ...(button.terminalId === undefined ? {} : { terminalId: button.terminalId }) },
      start: rowIndex,
      rows: 1,
      column,
      columns: widthOf(button.label),
    });
    column += widthOf(button.label);
  }
  out.push(parts);
  if (options.detailsOpen) {
    detailRows(out, snapshot, options);
    // The collapsed card has no stage rows, so a failed script is explained under Details.
    if (collapsed && setupStage?.status === "failed") {
      if (setupStage.detail) out.push([{ text: `    ${truncate(setupStage.detail, Math.max(4, columns - 4))}`, style: styles.muted }]);
      tailRows(out, setupStage, columns, styles);
    }
  }
  out.push([]);
}

/** Web's `backgroundWorktreeSetup`: the setup script still runs after the agent started. */
export function isBackgroundWorktreeSetup(snapshot: WorktreeSetupSnapshot | null, latestRunStarted: boolean): snapshot is WorktreeSetupSnapshot {
  return (
    snapshot !== null &&
    snapshot.phase === "running" &&
    T3WorkLog.WorktreeSetup.worktreeSetupAgentStarted(snapshot) &&
    latestRunStarted
  );
}

/** The card's Details and the background chip's popover, open or closed per thread (web keeps them in component state). */
const detailsOpenThreads = new Set<string>();
const chipOpenThreads = new Set<string>();

export function isWorktreeSetupDetailsOpen(threadKey: string): boolean {
  return detailsOpenThreads.has(threadKey);
}

export function isBackgroundSetupChipOpen(threadKey: string): boolean {
  return chipOpenThreads.has(threadKey);
}

export function toggleWorktreeSetupDetails(threadKey: string): void {
  if (!detailsOpenThreads.delete(threadKey)) detailsOpenThreads.add(threadKey);
}

export function toggleBackgroundSetupChip(threadKey: string): void {
  if (!chipOpenThreads.delete(threadKey)) chipOpenThreads.add(threadKey);
}

/** The chip a working row carries while the setup runs in the background (`BackgroundWorktreeSetupChip`). */
export function appendBackgroundSetupChip(
  out: Line[],
  actions: ThreadFeedActionRow[],
  snapshot: WorktreeSetupSnapshot,
  options: { readonly styles: T3Styles; readonly spinner: string; readonly open: boolean },
): void {
  const label = `[${options.spinner} Background setup ${options.open ? "▾" : "▸"}]`;
  actions.push({
    action: { kind: "worktree-setup", op: "background-chip", threadId: snapshot.threadId },
    start: out.length,
    rows: 1,
    column: 2,
    columns: widthOf(label),
  });
  out.push([{ text: "  ", style: 0 }, { text: label, style: options.styles.muted }]);
}
