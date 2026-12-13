import { createTestApp } from "tui";
import {
  createGlobalKeyHandler,
  createIntegratedRenderOptions,
  type IntegratedRenderOptionsConfig,
} from "../../src/app.ts";
import { ComposerDraftStore, ComposerPromptHistory, ComposerStashStore } from "../../src/composer/index.ts";
import { wireRequestAnswers } from "../ui/requestAnswersWiring.ts";
import {
  renderT3App,
  type TuiAppActions,
  type TuiAppState,
} from "../../src/ui/index.ts";

export const EXAMPLE_TS_PATCH = `diff --git a/src/example.ts b/src/example.ts
--- a/src/example.ts
+++ b/src/example.ts
@@ -2,7 +2,7 @@
 export const line2 = 2;
 export const line3 = 3;
 export const line4 = 4;
-export const line5 = 5;
+export const line5 = 500;
 export const line6 = 6;
 export const line7 = 7;
 export const line8 = 8;
@@ -27,7 +27,7 @@
 export const line27 = 27;
 export const line28 = 28;
 export const line29 = 29;
-export const line30 = 30;
+export const line30 = 3000;
 export const line31 = 31;
 export const line32 = 32;
 export const line33 = 33;
@@ -40,3 +40,4 @@
 export const line40 = 40;
 export const line41 = 41;
 export const line42 = 42;
+export const ready = true;
`;

export const ANSWER_PY_PATCH = `diff --git a/lib/answer.py b/lib/answer.py
--- a/lib/answer.py
+++ b/lib/answer.py
@@ -1,5 +1,5 @@
 def answer():
-    return 41
+    return 42
 
 def ready():
-    return False
+    return True
`;

export const STREAMING_MARKDOWN = `## Parity update

I wired the terminal shell to the same behavior model.

\`\`\`ts
export const answer = 42;
export const ready = true;
\`\`\`

- markdown streaming
- tool cards
- keyboard-first navigation`;

export type ActionCall = readonly [string, ...unknown[]];

type StateInput = Omit<Partial<TuiAppState>, "connection" | "settings"> & {
  readonly connection?: Partial<TuiAppState["connection"]>;
  readonly settings?: Partial<TuiAppState["settings"]>;
};

export function createParityState(overrides: StateInput = {}): TuiAppState {
  const base: TuiAppState = {
    connection: {
      phase: "connected",
      serverOrigin: "http://127.0.0.1:3773",
      environmentName: "Local T3",
    },
    projects: [
      {
        id: "project-t3",
        title: "t3code",
        workspaceRoot: "/workspace/t3code",
        environmentId: "env-local",
        threadIds: ["thread-working", "thread-approval", "thread-idle"],
      },
      {
        id: "project-web",
        title: "website",
        workspaceRoot: "/workspace/website",
        environmentId: "env-local",
        threadIds: ["thread-input", "thread-settled"],
      },
      {
        id: "project-ops",
        title: "fleet-ops",
        workspaceRoot: "/workspace/fleet-ops",
        environmentId: "env-remote",
        threadIds: ["thread-error"],
      },
    ],
    threads: [
      {
        id: "thread-working",
        projectId: "project-t3",
        environmentId: "env-local",
        title: "Implement terminal parity shell",
        branch: "main",
        modelLabel: "gpt-5.3",
        status: "working",
        updatedAt: "2026-12-05T12:00:00.000Z",
        unreadCount: 2,
      },
      {
        id: "thread-approval",
        projectId: "project-t3",
        environmentId: "env-local",
        title: "Fix approval prompt focus",
        branch: "approval-focus",
        modelLabel: "claude-sonnet-4.5",
        status: "waiting_approval",
        updatedAt: "2026-12-05T11:55:00.000Z",
        unreadCount: 0,
      },
      {
        id: "thread-idle",
        projectId: "project-t3",
        environmentId: "env-local",
        title: "Document keyboard shortcuts",
        branch: "docs-keys",
        status: "idle",
        updatedAt: "2026-12-05T11:40:00.000Z",
        unreadCount: 0,
      },
      {
        id: "thread-input",
        projectId: "project-web",
        environmentId: "env-local",
        title: "Answer deployment questions",
        branch: "deploy-answers",
        status: "waiting_input",
        updatedAt: "2026-12-05T11:50:00.000Z",
        unreadCount: 1,
      },
      {
        id: "thread-settled",
        projectId: "project-web",
        environmentId: "env-local",
        title: "Landing page copy",
        branch: "landing-copy",
        status: "settled",
        updatedAt: "2026-12-05T11:20:00.000Z",
        unreadCount: 4,
      },
      {
        id: "thread-error",
        projectId: "project-ops",
        environmentId: "env-remote",
        title: "Repair flaky release job",
        branch: "release-fix",
        status: "error",
        updatedAt: "2026-12-05T10:55:00.000Z",
        unreadCount: 0,
      },
    ],
    activeProjectId: "project-t3",
    activeThreadId: "thread-working",
    messages: [
      {
        id: "message-user-1",
        role: "user",
        text: "Please implement the terminal behavior parity pass.",
        timestamp: "2026-12-05T12:00:00.000Z",
      },
      {
        id: "message-assistant-1",
        role: "assistant",
        text: STREAMING_MARKDOWN,
        timestamp: "2026-12-05T12:00:04.000Z",
        streaming: true,
        tools: [
          {
            id: "tool-read",
            kind: "read",
            title: "Read file",
            target: "src/app.ts",
            status: "completed",
            summary: "Read the integrated app entrypoint",
            detail: "first detail line\nsecond detail line",
            filePaths: ["src/app.ts"],
            collapsed: true,
          },
          {
            id: "tool-test",
            kind: "bash",
            title: "Run tests",
            target: "bun test tui/test/parity",
            status: "running",
            summary: "Parity tests are running",
            detail: "bun test tui/test/parity\n✓ shell boots",
            collapsed: false,
          },
        ],
      },
    ],
    pendingApproval: null,
    pendingUserInput: null,
    diffFiles: [
      {
        path: "src/example.ts",
        additions: 3,
        deletions: 2,
        patch: EXAMPLE_TS_PATCH,
      },
      {
        path: "lib/answer.py",
        additions: 2,
        deletions: 2,
        patch: ANSWER_PY_PATCH,
      },
    ],
    settings: {
      serverOrigin: "http://127.0.0.1:3773",
      environmentName: "Local T3",
      defaultModel: "gpt-5.3",
      availableModels: ["gpt-5.3", "claude-sonnet-4.5", "codex-mini", "luna"],
      themeName: "t3-dark",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
    sidebarVisible: true,
    diffDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    statusHint: "Ctrl+K palette · Ctrl+B sidebar · Ctrl+D diff · Ctrl+C quit",
  };

  return {
    ...base,
    ...overrides,
    connection: { ...base.connection, ...overrides.connection },
    settings: { ...base.settings, ...overrides.settings },
  };
}

export interface ParityHarness {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly calls: ActionCall[];
  readonly draftStore: ComposerDraftStore;
  readonly promptHistory: ComposerPromptHistory;
  readonly stashStore: ComposerStashStore;
  /** The runtime's answering of an open question, over this harness's state (see ui/requestAnswersWiring.ts). */
  readonly answers: ReturnType<typeof wireRequestAnswers>;
  setState(next: TuiAppState | ((state: TuiAppState) => TuiAppState)): void;
  subscribe(listener: () => void): () => void;
}

export function createParityHarness(overrides: StateInput = {}): ParityHarness {
  let state = createParityState(overrides);
  const calls: ActionCall[] = [];
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const setState = (next: TuiAppState | ((current: TuiAppState) => TuiAppState)) => {
    state = typeof next === "function" ? next(state) : next;
    emit();
  };
  const update = (updater: (current: TuiAppState) => TuiAppState) => setState(updater);
  const record = (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
  };

  const actions: TuiAppActions = {
    selectProject(projectId) {
      record("selectProject", projectId);
      update((current) => ({ ...current, activeProjectId: projectId, activeThreadId: null }));
    },
    selectThread(threadId) {
      record("selectThread", threadId);
      update((current) => ({ ...current, activeThreadId: threadId }));
    },
    createThread(projectId) {
      record("createThread", projectId);
    },
    submitComposer(text) {
      record("submitComposer", text);
      const trimmed = text.trim();
      update((current) => ({
        ...current,
        composerDraft: "",
        messages: trimmed
          ? [
              ...current.messages,
              {
                id: `submitted-${current.messages.length + 1}`,
                role: "user" as const,
                text: trimmed,
                timestamp: "2026-12-05T12:01:00.000Z",
              },
            ]
          : current.messages,
      }));
    },
    updateComposerDraft(text) {
      update((current) =>
        current.composerDraft === text ? current : { ...current, composerDraft: text },
      );
    },
    respondApproval(approvalId, optionId) {
      record("respondApproval", approvalId, optionId);
      update((current) => ({ ...current, pendingApproval: null }));
    },
    respondUserInput(inputId, answer) {
      record("respondUserInput", inputId, answer);
      update((current) => ({ ...current, pendingUserInput: null }));
    },
    toggleToolCard(toolId) {
      record("toggleToolCard", toolId);
      update((current) => ({
        ...current,
        messages: current.messages.map((message) => ({
          ...message,
          tools: message.tools?.map((tool) =>
            tool.id === toolId ? { ...tool, collapsed: !tool.collapsed } : tool,
          ),
        })),
      }));
    },
    toggleSidebar() {
      record("toggleSidebar");
      update((current) => ({ ...current, sidebarVisible: !current.sidebarVisible }));
    },
    toggleDiffDrawer() {
      record("toggleDiffDrawer");
      update((current) => ({ ...current, diffDrawerVisible: !current.diffDrawerVisible }));
    },
    setModal(modal) {
      record("setModal", modal);
      update((current) => ({ ...current, modal }));
    },
    updateDiffLayout(layout) {
      record("updateDiffLayout", layout);
      update((current) => ({
        ...current,
        settings: { ...current.settings, diffLayout: layout },
      }));
    },
    selectModel(model) {
      record("selectModel", model);
      update((current) => ({
        ...current,
        settings: { ...current.settings, defaultModel: model },
      }));
    },
    reconnect() {
      record("reconnect");
      update((current) => ({
        ...current,
        connection: { ...current.connection, phase: "connecting", errorMessage: undefined },
      }));
    },
    quit() {
      record("quit");
    },
  };

  const harness: ParityHarness = {
    get state() {
      return state;
    },
    actions,
    calls,
    answers: wireRequestAnswers({
      get state() {
        return state;
      },
      actions,
      calls,
      update: (change) => setState(change),
    }),
    draftStore: new ComposerDraftStore(),
    promptHistory: new ComposerPromptHistory(),
    stashStore: new ComposerStashStore(),
    setState,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return harness;
}

export type ParityTestApp = ReturnType<typeof createTestApp> & {
  dispose(): void;
};

export function mountParityApp(
  harness: ParityHarness,
  options: {
    columns?: number;
    rows?: number;
    integrated?: IntegratedRenderOptionsConfig;
  } = {},
): ParityTestApp {
  const renderOptions = createIntegratedRenderOptions({
    ...options.integrated,
    draftStore: harness.draftStore,
    promptHistory: harness.promptHistory,
    stashStore: harness.stashStore,
  });
  const keys = createGlobalKeyHandler(
    () => harness.state,
    () => harness.actions,
  );
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 30,
    mouse: true,
    view: (frame) => renderT3App(frame, harness.state, harness.actions, renderOptions),
    keys,
  });
  const dispose = harness.subscribe(() => app.frame.redraw());
  return Object.assign(app, { dispose });
}

export function screenText(app: ReturnType<typeof createTestApp>): string {
  return app.screen().join("\n");
}

export function clickText(app: ReturnType<typeof createTestApp>, text: string): void {
  const position = app.find(text);
  if (!position) throw new Error(`text not visible: ${text}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

export function clickSidebarText(app: ReturnType<typeof createTestApp>, text: string): void {
  const rows = app.screen();
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]?.indexOf(text) ?? -1;
    // Sidebar rows live at the left edge; this avoids matching the same title in the thread header.
    if (x >= 0 && x < 36) {
      app.click(x, y);
      return;
    }
  }
  throw new Error(`sidebar text not visible: ${text}\n${screenText(app)}`);
}

export function clickComposer(app: ReturnType<typeof createTestApp>): void {
  const rows = app.frame.rect.rows;
  const columns = app.frame.rect.columns;
  app.click(Math.floor(columns / 2), Math.max(0, rows - 4));
}

export function clickDiffViewport(app: ReturnType<typeof createTestApp>): void {
  const content = app.find("export const line5 = 500;") ?? app.find("return 42");
  if (content) {
    app.click(content.x, content.y);
    return;
  }
  const rows = app.screen();
  for (let y = 0; y < rows.length; y++) {
    const x = rows[y]?.indexOf("[1/") ?? -1;
    if (x >= 0) {
      app.click(x, y);
      return;
    }
  }
  const singleFile = app.find("unified") ?? app.find("split");
  if (!singleFile) throw new Error(`diff viewport not visible\n${screenText(app)}`);
  app.click(singleFile.x, singleFile.y);
}

export function composerCalls(calls: readonly ActionCall[]): string[] {
  return calls.flatMap((call) => (call[0] === "submitComposer" ? [String(call[1])] : []));
}
