import { Listbox, text, type Frame, type Rect } from "tui";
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

type KeybindingEntry =
  | { readonly kind: "binding"; readonly row: TuiKeybindingTableRow }
  | { readonly kind: "static"; readonly keys: string; readonly description: string };

function keybindingRulePayload(row: TuiKeybindingTableRow): Record<string, unknown> {
  const target = {
    key: row.key,
    command: row.command,
    ...(row.when.length > 0 ? { when: row.when } : {}),
  };
  return {
    ...target,
    replace: target,
  };
}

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
      ? ` [Add/Reset Override: ${row.source === "Custom" ? "Reset" : "Add"}]`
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
        if (entry.row.source === "Custom") {
          actions.removeKeybinding?.(String(entry.row.command));
        } else {
          actions.upsertKeybinding?.(keybindingRulePayload(entry.row));
        }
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
}
