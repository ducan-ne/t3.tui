import {
  definePrimitive,
  text,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
} from "tui";

export interface OverlayBackdropProps extends RootProps {
  readonly onDismiss?: () => void;
  readonly onKey?: (key: Key) => boolean;
}

const OverlayBackdropPrimitive = definePrimitive({
  name: "overlay-backdrop",
  state: (_ctx: PrimitiveContext<OverlayBackdropProps>) => ({}),
  api: () => ({}),
  keys(key, root) {
    if (root.props.onKey?.(key)) return true;
    if (key.name === "escape" && !key.ctrl && !key.alt && !key.shift) {
      root.props.onDismiss?.();
      return true;
    }
    return false;
  },
  slots(slot, Root) {
    const Scrim = slot("scrim", {
      trap: true,
      mouse(key, part) {
        const mouse = key.mouse;
        if (!mouse || mouse.action === "move") return false;
        if (mouse.action === "press" && mouse.button === "left") part.props.onDismiss?.();
        // Every other non-move action (right/middle press, release, drag, wheel) is consumed here so
        // nothing ever leaks through to the UI underneath the overlay.
        return true;
      },
    });
    return { Root, Scrim };
  },
});

/**
 * Full-screen trapped mouse backdrop placed immediately BEFORE an overlay's own trapped content.
 * Left clicks outside the overlay dismiss it; every other non-move mouse action is consumed so it can
 * never leak to the UI underneath. Pointer move returns false so motion triggers no extra redraws.
 */
export function renderOverlayBackdrop(
  frame: Frame,
  id: string,
  onDismiss: () => void,
  options: { readonly rect?: Rect; readonly onKey?: (key: Key) => boolean; readonly label?: string } = {},
): void {
  OverlayBackdropPrimitive.Root(
    frame,
    {
      id,
      onDismiss,
      ...(options.label === undefined ? {} : { label: options.label }),
      ...(options.onKey === undefined ? {} : { onKey: options.onKey }),
    },
    (root) => {
      OverlayBackdropPrimitive.Scrim(root, options.rect ?? frame.rect);
    },
  );
}

export interface OverlayCloseButtonProps extends RootProps {
  readonly text?: string;
  readonly textStyle?: number | StyleInput;
  readonly onClose?: () => void;
}

const OverlayCloseButtonPrimitive = definePrimitive({
  name: "overlay-close-button",
  state: (_ctx: PrimitiveContext<OverlayCloseButtonProps>) => ({}),
  api: () => ({}),
  keys(key, root) {
    if (key.name === "escape" && !key.ctrl && !key.alt && !key.shift && key.alone) {
      root.props.onClose?.();
      return true;
    }
    return false;
  },
  slots(slot, Root) {
    const Button = slot("button", {
      trap: true,
      mouse(key, part) {
        if (key.mouse?.action !== "press" || key.mouse.button !== "left") {
          return false;
        }
        part.props.onClose?.();
        return true;
      },
      draw(part) {
        const glyph = part.props.text ?? "[×]";
        text(part.frame, part.rect.x, part.rect.y, glyph, part.props.textStyle ?? part.frame.theme.muted, part.rect);
      },
    });
    return { Root, Button };
  },
});

export function renderOverlayCloseButton(
  frame: Frame,
  rect: Rect,
  id: string,
  onClose: () => void,
  options: { readonly text?: string; readonly textStyle?: number | StyleInput; readonly label?: string } = {},
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  OverlayCloseButtonPrimitive.Root(
    frame,
    {
      id,
      onClose,
      ...(options.text === undefined ? {} : { text: options.text }),
      ...(options.textStyle === undefined ? {} : { textStyle: options.textStyle }),
      ...(options.label === undefined ? {} : { label: options.label }),
    },
    (root) => {
      OverlayCloseButtonPrimitive.Button(root, rect);
    },
  );
}
