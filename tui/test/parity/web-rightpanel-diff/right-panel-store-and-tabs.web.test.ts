/**
 * @ported-from t3/apps/web/src/rightPanelStore.test.ts — partial (gaps: hosted side-chat panels, persisted migration/rehydration, browser reconciliation, terminal split panes, surface drag/move, and bulk close operations are not implemented by the TUI store)
 * @ported-from t3/apps/web/src/reopenClosedView.test.ts — partial (gaps: workspace-availability gating, browser session restoration, private-tab handling, and sidebar-aware reopen planning are not implemented by the TUI)
 * @ported-from t3/apps/web/src/closedViewStore.test.ts — partial (gaps: durable closed-view persistence, malformed migration, and private browser metadata redaction are not implemented by the TUI)
 * @ported-from t3/apps/web/src/components/RightPanelTabs.test.tsx — partial (gaps: browser keyboard-layout surface shortcuts and linked-PR snapshot reconciliation are browser-specific)
 * @ported-from t3/apps/web/src/components/RightPanelTabs.browser.test.tsx — partial (gaps: overflow arrows, shift-range selection, drag reordering, renaming, and browser context menus)
 * @ported-from t3/apps/web/src/components/RightPanelSheet.browser.test.tsx — partial (gaps: DOM dialog accessibility and nested-menu Escape repetition)
 * @ported-from t3/apps/web/src/hooks/useRightPanelSurfaceClose.browser.test.tsx — partial (gaps: asynchronous terminal close confirmation and cross-environment close-in-flight reservation)
 */
import { describe, expect, test } from "bun:test";
import { createTestApp, text } from "tui";
import { createPlainHighlighter } from "../../../src/diff/highlighter.ts";
import { renderRightPanel, type RightPanelRenderOptions } from "../../../src/diff/rightPanel.ts";
import {
  createRightPanelStore,
  pullRequestSurface,
  pullRequestSurfaceId,
  rightPanelSurfaceTitle,
  rightPanelThreadKeyFor,
  type RightPanelStore,
} from "../../../src/state/rightPanelStore.ts";
import { createParityHarness, screenText } from "../harness.ts";

function mountPanel(
  overrides: Parameters<typeof createParityHarness>[0] = {},
  options: RightPanelRenderOptions = {},
  store: RightPanelStore = createRightPanelStore(),
  rect: { readonly x: number; readonly y: number; readonly columns: number; readonly rows: number } | null = null,
  columns = 110,
  rows = 28,
) {
  const harness = createParityHarness({
    workspaceFiles: ["src/app.ts", "docs/guide.md"],
    ...overrides,
  });
  const app = createTestApp({
    columns,
    rows,
    mouse: true,
    view: (frame) =>
      renderRightPanel(frame, rect ?? frame.rect, harness.state, harness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        rightPanelStore: store,
        fileContents: { "src/app.ts": "export const alpha = 1;\n", "docs/guide.md": "# Guide\n" },
        ...options,
      }),
  });
  const dispose = harness.subscribe(() => app.frame.redraw());
  return { app, harness, store, dispose };
}

function closeRightPanelStore(store: RightPanelStore): void {
  store.dispose();
}

describe("web right-panel store parity", () => {
  test("creates dynamic file, terminal, PR, issue, thread, and workflow surfaces without duplicates", () => {
    const store = createRightPanelStore({ now: (() => { let at = 0; return () => ++at; })() });
    const threadKey = "env-local:thread-a";

    expect(store.surfaces(threadKey).map((surface) => surface.id)).toEqual(["diff", "files", "checkpoints"]);
    const file = store.openFile(threadKey, "src/app.ts", 18);
    const terminal = store.openTerminal(threadKey, "build");
    const pullRequest = store.openPullRequest(threadKey, {
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 42,
      title: "Add right panel surfaces",
      url: "https://github.com/pingdotgg/t3code/pull/42",
    });
    const issue = store.openIssue(threadKey, { key: "T3-142", title: "Panel parity", tracker: "linear" });
    const thread = store.openThread(threadKey, "thread-side", "Side chat");
    const workflow = store.openWorkflowRun(threadKey, { runId: "run-9", title: "Deploy checks" });

    expect(file).toMatchObject({ id: "file:src/app.ts", revealLine: 18, revealRequestId: 1 });
    expect(terminal.id).toBe("terminal:build");
    expect(pullRequest.id).toBe("pull-request:project-a:pingdotgg/t3code:42");
    expect(issue.id).toBe("issue:T3-142");
    expect(thread.id).toBe("thread:thread-side");
    expect(workflow.id).toBe("workflow-run:run-9");
    expect(store.activeSurface(threadKey)?.id).toBe("workflow-run:run-9");
    expect(store.surfaces(threadKey).map((surface) => surface.id)).toEqual([
      "diff",
      "files",
      "checkpoints",
      "file:src/app.ts",
      "terminal:build",
      "pull-request:project-a:pingdotgg/t3code:42",
      "issue:T3-142",
      "thread:thread-side",
      "workflow-run:run-9",
    ]);

    store.openFile(threadKey, "src/app.ts", 21);
    expect(store.surfaces(threadKey).filter((surface) => surface.id === "file:src/app.ts")).toHaveLength(1);
    expect(store.activeSurface(threadKey)).toMatchObject({ revealLine: 21, revealRequestId: 2 });
    store.open(threadKey, "diff");
    expect(store.surfaces(threadKey).filter((surface) => surface.id === "diff")).toHaveLength(1);
    closeRightPanelStore(store);
  });

  test("keeps PR identity stable and titles user-facing surface labels", () => {
    const target = { projectId: "project-a", repository: "acme/api", number: 7 };
    expect(pullRequestSurfaceId(target)).toBe("pull-request:project-a:acme/api:7");
    expect(pullRequestSurfaceId({ ...target, number: 8 })).not.toBe(pullRequestSurfaceId(target));
    expect(pullRequestSurface(target)).toMatchObject({ key: "project-a:acme/api:7", repository: "acme/api", number: 7 });
    expect(rightPanelSurfaceTitle(pullRequestSurface(target))).toBe("#7");
    expect(rightPanelSurfaceTitle({ id: "file:src/nested/app.ts", kind: "file", relativePath: "src/nested/app.ts", revealLine: null, revealRequestId: 0 })).toBe("app.ts");
    expect(rightPanelSurfaceTitle({ id: "terminal:build", kind: "terminal", terminalId: "build" })).toBe("Terminal build");
    expect(rightPanelSurfaceTitle({ id: "issue:T3-9", kind: "issue", key: "T3-9" })).toBe("T3-9");
    expect(rightPanelSurfaceTitle({ id: "workflow-run:run-1", kind: "workflow-run", runId: "run-1", title: "Release" })).toBe("Workflow");
  });

  test("records closed tabs newest-first per thread and reopen consumes only that entry", () => {
    let now = 100;
    const store = createRightPanelStore({ now: () => ++now });
    const first = "env-local:thread-a";
    const second = "env-local:thread-b";
    store.openFile(first, "src/app.ts", 4);
    store.openTerminal(first, "build");
    store.openFile(second, "docs/guide.md", null);

    expect(store.closeSurface(first, "terminal:build")).toBe(true);
    expect(store.closeSurface(first, "file:src/app.ts")).toBe(true);
    expect(store.closeSurface(second, "file:docs/guide.md")).toBe(true);
    expect(store.snapshot().closedTabs.map((entry) => [entry.threadKey, entry.surface.id, entry.closedAt])).toEqual([
      [first, "terminal:build", 101],
      [first, "file:src/app.ts", 102],
      [second, "file:docs/guide.md", 103],
    ]);

    const reopened = store.reopenLastClosedTab(first);
    expect(reopened?.id).toBe("file:src/app.ts");
    expect(store.activeSurface(first)).toMatchObject({ id: "file:src/app.ts", revealLine: 4 });
    expect(store.snapshot().closedTabs.map((entry) => [entry.threadKey, entry.surface.id])).toEqual([
      [first, "terminal:build"],
      [second, "file:docs/guide.md"],
    ]);
    expect(store.surfaces(second).some((surface) => surface.id === "file:docs/guide.md")).toBe(false);
    closeRightPanelStore(store);
  });

  test("closing the active surface activates its nearest neighbor and closing every tab leaves an empty panel", () => {
    const store = createRightPanelStore();
    const threadKey = "env-local:thread-a";
    store.openFile(threadKey, "src/app.ts");
    store.openTerminal(threadKey, "build");
    store.activateSurface(threadKey, "terminal:build");

    expect(store.closeSurface(threadKey, "terminal:build")).toBe(true);
    expect(store.activeSurface(threadKey)?.id).toBe("file:src/app.ts");
    for (const id of [...store.surfaces(threadKey).map((surface) => surface.id)]) {
      expect(store.closeSurface(threadKey, id)).toBe(true);
    }
    expect(store.thread(threadKey)).toMatchObject({ surfaces: [], activeSurfaceId: null });
    expect(store.activeSurface(threadKey)).toBeNull();
    expect(store.reopenLastClosedTab(threadKey)?.id).toBe("file:src/app.ts");
    expect(store.thread(threadKey).isOpen).toBe(true);
    closeRightPanelStore(store);
  });

  test("thread keys include environment so same raw thread ids do not share panel state", () => {
    const base = createParityHarness().state;
    const localThread = base.threads.find((thread) => thread.id === "thread-working");
    if (!localThread) throw new Error("missing fixture thread");
    const remoteThread = { ...localThread, environmentId: "env-remote" };
    const localState = { ...base, threads: [localThread], activeThreadId: localThread.id };
    const remoteState = { ...base, threads: [remoteThread], activeThreadId: remoteThread.id };
    expect(rightPanelThreadKeyFor(localState)).toBe("env-local:thread-working");
    expect(rightPanelThreadKeyFor(remoteState)).toBe("env-remote:thread-working");
    expect(rightPanelThreadKeyFor(remoteState)).not.toBe(rightPanelThreadKeyFor(localState));
  });
});

describe("web right-panel tab surface parity", () => {
  test("switches among terminal, pull-request, issue, thread, and workflow surfaces and renders their loaded details", () => {
    const store = createRightPanelStore();
    const renderTerminal: NonNullable<RightPanelRenderOptions["renderTerminal"]> = (frame, rect, terminalId) => {
      text(frame, rect.x, rect.y, `embedded terminal ${terminalId}`, 0, rect);
    };
    const { app, harness, dispose } = mountPanel({
      pullRequestEntries: [{
        key: "project-a:acme/api:7",
        number: 7,
        title: "API surface",
        repository: "acme/api",
        state: "open",
        checksState: "success",
        headBranch: "feature/api",
        baseBranch: "main",
        author: "octocat",
        additions: 12,
        deletions: 3,
        url: "https://github.com/acme/api/pull/7",
      }],
      issueEntries: [{
        key: "T3-7",
        displayKey: "T3-7",
        title: "Render issue details",
        state: "open",
        assignee: "ada",
        comments: [{ author: "octocat", body: "Looks correct" }],
      }],
    }, { renderTerminal }, store);
    const threadKey = rightPanelThreadKeyFor(harness.state);

    store.openTerminal(threadKey, "build");
    store.openPullRequest(threadKey, { key: "project-a:acme/api:7" });
    store.openIssue(threadKey, { key: "T3-7" });
    store.openThread(threadKey, "thread-working");
    store.openWorkflowRun(threadKey, { runId: "derived:thread-working", title: "Implement terminal parity shell" });

    store.activateSurface(threadKey, "terminal:build");
    app.frame.redraw();
    expect(screenText(app)).toContain("embedded terminal build");

    store.activateSurface(threadKey, "pull-request:project-a:acme/api:7");
    app.frame.redraw();
    let screen = screenText(app);
    expect(screen).toContain("#7 · API surface");
    expect(screen).toContain("checks success");
    expect(screen).toContain("feature/api → main");
    expect(screen).toContain("+12 -3");

    store.activateSurface(threadKey, "issue:T3-7");
    app.frame.redraw();
    screen = screenText(app);
    expect(screen).toContain("T3-7 · Render issue details");
    expect(screen).toContain("octocat: Looks correct");

    store.activateSurface(threadKey, "thread:thread-working");
    app.frame.redraw();
    expect(screenText(app)).toContain("Thread · Implement terminal parity shell");

    store.activateSurface(threadKey, "workflow-run:derived:thread-working");
    app.frame.redraw();
    screen = screenText(app);
    expect(screen).toContain("Implement terminal parity shell");
    expect(screen).toContain("active");
    dispose();
    store.dispose();
  });

  test("number, bracket, close, and Ctrl+Shift+T keyboard flows operate on dynamic tab order", () => {
    const store = createRightPanelStore();
    const { app, harness, dispose } = mountPanel({}, {}, store);
    const threadKey = rightPanelThreadKeyFor(harness.state);
    store.openFile(threadKey, "src/app.ts", 2);
    app.frame.redraw();

    app.press("1");
    expect(store.activeSurface(threadKey)?.id).toBe("diff");
    app.press("]");
    expect(store.activeSurface(threadKey)?.id).toBe("files");
    app.press("]");
    expect(store.activeSurface(threadKey)?.id).toBe("checkpoints");
    app.press("[");
    expect(store.activeSurface(threadKey)?.id).toBe("files");

    store.activateSurface(threadKey, "file:src/app.ts");
    app.frame.redraw();
    const fileTab = app.find("app.ts");
    expect(fileTab).not.toBeNull();
    app.click(fileTab!.x + "app.ts".length, fileTab!.y);
    expect(store.surfaces(threadKey).some((surface) => surface.id === "file:src/app.ts")).toBe(false);
    app.press("ctrl+shift+t");
    expect(store.activeSurface(threadKey)?.id).toBe("file:src/app.ts");
    expect(screenText(app)).toContain("export const alpha = 1;");
    dispose();
    store.dispose();
  });

  test("sheet and maximized modes are per-thread while sheet geometry is clamped inside the terminal frame", () => {
    const store = createRightPanelStore();
    const inline = mountPanel({}, {}, store, { x: 20, y: 5, columns: 60, rows: 14 }, 100, 24);
    const threadKey = rightPanelThreadKeyFor(inline.harness.state);
    const inlineDock = inline.app.find("[dock]");
    expect(inlineDock).not.toBeNull();
    expect(inlineDock!.x).toBeGreaterThanOrEqual(20);
    expect(inlineDock!.y).toBe(5);
    const inlineTab = inline.app.find("Diff (2)");
    expect(inlineTab).not.toBeNull();
    expect(inlineTab!.x).toBeGreaterThanOrEqual(20);

    store.setMode(threadKey, "sheet");
    inline.app.frame.redraw();
    const sheetTab = inline.app.find("Diff (2)");
    expect(sheetTab).not.toBeNull();
    // The sheet ignores the inline rect and anchors to the right edge: x = frame columns - sheet columns (100 - 48), y = 1.
    expect(sheetTab!.x).toBeGreaterThanOrEqual(52);
    expect(sheetTab!.y).toBe(2);
    expect(inline.app.find("[sheet]")!.x).toBeGreaterThanOrEqual(52);
    inline.dispose();

    const clamped = mountPanel({}, {}, store, { x: -20, y: -4, columns: 150, rows: 40 }, 100, 24);
    store.setMode(rightPanelThreadKeyFor(clamped.harness.state), "sheet");
    clamped.app.frame.redraw();
    const clampedDock = clamped.app.find("[sheet]");
    expect(clampedDock).not.toBeNull();
    expect(clampedDock!.x).toBeGreaterThanOrEqual(52);
    expect(clampedDock!.x).toBeLessThan(100);
    expect(clampedDock!.y).toBeGreaterThanOrEqual(1);
    expect(clampedDock!.y).toBeLessThan(24);

    store.setMode(rightPanelThreadKeyFor(clamped.harness.state), "maximized");
    clamped.app.frame.redraw();
    const max = clamped.app.find("[max]");
    expect(max).not.toBeNull();
    expect(max!.x).toBeGreaterThanOrEqual(0);
    expect(max!.y).toBe(0);

    clamped.harness.actions.selectThread("thread-approval");
    clamped.app.frame.redraw();
    expect(store.thread(rightPanelThreadKeyFor(clamped.harness.state)).mode).toBe("inline");
    clamped.dispose();
    store.dispose();
  });
});
