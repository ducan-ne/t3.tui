/**
 * What the user sees and does with thread groups and the multi-selection in the sidebar: group headings with their fold
 * glyph, count and menu (web's `SidebarThreadGroup`), the group items of the thread menu (`buildGroupMenuItems`), `v`,
 * Shift+arrows and Ctrl/Shift+click selection with the bulk menu (`handleMultiSelectContextMenu`), and the group
 * dialog (`ThreadGroupDialog`). The actions are recorded, so each test asserts the exact call.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_CLIENT_SETTINGS } from "../../src/t3-bridge/index.ts";
import type { SidebarRawProject, SidebarRawThread } from "../../src/state/sidebarProjection.ts";
import type { ThreadGroupDialogSession } from "../../src/state/threadGroupActions.ts";
import type { ThreadMenuContext, TuiAppState } from "../../src/ui/types.ts";
import { createIntegratedRenderOptions } from "../../src/app.ts";
import { createFileCollapsedGroups } from "../../src/platform/collapsedGroups.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const AUTH = { id: "ga", name: "Auth" };
const BILLING = { id: "gb", name: "Billing" };

function rawThread(id: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env", id, projectId: "p1", title: id, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null, activeProviderThreadId: null,
    latestRun: null, runtime: null, latestUserMessageAt: null, latestUserAuthoredMessageAt: null, hasPendingApprovals: false,
    hasPendingUserInput: false, hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [],
    goal: null, itemCount: 0, visibleItemCount: 0, createdAt: BASE, updatedAt: BASE, archivedAt: null, settledOverride: "active",
    settledAt: null, unsettledAt: BASE, snoozedUntil: null, snoozedAt: null, pinnedAt: null, pinOrderKey: null, activeOrderKey: null,
    pullRequests: [], deletedAt: null, source: null, ...overrides,
  } as unknown as SidebarRawThread;
}

const rawProject = {
  id: "p1", environmentId: "env", title: "Repo", workspaceRoot: "/work/Repo", repositoryIdentity: null, defaultModelSelection: null,
  scripts: [], pinnedAt: null, archivedAt: null, createdAt: BASE, updatedAt: BASE,
} as unknown as SidebarRawProject;

const context = (overrides: Partial<ThreadMenuContext> = {}): ThreadMenuContext => ({
  canOperate: true, canTriage: true,
  supports: { settlement: true, autoSettleOptOut: true, snooze: true, pinning: true, titleRegeneration: true },
  isSettled: false, isSnoozed: false, canSnoozeNow: true, isRegeneratingTitle: false, isRunning: false,
  hasCompletedRun: true, autoSettleEnabled: true, canTurnIntoProject: false, ...overrides,
});

/** Alpha and Beta in Auth, Gamma alone; the newest thread first, so Auth heads the list. */
const THREADS = () => [
  rawThread("alpha", { title: "Alpha", group: AUTH, updatedAt: "2026-01-03T00:00:00.000Z" }),
  rawThread("beta", { title: "Beta", group: AUTH, updatedAt: "2026-01-02T00:00:00.000Z" }),
  rawThread("gamma", { title: "Gamma", updatedAt: "2026-01-01T12:00:00.000Z" }),
];

const RECORDED = [
  "setThreadGroups", "openThreadGroupDialog", "submitThreadGroupDialog", "dissolveThreadGroup", "pinThreadGroup", "settleThreadGroup",
  "wakeThreads", "settleThreads", "snoozeThreads", "unpinThreads", "regenerateThreadTitles", "markThreadsUnread",
  "startThreadInGroup", "openSnoozeThreadsMenu", "pinThread", "settleThread", "archiveThread", "deleteThread", "markThreadUnread",
] as const;

function mounted(threads: readonly SidebarRawThread[] = THREADS(), overrides: Partial<TuiAppState> = {}, menu: Partial<ThreadMenuContext> = {}) {
  const state: TuiAppState = {
    ...createHarness().state,
    projects: [], threads: [], activeProjectId: null, activeThreadId: null, sidebarWidth: 44,
    rawProjects: [rawProject], rawThreadShells: threads, clientSettings: { ...DEFAULT_CLIENT_SETTINGS },
    environments: [{ environmentId: "env", label: "Laptop", phase: "connected", orchestrationOperateAllowed: true }],
    ...overrides,
  };
  const harness = createHarness(state);
  harness.actions.setActiveView = () => {};
  const record = harness.actions as unknown as Record<string, unknown>;
  for (const name of RECORDED) record[name] = (...args: unknown[]) => void harness.calls.push([name, ...args]);
  harness.actions.deleteThreads = (...args) => {
    harness.calls.push(["deleteThreads", ...args]);
    return Promise.resolve(new Set<string>());
  };
  harness.actions.threadMenuContext = () => context(menu);
  harness.actions.threadGroupsEnabled = () => true;
  harness.actions.canOperateThreads = () => true;
  const app = createUiTestApp(harness, { columns: 120, rows: 40, shortcuts: true });
  return { harness, app };
}

const sidebar = (app: ReturnType<typeof createUiTestApp>) => app.screen().map((row) => row.slice(0, 44));
const sidebarText = (app: ReturnType<typeof createUiTestApp>) => sidebar(app).join("\n");
const rowOf = (app: ReturnType<typeof createUiTestApp>, label: string) => sidebar(app).findIndex((row) => row.includes(label));

function click(app: ReturnType<typeof createUiTestApp>, label: string): void {
  const hit = app.find(label);
  expect(hit).not.toBeNull();
  app.click(hit!.x, hit!.y);
}

/** A mouse event with modifiers, as an SGR terminal sends it: 4 shift, 16 ctrl; 2 is the right button, 35 a move. */
const mouse = (app: ReturnType<typeof createUiTestApp>, x: number, y: number, code: number, released = false) =>
  app.input(`\x1b[<${code};${x + 1};${y + 1}${released ? "m" : "M"}`);

function clickWith(app: ReturnType<typeof createUiTestApp>, label: string, modifier: "ctrl" | "shift"): void {
  const hit = app.find(label)!;
  const code = modifier === "ctrl" ? 16 : 4;
  mouse(app, hit.x, hit.y, code);
  mouse(app, hit.x, hit.y, code, true);
}

function rightClick(app: ReturnType<typeof createUiTestApp>, label: string): void {
  const hit = app.find(label)!;
  mouse(app, hit.x, hit.y, 2);
  mouse(app, hit.x, hit.y, 2, true);
}

const callsOf = (harness: UiHarness, name: string) => harness.calls.filter((call) => call[0] === name).map((call) => call.slice(1));

describe("group headings (SidebarThreadGroup)", () => {
  test("a heading sits before its members, with a fold glyph, the name and the member count", () => {
    const { app } = mounted();
    const rows = sidebar(app);
    const heading = rows.findIndex((row) => row.includes("▾ Auth"));
    expect(heading).toBeGreaterThan(-1);
    expect(rows[heading]!.replace(/│\s*$/, "").trimEnd().endsWith("2")).toBe(true);
    expect(rowOf(app, "Alpha")).toBeGreaterThan(heading);
    expect(rowOf(app, "Beta")).toBeGreaterThan(rowOf(app, "Alpha"));
    expect(rowOf(app, "Gamma")).toBeGreaterThan(rowOf(app, "Beta"));
  });

  test("clicking the heading folds the group, and clicking again unfolds it", () => {
    const { app } = mounted();
    click(app, "▾ Auth");
    expect(sidebarText(app)).toContain("▸ Auth");
    expect(sidebarText(app)).not.toContain("Alpha");
    expect(sidebarText(app)).not.toContain("Beta");
    expect(sidebarText(app)).toContain("Gamma");
    click(app, "▸ Auth");
    expect(sidebarText(app)).toContain("▾ Auth");
    expect(sidebarText(app)).toContain("Alpha");
  });

  test("Enter and Space on a focused heading fold and unfold it", () => {
    const { app } = mounted();
    app.focus("t3-sidebar-list/content");
    app.press("home");
    app.press("enter");
    expect(sidebarText(app)).toContain("▸ Auth");
    app.press("space");
    expect(sidebarText(app)).toContain("▾ Auth");
  });

  test("a folded group still lists the open thread (the user sees where they are)", () => {
    const { app } = mounted(THREADS(), { activeThreadId: "beta" });
    click(app, "▾ Auth");
    expect(sidebarText(app)).toContain("▸ Auth");
    expect(sidebarText(app)).toContain("Beta");
    expect(sidebarText(app)).not.toContain("Alpha");
  });

  test("a snoozed group shows the wake time its members share on the heading", () => {
    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const { app } = mounted(
      [rawThread("alpha", { title: "Alpha", group: AUTH, snoozedUntil: until, snoozedAt: BASE }), rawThread("beta", { title: "Beta", group: AUTH, snoozedUntil: until, snoozedAt: BASE })],
      {},
    );
    const heading = sidebar(app).find((row) => row.includes("Auth"));
    expect(heading).toBeDefined();
    expect(heading).toMatch(/◷ .*2/);
  });
});

describe("the group menu (SidebarThreadGroup menu)", () => {
  test("right-click on the heading opens it, in web's order, with the actions' exact calls", () => {
    const { harness, app } = mounted();
    rightClick(app, "▾ Auth");
    const menu = app.screen().join("\n");
    const order = ["New thread in group", "Pin group", "Settle group", "Snooze group…", "Edit group", "Ungroup threads"].map((label) => menu.indexOf(label));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    click(app, "Settle group");
    expect(callsOf(harness, "settleThreadGroup")).toEqual([[["alpha", "beta"], false]]);
  });

  test("m on a focused heading opens it, and the [⋯] button opens it too", () => {
    const { harness, app } = mounted();
    app.focus("t3-sidebar-list/content");
    app.press("home");
    app.press("m");
    expect(screenText(app)).toContain("Pin group");
    app.press("escape");
    expect(screenText(app)).not.toContain("Pin group");
    const heading = app.find("▾ Auth")!;
    mouse(app, 30, heading.y, 35);
    expect(sidebar(app)[heading.y]).toContain("[⋯]");
    const trigger = sidebar(app)[heading.y]!.indexOf("[⋯]");
    app.click(trigger + 1, heading.y);
    expect(screenText(app)).toContain("Edit group");
    void harness;
  });

  test("Pin group, Edit group and Ungroup threads call their actions", () => {
    const { harness, app } = mounted();
    rightClick(app, "▾ Auth");
    click(app, "Pin group");
    expect(callsOf(harness, "pinThreadGroup")).toEqual([[["alpha", "beta"], true, "Auth"]]);
    rightClick(app, "▾ Auth");
    click(app, "Edit group");
    expect(callsOf(harness, "openThreadGroupDialog")).toEqual([[{ kind: "rename", group: AUTH }]]);
    rightClick(app, "▾ Auth");
    click(app, "Ungroup threads");
    expect(callsOf(harness, "dissolveThreadGroup")).toEqual([[AUTH]]);
  });

  test("Snooze group… opens the presets for the group's threads", () => {
    const { harness, app } = mounted();
    rightClick(app, "▾ Auth");
    click(app, "Snooze group…");
    expect(callsOf(harness, "openSnoozeThreadsMenu")).toEqual([[["alpha", "beta"]]]);
  });

  test("New thread in group starts a draft in the group's project", () => {
    const { harness, app } = mounted();
    rightClick(app, "▾ Auth");
    click(app, "New thread in group");
    expect(callsOf(harness, "startThreadInGroup")).toEqual([[{ environmentId: "env", projectId: "p1" }, AUTH]]);
  });

  test("with several projects the menu lists each destination, naming the machine when they differ", () => {
    const other = { ...rawProject, id: "p2", title: "Other", environmentId: "env2" } as unknown as SidebarRawProject;
    const { harness, app } = mounted(
      [rawThread("alpha", { title: "Alpha", group: AUTH }), rawThread("beta", { title: "Beta", group: AUTH, projectId: "p2", environmentId: "env2" })],
      {
        rawProjects: [rawProject, other],
        environments: [
          { environmentId: "env", label: "Laptop", phase: "connected", orchestrationOperateAllowed: true },
          { environmentId: "env2", label: "Server", phase: "connected", orchestrationOperateAllowed: true },
        ],
      },
    );
    rightClick(app, "▾ Auth");
    expect(screenText(app)).toContain("New: Repo (Laptop)");
    click(app, "New: Other (Server)");
    expect(callsOf(harness, "startThreadInGroup")).toEqual([[{ environmentId: "env2", projectId: "p2" }, AUTH]]);
  });

  test("New thread in group is disabled when no member's machine can start one", () => {
    const { harness, app } = mounted(THREADS(), { environments: [{ environmentId: "env", label: "Laptop", phase: "disconnected", orchestrationOperateAllowed: true }] });
    rightClick(app, "▾ Auth");
    click(app, "New thread in group");
    expect(callsOf(harness, "startThreadInGroup")).toEqual([]);
  });

  test("a connection that cannot operate disables Rename, Ungroup and Pin", () => {
    const { harness, app } = mounted();
    harness.actions.canOperateThreads = () => false;
    rightClick(app, "▾ Auth");
    click(app, "Edit group");
    click(app, "Ungroup threads");
    click(app, "Pin group");
    expect(callsOf(harness, "openThreadGroupDialog")).toEqual([]);
    expect(callsOf(harness, "dissolveThreadGroup")).toEqual([]);
    expect(callsOf(harness, "pinThreadGroup")).toEqual([]);
  });

  test("a pinned group offers Unpin group; Settled offers Reopen group and no pin; Snoozed offers Wake group", () => {
    const pinned = mounted([rawThread("alpha", { title: "Alpha", group: AUTH, pinnedAt: BASE, pinOrderKey: "a" }), rawThread("beta", { title: "Beta", group: AUTH, pinnedAt: BASE, pinOrderKey: "b" })]);
    rightClick(pinned.app, "▾ Auth");
    click(pinned.app, "Unpin group");
    expect(callsOf(pinned.harness, "pinThreadGroup")).toEqual([[["alpha", "beta"], false, "Auth"]]);

    const settled = mounted([rawThread("alpha", { title: "Alpha", group: AUTH, settledOverride: "settled", settledAt: BASE }), rawThread("beta", { title: "Beta", group: AUTH, settledOverride: "settled", settledAt: BASE })]);
    click(settled.app, "Settled");
    rightClick(settled.app, "Auth");
    expect(screenText(settled.app)).not.toContain("Pin group");
    click(settled.app, "Reopen group");
    expect(callsOf(settled.harness, "settleThreadGroup")).toEqual([[["alpha", "beta"], true]]);

    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const snoozed = mounted([rawThread("alpha", { title: "Alpha", group: AUTH, snoozedUntil: until, snoozedAt: BASE }), rawThread("beta", { title: "Beta", group: AUTH, snoozedUntil: until, snoozedAt: BASE })]);
    rightClick(snoozed.app, "Auth");
    expect(screenText(snoozed.app)).not.toContain("Snooze group");
    click(snoozed.app, "Wake group");
    expect(callsOf(snoozed.harness, "wakeThreads")).toEqual([[["alpha", "beta"]]]);
  });
});

/** The state of an open thread, whose summary the header reads. */
const openThread = (id: string, title: string): Partial<TuiAppState> => ({
  activeThreadId: id,
  threads: [{ id, projectId: rawProject.id, environmentId: "env", title, status: "idle", updatedAt: BASE, unreadCount: 0 }] as never,
});

/** Opens the thread header's menu from the top bar's thread crumb. */
function openHeaderMenu(app: ReturnType<typeof createUiTestApp>, title: string): void {
  const x = app.screen()[0]!.indexOf(title);
  expect(x).toBeGreaterThanOrEqual(0);
  app.click(x, 0);
  app.settle();
}

describe("the thread menu's group items (buildGroupMenuItems)", () => {
  test("with no group to join, Add to group… opens the dialog for the thread", () => {
    const { harness, app } = mounted([rawThread("gamma", { title: "Gamma" })]);
    click(app, "Gamma");
    app.press("m");
    click(app, "Add to group…");
    expect(callsOf(harness, "openThreadGroupDialog")).toEqual([[{ kind: "add", threadIds: ["gamma"] }]]);
  });

  test("a row's menu opens the dialog rather than listing the groups (buildSidebarThreadMenuItems)", () => {
    const { harness, app } = mounted(THREADS());
    click(app, "Gamma");
    app.press("m");
    expect(screenText(app)).not.toContain("Add to group: Auth");
    click(app, "Add to group…");
    expect(callsOf(harness, "openThreadGroupDialog")).toEqual([[{ kind: "add", threadIds: ["gamma"] }]]);
  });

  test("with groups, the header menu has an entry that joins each with the thread's current group as expectedGroup, then New group…", () => {
    const { harness, app } = mounted(THREADS(), openThread("gamma", "Gamma"));
    openHeaderMenu(app, "Gamma");
    expect(screenText(app)).toContain("Add to group: Auth");
    click(app, "Add to group: Auth");
    expect(callsOf(harness, "setThreadGroups")).toEqual([[[{ threadId: "gamma", group: AUTH, expectedGroup: null }]]]);
    openHeaderMenu(app, "Gamma");
    click(app, "New group…");
    expect(callsOf(harness, "openThreadGroupDialog")).toEqual([[{ kind: "add", threadIds: ["gamma"] }]]);
  });

  test("a grouped thread's row offers Move to group… and Remove from group, which sets the group to null", () => {
    const { harness, app } = mounted([...THREADS(), rawThread("delta", { title: "Delta", group: BILLING, updatedAt: "2026-01-01T06:00:00.000Z" })]);
    click(app, "Alpha");
    app.press("m");
    expect(screenText(app)).toContain("Move to group…");
    click(app, "Remove from group");
    expect(callsOf(harness, "setThreadGroups")).toEqual([[[{ threadId: "alpha", group: null, expectedGroup: AUTH }]]]);
  });

  test("a grouped thread's header menu moves it to another group", () => {
    const { harness, app } = mounted(
      [...THREADS(), rawThread("delta", { title: "Delta", group: BILLING, updatedAt: "2026-01-01T06:00:00.000Z" })],
      openThread("alpha", "Alpha"),
    );
    openHeaderMenu(app, "Alpha");
    click(app, "Move to group: Billing");
    expect(callsOf(harness, "setThreadGroups")).toEqual([[[{ threadId: "alpha", group: BILLING, expectedGroup: AUTH }]]]);
  });

  test("no group items while Thread groups is off for the thread's machine", () => {
    const { harness, app } = mounted(THREADS());
    harness.actions.threadGroupsEnabled = () => false;
    click(app, "Gamma");
    app.press("m");
    expect(screenText(app)).not.toContain("Add to group");
  });

  test("a read-only connection sees the group items disabled", () => {
    const { harness, app } = mounted(THREADS(), {}, { canOperate: false, canTriage: false });
    click(app, "Gamma");
    app.press("m");
    click(app, "Add to group…");
    expect(callsOf(harness, "openThreadGroupDialog")).toEqual([]);
  });
});

describe("selecting threads (threadSelectionStore, handleThreadClick)", () => {
  const marked = (app: ReturnType<typeof createUiTestApp>, label: string) => {
    const row = sidebar(app).find((line) => line.includes(label));
    return row !== undefined && row.startsWith("✓", 1);
  };
  const markRows = (app: ReturnType<typeof createUiTestApp>) => sidebar(app).filter((line) => line.slice(1, 2) === "✓").length;

  test("v toggles the focused thread into the selection, drawing a mark; v again takes it out", () => {
    const { app } = mounted();
    click(app, "Gamma");
    app.press("v");
    expect(markRows(app)).toBe(1);
    app.press("v");
    expect(markRows(app)).toBe(0);
    void marked;
  });

  test("Shift+Up extends the selection from the anchor, and Esc clears it", () => {
    const { app } = mounted();
    click(app, "Gamma");
    app.press("v");
    app.press("shift+up");
    app.press("shift+up");
    expect(markRows(app)).toBe(3);
    app.press("escape");
    expect(markRows(app)).toBe(0);
  });

  test("Ctrl+click toggles a thread into the selection instead of opening it; Shift+click extends", () => {
    const { harness, app } = mounted();
    clickWith(app, "Gamma", "ctrl");
    expect(callsOf(harness, "selectThread")).toEqual([]);
    expect(markRows(app)).toBe(1);
    clickWith(app, "Alpha", "shift");
    expect(markRows(app)).toBe(3);
  });

  test("a plain click opens the thread and ends the selection", () => {
    const { harness, app } = mounted();
    clickWith(app, "Gamma", "ctrl");
    click(app, "Alpha");
    expect(callsOf(harness, "selectThread")).toEqual([["alpha"]]);
    expect(markRows(app)).toBe(0);
  });

  test("the open thread joins a new selection (a Ctrl+click on another row selects both)", () => {
    const { app } = mounted(THREADS(), { activeThreadId: "alpha" });
    clickWith(app, "Gamma", "ctrl");
    expect(markRows(app)).toBe(2);
  });
});

describe("the bulk menu (handleMultiSelectContextMenu)", () => {
  function selected() {
    const made = mounted();
    clickWith(made.app, "Alpha", "ctrl");
    clickWith(made.app, "Gamma", "ctrl");
    return made;
  }

  test("m, ., or a right-click on a selected row opens it; a row outside the selection keeps its own menu", () => {
    const { app } = selected();
    rightClick(app, "Alpha");
    expect(screenText(app)).toContain("Delete (2)");
    app.press("escape");
    rightClick(app, "Beta");
    expect(screenText(app)).toContain("★  Pin");
    expect(screenText(app)).not.toContain("Delete (2)");
  });

  test("lists the group items, Settle (N), Snooze (N), Regenerate titles (N), Mark unread (N) and Delete (N)", () => {
    const { app } = selected();
    rightClick(app, "Gamma");
    const screen = screenText(app);
    for (const label of ["Move to group: Auth", "Settle (2)", "Snooze (2)…", "Regenerate titles (2)", "Mark unread (2)", "Delete (2)"]) {
      expect(screen).toContain(label);
    }
    expect(screen).not.toContain("Unpin (");
  });

  test("Settle (N) settles the selected threads together and clears the selection", () => {
    const { harness, app } = selected();
    rightClick(app, "Gamma");
    click(app, "Settle (2)");
    expect(callsOf(harness, "settleThreads")).toEqual([[["alpha", "gamma"]]]);
    expect(app.screen().join("\n")).not.toContain("✓ Gamma");
  });

  test("Delete (N) asks the action to delete the selection; Mark unread, Regenerate and Snooze call theirs", () => {
    const { harness, app } = selected();
    rightClick(app, "Gamma");
    click(app, "Mark unread (2)");
    expect(callsOf(harness, "markThreadsUnread")).toEqual([[["alpha", "gamma"]]]);
    clickWith(app, "Alpha", "ctrl");
    clickWith(app, "Gamma", "ctrl");
    rightClick(app, "Gamma");
    click(app, "Regenerate titles (2)");
    expect(callsOf(harness, "regenerateThreadTitles")).toEqual([[["alpha", "gamma"]]]);
    clickWith(app, "Alpha", "ctrl");
    clickWith(app, "Gamma", "ctrl");
    rightClick(app, "Gamma");
    click(app, "Snooze (2)…");
    expect(callsOf(harness, "openSnoozeThreadsMenu")).toHaveLength(1);
    expect(callsOf(harness, "openSnoozeThreadsMenu")[0]![0]).toEqual(["alpha", "gamma"]);
    // The selection stays until a time is picked (web clears it as `snoozeThreads` starts), so cancelling keeps it.
    expect(sidebar(app).filter((line) => line.slice(1, 2) === "✓")).toHaveLength(2);
    (callsOf(harness, "openSnoozeThreadsMenu")[0]![1] as () => void)();
    expect(sidebar(app).filter((line) => line.slice(1, 2) === "✓")).toHaveLength(0);
    clickWith(app, "Alpha", "ctrl");
    clickWith(app, "Gamma", "ctrl");
    rightClick(app, "Gamma");
    click(app, "Delete (2)");
    expect(callsOf(harness, "deleteThreads")).toEqual([[["alpha", "gamma"]]]);
  });

  test("after a delete, the threads deleted leave the selection and the others stay selected", async () => {
    const { harness, app } = selected();
    harness.actions.deleteThreads = (...args) => {
      harness.calls.push(["deleteThreads", ...args]);
      return Promise.resolve(new Set(["env:alpha"]));
    };
    rightClick(app, "Gamma");
    click(app, "Delete (2)");
    await Promise.resolve();
    await Promise.resolve();
    app.settle();
    const marked = sidebar(app).filter((line) => line.slice(1, 2) === "✓");
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("R");
  });

  test("Move to group joins every selected thread, with each one's own expectedGroup, and clears the selection", () => {
    const { harness, app } = selected();
    rightClick(app, "Gamma");
    click(app, "Move to group: Auth");
    // Alpha already holds Auth, so the call lists both threads: web's `setThreadGroups(selectedThreads.map(...))`.
    expect(callsOf(harness, "setThreadGroups")).toEqual([
      [[{ threadId: "alpha", group: AUTH, expectedGroup: AUTH }, { threadId: "gamma", group: AUTH, expectedGroup: null }]],
    ]);
  });

  test("Unpin (N) appears for pinned selections", () => {
    const { harness, app } = mounted([rawThread("alpha", { title: "Alpha", pinnedAt: BASE, pinOrderKey: "a" }), rawThread("beta", { title: "Beta", pinnedAt: BASE, pinOrderKey: "b" })]);
    clickWith(app, "Alpha", "ctrl");
    clickWith(app, "Beta", "ctrl");
    rightClick(app, "Beta");
    click(app, "Unpin (2)");
    expect(callsOf(harness, "unpinThreads")).toEqual([[["alpha", "beta"]]]);
  });

  test("a selection the connection cannot change has Delete and Settle disabled", () => {
    const { harness, app } = selected();
    harness.actions.canOperateThreads = () => false;
    rightClick(app, "Gamma");
    click(app, "Delete (2)");
    click(app, "Settle (2)");
    expect(callsOf(harness, "deleteThreads")).toEqual([]);
    expect(callsOf(harness, "settleThreads")).toEqual([]);
  });
});

describe("the group dialog (ThreadGroupDialog)", () => {
  function session(overrides: Partial<ThreadGroupDialogSession> = {}): ThreadGroupDialogSession {
    return { id: 1, kind: "add", threads: [{ threadId: "gamma", group: null }], group: null, name: "", busy: false, ...overrides };
  }
  function opened(dialog: ThreadGroupDialogSession) {
    const made = mounted(THREADS(), { modal: { kind: "thread-group-dialog", session: dialog } });
    return made;
  }

  test("Add to group: a Group name field, the groups to join, and Cancel / Create group", () => {
    const { app } = opened(session());
    const screen = screenText(app);
    expect(screen).toContain("Add to group");
    expect(screen).toContain("Group name");
    expect(screen).toContain("≡ Auth");
    expect(screen).toContain("[Cancel]");
    expect(screen).toContain("[Create group]");
  });

  test("typing a name and pressing Enter creates the group with a fresh id", () => {
    const dialog = session();
    const { harness, app } = opened(dialog);
    harness.actions.submitThreadGroupDialog = (sent, target) => {
      harness.calls.push(["submitThreadGroupDialog", sent === dialog, target]);
      return Promise.resolve();
    };
    app.type("Search");
    app.press("enter");
    const [call] = callsOf(harness, "submitThreadGroupDialog");
    expect(call![0]).toBe(true);
    expect(call![1]).toMatchObject({ name: "Search" });
    expect((call![1] as { id: string }).id).toMatch(/^[a-zA-Z0-9_-]+$/);
  });

  test("typing the name of an existing group joins that group (the button reads Add to group)", () => {
    const dialog = session();
    const { harness, app } = opened(dialog);
    harness.actions.submitThreadGroupDialog = (_sent, target) => {
      harness.calls.push(["submitThreadGroupDialog", target]);
      return Promise.resolve();
    };
    app.type("auth");
    expect(screenText(app)).toContain("[Add to group]");
    app.press("enter");
    expect(callsOf(harness, "submitThreadGroupDialog")).toEqual([[AUTH]]);
  });

  test("clicking a listed group joins it; the list narrows to what is typed", () => {
    const dialog = session();
    const { harness, app } = opened(dialog);
    harness.actions.submitThreadGroupDialog = (_sent, target) => {
      harness.calls.push(["submitThreadGroupDialog", target]);
      return Promise.resolve();
    };
    app.type("zzz");
    expect(screenText(app)).not.toContain("≡ Auth");
    for (let index = 0; index < 3; index += 1) app.press("backspace");
    click(app, "≡ Auth");
    expect(callsOf(harness, "submitThreadGroupDialog")).toEqual([[AUTH]]);
  });

  test("Edit group starts with the group's name, and Save sends the same id under the new name", () => {
    const dialog = session({ kind: "rename", threads: [], group: AUTH, name: "Auth" });
    const { harness, app } = opened(dialog);
    harness.actions.submitThreadGroupDialog = (_sent, target) => {
      harness.calls.push(["submitThreadGroupDialog", target]);
      return Promise.resolve();
    };
    expect(screenText(app)).toContain("Edit group");
    expect(screenText(app)).toContain("[Save]");
    app.press("end");
    app.type(" v2");
    app.press("enter");
    expect(callsOf(harness, "submitThreadGroupDialog")).toEqual([[{ id: "ga", name: "Auth v2" }]]);
  });

  test("Save does nothing without a name; Esc cancels", () => {
    const { harness, app } = opened(session());
    harness.actions.submitThreadGroupDialog = (...args) => {
      harness.calls.push(["submitThreadGroupDialog", ...args]);
      return Promise.resolve();
    };
    app.press("enter");
    expect(callsOf(harness, "submitThreadGroupDialog")).toEqual([]);
    app.press("escape");
    expect(callsOf(harness, "setModal").at(-1)).toEqual([{ kind: "none" }]);
  });
});

describe("snoozing several threads together (Sidebar snoozeThreads)", () => {
  function snoozeApp(modal: TuiAppState["modal"]) {
    const harness = createHarness({ ...mounted().harness.state, modal });
    harness.actions.setActiveView = () => {};
    harness.actions.setModal = (next) => void (harness.state = { ...harness.state, modal: next });
    harness.actions.snoozeThread = (...args) => void harness.calls.push(["snoozeThread", ...args]);
    harness.actions.snoozeThreads = (...args) => {
      harness.calls.push(["snoozeThreads", ...args]);
      return Promise.resolve();
    };
    const app = createUiTestApp(harness, { columns: 130, rows: 30, renderOptions: createIntegratedRenderOptions() });
    app.frame.redraw();
    return { harness, app };
  }

  test("picking a preset snoozes every thread of the group or selection with one call, and ends the selection", () => {
    let snoozed = 0;
    const { harness, app } = snoozeApp({ kind: "snooze", threadId: "alpha", threadIds: ["alpha", "beta"], onSnoozed: () => (snoozed += 1) });
    expect(screenText(app)).toContain("Custom");
    app.press("enter");
    const [call] = callsOf(harness, "snoozeThreads");
    expect(call![0]).toEqual(["alpha", "beta"]);
    expect(Date.parse(call![1] as string)).toBeGreaterThan(Date.now());
    expect(snoozed).toBe(1);
    expect(callsOf(harness, "snoozeThread")).toEqual([]);
    expect(harness.state.modal.kind).toBe("none");
  });

  test("a single thread's snooze still goes through snoozeThread", () => {
    const { harness, app } = snoozeApp({ kind: "snooze", threadId: "alpha" });
    app.press("enter");
    expect(callsOf(harness, "snoozeThread")).toHaveLength(1);
    expect(callsOf(harness, "snoozeThreads")).toEqual([]);
  });
});

describe("folded groups are remembered (t3code:sidebar:collapsed-groups)", () => {
  test("a fold survives a restart: the next sidebar reads the saved list", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-collapsed-groups-"));
    try {
      const env = { T3_TUI_CONFIG_DIR: root };
      const mount = () => {
        const harness = createHarness(mounted().harness.state);
        harness.actions.setActiveView = () => {};
        return createUiTestApp(harness, { columns: 120, rows: 40, renderOptions: createIntegratedRenderOptions({ collapsedGroups: createFileCollapsedGroups(env) }) });
      };
      const first = mount();
      click(first, "▾ Auth");
      expect(sidebarText(first)).toContain("▸ Auth");
      expect(JSON.parse(readFileSync(join(root, "sidebar-collapsed-groups.json"), "utf8"))).toEqual(["ga"]);
      const second = mount();
      expect(sidebarText(second)).toContain("▸ Auth");
      expect(sidebarText(second)).not.toContain("Alpha");
      click(second, "▸ Auth");
      expect(JSON.parse(readFileSync(join(root, "sidebar-collapsed-groups.json"), "utf8"))).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("tests never touch the config directory", () => {
  test("without a store the sidebar keeps folds in memory and writes no file", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-collapsed-groups-default-"));
    const previous = process.env.T3_TUI_CONFIG_DIR;
    process.env.T3_TUI_CONFIG_DIR = root;
    try {
      const harness = createHarness(mounted().harness.state);
      harness.actions.setActiveView = () => {};
      const app = createUiTestApp(harness, { columns: 120, rows: 40, renderOptions: createIntegratedRenderOptions() });
      click(app, "▾ Auth");
      expect(sidebarText(app)).toContain("▸ Auth");
      expect(existsSync(join(root, "sidebar-collapsed-groups.json"))).toBe(false);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("rows in a group draw the row layout setting", () => {
  test("a grouped row keeps its project and machine lines, as an ungrouped row does", () => {
    const { app } = mounted();
    const rows = sidebar(app);
    const linesOf = (title: string) => {
      const at = rows.findIndex((row) => row.includes(title));
      return rows.slice(at - 1, at + 2).join("\n");
    };
    for (const title of ["Alpha", "Beta", "Gamma"]) {
      expect(linesOf(title)).toContain("Repo");
      expect(linesOf(title)).toContain("Laptop");
    }
  });
});

describe("the selection ends where web's sidebar navigates, and only there", () => {
  const markRows = (app: ReturnType<typeof createUiTestApp>) => sidebar(app).filter((line) => line.slice(1, 2) === "✓").length;
  function selecting(drafts?: Parameters<typeof createUiTestApp>[1]) {
    const made = mounted();
    clickWith(made.app, "Gamma", "ctrl");
    clickWith(made.app, "Beta", "ctrl");
    expect(markRows(made.app)).toBe(2);
    void drafts;
    return made;
  }

  test("a row click (navigateToThread)", () => {
    const { app } = selecting();
    click(app, "Alpha");
    expect(markRows(app)).toBe(0);
  });

  test("a jump key (thread.jump.N)", () => {
    const { app } = selecting();
    app.press("ctrl+1");
    app.settle();
    expect(markRows(app)).toBe(0);
  });

  test("a traversal key (thread.next)", () => {
    const { app } = selecting();
    app.press("alt+}");
    app.settle();
    expect(markRows(app)).toBe(0);
  });

  test("a draft row (navigateToDraft)", () => {
    const draftView = { draftId: "d1", projectId: "p1", environmentId: "env", projectTitle: "Repo", envMode: "local" as const, branch: null, worktreePath: null };
    const made = mounted();
    made.harness.actions.setActiveDraft = (view) => void made.harness.calls.push(["setActiveDraft", view]);
    const draftApp = createUiTestApp(made.harness, {
      columns: 120, rows: 40, shortcuts: true,
      renderOptions: {
        sidebarDrafts: {
          source: () => ({
            sessions: [{ draftId: "d1", projectId: "p1", environmentId: "env", branch: null, worktreePath: null, createdAt: BASE, initialPrompt: "", status: "active" }] as never,
            textOf: () => "Fix the login flow",
            attachmentCountOf: () => 0,
            viewOf: () => draftView,
            projects: [{ id: "p1", environmentId: "env", title: "Repo", workspaceRoot: "/work/Repo" }],
          }),
          discard: () => {},
        },
      },
    });
    clickWith(draftApp, "Gamma", "ctrl");
    clickWith(draftApp, "Beta", "ctrl");
    expect(markRows(draftApp)).toBe(2);
    click(draftApp, "Fix the login flow");
    expect(callsOf(made.harness, "setActiveDraft")).toEqual([[draftView]]);
    expect(markRows(draftApp)).toBe(0);
  });

  test("a scope change (web's setProjectScopeKeys)", () => {
    const { app } = selecting();
    app.focus("t3-sidebar-list/content");
    app.press("f");
    click(app, "R  Repo");
    app.press("escape");
    app.settle();
    expect(markRows(app)).toBe(0);
  });

  test("the command palette opens a thread through the router: the selection stays", () => {
    const { harness, app } = selecting();
    harness.actions.selectThread("alpha");
    app.frame.redraw();
    expect(markRows(app)).toBe(2);
  });

  test("Back and Forward go through the router: the selection stays", () => {
    const { harness, app } = selecting();
    harness.actions.navigateBack = () => harness.actions.selectThread("alpha");
    app.press("alt+[");
    app.settle();
    expect(harness.state.activeThreadId).toBe("alpha");
    expect(markRows(app)).toBe(2);
  });

  test("a draft that comes to the front through the router keeps the selection too", () => {
    const { harness, app } = selecting();
    harness.state = {
      ...harness.state,
      activeDraft: { draftId: "d1", projectId: "p1", environmentId: "env", projectTitle: "Repo", envMode: "local", branch: null, worktreePath: null },
      activeDraftThreadId: "d1",
    };
    app.frame.redraw();
    expect(markRows(app)).toBe(2);
  });

  test("selecting alone does not navigate, so the selection survives a redraw", () => {
    const { app } = selecting();
    app.frame.redraw();
    expect(markRows(app)).toBe(2);
  });
});
