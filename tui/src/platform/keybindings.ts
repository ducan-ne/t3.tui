import type { Key } from "tui";
import {
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
} from "../t3-bridge/index.ts";
import { T3Shared, T3State } from "../t3-bridge/index.ts";
import {
  defaultShortcutPlatform,
  evaluateWhenNode,
  formatShortcutKeyLabel,
  resolveShortcutCommand,
  shortcutEventFromTuiKey,
  type ShortcutInput,
  type ShortcutKeyboardLayoutMap,
  type ShortcutMatchContext,
} from "../composer/keybindings.ts";
import type { TuiAppActions, TuiAppState } from "../ui/types.ts";
import {
  allKeybindingCommands,
  isTuiOnlyKeybindingCommand,
  keybindingCommandLabel,
  shortcutTypeableInTerminal,
  type TuiKeybindingCommand,
} from "./keybindingCommands.ts";
import { hasDispatchHandler, installAppCommandScopes, invokeTuiKeybindingCommand, isSurfaceOwnedCommand } from "./keybindingHandlers.ts";
import { shortcuts, type CommandHandler, type DrawnFrame } from "./shortcutDispatcher.ts";
import { liveKeyFocus } from "./keyFocus.ts";
import { effectiveKeymap, tuiKeymapLayer, tuiKeymapOverrides, upstreamKeymap } from "./tuiKeymap.ts";

export { invokeTuiKeybindingCommand } from "./keybindingHandlers.ts";
export type { TuiKeybindingCommand } from "./keybindingCommands.ts";

export interface TuiKeybindingResolutionContext {
  readonly platform?: string;
  readonly keyboardLayoutMap?: ShortcutKeyboardLayoutMap;
  readonly context?: Partial<ShortcutMatchContext>;
  readonly treatCtrlAsModOnMac?: boolean;
  readonly terminalFocus?: boolean;
  readonly terminalOpen?: boolean;
  readonly previewFocus?: boolean;
  readonly previewOpen?: boolean;
  readonly isWeb?: boolean;
  readonly isDesktop?: boolean;
  readonly editableFocus?: boolean;
  readonly [key: string]: unknown;
}

/** Upstream defaults overridden by the server's resolved keybindings, then the TUI layer (defaults and `keybindings.json`). */
export function effectiveTuiKeybindings(
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
): ResolvedKeybindingsConfig {
  return effectiveKeymap(resolvedKeybindings);
}

function resolvePlatform(context: TuiKeybindingResolutionContext | undefined): string {
  return context?.platform ?? defaultShortcutPlatform();
}

const NON_CONTEXT_KEYS = new Set(["platform", "keyboardLayoutMap", "context", "treatCtrlAsModOnMac"]);

/** The when-clause values the caller gave: `context`, then the flat boolean keys. */
function explicitContext(context: TuiKeybindingResolutionContext | undefined): Partial<ShortcutMatchContext> {
  const flat: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(context ?? {})) {
    if (!NON_CONTEXT_KEYS.has(key) && typeof value === "boolean") flat[key] = value;
  }
  return { ...context?.context, ...flat };
}

/**
 * Every context key an upstream binding uses. `isDesktop` is true because no browser owns
 * `mod+digit`; `isWeb`, `previewFocus` and `previewOpen` are false because the TUI has no web
 * page or preview surface.
 */
function resolveWhenContext(
  context: TuiKeybindingResolutionContext | undefined,
  platform: string,
): ShortcutMatchContext {
  return {
    composerEmpty: false,
    composerFocus: false,
    draftThreadRoute: false,
    editableFocus: false,
    isDesktop: true,
    isMac: T3Shared.KeybindingMatching.isMacPlatform(platform),
    isWeb: false,
    modelPickerOpen: false,
    previewFocus: false,
    previewOpen: false,
    rightPanelOpen: false,
    terminalFocus: false,
    terminalOpen: false,
    turnRunning: false,
    usagePageOpen: false,
    ...explicitContext(context),
  };
}

/** Which surface held focus when the last frame drew; the default is unknown, which counts as the composer. */
export type TuiKeyFocus = Pick<typeof liveKeyFocus, "focused" | "modelPickerOpen">;

const UNKNOWN_FOCUS: TuiKeyFocus = { focused: "", modelPickerOpen: false };

/** The when-clause context for `state`, from what the TUI is showing and which surface holds focus. */
export function tuiKeybindingContext(state: TuiAppState, focus: TuiKeyFocus = UNKNOWN_FOCUS): Partial<ShortcutMatchContext> {
  const terminalOpen = state.terminalDrawerVisible === true;
  const focused = focus.focused;
  const terminalFocus = terminalOpen && focused.startsWith("t3-terminal");
  const noModal = state.modal.kind === "none";
  // Before the first frame (and in headless handlers) focus is unknown: the composer owns it.
  const composerFocus = noModal && !terminalFocus && (focused === "" || /^(t3-)?composer/.test(focused));
  return {
    composerEmpty: T3State.ComposerShortcutContext.composerShortcutEmpty({
      editingQueuedMessage: state.queuedRunEdit != null,
      pendingQuestion: state.pendingUserInput != null,
      hasNonPromptContent: (state.composerAttachments?.length ?? 0) > 0,
      preparingImages: false,
      pendingDraftWork: false,
      dictating: false,
      prompt: state.composerDraft,
    }),
    composerFocus,
    draftThreadRoute: state.activeThreadId === null && state.activeDraft != null,
    // A new undo notice owns the undo chord inside a text field until another key is pressed (web `AppSidebarLayout`).
    editableFocus:
      (composerFocus || !noModal || /field|input/.test(focused)) &&
      !(state.sidebarVisible && state.threadUndoNotice?.claimsShortcut === true),
    modelPickerOpen: focus.modelPickerOpen,
    rightPanelOpen: state.diffDrawerVisible,
    terminalFocus,
    terminalOpen,
    turnRunning: state.activeRunActive === true,
    usagePageOpen: state.activeView === "usage",
  };
}

function isReleased(input: ShortcutInput): boolean {
  return "name" in input && "base" in input && "text" in input ? input.event === "release" : input.type === "keyup";
}

/** The command a key resolves to over the effective keymap, through the one shared resolver. */
export function resolveTuiKeybindingCommand(
  key: ShortcutInput,
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
  context?: TuiKeybindingResolutionContext,
  matchCommand?: (command: TuiKeybindingCommand) => boolean,
): TuiKeybindingCommand | null {
  if (isReleased(key)) return null;
  const platform = resolvePlatform(context);
  return resolveShortcutCommand(key, effectiveTuiKeybindings(resolvedKeybindings), {
    platform,
    ...(context?.keyboardLayoutMap === undefined ? {} : { keyboardLayoutMap: context.keyboardLayoutMap }),
    ...(context?.treatCtrlAsModOnMac === undefined ? {} : { treatCtrlAsModOnMac: context.treatCtrlAsModOnMac }),
    context: resolveWhenContext(context, platform),
    ...(matchCommand === undefined ? {} : { matchCommand }),
  }) as TuiKeybindingCommand | null;
}

const RECORDED_NAMED_KEYS = new Set([
  "enter", "tab", "backspace", "delete", "insert", "home", "end", "pageup", "pagedown", "arrowup", "arrowdown", "arrowleft", "arrowright",
]);

/**
 * The chord web's recorder (`keybindingFromKeyboardEvent`) writes for a pressed key, read as the
 * shortcut event bindings match against, so Ctrl is recorded as `mod` (`mod+alt+j`). Null for a
 * modifier alone or a key no chord can name.
 */
export function shortcutInputFromKey(key: Key, platform = defaultShortcutPlatform()): string | null {
  const event = shortcutEventFromTuiKey(key, { platform, treatCtrlAsModOnMac: true });
  const name = event.key.toLowerCase();
  const token = name === " " ? "space" : name === "escape" ? "esc" : name;
  if (token.length !== 1 && token !== "space" && token !== "esc" && !/^f\d{1,2}$/.test(token) && !RECORDED_NAMED_KEYS.has(token)) return null;
  const primary = T3Shared.KeybindingMatching.isMacPlatform(platform)
    ? [event.metaKey && "mod", event.ctrlKey && "ctrl"]
    : [event.ctrlKey && "mod", event.metaKey && "meta"];
  return [...primary, event.altKey && "alt", event.shiftKey && "shift", token].filter(Boolean).join("+");
}

export function shortcutToKeybindingParts(shortcut: KeybindingShortcut): readonly string[] {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("mod");
  if (shortcut.metaKey) parts.push("meta");
  if (shortcut.ctrlKey) parts.push("ctrl");
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(shortcut.key === " " ? "space" : shortcut.key === "escape" ? "esc" : shortcut.key);
  return parts;
}

export function shortcutToKeybindingInput(shortcut: KeybindingShortcut): string {
  return shortcutToKeybindingParts(shortcut).join("+");
}

function wrapWhenExpression(node: KeybindingWhenNode): string {
  if (node.type === "identifier" || node.type === "not") return whenAstToExpression(node);
  return `(${whenAstToExpression(node)})`;
}

export function whenAstToExpression(node: KeybindingWhenNode | undefined): string {
  if (!node) return "";
  switch (node.type) {
    case "identifier":
      return node.name;
    case "not":
      return `!${wrapWhenExpression(node.node)}`;
    case "and":
      return `${wrapWhenExpression(node.left)} && ${wrapWhenExpression(node.right)}`;
    case "or":
      return `${wrapWhenExpression(node.left)} || ${wrapWhenExpression(node.right)}`;
  }
}

/** A terminal's label for a chord: `mod` is Ctrl, because a terminal has no Cmd. */
export function formatTuiShortcutLabel(shortcut: KeybindingShortcut): string {
  const parts: string[] = [];
  if (shortcut.modKey || shortcut.ctrlKey) parts.push("Ctrl");
  if (shortcut.altKey) parts.push("Alt");
  if (shortcut.shiftKey) parts.push("Shift");
  if (shortcut.metaKey) parts.push("Meta");
  parts.push(formatShortcutKeyLabel(shortcut.key));
  return parts.join("+");
}

export interface TuiKeybindingChord {
  readonly key: string;
  readonly when: string;
  readonly label: string;
  /** Whether every terminal can deliver the chord. */
  readonly typeable: boolean;
}

export type TuiServerChordSource = "Default" | "Custom" | "Project" | "Unbound" | "TUI only";
export type TuiTerminalChordSource = "TUI default" | "Custom" | "Server" | "None";

export interface TuiKeybindingTableRow {
  /** The command id: one row per command. */
  readonly id: string;
  readonly command: TuiKeybindingCommand;
  readonly label: string;
  /** The server's chord(s) for the command, edited through the server's keybinding RPCs. `null` for TUI-only commands. */
  readonly server: TuiKeybindingChord | null;
  /** The first server chord's key and when-clause: the `replace`/remove target of a server edit. */
  readonly key: string;
  readonly when: string;
  readonly serverSource: TuiServerChordSource;
  /** The chord typed in a terminal, edited through the TUI's `keybindings.json`. `null` when the command has none. */
  readonly terminal: TuiKeybindingChord | null;
  readonly terminalSource: TuiTerminalChordSource;
  /** The server chord cannot be typed in a terminal and no terminal chord replaces it: reach the command from the palette. */
  readonly paletteOnly: boolean;
}

function chordOf(binding: ResolvedKeybindingRule): TuiKeybindingChord {
  return {
    key: shortcutToKeybindingInput(binding.shortcut),
    when: whenAstToExpression(binding.whenAst),
    label: formatTuiShortcutLabel(binding.shortcut),
    typeable: shortcutTypeableInTerminal(binding.shortcut),
  };
}

function sameChords(left: readonly ResolvedKeybindingRule[], right: readonly ResolvedKeybindingRule[]): boolean {
  const signature = (binding: ResolvedKeybindingRule) =>
    `${shortcutToKeybindingInput(binding.shortcut)}\u0000${whenAstToExpression(binding.whenAst)}`;
  const leftSignatures = left.map(signature).toSorted();
  const rightSignatures = right.map(signature).toSorted();
  return leftSignatures.length === rightSignatures.length && leftSignatures.every((value, index) => value === rightSignatures[index]);
}

function joinChords(chords: readonly TuiKeybindingChord[]): TuiKeybindingChord | null {
  const first = chords[0];
  if (!first) return null;
  return {
    ...first,
    label: chords.map((chord) => chord.label).join(" / "),
    typeable: chords.some((chord) => chord.typeable),
  };
}

function buildRow(command: TuiKeybindingCommand, server: ResolvedKeybindingsConfig): TuiKeybindingTableRow {
  const tuiOnly = isTuiOnlyKeybindingCommand(command);
  const serverRules = tuiOnly ? [] : server.filter((binding) => binding.command === command);
  const defaultRules = T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS.filter((binding) => binding.command === command);
  const serverChords = serverRules.map(chordOf);
  const serverSource: TuiServerChordSource = tuiOnly
    ? "TUI only"
    : serverRules.length === 0
      ? "Unbound"
      : command.startsWith("script.")
        ? "Project"
        : sameChords(serverRules, defaultRules)
          ? "Default"
          : "Custom";

  const layerRules = tuiKeymapLayer().filter((binding) => binding.command === command);
  const layerChords = layerRules.map(chordOf);
  const layerChord = layerChords.find((chord) => chord.typeable) ?? layerChords[0];
  const overridden = tuiKeymapOverrides().some((rule) => rule.command === command);
  const serverTypeable = serverChords.find((chord) => chord.typeable);
  // The user's own terminal chord wins; otherwise a server chord a terminal can type, then the shipped TUI chord.
  const useLayer = layerChord !== undefined && (overridden || serverTypeable === undefined);
  const terminal = useLayer ? layerChord : serverTypeable ?? null;
  const terminalSource: TuiTerminalChordSource = useLayer
    ? overridden ? "Custom" : "TUI default"
    : serverTypeable !== undefined ? "Server" : "None";

  return {
    id: command,
    command,
    label: keybindingCommandLabel(command),
    server: joinChords(serverChords),
    key: serverChords[0]?.key ?? "",
    when: serverChords[0]?.when ?? "",
    serverSource,
    terminal,
    terminalSource,
    paletteOnly: terminal === null,
  };
}

const CORE_COMMAND_PRIORITY: Readonly<Record<string, number>> = {
  "commandPalette.toggle": 0,
  "sidebar.toggle": 1,
  "diff.toggle": 2,
  "terminal.toggle": 3,
  "tui.settings.toggle": 4,
  "chat.new": 5,
  "thread.stop": 6,
  "tui.connection.reconnect": 7,
  "thread.previous": 8,
  "thread.next": 9,
  "modelPicker.toggle": 10,
};

/** One row per command (upstream, TUI-only and bound project scripts), core commands first, then by label. */
export function buildTuiKeybindingRows(
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
): readonly TuiKeybindingTableRow[] {
  const server = upstreamKeymap(resolvedKeybindings);
  return allKeybindingCommands(server)
    .map((command) => buildRow(command, server))
    .toSorted(
      (left, right) =>
        (CORE_COMMAND_PRIORITY[left.command] ?? 100) - (CORE_COMMAND_PRIORITY[right.command] ?? 100) ||
        left.label.localeCompare(right.label),
    );
}

/** The chord to show next to a command: its terminal chord, else a server chord a terminal can type. */
export function tuiCommandChordLabel(
  command: TuiKeybindingCommand,
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
): string | null {
  return buildRow(command, upstreamKeymap(resolvedKeybindings)).terminal?.label ?? null;
}

export type TuiCommandAvailability =
  /** A handler dispatches it and one of its when-clauses holds. */
  | "runnable"
  /** Handled, but every when-clause fails right now. */
  | "when-clause"
  /** Handled where the input lives (composer, model picker, thread find): use its key. */
  | "key-only"
  /** No TUI handler: the feature does not exist in the TUI. */
  | "unsupported";

/** Whether the palette can run `command` now. When-clauses are read with the composer focused, as the palette closes on run. */
export function tuiCommandAvailability(command: TuiKeybindingCommand, state: TuiAppState): TuiCommandAvailability {
  if (!hasDispatchHandler(command)) return isSurfaceOwnedCommand(command) ? "key-only" : "unsupported";
  const bindings = effectiveTuiKeybindings(state.resolvedKeybindings).filter((binding) => binding.command === command);
  if (bindings.length === 0) return "runnable";
  const context = resolveWhenContext(
    { context: tuiKeybindingContext({ ...state, modal: { kind: "none" } }) },
    defaultShortcutPlatform(),
  );
  return bindings.some((binding) => binding.whenAst === undefined || evaluateWhenNode(binding.whenAst, context))
    ? "runnable"
    : "when-clause";
}

/** Whether the keybinding editor is recording a chord: the recorder takes every key then. */
function isRecordingKeybinding(state: TuiAppState): boolean {
  return state.modal.kind === "keybinding-editor" && state.modal.session.draft.isRecording;
}

/**
 * The TUI's own keys, no web command: Esc closes a modal and Alt+arrows resize the panes. It is the
 * oldest app-wide scope, so a command bound to the same key wins.
 */
function tuiOnlyKeys(getState: () => TuiAppState, getActions: () => TuiAppActions): CommandHandler {
  return (key) => {
    const state = getState();
    const actions = getActions();
    if (key.name === "escape" && state.modal.kind !== "none") {
      actions.setModal({ kind: "none" });
      return true;
    }
    if (key.alt && !key.ctrl && !key.shift && (key.name === "left" || key.name === "right")) {
      const current = state.sidebarWidth ?? 28;
      actions.resizeSidebar?.(current + (key.name === "right" ? 3 : -3));
      return true;
    }
    if (key.alt && key.shift && !key.ctrl && (key.name === "left" || key.name === "right")) {
      const current = state.diffDrawerWidth ?? 48;
      actions.resizeDiffDrawer?.(current + (key.name === "left" ? 4 : -4));
      return true;
    }
    return false;
  };
}

const MODIFIER_KEY_NAMES = new Set(["shift", "ctrl", "alt", "meta", "super"]);

/**
 * Web's `registerThreadUndoCommands`: a capture scope, so the chord reaches the notice before the composer's own undo
 * takes it. A held chord undoes once (its repeats are consumed), and any other key hands the chord back to text fields.
 */
function installThreadUndoScope(getState: () => TuiAppState, getActions: () => TuiAppActions): void {
  let held = false;
  const isUndoChord = (key: Key) =>
    resolveTuiKeybindingCommand(key, getState().resolvedKeybindings, undefined, (command) => command === "thread.undo") !== null;
  shortcuts.registerCommands(
    {
      "thread.undo": (key) => {
        if (key.event === "repeat") return held;
        held = invokeTuiKeybindingCommand("thread.undo", getState(), getActions());
        return held;
      },
    },
    {
      capture: true,
      onKeyDown: (key) => {
        if (key.event === "repeat") return false;
        held = false;
        if (!MODIFIER_KEY_NAMES.has(key.name) && !isUndoChord(key)) getActions().releaseThreadUndoShortcut?.();
        return false;
      },
    },
  );
}

/**
 * Bootstraps the app's shortcuts: configures the dispatcher with the effective keymap and the when-clause
 * context of the state and the last drawn frame's focus (`readFocus`, the live app passes `() => liveKeyFocus`),
 * and registers the app-wide scopes. Returns the app's `keys` handler, which runs the capture scopes, then
 * the global scopes and the observers, for the keys no focused part and no dialog took. A later call replaces
 * the earlier bootstrap.
 */
export function createKeybindingAwareGlobalHandler(
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
  options: TuiKeybindingResolutionContext = {},
  readFocus?: () => TuiKeyFocus,
): (key: Key, frame?: DrawnFrame) => boolean {
  shortcuts.configure({
    keybindings: () => effectiveTuiKeybindings(getState().resolvedKeybindings),
    context: () => ({ ...tuiKeybindingContext(getState(), readFocus?.()), ...explicitContext(options) }),
    platform: resolvePlatform(options),
    ...(options.keyboardLayoutMap === undefined ? {} : { keyboardLayoutMap: options.keyboardLayoutMap }),
    ...(options.treatCtrlAsModOnMac === undefined ? {} : { treatCtrlAsModOnMac: options.treatCtrlAsModOnMac }),
    recording: () => isRecordingKeybinding(getState()),
  });
  shortcuts.registerCommands({}, { onKeyDown: tuiOnlyKeys(getState, getActions) });
  installAppCommandScopes(shortcuts, getState, getActions);
  installThreadUndoScope(getState, getActions);
  return (key, frame) => shortcuts.capture(key, frame) || shortcuts.dispatch(key, frame);
}
