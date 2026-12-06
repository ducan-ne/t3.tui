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
    const header = app.screen()[2] ?? "";

    expect(topBar).toContain("t3code / Parent mission / Implement TUI shell");
    expect(topBar).toContain("[Details ▾]");
    expect(topBar).toContain("[Panel ▸]");

    expect(header).not.toContain("connected");
    expect(header).not.toContain("claude-");
    expect(header).not.toContain("gpt-");
    expect(header).not.toContain("Implement TUI shell");
    expect(header).not.toContain("[Panel ▸]");
    expect(header).not.toContain("⑂ main");
    expect(header).toContain("● working");
    expect(header).toContain("[+12 -3]");
    expect(header).toContain("[■ Stop]");

    clickInRow(app, 2, "[■ Stop]");
    expect(harness.calls).toContainEqual(["stopActiveRun"]);

    const noDiff = createHarness({ sidebarVisible: false, diffFiles: [] });
    const noDiffApp = createUiTestApp(noDiff, { columns: 110, rows: 26 });
    expect(noDiffApp.screen()[2] ?? "").not.toContain("[±0]");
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

    expect(harness.calls).toContainEqual(["selectProject", "p1"]);
    expect(harness.calls).toContainEqual(["selectThread", "parent"]);
    expect(harness.calls).toContainEqual(["toggleThreadDetails"]);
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

    expect(harness.calls).toContainEqual(["selectProject", "p1"]);
    expect(harness.calls).toContainEqual(["setActiveView", "threads"]);
    expect(harness.calls).toContainEqual(["toggleThreadDetails"]);
  });
});

describe("thread details panel", () => {
  test("opens all eight blocks, invokes customizer settings, and closes with Escape", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });

    clickInRow(app, 0, "[Details ▾]");
    let screen = screenText(app);
    expect(screen).toContain("Thread details");
    expect(screen).toContain("Workspace");
    expect(screen).toContain("Model");
    expect(screen).toContain("gpt-5");
    expect(screen).toContain("Branch");
    expect(screen).toContain("main");
    expect(screen).toContain("Pull Requests");
    expect(screen).toContain("#123 Ship breadcrumbs");
    expect(screen).toContain("Linked Issues");
    expect(screen).toContain("T3-1 Linked issue");
    expect(screen).toContain("Subagents");
    expect(screen).toContain("Checkpoints");
    expect(screen).toContain("Turn #1");
    expect(screen).not.toContain("Plan / Tasks");
    expect(screen).not.toContain("Context & Usage");

    app.press("end");
    screen = screenText(app);
    expect(screen).toContain("Customize");
    expect(screen).toContain("Show context & usage");
    expect(screen).toContain("Usage details");

    const toggle = app.find("Show context & usage");
    expect(toggle).not.toBeNull();
    app.click(toggle!.x, toggle!.y);
    const patchCall = harness.calls.find(([name]) => name === "updateClientSettings");
    expect(patchCall).toBeDefined();
    const patch = patchCall?.[1] as { readonly threadDetailsItems?: Record<string, unknown> } | undefined;
    expect(patch?.threadDetailsItems?.usage).toBe(true);

    app.press("escape");
    expect(harness.state.threadDetailsOpen).toBe(false);
    expect(screenText(app)).not.toContain("Thread details");
  });

  test("clicking the close button or outside backdrop closes ThreadDetails", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });

    clickInRow(app, 0, "[Details ▾]");
    expect(screenText(app)).toContain("Thread details");

    const close = app.find("×");
    expect(close).not.toBeNull();
    app.click(close!.x, close!.y);
    expect(harness.state.threadDetailsOpen).toBe(false);
    expect(screenText(app)).not.toContain("Thread details");

    clickInRow(app, 0, "[Details ▾]");
    expect(screenText(app)).toContain("Thread details");
    app.click(1, app.screen().length - 2);
    expect(harness.state.threadDetailsOpen).toBe(false);
  });

  test("pull request click uses canonical surfaceKey and checkpoint click passes runId", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    installActions(harness);
    harness.actions.openRightPanelSurface = (kind, key) => {
      harness.calls.push(["openRightPanelSurface", kind, key]);
    };
    harness.actions.openCheckpointsSurface = (runId) => {
      harness.calls.push(["openCheckpointsSurface", runId]);
    };
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });
    clickInRow(app, 0, "[Details ▾]");
    expect(screenText(app)).toContain("Thread details");

    const pr = app.find("#123 Ship breadcrumbs");
    expect(pr).not.toBeNull();
    app.click(pr!.x, pr!.y);
    const prCall = harness.calls.find(([name]) => name === "openRightPanelSurface");
    expect(String(prCall?.[2])).toBe("123");

    const turn = app.find("Turn #1");
    expect(turn).not.toBeNull();
    app.click(turn!.x, turn!.y);
    const checkpointCall = harness.calls.find(([name]) => name === "openCheckpointsSurface");
    expect(checkpointCall?.[1]).toBe("run-1");
  });

  test("Ctrl+I uses the fallback open state and toggles the panel without a store action", () => {
    const harness = createHarness({ sidebarVisible: false, ...detailsState() });
    harness.actions.loadEarlierHistory = () => {
      harness.calls.push(["loadEarlierHistory"]);
    };
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });

    expect(screenText(app)).not.toContain("Thread details");
    app.press("ctrl+i");
    expect(screenText(app)).toContain("Thread details");
    expect(app.focused()).toBe("t3-thread-details/content");
    app.press("ctrl+i");
    expect(screenText(app)).not.toContain("Thread details");
  });
});

describe("load previous turns", () => {
  test("renders loading, error retry, and earlier-history banner states", () => {
    const loading = createHarness({ sidebarVisible: false, historyLoading: true });
    const loadingApp = createUiTestApp(loading, { columns: 110, rows: 26 });
    expect(screenText(loadingApp)).toContain("⟳ Loading previous turns…");

    const failing = createHarness({ sidebarVisible: false, historyError: "boom" });
    installActions(failing);
    const failingApp = createUiTestApp(failing, { columns: 110, rows: 26 });
    expect(screenText(failingApp)).toContain("⚠ Failed to load previous turns: boom");
    const retry = failingApp.find("[Retry]");
    expect(retry).not.toBeNull();
    failingApp.click(retry!.x, retry!.y);
    expect(failing.calls).toContainEqual(["loadEarlierHistory"]);

    const earlier = createHarness({ sidebarVisible: false, hasEarlierHistory: true });
    installActions(earlier);
    const earlierApp = createUiTestApp(earlier, { columns: 110, rows: 26 });
    const banner = earlierApp.find("↑ Load previous turns");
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
    expect(before).toContain("Ask anything...");
    expect(before).toContain("[↑ Send]");
    expect(before).toContain("╰");

    const model = app.find("gpt-5");
    expect(model).not.toBeNull();
    app.click(model!.x, model!.y);
    const opened = screenText(app);
    expect(opened).toContain("Provider / Model");
    expect(opened).toContain("╰");
  });
});

describe("narrow TopBar layout and shell footer", () => {
  test("TopBar never overlaps right controls at 36 columns", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 36, rows: 18 });
    const topRow = app.screen()[0] ?? "";
    const settingsX = topRow.lastIndexOf("[⚙]");
    expect(settingsX).toBeGreaterThanOrEqual(0);
    const panelX = topRow.lastIndexOf("[Panel");
    expect(panelX).toBeGreaterThanOrEqual(0);
    expect(panelX + widthOf("[Panel ▸]")).toBeLessThanOrEqual(settingsX);
    for (const row of app.screen()) expect(widthOf(row)).toBeLessThanOrEqual(36);
  });

  test("footer pills dispatch shell actions with a single click", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    harness.actions.setModal = (modal) => {
      harness.calls.push(["setModal", modal]);
    };
    harness.actions.toggleSidebar = () => {
      harness.calls.push(["toggleSidebar"]);
    };
    harness.actions.toggleDiffDrawer = () => {
      harness.calls.push(["toggleDiffDrawer"]);
    };
    harness.calls.length = 0;
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 24,
      renderOptions: {
        renderOverlays: (frame, overlayState, overlayActions) => {
          renderMouseFooter(frame, overlayState, overlayActions, createT3Styles(frame));
        },
      },
    });
    const footerRow = app.screen().length - 1;
    const line = app.screen()[footerRow] ?? "";
    for (const [label, call] of [
      ["[Commands]", "setModal"],
      ["[Sidebar]", "toggleSidebar"],
      ["[Panel]", "toggleDiffDrawer"],
      ["[Settings]", "setModal"],
    ] as const) {
      const x = line.indexOf(label);
      expect(x).toBeGreaterThanOrEqual(0);
      harness.calls.length = 0;
      app.click(widthOf(line.slice(0, x)) + 1, footerRow);
      expect(harness.calls.some(([name]) => name === call)).toBe(true);
    }
  });

  test("No thread selected renders without dropdown marker or click action", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);
    harness.state = { ...harness.state, threads: [], activeThreadId: null };
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const headerRow = app.screen()[2] ?? "";
    expect(headerRow).toContain("No thread selected");
    expect(headerRow).not.toContain("No thread selected ▾");
    harness.calls.length = 0;
    const x = headerRow.indexOf("No thread selected");
    app.click(widthOf(headerRow.slice(0, x)) + 2, 2);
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
