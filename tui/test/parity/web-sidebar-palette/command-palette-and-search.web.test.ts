import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
} from "../../../src/t3-bridge/index.ts";
import {
  buildCommandPaletteActions,
} from "../../../src/ui/modals.ts";
import { renderWorkspaceView } from "../../../src/ui/workspaceViews.ts";
import {
  createThreadSearchController,
  renderThreadSearchIfOpen,
  type ThreadSearchRow,
} from "../../../src/ui/threadSearch.ts";
import { createNewThreadDialogController } from "../../../src/ui/newThreadDialog.ts";
import { createDraftThreadStore } from "../../../src/state/draftThreads.ts";
import { createT3Styles } from "../../../src/ui/theme.ts";
import type { TuiAppState } from "../../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "../../ui/testUtils.ts";

/**
 * @ported-from t3/apps/web/src/components/CommandPalette.logic.test.ts
 * @ported-from t3/apps/web/src/components/CommandPalette.browser.test.tsx
 * @ported-from t3/apps/web/src/components/CommandPaletteContent.browser.test.tsx
 * @ported-from t3/apps/web/src/shortcuts/commandPaletteCommands.browser.test.tsx
 * @ported-from t3/apps/web/src/components/Sidebar.search.browser.test.tsx
 * @ported-from t3/apps/web/src/hooks/useHandleNewThread.test.ts
 */

const env = EnvironmentId.make("env-a");

function installPaletteActions(harness: UiHarness): void {
  harness.actions.toggleTerminalDrawer = () => {
    harness.calls.push(["toggleTerminalDrawer"]);
    harness.state = { ...harness.state, terminalDrawerVisible: harness.state.terminalDrawerVisible !== true };
  };
  harness.actions.setActiveView = (view) => {
    harness.calls.push(["setActiveView", view]);
    harness.state = { ...harness.state, activeView: view };
  };
  harness.actions.openNewThreadDialog = () => {
    harness.calls.push(["openNewThreadDialog"]);
  };
  harness.actions.openThreadSearch = () => {
    harness.calls.push(["openThreadSearch"]);
    harness.actions.setModal({ kind: "thread-search" });
  };
}

function paletteHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const value = createHarness({
    activeView: "threads",
    terminalDrawerVisible: false,
    composerControls: { runtimeMode: "sandbox", interactionMode: "default" },
    ...initial,
  });
  installPaletteActions(value);
  return value;
}

function openPalette(harness = paletteHarness()) {
  harness.state = { ...harness.state, modal: { kind: "command-palette" } };
  const app = createUiTestApp(harness, {
    columns: 110,
    rows: 30,
    renderOptions: {
      renderWorkspaceView: (frame, rect, appState, actions) =>
        renderWorkspaceView(frame, rect, appState, actions, createT3Styles(frame)),
    },
  });
  return { harness, app };
}

describe("web command palette action construction", () => {
  test("builds dynamic core commands with current labels, details, keywords, and close behavior", () => {
    const harness = paletteHarness({
      sidebarVisible: true,
      diffDrawerVisible: false,
      activeProjectId: "p1",
      projects: [{
        id: "p1",
        title: "T3 Code",
        environmentId: "env-a",
        workspaceRoot: "/work/t3",
        threadIds: ["t1"],
      }],
      threads: [{
        id: "t1",
        projectId: "p1",
        environmentId: "env-a",
        title: "Fix palette ranking",
        status: "working",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
        branch: "fix/palette",
      }],
      activeThreadId: "t1",
      canStopRun: true,
    });
    harness.actions.stopActiveRun = () => harness.calls.push(["stopActiveRun"]);
    harness.actions.openSnoozeMenu = (threadId) => harness.calls.push(["openSnoozeMenu", threadId]);
    const actions = buildCommandPaletteActions(harness.state, harness.actions);
    const byValue = new Map(actions.map((action) => [action.value, action] as const));
    expect(byValue.get("command:toggle-sidebar")?.label).toBe("Hide sidebar");
    expect(byValue.get("command:toggle-diff")?.label).toBe("Show diff drawer");
    expect(byValue.get("command:new-thread")?.detail).toContain("T3 Code");
    expect(byValue.get("command:stop-active-run")?.keywords).toEqual(["interrupt cancel stop running turn"]);
    expect(byValue.get("command:snooze-active-thread")?.detail).toBe("Fix palette ranking");
    expect(byValue.get("project:p1")?.label).toBe("Switch to project: T3 Code");
    expect(byValue.get("thread:t1")?.label).toBe("Switch to thread: Fix palette ranking");
    expect(byValue.get("command:settings")?.closeModal).toBe(false);
  });

  test("thread execution selects both the owning project and thread", () => {
    const harness = paletteHarness({
      projects: [
        { id: "p1", title: "One", environmentId: "env-a", threadIds: [] },
        { id: "p2", title: "Two", environmentId: "env-a", threadIds: ["t2"] },
      ],
      threads: [{
        id: "t2",
        projectId: "p2",
        environmentId: "env-a",
        title: "Thread in project two",
        status: "settled",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      }],
    });
    const action = buildCommandPaletteActions(harness.state, harness.actions).find((candidate) => candidate.value === "thread:t2");
    action?.run();
    expect(harness.calls).toContainEqual(["selectProject", "p2"]);
    expect(harness.calls).toContainEqual(["selectThread", "t2"]);
    expect(harness.state.activeProjectId).toBe("p2");
    expect(harness.state.activeThreadId).toBe("t2");
  });

  test("mode commands write the requested interaction mode rather than toggling blindly", () => {
    const harness = paletteHarness();
    harness.actions.setInteractionMode = (mode) => {
      harness.calls.push(["setInteractionMode", mode]);
      harness.state = {
        ...harness.state,
        composerControls: { runtimeMode: "sandbox", interactionMode: mode },
      };
    };
    const actions = buildCommandPaletteActions(harness.state, harness.actions);
    actions.find((action) => action.value === "command:mode:plan")?.run();
    actions.find((action) => action.value === "command:mode:default")?.run();
    expect(harness.calls).toContainEqual(["setInteractionMode", "plan"]);
    expect(harness.calls).toContainEqual(["setInteractionMode", "default"]);
  });
});

describe("web command palette filtering, ranking, and keyboard navigation", () => {
  test("typing filters by label/detail/keywords and Enter executes the first ranked action", () => {
    const { harness, app } = openPalette();
    app.type("terminal shell");
    expect(screenText(app)).toContain("Toggle terminal drawer");
    app.press("enter");
    expect(harness.calls).toContainEqual(["toggleTerminalDrawer"]);
    expect(harness.state.terminalDrawerVisible).toBe(true);
    expect(harness.state.modal).toEqual({ kind: "none" });
  });

  test("ArrowDown/ArrowUp move without leaving the filter and execute the highlighted row", () => {
    const { harness, app } = openPalette();
    expect(app.focused()).toBe("t3-command-palette-input/field");
    app.press("down");
    app.press("down");
    app.press("up");
    expect(app.focused()).toBe("t3-command-palette-input/field");
    app.press("enter");
    expect(harness.calls).toContainEqual(["setModal", { kind: "connect" }]);
    expect(harness.state.modal).toEqual({ kind: "connect" });
  });

  test("query edits reset the highlight to the first new match", () => {
    const { harness, app } = openPalette();
    app.type("switch view");
    expect(screenText(app)).toContain("Switch view: Usage");
    app.press("down");
    app.type(" usage");
    app.press("enter");
    expect(harness.calls).toContainEqual(["setActiveView", "usage"]);
    expect(harness.state.activeView).toBe("usage");
  });

  test("Ctrl+N/Ctrl+P, Home, and End navigate the ranked action list", () => {
    const { harness, app } = openPalette();
    app.press("end");
    app.press("home");
    app.press("ctrl+n");
    app.press("ctrl+p");
    app.press("ctrl+n");
    app.press("ctrl+n");
    app.press("enter");
    expect(harness.calls).toContainEqual(["toggleSidebar"]);
  });

  test("mouse click executes the clicked row rather than the keyboard-highlighted row", () => {
    const { harness, app } = openPalette();
    app.press("down");
    const point = app.find("Open connect");
    expect(point).not.toBeNull();
    app.click(point!.x + 2, point!.y);
    expect(harness.calls).toContainEqual(["setModal", { kind: "connect" }]);
    expect(harness.state.modal).toEqual({ kind: "connect" });
  });

  test("Escape and Ctrl+K close while preserving composer focus semantics", () => {
    const escaped = openPalette();
    escaped.app.press("escape");
    expect(escaped.harness.state.modal).toEqual({ kind: "none" });

    const chorded = openPalette();
    chorded.app.press("ctrl+k");
    expect(chorded.harness.state.modal).toEqual({ kind: "none" });
  });
});

function searchRow(input: {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly projectTitle: string;
}): ThreadSearchRow {
  const timestamp = "2026-12-05T12:00:00.000Z";
  return {
    environmentId: env,
    id: ThreadId.make(input.id),
    projectId: ProjectId.make(input.projectId),
    projectTitle: input.projectTitle,
    title: input.title,
    branch: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    latestUserMessageAt: timestamp,
    latestUserAuthoredMessageAt: timestamp,
    opens: [],
    pullRequests: [],
  } as unknown as ThreadSearchRow;
}

function searchResult(): OrchestrationV2SearchThreadsResult {
  return {
    matches: [
      {
        threadId: ThreadId.make("title-hit"),
        projectId: ProjectId.make("p1"),
        source: "assistant",
        snippet: "The title hit also has a needle body match",
        messageCreatedAt: "2026-12-05T12:01:00.000Z",
      },
      {
        threadId: ThreadId.make("body-hit"),
        projectId: ProjectId.make("p1"),
        source: "user",
        snippet: "A message-body needle match rendered as a snippet",
        messageCreatedAt: "2026-12-05T12:02:00.000Z",
      },
    ],
  } as unknown as OrchestrationV2SearchThreadsResult;
}

describe("web thread search filtering and server message matches", () => {
  test("title matches precede message matches, duplicates collapse, snippets render, and Enter opens", () => {
    const registry = AtomRegistry.make();
    const threads = [
      searchRow({ id: "title-hit", projectId: "p1", projectTitle: "T3", title: "Needle title match" }),
      searchRow({ id: "body-hit", projectId: "p1", projectTitle: "T3", title: "Unrelated work" }),
    ];
    const opened: string[] = [];
    const inputs: OrchestrationV2SearchThreadsInput[] = [];
    const controller = createThreadSearchController<never>({
      registry,
      environmentIds: [env],
      initialThreads: threads,
      debounceMs: 0,
      now: () => new Date("2026-12-05T12:03:00.000Z").getTime(),
      getSearchAtom: (_environmentId, input) => {
        inputs.push(input);
        return Atom.make(AsyncResult.success(searchResult()));
      },
      onOpenThread: (target) => opened.push(String(target.threadId)),
    });
    controller.open();
    controller.setQuery("needle");

    const view = controller.results();
    expect(view.entries.map((entry) => String(entry.thread.id))).toEqual(["title-hit", "body-hit"]);
    expect(view.entries[0]?.kind).toBe("title");
    expect(view.entries[1]?.kind).toBe("message");
    expect(inputs.at(-1)?.query).toBe("needle");

    const app = createTestApp({
      columns: 86,
      rows: 20,
      mouse: true,
      view: (frame) =>
        renderThreadSearchIfOpen(
          frame,
          { x: 0, y: 0, columns: 86, rows: 20 },
          controller,
          registry,
          createT3Styles(frame),
        ),
    });
    const screen = screenText(app);
    expect(screen).toContain("Needle title match");
    expect(screen).toContain("Unrelated work");
    expect(screen).toContain("message-body needle match rendered as a snippet");
    app.press("enter");
    expect(opened).toEqual(["title-hit"]);
    controller.dispose();
    registry.dispose();
  });

  test("project scope is forwarded to the server search input", () => {
    const registry = AtomRegistry.make();
    const inputs: OrchestrationV2SearchThreadsInput[] = [];
    const scopeAtom = Atom.make({ projectIds: [ProjectId.make("p1")] });
    const controller = createThreadSearchController<never>({
      registry,
      environmentIds: [env],
      initialThreads: [searchRow({ id: "title-hit", projectId: "p1", projectTitle: "T3", title: "Needle" })],
      scopeAtom,
      debounceMs: 0,
      getSearchAtom: (_environmentId, input) => {
        inputs.push(input);
        return Atom.make(AsyncResult.success({ matches: [] } as unknown as OrchestrationV2SearchThreadsResult));
      },
    });
    controller.open();
    controller.setQuery("needle");
    controller.results();
    expect(inputs.at(-1)).toMatchObject({ query: "needle", projectIds: [ProjectId.make("p1")] });
    controller.dispose();
    registry.dispose();
  });

  test("short one-letter queries rank local titles but do not ask the server for message matches", () => {
    const registry = AtomRegistry.make();
    let serverReads = 0;
    const controller = createThreadSearchController<never>({
      registry,
      environmentIds: [env],
      initialThreads: [searchRow({ id: "x-title", projectId: "p1", projectTitle: "T3", title: "x ray" })],
      debounceMs: 0,
      getSearchAtom: () => {
        serverReads += 1;
        return Atom.make(AsyncResult.success({ matches: [] } as unknown as OrchestrationV2SearchThreadsResult));
      },
    });
    controller.open();
    controller.setQuery("x");
    const view = controller.results();
    expect(view.entries.map((entry) => String(entry.thread.id))).toEqual(["x-title"]);
    expect(serverReads).toBe(0);
    controller.dispose();
    registry.dispose();
  });

  test("long queries are normalized and navigation/select follow the visible capped result list", () => {
    const registry = AtomRegistry.make();
    const threads = Array.from({ length: 3 }, (_, index) =>
      searchRow({ id: `hit-${index}`, projectId: "p1", projectTitle: "T3", title: `needle ${index}` }),
    );
    const opened: string[] = [];
    const inputs: OrchestrationV2SearchThreadsInput[] = [];
    const controller = createThreadSearchController<never>({
      registry,
      environmentIds: [env],
      initialThreads: threads,
      debounceMs: 0,
      limit: 2,
      getSearchAtom: (_environmentId, input) => {
        inputs.push(input);
        return Atom.make(AsyncResult.success({ matches: [] } as unknown as OrchestrationV2SearchThreadsResult));
      },
      onOpenThread: (target) => opened.push(String(target.threadId)),
    });
    controller.open();
    controller.setQuery(`  ${"needle ".repeat(80)}  `);
    const view = controller.results();
    expect(view.entries).toHaveLength(2);
    expect(inputs.at(-1)?.query.length).toBeLessThanOrEqual(200);
    expect(controller.move(1)).toBe(true);
    expect(controller.selectHighlighted()).toBe(true);
    expect(opened).toEqual(["hit-1"]);
    controller.dispose();
    registry.dispose();
  });
});

describe("web new-thread dialog draft configuration", () => {
  function fixture() {
    const registry = AtomRegistry.make();
    let draft = 0;
    let thread = 0;
    const store = createDraftThreadStore(registry, {
      now: () => new Date("2026-12-05T12:00:00.000Z"),
      makeDraftId: () => `draft-${++draft}`,
      makeThreadId: () => ThreadId.make(`thread-${++thread}`),
      defaultRuntimeMode: "approval-required",
    });
    const projects = [
      { projectId: ProjectId.make("p1"), environmentId: env, title: "One" },
      { projectId: ProjectId.make("p2"), environmentId: env, title: "Two" },
    ];
    const models = [
      { label: "GPT-5.4", modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" } },
      { label: "Sonnet", modelSelection: { instanceId: ProviderInstanceId.make("claude"), model: "claude-sonnet-4" } },
    ] as const;
    const confirmed: string[] = [];
    const controller = createNewThreadDialogController({
      registry,
      store,
      projects,
      models: [...models],
      initialProjectId: ProjectId.make("p1"),
      onConfirmDraft: (session) => confirmed.push(session.draftId),
    });
    return { registry, store, controller, confirmed };
  }

  test("opening creates a local draft with the upstream default runtime and interaction mode", () => {
    const { registry, controller } = fixture();
    const draft = controller.open();
    expect(draft).not.toBeNull();
    expect(registry.get(controller.stateAtom)).toMatchObject({
      open: true,
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: "local",
    });
    expect(draft).toMatchObject({ runtimeMode: "approval-required", interactionMode: "default", envMode: "local" });
    registry.dispose();
  });

  test("field navigation wraps and project/model adjustment reconfigures the same draft", () => {
    const { registry, controller } = fixture();
    const opened = controller.open();
    expect(opened).not.toBeNull();
    controller.moveField(-1);
    expect(registry.get(controller.stateAtom).highlightedField).toBe("interaction");
    controller.moveField(1);
    expect(registry.get(controller.stateAtom).highlightedField).toBe("project");
    controller.adjust(1);
    controller.moveField(3);
    expect(registry.get(controller.stateAtom).highlightedField).toBe("model");
    controller.adjust(1);
    const configured = controller.draft();
    expect(configured?.projectId).toBe(ProjectId.make("p2"));
    expect(configured?.modelSelection).toMatchObject({ instanceId: "claude", model: "claude-sonnet-4" });
    expect(configured?.draftId).toBe(opened?.draftId);
    registry.dispose();
  });

  test("runtime and interaction adjustment use the upstream mode orders", () => {
    const { registry, controller } = fixture();
    controller.open();
    while (registry.get(controller.stateAtom).highlightedField !== "runtime") controller.moveField(1);
    controller.adjust(1);
    expect(registry.get(controller.stateAtom).runtimeMode).toBe("auto-accept-edits");
    controller.adjust(1);
    expect(registry.get(controller.stateAtom).runtimeMode).toBe("auto");
    controller.adjust(1);
    expect(registry.get(controller.stateAtom).runtimeMode).toBe("full-access");
    controller.adjust(1);
    expect(registry.get(controller.stateAtom).runtimeMode).toBe("approval-required");
    controller.moveField(1);
    controller.adjust(1);
    expect(registry.get(controller.stateAtom).interactionMode).toBe("plan");
    controller.adjust(1);
    expect(registry.get(controller.stateAtom).interactionMode).toBe("default");
    registry.dispose();
  });

  test("worktree mode derives a sanitized branch path and local mode clears it", () => {
    const { controller } = fixture();
    controller.open();
    controller.moveField(1);
    controller.adjust(1);
    controller.setBranch("feature/search UI!");
    const worktree = controller.draft();
    expect(worktree).toMatchObject({
      envMode: "worktree",
      branch: "feature/search UI!",
      worktreePath: ".worktrees/feature-search-UI",
      startFromOrigin: true,
    });
    controller.adjust(1);
    expect(controller.draft()).toMatchObject({ envMode: "local", worktreePath: null, startFromOrigin: false });
  });

  test("confirm returns the configured draft, closes the dialog, and notifies exactly once", () => {
    const { registry, controller, confirmed } = fixture();
    const opened = controller.open();
    const confirmedDraft = controller.confirm();
    expect(confirmedDraft?.draftId).toBe(opened?.draftId);
    expect(confirmed).toEqual([opened?.draftId ?? ""]);
    expect(registry.get(controller.stateAtom).open).toBe(false);
    expect(registry.get(controller.stateAtom).error).toBeNull();
    registry.dispose();
  });
});
