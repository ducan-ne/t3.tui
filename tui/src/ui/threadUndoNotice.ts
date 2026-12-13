/**
 * The sidebar's undo notice (web `SidebarThreadUndoNotice`): one row above the thread list with the short summary
 * (`Settled,`) and the `[Undo]` button. The undo chord and the five second lifetime live in
 * `state/threadUndoNotice.ts`.
 */
import { text, truncate, widthOf, type Frame, type Rect } from "tui";

import type { ThreadUndoNoticeView } from "../state/threadUndoNotice.ts";
import { renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";

export const THREAD_UNDO_BUTTON = "[Undo]";

export function renderThreadUndoNotice(
  frame: Frame,
  rect: Rect,
  notice: ThreadUndoNoticeView,
  styles: T3Styles,
  onUndo: () => void,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  const buttonWidth = Math.min(widthOf(THREAD_UNDO_BUTTON), rect.columns);
  text(frame, rect.x, rect.y, truncate(notice.summary, Math.max(0, rect.columns - buttonWidth - 1)), styles.muted, rect);
  renderOverlayCloseButton(
    frame,
    { x: rect.x + rect.columns - buttonWidth, y: rect.y, columns: buttonWidth, rows: 1 },
    "t3-sidebar-thread-undo",
    onUndo,
    { text: THREAD_UNDO_BUTTON, textStyle: styles.surfaces.popover.accent, label: "Undo thread action" },
  );
}
