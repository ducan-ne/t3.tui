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
  | { readonly kind: "unsnooze"; readonly id: "unsnooze"; readonly label: "Unsnooze"; readonly detail: string };

interface SnoozePressButtonProps extends RootProps {
  readonly text: string;
  readonly style?: number;
  readonly onPress: () => void;
}

const SnoozePressButton = definePrimitive({
  name: "t3-snooze-press-button",
  state: (_context: PrimitiveContext<SnoozePressButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      press: (part) => part.props.onPress(),
      draw: (part) => {
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.style ?? part.frame.theme.primary, part.rect);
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
    { id, text: label, onPress, ...(style === undefined ? {} : { style }) },
    (root) => SnoozePressButton.Button(root, rect, null, { value: "press", label }),
  );
}

export function buildSnoozeMenuItems(input: {
  readonly clientSettings: SnoozePresetSettings;
  readonly now: Date;
  readonly thread?: SnoozeMenuThreadContext;
}): SnoozeMenuItem[] {
  const presets = T3State.ThreadSettledState.resolveSnoozePresets(input.now, {
    presets: input.clientSettings.snoozePresets,
  });
  const rows: SnoozeMenuItem[] = presets.map((preset) => ({
    kind: "preset",
    id: preset.id,
    label: preset.label,
    detail: preset.whenLabel,
  }));
  rows.push({ kind: "custom", id: "custom", label: "Custom…", detail: "Pick a date and time" });
  if (input.thread?.snoozedUntil != null) {
    rows.push({ kind: "unsnooze", id: "unsnooze", label: "Unsnooze", detail: "Return this thread now" });
  }
  return rows;
}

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
  customValue(): string;
  customError(): string | null;
  setCustomValue(value: string): void;
  submitCustom(frame?: Frame): boolean;
}

interface SnoozeMenuState {
  thread: SnoozeMenuThreadContext | null;
  anchor: Rect | null;
  highlighted: string;
  editingCustom: boolean;
  customValue: string;
  customError: string | null;
}

export interface SnoozeMenuProps extends RootProps {
  readonly clientSettings: SnoozePresetSettings;
  readonly styles: T3Styles;
  readonly now?: () => Date;
  readonly returnFocusId?: string;
  readonly onSnooze: (threadId: string, snoozedUntil: string) => void;
  readonly onUnsnooze?: (threadId: string) => void;
}

export const SnoozeMenu = definePrimitive({
  name: "t3-snooze-menu",
  state: (_context: PrimitiveContext<SnoozeMenuProps>): SnoozeMenuState => ({
    thread: null,
    anchor: null,
    highlighted: "",
    editingCustom: false,
    customValue: "",
    customError: null,
  }),
  api: (context, state): SnoozeMenuApi => {
    const now = () => context.props().now?.() ?? new Date();
    const items = () =>
      buildSnoozeMenuItems({
        clientSettings: context.props().clientSettings,
        now: now(),
        ...(state.thread === null ? {} : { thread: state.thread }),
      });
    const current = () => {
      const all = items();
      return all.some((item) => item.id === state.highlighted) ? state.highlighted : (all[0]?.id ?? "");
    };
    const finish = (frame?: Frame) => {
      state.thread = null;
      state.anchor = null;
      state.highlighted = "";
      state.editingCustom = false;
      state.customValue = "";
      state.customError = null;
      const returnFocusId = context.props().returnFocusId;
      if (frame && returnFocusId !== undefined) frame.focused = returnFocusId;
      context.redraw();
    };
    return {
      open(thread, anchor, frame) {
        if (thread.canSnooze === false && thread.snoozedUntil == null) return;
        state.thread = thread;
        state.anchor = anchor === null ? null : { ...anchor };
        state.highlighted = buildSnoozeMenuItems({
          clientSettings: context.props().clientSettings,
          now: now(),
          thread,
        })[0]?.id ?? "";
        state.editingCustom = false;
        state.customValue = "";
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
        if (id === "custom") {
          state.editingCustom = true;
          state.customError = null;
          context.redraw();
          return true;
        }
        if (id === "unsnooze") {
          context.props().onUnsnooze?.(thread.id);
          finish(frame);
          return true;
        }
        const shown = T3State.ThreadSettledState.resolveSnoozePresets(now(), {
          presets: context.props().clientSettings.snoozePresets,
        });
        const preset = T3State.ThreadSettledState.pickSnoozePreset({
          shown,
          id,
          now: new Date(),
          presets: context.props().clientSettings.snoozePresets,
        });
        if (preset === undefined) return false;
        context.props().onSnooze(thread.id, preset.snoozedUntil);
        finish(frame);
        return true;
      },
      isEditingCustom: () => state.editingCustom,
      customValue: () => state.customValue,
      customError: () => state.customError,
      setCustomValue(value) {
        state.customValue = value;
        state.customError = null;
        context.redraw();
      },
      submitCustom(frame) {
        const thread = state.thread;
        if (thread === null) return false;
        const input = parseCustomSnoozeText(state.customValue);
        const resolved = T3State.ThreadSettledState.resolveCustomSnooze(input, now());
        if (resolved === null) {
          state.customError = "Choose a valid date/time in the future, or a positive duration.";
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
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
          title: truncate(`Snooze ${thread.title}`, Math.max(0, content.rect.columns - 6)),
          titleStyle: styles.surfaces.popover.bold,
        });
        if (body.rows <= 0) return;
        const rows = content.api.items();
        let y = body.y;
        rows.slice(0, Math.max(0, body.rows - 3)).forEach((menuItem) => {
          Item(content, { x: body.x, y, columns: body.columns, rows: 1 }, null, {
            value: menuItem.id,
            label: menuItem.label,
          });
          y += 1;
        });
        if (y < body.y + body.rows) {
          text(content.frame, body.x, y, "─".repeat(body.columns), styles.surfaces.popover.rule, body);
          y += 1;
        }
        if (y < body.y + body.rows) {
          if (content.api.isEditingCustom()) {
            text(content.frame, body.x, y, "❯", styles.surfaces.popover.accent, body);
            Input.Root(
              content.frame,
              {
                id: `${content.core.id}-custom`,
                label: "Custom snooze",
                value: content.api.customValue(),
                placeholder: "YYYY-MM-DD HH:mm or 2 hours",
                onValueChange: (value) => content.api.setCustomValue(value),
                onSubmit: () => content.api.submitCustom(content.frame),
              },
              (input) =>
                Input.Field(input, {
                  x: body.x + 2,
                  y,
                  columns: Math.max(1, body.columns - 11),
                  rows: 1,
                }),
            );
            renderSnoozePressButton(
              content.frame,
              { x: body.x + Math.max(2, body.columns - 8), y, columns: 8, rows: 1 },
              `${content.core.id}-custom-apply`,
              "[Apply]",
              () => content.api.submitCustom(content.frame),
              styles.surfaces.popover.accent,
            );
            if (content.frame.focused === `${content.core.id}/content`) {
              content.frame.focused = `${content.core.id}-custom/field`;
            }
            y += 1;
            if (content.api.customError() && y < body.y + body.rows) {
              text(content.frame, body.x, y, truncate(content.api.customError() ?? "", body.columns), styles.surfaces.popover.danger, body);
            }
          } else {
            text(
              content.frame,
              body.x,
              y,
              truncate("Enter chooses · Custom accepts YYYY-MM-DD HH:mm", body.columns),
              styles.surfaces.popover.muted,
              body,
            );
          }
        }
        renderOverlayCloseButton(
          content.frame,
          { x: content.rect.x + Math.max(0, content.rect.columns - 4), y: content.rect.y, columns: Math.min(3, content.rect.columns), rows: 1 },
          "t3-snooze-menu-close",
          () => content.api.close(content.frame),
          { style: styles.surfaces.popover.muted, label: "Close snooze menu" },
        );
      },
    });
    return { Root, Content, Item };
  },
});

export function snoozeMenuRect(boundary: Rect, anchor: Rect | null, itemCount: number): Rect {
  const columns = Math.max(34, Math.min(58, boundary.columns - 4));
  const rows = Math.min(Math.max(8, itemCount + 5), Math.max(8, boundary.rows - 2));
  const centerX = boundary.x + Math.max(0, Math.floor((boundary.columns - columns) / 2));
  const bottom = boundary.y + boundary.rows;
  let y = anchor === null ? boundary.y + Math.max(0, Math.floor((boundary.rows - rows) / 3)) : anchor.y + 1;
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
    const rect = snoozeMenuRect(boundary, root.api.anchor(), root.api.items().length);
    renderOverlayBackdrop(frame, "t3-snooze-menu-backdrop", () => root.api.close(frame), { label: "Dismiss snooze menu" });
    SnoozeMenu.Content(root, rect);
  });
}
