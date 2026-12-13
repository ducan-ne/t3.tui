import { randomUUID } from "node:crypto";

import { AtomRegistry } from "effect/reactivity";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "./rightPanelStore.ts";
import { DEFAULT_RUNTIME_MODE } from "../t3-bridge/index.ts";
import { resolveNewDraftDefaults } from "./draftThreads.ts";
import { projectSettingsScopeFor } from "./projectSettings.ts";
import { settingsScopeContextOf } from "./settingsScopeContext.ts";
import type {
  ActiveDraftViewState,
  ComposerInteractionMode,
  ComposerRuntimeMode,
  TuiAppActions,
  TuiAppState,
  WorkspaceViewKind,
} from "../ui/types.ts";

export interface TuiStore<LiveServices = unknown> {
  readonly registry: AtomRegistry.AtomRegistry;
  getState(): TuiAppState;
  subscribe(listener: () => void): () => void;
  readonly actions: TuiAppActions;
  readonly liveServices?: LiveServices;
  dispose(): void;
}

export interface LocalUsageModelFilterSelection {
  readonly filter: unknown | null;
}

const localUsageModelFilters = new WeakMap<TuiAppActions, LocalUsageModelFilterSelection>();

export function localUsageModelFilterSelection(actions: TuiAppActions): LocalUsageModelFilterSelection | undefined {
  return localUsageModelFilters.get(actions);
}

export function selectLocalUsageModelFilter(actions: TuiAppActions, filter: unknown): void {
  localUsageModelFilters.set(actions, { filter });
}

export function clearLocalUsageModelFilter(actions: TuiAppActions): void {
  localUsageModelFilters.set(actions, { filter: null });
}

export function createInitialAppState(): TuiAppState {
  return {
    connection: {
      phase: "disconnected",
    },
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    activeView: "threads",
    messages: [],
    feedEntries: [],
    checkpoints: [],
    activeRunActive: false,
    canStopRun: false,
    hasEarlierHistory: false,
    historyLoading: false,
    historyError: null,
    threadDetailsOpen: false,
    threadDetailsInlineOpen: true,
    workspaceFiles: [],
    pendingApproval: null,
    pendingUserInput: null,
    diffFiles: [],
    settings: {
      availableModels: [],
      providerModels: [],
      themeName: "default",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
    composerControls: {
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: "default",
    },
    sidebarVisible: true,
    diffDrawerVisible: false,
    terminalDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    statusHint: "Ctrl+K palette · Ctrl+B sidebar · Ctrl+D diff · Ctrl+J term · Alt+←/→ resize · Ctrl+C quit",
  };
}

export function createLocalTuiStore(onQuit?: () => void): TuiStore {
  const registry = AtomRegistry.make();
  let state = createInitialAppState();
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setState = (updater: (prev: TuiAppState) => TuiAppState) => {
    state = updater(state);
    emit();
  };

  const actions: TuiAppActions = {
    selectProject(projectId) {
      setState((prev) => ({
        ...prev,
        activeProjectId: projectId,
        activeDraft: null,
        activeDraftThreadId: null,
      }));
    },
    selectThread(threadId) {
      setState((prev) => ({
        ...prev,
        activeThreadId: threadId,
        activeDraft: null,
        activeDraftThreadId: null,
        activeView: "threads",
      }));
    },
    createThread(projectId) {
      actions.openDraftThread?.(projectId);
    },
    setActiveDraft(draft: ActiveDraftViewState | null) {
      setState((prev) =>
        draft === null
          ? { ...prev, activeDraft: null, activeDraftThreadId: null }
          : {
              ...prev,
              activeDraft: draft,
              activeDraftThreadId: draft.draftId,
              activeThreadId: null,
              activeProjectId: draft.projectId,
              activeEnvironmentId: draft.environmentId,
              activeView: "threads",
              composerControls: {
                ...(prev.composerControls?.provider ? { provider: prev.composerControls.provider } : {}),
                ...(prev.composerControls?.model ? { model: prev.composerControls.model } : {}),
                ...(prev.composerControls?.effort ? { effort: prev.composerControls.effort } : {}),
                runtimeMode: draft.runtimeMode ?? DEFAULT_RUNTIME_MODE,
                interactionMode: draft.interactionMode ?? "default",
              },
            },
      );
    },
    openDraftThread(projectId, openOptions) {
      const current = state;
      const target = openOptions?.openPicker === true
        ? undefined
        : current.projects.find((project) => project.id === (projectId ?? current.activeProjectId)) ?? current.projects[0];
      if (target === undefined) {
        setState((prev) => ({ ...prev, modal: { kind: "new-thread" } }));
        return;
      }
      const defaults = resolveNewDraftDefaults({
        project: null,
        projectHasThreads: current.threads.some((thread) => thread.projectId === target.id),
        carryInteractionMode: current.activeThreadId === null ? null : current.composerControls?.interactionMode ?? null,
      });
      actions.setActiveDraft?.({
        draftId: `draft-${randomUUID()}`,
        projectId: target.id,
        environmentId: target.environmentId,
        projectTitle: target.title,
        envMode: defaults.envMode,
        branch: null,
        worktreePath: null,
        startFromOrigin: defaults.startFromOrigin,
        runtimeMode: defaults.runtimeMode,
        interactionMode: defaults.interactionMode,
        modelLabel: null,
      });
    },
    openNewThreadDialog(openOptions) {
      if (openOptions?.retargetDraftId) {
        setState((prev) => ({
          ...prev,
          modal: {
            kind: "new-thread",
            retargetDraftId: openOptions.retargetDraftId,
            ...(openOptions.initialProjectId === undefined ? {} : { initialProjectId: openOptions.initialProjectId }),
          },
        }));
        return;
      }
      if (openOptions?.forcePicker === true) {
        setState((prev) => ({
          ...prev,
          modal: {
            kind: "new-thread",
            ...(openOptions.initialProjectId === undefined
              ? prev.activeProjectId
                ? { initialProjectId: prev.activeProjectId }
                : {}
              : { initialProjectId: openOptions.initialProjectId }),
          },
        }));
        return;
      }
      const current = state;
      const live = current.projects.filter((project) => project.archived !== true);
      const goDirect = live.length === 1 || (openOptions?.shiftKey === true && live.length > 0);
      if (goDirect) {
        actions.openDraftThread?.(undefined, { openPicker: false });
      } else {
        setState((prev) => ({
          ...prev,
          modal: {
            kind: "new-thread",
            ...(prev.activeProjectId ? { initialProjectId: prev.activeProjectId } : {}),
          },
        }));
      }
    },
    openAddProjectModal(modalOptions) {
      setState((prev) => ({
        ...prev,
        modal: {
          kind: "add-project",
          ...(modalOptions?.environmentId === undefined ? {} : { environmentId: modalOptions.environmentId }),
          ...(modalOptions?.draftId === undefined ? {} : { draftId: modalOptions.draftId }),
        },
      }));
    },
    setThreadDetailsInlineOpen(open: boolean) {
      setState((prev) => ({ ...prev, threadDetailsInlineOpen: open }));
    },
    updateThreadDetailsOrder(order: readonly string[]) {
      setState((prev) => ({
        ...prev,
        clientSettings: prev.clientSettings === undefined
          ? prev.clientSettings
          : { ...prev.clientSettings, threadDetailsOrder: [...order] },
      }));
    },
    submitComposer(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      setState((prev) => ({
        ...prev,
        composerDraft: "",
        messages: [
          ...prev.messages,
          {
            id: `local-${Date.now()}`,
            role: "user",
            text: trimmed,
          },
        ],
      }));
    },
    updateComposerDraft(text) {
      setState((prev) => ({ ...prev, composerDraft: text }));
    },
    respondApproval() {
      setState((prev) => ({ ...prev, pendingApproval: null }));
    },
    respondUserInput() {
      setState((prev) => ({ ...prev, pendingUserInput: null }));
    },
    toggleToolCard(toolId) {
      setState((prev) => ({
        ...prev,
        messages: prev.messages.map((msg) =>
          msg.tools
            ? {
                ...msg,
                tools: msg.tools.map((tool) =>
                  tool.id === toolId ? { ...tool, collapsed: !tool.collapsed } : tool,
                ),
              }
            : msg,
        ),
      }));
    },
    toggleSidebar() {
      setState((prev) => ({ ...prev, sidebarVisible: !prev.sidebarVisible }));
    },
    toggleDiffDrawer() {
      setState((prev) => ({ ...prev, diffDrawerVisible: !prev.diffDrawerVisible }));
    },
    setModal(modal) {
      setState((prev) => ({ ...prev, modal }));
    },
    updateDiffLayout(layout) {
      setState((prev) => ({ ...prev, settings: { ...prev.settings, diffLayout: layout } }));
    },
    selectModel(model) {
      setState((prev) => ({
        ...prev,
        settings: { ...prev.settings, defaultModel: model },
        composerControls: {
          runtimeMode: prev.composerControls?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode: prev.composerControls?.interactionMode ?? "default",
          ...(prev.composerControls?.provider ? { provider: prev.composerControls.provider } : {}),
          ...(prev.composerControls?.effort ? { effort: prev.composerControls.effort } : {}),
          model,
        },
      }));
    },
    selectProviderModel(provider: string, model: string) {
      setState((prev) => ({
        ...prev,
        settings: { ...prev.settings, defaultProvider: provider, defaultModel: model },
        composerControls: {
          runtimeMode: prev.composerControls?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode: prev.composerControls?.interactionMode ?? "default",
          ...(prev.composerControls?.effort ? { effort: prev.composerControls.effort } : {}),
          provider,
          model,
        },
      }));
    },
    resizeSidebar(columns: number) {
      setState((prev) => ({ ...prev, sidebarWidth: Math.max(18, Math.min(56, Math.round(columns))) }));
    },
    resizeDiffDrawer(columns: number) {
      setState((prev) => ({ ...prev, diffDrawerWidth: Math.max(32, Math.min(120, Math.round(columns))) }));
    },
    toggleTerminalDrawer() {
      setState((prev) => ({ ...prev, terminalDrawerVisible: !prev.terminalDrawerVisible }));
    },
    setActiveView(view: WorkspaceViewKind) {
      setState((prev) => ({ ...prev, activeView: view }));
    },
    stopActiveRun() {
      setState((prev) => ({ ...prev, activeRunActive: false, canStopRun: false }));
    },
    loadEarlierHistory() {},
    toggleThreadDetails() {
      setState((prev) => ({ ...prev, threadDetailsOpen: !(prev.threadDetailsOpen ?? false) }));
    },
    clearUsageModelFilter() {
      clearLocalUsageModelFilter(actions);
    },
    pinThread(threadId: string, pinned: boolean) {
      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((thread) => (thread.id === threadId ? { ...thread, pinned } : thread)),
      }));
    },
    archiveThread(threadId: string, archived: boolean) {
      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((thread) => (thread.id === threadId ? { ...thread, archived } : thread)),
      }));
    },
    settleThread(threadId: string, settled: boolean) {
      setState((prev) => ({
        ...prev,
        threads: prev.threads.map((thread) =>
          thread.id === threadId
            ? { ...thread, status: settled ? "settled" : "idle" }
            : thread,
        ),
      }));
    },
    deleteThread(threadId: string) {
      setState((prev) => ({
        ...prev,
        threads: prev.threads.filter((thread) => thread.id !== threadId),
        activeThreadId: prev.activeThreadId === threadId ? null : prev.activeThreadId,
      }));
    },
    regenerateThreadTitle() {},
    setInteractionMode(interactionMode: ComposerInteractionMode) {
      setState((prev) => ({
        ...prev,
        composerControls: {
          runtimeMode: prev.composerControls?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          ...(prev.composerControls?.provider ? { provider: prev.composerControls.provider } : {}),
          ...(prev.composerControls?.model ? { model: prev.composerControls.model } : {}),
          ...(prev.composerControls?.effort ? { effort: prev.composerControls.effort } : {}),
          interactionMode,
        },
      }));
    },
    setRuntimeMode(runtimeMode: ComposerRuntimeMode) {
      setState((prev) => ({
        ...prev,
        composerControls: {
          interactionMode: prev.composerControls?.interactionMode ?? "default",
          ...(prev.composerControls?.provider ? { provider: prev.composerControls.provider } : {}),
          ...(prev.composerControls?.model ? { model: prev.composerControls.model } : {}),
          ...(prev.composerControls?.effort ? { effort: prev.composerControls.effort } : {}),
          runtimeMode,
        },
      }));
    },
    setEffort(effort: string) {
      setState((prev) => ({
        ...prev,
        composerControls: {
          runtimeMode: prev.composerControls?.runtimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode: prev.composerControls?.interactionMode ?? "default",
          ...(prev.composerControls?.provider ? { provider: prev.composerControls.provider } : {}),
          ...(prev.composerControls?.model ? { model: prev.composerControls.model } : {}),
          effort,
        },
      }));
    },
    openThreadActions() {
      setState((prev) => ({ ...prev, modal: { kind: "command-palette" } }));
    },
    stopSubagent() {},
    openCheckpointsSurface() {
      setState((prev) => ({ ...prev, diffDrawerVisible: true }));
    },
    insertComposerText(text: string) {
      setState((prev) => ({ ...prev, composerDraft: `${prev.composerDraft}${text}` }));
    },
    retargetDraftProject(draftId: string, projectId: string) {
      setState((prev) => {
        const target = prev.projects.find((project) => project.id === projectId);
        if (!target) return { ...prev, modal: { kind: "none" } };
        const existing = prev.activeDraft;
        return {
          ...prev,
          activeProjectId: target.id,
          activeDraft:
            existing && existing.draftId === draftId
              ? {
                  ...existing,
                  projectId: target.id,
                  environmentId: target.environmentId,
                  projectTitle: target.title,
                  workspaceRoot: target.workspaceRoot ?? null,
                  branch: null,
                  worktreePath: null,
                }
              : existing ?? null,
          modal: { kind: "none" },
        };
      });
    },
    reopenRightPanelTab() {
      const store = getRightPanelStoreForIntegrationKey(actions);
      store.reopenLastClosedTab(rightPanelThreadKeyFor(state));
      setState((prev) => ({ ...prev, diffDrawerVisible: true }));
    },
    toggleRightPanelDockMode() {
      const store = getRightPanelStoreForIntegrationKey(actions);
      store.cycleMode(rightPanelThreadKeyFor(state));
      setState((prev) => ({ ...prev, diffDrawerVisible: true }));
    },
    revertCheckpoint(input) {
      setState((prev) => ({
        ...prev,
        modal: { kind: "none" },
        ...(typeof input.restorePromptText === "string" && input.restorePromptText.length > 0
          ? { composerDraft: input.restorePromptText }
          : {}),
      }));
    },
    replyToResponse(input) {
      const firstLine = input.text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      if (!firstLine) return;
      const snippet = firstLine.length > 140 ? `${firstLine.slice(0, 139)}…` : firstLine;
      const quote = `> ${snippet}\n\n`;
      setState((prev) => ({
        ...prev,
        composerDraft: prev.composerDraft.length > 0 ? `${quote}${prev.composerDraft}` : quote,
      }));
    },
    refreshProviderCatalogForTyping() {},
    setTuiThemePolarity() {},
    searchWorkspaceFiles() {},
    updateActiveDraft(patch) {
      setState((prev) => (prev.activeDraft ? { ...prev, activeDraft: { ...prev.activeDraft, ...patch } } : prev));
    },
    setTerminalDrawerHeight(rows) {
      setState((prev) => ({ ...prev, terminalHeightRows: Math.max(5, Math.min(28, Math.round(rows))) }));
    },
    setUsageRange(range) {
      setState((prev) => ({ ...prev, usageRange: range }));
    },
    pinProject(projectId, pinned) {
      setState((prev) => ({
        ...prev,
        projects: prev.projects.map((project) => (project.id === projectId ? { ...project, pinned } : project)),
      }));
    },
    openProjectSettings(projectId) {
      setState((prev) => {
        const scope = projectSettingsScopeFor(settingsScopeContextOf(prev, "scoped").groups, projectId);
        return {
          ...prev,
          ...(scope === null ? {} : { settingsScope: scope }),
          settingsCategory: "projects",
          modal: { kind: "settings" },
        };
      });
    },
    openSettingsCategory(category) {
      setState((prev) => ({ ...prev, settingsCategory: category, modal: { kind: "settings" } }));
    },
    dismissThreadError() {
      setState((prev) => ({ ...prev, statusMessage: undefined }));
    },
    copyToClipboard(_text, label) {
      setState((prev) => ({ ...prev, statusMessage: label ? `Copied ${label}` : "Copied to clipboard" }));
    },
    reconnect() {
      setState((prev) => ({ ...prev, connection: { ...prev.connection, phase: "connecting" } }));
    },
    quit() {
      onQuit?.();
    },
  };

  return {
    registry,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    actions,
    dispose() {
      listeners.clear();
      registry.dispose();
    },
  };
}


export * from "./sidebarProjection.ts";
export * from "./threadOperations.ts";
export * from "./draftThreads.ts";
export * from "./feedProjection.ts";
export * from "./composerProjection.ts";
export * from "./rightPanelStore.ts";
export * from "./workspaceProjection.ts";
export * from "./terminalProjection.ts";
export { createLiveTuiStore } from "./runtime.ts";
export type { CreateLiveTuiStoreOptions } from "./runtime.ts";
