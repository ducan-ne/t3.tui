import { describe, expect, test } from "bun:test";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  DEFAULT_CLIENT_SETTINGS,
  T3State,
  type ClientSettings,
} from "../../src/t3-bridge/index.ts";
import {
  createSidebarProjectionAtom,
  deriveSidebarModel,
  type SidebarRawProject,
  type SidebarRawThread,
} from "../../src/state/sidebarProjection.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const NOW = "2026-01-01T12:00:00.000Z";
const BASE = "2026-01-01T00:00:00.000Z";
// A wake far enough out that the thread stays snoozed until woken by hand.
const SNOOZED_UNTIL_WOKEN = "9999-12-31T23:59:59.000Z";

function rawThread(id: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env",
    id,
    projectId: "p1",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: BASE,
    updatedAt: BASE,
    archivedAt: null,
    settledOverride: "active",
    settledAt: null,
    unsettledAt: BASE,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: null,
    ...overrides,
  } as unknown as SidebarRawThread;
}

function workingRuntime(updatedAt = BASE): NonNullable<SidebarRawThread["runtime"]> {
  return {
    status: "running",
    activeRunId: "run-1",
    activityStartedAt: updatedAt,
    providerInstanceId: "codex",
    providerName: "Codex",
    lastError: null,
    updatedAt,
  } as unknown as NonNullable<SidebarRawThread["runtime"]>;
}

function rawProject(id: string, title: string, overrides: Record<string, unknown> = {}): SidebarRawProject {
  return {
    id,
    environmentId: "env",
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  } as unknown as SidebarRawProject;
}

function clientSettings(overrides: Partial<ClientSettings> = {}): ClientSettings {
  return { ...DEFAULT_CLIENT_SETTINGS, ...overrides };
}

function stateWithRaw(
  threads: readonly SidebarRawThread[],
  projects: readonly SidebarRawProject[] = [rawProject("p1", "Repo One")],
  overrides: Partial<TuiAppState> = {},
): TuiAppState {
  return {
    ...createHarness().state,
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    sidebarWidth: 44,
    rawProjects: projects,
    rawThreadShells: threads,
    clientSettings: clientSettings(),
    ...overrides,
  };
}

function projection(state: TuiAppState, options: Parameters<typeof deriveSidebarModel>[1] = {}) {
  return deriveSidebarModel(state, {
    now: NOW,
    inboxReturnTracker: T3State.ThreadInboxState.createInboxReturnTracker(),
    ...options,
  });
}

function sidebarSlice(app: ReturnType<typeof createUiTestApp>, columns = 44): string {
  return app.screen().map((row) => row.slice(0, columns)).join("\n");
}

function clickSidebarText(app: ReturnType<typeof createUiTestApp>, value: string): void {
  const rows = app.screen();
  for (let y = 0; y < rows.length; y += 1) {
    const line = rows[y] ?? "";
    const x = line.slice(0, 44).indexOf(value);
    if (x >= 0) {
      app.click(x, y);
      return;
    }
  }
  throw new Error(`sidebar text not found: ${value}\n${screenText(app)}`);
}

describe("sidebar inbox projection parity", () => {
  test("uses exact upstream partition precedence and working shelf setting", () => {
    const snoozedWinner = rawThread("snoozed-winner", {
      pinnedAt: BASE,
      runtime: workingRuntime(),
      settledOverride: "settled",
      settledAt: BASE,
      snoozedUntil: "2026-01-01T14:00:00.000Z",
      snoozedAt: BASE,
    });
    const settledWinner = rawThread("settled-winner", {
      pinnedAt: BASE,
      runtime: workingRuntime(),
      settledOverride: "settled",
      settledAt: BASE,
    });
    const workingWinner = rawThread("working-winner", {
      runtime: workingRuntime(),
    });
    const state = stateWithRaw([snoozedWinner, settledWinner, workingWinner]);
    const model = projection(state, {
      workingShelfExpanded: true,
      snoozedShelfExpanded: true,
      settledShelfExpanded: true,
    });

    expect(model.mode).toBe("inbox");
    expect(model.inbox.snoozedThreads.map((thread) => String(thread.id))).toEqual(["snoozed-winner"]);
    expect(model.inbox.settledThreads.map((thread) => String(thread.id))).toEqual(["settled-winner"]);
    expect(model.inbox.workingThreads.map((thread) => String(thread.id))).toEqual(["working-winner"]);
    expect(model.inbox.pinnedThreads).toEqual([]);

    const disabled = stateWithRaw([workingWinner], undefined, {
      clientSettings: clientSettings({ sidebarWorkingShelfEnabled: false }),
    });
    const disabledModel = projection(disabled);
    expect(disabledModel.inbox.workingThreads).toEqual([]);
    expect(disabledModel.inbox.activeThreads.map((thread) => String(thread.id))).toEqual(["working-winner"]);
  });

  test("hides subagent and delegated children whose parents are listed", () => {
    const parent = rawThread("parent");
    const subagent = rawThread("subagent-child", {
      lineage: {
        rootThreadId: "parent",
        parentThreadId: "parent",
        relationshipToParent: "subagent",
      },
    });
    const delegated = rawThread("delegated-child", {
      delegatedFrom: { environmentId: "env", threadId: "parent", title: "parent" },
    });
    const model = projection(stateWithRaw([parent, subagent, delegated]));
    expect(model.inbox.visibleThreads.map((thread) => String(thread.id))).toEqual(["parent"]);
  });

  test("an empty Settled shelf has no chevron and does not fold", () => {
    const harness = createHarness(stateWithRaw([rawThread("only", { title: "Only thread" })]));
    const app = createUiTestApp(harness, { columns: 120, rows: 34 });
    const header = () => app.screen().find((row) => row.includes("Settled"))!;
    expect(header()).not.toContain("▸");
    const before = header();
    clickSidebarText(app, "Settled");
    expect(header()).toBe(before);
  });

  test("keeps the routed thread visible under a collapsed working shelf", () => {
    const working = rawThread("working-route", { runtime: workingRuntime() });
    const model = projection(stateWithRaw([working], undefined, { activeThreadId: "working-route" }), {
      workingShelfExpanded: false,
    });
    expect(model.inbox.sections.working.expanded).toBe(false);
    expect(model.inbox.sections.working.rows.map((row) => row.id)).toEqual(["working-route"]);
  });

  test("pages settled rows by the upstream initial count and page count", () => {
    const settled = Array.from({ length: 40 }, (_, index) =>
      rawThread(`settled-${String(index).padStart(2, "0")}`, {
        settledOverride: "settled",
        settledAt: `2026-01-01T00-${String(index).padStart(2, "0")}-00.000Z`,
      }),
    );
    const initial = projection(stateWithRaw(settled), { settledShelfExpanded: true });
    expect(initial.inbox.sections.settled.rows).toHaveLength(10);
    expect(initial.inbox.hiddenSettledCount).toBe(30);
    expect(initial.inbox.showMoreLabel).toBe("Show 25 more");

    const expanded = projection(stateWithRaw(settled), {
      settledShelfExpanded: true,
      settledLimit: 35,
    });
    expect(expanded.inbox.sections.settled.rows).toHaveLength(35);
    expect(expanded.inbox.hiddenSettledCount).toBe(5);
    expect(expanded.inbox.showMoreLabel).toBe("Show 5 more");
  });



  test("uses the upstream inbox return tracker for working-exit grace", () => {
    const tracker = T3State.ThreadInboxState.createInboxReturnTracker();
    const running = rawThread("returning", { runtime: workingRuntime() });
    const first = projection(stateWithRaw([running]), {
      inboxReturnTracker: tracker,
      workingShelfExpanded: true,
    });
    expect(first.inbox.workingThreads.map((thread) => String(thread.id))).toEqual(["returning"]);

    const stopped = rawThread("returning", { runtime: null });
    const second = projection(stateWithRaw([stopped]), {
      inboxReturnTracker: tracker,
      workingShelfExpanded: true,
    });
    expect(second.inbox.workingThreads.map((thread) => String(thread.id))).toEqual(["returning"]);
    expect(second.inbox.activeThreads).toEqual([]);
  });

  test("moves a finished thread out of Working when the grace period ends, without another update", async () => {
    const harness = createHarness(stateWithRaw([rawThread("returning", { runtime: workingRuntime() })]));
    const app = createUiTestApp(harness, { columns: 120, rows: 34 });
    expect(sidebarSlice(app)).toContain("Working");

    harness.state = stateWithRaw([rawThread("returning", { runtime: null })]);
    app.frame.redraw();
    expect(sidebarSlice(app)).toContain("Working");

    await Bun.sleep(2_200);
    expect(sidebarSlice(app)).toContain("returning");
    expect(sidebarSlice(app)).not.toContain("Working");
  });

  test("creates an effect reactivity projection atom", () => {
    const state = stateWithRaw([rawThread("atom-active")]);
    const stateAtom = Atom.make(state);
    const registry = AtomRegistry.make();
    const atom = createSidebarProjectionAtom(stateAtom, { now: NOW });
    expect(registry.get(atom).mode).toBe("inbox");
    expect(registry.get(atom).inbox.activeThreads.map((thread) => String(thread.id))).toEqual([
      "atom-active",
    ]);
  });

  test("groups logical repository projects in boring mode", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/demo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/demo.git",
      },
      displayName: "acme/demo",
    };
    const primary = rawProject("p1", "demo primary", { repositoryIdentity });
    const copy = rawProject("p2", "demo copy", { repositoryIdentity });
    const active = rawThread("folder-active", { projectId: "p2", activeOrderKey: "aa" });
    const model = projection(
      stateWithRaw([active], [primary, copy], {
        clientSettings: clientSettings({ boringSidebarEnabled: true }),
      }),
    );
    expect(model.mode).toBe("projects");
    expect(model.projectGroups).toHaveLength(1);
    expect(model.projectGroups[0]?.members.map((project) => String(project.id))).toEqual(["p1", "p2"]);
    expect(model.projectGroups[0]?.threads.map((thread) => String(thread.id))).toEqual(["folder-active"]);
  });
});

describe("sidebar inbox UI parity", () => {
  test("default settings with raw thread shells render inbox sections instead of a project tree", () => {
    const active = rawThread("inbox-active", { title: "Inbox active", branch: "main" });
    const pinned = rawThread("inbox-pinned", { title: "Inbox pinned", pinnedAt: BASE });
    const snoozed = rawThread("inbox-snoozed", {
      title: "Inbox snoozed",
      snoozedUntil: SNOOZED_UNTIL_WOKEN,
      snoozedAt: BASE,
    });
    const harness = createHarness(stateWithRaw([active, pinned, snoozed], undefined, {
      activeThreadId: "inbox-active",
    }));
    harness.actions.setActiveView = () => {};
    const app = createUiTestApp(harness, { columns: 120, rows: 34 });
    const sidebar = sidebarSlice(app);

    expect(sidebar).not.toContain("Pinned (");
    expect(sidebar).not.toContain("Active (");
    expect(sidebar).toContain("Snoozed  1");
    expect(sidebar).toContain("Inbox active");
    expect(sidebar).toContain("Repo One");
    expect(sidebar).not.toContain("[Repo One]");
    expect(sidebar).not.toContain("▾ Repo One");
    expect(sidebar).toContain("▾ Snoozed  1");
    expect(sidebar).toContain("Inbox snoozed");
    expect(sidebar).toContain("∞");

    clickSidebarText(app, "Snoozed  1");
    expect(sidebarSlice(app)).toContain("▸ Snoozed  1");
    expect(sidebarSlice(app)).not.toContain("Inbox snoozed");
    clickSidebarText(app, "Snoozed  1");
    expect(sidebarSlice(app)).toContain("▾ Snoozed  1");
    expect(sidebarSlice(app)).toContain("Inbox snoozed");
    expect(sidebarSlice(app)).toContain("∞");
  });

  test("collapsed working shelf still shows the active thread row", () => {
    const working = rawThread("working-visible", {
      title: "Working visible",
      runtime: workingRuntime(),
    });
    const harness = createHarness(stateWithRaw([working], undefined, { activeThreadId: "working-visible" }));
    harness.actions.setActiveView = () => {};
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    expect(sidebarSlice(app)).toContain("▾ Working  1");

    clickSidebarText(app, "Working  1");
    const collapsed = sidebarSlice(app);
    expect(collapsed).toContain("▸ Working  1");
    expect(collapsed).toContain("Working visible");
  });

  test("settled shelf shows ten rows and Show more pages by twenty-five", () => {
    const settled = Array.from({ length: 40 }, (_, index) =>
      rawThread(`settled-${String(index).padStart(2, "0")}`, {
        title: `Settled row ${String(index).padStart(2, "0")}`,
        settledOverride: "settled",
        settledAt: `2026-01-01T01:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const harness = createHarness(stateWithRaw(settled));
    harness.actions.setActiveView = () => {};
    const app = createUiTestApp(harness, { columns: 120, rows: 70 });

    clickSidebarText(app, "Settled  40");
    expect(sidebarSlice(app)).toContain("Show 25 more");
    clickSidebarText(app, "Show 25 more");
    expect(sidebarSlice(app)).toContain("Show 5 more");
  });

  test("pressing g switches from inbox rows to boring logical project grouping", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/demo",
      locator: {
        source: "git-remote",
        remoteName: "origin",
        remoteUrl: "https://github.com/acme/demo.git",
      },
      displayName: "acme/demo",
    };
    const projects = [
      rawProject("p1", "demo primary", { repositoryIdentity }),
      rawProject("p2", "demo copy", { repositoryIdentity }),
    ];
    const active = rawThread("grouped-active", {
      title: "Grouped active",
      projectId: "p2",
      activeOrderKey: "aa",
    });
    const harness = createHarness(stateWithRaw([active], projects, { activeThreadId: "grouped-active" }));
    harness.actions.setActiveView = () => {};
    harness.actions.updateClientSettings = (patch) => {
      harness.calls.push(["updateClientSettings", patch]);
      harness.state = {
        ...harness.state,
        clientSettings: clientSettings({ ...harness.state.clientSettings, ...patch }),
      };
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 34 });
    expect(sidebarSlice(app)).toContain("Grouped active");
    expect(sidebarSlice(app)).not.toContain("Active (");

    clickSidebarText(app, "Grouped active");
    app.press("g");
    expect(harness.calls).toContainEqual(["updateClientSettings", { boringSidebarEnabled: true }]);
    expect(sidebarSlice(app)).toContain("acme/demo");
    expect(sidebarSlice(app)).toContain("Grouped active");
  });

  test("thread action menu includes and triggers snooze, unread, and rename actions", () => {
    const thread = rawThread("menu-target", {
      title: "Menu target",
      latestRun: { runId: "run-1", state: "completed", requestedAt: BASE, startedAt: BASE, completedAt: BASE, assistantMessageId: null },
    });
    const harness = createHarness(stateWithRaw([thread], undefined, { activeThreadId: "menu-target" }));
    harness.actions.setActiveView = () => {};
    harness.actions.pinThread = (threadId, pinned) => {
      harness.calls.push(["pinThread", threadId, pinned]);
    };
    harness.actions.settleThread = (threadId, settled) => {
      harness.calls.push(["settleThread", threadId, settled]);
    };
    harness.actions.regenerateThreadTitle = (threadId) => {
      harness.calls.push(["regenerateThreadTitle", threadId]);
    };
    harness.actions.archiveThread = (threadId, archived) => {
      harness.calls.push(["archiveThread", threadId, archived]);
    };
    harness.actions.deleteThread = (threadId) => {
      harness.calls.push(["deleteThread", threadId]);
    };
    harness.actions.snoozeThread = (threadId, snoozedUntil) => {
      harness.calls.push(["snoozeThread", threadId, snoozedUntil]);
    };
    harness.actions.unsnoozeThread = (threadId) => {
      harness.calls.push(["unsnoozeThread", threadId]);
    };
    harness.actions.markThreadUnread = (threadId) => {
      harness.calls.push(["markThreadUnread", threadId]);
    };
    harness.actions.renameThread = (threadId, title) => {
      harness.calls.push(["renameThread", threadId, title]);
    };
    harness.actions.openSnoozeMenu = (threadId) => {
      harness.calls.push(["openSnoozeMenu", threadId]);
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 34 });
    const clickMenu = (label: string) => {
      const hit = app.find(label);
      expect(hit).not.toBeNull();
      app.click(hit!.x, hit!.y);
    };
    const openMenu = () => {
      clickSidebarText(app, "Menu target");
      app.press("m");
    };

    openMenu();
    const menu = screenText(app);
    // Web order and labels: no hotkey prefixes, no "Snooze thread"/"Delete thread" wording.
    const order = [
      "★  Pin",
      "Snooze…",
      "✓  Settle",
      "Mark unread",
      "Rename…",
      "Regenerate title",
      "▣  Archive",
      "Delete",
    ].map((label) => {
      expect(menu).toContain(label);
      return menu.indexOf(label);
    });
    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(menu).not.toContain("Snooze thread");
    expect(menu).not.toContain("Delete thread");
    expect(menu).not.toContain("Unarchive");

    clickMenu("Snooze…");
    expect(harness.calls).toContainEqual(["openSnoozeMenu", "menu-target"]);

    openMenu();
    clickMenu("Mark unread");
    expect(harness.calls).toContainEqual(["markThreadUnread", "menu-target"]);

    openMenu();
    clickMenu("Rename…");
    expect(harness.calls.some((call) => call[0] === "renameThread")).toBe(false);
    app.press("!");
    app.press("enter");
    expect(harness.calls).toContainEqual(["renameThread", "menu-target", "Menu target!"]);
  });

  test("thread action menu unsnoozes a snoozed thread", () => {
    const thread = rawThread("snoozed-menu-target", {
      title: "Snoozed menu target",
      snoozedUntil: SNOOZED_UNTIL_WOKEN,
      snoozedAt: BASE,
    });
    const harness = createHarness(stateWithRaw([thread], undefined, { activeThreadId: "snoozed-menu-target" }));
    harness.actions.setActiveView = () => {};
    harness.actions.unsnoozeThread = (threadId) => {
      harness.calls.push(["unsnoozeThread", threadId]);
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 34 });

    clickSidebarText(app, "Snoozed  1");
    clickSidebarText(app, "Snoozed menu target");
    app.press("m");
    expect(screenText(app)).toContain("◷  Wake");
    expect(screenText(app)).not.toContain("Unsnooze");
    const wake = app.find("◷  Wake");
    expect(wake).not.toBeNull();
    app.click(wake!.x, wake!.y);
    expect(harness.calls).toContainEqual(["unsnoozeThread", "snoozed-menu-target"]);
  });
});

describe("sidebar folder preview (web Sidebar.tsx projectFolders)", () => {
  function folderApp(count: number, activeThreadId: string | null = null) {
    const threads = Array.from({ length: count }, (_, index) =>
      rawThread(`f${index}`, {
        title: `Folder thread ${index}`,
        activeOrderKey: String(index).padStart(3, "0"),
      }),
    );
    const harness = createHarness(stateWithRaw(threads, undefined, {
      activeThreadId,
      clientSettings: clientSettings({ boringSidebarEnabled: true, boringSidebarMultilineRows: false }),
    }));
    harness.actions.setActiveView = () => {};
    return createUiTestApp(harness, { columns: 120, rows: 40 });
  }

  test("a pinned project's folder header carries the pin, an unpinned one none (SidebarProjectFolderHeader)", () => {
    const header = (pinnedAt: string | null) => {
      const harness = createHarness(stateWithRaw([], [{ ...rawProject("p1", "Repo One"), pinnedAt }], {
        clientSettings: clientSettings({ boringSidebarEnabled: true }),
      }));
      const app = createUiTestApp(harness, { columns: 120, rows: 30 });
      return app.screen().find((row) => row.includes("Repo One"))!.slice(0, 44);
    };
    expect(header(BASE)).toContain("Repo One ★");
    expect(header(null)).not.toContain("★");
  });

  test("lists six threads then Show N more / Show less", () => {
    const app = folderApp(9);
    let text = sidebarSlice(app);
    expect(text).toContain("Show 3 more");
    expect(text.match(/Folder thread \d/g)).toHaveLength(6);

    clickSidebarText(app, "Show 3 more");
    text = sidebarSlice(app);
    expect(text.match(/Folder thread \d/g)).toHaveLength(9);
    expect(text).toContain("Show less");

    clickSidebarText(app, "Show less");
    text = sidebarSlice(app);
    expect(text.match(/Folder thread \d/g)).toHaveLength(6);
    expect(text).toContain("Show 3 more");
  });

  test("keeps the active thread listed when it falls past the preview", () => {
    const app = folderApp(9);
    const titles: string[] = sidebarSlice(app).match(/Folder thread \d/g) ?? [];
    const hidden = Array.from({ length: 9 }, (_, index) => `Folder thread ${index}`).find((title) => !titles.includes(title));
    expect(hidden).toBeDefined();
    const id = `f${hidden!.slice(-1)}`;
    const withActive = folderApp(9, id);
    const text = sidebarSlice(withActive);
    expect(text).toContain(hidden!);
    expect(text.match(/Folder thread \d/g)).toHaveLength(7);
  });
});
