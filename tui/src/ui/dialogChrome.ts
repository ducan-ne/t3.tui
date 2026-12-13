/** Chrome the modal dialogs share: the key trap, the opaque frame, the backdrop, the close and press buttons. */
import {
  definePrimitive,
  drawBox,
  type Frame,
  type Key,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
} from "tui";

import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";

interface ModalShortcutTrapProps extends RootProps {
  onKey: (key: Key) => boolean;
}

export function isCtrlC(key: Key): boolean {
  return key.ctrl && key.name === "char" && key.text.toLowerCase() === "c";
}

export const ModalShortcutTrap = definePrimitive({
  name: "t3-modal-shortcut-trap",
  state: (_context: PrimitiveContext<ModalShortcutTrapProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      trap: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (isCtrlC(key) ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

export function paintOpaqueDialogSurface(
  frame: Frame,
  rect: Rect,
  styles: T3Styles,
  title: string,
): Rect {
  paint(frame, rect, styles.modalFrame);
  return drawBox(frame.cells, rect, {
    border: "rounded",
    style: styles.surfaces.modal.border,
    title,
    titleStyle: styles.surfaces.modal.bold,
  });
}

interface ModalPressButtonProps extends RootProps {
  readonly text: string;
  readonly textStyle?: number;
  readonly onPress: () => void;
}

const ModalPressButton = definePrimitive({
  name: "t3-modal-press-button",
  state: (_context: PrimitiveContext<ModalPressButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      press: (part) => part.props.onPress(),
      draw: (part) => {
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.textStyle ?? part.frame.theme.primary, part.rect);
      },
    });
    return { Root, Button };
  },
});

export function renderModalPressButton(
  frame: Frame,
  rect: Rect,
  id: string,
  label: string,
  onPress: () => void,
  style?: number,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  ModalPressButton.Root(
    frame,
    {
      id,
      text: label,
      onPress,
      ...(style === undefined ? {} : { textStyle: style }),
    },
    (root) => ModalPressButton.Button(root, rect, null, { value: "press", label }),
  );
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function renderDialogBackdrop(frame: Frame, rect: Rect, id: string, onDismiss: () => void, label: string): void {
  renderOverlayBackdrop(frame, id, () => {
    if (!pointInsideRect(frame, rect)) onDismiss();
  }, {
    label,
    onKey: (key) => {
      if (isCtrlC(key) || key.name !== "escape" || !key.alone) return false;
      onDismiss();
      return true;
    },
  });
}

export function renderDialogCloseButton(frame: Frame, rect: Rect, id: string, onClose: () => void, styles: T3Styles): void {
  renderOverlayCloseButton(
    frame,
    { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 },
    id,
    onClose,
    { textStyle: styles.surfaces.modal.muted, label: "Close" },
  );
}
