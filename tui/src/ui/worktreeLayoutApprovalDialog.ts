/**
 * Web's `WorktreeLayoutApprovalDialogHost.tsx`: before a project's own worktree commands run for the first
 * time, or after their text changes, an alert dialog shows each command as it will run and asks
 * Approve and continue or Cancel. Cancel (and Escape) leaves the draft untouched. It starts on Cancel: the
 * commands run on the environment's machine with the user's permissions, outside any agent sandbox. Tab and
 * the arrows move between the buttons, y approves, n cancels, Enter presses the focused button.
 */
import { center, Dialog, type Frame, paint, text, widthOf, wrap } from "tui";

import { WORKTREE_LAYOUT_COMMAND_LABELS } from "../state/worktreeLayoutApproval.ts";
import {
  ModalShortcutTrap,
  paintOpaqueDialogSurface,
  renderDialogBackdrop,
  renderDialogCloseButton,
  renderModalPressButton,
} from "./dialogChrome.ts";
import type { T3Styles } from "./theme.ts";
import type { ActiveModal, TuiAppActions, TuiAppState } from "./types.ts";

type ApprovalModal = Extract<ActiveModal, { kind: "worktree-layout-approval" }>;

export const WORKTREE_LAYOUT_APPROVAL_TITLE = "Let this project run its worktree commands?";
const COMMAND_ROWS_MAX = 6;

export interface ApprovalBodyLine {
  readonly text: string;
  readonly role: "text" | "muted" | "code";
}

/** The description and each command's label and text (long commands wrapped and capped), as the dialog draws them. */
export function worktreeLayoutApprovalBody(modal: ApprovalModal, columns: number): readonly ApprovalBodyLine[] {
  const lines: ApprovalBodyLine[] = [];
  const description =
    `${modal.projectTitle} sets up worktree threads with its own commands from t3.json. They run on this environment's machine ` +
    "with your permissions, outside any agent sandbox. You are asked again whenever their text changes.";
  for (const line of wrap(description, columns)) lines.push({ text: line, role: "text" });
  for (const command of modal.commands) {
    lines.push({ text: "", role: "text" });
    lines.push({ text: WORKTREE_LAYOUT_COMMAND_LABELS[command.kind], role: "muted" });
    const wrapped = command.command.split("\n").flatMap((line) => wrap(line, Math.max(8, columns - 2)));
    for (const line of wrapped.slice(0, COMMAND_ROWS_MAX)) lines.push({ text: `  ${line}`, role: "code" });
    if (wrapped.length > COMMAND_ROWS_MAX) lines.push({ text: `  … ${wrapped.length - COMMAND_ROWS_MAX} more lines`, role: "muted" });
  }
  return lines;
}

const focusByFrame = new WeakMap<Frame, { requestId: number; index: number }>();

export function clearWorktreeLayoutApprovalFocus(frame: Frame): void {
  focusByFrame.delete(frame);
}

export function renderWorktreeLayoutApprovalDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (state.modal.kind !== "worktree-layout-approval") {
    clearWorktreeLayoutApprovalFocus(frame);
    return;
  }
  const modal = state.modal;
  // Button 0 is Cancel, button 1 Approve and continue. A new request starts over on Cancel.
  let focus = focusByFrame.get(frame);
  if (!focus || focus.requestId !== modal.requestId) {
    focus = { requestId: modal.requestId, index: 0 };
    focusByFrame.set(frame, focus);
  }
  const current = focus;
  const answer = (approved: boolean) => {
    focusByFrame.delete(frame);
    actions.resolveWorktreeLayoutApproval?.(modal.requestId, approved);
  };
  const width = Math.max(34, Math.min(76, frame.rect.columns - 6));
  const body = worktreeLayoutApprovalBody(modal, width - 4);
  const rows = Math.max(9, Math.min(frame.rect.rows - 2, body.length + 6));
  Dialog.Root(
    frame,
    {
      id: "t3-worktree-layout-approval",
      label: WORKTREE_LAYOUT_APPROVAL_TITLE,
      title: WORKTREE_LAYOUT_APPROVAL_TITLE,
      open: true,
      onOpenChange: (open) => {
        if (!open) answer(false);
      },
    },
    (dialog) => {
      const rect = center(frame.rect, width, rows);
      renderDialogBackdrop(frame, rect, "t3-worktree-layout-approval-backdrop", () => answer(false), "Dismiss worktree command approval");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, WORKTREE_LAYOUT_APPROVAL_TITLE);
        renderDialogCloseButton(frame, rect, "t3-worktree-layout-approval-close", () => answer(false), styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-worktree-layout-approval-trap",
            onKey: (key) => {
              if (key.event === "release" || key.ctrl || key.alt) return false;
              if (key.name === "tab" || key.name === "left" || key.name === "right") {
                current.index = current.index === 0 ? 1 : 0;
                return true;
              }
              if (!key.alone) return false;
              if (key.name === "escape" || (key.name === "char" && key.text.toLowerCase() === "n")) {
                answer(false);
                return true;
              }
              if (key.name === "char" && key.text.toLowerCase() === "y") {
                answer(true);
                return true;
              }
              if (key.name === "enter") {
                answer(current.index === 1);
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        const content = { x: rect.x + 2, y: rect.y + 1, columns: rect.columns - 4, rows: rect.rows - 4 };
        for (const [index, line] of body.slice(0, content.rows).entries()) {
          const style =
            line.role === "code" ? styles.surfaces.modal.accent : line.role === "muted" ? styles.surfaces.modal.muted : styles.surfaces.modal.text;
          text(frame, content.x, content.y + index, line.text, style, content);
        }
        const footerY = rect.y + rect.rows - 2;
        const buttons = [
          { id: "t3-worktree-layout-approval-cancel", label: "[Cancel]", run: () => answer(false), style: styles.surfaces.modal.muted },
          { id: "t3-worktree-layout-approval-approve", label: "[Approve and continue]", run: () => answer(true), style: styles.surfaces.modal.text },
        ] as const;
        let buttonX = content.x;
        buttons.forEach((button, index) => {
          const buttonWidth = widthOf(button.label) + 1;
          const buttonRect = { x: buttonX, y: footerY, columns: buttonWidth, rows: 1 };
          const focused = current.index === index;
          if (focused) paint(frame, buttonRect, styles.popoverSelected);
          renderModalPressButton(frame, buttonRect, button.id, button.label, button.run, focused ? styles.popoverSelected : button.style);
          buttonX += buttonWidth + 1;
        });
      });
    },
  );
}
