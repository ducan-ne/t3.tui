import { describe, expect, test } from "bun:test";
import { AtomRegistry } from "effect/reactivity";
import { createTestApp, type Key } from "tui";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import { renderAddProjectDialog } from "../../src/ui/addProjectDialog.ts";
import {
  createNewThreadDialogController,
  renderNewThreadDialog,
  sortNewThreadProjects,
} from "../../src/ui/newThreadDialog.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import {
  buildThreadDetailsPanelRows,
  deriveThreadDetailsModel,
  measureInlineThreadDetailsRect,
  resolveThreadDetailsCardDensity,
} from "../../src/ui/threadDetails/index.ts";
import {
  findThreadEntryMatches,
  renderThreadFindBar,
  ThreadFind,
  type ThreadFindController,
} from "../../src/ui/threadFind.ts";
import type { TuiAppActions, TuiAppState } from "../../src/ui/types.ts";

function makeKey(overrides: Partial<Key>): Key {
  return {
    name: "char",
    text: "",
    base: "",
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
    ...overrides,
  };
}

function screenText(app: ReturnType<typeof createTestApp>): string {
  return app.screen().join("\n");
}

function baseState(overrides: Partial<TuiAppState> = {}): TuiAppState {
  return {
    connection: { phase: "connected", environmentName: "Local" },
    projects: [
      {
        id: "p1",
        environmentId: "env-1",
        title: "alpha",
        workspaceRoot: "/work/alpha",
        threadIds: ["t1"],
      },
    ],
    threads: [
      {
        id: "t1",
        projectId: "p1",
        environmentId: "env-1",
        title: "Active thread",
        branch: "main",
        status: "idle",
        updatedAt: new Date().toISOString(),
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
      defaultProvider: "codex",
      defaultModel: "gpt-5",
      availableModels: [],
      themeName: "default",
      diffLayout: "unified",
      autoSyncEnabled: false,
    },
    environments: [
      { environmentId: "env-1", label: "Local", phase: "connected" },
      { environmentId: "env-2", label: "Remote Mac", phase: "connected" },
    ],
    sidebarVisible: false,
    diffDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    ...overrides,
  };
}

function stubActions(overrides: Partial<TuiAppActions> = {}): TuiAppActions {
  return {
    selectProject: () => {},
    selectThread: () => {},
    submitComposer: () => {},
    updateComposerDraft: () => {},
    toggleSidebar: () => {},
    toggleDiffDrawer: () => {},
    setModal: () => {},
    respondApproval: () => {},
    respondUserInput: () => {},
    ...overrides,
  } as unknown as TuiAppActions;
}

describe("Wave 10 Track 2 — Thread Details, Thread Find, New Thread & Add Project Parity", () => {
  test("1. Usage quota bars filter to active provider, group under it, and card never reaches composer", () => {
    const state = baseState({
      clientSettings: {
        threadDetailsItems: { usage: true },
      } as unknown as TuiAppState["clientSettings"],
      composerControls: {
        provider: "codex",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      usageSummary: {
        rateLimits: [
          { provider: "codex", window: { id: "5h", label: "Session", usedPercent: 10 } },
          { provider: "codex", window: { id: "7d", label: "Weekly", usedPercent: 25 } },
          { provider: "codex", window: { id: "sonnet", label: "Extra 1", usedPercent: 30 } },
          { provider: "codex", window: { id: "extra2", label: "Extra 2", usedPercent: 40 } },
          { provider: "claude", window: { id: "5h", label: "Claude 5h", usedPercent: 50 } },
          { provider: "claude", window: { id: "7d", label: "Claude 7d", usedPercent: 60 } },
          { provider: "gemini", window: { id: "daily", label: "Gemini", usedPercent: 70 } },
        ],
      },
    });

    const model = deriveThreadDetailsModel(state);
    expect(model.blocks.usage).not.toBeNull();
    expect(model.blocks.usage!.windows).toHaveLength(4);
    expect(model.blocks.usage!.windows.every((w) => w.provider === "codex")).toBe(true);
    expect(model.blocks.usage!.provider).toBe("codex");

    const rows = buildThreadDetailsPanelRows(state);
    expect(rows.find((r) => r.id === "usage:group")?.label).toBe("codex");
    expect(rows.some((r) => r.label.includes("Claude"))).toBe(false);

    // Card height leaves clearance for bottom composer
    const container = { x: 0, y: 1, columns: 120, rows: 30 };
    const rect = measureInlineThreadDetailsRect(container, state, stubActions(), 0);
    expect(rect).not.toBeNull();
    expect(rect!.rows).toBeLessThanOrEqual(container.rows - 7);

    // Content-fit density switching
    expect(resolveThreadDetailsCardDensity(20, { full: 18, compact: 10 })).toBe("full");
    expect(resolveThreadDetailsCardDensity(14, { full: 18, compact: 12 })).toBe("compact");
    expect(resolveThreadDetailsCardDensity(10, { full: 18, compact: 12 })).toBe("essential");
  });

  test("2. Draft controls (Run on, Workspace, Branch) are interactive and use Web labels; locked on active threads", () => {
    const opened: unknown[] = [];
    const actions = stubActions({
      branchToolbar: { open: (picker: string) => (opened.push(picker), true) } as never,
    });

    const draftState = baseState({
      activeThreadId: null,
      activeDraft: {
        draftId: "d1",
        projectId: "p1",
        environmentId: "env-1",
        projectTitle: "alpha",
        envMode: "local",
        branch: "main",
        worktreePath: null,
      },
      activeVcsStatus: {
        isRepo: true,
        refName: "main",
        branches: ["main", "feat/wave10"],
      },
    });

    const draftRows = buildThreadDetailsPanelRows(draftState);
    const runOn = draftRows.find((r) => r.id === "environment:run-on")!;
    const workspace = draftRows.find((r) => r.id === "environment:mode")!;
    const branch = draftRows.find((r) => r.id === "branch:name")!;

    expect(runOn.label).toBe("Run on · This device");
    expect(runOn.kind).toBe("action");
    expect(workspace.label).toBe("Current checkout");
    expect(workspace.kind).toBe("action");
    expect(branch.label).toBe("main");
    expect(branch.kind).toBe("action");

    runOn.action?.({ state: draftState, actions });
    workspace.action?.({ state: draftState, actions });
    branch.action?.({ state: draftState, actions });

    // The rows open web's pickers (Run on, Workspace, Branch) instead of cycling values.
    expect(opened).toEqual(["host", "workspace", "branch"]);

    // Locked server thread
    const lockedState = baseState({
      activeDraft: null,
      threads: [
        {
          id: "t1",
          projectId: "p1",
          environmentId: "env-1",
          title: "Active",
          branch: "main",
          worktreePath: "/tmp/.worktrees/wt-1",
          status: "idle",
          updatedAt: new Date().toISOString(),
          unreadCount: 0,
        },
      ],
    });
    const lockedRows = buildThreadDetailsPanelRows(lockedState);
    const lockedRunOn = lockedRows.find((r) => r.id === "environment:run-on")!;
    const lockedWorkspace = lockedRows.find((r) => r.id === "environment:mode")!;
    const lockedBranch = lockedRows.find((r) => r.id === "branch:name")!;
    expect(lockedRunOn.kind).toBe("text");
    expect(lockedWorkspace.kind).toBe("text");
    expect(lockedWorkspace.label).toBe("wt-1");
    expect(lockedWorkspace.detail).toBeUndefined();
    // Web's panel branch select stays live on a started thread: it checks the ref out and updates the thread.
    expect(lockedBranch.kind).toBe("action");
  });

  test("3. Action rows dispatch real actions, Automations/Servers ignore wrong sources, Repositories shows +N more", () => {
    const calls: string[] = [];
    const actions = stubActions({
      openEditor: (path) => calls.push(`editor:${path}`),
      runProjectScript: (id) => calls.push(`script:${id}`),
      toggleDiffDrawer: () => calls.push("diff"),
    });

    const state = baseState({
      rawProjects: [
        {
          id: "p1",
          environmentId: "env-1",
          title: "alpha",
          workspaceRoot: "/work/alpha",
          scripts: [{ id: "test", name: "Test", command: "bun test", icon: "play" }],
          trackedFolders: [
            { name: "repo-a", path: "/a" },
            { name: "repo-b", path: "/b" },
            { name: "repo-c", path: "/c" },
            { name: "repo-d", path: "/d" },
          ],
        } as unknown as NonNullable<TuiAppState["rawProjects"]>[number],
      ],
      activeQueueWorkflow: {
        queuedRuns: [{ run: { id: "r1" }, text: "queued prompt" }],
      } as unknown as TuiAppState["activeQueueWorkflow"],
      terminalSessions: [
        { id: "term-1", title: "zsh", isServer: true, kind: "server" },
      ],
      activeVcsStatus: { isRepo: true, refName: "main" },
      // Git actions are off until the user turns them on.
      clientSettings: { threadDetailsItems: { gitActions: true } } as unknown as TuiAppState["clientSettings"],
    });

    const model = deriveThreadDetailsModel(state);
    expect(model.blocks.automations).toBeNull();
    expect(model.blocks.servers).toBeNull();

    const rows = buildThreadDetailsPanelRows(state);
    rows.find((r) => r.id === "openIn:editor")!.action!({ state, actions });
    rows.find((r) => r.id === "scripts:test")!.action!({ state, actions });
    rows.find((r) => r.id === "git:actions")!.action!({ state, actions });

    expect(calls).toEqual(["editor:/work/alpha", "script:test", "diff"]);
    expect(rows.some((r) => r.id === "repositories:more" && r.label === "+1 more")).toBe(true);
  });

  test("4. Thread Find widens [↑]/[↓] hit areas, disables when total === 0, and supports entry search + status", () => {
    const entryMatches = findThreadEntryMatches(
      [{ id: "e1", text: "Hello\nwrapped world" }],
      "hello wrapped",
    );
    expect(entryMatches).toHaveLength(1);
    expect(entryMatches[0]!.entryId).toBe("e1");

    let controller: ThreadFindController | null = null;
    const app = createTestApp({
      columns: 60,
      rows: 4,
      mouse: true,
      view: (frame) => {
        ThreadFind.Root(frame, { id: "t3-thread-find-controller", label: "Thread find" }, (find) => {
          controller = find;
          if (!find.state.open) find.api.open(frame);
          find.api.setQuery("missing");
          find.api.setMatches([]);
          renderThreadFindBar(frame, { x: 0, y: 0, columns: 60, rows: 1 }, find, createT3Styles(frame));
        });
      },
    });

    const text = screenText(app);
    expect(text).toContain("[↑] [↓] [Esc]");
    expect(text).toContain("0/0");

    const prevBtn = app.find("[↑]");
    expect(prevBtn).not.toBeNull();
    app.click(prevBtn!.x, prevBtn!.y);
    app.click(prevBtn!.x + 2, prevBtn!.y);
    expect(controller!.state.navigationId).toBe(0);

    controller!.api.setSearching?.(true);
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("Searching…");

    controller!.api.setError?.("boom");
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("Search failed");
  });

  test("5. NewThreadDialog sorts pinned first + shows env badge on duplicate titles; AddProjectDialog shows env summary + Ctrl+E", () => {
    const sorted = sortNewThreadProjects([
      { projectId: "p2", environmentId: "env-2", title: "zeta" },
      { projectId: "p1", environmentId: "env-1", title: "alpha", pinned: true },
      { projectId: "p3", environmentId: "env-1", title: "beta" },
    ]);
    expect(sorted.map((p) => p.projectId)).toEqual(["p1", "p3", "p2"]);

    const registry = AtomRegistry.make();
    const store = createDraftThreadStore(registry);
    const projects = [
      { projectId: "p1", environmentId: "env-1", environmentLabel: "Mac", title: "shared", workspaceRoot: "/a" },
      { projectId: "p2", environmentId: "env-2", environmentLabel: "VPS", title: "shared", workspaceRoot: "/b" },
    ];
    const controller = createNewThreadDialogController({ registry, store, projects, models: [] });
    controller.open();
    const newThreadApp = createTestApp({
      columns: 70,
      rows: 16,
      view: (frame) => {
        renderNewThreadDialog(frame, frame.rect, controller, registry, projects, [], createT3Styles(frame));
      },
    });
    const ntText = screenText(newThreadApp);
    expect(ntText).toContain("Search projects...");
    expect(ntText).toContain("[Mac]");
    expect(ntText).toContain("[VPS]");
    expect(ntText).toContain("Add project");

    controller.setQuery("zzzz-no-match");
    newThreadApp.frame.redraw();
    newThreadApp.settle();
    expect(screenText(newThreadApp)).toContain("No matching projects.");

    // AddProjectDialog: "Creates <path> on <environment>" and Ctrl+E environment cycling
    const addState = baseState({
      modal: { kind: "add-project" },
      environments: [
        {
          environmentId: "env-1",
          label: "Local",
          phase: "connected",
          serverConfig: { newProjectsRoot: "/tmp/new-projects", settings: {}, providers: [] } as unknown as NonNullable<TuiAppState["serverConfig"]>,
        },
        {
          environmentId: "env-2",
          label: "Remote Mac",
          phase: "connected",
          serverConfig: { newProjectsRoot: "/srv/projects", settings: {}, providers: [] } as unknown as NonNullable<TuiAppState["serverConfig"]>,
        },
      ],
    });
    const addApp = createTestApp({
      columns: 80,
      rows: 20,
      mouse: true,
      view: (frame) => {
        renderAddProjectDialog(frame, addState, stubActions(), createT3Styles(frame));
      },
    });
    const newTab = addApp.find("[New project]");
    expect(newTab).not.toBeNull();
    addApp.click(newTab!.x, newTab!.y);
    expect(screenText(addApp)).toContain("Creates /tmp/new-projects on Local");

    // Ctrl+E cycles to Remote Mac
    addApp.press("ctrl+e");
    expect(screenText(addApp)).toContain("Creates /srv/projects on Remote Mac");
  });
});
