import {
  center,
  definePrimitive,
  Dialog,
  drawLines,
  drawMatches,
  type Frame,
  Input,
  type Key,
  type Line,
  Listbox,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  ScrollArea,
  scrollIntoView,
  Tabs,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import { drawPane, split2 } from "./layout.ts";
import { connectionKind, type T3Styles } from "./theme.ts";
import type {
  DiffFileEntry,
  SyntaxHighlighter,
  T3AppRenderOptions,
  TuiAppActions,
  TuiAppState,
} from "./types.ts";

export { renderWorkspaceView } from "./workspaceViews.ts";

interface ModalShortcutTrapProps extends RootProps {
  onKey: (key: Key) => boolean;
}

const ModalShortcutTrap = definePrimitive({
  name: "t3-modal-shortcut-trap",
  state: (_context: PrimitiveContext<ModalShortcutTrapProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      trap: true,
      keys: (key, part) => part.props.onKey(key),
    });
    return { Root, Trap };
  },
});

function closeModal(actions: TuiAppActions): void {
  actions.setModal({ kind: "none" });
}

export interface CommandPaletteAction {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
  readonly keywords?: readonly string[];
  readonly closeModal?: boolean;
  run(): void;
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

export function buildCommandPaletteActions(state: TuiAppState, actions: TuiAppActions): CommandPaletteAction[] {
  const commands: CommandPaletteAction[] = [
    {
      value: "command:settings",
      label: "Open settings",
      detail: "preferences, projects, diagnostics",
      keywords: ["settings preferences configure"],
      closeModal: false,
      run: () => actions.setModal({ kind: "settings" }),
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
      label: state.sidebarVisible ? "Hide sidebar" : "Show sidebar",
      detail: "ctrl+b",
      keywords: ["toggle sidebar projects threads"],
      run: () => actions.toggleSidebar(),
    },
    {
      value: "command:toggle-diff",
      label: state.diffDrawerVisible ? "Hide diff drawer" : "Show diff drawer",
      detail: "ctrl+d",
      keywords: ["toggle diff drawer hide show diff drawer"],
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
      label: "Reconnect to T3 server",
      detail: state.connection.serverOrigin ?? state.connection.phase,
      keywords: ["server reconnect connection retry"],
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

  if (actions.toggleTerminalDrawer) {
    commands.push({
      value: "command:toggle-terminal",
      label: "Toggle terminal drawer",
      detail: `ctrl+j · ${state.terminalDrawerVisible === true ? "visible" : "hidden"}`,
      keywords: ["terminal shell drawer console"],
      run: () => actions.toggleTerminalDrawer?.(),
    });
  }
  if (state.canStopRun === true && actions.stopActiveRun) {
    commands.push({
      value: "command:stop-active-run",
      label: "Stop active run",
      detail: "ctrl+.",
      keywords: ["interrupt cancel stop running turn"],
      run: () => actions.stopActiveRun?.(),
    });
  }
  if (state.activeProjectId) {
    const project = state.projects.find((candidate) => candidate.id === state.activeProjectId);
    commands.push({
      value: "command:new-thread",
      label: "New thread in active project",
      detail: `ctrl+n${project ? ` · ${project.title}` : ""}`,
      keywords: ["create new thread project"],
      run: () => {
        if (state.activeProjectId) actions.createThread(state.activeProjectId);
      },
    });
  }

  const activeThread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  if (activeThread && actions.pinThread) {
    commands.push({
      value: "command:pin-active-thread",
      label: activeThread.pinned === true ? "Unpin active thread" : "Pin active thread",
      detail: activeThread.title,
      keywords: ["pin unpin favorite thread"],
      run: () => actions.pinThread?.(activeThread.id, activeThread.pinned !== true),
    });
  }
  if (activeThread && actions.settleThread) {
    const settled = activeThread.status === "settled";
    commands.push({
      value: "command:settle-active-thread",
      label: settled ? "Unsettle active thread" : "Settle active thread",
      detail: activeThread.title,
      keywords: ["settle unsettle complete thread"],
      run: () => actions.settleThread?.(activeThread.id, !settled),
    });
  }
  if (activeThread && actions.archiveThread) {
    commands.push({
      value: "command:archive-active-thread",
      label: activeThread.archived === true ? "Unarchive active thread" : "Archive active thread",
      detail: activeThread.title,
      keywords: ["archive unarchive thread"],
      run: () => actions.archiveThread?.(activeThread.id, activeThread.archived !== true),
    });
  }

  if (actions.setActiveView) {
    const views = [
      ["threads", "Threads"],
      ["pull-requests", "Pull Requests"],
      ["issues", "Issues"],
      ["usage", "Usage"],
      ["workflows", "Workflows"],
    ] as const;
    for (const [view, label] of views) {
      commands.push({
        value: `command:view:${view}`,
        label: `Switch view: ${label}`,
        detail: state.activeView === view || (view === "threads" && state.activeView === undefined) ? "current" : "workspace",
        keywords: [`workspace view ${label.toLowerCase()}`],
        run: () => actions.setActiveView?.(view),
      });
    }
  }
  if (actions.setInteractionMode) {
    const mode = state.composerControls?.interactionMode ?? "default";
    commands.push(
      {
        value: "command:mode:plan",
        label: "Switch mode: Plan",
        detail: mode === "plan" ? "current" : "interaction mode",
        keywords: ["plan planning mode"],
        run: () => actions.setInteractionMode?.("plan"),
      },
      {
        value: "command:mode:default",
        label: "Switch mode: Default",
        detail: mode === "default" ? "current" : "interaction mode",
        keywords: ["default mode"],
        run: () => actions.setInteractionMode?.("default"),
      },
    );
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
      Dialog.Content(dialog, rect, () => {
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-command-palette-trap",
            onKey: (key) => {
              if (
                key.name === "escape" ||
                (key.ctrl && key.name === "char" && key.text.toLowerCase() === "k")
              ) {
                closeModal(actions);
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        let visibleActions: CommandPaletteAction[] = [];
        const executeFirst = () => executePaletteAction(visibleActions[0], actions);
        Input.Root(
          frame,
          {
            id: "t3-command-palette-input",
            label: "Command filter",
            placeholder: "Type a command, project, or thread…",
            onSubmit: executeFirst,
          },
          (input) => {
            const content = {
              x: rect.x + 1,
              y: rect.y + 1,
              columns: rect.columns - 2,
              rows: rect.rows - 2,
            };
            if (content.rows <= 1) return;
            text(frame, content.x, content.y, "❯", styles.accent, content);
            Input.Field(input, {
              x: content.x + 2,
              y: content.y,
              columns: Math.max(1, content.columns - 2),
              rows: 1,
            });
            const query = input.state.value.get();
            const allActions = buildCommandPaletteActions(state, actions);
            visibleActions = rankPaletteActions(allActions, query);
            text(frame, content.x, content.y + 1, "─".repeat(content.columns), styles.paneBorder, content);
            const listRect = {
              x: content.x,
              y: content.y + 2,
              columns: content.columns,
              rows: Math.max(0, content.rows - 2),
            };
            if (visibleActions.length === 0) {
              text(frame, listRect.x + 1, listRect.y + 1, "No matching commands", styles.muted, listRect);
              return;
            }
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
                  const items = contentPart.api.items();
                  const current = contentPart.api.current();
                  const index = Math.max(0, items.findIndex((item) => item.value === current));
                  const offset = scrollIntoView(contentPart.state.offset, index, contentPart.rect.rows, items.length);
                  contentPart.state.offset = offset;
                  for (let row = 0; row < contentPart.rect.rows && offset + row < items.length; row++) {
                    const item = items[offset + row];
                    if (!item) continue;
                    Listbox.Item(
                      contentPart,
                      {
                        x: contentPart.rect.x,
                        y: contentPart.rect.y + row,
                        columns: contentPart.rect.columns,
                        rows: 1,
                      },
                      (itemPart) => {
                        const action = visibleActions.find((candidate) => candidate.value === itemPart.value);
                        const labelWidth = Math.min(widthOf(itemPart.label), Math.max(0, itemPart.rect.columns - 2));
                        drawMatches(
                          itemPart.frame,
                          itemPart.rect.x + 1,
                          itemPart.rect.y,
                          truncate(itemPart.label, Math.max(0, itemPart.rect.columns - 2)),
                          query,
                          itemPart.style,
                          itemPart.rect,
                          styles.sidebarMatch,
                        );
                        if (action?.detail && labelWidth + 3 < itemPart.rect.columns) {
                          text(
                            itemPart.frame,
                            itemPart.rect.x + labelWidth + 2,
                            itemPart.rect.y,
                            truncate(action.detail, Math.max(0, itemPart.rect.columns - labelWidth - 3)),
                            styles.muted,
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

const SETTINGS_TABS = [
  { value: "connection", label: "Connection" },
  { value: "models", label: "Models" },
  { value: "display", label: "Display" },
  { value: "keybindings", label: "Keybindings" },
  { value: "projects", label: "Projects" },
  { value: "diagnostics", label: "Diagnostics" },
] as const;

function renderSettingsConnection(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const kind = connectionKind(state.connection.phase);
  const lines = [
    `Status: ${state.connection.phase}`,
    `Server: ${state.connection.serverOrigin ?? "not configured"}`,
    `Environment: ${state.connection.environmentName ?? state.settings.environmentName ?? "local"}`,
    `Auto-sync: ${state.settings.autoSyncEnabled ? "enabled" : "disabled"}`,
  ];
  lines.slice(0, Math.max(0, rect.rows - 4)).forEach((line, index) => {
    text(frame, rect.x, rect.y + index, line, index === 0 ? styles.connection[kind] : styles.text, rect);
  });
  if (state.connection.errorMessage) {
    wrap(state.connection.errorMessage, Math.max(4, rect.columns)).slice(0, 2).forEach((line, index) => {
      text(frame, rect.x, rect.y + 4 + index, line, styles.status.error, rect);
    });
  }
  Listbox.Root(
    frame,
    {
      id: "t3-settings-connection-actions",
      label: "Connection actions",
      items: [
        { value: "reconnect", label: "Reconnect now" },
        { value: "close", label: "Close settings" },
      ],
      onValueChange: (value) => {
        if (value === "reconnect") actions.reconnect();
        if (value === "close") closeModal(actions);
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + Math.max(4, rect.rows - 3),
        columns: rect.columns,
        rows: Math.min(3, rect.rows),
      }),
  );
}

function renderSettingsModels(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const providerOptions = state.settings.providerModels ?? [];
  const defaultProviderLabel = providerOptions.find(
    (option) => option.provider === state.settings.defaultProvider && option.model === state.settings.defaultModel,
  )?.providerLabel ?? state.settings.defaultProvider;
  const defaultLabel = defaultProviderLabel
    ? `${defaultProviderLabel} · ${state.settings.defaultModel ?? "not selected"}`
    : (state.settings.defaultModel ?? "not selected");
  text(frame, rect.x, rect.y, `Default model: ${defaultLabel}`, styles.text, rect);
  if (providerOptions.length === 0 && state.settings.availableModels.length === 0) {
    text(frame, rect.x, rect.y + 2, "No models reported by the server yet.", styles.muted, rect);
    return;
  }

  if (providerOptions.length > 0) {
    const valueOf = (option: (typeof providerOptions)[number]) => `${option.provider}\u0000${option.model}`;
    const selected =
      providerOptions.find(
        (option) =>
          option.model === state.settings.defaultModel &&
          (state.settings.defaultProvider === undefined || option.provider === state.settings.defaultProvider),
      ) ?? providerOptions.find((option) => option.model === state.settings.defaultModel);
    Listbox.Root(
      frame,
      {
        id: "t3-settings-model-list",
        label: "Models grouped by provider",
        items: providerOptions.map((option) => ({
          value: valueOf(option),
          label: `${option.providerLabel} · ${option.model}`,
        })),
        ...(selected ? { value: valueOf(selected) } : {}),
        onValueChange: (value) => {
          const option = providerOptions.find((candidate) => valueOf(candidate) === value);
          if (!option) return;
          if (actions.selectProviderModel) actions.selectProviderModel(option.provider, option.model);
          else actions.selectModel(option.model);
        },
      },
      (list) =>
        Listbox.Content(list, {
          x: rect.x,
          y: rect.y + 2,
          columns: rect.columns,
          rows: Math.max(0, rect.rows - 2),
        }),
    );
    return;
  }

  Listbox.Root(
    frame,
    {
      id: "t3-settings-model-list",
      label: "Models",
      items: state.settings.availableModels.map((model) => ({ value: model, label: model })),
      value: state.settings.defaultModel,
      onValueChange: (value) => actions.selectModel(value),
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 2,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 2),
      }),
  );
}

function renderSettingsDisplay(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const sidebarWidth =
    state.sidebarWidth ?? Math.max(24, Math.min(32, Math.floor(frame.rect.columns * 0.24)));
  const terminalVisible = state.terminalDrawerVisible === true;
  text(frame, rect.x, rect.y, `Theme: ${state.settings.themeName}`, styles.text, rect);
  text(
    frame,
    rect.x,
    rect.y + 1,
    `Sidebar width: ${sidebarWidth} · Terminal drawer: ${terminalVisible ? "shown" : "hidden"}`,
    styles.text,
    rect,
  );
  text(frame, rect.x, rect.y + 2, "Diff layout & workspace display", styles.muted, rect);
  Listbox.Root(
    frame,
    {
      id: "t3-settings-diff-layout",
      label: "Display options",
      items: [
        { value: "unified", label: "Unified diff" },
        { value: "split", label: "Split diff" },
        { value: "sidebar-width-down", label: `- Sidebar width (now ${sidebarWidth})` },
        { value: "sidebar-width-up", label: `+ Sidebar width (now ${sidebarWidth})` },
        { value: "terminal-drawer", label: `${terminalVisible ? "Hide" : "Show"} terminal drawer` },
      ],
      value: state.settings.diffLayout,
      onValueChange: (value) => {
        if (value === "unified" || value === "split") actions.updateDiffLayout(value);
        else if (value === "sidebar-width-down") actions.resizeSidebar?.(sidebarWidth - 3);
        else if (value === "sidebar-width-up") actions.resizeSidebar?.(sidebarWidth + 3);
        else if (value === "terminal-drawer") actions.toggleTerminalDrawer?.();
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 3,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 3),
      }),
  );
}

function renderSettingsProjects(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  text(frame, rect.x, rect.y, `Loaded projects: ${state.projects.length}`, styles.text, rect);
  if (state.projects.length === 0) {
    text(frame, rect.x, rect.y + 2, "No projects reported by the server yet.", styles.muted, rect);
    return;
  }
  Listbox.Root(
    frame,
    {
      id: "t3-settings-project-list",
      label: "Projects",
      items: state.projects.map((project) => {
        const threadCount = Math.max(
          project.threadIds.length,
          state.threads.filter((thread) => thread.projectId === project.id).length,
        );
        return {
          value: project.id,
          label: `${project.title} · ${threadCount} thread${threadCount === 1 ? "" : "s"} · ${project.workspaceRoot ?? project.environmentId}`,
        };
      }),
      defaultValue: state.activeProjectId ?? undefined,
      onValueChange: (value) => {
        actions.selectProject(value);
        actions.setActiveView?.("threads");
        closeModal(actions);
      },
    },
    (list) =>
      Listbox.Content(list, {
        x: rect.x,
        y: rect.y + 2,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 2),
      }),
  );
}

function renderSettingsDiagnostics(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  styles: T3Styles,
): void {
  const serverConfig = state.serverConfig ?? null;
  const capabilities = serverConfig
    ? Object.entries(serverConfig.environment.capabilities)
        .filter(([, enabled]) => enabled === true)
        .map(([name]) => name)
    : [];
  const providerCount = state.settings.providerModels
    ? new Set(state.settings.providerModels.map((option) => option.provider)).size
    : state.settings.defaultProvider
      ? 1
      : 0;
  const rows = [
    `Server version: ${serverConfig?.environment.serverVersion ?? "unknown"}`,
    `Capabilities: ${capabilities.length > 0 ? `${capabilities.length} (${capabilities.slice(0, 5).join(", ")}${capabilities.length > 5 ? ", …" : ""})` : "not reported"}`,
    `Connection phase: ${state.connection.phase}`,
    `Projects / threads: ${state.projects.length} / ${state.threads.length}`,
    `Providers / models: ${providerCount} / ${state.settings.providerModels?.length ?? state.settings.availableModels.length}`,
    `Runtime mode: ${state.composerControls?.runtimeMode ?? "sandbox"}`,
    `Interaction mode: ${state.composerControls?.interactionMode ?? "default"}`,
    `Diff layout: ${state.settings.diffLayout}`,
    `Active view: ${state.activeView ?? "threads"}`,
    "Config dir: ~/.t3/tui",
  ];
  rows.slice(0, rect.rows).forEach((line, index) => {
    const style = index === 2 ? styles.connection[connectionKind(state.connection.phase)] : index < 2 ? styles.accent : styles.text;
    text(frame, rect.x, rect.y + index, truncate(line, rect.columns), style, rect);
  });
}

function renderSettingsKeybindings(frame: Frame, rect: Rect, styles: T3Styles): void {
  const rows = [
    ["Ctrl+K", "Command palette"],
    ["Ctrl+B", "Toggle sidebar"],
    ["Ctrl+D", "Toggle diff drawer"],
    ["/", "Focus sidebar filter"],
    ["n", "New thread in active project"],
    ["Enter", "Select / submit"],
    ["Esc", "Close dialog"],
    ["←/→", "Approval options and settings tabs"],
    ["c", "Copy selected tool block"],
    ["Ctrl+J", "Toggle terminal drawer"],
    ["Ctrl+N", "New thread in active project"],
    ["Ctrl+.", "Stop active run"],
    ["Alt+←/→", "Resize sidebar"],
  ];
  rows.slice(0, rect.rows).forEach(([keys, description], index) => {
    text(frame, rect.x, rect.y + index, keys ?? "", styles.accent, rect);
    text(frame, rect.x + 12, rect.y + index, description ?? "", styles.text, rect);
  });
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
      const rect = center(
        frame.rect,
        Math.max(32, Math.min(82, frame.rect.columns - 4)),
        Math.max(14, Math.min(25, frame.rect.rows - 4)),
      );
      Dialog.Content(dialog, rect, () => {
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-settings-trap",
            onKey: (key) => {
              if (
                key.name === "escape" ||
                ((key.ctrl || key.alt) && key.name === "char" && key.text === ",")
              ) {
                closeModal(actions);
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        Tabs.Root(
          frame,
          { id: "t3-settings-tabs", label: "Settings tabs", items: [...SETTINGS_TABS] },
          (tabs) => {
            const content = {
              x: rect.x + 2,
              y: rect.y + 2,
              columns: rect.columns - 4,
              rows: rect.rows - 4,
            };
            Tabs.List(tabs, { x: content.x, y: rect.y + 1, columns: content.columns, rows: 1 });
            text(frame, content.x, rect.y + 2, "─".repeat(content.columns), styles.paneBorder, content);
            const body = { x: content.x, y: rect.y + 3, columns: content.columns, rows: Math.max(0, rect.rows - 5) };
            const selected = tabs.api.value();
            if (selected === "connection") renderSettingsConnection(frame, body, state, actions, styles);
            else if (selected === "models") renderSettingsModels(frame, body, state, actions, styles);
            else if (selected === "display") renderSettingsDisplay(frame, body, state, actions, styles);
            else if (selected === "projects") renderSettingsProjects(frame, body, state, actions, styles);
            else if (selected === "diagnostics") renderSettingsDiagnostics(frame, body, state, styles);
            else renderSettingsKeybindings(frame, body, styles);
          },
        );
      });
    },
  );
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
      Dialog.Content(dialog, rect, () => {
        const content = { x: rect.x + 2, y: rect.y + 2, columns: rect.columns - 4, rows: rect.rows - 4 };
        const kind = connectionKind(state.connection.phase);
        text(frame, content.x, content.y, `Phase: ${state.connection.phase}`, styles.connection[kind], content);
        text(frame, content.x, content.y + 1, `Server: ${state.connection.serverOrigin ?? "discovering…"}`, styles.text, content);
        text(frame, content.x, content.y + 2, `Environment: ${state.connection.environmentName ?? "local"}`, styles.text, content);
        let row = content.y + 4;
        if (state.connection.errorMessage) {
          for (const line of wrap(state.connection.errorMessage, Math.max(4, content.columns)).slice(0, 3)) {
            text(frame, content.x, row, line, styles.status.error, content);
            row++;
          }
        } else {
          text(frame, content.x, row, "No connection error reported.", styles.muted, content);
          row++;
        }
        Listbox.Root(
          frame,
          {
            id: "t3-connect-actions",
            label: "Connection actions",
            items: [
              { value: "reconnect", label: "Reconnect" },
              { value: "close", label: "Close" },
            ],
            onValueChange: (value) => {
              if (value === "reconnect") actions.reconnect();
              if (value === "close") closeModal(actions);
            },
          },
          (list) =>
            Listbox.Content(list, {
              x: content.x,
              y: Math.min(content.y + content.rows - 2, row + 1),
              columns: content.columns,
              rows: 2,
            }),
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
): Line[] {
  if (highlighter) {
    try {
      const highlighted = highlighter.highlightCodeToLines(patch, "diff", frame.styles);
      if (highlighted.length > 0) return highlighted;
    } catch {}
  }
  return patch.split(/\r?\n/).map((line) => {
    const style = line.startsWith("+") && !line.startsWith("+++")
      ? styles.diffAddition
      : line.startsWith("-") && !line.startsWith("---")
        ? styles.diffDeletion
        : line.startsWith("@@")
          ? styles.diffHunk
          : styles.text;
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
): void {
  if (options.renderDiff) {
    options.renderDiff(frame, rect, state, actions);
    return;
  }
  if (rect.columns < 8 || rect.rows < 4) return;
  const files = state.diffFiles;
  if (files.length === 0) {
    text(frame, rect.x + 1, rect.y + 1, "No changed files", styles.muted, rect);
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
      Listbox.Content(list, fileRect);
      if (!selected) return;
      const lines = patchToLines(selected.patch, styles, frame, options.highlighter);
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
      Dialog.Content(dialog, rect, () => {
        renderDiffContent(
          frame,
          { x: rect.x + 1, y: rect.y + 1, columns: rect.columns - 2, rows: rect.rows - 2 },
          state,
          actions,
          styles,
          options,
          filePath,
        );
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
  if (state.modal.kind === "command-palette") renderCommandPalette(frame, state, actions, styles);
  else if (state.modal.kind === "settings") renderSettingsDialog(frame, state, actions, styles);
  else if (state.modal.kind === "connect") renderConnectDialog(frame, state, actions, styles);
  else if (state.modal.kind === "diff") renderDiffModal(frame, state, actions, styles, options);
}
