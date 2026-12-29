import { describe, expect, test } from "bun:test";

import type { ThreadSummary, TuiAppState } from "../../src/ui/types.ts";
import { createBaseState, createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type App = ReturnType<typeof createUiTestApp>;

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

function harnessWith(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = createHarness({
    sidebarWidth: 44,
    projects: createBaseState().projects.map((project) => ({ ...project, canPin: true })),
    ...initial,
  });
  const record = (name: string) => (...args: unknown[]) => {
    harness.calls.push([name, ...args]);
  };
  harness.actions.pinProject = record("pinProject") as never;
  harness.actions.openProjectSettings = record("openProjectSettings") as never;
  harness.actions.copyToClipboard = record("copyToClipboard") as never;
  harness.actions.snoozeThread = record("snoozeThread") as never;
  harness.actions.unsnoozeThread = record("unsnoozeThread") as never;
  harness.actions.settleThread = record("settleThread") as never;
  harness.actions.dismissWoke = record("dismissWoke") as never;
  return harness;
}

function sidebar(app: App, columns = 44): string {
  return app.screen().map((row) => row.slice(0, columns)).join("\n");
}

function locate(app: App, value: string): { x: number; y: number } {
  const rows = app.screen();
  for (let y = 1; y < rows.length; y += 1) {
    const x = (rows[y] ?? "").indexOf(value);
    if (x >= 0 && x < 44) return { x, y };
  }
  throw new Error(`sidebar text not visible: ${value}\n${screenText(app)}`);
}

function rightClick(app: App, x: number, y: number): void {
  app.input(`\x1b[<2;${x + 1};${y + 1}M\x1b[<2;${x + 1};${y + 1}m`);
}

function folderState(count: number, extra: Partial<TuiAppState> = {}): Partial<TuiAppState> {
  const base = createBaseState();
  const threads = Array.from({ length: count }, (_, index) =>
    makeThread(`f${index}`, `Folder thread ${index}`, { updatedAt: `2026-12-01T00:${String(59 - index).padStart(2, "0")}:00.000Z` }),
  );
  return {
    projects: [{ ...base.projects[0]!, threadIds: threads.map((thread) => thread.id) }],
    threads,
    activeProjectId: "p1",
    activeThreadId: null,
    ...extra,
  };
}

describe("sidebar project context menu", () => {
  test("right-clicking a project row offers New thread, Copy path, Pin project, Project settings", () => {
    const harness = harnessWith();
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const row = locate(app, "t3code");
    rightClick(app, row.x, row.y);

    const screen = screenText(app);
    for (const label of ["New thread", "Copy path", "Pin project", "Project settings"]) expect(screen).toContain(label);
    expect(screen).not.toContain("Archive thread");

    const settings = app.find("Project settings");
    app.click(settings!.x, settings!.y);
    expect(harness.calls).toContainEqual(["openProjectSettings", "p1"]);

    const again = locate(app, "t3code");
    rightClick(app, again.x, again.y);
    const pin = app.find("Pin project");
    app.click(pin!.x, pin!.y);
    expect(harness.calls).toContainEqual(["pinProject", "p1", true]);
  });

  test("Copy path copies the workspace root", () => {
    const harness = harnessWith();
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const row = locate(app, "t3code");
    rightClick(app, row.x, row.y);
    const copy = app.find("Copy path");
    app.click(copy!.x, copy!.y);
    const call = harness.calls.find(([name]) => name === "copyToClipboard");
    expect(call?.[1]).toBe("/work/t3code");
  });
});

function hover(app: App, x: number, y: number): void {
  app.input(`\x1b[<35;${x + 1};${y + 1}M`);
  app.frame.redraw();
  app.settle();
}

describe("sidebar folder affordances", () => {
  test("hides the folder [+] until the row is hovered", () => {
    const harness = harnessWith({ activeProjectId: null, activeThreadId: null });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const rowText = () => app.screen().find((line, y) => y >= 1 && line.slice(0, 44).includes("website"))?.slice(0, 44) ?? "";
    expect(rowText()).not.toContain("[+]");
    const row = locate(app, "website");
    hover(app, row.x, row.y);
    expect(rowText()).toContain("[+]");
  });
});

describe("sidebar empty states", () => {
  test("shows No projects yet with [Add project] when there are no projects", () => {
    const harness = harnessWith({ projects: [], threads: [], activeProjectId: null, activeThreadId: null });
    const added: number[] = [];
    harness.actions.openAddProjectModal = () => {
      added.push(1);
    };
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const text = sidebar(app);
    expect(text).toContain("No projects yet");
    const button = locate(app, "[Add project]");
    app.click(button.x, button.y);
    expect(added).toHaveLength(1);
  });
});

describe("sidebar search", () => {
  test("Escape clears a non-empty query and shows the web empty string for no matches", () => {
    const harness = harnessWith();
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const search = locate(app, "Search");
    app.click(search.x, search.y);
    app.type("zzzz-no-match");
    expect(sidebar(app)).toContain("zzzz-no-match");
    expect(sidebar(app)).toMatch(/No threads found|Searching thread messages…|No matching/);

    // Esc clears the query: the field keeps focus and lists it under Recent searches. A second Esc leaves the field.
    app.press("escape");
    expect(sidebar(app)).not.toContain("No threads found");
    expect(sidebar(app)).toContain("Clear search history");
    app.press("escape");
    expect(sidebar(app)).not.toContain("zzzz-no-match");
    expect(sidebar(app)).toContain("Implement TUI shell");
  });

  test("status words are not searchable", () => {
    const harness = harnessWith({
      threads: createBaseState().threads.map((thread) => (thread.id === "t1" ? { ...thread, status: "working" as const } : thread)),
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const search = locate(app, "Search");
    app.click(search.x, search.y);
    app.type("working");
    expect(sidebar(app)).not.toContain("Fix diff renderer");
  });
});

describe("sidebar thread row quick actions", () => {
  test("hovering a thread row reveals [◷] Snooze and [✓] Settle in the time slot without moving the title", () => {
    const harness = harnessWith();
    const opened: string[] = [];
    harness.actions.openSnoozeMenu = (threadId) => {
      opened.push(String(threadId));
    };
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const before = locate(app, "Fix diff renderer");
    expect(sidebar(app)).not.toContain("[◷]");
    hover(app, before.x, before.y);
    const after = locate(app, "Fix diff renderer");
    expect(after).toEqual(before);

    const snooze = app.find("[◷]");
    expect(snooze).not.toBeNull();
    app.click(snooze!.x, snooze!.y);
    expect(opened).toEqual(["t2"]);

    hover(app, before.x, before.y);
    const settle = app.find("[✓]");
    expect(settle).not.toBeNull();
    app.click(settle!.x, settle!.y);
    expect(harness.calls).toContainEqual(["settleThread", "t2", true]);
  });
});
