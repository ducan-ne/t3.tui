/**
 * Dragging in the sidebar (`components/Sidebar.tsx` thread drag, `startActionSweep`; `sidebar/SidebarThreadRow.tsx`
 * `handleActionPointerDown`): mouse drags through the real key routing, the marks they draw, and the exact action
 * each release calls. The keyboard form is `alt+up` / `alt+down` on the focused row.
 */
import { describe, expect, test } from "bun:test";

import { deriveSidebarModel, type SidebarRawProject, type SidebarRawThread } from "../../src/state/sidebarProjection.ts";
import { sidebarThreadQuickActionRects } from "../../src/ui/sidebarRow.ts";
import { dragMarkFor, dropInput, sweepThreadIds, withDragBoundaries, type SidebarDrag } from "../../src/ui/sidebarDrag.ts";
import { flattenSidebarModelEntries, type SidebarEntry } from "../../src/ui/sidebar.ts";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/t3-bridge/index.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";
const STAMPED = "2026-01-02T00:00:00.000Z";

function rawThread(id: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env", id, projectId: "p1", title: id,
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null, latestRun: null, runtime: null,
    latestUserMessageAt: null, latestUserAuthoredMessageAt: null, hasPendingApprovals: false, hasPendingUserInput: false,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null, itemCount: 0,
    visibleItemCount: 0, createdAt: BASE, updatedAt: BASE, archivedAt: null, settledOverride: "active", settledAt: null,
    unsettledAt: BASE, snoozedUntil: null, snoozedAt: null, pinnedAt: null, pinOrderKey: null, activeOrderKey: null,
    pullRequests: [], deletedAt: null, source: null, ...overrides,
  } as unknown as SidebarRawThread;
}

const project = { id: "p1", environmentId: "env", title: "Repo", workspaceRoot: "/work/repo", repositoryIdentity: null, defaultModelSelection: null, scripts: [], pinnedAt: null, archivedAt: null, createdAt: BASE, updatedAt: BASE } as unknown as SidebarRawProject;

/** Two pinned and three active threads, one snoozed, one settled. */
const THREADS = [
  rawThread("pin-one", { pinnedAt: BASE, pinOrderKey: "ff" }),
  rawThread("pin-two", { pinnedAt: BASE, pinOrderKey: "kk" }),
  // The inbox lists an arranged Active key once the server stamped it (`activeOrderAt`).
  rawThread("act-one", { activeOrderKey: "ff", activeOrderAt: STAMPED }),
  rawThread("act-two", { activeOrderKey: "kk", activeOrderAt: STAMPED }),
  rawThread("act-three", { activeOrderKey: "pq", activeOrderAt: STAMPED }),
  rawThread("snz", { snoozedUntil: FUTURE, snoozedAt: BASE }),
  rawThread("stl", { settledOverride: "settled", settledAt: BASE }),
];

function inboxEntries(threads = THREADS): SidebarEntry[] {
  const state = { ...createHarness().state, projects: [], threads: [], rawProjects: [project], rawThreadShells: threads, clientSettings: DEFAULT_CLIENT_SETTINGS } as TuiAppState;
  return flattenSidebarModelEntries(deriveSidebarModel(state, { inboxMode: true, settledShelfExpanded: true, snoozedShelfExpanded: true }), { expandAll: true });
}

const key = (id: string) => `env:${id}`;

describe("the list a drop is planned against (dropInput, web's sidebarListItems)", () => {
  const ids = (items: readonly { kind: string; key?: string; marker?: string }[]) => items.map((item) => (item.kind === "marker" ? `marker:${item.marker}` : item.key));

  test("markers and rows in web's order: pinned, divider, placeholder, active, shelves with rows, settled", () => {
    const { items, groups } = dropInput(inboxEntries());
    expect(ids(items)).toEqual([
      "marker:pinned-header", key("pin-one"), key("pin-two"), "marker:pinned-divider", "marker:active-placeholder",
      key("act-one"), key("act-two"), key("act-three"),
      "marker:snoozed-header", key("snz"), "marker:settled-header", "marker:settled-placeholder", key("stl"),
    ]);
    expect(items.filter((item) => item.kind === "thread").map((item) => (item as { section: string }).section)).toEqual(["pinned", "pinned", "active", "active", "active", "snoozed", "settled"]);
    expect(groups.size).toBe(0);
  });

  test("a group's heading leads all of its members, the ones the list folds away marked hidden", () => {
    const group = { id: "g", name: "G" };
    const threads = THREADS.map((thread) => (["act-two", "act-three"].includes(String(thread.id)) ? ({ ...thread, group } as SidebarRawThread) : thread));
    const state = { ...createHarness().state, projects: [], threads: [], rawProjects: [project], rawThreadShells: threads, clientSettings: DEFAULT_CLIENT_SETTINGS } as TuiAppState;
    const entries = flattenSidebarModelEntries(deriveSidebarModel(state, { inboxMode: true }), { toggledGroupKeys: new Set(["g"]), activeThreadId: "act-two" });
    expect(entries.map((entry) => entry.value)).toContain("group:active:g");
    expect(entries.map((entry) => entry.value)).not.toContain("thread:act-three");
    const { items, groups } = dropInput(entries);
    expect(items.filter((item) => item.kind !== "marker" && item.section === "active")).toEqual([
      { kind: "group", key: "group:active:g", section: "active", group: "g", collapsed: true },
      { kind: "thread", key: key("act-two"), section: "active", group: "g" },
      { kind: "thread", key: key("act-three"), section: "active", group: "g", hidden: true },
      { kind: "thread", key: key("act-one"), section: "active" },
    ]);
    expect(groups.get("g")).toEqual(group);
  });
});

describe("the drag shows web's boundaries, placeholders and verb (SidebarDragBoundary, resolveSidebarDropVerb)", () => {
  const entries = inboxEntries();
  const started = (source: string, over: string | null): SidebarDrag => ({ kind: "reorder", source: `thread:${source}`, over, started: true });
  const verbOn = (source: string, over: string) => dragMarkFor(started(source, over), entries, `thread:${source}`)?.verb ?? null;

  test("the dragged row names the verb of the section it would land in: Pin, Unpin, Un-settle, Wake, Settle; a reorder names none", () => {
    expect(verbOn("act-two", `thread:pin-one`)).toBe("Pin");
    expect(verbOn("pin-one", `thread:act-two`)).toBe("Unpin");
    expect(verbOn("stl", `thread:act-two`)).toBe("Un-settle");
    expect(verbOn("snz", `thread:act-two`)).toBe("Wake");
    expect(verbOn("act-one", "section:settled")).toBe("Settle");
    expect(verbOn("act-one", `thread:act-three`)).toBeNull();
    // Working and Snoozed take no drops.
    expect(verbOn("act-one", "section:snoozed")).toBeNull();
  });

  test("the Pinned and Active boundaries appear only while a drag is on, and the section the drop lands in lights up", () => {
    const values = (list: readonly SidebarEntry[]) => list.map((entry) => entry.value);
    expect(values(withDragBoundaries(entries, null))).toEqual(values(entries));
    expect(values(withDragBoundaries(entries, { kind: "reorder", source: "thread:act-one", over: null, started: false }))).toEqual(values(entries));
    const shown = withDragBoundaries(entries, started("act-one", "thread:pin-one"));
    expect(values(shown).slice(0, 4)).toEqual(["drag:pinned-header", "thread:pin-one", "thread:pin-two", "drag:pinned-divider"]);
    const drag = started("act-one", "thread:pin-one");
    expect(dragMarkFor(drag, shown, "drag:pinned-header")).toMatchObject({ highlight: true });
    expect(dragMarkFor(drag, shown, "drag:pinned-divider")).toBeNull();
    expect(dragMarkFor(drag, shown, "thread:pin-one")).toMatchObject({ target: true });
  });

  test("an Active section the drag would leave empty shows its placeholder; so does an empty Settled", () => {
    const only = inboxEntries([rawThread("solo", { activeOrderKey: "ff", activeOrderAt: STAMPED })]);
    const values = (list: readonly SidebarEntry[]) => list.map((entry) => entry.value);
    expect(values(withDragBoundaries(only, started("solo", null)))).toContain("drag:active-placeholder");
    expect(values(withDragBoundaries(only, started("solo", null)))).toContain("drag:settled-placeholder");
    expect(values(withDragBoundaries(entries, started("act-one", null)))).not.toContain("drag:active-placeholder");
  });
});

describe("what a sweep covers (resolveSidebarSweepKeys)", () => {
  const entries = inboxEntries();
  test("the rows from the pressed one to the last one passed, in either direction, within the pressed row's section", () => {
    expect(sweepThreadIds(entries, "thread:act-one", "thread:act-three")).toEqual(["act-one", "act-two", "act-three"]);
    expect(sweepThreadIds(entries, "thread:act-three", "thread:act-two")).toEqual(["act-two", "act-three"]);
    // The pinned rows between are not in the pressed row's section.
    expect(sweepThreadIds(entries, "thread:act-two", "thread:pin-one")).toEqual(["act-one", "act-two"]);
  });
});

// -- Through the real key routing ---------------------------------------------------------------------------------

type App = ReturnType<typeof createUiTestApp>;
const press = (app: App, x: number, y: number) => app.input(`\x1b[<0;${x + 1};${y + 1}M`);
const dragTo = (app: App, x: number, y: number) => app.input(`\x1b[<32;${x + 1};${y + 1}M`);
const release = (app: App, x: number, y: number) => app.input(`\x1b[<0;${x + 1};${y + 1}m`);
const hover = (app: App, x: number, y: number) => {
  app.input(`\x1b[<35;${x + 1};${y + 1}M`);
  // A bare pointer move paints nothing by itself.
  app.frame.redraw();
  app.settle();
};

function locate(app: App, value: string): { x: number; y: number } {
  const rows = app.screen();
  for (let y = 1; y < rows.length; y += 1) {
    const x = (rows[y] ?? "").slice(0, 44).indexOf(value);
    if (x >= 0) return { x, y };
  }
  throw new Error(`sidebar text not visible: ${value}\n${rows.join("\n")}`);
}

function mount(overrides: Partial<TuiAppState> = {}, options: { readonly draggable?: (threadId: string) => boolean } = {}) {
  const harness: UiHarness = createHarness({
    ...createHarness().state,
    projects: [], threads: [], activeProjectId: null, activeThreadId: null, sidebarWidth: 44,
    rawProjects: [project], rawThreadShells: THREADS, clientSettings: DEFAULT_CLIENT_SETTINGS,
    environments: [{ environmentId: "env", label: "Env", phase: "connected" }],
    ...overrides,
  });
  const record = (name: string) => (...args: unknown[]) => void harness.calls.push([name, ...args]);
  for (const name of ["dropThread", "moveThread", "sweepThreads", "settleThread", "unsnoozeThread"] as const) Reflect.set(harness.actions, name, record(name));
  Reflect.set(harness.actions, "isThreadDraggable", options.draggable ?? (() => true));
  const app = createUiTestApp(harness, { columns: 120, rows: 48, shortcuts: true });
  const calls = (name: string) => harness.calls.filter((call) => call[0] === name).map((call) => call.slice(1));
  return { app, harness, calls };
}

/**
 * Presses `from`, moves over `over`, and returns where `over` is once the boundaries a drag shows have moved the rows.
 * The pointer then rests on it, as a user's would.
 */
function dragOnto(app: App, from: string, over: string): { x: number; y: number } {
  const source = locate(app, from);
  // The first move starts the drag; the boundaries it shows then move the rows.
  const starter = locate(app, from === "act-two" ? "act-three" : "act-two");
  press(app, source.x, source.y);
  dragTo(app, starter.x, starter.y);
  const moved = locate(app, over);
  dragTo(app, moved.x, moved.y);
  return locate(app, over);
}

/** The sidebar's own columns: the chat pane draws its own bars. */
const sidebarText = (app: App) => app.screen().map((row) => row.slice(0, 44)).join("\n");

const dropRequestOf = (calls: (name: string) => unknown[][]) => calls("dropThread")[0]![0] as { activeKey: string; overId: string; items: { kind: string; key?: string; marker?: string }[] };

describe("dragging a thread row (Sidebar handleThreadDragEnd)", () => {
  test("pressing a row waits for the release to open the thread, as a click does; a drag onto another row never opens it", () => {
    const { app, calls } = mount();
    const row = locate(app, "act-two");
    press(app, row.x, row.y);
    expect(calls("selectThread")).toEqual([]);
    release(app, row.x, row.y);
    expect(calls("selectThread")).toEqual([["act-two"]]);
    const over = dragOnto(app, "act-two", "act-three");
    release(app, over.x, over.y);
    expect(calls("selectThread")).toEqual([["act-two"]]);
  });

  test("a drag shows the Pinned and Active boundaries as rows, marks the place under the pointer, and a reorder names no verb", () => {
    const { app } = mount();
    expect(sidebarText(app)).not.toContain("Pinned");
    const over = dragOnto(app, "act-three", "act-one");
    expect(sidebarText(app)).toContain("Pinned");
    expect(sidebarText(app)).toContain("Active");
    expect(app.cell(1, over.y).text).toBe("▌");
    for (const verb of ["Pin ", "Unpin", "Settle ", "Un-settle", "Wake"]) expect(sidebarText(app)).not.toContain(` ${verb}`);
  });

  test("the release calls actions.dropThread with web's list, the dragged row's key and the place's id", () => {
    const { app, calls } = mount();
    const over = dragOnto(app, "act-three", "act-one");
    release(app, over.x, over.y);
    expect(calls("dropThread")).toHaveLength(1);
    const request = dropRequestOf(calls);
    expect(request.activeKey).toBe("env:act-three");
    expect(request.overId).toBe("env:act-one");
    expect(request.items.map((item) => (item.kind === "marker" ? `marker:${item.marker}` : item.key))).toEqual([
      "marker:pinned-header", "env:pin-one", "env:pin-two", "marker:pinned-divider", "marker:active-placeholder",
      "env:act-one", "env:act-two", "env:act-three", "marker:snoozed-header", "env:snz", "marker:settled-header", "marker:settled-placeholder",
    ]);
    expect(sidebarText(app)).not.toContain("▌");
  });

  test("dragging an Active row over a Pinned row names Pin on the dragged row", () => {
    const { app, calls } = mount();
    const over = dragOnto(app, "act-one", "pin-two");
    const source = locate(app, "act-one");
    expect(app.screen()[source.y]).toContain(" Pin ");
    release(app, over.x, over.y);
    expect(dropRequestOf(calls).overId).toBe("env:pin-two");
  });

  test("dragging a thread onto the Settled heading names Settle on the dragged row and lights the heading", () => {
    const { app, calls } = mount();
    const over = dragOnto(app, "pin-one", "Settled");
    const source = locate(app, "pin-one");
    expect(app.screen()[source.y]).toContain(" Settle ");
    release(app, over.x, over.y);
    expect(dropRequestOf(calls).overId).toBe("sidebar-marker-settled-header");
  });

  test("a drop on the Active boundary is a drop on web's pinned-divider marker", () => {
    const { app, calls } = mount();
    const over = dragOnto(app, "pin-one", "Active");
    expect(app.screen()[locate(app, "pin-one").y]).toContain(" Unpin ");
    release(app, over.x, over.y);
    expect(dropRequestOf(calls).overId).toBe("sidebar-marker-pinned-divider");
  });

  test("released off the list, or cancelled with Escape, calls nothing and clears the marks", () => {
    const { app, calls } = mount();
    dragOnto(app, "act-one", "act-three");
    dragTo(app, 100, 10);
    release(app, 100, 10);
    expect(calls("dropThread")).toEqual([]);
    expect(sidebarText(app)).not.toContain("▌");
    const over = dragOnto(app, "act-one", "act-three");
    app.press("escape");
    release(app, over.x, over.y);
    expect(calls("dropThread")).toEqual([]);
  });

  test("a row that does not drag (resolveSidebarReorderableThreadKeys, or a pending drop) stays a click", () => {
    const { app, calls } = mount({}, { draggable: (threadId) => threadId !== "act-one" });
    const row = locate(app, "act-one");
    press(app, row.x, row.y);
    expect(calls("selectThread")).toEqual([["act-one"]]);
    release(app, row.x, row.y);
    const other = locate(app, "act-three");
    dragTo(app, other.x, other.y);
    release(app, other.x, other.y);
    expect(calls("dropThread")).toEqual([]);
  });
});

describe("alt+up and alt+down on the focused row (Sidebar's move up and move down)", () => {
  test("move the focused Active or Pinned thread one place", () => {
    const { app, calls } = mount({ activeThreadId: "act-two" });
    app.focus("t3-sidebar-list/content");
    app.press("alt+up");
    app.press("alt+down");
    expect(calls("moveThread")).toEqual([["act-two", "up"], ["act-two", "down"]]);
  });

  test("do nothing on a row that is not in Pinned or Active", () => {
    const { app, calls } = mount({ activeThreadId: "snz" });
    app.focus("t3-sidebar-list/content");
    app.press("alt+up");
    expect(calls("moveThread")).toEqual([]);
  });
});

describe("sweeping a quick action over rows (Sidebar startActionSweep)", () => {
  // A card's buttons sit on its first line, one above the title, right of the time. The jump labels draw over them, so
  // the button is found where the row lays it out.
  const top = (row: { y: number }) => row.y - 1;
  const settleButton = (_app: App, row: { y: number }) => {
    const thread = { id: "t", projectId: "p1", environmentId: "env", title: "t", status: "idle", updatedAt: BASE, unreadCount: 0 } as const;
    const settle = sidebarThreadQuickActionRects({ x: 1, y: top(row), columns: 42, rows: 3 }, thread, { snooze: false, settle: true, wake: false }).find((rect) => rect.id === "settle");
    if (settle === undefined) throw new Error("the row lays out no settle button");
    return settle.rect.x;
  };

  test("pressing Settle on a row and passing over others settles all of them, naming the verb on each", () => {
    const { app, calls } = mount();
    const first = locate(app, "act-one");
    hover(app, first.x, first.y);
    press(app, settleButton(app, first), top(first));
    const last = locate(app, "act-three");
    dragTo(app, last.x, last.y);
    const screen = app.screen();
    for (const title of ["act-one", "act-two", "act-three"]) expect(screen[locate(app, title).y]).toContain("Settle ");
    release(app, last.x, last.y);
    expect(calls("sweepThreads")).toEqual([["settle", ["act-one", "act-two", "act-three"], "active"]]);
    expect(calls("settleThread")).toEqual([]);
  });

  test("a press and release on the button without leaving the row is the plain click", () => {
    const { app, calls } = mount();
    const row = locate(app, "act-two");
    hover(app, row.x, row.y);
    const x = settleButton(app, row);
    press(app, x, top(row));
    expect(calls("settleThread")).toEqual([]);
    release(app, x, top(row));
    expect(calls("settleThread")).toEqual([["act-two", true]]);
    expect(calls("sweepThreads")).toEqual([]);
  });
});
