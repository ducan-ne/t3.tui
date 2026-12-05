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

function evaluateWhenNode(node: KeybindingWhenNode, context: ShortcutMatchContext): boolean {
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
  const shortcut = binding.shortcut;
  // Resolve persisted Mod+Enter against send preference without rewriting saved shortcuts.
  if (
    context.composerRequiresModifier &&
    (binding.command === "composer.sendAlternate" ||
      binding.command === "composer.sendBackground") &&
    shortcut.key === "enter" &&
    shortcut.modKey &&
    !shortcut.metaKey &&
    !shortcut.ctrlKey &&
    !shortcut.altKey &&
    !shortcut.shiftKey
  ) {
    return { ...shortcut, shiftKey: true };
  }
  return shortcut;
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

export function resolveShortcutCommand(
  input: ShortcutInput,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutMatchOptions,
): KeybindingCommand | null {
  const event = shortcutEventLike(input, options);
  const match = (fallback: boolean) => matchShortcutCommand(event, keybindings, options, fallback);
  return match(false) ?? (event.key.toLowerCase() === "i\u0307" ? match(true) : null);
}

function matchShortcutCommand(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  options: ShortcutMatchOptions | undefined,
  allowDottedIFallback: boolean,
): KeybindingCommand | null {
  const platform = resolvePlatform(options);
  const context = resolveContext(options);

  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];
    if (!binding) continue;
    if (!matchesWhenClause(binding.whenAst, context)) continue;
    if (
      !T3Shared.KeybindingMatching.matchesKeybindingShortcut(
        event,
        shortcutForContext(binding, context),
        platform,
        options?.keyboardLayoutMap,
        allowDottedIFallback,
      )
    )
      continue;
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

/** Mod+B, Mod+I and Mod+E, the mark chords rich-text composers conventionally bind. */
export function isRichTextFormattingShortcut(input: ShortcutInput): boolean {
  const event = shortcutEventLike(input);
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return false;
  const keys = T3Shared.KeybindingMatching.resolveEventKeys(event);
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
