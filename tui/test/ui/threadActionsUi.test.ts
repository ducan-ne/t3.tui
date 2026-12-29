/**
 * What the user sees and does for thread operations: the sidebar's undo notice and its `thread.undo` chord, the
 * inline rename (F2, double-click, menu, Enter / Esc), the thread menu's permission gating, the row keys' running
 * guard and unpin confirmation, and the custom snooze dialog's keyboard. Web call sites: `SidebarThreadUndoNotice`,
 * `AppSidebarLayout` `registerThreadUndoCommands`, `SidebarThreadRow` title editor, `useThreadActionMenu`.
 */
import { buildSidebarThreadMenuItems } from "../../src/ui/sidebarMenu.ts";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createTestApp } from "tui";

import { DEFAULT_CLIENT_SETTINGS, T3State } from "../../src/t3-bridge/index.ts";
import type { SidebarRawProject, SidebarRawThread } from "../../src/state/sidebarProjection.ts";
import { renderSnoozeMenu, type SnoozeMenuApi } from "../../src/ui/snoozeMenu.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import type { ThreadMenuContext, TuiAppState } from "../../src/ui/types.ts";
import { invokeTuiKeybindingCommand } from "../../src/platform/keybindingHandlers.ts";
import { liveKeyFocus } from "../../src/platform/keyFocus.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const BASE = "2026-01-01T00:00:00.000Z";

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

function stateWith(threads: readonly SidebarRawThread[], overrides: Partial<TuiAppState> = {}): TuiAppState {
  return {
    ...createHarness().state,
    projects: [], threads: [], activeProjectId: null, activeThreadId: null, sidebarWidth: 44,
    rawProjects: [rawProject], rawThreadShells: threads, clientSettings: { ...DEFAULT_CLIENT_SETTINGS },
    ...overrides,
  };
}

const context = (overrides: Partial<ThreadMenuContext> = {}): ThreadMenuContext => ({
  canOperate: true, canTriage: true,
  supports: { settlement: true, autoSettleOptOut: true, snooze: true, pinning: true, titleRegeneration: true },
  isSettled: false, isSnoozed: false, canSnoozeNow: true, isRegeneratingTitle: false, isRunning: false,
  hasCompletedRun: true, autoSettleEnabled: true, canTurnIntoProject: false, ...overrides,
});

const summary = (id: string, overrides: Record<string, unknown> = {}) =>
  ({ ...createHarness().state.threads[0]!, id, title: id, projectId: "p1", environmentId: "env", ...overrides }) as TuiAppState["threads"][number];

const sidebar = (app: ReturnType<typeof createUiTestApp>) => app.screen().map((row) => row.slice(0, 44)).join("\n");

function click(app: ReturnType<typeof createUiTestApp>, label: string): void {
  const hit = app.find(label);
  expect(hit).not.toBeNull();
  app.click(hit!.x, hit!.y);
}

/** Clicks a label inside the sidebar (the first 44 columns), where thread titles also appear in the transcript. */
function clickSidebar(app: ReturnType<typeof createUiTestApp>, label: string): void {
  const rows = app.screen();
  for (let y = 0; y < rows.length; y += 1) {
    const x = (rows[y] ?? "").slice(0, 44).indexOf(label);
    if (x >= 0) {
      app.click(x, y);
      return;
    }
  }
  throw new Error(`"${label}" is not in the sidebar`);
}

const NOTICE = { action: "Settled", count: 1, summary: "Settled,", fullSummary: "Settled 1 thread", claimsShortcut: false } as const;

afterEach(() => setSystemTime());

describe("the undo notice (SidebarThreadUndoNotice)", () => {
  test("draws the short summary and an [Undo] button above the thread list", () => {
    const harness = createHarness(stateWith([rawThread("first"), rawThread("second")], { threadUndoNotice: NOTICE }));
    harness.actions.setActiveView = () => {};
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    const lines = sidebar(app).split("\n");
    const noticeRow = lines.findIndex((line) => line.includes("Settled,") && line.includes("[Undo]"));
    const firstThreadRow = lines.findIndex((line) => line.includes("first"));
    expect(noticeRow).toBeGreaterThan(-1);
    expect(noticeRow).toBeLessThan(firstThreadRow);
  });

  test("clicking [Undo] runs the undo", () => {
    const harness = createHarness(stateWith([rawThread("first")], { threadUndoNotice: NOTICE }));
    harness.actions.setActiveView = () => {};
    harness.actions.undoThreadAction = () => {
      harness.calls.push(["undoThreadAction"]);
      return true;
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    click(app, "[Undo]");
    expect(harness.calls).toContainEqual(["undoThreadAction"]);
  });

  test("shows nothing when no action can be undone", () => {
    const harness = createHarness(stateWith([rawThread("first")]));
    harness.actions.setActiveView = () => {};
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    expect(screenText(app)).not.toContain("[Undo]");
  });
});

describe("the thread.undo chord (alt+z, !terminalFocus && !editableFocus)", () => {
  function undoHarness(overrides: Partial<TuiAppState>) {
    const harness = createHarness(stateWith([rawThread("first")], { threadUndoNotice: NOTICE, ...overrides }));
    harness.actions.setActiveView = () => {};
    harness.actions.undoThreadAction = () => {
      harness.calls.push(["undoThreadAction"]);
      return true;
    };
    harness.actions.releaseThreadUndoShortcut = () => harness.calls.push(["releaseThreadUndoShortcut"]);
    return harness;
  }

  test("undoes the notice from the sidebar list", () => {
    const harness = createHarness(stateWith([rawThread("Alpha"), rawThread("Beta")], { activeThreadId: "Alpha", threadUndoNotice: NOTICE }));
    harness.actions.setActiveView = () => {};
    harness.actions.undoThreadAction = () => {
      harness.calls.push(["undoThreadAction"]);
      return true;
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    // The test app does not feed `liveKeyFocus`, which `runApp` sets from the drawn frame's focus.
    liveKeyFocus.focused = "t3-sidebar-list/content";
    try {
      app.press("alt+z");
    } finally {
      liveKeyFocus.focused = "";
    }
    expect(harness.calls).toContainEqual(["undoThreadAction"]);
  });

  test("a text field keeps its own undo until a new notice claims the chord", () => {
    const unclaimed = undoHarness({ activeThreadId: "first" });
    const unclaimedApp = createUiTestApp(unclaimed, { columns: 120, rows: 30, shortcuts: true });
    unclaimedApp.press("alt+z");
    expect(unclaimed.calls).not.toContainEqual(["undoThreadAction"]);

    const claimed = undoHarness({ activeThreadId: "first", threadUndoNotice: { ...NOTICE, claimsShortcut: true } });
    const claimedApp = createUiTestApp(claimed, { columns: 120, rows: 30, shortcuts: true });
    claimedApp.press("alt+z");
    expect(claimed.calls).toContainEqual(["undoThreadAction"]);
  });

  test("web's own mod+z (ctrl+z in a terminal) undoes it as well", () => {
    const harness = undoHarness({ activeThreadId: "first", threadUndoNotice: { ...NOTICE, claimsShortcut: true } });
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    app.press("ctrl+z");
    expect(harness.calls).toContainEqual(["undoThreadAction"]);
  });

  test("any other key hands the chord back to text fields", () => {
    const harness = undoHarness({ activeThreadId: "first", threadUndoNotice: { ...NOTICE, claimsShortcut: true } });
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    app.press("x");
    expect(harness.calls).toContainEqual(["releaseThreadUndoShortcut"]);
  });
});

describe("inline rename (SidebarThreadRow title editor)", () => {
  function renameHarness(threads: readonly SidebarRawThread[] = [rawThread("alpha", { title: "Alpha" }), rawThread("beta", { title: "Beta" })]) {
    const harness = createHarness(stateWith(threads, { activeThreadId: "alpha" }));
    harness.actions.setActiveView = () => {};
    harness.actions.renameThread = (threadId, title) => harness.calls.push(["renameThread", threadId, title]);
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    return { harness, app };
  }

  test("F2 on the focused row opens the editor; typing then Enter commits", () => {
    const { harness, app } = renameHarness();
    click(app, "Beta");
    app.press("f2");
    expect(sidebar(app)).toContain("✎ Beta");
    app.press("!");
    app.press("enter");
    expect(harness.calls).toContainEqual(["renameThread", "beta", "Beta!"]);
    expect(sidebar(app)).not.toContain("✎");
  });

  test("Escape cancels without a write", () => {
    const { harness, app } = renameHarness();
    click(app, "Beta");
    app.press("f2");
    app.press("!");
    app.press("escape");
    expect(harness.calls.some((call) => call[0] === "renameThread")).toBe(false);
    expect(sidebar(app)).not.toContain("✎");
  });

  test("a double-click on the title opens the editor", () => {
    setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
    const { app } = renameHarness();
    const hit = app.find("Beta");
    expect(hit).not.toBeNull();
    app.click(hit!.x, hit!.y);
    expect(sidebar(app)).not.toContain("✎");
    setSystemTime(new Date("2026-01-01T12:00:00.200Z"));
    app.click(hit!.x, hit!.y);
    expect(sidebar(app)).toContain("✎ Beta");
  });

  test("two clicks further apart than the double-click window do not", () => {
    setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
    const { app } = renameHarness();
    const hit = app.find("Beta");
    app.click(hit!.x, hit!.y);
    setSystemTime(new Date("2026-01-01T12:00:02.000Z"));
    app.click(hit!.x, hit!.y);
    expect(sidebar(app)).not.toContain("✎");
  });

  test("the menu's Rename thread opens the same inline editor", () => {
    const { harness, app } = renameHarness();
    click(app, "Beta");
    app.press("m");
    click(app, "Rename…");
    expect(sidebar(app)).toContain("✎ Beta");
    app.press("?");
    app.press("enter");
    expect(harness.calls).toContainEqual(["renameThread", "beta", "Beta?"]);
  });
});

describe("thread menu (buildSidebarThreadMenuItems, buildThreadActionMenuItems)", () => {
  function menuHarness(menu: ThreadMenuContext, thread = rawThread("alpha", { title: "Alpha" })) {
    const harness = createHarness(stateWith([thread], { activeThreadId: "alpha" }));
    harness.actions.setActiveView = () => {};
    for (const name of ["pinThread", "settleThread", "archiveThread", "deleteThread", "snoozeThread", "unsnoozeThread", "markThreadUnread", "regenerateThreadTitle", "setAutoSettleBehavior", "turnThreadIntoProject", "renameThread", "openSnoozeMenu"] as const) {
      (harness.actions as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => harness.calls.push([name, ...args]);
    }
    harness.actions.threadMenuContext = () => menu;
    const app = createUiTestApp(harness, { columns: 120, rows: 40, shortcuts: true });
    click(app, "Alpha");
    app.press("m");
    return { harness, app };
  }

  test("a read-only connection can still mark unread and copy, but not pin, archive or delete", () => {
    const { harness, app } = menuHarness(context({ canOperate: false, canTriage: false }));
    click(app, "★  Pin");
    click(app, "Delete");
    click(app, "▣  Archive");
    expect(harness.calls.filter((call) => ["pinThread", "deleteThread", "archiveThread"].includes(call[0] as string))).toEqual([]);
    click(app, "Mark unread");
    expect(harness.calls).toContainEqual(["markThreadUnread", "alpha"]);
  });

  test("triage (settle, snooze) stays available while the host has not denied the scope", () => {
    const { harness, app } = menuHarness(context({ canOperate: false, canTriage: true }));
    click(app, "✓  Settle");
    expect(harness.calls).toContainEqual(["settleThread", "alpha", true]);
  });

  test("a running thread cannot be archived or marked unread from the menu", () => {
    const { harness, app } = menuHarness(context({ isRunning: true }));
    expect(screenText(app)).not.toContain("Mark unread");
    click(app, "▣  Archive");
    expect(harness.calls.some((call) => call[0] === "archiveThread")).toBe(false);
  });

  test("Snooze is disabled for a thread waiting on the user (canSnooze)", () => {
    const { harness, app } = menuHarness(context({ canSnoozeNow: false }));
    click(app, "Snooze…");
    expect(harness.calls.some((call) => call[0] === "openSnoozeMenu")).toBe(false);
  });

  /** The header's menu, which alone carries Auto-settle: the built items, run as a pick would. */
  function headerItems(menu: ThreadMenuContext) {
    const harness = createHarness(stateWith([rawThread("alpha", { title: "Alpha" })]));
    for (const name of ["pinThread", "settleThread", "setAutoSettleBehavior"] as const) {
      (harness.actions as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => harness.calls.push([name, ...args]);
    }
    harness.actions.threadMenuContext = () => menu;
    const summary = { id: "alpha", projectId: "p1", environmentId: "env", title: "Alpha", status: "idle" as const, updatedAt: "2026-01-01T00:00:00.000Z", unreadCount: 0 };
    return { harness, items: buildSidebarThreadMenuItems(summary, harness.actions, {}, "header") };
  }

  test("items follow the server's capabilities: no Auto-settle without the opt-out, no Settle without settlement", () => {
    const { items } = headerItems(context({ supports: { settlement: false, autoSettleOptOut: false, snooze: true, pinning: true, titleRegeneration: true } }));
    const labels = items.map((item) => item.label);
    expect(labels.filter((label) => label.includes("Auto-settle"))).toEqual([]);
    expect(labels).not.toContain("Settle thread");
    expect(labels).toContain("Pin thread");
  });

  test("Auto-settle offers 'Follow settings' and 'Never', each writing its own value; a row's menu has neither", () => {
    const { harness, items } = headerItems(context());
    expect(items.map((item) => item.label)).toContain("✓ Auto-settle: Follow settings");
    items.find((item) => item.id === "auto-settle:disabled")!.run();
    expect(harness.calls).toContainEqual(["setAutoSettleBehavior", "alpha", "never"]);
    const { app } = menuHarness(context());
    expect(screenText(app)).not.toContain("Auto-settle");
  });

  test("Regenerating… is disabled while a regeneration runs", () => {
    const { harness, app } = menuHarness(context({ isRegeneratingTitle: true }));
    expect(screenText(app)).toContain("Regenerating…");
    click(app, "Regenerating…");
    expect(harness.calls.some((call) => call[0] === "regenerateThreadTitle")).toBe(false);
  });

  test("'Turn into project' appears only for a thread that can be promoted, and sends the thread", () => {
    const hidden = menuHarness(context({ canTurnIntoProject: false }));
    expect(screenText(hidden.app)).not.toContain("Turn into project");
    const { harness, app } = menuHarness(context({ canTurnIntoProject: true }));
    click(app, "Turn into project");
    expect(harness.calls).toContainEqual(["turnThreadIntoProject", "alpha"]);
  });
});

describe("the row keys and the thread.pin chord", () => {
  test("p on a pinned row asks first when confirmThreadUnpin is on; the thread.pin chord does too", () => {
    const harness = createHarness(stateWith([rawThread("alpha", { title: "Alpha", pinnedAt: BASE, pinOrderKey: "g" })], {
      activeThreadId: "alpha",
      threads: [summary("alpha", { pinned: true })],
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, confirmThreadUnpin: true },
    }));
    harness.actions.setActiveView = () => {};
    harness.actions.pinThread = (threadId, pinned) => harness.calls.push(["pinThread", threadId, pinned]);
    harness.actions.confirmThreadOperation = (threadId, operation) => harness.calls.push(["confirmThreadOperation", threadId, operation]);
    harness.actions.threadMenuContext = () => context();
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    click(app, "Alpha");
    app.press("p");
    harness.calls.splice(0, harness.calls.length, ...harness.calls.filter((call) => call[0] !== "selectProject" && call[0] !== "selectThread"));
    expect(harness.calls).toEqual([["confirmThreadOperation", "alpha", "unpin"]]);
    harness.calls.length = 0;
    app.press("alt+p");
    expect(harness.calls).toEqual([["confirmThreadOperation", "alpha", "unpin"]]);
  });

  test("the thread.pin and thread.settle chords let the key through for a read-only connection", () => {
    const harness = createHarness(stateWith([rawThread("alpha", { title: "Alpha" })], { activeThreadId: "alpha", threads: [summary("alpha")] }));
    harness.actions.setActiveView = () => {};
    harness.actions.pinThread = (threadId, pinned) => harness.calls.push(["pinThread", threadId, pinned]);
    harness.actions.settleThread = (threadId, settled) => harness.calls.push(["settleThread", threadId, settled]);
    harness.actions.threadMenuContext = () => context({ canOperate: false, canTriage: false });
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    app.press("alt+p");
    app.press("alt+s");
    expect(harness.calls).toEqual([]);
  });

  test("the thread.settle chord un-settles a settled thread (reason 'user' is the runtime's job)", () => {
    const harness = createHarness(stateWith([rawThread("alpha", { title: "Alpha", settledOverride: "settled", settledAt: BASE })], { activeThreadId: "alpha", threads: [summary("alpha", { status: "settled" })] }));
    harness.actions.setActiveView = () => {};
    harness.actions.settleThread = (threadId, settled) => harness.calls.push(["settleThread", threadId, settled]);
    harness.actions.threadMenuContext = () => context({ isSettled: true });
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    app.press("alt+s");
    expect(harness.calls).toEqual([["settleThread", "alpha", false]]);
  });
});

describe("the thread.regenerateTitle chord (useThreadLifecycle)", () => {
  const harnessWith = (menu: ThreadMenuContext) => {
    const harness = createHarness(stateWith([rawThread("alpha", { title: "Alpha" })], { activeThreadId: "alpha", threads: [summary("alpha")] }));
    harness.actions.regenerateThreadTitle = (threadId) => harness.calls.push(["regenerateThreadTitle", threadId]);
    harness.actions.threadMenuContext = () => menu;
    return harness;
  };

  test("regenerates the open thread's title", () => {
    const harness = harnessWith(context());
    expect(invokeTuiKeybindingCommand("thread.regenerateTitle", harness.state, harness.actions)).toBe(true);
    expect(harness.calls).toEqual([["regenerateThreadTitle", "alpha"]]);
  });

  test("lets the key through on a connection without the operate scope", () => {
    const harness = harnessWith(context({ canOperate: false }));
    expect(invokeTuiKeybindingCommand("thread.regenerateTitle", harness.state, harness.actions)).toBe(false);
    expect(harness.calls).toEqual([]);
  });
});

describe("archiving from the row key", () => {
  test("x on a running thread skips the confirmation and lets the action say why", () => {
    const harness = createHarness(stateWith([rawThread("Alpha"), rawThread("Beta")], {
      activeThreadId: "Alpha",
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, confirmThreadArchive: true },
    }));
    harness.actions.setActiveView = () => {};
    harness.actions.archiveThread = (threadId, archived) => harness.calls.push(["archiveThread", threadId, archived]);
    harness.actions.confirmThreadOperation = (threadId, operation) => harness.calls.push(["confirmThreadOperation", threadId, operation]);
    harness.actions.threadMenuContext = (threadId) => context({ isRunning: threadId === "Beta" });
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    clickSidebar(app, "Beta");
    harness.calls.length = 0;
    app.press("x");
    expect(harness.calls).toEqual([["archiveThread", "Beta", true]]);
  });

  test("x on an idle thread asks first when confirmThreadArchive is on", () => {
    const harness = createHarness(stateWith([rawThread("Alpha"), rawThread("Beta")], {
      activeThreadId: "Alpha",
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, confirmThreadArchive: true },
    }));
    harness.actions.setActiveView = () => {};
    harness.actions.archiveThread = (threadId, archived) => harness.calls.push(["archiveThread", threadId, archived]);
    harness.actions.confirmThreadOperation = (threadId, operation) => harness.calls.push(["confirmThreadOperation", threadId, operation]);
    harness.actions.threadMenuContext = () => context();
    const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
    clickSidebar(app, "Beta");
    harness.calls.length = 0;
    app.press("x");
    expect(harness.calls).toEqual([["confirmThreadOperation", "Beta", "archive"]]);
  });
});

describe("the confirmation texts (confirmAndDeleteThread, archive, confirmAndUnpinThread)", () => {
  // The runtime builds them; the dialog shows the message lines as written.
  test("the dialog shows web's lines for a delete", () => {
    const harness = createHarness(stateWith([rawThread("alpha", { title: "Alpha" })], {
      modal: {
        kind: "confirm-thread-operation", operation: "delete", threadId: "alpha", title: "Delete thread",
        message: ['Delete thread "Alpha"?', "This permanently clears conversation history for this thread."].join("\n"),
      },
    }));
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    const screen = screenText(app);
    expect(screen).toContain('Delete thread "Alpha"?');
    expect(screen).toContain("This permanently clears conversation history");
  });
});

describe("the custom snooze dialog by keyboard (CustomSnoozeDialog)", () => {
  function mountCustomSnooze(onSnooze: (threadId: string, until: string) => void, onEdit?: () => void) {
    const apiRef: { current: SnoozeMenuApi | null } = { current: null };
    let opened = false;
    const app = createTestApp({
      columns: 90, rows: 28, mouse: true,
      view: (frame) => {
        renderSnoozeMenu(
          frame, frame.rect,
          { clientSettings: {}, styles: createT3Styles(frame), onSnooze, onEditSnoozeOptions: onEdit },
          (menu) => {
            apiRef.current = menu;
            if (!opened) {
              menu.open({ id: "t1", title: "Thread" }, null, frame);
              menu.execute("custom", frame);
              opened = true;
            }
          },
        );
      },
    });
    return { app, api: apiRef };
  }

  const focusOrder = (app: ReturnType<typeof createTestApp>, key: string, steps: number) => {
    const seen: string[] = [];
    for (let step = 0; step < steps; step += 1) {
      app.press(key);
      seen.push(app.focused());
    }
    return seen;
  };

  test("the mode toggle is reachable with Shift+Tab and Enter switches mode", () => {
    const { app, api } = mountCustomSnooze(() => {});
    expect(api.current?.customMode()).toBe("date");
    expect(focusOrder(app, "shift+tab", 1)).toEqual(["t3-snooze-menu-mode-duration/button"]);
    app.press("enter");
    expect(api.current?.customMode()).toBe("duration");
    expect(screenText(app)).toContain("Snooze for");
  });

  test("the unit buttons and Edit snooze options are reachable with Tab and press with Enter", () => {
    const edits: number[] = [];
    const { app, api } = mountCustomSnooze(() => {}, () => edits.push(1));
    api.current?.setCustomMode("duration");
    app.focus("t3-snooze-menu-amount/field");
    const seen = focusOrder(app, "tab", 12);
    expect(seen).toContain("t3-snooze-menu-unit-days/button");
    expect(seen).toContain("t3-snooze-menu-edit/button");
    app.focus("t3-snooze-menu-unit-days/button");
    app.press("enter");
    expect(api.current?.customUnit()).toBe("days");
    app.focus("t3-snooze-menu-edit/button");
    app.press("enter");
    expect(edits).toHaveLength(1);
    expect(api.current?.isOpen()).toBe(false);
  });

  test("a date before today is rejected with web's message; a valid one snoozes", () => {
    const snoozed: Array<[string, string]> = [];
    const { app, api } = mountCustomSnooze((threadId, until) => snoozed.push([threadId, until]));
    api.current?.setCustomField("date", "2000-01-01");
    api.current?.setCustomField("time", "09:00");
    app.press("enter");
    expect(screenText(app)).toContain("Choose a valid date and time in the future.");
    expect(snoozed).toEqual([]);
    api.current?.setCustomField("date", "2999-01-01");
    app.press("enter");
    expect(snoozed).toHaveLength(1);
    expect(snoozed[0]![0]).toBe("t1");
  });

  test("a duration that is not positive is rejected with web's message", () => {
    const { app, api } = mountCustomSnooze(() => {});
    api.current?.setCustomMode("duration");
    api.current?.setCustomField("amount", "0");
    app.press("enter");
    expect(screenText(app)).toContain("Enter a positive duration.");
  });
});

void T3State;
