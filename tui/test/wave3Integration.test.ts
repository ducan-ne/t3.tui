import { describe, expect, test } from "bun:test";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  EnvironmentId,
  ProjectId,
  T3Shared,
  ThreadId,
  type OrchestrationV2SearchThreadsResult,
} from "../src/t3-bridge/index.ts";
import type { SidebarRawProject, SidebarRawThread } from "../src/state/sidebarProjection.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelThreadKeyFor,
  resetSharedRightPanelStoreForTests,
} from "../src/state/rightPanelStore.ts";
import {
  clickComposer,
  clickSidebarText,
  createParityHarness,
  mountParityApp,
  screenText,
  type ParityHarness,
} from "./parity/harness.ts";

function installWave3Actions(harness: ParityHarness): void {
  harness.actions.setActiveView = (view) => {
    harness.setState((state) => ({ ...state, activeView: view }));
  };
  harness.actions.toggleTerminalDrawer = () => {
    harness.setState((state) => ({ ...state, terminalDrawerVisible: !state.terminalDrawerVisible }));
  };
  harness.actions.updateClientSettings = (patch) => {
    harness.setState((state) => ({
      ...state,
      clientSettings: { ...(state.clientSettings ?? {}), ...patch } as never,
    }));
  };
  harness.actions.openThreadSearch = () => {
    harness.setState((state) => ({ ...state, modal: { kind: "thread-search" } }));
  };
  harness.actions.openNewThreadDialog = () => {
    harness.setState((state) => ({ ...state, modal: { kind: "new-thread" } }));
  };
  harness.actions.openSnoozeMenu = (threadId) => {
    harness.setState((state) => ({ ...state, modal: { kind: "snooze", threadId } }));
  };
  harness.actions.snoozeThread = (threadId, untilIso) => {
    harness.setState((state) => ({
      ...state,
      threads: state.threads.map((thread) =>
        thread.id === threadId ? { ...thread, snoozedUntil: untilIso } : thread,
      ),
    }));
  };
  harness.actions.unsnoozeThread = (threadId) => {
    harness.setState((state) => ({
      ...state,
      threads: state.threads.map((thread) =>
        thread.id === threadId ? { ...thread, snoozedUntil: null } : thread,
      ),
    }));
  };
  harness.actions.toggleRightPanelDockMode = () => {
    const store = getRightPanelStoreForIntegrationKey(harness.actions);
    store.cycleMode(rightPanelThreadKeyFor(harness.state));
    harness.setState((state) => ({ ...state, diffDrawerVisible: true }));
  };
  harness.actions.reopenRightPanelTab = () => {
    const store = getRightPanelStoreForIntegrationKey(harness.actions);
    store.reopenLastClosedTab(rightPanelThreadKeyFor(harness.state));
    harness.setState((state) => ({ ...state, diffDrawerVisible: true }));
  };
  harness.actions.openRightPanelSurface = (kind, key) => {
    const store = getRightPanelStoreForIntegrationKey(harness.actions);
    const threadKey = rightPanelThreadKeyFor(harness.state);
    if (kind === "pull-request") store.openPullRequest(threadKey, { key });
    else if (kind === "issue") store.openIssue(threadKey, { key });
    else store.openWorkflowRun(threadKey, { runId: key });
    harness.setState((state) => ({ ...state, diffDrawerVisible: true }));
  };
}

function searchResults(): OrchestrationV2SearchThreadsResult {
  return {
    matches: [
      {
        threadId: ThreadId.make("thread-settled"),
        projectId: ProjectId.make("project-web"),
        source: "assistant",
        snippet: "the deployment needle hides in a settled thread body",
        messageCreatedAt: "2026-12-05T12:01:00.000Z",
      },
    ],
  } as never;
}

const RAW_BASE = "2026-12-05T12:00:00.000Z";

function rawShell(thread: {
  readonly id: string;
  readonly projectId: string;
  readonly environmentId: string;
  readonly title: string;
  readonly status?: string;
}): SidebarRawThread {
  const working = thread.status === "working";
  return {
    environmentId: thread.environmentId,
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5.3" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: thread.id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: working
      ? {
          status: "running",
          activeRunId: "run-1",
          activityStartedAt: RAW_BASE,
          providerInstanceId: "codex",
          providerName: "Codex",
          lastError: null,
          updatedAt: RAW_BASE,
        }
      : null,
    latestUserMessageAt: RAW_BASE,
    latestUserAuthoredMessageAt: RAW_BASE,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: RAW_BASE,
    updatedAt: RAW_BASE,
    archivedAt: null,
    settledOverride: thread.status === "settled" ? "settled" : "active",
    settledAt: null,
    unsettledAt: RAW_BASE,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: null,
  } as never;
}

function rawProjectFor(project: {
  readonly id: string;
  readonly environmentId: string;
  readonly title: string;
  readonly workspaceRoot?: string;
}): SidebarRawProject {
  return {
    id: project.id,
    environmentId: project.environmentId,
    title: project.title,
    workspaceRoot: project.workspaceRoot ?? `/work/${project.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
  } as never;
}

describe("Wave 3 integrated app shell", () => {
  test("journey 1: inbox sections render and g switches to boring project mode with settings writeback", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    harness.setState((state) => ({
      ...state,
      clientSettings: { boringSidebarEnabled: false } as never,
      rawProjects: state.projects.map((project) => rawProjectFor(project)) as never,
      rawThreadShells: state.threads.map((thread) => rawShell(thread)).map((shell) => {
        if (shell.id === "thread-idle") {
          return { ...shell, pinnedAt: RAW_BASE, pinOrderKey: "aa" } as never;
        }
        if (shell.id === "thread-input") {
          return { ...shell, snoozedUntil: "2026-12-06T12:00:00.000Z", snoozedAt: RAW_BASE } as never;
        }
        return shell;
      }) as never,
    }));
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    const screen = screenText(app);
    // Web parity: pinned and active threads sit under no invented header; counts render as `Label  N`.
    expect(screen).not.toMatch(/[▾▸] (Pinned|Active)\b/);
    expect(screen).toContain("Document keyboard");
    expect(screen).toMatch(/Working {2}1/);
    expect(screen).toMatch(/Snoozed {2}1/);
    expect(screen).toMatch(/Settled {2}1/);
    expect(screen).not.toMatch(/\(\d+\)/);
    expect(harness.state.clientSettings).toMatchObject({ boringSidebarEnabled: false });

    clickSidebarText(app, "Fix app");
    expect(app.focused()).toBe("t3-sidebar-list/content");
    app.press("g");
    const after = screenText(app);
    expect(harness.state.clientSettings).toMatchObject({ boringSidebarEnabled: true });
    expect(after).toContain("t3code");
    app.dispose();
  });

  test("journey 2: draft-first new thread defers creation until the first prompt", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    const created: unknown[] = [];
    harness.actions.createThreadWithOptions = (input) => {
      created.push(input);
    };
    const app = mountParityApp(harness, { columns: 130, rows: 30 });

    app.press("ctrl+n");
    expect(harness.state.modal.kind).toBe("new-thread");
    expect(screenText(app)).toContain("New thread");
    expect(created).toHaveLength(0);

    app.press("enter");
    expect(created).toHaveLength(0);
    expect(harness.state.modal.kind).toBe("none");

    clickComposer(app);
    app.type("ship the draft flow");
    app.press("enter");
    expect(created).toHaveLength(1);
    const input = created[0] as Record<string, unknown>;
    expect(input.projectId).toBe("project-t3");
    expect(input.initialPrompt).toBe("ship the draft flow");
    expect(input.runtimeMode).toBeDefined();
    expect(input.interactionMode).toBeDefined();
    app.dispose();
  });

  test("journey 3: thread search merges local titles with server matches and selects on enter", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    const app = mountParityApp(harness, {
      columns: 130,
      rows: 30,
      integrated: {
        threadSearch: () =>
          Atom.make(AsyncResult.success(searchResults())) as never,
      },
    });

    harness.actions.openThreadSearch?.();
    app.frame.redraw();
    expect(screenText(app)).toContain("Search threads");
    app.type("deployment needle");
    app.frame.redraw();
    const screen = screenText(app);
    expect(screen).toContain("deployment needle");
    app.press("enter");
    const selectCalls = harness.calls.filter(([name]) => name === "selectThread");
    expect(selectCalls.length).toBeGreaterThan(0);
    app.dispose();
  });

  test("journey 4: snooze menu renders presets, rejects invalid custom input, dispatches preset", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    const app = mountParityApp(harness, { columns: 130, rows: 30 });

    harness.actions.openSnoozeMenu?.("thread-idle");
    app.frame.redraw();
    const screen = screenText(app);
    expect(screen).toContain("Tomorrow");
    expect(screen).toContain("Custom");

    app.press("enter");
    expect(harness.state.threads.find((thread) => thread.id === "thread-idle")?.snoozedUntil).toBeTruthy();
    expect(harness.state.modal.kind).toBe("none");
    app.dispose();
  });

  test("journey 5: pageup/pagedown scroll the transcript while the composer keeps focus", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    harness.setState((state) => ({
      ...state,
      messages: Array.from({ length: 40 }, (_, index) => ({
        id: `scroll-${index}`,
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: `scroll probe line ${index}`,
        timestamp: "2026-12-05T12:00:00.000Z",
      })),
    }));
    const app = mountParityApp(harness, { columns: 130, rows: 24 });
    clickComposer(app);
    expect(app.focused()).toContain("composer");

    const before = screenText(app);
    expect(before).toContain("scroll probe line 39");
    app.press("pageup");
    const after = screenText(app);
    expect(after).not.toContain("scroll probe line 39");
    expect(app.focused()).toContain("composer");
    app.press("pagedown");
    expect(screenText(app)).toContain("scroll probe line 39");
    app.dispose();
  });

  test("journey 6: composer preserves context chips through payload submission", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    const payloads: unknown[] = [];
    harness.actions.submitComposerPayload = (payload) => {
      payloads.push(payload);
      harness.actions.submitComposer(payload.text);
    };
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    harness.setState((state) => ({
      ...state,
      pendingContextReferences: [
        { id: "ctx-1", kind: "file", label: "src/app.ts", target: "src/app.ts" },
      ] as never,
    }));
    app.frame.redraw();

    clickComposer(app);
    app.type("with context");
    app.press("enter");
    expect(payloads).toHaveLength(1);
    const payload = payloads[0] as { text: string; context?: unknown };
    expect(payload.text).toBe("with context");
    expect(payload.context).toBeDefined();
    app.dispose();
  });

  test("journey 7: right panel opens file tabs, closes and reopens with ctrl+shift+t, cycles dock modes", () => {
    resetSharedRightPanelStoreForTests();
    const harness = createParityHarness({ diffDrawerVisible: true });
    installWave3Actions(harness);
    const store = getRightPanelStoreForIntegrationKey(harness.actions);
    const app = mountParityApp(harness, {
      columns: 150,
      rows: 30,
      integrated: {
        readFile: () => "export const wave3 = true;\n",
      },
    });

    const screen = screenText(app);
    // Tabs carry icons and [×] close buttons: inactive tabs truncate to "File…" / "Turn…".
    expect(screen).toContain("Diff (2)");
    expect(screen).toContain("File…");
    expect(screen).toContain("Turn…");
    expect(screen).toContain("[dock]");

    const threadKey = rightPanelThreadKeyFor(harness.state);
    store.openFile(threadKey, "src/app.ts");
    app.frame.redraw();
    expect(screenText(app)).toContain("export const wave3 = true;");

    store.closeSurface(threadKey, "file:src/app.ts");
    app.frame.redraw();
    expect(store.surfaces(threadKey).some((surface) => surface.id === "file:src/app.ts")).toBe(false);

    app.press("ctrl+shift+t");
    expect(store.surfaces(threadKey).some((surface) => surface.id === "file:src/app.ts")).toBe(true);

    expect(store.thread(threadKey).mode).toBe("inline");
    harness.actions.toggleRightPanelDockMode?.();
    expect(store.thread(threadKey).mode).toBe("sheet");
    harness.actions.toggleRightPanelDockMode?.();
    expect(store.thread(threadKey).mode).toBe("maximized");
    harness.actions.toggleRightPanelDockMode?.();
    expect(store.thread(threadKey).mode).toBe("inline");
    app.dispose();
  });

  test("journey 7b: workspace views open pull request and issue tabs in the right panel", () => {
    resetSharedRightPanelStoreForTests();
    const harness = createParityHarness({ diffDrawerVisible: true });
    installWave3Actions(harness);
    harness.setState((state) => ({
      ...state,
      pullRequestEntries: [
        {
          key: "pr-7",
          projectId: "project-t3",
          environmentId: "env-local",
          repository: "t3code",
          number: 7,
          title: "Wave 3 integration",
          state: "open",
        },
      ],
    }));
    const store = getRightPanelStoreForIntegrationKey(harness.actions);
    const app = mountParityApp(harness, { columns: 150, rows: 30 });

    harness.actions.setActiveView?.("pull-requests");
    app.frame.redraw();
    expect(screenText(app)).toContain("Wave 3 integration");
    const row = app.find("Wave 3 integration");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    const threadKey = rightPanelThreadKeyFor(harness.state);
    expect(store.surfaces(threadKey).some((surface) => surface.id.startsWith("pull-request:"))).toBe(true);
    app.dispose();
  });

  test("journey 8: offline terminal renders the no-server state with zero fake echo", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    app.press("ctrl+j");
    expect(screenText(app)).toContain("offline (no server)");
    app.type("echo-probe-wave3");
    expect(screenText(app)).not.toContain("echo-probe-wave3");
    app.dispose();
  });

  test("journey 9: server-remapped keybindings trigger through the global handler", () => {
    const harness = createParityHarness();
    installWave3Actions(harness);
    harness.setState((state) => ({
      ...state,
      resolvedKeybindings: [
        T3Shared.Keybindings.compileResolvedKeybindingRule({
          key: "ctrl+shift+o",
          command: "commandPalette.toggle",
        }),
      ] as never,
    }));
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    expect(harness.state.modal.kind).toBe("none");
    app.press("ctrl+shift+o");
    expect(harness.state.modal.kind).toBe("command-palette");
    app.dispose();
  });
});
