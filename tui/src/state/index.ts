import { AtomRegistry } from "effect/reactivity";
import type { TuiAppActions, TuiAppState } from "../ui/types.ts";

export interface TuiStore {
  readonly registry: AtomRegistry.AtomRegistry;
  getState(): TuiAppState;
  subscribe(listener: () => void): () => void;
  readonly actions: TuiAppActions;
  dispose(): void;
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
    messages: [],
    pendingApproval: null,
    pendingUserInput: null,
    diffFiles: [],
    settings: {
      availableModels: [],
      themeName: "default",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
    sidebarVisible: true,
    diffDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    statusHint: "Ctrl+K command palette · Ctrl+B sidebar · Ctrl+D diff · Ctrl+C quit",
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
      setState((prev) => ({ ...prev, activeThreadId: threadId }));
    },
    createThread() {
      // Wired to T3 client-runtime thread creation in Track 1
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
      setState((prev) => ({ ...prev, settings: { ...prev.settings, defaultModel: model } }));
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

export { createLiveTuiStore } from "./runtime.ts";
export type { CreateLiveTuiStoreOptions } from "./runtime.ts";
