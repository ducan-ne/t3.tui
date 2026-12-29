import type { Key } from "tui";
import {
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ModelPickerJumpKeybindingCommand,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
  type ThreadJumpKeybindingCommand,
} from "../t3-bridge/index.ts";
import { T3Shared } from "../t3-bridge/index.ts";

export type ShortcutModifierStateLike = T3Shared.KeybindingMatching.ShortcutModifierStateLike;
export type ShortcutKeyboardLayoutMap = T3Shared.KeybindingMatching.ShortcutKeyboardLayoutMap;

export interface ShortcutEventLike extends T3Shared.KeybindingMatching.ShortcutEventLike {
  target?: unknown;
}

export type ShortcutInput = ShortcutEventLike | Key;

export interface ShortcutMatchContext {
  terminalFocus: boolean;
  terminalOpen: boolean;
  previewFocus: boolean;
  previewOpen: boolean;
  isWeb: boolean;
  isDesktop: boolean;
  editableFocus?: boolean;
  [key: string]: boolean | undefined;
}

export interface ShortcutMatchOptions {
  platform?: string;
  keyboardLayoutMap?: ShortcutKeyboardLayoutMap;
  context?: Partial<ShortcutMatchContext>;
  /** Context that is costly to read; only read once a shortcut matches the key. */
  readContext?: () => Partial<ShortcutMatchContext>;
  /** The commands the caller handles; when no binding for the key is one, context is never read. */
  matchCommand?: (command: KeybindingCommand) => boolean;
  /**
   * Terminals cannot normally distinguish Cmd from Ctrl on macOS. The TUI therefore treats a
   * terminal Ctrl chord as the platform `mod` chord; disable this to keep it literal Ctrl.
   */
  treatCtrlAsModOnMac?: boolean;
}

interface ResolvedShortcutLabelOptions extends ShortcutMatchOptions {
  platform?: string;
}

const TERMINAL_WORD_BACKWARD = "\u001bb";
const TERMINAL_WORD_FORWARD = "\u001bf";
const TERMINAL_LINE_START = "\u0001";
const TERMINAL_LINE_END = "\u0005";
const TERMINAL_DELETE_TO_LINE_START = "\u0015";

export function defaultShortcutPlatform(): string {
  if (typeof navigator !== "undefined" && navigator.platform) return navigator.platform;
  if (typeof process !== "undefined") {
    if (process.platform === "darwin") return "MacIntel";
    if (process.platform === "win32") return "Win32";
    return "Linux";
  }
  return "Linux";
}

function resolvePlatform(options: ShortcutMatchOptions | undefined): string {
  return options?.platform ?? defaultShortcutPlatform();
}

function resolveContext(options: ShortcutMatchOptions | undefined): ShortcutMatchContext {
  return {
    terminalFocus: false,
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    isWeb: false,
    isDesktop: true,
    editableFocus: false,
    isMac: T3Shared.KeybindingMatching.isMacPlatform(resolvePlatform(options)),
    ...options?.context,
  };
}

function isTuiKey(input: ShortcutInput): input is Key {
  return "name" in input && "base" in input && "text" in input;
}

const TUI_KEY_NAMES: Partial<Record<Key["name"], string>> = {
  enter: "Enter",
  newline: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  escape: "Escape",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
};

/**
 * Converts a `vercel-labs/tui` key into the DOM-like shape T3's shared shortcut matcher uses.
 * Keyboard-layout `code` information is not available from terminal input, so layout-aware
 * matching still honors an explicit `keyboardLayoutMap` when the host can supply one.
 */
export function shortcutEventFromTuiKey(
  key: Key,
  options?: Pick<ShortcutMatchOptions, "platform" | "treatCtrlAsModOnMac">,
): ShortcutEventLike {
  const platform = options?.platform ?? defaultShortcutPlatform();
  const isMac = T3Shared.KeybindingMatching.isMacPlatform(platform);
  const ctrlAsMod = isMac && key.ctrl && (options?.treatCtrlAsModOnMac ?? true);
  return {
    key:
      key.name === "char"
        ? key.text || key.base
        : (TUI_KEY_NAMES[key.name] ?? key.name),
    metaKey: ctrlAsMod,
    ctrlKey: key.ctrl && !ctrlAsMod,
    shiftKey: key.shift,
    altKey: key.alt,
    repeat: key.event === "repeat",
    type: key.event === "release" ? "keyup" : "keydown",
  };
}

export function shortcutEventLike(input: ShortcutInput, options?: ShortcutMatchOptions): ShortcutEventLike {
  return isTuiKey(input) ? shortcutEventFromTuiKey(input, options) : input;
}

export function shortcutKeyFromEvent(
  event: Pick<ShortcutEventLike, "key" | "code" | "shiftKey" | "altKey">,
  platform: string,
  keyboardLayoutMap?: ShortcutKeyboardLayoutMap,
) {
  return (
    T3Shared.KeybindingMatching.duplicateSymbolLetterKey(event, keyboardLayoutMap) ??
    T3Shared.KeybindingMatching.shortcutKeyFromEvent(
      event,
      T3Shared.KeybindingMatching.isMacPlatform(platform) && event.altKey
        ? keyboardLayoutMap
        : undefined,
    )
  );
}

export function evaluateWhenNode(node: KeybindingWhenNode, context: ShortcutMatchContext): boolean {
  switch (node.type) {
    case "identifier":
      if (node.name === "true") return true;
      if (node.name === "false") return false;
      return Object.hasOwn(context, node.name) && Boolean(context[node.name]);
    case "not":
      return !evaluateWhenNode(node.node, context);
    case "and":
      return evaluateWhenNode(node.left, context) && evaluateWhenNode(node.right, context);
    case "or":
      return evaluateWhenNode(node.left, context) || evaluateWhenNode(node.right, context);
  }
}

function matchesWhenClause(
  whenAst: KeybindingWhenNode | undefined,
  context: ShortcutMatchContext,
): boolean {
  if (!whenAst) return true;
  return evaluateWhenNode(whenAst, context);
}

export function shortcutConflictKey(
  shortcut: KeybindingShortcut,
  platform = defaultShortcutPlatform(),
): string {
  const useMetaForMod = T3Shared.KeybindingMatching.isMacPlatform(platform);
  const metaKey = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const ctrlKey = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  return [
    shortcut.key,
    metaKey ? "meta" : "",
    ctrlKey ? "ctrl" : "",
    shortcut.shiftKey ? "shift" : "",
    shortcut.altKey ? "alt" : "",
  ].join("|");
}

export function shortcutForContext(
  binding: ResolvedKeybindingRule,
  context: Partial<ShortcutMatchContext>,
) {
  return T3Shared.Keybindings.resolveShortcutForComposerModifier(
    binding,
    Boolean(context.composerRequiresModifier),
  );
}

export function effectiveShortcutsForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  options?: ShortcutMatchOptions,
): KeybindingShortcut[] {
  const platform = resolvePlatform(options);
  const context = resolveContext(options);
  const claimedShortcuts = new Set<string>();
  const effective: KeybindingShortcut[] = [];

  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding) continue;
    if (!matchesWhenClause(binding.whenAst, context)) continue;

    const shortcut = shortcutForContext(binding, context);
    const conflictKey = shortcutConflictKey(shortcut, platform);
    if (claimedShortcuts.has(conflictKey)) {
      continue;
    }

    claimedShortcuts.add(conflictKey);
    if (binding.command === command) {
      effective.push(shortcut);
    }
  }

  return effective;
}

function findEffectiveShortcutForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  options?: ShortcutMatchOptions,
): KeybindingShortcut | null {
  return effectiveShortcutsForCommand(keybindings, command, options)[0] ?? null;
}

function matchesCommandShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand,
  options?: ShortcutMatchOptions,
): boolean {
  return resolveShortcutCommand(input, keybindings, options) === command;
}

/**
 * The events a TUI key is matched as, most specific first: Ctrl read as the platform `mod` (a terminal
 * cannot tell Cmd from Ctrl), then the literal Ctrl event. A DOM-like event is matched as it is.
 */
export function shortcutEventCandidates(
  input: ShortcutInput,
  options?: Pick<ShortcutMatchOptions, "platform" | "treatCtrlAsModOnMac">,
): readonly ShortcutEventLike[] {
  if (!isTuiKey(input)) return [input];
  const platform = options?.platform ?? defaultShortcutPlatform();
  const literal = shortcutEventFromTuiKey(input, { platform, treatCtrlAsModOnMac: false });
  if (options?.treatCtrlAsModOnMac === false) return [literal];
  const terminalAsMod = shortcutEventFromTuiKey(input, { platform, treatCtrlAsModOnMac: true });
  return terminalAsMod.ctrlKey === literal.ctrlKey && terminalAsMod.metaKey === literal.metaKey
    ? [terminalAsMod]
    : [terminalAsMod, literal];
}

/**
 * Web's `resolveShortcutCommand`: the last binding that matches the key and whose when-clause holds,
 * among the bindings of commands `matchCommand` accepts. A TUI key matches a binding as any of its
 * `shortcutEventCandidates`, so a literal Ctrl rule that comes later still beats a `mod` rule before it.
 */
export function resolveShortcutCommand(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): KeybindingCommand | null {
  const events = shortcutEventCandidates(input, options);
  const isDottedI = events[0]?.key.toLowerCase() === "i\u0307";
  // An exact match the caller does not handle must still block the dotted-I fallback.
  const match = (fallback: boolean, filter: boolean) =>
    matchShortcutCommand(events, keybindings, options, fallback, filter);
  return match(false, !isDottedI) ?? (isDottedI ? match(true, true) : null);
}

const bindingIndexesByKeyCache = new WeakMap<ResolvedKeybindingsConfig, ReadonlyMap<string, readonly number[]>>();

function bindingIndexesByKey(keybindings: ResolvedKeybindingsConfig): ReadonlyMap<string, readonly number[]> {
  let indexesByKey = bindingIndexesByKeyCache.get(keybindings);
  if (indexesByKey) return indexesByKey;
  const built = new Map<string, number[]>();
  keybindings.forEach((binding, index) => {
    const indexes = built.get(binding.shortcut.key);
    if (indexes) indexes.push(index);
    else built.set(binding.shortcut.key, [index]);
  });
  indexesByKey = built;
  bindingIndexesByKeyCache.set(keybindings, indexesByKey);
  return indexesByKey;
}

const SHORTCUT_SYMBOL_KEYS: ReadonlySet<string> = new Set(Object.values(T3Shared.KeybindingMatching.EVENT_CODE_SHORTCUT_KEYS));

function matchShortcutCommand(
  events: readonly ShortcutEventLike[],
  keybindings: ResolvedKeybindingsConfig,
  options: ShortcutMatchOptions | undefined,
  allowDottedIFallback: boolean,
  filterCommands: boolean,
): KeybindingCommand | null {
  const matchers = events.map((event) =>
    T3Shared.KeybindingMatching.createKeybindingShortcutMatcher(
      event,
      resolvePlatform(options),
      options?.keyboardLayoutMap,
      allowDottedIFallback,
    ),
  );
  const keys = new Set(matchers.flatMap((matcher) => [...matcher.keys]));
  const matchesEvent = (shortcut: KeybindingShortcut) => matchers.some((matcher) => matcher.matches(shortcut));
  const indexesByKey = bindingIndexesByKey(keybindings);
  const candidates: number[] = [];
  for (const key of keys) {
    const indexes = indexesByKey.get(key);
    if (indexes) candidates.push(...indexes);
  }
  if (candidates.length === 0) return null;
  // A typed symbol ranks first, then the bracket a Shift-typed brace stands for; the US position is only a
  // fallback (a JIS "[" key sits at BracketRight and must not resolve to "]").
  const typed = events.map((event) => {
    const key = T3Shared.KeybindingMatching.normalizeEventKey(event.key);
    const bracket = T3Shared.KeybindingMatching.shiftedBracketKey(event);
    return { symbol: SHORTCUT_SYMBOL_KEYS.has(key) || bracket !== undefined ? key : undefined, bracket };
  });
  const typedRank = (index: number) => {
    const key = keybindings[index]?.shortcut.key;
    return typed.some((event) => key === event.symbol) ? 2 : typed.some((event) => key === event.bracket) ? 1 : 0;
  };
  candidates.sort((left, right) => typedRank(right) - typedRank(left) || right - left);
  const matchesKey = (binding: ResolvedKeybindingRule) => {
    const modifierShortcut = T3Shared.Keybindings.resolveShortcutForComposerModifier(binding, true);
    return matchesEvent(binding.shortcut) || (modifierShortcut !== binding.shortcut && matchesEvent(modifierShortcut));
  };
  const matchCommand = filterCommands ? options?.matchCommand : undefined;
  if (
    matchCommand &&
    !candidates.some((index) => {
      const binding = keybindings[index];
      return binding !== undefined && matchCommand(binding.command) && matchesKey(binding);
    })
  ) {
    return null;
  }
  // Most keydowns match no shortcut, so the when-clause context is only built once one does.
  let context: ShortcutMatchContext | undefined;
  const readContext = () => {
    if (context) return context;
    const extraContext = options?.readContext?.();
    context = resolveContext(
      extraContext ? { ...options, context: { ...options?.context, ...extraContext } } : options,
    );
    return context;
  };

  for (const index of candidates) {
    const binding = keybindings[index];
    if (!binding) continue;
    if (!matchesKey(binding)) continue;
    const bindingContext = readContext();
    const contextDependent =
      T3Shared.Keybindings.resolveShortcutForComposerModifier(binding, true) !== binding.shortcut;
    if (contextDependent && !matchesEvent(shortcutForContext(binding, bindingContext))) continue;
    if (!matchesWhenClause(binding.whenAst, bindingContext)) continue;
    return binding.command;
  }
  return null;
}

function projectScriptIdFromCommand(command: string): string | null {
  if (!command.startsWith("script.") || !command.endsWith(".run")) return null;
  const id = command.slice("script.".length, -".run".length);
  return /^[a-z0-9][a-z0-9-]*$/.test(id) && id.length <= 24 ? id : null;
}

export function resolveChatShortcutCommand(
  input: ShortcutInput,
  primaryKeybindings: ResolvedKeybindingsConfig,
  activeKeybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): KeybindingCommand | null {
  const primaryCommand = resolveShortcutCommand(input, primaryKeybindings, options);
  if (primaryCommand !== null && projectScriptIdFromCommand(primaryCommand) === null) {
    return primaryCommand;
  }

  const activeCommand = resolveShortcutCommand(input, activeKeybindings, options);
  return activeCommand !== null && projectScriptIdFromCommand(activeCommand) !== null
    ? activeCommand
    : null;
}

export function formatShortcutKeyLabel(key: string): string {
  if (key === " ") return "Space";
  if (key.length === 1) return key.toUpperCase();
  if (key === "escape") return "Esc";
  if (key === "arrowup") return "Up";
  if (key === "arrowdown") return "Down";
  if (key === "arrowleft") return "Left";
  if (key === "arrowright") return "Right";
  if (key === "pageup") return "PageUp";
  if (key === "pagedown") return "PageDown";
  return key.slice(0, 1).toUpperCase() + key.slice(1);
}

export function formatShortcutKeyParts(
  shortcut: KeybindingShortcut,
  platform = defaultShortcutPlatform(),
): readonly string[] {
  const useMetaForMod = T3Shared.KeybindingMatching.isMacPlatform(platform);
  const showCtrl = shortcut.ctrlKey || (shortcut.modKey && !useMetaForMod);
  const showAlt = shortcut.altKey;
  const showShift = shortcut.shiftKey;
  const showMeta = shortcut.metaKey || (shortcut.modKey && useMetaForMod);
  const parts: string[] = [];
  if (showCtrl) parts.push(useMetaForMod ? "\u2303" : "Ctrl");
  if (showAlt) parts.push(useMetaForMod ? "\u2325" : "Alt");
  if (showShift) parts.push(useMetaForMod ? "\u21e7" : "Shift");
  if (showMeta) parts.push(useMetaForMod ? "\u2318" : "Meta");
  parts.push(formatShortcutKeyLabel(shortcut.key));
  return parts;
}

export function formatShortcutLabel(
  shortcut: KeybindingShortcut,
  platform = defaultShortcutPlatform(),
): string {
  const parts = formatShortcutKeyParts(shortcut, platform);
  return T3Shared.KeybindingMatching.isMacPlatform(platform) ? parts.join("") : parts.join("+");
}

export function shortcutLabelForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand | null,
  options?: string | ResolvedShortcutLabelOptions,
): string | null {
  if (command === null) return null;
  const resolvedOptions =
    typeof options === "string"
      ? ({ platform: options } satisfies ResolvedShortcutLabelOptions)
      : options;
  const platform = resolvePlatform(resolvedOptions);
  const shortcut = findEffectiveShortcutForCommand(keybindings, command, resolvedOptions);
  return shortcut ? formatShortcutLabel(shortcut, platform) : null;
}

export function threadJumpCommandForIndex(index: number): ThreadJumpKeybindingCommand | null {
  return THREAD_JUMP_KEYBINDING_COMMANDS[index] ?? null;
}

export function threadJumpIndexFromCommand(command: string): number | null {
  const index = THREAD_JUMP_KEYBINDING_COMMANDS.indexOf(command as ThreadJumpKeybindingCommand);
  return index === -1 ? null : index;
}

export function threadTraversalDirectionFromCommand(
  command: string | null,
): "previous" | "next" | null {
  if (command === "thread.previous") return "previous";
  if (command === "thread.next") return "next";
  return null;
}

export function isThreadNavigationShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  const command = resolveShortcutCommand(input, keybindings, options);
  return (
    threadTraversalDirectionFromCommand(command) !== null ||
    threadJumpIndexFromCommand(command ?? "") !== null
  );
}

export function shouldShowThreadJumpHintsForModifiers(
  modifiers: ShortcutModifierStateLike,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  // Holding a modifier is routine in a shell (Ctrl+C, Ctrl+R), so don't flash hints over it.
  if (resolveContext(options).terminalFocus) {
    return false;
  }

  const platform = resolvePlatform(options);

  for (const command of THREAD_JUMP_KEYBINDING_COMMANDS) {
    const shortcut = findEffectiveShortcutForCommand(keybindings, command, options);
    if (!shortcut) continue;
    if (T3Shared.KeybindingMatching.matchesKeybindingShortcutModifiers(modifiers, shortcut, platform)) {
      return true;
    }
  }

  return false;
}

export function modelPickerJumpCommandForIndex(
  index: number,
): ModelPickerJumpKeybindingCommand | null {
  return MODEL_PICKER_JUMP_KEYBINDING_COMMANDS[index] ?? null;
}

export function modelPickerJumpIndexFromCommand(command: string): number | null {
  const index = MODEL_PICKER_JUMP_KEYBINDING_COMMANDS.indexOf(
    command as ModelPickerJumpKeybindingCommand,
  );
  return index === -1 ? null : index;
}

export function isTerminalToggleShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(input, keybindings, "terminal.toggle", options);
}

export function isTerminalSplitShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(input, keybindings, "terminal.split", options);
}

export function isTerminalSplitVerticalShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(input, keybindings, "terminal.splitVertical", options);
}

export function isTerminalNewShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(input, keybindings, "terminal.new", options);
}

export function isTerminalCycleShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  const command = resolveShortcutCommand(input, keybindings, options);
  return command === "terminal.previous" || command === "terminal.next";
}

export function isTerminalCloseShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(input, keybindings, "terminal.close", options);
}

export function isDiffToggleShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  return matchesCommandShortcut(input, keybindings, "diff.toggle", options);
}

export function isSidebarToggleShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  const event = shortcutEventLike(input, options);
  // A focused terminal owns Ctrl chords, such as tmux's Ctrl+B prefix; Cmd never reaches it.
  if (event.ctrlKey && options?.context?.terminalFocus) return false;
  return matchesCommandShortcut(event, keybindings, "sidebar.toggle", options);
}

export function isOpenFavoriteEditorShortcut(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): boolean {
  const event = shortcutEventLike(input, options);
  return (
    event.repeat !== true &&
    matchesCommandShortcut(event, keybindings, "editor.openFavorite", options)
  );
}

/**
 * Whether the keypress should bold text in a rich-text editor: Mod+B without extra modifiers,
 * with text selected. The TUI composer is plain text, but keeping this predicate portable lets
 * shell-level shortcuts make the same routing decision.
 */
export function isRichTextBoldShortcut(
  input: ShortcutInput,
  selection: Pick<{ isCollapsed: boolean }, "isCollapsed"> | null,
): boolean {
  const event = shortcutEventLike(input);
  if (event.type !== undefined && event.type !== "keydown") {
    return false;
  }
  return (
    selection !== null &&
    !selection.isCollapsed &&
    T3Shared.KeybindingMatching.resolveEventKeys(event).has("b") &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey
  );
}

/** Mod+B, Mod+I, Mod+E and Mod+Shift+S, B and I: the mark chords web's rich-text composer binds. */
export function isRichTextFormattingShortcut(input: ShortcutInput): boolean {
  const event = shortcutEventLike(input);
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
  const keys = T3Shared.KeybindingMatching.resolveEventKeys(event);
  if (event.shiftKey) return keys.has("s") || keys.has("b") || keys.has("i");
  return keys.has("b") || keys.has("i") || keys.has("e");
}

export function isTerminalClearShortcut(
  input: ShortcutInput,
  platform = defaultShortcutPlatform(),
): boolean {
  const event = shortcutEventLike(input);
  if (event.type !== undefined && event.type !== "keydown") {
    return false;
  }

  const key = event.key.toLowerCase();

  if (key === "l" && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    return true;
  }

  return (
    T3Shared.KeybindingMatching.isMacPlatform(platform) &&
    key === "k" &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

export function terminalDeleteShortcutData(
  input: ShortcutInput,
  platform = defaultShortcutPlatform(),
): string | null {
  const event = shortcutEventLike(input);
  if (event.type !== undefined && event.type !== "keydown") {
    return null;
  }

  if (!T3Shared.KeybindingMatching.isMacPlatform(platform)) {
    return null;
  }

  const key = T3Shared.KeybindingMatching.normalizeEventKey(event.key);
  if (key !== "backspace") {
    return null;
  }

  return event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    ? TERMINAL_DELETE_TO_LINE_START
    : null;
}

export function terminalNavigationShortcutData(
  input: ShortcutInput,
  platform = defaultShortcutPlatform(),
): string | null {
  const event = shortcutEventLike(input);
  if (event.type !== undefined && event.type !== "keydown") {
    return null;
  }

  if (event.shiftKey) return null;

  const key = T3Shared.KeybindingMatching.normalizeEventKey(event.key);
  if (key !== "arrowleft" && key !== "arrowright") {
    return null;
  }

  const moveWord = key === "arrowleft" ? TERMINAL_WORD_BACKWARD : TERMINAL_WORD_FORWARD;
  const moveLine = key === "arrowleft" ? TERMINAL_LINE_START : TERMINAL_LINE_END;

  if (T3Shared.KeybindingMatching.isMacPlatform(platform)) {
    if (event.altKey && !event.metaKey && !event.ctrlKey) {
      return moveWord;
    }
    if (event.metaKey && !event.altKey && !event.ctrlKey) {
      return moveLine;
    }
    return null;
  }

  if (event.altKey && !event.metaKey && !event.ctrlKey) {
    return moveWord;
  }

  return null;
}
