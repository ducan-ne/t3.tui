/**
 * The stretches left out of a turn too long to load whole: where each "Load skipped items" row goes (web's and
 * mobile's `historyGapSeamsByRow`), how it reads (web's `TimelineHistoryGap`), and the view held still while it fills.
 */
import { widthOf, type Frame, type Line } from "tui";

import { T3State, T3WorkLog } from "../../t3-bridge/index.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppState } from "../types.ts";
import type { FeedMessageSpan, ThreadFeedActionRow } from "./types.ts";

type FeedEntry = T3WorkLog.ThreadFeed.ThreadFeedEntry;

/** The seams drawn before each entry; the `null` key holds those past the last one. */
export function historyGapsByEntry(
  gaps: TuiAppState["historyGaps"],
  entries: readonly FeedEntry[],
): ReadonlyMap<string | null, readonly string[]> {
  return T3State.ThreadHistoryMergeState.historyGapSeamsByRow(
    gaps,
    entries,
    T3WorkLog.ThreadFeed.feedEntryHistoryEndOrdinal,
    // A collapsed fold stands for the gap inside its run.
    (entry) => (entry.type === "run-fold" && !entry.expanded ? entry.runId : undefined),
  );
}

export function appendHistoryGap(
  out: Line[],
  actions: ThreadFeedActionRow[],
  state: TuiAppState,
  seamItemId: string,
  columns: number,
  styles: T3Styles,
): void {
  const start = out.length;
  const loading = state.historyLoading === true;
  const label = loading ? "Loading skipped items…" : "Load skipped items";
  const rule = Math.max(2, Math.floor((columns - widthOf(label) - 2) / 2));
  out.push([
    { text: `${"╌".repeat(rule)} `, style: styles.paneBorder },
    { text: label, style: loading ? styles.muted : styles.accent },
    { text: ` ${"╌".repeat(rule)}`, style: styles.paneBorder },
  ]);
  if (!loading && state.historyError) {
    const retry = " [Retry]";
    let error = `⚠ ${state.historyError}`;
    const room = Math.max(1, columns - widthOf(retry));
    if (widthOf(error) > room) {
      while (error.length > 0 && widthOf(error) >= room) error = error.slice(0, -1);
      error += "…";
    }
    out.push([{ text: error, style: styles.approval }, { text: retry, style: styles.accent }]);
  }
  // The row stays a target while loading, so focus is not lost; pressing it then does nothing.
  actions.push({ action: { kind: "load-history-gap", seamItemId }, start, rows: out.length - start });
  out.push([]);
}

interface GapView {
  readonly scrollKey: string;
  readonly total: number;
  readonly gapLine: number;
  /** The message before the gap: rows loading into the gap or below it never move it. */
  readonly anchor: { readonly messageId: string; readonly start: number } | undefined;
}

const gapViews = new WeakMap<Frame, GapView>();

interface TranscriptRows {
  readonly total: number;
  readonly messages: readonly FeedMessageSpan[];
}

/**
 * The transcript keeps its distance from the end, which holds the rows below a gap still as it fills. A view at or
 * above the gap holds what is above it instead. Returns the offset to scroll to, or null to leave the view alone.
 */
export function heldGapOffset(
  frame: Frame,
  scrollKey: string,
  offset: number,
  atEnd: boolean,
  { total, messages }: TranscriptRows,
): number | null {
  const drawn = gapViews.get(frame);
  if (drawn === undefined || drawn.scrollKey !== scrollKey || atEnd) return null;
  const shift = total - drawn.total;
  // Where the view was before the scroll area moved it to keep its distance from the end.
  const previous = offset - shift;
  if (previous > drawn.gapLine) return null;
  const { anchor } = drawn;
  const start = anchor === undefined ? undefined : messages.find((message) => message.messageId === anchor.messageId)?.start;
  const moved = anchor === undefined || start === undefined ? 0 : start - anchor.start;
  return moved === shift ? null : previous + moved;
}

export function rememberGapView(
  frame: Frame,
  scrollKey: string,
  actionRows: readonly ThreadFeedActionRow[],
  { total, messages }: TranscriptRows,
): void {
  const gap = actionRows.find((row) => row.action.kind === "load-history-gap");
  if (gap === undefined) {
    gapViews.delete(frame);
    return;
  }
  const before = messages.findLast((message) => message.start < gap.start);
  gapViews.set(frame, {
    scrollKey,
    total,
    gapLine: gap.start,
    anchor: before === undefined ? undefined : { messageId: before.messageId, start: before.start },
  });
}
