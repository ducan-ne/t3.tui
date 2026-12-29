import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { resolveTuiConfigDir } from "../../src/platform/index.ts";
import { createAnsiFallbackTerminalEmulator } from "../../src/terminal/ansiFallback.ts";
import { TerminalDrawer, type TerminalDrawerProps } from "../../src/terminal/drawer.ts";
import type { TerminalTabState } from "../../src/terminal/types.ts";
import { createT3Styles, type T3AppRenderOptions, type TuiAppState } from "../../src/ui/index.ts";
import { renderWorkspaceView } from "../../src/ui/workspaceViews.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function augmentHarness(harness: UiHarness): UiHarness {
  const record = (name: string, ...args: unknown[]) => {
    harness.calls.push([name, ...args]);
  };
  harness.actions.resizeSidebar = (columns) => {
    record("resizeSidebar", columns);
    harness.state = { ...harness.state, sidebarWidth: columns };
  };
  harness.actions.toggleTerminalDrawer = () => {
    record("toggleTerminalDrawer");
    harness.state = { ...harness.state, terminalDrawerVisible: harness.state.terminalDrawerVisible !== true };
  };
  harness.actions.setActiveView = (view) => {
    record("setActiveView", view);
    harness.state = { ...harness.state, activeView: view };
  };
  harness.actions.stopActiveRun = () => {
    record("stopActiveRun");
    harness.state = { ...harness.state, activeRunActive: false, canStopRun: false };
  };
  harness.actions.pinThread = (threadId, pinned) => {
    record("pinThread", threadId, pinned);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) => (thread.id === threadId ? { ...thread, pinned } : thread)),
    };
  };
  harness.actions.archiveThread = (threadId, archived) => {
    record("archiveThread", threadId, archived);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) => (thread.id === threadId ? { ...thread, archived } : thread)),
    };
  };
  harness.actions.settleThread = (threadId, settled) => {
    record("settleThread", threadId, settled);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) =>
        thread.id === threadId ? { ...thread, status: settled ? "settled" : "idle" } : thread,
      ),
    };
  };
  harness.actions.selectProviderModel = (provider, model) => {
    record("selectProviderModel", provider, model);
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, defaultProvider: provider, defaultModel: model },
    };
  };
  harness.actions.setInteractionMode = (mode) => {
    record("setInteractionMode", mode);
    harness.state = {
      ...harness.state,
      composerControls: {
        runtimeMode: harness.state.composerControls?.runtimeMode ?? "auto",
        ...harness.state.composerControls,
        interactionMode: mode,
      },
    };
  };
  return harness;
}

function createV2Harness(initial: Partial<TuiAppState> = {}): UiHarness {
  return augmentHarness(
    createHarness({
      terminalDrawerVisible: false,
      activeRunActive: false,
      canStopRun: false,
      activeView: "threads",
      composerControls: { runtimeMode: "auto", interactionMode: "default" },
      ...initial,
    }),
  );
}

function workspaceRenderOptions(): T3AppRenderOptions {
  return {
    renderWorkspaceView: (frame, rect, state, actions) =>
      renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame)),
  };
}

function openPalette(harness: UiHarness, columns = 110, rows = 30) {
  harness.state = { ...harness.state, modal: { kind: "command-palette" } };
  return createUiTestApp(harness, { columns, rows, renderOptions: workspaceRenderOptions() });
}

describe("ranked command palette v2", () => {
  test("ranks exact command intent first and executes Open connect for `open connect`", () => {
    const harness = createV2Harness();
    const app = openPalette(harness);
    expect(app.focused()).toBe("t3-command-palette-input/field");
    app.type("open connect");
    expect(screenText(app)).toContain("Open connect");
    app.press("enter");
    expect(harness.state.modal).toEqual({ kind: "connect" });
    expect(harness.calls).toContainEqual(["setModal", { kind: "connect" }]);
  });

  test("uses ordered-letter fallback so `tgd` executes the diff drawer toggle", () => {
    const harness = createV2Harness({ diffDrawerVisible: false });
    const app = openPalette(harness);
    app.type("tgd");
    app.press("enter");
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
    expect(harness.state.diffDrawerVisible).toBe(true);
    expect(harness.state.modal).toEqual({ kind: "none" });
  });

  test("executes terminal drawer, workspace view, and stop-run actions and offers no invented Plan mode", () => {
    const terminal = createV2Harness({ terminalDrawerVisible: false });
    const terminalApp = openPalette(terminal);
    terminalApp.type("terminal drawer");
    terminalApp.press("enter");
    expect(terminal.calls).toContainEqual(["toggleTerminalDrawer"]);
    expect(terminal.state.terminalDrawerVisible).toBe(true);

    const usage = createV2Harness();
    const usageApp = openPalette(usage);
    usageApp.type("switch view usage");
    usageApp.press("enter");
    expect(usage.calls).toContainEqual(["setActiveView", "usage"]);
    expect(usage.state.activeView).toBe("usage");

    const running = createV2Harness({ activeRunActive: true, canStopRun: true });
    const runningApp = openPalette(running);
    runningApp.type("stop active run");
    runningApp.press("enter");
    expect(running.calls).toContainEqual(["stopActiveRun"]);
    expect(running.state.activeRunActive).toBe(false);

    const mode = createV2Harness();
    const modeApp = openPalette(mode);
    modeApp.type("switch mode plan");
    expect(screenText(modeApp)).not.toContain("Switch mode: Plan");
    modeApp.press("enter");
    expect(mode.calls.some(([name]) => name === "setInteractionMode")).toBe(false);
  });

  test("executes pin, settle, archive, and new-thread actions", () => {
    const pin = createV2Harness();
    const pinApp = openPalette(pin);
    pinApp.type("pin active thread");
    pinApp.press("enter");
    expect(pin.calls).toContainEqual(["pinThread", "t1", true]);

    const settle = createV2Harness();
    const settleApp = openPalette(settle);
    settleApp.type("settle active thread");
    settleApp.press("enter");
    expect(settle.calls).toContainEqual(["settleThread", "t1", true]);
    expect(settle.state.threads.find((thread) => thread.id === "t1")?.status).toBe("settled");

    const archive = createV2Harness();
    const archiveApp = openPalette(archive);
    archiveApp.type("archive active thread");
    archiveApp.press("enter");
    expect(archive.calls).toContainEqual(["archiveThread", "t1", true]);

    const created = createV2Harness();
    const createdApp = openPalette(created);
    createdApp.type("new thread active project");
    createdApp.press("enter");
    expect(created.calls).toContainEqual(["createThread", "p1"]);
  });

  test("remains a floating overlay over the sidebar and transcript", () => {
    const harness = createV2Harness();
    const app = openPalette(harness);
    const screen = screenText(app);
    expect(screen).toContain("Projects & Threads");
    expect(screen).toContain("Implement TUI shell");
    expect(screen).toContain("Command Palette");
    expect(screen).toContain("Open settings");
  });
});

const SETTINGS_CATEGORY_INDEX = {
  general: 0,
  appearance: 1,
  chat: 2,
  diffs: 3,
  keybindings: 4,
  providers: 5,
  threads: 6,
  projects: 7,
  "source-control": 8,
  worktrees: 9,
  environments: 10,
  maintenance: 11,
  labs: 12,
  about: 13,
  archived: 14,
  tui: 15,
} as const;

function navigateSettingsCategories(
  app: ReturnType<typeof createUiTestApp>,
  category: keyof typeof SETTINGS_CATEGORY_INDEX,
): void {
  for (let count = 0; count < SETTINGS_CATEGORY_INDEX[category]; count++) app.press("down");
}

describe("expanded settings dialog v2", () => {
  test("shows every grouped sidebar category in desktop order and navigates keybindings vertically", () => {
    const harness = createV2Harness({ modal: { kind: "settings" } });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    const lines = app.screen();
    const headings = ["Agents", "Code", "Connections"];
    const labels = [
      "General",
      "Appearance",
      "Chat",
      "Diffs & pull requests",
      "Keybindings",
      "Providers",
      "Threads",
      "Projects",
      "Source control & issues",
      "Worktrees",
      "Environments",
      "Maintenance",
      "Labs",
      "About",
      "TUI",
    ];
    const navLine = (label: string) => lines.findIndex((line) => new RegExp(`\\s${label}(\\s+\\d+)?\\s{2,}`).test(line.slice(0, 40) + "  "));
    for (const heading of headings) expect(navLine(heading), `${heading} heading is visible`).toBeGreaterThanOrEqual(0);
    const positions = labels.map(navLine);
    for (const [index, label] of labels.entries()) {
      expect(positions[index], `${label} is visible in the settings sidebar`).toBeGreaterThanOrEqual(0);
    }
    for (let index = 1; index < positions.length; index++) {
      expect(positions[index]).toBeGreaterThan(positions[index - 1] ?? -1);
    }
    expect(app.focused()).toBe("t3-settings-tabs/list");

    navigateSettingsCategories(app, "keybindings");
    expect(screenText(app)).toContain("Settings / Keybindings");
    expect(screenText(app)).toContain("Search keybindings");
    expect(screenText(app)).toContain("Add keybinding");
    expect(screenText(app)).toContain("Open keybindings.json");
  });

  test("Providers without an environment lists no offline models and no fake default action", () => {
    const harness = createV2Harness({
      modal: { kind: "settings" },
      settings: {
        serverOrigin: "http://localhost:3777",
        environmentName: "test-env",
        defaultProvider: "openai",
        defaultModel: "gpt-5",
        availableModels: ["gpt-5", "claude-sonnet"],
        providerModels: [
          { provider: "openai", providerLabel: "OpenAI", model: "gpt-5", label: "GPT-5" },
          { provider: "anthropic", providerLabel: "Anthropic", model: "claude-sonnet", label: "Claude Sonnet" },
        ],
        themeName: "t3-dark",
        diffLayout: "unified",
        autoSyncEnabled: true,
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    navigateSettingsCategories(app, "providers");
    expect(screenText(app)).toContain("Settings / Providers");
    expect(screenText(app)).toContain("Connect an environment to set up its providers.");
    expect(screenText(app)).not.toContain("OpenAI · GPT-5");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-model-list/content");
    app.press("down");
    app.press("enter");
    expect(screenText(app)).not.toContain("[Set default]");
    expect(harness.calls.some(([name]) => name === "selectProviderModel" || name === "selectModel")).toBe(false);
  });

  test("keeps layout controls in the header and exposes appearance and diff layout in Settings", () => {
    const harness = createV2Harness({
      modal: { kind: "settings" },
      sidebarWidth: 30,
      terminalDrawerVisible: false,
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    navigateSettingsCategories(app, "appearance");
    expect(screenText(app)).toContain("Settings / Appearance");
    expect(screenText(app)).toContain("Chat width");
    expect(screenText(app)).toContain("Word wrap");
    expect(screenText(app)).not.toContain("Theme Polarity");
    expect(screenText(app)).not.toContain("Sidebar width");
    expect(screenText(app)).not.toContain("Show terminal drawer");

    app.press("down");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    expect(screenText(app)).toContain("Diff layout");
    expect(screenText(app)).toContain("‹ Stacked ›");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-diffs-rows/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
  });

  test("Projects lists a choice per project under web's notice, and a choice picks that project's settings", () => {
    const harness = createV2Harness({
      modal: { kind: "settings" },
      rawProjects: [
        { environmentId: "env", id: "p1", title: "t3code", workspaceRoot: "/work/t3code", defaultModelSelection: null, scripts: [] },
        { environmentId: "env", id: "p2", title: "website", workspaceRoot: "/work/website", defaultModelSelection: null, scripts: [] },
      ] as never,
    });
    harness.actions.selectSettingsScope = (search) => harness.calls.push(["selectSettingsScope", search]);
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    navigateSettingsCategories(app, "projects");
    const screen = screenText(app);
    expect(screen).toContain("Settings / Projects");
    expect(screen).toContain("Choose a project to manage its name, icon, checkouts and");
    expect(screen).toContain("t3code");
    expect(screen).toContain("/work/t3code");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-projects-rows/content");
    // The scope picker's Project and Environment rows come first, then one choice per project.
    app.press("down");
    app.press("down");
    app.press("down");
    app.press("enter");
    const [, search] = harness.calls.find(([name]) => name === "selectSettingsScope")!;
    expect(search).toEqual({ project: expect.any(String) });
    expect(harness.state.modal).toEqual({ kind: "settings" });
  });

  test("renders server diagnostics in Environments and terminal diagnostics in TUI", () => {
    const serverConfig = {
      environment: {
        label: "test-env",
        platform: "darwin",
        serverVersion: "2.4.6",
        capabilities: { pullRequests: true, issues: true, workflows: true },
      },
      settings: DEFAULT_SERVER_SETTINGS,
      providers: [],
      issues: [],
    } as unknown as NonNullable<TuiAppState["serverConfig"]>;
    const harness = createV2Harness({
      modal: { kind: "settings" },
      serverConfig,
      activeView: "usage",
      settings: {
        serverOrigin: "http://localhost:3777",
        environmentName: "test-env",
        defaultProvider: "openai",
        defaultModel: "gpt-5",
        availableModels: ["gpt-5"],
        providerModels: [{ provider: "openai", providerLabel: "OpenAI", model: "gpt-5", label: "GPT-5" }],
        themeName: "t3-dark",
        diffLayout: "split",
        autoSyncEnabled: true,
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    navigateSettingsCategories(app, "environments");
    const envScreen = screenText(app);
    expect(envScreen).toContain("Settings / Environments");
    expect(envScreen).toMatch(/Status\s+connected/);
    expect(envScreen).toMatch(/Server version\s+2\.4\.6/);
    expect(envScreen).toMatch(/Capabilities\s+3/);

    for (let count = 0; count < 5; count++) app.press("down");
    const tuiScreen = screenText(app);
    expect(tuiScreen).toContain("Settings / TUI");
    expect(tuiScreen).toContain("Theme Polarity");
    expect(tuiScreen).toContain("Icon Style");
    expect(tuiScreen).toContain("Native backends");
    expect(tuiScreen).toContain("Kitty graphics");
    for (let count = 0; count < 8; count++) app.wheel(80, 15, "down");
    const bottom = screenText(app);
    expect(bottom).toContain("Config dir");
    expect(bottom).toContain(resolveTuiConfigDir(process.env));
    expect(bottom).toContain("Session storage");
    expect(bottom).toContain("local-session.json");
    expect(bottom).toContain("Cache dir");
  });
});

const workspaceFixtures = {
  pullRequests: [
    {
      id: "pr-1",
      number: 42,
      title: "Add workspace views",
      repository: "t3code",
      state: "open",
      projectId: "p1",
      threadId: "t1",
      headBranch: "workspace-views",
      url: "https://example.invalid/pr/42",
    },
  ],
  issues: [
    {
      id: "issue-1",
      displayKey: "T3-101",
      title: "Ship terminal UI",
      tracker: "github",
      state: "open",
      projectId: "p1",
    },
    {
      id: "issue-2",
      displayKey: "T3-102",
      title: "Polish mobile shell",
      tracker: "github",
      state: "open",
      projectId: "p2",
    },
  ],
  workflowRuns: [
    { id: "run-queued", title: "Nightly cleanup", status: "queued", projectId: "p2" },
  ],
} as unknown as Partial<TuiAppState>;

describe("auxiliary workspace views v2", () => {
  test("renders, filters, and opens a linked pull request, then returns to threads", () => {
    const harness = createV2Harness({ ...workspaceFixtures, activeView: "pull-requests" });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const screen = screenText(app);
    expect(screen).toContain("Pull Requests");
    expect(screen).toContain("[Back to Threads]");
    expect(screen).toContain("Add workspace views");
    expect(screen).toContain("#42");
    expect(app.focused()).toBe("t3-pull-requests-filter/field");

    app.type("workspace");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectThread", "t1"]);
    expect(harness.state.activeThreadId).toBe("t1");
    expect(harness.state.activeView).toBe("threads");
  });

  test("moves keyboard focus from filter to results and navigates rows", () => {
    const harness = createV2Harness({ ...workspaceFixtures, activeView: "pull-requests" });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    expect(app.focused()).toBe("t3-pull-requests-filter/field");
    app.press("tab");
    expect(app.focused()).toBe("t3-pull-requests-list/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectThread", "t1"]);
    expect(harness.state.activeView).toBe("threads");
  });

  test("clicking Back to Threads restores the thread workspace", () => {
    const harness = createV2Harness({ ...workspaceFixtures, activeView: "pull-requests" });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const back = app.find("[Back to Threads]");
    expect(back).not.toBeNull();
    app.click(back!.x, back!.y);
    expect(harness.calls).toContainEqual(["setActiveView", "threads"]);
    expect(harness.state.activeView).toBe("threads");
  });

  test("renders empty pull-request guidance when the server reports no open PRs", () => {
    const harness = createV2Harness({ activeView: "pull-requests" });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    expect(screenText(app)).toContain("No open pull requests reported by the server.");
  });

  test("renders and filters issues, supporting keyboard navigation to a project", () => {
    const harness = createV2Harness({ ...workspaceFixtures, activeView: "issues" });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    expect(screenText(app)).toContain("Issues");
    expect(screenText(app)).toContain("Ship terminal UI");
    expect(screenText(app)).toContain("T3-101");
    app.type("mobile");
    const screen = screenText(app);
    expect(screen).toContain("Polish mobile shell");
    expect(screen).not.toContain("Ship terminal UI");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProject", "p2"]);
    expect(harness.state.activeProjectId).toBe("p2");
    expect(harness.state.activeView).toBe("threads");
  });

  test("usage distinguishes loading from empty instead of faking local thread bars", () => {
    const base = {
      activeView: "usage" as const,
      settings: {
        serverOrigin: "http://localhost:3777",
        environmentName: "test-env",
        defaultProvider: "openai",
        defaultModel: "gpt-5",
        availableModels: ["gpt-5", "claude-sonnet"],
        themeName: "t3-dark",
        diffLayout: "unified" as const,
        autoSyncEnabled: true,
      },
    };
    const empty = createUiTestApp(createV2Harness({ ...base, usageLoading: false }), { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const emptyScreen = screenText(empty);
    expect(emptyScreen).toContain("Environment: test-env");
    expect(emptyScreen).toContain("No usage data reported for this window.");
    expect(emptyScreen).not.toContain("Loading usage summary");
    expect(emptyScreen).not.toContain("Threads by project:");
    expect(emptyScreen).not.toContain("Providers: 2");

    const loading = createUiTestApp(createV2Harness({ ...base, usageLoading: true }), { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    expect(screenText(loading)).toContain("Loading usage summary…");
    expect(screenText(loading)).not.toContain("No usage data reported for this window.");
  });

  test("renders active and queued workflow runs and executes the stop action", () => {
    const harness = createV2Harness({
      ...workspaceFixtures,
      activeView: "workflows",
      activeRunActive: true,
      canStopRun: true,
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const screen = screenText(app);
    expect(screen).toContain("Workflows");
    expect(screen).toContain("Stop active run");
    expect(screen).toContain("Implement TUI shell");
    expect(screen).toContain("Nightly cleanup");
    expect(screen).toContain("queued");
    const stop = app.find("Stop active run");
    expect(stop).not.toBeNull();
    app.click(stop!.x, stop!.y);
    expect(harness.calls).toContainEqual(["stopActiveRun"]);
    expect(harness.state.canStopRun).toBe(false);
  });

  test("renders workflow empty guidance when no runs exist", () => {
    const harness = createV2Harness({
      activeView: "workflows",
      threads: [],
      projects: [],
      activeProjectId: null,
      activeThreadId: null,
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    expect(screenText(app)).toContain("No active or queued workflow runs.");
  });

  test("understands upstream-shaped issue states and workflow queues", () => {
    const upstreamFixtures = {
      issues: {
        entries: [
          {
            tracker: "linear",
            host: "linear",
            scope: "T3",
            key: "T3-200",
            displayKey: "T3-200",
            title: "Review workspace parity",
            url: "https://example.invalid/issue/T3-200",
            author: { login: "octo", name: "Octo" },
            state: { category: "open", name: "In Review" },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            closedAt: null,
            assignees: [{ login: "octo", name: "Octo" }],
            labels: [],
            commentCount: 0,
            projectId: "p1",
            projectTitle: "t3code",
          },
          {
            tracker: "linear",
            host: "linear",
            scope: "T3",
            key: "T3-201",
            displayKey: "T3-201",
            title: "Closed upstream issue",
            url: "https://example.invalid/issue/T3-201",
            author: null,
            state: { category: "closed", name: "Done" },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            closedAt: new Date().toISOString(),
            assignees: [],
            labels: [],
            commentCount: 0,
            projectId: "p1",
            projectTitle: "t3code",
          },
        ],
      },
      threadWorkflows: {
        t1: {
          activeRun: { id: "run-active", threadId: "t1", status: "running" },
          queuedRuns: [
            { run: { id: "run-queued-upstream", threadId: "t1", status: "queued" }, text: "Steer the active run" },
          ],
        },
      },
    } as unknown as Partial<TuiAppState>;

    const issues = createV2Harness({ ...upstreamFixtures, activeView: "issues" });
    const issuesApp = createUiTestApp(issues, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const issueScreen = screenText(issuesApp);
    expect(issueScreen).toContain("Review workspace parity");
    expect(issueScreen).toContain("In Review");
    expect(issueScreen).not.toContain("Closed upstream issue");

    const workflows = createV2Harness({ ...upstreamFixtures, activeView: "workflows" });
    const workflowsApp = createUiTestApp(workflows, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const workflowScreen = screenText(workflowsApp);
    expect(workflowScreen).toContain("Implement TUI shell");
    expect(workflowScreen).toContain("Steer the active run");
    expect(workflowScreen).toContain("queued");
  });
});


const deleteModal = {
  kind: "confirm-thread-operation",
  operation: "delete",
  threadId: "t1",
  title: "Delete thread?",
  message: "This permanently deletes the thread and its chat history.",
} as const;

describe("wave 10 destructive and revert confirmation modals", () => {
  test("delete confirm lists Cancel first and starts on Cancel, so a stray Enter never deletes", () => {
    const harness = createV2Harness({ modal: deleteModal });
    harness.actions.deleteThread = (threadId) => harness.calls.push(["deleteThread", threadId]);
    harness.actions.cancelThreadOperation = () => {
      harness.calls.push(["cancelThreadOperation"]);
      harness.state = { ...harness.state, modal: { kind: "none" } };
    };
    const app = createUiTestApp(harness, { columns: 90, rows: 24 });
    const screen = screenText(app);
    expect(screen.indexOf("[Cancel]")).toBeGreaterThanOrEqual(0);
    expect(screen.indexOf("[Cancel]")).toBeLessThan(screen.indexOf("[Delete]"));
    app.press("enter");
    expect(harness.calls.some(([name]) => name === "deleteThread")).toBe(false);
    expect(harness.calls).toContainEqual(["cancelThreadOperation"]);
  });

  test("delete confirm: Right/Tab move focus and Enter activates the focused button", () => {
    for (const key of ["right", "tab"]) {
      const harness = createV2Harness({ modal: deleteModal });
      harness.actions.deleteThread = (threadId) => harness.calls.push(["deleteThread", threadId]);
      const app = createUiTestApp(harness, { columns: 90, rows: 24 });
      app.press(key);
      app.press("enter");
      expect(harness.calls).toContainEqual(["deleteThread", "t1"]);
    }
    const back = createV2Harness({ modal: deleteModal });
    back.actions.deleteThread = (threadId) => back.calls.push(["deleteThread", threadId]);
    const backApp = createUiTestApp(back, { columns: 90, rows: 24 });
    backApp.press("right");
    backApp.press("left");
    backApp.press("enter");
    expect(back.calls.some(([name]) => name === "deleteThread")).toBe(false);
  });

  test("archive and unpin confirmations keep the operation as the default and clicking still works", () => {
    const harness = createV2Harness({ modal: { ...deleteModal, operation: "archive", title: "Archive thread?" } });
    harness.actions.archiveThread = (threadId, archived) => harness.calls.push(["archiveThread", threadId, archived]);
    const app = createUiTestApp(harness, { columns: 90, rows: 24 });
    expect(screenText(app).indexOf("[Cancel]")).toBeLessThan(screenText(app).indexOf("[Archive]"));
    app.press("enter");
    expect(harness.calls).toContainEqual(["archiveThread", "t1", true]);

    const clicked = createV2Harness({ modal: deleteModal });
    clicked.actions.deleteThread = (threadId) => clicked.calls.push(["deleteThread", threadId]);
    const clickedApp = createUiTestApp(clicked, { columns: 90, rows: 24 });
    const button = clickedApp.find("[Delete]");
    expect(button).not.toBeNull();
    clickedApp.click(button!.x, button!.y);
    expect(clicked.calls).toContainEqual(["deleteThread", "t1"]);
  });

  test("revert confirm orders Cancel, Revert files too, Revert and keep changes and defaults to the safe keep option", () => {
    const modal = { kind: "revert-confirm", threadId: "t1", messageId: "m1", turnCount: 2, promptText: "Fix the layout" } as const;
    const harness = createV2Harness({ modal });
    const reverted: Array<{ restoreFiles: boolean }> = [];
    harness.actions.revertCheckpoint = (input) => {
      reverted.push(input);
    };
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    const screen = screenText(app);
    expect(screen).toMatch(/also undoes your own edits\./);
    expect(screen).toContain("“Revert");
    const cancel = screen.indexOf("[Cancel]");
    const files = screen.indexOf("[Revert files too]");
    const keep = screen.indexOf("[Revert and keep changes]");
    expect(cancel).toBeGreaterThanOrEqual(0);
    expect(cancel).toBeLessThan(files);
    expect(files).toBeLessThan(keep);
    app.press("enter");
    expect(reverted).toHaveLength(1);
    expect(reverted[0]?.restoreFiles).toBe(false);

    const left = createV2Harness({ modal });
    const leftReverted: Array<{ restoreFiles: boolean }> = [];
    left.actions.revertCheckpoint = (input) => {
      leftReverted.push(input);
    };
    const leftApp = createUiTestApp(left, { columns: 100, rows: 26 });
    leftApp.press("left");
    leftApp.press("enter");
    expect(leftReverted[0]?.restoreFiles).toBe(true);

    const cancelled = createV2Harness({ modal });
    cancelled.actions.revertCheckpoint = (input) => {
      cancelled.calls.push(["revertCheckpoint", input]);
    };
    const cancelApp = createUiTestApp(cancelled, { columns: 100, rows: 26 });
    cancelApp.press("left");
    cancelApp.press("left");
    cancelApp.press("enter");
    expect(cancelled.calls.some(([name]) => name === "revertCheckpoint")).toBe(false);
    expect(cancelled.state.modal).toEqual({ kind: "none" });
  });

  test("reopening destructive delete or revert modals resets focus to the safe default", () => {
    const deleteModal = {
      kind: "confirm-thread-operation" as const,
      operation: "delete" as const,
      threadId: "t1",
      title: "Delete thread",
      message: 'Delete "Implement TUI shell"?',
    };
    const delHarness = createV2Harness({ modal: deleteModal });
    delHarness.actions.deleteThread = (id) => delHarness.calls.push(["deleteThread", id]);
    const delApp = createUiTestApp(delHarness, { columns: 100, rows: 28 });
    delApp.press("tab"); // focuses [Delete]
    delApp.press("escape");
    expect(delHarness.state.modal).toEqual({ kind: "none" });
    delHarness.actions.setModal(deleteModal);
    delApp.frame.redraw();
    delApp.settle();
    delApp.press("enter"); // must hit [Cancel], never delete!
    expect(delHarness.calls.some(([name]) => name === "deleteThread")).toBe(false);

    const revertModal = {
      kind: "revert-confirm" as const,
      threadId: "t1",
      messageId: "m1",
      turnCount: 1,
      promptText: "retry",
    };
    const revHarness = createV2Harness({ modal: revertModal });
    revHarness.actions.revertCheckpoint = (input) => {
      revHarness.calls.push(["revertCheckpoint", input]);
    };
    const revApp = createUiTestApp(revHarness, { columns: 100, rows: 28 });
    revApp.press("left"); // focuses [Revert files too]
    revApp.press("escape");
    expect(revHarness.state.modal).toEqual({ kind: "none" });
    revHarness.actions.setModal(revertModal);
    revApp.frame.redraw();
    revApp.settle();
    revApp.press("enter"); // must default back to keep changes (restoreFiles: false)!
    expect(revHarness.calls).toContainEqual(["revertCheckpoint", { threadId: "t1", turnCount: 1, restoreFiles: false, restorePromptText: "retry" }]);
  });
});

describe("wave 10 command palette parity", () => {
  test("renders grouped sections and a one-row footer", () => {
    const harness = createV2Harness({ ...workspaceFixtures });
    const app = openPalette(harness, 110, 34);
    const top = screenText(app);
    expect(top).toContain("Actions");
    expect(top).toContain("↑↓ Navigate · Enter Run · Esc Close");
    expect(top.split("↑↓ Navigate · Enter Run · Esc Close").length - 1).toBe(1);
    // Up from the first action wraps to the last row, scrolling the lower groups into view.
    app.press("up");
    const bottom = screenText(app);
    const bottomLines = bottom.split("\n");
    const recentLine = bottomLines.findIndex((line) => line.includes("Recent threads"));
    // The sidebar is titled "Projects & Threads"; the palette group heading is a bare "Projects".
    const projectsLine = bottomLines.findIndex((line) => /Projects(?! &)/.test(line));
    expect(recentLine).toBeGreaterThanOrEqual(0);
    expect(projectsLine).toBeGreaterThan(recentLine);
    expect(bottom).toContain("↑↓ Navigate · Enter Run · Esc Close");
  });

  test("a leading > filters to actions only with the actions-only empty state", () => {
    const harness = createV2Harness();
    const app = openPalette(harness, 110, 34);
    app.type(">");
    const screen = screenText(app);
    expect(screen).toContain("Open settings");
    expect(screen).not.toContain("Switch to thread:");
    expect(screen).not.toContain("Switch to project:");
    app.type("zzzzqq");
    expect(screenText(app)).toContain("No matching actions.");

    const plain = openPalette(createV2Harness(), 110, 34);
    plain.type("zzzzqq");
    expect(screenText(plain)).toContain("No matching commands, projects, or threads.");
  });

  test("> runs the highlighted action", () => {
    const harness = createV2Harness({ diffDrawerVisible: false });
    const app = openPalette(harness);
    app.type(">toggle diff");
    app.press("enter");
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
  });

  test("offers Change theme, Project settings, and Restart agent session and never Plan mode", () => {
    const harness = createV2Harness({
      rawProjects: [
        { environmentId: "env", id: "p1", title: "t3code", workspaceRoot: "/work/t3code", defaultModelSelection: null, scripts: [] },
        { environmentId: "env", id: "p2", title: "website", workspaceRoot: "/work/website", defaultModelSelection: null, scripts: [] },
      ] as never,
    });
    harness.actions.openSettingsCategory = (categoryId) => harness.calls.push(["openSettingsCategory", categoryId]);
    harness.actions.openProjectSettings = (projectId) => harness.calls.push(["openProjectSettings", projectId]);
    harness.actions.restartSession = () => harness.calls.push(["restartSession"]);
    const app = openPalette(harness, 110, 40);
    app.type("change theme");
    expect(screenText(app)).toContain("Change theme");
    app.press("enter");
    expect(harness.calls).toContainEqual(["openSettingsCategory", "tui"]);

    const project = openPalette(harness, 110, 40);
    project.type("project settings");
    project.press("enter");
    expect(harness.calls).toContainEqual(["openProjectSettings", "p1"]);

    const restart = openPalette(harness, 110, 40);
    restart.type("restart agent");
    restart.press("enter");
    expect(harness.calls).toContainEqual(["restartSession"]);

    const all = openPalette(createV2Harness(), 110, 60);
    expect(screenText(all)).not.toContain("Plan");
  });
});

describe("wave 10 workspace views", () => {
  const prEntry = (overrides: Record<string, unknown> = {}) => ({
    key: "pr-1",
    environmentId: "env",
    projectId: "p1",
    repository: "t3code/t3",
    number: 128,
    title: "Projected pull request",
    url: "https://github.com/t3code/t3/pull/128",
    state: "open",
    author: "octo",
    updatedAt: "2026-02-20T00:00:00.000Z",
    checksState: "passing",
    additions: 20,
    deletions: 3,
    labels: ["bug", "p1"],
    reviewDecision: "approved",
    ...overrides,
  });
  const viewOptions = (opened: string[] = []): T3AppRenderOptions => ({
    renderWorkspaceView: (frame, rect, state, actions) =>
      renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame), { onOpenExternalUrl: (url) => opened.push(url) }),
  });

  test("pull requests: an open row says the one thing it waits on, in web's order", () => {
    const rowText = (overrides: Record<string, unknown>) => {
      const harness = createV2Harness({ activeView: "pull-requests", pullRequestEntries: [prEntry({ baseBranch: "main", ...overrides })] } as never);
      return screenText(createUiTestApp(harness, { columns: 140, rows: 30, renderOptions: viewOptions() }));
    };
    const everything = { checksState: "failing", mergeability: "conflicting", reviewDecision: "changes-requested", isDraft: true, viewerReviewRequested: true };
    expect(rowText(everything)).toContain("Checks failing");
    expect(rowText({ ...everything, checksState: "pending" })).toContain("Conflicts with main");
    expect(rowText({ ...everything, checksState: "pending", mergeability: "mergeable" })).toContain("Changes requested");
    const draft = { checksState: "pending", reviewDecision: "review-required", isDraft: true, viewerReviewRequested: true };
    expect(rowText(draft)).toContain("Draft");
    expect(rowText({ ...draft, isDraft: false })).toContain("Your review");
    expect(rowText({ ...draft, isDraft: false, viewerReviewRequested: false })).toContain("Checks running");
    expect(rowText({ checksState: undefined, reviewDecision: "review-required" })).toContain("Review required");
    expect(rowText({ checksState: undefined, reviewDecision: "approved" })).toContain("Approved");
    expect(rowText({ reviewDecision: undefined })).toContain("Checks passing");
    expect(rowText({ reviewDecision: undefined })).not.toContain("Review required");
  });

  test("pull requests: filter header, glyph, review decision, checks, diff size, labels, and Refresh", () => {
    const harness = createV2Harness({ activeView: "pull-requests", pullRequestEntries: [prEntry(), prEntry({ key: "pr-2", number: 129, title: "Old merged change", state: "merged" })] } as never);
    harness.actions.refreshWorkspaceView = (view) => harness.calls.push(["refreshWorkspaceView", view]);
    const app = createUiTestApp(harness, { columns: 140, rows: 30, renderOptions: viewOptions() });
    const screen = screenText(app);
    for (const chip of ["[All]", "[Reviewing]", "[Authored]", "[Open]", "[Closed]", "[Merged]", "[Sort: Updated]", "[Refresh]"]) expect(screen).toContain(chip);
    expect(screen).toContain("● #128 Projected pull request");
    expect(screen).toContain("Ready to merge");
    expect(screen).toContain("+20 -3");
    expect(screen).toContain("[bug] [p1]");
    expect(screen).not.toContain("Old merged change");

    const merged = app.find("[Merged]");
    app.click(merged!.x, merged!.y);
    // workspaceProjection preserves merged/closed PRs, so the Merged filter shows them instead of the empty state.
    expect(screenText(app)).toContain("Old merged change");
    expect(screenText(app)).not.toContain("No merged pull requests reported by the server.");
    expect(screenText(app)).not.toContain("Projected pull request");
    const open = app.find("[Open]");
    app.click(open!.x, open!.y);
    expect(screenText(app)).toContain("Projected pull request");

    const refresh = app.find("[Refresh]");
    app.click(refresh!.x, refresh!.y);
    expect(harness.calls).toContainEqual(["refreshWorkspaceView", "pull-requests"]);
  });

  test("pull requests: t starts a thread from the PR, o opens its URL", () => {
    const opened: string[] = [];
    const harness = createV2Harness({ activeView: "pull-requests", pullRequestEntries: [prEntry()] } as never);
    harness.actions.createThreadFromPr = (number, title, projectId) => harness.calls.push(["createThreadFromPr", number, title, projectId]);
    const app = createUiTestApp(harness, { columns: 140, rows: 30, renderOptions: viewOptions(opened) });
    app.press("tab");
    expect(app.focused()).toBe("t3-pull-requests-list/content");
    app.press("t");
    expect(harness.calls).toContainEqual(["createThreadFromPr", 128, "Projected pull request", "p1"]);
    app.press("o");
    expect(opened).toEqual(["https://github.com/t3code/t3/pull/128"]);
  });

  test("issues: filter header, labels and author, and t starts a thread from the issue", () => {
    const harness = createV2Harness({
      activeView: "issues",
      issueEntries: [{ key: "T3-9", displayKey: "T3-9", projectId: "p1", tracker: "linear", title: "Fix flicker", state: "open", author: "octo", labels: ["ui"] }],
    } as never);
    harness.actions.createThreadFromIssue = (key, title, projectId) => harness.calls.push(["createThreadFromIssue", key, title, projectId]);
    harness.actions.refreshWorkspaceView = (view) => harness.calls.push(["refreshWorkspaceView", view]);
    const app = createUiTestApp(harness, { columns: 140, rows: 30, renderOptions: viewOptions() });
    const screen = screenText(app);
    for (const chip of ["[Open]", "[Closed]", "[All]", "[Everyone]", "[Assigned]", "[Authored]", "[Mentioned]", "[Refresh]"]) expect(screen).toContain(chip);
    expect(screen).toContain("by octo");
    expect(screen).toContain("[ui]");
    app.press("tab");
    app.press("t");
    expect(harness.calls).toContainEqual(["createThreadFromIssue", "T3-9", "Fix flicker", "p1"]);
    const refresh = app.find("[Refresh]");
    app.click(refresh!.x, refresh!.y);
    expect(harness.calls).toContainEqual(["refreshWorkspaceView", "issues"]);
  });

  test("workflows: Needs you toggle, 8-dot progress, stalled hint, and inline question answers", () => {
    const stale = new Date(Date.now() - 30 * 60_000).toISOString();
    const harness = createV2Harness({
      activeView: "workflows",
      workflowRuns: [
        { id: "run-a", title: "Nightly cleanup", status: "running", projectId: "p1", completedSteps: 3, totalSteps: 8, currentStep: "Prune branches", updatedAt: stale },
        {
          id: "run-b",
          title: "Release train",
          status: "waiting",
          projectId: "p1",
          pendingQuestion: { id: "q1", prompt: "Ship it?", choices: ["Yes", "No"] },
        },
      ],
    } as never);
    harness.actions.answerWorkflowQuestion = (input) => harness.calls.push(["answerWorkflowQuestion", input]);
    const app = createUiTestApp(harness, { columns: 150, rows: 30, renderOptions: viewOptions() });
    let screen = screenText(app);
    expect(screen).toContain("[Needs you (1)]");
    expect(screen).toContain("[All runs]");
    expect(screen).toContain("●●●○○○○○");
    expect(screen).toContain("Prune branches");
    expect(screen).toContain("may be stalled");
    expect(screen).toContain("Release train");

    const needs = app.find("[Needs you (1)]");
    app.click(needs!.x, needs!.y);
    screen = screenText(app);
    expect(screen).toContain("Release train");
    expect(screen).not.toContain("Nightly cleanup");
    expect(screen).toContain("? Ship it?");
    const yes = app.find("[1 Yes]");
    expect(yes).not.toBeNull();
    app.click(yes!.x, yes!.y);
    expect(harness.calls).toContainEqual(["answerWorkflowQuestion", { runId: "run-b", questionId: "q1", choice: "Yes" }]);
    app.press("tab");
    app.press("2");
    expect(harness.calls).toContainEqual(["answerWorkflowQuestion", { runId: "run-b", questionId: "q1", choice: "No" }]);
  });

  test("offline views keep cached rows under the connection banner", () => {
    const harness = createV2Harness({
      activeView: "pull-requests",
      pullRequestEntries: [prEntry()],
      environments: [{ environmentId: "env", phase: "disconnected" }],
    } as never);
    const app = createUiTestApp(harness, { columns: 130, rows: 30, renderOptions: viewOptions() });
    const screen = screenText(app);
    expect(screen).toContain("⚠ Environment disconnected");
    expect(screen).toContain("Projected pull request");
    expect(screen.indexOf("⚠ Environment disconnected")).toBeLessThan(screen.indexOf("Projected pull request"));
  });
});

describe("wave 10 usage view", () => {
  const usageSummary = {
    sinceDay: "2026-02-01",
    untilDay: "2026-02-07",
    timeZone: "UTC",
    buckets: [
      { day: "2026-02-01", provider: "claude", model: "sonnet", costUsd: 2, cacheSavingsUsd: 1.25, pricedCachedInputTokens: 300, unpricedRecords: 0, costSource: "modelPriced", records: 2, sessions: 3, totals: { uncachedInputTokens: 700, cachedInputTokens: 300, cacheCreationTokens: 100, outputTokens: 200, reasoningTokens: 0 } },
      { day: "2026-02-02", provider: "codex", model: "gpt-5", costUsd: 1, cacheSavingsUsd: 0, pricedCachedInputTokens: 500, unpricedRecords: 0, costSource: "modelPriced", records: 1, sessions: 1, totals: { uncachedInputTokens: 500, cachedInputTokens: 500, cacheCreationTokens: 0, outputTokens: 100, reasoningTokens: 0 } },
    ],
    sources: [],
    pricing: {},
    scanDurationMs: 1,
  };

  test("range presets match the web windows, metric switcher, sessions, and cache savings; no duplicate legacy lines", () => {
    const harness = createV2Harness({ activeView: "usage", usageSummary } as never);
    const ranges: unknown[] = [];
    harness.actions.setUsageRange = (range) => ranges.push(range);
    const app = createUiTestApp(harness, { columns: 120, rows: 36, renderOptions: workspaceRenderOptions() });
    const screen = screenText(app);
    for (const expected of ["[24h]", "[7d]", "[30d]", "[90d]", "[Limits]", "[Cost]", "[Tokens]", "4 sessions", "Cache savings $1.25"]) {
      expect(screen).toContain(expected);
    }
    expect(screen).not.toContain("[[");
    expect(screen).not.toContain("]]");
    expect(screen).not.toContain("[all]");
    expect(screen).not.toContain("Input tokens:");
    expect(screen).not.toContain("Cost: $");
    const day = app.find("[24h]");
    app.click(day!.x, day!.y);
    expect(ranges).toEqual(["1d"]);

    expect(screen).toContain("Daily cost & tokens");
    const tokens = app.find("[Tokens]");
    app.click(tokens!.x, tokens!.y);
    expect(screenText(app)).toContain("Daily tokens");
    const limits = app.find("[Limits]");
    app.click(limits!.x, limits!.y);
    expect(screenText(app)).toContain("Pooled rate limits");
    expect(screenText(app)).not.toContain("Daily tokens");
  });
});

describe("wave 10 terminal drawer", () => {
  function tab(id: string): TerminalTabState {
    return { id, title: id, emulator: createAnsiFallbackTerminalEmulator({ cols: 40, rows: 6 }) };
  }

  function drawerHarness(tabs: readonly TerminalTabState[], withHeight = true) {
    const calls: Array<readonly [string, ...unknown[]]> = [];
    const state = { tabs: [...tabs], activeTabId: tabs[0]?.id ?? "", open: true, heightRows: 9 };
    const props: TerminalDrawerProps = {
      state,
      actions: {
        onInput: (tabId, data) => calls.push(["input", tabId, data]),
        onResize: (tabId, columns, rows) => calls.push(["resize", tabId, columns, rows]),
        onCreateTab: () => calls.push(["create"]),
        onCloseTab: (tabId) => calls.push(["close", tabId]),
        onSelectTab: (tabId) => calls.push(["select", tabId]),
        onClear: (tabId) => calls.push(["clear", tabId]),
        onToggleDrawer: () => calls.push(["toggle"]),
        ...(withHeight ? { onSetHeight: (rows: number) => calls.push(["height", rows]) } : {}),
      },
    };
    const app = createTestApp({ columns: 72, rows: 12, mouse: true, view: (frame) => TerminalDrawer.Root(frame, props) });
    return { app, calls, state };
  }

  test("draws a top separator and keeps the header below it", () => {
    const { app } = drawerHarness([tab("one")]);
    const lines = app.screen();
    expect(lines[0]).toMatch(/^─{40,}/);
    expect(lines[1]).toContain("[+]");
    expect(lines[1]).toContain("one");
  });

  test("empty state explains itself and offers a clickable [New Terminal]", () => {
    const { app, calls } = drawerHarness([]);
    expect(screenText(app)).toContain("No terminal sessions for this thread yet.");
    const button = app.find("[New Terminal]");
    expect(button).not.toBeNull();
    app.click(button!.x, button!.y);
    expect(calls).toContainEqual(["create"]);
  });

  test("height controls call the height hook and [⤢] maximizes then restores", () => {
    const { app, calls } = drawerHarness([tab("one")]);
    const screen = screenText(app);
    for (const control of ["[-]", "[⤢]"]) expect(screen).toContain(control);
    const shrink = app.find("[-]");
    app.click(shrink!.x, shrink!.y);
    expect(calls).toContainEqual(["height", 7]);
    const lines = app.screen();
    const topRow = lines[0] ?? "";
    const grow = topRow.indexOf("[+]");
    expect(grow).toBeGreaterThan(0);
    app.click(grow, 0);
    expect(calls).toContainEqual(["height", 11]);
    const maximize = app.find("[⤢]");
    app.click(maximize!.x, maximize!.y);
    const maximized = calls.filter((call) => call[0] === "height").at(-1);
    expect(Number(maximized?.[1])).toBeGreaterThan(30);
  });

  test("dragging the top border resizes and a scrolled terminal shows a clickable latest badge", () => {
    const { app, calls, state } = drawerHarness([tab("one")]);
    const emulator = state.tabs[0]!.emulator;
    for (let line = 0; line < 30; line += 1) emulator.write(`line ${line}\r\n`);
    app.wheel(5, 6, "up");
    expect(screenText(app)).toContain("[↑ scrolled · End for latest]");
    const badge = app.find("[↑ scrolled · End for latest]");
    app.click(badge!.x, badge!.y);
    expect(screenText(app)).not.toContain("[↑ scrolled · End for latest]");
    app.wheel(5, 6, "up");
    app.press("end");
    expect(screenText(app)).not.toContain("[↑ scrolled · End for latest]");
    expect(calls.some((call) => call[0] === "input")).toBe(false);
  });
});
