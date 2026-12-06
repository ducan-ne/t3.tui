import { AtomRegistry } from "effect/reactivity";
import type {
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
      runtimeMode: "sandbox",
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
      setState((prev) => ({ ...prev, activeProjectId: projectId }));
    },
    selectThread(threadId) {
      setState((prev) => ({ ...prev, activeThreadId: threadId, activeView: "threads" }));
    },
    createThread() {
      // Live thread creation is backed by `@t3tools/client-runtime` in `createLiveTuiStore`.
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
          runtimeMode: prev.composerControls?.runtimeMode ?? "sandbox",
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
          runtimeMode: prev.composerControls?.runtimeMode ?? "sandbox",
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
          runtimeMode: prev.composerControls?.runtimeMode ?? "sandbox",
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
          runtimeMode: prev.composerControls?.runtimeMode ?? "sandbox",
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
    setTuiThemePolarity() {},
    searchWorkspaceFiles() {},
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
