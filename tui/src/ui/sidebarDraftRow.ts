/**
 * The sidebar's unsent-draft rows (web's `SidebarDraftRow`, `SidebarDraftBlock.tsx`), their menu
 * (`buildDraftActionMenuItems`) and the jump label web's `JumpHintBadge` draws on rows.
 *
 * A draft row is two lines, as the web's card: the draft's project (with the discard button on
 * hover or focus) and, under it, the draft's first line or its attachment count.
 */
import { drawMatches, type Frame, paint, type Rect, text, truncate, widthOf } from "tui";

import type { SidebarDraft } from "../state/sidebarDrafts.ts";
import { uiIcons } from "./icons.ts";
import type { SidebarMenuItem } from "./sidebarMenu.ts";
import type { T3Styles, T3SurfacePalette } from "./theme.ts";
import type { TuiAppActions } from "./types.ts";

export const SIDEBAR_DRAFT_ROW_HEIGHT = 2;

/** The `[x]` button: the last three columns of the row's first line. */
export function sidebarDraftDiscardRect(rect: Rect): Rect {
  return { x: rect.x + Math.max(0, rect.columns - 3), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
}

export interface DrawSidebarDraftRowInput {
  readonly draft: SidebarDraft;
  readonly styles: T3Styles;
  readonly surface: T3SurfacePalette | null;
  /** The row is open, hovered or focused: the discard button shows. */
  readonly showDiscard: boolean;
  readonly active: boolean;
  readonly clip: Rect;
}

export function drawSidebarDraftRow(frame: Frame, rect: Rect, input: DrawSidebarDraftRowInput): void {
  const { draft, styles, surface, clip } = input;
  const icons = uiIcons();
  paint(frame, { ...rect, rows: Math.min(rect.rows, SIDEBAR_DRAFT_ROW_HEIGHT) }, surface?.base ?? styles.pane);
  const muted = surface?.muted ?? styles.muted;
  const title = input.active ? (surface?.bold ?? styles.sidebarActive) : (surface?.text ?? styles.sidebarProject);
  const reserve = input.showDiscard ? 4 : 1;
  text(frame, rect.x + 1, rect.y, icons.style === "nerd" ? "" : "✎", surface?.accent ?? styles.accent, clip);
  text(frame, rect.x + 3, rect.y, truncate(draft.projectTitle, Math.max(0, rect.columns - 3 - reserve)), muted, clip);
  if (input.showDiscard) {
    text(frame, sidebarDraftDiscardRect(rect).x, rect.y, `[${icons.close}]`, surface?.accent ?? styles.accent, clip);
  }
  if (rect.rows >= SIDEBAR_DRAFT_ROW_HEIGHT) {
    drawMatches(
      frame,
      rect.x + 3,
      rect.y + 1,
      truncate(draft.preview, Math.max(0, rect.columns - 4)),
      "",
      title,
      clip,
      surface?.match ?? styles.sidebarMatch,
    );
  }
}

/**
 * Web's `JumpHintBadge`, in the slot the row's time or status takes: right-aligned on the first line,
 * left of the row's action trigger when that shows.
 */
export function drawSidebarJumpLabel(
  frame: Frame,
  rect: Rect,
  label: string,
  input: { readonly styles: T3Styles; readonly surface: T3SurfacePalette | null; readonly triggerShown: boolean; readonly clip: Rect },
): void {
  const width = widthOf(label);
  const right = rect.x + rect.columns - (input.triggerShown ? 4 : 1);
  const x = right - width;
  if (x <= rect.x + 3) return;
  paint(frame, { x: x - 1, y: rect.y, columns: width + 2, rows: 1 }, input.surface?.base ?? input.styles.pane);
  text(frame, x, rect.y, label, input.surface?.accent ?? input.styles.accent, input.clip);
}

/** Web's `buildDraftActionMenuItems`: copy the path and the branch, the project's settings, Discard draft. */
export function buildSidebarDraftMenuItems(
  draft: SidebarDraft,
  actions: TuiAppActions,
  discard: () => void,
): SidebarMenuItem[] {
  const icons = uiIcons();
  const items: SidebarMenuItem[] = [];
  const copy = actions.copyToClipboard;
  const path = draft.workspacePath;
  if (copy && path !== null) {
    items.push({ id: "copy-path", label: "Copy path", icon: icons.folder, run: () => copy(path, "path") });
  }
  const branch = draft.branch;
  if (copy && branch !== null) {
    items.push({ id: "copy-branch", label: "Copy branch", icon: icons.branch, run: () => copy(branch, "branch") });
  }
  if (actions.openProjectSettings) {
    items.push({
      id: "project-settings",
      label: "Project settings",
      icon: icons.settings,
      run: () => actions.openProjectSettings?.(draft.projectId),
    });
  }
  items.push({ id: "discard-draft", label: "Discard draft", icon: icons.close, destructive: true, separatorBefore: items.length > 0, run: discard });
  return items;
}
