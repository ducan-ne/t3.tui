import {
  center,
  Dialog,
  drawLines,
  drawMatches,
  type Frame,
  Input,
  paint,
  type Key,
  type Line,
  Listbox,
  type Rect,
  ScrollArea,
  scrollIntoView,
  Tabs,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import { canPinProjectGroup, contextualProjectGroup } from "../state/projectSettings.ts";
import { projectPaletteCommands } from "./projectPaletteCommands.ts";
import { renderCloneProjectDialog } from "./cloneProjectDialog.ts";
import { settingsScopeContextOf } from "../state/settingsScopeContext.ts";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { allKeybindingCommands, keybindingCommandLabel, type TuiKeybindingCommand } from "../platform/keybindingCommands.ts";
import {
  effectiveTuiKeybindings,
  invokeTuiKeybindingCommand,
  tuiCommandAvailability,
  tuiCommandChordLabel,
  type TuiCommandAvailability,
} from "../platform/keybindings.ts";
import { renderAddProjectDialog } from "./addProjectDialog.ts";
import { renderAttachDialog, renderAttachmentPreviewDialog } from "./attachDialog.ts";
import { renderFilePreviewDialog } from "./filePreviewDialog.ts";
import { renderBranchToolbarDialog } from "./branchToolbar.ts";
import { renderAddProviderDialog } from "./addProviderDialog.ts";
import { renderCustomModelEditorDialog } from "./customModelEditorDialog.ts";
import { renderKeybindingEditorDialog } from "./keybindingEditorDialog.ts";
import { renderProjectScriptEditorDialog } from "./projectScriptEditor.ts";
import { renderThreadGroupDialog } from "./threadGroupDialog.ts";
import { renderPastedSecretDialog } from "./pastedSecretDialog.ts";
import { renderKeybindingWhenDialog } from "./keybindingWhenDialog.ts";
import { renderRecentThreadSwitcher } from "./recentThreadSwitcher.ts";
import { renderTextGeneratorModelsDialog } from "./textGeneratorModelsDialog.ts";
import { renderChatGptWelcomeDialog } from "./chatGptWelcomeDialog.ts";
import { renderProviderAuthDialog } from "./providerAuthDialog.ts";
import { renderMcpSignInDialog } from "./mcpSignInDialog.ts";
import { renderWorktreeRepositoriesMenu } from "./worktreeRepositories.ts";
import { renderWorktreeLayoutApprovalDialog } from "./worktreeLayoutApprovalDialog.ts";
import { clearConfirmDialogFocus, renderConfirmDialog, renderConfirmModal } from "./confirmDialog.ts";
import { clearServerLaunchDialogFocus, renderServerLaunchDialog } from "./serverLaunchDialog.ts";
import { togglePinWithConfirm } from "../state/threadActionLogic.ts";
import { ModalShortcutTrap, paintOpaqueDialogSurface, renderDialogBackdrop, renderDialogCloseButton, renderModalPressButton } from "./dialogChrome.ts";
import { drawPane, split2 } from "./layout.ts";
import { handleSettingsEscape, handleSettingsPaneKey, holdSettingsPane, renderSettingsTwoPane } from "./settings/twoPane.ts";
import { connectionKind, type T3Styles, type T3SurfacePalette } from "./theme.ts";
import type {
  DiffFileEntry,
  SyntaxHighlighter,
  T3AppRenderOptions,
  TuiAppActions,
  TuiAppState,
} from "./types.ts";

export { renderWorkspaceView } from "./workspaceViews.ts";

function closeModal(actions: TuiAppActions): void {
  actions.setModal({ kind: "none" });
}

export type CommandPaletteGroup = "actions" | "recent-threads" | "projects" | "settings" | "commands";

export interface CommandPaletteAction {
  readonly value: string;
  /** The keybinding command this entry runs; every keybinding command has exactly one entry. */
  readonly command?: TuiKeybindingCommand;
  readonly label: string;
  readonly detail?: string;
  readonly keywords?: readonly string[];
  readonly closeModal?: boolean;
  readonly group?: CommandPaletteGroup;
  run(): void;
}

const PALETTE_GROUP_ORDER: readonly CommandPaletteGroup[] = ["actions", "recent-threads", "projects", "settings", "commands"];
const PALETTE_GROUP_TITLES: Readonly<Record<CommandPaletteGroup, string>> = {
  actions: "Actions",
  "recent-threads": "Recent threads",
  projects: "Projects",
  settings: "Settings",
  commands: "All commands",
};

const PALETTE_AVAILABILITY_NOTES: Readonly<Record<TuiCommandAvailability, string | undefined>> = {
  runnable: undefined,
  "when-clause": "unavailable here",
  "key-only": "runs from its own key",
  unsupported: "not in the TUI",
};
const PALETTE_RECENT_THREAD_LIMIT = 6;
const PALETTE_FOOTER = "↑↓ Navigate · Enter Run · Esc Close";

function paletteGroupOf(action: CommandPaletteAction): CommandPaletteGroup {
  if (action.group !== undefined) return action.group;
  if (action.value.startsWith("thread:")) return "recent-threads";
  if (action.value.startsWith("project:")) return "projects";
  return "actions";
}

/** Stable group ordering: score order is kept inside each group. */
function groupPaletteActions(ranked: readonly CommandPaletteAction[], limitRecent: boolean): CommandPaletteAction[] {
  const grouped: CommandPaletteAction[] = [];
  for (const group of PALETTE_GROUP_ORDER) {
    const members = ranked.filter((action) => paletteGroupOf(action) === group);
    grouped.push(...(group === "recent-threads" && limitRecent ? members.slice(0, PALETTE_RECENT_THREAD_LIMIT) : members));
  }
  return grouped;
}

function paletteSearchTerms(action: CommandPaletteAction): readonly string[] {
  return [
    action.label,
    ...(action.detail ? [action.detail] : []),
    ...(action.keywords ?? []),
  ];
}

function fuzzySubsequenceScore(query: string, textValue: string): number | null {
  const needle = query.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  if (needle.length < 2) return null;
  const haystack = textValue.toLowerCase();
  let position = -1;
  let score = 0;
  for (const character of needle) {
    const next = haystack.indexOf(character, position + 1);
    if (next === -1) return null;
    const boundary =
      next === 0 ||
      /[^\p{L}\p{N}]/u.test(haystack[next - 1] ?? "") ||
      (/\p{Ll}/u.test(haystack[next - 1] ?? "") && /\p{Lu}/u.test(textValue[next] ?? ""));
    score += 1 + (boundary ? 1.1 : 0) + (next === position + 1 ? 0.35 : 0);
    score -= Math.min(0.35, Math.max(0, next - position - 1) * 0.025);
    position = next;
  }
  return score / needle.length - position * 0.002;
}

function rankPaletteActions(
  actions: readonly CommandPaletteAction[],
  query: string,
): CommandPaletteAction[] {
  const normalizedQuery = T3Shared.PaletteSearch.foldSearchQuery(query);
  if (normalizedQuery.length === 0) return [...actions];
  const ranked = T3Shared.PaletteSearch.rankSearchItems(actions, (action, options) =>
    T3Shared.PaletteSearch.scoreSearchTerms(normalizedQuery, paletteSearchTerms(action), options),
  );
  if (ranked.length > 0) return ranked.map(({ item }) => item);

  return actions
    .flatMap((action, index) => {
      let best: number | null = null;
      for (const term of paletteSearchTerms(action)) {
        const score = fuzzySubsequenceScore(normalizedQuery, term);
        if (score !== null && (best === null || score > best)) best = score;
      }
      return best === null ? [] : [{ action, score: best, index }];
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(({ action }) => action);
}

function activeThreadForPalette(state: TuiAppState) {
  return state.threads.find((candidate) => candidate.id === state.activeThreadId);
}

/** The command's current terminal chord (or the lack of one) after `detail`, so the palette always shows how to type it. */
function paletteChordDetail(command: TuiKeybindingCommand, state: TuiAppState, detail?: string): string {
  const chord = tuiCommandChordLabel(command, state.resolvedKeybindings);
  return [detail, chord ?? "palette only"].filter((part) => part !== undefined && part.length > 0).join(" · ");
}

const paletteCommandKeywords = (command: TuiKeybindingCommand, keywords: string): readonly string[] => [
  keywords,
  keybindingCommandLabel(command),
  command,
];

export function buildCommandPaletteActions(state: TuiAppState, actions: TuiAppActions): CommandPaletteAction[] {
  const commands: CommandPaletteAction[] = [
    {
      value: "command:settings",
      command: "tui.settings.toggle",
      label: "Open settings",
      detail: paletteChordDetail("tui.settings.toggle", state, "preferences, providers, TUI"),
      keywords: paletteCommandKeywords("tui.settings.toggle", "settings preferences configure tui"),
      closeModal: false,
      run: () => actions.setModal({ kind: "settings" }),
    },
    {
      value: "command:change-theme",
      label: "Change theme",
      detail: "theme polarity, icon style",
      keywords: ["theme appearance color scheme light dark polarity icons"],
      closeModal: false,
      group: "settings",
      run: () => {
        if (actions.openSettingsCategory) actions.openSettingsCategory("tui");
        else actions.setModal({ kind: "settings" });
      },
    },
    {
      value: "command:connect",
      label: "Open connect",
      detail: "server connection status",
      keywords: ["connection server connect"],
      closeModal: false,
      run: () => actions.setModal({ kind: "connect" }),
    },
    {
      value: "command:toggle-sidebar",
      command: "sidebar.toggle",
      label: state.sidebarVisible ? "Hide sidebar" : "Show sidebar",
      detail: paletteChordDetail("sidebar.toggle", state),
      keywords: paletteCommandKeywords("sidebar.toggle", "toggle sidebar projects threads"),
      run: () => actions.toggleSidebar(),
    },
    {
      value: "command:toggle-diff",
      command: "diff.toggle",
      label: state.diffDrawerVisible ? "Hide diff drawer" : "Show diff drawer",
      detail: paletteChordDetail("diff.toggle", state),
      keywords: paletteCommandKeywords("diff.toggle", "toggle diff drawer hide show diff drawer"),
      run: () => actions.toggleDiffDrawer(),
    },
    {
      value: "command:switch-diff-layout",
      label: state.settings.diffLayout === "unified" ? "Use split diff layout" : "Use unified diff layout",
      detail: state.settings.diffLayout,
      keywords: ["diff layout unified split"],
      run: () => actions.updateDiffLayout(state.settings.diffLayout === "unified" ? "split" : "unified"),
    },
    {
      value: "command:reconnect",
      command: "tui.connection.reconnect",
      label: "Reconnect to T3 server",
      detail: paletteChordDetail("tui.connection.reconnect", state, state.connection.serverOrigin ?? state.connection.phase),
      keywords: paletteCommandKeywords("tui.connection.reconnect", "server reconnect connection retry"),
      run: () => actions.reconnect(),
    },
    {
      value: "command:quit",
      label: "Quit t3.tui",
      detail: "ctrl+c",
      keywords: ["exit quit close"],
      closeModal: false,
      run: () => actions.quit(),
    },
  ];

  if (actions.updateClientSettings) {
    const grouped = state.clientSettings?.boringSidebarEnabled === true;
    commands.push({
      value: "command:toggle-boring-sidebar",
      label: grouped ? "Turn off boring sidebar" : "Turn on boring sidebar",
      detail: "group by project",
      keywords: ["toggle boring sidebar group by project folders"],
      run: () => actions.updateClientSettings?.({ boringSidebarEnabled: !grouped }),
    });
  }

  if (actions.toggleTerminalDrawer) {
    commands.push({
      value: "command:toggle-terminal",
      command: "terminal.toggle",
      label: "Toggle terminal drawer",
      detail: paletteChordDetail("terminal.toggle", state, state.terminalDrawerVisible === true ? "visible" : "hidden"),
      keywords: paletteCommandKeywords("terminal.toggle", "terminal shell drawer console"),
      run: () => actions.toggleTerminalDrawer?.(),
    });
  }
  if (state.canStopRun === true && actions.stopActiveRun) {
    commands.push({
      value: "command:stop-active-run",
      command: "thread.stop",
      label: "Stop active run",
      detail: paletteChordDetail("thread.stop", state),
      keywords: paletteCommandKeywords("thread.stop", "interrupt cancel stop running turn"),
      run: () => actions.stopActiveRun?.(),
    });
  }
  commands.push({
    value: "command:new-thread-picker",
    label: "New thread in…",
    detail: paletteChordDetail("chat.new", state, "choose project"),
    keywords: ["create new thread project picker choose"],
    closeModal: false,
    run: () => {
      // Close the palette first: opening a draft or the project picker replaces it with the next modal.
      closeModal(actions);
      if (actions.openNewThreadDialog) actions.openNewThreadDialog({ forcePicker: true });
      else if (state.activeProjectId) actions.createThread(state.activeProjectId);
    },
  });
  if (state.activeProjectId) {
    const project = state.projects.find((candidate) => candidate.id === state.activeProjectId);
    commands.push({
      value: "command:new-thread",
      command: "chat.newLocal",
      label: "New thread in active project",
      detail: paletteChordDetail("chat.newLocal", state, project?.title),
      keywords: paletteCommandKeywords("chat.newLocal", "create new thread project draft local"),
      closeModal: false,
      run: () => {
        closeModal(actions);
        if (actions.openNewThreadDialog) actions.openNewThreadDialog({ shiftKey: true });
        else if (state.activeProjectId) actions.createThread(state.activeProjectId);
      },
    });
  }
  if (actions.openAddProjectModal) {
    commands.push({
      value: "command:add-project",
      label: "Add project",
      detail: "open a folder as a project",
      keywords: ["add project folder directory open workspace new"],
      closeModal: false,
      run: () => actions.openAddProjectModal?.(),
    });
  }
  commands.push(...projectPaletteCommands(state, actions, (detail) => paletteChordDetail("chat.newWithoutProject", state, detail)));
  commands.push({
    value: "command:thread-search",
    command: "projectSearch.toggle",
    label: "Search threads",
    detail: paletteChordDetail("projectSearch.toggle", state),
    keywords: paletteCommandKeywords("projectSearch.toggle", "search threads messages global find"),
    closeModal: false,
    run: () => {
      if (actions.openThreadSearch) actions.openThreadSearch();
      else actions.setModal({ kind: "thread-search" });
    },
  });
  const activeThread = activeThreadForPalette(state);
  if (activeThread && actions.openSnoozeMenu) {
    commands.push({
      value: "command:snooze-active-thread",
      label: "Snooze active thread",
      detail: activeThread.title,
      keywords: ["snooze thread later hide"],
      closeModal: false,
      run: () => actions.openSnoozeMenu?.(activeThread.id),
    });
  }

  if (activeThread && actions.pinThread) {
    commands.push({
      value: "command:pin-active-thread",
      command: "thread.pin",
      label: activeThread.pinned === true ? "Unpin active thread" : "Pin active thread",
      detail: paletteChordDetail("thread.pin", state, activeThread.title),
      keywords: paletteCommandKeywords("thread.pin", "pin unpin favorite thread"),
      run: () => togglePinWithConfirm(state.clientSettings, actions, activeThread),
    });
  }
  if (activeThread && actions.settleThread) {
    const settled = activeThread.status === "settled";
    commands.push({
      value: "command:settle-active-thread",
      command: "thread.settle",
      label: settled ? "Unsettle active thread" : "Settle active thread",
      detail: paletteChordDetail("thread.settle", state, activeThread.title),
      keywords: paletteCommandKeywords("thread.settle", "settle unsettle complete thread"),
      run: () => actions.settleThread?.(activeThread.id, !settled),
    });
  }
  if (activeThread && actions.archiveThread) {
    commands.push({
      value: "command:archive-active-thread",
      label: activeThread.archived === true ? "Unarchive active thread" : "Archive active thread",
      detail: activeThread.title,
      keywords: ["archive unarchive thread"],
      run: () => {
        // Web's palette rows run the thread menu's actions, which ask first when `confirmThreadArchive` is on.
        if (activeThread.archived !== true && state.clientSettings?.confirmThreadArchive === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(activeThread.id, "archive");
        } else {
          actions.archiveThread?.(activeThread.id, activeThread.archived !== true);
        }
      },
    });
  }

  if (actions.setActiveView) {
    const views = [
      ["threads", "Threads", "tui.view.threads"],
      ["pull-requests", "Pull Requests", "tui.view.pullRequests"],
      ["issues", "Issues", "tui.view.issues"],
      ["usage", "Usage", "usage.open"],
      ["workflows", "Workflows", "tui.view.workflows"],
    ] as const;
    for (const [view, label, command] of views) {
      commands.push({
        value: `command:view:${view}`,
        command,
        label: `Switch view: ${label}`,
        detail: paletteChordDetail(
          command,
          state,
          state.activeView === view || (view === "threads" && state.activeView === undefined) ? "current" : "workspace",
        ),
        keywords: paletteCommandKeywords(command, `workspace view ${label.toLowerCase()}`),
        run: () => actions.setActiveView?.(view),
      });
    }
  }
  // Web's palette: the current project's Pin row, and Project settings for the current project or the first one.
  const projectContext = contextualProjectGroup(state, settingsScopeContextOf(state, "scoped").groups);
  if (projectContext !== null) {
    const { group, isCurrent } = projectContext;
    const representativeId = group.memberProjects[0]!.id;
    if (isCurrent && actions.pinProject && canPinProjectGroup(group.memberProjects, state.environments ?? [])) {
      commands.push({
        value: "command:project-pin",
        label: group.pinned ? "Unpin project" : "Pin project",
        detail: group.displayName,
        keywords: ["pin unpin project favorite", group.displayName],
        group: "settings",
        run: () => actions.pinProject?.(representativeId, !group.pinned),
      });
    }
    if (actions.openProjectSettings) {
      commands.push({
        value: "command:project-settings",
        label: "Project settings",
        detail: group.displayName,
        keywords: ["project settings name icon scripts model workspace grouping checkout remove t3.json", group.displayName],
        closeModal: false,
        group: "settings",
        run: () => actions.openProjectSettings?.(representativeId),
      });
    }
  }
  if (activeThread && actions.restartSession) {
    commands.push({
      value: "command:restart-agent-session",
      label: "Restart agent session",
      detail: activeThread.title,
      keywords: ["restart agent session provider reset reconnect"],
      run: () => actions.restartSession?.(),
    });
  }

  for (const project of state.projects) {
    commands.push({
      value: `project:${project.id}`,
      label: `Switch to project: ${project.title}`,
      detail: project.workspaceRoot ?? project.environmentId,
      keywords: ["project workspace", project.title, project.workspaceRoot ?? ""],
      run: () => actions.selectProject(project.id),
    });
  }
  // Every other keybinding command is listed with its label and terminal chord, so a command with no
  // chord a terminal can type is still reachable. A command whose when-clause fails is listed, but inert.
  const covered = new Set(commands.flatMap((action) => (action.command === undefined ? [] : [action.command])));
  for (const command of allKeybindingCommands(effectiveTuiKeybindings(state.resolvedKeybindings))) {
    if (covered.has(command)) continue;
    const availability = tuiCommandAvailability(command, state);
    const runnable = availability === "runnable";
    commands.push({
      value: `keybinding:${command}`,
      command,
      group: "commands",
      label: keybindingCommandLabel(command),
      detail: [tuiCommandChordLabel(command, state.resolvedKeybindings) ?? "palette only", PALETTE_AVAILABILITY_NOTES[availability]]
        .filter((part) => part !== undefined)
        .join(" · "),
      keywords: [command],
      closeModal: false,
      run: () => {
        if (!runnable) return;
        closeModal(actions);
        invokeTuiKeybindingCommand(command, state, actions);
      },
    });
  }
  for (const thread of state.threads) {
    const project = state.projects.find((candidate) => candidate.id === thread.projectId);
    commands.push({
      value: `thread:${thread.id}`,
      label: `Switch to thread: ${thread.title}`,
      detail: [project?.title, thread.branch, thread.modelLabel].filter(Boolean).join(" · "),
      keywords: ["thread conversation", thread.title, thread.branch ?? ""],
      run: () => {
        actions.selectProject(thread.projectId);
        actions.selectThread(thread.id);
      },
    });
  }
  return commands;
}

function executePaletteAction(action: CommandPaletteAction | undefined, actions: TuiAppActions): void {
  if (!action) return;
  action.run();
  if (action.closeModal !== false) closeModal(actions);
}

interface CommandPaletteViewState {
  query: string;
  highlightedIndex: number;
  offset: number;
  generation: number;
}

const commandPaletteViewStates = new WeakMap<Frame, CommandPaletteViewState>();

function commandPaletteViewState(frame: Frame): CommandPaletteViewState {
  let state = commandPaletteViewStates.get(frame);
  if (!state) {
    state = { query: "", highlightedIndex: 0, offset: 0, generation: 0 };
    commandPaletteViewStates.set(frame, state);
  }
  return state;
}

function paletteCtrlLetter(key: Key, letter: string): boolean {
  return key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === letter;
}

function movePaletteHighlight(
  state: CommandPaletteViewState,
  count: number,
  key: Key,
  pageSize: number,
): boolean {
  if (count <= 0) return false;
  const last = count - 1;
  const current = Math.max(0, Math.min(last, state.highlightedIndex));
  if (key.name === "down" || paletteCtrlLetter(key, "n")) {
    state.highlightedIndex = current >= last ? 0 : current + 1;
    return true;
  }
  if (key.name === "up" || paletteCtrlLetter(key, "p")) {
    state.highlightedIndex = current <= 0 ? last : current - 1;
    return true;
  }
  if (key.name === "pagedown") {
    state.highlightedIndex = Math.min(last, current + Math.max(1, pageSize));
    return true;
  }
  if (key.name === "pageup") {
    state.highlightedIndex = Math.max(0, current - Math.max(1, pageSize));
    return true;
  }
  if (key.name === "home" && !key.ctrl) {
    state.highlightedIndex = 0;
    return true;
  }
  if (key.name === "end" && !key.ctrl) {
    state.highlightedIndex = last;
    return true;
  }
  return false;
}

export function renderCommandPalette(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  Dialog.Root(
    frame,
    {
      id: "t3-command-palette-dialog",
      label: "Command palette",
      title: "Command Palette",
      defaultOpen: true,
      onOpenChange: (open) => {
        if (!open) closeModal(actions);
      },
    },
    (dialog) => {
      const width = Math.max(24, Math.min(76, frame.rect.columns - 4));
      const height = Math.max(10, Math.min(22, frame.rect.rows - 4));
      const rect = center(frame.rect, width, height);
      renderDialogBackdrop(frame, rect, "t3-command-palette-backdrop", () => closeModal(actions), "Dismiss command palette");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "Command Palette");
        renderDialogCloseButton(frame, rect, "t3-command-palette-close", () => closeModal(actions), styles);
        const viewState = commandPaletteViewState(frame);
        if (viewState.generation !== 0 && frame.generation > viewState.generation + 1) {
          viewState.query = "";
          viewState.highlightedIndex = 0;
          viewState.offset = 0;
        }
        viewState.generation = frame.generation;
        let visibleActions: CommandPaletteAction[] = [];
        let viewportRows = 1;
        const highlightedIndex = () =>
          visibleActions.length === 0
            ? 0
            : Math.max(0, Math.min(visibleActions.length - 1, viewState.highlightedIndex));
        const executeHighlighted = () =>
          executePaletteAction(visibleActions[highlightedIndex()], actions);
        // Escape closes the palette ahead of its filter field, as web's palette scope does in the capture
        // phase; Ctrl+K is `commandPalette.toggle`, which reaches the app's palette scope through the trap.
        shortcuts.registerDrawn(frame, {}, {
          capture: true,
          onKeyDown: (key) => {
            if (key.name !== "escape" || !key.alone) return false;
            closeModal(actions);
            return true;
          },
        });
        const handleKey = (key: Key): boolean => {
          if (key.event === "release") return false;
          if (key.name === "enter" && key.alone && !key.ctrl && !key.alt) {
            executeHighlighted();
            return true;
          }
          return movePaletteHighlight(viewState, visibleActions.length, key, viewportRows);
        };
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-command-palette-trap",
            onKey: handleKey,
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        Input.Root(
          frame,
          {
            id: "t3-command-palette-input",
            label: "Command filter",
            placeholder: "Type a command, project, or thread…",
            onSubmit: executeHighlighted,
          },
          (input) => {
            const content = {
              x: rect.x + 1,
              y: rect.y + 1,
              columns: rect.columns - 2,
              rows: rect.rows - 2,
            };
            if (content.rows <= 1) return;
            text(frame, content.x, content.y, "❯", styles.surfaces.modal.accent, content);
            Input.Field(input, {
              x: content.x + 2,
              y: content.y,
              columns: Math.max(1, content.columns - 2),
              rows: 1,
            });
            const query = input.state.value.get();
            if (query !== viewState.query) {
              viewState.query = query;
              viewState.highlightedIndex = 0;
              viewState.offset = 0;
            }
            const allActions = buildCommandPaletteActions(state, actions);
            const trimmedQuery = query.trimStart();
            const actionsOnly = trimmedQuery.startsWith(">");
            const searchQuery = actionsOnly ? trimmedQuery.slice(1).trimStart() : query;
            // Every keybinding command is searchable, but the long "All commands" list opens only on a query or `>`.
            const showAllCommands = actionsOnly || searchQuery.trim().length > 0;
            const pool = allActions.filter((action) => {
              const group = paletteGroupOf(action);
              if (group === "commands") return showAllCommands;
              return !actionsOnly || (group !== "recent-threads" && group !== "projects");
            });
            visibleActions = groupPaletteActions(
              rankPaletteActions(pool, searchQuery),
              !actionsOnly && searchQuery.trim().length === 0,
            );
            viewState.highlightedIndex = highlightedIndex();
            text(frame, content.x, content.y + 1, "─".repeat(content.columns), styles.surfaces.modal.rule, content);
            const footerY = content.y + content.rows - 1;
            const listRect = {
              x: content.x,
              y: content.y + 2,
              columns: content.columns,
              rows: Math.max(0, content.rows - 3),
            };
            text(frame, content.x + 1, footerY, truncate(PALETTE_FOOTER, Math.max(0, content.columns - 2)), styles.surfaces.modal.muted, content);
            viewportRows = Math.max(1, listRect.rows);
            if (visibleActions.length === 0) {
              text(
                frame,
                listRect.x + 1,
                listRect.y + 1,
                actionsOnly ? "No matching actions." : "No matching commands, projects, or threads.",
                styles.surfaces.modal.muted,
                listRect,
              );
              return;
            }
            // One visual entry per group heading and per action; only actions can be highlighted.
            type PaletteEntry =
              | { readonly kind: "header"; readonly title: string }
              | { readonly kind: "action"; readonly actionIndex: number; readonly action: CommandPaletteAction };
            const entries: PaletteEntry[] = [];
            let lastGroup: CommandPaletteGroup | null = null;
            visibleActions.forEach((action, actionIndex) => {
              const group = paletteGroupOf(action);
              if (group !== lastGroup) {
                entries.push({ kind: "header", title: PALETTE_GROUP_TITLES[group] });
                lastGroup = group;
              }
              entries.push({ kind: "action", actionIndex, action });
            });
            Listbox.Root(
              frame,
              {
                id: "t3-command-palette-list",
                label: "Commands",
                items: visibleActions.map((action) => ({ value: action.value, label: action.label })),
                onValueChange: (value) =>
                  executePaletteAction(
                    visibleActions.find((action) => action.value === value),
                    actions,
                  ),
              },
              (list) =>
                Listbox.Content(list, listRect, (contentPart) => {
                  const index = highlightedIndex();
                  const entryIndex = Math.max(0, entries.findIndex((entry) => entry.kind === "action" && entry.actionIndex === index));
                  // Keep the group heading in view when the first action of a group is highlighted.
                  const target = entries[entryIndex - 1]?.kind === "header" ? entryIndex - 1 : entryIndex;
                  const offset = scrollIntoView(viewState.offset, target, contentPart.rect.rows, entries.length);
                  viewState.offset = offset;
                  contentPart.state.offset = offset;
                  for (let row = 0; row < contentPart.rect.rows && offset + row < entries.length; row++) {
                    const entry = entries[offset + row];
                    if (!entry) continue;
                    const rowRect = {
                      x: contentPart.rect.x,
                      y: contentPart.rect.y + row,
                      columns: contentPart.rect.columns,
                      rows: 1,
                    };
                    if (entry.kind === "header") {
                      text(frame, rowRect.x + 1, rowRect.y, truncate(entry.title, Math.max(0, rowRect.columns - 2)), styles.surfaces.modal.subtle, rowRect);
                      continue;
                    }
                    const { action, actionIndex } = entry;
                    const item = { value: action.value, label: action.label };
                    Listbox.Item(
                      contentPart,
                      rowRect,
                      (itemPart) => {
                        const highlighted = actionIndex === index;
                        paint(itemPart.frame, itemPart.rect, highlighted ? styles.surfaces.modal.selected : styles.surfaces.modal.base);
                        const baseStyle = highlighted ? styles.surfaces.modal.selected : styles.surfaces.modal.text;
                        const labelWidth = Math.min(widthOf(itemPart.label), Math.max(0, itemPart.rect.columns - 2));
                        drawMatches(
                          itemPart.frame,
                          itemPart.rect.x + 1,
                          itemPart.rect.y,
                          truncate(itemPart.label, Math.max(0, itemPart.rect.columns - 2)),
                          searchQuery,
                          baseStyle,
                          itemPart.rect,
                          highlighted ? styles.surfaces.popoverSelected.match : styles.surfaces.modal.match,
                        );
                        if (action.detail && labelWidth + 3 < itemPart.rect.columns) {
                          text(
                            itemPart.frame,
                            itemPart.rect.x + labelWidth + 2,
                            itemPart.rect.y,
                            truncate(action.detail, Math.max(0, itemPart.rect.columns - labelWidth - 3)),
                            highlighted ? styles.surfaces.modal.selected : styles.surfaces.modal.muted,
                            itemPart.rect,
                          );
                        }
                      },
                      item,
                    );
                  }
                }),
            );
          },
        );
      });
    },
  );
}

export function renderSettingsDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  Dialog.Root(
    frame,
    {
      id: "t3-settings-dialog",
      label: "Settings",
      title: "Settings",
      defaultOpen: true,
      onOpenChange: (open) => {
        if (!open) closeModal(actions);
      },
    },
    (dialog) => {
      const preferredColumns = Math.floor(frame.rect.columns * 0.92);
      const preferredRows = Math.floor(frame.rect.rows * 0.88);
      const rect = center(
        frame.rect,
        Math.max(32, Math.min(118, preferredColumns, frame.rect.columns - 2)),
        Math.max(14, Math.min(36, preferredRows, frame.rect.rows - 2)),
      );
      renderDialogBackdrop(frame, rect, "t3-settings-backdrop", () => closeModal(actions), "Dismiss settings");
      Dialog.Content(dialog, rect, () => {
        const content = paintOpaqueDialogSurface(frame, rect, styles, "Settings");
        renderDialogCloseButton(frame, rect, "t3-settings-close", () => closeModal(actions), styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-settings-trap",
            onKey: (key) => {
              if (key.name === "escape") {
                if (handleSettingsEscape(actions)) return true;
                closeModal(actions);
                return true;
              }
              if ((key.ctrl || key.alt) && key.name === "char" && key.text === ",") {
                closeModal(actions);
                return true;
              }
              return handleSettingsPaneKey(frame, actions, key);
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        renderSettingsTwoPane(frame, content, state, actions, styles);
      });
    },
  );
}

type SurfaceListContentPart = Parameters<NonNullable<Parameters<typeof Listbox.Content>[2]>>[0];

/**
 * Draws Listbox rows on a solid surface palette (full-width highlight row, no default-bg inverse pills).
 * `render` paints the row text; it receives whether the row is highlighted.
 */
function drawSurfaceListRows(
  content: SurfaceListContentPart,
  palette: T3SurfacePalette,
  items: readonly { readonly value: string; readonly label: string }[],
  render: (itemPart: { readonly frame: Frame; readonly rect: Rect }, item: { readonly value: string; readonly label: string }, highlighted: boolean) => void,
): void {
  const current = content.api.current();
  const index = Math.max(0, items.findIndex((item) => item.value === current));
  const offset = scrollIntoView(content.state.offset, index, content.rect.rows, items.length);
  content.state.offset = offset;
  paint(content.frame, content.rect, palette.base);
  for (let row = 0; row < content.rect.rows && offset + row < items.length; row += 1) {
    const item = items[offset + row];
    if (!item) continue;
    Listbox.Item(
      content,
      { x: content.rect.x, y: content.rect.y + row, columns: content.rect.columns, rows: 1 },
      (itemPart) => {
        const highlighted = item.value === current;
        paint(itemPart.frame, itemPart.rect, highlighted ? palette.selected : palette.base);
        render(itemPart, item, highlighted);
      },
      item,
    );
  }
}

export function renderConnectDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  Dialog.Root(
    frame,
    {
      id: "t3-connect-dialog",
      label: "Connection",
      title: "Connection",
      defaultOpen: true,
      onOpenChange: (open) => {
        if (!open) closeModal(actions);
      },
    },
    (dialog) => {
      const rect = center(
        frame.rect,
        Math.max(30, Math.min(64, frame.rect.columns - 6)),
        Math.max(11, Math.min(16, frame.rect.rows - 6)),
      );
      renderDialogBackdrop(frame, rect, "t3-connect-backdrop", () => closeModal(actions), "Dismiss connection dialog");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "Connection");
        renderDialogCloseButton(frame, rect, "t3-connect-close", () => closeModal(actions), styles);
        const content = { x: rect.x + 2, y: rect.y + 2, columns: rect.columns - 4, rows: rect.rows - 4 };
        const kind = connectionKind(state.connection.phase);
        const modal = styles.surfaces.modal;
        const phaseStyle = kind === "connected" ? modal.success : kind === "pending" ? modal.warning : kind === "error" ? modal.danger : modal.muted;
        text(frame, content.x, content.y, `Phase: ${state.connection.phase}`, phaseStyle, content);
        text(frame, content.x, content.y + 1, `Server: ${state.connection.serverOrigin ?? "discovering…"}`, styles.surfaces.modal.text, content);
        text(frame, content.x, content.y + 2, `Environment: ${state.connection.environmentName ?? "local"}`, styles.surfaces.modal.text, content);
        let row = content.y + 4;
        if (state.connection.errorMessage) {
          for (const line of wrap(state.connection.errorMessage, Math.max(4, content.columns)).slice(0, 3)) {
            text(frame, content.x, row, line, modal.danger, content);
            row++;
          }
        } else {
          text(frame, content.x, row, "No connection error reported.", styles.surfaces.modal.muted, content);
          row++;
        }
        const connectItems = [
          { value: "reconnect", label: "Reconnect" },
          { value: "close", label: "Close" },
        ];
        Listbox.Root(
          frame,
          {
            id: "t3-connect-actions",
            label: "Connection actions",
            items: connectItems,
            onValueChange: (value) => {
              if (value === "reconnect") actions.reconnect();
              if (value === "close") closeModal(actions);
            },
          },
          (list) =>
            Listbox.Content(
              list,
              {
                x: content.x,
                y: Math.min(content.y + content.rows - 2, row + 1),
                columns: content.columns,
                rows: 2,
              },
              (contentPart) =>
                drawSurfaceListRows(contentPart, modal, connectItems, (itemPart, item, highlighted) => {
                  text(itemPart.frame, itemPart.rect.x + 1, itemPart.rect.y, item.label, highlighted ? modal.selected : modal.text, itemPart.rect);
                }),
            ),
        );
      });
    },
  );
}

function patchToLines(
  patch: string,
  styles: T3Styles,
  frame: Frame,
  highlighter?: SyntaxHighlighter,
  surface?: T3SurfacePalette,
): Line[] {
  if (highlighter) {
    try {
      const highlighted = highlighter.highlightCodeToLines(patch, "diff", frame.styles);
      if (highlighted.length > 0) return highlighted;
    } catch {}
  }
  const palette = surface;
  return patch.split(/\r?\n/).map((line) => {
    const style = line.startsWith("+") && !line.startsWith("+++")
      ? (palette?.success ?? styles.diffAddition)
      : line.startsWith("-") && !line.startsWith("---")
        ? (palette?.danger ?? styles.diffDeletion)
        : line.startsWith("@@")
          ? (palette?.accent ?? styles.diffHunk)
          : (palette?.text ?? styles.surfaces.modal.text);
    return line ? [{ text: line, style }] : [];
  });
}

function selectedDiffFile(files: readonly DiffFileEntry[], selected: string, preferred?: string): DiffFileEntry | null {
  return (
    files.find((file) => file.path === selected) ??
    files.find((file) => file.path === preferred) ??
    files[0] ??
    null
  );
}

export function renderDiffContent(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
  preferredFilePath?: string,
  surface?: T3SurfacePalette,
): void {
  if (options.renderDiff) {
    options.renderDiff(frame, rect, state, actions);
    return;
  }
  if (rect.columns < 8 || rect.rows < 4) return;
  const files = state.diffFiles;
  if (files.length === 0) {
    text(frame, rect.x + 1, rect.y + 1, "No changed files", (surface ?? styles.surfaces.modal).muted, rect);
    return;
  }
  const horizontal = rect.columns >= 46;
  const [fileRect, patchRect] = horizontal
    ? split2(rect, "columns", [Math.min(24, Math.max(16, Math.floor(rect.columns * 0.36))), -1], 1)
    : split2(rect, "rows", [Math.min(6, Math.max(3, Math.floor(rect.rows / 3))), -1], 1);
  const items = files.map((file) => ({
    value: file.path,
    label: `${file.path}  +${file.additions} -${file.deletions}`,
  }));
  Listbox.Root(
    frame,
    {
      id: preferredFilePath ? `t3-diff-files:${preferredFilePath}` : "t3-diff-files",
      label: "Changed files",
      items,
      defaultValue: preferredFilePath ?? files[0]?.path ?? "",
      activation: "automatic",
    },
    (list) => {
      const selected = selectedDiffFile(files, list.state.value.get(), preferredFilePath);
      if (surface) {
        Listbox.Content(list, fileRect, (contentPart) =>
          drawSurfaceListRows(contentPart, surface, items, (itemPart, item, highlighted) => {
            const file = files.find((candidate) => candidate.path === item.value);
            const rowStyle = highlighted ? surface.selected : surface.text;
            const stats = file ? ` +${file.additions} -${file.deletions}` : "";
            const statsWidth = widthOf(stats);
            const pathColumns = Math.max(0, itemPart.rect.columns - statsWidth - 1);
            text(itemPart.frame, itemPart.rect.x + 1, itemPart.rect.y, truncate(item.value, pathColumns), rowStyle, itemPart.rect);
            if (file && pathColumns > 0) {
              const statsX = itemPart.rect.x + itemPart.rect.columns - statsWidth;
              const plusText = ` +${file.additions}`;
              text(itemPart.frame, statsX, itemPart.rect.y, plusText, highlighted ? surface.selected : surface.success, itemPart.rect);
              text(itemPart.frame, statsX + widthOf(plusText), itemPart.rect.y, ` -${file.deletions}`, highlighted ? surface.selected : surface.danger, itemPart.rect);
            }
          }),
        );
      } else {
        Listbox.Content(list, fileRect);
      }
      if (!selected) return;
      if (surface) paint(frame, patchRect, surface.base);
      const lines = patchToLines(selected.patch, styles, frame, options.highlighter, surface);
      ScrollArea.Root(
        frame,
        {
          id: `t3-diff-patch:${preferredFilePath ?? "drawer"}:${selected.path}`,
          label: `Patch ${selected.path}`,
          total: lines.length,
        },
        (area) =>
          ScrollArea.Viewport(area, patchRect, (viewport) => {
            drawLines(frame, viewport.rect, lines, viewport.api.offset());
          }),
      );
    },
  );
}

export function renderDiffDrawer(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  if (rect.columns < 4 || rect.rows < 4) return;
  const focused = frame.focused.startsWith("t3-diff");
  const inner = drawPane(frame, rect, { title: "Diff", focused, styles });
  renderDiffContent(frame, inner, state, actions, styles, options);
}

export function renderDiffModal(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  const filePath = state.modal.kind === "diff" ? state.modal.filePath : undefined;
  Dialog.Root(
    frame,
    {
      id: "t3-diff-dialog",
      label: "Diff",
      title: filePath ? `Diff — ${filePath}` : "Diff",
      defaultOpen: true,
      onOpenChange: (open) => {
        if (!open) closeModal(actions);
      },
    },
    (dialog) => {
      const rect = center(
        frame.rect,
        Math.max(36, frame.rect.columns - 8),
        Math.max(14, frame.rect.rows - 6),
      );
      renderDialogBackdrop(frame, rect, "t3-diff-backdrop", () => closeModal(actions), "Dismiss diff");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, filePath ? `Diff — ${filePath}` : "Diff");
        renderDialogCloseButton(frame, rect, "t3-diff-close", () => closeModal(actions), styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-diff-trap",
            onKey: (key) => {
              if (key.name !== "escape" || key.event === "release") return false;
              closeModal(actions);
              return true;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        renderDiffContent(
          frame,
          { x: rect.x + 1, y: rect.y + 1, columns: rect.columns - 2, rows: rect.rows - 2 },
          state,
          actions,
          styles,
          options,
          filePath,
          styles.surfaces.modal,
        );
      });
    },
  );
}

export function renderConfirmThreadOperationDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (state.modal.kind !== "confirm-thread-operation") {
    clearConfirmDialogFocus(frame);
    return;
  }
  const modal = state.modal;
  renderConfirmDialog(frame, styles, {
    id: "t3-confirm-thread-operation",
    title: modal.title,
    message: modal.message ?? "",
    confirmLabel: modal.operation === "delete" ? "Delete" : modal.operation === "archive" ? "Archive" : "Unpin",
    destructive: modal.operation === "delete",
    focusKey: `${modal.threadId}:${modal.operation}`,
    onConfirm: () => {
      if (modal.operation === "delete") actions.deleteThread?.(modal.threadId);
      else if (modal.operation === "archive") actions.archiveThread?.(modal.threadId, true);
      else actions.pinThread?.(modal.threadId, false);
      closeModal(actions);
    },
    onCancel: () => {
      if (actions.cancelThreadOperation) actions.cancelThreadOperation();
      else closeModal(actions);
    },
  });
}

const revertConfirmFocusIndex = new WeakMap<Frame, { key: string; index: number }>();

export function renderRevertConfirmDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (state.modal.kind !== "revert-confirm") {
    revertConfirmFocusIndex.delete(frame);
    return;
  }
  const modal = state.modal;
  const modalKey = `${modal.threadId}:${modal.messageId}:${modal.turnCount}`;
  let focusEntry = revertConfirmFocusIndex.get(frame);
  if (!focusEntry || focusEntry.key !== modalKey) {
    // Safe default: "Revert and keep changes" never touches the user's files.
    focusEntry = { key: modalKey, index: 2 };
    revertConfirmFocusIndex.set(frame, focusEntry);
  }

  const revert = (restoreFiles: boolean) => {
    revertConfirmFocusIndex.delete(frame);
    actions.revertCheckpoint?.({
      threadId: modal.threadId,
      turnCount: modal.turnCount,
      restoreFiles,
      ...(modal.checkpointId === undefined ? {} : { checkpointId: modal.checkpointId }),
      ...(modal.scopeId === undefined ? {} : { scopeId: modal.scopeId }),
      restorePromptText: modal.promptText,
    });
    closeModal(actions);
  };
  const cancel = () => {
    revertConfirmFocusIndex.delete(frame);
    closeModal(actions);
  };

  const actionsList = [
    { id: "t3-revert-confirm-cancel", label: "[Cancel]", run: cancel, style: styles.surfaces.modal.muted },
    { id: "t3-revert-confirm-files", label: "[Revert files too]", run: () => revert(true), style: styles.surfaces.modal.danger },
    { id: "t3-revert-confirm-keep", label: "[Revert and keep changes]", run: () => revert(false), style: styles.surfaces.modal.accent },
  ] as const;

  Dialog.Root(
    frame,
    {
      id: "t3-revert-confirm",
      label: "Edit from here?",
      title: "Edit from here?",
      open: true,
      onOpenChange: (open) => {
        if (!open) cancel();
      },
    },
    (dialog) => {
      const rect = center(
        frame.rect,
        Math.min(frame.rect.columns, Math.max(62, Math.min(76, frame.rect.columns - 4))),
        Math.min(frame.rect.rows, Math.max(12, Math.min(15, frame.rect.rows - 4))),
      );
      renderDialogBackdrop(frame, rect, "t3-revert-confirm-backdrop", cancel, "Dismiss revert confirmation");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "Edit from here?");
        renderDialogCloseButton(frame, rect, "t3-revert-confirm-close", cancel, styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-revert-confirm-trap",
            onKey: (key) => {
              if (key.event === "release") return false;
              if (key.ctrl || key.alt) return false;
              if (key.name === "escape" && key.alone) {
                cancel();
                return true;
              }
              if (key.name === "left" || (key.name === "tab" && key.shift)) {
                focusEntry.index = (focusEntry.index + actionsList.length - 1) % actionsList.length;
                return true;
              }
              if (key.name === "right" || (key.name === "tab" && !key.shift)) {
                focusEntry.index = (focusEntry.index + 1) % actionsList.length;
                return true;
              }
              if (key.name === "enter" && key.alone) {
                actionsList[focusEntry.index]?.run();
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );

        const content = { x: rect.x + 2, y: rect.y + 2, columns: Math.max(8, rect.columns - 4), rows: Math.max(1, rect.rows - 4) };
        const description = "Rewind thread to this message and restore it into the composer. “Revert files too” also undoes your own edits.";
        const descLines = wrap(description, content.columns).slice(0, 4);
        let y = content.y;
        for (const line of descLines) {
          if (y >= rect.y + rect.rows - 3) break;
          text(frame, content.x, y, line, styles.surfaces.modal.muted, content);
          y += 1;
        }
        const previewText = modal.promptText.trim();
        if (previewText.length > 0 && y < rect.y + rect.rows - 2) {
          y += 1;
          const previewLines = wrap(previewText, Math.max(8, content.columns - 2)).slice(0, 2);
          for (const line of previewLines) {
            if (y >= rect.y + rect.rows - 2) break;
            text(frame, content.x, y, "│", styles.surfaces.modal.border, content);
            text(frame, content.x + 2, y, line, styles.surfaces.modal.text, content);
            y += 1;
          }
        }

        const footerY = rect.y + rect.rows - 2;
        let buttonX = content.x;
        actionsList.forEach((action, index) => {
          const width = widthOf(action.label) + 1;
          if (buttonX + width > content.x + content.columns + 1) return;
          const btnRect = { x: buttonX, y: footerY, columns: width, rows: 1 };
          const selected = focusEntry.index === index;
          if (selected) paint(frame, btnRect, styles.popoverSelected);
          renderModalPressButton(
            frame,
            btnRect,
            action.id,
            action.label,
            action.run,
            selected ? styles.popoverSelected : action.style,
          );
          buttonX += width + 1;
        });
      });
    },
  );
}

export function renderActiveModal(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  if (state.modal.kind !== "confirm-thread-operation" && state.modal.kind !== "confirm") clearConfirmDialogFocus(frame);
  if (state.modal.kind !== "server-launch") clearServerLaunchDialogFocus(frame);
  if (state.modal.kind !== "revert-confirm") revertConfirmFocusIndex.delete(frame);
  if ("returnTo" in state.modal && state.modal.returnTo === "settings") holdSettingsPane(actions, frame);
  if (state.modal.kind === "command-palette") renderCommandPalette(frame, state, actions, styles);
  else if (state.modal.kind === "settings") renderSettingsDialog(frame, state, actions, styles);
  else if (state.modal.kind === "connect") renderConnectDialog(frame, state, actions, styles);
  else if (state.modal.kind === "server-launch") renderServerLaunchDialog(frame, state, actions, styles);
  else if (state.modal.kind === "diff") renderDiffModal(frame, state, actions, styles, options);
  else if (state.modal.kind === "confirm-thread-operation") renderConfirmThreadOperationDialog(frame, state, actions, styles);
  else if (state.modal.kind === "confirm") renderConfirmModal(frame, state, actions, styles);
  else if (state.modal.kind === "revert-confirm") renderRevertConfirmDialog(frame, state, actions, styles);
  else if (state.modal.kind === "worktree-repositories") renderWorktreeRepositoriesMenu(frame, state, actions, styles);
  else if (state.modal.kind === "worktree-layout-approval") renderWorktreeLayoutApprovalDialog(frame, state, actions, styles);
  else if (state.modal.kind === "add-project") renderAddProjectDialog(frame, state, actions, styles);
  else if (state.modal.kind === "clone-project") renderCloneProjectDialog(frame, state, actions, styles);
  else if (state.modal.kind === "attach") renderAttachDialog(frame, state, actions, styles);
  else if (state.modal.kind === "attachment-preview") renderAttachmentPreviewDialog(frame, state, actions, styles);
  else if (state.modal.kind === "file-preview") renderFilePreviewDialog(frame, state, actions, styles, options);
  else if (state.modal.kind === "branch-toolbar") renderBranchToolbarDialog(frame, state, actions, styles);
  else if (state.modal.kind === "provider-auth") renderProviderAuthDialog(frame, state, actions, styles, options);
  else if (state.modal.kind === "mcp-sign-in") renderMcpSignInDialog(frame, state, actions, styles);
  else if (state.modal.kind === "chatgpt-welcome") renderChatGptWelcomeDialog(frame, state, actions, styles, options);
  else if (state.modal.kind === "add-provider") renderAddProviderDialog(frame, state, actions, styles, options);
  else if (state.modal.kind === "custom-model-editor") renderCustomModelEditorDialog(frame, state, actions, styles);
  else if (state.modal.kind === "text-generator-models") renderTextGeneratorModelsDialog(frame, state, actions, styles);
  else if (state.modal.kind === "keybinding-editor") renderKeybindingEditorDialog(frame, state, actions, styles);
  else if (state.modal.kind === "recent-threads") renderRecentThreadSwitcher(frame, state, actions, styles, options);
  else if (state.modal.kind === "keybinding-when") renderKeybindingWhenDialog(frame, state, actions, styles);
  else if (state.modal.kind === "project-script-editor") renderProjectScriptEditorDialog(frame, state, actions, styles);
  else if (state.modal.kind === "thread-group-dialog") renderThreadGroupDialog(frame, state, actions, styles);
  else if (state.modal.kind === "pasted-secret") renderPastedSecretDialog(frame, state, actions, styles);
}
