/**
 * A thread group's heading in the sidebar list (web's `SidebarThreadGroup`): a fold glyph, the group name, and on the
 * right a dot for the worst state hidden under a folded group, the wake time the members share, and the member count
 * (`3+` when the Settled page lists only some). A `[⋯]` button opens the group menu while the heading is hovered or
 * focused. Clicking, Enter or Space folds or unfolds it.
 */
import { paint, text, truncate, widthOf, type Frame, type Rect } from "tui";

import type { GroupDot, ThreadGroupOutline } from "../state/threadGroups.ts";
import { uiIcons } from "./icons.ts";
import type { T3Styles } from "./theme.ts";

export interface SidebarGroupEntry {
  readonly kind: "group";
  /** The heading's row id: `group:<section>:<group id>`. */
  readonly value: string;
  readonly label: string;
  readonly depth: 0;
  readonly outline: ThreadGroupOutline;
  /** A folded group's dot: the worst state under it. */
  readonly dot: GroupDot | null;
  /** The time the snoozed members share, as the wake label. */
  readonly wakeLabel: string | null;
}

/** The `[⋯]` button's columns, at the heading's right edge. */
export const GROUP_TRIGGER_COLUMNS = 3;

/** Whether a click at `x` lands on the heading's `[⋯]` button. */
export function groupTriggerHit(rect: Rect, x: number): boolean {
  return x >= rect.x + rect.columns - GROUP_TRIGGER_COLUMNS && x < rect.x + rect.columns;
}

/** What the heading shows on its right: dot, wake time, count. */
export function groupHeadingTail(entry: SidebarGroupEntry): string {
  const count = `${entry.outline.members.length}${entry.outline.partial ? "+" : ""}`;
  return [
    ...(entry.dot === null ? [] : ["●"]),
    ...(entry.wakeLabel === null ? [] : [`${uiIcons().snooze} ${entry.wakeLabel}`]),
    count,
  ].join(" ");
}

export interface DrawSidebarGroupHeadingInput {
  readonly entry: SidebarGroupEntry;
  readonly styles: T3Styles;
  /** The list's cursor is on this heading and the list has focus. */
  readonly selected: boolean;
  readonly hovered: boolean;
  readonly clip: Rect;
}

export function drawSidebarGroupHeading(frame: Frame, rect: Rect, input: DrawSidebarGroupHeadingInput): void {
  const { entry, styles, clip } = input;
  const { x, y, columns } = rect;
  if (y < clip.y || y >= clip.y + clip.rows) return;
  const icons = uiIcons();
  const surface = input.selected ? styles.surfaces.popoverSelected : input.hovered ? styles.surfaces.pill : null;
  paint(frame, { x, y, columns, rows: 1 }, surface?.base ?? styles.pane);
  const showTrigger = input.selected || input.hovered;
  const rightEdge = x + columns - (showTrigger ? GROUP_TRIGGER_COLUMNS + 1 : 1);
  const tail = groupHeadingTail(entry);
  const tailX = rightEdge - widthOf(tail) + 1;
  const glyph = entry.outline.collapsed ? icons.folder : icons.folderOpen;
  const nameStyle = surface?.bold ?? (entry.outline.active ? styles.sidebarActive : styles.sidebarProject);
  text(frame, x + 1, y, truncate(`${glyph} ${entry.label}`, Math.max(0, tailX - 1 - (x + 1))), nameStyle, clip);
  if (tailX > x + 2) {
    const muted = surface?.muted ?? styles.muted;
    const dotStyle = {
      attention: surface?.accent ?? styles.status.waiting_input,
      failed: surface?.danger ?? styles.status.error,
      unread: surface?.success ?? styles.status.settled,
      working: surface?.accent ?? styles.status.working,
    };
    let at = tailX;
    if (entry.dot !== null) {
      text(frame, at, y, "●", dotStyle[entry.dot], clip);
      at += 2;
    }
    const rest = tail.slice(entry.dot === null ? 0 : 2);
    text(frame, at, y, rest, muted, clip);
  }
  if (showTrigger) text(frame, x + columns - GROUP_TRIGGER_COLUMNS, y, "[⋯]", surface?.accent ?? styles.accent, clip);
}
