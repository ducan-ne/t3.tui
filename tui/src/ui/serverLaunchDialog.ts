/**
 * First-run local server onboarding. The choices mirror the onboarding copy: start the server once,
 * always auto-start it, or leave it to the user (`npx t3 serve`). ←/→/Tab move between the buttons;
 * r/a/m choose directly, Enter presses the focused one, and Escape means the user will run it.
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
import type { ActiveModal, TuiAppActions, TuiAppState } from "./types.ts";

type ServerLaunchModal = Extract<ActiveModal, { readonly kind: "server-launch" }>;

const focusByFrame = new WeakMap<Frame, number>();

export function clearServerLaunchDialogFocus(frame: Frame): void {
  focusByFrame.delete(frame);
}

function close(actions: TuiAppActions, frame: Frame): void {
  focusByFrame.delete(frame);
  actions.setModal({ kind: "none" });
}

function start(actions: TuiAppActions, remember: boolean): void {
  actions.startLocalServer?.({ remember });
}

export function renderServerLaunchDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (state.modal.kind !== "server-launch") return;
  const modal: ServerLaunchModal = state.modal;
  let focus = focusByFrame.get(frame) ?? 0;
  focusByFrame.set(frame, focus);
  const cancel = () => close(actions, frame);

  Dialog.Root(
    frame,
    {
      id: "t3-server-launch-dialog",
      label: "Start T3 server",
      title: "Start T3 server",
      open: true,
      onOpenChange: (open) => {
        if (!open) cancel();
      },
    },
    (dialog) => {
      const rect = center(
        frame.rect,
        Math.max(42, Math.min(68, frame.rect.columns - 6)),
        Math.max(10, Math.min(13, frame.rect.rows - 6)),
      );
      renderDialogBackdrop(frame, rect, "t3-server-launch-backdrop", cancel, "Dismiss server onboarding");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "Start T3 server");
        renderDialogCloseButton(frame, rect, "t3-server-launch-close", cancel, styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-server-launch-trap",
            onKey: (key) => {
              if (key.event === "release" || key.ctrl || key.alt) return false;
              if (key.name === "tab" || key.name === "left" || key.name === "right") {
                const direction = key.name === "left" || (key.name === "tab" && key.shift) ? -1 : 1;
                focus = (focus + direction + 3) % 3;
                focusByFrame.set(frame, focus);
                return true;
              }
              if (!key.alone) return false;
              if (key.name === "escape") {
                cancel();
                return true;
              }
              if (key.name === "char") {
                const lower = key.text.toLowerCase();
                if (lower === "r") {
                  start(actions, false);
                  return true;
                }
                if (lower === "a") {
                  start(actions, true);
                  return true;
                }
                if (lower === "m" || lower === "n") {
                  cancel();
                  return true;
                }
              }
              if (key.name === "enter") {
                if (focus === 0) start(actions, false);
                else if (focus === 1) start(actions, true);
                else cancel();
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );

        const content = { x: rect.x + 2, y: rect.y + 2, columns: rect.columns - 4, rows: rect.rows - 4 };
        const surface = styles.surfaces.modal;
        const message = modal.status === "starting"
          ? "Starting the T3 server in the background…\nThe app will connect automatically when it is ready."
          : "No local T3 server is running.\nRun `npx t3 serve` in another terminal, or let t3.tui start it in the background for you.";
        let row = content.y;
        for (const line of message.split("\n").flatMap((part) => wrap(part, Math.max(8, content.columns))).slice(0, 4)) {
          text(frame, content.x, row, line, surface.text, content);
          row += 1;
        }
        if (modal.status === "error" && modal.errorMessage !== undefined) {
          row += 1;
          for (const line of wrap(modal.errorMessage, Math.max(8, content.columns)).slice(0, 2)) {
            text(frame, content.x, row, line, surface.danger, content);
            row += 1;
          }
        } else {
          const noteLines = wrap("Auto-start only applies here; delete ~/.t3/tui/server-launch.json to turn it off.", Math.max(8, content.columns)).slice(0, 2);
          noteLines.forEach((line, index) => {
            text(frame, content.x, row + 1 + index, line, surface.muted, content);
          });
        }

        const footerY = rect.y + rect.rows - 2;
        const buttons = [
          {
            id: "t3-server-launch-run",
            label: "[Run server]",
            run: () => start(actions, false),
            style: surface.text,
          },
          {
            id: "t3-server-launch-auto",
            label: "[Always auto-start]",
            run: () => start(actions, true),
            style: surface.accent,
          },
          {
            id: "t3-server-launch-manual",
            label: "[I'll run it myself]",
            run: cancel,
            style: surface.muted,
          },
        ] as const;
        let buttonX = content.x;
        buttons.forEach((button, index) => {
          const width = widthOf(button.label) + 1;
          if (buttonX + width > content.x + content.columns + 1) return;
          const buttonRect = { x: buttonX, y: footerY, columns: width, rows: 1 };
          const focused = focus === index;
          if (focused) paint(frame, buttonRect, styles.popoverSelected);
          renderModalPressButton(frame, buttonRect, button.id, button.label, button.run, focused ? styles.popoverSelected : button.style);
          buttonX += width + 1;
        });
      });
    },
  );
}
