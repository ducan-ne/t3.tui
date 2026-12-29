import { describe, expect, test } from "bun:test";
import { createTestApp, widthOf } from "tui";

import { NERD_UI_ICONS, setActiveUiIconStyle } from "../../src/ui/icons.ts";
import { renderT3App } from "../../src/ui/index.ts";
import { layoutTopBar, renderTopBar } from "../../src/ui/shell.ts";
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

function appFor(h: ReturnType<typeof harness>, columns = 110) {
  return createTestApp({
    columns,
    rows: 16,
    mouse: true,
    view: (frame) =>
      renderTopBar(frame, { x: 0, y: 0, columns: frame.rect.columns, rows: 1 }, h.current.state, h.actions, createT3Styles(frame)),
  });
}

describe("shell header toggles", () => {
  test("renders and clicks sidebar, terminal, and panel controls without duplicate Settings or Env switcher", () => {
    const h = harness();
    const app = appFor(h);
    const screen = () => app.screen().join("\n");
    expect(screen()).toContain("[≡]");
    // The brand is the web's "T3 Code"; the old "◆ t3.tui" next to a "T3 Code" center title is gone.
    expect(app.screen()[0]).toContain("T3 Code");
    expect(screen()).not.toContain("◆ t3.tui");
    expect(screen()).not.toContain("T3 Code T3 Code");
    expect(screen()).toContain("[Term]");
    expect(screen()).toContain("[Panel ▸]");
    expect(screen()).toContain("Header thread");
    // Wave 9 parity: Settings lives in the sidebar footer, Ctrl+, and the palette; Environments live in Settings.
    expect(screen()).not.toContain("[⚙]");
    expect(screen()).not.toContain("[Env:");

    for (const [label, call] of [
      ["[≡]", "toggleSidebar"],
      ["[Term]", "toggleTerminalDrawer"],
      ["[Panel ▸]", "toggleDiffDrawer"],
    ] as const) {
      const target = app.find(label);
      expect(target).not.toBeNull();
      app.click(target!.x, target!.y);
      expect(h.calls).toContain(call);
    }
    expect(screen()).toContain("[Panel ▾]");
    expect(h.calls.some((call) => call.startsWith("setModal"))).toBe(false);
  });

  test("TopBar has no environment switcher: layout reserves no settings rect and the brand opens nothing", () => {
    const h = harness();
    const app = appFor(h);
    const layout = layoutTopBar({ x: 0, y: 0, columns: 110, rows: 1 }, h.current.state);
    expect("environment" in layout.actions).toBe(false);
    expect(layout.actions.settings.columns).toBe(0);

    const before = app.screen().join("\n");
    expect(before).not.toContain("[Env:");
    // Clicking right after the brand must not open an Environments menu.
    const brand = app.find("T3 Code");
    expect(brand).not.toBeNull();
    app.click(brand!.x + widthOf("T3 Code") + 1, 0);
    const after = app.screen().join("\n");
    expect(after).not.toContain("Environments");
    expect(after).not.toContain("Remote Box");
    expect(h.calls.some((call) => call.startsWith("setModal"))).toBe(false);
  });

  test("keeps topbar action rects non-overlapping as width shrinks", () => {
    const current = state();
    for (const columns of [110, 64, 40]) {
      const layout = layoutTopBar({ x: 0, y: 0, columns, rows: 1 }, current);
      const occupied = [
        layout.actions.sidebar,
        layout.actions.terminal,
        layout.actions.details,
        layout.actions.panel,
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
      expect(layout.actions.sidebar.columns).toBeGreaterThan(0);
      expect(layout.actions.settings.columns).toBe(0);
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
      rawThreadShells: [
        { id: "t1", environmentId: "local", lineage: { parentThreadId: "t-parent", relationshipToParent: "subagent" }, forkedFrom: null, delegatedFrom: null, workflowRun: null },
      ] as never,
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
        renderTopBar(frame, { x: 0, y: 0, columns: frame.rect.columns, rows: 1 }, h.current.state, h.actions, createT3Styles(frame)),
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

  test("TopBar exposes [Details ▾] and [… more] when the breadcrumb overflows, and the details button toggles", () => {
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
    const app = appFor(h, 92);
    expect(app.screen()[0]).toContain("[Details ▾]");
    expect(app.screen()[0]).toContain("[… more]");

    const detailsBtn = app.find("[Details ▾]");
    expect(detailsBtn).not.toBeNull();
    app.click(detailsBtn!.x, detailsBtn!.y);
    expect(h.calls).toContain("toggleThreadDetails");
    // The button reflects the closed state.
    expect(app.screen()[0]).toContain("[Details ▸]");
    expect(app.screen()[0]).not.toContain("[Details ▾]");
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
      // Settings button was removed from the TopBar (sidebar footer owns it), even with the Nerd icon style.
      expect(row).not.toContain(`[${NERD_UI_ICONS.settings}]`);
      const layout = layoutTopBar({ x: 0, y: 0, columns: 110, rows: 1 }, h.current.state);
      expect(layout.actions.sidebar.columns).toBe(3);
      expect(layout.actions.settings.columns).toBe(0);
    } finally {
      setActiveUiIconStyle("unicode");
    }
  });

  test("renders BreadcrumbPopover visibly above panes in full renderT3App and exposes no Env pill", () => {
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

    expect(app.find("[Env: Local ▾]")).toBeNull();
    expect(app.find("[Env:")).toBeNull();
    expect(app.screen().join("\n")).not.toContain("Remote Box");
  });
});

describe("shell TopBar web parity (Wave 10)", () => {
  const thread = (overrides: Record<string, unknown> = {}) => ({
    id: "t1",
    projectId: "p1",
    environmentId: "local",
    title: "Header thread",
    status: "working" as const,
    updatedAt: "2026-01-01T00:00:00.000Z",
    unreadCount: 0,
    ...overrides,
  });

  test("clicking the thread crumb opens the thread menu (never toggles details), falling back to openThreadActions", () => {
    const h = harness();
    h.actions.openThreadMenu = (threadId) => {
      h.calls.push(`openThreadMenu:${threadId}`);
    };
    h.actions.openThreadActions = () => {
      h.calls.push("openThreadActions");
    };
    h.actions.toggleThreadDetails = () => {
      h.calls.push("toggleThreadDetails");
    };
    const app = appFor(h);
    const crumb = app.find("Header thread");
    expect(crumb).not.toBeNull();
    app.click(crumb!.x, crumb!.y);
    expect(h.calls).toContain("openThreadMenu:t1");
    expect(h.calls).not.toContain("toggleThreadDetails");
    expect(h.calls).not.toContain("openThreadActions");

    const fallback = harness();
    fallback.actions.pinThread = (threadId, pinned) => {
      fallback.calls.push(`pinThread:${threadId}:${pinned}`);
    };
    fallback.actions.renameThread = (threadId, title) => {
      fallback.calls.push(`renameThread:${threadId}:${title}`);
    };
    fallback.actions.openThreadActions = () => {
      fallback.calls.push("openThreadActions");
    };
    const fallbackApp = appFor(fallback);
    const fallbackCrumb = fallbackApp.find("Header thread");
    fallbackApp.click(fallbackCrumb!.x, fallbackCrumb!.y);
    const fallbackScreen = fallbackApp.screen().join("\n");
    expect(fallbackScreen).toContain("Pin thread");
    expect(fallbackScreen).toContain("Rename thread");
    expect(fallback.calls).not.toContain("openThreadActions");
  });

  test("utility views show only the view title: no breadcrumb, Details, Term, or Panel", () => {
    for (const [view, title] of [
      ["pull-requests", "Pull Requests"],
      ["issues", "Issues"],
      ["usage", "Usage"],
      ["workflows", "Workflows"],
    ] as const) {
      const h = harness({ activeView: view });
      const app = appFor(h);
      const top = app.screen()[0] ?? "";
      expect(top).toContain("T3 Code");
      expect(top).toContain(title);
      expect(top).not.toContain("Header thread");
      expect(top).not.toContain("Repo /");
      expect(top).not.toContain("[Details");
      expect(top).not.toContain("[Term]");
      expect(top).not.toContain("[Panel");
    }
  });

  test("narrow top bar uses the short T3 brand", () => {
    const h = harness();
    const app = appFor(h, 40);
    const top = app.screen()[0] ?? "";
    expect(top).not.toContain("T3 Code");
    expect(top).toContain("T3");
  });

  test("Term and Panel need an active project; Details needs a thread or draft", () => {
    const noProject = harness({ projects: [], threads: [], activeProjectId: null, activeThreadId: null });
    const noProjectTop = appFor(noProject).screen()[0] ?? "";
    expect(noProjectTop).not.toContain("[Term]");
    expect(noProjectTop).not.toContain("[Panel");
    expect(noProjectTop).not.toContain("[Details");

    const withThread = harness();
    const top = appFor(withThread).screen()[0] ?? "";
    expect(top).toContain("[Term]");
    expect(top).toContain("[Panel");
    expect(top).toContain("[Details");
  });

  test("the crumb leads to the thread this one came from, whether a subagent, side chat or fork", () => {
    const parent = thread({ id: "parent", title: "Parent mission" });
    const crumbs = (lineage: Record<string, unknown>) => {
      const h = harness({
        threads: [parent, thread({ id: "t1" })] as never,
        rawThreadShells: [{ id: "t1", environmentId: "local", lineage, forkedFrom: null, delegatedFrom: null, workflowRun: null }] as never,
      });
      return appFor(h, 140).screen()[0] ?? "";
    };
    expect(crumbs({ parentThreadId: "parent", relationshipToParent: "subagent" })).toContain("Parent mission");
    expect(crumbs({ parentThreadId: "parent", relationshipToParent: "fork" })).toContain("Parent mission");
    expect(crumbs({ parentThreadId: null })).not.toContain("Parent mission");
  });

  test("renders a From <origin> badge for linked threads", () => {
    const h = harness({ threads: [thread({ linkedOriginLabel: "Linear" })] as never });
    const top = appFor(h, 140).screen()[0] ?? "";
    expect(top).toContain("From Linear");
  });
});

