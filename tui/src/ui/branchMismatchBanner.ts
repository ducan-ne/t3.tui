/**
 * Web's `branchMismatchBannerItem` (`ThreadActivityBanners.tsx`): one row above the composer when the checkout
 * moved off the branch this thread last ran on, with Restore branch and a dismiss. It shows once the composer has
 * content (autofocus makes focus unreliable as draft intent) and keeps showing for that mismatch; a dismissal
 * lasts the session.
 */
import { type Frame, type Rect, text, truncate, widthOf } from "tui";

import { branchMismatchBannerFor, dismissBranchMismatchForSession } from "../state/branchMismatch.ts";
import type { T3Styles } from "./theme.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export interface BranchMismatchBanner {
  readonly key: string;
  readonly threadBranch: string;
  readonly currentBranch: string;
  readonly restoring: boolean;
  /** Web's `restoreDisabled`: no source control write scope, or a restore is running. */
  readonly restoreDisabled: boolean;
}

/** What the banner shows for the active thread, or null. */
export function branchMismatchBanner(state: TuiAppState): BranchMismatchBanner | null {
  const view = state.branchMismatch;
  if (view == null || view.threadId !== state.activeThreadId) return null;
  const composerHasContent =
    state.composerDraft.trim().length > 0 ||
    (state.composerAttachments?.length ?? 0) > 0 ||
    (state.pendingContextReferences?.length ?? 0) > 0;
  const shown = branchMismatchBannerFor({ threadId: view.threadId, mismatch: view.mismatch, composerHasContent });
  if (shown === null) return null;
  return {
    key: shown.key,
    threadBranch: shown.mismatch.threadBranch,
    currentBranch: shown.mismatch.currentBranch,
    restoring: view.restoring,
    restoreDisabled: !view.canWriteSourceControl || view.restoring,
  };
}

export function renderBranchMismatchBanner(
  frame: Frame,
  rect: Rect,
  banner: BranchMismatchBanner,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rect.rows <= 0) return;
  const restoreLabel = banner.restoring ? "[Restoring…]" : "[Restore branch]";
  const dismissLabel = "[×]";
  const buttonsWidth = widthOf(restoreLabel) + 1 + widthOf(dismissLabel);
  const room = Math.max(4, rect.columns - 2 - buttonsWidth - 1);
  text(frame, rect.x, rect.y, "ⓘ ", styles.accent, rect);
  text(frame, rect.x + 2, rect.y, truncate(`Branch changed from ${banner.threadBranch}`, room), styles.text, rect);
  const restoreX = rect.x + rect.columns - buttonsWidth;
  const restoreRect = { x: restoreX, y: rect.y, columns: widthOf(restoreLabel), rows: 1 };
  text(frame, restoreX, rect.y, restoreLabel, banner.restoreDisabled ? styles.muted : styles.accent, restoreRect);
  if (!banner.restoreDisabled) {
    ThreadFeedHitArea.Root(
      frame,
      { id: "t3-branch-mismatch-restore", label: "Restore branch", onPress: () => void actions.restoreThreadBranch?.() },
      (hit) => ThreadFeedHitArea.FocusableArea(hit, restoreRect),
    );
  }
  const dismissRect = { x: restoreX + widthOf(restoreLabel) + 1, y: rect.y, columns: widthOf(dismissLabel), rows: 1 };
  text(frame, dismissRect.x, rect.y, dismissLabel, styles.muted, dismissRect);
  ThreadFeedHitArea.Root(
    frame,
    {
      id: "t3-branch-mismatch-dismiss",
      label: "Dismiss branch change notice",
      onPress: () => {
        dismissBranchMismatchForSession(banner.key);
        frame.redraw();
      },
    },
    (hit) => ThreadFeedHitArea.FocusableArea(hit, dismissRect),
  );
}
