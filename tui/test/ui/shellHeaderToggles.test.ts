import { describe, expect, test } from "bun:test";
import { createTestApp, widthOf } from "tui";

import { NERD_UI_ICONS, setActiveUiIconStyle } from "../../src/ui/icons.ts";
import { renderT3App } from "../../src/ui/index.ts";
import { layoutTopBar, renderTopBar } from "../../src/ui/shell.ts";
import { drawThreadHeader, type ThreadHeaderActionRects } from "../../src/ui/threadHeader.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import type { TuiAppActions, TuiAppState } from "../../src/ui/types.ts";

function state(overrides: Partial<TuiAppState> = {}): TuiAppState {
  return {
    connection: { phase: "connected", serverOrigin: "http://local", environmentName: "Local" },
    environments: [
      { environmentId: "local", label: "Local", phase: "connected" },
      { environmentId: "remote", label: "Remote Box", phase: "connecting" },
    ],
    projects: [{ id: "p1", environmentId: "local", title: "Repo", threadIds: ["t1"] }],
    threads: [{ id: "t1", projectId: "p1", environmentId: "local", title: "Header thread", status: "working", updatedAt: "2026-01-01T00:00:00.000Z", unreadCount: 0 }],
    activeProjectId: "p1",
    activeThreadId: "t1",
    messages: [],
    pendingApproval: null,
    pendingUserInput: null,
    diffFiles: [],
    settings: {
      serverOrigin: "http://local",
      environmentName: "Local",
      defaultModel: "gpt-5",
      availableModels: ["gpt-5"],
      themeName: "t3-dark",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
    sidebarVisible: true,
    diffDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    ...overrides,
  };
}

function harness(initial: Partial<TuiAppState> = {}) {
  const calls: string[] = [];
  const current = { state: state(initial) };
  const record = (name: string) => {
    calls.push(name);
  };
  const actions: TuiAppActions = {
    selectProject: () => undefined,
    selectThread: () => undefined,
    createThread: () => undefined,
    submitComposer: () => undefined,
    updateComposerDraft: () => undefined,
    respondApproval: () => undefined,
    respondUserInput: () => undefined,
    toggleToolCard: () => undefined,
    toggleSidebar: () => {
      record("toggleSidebar");
      current.state = { ...current.state, sidebarVisible: !current.state.sidebarVisible };
    },
    toggleDiffDrawer: () => {
      record("toggleDiffDrawer");
      current.state = { ...current.state, diffDrawerVisible: !current.state.diffDrawerVisible };
    },
    setModal: (modal) => {
      calls.push(`setModal:${modal.kind}`);
      current.state = { ...current.state, modal };
    },
    updateDiffLayout: () => undefined,
    selectModel: () => undefined,
    reconnect: () => undefined,
    quit: () => undefined,
    toggleTerminalDrawer: () => {
      record("toggleTerminalDrawer");
      current.state = { ...current.state, terminalDrawerVisible: current.state.terminalDrawerVisible !== true };
    },
  };
  return { current, actions, calls };
}

function appFor(h: ReturnType<typeof harness>, selected: string[] = []) {
  return createTestApp({
    columns: 110,
    rows: 16,
    mouse: true,
    view: (frame) =>
      renderTopBar(frame, { x: 0, y: 0, columns: frame.rect.columns, rows: 1 }, h.current.state, h.actions, createT3Styles(frame), {
        activeEnvironmentId: "local",
        onSelectEnvironment: (environmentId) => selected.push(environmentId),
      }),
  });
}

describe("shell header toggles", () => {
  test("renders and clicks sidebar, terminal, panel, and settings controls", () => {
    const h = harness();
    const app = appFor(h);
    const screen = () => app.screen().join("\n");
    expect(screen()).toContain("[≡]");
    expect(screen()).toContain("◆ t3.tui");
    expect(screen()).toContain("[Env: Local ▾]");
    expect(screen()).toContain("[Term]");
    expect(screen()).toContain("[Panel ▸]");
    expect(screen()).toContain("[⚙]");
    expect(screen()).toContain("Header thread");

    for (const [label, call] of [
      ["[≡]", "toggleSidebar"],
      ["[Term]", "toggleTerminalDrawer"],
      ["[Panel ▸]", "toggleDiffDrawer"],
      ["[⚙]", "setModal:settings"],
    ] as const) {
      const target = app.find(label);
      expect(target).not.toBeNull();
      app.click(target!.x, target!.y);
      expect(h.calls).toContain(call);
    }
    expect(screen()).toContain("[Panel ▾]");
  });

  test("opens the environment menu and selects an environment", () => {
    const h = harness();
    const selected: string[] = [];
    const app = appFor(h, selected);
    const pill = app.find("[Env: Local ▾]");
    expect(pill).not.toBeNull();
    app.click(pill!.x, pill!.y);
    expect(app.screen().join("\n")).toContain("Environments");
    expect(app.screen().join("\n")).toContain("Remote Box");
    const remote = app.find("Remote Box");
    expect(remote).not.toBeNull();
    app.click(remote!.x, remote!.y);
    expect(selected).toEqual(["remote"]);
    expect(app.screen().join("\n")).not.toContain("Environments");
  });

  test("supports environment menu keyboard selection, escape, and connect action", () => {
    const h = harness();
    const selected: string[] = [];
    const app = appFor(h, selected);
    const pill = app.find("[Env: Local ▾]");
    expect(pill).not.toBeNull();
    app.click(pill!.x, pill!.y);
    app.press("down");
    app.press("enter");
    expect(selected).toEqual(["remote"]);

    app.click(pill!.x, pill!.y);
    app.press("escape");
    expect(app.screen().join("\n")).not.toContain("Environments");

    app.click(pill!.x, pill!.y);
    app.press("end");
    app.press("enter");
    expect(h.calls).toContain("setModal:connect");
  });

  test("keeps diff ahead of long thread metadata and avoids duplicating title or panel in threadHeader", () => {
    const h = harness({
      diffDrawerVisible: false,
      diffFiles: [{ path: "src/a.ts", additions: 12, deletions: 3, patch: "" }],
      threads: [{
        id: "t1",
        projectId: "p1",
        environmentId: "local",
        title: "An extremely long thread title that must be truncated before any high priority action is dropped",
        branch: "a-very-long-branch-name",
        modelLabel: "gpt-5-with-a-long-model-name",
        status: "working",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      }],
      messages: [{ id: "m1", role: "assistant", text: "copy me", timestamp: "2026-01-01T00:00:00.000Z" }],
    });
    const captured: { current: ThreadHeaderActionRects | null } = { current: null };
    const app = createTestApp({
      columns: 64,
      rows: 6,
      view: (frame) => {
        captured.current = drawThreadHeader(frame, { x: 0, y: 0, columns: 64, rows: 1 }, h.current.state, createT3Styles(frame));
      },
    });
    const screen = app.screen().join("\n");
    expect(screen).not.toContain("[copy]");
    expect(screen).not.toContain("An extremely long thread title");
    expect(screen).not.toContain("[Panel ▸]");
    expect(screen).toContain("[+12 -3]");
    expect(captured.current?.diff).not.toBeNull();
    expect(captured.current?.panel).toBeNull();
    expect((captured.current?.diff?.x ?? 0) + (captured.current?.diff?.columns ?? 0)).toBe(64);
  });

  test("keeps topbar action rects non-overlapping as width shrinks", () => {
    const current = state();
    for (const columns of [110, 64, 40]) {
      const layout = layoutTopBar({ x: 0, y: 0, columns, rows: 1 }, current);
      const occupied = [
        layout.actions.sidebar,
        layout.actions.environment,
        layout.actions.terminal,
        layout.actions.panel,
        layout.actions.settings,
      ].filter((rect) => rect !== null);
      for (const [index, left] of occupied.entries()) {
        for (const right of occupied.slice(index + 1)) {
          const overlap = Math.max(
            0,
            Math.min(left.x + left.columns, right.x + right.columns) - Math.max(left.x, right.x),
          );
          expect(overlap).toBe(0);
        }
      }
      expect(layout.actions.panel.columns).toBeGreaterThan(0);
      expect(layout.actions.settings.columns).toBeGreaterThan(0);
    }
    expect(layoutTopBar({ x: 0, y: 0, columns: 40, rows: 1 }, current).actions.terminal).toBeNull();
  });

  test("collapses overflowing breadcrumb to clickable [… more] popover with project, parent, thread, and dismissal", () => {
    const selectedProjects: string[] = [];
    const selectedThreads: string[] = [];
    const h = harness({
      projects: [{ id: "p1", environmentId: "local", title: "Very Long Project Name", workspaceRoot: "/work/repo", threadIds: ["t-parent", "t1"] }],
      threads: [
        {
          id: "t-parent",
          projectId: "p1",
          environmentId: "local",
          title: "Parent Planning Thread With Lots Of Context",
          status: "settled",
          updatedAt: "2026-01-01T00:00:00.000Z",
          unreadCount: 0,
        },
        {
          id: "t1",
          projectId: "p1",
          environmentId: "local",
          title: "Child Implementation Thread With An Extremely Long Title That Overflows TopBar",
          branch: "feat/breadcrumb-popover",
          status: "working",
          parentThreadId: "t-parent",
          updatedAt: "2026-01-01T00:01:00.000Z",
          unreadCount: 0,
        },
      ],
      activeProjectId: "p1",
      activeThreadId: "t1",
    });
    h.actions.selectProject = (projectId) => selectedProjects.push(projectId);
    h.actions.selectThread = (threadId) => selectedThreads.push(threadId);

    const app = createTestApp({
      columns: 92,
      rows: 18,
      mouse: true,
      view: (frame) =>
        renderTopBar(frame, { x: 0, y: 0, columns: frame.rect.columns, rows: 1 }, h.current.state, h.actions, createT3Styles(frame), {
          activeEnvironmentId: "local",
        }),
    });

    expect(app.screen()[0]).toContain("[… more]");
    const more = app.find("[… more]");
    expect(more).not.toBeNull();
    app.click(more!.x, more!.y);

    const openScreen = app.screen().join("\n");
    expect(openScreen).toContain("Breadcrumb Path");
    expect(openScreen).toContain("Env: Local");
    expect(openScreen).toContain("Project: Very Long Project Name");
    expect(openScreen).toContain("Parent: Parent Planning Thread With Lots Of Context");
    expect(openScreen).toContain("feat/breadcrumb-popover");
    expect(openScreen).toContain("/work/repo");

    // Clicking parent thread navigates and closes popover.
    const parentRow = app.find("Parent:");
    expect(parentRow).not.toBeNull();
    app.click(parentRow!.x, parentRow!.y);
    expect(selectedThreads).toEqual(["t-parent"]);
    expect(app.screen().join("\n")).not.toContain("Breadcrumb Path");

    // Re-open and click project row.
    app.click(more!.x, more!.y);
    const projectRow = app.find("Project:");
    expect(projectRow).not.toBeNull();
    app.click(projectRow!.x, projectRow!.y);
    expect(selectedProjects).toEqual(["p1"]);
    expect(app.screen().join("\n")).not.toContain("Breadcrumb Path");

    // Re-open and dismiss with Escape.
    app.click(more!.x, more!.y);
    expect(app.screen().join("\n")).toContain("Breadcrumb Path");
    app.press("escape");
    expect(app.screen().join("\n")).not.toContain("Breadcrumb Path");

    // Re-open and dismiss with [×].
    app.click(more!.x, more!.y);
    const closeBtn = app.find("[×]");
    expect(closeBtn).not.toBeNull();
    app.click(closeBtn!.x, closeBtn!.y);
    expect(app.screen().join("\n")).not.toContain("Breadcrumb Path");

    // Re-open and dismiss by clicking outside backdrop.
    app.click(more!.x, more!.y);
    expect(app.screen().join("\n")).toContain("Breadcrumb Path");
    app.click(90, 17);
    expect(app.screen().join("\n")).not.toContain("Breadcrumb Path");
  });

  test("TopBar exposes [Details ▾] and [… more] when breadcrumb overflows while threadHeader stays non-duplicate", () => {
    const h = harness({
      threads: [{
        id: "t1",
        projectId: "p1",
        environmentId: "local",
        title: "An extremely long thread title that overflows the topbar width",
        branch: "feat/no-dup",
        status: "working",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      }],
    });
    h.actions.toggleThreadDetails = () => {
      h.calls.push("toggleThreadDetails");
      h.current.state = { ...h.current.state, threadDetailsOpen: !h.current.state.threadDetailsOpen };
    };
    const captured: { current: ThreadHeaderActionRects | null } = { current: null };
    const app = createTestApp({
      columns: 92,
      rows: 10,
      mouse: true,
      view: (frame) => {
        renderTopBar(frame, { x: 0, y: 0, columns: 92, rows: 1 }, h.current.state, h.actions, createT3Styles(frame), {
          activeEnvironmentId: "local",
        });
        captured.current = drawThreadHeader(frame, { x: 0, y: 1, columns: 92, rows: 1 }, h.current.state, createT3Styles(frame), h.actions);
      },
    });
    expect(app.screen()[0]).toContain("[Details ▾]");
    expect(app.screen()[0]).toContain("[… more]");
    expect(app.screen()[1]).not.toContain("An extremely long thread title");
    expect(app.screen()[1]).not.toContain("[Panel ▸]");
    expect(app.screen()[1]).not.toContain("feat/no-dup");
    expect(app.screen()[1]).toContain("● working");
    expect(captured.current?.panel).toBeNull();

    const detailsBtn = app.find("[Details ▾]");
    expect(detailsBtn).not.toBeNull();
    app.click(detailsBtn!.x, detailsBtn!.y);
    expect(h.calls).toContain("toggleThreadDetails");
  });

  test("renders width-1 Nerd Font glyphs cleanly in TopBar when nerd icon style is active", () => {
    setActiveUiIconStyle("nerd");
    try {
      expect(widthOf(NERD_UI_ICONS.menu)).toBe(1);
      expect(widthOf(NERD_UI_ICONS.settings)).toBe(1);
      expect(widthOf(NERD_UI_ICONS.more)).toBe(1);
      const h = harness();
      const app = appFor(h);
      const row = app.screen()[0] ?? "";
      expect(row).toContain(`[${NERD_UI_ICONS.menu}]`);
      expect(row).toContain(`[${NERD_UI_ICONS.settings}]`);
      const layout = layoutTopBar({ x: 0, y: 0, columns: 110, rows: 1 }, h.current.state);
      expect(layout.actions.sidebar.columns).toBe(3);
      expect(layout.actions.settings.columns).toBe(3);
    } finally {
      setActiveUiIconStyle("unicode");
    }
  });

  test("renders BreadcrumbPopover and EnvironmentMenu visibly above panes in full renderT3App", () => {
    const h = harness({
      projects: [{ id: "p1", environmentId: "local", title: "Very Long Project Name", workspaceRoot: "/work/repo", threadIds: ["t-parent", "t1"] }],
      threads: [
        {
          id: "t-parent",
          projectId: "p1",
          environmentId: "local",
          title: "Parent Planning Thread With Context",
          status: "settled",
          updatedAt: "2026-01-01T00:00:00.000Z",
          unreadCount: 0,
        },
        {
          id: "t1",
          projectId: "p1",
          environmentId: "local",
          title: "Child Implementation Thread With An Extremely Long Title That Overflows TopBar",
          branch: "feat/deferred-overlays",
          status: "working",
          parentThreadId: "t-parent",
          updatedAt: "2026-01-01T00:01:00.000Z",
          unreadCount: 0,
        },
      ],
      activeProjectId: "p1",
      activeThreadId: "t1",
      sidebarVisible: true,
    });
    const app = createTestApp({
      columns: 110,
      rows: 26,
      mouse: true,
      view: (frame) => renderT3App(frame, h.current.state, h.actions),
    });

    const more = app.find("[… more]");
    expect(more).not.toBeNull();
    app.click(more!.x, more!.y);
    const breadcrumbScreen = app.screen().join("\n");
    expect(breadcrumbScreen).toContain("Breadcrumb Path");
    expect(breadcrumbScreen).toContain("Very Long Project Name");
    expect(breadcrumbScreen).toContain("feat/deferred-overlays");
    app.press("escape");
    expect(app.screen().join("\n")).not.toContain("Breadcrumb Path");

    const envBtn = app.find("[Env: Local ▾]");
    expect(envBtn).not.toBeNull();
    app.click(envBtn!.x, envBtn!.y);
    const envScreen = app.screen().join("\n");
    expect(envScreen).toContain("Remote Box");
    app.press("escape");
    expect(app.screen().join("\n")).not.toContain("Remote Box");
  });
});
