/**
 * The queued runs tray (`components/chat/QueuedRunsControl.tsx`): the follow-up messages that wait for the
 * thread, one row each, directly above the composer. A row offers Move up and down (in a queue of two or
 * more), Send now, Edit and Cancel; the row whose
 * message is open in the composer shows "Editing in the composer" and Cancel edit instead. While a Send now
 * or Cancel is in flight the other buttons are off.
 */
import { type Frame, type Rect, text, truncate, widthOf } from "tui";

import { canSendQueuedRun, queuedRunEditBlockedReason } from "../state/queuedRuns.ts";
import { T3State } from "../t3-bridge/index.ts";
import type { T3Styles } from "./theme.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

/**
 * Web's `QUEUE_VISIBLE_ROWS`: a queue longer than this collapses to its first messages and a toggle, the
 * toggle taking the last of these rows.
 */
const QUEUE_VISIBLE_ROWS = 3;
const queuedTrayExpanded = new Set<string>();

type Workflow = TuiAppState["activeQueueWorkflow"];
type QueuedRuns = NonNullable<Workflow>["queuedRuns"];

/** How many messages show: every one, or the first `QUEUE_VISIBLE_ROWS - 1` of a collapsed long queue. */
function shownMessageCount(queued: number, expanded: boolean): number {
  return queued > QUEUE_VISIBLE_ROWS && !expanded ? QUEUE_VISIBLE_ROWS - 1 : queued;
}

/** The row being edited is never hidden behind the toggle. */
function isExpanded(threadKey: string, queuedRuns: QueuedRuns, editingRunId: string | null): boolean {
  if (queuedTrayExpanded.has(threadKey)) return true;
  const editing = editingRunId === null ? -1 : queuedRuns.findIndex((queued) => queued.run.id === editingRunId);
  return editing >= shownMessageCount(queuedRuns.length, false);
}

export function queuedTrayRowCount(threadKey: string, workflow: Workflow | undefined, state: TuiAppState): number {
  const queuedRuns = workflow?.queuedRuns ?? [];
  const queued = queuedRuns.length;
  if (queued === 0) return 0;
  const expanded = isExpanded(threadKey, queuedRuns, state.queuedRunEdit?.runId ?? null);
  return shownMessageCount(queued, expanded) + (queued > QUEUE_VISIBLE_ROWS ? 1 : 0);
}

interface QueuedTrayButton {
  readonly id: string;
  readonly label: string;
  /** Off while a send or cancel is in flight: drawn muted, and a press does nothing. */
  readonly disabled: boolean;
  readonly press: () => void;
}

export function renderQueuedTray(
  frame: Frame,
  rect: Rect,
  threadKey: string,
  workflow: Workflow | undefined,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const queuedRuns = workflow?.queuedRuns ?? [];
  if (rect.rows <= 0 || queuedRuns.length === 0) return;
  const editingRunId = state.queuedRunEdit?.runId ?? null;
  const busy = state.queuedRunBusyId != null || state.queuedRunSaving === true;
  const expanded = isExpanded(threadKey, queuedRuns, editingRunId);
  const shown = queuedRuns.slice(0, shownMessageCount(queuedRuns.length, expanded));
  // An open question takes the composer over for its answer; the Edit then explains itself when pressed.
  const editBlocked = queuedRunEditBlockedReason(state.pendingUserInput == null ? 0 : 1) !== null;
  for (const [index, queued] of shown.entries()) {
    const y = rect.y + index;
    if (y >= rect.y + rect.rows) break;
    const runId = String(queued.run.id);
    const isEditing = runId === editingRunId;
    const buttons: QueuedTrayButton[] = isEditing
      ? [{ id: "cancel-edit", label: "[Cancel edit]", disabled: state.queuedRunSaving === true, press: () => actions.cancelQueuedRunEdit?.() }]
      : [
          ...T3State.ThreadWorkflowsState.queuedRunMoves(queuedRuns, index).map(({ id, beforeRunId }) => ({
            id,
            label: id === "moveUp" ? "[↑]" : "[↓]",
            disabled: busy || beforeRunId === undefined,
            press: () => {
              if (beforeRunId === undefined) return;
              // Moving the last shown message of a collapsed queue down would hide it behind the toggle.
              if (id === "moveDown" && !expanded && index === shown.length - 1) queuedTrayExpanded.add(threadKey);
              actions.moveQueuedRun?.(runId, beforeRunId === null ? null : String(beforeRunId));
            },
          })),
          ...(canSendQueuedRun(workflow, queued)
            ? [{ id: "send", label: "[Send now]", disabled: busy, press: () => actions.sendQueuedRun?.(runId) }]
            : []),
          // A guest's message keeps the guest's words; the owner can cancel it, not rewrite it.
          { id: "edit", label: "[Edit]", disabled: busy || queued.context?.guest !== undefined, press: () => actions.editQueuedRun?.(runId) },
          { id: "cancel", label: "[Cancel]", disabled: busy, press: () => actions.cancelQueuedRun?.(runId) },
        ];
    const note = isEditing ? "Editing in the composer " : "";
    const buttonsWidth = buttons.reduce((sum, button) => sum + widthOf(button.label) + 1, 0) + widthOf(note);
    const attachments = queued.attachments?.length ?? 0;
    const preview = `${(queued.text.split("\n", 1)[0] ?? "").trim() || "Queued message"}${attachments > 0 ? ` (+${attachments} attachment${attachments === 1 ? "" : "s"})` : ""}`;
    const room = Math.max(4, rect.columns - 2 - buttonsWidth - 1);
    text(frame, rect.x, y, "◇ ", styles.approval, rect);
    text(frame, rect.x + 2, y, truncate(preview, room), isEditing ? styles.accent : styles.text, rect);
    let x = rect.x + rect.columns - buttonsWidth;
    if (note.length > 0) {
      text(frame, x, y, note, styles.text, { x, y, columns: widthOf(note), rows: 1 });
      x += widthOf(note);
    }
    for (const button of buttons) {
      const width = widthOf(button.label);
      if (x >= rect.x + 2) {
        const buttonRect = { x, y, columns: width, rows: 1 };
        // A blocked Edit stays pressable: the press says why it cannot open.
        const off = button.disabled && !(button.id === "edit" && editBlocked && !busy);
        text(frame, x, y, button.label, button.disabled ? styles.muted : styles.accent, buttonRect);
        if (!off) {
          ThreadFeedHitArea.Root(
            frame,
            { id: `t3-queued-run-${button.id}-${index}`, label: `${button.id.startsWith("move") ? (button.id === "moveUp" ? "Move up" : "Move down") : button.label.slice(1, -1)} queued run`, onPress: button.press },
            (hit) => ThreadFeedHitArea.FocusableArea(hit, buttonRect),
          );
        }
      }
      x += width + 1;
    }
  }
  if (queuedRuns.length > QUEUE_VISIBLE_ROWS && shown.length < rect.rows) {
    const y = rect.y + shown.length;
    const label = expanded ? "Show fewer" : `Show all ${queuedRuns.length} queued`;
    const labelRect = { x: rect.x + 2, y, columns: Math.min(widthOf(label), Math.max(1, rect.columns - 2)), rows: 1 };
    text(frame, labelRect.x, y, label, styles.accent, labelRect);
    ThreadFeedHitArea.Root(
      frame,
      {
        id: "t3-queued-run-toggle",
        label,
        onPress: () => {
          if (expanded) queuedTrayExpanded.delete(threadKey);
          else queuedTrayExpanded.add(threadKey);
          frame.redraw();
        },
      },
      (hit) => ThreadFeedHitArea.FocusableArea(hit, labelRect),
    );
  }
}
