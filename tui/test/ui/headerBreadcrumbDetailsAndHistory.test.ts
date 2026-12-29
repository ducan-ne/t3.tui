import { describe, expect, test } from "bun:test";
import { widthOf } from "tui";

import { renderT3ComposerCard } from "../../src/composer/composer.ts";
import { renderMouseFooter } from "../../src/ui/shell.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type UiTestApp = ReturnType<typeof createUiTestApp>;

function clickInRow(app: UiTestApp, row: number, label: string): void {
  const line = app.screen()[row] ?? "";
  const x = line.indexOf(label);
  expect(x).toBeGreaterThanOrEqual(0);
  app.click(widthOf(line.slice(0, x)), row);
}

function installActions(harness: UiHarness): void {
  harness.actions.toggleThreadDetails = () => {
    harness.calls.push(["toggleThreadDetails"]);
    harness.state = { ...harness.state, threadDetailsOpen: harness.state.threadDetailsOpen !== true };
  };
  harness.actions.openThreadActions = () => {
    harness.calls.push(["openThreadActions"]);
  };
  harness.actions.stopActiveRun = () => {
    harness.calls.push(["stopActiveRun"]);
  };
  harness.actions.loadEarlierHistory = () => {
    harness.calls.push(["loadEarlierHistory"]);
  };
  harness.actions.updateClientSettings = (patch) => {
    harness.calls.push(["updateClientSettings", patch]);
  };
  harness.actions.setActiveView = (view) => {
    harness.calls.push(["setActiveView", view]);
  };
}

function useBreadcrumbThreads(harness: UiHarness): void {
  harness.state = {
    ...harness.state,
    threads: [
      {
        id: "parent",
        projectId: "p1",
        environmentId: "env",
        title: "Parent mission",
        status: "settled",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      },
      {
        id: "t1",
        projectId: "p1",
        environmentId: "env",
        title: "Implement TUI shell",
        branch: "main",
        provider: "claude",
        modelLabel: "claude-opus",
        parentThreadId: "parent",
        status: "working",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      },
    ],
    rawThreadShells: [
      {
        id: "t1",
        environmentId: "env",
        lineage: { parentThreadId: "parent", relationshipToParent: "subagent" },
        forkedFrom: null,
        delegatedFrom: null,
        workflowRun: null,
      },
    ] as never,
    activeProjectId: "p1",
    activeThreadId: "t1",
  };
}

function detailsState(): Partial<TuiAppState> {
  return {
    activeContextWindow: {
      usedTokens: 12_000,
      maxTokens: 200_000,
      usedPercentage: 6,
      remainingTokens: 188_000,
    } as unknown as TuiAppState["activeContextWindow"],
    checkpoints: [
      {
        runId: "run-1",
        checkpointTurnCount: 1,
        checkpointRef: "refs/t3/checkpoints/one",
        status: "ready",
        files: [],
        filesTotal: { count: 1, additions: 7, deletions: 2 },
        assistantMessageId: "m2",
        completedAt: "2026-01-01T00:00:00.000Z",
      },
    ] as unknown as TuiAppState["checkpoints"],
    pullRequestEntries: [
      {
        number: 123,
        title: "Ship breadcrumbs",
        projectId: "p1",
        threadId: "t1",
        headBranch: "main",
        state: "open",
      },
    ],
    issueEntries: [
      {
        key: "T3-1",
        displayKey: "T3-1",
        title: "Linked issue",
        projectId: "p1",
        state: "open",
      },
    ],
  };
}

describe("web-faithful thread header and clickable breadcrumbs", () => {
  test("keeps connection and model clutter out of the thread header without duplicating title or panel", () => {
    const harness = createHarness({ sidebarVisible: false, canStopRun: true });
    installActions(harness);
    useBreadcrumbThreads(harness);
    const app = createUiTestApp(harness, { columns: 128, rows: 30 });
    const topBar = app.screen()[0] ?? "";
    const screen = screenText(app);

    expect(topBar).toContain("t3code / Parent mission / Implement TUI shell");
    expect(topBar).toContain("[Details ▾]");
    expect(topBar).toContain("[Panel ▸]");

    // The main thread view has no header row of its own: no pane title, no status bar, no rule.
    expect(screen).not.toMatch(/[╭┌] Thread/);
    expect(screen).not.toContain("settled");
    expect(screen).not.toContain("connected");
    expect(screen).not.toContain("claude-");
    expect(screen).not.toContain("gpt-");
    expect(app.screen()[1] ?? "").toContain("Please implement the shell.");
    expect(app.screen()[2] ?? "").not.toContain("[■ Stop]");
  });

  test("a fork and a launched thread link back to their source, a workflow step to its run", () => {
    const cases = [
      { shell: { lineage: { parentThreadId: null }, forkedFrom: { type: "run", threadId: "parent" } }, label: "Parent mission", call: ["selectThread", "parent"] },
      {
        shell: { lineage: { parentThreadId: null }, forkedFrom: null, workflowRun: { workflow: "release", step: "build", environmentId: "env", runId: "w1" } },
        label: "release · build",
        call: ["setActiveView", "workflows"],
      },
    ];
    for (const { shell, label, call } of cases) {
      const harness = createHarness({ sidebarVisible: false });
      useBreadcrumbThreads(harness);
      installActions(harness);
      harness.state = {
        ...harness.state,
        rawThreadShells: [{ id: "t1", environmentId: "env", delegatedFrom: null, workflowRun: null, ...shell }] as never,
      };
      const app = createUiTestApp(harness, { columns: 130, rows: 30 });
      const at = app.find(label)!;
      app.click(at.x + 1, at.y);
      app.settle();
      expect(harness.calls).toContainEqual(call as never);
    }
  });

  test("dispatches project, parent thread, and active thread actions from the top bar breadcrumb", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    harness.actions.selectProject = (projectId) => {
      harness.calls.push(["selectProject", projectId]);
    };
    harness.actions.selectThread = (threadId) => {
      harness.calls.push(["selectThread", threadId]);
    };
    useBreadcrumbThreads(harness);
    const app = createUiTestApp(harness, { columns: 128, rows: 30 });

    clickInRow(app, 0, "t3code");
    clickInRow(app, 0, "Parent mission");
    clickInRow(app, 0, "Implement TUI shell");

    // Wave 9 parity: the project breadcrumb starts a new draft in that project instead of selecting it.
    expect(harness.calls).toContainEqual(["createThread", "p1"]);
    expect(harness.calls.some(([name]) => name === "selectProject")).toBe(false);
    expect(harness.calls).toContainEqual(["selectThread", "parent"]);
    // The thread crumb opens the real SidebarThreadMenu (web parity), never the details panel or command palette.
    const menuScreen = screenText(app);
    expect(menuScreen).toContain("New thread on main");
    expect(harness.calls.some(([name]) => name === "openThreadActions")).toBe(false);
    expect(harness.calls.some(([name]) => name === "toggleThreadDetails")).toBe(false);
  });

  test("removes connection text from the top bar and clicks project and thread breadcrumb segments", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    harness.actions.selectProject = (projectId) => {
      harness.calls.push(["selectProject", projectId]);
    };
    harness.actions.selectThread = (threadId) => {
      harness.calls.push(["selectThread", threadId]);
    };
    useBreadcrumbThreads(harness);
    const app = createUiTestApp(harness, { columns: 128, rows: 30 });
    const topBar = app.screen()[0] ?? "";

    expect(topBar).not.toContain("connected");
    expect(topBar).toContain("t3code / Parent mission / Implement TUI shell");

    clickInRow(app, 0, "t3code");
    clickInRow(app, 0, "Implement TUI shell");

    expect(harness.calls).toContainEqual(["createThread", "p1"]);
    expect(harness.calls.some(([name]) => name === "selectProject")).toBe(false);
    expect(harness.calls).toContainEqual(["setActiveView", "threads"]);
    const secondMenuScreen = screenText(app);
    expect(secondMenuScreen).toContain("New thread on main");
    expect(harness.calls.some(([name]) => name === "openThreadActions")).toBe(false);
    expect(harness.calls.some(([name]) => name === "toggleThreadDetails")).toBe(false);
  });
});

describe("thread details panel", () => {
  test("opens upstream inline card by default on wide screens, supports customize menu, and closes cleanly", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });

    // Inline card is open by default on wide screens with no legacy "Thread details" title or in-list "Customize".
    const screen = screenText(app);
    expect(screen).not.toContain("Thread details");
    expect(screen).not.toContain("Customize");
    expect(screen).toContain("main");
    expect(screen).toContain("#123");
    expect(screen).not.toContain("Context & Usage");

    // Clicking [Details ▾] toggles the inline card closed ([Details ▸]), and clicking again reopens it.
    clickInRow(app, 0, "[Details ▾]");
    expect(screenText(app)).not.toContain("#123");
    expect(app.screen()[0]).toContain("[Details ▸]");
    clickInRow(app, 0, "[Details ▸]");
    expect(screenText(app)).toContain("#123");
    expect(app.screen()[0]).toContain("[Details ▾]");

    // Focus the inline card and press 'm' to open the upstream "Show in thread details" customize menu.
    const branchCell = app.find("main");
    expect(branchCell).not.toBeNull();
    app.click(branchCell!.x, branchCell!.y);
    app.press("m");
    expect(screenText(app)).toContain("Show in thread details");
    const toggle = app.find("Usage");
    expect(toggle).not.toBeNull();
    app.click(toggle!.x, toggle!.y);
    const patchCall = harness.calls.find(([name]) => name === "updateClientSettings");
    expect(patchCall).toBeDefined();
    app.press("escape");
    expect(screenText(app)).not.toContain("Show in thread details");
  });

  test("narrow screen falls back to popover and clicking outside backdrop or Escape closes ThreadDetails", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 74, rows: 24 });

    // Narrow layout starts closed (no inline fit).
    expect(screenText(app)).not.toContain("#123");
    clickInRow(app, 0, "[Details ▸]");
    expect(screenText(app)).toContain("#123");

    app.press("escape");
    expect(harness.state.threadDetailsOpen).toBe(false);
    expect(screenText(app)).not.toContain("#123");

    clickInRow(app, 0, "[Details ▸]");
    expect(screenText(app)).toContain("#123");
    app.click(1, app.screen().length - 2);
    expect(harness.state.threadDetailsOpen).toBe(false);
  });

  test("pull request click uses canonical surfaceKey in inline thread details", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    installActions(harness);
    harness.actions.openRightPanelSurface = (kind, key) => {
      harness.calls.push(["openRightPanelSurface", kind, key]);
    };
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });
    expect(screenText(app)).toContain("#123");

    const pr = app.find("#123");
    expect(pr).not.toBeNull();
    app.click(pr!.x, pr!.y);
    const prCall = harness.calls.find(([name]) => name === "openRightPanelSurface");
    expect(String(prCall?.[2])).toBe("123");
  });

  test("Ctrl+I uses the fallback inline open state and toggles the panel without a store action", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    harness.actions.loadEarlierHistory = () => {
      harness.calls.push(["loadEarlierHistory"]);
    };
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });

    // Wide layout starts inline-open by default; Ctrl+I closes, second Ctrl+I reopens.
    expect(screenText(app)).toContain("#123");
    app.press("ctrl+i");
    expect(screenText(app)).not.toContain("#123");
    app.press("ctrl+i");
    expect(screenText(app)).toContain("#123");
  });
});

describe("load previous turns", () => {
  test("renders loading, error retry, and earlier-history banner states", () => {
    const loading = createHarness({ sidebarVisible: false, historyLoading: true });
    const loadingApp = createUiTestApp(loading, { columns: 110, rows: 26 });
    expect(screenText(loadingApp)).toContain("⟳ Loading earlier turns…");

    const failing = createHarness({ sidebarVisible: false, historyError: "boom" });
    installActions(failing);
    const failingApp = createUiTestApp(failing, { columns: 110, rows: 26 });
    expect(screenText(failingApp)).toContain("⚠ Failed to load earlier turns: boom");
    const retry = failingApp.find("[Retry]");
    expect(retry).not.toBeNull();
    failingApp.click(retry!.x, retry!.y);
    expect(failing.calls).toContainEqual(["loadEarlierHistory"]);

    const earlier = createHarness({ sidebarVisible: false, hasEarlierHistory: true });
    installActions(earlier);
    const earlierApp = createUiTestApp(earlier, { columns: 110, rows: 26 });
    const banner = earlierApp.find("Load earlier turns");
    expect(banner).not.toBeNull();
    earlierApp.click(banner!.x, banner!.y);
    expect(earlier.calls).toContainEqual(["loadEarlierHistory"]);
  });

  test("Enter and l load earlier history when the transcript is focused at scroll top", () => {
    const harness = createHarness({ sidebarVisible: false, hasEarlierHistory: true });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const transcriptText = app.find("Please implement the shell.");
    expect(transcriptText).not.toBeNull();
    app.click(transcriptText!.x, transcriptText!.y);
    expect(app.focused()).toBe("transcript/viewport");

    harness.calls.length = 0;
    app.press("enter");
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);
    harness.calls.length = 0;
    app.press("l");
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);
    app.press("enter");
    expect(harness.calls.filter(([name]) => name === "loadEarlierHistory")).toHaveLength(2);
  });
});

describe("composer card integration", () => {
  test("reserves the full card height and keeps its model picker opaque above the transcript", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 26,
      renderOptions: {
        renderComposer: (frame, rect, state, actions) => {
          renderT3ComposerCard(frame, rect, { state, actions });
        },
      },
    });

    const before = screenText(app);
    expect(before).toContain("Ask anything");
    expect(before).toContain("[↑ Send]");
    expect(before).toContain("╰");

    const model = app.find("gpt-5");
    expect(model).not.toBeNull();
    app.click(model!.x, model!.y);
    const opened = screenText(app);
    expect(opened).toContain("Search models...");
    expect(opened).not.toContain("Provider / Model");
    expect(opened).toContain("╰");
  });
});

describe("narrow TopBar layout and shell footer", () => {
  test("TopBar never overlaps right controls at 36 columns and has no duplicate Settings button", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 36, rows: 18 });
    const topRow = app.screen()[0] ?? "";
    expect(topRow).not.toContain("[⚙]");
    expect(topRow).not.toContain("[Env:");
    const panelX = topRow.lastIndexOf("[Panel");
    expect(panelX).toBeGreaterThanOrEqual(0);
    // Panel is the right-most control, flush with the right edge.
    expect(panelX + widthOf("[Panel ▸]")).toBeLessThanOrEqual(36);
    expect(topRow.slice(panelX + widthOf("[Panel ▸]")).trim()).toBe("");
    for (const row of app.screen()) expect(widthOf(row)).toBeLessThanOrEqual(36);
  });

  test("bottom footer pill bar is gone at rest and the row renders only the status message when present", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    harness.calls.length = 0;
    const renderOptions = {
      renderOverlays: (frame: Parameters<typeof renderMouseFooter>[0], overlayState: TuiAppState, overlayActions: Parameters<typeof renderMouseFooter>[2]) => {
        renderMouseFooter(frame, overlayState, overlayActions, createT3Styles(frame));
      },
    };
    const app = createUiTestApp(harness, { columns: 100, rows: 24, renderOptions });
    const restScreen = screenText(app);
    for (const label of ["[Commands]", "[Sidebar]", "[Panel]", "[Terminal]", "[Settings]"]) {
      expect(restScreen).not.toContain(label);
    }
    // The reclaimed bottom row belongs to the composer at rest, not to an action-pill footer.
    expect(app.screen()[app.screen().length - 1] ?? "").toContain("Ask anything");

    harness.state = { ...harness.state, statusMessage: "Copied to clipboard" };
    const withStatus = createUiTestApp(harness, { columns: 100, rows: 24, renderOptions });
    const footerLine = withStatus.screen()[withStatus.screen().length - 1] ?? "";
    expect(footerLine).toContain("Copied to clipboard");
    for (const label of ["[Commands]", "[Sidebar]", "[Panel]", "[Terminal]", "[Settings]"]) {
      expect(footerLine).not.toContain(label);
    }
    // The status row is informational only: clicking it dispatches nothing.
    withStatus.click(widthOf(footerLine.slice(0, footerLine.indexOf("Copied"))) + 1, withStatus.screen().length - 1);
    expect(harness.calls).toEqual([]);
  });

  test("No thread selected renders without dropdown marker or click action", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    harness.state = { ...harness.state, threads: [], activeThreadId: null };
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const topBar = app.screen()[0] ?? "";
    expect(topBar).not.toContain("No thread selected ▾");
    expect(app.screen()[2] ?? "").not.toContain("No thread selected");
    harness.calls.length = 0;
    app.click(widthOf(topBar.slice(0, Math.max(0, topBar.indexOf("t3code")))) + 2, 2);
    expect(harness.calls.some(([name]) => name === "openThreadActions" || name === "toggleThreadDetails")).toBe(false);
  });
});

describe("transcript find hit-target preservation", () => {
  test("Ctrl+F highlighting keeps markdown copy and link hit targets alive", async () => {
    const { highlightThreadFindMatches, findThreadMatches } = await import("../../src/ui/threadFind.ts");
    const { createNativeHighlightedMarkdown } = await import("../../src/diff/markdownHighlight.ts");
    const { markdownCodeCopyLineTargets, markdownLinkLineTargets } = await import("../../src/diff/nativeMarkdown.ts");
    const { createStyles, defaultTheme } = await import("tui");
    const renderer = createNativeHighlightedMarkdown(createStyles(), defaultTheme, undefined, { themeMode: "dark" });
    const rendered = renderer.render("```ts\nconst needle = 1;\n```\n\n[needle](https://example.com)", 52, { messageId: "find-m1" });
    const copyLine = rendered.lines.find((line) => markdownCodeCopyLineTargets(line).length > 0);
    const linkLine = rendered.lines.find((line) => markdownLinkLineTargets(line).length > 0);
    expect(copyLine).toBeDefined();
    expect(linkLine).toBeDefined();
    const lines = rendered.lines;
    const matches = findThreadMatches(lines, "needle");
    expect(matches.length).toBeGreaterThan(0);
    const highlighted = highlightThreadFindMatches(lines, matches, 0, 0, 0);
    const copyStill = highlighted.some((line) => markdownCodeCopyLineTargets(line).length > 0);
    const linkStill = highlighted.some((line) => markdownLinkLineTargets(line).length > 0);
    expect(copyStill).toBe(true);
    expect(linkStill).toBe(true);
  });
});
