import {
  modelPickerJumpIndexFromCommand,
  threadJumpIndexFromCommand,
} from "../composer/keybindings.ts";
import { invokeComposerCommand } from "../composer/controlsBar.ts";
import { composerModelOptionControls, stepComposerModelOptionControl, type ComposerModelPickerOption } from "../composer/modelPicker.ts";
import { USAGE_COMMAND_ACTIONS } from "../ui/workspace/usageView.ts";
import type { TuiAppActions, TuiAppState, WorkspaceViewKind } from "../ui/types.ts";
import { projectScriptIdFromCommand, type TuiKeybindingCommand } from "./keybindingCommands.ts";
import { armPasteAsTextShortcut } from "../state/pastedPaths.ts";
import { togglePinWithConfirm } from "../state/threadActionLogic.ts";
import { toggleAttachmentStrip } from "../ui/attachmentStrip.ts";
import { flattenSidebarEntries } from "../ui/sidebar.ts";
import { citeTranscriptSelection, stepTranscriptTurn } from "../ui/threadView.ts";
import {
  publishedSidebarRowOrder,
  resolveAdjacentRowKey,
  sidebarDraftRowKey,
  sidebarThreadRowKey,
  type SidebarRowRef,
} from "../state/sidebarOrder.ts";
import { liveKeyFocus } from "./keyFocus.ts";
import type { CommandHandler, CommandLookup, ShortcutDispatcher } from "./shortcutDispatcher.ts";

/** Workspace views with no upstream command; the TUI binds them to `Alt+1`.. `Alt+5`. */
export const TUI_VIEW_COMMANDS = {
  "tui.view.threads": "threads",
  "tui.view.pullRequests": "pull-requests",
  "tui.view.issues": "issues",
  "tui.view.workflows": "workflows",
} as const satisfies Record<string, WorkspaceViewKind>;

/**
 * The rows the sidebar lists, in the order it draws them across projects (web's `orderedRowKeys`): what the
 * sidebar last drew for these actions, or its first draw's order (every project's threads) before there is one.
 */
function visibleSidebarRows(state: TuiAppState, actions: TuiAppActions): readonly SidebarRowRef[] {
  const drawn = publishedSidebarRowOrder(actions);
  if (drawn !== undefined) return drawn;
  return flattenSidebarEntries(state.projects, state.threads).flatMap((entry): SidebarRowRef[] =>
    entry.kind === "thread"
      ? [{ kind: "thread", key: sidebarThreadRowKey(entry.thread.id), threadId: entry.thread.id, projectId: entry.thread.projectId, environmentId: entry.thread.environmentId }]
      : [],
  );
}

/** Web's `navigateToRowKey`: a draft row reopens the draft, a thread row opens the thread. */
function openSidebarRow(actions: TuiAppActions, row: SidebarRowRef): boolean {
  // The jump and traversal keys navigate through the sidebar, which ends its selection.
  actions.endSidebarSelection?.();
  if (row.kind === "draft") {
    if (actions.setActiveDraft === undefined) return false;
    actions.setActiveView?.("threads");
    actions.setActiveDraft(row.view);
    return true;
  }
  actions.setActiveView?.("threads");
  actions.selectThread(row.threadId);
  return true;
}

/** Web's jump chords: `thread.jump.N` opens the Nth listed row, wherever its project is. */
function selectThreadAt(state: TuiAppState, actions: TuiAppActions, index: number): boolean {
  const row = visibleSidebarRows(state, actions)[index];
  return row === undefined ? false : openSidebarRow(actions, row);
}

/** Web's `resolveAdjacentThreadId` traversal: stops at either end of the list. */
function selectRelativeThread(state: TuiAppState, actions: TuiAppActions, direction: -1 | 1): boolean {
  const rows = visibleSidebarRows(state, actions);
  const draftKey = state.activeDraft == null ? null : sidebarDraftRowKey(state.activeDraft.draftId);
  const openKey = draftKey !== null && rows.some((row) => row.key === draftKey)
    ? draftKey
    : state.activeThreadId === null
      ? null
      : sidebarThreadRowKey(state.activeThreadId);
  const targetKey = resolveAdjacentRowKey({
    keys: rows.map((row) => row.key),
    currentKey: openKey,
    direction: direction === -1 ? "previous" : "next",
  });
  const row = rows.find((candidate) => candidate.key === targetKey);
  return row === undefined ? false : openSidebarRow(actions, row);
}

function openRecentThreads(state: TuiAppState, actions: TuiAppActions, backwards: boolean): boolean {
  if (state.modal.kind !== "none") return false;
  actions.setModal({ kind: "recent-threads", backwards });
  return true;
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

function activeThread(state: TuiAppState) {
  return state.threads.find((candidate) => candidate.id === state.activeThreadId);
}

const dispatch = (run: (actions: TuiAppActions) => boolean) => (_state: TuiAppState, actions: TuiAppActions) => run(actions);

type Handler = (state: TuiAppState, actions: TuiAppActions) => boolean;

const toggleRightPanel: Handler = dispatch((actions) => {
  actions.toggleDiffDrawer();
  return true;
});

/**
 * What each command does, for the palette and for every scope that runs it. A handler returns false when
 * its action does not apply right now. Which scope a key reaches it through is decided below.
 */
const HANDLERS: Readonly<Partial<Record<TuiKeybindingCommand, Handler>>> = {
  "commandPalette.toggle": (state, actions) => {
    actions.setModal(state.modal.kind === "command-palette" ? { kind: "none" } : { kind: "command-palette" });
    return true;
  },
  "tui.composer.attachFile": dispatch((actions) => {
    if (actions.composerAttachments === undefined) return false;
    actions.composerAttachments.openDialog("file");
    return true;
  }),
  "tui.composer.attachFolder": dispatch((actions) => {
    if (actions.composerAttachments === undefined) return false;
    actions.composerAttachments.openDialog("folder");
    return true;
  }),
  // False when the clipboard holds no image: the key is left to the terminal, as a plain paste.
  "tui.composer.pasteAttachment": dispatch((actions) => actions.composerAttachments?.pasteClipboardImage() ?? false),
  // Web arms a one-second bypass for the next paste; the terminal's own paste follows and is not consumed here.
  "tui.composer.pasteAsText": () => {
    armPasteAsTextShortcut();
    return false;
  },
  "tui.composer.showAttachments": (state) => toggleAttachmentStrip(state),
  "tui.settings.toggle": (state, actions) => {
    actions.setModal(state.modal.kind === "settings" ? { kind: "none" } : { kind: "settings" });
    return true;
  },
  "tui.connection.reconnect": dispatch((actions) => {
    actions.reconnect();
    return true;
  }),
  "sidebar.toggle": dispatch((actions) => {
    actions.toggleSidebar();
    return true;
  }),
  "diff.toggle": toggleRightPanel,
  "rightPanel.toggle": toggleRightPanel,
  "terminal.toggle": dispatch((actions) => {
    actions.toggleTerminalDrawer?.();
    return true;
  }),
  "chat.new": (state, actions) => {
    if (actions.openNewThreadDialog) {
      actions.openNewThreadDialog({ forcePicker: false });
      return true;
    }
    if (!state.activeProjectId) return false;
    actions.createThread(state.activeProjectId);
    return true;
  },
  // Web's `chatRouteCommands`: the environment of the thread or draft in view is the fallback for the scratch folder.
  "chat.newWithoutProject": (state, actions) => {
    const environmentId = actions.scratchEnvironmentId?.(state.activeEnvironmentId ?? null) ?? null;
    if (environmentId === null || !actions.startScratchThread) return false;
    void actions.startScratchThread(environmentId);
    return true;
  },
  "chat.newLocal": (state, actions) => {
    if (!state.activeProjectId) return false;
    if (actions.openNewThreadDialog) {
      actions.openNewThreadDialog({ shiftKey: true });
      return true;
    }
    actions.createThread(state.activeProjectId);
    return true;
  },
  // Esc is one of its chords, so with nothing running the key is left to whatever else takes it.
  "thread.stop": (state, actions) => {
    if (!actions.stopActiveRun || state.activeRunActive !== true) return false;
    actions.stopActiveRun();
    return true;
  },
  // Web's `registerNavigationHistoryCommands`: the chord is consumed even with nowhere to go.
  "navigation.back": dispatch((actions) => {
    if (actions.navigateBack === undefined) return false;
    actions.navigateBack();
    return true;
  }),
  "navigation.forward": dispatch((actions) => {
    if (actions.navigateForward === undefined) return false;
    actions.navigateForward();
    return true;
  }),
  "thread.previousTurn": () => stepTranscriptTurn("previous"),
  "thread.nextTurn": () => stepTranscriptTurn("next"),
  "chat.citeSelection": (_state, actions) => citeTranscriptSelection(actions),
  // Web's `RecentThreadSwitcher`: not over a dialog or the palette.
  "thread.recent.next": (state, actions) => openRecentThreads(state, actions, false),
  "thread.recent.previous": (state, actions) => openRecentThreads(state, actions, true),
  // Web's `thread.popout`: an unsent draft has no thread to move.
  "thread.popout": (state, actions) => {
    const thread = activeThread(state);
    if (!thread || state.activeDraft != null || !actions.popOutThread) return false;
    actions.popOutThread(thread.id);
    return true;
  },
  "thread.previous": (state, actions) => selectRelativeThread(state, actions, -1),
  "thread.next": (state, actions) => selectRelativeThread(state, actions, 1),
  // Web's `useThreadLifecycle` shortcuts: a connection without the scope lets the key through, an unloaded server swallows it.
  "thread.pin": (state, actions) => {
    const thread = activeThread(state);
    if (!thread || !actions.pinThread) return false;
    const context = actions.threadMenuContext?.(thread.id);
    if (context != null && !context.canOperate) return false;
    if (context != null && !context.supports.pinning) return true;
    togglePinWithConfirm(state.clientSettings, actions, thread);
    return true;
  },
  "thread.toggleRead": (state, actions) => {
    const thread = activeThread(state);
    if (!thread) return false;
    return actions.toggleThreadRead?.(thread.id) ?? false;
  },
  "thread.settle": (state, actions) => {
    const thread = activeThread(state);
    if (!thread || !actions.settleThread) return false;
    const context = actions.threadMenuContext?.(thread.id);
    if (context != null && !context.canTriage) return false;
    if (context != null && !context.supports.settlement) return true;
    actions.settleThread(thread.id, !(context?.isSettled ?? thread.status === "settled"));
    return true;
  },
  // Web's `registerThreadUndoCommands`; the capture scope in `createKeybindingAwareGlobalHandler` runs it before the composer sees the chord.
  "thread.undo": (_state, actions) => actions.undoThreadAction?.() ?? false,
  "thread.regenerateTitle": (state, actions) => {
    const thread = activeThread(state);
    if (!thread || !actions.regenerateThreadTitle) return false;
    const context = actions.threadMenuContext?.(thread.id);
    if (context != null && !context.canOperate) return false;
    actions.regenerateThreadTitle(thread.id);
    return true;
  },
  // Web's `steerNextQueuedMessage`: true whenever a queued message exists, even if it cannot be sent now.
  "thread.steerQueuedMessage": (_state, actions) => actions.steerNextQueuedRun?.(false) ?? false,
  // Web's `editLatest` runs only with the caret at the start of the composer.
  "thread.editQueuedMessage": (_state, actions) => liveKeyFocus.composerCaretAtStart && (actions.editLatestQueuedRun?.(false) ?? false),
  "threadPanel.toggle": dispatch((actions) => {
    if (!actions.toggleThreadDetails) return false;
    actions.toggleThreadDetails();
    return true;
  }),
  "modelPicker.toggle": dispatch((actions) => {
    if (!actions.openModelPicker) return false;
    actions.openModelPicker();
    return true;
  }),
  "composer.effort": dispatch((actions) => {
    if (!actions.openModelPicker) return false;
    actions.openModelPicker();
    return true;
  }),
  "composer.mode": dispatch((actions) => {
    if (!actions.openPermissionsMenu) return false;
    actions.openPermissionsMenu();
    return true;
  }),
  // The branch toolbar's pickers, as web's `composerShortcutCommands` opens them; each says false when its control is absent or locked.
  "composer.branch": (_state, actions) => actions.branchToolbar?.open("branch") ?? false,
  "composer.workspace": (_state, actions) => actions.branchToolbar?.open("workspace") ?? false,
  "composer.host": (_state, actions) => actions.branchToolbar?.open("host") ?? false,
  "composer.previousWorktree": (_state, actions) => actions.branchToolbar?.usePreviousWorktree() ?? false,
  "composer.cycleHost": (_state, actions) => actions.branchToolbar?.cycleHost() ?? false,
  "composer.increaseEffort": (state, actions) => stepSelectedModelEffort(state, actions, 1),
  "composer.decreaseEffort": (state, actions) => stepSelectedModelEffort(state, actions, -1),
  "composer.stash": () => invokeComposerCommand("stash"),
  "projectSearch.toggle": dispatch((actions) => {
    if (!actions.openThreadSearch) return false;
    actions.openThreadSearch();
    return true;
  }),
  "view.reopenClosed": dispatch((actions) => {
    if (!actions.reopenRightPanelTab) return false;
    actions.reopenRightPanelTab();
    return true;
  }),
  "rightPanel.toggleMaximized": dispatch((actions) => {
    if (!actions.toggleRightPanelDockMode) return false;
    actions.toggleRightPanelDockMode();
    return true;
  }),
  "rightPanel.close": (state, actions) => {
    if (!state.diffDrawerVisible) return false;
    actions.toggleDiffDrawer();
    return true;
  },
  "editor.openFavorite": dispatch((actions) => {
    if (!actions.openEditor) return false;
    actions.openEditor();
    return true;
  }),
  "theme.select": dispatch((actions) => {
    if (!actions.openSettingsCategory) return false;
    actions.openSettingsCategory("tui");
    return true;
  }),
  // Web's `usage.open` also closes the usage page when it is already open.
  "usage.open": (state, actions) => {
    if (!actions.setActiveView) return false;
    actions.setActiveView(state.activeView === "usage" ? "threads" : "usage");
    return true;
  },
};

/** Commands whose key is handled by the surface that owns the input: the composer, the model picker, thread find. Each registers its own scope as it draws. */
const SURFACE_OWNED_COMMANDS: ReadonlySet<string> = new Set([
  "composer.sendAlternate",
  "composer.sendBackground",
  "composer.sendAndNewThread",
  "composer.sendAndNextThread",
  "modelPicker.previousProvider",
  "modelPicker.nextProvider",
  "chat.find",
]);

/**
 * Upstream commands the TUI does not handle, each needing a feature it does not have: a browser
 * preview, dictation, a file picker, a theme editor, workspace-area focus,
 * a per-terminal drawer API.
 */
export const TUI_UNHANDLED_KEYBINDING_COMMANDS: ReadonlySet<string> = new Set([
  "workspace.focusNext",
  "workspace.focusPrevious",
  "terminal.split",
  "terminal.splitVertical",
  "terminal.new",
  "terminal.close",
  "terminal.previous",
  "terminal.next",
  "rightPanel.new",
  "pullRequest.copyNumber",
  "preview.toggle",
  "preview.refresh",
  "preview.focusUrl",
  "preview.zoomIn",
  "preview.zoomOut",
  "preview.resetZoom",
  "preview.find",
  "filePicker.toggle",
  "appearance.cycle",
  "themeEditor.toggle",
  "composer.dictation",
  "thread.copyReference",
]);

function viewHandler(command: string): Handler | undefined {
  const view = TUI_VIEW_COMMANDS[command as keyof typeof TUI_VIEW_COMMANDS];
  if (view === undefined) return undefined;
  return dispatch((actions) => {
    if (!actions.setActiveView) return false;
    actions.setActiveView(view);
    return true;
  });
}

function resolveHandler(command: string): Handler | undefined {
  const direct = (HANDLERS as Readonly<Record<string, Handler | undefined>>)[command];
  if (direct) return direct;
  if (Object.hasOwn(USAGE_COMMAND_ACTIONS, command)) {
    return dispatch(USAGE_COMMAND_ACTIONS[command as keyof typeof USAGE_COMMAND_ACTIONS]);
  }
  const threadJump = threadJumpIndexFromCommand(command);
  if (threadJump !== null) return (state, actions) => selectThreadAt(state, actions, threadJump);
  const modelJump = modelPickerJumpIndexFromCommand(command);
  if (modelJump !== null) return (state, actions) => selectModelAt(state, actions, modelJump);
  const scriptId = projectScriptIdFromCommand(command);
  if (scriptId !== null) {
    return dispatch((actions) => {
      if (!actions.runProjectScript) return false;
      actions.runProjectScript(scriptId);
      return true;
    });
  }
  return viewHandler(command);
}

/** Whether the command's key is handled where the input lives (composer, model picker, thread find), not by a dispatch. */
export function isSurfaceOwnedCommand(command: string): boolean {
  return SURFACE_OWNED_COMMANDS.has(command);
}

/** Whether a handler here dispatches the command (surface-owned commands run only from their own key). */
export function hasDispatchHandler(command: string): boolean {
  return resolveHandler(command) !== undefined;
}

/** Whether the TUI runs the command: through a dispatch handler here or on the surface that owns its input. */
export function isKeybindingCommandHandled(command: string): boolean {
  return SURFACE_OWNED_COMMANDS.has(command) || resolveHandler(command) !== undefined;
}


/** The composer's branch toolbar commands: Branch, Workspace, Run on, Previous worktree and Cycle host. */
const BRANCH_TOOLBAR_COMMANDS: ReadonlySet<string> = new Set([
  "composer.branch",
  "composer.workspace",
  "composer.host",
  "composer.previousWorktree",
  "composer.cycleHost",
]);

/**
 * Web's `useChatShortcuts`: the commands an open dialog blocks, so a chord never moves the panels or opens a composer
 * control behind it.
 */
const PANEL_SCOPE_COMMANDS: ReadonlySet<string> = new Set([
  "terminal.toggle",
  "diff.toggle",
  "rightPanel.toggle",
  "rightPanel.close",
  "rightPanel.toggleMaximized",
  "threadPanel.toggle",
]);

/** Web's `COMPOSER_SHORTCUT_COMMANDS` and `composer.cycleHost`: not while a dialog covers the composer. */
const COMPOSER_SCOPE_COMMANDS: ReadonlySet<string> = new Set([
  "modelPicker.toggle",
  "composer.increaseEffort",
  "composer.decreaseEffort",
  "composer.effort",
  "composer.mode",
  ...BRANCH_TOOLBAR_COMMANDS,
]);

/** Web's palette scope (`installCommandPaletteCommands`): live in every route, whatever the palette shows. */
const PALETTE_SCOPE_COMMANDS: ReadonlySet<string> = new Set([
  "commandPalette.toggle",
  "projectSearch.toggle",
  "theme.select",
  "usage.open",
]);

/** Web's chat-route scope (`installChatRouteCommands`): live while a chat route shows and no modal page covers it. */
const CHAT_ROUTE_SCOPE_COMMANDS: ReadonlySet<string> = new Set(["chat.new", "chat.newLocal", "chat.newWithoutProject"]);

/** Web's `registerOpenFavoriteEditorCommand`: a capture scope, so a focused terminal does not swallow the chord. */
const CAPTURE_SCOPE_COMMANDS: ReadonlySet<string> = new Set(["editor.openFavorite", "thread.steerQueuedMessage", "thread.undo"]);

/**
 * Commands a surface registers as it draws, because they only mean something there: the composer's
 * stash and the usage page's metric and window keys.
 */
function isSurfaceScopeCommand(command: string): boolean {
  return command === "composer.stash" || Object.hasOwn(USAGE_COMMAND_ACTIONS, command);
}

function actionHandler(command: string, getState: () => TuiAppState, getActions: () => TuiAppActions): CommandHandler | undefined {
  const handler = resolveHandler(command);
  return handler === undefined ? undefined : () => handler(getState(), getActions());
}

function scopeLookup(
  includes: (command: string) => boolean,
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
): CommandLookup {
  return (command) => (includes(command) ? actionHandler(command, getState, getActions) : undefined);
}

/** Whether a chat route shows: no modal page (Settings, Usage) and no palette covers it. */
function chatRouteShowing(state: TuiAppState): boolean {
  return state.modal.kind !== "settings" && state.modal.kind !== "command-palette" && state.activeView !== "usage";
}

/**
 * Registers the app-wide scopes once, at bootstrap, the way web's `appInit` does: the palette's commands,
 * the chat route's commands, the editor shortcut in the capture phase, and every other command that
 * has a TUI action. The scopes a surface owns (`SURFACE_SCOPE_COMMANDS` and the surface-owned
 * commands) are left to the surfaces.
 */
export function installAppCommandScopes(
  shortcuts: ShortcutDispatcher,
  getState: () => TuiAppState,
  getActions: () => TuiAppActions,
): void {
  const isApp = (command: string) =>
    !PALETTE_SCOPE_COMMANDS.has(command) &&
    !COMPOSER_SCOPE_COMMANDS.has(command) &&
    !PANEL_SCOPE_COMMANDS.has(command) &&
    !CHAT_ROUTE_SCOPE_COMMANDS.has(command) &&
    !CAPTURE_SCOPE_COMMANDS.has(command) &&
    !isSurfaceScopeCommand(command) &&
    !SURFACE_OWNED_COMMANDS.has(command);
  shortcuts.registerCommands(scopeLookup(isApp, getState, getActions));
  // Web's `composerShortcutCommands`, `composer.cycleHost` and `thread.stop` skip a held key's repeats, and a repeat is still consumed.
  const skippingRepeats = (includes: (command: string) => boolean): CommandLookup => (command) => {
    const handler = includes(command) ? actionHandler(command, getState, getActions) : undefined;
    return handler === undefined ? undefined : (key) => (key.event === "repeat" ? undefined : handler(key));
  };
  shortcuts.registerCommands(skippingRepeats((command) => command === "thread.stop"));
  const noDialog = () => getState().modal.kind === "none";
  shortcuts.registerCommands(skippingRepeats((command) => COMPOSER_SCOPE_COMMANDS.has(command)), { when: noDialog });
  shortcuts.registerCommands(scopeLookup((command) => PANEL_SCOPE_COMMANDS.has(command), getState, getActions), { when: noDialog });
  shortcuts.registerCommands(scopeLookup((command) => PALETTE_SCOPE_COMMANDS.has(command), getState, getActions));
  shortcuts.registerCommands(scopeLookup((command) => CHAT_ROUTE_SCOPE_COMMANDS.has(command), getState, getActions), {
    when: () => chatRouteShowing(getState()),
  });
  shortcuts.registerCommands(
    {
      // Web presses the open-in button on screen and skips a held key's repeats.
      "editor.openFavorite": (key) => (key.event === "repeat" ? false : actionHandler("editor.openFavorite", getState, getActions)?.(key)),
      // A queued message takes the chord before the focused composer would send the draft with it; a held key does not repeat the send.
      "thread.steerQueuedMessage": (key) => getActions().steerNextQueuedRun?.(key.event === "repeat") ?? false,
    },
    { capture: true },
  );
}

export function invokeTuiKeybindingCommand(
  command: TuiKeybindingCommand,
  state: TuiAppState,
  actions: TuiAppActions,
): boolean {
  return resolveHandler(command)?.(state, actions) ?? false;
}
