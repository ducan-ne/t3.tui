/**
 * The attachments and pasted keys above the composer card: web's `ComposerAttachmentStrip.tsx` (one chip per attachment with
 * its size and upload state, remove, retry, a preview on open, Show more) and `ComposerHeldSendBanner.tsx`
 * ("Sending once N images are ready", Esc or Cancel aborts the held send), drawn as a banner row and a
 * strip row on the queued tray's pattern. The strip also carries the attach buttons web keeps in its
 * footer: nothing else in a terminal says that a file can be attached.
 */
import { text, truncate, widthOf, type Frame, type Rect } from "tui";

import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { composerAttachmentKey } from "../state/composerAttachments.ts";
import {
  buildComposerContextChips,
  composerContextChipWidth,
  ComposerContextStrip,
  layoutComposerContextStrip,
  type ComposerContextChip,
} from "./composerContext.ts";
import type { T3Styles } from "./theme.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

/** Rows an expanded strip may take before the rest collapse into a `[+N]` badge again. */
const MAX_EXPANDED_ROWS = 5;
const expandedStrips = new Set<string>();

const attachmentKeyOf = (state: TuiAppState) =>
  composerAttachmentKey({ draftId: state.activeDraft?.draftId ?? null, threadId: state.activeThreadId });

/** `tui.composer.showAttachments`: expands the strip of the active draft, or collapses it. False with nothing attached. */
export function toggleAttachmentStrip(state: TuiAppState): boolean {
  if ((state.composerAttachments?.length ?? 0) === 0) return false;
  const key = attachmentKeyOf(state);
  if (expandedStrips.has(key)) expandedStrips.delete(key);
  else expandedStrips.add(key);
  return true;
}

/** Collapses every expanded strip (a test's fresh start). */
export function resetAttachmentStripExpansion(): void {
  expandedStrips.clear();
}

/** Web's `HeldComposerSendStatus`. */
export function heldSendLabel(preparing: number): string {
  if (preparing === 0) return "Sending message";
  return preparing === 1 ? "Sending once image is ready" : `Sending once ${preparing} images are ready`;
}

const HELD_SEND_HINT = "Edit or press Esc to cancel";
const ADD_FILE_LABEL = "[+ File]";
const ADD_FOLDER_LABEL = "[+ Folder]";
const LESS_LABEL = "[less]";

interface ChipRow {
  readonly chips: ReadonlyArray<{ readonly chip: ComposerContextChip; readonly x: number; readonly columns: number }>;
  /** The `[+N]` badge of the chips that did not fit. */
  readonly overflow: { readonly count: number; readonly x: number; readonly columns: number; readonly text: string } | null;
}

/** The pending keys' chips, wrapped over as many rows as they need: none may hide, since each holds the send. */
function keyRows(state: TuiAppState, columns: number): { readonly chips: readonly ComposerContextChip[]; readonly rows: readonly ChipRow[]; readonly button: string } {
  const keys = state.composerSecrets?.keys ?? [];
  const chips: ComposerContextChip[] = keys.map((key) => ({
    id: `secret:${key.id}`,
    kind: "secret",
    icon: key.duplicate ? "⚠" : "🔑",
    label: key.name,
    removable: true,
    openable: true,
  }));
  const button = chips.length === 1 ? "[Secure key]" : `[Secure all (${chips.length})]`;
  const rows: ChipRow[] = [];
  for (let from = 0; from < chips.length; ) {
    const room = Math.max(1, columns - (rows.length === 0 ? widthOf(button) + 1 : 0));
    let used = 0;
    let count = 0;
    for (const chip of chips.slice(from)) {
      const width = composerContextChipWidth(chip);
      if (count > 0 && used + 1 + width > room) break;
      used += (count > 0 ? 1 : 0) + width;
      count += 1;
    }
    const strip = layoutComposerContextStrip(chips.slice(from, from + count), room);
    rows.push({ chips: strip.chips.map((laid, index) => ({ chip: chips[from + index]!, x: laid.x, columns: laid.columns })), overflow: null });
    from += count;
  }
  return { chips, rows, button };
}

const secretIdOf = (chip: ComposerContextChip) => Number(chip.id.slice("secret:".length));

function renderPastedKeys(frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  const layout = keyRows(state, rect.columns);
  const secrets = actions.composerSecrets;
  if (layout.rows.length === 0 || secrets === undefined) return;
  ComposerContextStrip.Root(
    frame,
    {
      id: "t3-pasted-keys",
      label: "Pasted keys",
      chips: layout.chips,
      onRemove: (chip: ComposerContextChip) => secrets.remove(secretIdOf(chip)),
      onOpen: (chip: ComposerContextChip) => actions.setModal({ kind: "pasted-secret", secretId: secretIdOf(chip) }),
    } as never,
    (strip) => {
      layout.rows.forEach((row, index) => {
        if (index >= rect.rows) return;
        for (const placed of row.chips) {
          ComposerContextStrip.Chip(strip, { x: rect.x + placed.x, y: rect.y + index, columns: placed.columns, rows: 1 }, null, {
            value: placed.chip.id,
            label: placed.chip.label,
          });
        }
      });
    },
  );
  const saving = state.composerSecrets?.saving === true;
  const disabled = saving || state.composerSecrets?.keys.some((key) => key.duplicate) === true;
  const label = saving ? "Saving…" : layout.button;
  const buttonRect = { x: rect.x + Math.max(0, rect.columns - widthOf(label)), y: rect.y, columns: widthOf(label), rows: 1 };
  text(frame, buttonRect.x, buttonRect.y, label, disabled ? styles.muted : styles.accent, buttonRect);
  if (disabled) return;
  ThreadFeedHitArea.Root(frame, { id: "t3-pasted-keys-secure", label: "Secure pasted keys", onPress: () => void secrets.secure() }, (hit) =>
    ThreadFeedHitArea.FocusableArea(hit, buttonRect),
  );
}

interface TrayLayout {
  readonly banner: boolean;
  readonly chips: readonly ComposerContextChip[];
  readonly rows: readonly ChipRow[];
  readonly expanded: boolean;
  /** Whether Show more has anything to show: chips did not fit one row. */
  readonly expandable: boolean;
}

function chipRows(chips: readonly ComposerContextChip[], columns: number, firstRowReserved: number, expanded: boolean): ChipRow[] {
  if (chips.length === 0) return [];
  const firstColumns = Math.max(1, columns - firstRowReserved);
  const collapsed = layoutComposerContextStrip(chips, firstColumns);
  const toRow = (strip: ReturnType<typeof layoutComposerContextStrip>, from: number): ChipRow => ({
    chips: strip.chips.map((laid, index) => ({ chip: chips[from + index]!, x: laid.x, columns: laid.columns })),
    overflow: strip.overflow,
  });
  if (!expanded || collapsed.overflow === null) return [toRow(collapsed, 0)];
  const rows: ChipRow[] = [];
  let from = 0;
  while (from < chips.length) {
    const rowColumns = rows.length === 0 ? firstColumns : columns;
    const remaining = chips.slice(from);
    if (rows.length === MAX_EXPANDED_ROWS - 1) {
      rows.push(toRow(layoutComposerContextStrip(remaining, rowColumns), from));
      break;
    }
    // Greedy: as many whole chips as the row holds.
    let used = 0;
    let count = 0;
    for (const chip of remaining) {
      const width = composerContextChipWidth(chip);
      if (count > 0 && used + 1 + width > rowColumns) break;
      used += (count > 0 ? 1 : 0) + width;
      count += 1;
    }
    const strip = layoutComposerContextStrip(remaining.slice(0, count), rowColumns);
    rows.push(toRow(strip, from));
    from += Math.max(1, strip.chips.length);
  }
  return rows;
}

function layoutTray(state: TuiAppState, columns: number, canFolders: boolean): TrayLayout {
  const views = state.composerAttachments ?? [];
  const chips = buildComposerContextChips({ attachments: views });
  const key = attachmentKeyOf(state);
  const buttonsWidth = widthOf(ADD_FILE_LABEL) + 1 + (canFolders ? widthOf(ADD_FOLDER_LABEL) + 1 : 0) + widthOf(LESS_LABEL) + 1;
  const wanted = expandedStrips.has(key);
  const collapsed = chipRows(chips, columns, buttonsWidth, false);
  const expandable = (collapsed[0]?.overflow ?? null) !== null;
  const expanded = wanted && expandable;
  return {
    banner: state.composerHeldSend === true,
    chips,
    rows: expanded ? chipRows(chips, columns, buttonsWidth, true) : collapsed,
    expanded,
    expandable,
  };
}

/** The rows the tray takes above the composer: the held send's banner, then the strip. */
export function attachmentTrayRows(state: TuiAppState, columns: number, actions: TuiAppActions): number {
  const layout = layoutTray(state, columns, actions.composerAttachments?.canAttachFolders() ?? false);
  return (layout.banner ? 1 : 0) + keyRows(state, columns).rows.length + layout.rows.length;
}

export function renderAttachmentTray(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const attachmentActions = actions.composerAttachments;
  const canFolders = attachmentActions?.canAttachFolders() ?? false;
  const layout = layoutTray(state, rect.columns, canFolders);
  if (layout.banner && attachmentActions !== undefined) {
    const cancel = () => attachmentActions.cancelHeldSend();
    // Esc cancels the held send, before the composer's own Esc handling (web's banner takes Escape the same way).
    shortcuts.registerDrawn(frame, {}, {
      capture: true,
      onKeyDown: (key) => {
        if (key.event === "release" || key.name !== "escape" || !key.alone) return false;
        cancel();
        return true;
      },
    });
    const preparing = (state.composerAttachments ?? []).filter((view) => view.upload.status === "preparing").length;
    const button = "[Cancel]";
    const buttonX = rect.x + rect.columns - widthOf(button);
    const room = Math.max(4, buttonX - rect.x - 2);
    text(frame, rect.x, rect.y, "⟳ ", styles.accent, rect);
    text(frame, rect.x + 2, rect.y, truncate(`${heldSendLabel(preparing)} · ${HELD_SEND_HINT}`, room), styles.text, rect);
    const buttonRect = { x: buttonX, y: rect.y, columns: widthOf(button), rows: 1 };
    text(frame, buttonX, rect.y, button, styles.accent, buttonRect);
    ThreadFeedHitArea.Root(frame, { id: "t3-held-send-cancel", label: "Cancel held send", onPress: cancel }, (hit) =>
      ThreadFeedHitArea.FocusableArea(hit, buttonRect),
    );
  }
  const bannerRows = layout.banner ? 1 : 0;
  const secretRows = keyRows(state, rect.columns).rows.length;
  renderPastedKeys(frame, { ...rect, y: rect.y + bannerRows, rows: Math.min(secretRows, Math.max(0, rect.rows - bannerRows)) }, state, actions, styles);
  if (layout.rows.length === 0) return;
  const top = rect.y + bannerRows + secretRows;
  ComposerContextStrip.Root(
    frame,
    {
      id: "t3-attachment-strip",
      label: "Attachments",
      chips: layout.chips,
      onRemove: (chip: ComposerContextChip) => chip.attachment !== undefined && attachmentActions?.remove(chip.attachment.id),
      onOpen: (chip: ComposerContextChip) => chip.attachment !== undefined && attachmentActions?.openPreview(chip.attachment.id),
      onRetry: (chip: ComposerContextChip) => chip.attachment !== undefined && attachmentActions?.retry(chip.attachment.id),
    } as never,
    (strip) => {
      layout.rows.forEach((row, index) => {
        const y = top + index;
        if (y >= rect.y + rect.rows) return;
        for (const placed of row.chips) {
          ComposerContextStrip.Chip(strip, { x: rect.x + placed.x, y, columns: placed.columns, rows: 1 }, null, {
            value: placed.chip.id,
            label: placed.chip.label,
          });
        }
        if (row.overflow !== null) {
          const overflowRect = { x: rect.x + row.overflow.x, y, columns: row.overflow.columns, rows: 1 };
          text(frame, overflowRect.x, y, row.overflow.text, styles.accent, overflowRect);
          if (index === 0 && layout.expandable) {
            ThreadFeedHitArea.Root(
              frame,
              { id: "t3-attachment-strip-more", label: "Show all attachments", onPress: () => { toggleAttachmentStrip(state); frame.redraw(); } },
              (hit) => ThreadFeedHitArea.FocusableArea(hit, overflowRect),
            );
          }
        }
      });
    },
  );
  // The attach buttons end the first strip row.
  if (attachmentActions === undefined) return;
  const buttons: Array<{ readonly id: string; readonly label: string; readonly press: () => void }> = [
    ...(layout.expanded ? [{ id: "less", label: LESS_LABEL, press: () => { toggleAttachmentStrip(state); frame.redraw(); } }] : []),
    { id: "file", label: ADD_FILE_LABEL, press: () => attachmentActions.openDialog("file") },
    ...(canFolders ? [{ id: "folder", label: ADD_FOLDER_LABEL, press: () => attachmentActions.openDialog("folder") }] : []),
  ];
  let x = rect.x + rect.columns;
  for (const button of [...buttons].reverse()) {
    const width = widthOf(button.label);
    x -= width;
    const buttonRect = { x, y: top, columns: width, rows: 1 };
    text(frame, x, top, button.label, styles.accent, buttonRect);
    ThreadFeedHitArea.Root(
      frame,
      { id: `t3-attachment-strip-${button.id}`, label: button.label.slice(1, -1), onPress: button.press },
      (hit) => ThreadFeedHitArea.FocusableArea(hit, buttonRect),
    );
    x -= 1;
  }
}
