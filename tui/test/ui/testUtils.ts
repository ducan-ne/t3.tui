import { createTestApp } from "tui";
import { T3Shared, type ServerConfig, type ServerSettings, type ServerSettingsPatch } from "../../src/t3-bridge/index.ts";
import { createGlobalKeyHandler } from "../../src/app.ts";
import { renderT3App } from "../../src/ui/index.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState, TuiEnvironmentSummary } from "../../src/ui/types.ts";
import { wireRequestAnswers } from "./requestAnswersWiring.ts";

export type ActionCall = readonly [string, ...unknown[]];

export interface UiHarness {
  state: TuiAppState;
  actions: TuiAppActions;
  calls: ActionCall[];
  /** The runtime's answering of an open question, over this harness's state (see requestAnswersWiring.ts). */
  answers: ReturnType<typeof wireRequestAnswers>;
}

export function createBaseState(): TuiAppState {
  return {
    connection: {
      phase: "connected",
      serverOrigin: "http://localhost:3777",
      environmentName: "test-env",
    },
    projects: [
      {
        id: "p1",
        title: "t3code",
        workspaceRoot: "/work/t3code",
        environmentId: "env",
        threadIds: ["t1", "t2"],
      },
      {
        id: "p2",
        title: "website",
        environmentId: "env",
        threadIds: ["t3"],
      },
    ],
    threads: [
      {
        id: "t1",
        projectId: "p1",
        environmentId: "env",
        title: "Implement TUI shell",
        branch: "main",
        modelLabel: "gpt-5",
        status: "working",
        updatedAt: new Date().toISOString(),
        unreadCount: 2,
      },
      {
        id: "t2",
        projectId: "p1",
        environmentId: "env",
        title: "Fix diff renderer",
        branch: "diff-fix",
        status: "waiting_approval",
        updatedAt: new Date().toISOString(),
        unreadCount: 0,
      },
      {
        id: "t3",
        projectId: "p2",
        environmentId: "env",
        title: "Landing page copy",
        status: "settled",
        updatedAt: new Date().toISOString(),
        unreadCount: 4,
      },
    ],
    activeProjectId: "p1",
    activeThreadId: "t1",
    messages: [
      {
        id: "m1",
        role: "user",
        text: "Please implement the shell.",
        timestamp: new Date().toISOString(),
      },
      {
        id: "m2",
        role: "assistant",
        text: "## Result\n\nImplemented `renderT3App` with **markdown** support.",
        timestamp: new Date().toISOString(),
        tools: [
          {
            id: "tool-1",
            kind: "read",
            title: "Read file",
            target: "src/ui/index.ts",
            status: "completed",
            summary: "Read the shell entrypoint",
            detail: "first detail line\nsecond detail line",
            collapsed: true,
          },
        ],
      },
    ],
    pendingApproval: null,
    pendingUserInput: null,
    diffFiles: [
      {
        path: "src/ui/index.ts",
        additions: 12,
        deletions: 3,
        patch: "@@ -1,2 +1,3 @@\n-old line\n+new line\n context",
      },
    ],
    settings: {
      serverOrigin: "http://localhost:3777",
      environmentName: "test-env",
      defaultModel: "gpt-5",
      availableModels: ["gpt-5", "claude-sonnet", "luna"],
      themeName: "t3-dark",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
    sidebarVisible: true,
    diffDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    statusHint: "test hint",
  };
}

/** The runtime projects the active server as a connected environment this session may change settings on. */
function activeServerEnvironments(state: TuiAppState): readonly TuiEnvironmentSummary[] | undefined {
  if (!state.serverConfig) return undefined;
  // Fixtures often omit the platform every server reports; the sidebar's machine icon reads it.
  const reported: Partial<ServerConfig["environment"]> = state.serverConfig.environment ?? {};
  const environment = { ...reported, platform: reported.platform ?? { os: "darwin", arch: "arm64", machine: "laptop" } };
  return [
    {
      environmentId: state.activeEnvironmentId ?? "env",
      label: state.settings.environmentName ?? "test-env",
      phase: state.connection.phase,
      serverConfig: { ...state.serverConfig, environment } as ServerConfig,
      settingsWriteAllowed: true,
      providerOperateAccess: "granted",
      orchestrationReadAllowed: true,
    },
  ];
}

/** Replaces one environment's server settings, and the active server config when it is that environment's. */
export function setEnvironmentServerSettings(harness: UiHarness, environmentId: string, settings: ServerSettings): void {
  const environments = (harness.state.environments ?? []).map((environment) =>
    environment.environmentId === environmentId && environment.serverConfig
      ? { ...environment, serverConfig: { ...environment.serverConfig, settings } as ServerConfig }
      : environment,
  );
  const activeId = harness.state.activeEnvironmentId ?? harness.state.environments?.[0]?.environmentId ?? "env";
  harness.state = {
    ...harness.state,
    environments,
    ...(activeId === environmentId && harness.state.serverConfig
      ? { serverConfig: { ...harness.state.serverConfig, settings } as ServerConfig }
      : {}),
  };
}

/**
 * Records the settings writes rows make (`updateScopedSettings`, `clearScopedSettings`,
 * `updateModelPreferences`, `toggleModelFavorite`) and echoes scoped patches into every
 * environment's settings, as the server config stream does after a save.
 */
export function recordSettingsWrites(harness: UiHarness): void {
  const echo = (patch: Record<string, unknown>) => {
    for (const environment of harness.state.environments ?? []) {
      const settings = environment.serverConfig?.settings;
      if (!settings) continue;
      setEnvironmentServerSettings(
        harness,
        environment.environmentId,
        T3Shared.ServerSettingsShared.applyServerSettingsPatch(settings, patch as ServerSettingsPatch),
      );
    }
  };
  harness.actions.selectSettingsScope = (search) => {
    harness.calls.push(["selectSettingsScope", search]);
    harness.state = { ...harness.state, settingsScope: search };
  };
  harness.actions.updateScopedSettings = (patch) => {
    harness.calls.push(["updateScopedSettings", patch]);
    echo(patch as Record<string, unknown>);
    return Promise.resolve();
  };
  harness.actions.clearScopedSettings = (keys, field) => {
    harness.calls.push(["clearScopedSettings", keys, ...(field === undefined ? [] : [field])]);
    return Promise.resolve();
  };
  harness.actions.updateModelPreferences = (patch, environmentId) => {
    harness.calls.push(["updateModelPreferences", patch, ...(environmentId === undefined ? [] : [environmentId])]);
    return Promise.resolve();
  };
  harness.actions.toggleModelFavorite = (provider, model, environmentId) => {
    harness.calls.push(["toggleModelFavorite", provider, model, ...(environmentId === undefined ? [] : [environmentId])]);
    return Promise.resolve();
  };
}

/** The patches settings rows sent through the scoped write path. */
export function scopedSettingsPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) => (call[0] === "updateScopedSettings" ? [call[1] as Record<string, unknown>] : []));
}

export function createHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = {} as UiHarness;
  const calls: ActionCall[] = [];
  harness.state = { ...createBaseState(), ...initial };
  if (initial.environments === undefined) {
    const environments = activeServerEnvironments(harness.state);
    if (environments) harness.state = { ...harness.state, environments };
  }
  harness.calls = calls;
  const record = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
  };
  harness.actions = {
    selectProject(projectId) {
      record("selectProject", projectId);
      harness.state = { ...harness.state, activeProjectId: projectId };
    },
    selectThread(threadId) {
      record("selectThread", threadId);
      harness.state = { ...harness.state, activeThreadId: threadId };
    },
    endSidebarSelection() {
      harness.state = { ...harness.state, sidebarNavigations: (harness.state.sidebarNavigations ?? 0) + 1 };
    },
    createThread(projectId) {
      record("createThread", projectId);
    },
    submitComposer(text) {
      record("submitComposer", text);
      harness.state = {
        ...harness.state,
        composerDraft: "",
        messages: [...harness.state.messages, { id: `local-${calls.length}`, role: "user", text }],
      };
    },
    updateComposerDraft(text) {
      harness.state = { ...harness.state, composerDraft: text };
    },
    respondApproval(approvalId, optionId) {
      record("respondApproval", approvalId, optionId);
      harness.state = { ...harness.state, pendingApproval: null };
    },
    respondUserInput(inputId, answer) {
      record("respondUserInput", inputId, answer);
      harness.state = { ...harness.state, pendingUserInput: null };
    },
    toggleToolCard(toolId) {
      record("toggleToolCard", toolId);
      harness.state = {
        ...harness.state,
        messages: harness.state.messages.map((message) => ({
          ...message,
          tools: message.tools?.map((tool) =>
            tool.id === toolId ? { ...tool, collapsed: !tool.collapsed } : tool,
          ),
        })),
      };
    },
    toggleSidebar() {
      record("toggleSidebar");
      harness.state = { ...harness.state, sidebarVisible: !harness.state.sidebarVisible };
    },
    toggleDiffDrawer() {
      record("toggleDiffDrawer");
      harness.state = { ...harness.state, diffDrawerVisible: !harness.state.diffDrawerVisible };
    },
    setModal(modal) {
      record("setModal", modal);
      harness.state = { ...harness.state, modal };
    },
    updateDiffLayout(layout) {
      record("updateDiffLayout", layout);
      harness.state = { ...harness.state, settings: { ...harness.state.settings, diffLayout: layout } };
    },
    selectModel(model) {
      record("selectModel", model);
      harness.state = { ...harness.state, settings: { ...harness.state.settings, defaultModel: model } };
    },
    reconnect() {
      record("reconnect");
      harness.state = { ...harness.state, connection: { ...harness.state.connection, phase: "connecting" } };
    },
    quit() {
      record("quit");
    },
  };
  harness.answers = wireRequestAnswers({
    get state() {
      return harness.state;
    },
    actions: harness.actions,
    calls,
    update: (change) => void (harness.state = change(harness.state)),
  });
  return harness;
}

export function createUiTestApp(
  harness: UiHarness,
  options: {
    columns?: number;
    rows?: number;
    renderOptions?: T3AppRenderOptions;
    /** Bootstraps the app's shortcuts, as `runApp` does, so keys no part takes reach the dispatcher. */
    shortcuts?: boolean;
  } = {},
): ReturnType<typeof createTestApp> {
  return createTestApp({
    columns: options.columns ?? 100,
    rows: options.rows ?? 24,
    mouse: true,
    view: (frame) => renderT3App(frame, harness.state, harness.actions, options.renderOptions),
    ...(options.shortcuts === true ? { keys: createGlobalKeyHandler(() => harness.state, () => harness.actions) } : {}),
  });
}

export function screenText(app: ReturnType<typeof createTestApp>): string {
  return app.screen().join("\n");
}
