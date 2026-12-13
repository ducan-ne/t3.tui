import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import {
  cliArgvFromProcess,
  createGlobalKeyHandler,
  createIntegratedRenderOptions,
  formatCliHelp,
  parseTuiCliFlags,
  runProbeConnect,
} from "../src/app.ts";
import { createInitialAppState } from "../src/state/index.ts";
import { renderT3App, type TuiAppActions, type TuiAppState } from "../src/ui/index.ts";

const SAMPLE_PATCH = [
  "diff --git a/src/example.ts b/src/example.ts",
  "--- a/src/example.ts",
  "+++ b/src/example.ts",
  "@@ -1,2 +1,3 @@",
  " const greeting = 'hi';",
  "-export const answer = 41;",
  "+export const answer = 42;",
  "+export const ready = true;",
].join("\n");

function createInteractiveFixture(): {
  getState: () => TuiAppState;
  actions: TuiAppActions;
  submitted: string[];
  createdForProjects: string[];
  reconnected: number[];
} {
  let state: TuiAppState = {
    ...createInitialAppState(),
    connection: {
      phase: "connected",
      serverOrigin: "http://127.0.0.1:3773",
      environmentName: "Local T3",
    },
    projects: [
      {
        id: "proj-1",
        title: "t3.tui",
        workspaceRoot: "/tmp/t3.tui",
        environmentId: "env-local",
        threadIds: ["thread-1", "thread-2"],
      },
    ],
    threads: [
      {
        id: "thread-1",
        projectId: "proj-1",
        environmentId: "env-local",
        title: "Integration thread",
        status: "idle",
        updatedAt: new Date().toISOString(),
        unreadCount: 0,
      },
      {
        id: "thread-2",
        projectId: "proj-1",
        environmentId: "env-local",
        title: "Second thread",
        status: "working",
        updatedAt: new Date().toISOString(),
        unreadCount: 0,
      },
    ],
    activeProjectId: "proj-1",
    activeThreadId: "thread-1",
    messages: [
      {
        id: "m-1",
        role: "assistant",
        text: "Here is a snippet:\n\n```ts\nexport const answer = 42;\n```",
      },
    ],
    diffFiles: [
      {
        path: "src/example.ts",
        additions: 2,
        deletions: 1,
        patch: SAMPLE_PATCH,
      },
    ],
    settings: {
      serverOrigin: "http://127.0.0.1:3773",
      environmentName: "Local T3",
      defaultModel: "claude-sonnet-4",
      availableModels: ["claude-sonnet-4", "gpt-5.3"],
      themeName: "default",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
  };

  const submitted: string[] = [];
  const createdForProjects: string[] = [];
  const reconnected: number[] = [];

  const actions: TuiAppActions = {
    selectProject(projectId) {
      state = { ...state, activeProjectId: projectId };
    },
    selectThread(threadId) {
      state = { ...state, activeThreadId: threadId };
    },
    createThread(projectId) {
      createdForProjects.push(projectId);
    },
    submitComposer(text) {
      submitted.push(text);
      state = {
        ...state,
        composerDraft: "",
        messages: [...state.messages, { id: `u-${submitted.length}`, role: "user", text }],
      };
    },
    updateComposerDraft(text) {
      state = { ...state, composerDraft: text };
    },
    respondApproval() {
      state = { ...state, pendingApproval: null };
    },
    respondUserInput() {
      state = { ...state, pendingUserInput: null };
    },
    toggleToolCard() {},
    toggleSidebar() {
      state = { ...state, sidebarVisible: !state.sidebarVisible };
    },
    toggleDiffDrawer() {
      state = { ...state, diffDrawerVisible: !state.diffDrawerVisible };
    },
    setModal(modal) {
      state = { ...state, modal };
    },
    updateDiffLayout(diffLayout) {
      state = { ...state, settings: { ...state.settings, diffLayout } };
    },
    selectModel(model) {
      state = { ...state, settings: { ...state.settings, defaultModel: model } };
    },
    reconnect() {
      reconnected.push(Date.now());
    },
    quit() {},
  };

  return {
    getState: () => state,
    actions,
    submitted,
    createdForProjects,
    reconnected,
  };
}

describe("t3.tui full 4-track integration", () => {
  test("parses CLI flags identically for Bun/Node argv and compiled Porffor binary argv", () => {
    expect(cliArgvFromProcess(["bun", "/repo/tui/src/main.ts", "--probe-connect"])).toEqual([
      "--probe-connect",
    ]);
    expect(cliArgvFromProcess(["./tui/dist/t3-tui", "--probe-connect", "--offline"])).toEqual([
      "--probe-connect",
      "--offline",
    ]);

    const parsed = parseTuiCliFlags([
      "--url=http://127.0.0.1:3773",
      "--token",
      "tok",
      "--probe-connect",
      "--probe-timeout-ms",
      "2500",
    ]);
    expect(parsed.url).toBe("http://127.0.0.1:3773");
    expect(parsed.token).toBe("tok");
    expect(parsed.probeConnect).toBe(true);
    expect(parsed.probeTimeoutMs).toBe(2500);
    // Probe flags still parse for internal verification, but end-user help does not advertise them.
    expect(formatCliHelp()).not.toContain("--probe");
    expect(formatCliHelp()).not.toContain("--no-auto-issue-token");
  });

  test("wires T3Composer, DiffView, HighlightedMarkdown, slash commands, and global shortcuts", () => {
    const fixture = createInteractiveFixture();
    const renderOptions = createIntegratedRenderOptions();
    const keys = createGlobalKeyHandler(fixture.getState, () => fixture.actions);

    const app = createTestApp({
      columns: 120,
      rows: 30,
      view: (frame) => renderT3App(frame, fixture.getState(), fixture.actions, renderOptions),
      keys,
    });

    // Markdown code block renders cleanly without regex fallback
    const initialScreen = app.screen().join("\n");
    expect(initialScreen).toContain("t3.tui");
    expect(initialScreen).toContain("export const answer = 42;");

    // T3Composer accepts typing and submits user message
    app.type("ship native binary");
    app.press("enter");
    expect(fixture.submitted).toEqual(["ship native binary"]);
    expect(app.screen().join("\n")).toContain("ship native binary");

    // Local slash command /diff toggles diff drawer and renders Track 3 DiffView
    app.type("/diff");
    app.press("enter");
    expect(fixture.getState().diffDrawerVisible).toBe(true);
    const diffScreen = app.screen().join("\n");
    expect(diffScreen).toContain("src/example.ts");
    expect(diffScreen).toContain("export const ready = true;");

    // Slash command autocomplete: /set + Enter completes "/settings ", second Enter opens Settings modal
    app.type("/set");
    app.press("enter");
    app.press("enter");
    expect(fixture.getState().modal.kind).toBe("settings");
    app.press("escape");
    expect(fixture.getState().modal.kind).toBe("none");

    // Global shortcut Ctrl+K opens Command Palette, Esc closes it
    app.press("ctrl+k");
    expect(fixture.getState().modal.kind).toBe("command-palette");
    app.press("escape");
    expect(fixture.getState().modal.kind).toBe("none");

    // Global shortcut Ctrl+B toggles sidebar
    expect(fixture.getState().sidebarVisible).toBe(true);
    app.press("ctrl+b");
    expect(fixture.getState().sidebarVisible).toBe(false);
  });

  test("runProbeConnect cleanly reports timeout when no server exists", async () => {
    const report = await runProbeConnect({
      argv: [],
      env: { T3_HOME: "/tmp/t3-tui-nonexistent-home-for-probe" },
      configDir: "/tmp/t3-tui-nonexistent-config-for-probe",
      isProcessAlive: () => false,
      autoIssueLocalToken: false,
      probeTimeoutMs: 120,
    });
    expect(report.ok).toBe(false);
    expect(report.projectCount).toBe(0);
    expect(report.threadCount).toBe(0);
  });
});
