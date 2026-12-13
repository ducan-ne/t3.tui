/**
 * The sidebar's unsent-draft rows through the real sidebar UI: web's `SidebarDraftBlock` (`SidebarDraftRow`:
 * click, Enter and Space open, the discard button, ContextMenu / Shift+F10 and right-click open the menu with
 * copy, project settings and Discard draft) and the jump labels the rows share with threads (`jumpLabel`).
 */
import { describe, expect, test } from "bun:test";

import type { SidebarDraft, SidebarDraftsHost } from "../../src/state/sidebarDrafts.ts";
import { createBaseState, createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type App = ReturnType<typeof createUiTestApp>;

const view = (draftId: string, branch: string | null = null) => ({
  draftId, projectId: "p1", environmentId: "env", projectTitle: "t3code", envMode: "local" as const, branch, worktreePath: null,
});

const draft = (draftId: string, preview: string, extra: Partial<SidebarDraft> = {}): SidebarDraft => ({
  draftId, projectId: "p1", environmentId: "env", projectTitle: "t3code", createdAt: "2026-01-01T00:00:00.000Z", preview,
  workspacePath: "/work/t3code", branch: "feature/login", view: view(draftId, "feature/login"), ...extra,
});

function mounted(drafts: SidebarDraft[], extra: { columns?: number; rows?: number } = {}) {
  const harness: UiHarness = createHarness({ sidebarWidth: 44 });
  const discarded: string[] = [];
  const record = (name: string) => (...args: unknown[]) => void harness.calls.push([name, ...args]);
  harness.actions.setActiveDraft = record("setActiveDraft") as never;
  harness.actions.copyToClipboard = record("copyToClipboard") as never;
  harness.actions.openProjectSettings = record("openProjectSettings") as never;
  // What the app's stores give the sidebar (`createIntegratedRenderOptions` > `sidebarDrafts`).
  const host: SidebarDraftsHost = {
    source: (state) => ({
      sessions: drafts.map((entry) => ({
        draftId: entry.draftId, projectId: entry.projectId, environmentId: entry.environmentId, branch: entry.branch,
        worktreePath: null, createdAt: entry.createdAt, initialPrompt: "", status: "active",
      })) as never,
      textOf: (draftId) => drafts.find((entry) => entry.draftId === draftId)?.preview ?? "",
      attachmentCountOf: (draftId) => state.draftAttachmentCounts?.[draftId] ?? 0,
      viewOf: (session) => view(String(session.draftId), session.branch),
      projects: [{ id: "p1", environmentId: "env", title: "t3code", workspaceRoot: "/work/t3code" }],
    }),
    discard: (draftId) => void discarded.push(draftId),
  };
  const app = createUiTestApp(harness, {
    columns: extra.columns ?? 120,
    rows: extra.rows ?? 30,
    shortcuts: true,
    renderOptions: { sidebarDrafts: host },
  });
  return { harness, app, discarded };
}

const sidebar = (app: App) => app.screen().map((row) => row.slice(0, 44)).join("\n");
const locate = (app: App, value: string) => {
  const rows = app.screen();
  for (let y = 1; y < rows.length; y += 1) {
    const x = (rows[y] ?? "").indexOf(value);
    if (x >= 0 && x < 44) return { x, y };
  }
  throw new Error(`sidebar text not visible: ${value}\n${screenText(app)}`);
};
const hover = (app: App, x: number, y: number) => {
  app.input(`\x1b[<35;${x + 1};${y + 1}M`);
  app.frame.redraw();
  app.settle();
};
const rightClick = (app: App, x: number, y: number) => app.input(`\x1b[<2;${x + 1};${y + 1}M\x1b[<2;${x + 1};${y + 1}m`);

describe("draft rows (SidebarDraftBlock)", () => {
  test("an unsent draft is listed above the threads: its project, then its first line", () => {
    const { app } = mounted([draft("d1", "Fix the login flow")]);
    const text = sidebar(app);
    expect(text).toContain("✎ t3code");
    expect(text).toContain("Fix the login flow");
    expect(locate(app, "Fix the login flow").y).toBeLessThan(locate(app, "Fix diff renderer").y);
  });

  test("a draft holding only attachments is titled by their count", () => {
    const harness = createHarness({ sidebarWidth: 44, draftAttachmentCounts: { d1: 2 } });
    harness.actions.setActiveDraft = () => {};
    const app = createUiTestApp(harness, {
      columns: 120, rows: 30,
      renderOptions: {
        sidebarDrafts: {
          source: (state) => ({
            sessions: [{ draftId: "d1", projectId: "p1", environmentId: "env", branch: null, worktreePath: null, createdAt: "2026-01-01T00:00:00.000Z", initialPrompt: "", status: "active" }] as never,
            textOf: () => "",
            attachmentCountOf: (id) => state.draftAttachmentCounts?.[id] ?? 0,
            viewOf: () => view("d1"),
            projects: [{ id: "p1", environmentId: "env", title: "t3code" }],
          }),
          discard: () => {},
        },
      },
    });
    expect(sidebar(app)).toContain("2 attachments");
  });

  test("clicking a draft row opens it with the draft's own view", () => {
    const { app, harness } = mounted([draft("d1", "Fix the login flow")]);
    const row = locate(app, "Fix the login flow");
    app.click(row.x, row.y);
    expect(harness.calls).toContainEqual(["setActiveDraft", view("d1", "feature/login")]);
  });

  test("Enter and Space on the focused row open it", () => {
    const { app, harness } = mounted([draft("d1", "Fix the login flow")]);
    const row = locate(app, "Fix the login flow");
    app.click(row.x, row.y);
    harness.calls.length = 0;
    app.press("enter");
    app.press("space");
    expect(harness.calls.filter((call) => call[0] === "setActiveDraft")).toHaveLength(2);
  });

  test("[x] shows on hover and discards the draft without opening it", () => {
    const { app, harness, discarded } = mounted([draft("d1", "Fix the login flow")]);
    expect(sidebar(app)).not.toContain("[×]");
    const row = locate(app, "Fix the login flow");
    hover(app, row.x, row.y);
    const close = app.find("[×]");
    expect(close).not.toBeNull();
    app.click(close!.x, close!.y);
    expect(discarded).toEqual(["d1"]);
    expect(harness.calls.some((call) => call[0] === "setActiveDraft")).toBe(false);
  });

  test("delete on a focused draft row discards it", () => {
    const { app, discarded } = mounted([draft("d1", "Fix the login flow")]);
    const row = locate(app, "Fix the login flow");
    // Focus the list on the draft row without opening it, by moving there from the first row.
    app.click(row.x, row.y);
    app.press("delete");
    expect(discarded).toEqual(["d1"]);
  });
});

describe("draft menu (buildDraftActionMenuItems)", () => {
  test("m opens it with Copy path, Copy branch, Project settings and Discard draft, in that order", () => {
    const { app } = mounted([draft("d1", "Fix the login flow")]);
    const row = locate(app, "Fix the login flow");
    app.click(row.x, row.y);
    app.press("m");
    const text = screenText(app);
    const order = ["Copy path", "Copy branch", "Project settings", "Discard draft"].map((label) => text.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  test("right-click and Shift+F10 open it too", () => {
    const { app } = mounted([draft("d1", "Fix the login flow")]);
    const row = locate(app, "Fix the login flow");
    rightClick(app, row.x, row.y);
    expect(screenText(app)).toContain("Discard draft");
    app.press("escape");
    expect(screenText(app)).not.toContain("Discard draft");
    app.click(row.x, row.y);
    app.press("shift+f10");
    expect(screenText(app)).toContain("Discard draft");
  });

  test("each item runs its action: copy the workspace path, the branch, open the project's settings, discard", () => {
    const { app, harness, discarded } = mounted([draft("d1", "Fix the login flow")]);
    const choose = (label: string) => {
      const row = locate(app, "Fix the login flow");
      app.click(row.x, row.y);
      app.press("m");
      const item = app.find(label);
      expect(item).not.toBeNull();
      app.click(item!.x, item!.y);
    };
    choose("Copy path");
    expect(harness.calls).toContainEqual(["copyToClipboard", "/work/t3code", "path"]);
    choose("Copy branch");
    expect(harness.calls).toContainEqual(["copyToClipboard", "feature/login", "branch"]);
    choose("Project settings");
    expect(harness.calls).toContainEqual(["openProjectSettings", "p1"]);
    choose("Discard draft");
    expect(discarded).toEqual(["d1"]);
  });

  test("a draft without a branch offers no Copy branch", () => {
    const { app } = mounted([draft("d1", "Fix the login flow", { branch: null })]);
    const row = locate(app, "Fix the login flow");
    app.click(row.x, row.y);
    app.press("m");
    expect(screenText(app)).toContain("Copy path");
    expect(screenText(app)).not.toContain("Copy branch");
  });
});

describe("jump labels (SidebarThreadRow jumpLabel, SidebarDraftRow jumpLabel)", () => {
  const holdCtrl = (app: App, held: boolean) => {
    app.frame.held = (name: string) => held && name === "ctrl";
    app.frame.redraw();
    app.settle();
  };

  test("holding the jump modifier labels the drafts first, then the threads in the order they are listed across projects", async () => {
    const { app } = mounted([draft("d1", "Fix the login flow")]);
    expect(sidebar(app)).not.toMatch(/[⌘⌃]\d/);
    holdCtrl(app, true);
    await new Promise((resolve) => setTimeout(resolve, 260));
    app.frame.redraw();
    app.settle();
    const labelled = app.screen().map((row) => row.slice(0, 44)).filter((row) => /[⌘⌃]\d|Ctrl\+\d/.test(row));
    expect(labelled.length).toBeGreaterThanOrEqual(4);
    const numbers = labelled.map((row) => Number(/(\d)\s*(\[⋯\])?\s*│?\s*$/.exec(row.replace(/[│ ]+$/g, ""))?.[1]));
    expect(numbers).toEqual([1, 2, 3, 4]);
    // The draft row is the first, so it carries 1.
    expect(labelled[0]).toContain("t3code");
    holdCtrl(app, false);
    expect(sidebar(app)).not.toMatch(/[⌘⌃]\d/);
  });

  test("the labels wait for the hold's show delay, so a quick chord flashes nothing", () => {
    const { app } = mounted([draft("d1", "Fix the login flow")]);
    holdCtrl(app, true);
    expect(sidebar(app)).not.toMatch(/[⌘⌃]\d/);
  });
});
