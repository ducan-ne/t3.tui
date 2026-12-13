/**
 * Web's project clone progress toast (`ProjectCloneToastCoordinator`) as sidebar lines, one per clone:
 * `⟳ Cloning acme/repo · Receiving objects · 40%   [Cancel]` while it runs, `✗ Failed to clone … [Retry] [Remove]`
 * after a failure or a cancel. A finished clone has no line; its message is in the status line.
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

import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiProjectCloneRow } from "./types.ts";

/** Most lines shown at once; a longer list keeps the first, in the order the servers list them. */
export const MAX_CLONE_LINES = 3;

interface CloneButtonProps extends RootProps {
  readonly onPress: () => void;
}

const CloneButton = definePrimitive({
  name: "t3-sidebar-clone-button",
  state: (_context: PrimitiveContext<CloneButtonProps>) => ({}),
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

type CloneButtonSpec = { readonly label: string; readonly aria: string; readonly run: () => void };

function buttonsOf(row: TuiProjectCloneRow, actions: TuiAppActions): readonly CloneButtonSpec[] {
  const target = { environmentId: row.environmentId, projectId: row.projectId };
  if (row.phase === "running") {
    return actions.cancelProjectClone === undefined
      ? []
      : [{ label: "[Cancel]", aria: "Cancel clone", run: () => actions.cancelProjectClone?.(target) }];
  }
  return [
    ...(actions.retryProjectClone === undefined
      ? []
      : [{ label: "[Retry]", aria: "Retry clone", run: () => actions.retryProjectClone?.(target) }]),
    ...(actions.removeClonedProject === undefined
      ? []
      : [{ label: "[Remove]", aria: "Remove project", run: () => void actions.removeClonedProject?.(target) }]),
  ];
}

/** Draws the lines top to bottom in `rect`, one row each. */
export function renderProjectCloneLines(
  frame: Frame,
  rect: Rect,
  rows: readonly TuiProjectCloneRow[],
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  rows.slice(0, Math.min(rect.rows, MAX_CLONE_LINES)).forEach((row, index) => {
    const y = rect.y + index;
    const line: Rect = { x: rect.x, y, columns: rect.columns, rows: 1 };
    const buttons = buttonsOf(row, actions);
    let right = rect.x + rect.columns;
    for (const button of [...buttons].reverse()) {
      const width = widthOf(button.label);
      right -= width;
      if (right <= rect.x + 6) {
        right += width;
        break;
      }
      text(frame, right, y, button.label, styles.accent, line);
      const area: Rect = { x: right, y, columns: width, rows: 1 };
      CloneButton.Root(
        frame,
        { id: `t3-sidebar-clone-${row.environmentId}-${row.projectId}-${button.aria}`, label: button.aria, onPress: button.run },
        (node) => CloneButton.Area(node, area, null, { value: button.label, label: button.aria }),
      );
      right -= 1;
    }
    const glyph = row.phase === "running" ? "⟳" : "✗";
    const message = `${row.title} · ${row.description}`;
    const style = row.phase === "failed" ? styles.status.error : row.phase === "running" ? styles.text : styles.muted;
    text(frame, rect.x + 1, y, truncate(`${glyph} ${message}`, Math.max(1, right - rect.x - 1)), style, line);
  });
}
