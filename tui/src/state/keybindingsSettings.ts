/**
 * The Settings › Keybindings page's rules and writes, ported from web:
 * - the row model, grouping, search and conflict labels (apps/web/src/components/settings/KeybindingsSettings.logic.ts),
 * - the row editor, new-binding draft and when-clause tree (KeybindingsSettings.tsx: useKeybindingRowEditor,
 *   useNewKeybindingDraft, WhenExpressionNodeEditor, WhenExpressionBuilder),
 * - the writes (the panel's saveKeybinding / removeKeybinding / unassign / reset / openKeybindingsFile):
 *   every connected environment of the page's scope, gated on settings:write for all of them.
 * The pure rules are compared with web's module in test/differential/keybindingsSettings.test.ts.
 */
import * as Cause from "effect/Cause";

import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  EDITORS,
  STATIC_KEYBINDING_COMMANDS,
  T3Shared,
  T3State,
  type AuthEnvironmentScope,
  type ClientSettings,
  type EditorId,
  type EnvironmentId,
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
  type ServerRemoveKeybindingInput,
  type ServerUpsertKeybindingInput,
} from "../t3-bridge/index.ts";
import {
  defaultShortcutPlatform,
  formatShortcutKeyParts,
  formatShortcutLabel,
  shortcutConflictKey,
  shortcutForContext,
} from "../composer/keybindings.ts";
import { keybindingCommandLabel } from "../platform/keybindingCommands.ts";
import { shortcutToKeybindingInput, shortcutToKeybindingParts, whenAstToExpression } from "../platform/keybindings.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../ui/types.ts";
import { settingsScopeContextOf, type SettingsScopeContext } from "./settingsScopeContext.ts";
import type { SettingsNotice } from "./settingsWrites.ts";

const { DEFAULT_RESOLVED_KEYBINDINGS, parseKeybindingShortcut, parseKeybindingWhenExpression } = T3Shared.Keybindings;
const { omitUnsetWhenConditions, unsetWhenCondition } = T3State.KeybindingWhenState;

export type KeybindingSource = "Default" | "Custom" | "Project";

export interface KeybindingRow {
  readonly id: string;
  readonly command: KeybindingCommand;
  readonly key: string;
  readonly when: string;
  readonly source: KeybindingSource;
  readonly isUnassigned: boolean;
  readonly defaultKey: string | null;
  readonly defaultWhen: string;
  /** Null for a command that has no shortcut at all. */
  readonly binding: ResolvedKeybindingRule | null;
  readonly conflicts: ReadonlyArray<string>;
  readonly previewLabels: ReadonlyArray<string>;
}

export interface KeybindingGroup<Row extends { readonly command: KeybindingCommand } = KeybindingRow> {
  readonly id: string;
  readonly title: string;
  readonly rows: ReadonlyArray<Row>;
}

// ---- When variables -------------------------------------------------------------------------------------------

const CORE_WHEN_VARIABLES = ["terminalFocus", "terminalOpen", "previewOpen", "composerEmpty", "isWeb", "isDesktop", "true", "false"] as const;

function collectWhenIdentifiers(node: KeybindingWhenNode | undefined, identifiers: Set<string>): void {
  if (!node) return;
  switch (node.type) {
    case "identifier":
      identifiers.add(node.name);
      return;
    case "not":
      collectWhenIdentifiers(node.node, identifiers);
      return;
    case "and":
    case "or":
      collectWhenIdentifiers(node.left, identifiers);
      collectWhenIdentifiers(node.right, identifiers);
      return;
  }
}

const KNOWN_WHEN_VARIABLES = new Set<string>(CORE_WHEN_VARIABLES);
for (const binding of DEFAULT_RESOLVED_KEYBINDINGS) collectWhenIdentifiers(binding.whenAst, KNOWN_WHEN_VARIABLES);

export const DEFAULT_WHEN_VARIABLE =
  [...KNOWN_WHEN_VARIABLES].find((identifier) => identifier !== "true" && identifier !== "false") ?? "terminalFocus";

export function isKnownWhenVariable(identifier: string): boolean {
  return KNOWN_WHEN_VARIABLES.has(identifier);
}

export function unknownWhenVariables(node: KeybindingWhenNode | undefined): ReadonlyArray<string> {
  const identifiers = new Set<string>();
  collectWhenIdentifiers(node, identifiers);
  return [...identifiers].filter((identifier) => !isKnownWhenVariable(identifier)).toSorted();
}

export function buildWhenVariableOptions(): ReadonlyArray<string> {
  const coreIndex = (variable: string) => CORE_WHEN_VARIABLES.indexOf(variable as (typeof CORE_WHEN_VARIABLES)[number]);
  return [...KNOWN_WHEN_VARIABLES].toSorted((left, right) => {
    const leftCore = coreIndex(left);
    const rightCore = coreIndex(right);
    if (leftCore !== -1 || rightCore !== -1) {
      return (leftCore === -1 ? Number.MAX_SAFE_INTEGER : leftCore) - (rightCore === -1 ? Number.MAX_SAFE_INTEGER : rightCore);
    }
    return left.localeCompare(right);
  });
}

export function whenNodeRemoveLabel(node: KeybindingWhenNode, depth: number): string {
  if (depth === 0) return "Clear all conditions";
  if (node.type === "identifier" || (node.type === "not" && node.node.type === "identifier")) return "Remove condition";
  return "Remove group and its conditions";
}

export function parseWhenExpressionDraft(
  expression: string,
): { ok: true; value: KeybindingWhenNode | undefined } | { ok: false; message: string } {
  const trimmed = expression.trim();
  if (trimmed.length === 0) return { ok: true, value: undefined };
  const ast = parseKeybindingWhenExpression(trimmed);
  if (!ast) return { ok: false, message: "Use variables with !, &&, ||, and parentheses." };
  return { ok: true, value: ast };
}

// ---- Rows -----------------------------------------------------------------------------------------------------

const usageCommandOrder = new Map<KeybindingCommand, number>(
  ["usage.open", "usage.cost", "usage.tokens", "usage.limits", "usage.period.day", "usage.period.week", "usage.period.month", "usage.period.quarter"].map(
    (command, index) => [command as KeybindingCommand, index],
  ),
);
const firstUsageCommand = "usage.cost" as KeybindingCommand;

function compareCommands(left: KeybindingCommand, right: KeybindingCommand, key: (command: KeybindingCommand) => string): number {
  const leftRank = usageCommandOrder.get(left);
  const rightRank = usageCommandOrder.get(right);
  if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
  return key(leftRank === undefined ? left : firstUsageCommand).localeCompare(key(rightRank === undefined ? right : firstUsageCommand));
}

function sourceForBinding(binding: ResolvedKeybindingRule): KeybindingSource {
  if (String(binding.command).startsWith("script.")) return "Project";
  const bindingKey = shortcutToKeybindingInput(binding.shortcut);
  const bindingWhen = whenAstToExpression(binding.whenAst);
  const isDefault = DEFAULT_RESOLVED_KEYBINDINGS.some(
    (entry) =>
      entry.command === binding.command &&
      shortcutToKeybindingInput(entry.shortcut) === bindingKey &&
      whenAstToExpression(entry.whenAst) === bindingWhen,
  );
  return isDefault ? "Default" : "Custom";
}

function defaultBindingForBinding(binding: ResolvedKeybindingRule, keybindings: ResolvedKeybindingsConfig): ResolvedKeybindingRule | undefined {
  const bindingKey = shortcutToKeybindingInput(binding.shortcut);
  const bindingWhen = whenAstToExpression(binding.whenAst);
  const isBound = (entry: ResolvedKeybindingRule) =>
    keybindings.some(
      (other) =>
        other.command === entry.command &&
        shortcutToKeybindingInput(other.shortcut) === shortcutToKeybindingInput(entry.shortcut) &&
        [whenAstToExpression(entry.whenAst), "false"].includes(whenAstToExpression(other.whenAst)),
    );
  // An edited row does not record which default it replaced; a default the command still has,
  // or that is unassigned, cannot be it.
  const findDefault = (matches: (entry: ResolvedKeybindingRule) => boolean) =>
    DEFAULT_RESOLVED_KEYBINDINGS.find((entry) => matches(entry) && !isBound(entry)) ?? DEFAULT_RESOLVED_KEYBINDINGS.find(matches);

  return (
    DEFAULT_RESOLVED_KEYBINDINGS.find(
      (entry) =>
        entry.command === binding.command &&
        shortcutToKeybindingInput(entry.shortcut) === bindingKey &&
        whenAstToExpression(entry.whenAst) === bindingWhen,
    ) ??
    (bindingWhen === "false"
      ? DEFAULT_RESOLVED_KEYBINDINGS.find(
          (entry) => entry.command === binding.command && shortcutToKeybindingInput(entry.shortcut) === bindingKey,
        )
      : undefined) ??
    findDefault((entry) => entry.command === binding.command && whenAstToExpression(entry.whenAst) === bindingWhen) ??
    findDefault((entry) => entry.command === binding.command)
  );
}

function conflictsWithWhen(leftWhen: string, rightWhen: string): boolean {
  if (leftWhen === "false" || rightWhen === "false") return false;
  // An empty condition and "true" are both always active.
  const always = (when: string) => when.length === 0 || when === "true";
  return always(leftWhen) || always(rightWhen) || leftWhen === rightWhen;
}

export function keybindingConflictLabels(
  rows: ReadonlyArray<KeybindingRow>,
  input: { readonly rowId: string; readonly key: string; readonly when: string },
  platform = defaultShortcutPlatform(),
): ReadonlyArray<string> {
  if (input.key.trim().length === 0) return [];
  const shortcut = parseKeybindingShortcut(input.key);
  if (!shortcut) return [];
  // Compare resolved chords so mod+k and ctrl+k collide where mod is Ctrl.
  const conflictKey = shortcutConflictKey(shortcut, platform);
  const conflicts: Array<string> = [];
  for (const candidate of rows) {
    if (
      candidate.id !== input.rowId &&
      candidate.binding !== null &&
      shortcutConflictKey(candidate.binding.shortcut, platform) === conflictKey &&
      conflictsWithWhen(candidate.when, input.when)
    ) {
      conflicts.push(commandLabel(candidate.command));
    }
  }
  return [...new Set(conflicts)].toSorted();
}

/** Web's `KeybindingConflictWarning` text. */
export function conflictWarningText(labels: ReadonlyArray<string>): string | null {
  if (labels.length === 0) return null;
  if (labels.length === 1) return `Conflicts with ${labels[0]}.`;
  if (labels.length > 3) return `Conflicts with ${labels.slice(0, 3).join(", ")}, and more.`;
  return `Conflicts with ${labels.slice(0, 3).join(", ")}.`;
}

export const CONFLICT_PRECEDENCE_NOTE = "The most recent matching binding wins when both conditions can apply.";

export function buildKeybindingRows(
  keybindings: ResolvedKeybindingsConfig,
  platform = defaultShortcutPlatform(),
  sendShortcut: ClientSettings["sendShortcut"] = "enter",
): ReadonlyArray<KeybindingRow> {
  // Multiline sending can use either shortcut; settings have no active composer prompt.
  const modifierModes = sendShortcut === "mod-enter-multiline" ? [false, true] : [sendShortcut === "mod-enter"];
  const previewLabels = keybindings.map(() => new Set<string>());
  for (const composerRequiresModifier of modifierModes) {
    const laterBindings = new Set<string>();
    for (let index = keybindings.length - 1; index >= 0; index--) {
      const binding = keybindings[index]!;
      const when = whenAstToExpression(binding.whenAst);
      if (when === "false") continue;
      const shortcut = shortcutForContext(binding, { composerRequiresModifier });
      const key = shortcutConflictKey(shortcut, platform);
      const conditionKey = `${key}:${when === "true" ? "" : when}`;
      // Distinct conditions may still apply in other focus contexts.
      if (!laterBindings.has(`${key}:`) && !laterBindings.has(conditionKey)) {
        previewLabels[index]!.add(formatShortcutLabel(shortcut, platform));
      }
      laterBindings.add(conditionKey);
    }
  }
  const rowsById = new Map<string, KeybindingRow>();
  for (const [index, binding] of keybindings.entries()) {
    const defaultBinding = defaultBindingForBinding(binding, keybindings);
    const key = shortcutToKeybindingInput(binding.shortcut);
    const when = whenAstToExpression(binding.whenAst);
    const id = `${binding.command}\u0000${key}\u0000${when}`;
    rowsById.set(id, {
      id,
      command: binding.command,
      key,
      when,
      source: sourceForBinding(binding),
      isUnassigned: when === "false" && defaultBinding !== undefined && key === shortcutToKeybindingInput(defaultBinding.shortcut),
      defaultKey: defaultBinding ? shortcutToKeybindingInput(defaultBinding.shortcut) : null,
      defaultWhen: whenAstToExpression(defaultBinding?.whenAst),
      binding,
      conflicts: [],
      previewLabels: [...previewLabels[index]!],
    });
  }
  // Commands with no shortcut are listed too, so search finds them and they can be assigned in place.
  const boundCommands = new Set(keybindings.map((binding) => binding.command));
  for (const command of STATIC_KEYBINDING_COMMANDS) {
    if (boundCommands.has(command)) continue;
    const id = `${command}\u0000\u0000`;
    rowsById.set(id, {
      id,
      command,
      key: "",
      when: "",
      source: "Default",
      isUnassigned: true,
      defaultKey: null,
      defaultWhen: "",
      binding: null,
      conflicts: [],
      previewLabels: [],
    });
  }
  const rows = [...rowsById.values()];
  const rowsWithConflicts = rows.map((row) => {
    const conflicts = keybindingConflictLabels(rows, { rowId: row.id, key: row.key, when: row.when }, platform);
    return conflicts.length > 0 ? Object.assign({}, row, { conflicts: [...new Set(conflicts)].toSorted() }) : row;
  });
  rowsWithConflicts.sort((left, right) => {
    const commandCompare = compareCommands(left.command, right.command, (command) => command);
    if (commandCompare !== 0) return commandCompare;
    return left.key.localeCompare(right.key);
  });
  return rowsWithConflicts;
}

// ---- Grouping -------------------------------------------------------------------------------------------------

const KEYBINDING_GROUPS = [
  { id: "navigation", title: "Navigation", prefixes: ["navigation", "sidebar", "rightPanel", "commandPalette", "filePicker", "projectSearch", "editor"] },
  { id: "threads", title: "Threads", prefixes: ["thread", "chat", "pullRequest"] },
  { id: "composer", title: "Composer", prefixes: ["composer", "modelPicker"] },
  { id: "terminal", title: "Terminal", prefixes: ["terminal"] },
  { id: "preview", title: "Preview & diff", prefixes: ["preview", "diff"] },
  { id: "appearance", title: "Appearance", prefixes: ["theme", "appearance", "themeEditor"] },
  { id: "scripts", title: "Project scripts", prefixes: ["script"] },
] as const;
const OTHER_KEYBINDING_GROUP = { id: "other", title: "Other" } as const;

function keybindingGroupFor(command: KeybindingCommand): { readonly id: string; readonly title: string } {
  const prefix = String(command).split(".")[0] ?? "";
  return KEYBINDING_GROUPS.find((group) => (group.prefixes as ReadonlyArray<string>).includes(prefix)) ?? OTHER_KEYBINDING_GROUP;
}

export function groupKeybindingRows<Row extends { readonly command: KeybindingCommand }>(
  rows: ReadonlyArray<Row>,
): ReadonlyArray<KeybindingGroup<Row>> {
  const rowsByGroup = new Map<string, Array<Row>>();
  for (const row of rows) {
    const group = keybindingGroupFor(row.command);
    const bucket = rowsByGroup.get(group.id);
    if (bucket) bucket.push(row);
    else rowsByGroup.set(group.id, [row]);
  }
  return [...KEYBINDING_GROUPS, OTHER_KEYBINDING_GROUP].flatMap((group) => {
    const groupRows = rowsByGroup.get(group.id);
    return groupRows ? [{ id: group.id, title: group.title, rows: groupRows }] : [];
  });
}

// ---- Labels and search ----------------------------------------------------------------------------------------

/** Web's `commandLabel`; the TUI mirrors its label table in platform/keybindingCommands.ts. */
export function commandLabel(command: KeybindingCommand): string {
  return keybindingCommandLabel(String(command));
}

// Queries often omit accents and labels can arrive decomposed, so "creer" and "créer" match "Créer".
function matchesSearchQuery(text: string, query: string): boolean {
  return T3Shared.PathShared.foldSearchText(text).includes(T3Shared.PathShared.foldSearchText(query.trim()));
}

export function commandMatchesQuery(command: KeybindingCommand, query: string): boolean {
  return matchesSearchQuery(`${command} ${commandLabel(command)}`, query);
}

const SHORTCUT_SEARCH_ALIASES = new Map([
  ["cmd", "meta"],
  ["command", "meta"],
  ["⌘", "meta"],
  ["control", "ctrl"],
  ["⌃", "ctrl"],
  ["option", "alt"],
  ["⌥", "alt"],
  ["⇧", "shift"],
  ["escape", "esc"],
]);

function shortcutSearchToken(part: string): string {
  const token = T3Shared.PathShared.foldSearchText(part);
  return SHORTCUT_SEARCH_ALIASES.get(token) ?? token;
}

function shortcutMatchesQuery(shortcut: KeybindingShortcut, tokens: ReadonlyArray<string>, platform: string): boolean {
  if (tokens.length === 0) return false;
  const parts = [...shortcutToKeybindingParts(shortcut), ...formatShortcutKeyParts(shortcut, platform)].map(shortcutSearchToken);
  return tokens.every((token) => parts.includes(token));
}

export function filterKeybindingRows(
  rows: ReadonlyArray<KeybindingRow>,
  query: string,
  platform = defaultShortcutPlatform(),
): ReadonlyArray<KeybindingRow> {
  const textQuery = T3Shared.PathShared.foldSearchText(query.trim());
  if (textQuery.length === 0) return rows;
  if (textQuery === "+") return rows.filter((row) => !row.isUnassigned && row.binding?.shortcut.key === "+");
  const matches = (text: string) => T3Shared.PathShared.foldSearchText(text).includes(textQuery);
  const matchesUnassigned = matches("Unassigned");
  const matchesAlways = matches("Always");
  const shortcutTokens = textQuery
    .replace(/[⌘⌃⌥⇧]/g, " $& ")
    .split(/[+\s]+/)
    .filter(Boolean)
    .map(shortcutSearchToken);
  // A leading +, a doubled separator (cmd++), or a trailing + in ⌘+ denotes the key itself.
  if (/^\+|\+\s*\+|[⌘⌃⌥⇧]\s*\+$/.test(textQuery)) shortcutTokens.push("+");
  return rows.filter(
    (row) =>
      matches(row.command) ||
      matches(commandLabel(row.command)) ||
      // An unassigned row hides its old shortcut and condition, so neither may match.
      (row.isUnassigned
        ? matchesUnassigned
        : matches(row.key) ||
          matches(row.when) ||
          (!row.when && matchesAlways) ||
          (row.binding !== null &&
            (matches(formatShortcutLabel(row.binding.shortcut, platform)) ||
              shortcutMatchesQuery(row.binding.shortcut, shortcutTokens, platform)))) ||
      matches(row.source),
  );
}

export function buildKeybindingCommandOptions(keybindings: ResolvedKeybindingsConfig): ReadonlyArray<KeybindingCommand> {
  const commands = new Set<KeybindingCommand>(STATIC_KEYBINDING_COMMANDS);
  for (const binding of keybindings) commands.add(binding.command);
  return [...commands].toSorted((left, right) => compareCommands(left, right, (command) => commandLabel(command)));
}

/**
 * The command picker's shortcut hints: each command's current chords with their when clause (web's
 * `NewKeybindingCommandSelect`). A rule is listed when web's preview marks it effective; `label` names its chord.
 */
export function commandShortcutHints(
  rows: ReadonlyArray<KeybindingRow>,
  label: (row: KeybindingRow) => string,
): ReadonlyMap<KeybindingCommand, ReadonlyArray<{ readonly label: string; readonly when: string }>> {
  const hints = new Map<KeybindingCommand, Array<{ label: string; when: string }>>();
  for (const row of rows) {
    if (row.previewLabels.length === 0) continue;
    const entries = hints.get(row.command) ?? [];
    entries.push({ label: label(row), when: row.when });
    hints.set(row.command, entries);
  }
  return hints;
}

// ---- Row editor and new-binding draft ----------------------------------------------------------------------

export interface KeybindingDraft {
  readonly keyDraft: string;
  readonly whenDraft: KeybindingWhenNode | undefined;
  readonly isRecording: boolean;
}

export const EMPTY_KEYBINDING_DRAFT: KeybindingDraft = { keyDraft: "", whenDraft: undefined, isRecording: false };

export function createKeybindingRowDraft(row: KeybindingRow): KeybindingDraft {
  return { keyDraft: row.key, whenDraft: row.binding?.whenAst, isRecording: false };
}

export function rowKeybindingTarget(row: KeybindingRow): ServerRemoveKeybindingInput {
  return {
    command: row.command,
    key: row.key,
    ...(row.when.trim().length > 0 ? { when: row.when } : {}),
  };
}

/** The condition a draft saves: rows with no variable picked yet leave it unchanged. */
export function draftWhenExpression(draft: Pick<KeybindingDraft, "whenDraft">): string {
  return whenAstToExpression(omitUnsetWhenConditions(draft.whenDraft));
}

export function isKeybindingDraftDirty(row: KeybindingRow, draft: KeybindingDraft): boolean {
  return draft.keyDraft !== row.key || draftWhenExpression(draft) !== row.when;
}

/** Giving an unassigned row a shortcut brings back its default condition. */
export function setDraftKey(row: KeybindingRow | null, draft: KeybindingDraft, next: string, patch: Partial<KeybindingDraft> = {}): KeybindingDraft {
  const restoresDefaultWhen = row?.isUnassigned === true && draftWhenExpression(draft) === "false";
  return {
    ...draft,
    ...patch,
    keyDraft: next,
    ...(restoresDefaultWhen ? { whenDraft: parseKeybindingWhenExpression(row.defaultWhen) ?? undefined } : {}),
  };
}

/** Escape while recording: the row's own key again, and an unassigned row's `when: false` back. */
export function cancelDraftRecording(row: KeybindingRow, draft: KeybindingDraft): KeybindingDraft {
  const restoresUnassigned = row.isUnassigned && draftWhenExpression(draft) === row.defaultWhen;
  return {
    ...draft,
    keyDraft: row.key,
    isRecording: false,
    ...(restoresUnassigned ? { whenDraft: parseKeybindingWhenExpression(row.when) ?? undefined } : {}),
  };
}

/** One open editor: a rule's draft, or a new binding's. The editor and the when-clause dialog edit the same session. */
export interface KeybindingEditSession {
  readonly id: number;
  /** The rule being edited; null for a new binding. */
  readonly rowId: string | null;
  /** A new binding's command, chosen in the picker. */
  command: KeybindingCommand | null;
  draft: KeybindingDraft;
  /** A save is in flight: Save is disabled and the editor stays open. */
  saving: boolean;
}

let nextEditSessionId = 1;

export function createKeybindingEditSession(input: { readonly row: KeybindingRow } | { readonly command?: KeybindingCommand }): KeybindingEditSession {
  const row = "row" in input ? input.row : null;
  return {
    id: nextEditSessionId++,
    rowId: row?.id ?? null,
    command: row === null ? ("command" in input ? input.command ?? null : null) : row.command,
    draft: row === null ? EMPTY_KEYBINDING_DRAFT : createKeybindingRowDraft(row),
    saving: false,
  };
}

export function canSaveKeybindingDraft(draft: KeybindingDraft, command: KeybindingCommand | null = null, isNew = false): boolean {
  return draft.keyDraft.trim().length > 0 && (!isNew || command !== null);
}

/** Web's row editor `save`: the key as typed, the when only when set, the row as the `replace` target. */
export function rowSaveInput(row: KeybindingRow, draft: KeybindingDraft): ServerUpsertKeybindingInput {
  const when = draftWhenExpression(draft);
  return {
    command: row.command,
    key: draft.keyDraft,
    ...(when.trim().length > 0 ? { when } : {}),
    ...(row.binding ? { replace: rowKeybindingTarget(row) } : {}),
  };
}

/** Web's new-keybinding `save`: no `replace`. */
export function newBindingSaveInput(command: KeybindingCommand, draft: KeybindingDraft): ServerUpsertKeybindingInput {
  const when = draftWhenExpression(draft);
  return { command, key: draft.keyDraft, ...(when.trim().length > 0 ? { when } : {}) };
}

/** Web's `saveKeybinding` payload: trimmed key and when. */
export function normalizeUpsertInput(input: ServerUpsertKeybindingInput): ServerUpsertKeybindingInput {
  return {
    command: input.command,
    key: input.key.trim(),
    ...(input.when?.trim() ? { when: input.when.trim() } : {}),
    ...(input.replace ? { replace: input.replace } : {}),
  };
}

export interface KeybindingRowMenu {
  readonly reset: boolean;
  readonly unassign: boolean;
  readonly remove: boolean;
}

/** Web's `KeybindingRowMenu`: the way back is Reset to default; removing would drop the default for good. */
export function keybindingRowMenu(row: KeybindingRow): KeybindingRowMenu {
  return {
    reset: row.source === "Custom" && row.defaultKey !== null,
    unassign: row.source === "Default" && row.binding !== null,
    remove: row.source !== "Default" && !row.isUnassigned,
  };
}

/** Web's `unassignKeybinding`. */
export function unassignInput(row: KeybindingRow): ServerUpsertKeybindingInput | null {
  if (row.source !== "Default" || row.binding === null) return null;
  return { command: row.command, key: row.key, when: "false", replace: rowKeybindingTarget(row) };
}

/** Web's `resetKeybinding`: the default chord over the current rule, not a removal. */
export function resetInput(row: KeybindingRow): ServerUpsertKeybindingInput | null {
  if (!row.defaultKey) return null;
  return {
    command: row.command,
    key: row.defaultKey,
    ...(row.defaultWhen.trim().length > 0 ? { when: row.defaultWhen } : {}),
    replace: {
      command: row.command,
      key: row.key,
      ...(row.when.trim().length > 0 ? { when: row.when } : {}),
    },
  };
}

// ---- The when-clause tree -------------------------------------------------------------------------------------

export type BooleanOperator = "and" | "or";

export function flattenWhenChildren(node: KeybindingWhenNode, operator: BooleanOperator): KeybindingWhenNode[] {
  if (node.type !== operator) return [node];
  return [...flattenWhenChildren(node.left, operator), ...flattenWhenChildren(node.right, operator)];
}

export function buildWhenExpressionGroup(children: readonly KeybindingWhenNode[], operator: BooleanOperator): KeybindingWhenNode | undefined {
  const first = children[0];
  if (!first) return undefined;
  return children.slice(1).reduce<KeybindingWhenNode>((left, right) => ({ type: operator, left, right }), first);
}

export function whenConditionParts(node: KeybindingWhenNode): { identifier: string; negated: boolean } | null {
  if (node.type === "identifier") return { identifier: node.name, negated: false };
  if (node.type === "not" && node.node.type === "identifier") return { identifier: node.node.name, negated: true };
  return null;
}

export function setConditionIdentifier(node: KeybindingWhenNode, identifier: string): KeybindingWhenNode {
  const parts = whenConditionParts(node);
  if (!parts) return node;
  const next: KeybindingWhenNode = { type: "identifier", name: identifier };
  return parts.negated ? { type: "not", node: next } : next;
}

export function setConditionNegated(node: KeybindingWhenNode, negated: boolean): KeybindingWhenNode {
  const parts = whenConditionParts(node);
  if (!parts) return negated ? { type: "not", node } : node;
  const identifier: KeybindingWhenNode = { type: "identifier", name: parts.identifier };
  return negated ? { type: "not", node: identifier } : identifier;
}

export function defaultWhenCondition(): KeybindingWhenNode {
  return { type: "identifier", name: DEFAULT_WHEN_VARIABLE };
}

export function defaultWhenGroup(operator: BooleanOperator = "and"): KeybindingWhenNode {
  return { type: operator, left: defaultWhenCondition(), right: { type: "not", node: defaultWhenCondition() } };
}

export function groupOperator(node: KeybindingWhenNode): BooleanOperator {
  return node.type === "or" ? "or" : "and";
}

/** Replaces `target` (by identity) among a group's children; the rebuilt group. */
export function updateWhenChild(node: KeybindingWhenNode, target: KeybindingWhenNode, next: KeybindingWhenNode): KeybindingWhenNode | undefined {
  const operator = groupOperator(node);
  let didUpdate = false;
  const children = flattenWhenChildren(node, operator).map((child) => {
    if (!didUpdate && child === target) {
      didUpdate = true;
      return next;
    }
    return child;
  });
  return buildWhenExpressionGroup(children, operator);
}

/** Removes `target` from a group; the last child's removal falls back to the default condition. */
export function removeWhenChild(node: KeybindingWhenNode, target: KeybindingWhenNode): KeybindingWhenNode {
  const operator = groupOperator(node);
  let didRemove = false;
  const children = flattenWhenChildren(node, operator).filter((child) => {
    if (!didRemove && child === target) {
      didRemove = true;
      return false;
    }
    return true;
  });
  return buildWhenExpressionGroup(children, operator) ?? defaultWhenCondition();
}

/** Switches a group's operator, rebuilding its children with the new one. */
export function setWhenGroupOperator(node: KeybindingWhenNode, operator: BooleanOperator): KeybindingWhenNode | undefined {
  if (operator === groupOperator(node)) return undefined;
  return buildWhenExpressionGroup(flattenWhenChildren(node, groupOperator(node)), operator);
}

export function addWhenCondition(node: KeybindingWhenNode): KeybindingWhenNode | undefined {
  const operator = groupOperator(node);
  return buildWhenExpressionGroup([...flattenWhenChildren(node, operator), unsetWhenCondition()], operator);
}

/** A nested group uses the other operator, so it stays a group when the parent flattens. */
export function addWhenGroup(node: KeybindingWhenNode): KeybindingWhenNode | undefined {
  const operator = groupOperator(node);
  const nested = defaultWhenGroup(operator === "and" ? "or" : "and");
  return buildWhenExpressionGroup([...flattenWhenChildren(node, operator), nested], operator);
}

export function addRootCondition(value: KeybindingWhenNode | undefined): KeybindingWhenNode {
  return value ? { type: "and", left: value, right: unsetWhenCondition() } : unsetWhenCondition();
}

export function addRootGroup(value: KeybindingWhenNode | undefined): KeybindingWhenNode {
  const group = defaultWhenGroup("or");
  return value ? { type: "and", left: value, right: group } : group;
}

// ---- Writes ---------------------------------------------------------------------------------------------------

export type KeybindingCommandResult =
  | { readonly _tag: "Success"; readonly value: unknown }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown>; readonly interrupted?: boolean };

export interface KeybindingsScope {
  /** The connected environments a write reaches. */
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  /** The environment whose config the page shows, and where "Open keybindings.json" runs. */
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly keybindingsConfigPath: string | null;
  readonly availableEditors: readonly EditorId[];
  /** Keybindings belong to a whole environment, so a project or checkout scope cannot write them. */
  readonly projectScoped: boolean;
}

/** The page's scope as web's `useSettingsScope` gives it: the environments a write reaches and the one the page shows. */
export function keybindingsPageScope(state: TuiAppState): {
  readonly context: SettingsScopeContext;
  /** The environment whose config the page shows (web's `primaryEnvironment`). */
  readonly summary: TuiEnvironmentSummary | undefined;
  readonly scope: KeybindingsScope;
} {
  // The Keybindings page is a scoped page (`settingsScopeModeOf("keybindings")`).
  const context = settingsScopeContextOf(state, "scoped");
  const summary = state.environments?.find((environment) => environment.environmentId === context.environment?.environmentId);
  return {
    context,
    summary,
    scope: {
      connectedEnvironmentIds: context.connectedEnvironments.map((environment) => environment.environmentId),
      primaryEnvironmentId: (summary?.environmentId as EnvironmentId | undefined) ?? null,
      keybindingsConfigPath: summary?.serverConfig?.keybindingsConfigPath ?? null,
      availableEditors: summary?.serverConfig?.availableEditors ?? [],
      projectScoped: context.scope.kind === "project" || context.scope.kind === "checkout",
    },
  };
}

export interface KeybindingsSettingsDependencies {
  readonly scope: () => KeybindingsScope;
  readonly hasScope: (environmentId: EnvironmentId, scope: AuthEnvironmentScope) => boolean;
  /** `server.upsertKeybinding` / `server.removeKeybinding` / `shell.openInEditor` for one environment. */
  readonly upsert: (request: { readonly environmentId: EnvironmentId; readonly input: ServerUpsertKeybindingInput }) => Promise<KeybindingCommandResult>;
  readonly remove: (request: { readonly environmentId: EnvironmentId; readonly input: ServerRemoveKeybindingInput }) => Promise<KeybindingCommandResult>;
  readonly openInEditor: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly cwd: string; readonly editor: EditorId };
  }) => Promise<KeybindingCommandResult>;
  readonly notify: (notice: SettingsNotice | null) => void;
  /** The command whose write is in flight, or null. */
  readonly setSaving: (command: KeybindingCommand | null) => void;
}

function failureDescription(failed: Extract<KeybindingCommandResult, { _tag: "Failure" }>, fallback: string): string {
  const error = Cause.squash(failed.cause);
  return (error instanceof Error ? T3State.ClientErrors.thrownErrorMessage(error) ?? error.message : null) ?? fallback;
}

/** Web's `canWriteSettings`: every connected environment grants settings:write. */
export function canWriteKeybindings(scope: KeybindingsScope, hasScope: KeybindingsSettingsDependencies["hasScope"]): boolean {
  return !scope.projectScoped && scope.connectedEnvironmentIds.length > 0 && scope.connectedEnvironmentIds.every((id) => hasScope(id, AuthSettingsWriteScope));
}

/** The editor web's `useOpenInPreferredEditor` falls back to: the first of `EDITORS` the environment offers. */
export function preferredEditor(availableEditors: readonly EditorId[]): EditorId | null {
  return EDITORS.find((editor) => availableEditors.includes(editor.id))?.id ?? null;
}

export function createKeybindingsSettings(deps: KeybindingsSettingsDependencies) {
  const writable = (): readonly EnvironmentId[] | null => {
    const scope = deps.scope();
    return canWriteKeybindings(scope, deps.hasScope) ? scope.connectedEnvironmentIds : null;
  };

  return {
    /** Web's `saveKeybinding`: resolves true when every environment saved, so the new-binding row can close. */
    async save(input: ServerUpsertKeybindingInput): Promise<boolean> {
      const environmentIds = writable();
      if (environmentIds === null) return false;
      deps.notify(null);
      deps.setSaving(input.command);
      const payload = normalizeUpsertInput(input);
      const results = await Promise.all(environmentIds.map((environmentId) => deps.upsert({ environmentId, input: payload })));
      deps.setSaving(null);
      const failed = results.find((result) => result._tag === "Failure");
      if (failed === undefined) return true;
      if (failed._tag === "Failure" && failed.interrupted !== true) {
        deps.notify({ level: "error", title: "Unable to save keybinding", description: failureDescription(failed, "The keybinding was not saved.") });
      }
      return false;
    },
    /** Web's `removeKeybinding`: the row's rule on every environment. */
    async remove(row: KeybindingRow): Promise<void> {
      const environmentIds = writable();
      if (environmentIds === null) return;
      deps.notify(null);
      deps.setSaving(row.command);
      const results = await Promise.all(
        environmentIds.map((environmentId) => deps.remove({ environmentId, input: rowKeybindingTarget(row) })),
      );
      deps.setSaving(null);
      const failed = results.find((result) => result._tag === "Failure") ?? results[0];
      if (failed?._tag === "Failure" && failed.interrupted !== true) {
        deps.notify({ level: "error", title: "Unable to remove keybinding", description: failureDescription(failed, "The keybinding was not removed.") });
      }
    },
    /** Web's `openKeybindingsFile`: the config file in the preferred editor, on the primary environment. */
    async openFile(): Promise<void> {
      const scope = deps.scope();
      const environmentId = scope.primaryEnvironmentId;
      if (scope.keybindingsConfigPath === null || environmentId === null || !deps.hasScope(environmentId, AuthOrchestrationOperateScope)) return;
      const editor = preferredEditor(scope.availableEditors);
      deps.notify(null);
      const unavailable = `No available editor can open ${scope.keybindingsConfigPath} in environment ${environmentId}.`;
      if (editor === null) {
        deps.notify({ level: "error", title: "Unable to open keybindings file", description: unavailable });
        return;
      }
      const result = await deps.openInEditor({ environmentId, input: { cwd: scope.keybindingsConfigPath, editor } });
      if (result._tag === "Success" || result.interrupted === true) return;
      deps.notify({ level: "error", title: "Unable to open keybindings file", description: failureDescription(result, "The keybindings file was not opened.") });
    },
    canWrite: () => canWriteKeybindings(deps.scope(), deps.hasScope),
  };
}

export type KeybindingsSettings = ReturnType<typeof createKeybindingsSettings>;
