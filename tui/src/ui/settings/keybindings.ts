/**
 * Settings › Keybindings rows (web KeybindingsSettings.tsx): a search row, Add keybinding and Open keybindings.json,
 * then one row per rule (Default, Custom and Project sources, unassigned defaults) grouped as web groups them, each
 * with its terminal chord. A rule's actions are keyed pills: Rebind (Enter) opens the row editor, Reset (`r`),
 * Unassign (`u`) and Remove (`x`) are web's row menu, `t` edits the TUI-only terminal chord. The state rules live in
 * state/keybindingsSettings.ts; the editor and the when-clause editor are dialogs (keybindingEditorDialog.ts,
 * keybindingWhenDialog.ts).
 */
import {
  buildKeybindingCommandOptions,
  buildKeybindingRows,
  commandLabel,
  conflictWarningText,
  createKeybindingEditSession,
  filterKeybindingRows,
  groupKeybindingRows,
  keybindingRowMenu,
  keybindingsPageScope,
  resetInput,
  unassignInput,
  type KeybindingRow,
  type KeybindingRowMenu,
} from "../../state/keybindingsSettings.ts";
import { shortcutTypeableInTerminal } from "../../platform/keybindingCommands.ts";
import { buildTuiKeybindingRows, formatTuiShortcutLabel, type TuiKeybindingCommand, type TuiKeybindingTableRow } from "../../platform/keybindings.ts";
import { T3Shared, type KeybindingCommand, type ResolvedKeybindingsConfig, type ServerConfig } from "../../t3-bridge/index.ts";
import { defaultShortcutPlatform } from "../../composer/keybindings.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";
import { clientSettingsOf } from "./shared.ts";

export const KEYBINDINGS_FILTER_ROW_ID = "keybindings:filter";

/** What twoPane draws and drives for one keybinding row. */
export interface KeybindingRuleView {
  readonly command: TuiKeybindingCommand;
  readonly label: string;
  /** The server rule; null for a command with none (a TUI-only command, or an upstream command with no chord). */
  readonly rule: KeybindingRow | null;
  /** The command's table row: its terminal chord and where it comes from. */
  readonly terminalRow: TuiKeybindingTableRow;
  /** The rule's chord as a terminal labels it, `Unassigned`, or `—`. */
  readonly serverLabel: string;
  /** Whether a terminal can deliver the server chord; false draws a `✗`. */
  readonly serverTypeable: boolean;
  readonly menu: KeybindingRowMenu;
  /** Whether Rebind edits a draft (needs settings:write on every environment); false edits the terminal chord. */
  readonly editsServer: boolean;
  /** Opens the row editor, or a new binding for a command with no rule. */
  edit?(): void;
  /** Web's Reset to default. */
  reset?(): void;
  unassign?(): void;
  remove?(): void;
}

interface KeybindingsCatalog {
  readonly allRows: ReadonlyArray<KeybindingRow>;
  readonly commandOptions: ReadonlyArray<KeybindingCommand>;
}

const catalogs = new WeakMap<object, Map<string, KeybindingsCatalog>>();
const NO_KEYBINDINGS: ResolvedKeybindingsConfig = [];

/** Building every row is slow, so the rows stay while the environment's keybindings, platform and send shortcut do. */
export function keybindingsCatalog(state: TuiAppState): KeybindingsCatalog {
  const serverKeybindings = keybindingsPageScope(state).summary?.serverConfig?.keybindings ?? NO_KEYBINDINGS;
  const platform = defaultShortcutPlatform();
  const sendShortcut = clientSettingsOf(state).sendShortcut;
  const key = `${platform}|${sendShortcut}`;
  let byOptions = catalogs.get(serverKeybindings);
  if (byOptions === undefined) {
    byOptions = new Map();
    catalogs.set(serverKeybindings, byOptions);
  }
  let catalog = byOptions.get(key);
  if (catalog === undefined) {
    const merged = T3Shared.Keybindings.mergeWithDefaultKeybindings(serverKeybindings);
    catalog = { allRows: buildKeybindingRows(merged, platform, sendShortcut), commandOptions: buildKeybindingCommandOptions(merged) };
    byOptions.set(key, catalog);
  }
  return catalog;
}

function row(input: Omit<SettingRow, "category"> & { readonly kind: SettingRow["kind"] }): SettingRow {
  return { category: "keybindings", ...input };
}

function ruleRowId(rule: KeybindingRow): string {
  return `keybinding.${rule.command}|${rule.key}|${rule.when}`;
}

/** The row's second line: the command id, its condition, where each chord comes from, and what to fix. */
export function keybindingDescription(view: KeybindingRuleView): string {
  const { rule, terminalRow } = view;
  const parts: string[] = [];
  if (rule === null || rule.binding === null) {
    parts.push(String(view.command));
  } else {
    parts.push(`${String(view.command)} · when ${rule.when.length > 0 ? rule.when : "always"}`);
    if (rule.source !== "Default") parts.push(rule.source);
  }
  parts.push(`terminal: ${terminalRow.terminalSource}`);
  if (rule?.isUnassigned === true && (rule.binding !== null || terminalRow.terminal === null)) parts.push("no shortcut assigned");
  else if (terminalRow.paletteOnly) parts.push("no chord a terminal can type: use the command palette");
  else if (!view.serverTypeable && rule !== null && terminalRow.terminalSource !== "Server") parts.push(`${view.serverLabel.replace(" ✗", "")} needs a kitty-protocol terminal`);
  const conflict = rule === null ? null : conflictWarningText(rule.conflicts);
  if (conflict !== null) parts.push(`⚠ ${conflict}`);
  return parts.join(" · ");
}

function ruleRow(
  rule: KeybindingRow,
  terminalRow: TuiKeybindingTableRow,
  state: TuiAppState,
  actions: TuiAppActions,
  canWrite: boolean,
): SettingRow {
  const writes = actions.keybindings;
  const saving = state.keybindingsSaving === rule.command;
  const menu = keybindingRowMenu(rule);
  const enabled = canWrite && writes !== undefined && !saving;
  const reset = resetInput(rule);
  const unassign = unassignInput(rule);
  const typeable = rule.binding === null || shortcutTypeableInTerminal(rule.binding.shortcut);
  const chord = rule.binding === null ? "" : formatTuiShortcutLabel(rule.binding.shortcut);
  const view: KeybindingRuleView = {
    command: rule.command,
    label: commandLabel(rule.command),
    rule,
    terminalRow,
    serverLabel: rule.isUnassigned ? "Unassigned" : typeable ? chord : `${chord} ✗`,
    serverTypeable: typeable,
    menu: { reset: enabled && menu.reset, unassign: enabled && menu.unassign, remove: enabled && menu.remove },
    editsServer: canWrite && writes !== undefined,
    ...(canWrite && writes !== undefined
      ? { edit: () => actions.setModal({ kind: "keybinding-editor", session: createKeybindingEditSession({ row: rule }), returnTo: "settings" }) }
      : {}),
    ...(enabled && menu.reset && reset !== null ? { reset: () => void writes.save(reset) } : {}),
    ...(enabled && menu.unassign && unassign !== null ? { unassign: () => void writes.save(unassign) } : {}),
    ...(enabled && menu.remove ? { remove: () => void writes.remove(rule) } : {}),
  };
  return row({
    id: rule.binding === null ? `keybinding.${rule.command}` : ruleRowId(rule),
    kind: "keybinding",
    label: rule.source === "Default" ? view.label : `${view.label} [${rule.source}]`,
    valueText: terminalRow.terminal?.label ?? "palette only",
    description: keybindingDescription(view),
    searchTerms: [
      "keybinding keyboard shortcut hotkey command chord",
      view.label,
      String(rule.command),
      rule.key,
      chord,
      rule.when,
      rule.source,
      terminalRow.terminal?.label ?? "",
      terminalRow.terminal?.key ?? "",
      terminalRow.terminalSource,
    ],
    keybinding: view,
  });
}

/** A command with no server rule: a TUI-only command, or an upstream command no environment binds. */
function commandRow(terminalRow: TuiKeybindingTableRow, actions: TuiAppActions, canWrite: boolean): SettingRow {
  const tuiOnly = terminalRow.serverSource === "TUI only";
  const writes = actions.keybindings;
  const view: KeybindingRuleView = {
    command: terminalRow.command,
    label: terminalRow.label,
    rule: null,
    terminalRow,
    serverLabel: "—",
    serverTypeable: true,
    menu: { reset: false, unassign: false, remove: false },
    editsServer: !tuiOnly && canWrite && writes !== undefined,
    ...(!tuiOnly && canWrite && writes !== undefined
      ? {
          edit: () =>
            actions.setModal({
              kind: "keybinding-editor",
              session: createKeybindingEditSession({ command: terminalRow.command as KeybindingCommand }),
              returnTo: "settings",
            }),
        }
      : {}),
  };
  return row({
    id: `keybinding.${terminalRow.command}`,
    kind: "keybinding",
    label: terminalRow.label,
    valueText: terminalRow.terminal?.label ?? "palette only",
    description: keybindingDescription(view),
    searchTerms: [
      "keybinding keyboard shortcut hotkey command chord",
      terminalRow.label,
      String(terminalRow.command),
      terminalRow.terminal?.label ?? "",
      terminalRow.terminal?.key ?? "",
      terminalRow.terminalSource,
    ],
    keybinding: view,
  });
}

function configIssue(config: ServerConfig | null | undefined): string | null {
  return config?.issues.find((issue) => issue.kind.startsWith("keybindings."))?.message ?? null;
}

export function keybindingsRows(state: TuiAppState, actions: TuiAppActions, query: string): SettingRow[] {
  const { context, summary: primary, scope } = keybindingsPageScope(state);
  const config = primary?.serverConfig ?? null;
  const connected = context.connectedEnvironments;
  const canWrite = !scope.projectScoped && connected.length > 0 && connected.every((target) => state.environments?.find((environment) => environment.environmentId === target.environmentId)?.settingsWriteAllowed === true);
  const canOpenFile = config?.keybindingsConfigPath !== undefined && primary?.orchestrationOperateAllowed === true;
  const { allRows } = keybindingsCatalog(state);
  const platform = defaultShortcutPlatform();
  const terminalRows = new Map(buildTuiKeybindingRows(state.resolvedKeybindings).map((table) => [String(table.command), table] as const));
  const needle = query.trim().toLowerCase();
  const matches = new Set(
    filterKeybindingRows(allRows, query, platform).map((rule) => rule.id).concat(
      // A row shows the terminal's label for its chord ("Ctrl+K"), which web's platform label ("⌘K") does not cover.
      needle.length === 0 ? [] : allRows.filter((rule) => {
        const label = rule.binding === null
          ? terminalRows.get(String(rule.command))?.terminal?.label
          : rule.isUnassigned ? undefined : formatTuiShortcutLabel(rule.binding.shortcut);
        return label?.toLowerCase().includes(needle) === true;
      }).map((rule) => rule.id),
    ),
  );
  const rules = needle.length === 0 ? allRows : allRows.filter((rule) => matches.has(rule.id));

  const ruleCommands = new Set(allRows.map((rule) => String(rule.command)));
  const commandsWithoutRule = [...terminalRows.values()].filter((table) => !ruleCommands.has(String(table.command)));
  const commandEntries = (needle.length === 0 ? commandsWithoutRule : commandsWithoutRule.filter((table) => {
    const text = `${table.label} ${table.command} ${table.terminal?.label ?? ""}`.toLowerCase();
    return text.includes(needle);
  }));

  const rows: SettingRow[] = [
    row({
      id: KEYBINDINGS_FILTER_ROW_ID,
      kind: "text",
      label: "Search keybindings",
      valueText: query,
      textValue: query,
      description: query.length > 0 ? "Esc clears" : "Filter by command, shortcut, or condition.",
      searchable: false,
      saveText: () => undefined,
    }),
    row({
      id: "keybindings:action:add",
      kind: "action",
      label: "Add keybinding",
      valueText: "Add",
      description: "Bind a command that has no shortcut, or add another one for a command that has.",
      searchTerms: ["add keybinding new shortcut bind command"],
      ...(canWrite && actions.keybindings !== undefined
        ? { run: () => actions.setModal({ kind: "keybinding-editor", session: createKeybindingEditSession({}), returnTo: "settings" }) }
        : { readOnly: true }),
    }),
    row({
      id: "keybindings:action:open-file",
      kind: "action",
      label: "Open keybindings.json",
      valueText: "Open",
      description: config?.keybindingsConfigPath ?? "The server has not reported where its keybindings file is.",
      searchTerms: ["open keybindings json file editor config"],
      ...(canOpenFile && actions.keybindings !== undefined
        ? { run: () => void actions.keybindings?.openFile() }
        : { readOnly: true }),
    }),
  ];
  const issue = configIssue(config);
  if (issue !== null) {
    rows.push(row({
      id: "keybindings:info:config-warning",
      kind: "info",
      label: "Invalid keybindings configuration",
      description: issue,
      searchable: false,
    }));
  }
  if (!canWrite) {
    rows.push(row({
      id: "keybindings:info:read-only",
      kind: "info",
      label: scope.projectScoped
        ? "Environment-wide setting. Select All projects to change it."
        : connected.length === 0 ? "Connect an environment to change keybindings." : "This connection can view keybindings but cannot change them.",
      searchable: false,
    }));
  }
  rows.push(row({
    id: "keybindings:section:commands",
    kind: "section",
    label: "Commands",
    description: "Server chord: T3 keybindings, shared with web. Terminal chord: this TUI's keybindings.json. ✗ = a terminal cannot type the server chord.",
    searchable: false,
  }));

  const groups = groupKeybindingRows([
    ...rules.map((rule) => ({ command: rule.command, build: () => ruleRow(rule, terminalRows.get(String(rule.command)) ?? fallbackTerminalRow(rule), state, actions, canWrite) })),
    ...commandEntries.map((table) => ({ command: table.command as KeybindingCommand, build: () => commandRow(table, actions, canWrite) })),
  ]);
  if (groups.length === 0) {
    rows.push(row({ id: "keybindings:info:empty", kind: "info", label: "No keybindings match your search.", searchable: false }));
    return rows;
  }
  for (const group of groups) {
    rows.push(row({ id: `keybindings:section:${group.id}`, kind: "section", label: group.title, searchable: false }));
    for (const entry of group.rows) rows.push(entry.build());
  }
  return rows;
}

/** A rule whose command the TUI's command table does not list (a script no project binds): its terminal chord is none. */
function fallbackTerminalRow(rule: KeybindingRow): TuiKeybindingTableRow {
  return {
    id: String(rule.command),
    command: rule.command,
    label: commandLabel(rule.command),
    server: null,
    key: rule.key,
    when: rule.when,
    serverSource: rule.source,
    terminal: null,
    terminalSource: "None",
    paletteOnly: true,
  };
}
