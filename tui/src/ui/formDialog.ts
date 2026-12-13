/**
 * A keyboard-and-mouse form in a modal: rows of labels, text fields, buttons and selects, a footer of buttons,
 * an error line and a hint line. The caller rebuilds `items` each render from its own state (as web's controlled
 * inputs do) and the dialog draws them, scrolls to keep the focused control in view and turns clicks into key
 * presses: ↑/↓ move between rows, Tab/Shift+Tab between controls, ←/→ change a select, Enter presses a button
 * (in a text field it submits), Space presses, Esc cancels.
 */
import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  paint,
  Textarea,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";

import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";

export type FormTone = "text" | "muted" | "danger";

export type FormCell =
  | { readonly kind: "label"; readonly text: string; readonly tone?: FormTone }
  | {
      readonly kind: "field";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly placeholder: string;
      readonly onChange: (value: string) => void;
      /** Columns including the "❯ " marker; fields without one share what the row has left. */
      readonly width?: number;
      /** Lines the field is tall: more than one makes it a multi-line field, where Enter starts a new line. */
      readonly rows?: number;
    }
  | {
      readonly kind: "button";
      readonly id: string;
      readonly label: string;
      /** What is drawn when it is not `[label]`. */
      readonly display?: string;
      readonly run: () => void;
      readonly disabled?: boolean;
      readonly tone?: "accent" | "danger" | "muted";
    }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly cycle: (delta: 1 | -1) => void;
    };

export type FormItem =
  | { readonly kind: "text"; readonly text: string; readonly tone: FormTone; readonly bold?: boolean }
  | { readonly kind: "gap" }
  | { readonly kind: "row"; readonly indent: number; readonly cells: readonly FormCell[] };

interface Control {
  readonly id: string;
  readonly kind: "button" | "select" | "field";
  readonly zone: "body" | "footer";
  readonly row: number;
  readonly col: number;
  /** The column its cell starts at; ↑/↓ land on the control nearest to it. */
  readonly x: number;
  readonly disabled: boolean;
  readonly top: number;
  /** A multi-line field: Enter and ↑/↓ edit it while the cursor can still move. */
  readonly multiline?: boolean;
  readonly press: () => void;
  readonly cycle?: (delta: 1 | -1) => void;
}

/** The part of a form that outlives a render: focus, scroll and each text field's editor. */
export interface FormView {
  focus: string;
  scroll: number;
  inputs: Map<string, { readonly edit: (key: Key) => boolean }>;
}

export function createFormView(focus = ""): FormView {
  return { focus, scroll: 0, inputs: new Map() };
}

export interface FormDialogProps {
  readonly frame: Frame;
  readonly styles: T3Styles;
  readonly view: FormView;
  /** Prefix of every primitive id, unique per dialog. */
  readonly idPrefix: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly items: readonly FormItem[];
  readonly footer: readonly FormCell[];
  readonly error: string | null;
  readonly onCancel: () => void;
  /** A click outside the dialog leaves it open, so a half-filled form is not lost (web's `disablePointerDismissal`). Esc still cancels. */
  readonly keepOnOutsideClick?: boolean;
  /** Enter in a text field. */
  readonly onSubmit?: () => void;
  /** Dialog keys ahead of the form's own (a shortcut being recorded); true when it used the key. */
  readonly handleKey?: (key: Key, focusedId: string) => boolean;
  /** The id to focus when the current focus is no longer a control. */
  readonly defaultFocus?: string;
  readonly hint?: (focused: Control["kind"] | undefined) => string;
}

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

const Hit = definePrimitive({
  name: "t3-form-dialog-hit",
  state: (_context: PrimitiveContext<HitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", { focusable: false, press: (part) => part.props.onPress() });
    return { Root, Area };
  },
});

interface KeysProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
}

const Keys = definePrimitive({
  name: "t3-form-dialog-keys",
  state: (_context: PrimitiveContext<KeysProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      focusable: true,
      trap: true,
      // Tab moves between the dialog's controls, not between the tui focus targets inside it.
      acceptsTab: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (key.ctrl && key.name === "char" && key.text.toLowerCase() === "c" ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

export function formDialogRect(boundary: Rect, width: number, height: number): Rect {
  return center(boundary, Math.max(30, Math.min(width, boundary.columns - 4)), Math.max(8, Math.min(height, boundary.rows - 2)));
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function cellWidth(cell: FormCell): number | null {
  if (cell.kind === "label") return widthOf(cell.text);
  if (cell.kind === "button") return widthOf(cell.display ?? `[${cell.label}]`);
  if (cell.kind === "select") return widthOf(`‹ ${cell.value} ›`);
  return cell.width ?? null;
}

function rowHeight(cells: readonly FormCell[]): number {
  return Math.max(1, ...cells.map((cell) => (cell.kind === "field" ? Math.max(1, cell.rows ?? 1) : 1)));
}

export function renderFormDialog(props: FormDialogProps): void {
  const { frame, styles, view, idPrefix } = props;
  const palette = styles.surfaces.modal;
  const tones: Record<FormTone, number> = { text: palette.text, muted: palette.muted, danger: palette.danger };
  const redraw = () => frame.redraw();

  // As tall as its content, up to `height`.
  const wantedColumns = Math.max(30, Math.min(props.width, frame.rect.columns - 4));
  const wantedRows =
    props.items.reduce(
      (sum, item) =>
        sum + (item.kind === "text" ? wrap(item.text, Math.max(1, wantedColumns - 4)).length : item.kind === "row" ? rowHeight(item.cells) : 1),
      0,
    ) + 5;
  const rect = formDialogRect(frame.rect, wantedColumns, Math.min(props.height, wantedRows));
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, { border: "rounded", style: palette.border, title: props.title, titleStyle: palette.bold });
  if (body.rows < 5 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    `${idPrefix}-backdrop`,
    () => {
      if (props.keepOnOutsideClick !== true && !pointInsideRect(frame, rect)) props.onCancel();
    },
    {
      label: "Dismiss dialog",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        props.onCancel();
        return true;
      },
    },
  );

  const innerColumns = body.columns - 2;
  const right = body.x + body.columns - 1;
  const hintY = body.y + body.rows - 1;
  const footerY = hintY - 1;
  const errorY = footerY - 1;
  const viewport: Rect = { x: body.x, y: body.y, columns: body.columns, rows: Math.max(1, errorY - body.y) };
  const wrapped = (value: string, columns = innerColumns) => wrap(value, Math.max(1, columns));

  const controls: Control[] = [];
  const hits: Array<{ id: string; area: Rect; label: string; onPress: () => void }> = [];
  const draws: Array<() => void> = [];
  let rowCounter = 0;

  // Items in a virtual column, drawn through the viewport at the scroll offset.
  let virtualY = 0;
  const placed = props.items.map((item) => {
    const top = virtualY;
    virtualY += item.kind === "text" ? wrapped(item.text).length : item.kind === "row" ? rowHeight(item.cells) : 1;
    return { item, top };
  });
  const totalRows = virtualY;
  const focusedTop = (() => {
    for (const { item, top } of placed) {
      if (item.kind === "row" && item.cells.some((cell) => cell.kind !== "label" && cell.id === view.focus)) return top;
    }
    return null;
  })();
  const maxScroll = Math.max(0, totalRows - viewport.rows);
  if (focusedTop !== null) {
    if (focusedTop < view.scroll) view.scroll = focusedTop;
    else if (focusedTop >= view.scroll + viewport.rows) view.scroll = focusedTop - viewport.rows + 1;
  }
  view.scroll = Math.max(0, Math.min(maxScroll, view.scroll));
  const scroll = view.scroll;
  const rowVisible = (top: number) => top - scroll >= 0 && top - scroll < viewport.rows;

  const layoutRow = (cells: readonly FormCell[], indent: number, zone: Control["zone"], top: number, y: number, visible: boolean) => {
    const rowIndex = rowCounter++;
    const available = innerColumns - indent;
    const fixed = cells.reduce((sum, cell) => sum + (cellWidth(cell) ?? 0), 0);
    const flexCount = cells.filter((cell) => cellWidth(cell) === null).length;
    const flexWidth = flexCount === 0 ? 0 : Math.max(8, Math.floor((available - fixed - (cells.length - 1)) / flexCount));
    const clip = zone === "body" ? viewport : body;
    let x = body.x + 1 + indent;
    cells.forEach((cell, col) => {
      const width = Math.max(1, Math.min(cellWidth(cell) ?? flexWidth, right - x + 1));
      const cellRows = cell.kind === "field" ? Math.max(1, cell.rows ?? 1) : 1;
      const area: Rect = { x, y, columns: width, rows: Math.max(1, Math.min(cellRows, clip.y + clip.rows - y)) };
      const cellX = x;
      x += width + 1;
      if (cell.kind === "label") {
        if (visible) draws.push(() => text(frame, cellX, y, truncate(cell.text, width), tones[cell.tone ?? "text"], clip));
        return;
      }
      if (cell.kind === "field") {
        const press = () => {
          view.focus = cell.id;
          redraw();
        };
        controls.push({ id: cell.id, kind: "field", zone, row: rowIndex, col, x: cellX, disabled: false, top, press, ...(cellRows > 1 ? { multiline: true } : {}) });
        if (!visible) return;
        const inputRect: Rect = { x: cellX + 2, y, columns: Math.max(1, width - 2), rows: 1 };
        if (cellRows > 1) {
          const areaRect: Rect = { ...inputRect, rows: area.rows };
          draws.push(() => {
            const focused = view.focus === cell.id;
            text(frame, cellX, y, "❯", focused ? palette.accent : palette.muted, clip);
            Textarea.Root(
              frame,
              {
                id: `${idPrefix}-input-${cell.id}`,
                label: cell.label,
                placeholder: cell.placeholder,
                value: cell.value,
                onValueChange: (next) => {
                  cell.onChange(next);
                  redraw();
                },
              },
              (input) => {
                view.inputs.set(cell.id, { edit: (key) => input.api.edit(key) });
                // The dialog's trap holds the focus, so the field draws its cursor only while it is the focus for this draw.
                const trap = frame.focused;
                if (focused) frame.focused = `${idPrefix}-input-${cell.id}/field`;
                Textarea.Field(input, areaRect);
                frame.focused = trap;
              },
            );
          });
          hits.push({ id: `${idPrefix}-${cell.id}`, area, label: cell.label, onPress: press });
          return;
        }
        draws.push(() => {
          const focused = view.focus === cell.id;
          text(frame, cellX, y, "❯", focused ? palette.accent : palette.muted, clip);
          Input.Root(
            frame,
            {
              id: `${idPrefix}-input-${cell.id}`,
              label: cell.label,
              placeholder: cell.placeholder,
              value: cell.value,
              onValueChange: (next) => {
                cell.onChange(next);
                redraw();
              },
              onSubmit: () => undefined,
            },
            (input) => {
              view.inputs.set(cell.id, { edit: (key) => input.api.edit(key) });
              Input.Field(input, inputRect);
              if (focused) frame.cursor = { x: inputRect.x + Math.min(widthOf(cell.value), inputRect.columns - 1), y };
            },
          );
        });
        hits.push({ id: `${idPrefix}-${cell.id}`, area, label: cell.label, onPress: press });
        return;
      }
      const label = cell.kind === "button" ? (cell.display ?? `[${cell.label}]`) : `‹ ${cell.value} ›`;
      const disabled = cell.kind === "button" && cell.disabled === true;
      const press = () => {
        if (disabled) return;
        view.focus = cell.id;
        if (cell.kind === "button") cell.run();
        else cell.cycle(1);
        redraw();
      };
      controls.push({
        id: cell.id,
        kind: cell.kind,
        zone,
        row: rowIndex,
        col,
        x: cellX,
        disabled,
        top,
        press,
        ...(cell.kind === "select" ? { cycle: cell.cycle } : {}),
      });
      if (!visible) return;
      draws.push(() => {
        const focused = view.focus === cell.id;
        const tone = disabled
          ? palette.subtle
          : focused
            ? styles.popoverSelected
            : cell.kind === "button" && cell.tone === "danger"
              ? palette.danger
              : cell.kind === "button" && cell.tone === "muted"
                ? palette.muted
                : palette.accent;
        text(frame, cellX, y, truncate(label, width), tone, clip);
      });
      hits.push({ id: `${idPrefix}-${cell.id}`, area, label: cell.label, onPress: press });
    });
  };

  for (const { item, top } of placed) {
    if (item.kind === "gap") continue;
    if (item.kind === "text") {
      wrapped(item.text).forEach((line, offset) => {
        if (!rowVisible(top + offset)) return;
        const lineY = viewport.y + top + offset - scroll;
        draws.push(() => text(frame, body.x + 1, lineY, truncate(line, innerColumns), item.bold ? palette.bold : tones[item.tone], viewport));
      });
      continue;
    }
    layoutRow(item.cells, item.indent, "body", top, viewport.y + top - scroll, rowVisible(top));
  }

  if (props.error !== null) {
    const message = props.error;
    draws.push(() => text(frame, body.x + 1, errorY, truncate(message, innerColumns), palette.danger, body));
  }
  layoutRow(props.footer, 0, "footer", 0, footerY, true);

  // ---- Focus and keys ----------------------------------------------------------------------------------------

  const enabledControls = () => controls.filter((control) => !control.disabled);
  if (!controls.some((control) => control.id === view.focus && !control.disabled)) {
    const preferred = props.defaultFocus === undefined ? undefined : enabledControls().find((control) => control.id === props.defaultFocus);
    view.focus = preferred?.id ?? enabledControls().find((control) => control.zone === "body")?.id ?? enabledControls()[0]?.id ?? "";
  }

  const moveRow = (direction: 1 | -1) => {
    const enabled = enabledControls();
    const at = enabled.find((control) => control.id === view.focus);
    if (at === undefined) return;
    const rows = [...new Set(enabled.map((control) => control.row))].sort((a, b) => a - b);
    const targetRow = rows[(rows.indexOf(at.row) + direction + rows.length) % rows.length];
    const nearest = enabled
      .filter((control) => control.row === targetRow)
      .reduce<Control | undefined>((best, control) => (best === undefined || Math.abs(control.x - at.x) < Math.abs(best.x - at.x) ? control : best), undefined);
    view.focus = nearest?.id ?? view.focus;
  };
  const moveControl = (direction: 1 | -1) => {
    const enabled = enabledControls();
    const at = enabled.findIndex((control) => control.id === view.focus);
    if (at < 0) return;
    view.focus = enabled[(at + direction + enabled.length) % enabled.length]!.id;
  };

  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    const focused = controls.find((control) => control.id === view.focus);
    if (props.handleKey?.(key, view.focus) === true) {
      redraw();
      return true;
    }
    if (key.name === "escape" && key.alone) {
      props.onCancel();
      return true;
    }
    if (key.ctrl || key.alt) return false;
    if (key.name === "tab") {
      moveControl(key.shift ? -1 : 1);
      redraw();
      return true;
    }
    if ((key.name === "up" || key.name === "down") && focused?.multiline === true && view.inputs.get(focused.id)?.edit(key) === true) {
      redraw();
      return true;
    }
    if (key.name === "up" || key.name === "down") {
      moveRow(key.name === "down" ? 1 : -1);
      redraw();
      return true;
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      view.scroll = Math.max(0, Math.min(maxScroll, view.scroll + (key.name === "pagedown" ? 1 : -1) * Math.max(1, viewport.rows - 1)));
      redraw();
      return true;
    }
    if ((key.name === "left" || key.name === "right") && focused?.kind !== "field") {
      if (focused?.kind === "select" && focused.cycle !== undefined) focused.cycle(key.name === "right" ? 1 : -1);
      else {
        const sameRow = enabledControls()
          .filter((control) => control.row === focused?.row)
          .sort((a, b) => a.col - b.col);
        const next = sameRow[sameRow.findIndex((control) => control.id === focused?.id) + (key.name === "right" ? 1 : -1)];
        if (next !== undefined) view.focus = next.id;
      }
      redraw();
      return true;
    }
    if (key.name === "enter" && key.alone) {
      if (focused === undefined || focused.disabled) return false;
      if (focused.multiline === true) {
        if (view.inputs.get(focused.id)?.edit(key) !== true) return false;
      } else if (focused.kind === "field") props.onSubmit?.();
      else focused.press();
      redraw();
      return true;
    }
    if (focused?.kind === "field") {
      const handled = view.inputs.get(focused.id)?.edit(key) ?? false;
      if (handled) redraw();
      return handled;
    }
    if (key.name === "char" && key.text === " " && focused !== undefined && !focused.disabled) {
      focused.press();
      redraw();
      return true;
    }
    return false;
  };

  Keys.Root(frame, { id: `${idPrefix}-keys`, onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      frame.focused = `${idPrefix}-keys/trap`;
      for (const draw of draws) draw();
      for (const hit of hits) {
        if (hit.area.columns <= 0 || hit.area.rows <= 0) continue;
        Hit.Root(frame, { id: hit.id, onPress: hit.onPress }, (node) => Hit.Area(node, hit.area, null, { value: hit.id, label: hit.label }));
      }
      if (scroll > 0) text(frame, right, viewport.y, "▲", palette.muted, body);
      if (scroll < maxScroll) text(frame, right, viewport.y + viewport.rows - 1, "▼", palette.muted, body);
      const focused = controls.find((control) => control.id === view.focus);
      const hint = props.hint?.(focused?.kind) ?? "Enter press · Tab next · ↑↓ move · Esc cancel";
      text(frame, body.x + 1, hintY, truncate(hint, innerColumns), palette.muted, body);
      const closeRect: Rect = { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
      Hit.Root(frame, { id: `${idPrefix}-close`, onPress: props.onCancel }, (node) => Hit.Area(node, closeRect, null, { value: "close", label: "Close dialog" }));
      text(frame, closeRect.x, closeRect.y, "[×]", palette.muted, closeRect);
    }),
  );
}
