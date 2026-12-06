import type { Key } from "tui";
import {
  MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
  THREAD_JUMP_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type KeybindingShortcut,
  type KeybindingWhenNode,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
} from "../t3-bridge/index.ts";
import { T3Shared } from "../t3-bridge/index.ts";
import {
  defaultShortcutPlatform,
  formatShortcutKeyLabel,
  modelPickerJumpIndexFromCommand,
  shortcutEventFromTuiKey,
  shortcutEventLike,
  threadJumpIndexFromCommand,
  type ShortcutInput,
  type ShortcutKeyboardLayoutMap,
  type ShortcutMatchContext,
} from "../composer/keybindings.ts";
import type { TuiAppActions, TuiAppState, WorkspaceViewKind } from "../ui/types.ts";
import { invokeComposerCommand } from "../composer/controlsBar.ts";
import { composerModelOptionControls, stepComposerModelOptionControl, type ComposerModelPickerOption } from "../composer/modelPicker.ts";

/** Workspace views the TUI binds to `Alt+1`..`Alt+5` (T3 Code web has no such shortcut). */
export const TUI_WORKSPACE_VIEW_COMMANDS = {
  "view.threads": "threads",
  "view.pullRequests": "pull-requests",
  "view.issues": "issues",
  "view.usage": "usage",
  "view.workflows": "workflows",
} as const satisfies Record<string, WorkspaceViewKind>;

export type TuiOnlyKeybindingCommand =
  | "settings.toggle"
  | "connection.reconnect"
  | keyof typeof TUI_WORKSPACE_VIEW_COMMANDS;
export type TuiKeybindingCommand = KeybindingCommand | TuiOnlyKeybindingCommand;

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

const TUI_ONLY_COMMANDS = new Set<TuiOnlyKeybindingCommand>([
  "settings.toggle",
  "connection.reconnect",
  ...(Object.keys(TUI_WORKSPACE_VIEW_COMMANDS) as (keyof typeof TUI_WORKSPACE_VIEW_COMMANDS)[]),
]);

function compileTuiRule(
  key: string,
  command: TuiKeybindingCommand,
  when?: string,
): ResolvedKeybindingRule {
  const rule = T3Shared.Keybindings.compileResolvedKeybindingRule({
    key,
    command: command as KeybindingCommand,
    ...(when === undefined ? {} : { when }),
  });
  if (!rule) throw new Error(`invalid TUI fallback keybinding: ${key}`);
  return rule;
}

export const TUI_FALLBACK_KEYBINDINGS = Object.freeze([
  compileTuiRule("mod+k", "commandPalette.toggle", "!terminalFocus"),
  compileTuiRule("mod+b", "sidebar.toggle"),
  compileTuiRule("mod+d", "diff.toggle", "!terminalFocus"),
  compileTuiRule("mod+j", "terminal.toggle"),
  compileTuiRule("mod+n", "chat.new", "!terminalFocus"),
  compileTuiRule("mod+shift+o", "chat.new", "!terminalFocus"),
  compileTuiRule("mod+shift+n", "chat.newLocal", "!terminalFocus"),
  compileTuiRule("mod+.", "thread.stop"),
  compileTuiRule("mod+r", "connection.reconnect"),
  compileTuiRule("mod+,", "settings.toggle"),
  compileTuiRule("alt+1", "view.threads"),
  compileTuiRule("alt+2", "view.pullRequests"),
  compileTuiRule("alt+3", "view.issues"),
  compileTuiRule("alt+4", "view.usage"),
  compileTuiRule("alt+5", "view.workflows"),
]) as ResolvedKeybindingsConfig;

function commandsIn(config: ResolvedKeybindingsConfig): Set<string> {
  return new Set(config.map((binding) => String(binding.command)));
}

export function effectiveTuiKeybindings(
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
): ResolvedKeybindingsConfig {
  const server = resolvedKeybindings ?? [];
  const serverCovered = commandsIn(server);
  const covered = new Set(serverCovered);
  const additions: ResolvedKeybindingRule[] = [];

  for (const binding of TUI_FALLBACK_KEYBINDINGS) {
    const command = String(binding.command);
    if (TUI_ONLY_COMMANDS.has(command as TuiOnlyKeybindingCommand) || !serverCovered.has(command)) {
      additions.push(binding);
      covered.add(command);
    }
  }

  const uncoveredDefaultCommands = new Set(
    T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS.map((binding) => String(binding.command)).filter(
      (command) => !covered.has(command),
    ),
  );
  for (const binding of T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS) {
    if (uncoveredDefaultCommands.has(String(binding.command))) additions.push(binding);
  }

  return [...additions, ...server] as ResolvedKeybindingsConfig;
}

function resolvePlatform(context: TuiKeybindingResolutionContext | undefined): string {
  return context?.platform ?? defaultShortcutPlatform();
}

function resolveWhenContext(
  context: TuiKeybindingResolutionContext | undefined,
  platform: string,
): ShortcutMatchContext {
  const outerContext: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(context ?? {})) {
    if (
      key !== "platform" &&
      key !== "keyboardLayoutMap" &&
      key !== "context" &&
      key !== "treatCtrlAsModOnMac" &&
      typeof value === "boolean"
    ) {
      outerContext[key] = value;
    }
  }
  return {
    terminalFocus: false,
    terminalOpen: false,
    previewFocus: false,
    previewOpen: false,
    isWeb: false,
    isDesktop: true,
    editableFocus: false,
    isMac: T3Shared.KeybindingMatching.isMacPlatform(platform),
    ...context?.context,
    ...outerContext,
  };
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

function isTuiKey(input: ShortcutInput): input is Key {
  return "name" in input && "base" in input && "text" in input;
}

function candidateEvents(
  input: ShortcutInput,
  platform: string,
  treatCtrlAsModOnMac = true,
): readonly [event: ReturnType<typeof shortcutEventLike>, fallback: ReturnType<typeof shortcutEventLike> | null] {
  if (!isTuiKey(input)) return [input, null];
  const literal = shortcutEventFromTuiKey(input, {
    platform,
    treatCtrlAsModOnMac: false,
  });
  if (!treatCtrlAsModOnMac) return [literal, null];
  const terminalAsMod = shortcutEventFromTuiKey(input, {
    platform,
    treatCtrlAsModOnMac: true,
  });
  return [
    terminalAsMod,
    terminalAsMod.ctrlKey === literal.ctrlKey && terminalAsMod.metaKey === literal.metaKey ? null : literal,
  ];
}

export function resolveTuiKeybindingCommand(
  key: ShortcutInput,
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
  context?: TuiKeybindingResolutionContext,
): TuiKeybindingCommand | null {
  if (isTuiKey(key) ? key.event === "release" : key.type === "keyup") return null;
  const platform = resolvePlatform(context);
  const whenContext = resolveWhenContext(context, platform);
  const [event, literalEvent] = candidateEvents(key, platform, context?.treatCtrlAsModOnMac ?? true);
  const config = effectiveTuiKeybindings(resolvedKeybindings);

  for (let index = config.length - 1; index >= 0; index -= 1) {
    const binding = config[index];
    if (!binding) continue;
    if (binding.whenAst && !evaluateWhenNode(binding.whenAst, whenContext)) continue;
    const matches =
      T3Shared.KeybindingMatching.matchesKeybindingShortcut(
        event,
        binding.shortcut,
        platform,
        context?.keyboardLayoutMap,
      ) ||
      (literalEvent !== null &&
        T3Shared.KeybindingMatching.matchesKeybindingShortcut(
          literalEvent,
          binding.shortcut,
          platform,
          context?.keyboardLayoutMap,
        ));
    if (matches) return binding.command as TuiKeybindingCommand;
  }
  return null;
}

export function shortcutToKeybindingInput(shortcut: KeybindingShortcut): string {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("mod");
  if (shortcut.metaKey) parts.push("meta");
  if (shortcut.ctrlKey) parts.push("ctrl");
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(shortcut.key === " " ? "space" : shortcut.key === "escape" ? "esc" : shortcut.key);
  return parts.join("+");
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

export function formatTuiShortcutLabel(shortcut: KeybindingShortcut): string {
  const parts: string[] = [];
  if (shortcut.modKey || shortcut.ctrlKey) parts.push("Ctrl");
  if (shortcut.altKey) parts.push("Alt");
  if (shortcut.shiftKey) parts.push("Shift");
  if (shortcut.metaKey) parts.push("Meta");
  parts.push(formatShortcutKeyLabel(shortcut.key));
  return parts.join("+");
}

function isDefaultBinding(binding: ResolvedKeybindingRule): boolean {
  const key = shortcutToKeybindingInput(binding.shortcut);
  const when = whenAstToExpression(binding.whenAst);
  return T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS.some(
    (candidate) =>
      candidate.command === binding.command &&
      shortcutToKeybindingInput(candidate.shortcut) === key &&
      whenAstToExpression(candidate.whenAst) === when,
  );
}

const COMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "commandPalette.toggle": "Command palette",
  "sidebar.toggle": "Toggle sidebar",
  "diff.toggle": "Toggle diff drawer",
  "terminal.toggle": "Toggle terminal drawer",
  "chat.new": "New thread",
  "chat.newLocal": "New local thread",
  "chat.newWithoutProject": "New thread without project",
  "settings.toggle": "Settings",
  "connection.reconnect": "Reconnect to server",
  "view.threads": "Threads view",
  "view.pullRequests": "Pull requests view",
  "view.issues": "Issues view",
  "view.usage": "Usage view",
  "view.workflows": "Workflows view",
  "composer.mode": "Permissions menu",
  "composer.effort": "Model effort",
  "composer.increaseEffort": "Increase effort",
  "composer.decreaseEffort": "Decrease effort",
  "composer.stash": "Stash or restore draft",
  "thread.steerQueuedMessage": "Steer next queued message",
  "thread.editQueuedMessage": "Edit latest queued message",
  "modelPicker.previousProvider": "Previous provider",
  "modelPicker.nextProvider": "Next provider",
  "thread.stop": "Stop active run",
  "thread.previous": "Previous thread",
  "thread.next": "Next thread",
  "thread.pin": "Pin/unpin thread",
  "thread.settle": "Settle/unsettle thread",
  "modelPicker.toggle": "Model picker",
  "usage.open": "Open usage",
  "filePicker.toggle": "File picker",
  "projectSearch.toggle": "Project search",
  "terminal.new": "New terminal",
  "terminal.close": "Close terminal",
  "terminal.previous": "Previous terminal",
  "terminal.next": "Next terminal",
  "rightPanel.toggle": "Toggle right panel",
};

function humanizeCommand(command: string): string {
  const jump = threadJumpIndexFromCommand(command);
  if (jump !== null) return `Thread jump ${jump + 1}`;
  const modelJump = modelPickerJumpIndexFromCommand(command);
  if (modelJump !== null) return `Model picker jump ${modelJump + 1}`;
  const mapped = COMMAND_DESCRIPTIONS[command];
  if (mapped) return mapped;
  return command
    .replace(/^script\.(.+)\.run$/, "Run script $1")
    .split(/[.]/)
    .map((part) => part.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase())
    .join(" · ");
}

export type TuiKeybindingSource = "Default" | "Custom" | "TUI";

export interface TuiKeybindingTableRow {
  readonly id: string;
  readonly command: TuiKeybindingCommand;
  readonly shortcutLabel: string;
  readonly key: string;
  readonly when: string;
  readonly description: string;
  readonly source: TuiKeybindingSource;
  readonly binding: ResolvedKeybindingRule;
}

const CORE_COMMAND_PRIORITY: Readonly<Record<string, number>> = {
  "commandPalette.toggle": 0,
  "sidebar.toggle": 1,
  "diff.toggle": 2,
  "terminal.toggle": 3,
  "settings.toggle": 4,
  "chat.new": 5,
  "thread.stop": 6,
  "connection.reconnect": 7,
  "thread.previous": 8,
  "thread.next": 9,
  "modelPicker.toggle": 40,
};

function commandPriority(command: string): number {
  const exact = CORE_COMMAND_PRIORITY[command];
  if (exact !== undefined) return exact;
  const threadJump = threadJumpIndexFromCommand(command);
  if (threadJump !== null) return 10 + threadJump;
  const modelJump = modelPickerJumpIndexFromCommand(command);
  if (modelJump !== null) return 41 + modelJump;
  return 100;
}

export function buildTuiKeybindingRows(
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
): readonly TuiKeybindingTableRow[] {
  const rows: TuiKeybindingTableRow[] = [];
  const seen = new Set<string>();
  const config = effectiveTuiKeybindings(resolvedKeybindings);
  for (const binding of config) {
    const key = shortcutToKeybindingInput(binding.shortcut);
    const when = whenAstToExpression(binding.whenAst);
    const id = `${String(binding.command)}\u0000${key}\u0000${when}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const command = binding.command as TuiKeybindingCommand;
    const source = TUI_ONLY_COMMANDS.has(command as TuiOnlyKeybindingCommand)
      ? "TUI"
      : isDefaultBinding(binding)
        ? "Default"
        : command === "thread.stop" &&
            TUI_FALLBACK_KEYBINDINGS.some(
              (fallback) =>
                fallback.command === binding.command &&
                shortcutToKeybindingInput(fallback.shortcut) === key &&
                whenAstToExpression(fallback.whenAst) === when,
            )
          ? "TUI"
          : resolvedKeybindings?.includes(binding)
            ? "Custom"
            : "Default";
    rows.push({
      id,
      command,
      shortcutLabel: formatTuiShortcutLabel(binding.shortcut),
      key,
      when,
      description: humanizeCommand(String(command)),
      source,
      binding,
    });
  }
  return rows
    .map((row, index) => ({ row, index }))
    .sort(
      (left, right) =>
        commandPriority(String(left.row.command)) - commandPriority(String(right.row.command)) ||
        left.index - right.index,
    )
    .map(({ row }) => row);
}

export function formatTuiKeybindingTable(
  resolvedKeybindings?: ResolvedKeybindingsConfig | null,
): string {
  const rows = buildTuiKeybindingRows(resolvedKeybindings);
  if (rows.length === 0) return "No keybindings";
  const shortcutWidth = Math.max(...rows.map((row) => row.shortcutLabel.length));
  const descriptionWidth = Math.max(...rows.map((row) => row.description.length));
  return rows
    .map((row) => {
      const source = row.source === "Default" ? "" : ` [${row.source}]`;
      return `${row.shortcutLabel.padEnd(shortcutWidth)}  ${row.description.padEnd(descriptionWidth)}  ${String(row.command)}${source}`;
    })
    .join("\n");
}

function threadCandidates(state: TuiAppState) {
  const inProject = state.activeProjectId
    ? state.threads.filter((thread) => thread.projectId === state.activeProjectId)
    : [];
  return inProject.length > 0 ? inProject : state.threads;
}

function selectThreadAt(state: TuiAppState, actions: TuiAppActions, index: number): boolean {
  const candidates = threadCandidates(state);
  const thread = candidates[index];
  if (!thread) return false;
  actions.selectProject(thread.projectId);
  actions.selectThread(thread.id);
  return true;
}

function selectRelativeThread(
  state: TuiAppState,
  actions: TuiAppActions,
  direction: -1 | 1,
): boolean {
  const candidates = threadCandidates(state);
  if (candidates.length === 0) return false;
  const current = Math.max(0, candidates.findIndex((thread) => thread.id === state.activeThreadId));
  const next = (current + direction + candidates.length) % candidates.length;
  return selectThreadAt(state, actions, next);
}

function selectModelAt(state: TuiAppState, actions: TuiAppActions, index: number): boolean {
  const providerOption = state.settings.providerModels?.[index];
  if (providerOption) {
    if (actions.selectProviderModel) actions.selectProviderModel(providerOption.provider, providerOption.model);
    else actions.selectModel(providerOption.model);
    return true;
  }
  const model = state.settings.availableModels[index];
  if (!model) return false;
  actions.selectModel(model);
  return true;
}

/** `composer.increaseEffort` / `decreaseEffort`: steps the selected model's real effort control, clamped at its ends. */
function stepSelectedModelEffort(state: TuiAppState, actions: TuiAppActions, direction: 1 | -1): boolean {
  const controls = state.composerControls;
  const option = state.settings.providerModels?.find(
    (candidate) => candidate.model === controls?.model && (controls?.provider === undefined || candidate.provider === controls.provider),
  );
  const effort = composerModelOptionControls(option as ComposerModelPickerOption | undefined, { effort: controls?.effort }).find(
    (control) => control.role === "effort",
  );
  if (!effort) return false;
  const next = stepComposerModelOptionControl(effort, direction, false);
  if (next === null || next === effort.current) return false;
  if (actions.setModelOption) actions.setModelOption(effort.id, effort.kind === "boolean" ? next === "on" : next);
  else if (actions.setEffort) actions.setEffort(next);
  else return false;
  return true;
}

export function invokeTuiKeybindingCommand(
  command: TuiKeybindingCommand,
  state: TuiAppState,
  actions: TuiAppActions,
): boolean {
  if (command === "commandPalette.toggle") {
    actions.setModal(
      state.modal.kind === "command-palette" ? { kind: "none" } : { kind: "command-palette" },
    );
    return true;
  }
  if (command === "settings.toggle") {
    actions.setModal(state.modal.kind === "settings" ? { kind: "none" } : { kind: "settings" });
    return true;
  }
  if (command === "connection.reconnect") {
    actions.reconnect();
    return true;
  }
  if (command === "sidebar.toggle") {
    actions.toggleSidebar();
    return true;
  }
  if (command === "diff.toggle" || command === "rightPanel.toggle") {
    actions.toggleDiffDrawer();
    return true;
  }
  if (command === "terminal.toggle") {
    actions.toggleTerminalDrawer?.();
    return true;
  }
  if (command === "chat.new") {
    if (actions.openNewThreadDialog) {
      actions.openNewThreadDialog({ forcePicker: false });
      return true;
    }
    if (!state.activeProjectId) return false;
    actions.createThread(state.activeProjectId);
    return true;
  }
  if (command === "chat.newLocal") {
    if (!state.activeProjectId) return false;
    if (actions.openNewThreadDialog) {
      actions.openNewThreadDialog({ shiftKey: true });
      return true;
    }
    actions.createThread(state.activeProjectId);
    return true;
  }
  if (command === "chat.newWithoutProject") {
    return false;
  }
  if (command === "thread.stop") {
    actions.stopActiveRun?.();
    return true;
  }
  if (command === "thread.previous") return selectRelativeThread(state, actions, -1);
  if (command === "thread.next") return selectRelativeThread(state, actions, 1);
  const threadJump = threadJumpIndexFromCommand(String(command));
  if (threadJump !== null) return selectThreadAt(state, actions, threadJump);
  const modelJump = modelPickerJumpIndexFromCommand(String(command));
  if (modelJump !== null) return selectModelAt(state, actions, modelJump);
  if (command === "modelPicker.toggle" || command === "composer.effort") {
    if (!actions.openModelPicker) return false;
    actions.openModelPicker();
    return true;
  }
  const view = TUI_WORKSPACE_VIEW_COMMANDS[command as keyof typeof TUI_WORKSPACE_VIEW_COMMANDS];
  if (view !== undefined) {
    if (!actions.setActiveView) return false;
    actions.setActiveView(view);
    return true;
  }
  if (command === "composer.increaseEffort" || command === "composer.decreaseEffort") {
    return stepSelectedModelEffort(state, actions, command === "composer.increaseEffort" ? 1 : -1);
  }
  if (command === "composer.stash") return invokeComposerCommand("stash");
  if (command === "thread.steerQueuedMessage") {
    const next = state.activeQueueWorkflow?.queuedRuns[0];
    if (!next || !actions.promoteQueuedRun) return false;
    actions.promoteQueuedRun(String(next.run.id));
    return true;
  }
  if (command === "thread.editQueuedMessage") {
    const queued = state.activeQueueWorkflow?.queuedRuns ?? [];
    const latest = queued[queued.length - 1];
    if (!latest || !actions.editQueuedRun) return false;
    actions.editQueuedRun(String(latest.run.id), latest.text);
    return true;
  }
  // `modelPicker.previousProvider` / `nextProvider` act inside the open picker, which owns its keys.
  if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") return false;
  if (command === "usage.open") {
    actions.setActiveView?.("usage");
    return true;
  }
  if (command === "projectSearch.toggle") {
    if (!actions.openThreadSearch) return false;
    actions.openThreadSearch();
    return true;
  }
  if (command === "view.reopenClosed") {
    if (!actions.reopenRightPanelTab) return false;
    actions.reopenRightPanelTab();
    return true;
  }
  if (command === "rightPanel.toggleMaximized") {
    if (!actions.toggleRightPanelDockMode) return false;
    actions.toggleRightPanelDockMode();
    return true;
  }
  if (command === "rightPanel.close") {
    if (!state.diffDrawerVisible) return false;
    actions.toggleDiffDrawer();
    return true;
  }
  if (command === "thread.pin") {
    const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
    if (!thread || !actions.pinThread) return false;
    actions.pinThread(thread.id, thread.pinned !== true);
    return true;
  }
  if (command === "thread.settle") {
    const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
    if (!thread || !actions.settleThread) return false;
    actions.settleThread(thread.id, thread.status !== "settled");
    return true;
  }
  if (command === "composer.mode") {
    if (!actions.openPermissionsMenu) return false;
    actions.openPermissionsMenu();
    return true;
  }
  return false;
}

export function createKeybindingAwareGlobalHandler(
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
  options: TuiKeybindingResolutionContext = {},
): (key: Key) => boolean {
  return (key: Key) => {
    const state = getState();
    const actions = getActions();

    if (key.name === "escape" && state.modal.kind !== "none") {
      actions.setModal({ kind: "none" });
      return true;
    }

    const command = resolveTuiKeybindingCommand(key, state.resolvedKeybindings, {
      ...options,
      context: {
        terminalOpen: state.terminalDrawerVisible === true,
        terminalFocus: false,
        composerFocus: state.modal.kind === "none",
        turnRunning: state.activeRunActive === true,
        isDesktop: true,
        isWeb: false,
        ...options.context,
      },
    });
    if (command !== null && invokeTuiKeybindingCommand(command, state, actions)) return true;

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

export const TUI_THREAD_JUMP_COMMANDS = THREAD_JUMP_KEYBINDING_COMMANDS;
export const TUI_MODEL_PICKER_JUMP_COMMANDS = MODEL_PICKER_JUMP_KEYBINDING_COMMANDS;
