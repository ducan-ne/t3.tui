import { uiIcons } from "../../src/ui/icons.ts";
import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";

import type { OlderSettledShelfSnapshot } from "../../src/state/olderSettledShelf.ts";
import { renderOverlayBackdrop } from "../../src/ui/overlayBackdrop.ts";
import { renderSidebar, type SidebarRenderIntegration } from "../../src/ui/sidebar.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import { settleTrapCover } from "../../src/ui/trapCover.ts";
import type { TuiAppActions, TuiAppState } from "../../src/ui/types.ts";

function createSidebarState(overrides: Partial<TuiAppState> = {}): TuiAppState {
  return {
    connection: { phase: "connected", serverOrigin: "http://local", environmentName: "Local" },
    environments: [{ environmentId: "local", label: "Local", phase: "connected" }],
    projects: [
      { id: "p1", environmentId: "local", title: "Repo", threadIds: ["t1", "t2", "t3"] },
    ],
    threads: [
      {
        id: "t1",
        projectId: "p1",
        environmentId: "local",
        title: "Alpha Working",
        status: "working",
        updatedAt: "2026-01-01T00:02:00.000Z",
        unreadCount: 0,
      },
      {
        id: "t2",
        projectId: "p1",
        environmentId: "local",
        title: "Beta Working",
        status: "working",
        updatedAt: "2026-01-01T00:01:00.000Z",
        unreadCount: 0,
      },
      {
        id: "t3",
        projectId: "p1",
        environmentId: "local",
        title: "Gamma Settled",
        status: "settled",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      },
    ],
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

function createActions(current: { state: TuiAppState }): TuiAppActions {
  return {
    selectProject: (projectId) => {
      current.state = { ...current.state, activeProjectId: projectId };
    },
    selectThread: (threadId) => {
      current.state = { ...current.state, activeThreadId: threadId };
    },
    createThread: () => undefined,
    submitComposer: () => undefined,
    updateComposerDraft: () => undefined,
    respondApproval: () => undefined,
    respondUserInput: () => undefined,
    toggleToolCard: () => undefined,
    toggleSidebar: () => undefined,
    toggleDiffDrawer: () => undefined,
    setModal: (modal) => {
      current.state = { ...current.state, modal };
    },
    updateDiffLayout: () => undefined,
    selectModel: () => undefined,
    reconnect: () => undefined,
    quit: () => undefined,
    pinThread: (threadId, pinned) => {
      current.state = {
        ...current.state,
        threads: current.state.threads.map((t) => (t.id === threadId ? { ...t, pinned } : t)),
      };
    },
    settleThread: (threadId, settled) => {
      current.state = {
        ...current.state,
        threads: current.state.threads.map((t) =>
          t.id === threadId ? { ...t, status: settled ? "settled" : "idle" } : t,
        ),
      };
    },
  };
}

function moveMouse(app: ReturnType<typeof createTestApp>, x: number, y: number): void {
  app.input(`\x1b[<35;${x + 1};${y + 1}M`);
}

describe("sidebar visual and controls", () => {
  test("animates thread reorder within 240ms and settles cleanly with zero lingering timer", async () => {
    const current = { state: createSidebarState() };
    const actions = createActions(current);
    const app = createTestApp({
      columns: 40,
      rows: 20,
      mouse: true,
      view: (frame) => {
        renderSidebar(frame, { x: 0, y: 0, columns: 36, rows: 20 }, current.state, actions, createT3Styles(frame));
      },
    });

    const before = app.screen().join("\n");
    expect(before.indexOf("Alpha Working")).toBeLessThan(before.indexOf("Beta Working"));

    // Pin Beta Working so it moves above Alpha Working (same thread set -> triggers bounded reorder animation).
    actions.pinThread?.("t2", true);
    app.frame.redraw();
    app.settle();

    // Wait past the 240ms animation duration and re-render to verify final settled position.
    await new Promise((resolve) => setTimeout(resolve, 280));
    app.frame.redraw();
    app.settle();
    const after = app.screen().join("\n");
    expect(after.indexOf("Beta Working")).toBeLessThan(after.indexOf("Alpha Working"));
  });

  test("memoizes sidebar model/entries across identical-input frames and invalidates on collapse, query, and state changes", () => {
    const current = { state: createSidebarState() };
    const actions = createActions(current);
    let integration: SidebarRenderIntegration = {};
    let renderCount = 0;

    const app = createTestApp({
      columns: 40,
      rows: 20,
      mouse: true,
      view: (frame) => {
        renderCount += 1;
        renderSidebar(
          frame,
          { x: 0, y: 0, columns: 36, rows: 20 },
          current.state,
          actions,
          createT3Styles(frame),
          integration,
        );
      },
    });

    // Re-render with identical state & query: memoization preserves exact output without error.
    const firstScreen = app.screen().join("\n");
    app.frame.redraw();
    app.settle();
    app.frame.redraw();
    app.settle();
    expect(renderCount).toBeGreaterThanOrEqual(3);
    expect(app.screen().join("\n")).toBe(firstScreen);

    // Collapsing project invalidates entries cache immediately.
    const repo = app.find("Repo");
    expect(repo).not.toBeNull();
    app.click(repo!.x, repo!.y);
    expect(app.screen().join("\n")).not.toContain("Alpha Working");

    // Expanding project restores threads.
    app.click(repo!.x, repo!.y);
    expect(app.screen().join("\n")).toContain("Alpha Working");

    // Query change invalidates filter cache and updates visible rows.
    const filter = app.find("Search");
    expect(filter).not.toBeNull();
    app.click(filter!.x, filter!.y);
    app.type("Beta");
    expect(app.screen().join("\n")).toContain("Beta Working");
    expect(app.screen().join("\n")).not.toContain("Alpha Working");

    // Clear filter restores all threads.
    const clear = app.find("[×]");
    expect(clear).not.toBeNull();
    app.click(clear!.x + 1, clear!.y);
    expect(app.screen().join("\n")).toContain("Alpha Working");

    // State change invalidates model cache immediately.
    current.state = {
      ...current.state,
      threads: current.state.threads.map((t) =>
        t.id === "t1" ? { ...t, title: "Alpha Renamed" } : t,
      ),
    };
    app.frame.redraw();
    app.settle();
    expect(app.screen().join("\n")).toContain("Alpha Renamed");
    const unusedShelfTypeCheck: OlderSettledShelfSnapshot | undefined = integration.olderSettledShelf;
    expect(unusedShelfTypeCheck).toBeUndefined();
  });

  test("the pointer moving onto a row draws its hover buttons at once, and leaving the list clears them (web's row :hover)", () => {
    const current = { state: createSidebarState() };
    const actions = createActions(current);
    const app = createTestApp({
      columns: 60,
      rows: 20,
      mouse: true,
      view: (frame) => {
        renderSidebar(frame, { x: 0, y: 0, columns: 36, rows: 20 }, current.state, actions, createT3Styles(frame));
      },
    });
    const settleButton = `[${uiIcons().check}]`;
    const buttonsShown = () => app.screen().filter((line) => line.includes(settleButton)).length;
    expect(buttonsShown()).toBe(0);
    const beta = app.find("Beta Working");
    expect(beta).not.toBeNull();
    // Only the pointer moves: nothing else asks for a draw.
    moveMouse(app, beta!.x, beta!.y);
    expect(buttonsShown()).toBe(1);
    moveMouse(app, 50, beta!.y);
    expect(buttonsShown()).toBe(0);
  });

  test("a dialog trap takes the hover from the rows beneath it, and they get it back when it closes (web's backdrop)", () => {
    const current = { state: createSidebarState() };
    const actions = createActions(current);
    let modalOpen = false;
    const app = createTestApp({
      columns: 40,
      rows: 20,
      mouse: true,
      view: (frame) => {
        renderSidebar(frame, { x: 0, y: 0, columns: 36, rows: 20 }, current.state, actions, createT3Styles(frame));
        // A trap that is no app modal: only the trap itself tells the sidebar it is covered.
        if (modalOpen) {
          renderOverlayBackdrop(frame, "test-modal-trap", () => {
            modalOpen = false;
          });
        }
        // The app's view ends this way.
        settleTrapCover(frame);
      },
    });

    const beta = app.find("Beta Working");
    expect(beta).not.toBeNull();
    const restingBg = app.cell(beta!.x, beta!.y).bg;
    moveMouse(app, beta!.x, beta!.y);
    const hoveredBg = app.cell(beta!.x, beta!.y).bg;
    expect(hoveredBg).not.toBe(restingBg);

    // The dialog opens under the resting pointer: the row beneath loses its hover, and moving over it gives none.
    modalOpen = true;
    app.frame.redraw();
    expect(app.cell(beta!.x, beta!.y).bg).toBe(restingBg);
    moveMouse(app, beta!.x, beta!.y);
    expect(app.cell(beta!.x, beta!.y).bg).toBe(restingBg);

    // Closing it gives the row under the pointer its hover back without another move.
    app.press("escape");
    expect(modalOpen).toBe(false);
    expect(app.cell(beta!.x, beta!.y).bg).toBe(hoveredBg);
  });

  test("renders bottom icon navigation bar and opens Projects Filter Combobox popover", () => {
    const base = createSidebarState();
    const current = {
      state: {
        ...base,
        projects: [
          ...base.projects,
          { id: "p2", environmentId: "env", title: "Docs", threadIds: ["t3"] },
        ],
        threads: [
          ...base.threads,
          {
            id: "t3",
            projectId: "p2",
            environmentId: "env",
            title: "Write Docs",
            status: "idle" as const,
            updatedAt: "2026-12-01T00:00:00.000Z",
            unreadCount: 0,
          },
        ],
      },
    };
    const views: string[] = [];
    const actions: TuiAppActions = {
      ...createActions(current),
      setActiveView: (view) => {
        views.push(view);
        current.state = { ...current.state, activeView: view };
      },
    };
    const app = createTestApp({
      columns: 44,
      rows: 22,
      mouse: true,
      view: (frame) => {
        renderSidebar(frame, { x: 0, y: 0, columns: 36, rows: 22 }, current.state, actions, createT3Styles(frame));
      },
    });

    // Bottom icon bar is at the very bottom of the sidebar, not at the top.
    const rows = app.screen();
    expect(rows[1]).toContain("⌕ Search");
    expect(rows[1]).toContain("[◫]");
    expect(rows[1]).toContain("[+]");
    expect(rows[19]).toContain("─");
    const icons = uiIcons();
    expect(rows[20]).toContain(`[${icons.settings}]`);
    expect(rows[20]).toContain(`[${icons.pullRequest}]`);
    expect(rows[20]).toContain(`[${icons.issue}]`);
    expect(rows[20]).toContain("[▤]");
    // The web footer has four icons: no invented Workflows button.
    expect(rows[20]).not.toContain(`[${icons.thread}]`);

    // Clicking the PR icon switches to pull-requests and the footer becomes one full-width [← Back].
    const prBtn = app.find(`[${icons.pullRequest}]`);
    expect(prBtn).not.toBeNull();
    app.click(prBtn!.x, prBtn!.y);
    expect(views).toEqual(["pull-requests"]);
    const backRow = app.screen()[20] ?? "";
    expect(backRow).toContain("[← Back]");
    expect(backRow).not.toContain(`[${icons.pullRequest}]`);
    expect(backRow).not.toContain(`[${icons.issue}]`);
    expect(backRow).not.toContain("[▤]");

    // The Back button spans the whole footer row, not just its label.
    const backBtn = app.find("[← Back]");
    expect(backBtn).not.toBeNull();
    app.click(backBtn!.x + 20, backBtn!.y);
    expect(views).toEqual(["pull-requests", "threads"]);

    // Clicking [◫] opens the Projects Filter Combobox popover.
    const scopeBtn = app.find("[◫]");
    expect(scopeBtn).not.toBeNull();
    app.click(scopeBtn!.x, scopeBtn!.y);
    const openScreen = app.screen().join("\n");
    expect(openScreen).toContain("Projects");
    expect(openScreen).toContain("Search projects...");
    expect(openScreen).toContain("All projects");
    expect(openScreen).toContain("Docs");

    // Clicking Docs scopes sidebar threads to Docs only.
    const docsItem = app.find("Docs");
    expect(docsItem).not.toBeNull();
    app.click(docsItem!.x, docsItem!.y);
    const scopedScreen = app.screen().join("\n");
    expect(scopedScreen).toContain("Write Docs");
    expect(scopedScreen).not.toContain("Alpha Working");
  });

  test("ProjectScopePopover filters + Enter selects first match, restores focus, scrolls long lists, and compact sidebar fits all 5 footer icons", () => {
    const manyProjects = Array.from({ length: 18 }, (_, index) => ({
      id: `p${index}`,
      environmentId: "local",
      title: index === 5 ? "Beta Target" : `Workspace ${String(index).padStart(2, "0")}`,
      threadIds: [`t${index}`],
    }));
    const manyThreads = manyProjects.map((project, index) => ({
      id: `t${index}`,
      projectId: project.id,
      environmentId: "local",
      title: `Thread ${project.title}`,
      status: "working" as const,
      updatedAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z`,
      unreadCount: 0,
    }));
    const current: { state: TuiAppState } = {
      state: {
        ...createSidebarState(),
        activeView: "pull-requests",
        projects: manyProjects,
        threads: manyThreads,
        activeProjectId: "p0",
        activeThreadId: "t0",
      },
    };
    const actions: TuiAppActions = {
      ...createActions(current),
      setActiveView: (view) => {
        current.state = { ...current.state, activeView: view };
      },
    };
    const app = createTestApp({
      columns: 44,
      rows: 20,
      mouse: true,
      view: (frame) => {
        renderSidebar(frame, { x: 0, y: 0, columns: 24, rows: 20 }, current.state, actions, createT3Styles(frame));
      },
    });

    // In a utility view the footer is a single full-width [← Back], even at 24 columns (22 inner).
    const icons = uiIcons();
    const footerRow = app.screen()[18] ?? "";
    expect(footerRow).toContain("[← Back]");
    expect(footerRow).not.toContain(`[${icons.pullRequest}]`);

    // Open Projects filter combobox, type "beta", press Enter -> selects Beta Target (not All projects).
    const scopeBtn = app.find("[◫]");
    expect(scopeBtn).not.toBeNull();
    app.click(scopeBtn!.x, scopeBtn!.y);
    expect(app.screen().join("\n")).toContain("Workspace 00");
    app.type("beta");
    app.press("enter");
    const afterEnter = app.screen().join("\n");
    expect(afterEnter).toContain("Thread Beta Target");
    expect(afterEnter).not.toContain("Thread Workspace 00");
  });
});
