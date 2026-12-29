import type { Frame, Line } from "tui";

import type { McpSignInTarget } from "../../state/mcpSignIn.ts";
import type { RunId, ThreadId, TurnItemId } from "../../t3-bridge/index.ts";
import type { OverlaySource } from "../graphics/fileIcons.ts";

export type ThreadFeedAction =
  | { readonly kind: "toggle-work-group"; readonly groupId: string }
  | { readonly kind: "toggle-run-fold"; readonly runId: RunId }
  | { readonly kind: "toggle-work-entry"; readonly workEntryId: string }
  | { readonly kind: "toggle-user-message"; readonly messageId: string }
  /** Plan cards, subagent groups and folded automation prompts: `plan:<id>` / `subagents:<id>` / `automation:<id>`. */
  | { readonly kind: "toggle-disclosure"; readonly disclosureId: string }
  | { readonly kind: "open-diff" }
  /** A history gap's "Load skipped items" row. */
  | { readonly kind: "load-history-gap"; readonly seamItemId: string }
  | { readonly kind: "retry-prompt"; readonly prompt: string }
  | { readonly kind: "implement-plan"; readonly prompt: string }
  | { readonly kind: "open-child-thread"; readonly threadId: ThreadId }
  | { readonly kind: "stop-subagent"; readonly itemId: TurnItemId }
  | { readonly kind: "copy-text"; readonly text: string; readonly label: string }
  | { readonly kind: "copy-message"; readonly text: string; readonly messageId: string }
  | { readonly kind: "copy-prompt-link"; readonly text: string; readonly messageId: string }
  | {
      readonly kind: "edit-from-here";
      readonly messageId: string;
      readonly turnCount: number;
      readonly checkpointId?: string;
      readonly scopeId?: string;
      readonly promptText: string;
    }
  | { readonly kind: "fork-from-response"; readonly runId: string; readonly messageId: string; readonly title?: string }
  | { readonly kind: "reply-to-response"; readonly messageId: string; readonly text: string }
  | { readonly kind: "open-url"; readonly url: string }
  /** The feedback request card's switch and buttons (`FeedbackRequestCard.tsx`). */
  | {
      readonly kind: "feedback-request";
      readonly op: "toggle-conversation" | "send" | "decline";
      readonly environmentId: string;
      readonly threadId: string;
      readonly itemId: string;
    }
  /** The MCP sign-in card's and notice's buttons (`McpSignInCard.tsx`, `McpSignInAction.tsx`). */
  | { readonly kind: "mcp-sign-in"; readonly op: "begin" | "dismiss" | "turn-off"; readonly target: McpSignInTarget }
  /** The worktree setup card's buttons and the Background setup chip (`WorktreeSetupCard.tsx`). */
  | {
      readonly kind: "worktree-setup";
      readonly op: "details" | "open-terminal" | "work-locally" | "cancel" | "background-chip";
      readonly threadId: ThreadId;
      readonly terminalId?: string;
    };

export interface ThreadFeedActionRow {
  readonly action: ThreadFeedAction;
  readonly start: number;
  readonly rows: number;
  /** First cell and width of the hit target; the whole row when omitted. */
  readonly column?: number;
  readonly columns?: number;
}

/** A Kitty graphics image anchored to a feed line; `column` counts cells from the left of the line. */
export interface FeedImageOverlay {
  readonly line: number;
  readonly column: number;
  readonly columns: number;
  readonly rows: number;
  readonly source: OverlaySource;
}

/** The lines one message's row takes in the feed. */
export interface FeedMessageSpan {
  readonly messageId: string;
  readonly role: string;
  readonly text: string;
  readonly start: number;
  readonly rows: number;
}

export interface ThreadFeedLines {
  readonly lines: Line[];
  readonly actionRows: readonly ThreadFeedActionRow[];
  readonly messages?: readonly FeedMessageSpan[];
  readonly imageOverlays?: readonly FeedImageOverlay[];
}
const markdownDetailsOpenState = new Map<string, boolean>();

export function markdownDetailsStateRecord(): Record<string, boolean> {
  return Object.fromEntries(markdownDetailsOpenState);
}

export function toggleMarkdownDetailsOpen(detailsKey: string, currentlyOpen: boolean): void {
  markdownDetailsOpenState.set(detailsKey, !currentlyOpen);
}

// ── Message action copy flash ───────────────────────────────────────────────
// `[Copy]` under a message reads `Copied` for a moment after a click. Flashes live per app frame.

const MESSAGE_COPY_FLASH_MS = 1500;
const messageCopyFlashes = new WeakMap<Frame, Map<string, ReturnType<typeof setTimeout>>>();

/** Marks `key` (`copy:<messageId>` / `link:<messageId>`) as just copied and calls `done` once the flash ends. */
export function flashMessageCopied(frame: Frame, key: string, done: () => void): void {
  let flashes = messageCopyFlashes.get(frame);
  if (flashes === undefined) {
    flashes = new Map();
    messageCopyFlashes.set(frame, flashes);
  }
  const previous = flashes.get(key);
  if (previous !== undefined) clearTimeout(previous);
  const timer = setTimeout(() => {
    flashes.delete(key);
    done();
  }, MESSAGE_COPY_FLASH_MS);
  timer.unref?.();
  flashes.set(key, timer);
}

export function isMessageCopied(frame: Frame, key: string): boolean {
  return messageCopyFlashes.get(frame)?.has(key) === true;
}

/** Changes whenever the set of flashing copy buttons does, so cached feed lines can invalidate on it. */
export function messageCopyFlashSignature(frame: Frame): string {
  return [...(messageCopyFlashes.get(frame)?.keys() ?? [])].join("|");
}
