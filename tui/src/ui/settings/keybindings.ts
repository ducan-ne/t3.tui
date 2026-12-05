import { definePrimitive, Listbox, text, type Frame, type Key, type PrimitiveContext, type Rect, type RootProps } from "tui";
import {
  buildTuiKeybindingRows,
  type TuiKeybindingTableRow,
} from "../../platform/keybindings.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";

const TUI_STATIC_SHORTCUTS = [
  ["/", "Focus sidebar filter"],
  ["n", "New thread in active project"],
  ["Enter", "Select / submit"],
  ["Esc", "Close dialog"],
  ["←/→", "Approval options and settings tabs"],
  ["c", "Copy selected tool block"],
  ["Alt+←/→", "Resize sidebar"],
] as const;


interface CaptureState {
  row: TuiKeybindingTableRow;
}

const captureStates = new WeakMap<TuiAppActions, CaptureState>();

export function keybindingCaptureState(actions: TuiAppActions): CaptureState | undefined {
  return captureStates.get(actions);
}

function shortcutFromKey(key: Key): string | null {
  if (key.name === "char") {
    if (!key.text || key.text === " ") return null;
    const parts = [key.ctrl ? "ctrl" : "", key.alt ? "alt" : "", key.shift ? "shift" : "", key.text.toLowerCase()].filter(Boolean);
    return parts.join("+");
  }
  if (["escape", "tab", "backspace", "delete", "enter", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"].includes(key.name)) {
    const parts = [key.ctrl ? "ctrl" : "", key.alt ? "alt" : "", key.shift ? "shift" : "", key.name].filter(Boolean);
    return parts.join("+");
  }
  return null;
}

interface ShortcutCaptureProps extends RootProps {
  onShortcut(shortcut: string): void;
  onCancel(): void;
}

const ShortcutCapture = definePrimitive({
  name: "t3-settings-shortcut-capture",
  state: (_context: PrimitiveContext<ShortcutCaptureProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => {
        if (key.name === "escape" && key.alone) {
          content.props.onCancel();
          return true;
        }
        const shortcut = shortcutFromKey(key);
        if (shortcut !== null) {
          content.props.onShortcut(shortcut);
          return true;
        }
        return true;
      },
    });
    return { Root, Content };
  },
});

type KeybindingEntry =
  | { readonly kind: "binding"; readonly row: TuiKeybindingTableRow }
  | { readonly kind: "static"; readonly keys: string; readonly description: string };

function isServerCommand(command: string): boolean {
  return command !== "settings.toggle" && command !== "connection.reconnect";
}

export function renderSettingsKeybindings(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const rows = buildTuiKeybindingRows(state.resolvedKeybindings);
  const customCount = rows.filter((row) => row.source === "Custom").length;
  const source = state.resolvedKeybindings === undefined ? "TUI defaults" : "live server";
  text(
    frame,
    rect.x,
    rect.y,
    `${source} keybindings · ${rows.length} rules · ${customCount} custom`,
    styles.text,
    rect,
  );
  if (rect.rows <= 2) return;

  const capture = captureStates.get(actions);
  if (capture) {
    text(frame, rect.x, rect.y + 1, `Press new shortcut for ${capture.row.description}… (Esc cancels)`, styles.accent, rect);
    ShortcutCapture.Root(frame, {
      id: "t3-settings-keybinding-capture",
      label: "Press new shortcut",
      onShortcut: (shortcut) => {
        const row = capture.row;
        captureStates.delete(actions);
        actions.upsertKeybinding?.({
          key: shortcut,
          command: row.command,
          ...(row.when.length > 0 ? { when: row.when } : {}),
          replace: {
            key: row.key,
            command: row.command,
            ...(row.when.length > 0 ? { when: row.when } : {}),
          },
        });
      },
      onCancel: () => captureStates.delete(actions),
    }, (captureRoot) => ShortcutCapture.Content(captureRoot, { x: rect.x, y: rect.y + 2, columns: rect.columns, rows: 1 }));
    frame.focused = "t3-settings-keybinding-capture/content";
    return;
  }

  const bindingEntries: KeybindingEntry[] = rows.map((row) => ({ kind: "binding", row }));
  const staticEntries: KeybindingEntry[] = TUI_STATIC_SHORTCUTS.map(([keys, description]) => ({
    kind: "static",
    keys,
    description,
  }));
  const entries = [...bindingEntries.slice(0, 8), ...staticEntries, ...bindingEntries.slice(8)];
  const items = entries.map((entry, index) => {
    if (entry.kind === "static") {
      return {
        value: `static:${index}`,
        label: `${entry.keys.padEnd(10)} ${entry.description}`,
      };
    }
    const row = entry.row;
    const editable = isServerCommand(String(row.command));
    const override = editable
      ? ` [Rebind · Enter${row.source === "Custom" ? " · custom override" : ""}]`
      : " [TUI only]";
    const source = row.source === "Default" ? "" : ` · ${row.source}`;
    return {
      value: `binding:${index}`,
      label: `${row.shortcutLabel.padEnd(10)} ${row.description}${source}${override}`,
    };
  });

  Listbox.Root(
    frame,
    {
      id: "t3-settings-keybindings-list",
      label: "Resolved keybindings",
      items,
      onValueChange: (value) => {
        if (!value.startsWith("binding:")) return;
        const index = Number.parseInt(value.slice("binding:".length), 10);
        const entry = entries[index];
        if (!entry || entry.kind !== "binding" || !isServerCommand(String(entry.row.command))) return;
        captureStates.set(actions, { row: entry.row });
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 1,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 1),
      }),
  );
  if (rect.rows > 2) {
    text(frame, rect.x, rect.y + rect.rows - 1, "Enter rebinds. Custom overrides can be reset from the command row in the server keybindings file.", styles.muted, rect);
  }
}
