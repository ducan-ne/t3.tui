import type { Line } from "tui";

import type { RunId, ThreadId, TurnItemId } from "../../t3-bridge/index.ts";
import type { OverlaySource } from "../graphics/fileIcons.ts";

export type ThreadFeedAction =
  | { readonly kind: "toggle-work-group"; readonly groupId: string }
  | { readonly kind: "toggle-run-fold"; readonly runId: RunId }
  | { readonly kind: "implement-plan"; readonly prompt: string }
  | { readonly kind: "open-child-thread"; readonly threadId: ThreadId }
  | { readonly kind: "stop-subagent"; readonly itemId: TurnItemId }
  | { readonly kind: "copy-text"; readonly text: string; readonly label: string }
  | { readonly kind: "open-url"; readonly url: string };

export interface ThreadFeedActionRow {
  readonly action: ThreadFeedAction;
  readonly start: number;
  readonly rows: number;
}

/** A Kitty graphics image anchored to a feed line; `column` counts cells from the left of the line. */
export interface FeedImageOverlay {
  readonly line: number;
  readonly column: number;
  readonly columns: number;
  readonly rows: number;
  readonly source: OverlaySource;
}

export interface ThreadFeedLines {
  readonly lines: Line[];
  readonly actionRows: readonly ThreadFeedActionRow[];
  readonly imageOverlays?: readonly FeedImageOverlay[];
}
const markdownDetailsOpenState = new Map<string, boolean>();

export function markdownDetailsStateRecord(): Record<string, boolean> {
  return Object.fromEntries(markdownDetailsOpenState);
}

export function toggleMarkdownDetailsOpen(detailsKey: string, currentlyOpen: boolean): void {
  markdownDetailsOpenState.set(detailsKey, !currentlyOpen);
}
