import { describe, expect, test } from "bun:test";
import {
  clickSidebarText,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

function sidebarText(app: ReturnType<typeof mountParityApp>, columns = 36): string {
  return app
    .screen()
    .map((row) => row.slice(0, columns))
    .join("\n");
}

function sidebarRow(app: ReturnType<typeof mountParityApp>, text: string): string {
  const row = app.screen().find((line) => line.slice(0, 36).includes(text));
  expect(row, `missing sidebar row containing ${text}\n${screenText(app)}`).toBeDefined();
  return row ?? "";
}

describe("sidebar behavior parity", () => {
  test("groups threads under projects and shows every T3 thread activity status", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 140, rows: 30 });
    const sidebar = sidebarText(app);

    expect(sidebar).toContain("Projects & Threads");
    expect(sidebar).toContain("▾ t3code");
    expect(sidebar).toContain("▾ website");
    expect(sidebar).toContain("▾ fleet-ops");
    expect(sidebar.indexOf("▾ t3code")).toBeLessThan(sidebar.indexOf("Implement terminal"));
    expect(sidebar.indexOf("Implement terminal")).toBeLessThan(sidebar.indexOf("Fix approval"));
    expect(sidebar.indexOf("▾ website")).toBeLessThan(sidebar.indexOf("Answer deployment"));
    expect(sidebar.indexOf("▾ fleet-ops")).toBeLessThan(sidebar.indexOf("Repair flaky"));

    expect(sidebarRow(app, "Implement terminal")).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
    expect(sidebarRow(app, "Fix approval")).toContain("!");
    expect(sidebarRow(app, "Document keyboard")).toContain("○");
    expect(sidebarRow(app, "Answer deployment")).toContain("?");
    expect(sidebarRow(app, "Landing page")).toContain("✓");
    expect(sidebarRow(app, "Repair flaky")).toContain("✗");
  });

  test("switches threads and projects with mouse clicks", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    clickSidebarText(app, "Fix approval");
    expect(harness.state.activeProjectId).toBe("project-t3");
    expect(harness.state.activeThreadId).toBe("thread-approval");
    expect(harness.calls).toContainEqual(["selectThread", "thread-approval"]);
    expect(app.focused()).toBe("t3-sidebar-list/content");
    expect(screenText(app)).toContain("Fix approval prompt focus");

    clickSidebarText(app, "website");
    expect(harness.state.activeProjectId).toBe("project-web");
    expect(harness.state.activeThreadId).toBeNull();
    expect(harness.calls).toContainEqual(["selectProject", "project-web"]);
  });

  test("supports keyboard navigation and Enter selection in the project/thread tree", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    clickSidebarText(app, "t3code");
    expect(app.focused()).toBe("t3-sidebar-list/content");
    expect(harness.state.activeThreadId).toBeNull();

    app.press("down");
    app.press("down");
    app.press("enter");
    expect(harness.state.activeProjectId).toBe("project-t3");
    expect(harness.state.activeThreadId).toBe("thread-approval");
  });

  test("focuses / filter, narrows rows, highlights matches, and Enter selects the first result", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    clickSidebarText(app, "t3code");
    app.press("/");
    expect(app.focused()).toBe("t3-sidebar-filter/field");
    app.type("landing");

    const sidebar = sidebarText(app);
    expect(sidebar).toContain("website");
    expect(sidebar).toContain("Landing page");
    expect(sidebar).not.toContain("Implement terminal");
    expect(sidebar).not.toContain("Fix approval");
    expect(sidebar).not.toContain("fleet-ops");

    const match = app.find("Landing");
    expect(match).not.toBeNull();
    expect(app.cell(match!.x, match!.y).bold).toBe(true);

    app.press("enter");
    expect(harness.state.activeProjectId).toBe("project-web");
    expect(harness.state.activeThreadId).toBe("thread-settled");
    expect(app.focused()).toBe("t3-sidebar-list/content");
  });

  test("creates a new thread with n in the sidebar and Ctrl+N as a global shortcut", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(app.focused()).toBe("t3-composer/field");
    app.press("ctrl+n");
    expect(harness.calls).toContainEqual(["createThread", "project-t3"]);

    clickSidebarText(app, "t3code");
    app.press("n");
    expect(harness.calls.filter((call) => call[0] === "createThread")).toEqual([
      ["createThread", "project-t3"],
      ["createThread", "project-t3"],
    ]);
  });

  test("adapts to narrow terminals as an overlay and Ctrl+B hides/restores the sidebar", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 110, rows: 24 });
    expect(screenText(app)).toContain("Projects & Threads");

    app.resize(58, 20);
    expect(screenText(app)).toContain("Projects & Threads");
    expect(screenText(app)).toContain("Implement terminal");

    app.press("ctrl+b");
    expect(harness.state.sidebarVisible).toBe(false);
    expect(screenText(app)).not.toContain("Projects & Threads");
    expect(screenText(app)).toContain("Thread");

    app.press("ctrl+b");
    expect(harness.state.sidebarVisible).toBe(true);
    expect(screenText(app)).toContain("Projects & Threads");
  });
});
