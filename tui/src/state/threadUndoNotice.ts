/**
 * The sidebar's undo notice, ported from web `hooks/showThreadUndoNotice.ts` (the notice state machine) and
 * `components/sidebar/SidebarThreadUndoNotice.tsx` (its copy). Each undoable thread action (Settled, Snoozed,
 * Unpinned, Archived) registers an undo; the notice groups the live ones of the latest action, lasts five seconds,
 * and `undoLatest` runs the group. Whether an undo is still valid is decided by the shared `threadUndo` claims
 * (`begin`/`invalidate`), which this reuses through the bridge.
 *
 * The web module holds this state in module scope and a zustand store; the terminal keeps it per controller so each
 * live store owns its notice, and publishes the view the sidebar draws.
 */
import * as Cause from "effect/Cause";

import { T3State } from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

const ThreadUndo = T3State.ThreadUndoState;

export type ThreadUndoAction = "Settled" | "Snoozed" | "Unpinned" | "Archived" | "Discarded";

/** An undo that declined to run (a discarded draft whose composer has new text): it stays in the notice. */
export type ThreadUndoResult = ProviderCommandResult<unknown> | { readonly _tag: "Refused"; readonly message: string };

export interface ThreadUndoOptions {
  readonly action: ThreadUndoAction;
  readonly undo: () => Promise<ThreadUndoResult>;
  readonly failureTitle: string;
  readonly claim: ReturnType<typeof ThreadUndo.begin>;
  readonly commit?: () => void;
}

/** What the sidebar draws: web's `SHORT_SUMMARY` text, the full summary, and whether the chord claims the text field. */
export interface ThreadUndoNoticeView {
  readonly action: ThreadUndoAction;
  readonly count: number;
  /** Web's `SHORT_SUMMARY`: `Settled,` or `Settled 2,`. */
  readonly summary: string;
  /** Web's `SUMMARY`, announced to screen readers: `Settled 2 threads`. */
  readonly fullSummary: string;
  /** `threadUndoClaimsShortcut`: a new notice owns the undo chord inside a text field until another key is pressed. */
  readonly claimsShortcut: boolean;
}

/** Web's notice lifetime. */
export const THREAD_UNDO_NOTICE_MS = 5_000;

const threads = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);
const drafts = (count: number) => (count === 1 ? "1 draft" : `${count} drafts`);
/** What an action counts: web says `1 draft` for a discard and `1 thread` for the rest. */
const things = (action: ThreadUndoAction, count: number) => (action === "Discarded" ? drafts(count) : threads(count));

/** Web's `SUMMARY`. */
export function threadUndoSummary(action: ThreadUndoAction, count: number): string {
  return `${action} ${things(action, count)}`;
}

/** Web's `UNDONE`. */
export function threadUndoneSummary(action: ThreadUndoAction, count: number): string {
  const what = action === "Settled" ? "settle" : action === "Snoozed" ? "snooze" : action === "Unpinned" ? "unpin" : action === "Discarded" ? "discard" : "archive";
  return `Undid ${what} of ${things(action, count)}`;
}

/** Web's `SHORT_SUMMARY`. */
export function threadUndoShortSummary(action: ThreadUndoAction, count: number): string {
  return count === 1 ? `${action},` : `${action} ${count},`;
}

export interface ThreadUndoNoticesDependencies {
  readonly publish: (notice: ThreadUndoNoticeView | null) => void;
  /** Web's error toast: `title`, then the failure message. */
  readonly reportFailure: (title: string, error: unknown) => void;
  /** Web's polite announcement. */
  readonly announce: (message: string) => void;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
}

export interface ThreadUndoNotices {
  /** Web's `showThreadUndoNotice`. */
  show(options: ThreadUndoOptions): void;
  /** Web's `undoLatestThreadAction`: false when there is no notice. */
  undoLatest(): boolean;
  /** Web's `releaseThreadUndoShortcut`: any other key or text edit hands the chord back to text fields. */
  releaseShortcut(): void;
  dispose(): void;
}

export function createThreadUndoNotices(deps: ThreadUndoNoticesDependencies): ThreadUndoNotices {
  const setTimer = deps.setTimer ?? ((run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  });
  let liveUndos: ThreadUndoOptions[] = [];
  let cancelExpiry: (() => void) | null = null;
  // A new notice owns the undo chord even inside a text field, until the user presses another key or edits text.
  let shortcutClaimed = false;
  let latestNotice: { readonly action: ThreadUndoAction; readonly count: number; readonly undo: () => Promise<void> } | null = null;
  let announcedSummary: string | null = null;

  const publishNotice = () => {
    if (latestNotice === null) {
      deps.publish(null);
      return;
    }
    const { action, count } = latestNotice;
    deps.publish({
      action,
      count,
      summary: threadUndoShortSummary(action, count),
      fullSummary: threadUndoSummary(action, count),
      claimsShortcut: shortcutClaimed,
    });
  };

  const setNotice = (notice: typeof latestNotice) => {
    latestNotice = notice;
    publishNotice();
    const summary = notice === null ? null : threadUndoSummary(notice.action, notice.count);
    if (summary === announcedSummary) return;
    announcedSummary = summary;
    if (summary !== null) deps.announce(summary);
  };

  const scheduleExpiry = () => {
    cancelExpiry?.();
    cancelExpiry = setTimer(() => {
      const expired = liveUndos;
      liveUndos = [];
      for (const { claim, commit } of expired) {
        claim.finish();
        commit?.();
      }
      refreshNotice();
    }, THREAD_UNDO_NOTICE_MS);
  };

  const refreshNotice = () => {
    const stale = liveUndos.filter(({ claim }) => !claim.isCurrent());
    liveUndos = liveUndos.filter((entry) => !stale.includes(entry));
    for (const entry of stale) entry.commit?.();
    const latest = liveUndos.at(-1);
    if (latest === undefined) {
      cancelExpiry?.();
      cancelExpiry = null;
      setNotice(null);
      return;
    }
    const group: ThreadUndoOptions[] = [];
    for (let index = liveUndos.length - 1; index >= 0; index--) {
      const entry = liveUndos[index]!;
      if (entry.action !== latest.action) break;
      group.push(entry);
    }
    setNotice({
      action: latest.action,
      count: group.length,
      undo: async () => {
        const current = group.filter((entry) => liveUndos.includes(entry) && entry.claim.isCurrent());
        if (current.length === 0) return;
        // Removed before awaiting so a repeated action cannot restore a group twice.
        liveUndos = liveUndos.filter((entry) => !group.includes(entry));
        refreshNotice();
        let undone = 0;
        const refused: ThreadUndoOptions[] = [];
        await Promise.all(
          current.map(async (entry) => {
            const { undo, failureTitle, claim } = entry;
            // Web loads its messages first, so the write starts after the key or click has returned.
            await null;
            try {
              const result = await undo();
              if (result._tag === "Refused") {
                deps.reportFailure(failureTitle, new Error(result.message));
                if (claim.isCurrent()) refused.push(entry);
                else entry.commit?.();
                return;
              }
              claim.finish();
              if (result._tag === "Success") undone++;
              else if (result.interrupted !== true && !Cause.hasInterruptsOnly(result.cause)) {
                deps.reportFailure(failureTitle, T3State.RuntimeState.squashAtomCommandFailure(result as never));
              }
            } catch (error) {
              claim.finish();
              deps.reportFailure(failureTitle, error);
            }
          }),
        );
        const stillCurrent = refused.filter((entry) => entry.claim.isCurrent());
        for (const entry of refused) if (!stillCurrent.includes(entry)) entry.commit?.();
        if (stillCurrent.length > 0) {
          liveUndos.push(...stillCurrent.reverse());
          refreshNotice();
          scheduleExpiry();
        }
        // Failures already raise a notice, so only what was restored is spoken.
        if (undone > 0) deps.announce(threadUndoneSummary(latest.action, undone));
      },
    });
  };

  const unsubscribe = ThreadUndo.subscribe(refreshNotice);

  return {
    show(options) {
      if (!options.claim.isCurrent()) return;
      liveUndos.push(options);
      shortcutClaimed = true;
      refreshNotice();
      scheduleExpiry();
    },
    undoLatest() {
      if (latestNotice === null) return false;
      void latestNotice.undo();
      return true;
    },
    releaseShortcut() {
      if (!shortcutClaimed) return;
      shortcutClaimed = false;
      publishNotice();
    },
    dispose() {
      unsubscribe();
      cancelExpiry?.();
      cancelExpiry = null;
      for (const { claim } of liveUndos) claim.finish();
      liveUndos = [];
      latestNotice = null;
    },
  };
}
