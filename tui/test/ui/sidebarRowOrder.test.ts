/**
 * The jump chords, thread traversal and Back / Forward as the sidebar's rows drive them: web's
 * `Sidebar.tsx` (`orderedRowKeys`, `resolveAdjacentThreadId`, `threadJumpIndexFromCommand`) and
 * `AppSidebarLayout` (`navigation.back` / `navigation.forward`), through real key routing.
 */
import { describe, expect, test } from "bun:test";

import type { SidebarDraftsHost } from "../../src/state/sidebarDrafts.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const draftHost = (draftId: string): SidebarDraftsHost => ({
  source: (state) => ({
    sessions: [{ draftId, projectId: "p2", environmentId: "env", branch: null, worktreePath: null, createdAt: "2026-01-01T00:00:00.000Z", initialPrompt: "", status: "active" }] as never,
    textOf: () => "draft text",
    attachmentCountOf: () => 0,
    viewOf: () => ({ draftId, projectId: "p2", environmentId: "env", projectTitle: "website", envMode: "local", branch: null, worktreePath: null }),
    projects: state.projects,
  }),
  discard: () => {},
});

function mounted(options: { drafts?: SidebarDraftsHost } = {}) {
  const harness: UiHarness = createHarness({ sidebarWidth: 44 });
  const record = (name: string) => (...args: unknown[]) => void harness.calls.push([name, ...args]);
  harness.actions.setActiveDraft = record("setActiveDraft") as never;
  harness.actions.navigateBack = record("navigateBack") as never;
  harness.actions.navigateForward = record("navigateForward") as never;
  const app = createUiTestApp(harness, {
    columns: 120, rows: 30, shortcuts: true,
    ...(options.drafts === undefined ? {} : { renderOptions: { sidebarDrafts: options.drafts } }),
  });
  const opened = () => harness.calls.filter((call) => call[0] === "selectThread" || call[0] === "setActiveDraft");
  return { harness, app, opened };
}

describe("thread.jump.N follows the sidebar's order across projects (Sidebar.tsx orderedRowKeys)", () => {
  test("the third chord opens the third listed thread even in another project than the open one", () => {
    const { app, opened } = mounted();
    // t1, t2 are in project p1 (open), t3 is in p2.
    app.press("ctrl+3");
    expect(opened()).toEqual([["selectThread", "t3"]]);
  });

  test("a chord past the last row does nothing", () => {
    const { app, opened } = mounted();
    app.press("ctrl+4");
    expect(opened()).toEqual([]);
  });

  test("drafts come first, so the first chord reopens the draft and the second the first thread", () => {
    const { app, opened, harness } = mounted({ drafts: draftHost("d1") });
    app.press("ctrl+1");
    app.press("ctrl+2");
    expect(opened()).toEqual([
      ["setActiveDraft", { draftId: "d1", projectId: "p2", environmentId: "env", projectTitle: "website", envMode: "local", branch: null, worktreePath: null }],
      ["selectThread", "t1"],
    ]);
    expect(harness.calls.some((call) => call[0] === "selectProject")).toBe(false);
  });
});

describe("thread.previous / thread.next (alt+shift+[ and alt+shift+])", () => {
  test("alt+} opens the next listed thread and alt+{ the previous one", () => {
    const { app, opened, harness } = mounted();
    app.press("alt+}");
    expect(opened()).toEqual([["selectThread", "t2"]]);
    harness.state = { ...harness.state, activeThreadId: "t2" };
    app.press("alt+{");
    expect(opened().at(-1)).toEqual(["selectThread", "t1"]);
    // t2 is followed by t3, which belongs to the other project: the order runs across projects.
    harness.state = { ...harness.state, activeThreadId: "t2" };
    app.press("alt+}");
    expect(opened().at(-1)).toEqual(["selectThread", "t3"]);
  });

  test("they wrap past either end of the list (resolveAdjacentThreadId)", () => {
    const { app, opened, harness } = mounted();
    app.press("alt+{");
    expect(opened()).toEqual([["selectThread", "t3"]]);
    harness.state = { ...harness.state, activeThreadId: "t3" };
    app.press("alt+}");
    expect(opened().at(-1)).toEqual(["selectThread", "t1"]);
  });

  test("with no thread open, next opens the first row and previous the last (a draft row first, when listed)", () => {
    const first = mounted();
    first.harness.state = { ...first.harness.state, activeThreadId: null };
    first.app.press("alt+}");
    expect(first.opened()).toEqual([["selectThread", "t1"]]);
    const last = mounted();
    last.harness.state = { ...last.harness.state, activeThreadId: null };
    last.app.press("alt+{");
    expect(last.opened()).toEqual([["selectThread", "t3"]]);
  });

  test("the previous chord from the first thread reaches the draft listed above it", () => {
    const { app, opened } = mounted({ drafts: draftHost("d1") });
    app.press("alt+{");
    expect(opened()).toEqual([["setActiveDraft", expect.objectContaining({ draftId: "d1" })]]);
  });

  test("alt+[ and alt+] no longer walk threads: they are Back and Forward", () => {
    const { app, harness, opened } = mounted();
    app.press("alt+[");
    app.press("alt+]");
    expect(harness.calls.filter((call) => call[0] === "navigateBack" || call[0] === "navigateForward")).toEqual([["navigateBack"], ["navigateForward"]]);
    expect(opened()).toEqual([]);
  });
});

describe("Go back and Go forward buttons (SidebarChrome HistoryNavigationButton)", () => {
  test("they sit in the sidebar's footer, dimmed with nowhere to go, and a press steps through the history", () => {
    const { app, harness } = mounted();
    harness.state = { ...harness.state, viewHistory: { canGoBack: true, canGoForward: false } };
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("[←]");
    const back = app.find("[←]");
    app.click(back!.x, back!.y);
    expect(harness.calls.filter((call) => call[0] === "navigateBack")).toHaveLength(1);
    const forward = app.find("[→]");
    expect(forward).not.toBeNull();
    app.click(forward!.x, forward!.y);
    // Forward has nowhere to go: the press does nothing.
    expect(harness.calls.filter((call) => call[0] === "navigateForward")).toHaveLength(0);
  });

  test("the T3 logo in the header returns home: the index, from any view (SidebarBrand links to /)", () => {
    const { app, harness } = mounted();
    harness.actions.openIndex = () => void harness.calls.push(["openIndex"]);
    harness.actions.setActiveView = (view) => void harness.calls.push(["setActiveView", view]);
    const logo = app.find("T3 Code");
    expect(logo).not.toBeNull();
    app.click(logo!.x, logo!.y);
    expect(harness.calls).toContainEqual(["setActiveView", "threads"]);
    expect(harness.calls).toContainEqual(["openIndex"]);
  });
});
