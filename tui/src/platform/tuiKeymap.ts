import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type KeybindingRule,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
  T3Shared,
} from "../t3-bridge/index.ts";
import { isTuiKeybindingCommand, type TuiKeybindingCommand } from "./keybindingCommands.ts";
import { resolveTuiConfigDir } from "./index.ts";

/** A rule shaped like upstream's `KeybindingRule`, with `tui.*` commands allowed. */
export interface TuiKeybindingRule {
  readonly key: string;
  readonly command: TuiKeybindingCommand;
  readonly when?: string;
}

/**
 * Terminal chords the TUI layer ships. They sit on top of the upstream defaults and the server's
 * resolved keybindings, so a command keeps its upstream chord too (which still fires when the
 * terminal can send it). Only alt chords and ctrl+letter chords here: every terminal delivers them.
 * Each alt chord avoids the readline word-editing keys the composer uses (b, f, d, u, l, c, t, y).
 */
export const TUI_DEFAULT_KEYBINDING_RULES: readonly TuiKeybindingRule[] = [
  { key: "mod+,", command: "tui.settings.toggle" },
  { key: "alt+,", command: "tui.settings.toggle" },
  { key: "mod+r", command: "tui.connection.reconnect" },
  { key: "alt+1", command: "tui.view.threads" },
  { key: "alt+2", command: "tui.view.pullRequests" },
  { key: "alt+3", command: "tui.view.issues" },
  { key: "alt+4", command: "usage.open" },
  { key: "alt+5", command: "tui.view.workflows" },
  { key: "mod+.", command: "thread.stop" },
  { key: "alt+.", command: "thread.stop" },
  { key: "alt+j", command: "terminal.toggle", when: "!terminalFocus" },
  { key: "alt+n", command: "chat.newLocal", when: "!terminalFocus" },
  { key: "alt+m", command: "modelPicker.toggle", when: "!terminalFocus" },
  { key: "alt+e", command: "composer.effort", when: "!terminalFocus" },
  // Web's ctrl+shift+, / . are not deliverable; these are the same keys with Alt (the second form is what kitty's protocol reports).
  { key: "alt+<", command: "composer.decreaseEffort", when: "!terminalFocus" },
  { key: "alt+shift+,", command: "composer.decreaseEffort", when: "!terminalFocus" },
  { key: "alt+>", command: "composer.increaseEffort", when: "!terminalFocus" },
  { key: "alt+shift+.", command: "composer.increaseEffort", when: "!terminalFocus" },
  { key: "alt+a", command: "composer.mode", when: "!terminalFocus" },
  { key: "alt+v", command: "composer.branch", when: "!terminalFocus" },
  { key: "alt+;", command: "composer.host", when: "!terminalFocus" },
  { key: "alt+'", command: "composer.workspace", when: "!terminalFocus" },
  { key: "alt+=", command: "composer.previousWorktree", when: "!terminalFocus" },
  { key: "alt+/", command: "projectSearch.toggle", when: "!terminalFocus" },
  { key: "alt+p", command: "thread.pin", when: "!terminalFocus" },
  { key: "alt+s", command: "thread.settle", when: "!terminalFocus" },
  { key: "alt+z", command: "thread.undo", when: "!terminalFocus && !editableFocus" },
  { key: "alt+r", command: "view.reopenClosed", when: "!terminalFocus" },
  // Web's mod+[ / mod+] (Back, Forward) and mod+shift+[ / mod+shift+] (previous, next thread): ctrl+[ is Escape in a terminal.
  { key: "alt+[", command: "navigation.back", when: "!terminalFocus" },
  { key: "alt+]", command: "navigation.forward", when: "!terminalFocus" },
  { key: "alt+{", command: "thread.previous", when: "!terminalFocus" },
  { key: "alt+}", command: "thread.next", when: "!terminalFocus" },
  { key: "ctrl+i", command: "threadPanel.toggle" },
  { key: "alt+i", command: "threadPanel.toggle", when: "!terminalFocus" },
  { key: "alt+o", command: "tui.composer.attachFile", when: "!terminalFocus" },
  // A terminal's paste carries text only, so Ctrl+V asks the OS clipboard for an image; Ctrl+Shift+V is web's paste-as-text.
  { key: "mod+v", command: "tui.composer.pasteAttachment", when: "!terminalFocus" },
  { key: "mod+shift+v", command: "tui.composer.pasteAsText", when: "!terminalFocus" },
  { key: "alt+shift+v", command: "tui.composer.pasteAsText", when: "!terminalFocus" },
];

export const TUI_KEYBINDINGS_FILE = "keybindings.json";

export function tuiKeybindingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveTuiConfigDir(env), TUI_KEYBINDINGS_FILE);
}

function compileTuiRule(rule: TuiKeybindingRule): ResolvedKeybindingRule | null {
  return T3Shared.Keybindings.compileResolvedKeybindingRule(rule as KeybindingRule);
}

function parseOverrideRules(value: unknown): readonly TuiKeybindingRule[] {
  if (!Array.isArray(value)) return [];
  const rules: TuiKeybindingRule[] = [];
  for (const entry of value as readonly unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { key, command, when } = entry as Record<string, unknown>;
    if (typeof key !== "string" || typeof command !== "string" || !isTuiKeybindingCommand(command)) continue;
    if (when !== undefined && typeof when !== "string") continue;
    const rule: TuiKeybindingRule = { key, command, ...(when === undefined ? {} : { when }) };
    if (compileTuiRule(rule) !== null) rules.push(rule);
  }
  return rules;
}

/** The user's terminal overrides: `keybindings.json` in the TUI config dir. Unreadable or invalid rules are dropped. */
export function readTuiKeybindingOverrides(env: NodeJS.ProcessEnv = process.env): readonly TuiKeybindingRule[] {
  try {
    return parseOverrideRules(JSON.parse(readFileSync(tuiKeybindingsPath(env), "utf8")));
  } catch {
    return [];
  }
}

function writeTuiKeybindingOverrides(rules: readonly TuiKeybindingRule[], env: NodeJS.ProcessEnv): void {
  const path = tuiKeybindingsPath(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(rules, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, path);
}

interface Layer {
  readonly path: string;
  readonly overrides: readonly TuiKeybindingRule[];
  readonly compiled: ResolvedKeybindingsConfig;
}

let cachedLayer: Layer | null = null;
let revision = 0;

/** Changes whenever the TUI layer does, for caches of anything derived from it. */
export function tuiKeymapRevision(): number {
  return revision;
}

function buildLayer(path: string, overrides: readonly TuiKeybindingRule[]): Layer {
  const overridden = new Set<string>(overrides.map((rule) => rule.command));
  const rules = [...TUI_DEFAULT_KEYBINDING_RULES.filter((rule) => !overridden.has(rule.command)), ...overrides];
  const compiled = rules.flatMap((rule) => {
    const resolved = compileTuiRule(rule);
    return resolved === null ? [] : [resolved];
  });
  return { path, overrides, compiled: compiled as ResolvedKeybindingsConfig };
}

function currentLayer(env: NodeJS.ProcessEnv): Layer {
  const path = tuiKeybindingsPath(env);
  if (cachedLayer?.path !== path) cachedLayer = buildLayer(path, readTuiKeybindingOverrides(env));
  return cachedLayer;
}

/** Forget the cached file so the next read sees the disk again (after an external edit, or in tests). */
export function reloadTuiKeymap(): void {
  cachedLayer = null;
  revision += 1;
}

/** TUI default chords for the commands the user file does not mention, then the user's rules. */
export function tuiKeymapLayer(env: NodeJS.ProcessEnv = process.env): ResolvedKeybindingsConfig {
  return currentLayer(env).compiled;
}

export function tuiKeymapOverrides(env: NodeJS.ProcessEnv = process.env): readonly TuiKeybindingRule[] {
  return currentLayer(env).overrides;
}

function commit(overrides: readonly TuiKeybindingRule[], env: NodeJS.ProcessEnv): void {
  writeTuiKeybindingOverrides(overrides, env);
  cachedLayer = buildLayer(tuiKeybindingsPath(env), overrides);
  revision += 1;
}

/**
 * Sets the terminal chord of `rule.command`: the file then holds exactly this rule for the command,
 * which replaces the command's shipped TUI default. Never touches the server's keybindings.
 */
export function setTuiKeybinding(rule: TuiKeybindingRule, env: NodeJS.ProcessEnv = process.env): void {
  if (compileTuiRule(rule) === null) throw new Error(`invalid keybinding: ${rule.key}`);
  const rest = currentLayer(env).overrides.filter((existing) => existing.command !== rule.command);
  commit([...rest, rule], env);
}

/** Drops the user's rules for `command`; the shipped TUI default (if any) applies again. */
export function resetTuiKeybinding(command: TuiKeybindingCommand, env: NodeJS.ProcessEnv = process.env): void {
  const layer = currentLayer(env);
  if (!layer.overrides.some((rule) => rule.command === command)) return;
  commit(layer.overrides.filter((rule) => rule.command !== command), env);
}

/** Upstream's default keybindings, with every command the server's resolved keybindings mention replaced by the server's rules. */
export function upstreamKeymap(serverKeybindings?: ResolvedKeybindingsConfig | null): ResolvedKeybindingsConfig {
  return T3Shared.Keybindings.mergeWithDefaultKeybindings(serverKeybindings ?? []);
}

let memo: {
  readonly server: ResolvedKeybindingsConfig | null | undefined;
  readonly layer: ResolvedKeybindingsConfig;
  readonly keymap: ResolvedKeybindingsConfig;
} | null = null;

/**
 * The effective keymap: `upstreamKeymap` followed by the TUI layer, which wins conflicts because
 * the last matching rule wins.
 */
export function effectiveKeymap(
  serverKeybindings?: ResolvedKeybindingsConfig | null,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedKeybindingsConfig {
  const layer = tuiKeymapLayer(env);
  if (memo !== null && memo.server === serverKeybindings && memo.layer === layer) return memo.keymap;
  const keymap = [...upstreamKeymap(serverKeybindings), ...layer] as ResolvedKeybindingsConfig;
  memo = { server: serverKeybindings, layer, keymap };
  return keymap;
}
