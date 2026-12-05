import { createTestApp } from "tui";
import { renderT3App } from "../../src/ui/index.ts";
import type { T3AppRenderOptions, TuiAppActions, TuiAppState } from "../../src/ui/types.ts";

export type ActionCall = readonly [string, ...unknown[]];

export interface UiHarness {
  state: TuiAppState;
  actions: TuiAppActions;
  calls: ActionCall[];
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

export function createHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = {} as UiHarness;
  const calls: ActionCall[] = [];
  harness.state = { ...createBaseState(), ...initial };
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
  return harness;
}

export function createUiTestApp(
  harness: UiHarness,
  options: {
    columns?: number;
    rows?: number;
    renderOptions?: T3AppRenderOptions;
  } = {},
): ReturnType<typeof createTestApp> {
  return createTestApp({
    columns: options.columns ?? 100,
    rows: options.rows ?? 24,
    mouse: true,
    view: (frame) => renderT3App(frame, harness.state, harness.actions, options.renderOptions),
  });
}

export function screenText(app: ReturnType<typeof createTestApp>): string {
  return app.screen().join("\n");
}
