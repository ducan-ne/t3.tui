/**
 * Web's thread alert toast (`ThreadNotificationCoordinator`) on the footer row, with its "Open thread" button:
 * `Approval needed: Fix login … [Open thread]`. `state/threadNotifications.ts` decides when it shows.
 */
import {
  definePrimitive,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";

import type { ThreadToast } from "../state/threadNotifications.ts";
import type { T3Styles } from "./theme.ts";

export const OPEN_THREAD_BUTTON = "[Open thread]";

interface OpenThreadProps extends RootProps {
  readonly onPress: () => void;
}

const OpenThreadButton = definePrimitive({
  name: "t3-thread-toast-button",
  state: (_context: PrimitiveContext<OpenThreadProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      mouse: (key: Key, area) => {
        if (key.mouse?.action !== "press" || key.mouse.button !== "left") return false;
        area.props.onPress();
        return true;
      },
      draw: () => {},
    });
    return { Root, Area };
  },
});

export function renderThreadToast(
  frame: Frame,
  row: Rect,
  toast: ThreadToast,
  styles: T3Styles,
  onOpen: () => void,
): void {
  const width = widthOf(OPEN_THREAD_BUTTON);
  const right = row.x + row.columns - width - 1;
  text(frame, row.x + 1, row.y, truncate(`${toast.title}: ${toast.threadTitle}`, Math.max(0, right - row.x - 2)), styles.headerMuted, row);
  if (right <= row.x) return;
  text(frame, right, row.y, OPEN_THREAD_BUTTON, styles.accent, row);
  OpenThreadButton.Root(frame, { id: "t3-thread-toast-open", label: "Open thread", onPress: onOpen }, (root) =>
    OpenThreadButton.Area(root, { x: right, y: row.y, columns: width, rows: 1 }, null, { value: OPEN_THREAD_BUTTON, label: "Open thread" }),
  );
}
