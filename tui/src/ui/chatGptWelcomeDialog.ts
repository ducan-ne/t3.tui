/**
 * "Your ChatGPT plan is connected" (web ChatGptWelcomeCoordinator.tsx): shown once per connected
 * ChatGPT plan, with Manage usage and Continue. Esc or a click outside counts as Continue, as closing
 * web's dialog does.
 */
import { center, drawBox, type Frame, type Key, paint, type Rect, text, truncate, widthOf, wrap } from "tui";

import { T3Shared } from "../t3-bridge/index.ts";
import { isWebUrl } from "../state/providerAuthFlow.ts";
import { Hit, Keys } from "./providerAuthDialog.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState } from "./types.ts";

const views = new WeakMap<Frame, { key: string; focus: 0 | 1 }>();

export function renderChatGptWelcomeDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  if (state.modal.kind !== "chatgpt-welcome") return;
  const modal = state.modal;
  let view = views.get(frame);
  if (view === undefined || view.key !== modal.key) {
    // Continue is the default: it only dismisses.
    view = { key: modal.key, focus: 1 };
    views.set(frame, view);
  }
  const focus = view;
  const palette = styles.surfaces.modal;
  const dismiss = () => actions.dismissChatGptWelcome?.(modal.key);
  const manageUsage = () => {
    const url = T3Shared.UsageLimits.CHATGPT_USAGE_URL;
    if (isWebUrl(url)) options.onOpenExternalUrl?.(url);
  };
  const buttons = [
    { id: "manage-usage", label: "[Manage usage ↗]", run: manageUsage },
    { id: "continue", label: "[Continue]", run: dismiss },
  ] as const;

  const rect = center(frame.rect, Math.max(30, Math.min(70, frame.rect.columns - 4)), Math.max(10, Math.min(12, frame.rect.rows - 2)));
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, { border: "rounded", style: palette.border, title: "Your ChatGPT plan is connected", titleStyle: palette.bold });
  if (body.rows < 6 || body.columns < 12) return;
  renderOverlayBackdrop(frame, "t3-chatgpt-welcome-backdrop", dismiss, {
    label: "Dismiss ChatGPT plan welcome",
    onKey: (key) => {
      if (key.name !== "escape" || !key.alone) return false;
      dismiss();
      return true;
    },
  });

  const inner = body.columns - 2;
  const lines = [
    ...wrap("Eligible usage in T3 Code uses your ChatGPT plan. Manage your shared usage and any credit settings in ChatGPT.", inner),
  ];
  const detail = `${modal.providerName} on ${modal.environmentLabel}`;
  const handleKey = (key: Key): boolean => {
    if (key.event === "release" || key.ctrl || key.alt) return false;
    if (key.name === "escape" && key.alone) {
      dismiss();
      return true;
    }
    if (key.name === "left" || key.name === "right" || key.name === "tab") {
      focus.focus = focus.focus === 0 ? 1 : 0;
      frame.redraw();
      return true;
    }
    if (key.name === "enter" && key.alone) {
      buttons[focus.focus].run();
      frame.redraw();
      return true;
    }
    return false;
  };
  Keys.Root(frame, { id: "t3-chatgpt-welcome-keys", onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      frame.focused = "t3-chatgpt-welcome-keys/trap";
      let y = body.y;
      for (const line of lines) {
        text(frame, body.x + 1, y, truncate(line, inner), palette.text, body);
        y += 1;
      }
      y += 1;
      text(frame, body.x + 1, y, truncate(detail, inner), palette.muted, body);
      const buttonY = body.y + body.rows - 2;
      let x = body.x + 1;
      buttons.forEach((button, index) => {
        const area: Rect = { x, y: buttonY, columns: widthOf(button.label), rows: 1 };
        text(frame, x, buttonY, button.label, focus.focus === index ? styles.popoverSelected : index === 1 ? palette.accent : palette.muted, body);
        Hit.Root(frame, { id: `t3-chatgpt-welcome-${button.id}`, onPress: () => { focus.focus = index as 0 | 1; button.run(); frame.redraw(); } }, (node) =>
          Hit.Area(node, area, null, { value: button.id, label: button.label }),
        );
        x += area.columns + 1;
      });
      text(frame, body.x + 1, body.y + body.rows - 1, truncate("←/→ move · Enter select · Esc continue", inner), palette.muted, body);
    }),
  );
}
