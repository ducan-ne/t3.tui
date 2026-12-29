/**
 * A thread group's heading in the sidebar list (web's `SidebarThreadGroup`): a fold glyph, the group's emoji or
 * monogram icon, its name, and on the right the wake time the members share, the members' pull request count, and the
 * member count (`3+` when the Settled page lists only some). A folded group with a member that needs attention shows
 * that member's status glyph in place of the count. A `[⋯]` button opens the group menu while the heading is hovered
 * or focused. Clicking, Enter or Space folds or unfolds it.
 */
import { paint, text, truncate, widthOf, type Frame, type Rect } from "tui";

import type { ThreadGroupOutline } from "../state/threadGroups.ts";
import { uiIcons } from "./icons.ts";
import { sidebarStatusPresentation, type SidebarStatusPresentation } from "./sidebarRow.ts";
import type { T3Styles } from "./theme.ts";

export interface SidebarGroupEntry {
  readonly kind: "group";
  /** The heading's row id: `group:<section>:<group id>`. */
  readonly value: string;
  readonly label: string;
  readonly depth: 0;
  readonly outline: ThreadGroupOutline;
  /** The time the snoozed members share, as the wake label. */
  readonly wakeLabel: string | null;
}

/** The `[⋯]` button's columns, at the heading's right edge. */
export const GROUP_TRIGGER_COLUMNS = 3;

/** Whether a click at `x` lands on the heading's `[⋯]` button. */
export function groupTriggerHit(rect: Rect, x: number): boolean {
  return x >= rect.x + rect.columns - GROUP_TRIGGER_COLUMNS && x < rect.x + rect.columns;
}

/** The status a folded heading shows in place of its count, as the rows word it. */
export function groupHeadingStatus(entry: SidebarGroupEntry): SidebarStatusPresentation | null {
  const { status } = entry.outline;
  return status === null
    ? null
    : sidebarStatusPresentation({
        id: entry.value,
        projectId: "",
        environmentId: "",
        title: entry.label,
        status: "idle",
        unreadCount: 0,
        updatedAt: "",
        listStatus: status.status,
        ...(status.unread ? { unseenCompletion: true } : {}),
        ...(status.goal ? { activeGoal: true } : {}),
      });
}

/** What the heading shows on its right: wake time, pull request count, then the status glyph or the member count. */
export function groupHeadingTail(entry: SidebarGroupEntry): string {
  const { members, partial, pullRequestCount } = entry.outline;
  const more = partial ? "+" : "";
  return [
    ...(entry.wakeLabel === null ? [] : [`${uiIcons().snooze} ${entry.wakeLabel}`]),
    ...(pullRequestCount === 0 ? [] : [`${uiIcons().pullRequest}${pullRequestCount}${more}`]),
    groupHeadingStatus(entry)?.glyph ?? `${members.length}${more}`,
  ].join(" ");
}

/** The glyph a terminal can draw for a group's icon: an emoji or the first letter of a monogram. */
function groupIconGlyph(entry: SidebarGroupEntry): string {
  const { icon } = entry.outline.group;
  if (icon?.kind === "emoji") return `${icon.emoji} `;
  if (icon?.kind === "monogram") return `${Array.from(icon.text)[0] ?? ""} `;
  return "";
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
  text(frame, x + 1, y, truncate(`${glyph} ${groupIconGlyph(entry)}${entry.label}`, Math.max(0, tailX - 1 - (x + 1))), nameStyle, clip);
  if (tailX > x + 2) {
    const muted = surface?.muted ?? styles.muted;
    const status = groupHeadingStatus(entry);
    text(frame, tailX, y, tail, muted, clip);
    if (status !== null) {
      text(frame, rightEdge - widthOf(status.glyph) + 1, y, status.glyph, surface?.accent ?? styles.status[status.style], clip);
    }
  }
  if (showTrigger) text(frame, x + columns - GROUP_TRIGGER_COLUMNS, y, "[⋯]", surface?.accent ?? styles.accent, clip);
}
