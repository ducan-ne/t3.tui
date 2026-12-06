import { describe, expect, test } from "bun:test";
import { buildSidebarThreadMenuItems } from "../../src/ui/sidebarMenu.ts";
import { uiIcons } from "../../src/ui/icons.ts";
import type { TuiAppState, ThreadSummary } from "../../src/ui/types.ts";
import { createBaseState, createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function makeThread(id: string, title: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id,
    projectId: "p1",
    environmentId: "env",
    title,
    status: "idle",
    updatedAt: "2026-12-01T00:00:00.000Z",
    unreadCount: 0,
    ...overrides,
  };
}

function createV2Harness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = createHarness(initial);
  harness.state = { ...harness.state, activeView: harness.state.activeView ?? "threads" };
  const record = (name: string, ...args: unknown[]) => {
    harness.calls.push([name, ...args]);
  };
  harness.actions.setActiveView = (view) => {
    record("setActiveView", view);
    harness.state = { ...harness.state, activeView: view };
  };
  harness.actions.pinThread = (threadId, pinned) => {
    record("pinThread", threadId, pinned);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) => (thread.id === threadId ? { ...thread, pinned } : thread)),
    };
  };
  harness.actions.settleThread = (threadId, settled) => {
    record("settleThread", threadId, settled);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) =>
        thread.id === threadId ? { ...thread, status: settled ? "settled" : "idle" } : thread,
      ),
    };
  };
  harness.actions.archiveThread = (threadId, archived) => {
    record("archiveThread", threadId, archived);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) => (thread.id === threadId ? { ...thread, archived } : thread)),
    };
  };
  harness.actions.regenerateThreadTitle = (threadId) => {
    record("regenerateThreadTitle", threadId);
  };
  harness.actions.deleteThread = (threadId) => {
    record("deleteThread", threadId);
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.filter((thread) => thread.id !== threadId),
      activeThreadId: harness.state.activeThreadId === threadId ? null : harness.state.activeThreadId,
    };
  };
  return harness;
}

function sidebarText(app: ReturnType<typeof createUiTestApp>, columns = 26): string {
  return app
    .screen()
    .map((row) => row.slice(0, columns))
    .join("\n");
}

function findSidebarText(app: ReturnType<typeof createUiTestApp>, value: string): { x: number; y: number } {
  const rows = app.screen();
  // Row 0 is the TopBar (breadcrumb includes the project name); the sidebar starts at row 1.
  for (let y = 1; y < rows.length; y += 1) {
    const line = rows[y] ?? "";
    if (line.includes("Projects & Threads")) continue;
    const x = line.indexOf(value);
    if (x >= 0 && x < 26) return { x, y };
  }
  throw new Error(`sidebar text not visible: ${value}\n${screenText(app)}`);
}

function clickSidebarText(app: ReturnType<typeof createUiTestApp>, value: string): void {
  const position = findSidebarText(app, value);
  app.click(position.x, position.y);
}

function rightClickSidebarText(app: ReturnType<typeof createUiTestApp>, value: string): void {
  const position = findSidebarText(app, value);
  app.input(`\x1b[<2;${position.x + 1};${position.y + 1}M\x1b[<2;${position.x + 1};${position.y + 1}m`);
}

function sidebarRow(app: ReturnType<typeof createUiTestApp>, value: string): string {
  const rows = app.screen();
  const index = rows.findIndex((line, y) => y >= 1 && line.slice(0, 26).includes(value));
  expect(index, `missing sidebar row containing ${value}\n${screenText(app)}`).toBeGreaterThanOrEqual(0);
  return rows
    .slice(Math.max(0, index - 1), index + 1)
    .map((row) => row.slice(0, 26))
    .join("\n");
}

describe("sidebar v2 workspace view switcher", () => {
  test("switches Threads, PRs, Issues, and Usage by mouse; utility views show only a full-width Back button", () => {
    const icons = uiIcons();
    const harness = createV2Harness({ sidebarWidth: 44 });
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });
    const sidebar = sidebarText(app, 44);
    expect(sidebar).toContain("[⚙]");
    expect(sidebar).toContain(`[${icons.pullRequest}]`);
    expect(sidebar).toContain("[◎]");
    expect(sidebar).toContain("[▤]");
    // Workflows is no longer a footer button.
    expect(sidebar).not.toContain("[◈]");

    clickSidebarText(app, `[${icons.pullRequest}]`);
    expect(harness.calls).toContainEqual(["setActiveView", "pull-requests"]);
    expect(harness.state.activeView).toBe("pull-requests");
    expect(app.focused()).toBe("t3-sidebar-view-switcher/list");
    expect(sidebarText(app, 44)).toContain("[← Back]");
    expect(sidebarText(app, 44)).not.toContain("[⚙]");

    // With a single Back button there is nothing to cycle through.
    app.press("right");
    expect(harness.state.activeView).toBe("pull-requests");

    clickSidebarText(app, "[← Back]");
    expect(harness.state.activeView).toBe("threads");
    clickSidebarText(app, "[▤]");
    expect(harness.state.activeView).toBe("usage");
    clickSidebarText(app, "[← Back]");
    expect(harness.state.activeView).toBe("threads");
    expect(harness.calls).toContainEqual(["setActiveView", "threads"]);
  });

  test("keeps all bottom icon buttons visible when the sidebar is 36 columns wide", () => {
    const icons = uiIcons();
    const harness = createV2Harness({ sidebarWidth: 36 });
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });
    const sidebar = sidebarText(app, 36);
    for (const icon of ["⚙", icons.pullRequest, "◎", "▤"]) expect(sidebar).toContain(`[${icon}]`);
  });

  test("fits all bottom icon buttons cleanly at narrow sidebar widths", () => {
    const icons = uiIcons();
    const harness = createV2Harness({ sidebarWidth: 27 });
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });
    const sidebar = sidebarText(app, 27);
    for (const icon of ["⚙", icons.pullRequest, "◎", "▤"]) expect(sidebar).toContain(`[${icon}]`);
  });
});

describe("sidebar v2 project tree behavior", () => {
  test("collapses and expands projects by click and Space", () => {
    const harness = createV2Harness();
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });

    clickSidebarText(app, "t3code");
    expect(sidebarText(app)).toContain("▸ t3code");
    expect(sidebarText(app)).not.toContain("Implement TUI");
    expect(sidebarText(app)).not.toContain("Fix diff renderer");

    clickSidebarText(app, "t3code");
    expect(sidebarText(app)).toContain("▾ t3code");
    expect(sidebarText(app)).toContain("Implement TUI");

    clickSidebarText(app, "Implement TUI");
    app.press("home");
    app.press(" ");
    expect(sidebarText(app)).toContain("▸ t3code");
    expect(sidebarText(app)).not.toContain("Implement TUI");
    app.press(" ");
    expect(sidebarText(app)).toContain("▾ t3code");
    expect(sidebarText(app)).toContain("Implement TUI");
  });

  test("sorts pinned threads first with a star badge and toggles pin with p", () => {
    const base = createBaseState();
    const harness = createV2Harness({
      threads: base.threads.map((thread) => {
        if (thread.id === "t1") return { ...thread, updatedAt: "2026-12-04T00:00:00.000Z" };
        if (thread.id === "t2") {
          return { ...thread, pinned: true, updatedAt: "2026-12-01T00:00:00.000Z" };
        }
        return thread;
      }),
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });
    const sidebar = sidebarText(app);
    expect(sidebar.indexOf("Fix diff renderer")).toBeLessThan(sidebar.indexOf("Implement TUI"));
    expect(sidebarRow(app, "Fix diff renderer")).toContain("★");

    clickSidebarText(app, "Implement TUI");
    app.press("p");
    expect(harness.calls).toContainEqual(["pinThread", "t1", true]);
    expect(sidebarRow(app, "Implement TUI")).toContain("★");

    clickSidebarText(app, "Fix diff renderer");
    app.press("p");
    expect(harness.calls).toContainEqual(["pinThread", "t2", false]);
  });

  test("has no archived-visibility or sort-mode keys: a and s are inert and no sort indicator is drawn", () => {
    const base = createBaseState();
    const harness = createV2Harness({
      projects: base.projects.map((project) =>
        project.id === "p1" ? { ...project, threadIds: ["t1", "t2"] } : project,
      ),
      threads: [
        makeThread("t1", "Zulu", { status: "working", updatedAt: "2026-12-01T00:00:00.000Z" }),
        makeThread("t2", "Alpha", { status: "idle", updatedAt: "2026-12-04T00:00:00.000Z" }),
        makeThread("t3", "Archived one", { archived: true }),
        ...base.threads.filter((thread) => thread.projectId !== "p1"),
      ],
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });
    const before = sidebarText(app);
    expect(before).not.toContain("Archived one");

    clickSidebarText(app, "Alpha");
    app.press("a");
    app.press("s");
    app.press("s");
    const after = sidebarText(app);
    expect(after).not.toContain("Archived one");
    expect(after).not.toContain("all · status");
    expect(after).not.toContain("status");
    const order = (text: string) => text.indexOf("Zulu") < text.indexOf("Alpha");
    expect(order(after)).toBe(order(before));
  });
});

describe("sidebar v2 thread status indicators", () => {
  test("renders upstream listStatus and unseen completion badges with legacy fallback", () => {
    const base = createBaseState();
    const threads = [
      makeThread("t-preparing", "Prep", { status: "working", listStatus: "preparing" }),
      makeThread("t-working", "Work", { status: "working", listStatus: "working" }),
      makeThread("t-approval", "Approve", { status: "waiting_approval", listStatus: "approval" }),
      makeThread("t-input", "Input", { status: "waiting_input", listStatus: "input" }),
      makeThread("t-request", "Request", { status: "waiting_input", listStatus: "request" }),
      makeThread("t-failed", "Failed", { status: "error", listStatus: "failed" }),
      makeThread("t-limited", "Limited", { status: "error", listStatus: "limited" }),
      makeThread("t-ready", "Ready", { listStatus: "ready", unseenCompletion: true }),
      makeThread("t-settled", "Settled", { status: "settled" }),
      makeThread("t-idle", "Idle", { status: "idle" }),
    ];
    const harness = createV2Harness({
      projects: [{ ...base.projects[0]!, threadIds: threads.map((thread) => thread.id) }],
      threads,
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 34 });

    expect(sidebarRow(app, "Prep")).toContain("● Working");
    expect(sidebarRow(app, "Work")).toContain("● Working");
    expect(sidebarRow(app, "Approve")).toContain("! Approval");
    expect(sidebarRow(app, "Input")).toContain("◉ Input");
    expect(sidebarRow(app, "Request")).toContain("◉ Request");
    expect(sidebarRow(app, "Failed")).toContain("● Failed");
    expect(sidebarRow(app, "Limited")).toContain("● Limited");
    expect(sidebarRow(app, "Ready")).toContain("✓ Done");
    expect(sidebarRow(app, "Settled")).not.toContain("✓ Done");
    expect(sidebarRow(app, "Idle")).not.toContain("✓ Done");
  });
});

describe("sidebar v2 thread actions", () => {
  test("uses direct hotkeys p/e/x for pin, settle, and archive", () => {
    const harness = createV2Harness();
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });

    clickSidebarText(app, "Implement TUI");
    app.press("p");
    app.press("e");
    app.press("x");
    expect(harness.calls).toContainEqual(["pinThread", "t1", true]);
    expect(harness.calls).toContainEqual(["settleThread", "t1", true]);
    expect(harness.calls).toContainEqual(["archiveThread", "t1", true]);
    // Archived threads are hidden and there is no `a` key to bring them back.
    app.press("a");
    expect(sidebarText(app)).not.toContain("Implement TUI");
  });

  test("asks for unpin confirmation only when the thread is already pinned", () => {
    const harness = createV2Harness();
    harness.actions.confirmThreadOperation = (...args) => {
      harness.calls.push(["confirmThreadOperation", ...args]);
    };
    const settings = { confirmThreadUnpin: true };
    const runPinItem = (thread: ThreadSummary) =>
      buildSidebarThreadMenuItems(thread, harness.actions, settings).find((item) => item.id === "pin")?.run();

    harness.calls.length = 0;
    runPinItem(makeThread("pinned", "Pinned", { pinned: true }));
    expect(harness.calls).toEqual([["confirmThreadOperation", "pinned", "unpin"]]);

    harness.calls.length = 0;
    runPinItem(makeThread("unpinned", "Unpinned", { pinned: false }));
    expect(harness.calls).toEqual([["pinThread", "unpinned", true]]);
  });

  test("opens the action menu with m (web order, no hotkeys) and executes items by click or keyboard", () => {
    const harness = createV2Harness();
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });
    const clickMenu = (label: string) => {
      const hit = app.find(label);
      expect(hit).not.toBeNull();
      app.click(hit!.x, hit!.y);
    };

    clickSidebarText(app, "Implement TUI");
    app.press("m");
    expect(app.focused()).toBe("t3-sidebar-thread-menu/content");
    const menu = screenText(app);
    for (const label of ["Pin thread", "Settle thread", "Regenerate", "Archive thread", "Delete"]) {
      expect(menu).toContain(label);
    }
    expect(menu).not.toContain("Delete thread");
    expect(menu).not.toContain("Unarchive");

    // The menu opens on the first enabled item ("New thread on <branch>"); Enter runs it.
    app.press("enter");
    expect(harness.calls).toContainEqual(["createThread", "p1"]);
    expect(app.focused()).toBe("t3-sidebar-list/content");

    app.press("m");
    clickMenu("Pin thread");
    expect(harness.calls).toContainEqual(["pinThread", "t1", true]);

    app.press("m");
    clickMenu("Regenerate");
    expect(harness.calls).toContainEqual(["regenerateThreadTitle", "t1"]);

    app.press("m");
    clickMenu("Settle thread");
    expect(harness.calls).toContainEqual(["settleThread", "t1", true]);

    clickSidebarText(app, "Fix diff renderer");
    app.press("m");
    clickMenu("Archive thread");
    expect(harness.calls).toContainEqual(["archiveThread", "t2", true]);

    clickSidebarText(app, "Landing page copy");
    app.press("m");
    app.press("end");
    app.press("enter");
    expect(harness.calls).toContainEqual(["deleteThread", "t3"]);
  });

  test("opens the action menu with dot and right-click, and executes items by mouse", () => {
    const harness = createV2Harness();
    const app = createUiTestApp(harness, { columns: 100, rows: 28 });

    clickSidebarText(app, "Implement TUI");
    app.press(".");
    expect(screenText(app)).toContain("Pin thread");
    app.press("escape");
    expect(screenText(app)).not.toContain("Pin thread");
    expect(app.focused()).toBe("t3-sidebar-list/content");

    rightClickSidebarText(app, "Fix diff renderer");
    expect(app.focused()).toBe("t3-sidebar-thread-menu/content");
    expect(screenText(app)).toContain("Archive thread");
    const archive = app.find("Archive thread");
    expect(archive).not.toBeNull();
    app.click(archive!.x, archive!.y);
    expect(harness.calls).toContainEqual(["archiveThread", "t2", true]);
    expect(app.focused()).toBe("t3-sidebar-list/content");
  });
});
