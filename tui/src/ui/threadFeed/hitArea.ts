import {
  definePrimitive,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";

export interface ThreadFeedHitAreaProps extends RootProps {
  readonly onPress?: (() => void) | undefined;
  readonly onWheel?: ((key: Key) => boolean) | undefined;
  /**
   * Sees every mouse event over the area before the default press/wheel handling,
   * with the area's rect. Returning true consumes the event (and skips `onPress`).
   */
  readonly onMouse?: ((key: Key, rect: Rect) => boolean) | undefined;
}

export const ThreadFeedHitArea = definePrimitive({
  name: "t3-thread-feed-hit-area",
  state: (_context: PrimitiveContext<ThreadFeedHitAreaProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const handleMouse = (
      key: Key,
      area: { readonly props: ThreadFeedHitAreaProps; readonly rect: Rect },
    ): boolean => {
      const mouse = key.mouse;
      if (!mouse) return false;
      if (area.props.onMouse?.(key, area.rect)) return true;
      if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
        return area.props.onWheel?.(key) ?? false;
      }
      if (mouse.action === "press" && mouse.button === "left" && area.props.onPress !== undefined) {
        area.props.onPress();
        return true;
      }
      return false;
    };
    const Area = slot("area", {
      mouse: handleMouse,
    });
    const FocusableArea = slot("focusable", {
      focusable: true,
      mouse: handleMouse,
      keys: (key, area) => {
        if (
          area.props.onPress !== undefined &&
          (key.name === "enter" || (key.name === "char" && key.text === " " && key.alone && !key.ctrl && !key.alt))
        ) {
          area.props.onPress();
          return true;
        }
        return false;
      },
    });
    return { Root, Area, FocusableArea };
  },
});
