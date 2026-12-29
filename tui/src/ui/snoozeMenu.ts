import {
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  type Key,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";

import {
  T3State,
} from "../t3-bridge/index.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { SnoozePresetSettings } from "../state/threadOperations.ts";
import type { T3Styles } from "./theme.ts";

export interface SnoozeMenuThreadContext {
  readonly id: string;
  readonly title: string;
  readonly snoozedUntil?: string | null;
  /** The thread woke from a snooze and was not opened since: the menu leads with Dismiss (web `SnoozeMenu`). */
  readonly woke?: boolean;
  /** Integrators pass upstream `canSnooze`; omitted means allowed. */
  readonly canSnooze?: boolean;
}

export type SnoozeMenuItem =
  | {
      readonly kind: "preset";
      readonly id: string;
      readonly label: string;
      readonly detail: string;
    }
  | { readonly kind: "custom"; readonly id: "custom"; readonly label: "Custom…"; readonly detail: string }
  | { readonly kind: "dismiss-woke"; readonly id: "dismiss-woke"; readonly label: "Dismiss Woke notification"; readonly detail: string };

export type SnoozeTimestampFormat = "locale" | "12-hour" | "24-hour";
export type SnoozeCustomMode = "date" | "duration";
export type SnoozeCustomUnit = "minutes" | "hours" | "days";
export type SnoozeCustomField = "date" | "time" | "amount";

const SNOOZE_UNITS: ReadonlyArray<{ readonly id: SnoozeCustomUnit; readonly label: string }> = [
  { id: "minutes", label: "Minutes" },
  { id: "hours", label: "Hours" },
  { id: "days", label: "Days" },
];
const CUSTOM_DESCRIPTION = "Choose when snoozed threads return to your inbox.";

/** Mirrors the web's `formatShortTimestamp` time-of-day label for snooze preset hints. */
function snoozeTimeFormatter(timestampFormat: SnoozeTimestampFormat | undefined): ((date: Date) => string) | undefined {
  if (timestampFormat === undefined || timestampFormat === "locale") return undefined;
  const formatter = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    hour12: timestampFormat === "12-hour",
  });
  return (date) => formatter.format(date);
}

interface SnoozePressButtonProps extends RootProps {
  readonly text: string;
  readonly textStyle?: number;
  readonly onPress: () => void;
}

const SnoozePressButton = definePrimitive({
  name: "t3-snooze-press-button",
  state: (_context: PrimitiveContext<SnoozePressButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    // Focusable, so Tab reaches every mode, unit and footer button and Enter or Space presses it.
    const Button = slot("button", {
      focusable: true,
      keys: (key, part) => {
        if (key.ctrl || key.alt || !key.alone) return false;
        if (key.name !== "enter" && !(key.name === "char" && key.text === " ")) return false;
        part.props.onPress();
        return true;
      },
      press: (part) => part.props.onPress(),
      draw: (part) => {
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.textStyle ?? part.frame.theme.primary, part.rect);
      },
    });
    return { Root, Button };
  },
});

function renderSnoozePressButton(
  frame: Frame,
  rect: Rect,
  id: string,
  label: string,
  onPress: () => void,
  style?: number,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  SnoozePressButton.Root(
    frame,
    { id, text: label, onPress, ...(style === undefined ? {} : { textStyle: style }) },
    (root) => SnoozePressButton.Button(root, rect, null, { value: "press", label }),
  );
}

export function buildSnoozeMenuItems(input: {
  readonly clientSettings: SnoozePresetSettings;
  readonly now: Date;
  readonly timestampFormat?: SnoozeTimestampFormat;
}): SnoozeMenuItem[] {
  const formatTime = snoozeTimeFormatter(input.timestampFormat);
  const presets = T3State.ThreadSettledState.resolveSnoozePresets(input.now, {
    presets: input.clientSettings.snoozePresets,
    ...(formatTime === undefined ? {} : { formatTime }),
  });
  const rows: SnoozeMenuItem[] = presets.map((preset) => ({
    kind: "preset",
    id: preset.id,
    label: preset.label,
    detail: preset.whenLabel,
  }));
  rows.push({ kind: "custom", id: "custom", label: "Custom…", detail: "" });
  return rows;
}

/** Parses free-form custom snooze text (`2026-01-03 17:30`, `45 minutes`, `2h`) into the shared input shape. */
export function parseCustomSnoozeText(value: string): T3State.ThreadSettledState.CustomSnoozeInput {
  const trimmed = value.trim();
  const dateTime = /^(\d{4}-\d{2}-\d{2})(?:[T\s]+(\d{1,2}:\d{2}))?$/.exec(trimmed);
  if (dateTime) {
    return {
      mode: "date",
      date: dateTime[1] ?? "",
      time: (dateTime[2] ?? "09:00").padStart(5, "0"),
    };
  }
  const duration = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hours?|d|days?)$/i.exec(trimmed);
  if (duration) {
    const unitText = duration[2]?.toLowerCase() ?? "minutes";
    const unit = unitText.startsWith("h") ? "hours" : unitText.startsWith("d") ? "days" : "minutes";
    return { mode: "duration", amount: duration[1] ?? "0", unit };
  }
  return { mode: "date", date: trimmed, time: "" };
}

export interface SnoozeMenuApi {
  open(thread: SnoozeMenuThreadContext, anchor: Rect | null, frame?: Frame): void;
  close(frame?: Frame): void;
  isOpen(): boolean;
  anchor(): Rect | null;
  thread(): SnoozeMenuThreadContext | undefined;
  items(): readonly SnoozeMenuItem[];
  current(): string;
  move(key: Key): boolean;
  execute(id: string, frame?: Frame): boolean;
  isEditingCustom(): boolean;
  customMode(): SnoozeCustomMode;
  setCustomMode(mode: SnoozeCustomMode): void;
  customField(field: SnoozeCustomField): string;
  setCustomField(field: SnoozeCustomField, value: string): void;
  customUnit(): SnoozeCustomUnit;
  setCustomUnit(unit: SnoozeCustomUnit): void;
  customError(): string | null;
  submitCustom(frame?: Frame): boolean;
}

interface SnoozeMenuState {
  thread: SnoozeMenuThreadContext | null;
  anchor: Rect | null;
  highlighted: string;
  editingCustom: boolean;
  mode: SnoozeCustomMode;
  date: string;
  time: string;
  amount: string;
  unit: SnoozeCustomUnit;
  customError: string | null;
  /** The dialog put its first field in focus once; Tab wrapping around through the content must not pull focus back. */
  customFocusPlaced: boolean;
}

export interface SnoozeMenuProps extends RootProps {
  readonly clientSettings: SnoozePresetSettings;
  readonly timestampFormat?: SnoozeTimestampFormat;
  readonly styles: T3Styles;
  readonly now?: () => Date;
  readonly returnFocusId?: string;
  readonly onSnooze: (threadId: string, snoozedUntil: string) => void;
  readonly onDismissWoke?: (threadId: string) => void;
  /** `Edit snooze options`: the host opens Settings → Threads (`actions.openSettingsCategory("threads")`). */
  readonly onEditSnoozeOptions?: () => void;
}

export const SnoozeMenu = definePrimitive({
  name: "t3-snooze-menu",
  state: (_context: PrimitiveContext<SnoozeMenuProps>): SnoozeMenuState => ({
    thread: null,
    anchor: null,
    highlighted: "",
    editingCustom: false,
    mode: "date",
    date: "",
    time: "",
    amount: "2",
    unit: "hours",
    customError: null,
    customFocusPlaced: false,
  }),
  api: (context, state): SnoozeMenuApi => {
    const now = () => context.props().now?.() ?? new Date();
    const items = () => {
      const { clientSettings, timestampFormat, onDismissWoke } = context.props();
      const presets = buildSnoozeMenuItems({
        clientSettings,
        now: now(),
        ...(timestampFormat === undefined ? {} : { timestampFormat }),
      });
      return state.thread?.woke === true && onDismissWoke !== undefined
        ? [{ kind: "dismiss-woke", id: "dismiss-woke", label: "Dismiss Woke notification", detail: "" } satisfies SnoozeMenuItem, ...presets]
        : presets;
    };
    const current = () => {
      const all = items();
      return all.some((item) => item.id === state.highlighted) ? state.highlighted : (all[0]?.id ?? "");
    };
    const finish = (frame?: Frame) => {
      state.thread = null;
      state.anchor = null;
      state.highlighted = "";
      state.editingCustom = false;
      state.customError = null;
      const returnFocusId = context.props().returnFocusId;
      if (frame && returnFocusId !== undefined) frame.focused = returnFocusId;
      context.redraw();
    };
    const customInput = (): T3State.ThreadSettledState.CustomSnoozeInput =>
      state.mode === "date"
        ? { mode: "date", date: state.date.trim(), time: state.time.trim() }
        : { mode: "duration", amount: state.amount.trim(), unit: state.unit };
    return {
      open(thread, anchor, frame) {
        if (thread.canSnooze === false) return;
        state.thread = thread;
        state.anchor = anchor === null ? null : { ...anchor };
        state.highlighted = items()[0]?.id ?? "";
        state.editingCustom = false;
        state.mode = "date";
        const initial = new Date(now().getTime() + 3_600_000);
        state.date = T3State.ThreadSettledState.localSnoozeDate(initial);
        state.time = T3State.ThreadSettledState.localSnoozeTime(initial);
        state.amount = "2";
        state.unit = "hours";
        state.customError = null;
        if (frame) frame.focused = `${context.id}/content`;
        context.redraw();
      },
      close: finish,
      isOpen: () => state.thread !== null,
      anchor: () => (state.anchor === null ? null : { ...state.anchor }),
      thread: () => state.thread ?? undefined,
      items,
      current,
      move(key) {
        const all = items();
        if (all.length === 0 || key.ctrl || key.alt) return false;
        const at = Math.max(0, all.findIndex((item) => item.id === current()));
        let index = -1;
        if (key.name === "up") index = at <= 0 ? all.length - 1 : at - 1;
        else if (key.name === "down") index = at >= all.length - 1 ? 0 : at + 1;
        else if (key.name === "home") index = 0;
        else if (key.name === "end") index = all.length - 1;
        else return false;
        state.highlighted = all[index]?.id ?? "";
        context.redraw();
        return true;
      },
      execute(id, frame) {
        const thread = state.thread;
        if (thread === null) return false;
        if (id === "dismiss-woke") {
          context.props().onDismissWoke?.(thread.id);
          finish(frame);
          return true;
        }
        if (id === "custom") {
          state.editingCustom = true;
          state.customFocusPlaced = false;
          state.customError = null;
          context.redraw();
          return true;
        }
        const formatTime = snoozeTimeFormatter(context.props().timestampFormat);
        const presetOptions = {
          presets: context.props().clientSettings.snoozePresets,
          ...(formatTime === undefined ? {} : { formatTime }),
        };
        const shown = T3State.ThreadSettledState.resolveSnoozePresets(now(), presetOptions);
        const preset = T3State.ThreadSettledState.pickSnoozePreset({
          shown,
          id,
          now: now(),
          ...presetOptions,
        });
        if (preset === undefined) return false;
        context.props().onSnooze(thread.id, preset.snoozedUntil);
        finish(frame);
        return true;
      },
      isEditingCustom: () => state.editingCustom,
      customMode: () => state.mode,
      setCustomMode(mode) {
        state.mode = mode;
        state.customError = null;
        context.redraw();
      },
      customField: (field) => (field === "date" ? state.date : field === "time" ? state.time : state.amount),
      setCustomField(field, value) {
        if (field === "date") state.date = value;
        else if (field === "time") state.time = value;
        else state.amount = value;
        state.customError = null;
        context.redraw();
      },
      customUnit: () => state.unit,
      setCustomUnit(unit) {
        state.unit = unit;
        state.customError = null;
        context.redraw();
      },
      customError: () => state.customError,
      submitCustom(frame) {
        const thread = state.thread;
        if (thread === null) return false;
        const resolved = T3State.ThreadSettledState.resolveCustomSnooze(customInput(), now());
        if (resolved === null) {
          state.customError =
            state.mode === "date"
              ? "Choose a valid date and time in the future."
              : "Enter a positive duration.";
          context.redraw();
          return true;
        }
        context.props().onSnooze(thread.id, resolved);
        finish(frame);
        return true;
      },
    };
  },
  slots: (slot, Root) => {
    const Item = slot("item", {
      press: (item) => {
        item.api.execute(item.value, item.frame);
      },
      draw: (item) => {
        const menuItem = item.api.items().find((candidate) => candidate.id === item.value);
        if (!menuItem) return;
        const highlighted = item.api.current() === item.value;
        const styles = item.props.styles;
        if (highlighted) paint(item.frame, item.rect, styles.popoverSelected);
        text(
          item.frame,
          item.rect.x + 1,
          item.rect.y,
          truncate(menuItem.label, Math.max(0, Math.floor(item.rect.columns / 2))),
          highlighted ? styles.popoverSelected : styles.surfaces.popover.text,
          item.rect,
        );
        if (menuItem.detail.length === 0) return;
        const detailX = item.rect.x + Math.max(12, Math.floor(item.rect.columns / 2));
        text(
          item.frame,
          detailX,
          item.rect.y,
          truncate(menuItem.detail, Math.max(0, item.rect.x + item.rect.columns - detailX - 1)),
          highlighted ? styles.popoverSelected : styles.surfaces.popover.muted,
          item.rect,
        );
      },
    });
    const Content = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, content) => {
        if (key.name === "escape" && key.alone) {
          content.api.close(content.frame);
          return true;
        }
        if (content.api.isEditingCustom()) {
          if (key.name === "enter" && key.alone) return content.api.submitCustom(content.frame);
          return false;
        }
        if (content.api.move(key)) return true;
        if (key.name === "enter" && key.alone) return content.api.execute(content.api.current(), content.frame);
        return false;
      },
      draw: (content) => {
        const thread = content.api.thread();
        if (!thread) return;
        const styles = content.props.styles;
        paint(content.frame, content.rect, styles.popoverSurface);
        const editing = content.api.isEditingCustom();
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
          title: editing ? "Custom snooze" : "Snooze",
          titleStyle: styles.surfaces.popover.bold,
        });
        if (body.rows <= 0) return;
        if (editing) drawCustomSnooze(content, body);
        else drawSnoozePresets(content, body);
        renderOverlayCloseButton(
          content.frame,
          { x: content.rect.x + Math.max(0, content.rect.columns - 4), y: content.rect.y, columns: Math.min(3, content.rect.columns), rows: 1 },
          "t3-snooze-menu-close",
          () => content.api.close(content.frame),
          { textStyle: styles.surfaces.popover.muted, label: "Close snooze menu" },
        );
      },
    });

    type ContentPart = Parameters<typeof Content>[0];

    function drawSnoozePresets(content: ContentPart, body: Rect): void {
      const styles = content.props.styles;
      const rows = content.api.items();
      let y = body.y;
      for (const menuItem of rows) {
        if (y >= body.y + body.rows) break;
        if ((menuItem.kind === "custom" && rows.length > 1) || rows[rows.indexOf(menuItem) - 1]?.kind === "dismiss-woke") {
          text(content.frame, body.x, y, "─".repeat(body.columns), styles.surfaces.popover.rule, body);
          y += 1;
          if (y >= body.y + body.rows) break;
        }
        Item(content, { x: body.x, y, columns: body.columns, rows: 1 }, null, {
          value: menuItem.id,
          label: menuItem.label,
        });
        y += 1;
      }
    }

    function drawCustomSnooze(content: ContentPart, body: Rect): void {
      const styles = content.props.styles;
      const frame = content.frame;
      const api = content.api;
      const coreId = content.core.id;
      const popover = styles.surfaces.popover;
      let y = body.y;
      const bottom = body.y + body.rows;
      const innerX = body.x + 1;
      const innerColumns = Math.max(1, body.columns - 2);

      for (const line of wrap(CUSTOM_DESCRIPTION, innerColumns)) {
        if (y >= bottom) return;
        text(frame, innerX, y, truncate(line, innerColumns), popover.muted, body);
        y += 1;
      }
      y += 1;

      const modeButton = (id: string, label: string, mode: SnoozeCustomMode, x: number): number => {
        const shown = `[${label}]`;
        const active = api.customMode() === mode;
        const rect = { x, y, columns: widthOf(shown), rows: 1 };
        renderSnoozePressButton(
          frame,
          rect,
          `${coreId}-mode-${id}`,
          shown,
          () => api.setCustomMode(mode),
          active ? styles.surfaces.popoverSelected.bold : popover.muted,
        );
        return x + rect.columns + 1;
      };
      if (y < bottom) {
        modeButton("duration", "Duration", "duration", modeButton("date", "Date and time", "date", innerX));
        y += 2;
      }

      const field = (id: SnoozeCustomField, label: string, rowY: number, labelWidth: number, columns: number, placeholder: string) => {
        if (rowY >= bottom) return;
        text(frame, innerX, rowY, label, popover.text, body);
        const fieldX = innerX + labelWidth + 1;
        Input.Root(
          frame,
          {
            id: `${coreId}-${id}`,
            label,
            value: api.customField(id),
            placeholder,
            onValueChange: (value) => api.setCustomField(id, value),
            onSubmit: () => api.submitCustom(frame),
          },
          (input) =>
            Input.Field(input, {
              x: fieldX,
              y: rowY,
              columns: Math.max(1, Math.min(columns, body.x + body.columns - 1 - fieldX)),
              rows: 1,
            }),
        );
      };
      if (api.customMode() === "date") {
        field("date", "Date", y, 8, 12, "YYYY-MM-DD");
        y += 1;
        field("time", "Time", y, 8, 6, "HH:mm");
        y += 1;
      } else {
        field("amount", "Snooze for", y, 10, 8, "2");
        y += 1;
        if (y < bottom) {
          text(frame, innerX, y, "Unit", popover.text, body);
          let x = innerX + 11;
          for (const unit of SNOOZE_UNITS) {
            const shown = `[${unit.label}]`;
            renderSnoozePressButton(
              frame,
              { x, y, columns: widthOf(shown), rows: 1 },
              `${coreId}-unit-${unit.id}`,
              shown,
              () => api.setCustomUnit(unit.id),
              api.customUnit() === unit.id ? styles.surfaces.popoverSelected.bold : popover.muted,
            );
            x += widthOf(shown) + 1;
          }
          y += 1;
        }
      }
      const error = api.customError();
      if (error !== null && y < bottom) {
        text(frame, innerX, y, truncate(error, innerColumns), popover.danger, body);
      }

      const footerY = bottom - 1;
      if (footerY < body.y) return;
      const edit = "[Edit snooze options]";
      const cancel = "[Cancel]";
      const confirm = "[Snooze]";
      const confirmX = body.x + body.columns - 1 - widthOf(confirm);
      const cancelX = confirmX - 1 - widthOf(cancel);
      const editX = innerX;
      const compact = cancelX - 1 < editX + widthOf(edit);
      const buttons: ReadonlyArray<readonly [string, string, number, () => void, number]> = [
        ["confirm", confirm, confirmX, () => api.submitCustom(frame), popover.accent],
        ["cancel", cancel, cancelX, () => api.close(frame), popover.muted],
        ...(compact
          ? []
          : [["edit", edit, editX, () => {
              content.props.onEditSnoozeOptions?.();
              api.close(frame);
            }, popover.muted] as const]),
      ];
      for (const [id, label, x, press, style] of buttons) {
        renderSnoozePressButton(
          frame,
          { x, y: footerY, columns: widthOf(label), rows: 1 },
          `${coreId}-${id}`,
          label,
          press,
          style,
        );
      }
      if (!content.state.customFocusPlaced && frame.focused === `${coreId}/content`) {
        content.state.customFocusPlaced = true;
        frame.focused = `${coreId}-${api.customMode() === "date" ? "date" : "amount"}/field`;
      }
    }
    return { Root, Content, Item };
  },
});

export function snoozeMenuRect(boundary: Rect, anchor: Rect | null, itemCount: number, editingCustom = false): Rect {
  const columns = Math.max(34, Math.min(editingCustom ? 60 : 58, boundary.columns - 4));
  const rows = editingCustom
    ? Math.min(12, Math.max(10, boundary.rows - 2))
    : Math.min(Math.max(5, itemCount + 3), Math.max(5, boundary.rows - 2));
  const centerX = boundary.x + Math.max(0, Math.floor((boundary.columns - columns) / 2));
  const bottom = boundary.y + boundary.rows;
  let y = anchor === null || editingCustom
    ? boundary.y + Math.max(0, Math.floor((boundary.rows - rows) / 3))
    : anchor.y + 1;
  if (y + rows > bottom) y = Math.max(boundary.y, (anchor?.y ?? bottom) - rows);
  return { x: centerX, y, columns, rows };
}

export function renderSnoozeMenu(
  frame: Frame,
  boundary: Rect,
  props: Omit<SnoozeMenuProps, "id"> & { readonly id?: string },
  menu: (api: SnoozeMenuApi) => void = () => {},
): void {
  SnoozeMenu.Root(frame, { id: props.id ?? "t3-snooze-menu", ...props }, (root) => {
    menu(root.api);
    if (!root.api.isOpen()) return;
    // Dismiss adds a rule under it.
    const items = root.api.items();
    const rows = items.length + (items[0]?.kind === "dismiss-woke" ? 1 : 0);
    const rect = snoozeMenuRect(boundary, root.api.anchor(), rows, root.api.isEditingCustom());
    renderOverlayBackdrop(frame, "t3-snooze-menu-backdrop", () => root.api.close(frame), {
      label: "Dismiss snooze menu",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        root.api.close(frame);
        return true;
      },
    });
    SnoozeMenu.Content(root, rect);
  });
}
