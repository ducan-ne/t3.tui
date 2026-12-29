import * as Schema from "effect/Schema";
import {
  KeybindingCommand as KeybindingCommandSchema,
  MAX_SCRIPT_ID_LENGTH,
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  STATIC_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type KeybindingShortcut,
} from "../t3-bridge/index.ts";

/** Commands that exist only in the TUI. Everything upstream has uses the upstream id. */
export const TUI_ONLY_KEYBINDING_COMMANDS = [
  "tui.settings.toggle",
  "tui.connection.reconnect",
  "tui.view.threads",
  "tui.view.pullRequests",
  "tui.view.issues",
  "tui.view.workflows",
  "tui.composer.attachFile",
  "tui.composer.attachFolder",
  "tui.composer.pasteAttachment",
  "tui.composer.pasteAsText",
  "tui.composer.showAttachments",
] as const;
export type TuiOnlyKeybindingCommand = (typeof TUI_ONLY_KEYBINDING_COMMANDS)[number];
export type TuiKeybindingCommand = KeybindingCommand | TuiOnlyKeybindingCommand;

const TUI_ONLY_COMMAND_SET: ReadonlySet<string> = new Set(TUI_ONLY_KEYBINDING_COMMANDS);

export function isTuiOnlyKeybindingCommand(command: string): command is TuiOnlyKeybindingCommand {
  return TUI_ONLY_COMMAND_SET.has(command);
}

export const isUpstreamKeybindingCommand = Schema.is(KeybindingCommandSchema);

export function isTuiKeybindingCommand(command: string): command is TuiKeybindingCommand {
  return isTuiOnlyKeybindingCommand(command) || isUpstreamKeybindingCommand(command);
}

type JumpCommand =
  | (typeof THREAD_JUMP_KEYBINDING_COMMANDS)[number]
  | (typeof MODEL_PICKER_JUMP_KEYBINDING_COMMANDS)[number];

/**
 * Mirror of `COMMAND_LABELS`, `USAGE_COMMAND_LABELS` and `LATE_COMMAND_LABELS` in
 * `apps/web/src/components/settings/KeybindingsSettings.logic.ts`. The TUI cannot import apps code;
 * the `Record` type fails to compile, and keymapCommands.test.ts fails, when upstream adds a command.
 */
const COMMAND_LABELS: Readonly<Record<Exclude<(typeof STATIC_KEYBINDING_COMMANDS)[number], JumpCommand>, string>> = {
  "workspace.focusNext": "Focus Next Workspace Area",
  "workspace.focusPrevious": "Focus Previous Workspace Area",
  "composer.sendAlternate": "Composer: Opposite Queue or Steer Action",
  "composer.sendBackground": "Composer: Start in Background",
  "composer.sendAndNewThread": "Composer: Send and Start New Thread",
  "composer.sendAndNextThread": "Composer: Send and Go to Next Thread",
  "composer.dictation": "Composer: Start or Finish Dictation",
  "thread.steerQueuedMessage": "Queue: Send First Queued Message",
  "thread.editQueuedMessage": "Queue: Edit Last Queued Message",
  "thread.recent.next": "Recent Threads: Next",
  "thread.recent.previous": "Recent Threads: Previous",
  "thread.previousTurn": "Thread: Previous Turn",
  "thread.nextTurn": "Thread: Next Turn",
  "thread.toggleRead": "Thread: Toggle Read/Unread",
  "thread.popout": "Thread: Pop Out into Window",
  "chat.citeSelection": "Chat: Cite Selection",
  "thread.copyReference": "Copy Link: Right Panel or Thread",
  "sidebar.toggle": "Sidebar: Toggle",
  "navigation.back": "Navigation: Back",
  "navigation.forward": "Navigation: Forward",
  "terminal.toggle": "Terminal: Toggle",
  "terminal.split": "Terminal: Split",
  "terminal.splitVertical": "Terminal: Split Vertical",
  "terminal.new": "Terminal: New",
  "terminal.close": "Terminal: Close",
  "terminal.previous": "Terminal: Previous",
  "terminal.next": "Terminal: Next",
  "rightPanel.toggle": "Right Panel: Toggle",
  "rightPanel.new": "Right Panel: New",
  "threadPanel.toggle": "Thread Panel: Toggle",
  "rightPanel.toggleMaximized": "Right Panel: Toggle Maximized",
  "rightPanel.close": "Right Panel: Close",
  "pullRequest.copyNumber": "Pull Request: Copy Number",
  "diff.toggle": "Diff: Toggle",
  "preview.toggle": "Preview: Toggle",
  "preview.refresh": "Preview: Refresh",
  "preview.zoomIn": "Preview: Zoom In",
  "preview.zoomOut": "Preview: Zoom Out",
  "preview.resetZoom": "Preview: Reset Zoom",
  "commandPalette.toggle": "Command Palette: Toggle",
  "filePicker.toggle": "File Picker: Toggle",
  "projectSearch.toggle": "Project Search: Toggle",
  "usage.open": "Usage: Toggle",
  "theme.select": "Theme: Select",
  "appearance.cycle": "Appearance: Cycle",
  "themeEditor.toggle": "Theme Editor: Toggle",
  "composer.stash": "Composer: Stash",
  "composer.host": "Composer: Host",
  "composer.cycleHost": "Composer: Cycle Host",
  "composer.effort": "Composer: Effort",
  "composer.increaseEffort": "Composer: Increase Effort",
  "composer.decreaseEffort": "Composer: Decrease Effort",
  "composer.mode": "Composer: Mode",
  "composer.workspace": "Composer: Workspace",
  "composer.previousWorktree": "Composer: Previous Worktree",
  "composer.branch": "Composer: Branch",
  "chat.new": "Chat: New",
  "chat.newLocal": "Chat: New Local",
  "chat.newWithoutProject": "Chat: New Without Project",
  "chat.find": "Chat: Find",
  "editor.openFavorite": "Editor: Open Favorite",
  "modelPicker.toggle": "Model Picker: Toggle",
  "modelPicker.previousProvider": "Model Picker: Previous Provider",
  "modelPicker.nextProvider": "Model Picker: Next Provider",
  "thread.stop": "Thread: Stop",
  "thread.previous": "Thread: Previous",
  "thread.next": "Thread: Next",
  "thread.settle": "Thread: Settle",
  "thread.pin": "Thread: Pin",
  "thread.regenerateTitle": "Thread: Regenerate Title",
  "thread.undo": "Thread: Undo",
  "usage.cost": "Usage: Cost",
  "usage.tokens": "Usage: Tokens",
  "usage.limits": "Usage: Limits",
  "usage.period.day": "Usage: Period: Past 24h",
  "usage.period.week": "Usage: Period: 7 days",
  "usage.period.month": "Usage: Period: 30 days",
  "usage.period.quarter": "Usage: Period: 90 days",
  "view.reopenClosed": "Reopen Closed Tab",
  "preview.focusUrl": "Preview: Focus URL",
  "preview.find": "Preview: Find on Page",
};

const TUI_ONLY_LABELS: Readonly<Record<TuiOnlyKeybindingCommand, string>> = {
  "tui.settings.toggle": "TUI: Settings",
  "tui.connection.reconnect": "TUI: Reconnect to Server",
  "tui.view.threads": "TUI: Threads View",
  "tui.view.pullRequests": "TUI: Pull Requests View",
  "tui.view.issues": "TUI: Issues View",
  "tui.view.workflows": "TUI: Workflows View",
  "tui.composer.attachFile": "Composer: Attach File",
  "tui.composer.attachFolder": "Composer: Attach Folder",
  "tui.composer.pasteAttachment": "Composer: Paste Image From Clipboard",
  "tui.composer.pasteAsText": "Composer: Paste as Text",
  "tui.composer.showAttachments": "Composer: Show All Attachments",
};

function titleCaseCommandSegment(segment: string): string {
  const words: string[] = [];
  for (const part of segment.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[-_\s]+/)) {
    if (part.length > 0) words.push(part.slice(0, 1).toUpperCase() + part.slice(1));
  }
  return words.join(" ");
}

export function keybindingCommandLabel(command: string): string {
  const label = (COMMAND_LABELS as Readonly<Record<string, string>>)[command];
  if (label !== undefined) return label;
  if (isTuiOnlyKeybindingCommand(command)) return TUI_ONLY_LABELS[command];
  if (command.startsWith("thread.jump.")) return `Thread: Jump: ${command.slice("thread.jump.".length)}`;
  if (command.startsWith("modelPicker.jump.")) return `Model Picker: Jump: ${command.slice("modelPicker.jump.".length)}`;
  if (command.startsWith("script.") && command.endsWith(".run")) {
    return `Run Script: ${titleCaseCommandSegment(command.slice("script.".length, -".run".length))}`;
  }
  return command.split(".").map(titleCaseCommandSegment).join(": ");
}

/** Every command the palette and the keybindings page list: upstream's static commands, the TUI-only ones, and the project scripts bound in `keymap`. */
export function allKeybindingCommands(keymap: ReadonlyArray<{ readonly command: string }> = []): readonly TuiKeybindingCommand[] {
  const scripts = new Set<string>();
  for (const binding of keymap) {
    if (projectScriptIdFromCommand(binding.command) !== null) scripts.add(binding.command);
  }
  return [...STATIC_KEYBINDING_COMMANDS, ...TUI_ONLY_KEYBINDING_COMMANDS, ...scripts] as TuiKeybindingCommand[];
}

export function projectScriptIdFromCommand(command: string): string | null {
  if (!command.startsWith("script.") || !command.endsWith(".run")) return null;
  const id = command.slice("script.".length, -".run".length);
  return /^[a-z0-9][a-z0-9-]*$/.test(id) && id.length <= MAX_SCRIPT_ID_LENGTH ? id : null;
}

const NAVIGATION_KEYS = /^(arrow(up|down|left|right)|home|end|pageup|pagedown|insert|delete|f(?:[1-9]|1[0-2]))$/;
// Control letters a terminal shares with another key: Backspace, Tab, Enter.
const CONTROL_LETTERS_SHARED_WITH_OTHER_KEYS = new Set(["h", "i", "j", "m"]);

/**
 * Whether every terminal can deliver the chord. A terminal has no Cmd key (so `mod` means Ctrl),
 * sends Ctrl only with letters and navigation keys, and merges Ctrl+Shift+letter, Ctrl+digit,
 * Ctrl+Enter and Ctrl+I/H/J/M with plain keys unless it speaks the kitty keyboard protocol.
 * A chord that fails this still matches when the terminal does deliver it.
 */
export function shortcutTypeableInTerminal(shortcut: KeybindingShortcut): boolean {
  if (shortcut.metaKey) return false;
  const key = shortcut.key.toLowerCase();
  if (shortcut.ctrlKey || shortcut.modKey) {
    if (NAVIGATION_KEYS.test(key)) return true;
    if (!/^[a-z]$/.test(key) || shortcut.shiftKey) return false;
    return shortcut.altKey || !CONTROL_LETTERS_SHARED_WITH_OTHER_KEYS.has(key);
  }
  return !(key === "enter" && shortcut.shiftKey);
}
