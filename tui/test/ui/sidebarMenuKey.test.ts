/**
 * The menu key on every sidebar row that has a menu in web (`lib/sidebarTree.ts`: ContextMenu or Shift+F10 opens
 * the focused row's menu): project rows, thread rows and draft rows (drafts are in sidebarDraftRows.test.ts).
 * Section headings have no menu in web, so the key does nothing on them.
 */
import { describe, expect, test } from "bun:test";

import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function mounted() {
  const harness: UiHarness = createHarness({ sidebarWidth: 44, projects: [
    { id: "p1", title: "t3code", workspaceRoot: "/work/t3code", environmentId: "env", threadIds: ["t1", "t2"] },
    { id: "p2", title: "website", environmentId: "env", threadIds: ["t3"] },
  ] });
  harness.actions.copyToClipboard = () => {};
  harness.actions.openProjectSettings = () => {};
  const app = createUiTestApp(harness, { columns: 120, rows: 30, shortcuts: true });
  return { harness, app };
}

describe("Shift+F10 opens the focused row's menu", () => {
  test("on a thread row", () => {
    const { app } = mounted();
    const row = app.find("Fix diff renderer");
    app.click(row!.x, row!.y);
    app.press("shift+f10");
    expect(screenText(app)).toContain("New thread on diff-fix");
  });

  test("on a project row", () => {
    const { app } = mounted();
    const row = app.find("website");
    app.click(row!.x, row!.y);
    app.press("shift+f10");
    expect(screenText(app)).toContain("Project settings");
    app.press("escape");
    expect(screenText(app)).not.toContain("Project settings");
  });

  test("the plain m and . keys still open it", () => {
    const { app } = mounted();
    const row = app.find("website");
    app.click(row!.x, row!.y);
    app.press("m");
    expect(screenText(app)).toContain("Project settings");
    app.press("escape");
    app.press(".");
    expect(screenText(app)).toContain("Project settings");
  });
});
