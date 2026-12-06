import { describe, expect, test } from "bun:test";
import { resolveTuiConfigDir } from "../../src/platform/index.ts";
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

  test("executes terminal drawer, workspace view, stop-run, and mode actions", () => {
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
    modeApp.press("enter");
    expect(mode.calls).toContainEqual(["setInteractionMode", "plan"]);
    expect(mode.state.composerControls?.interactionMode).toBe("plan");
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
  tui: 14,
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
    expect(screenText(app)).toContain("Ctrl+J");
    expect(screenText(app)).toContain("Stop active run");
  });

  test("selects grouped provider models through selectProviderModel", () => {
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
    expect(screenText(app)).toContain("OpenAI · GPT-5");
    expect(screenText(app)).toContain("Anthropic · Claude Sonnet");
    // Offline fallback rows carry the default indicator and slug metadata too.
    expect(screenText(app)).toContain("[Default]");
    expect(screenText(app)).toContain("gpt-5 · OpenAI · Default");
    expect(screenText(app)).toContain("claude-sonnet · Anthropic");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-model-list/content");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "anthropic", "claude-sonnet"]);
    expect(harness.calls.some(([name]) => name === "selectModel")).toBe(false);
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
    expect(screenText(app)).toContain("Chat Width");
    expect(screenText(app)).toContain("Word Wrap");
    expect(screenText(app)).not.toContain("Theme Polarity");
    expect(screenText(app)).not.toContain("Sidebar width");
    expect(screenText(app)).not.toContain("Show terminal drawer");

    app.press("down");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    expect(screenText(app)).toContain("Diff Layout");
    expect(screenText(app)).toContain("‹ Stacked ›");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-diffs-rows/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
  });

  test("lists projects with roots and thread counts and quick-jumps to a project", () => {
    const harness = createV2Harness({ modal: { kind: "settings" } });
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    navigateSettingsCategories(app, "projects");
    const screen = screenText(app);
    expect(screen).toContain("Settings / Projects");
    expect(screen).toContain("t3code");
    expect(screen).toContain("/work/t3code");
    expect(screen).toContain("2 threads");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-projects-rows/content");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProject", "p2"]);
    expect(harness.state.activeProjectId).toBe("p2");
    expect(harness.state.modal).toEqual({ kind: "none" });
  });

  test("renders server diagnostics in Environments and terminal diagnostics in TUI", () => {
    const serverConfig = {
      environment: {
        label: "test-env",
        platform: "darwin",
        serverVersion: "2.4.6",
        capabilities: { pullRequests: true, issues: true, workflows: true },
      },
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

    for (let count = 0; count < 4; count++) app.press("down");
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

  test("renders the usage dashboard with counts and per-project distribution", () => {
    const harness = createV2Harness({
      activeView: "usage",
      activeRunActive: true,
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
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: workspaceRenderOptions() });
    const screen = screenText(app);
    expect(screen).toContain("Usage");
    expect(screen).toContain("Environment: test-env");
    expect(screen).toContain("Providers: 2 · Models: 2");
    expect(screen).toContain("Threads — Active: 2 · Working: 2 · Settled: 1 · Error: 0");
    expect(screen).toContain("Active runs: 1");
    expect(screen).toContain("Threads by project:");
    expect(screen).toContain("t3code");
    expect(screen).toContain("website");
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
