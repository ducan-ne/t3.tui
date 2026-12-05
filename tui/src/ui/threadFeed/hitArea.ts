import {
  definePrimitive,
  type Key,
  type PrimitiveContext,
  type RootProps,
} from "tui";

export interface ThreadFeedHitAreaProps extends RootProps {
  readonly onPress: () => void;
  readonly onWheel?: ((key: Key) => boolean) | undefined;
}

export const ThreadFeedHitArea = definePrimitive({
  name: "t3-thread-feed-hit-area",
  state: (_context: PrimitiveContext<ThreadFeedHitAreaProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      mouse: (key, area) => {
        const mouse = key.mouse;
        if (!mouse) return false;
        if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
          return area.props.onWheel?.(key) ?? false;
        }
        if (mouse.action === "press" && mouse.button === "left") {
          area.props.onPress();
          return true;
        }
        return false;
      },
    });
    return { Root, Area };
  },
});
