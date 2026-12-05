import { describe, expect, test } from "bun:test";
import { createTestApp, text } from "tui";
import { createPlainHighlighter } from "../../src/diff/highlighter.ts";
import { renderRightPanel, type RightPanelRenderOptions } from "../../src/diff/rightPanel.ts";
import {
  createRightPanelStore,
  rightPanelThreadKeyFor,
  type RightPanelStore,
} from "../../src/state/rightPanelStore.ts";
import { createParityHarness, screenText } from "../parity/harness.ts";

const APP_TS = `export const alpha = 1;
export const beta = 2;
export const gamma = 3;
export const delta = 4;
`;

function mountDock(
  overrides: Parameters<typeof createParityHarness>[0] = {},
  options: RightPanelRenderOptions = {},
  store: RightPanelStore = createRightPanelStore(),
) {
  const harness = createParityHarness({
    workspaceFiles: ["src/app.ts", "docs/guide.md"],
    ...overrides,
  });
  const app = createTestApp({
    columns: 110,
    rows: 28,
    mouse: true,
    view: (frame) =>
      renderRightPanel(frame, frame.rect, harness.state, harness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        rightPanelStore: store,
        fileContents: { "src/app.ts": APP_TS, "docs/guide.md": "# Guide\n" },
        ...options,
      }),
  });
  const dispose = harness.subscribe(() => app.frame.redraw());
  return { app, harness, store, dispose };
}

describe("RightPanelDock dynamic surfaces", () => {
  test("opens a workspace file as a closable highlighted file tab and keeps per-thread tab state", () => {
    const mounted = mountDock();
    const { app, harness, store, dispose } = mounted;
    const firstThreadKey = rightPanelThreadKeyFor(harness.state);

    app.press("2");
    expect(screenText(app)).toContain("Workspace (2)");
    const file = app.find("src/app.ts");
    expect(file).not.toBeNull();
    app.click(file!.x, file!.y);

    expect(store.activeSurface(firstThreadKey)?.id).toBe("file:src/app.ts");
    expect(store.surfaces(firstThreadKey).some((surface) => surface.id === "file:src/app.ts")).toBe(true);
    const screen = screenText(app);
    expect(screen).toContain("src/app.ts");
    expect(screen).toContain("export const alpha = 1;");
    expect(screen).toContain("y copy line");

    store.openFile(firstThreadKey, "src/app.ts", 3);
    app.frame.redraw();
    expect(screenText(app)).toContain("export const gamma = 3;");
    expect(store.activeSurface(firstThreadKey)).toMatchObject({ kind: "file", revealLine: 3 });

    harness.actions.selectThread("thread-approval");
    app.frame.redraw();
    const secondThreadKey = rightPanelThreadKeyFor(harness.state);
    expect(secondThreadKey).not.toBe(firstThreadKey);
    expect(store.surfaces(secondThreadKey).map((surface) => surface.id)).toEqual(["diff", "files", "checkpoints"]);
    store.openTerminal(secondThreadKey, "build");
    app.frame.redraw();
    expect(store.activeSurface(secondThreadKey)?.id).toBe("terminal:build");

    harness.actions.selectThread("thread-working");
    app.frame.redraw();
    expect(store.activeSurface(firstThreadKey)?.id).toBe("file:src/app.ts");
    expect(store.surfaces(firstThreadKey).map((surface) => surface.id)).toContain("file:src/app.ts");
    expect(store.surfaces(secondThreadKey).map((surface) => surface.id)).toContain("terminal:build");
    dispose();
  });

  test("the add-surface menu creates terminal, pull-request, issue, thread, and workflow surfaces", () => {
    const typedEntries = {
      pullRequestEntries: [{
        key: "pr-7",
        number: 7,
        title: "Typed pull request",
        repository: "t3code",
        state: "open",
        checksState: "success",
      }],
      issueEntries: [{
        key: "T3-7",
        displayKey: "T3-7",
        title: "Typed issue",
        state: "open",
        comments: [{ author: "octo", body: "Looks good" }],
      }],
    } as const;
    const renderTerminal: NonNullable<RightPanelRenderOptions["renderTerminal"]> = (frame, rect, terminalId) => {
      text(frame, rect.x, rect.y, `embedded ${terminalId}`, 0, rect);
    };
    const { app, harness, store, dispose } = mountDock(typedEntries, { renderTerminal });
    const threadKey = rightPanelThreadKeyFor(harness.state);

    for (const [steps, expected] of [
      [2, "terminal:primary"],
      [3, "pull-request:pr-7"],
      [4, "issue:T3-7"],
      [5, `thread:${harness.state.activeThreadId}`],
      [6, "workflow-run:derived:thread-working"],
    ] as const) {
      app.type("+");
      for (let index = 0; index < steps; index += 1) app.press("down");
      app.press("enter");
      expect(store.activeSurface(threadKey)?.id).toBe(expected);
    }
    expect(store.surfaces(threadKey).map((surface) => surface.kind)).toEqual(expect.arrayContaining([
      "terminal", "pull-request", "issue", "thread", "workflow-run",
    ]));
    expect(screenText(app)).toContain("Workflow");
    dispose();
  });

  test("close button removes a tab and ctrl+shift+t reopens the last closed tab", () => {
    const { app, harness, store, dispose } = mountDock();
    const threadKey = rightPanelThreadKeyFor(harness.state);
    store.openFile(threadKey, "src/app.ts", 2);
    app.frame.redraw();
    expect(store.activeSurface(threadKey)?.id).toBe("file:src/app.ts");

    const fileTab = app.find("app.ts");
    expect(fileTab).not.toBeNull();
    app.click(fileTab!.x + "app.ts".length, fileTab!.y);
    expect(store.surfaces(threadKey).some((surface) => surface.id === "file:src/app.ts")).toBe(false);

    app.press("ctrl+shift+t");
    expect(store.surfaces(threadKey).some((surface) => surface.id === "file:src/app.ts")).toBe(true);
    expect(store.activeSurface(threadKey)?.id).toBe("file:src/app.ts");
    dispose();
  });

  test("dock presentation mode cycles inline, sheet, and maximized per thread", () => {
    const { app, harness, store, dispose } = mountDock();
    const threadKey = rightPanelThreadKeyFor(harness.state);
    expect(store.thread(threadKey).mode).toBe("inline");
    const toggle = app.find("[dock]");
    expect(toggle).not.toBeNull();
    app.click(toggle!.x, toggle!.y);
    expect(store.thread(threadKey).mode).toBe("sheet");
    store.setMode(threadKey, "inline");
    expect(store.cycleMode(threadKey)).toBe("sheet");
    expect(store.cycleMode(threadKey)).toBe("maximized");
    expect(store.cycleMode(threadKey)).toBe("inline");
    store.setMode(threadKey, "sheet");
    harness.actions.selectThread("thread-approval");
    const otherKey = rightPanelThreadKeyFor(harness.state);
    expect(store.thread(otherKey).mode).toBe("inline");
    expect(store.thread(threadKey).mode).toBe("sheet");
    dispose();
  });
});
