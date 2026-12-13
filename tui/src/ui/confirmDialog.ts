/**
 * The confirm dialog: a title, a message, Cancel and a confirm button. Web's `localApi.dialogs.confirm`
 * (`actions.confirm`) and the thread operation confirms draw the same dialog. Tab / ← / → move between the
 * buttons, y confirms, n and Escape cancel, Enter presses the focused button. A destructive confirm starts on
 * Cancel so a stray Enter is safe.
 */
import { center, Dialog, type Frame, paint, text, widthOf, wrap } from "tui";

import {
  ModalShortcutTrap,
  paintOpaqueDialogSurface,
  renderDialogBackdrop,
  renderDialogCloseButton,
  renderModalPressButton,
} from "./dialogChrome.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

export interface ConfirmDialogProps {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly destructive: boolean;
  /** A different key starts the dialog over: focus returns to its first button. */
  readonly focusKey: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

const focusByFrame = new WeakMap<Frame, { key: string; index: number }>();

/** Forgets the focus of a frame that no longer shows the dialog. */
export function clearConfirmDialogFocus(frame: Frame): void {
  focusByFrame.delete(frame);
}

export function renderConfirmDialog(frame: Frame, styles: T3Styles, props: ConfirmDialogProps): void {
  // Button 0 is Cancel, button 1 the confirm.
  let focus = focusByFrame.get(frame);
  if (!focus || focus.key !== props.focusKey) {
    focus = { key: props.focusKey, index: props.destructive ? 0 : 1 };
    focusByFrame.set(frame, focus);
  }
  const current = focus;
  const confirm = () => {
    focusByFrame.delete(frame);
    props.onConfirm();
  };
  const cancel = () => {
    focusByFrame.delete(frame);
    props.onCancel();
  };
  Dialog.Root(
    frame,
    {
      id: props.id,
      label: props.title,
      title: props.title,
      open: true,
      onOpenChange: (open) => {
        if (!open) cancel();
      },
    },
    (dialog) => {
      const rect = center(
        frame.rect,
        Math.max(34, Math.min(62, frame.rect.columns - 6)),
        Math.max(7, Math.min(10, frame.rect.rows - 6)),
      );
      renderDialogBackdrop(frame, rect, `${props.id}-backdrop`, cancel, "Dismiss confirmation");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, props.title);
        renderDialogCloseButton(frame, rect, `${props.id}-close`, cancel, styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: `${props.id}-trap`,
            onKey: (key) => {
              if (key.event === "release" || key.ctrl || key.alt) return false;
              if (key.name === "tab" || key.name === "left" || key.name === "right") {
                current.index = current.index === 0 ? 1 : 0;
                return true;
              }
              if (!key.alone) return false;
              if (key.name === "escape" || (key.name === "char" && key.text.toLowerCase() === "n")) {
                cancel();
                return true;
              }
              if (key.name === "char" && key.text.toLowerCase() === "y") {
                confirm();
                return true;
              }
              if (key.name === "enter") {
                if (current.index === 0) cancel();
                else confirm();
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        const content = { x: rect.x + 2, y: rect.y + 2, columns: rect.columns - 4, rows: rect.rows - 4 };
        const lines = props.message.split("\n").flatMap((line) => wrap(line, Math.max(8, content.columns)));
        for (const [index, line] of lines.slice(0, 3).entries()) {
          text(frame, content.x, content.y + index, line, styles.surfaces.modal.text, content);
        }
        const footerY = rect.y + rect.rows - 2;
        const buttons = [
          { id: `${props.id}-cancel`, label: "[Cancel]", run: cancel, style: styles.surfaces.modal.muted },
          {
            id: `${props.id}-confirm`,
            label: `[${props.confirmLabel}]`,
            run: confirm,
            style: props.destructive ? styles.surfaces.modal.danger : styles.surfaces.modal.text,
          },
        ] as const;
        let buttonX = content.x;
        buttons.forEach((button, index) => {
          const width = widthOf(button.label) + 1;
          const buttonRect = { x: buttonX, y: footerY, columns: width, rows: 1 };
          const focused = current.index === index;
          if (focused) paint(frame, buttonRect, styles.popoverSelected);
          renderModalPressButton(frame, buttonRect, button.id, button.label, button.run, focused ? styles.popoverSelected : button.style);
          buttonX += width + 1;
        });
      });
    },
  );
}

/** The `confirm` modal: `actions.confirm` waits for `actions.resolveConfirm`. */
export function renderConfirmModal(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "confirm") {
    clearConfirmDialogFocus(frame);
    return;
  }
  const modal = state.modal;
  renderConfirmDialog(frame, styles, {
    id: "t3-confirm",
    title: modal.title,
    message: modal.message,
    confirmLabel: modal.confirmLabel,
    destructive: modal.destructive,
    focusKey: modal.confirmId,
    onConfirm: () => actions.resolveConfirm?.(modal.confirmId, true),
    onCancel: () => actions.resolveConfirm?.(modal.confirmId, false),
  });
}
