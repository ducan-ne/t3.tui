import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";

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
    expect(screen()).toContain("[☰]");
    expect(screen()).toContain("◆ t3.tui");
    expect(screen()).toContain("[Env: Local ▾]");
    expect(screen()).toContain("[Term]");
    expect(screen()).toContain("[Panel ▸]");
    expect(screen()).toContain("[⚙]");
    expect(screen()).toContain("Header thread");

    for (const [label, call] of [
      ["[☰]", "toggleSidebar"],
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

  test("keeps diff, copy, and the panel toggle ahead of long thread metadata", () => {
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
    expect(screen).toContain("[copy]");
    expect(screen).toContain("[+12 -3]");
    expect(screen).toContain("[Panel ▸]");
    expect(captured.current?.panel).not.toBeNull();
    expect((captured.current?.panel?.x ?? 0) + (captured.current?.panel?.columns ?? 0)).toBe(64);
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
});
