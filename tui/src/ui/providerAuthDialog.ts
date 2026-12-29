/**
 * The provider sign-in dialog: the frame around the sign-in body (providerAuthBody.ts: web's
 * ProviderAuthenticationSection and CodexSetupSection's managed ChatGPT card). It shows the live state in
 * `state.providerAuth` and runs `actions.providerAuth`; clicks become keys: ↑/↓ move between controls, ←/→
 * move along a row or change the method, Enter presses, Esc closes. The terminal sign-in takes every key
 * until Ctrl+].
 */
import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  paint,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";

import { encodeKeyToVt } from "../terminal/index.ts";
import { isWebUrl, signInPlace } from "../state/providerAuthFlow.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import {
  drawAuthTerminal,
  freshAuthBodyState,
  providerAuthPlan,
  syncAuthDrafts,
  type AuthBodyContext,
  type AuthBodyState,
  type BodyItem,
  type BodyTone,
} from "./providerAuthBody.ts";
import type { T3Styles } from "./theme.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState } from "./types.ts";

interface Control {
  readonly id: string;
  readonly kind: "button" | "select" | "field" | "terminal";
  readonly row: number;
  readonly col: number;
  readonly disabled: boolean;
  readonly press: () => void;
  readonly cycle?: (delta: 1 | -1) => void;
}

interface DialogView extends AuthBodyState {
  modal: unknown;
  focus: string;
  /** The control that opened the current mode; focus goes back to it when the mode ends. */
  returnFocus: string;
  controls: readonly Control[];
  inputs: Map<string, { readonly edit: (key: Key) => boolean }>;
}

const views = new WeakMap<Frame, DialogView>();

function viewFor(frame: Frame, state: TuiAppState): DialogView {
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    view?.terminal?.emulator.dispose();
    view = { ...freshAuthBodyState(), modal: state.modal, focus: "", returnFocus: "", controls: [], inputs: new Map() };
    // The page's Reconnect account and Change account open the account picker over the card.
    if (state.modal.kind === "provider-auth" && state.modal.accountPicker === true) view.mode = "account-picker";
    views.set(frame, view);
  }
  return view;
}

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

export const Hit = definePrimitive({
  name: "t3-provider-auth-hit",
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

export const Keys = definePrimitive({
  name: "t3-provider-auth-keys",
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

export function providerAuthDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(78, boundary.columns - 4)), Math.max(12, Math.min(28, boundary.rows - 2)));
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function renderProviderAuthDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  if (state.modal.kind !== "provider-auth") return;
  const modal = state.modal;
  const dialog = viewFor(frame, state);
  const close = () => actions.setModal(modal.returnTo === undefined ? { kind: "none" } : { kind: modal.returnTo });
  const palette = styles.surfaces.modal;
  const tones: Record<BodyTone, number> = {
    text: palette.text,
    muted: palette.muted,
    danger: palette.danger,
    warning: palette.warning,
    success: palette.success,
  };
  const view = state.providerAuth ?? null;
  const authActions = actions.providerAuth;
  const rect = providerAuthDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);

  const environmentLabel =
    (state.environments ?? []).find((environment) => environment.environmentId === modal.environmentId)?.label ??
    modal.environmentId;
  const open = (url: string) => {
    if (isWebUrl(url)) options.onOpenExternalUrl?.(url);
  };

  let plan: { readonly title: string; readonly items: BodyItem[] };
  if (view === null || authActions === undefined) {
    plan = { title: "Sign in", items: [{ kind: "text", text: "Connect to a T3 server to sign in to a provider.", tone: "muted" }] };
  } else {
    syncAuthDrafts(dialog, view);
    const context: AuthBodyContext = { view, body: dialog, actions: authActions, environmentLabel, signInPlace: signInPlace(state.environments, modal.environmentId), open, redraw: () => frame.redraw() };
    plan = providerAuthPlan(context);
  }

  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: palette.border,
    title: plan.title,
    titleStyle: palette.bold,
  });
  if (body.rows < 6 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-provider-auth-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) close();
    },
    {
      label: "Dismiss sign-in dialog",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        close();
        return true;
      },
    },
  );

  // Controls in reading order, with their row and column for arrow navigation.
  const controls: Control[] = [];
  let rowCounter = 0;
  const innerColumns = body.columns - 2;
  const right = body.x + body.columns - 1;
  const footerY = body.y + body.rows - 1;
  const limitY = footerY - 1;
  let y = body.y;
  const hits: Array<{ id: string; area: Rect; label: string; onPress: () => void }> = [];
  const draws: Array<() => void> = [];

  // Fixed-height items first, so the terminal gets what is left.
  const wrapped = (value: string) => wrap(value, innerColumns);
  let fixedRows = 0;
  for (const item of plan.items) {
    if (item.kind === "text") fixedRows += wrapped(item.text).length;
    else if (item.kind === "gap" || item.kind === "buttons" || item.kind === "select") fixedRows += 1;
    else if (item.kind === "field") fixedRows += wrapped(item.label).length + 1;
  }
  const terminalRows = Math.max(3, Math.min(12, limitY - body.y + 1 - fixedRows));

  for (const item of plan.items) {
    if (y > limitY) break;
    if (item.kind === "gap") {
      y += 1;
      continue;
    }
    if (item.kind === "text") {
      for (const line of wrapped(item.text)) {
        if (y > limitY) break;
        const lineY = y;
        draws.push(() => text(frame, body.x + 1, lineY, truncate(line, innerColumns), tones[item.tone], body));
        y += 1;
      }
      continue;
    }
    if (item.kind === "buttons") {
      const row = rowCounter++;
      let x = body.x + 1;
      const rowY = y;
      if (item.prefix !== undefined) {
        const prefix = item.prefix;
        const prefixX = x;
        draws.push(() => text(frame, prefixX, rowY, prefix, palette.text, body));
        x += widthOf(prefix);
      }
      item.buttons.forEach((button, col) => {
        const label = `[${button.label}]`;
        const width = Math.min(widthOf(label), Math.max(1, right - x + 1));
        const area: Rect = { x, y: rowY, columns: width, rows: 1 };
        const press = () => {
          if (button.disabled === true) return;
          const before = dialog.mode;
          dialog.focus = button.id;
          button.run();
          if (dialog.mode !== before) {
            if (before === "main") dialog.returnFocus = button.id;
            else dialog.focus = dialog.returnFocus;
          }
          frame.redraw();
        };
        controls.push({ id: button.id, kind: "button", row, col, disabled: button.disabled === true, press });
        const buttonX = x;
        draws.push(() => {
          const focused = dialog.focus === button.id;
          const tone =
            button.disabled === true
              ? palette.subtle
              : focused
                ? styles.popoverSelected
                : button.tone === "danger"
                  ? palette.danger
                  : button.tone === "muted"
                    ? palette.muted
                    : palette.accent;
          text(frame, buttonX, rowY, truncate(label, width), tone, body);
        });
        hits.push({ id: `t3-provider-auth-${button.id}`, area, label: button.label, onPress: press });
        x += widthOf(label) + 1;
      });
      y += 1;
      continue;
    }
    if (item.kind === "select") {
      const row = rowCounter++;
      const label = `${item.label}: ‹ ${item.value} ›`;
      const rowY = y;
      const area: Rect = { x: body.x + 1, y: rowY, columns: Math.min(widthOf(label), innerColumns), rows: 1 };
      const press = () => {
        if (item.disabled) return;
        dialog.focus = item.id;
        item.cycle(1);
        frame.redraw();
      };
      controls.push({ id: item.id, kind: "select", row, col: 0, disabled: item.disabled, press, cycle: item.cycle });
      draws.push(() =>
        text(
          frame,
          body.x + 1,
          rowY,
          truncate(label, innerColumns),
          item.disabled ? palette.subtle : dialog.focus === item.id ? styles.popoverSelected : palette.accent,
          body,
        ),
      );
      hits.push({ id: `t3-provider-auth-${item.id}`, area, label: item.label, onPress: press });
      y += 1;
      continue;
    }
    if (item.kind === "field") {
      for (const line of wrapped(item.label)) {
        if (y > limitY) break;
        const lineY = y;
        draws.push(() => text(frame, body.x + 1, lineY, truncate(line, innerColumns), palette.text, body));
        y += 1;
      }
      if (y > limitY) break;
      const row = rowCounter++;
      const rowY = y;
      const inputRect: Rect = { x: body.x + 3, y: rowY, columns: Math.max(1, body.columns - 4), rows: 1 };
      const press = () => {
        dialog.focus = item.id;
        frame.redraw();
      };
      controls.push({ id: item.id, kind: "field", row, col: 0, disabled: item.disabled, press, cycle: undefined });
      draws.push(() => {
        const focused = dialog.focus === item.id;
        text(frame, body.x + 1, rowY, "❯", focused ? palette.accent : palette.muted, body);
        const value = dialog.values[item.id] ?? "";
        Input.Root(
          frame,
          {
            id: `t3-provider-auth-input-${item.id}`,
            label: item.label,
            placeholder: item.placeholder,
            value,
            onValueChange: (next) => {
              dialog.values = { ...dialog.values, [item.id]: next };
              frame.redraw();
            },
            onSubmit: () => undefined,
          },
          (input) => {
            dialog.inputs.set(item.id, { edit: (key) => input.api.edit(key) });
            if (item.secret) {
              const shown = "•".repeat(Math.min(widthOf(value), inputRect.columns - 1));
              text(frame, inputRect.x, rowY, shown.length === 0 ? truncate(item.placeholder, inputRect.columns) : shown, shown.length === 0 ? palette.subtle : palette.text, inputRect);
              if (focused) frame.cursor = { x: inputRect.x + shown.length, y: rowY };
            } else {
              Input.Field(input, inputRect);
              if (focused) frame.cursor = { x: inputRect.x + Math.min(widthOf(value), inputRect.columns - 1), y: rowY };
            }
          },
        );
      });
      hits.push({ id: `t3-provider-auth-${item.id}`, area: inputRect, label: item.label, onPress: press });
      y += 1;
      continue;
    }
    if (item.kind === "terminal") {
      const row = rowCounter++;
      const terminalTop = y;
      const rows = Math.min(terminalRows, limitY - y + 1);
      if (rows <= 0) break;
      const terminalRect: Rect = { x: body.x + 1, y: terminalTop, columns: innerColumns, rows };
      const press = () => {
        dialog.focus = item.id;
        frame.redraw();
      };
      controls.push({ id: item.id, kind: "terminal", row, col: 0, disabled: item.disabled, press });
      draws.push(() => {
        if (view !== null && authActions !== undefined) drawAuthTerminal(frame, dialog, view, authActions, terminalRect, dialog.focus === item.id, styles);
      });
      hits.push({ id: "t3-provider-auth-terminal", area: terminalRect, label: "Sign-in terminal", onPress: press });
      y += rows;
    }
  }

  dialog.controls = controls;
  if (!controls.some((control) => control.id === dialog.focus && !control.disabled)) {
    // A credentials form takes its fields first; anything else starts on its first control.
    dialog.focus =
      controls.find((control) => control.kind === "field" && control.id.startsWith("credential:") && !control.disabled)?.id ??
      controls.find((control) => !control.disabled)?.id ??
      "";
  }

  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    const focused = controls.find((control) => control.id === dialog.focus);
    if (focused?.kind === "terminal") {
      if (key.ctrl && key.name === "char" && key.text === "]") {
        move("down");
        return true;
      }
      const data = encodeKeyToVt(key);
      if (data !== null && authActions !== undefined && !focused.disabled) {
        authActions.sendTerminal({ type: "terminal", data });
        return true;
      }
      return data !== null;
    }
    if (key.name === "escape" && key.alone) {
      if (dialog.mode !== "main") {
        dialog.mode = "main";
        dialog.focus = dialog.returnFocus;
      } else close();
      frame.redraw();
      return true;
    }
    if (key.ctrl || key.alt) return false;
    if (key.name === "up" || key.name === "down") {
      move(key.name);
      frame.redraw();
      return true;
    }
    if (key.name === "left" || key.name === "right") {
      if (focused?.kind === "select" && focused.cycle !== undefined) {
        focused.cycle(key.name === "right" ? 1 : -1);
        frame.redraw();
        return true;
      }
      if (focused?.kind === "button") {
        move(key.name);
        frame.redraw();
        return true;
      }
    }
    if (key.name === "enter" && key.alone) {
      if (focused === undefined || focused.disabled) return false;
      if (focused.kind === "field") {
        const submit = plan.items.find((item) => item.kind === "field" && item.id === focused.id);
        if (submit?.kind === "field" && !submit.disabled) submit.submit();
      } else {
        focused.press();
      }
      frame.redraw();
      return true;
    }
    if (focused?.kind === "field" && !focused.disabled) {
      const handled = dialog.inputs.get(focused.id)?.edit(key) ?? false;
      if (handled) frame.redraw();
      return handled;
    }
    return false;
  };

  const move = (direction: "up" | "down" | "left" | "right") => {
    const enabled = controls.filter((control) => !control.disabled);
    const at = enabled.find((control) => control.id === dialog.focus);
    if (at === undefined) return;
    if (direction === "left" || direction === "right") {
      const sameRow = enabled.filter((control) => control.row === at.row).sort((a, b) => a.col - b.col);
      const index = sameRow.indexOf(at) + (direction === "right" ? 1 : -1);
      const next = sameRow[index];
      if (next !== undefined) dialog.focus = next.id;
      return;
    }
    const rows = [...new Set(enabled.map((control) => control.row))].sort((a, b) => a - b);
    const rowIndex = rows.indexOf(at.row) + (direction === "down" ? 1 : -1);
    const targetRow = rows[(rowIndex + rows.length) % rows.length];
    const inRow = enabled.filter((control) => control.row === targetRow).sort((a, b) => a.col - b.col);
    dialog.focus = (inRow.find((control) => control.col >= at.col) ?? inRow.at(-1))?.id ?? dialog.focus;
  };

  Keys.Root(frame, { id: "t3-provider-auth-keys", onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      frame.focused = "t3-provider-auth-keys/trap";
      for (const draw of draws) draw();
      for (const hit of hits) {
        if (hit.area.columns <= 0 || hit.area.rows <= 0) continue;
        Hit.Root(frame, { id: hit.id, onPress: hit.onPress }, (node) => Hit.Area(node, hit.area, null, { value: hit.id, label: hit.label }));
      }
      const focused = controls.find((control) => control.id === dialog.focus);
      const hint =
        focused?.kind === "terminal"
          ? "Typing goes to the provider · Ctrl+] leave terminal"
          : focused?.kind === "field"
            ? "Type or paste · Enter submit · ↑↓ move · Esc close"
            : focused?.kind === "select"
              ? "←/→ change · Enter next · ↑↓ move · Esc close"
              : "↑↓←→ move · Enter select · Esc close";
      text(frame, body.x + 1, footerY, truncate(hint, innerColumns), palette.muted, body);
      const closeRect: Rect = { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
      Hit.Root(frame, { id: "t3-provider-auth-close", onPress: close }, (node) =>
        Hit.Area(node, closeRect, null, { value: "close", label: "Close sign-in dialog" }),
      );
      text(frame, closeRect.x, closeRect.y, "[×]", palette.muted, closeRect);
    }),
  );
}
