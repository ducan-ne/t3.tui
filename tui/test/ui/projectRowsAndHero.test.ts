/**
 * Project rows, the scope popover, clone lines and the no-projects hero: the keyboard and mouse ways to the actions web
 * has on them (`Sidebar.tsx` project folder menu, `SidebarProjectScopeMenu`, `ProjectPinButton`,
 * `ProjectCloneToastCoordinator`, `NoProjectsHero`). Actions are stubbed on the harness; each test asserts what the
 * user sees and the exact call.
 */
import { describe, expect, test } from "bun:test";

import { uiIcons } from "../../src/ui/icons.ts";
import type { TuiAppState, TuiProjectCloneRow } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type App = ReturnType<typeof createUiTestApp>;

function find(app: App, value: string, fromRow = 1): { x: number; y: number } {
  const rows = app.screen();
  for (let y = fromRow; y < rows.length; y += 1) {
    const x = (rows[y] ?? "").indexOf(value);
    if (x >= 0) return { x, y };
  }
  throw new Error(`"${value}" is not on screen:\n${rows.join("\n")}`);
}

function click(app: App, value: string, fromRow = 1): void {
  const at = find(app, value, fromRow);
  app.click(at.x, at.y);
}

function projectHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = createHarness({ sidebarWidth: 44, activeView: "threads", ...initial });
  const record = (name: string, ...args: unknown[]) => void harness.calls.push([name, ...args]);
  harness.actions.setActiveView = (view) => record("setActiveView", view);
  harness.actions.pinProject = (projectId, pinned) => record("pinProject", projectId, pinned);
  harness.actions.openProjectSettings = (projectId) => record("openProjectSettings", projectId);
  harness.actions.openDraftThread = (projectId: string) => record("openDraftThread", projectId);
  harness.actions.copyToClipboard = () => undefined;
  return harness;
}

const withPin = (pinned: boolean, canPin = true): Partial<TuiAppState> => {
  const base = createHarness().state;
  return { projects: base.projects.map((project) => ({ ...project, pinned, canPin })) };
};

describe("the project menu from the keyboard (Sidebar.tsx handleProjectFolderContextMenu)", () => {
  test("m and . on a focused project row open the project menu, as they open the thread menu on a thread row", () => {
    const harness = projectHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    click(app, "t3code");
    // The click toggled the folder; the row stays the highlighted one.
    app.press("m");
    expect(app.focused()).toBe("t3-sidebar-thread-menu/content");
    const menu = screenText(app);
    for (const label of ["New thread", "Copy path", "Project settings"]) expect(menu).toContain(label);
    app.press("escape");
    expect(app.focused()).toBe("t3-sidebar-list/content");

    app.press(".");
    expect(screenText(app)).toContain("Project settings");
  });

  test("the menu's Project settings runs openProjectSettings for that project, and Pin project needs canPin", () => {
    const harness = projectHarness(withPin(false));
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    click(app, "t3code");
    app.press("m");
    expect(screenText(app)).toContain("Pin project");
    click(app, "Project settings");
    expect(harness.calls).toContainEqual(["openProjectSettings", "p1"]);

    const without = projectHarness(withPin(false, false));
    const other = createUiTestApp(without, { columns: 110, rows: 28 });
    click(other, "t3code");
    other.press("m");
    expect(screenText(other)).not.toContain("Pin project");
  });
});

describe("the scope popover from the keyboard (SidebarProjectScopeMenu)", () => {
  test("f opens the Projects popover with its search focused, and Escape returns to the list", () => {
    const harness = projectHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    click(app, "t3code");
    app.press("f");
    expect(app.focused()).toBe("t3-sidebar-project-scope-search/field");
    expect(screenText(app)).toContain("Search projects...");
    expect(screenText(app)).toContain("All projects");
    app.press("escape");
    expect(app.focused()).toBe("t3-sidebar-list/content");
    expect(screenText(app)).not.toContain("Search projects...");
  });

  test("Shift+Enter toggles the highlighted project into the scope without closing the popover (web's shift+click)", () => {
    const harness = projectHarness();
    harness.actions.toggleProjectScope = (key) => void harness.calls.push(["toggleProjectScope", key]);
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    click(app, "t3code");
    app.press("f");
    app.press("down");
    app.press("shift+enter");
    expect(harness.calls).toContainEqual(["toggleProjectScope", "env:p1"]);
    expect(screenText(app)).toContain("Search projects...");
  });

  test("a scoped sidebar names the projects in a chip that shows all projects again", () => {
    const harness = projectHarness({ activeProjectScope: new Set(["env:p1"]) });
    harness.actions.toggleProjectScope = () => {};
    harness.actions.clearProjectScope = () => void harness.calls.push(["clearProjectScope"]);
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    const chip = app.screen().findIndex((row) => row.slice(0, 40).includes("t3code ×"));
    // Right under the search field and its rule.
    expect(chip).toBe(app.screen().findIndex((row) => row.includes("Search")) + 2);
    app.click(app.screen()[chip]!.indexOf("t3code ×"), chip);
    expect(harness.calls).toContainEqual(["clearProjectScope"]);
  });

  test("f types into the sidebar search instead when the search field has focus", () => {
    const harness = projectHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    app.press("/");
    app.type("f");
    expect(screenText(app)).not.toContain("Search projects...");
  });
});

describe("pinning from the scope popover (ProjectPinButton, SidebarProjectScopeMenu)", () => {
  const pin = uiIcons().pin;

  function open(initial: Partial<TuiAppState>) {
    const harness = projectHarness(initial);
    const app = createUiTestApp(harness, { columns: 110, rows: 28, shortcuts: true });
    click(app, "t3code");
    app.press("f");
    return { harness, app };
  }

  /** The popover row of a project: its checkbox, icon and title (the sidebar's own row has no checkbox). */
  function popoverRow(app: App, title: string): { y: number; line: string } {
    const rows = app.screen();
    const y = rows.findIndex((line) => line.includes("[ ]") && line.includes(title));
    if (y < 0) throw new Error(`no popover row for ${title}:\n${rows.join("\n")}`);
    return { y, line: rows[y] ?? "" };
  }

  test("a pinned project always shows its pin, an unpinned one only on the highlighted row", () => {
    const { app } = open(withPin(false));
    // "All projects" is highlighted first, so no project row shows a pin yet.
    expect(popoverRow(app, "t3code").line).not.toContain(pin);
    app.press("down");
    expect(popoverRow(app, "t3code").line).toContain(pin);
    expect(popoverRow(app, "website").line).not.toContain(pin);

    const pinned = open(withPin(true));
    expect(popoverRow(pinned.app, "t3code").line).toContain(pin);
    expect(popoverRow(pinned.app, "website").line).toContain(pin);
  });

  test("a right-click on a project row closes the popover and opens that project's settings (the row's onContextMenu)", () => {
    const { harness, app } = open(withPin(false));
    const row = popoverRow(app, "website");
    const x = row.line.indexOf("website");
    app.input(`\x1b[<2;${x + 1};${row.y + 1}M\x1b[<2;${x + 1};${row.y + 1}m`);
    expect(harness.calls).toContainEqual(["openProjectSettings", "p2"]);
    expect(screenText(app)).not.toContain("Search projects...");
    expect(app.focused()).not.toBe("t3-sidebar-thread-menu/content");
  });

  test("clicking the pin sends pinProject for that project and keeps the popover open; a pinned one unpins", () => {
    const { harness, app } = open(withPin(false));
    app.press("down");
    const row = popoverRow(app, "t3code");
    app.click(row.line.lastIndexOf(pin), row.y);
    expect(harness.calls).toContainEqual(["pinProject", "p1", true]);
    expect(screenText(app)).toContain("Search projects...");

    const pinned = open(withPin(true));
    const pinnedRow = popoverRow(pinned.app, "website");
    pinned.app.click(pinnedRow.line.lastIndexOf(pin), pinnedRow.y);
    expect(pinned.harness.calls).toContainEqual(["pinProject", "p2", false]);
  });

  test("the thread.pin chord pins the highlighted project, even with the search focused (isProjectPinShortcut)", () => {
    const { harness, app } = open(withPin(false));
    app.press("down");
    app.press("alt+p");
    expect(harness.calls).toContainEqual(["pinProject", "p1", true]);
    expect(harness.calls.filter(([name]) => name === "pinThread")).toEqual([]);
  });

  test("on 'All projects', or where pinning is not allowed, the chord pins nothing in the popover", () => {
    const first = open(withPin(false));
    first.app.press("alt+p");
    expect(first.harness.calls.filter(([name]) => name === "pinProject")).toEqual([]);

    const denied = open(withPin(false, false));
    denied.app.press("down");
    expect(popoverRow(denied.app, "t3code").line).not.toContain(pin);
    denied.app.press("alt+p");
    expect(denied.harness.calls.filter(([name]) => name === "pinProject")).toEqual([]);
  });

  test("the settings button on a row opens that project's settings", () => {
    const { harness, app } = open(withPin(false));
    app.press("down");
    const row = popoverRow(app, "t3code");
    app.click(row.line.lastIndexOf(uiIcons().settings), row.y);
    expect(harness.calls).toContainEqual(["openProjectSettings", "p1"]);
  });
});

const clone = (extra: Partial<TuiProjectCloneRow>): TuiProjectCloneRow => ({
  environmentId: "env", projectId: "clone-1", phase: "running", startedAt: "2026-12-12T10:00:00.000Z",
  title: "Cloning acme/repo", description: "Receiving objects · 40%", destinationPath: "/work/acme/repo", ...extra,
});

describe("clone lines in the sidebar (ProjectCloneToastCoordinator)", () => {
  function withClones(rows: readonly TuiProjectCloneRow[]) {
    const harness = projectHarness({ projectClones: rows });
    harness.actions.cancelProjectClone = (row) => void harness.calls.push(["cancelProjectClone", row.environmentId, row.projectId]);
    harness.actions.retryProjectClone = (row) => void harness.calls.push(["retryProjectClone", row.environmentId, row.projectId]);
    harness.actions.removeClonedProject = async (row) => {
      harness.calls.push(["removeClonedProject", row.environmentId, row.projectId]);
      return true;
    };
    return { harness, app: createUiTestApp(harness, { columns: 110, rows: 28 }) };
  }

  test("a running clone is one line with its progress and a [Cancel] that sends cancelProjectClone", () => {
    const { harness, app } = withClones([clone({})]);
    const text = screenText(app);
    expect(text).toContain("Cloning acme/repo");
    expect(text).toContain("[Cancel]");
    expect(text).not.toContain("[Retry]");
    click(app, "[Cancel]");
    expect(harness.calls).toContainEqual(["cancelProjectClone", "env", "clone-1"]);
  });

  test("a failed clone offers [Retry] and [Remove], which send retryProjectClone and removeClonedProject", () => {
    const { harness, app } = withClones([clone({ phase: "failed", title: "Failed to clone acme/repo", description: "fatal: not found" })]);
    const text = screenText(app);
    expect(text).toContain("Failed to clone acme/");
    expect(text).toContain("[Retry]");
    expect(text).toContain("[Remove]");
    expect(text).not.toContain("[Cancel]");
    click(app, "[Retry]");
    expect(harness.calls).toContainEqual(["retryProjectClone", "env", "clone-1"]);
    click(app, "[Remove]");
    expect(harness.calls).toContainEqual(["removeClonedProject", "env", "clone-1"]);
  });

  test("a cancelled clone offers the same [Retry] and [Remove]; a finished one has no line", () => {
    const cancelled = withClones([clone({ phase: "cancelled", title: "Cancelled cloning acme/repo" })]);
    expect(screenText(cancelled.app)).toContain("[Retry]");
    const done = withClones([clone({ phase: "done", title: "Cloned acme/repo" })]);
    expect(screenText(done.app)).not.toContain("Cloned acme/repo");
    expect(screenText(done.app)).not.toContain("[Cancel]");
  });

  test("each clone has its own line", () => {
    const { app } = withClones([clone({}), clone({ projectId: "clone-2", title: "Cloning acme/other" })]);
    const text = screenText(app);
    expect(text).toContain("Cloning acme/repo");
    expect(text).toContain("Cloning acme/other");
  });
});

describe("the no-projects hero (NoProjectsHero)", () => {
  const empty = (extra: Partial<TuiAppState> = {}) => {
    const harness = createHarness({ projects: [], threads: [], activeProjectId: null, activeThreadId: null, messages: [], ...extra });
    harness.actions.openAddProjectModal = () => void harness.calls.push(["openAddProjectModal"]);
    harness.actions.startScratchThread = async (environmentId) => void harness.calls.push(["startScratchThread", environmentId ?? null]);
    return harness;
  };

  test("offers [Start without a project] beside [+ Add project] when an environment has a scratch folder, and starts it", () => {
    const harness = empty();
    harness.actions.scratchEnvironmentId = () => "env";
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    const text = screenText(app);
    expect(text).toContain("What should we work on?");
    expect(text).toContain("Add a project, or start without one.");
    expect(text).toContain("[+ Add project]");
    click(app, "[Start without a project]");
    expect(harness.calls).toContainEqual(["startScratchThread", "env"]);
  });

  test("without a scratch folder it only offers to add a project, and says so", () => {
    const harness = empty();
    harness.actions.scratchEnvironmentId = () => null;
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    const text = screenText(app);
    expect(text).toContain("Add a project to start your first thread.");
    expect(text).not.toContain("Start without a project");
    click(app, "[+ Add project]");
    expect(harness.calls).toContainEqual(["openAddProjectModal"]);
  });
});
