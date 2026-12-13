/**
 * The composer's branch toolbar: web's `BranchToolbar` strip under the composer (Run on, Workspace, Branch)
 * as one row of pressable segments, and its three pickers (`BranchPicker`, the Workspace select, the Run on
 * select) as one modal list with a search box where the list is searchable. The rules are in
 * `state/branchToolbar*.ts`; this draws `state.branchToolbarPicker` and calls `actions.branchToolbar`.
 *
 * Dialog keys: ↑/↓ move, Enter picks, Esc closes, typing searches (Branch). `thread.pin` pins the highlighted
 * machine (Run on), Alt+O flips Start from remote (base branch), Alt+Y copies the highlighted ref's name.
 */
import {
  center,
  definePrimitive,
  drawBox,
  Input,
  paint,
  text,
  truncate,
  widthOf,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";

import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { deriveBranchToolbarLine } from "../state/branchToolbarView.ts";
import type { BranchToolbarPickerView, ToolbarPicker, ToolbarPickerItem } from "../state/branchToolbarController.ts";
import { uiIcons } from "./icons.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

/** One row under the composer when the toolbar has anything to show. */
export function branchToolbarRowCount(state: TuiAppState): number {
  if (state.activeThreadId === null && state.activeDraft == null) return 0;
  const line = deriveBranchToolbarLine(state);
  return line !== null && (line.host !== null || line.workspace !== null || line.branch !== null) ? 1 : 0;
}

/** The compact toolbar line: `◈ This device · ▸ Current checkout · ⎇ main`, each interactive part pressable. */
export function renderBranchToolbarLine(frame: Frame, rect: Rect, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (rect.rows <= 0 || rect.columns <= 0) return;
  const line = deriveBranchToolbarLine(state);
  if (line === null) return;
  const icons = uiIcons();
  const segments: { readonly id: ToolbarPicker; readonly icon: string; readonly label: string; readonly interactive: boolean; readonly name: string }[] = [
    ...(line.host === null ? [] : [{ id: "host" as const, icon: icons.categoryEnvironments, ...line.host, name: "Run on" }]),
    ...(line.workspace === null ? [] : [{ id: "workspace" as const, icon: icons.folder, ...line.workspace, name: "Workspace" }]),
    ...(line.branch === null ? [] : [{ id: "branch" as const, icon: icons.branch, ...line.branch, name: "Branch" }]),
  ];
  let x = rect.x + 1;
  const right = rect.x + rect.columns;
  for (const [index, segment] of segments.entries()) {
    if (x >= right - 3) break;
    if (index > 0) {
      text(frame, x, rect.y, "·", styles.muted, rect);
      x += 2;
    }
    const label = `${segment.icon} ${truncate(segment.label, Math.max(4, right - x - 4))}${segment.interactive ? " ▾" : ""}`;
    const width = Math.min(widthOf(label), right - x);
    const area: Rect = { x, y: rect.y, columns: width, rows: 1 };
    text(frame, x, rect.y, label, segment.interactive ? styles.text : styles.muted, area);
    if (segment.interactive) {
      ThreadFeedHitArea.Root(
        frame,
        { id: `t3-branch-toolbar-${segment.id}`, label: segment.name, onPress: () => void actions.branchToolbar?.open(segment.id) },
        (hit) => ThreadFeedHitArea.FocusableArea(hit, area),
      );
    }
    x += width + 1;
  }
}

interface KeysProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
}

const Keys = definePrimitive({
  name: "t3-branch-toolbar-keys",
  state: (_context: PrimitiveContext<KeysProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      focusable: true,
      trap: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (key.ctrl && key.name === "char" && key.text.toLowerCase() === "c" ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

interface DialogView {
  picker: ToolbarPicker | null;
  query: string;
  highlighted: number;
  scroll: number;
}

const views = new WeakMap<Frame, DialogView>();

function pointInside(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function rowText(item: ToolbarPickerItem, view: BranchToolbarPickerView): string {
  const mark = item.kind === "host" || item.kind === "mode" ? (item.selected ? "● " : "○ ") : item.selected ? "✓ " : "  ";
  const pin = view.picker === "host" ? (item.pinned ? "★ " : "☆ ") : "";
  return `${mark}${pin}${item.label}${item.detail === null ? "" : `  ${item.detail}`}`;
}

export function renderBranchToolbarDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  const picker = state.branchToolbarPicker ?? null;
  const toolbar = actions.branchToolbar;
  if (state.modal.kind !== "branch-toolbar" || picker === null || toolbar === undefined) return;
  let view = views.get(frame);
  if (view === undefined) {
    view = { picker: null, query: "", highlighted: 0, scroll: 0 };
    views.set(frame, view);
  }
  // A new picker, or a new search, starts on the first row (web's `autoHighlight`); a list opens on its selected row.
  if (view.picker !== picker.picker || view.query !== picker.query) {
    const selected = picker.items.findIndex((item) => item.selected && !item.disabled);
    view.highlighted = view.picker === picker.picker || selected < 0 ? 0 : selected;
    view.picker = picker.picker;
    view.query = picker.query;
    view.scroll = 0;
  }
  view.highlighted = Math.max(0, Math.min(view.highlighted, picker.items.length - 1));
  const palette = styles.surfaces.modal;
  const close = () => toolbar.close();
  const highlightedItem = () => picker.items[view.highlighted];
  const move = (delta: number): boolean => {
    if (picker.items.length === 0) return false;
    view.highlighted = (view.highlighted + delta + picker.items.length) % picker.items.length;
    return true;
  };
  const choose = (item: ToolbarPickerItem | undefined): boolean => {
    if (item === undefined || item.disabled) return false;
    toolbar.select(item.value);
    return true;
  };

  const rows = Math.max(3, Math.min(14, picker.items.length + (picker.items.filter((item) => item.separatorBefore).length)));
  const hasOrigin = picker.startFromOrigin !== null;
  const height = Math.min(frame.rect.rows - 2, 6 + rows + (picker.searchable ? 2 : 0) + (hasOrigin ? 1 : 0) + (picker.notice === null ? 0 : 1) + (picker.status === null ? 0 : 1));
  const rect = center(frame.rect, Math.max(30, Math.min(64, frame.rect.columns - 4)), Math.max(8, height));
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, { border: "rounded", style: palette.border, title: picker.title, titleStyle: palette.bold });
  if (body.rows < 4 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-branch-toolbar-backdrop",
    () => {
      if (!pointInside(frame, rect)) close();
    },
    { label: "Dismiss picker" },
  );

  let inputEdit: ((key: Key) => boolean) | null = null;
  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    if (key.name === "escape" && key.alone) {
      close();
      return true;
    }
    if (key.alt && !key.ctrl && key.name === "char") {
      const letter = key.text.toLowerCase();
      if (letter === "o" && picker.startFromOrigin !== null) {
        toolbar.toggleStartFromOrigin();
        return true;
      }
      if (letter === "y" && picker.picker === "branch") {
        const item = highlightedItem();
        if (item?.kind === "ref") toolbar.copyBranchName(item.value);
        return item?.kind === "ref";
      }
    }
    if (key.alone && !key.ctrl && !key.alt) {
      if (key.name === "up") return move(-1);
      if (key.name === "down") return move(1);
      if (key.name === "pageup") return move(-Math.max(1, rows - 1));
      if (key.name === "pagedown") return move(Math.max(1, rows - 1));
      // Web skips Enter during IME composition; a terminal sends committed text only.
      if (key.name === "enter") return choose(highlightedItem());
    }
    return picker.searchable && (inputEdit?.(key) ?? false);
  };
  // Run on's pin shortcut (`thread.pin`), as web's `handleHighlightedPinKeyDown`.
  shortcuts.registerDrawn(
    frame,
    {
      "thread.pin": () => {
        const item = highlightedItem();
        if (picker.picker !== "host" || item === undefined) return false;
        toolbar.togglePin(item.value);
        return true;
      },
    },
    { when: () => picker.picker === "host" },
  );

  Keys.Root(frame, { id: "t3-branch-toolbar-keys", onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      let y = body.y;
      if (picker.searchable) {
        text(frame, body.x + 1, y, "❯", palette.accent, body);
        Input.Root(
          frame,
          {
            id: "t3-branch-toolbar-search",
            label: "Search refs",
            placeholder: "Search refs...",
            value: picker.query,
            onValueChange: (value) => {
              toolbar.setQuery(value);
              frame.redraw();
            },
            onSubmit: () => undefined,
          },
          (input) => {
            inputEdit = (key) => input.api.edit(key);
            Input.Field(input, { x: body.x + 3, y, columns: Math.max(1, body.columns - 4), rows: 1 });
          },
        );
        y += 1;
        text(frame, body.x, y, "─".repeat(body.columns), palette.rule, body);
        y += 1;
      }
      frame.focused = "t3-branch-toolbar-keys/trap";

      const footerLines = 1 + (hasOrigin ? 1 : 0) + (picker.notice === null ? 0 : 1) + (picker.status === null ? 0 : 1);
      const listRows = Math.max(0, body.y + body.rows - footerLines - y);
      if (picker.items.length === 0 && listRows > 0 && picker.emptyText !== "") {
        text(frame, body.x + 1, y, picker.emptyText, palette.muted, body);
      }
      // Rows with a separator take one extra line, so scroll by display lines.
      const lines: { readonly item: ToolbarPickerItem; readonly index: number; readonly separator: boolean }[] = picker.items.flatMap((item, index) =>
        item.separatorBefore ? [{ item, index, separator: true }, { item, index, separator: false }] : [{ item, index, separator: false }],
      );
      const highlightedLine = Math.max(0, lines.findIndex((line) => line.index === view.highlighted && !line.separator));
      view.scroll = Math.max(0, Math.min(view.scroll, Math.max(0, lines.length - listRows)));
      if (highlightedLine < view.scroll) view.scroll = highlightedLine;
      if (highlightedLine >= view.scroll + listRows) view.scroll = highlightedLine - listRows + 1;
      const shown = lines.slice(view.scroll, view.scroll + listRows);
      for (const [offset, line] of shown.entries()) {
        const rowY = y + offset;
        const rowRect: Rect = { x: body.x, y: rowY, columns: body.columns, rows: 1 };
        if (line.separator) {
          text(frame, body.x, rowY, "─".repeat(body.columns), palette.rule, rowRect);
          continue;
        }
        const highlighted = line.index === view.highlighted;
        if (highlighted) paint(frame, rowRect, styles.popoverSelected);
        // Run on's pin button is the star after the radio mark; the rest of the row picks the machine.
        const pinArea: Rect | null = picker.picker === "host" ? { x: body.x + 3, y: rowY, columns: 1, rows: 1 } : null;
        const pickAreas: Rect[] =
          pinArea === null
            ? [rowRect]
            : [
                { x: body.x, y: rowY, columns: 3, rows: 1 },
                { x: body.x + 4, y: rowY, columns: Math.max(0, body.columns - 4), rows: 1 },
              ];
        for (const [part, area] of pickAreas.entries()) {
          ThreadFeedHitArea.Root(
            frame,
            {
              id: `t3-branch-toolbar-item-${line.index}-${part}`,
              label: line.item.label,
              onPress: () => {
                view.highlighted = line.index;
                if (!choose(line.item)) frame.redraw();
              },
            },
            (hit) => ThreadFeedHitArea.Area(hit, area),
          );
        }
        if (pinArea !== null) {
          ThreadFeedHitArea.Root(
            frame,
            { id: `t3-branch-toolbar-pin-${line.index}`, label: `Pin ${line.item.label}`, onPress: () => toolbar.togglePin(line.item.value) },
            (hit) => ThreadFeedHitArea.Area(hit, pinArea),
          );
        }
        const style = line.item.disabled ? palette.muted : highlighted ? styles.popoverSelected : palette.text;
        text(frame, body.x + 1, rowY, truncate(rowText(line.item, picker), body.columns - 2), style, rowRect);
      }
      // The end of the list is in view: web's `onEndReached` loads the next page.
      if (picker.picker === "branch" && picker.hasNextPage && view.scroll + listRows >= lines.length) {
        queueMicrotask(() => toolbar.loadMore());
      }

      let footerY = body.y + body.rows - footerLines;
      if (picker.status !== null) {
        text(frame, body.x + 1, footerY, truncate(picker.status, body.columns - 2), palette.muted, body);
        footerY += 1;
      }
      if (picker.notice !== null) {
        text(frame, body.x + 1, footerY, truncate(picker.notice, body.columns - 2), palette.danger, body);
        footerY += 1;
      }
      if (picker.startFromOrigin !== null) {
        const label = `${picker.startFromOrigin ? "[x]" : "[ ]"} Start from remote (Alt+O)`;
        const area: Rect = { x: body.x + 1, y: footerY, columns: Math.min(widthOf(label), body.columns - 2), rows: 1 };
        text(frame, area.x, footerY, label, palette.accent, area);
        ThreadFeedHitArea.Root(frame, { id: "t3-branch-toolbar-origin", label: "Start from remote", onPress: () => toolbar.toggleStartFromOrigin() }, (hit) =>
          ThreadFeedHitArea.Area(hit, area),
        );
        footerY += 1;
      }
      const hint =
        picker.picker === "branch"
          ? "Enter picks · Esc closes · Alt+Y copies name"
          : picker.picker === "host"
            ? "Enter picks · Esc closes · pin key pins"
            : "Enter picks · Esc closes";
      text(frame, body.x + 1, footerY, truncate(hint, body.columns - 2), palette.muted, body);
    }),
  );
}
