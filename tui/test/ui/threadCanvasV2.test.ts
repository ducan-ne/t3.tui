import { describe, expect, test } from "bun:test";
import type { T3ThreadCheckpointSummary } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function wave2Actions(harness: UiHarness): void {
  harness.actions.stopActiveRun = () => {
    harness.calls.push(["stopActiveRun"]);
  };
  harness.actions.loadEarlierHistory = () => {
    harness.calls.push(["loadEarlierHistory"]);
  };
}

describe("thread canvas v2 header actions and history", () => {
  test("the thread canvas has no header row, so [■ Stop] lives only in the composer controls", () => {
    const harness = createHarness({ sidebarVisible: false, activeRunActive: true, canStopRun: true });
    wave2Actions(harness);
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });

    expect(app.find("[■ Stop]")).toBeNull();
    // Web parity: no invented "❯ user" role header; the first transcript row is the user bubble.
    expect(app.screen()[1] ?? "").toContain("▌ Please implement the shell.");
    expect(app.screen()[1] ?? "").not.toContain("user");
  });

  test("clicking the diff stats pill toggles the diff drawer", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });

    const stats = app.find("+12 -3");
    expect(stats).not.toBeNull();
    app.click(stats!.x, stats!.y);
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
    expect(harness.state.diffDrawerVisible).toBe(true);
  });

  test("keeps provider, model, branch, and worktree badges out of the thread header", () => {
    const harness = createHarness({ sidebarVisible: false });
    harness.state = {
      ...harness.state,
      threads: harness.state.threads.map((thread) =>
        thread.id === "t1"
          ? { ...thread, provider: "codex", modelLabel: "gpt-5", worktreePath: "/work/t3/.t3/worktrees/parity-shell" }
          : thread,
      ),
    };
    const app = createUiTestApp(harness, { columns: 130, rows: 26 });
    const topBar = app.screen()[0] ?? "";
    const header = app.screen()[2] ?? "";
    expect(topBar).toContain("t3code / Implement TUI shell");
    expect(header).not.toContain("Implement TUI shell");
    expect(header).not.toContain("[main]");
    expect(header).not.toContain("[wt:");
    expect(header).not.toContain("codex");
    expect(header).not.toContain("gpt-5");
  });

  test("clicking Load earlier turns invokes the history action", () => {
    const harness = createHarness({ sidebarVisible: false, hasEarlierHistory: true });
    wave2Actions(harness);
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });

    const banner = app.find("↑ Load earlier turns");
    expect(banner).not.toBeNull();
    app.click(banner!.x, banner!.y);
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);

    harness.calls.length = 0;
    expect(app.focused()).toBe("t3-load-earlier/button");
    app.press("enter");
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);
  });
});

describe("thread canvas v2 scrollable history banner", () => {
  test("Load earlier turns scrolls with the transcript: hidden at the bottom, visible and clickable at the top", () => {
    const feedEntries = Array.from({ length: 30 }, (_, index) => ({
      type: "message",
      id: `u-${index}`,
      createdAt: "2026-01-01T00:00:00.000Z",
      message: { id: `u-${index}`, role: "user", text: `question ${index}`, attachments: [], runId: `run-${index}`, streaming: false, visibility: "visible" },
    })) as never[];
    const harness = createHarness({ sidebarVisible: false, messages: [], feedEntries, hasEarlierHistory: true });
    wave2Actions(harness);
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });

    expect(screenText(app)).toContain("question 29");
    expect(screenText(app)).not.toContain("↑ Load earlier turns");
    for (let step = 0; step < 50; step += 1) app.wheel(40, 8, "up");
    const banner = app.find("↑ Load earlier turns");
    expect(banner).not.toBeNull();
    app.click(banner!.x, banner!.y);
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);
  });
});

describe("thread canvas v2 work log", () => {
  test("renders checkpoint summary badges beside matching assistant turns", () => {
    const checkpoint = {
      runId: "run-1",
      checkpointTurnCount: 1,
      checkpointRef: "refs/t3/checkpoints/one",
      status: "ready",
      files: [],
      filesTotal: { count: 1, additions: 7, deletions: 2 },
      assistantMessageId: "m2",
      completedAt: "2026-12-05T12:00:05.000Z",
    } as unknown as T3ThreadCheckpointSummary;
    const harness = createHarness({ sidebarVisible: false, checkpoints: [checkpoint] });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });

    expect(screenText(app)).toContain("checkpoint #1 · +7 -2");
  });

  test("suppresses noisy system tool-activity filler while keeping compact tool cards", () => {
    const harness = createHarness({
      sidebarVisible: false,
      messages: [
        {
          id: "activity-1",
          role: "system",
          text: "1 tool activity",
          tools: [
            {
              id: "tool-compact",
              kind: "read",
              title: "Read compactly",
              target: "src/ui/threadView.ts",
              status: "completed",
              collapsed: true,
            },
          ],
        },
      ],
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const screen = screenText(app);
    expect(screen).not.toContain("system · 1 tool activity");
    expect(screen).toContain("Read compactly");
  });

  test("toggles the highlighted tool card with e", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    app.press("tab");
    app.press("tab");
    expect(app.focused()).toBe("t3-tool-cards/content");
    app.press("e");
    expect(harness.calls).toContainEqual(["toggleToolCard", "tool-1"]);
  });
});

describe("in-thread find", () => {
  function findHarness() {
    const lines = Array.from({ length: 34 }, (_, index) =>
      index === 0 || index === 12 || index === 24 ? `needle occurrence ${index}` : `filler row ${index}`,
    );
    return createHarness({
      sidebarVisible: false,
      messages: [{ id: "find-message", role: "user", text: lines.join("\n") }],
    });
  }

  test("Ctrl+F counts matches, navigates next/previous, scrolls, highlights, and Esc closes", () => {
    const harness = findHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });

    expect(screenText(app)).not.toContain("needle occurrence 0");
    app.press("ctrl+f");
    expect(app.focused()).toBe("t3-thread-find/field");
    expect(screenText(app)).toContain("Find:");

    app.type("needle");
    expect(screenText(app)).toContain("1/3");
    expect(screenText(app)).toContain("needle occurrence 0");
    const firstRow = app.screen().findIndex((row) => row.includes("needle occurrence 0"));
    expect(firstRow).toBeGreaterThanOrEqual(0);
    const needleX = app.screen()[firstRow]?.indexOf("needle") ?? -1;
    expect(needleX).toBeGreaterThanOrEqual(0);
    expect(app.cell(needleX, firstRow).inverse).toBe(true);

    app.press("enter");
    expect(screenText(app)).toContain("2/3");
    expect(screenText(app)).toContain("needle occurrence 12");
    app.press("shift+enter");
    expect(screenText(app)).toContain("1/3");
    app.press("f3");
    expect(screenText(app)).toContain("2/3");
    app.press("shift+f3");
    expect(screenText(app)).toContain("1/3");

    app.press("escape");
    expect(screenText(app)).not.toContain("Find:");
    expect(app.focused()).toBe("composer/field");
  });

  test("n and N navigate matches while the transcript has focus", () => {
    const harness = findHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    app.press("ctrl+f");
    app.type("needle");
    app.click(8, 7);
    expect(app.focused()).toBe("transcript/viewport");
    app.press("n");
    expect(screenText(app)).toContain("2/3");
    app.press("N");
    expect(screenText(app)).toContain("1/3");
  });
});

describe("multi-select and mouse prompt parity", () => {
  test("space toggles multi-select choices and Enter submits comma-joined ids", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "multi-1",
        prompt: "Choose all applicable targets",
        questions: [{ id: "q", question: "Choose all applicable targets", multiSelect: true, options: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
          { id: "gamma", label: "Gamma" },
        ] }],
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });

    expect(app.focused()).toBe("t3-user-input/content");
    expect(screenText(app)).toContain("[ ] 1 Alpha");
    app.press(" ");
    expect(screenText(app)).toContain("[x] 1 Alpha");
    app.press("down");
    app.press(" ");
    expect(screenText(app)).toContain("[x] 2 Beta");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondUserInput", "multi-1", { q: ["Alpha", "Beta"] }]);
  });

  test("mouse click toggles a multi-select choice", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "multi-mouse",
        prompt: "Choose targets",
        questions: [{ id: "q", question: "Choose targets", multiSelect: true, options: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
        ] }],
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const beta = app.find("2 Beta");
    expect(beta).not.toBeNull();
    app.click(beta!.x, beta!.y);
    expect(screenText(app)).toContain("[x] 2 Beta");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondUserInput", "multi-mouse", { q: ["Beta"] }]);
  });

  test("mouse click submits approval options and single-select input choices", () => {
    const approval = createHarness({
      sidebarVisible: false,
      pendingApproval: {
        id: "approval-mouse",
        title: "Run command",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    });
    const approvalApp = createUiTestApp(approval, { columns: 110, rows: 26 });
    const deny = approvalApp.find("Deny");
    expect(deny).not.toBeNull();
    approvalApp.click(deny!.x, deny!.y);
    expect(approval.calls).toContainEqual(["respondApproval", "approval-mouse", "deny"]);

    const input = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "single-mouse",
        prompt: "Choose one",
        questions: [{ id: "q", question: "Choose one", options: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
        ] }],
      },
    });
    const inputApp = createUiTestApp(input, { columns: 110, rows: 26 });
    const beta = inputApp.find("2 Beta");
    expect(beta).not.toBeNull();
    inputApp.click(beta!.x, beta!.y);
    expect(input.calls).toContainEqual(["respondUserInput", "single-mouse", { q: "Beta" }]);
  });
});

describe("thread find helpers", () => {
  test("computes exact case-insensitive matches and wraps navigation indexes", async () => {
    const helpers = await import("../../src/ui/threadFind.ts");
    const lines = [
      [{ text: "Alpha needle beta", style: 0 }],
      [{ text: "NEEDLE needle", style: 0 }],
      [{ text: "space needle ", style: 0 }],
    ];
    const matches = helpers.findThreadMatches(lines, "Needle");
    expect(matches).toHaveLength(4);
    expect(matches.map((match) => [match.lineIndex, match.start, match.end, match.index])).toEqual([
      [0, 6, 12, 0],
      [1, 0, 6, 1],
      [1, 7, 13, 2],
      [2, 6, 12, 3],
    ]);
    expect(helpers.findThreadMatches(lines, " needle ")).toHaveLength(2);
    expect(helpers.stepThreadFindIndex(0, 3, -1)).toBe(2);
    expect(helpers.stepThreadFindIndex(2, 3, 1)).toBe(0);
    expect(helpers.formatThreadFindCount(2, 3)).toBe("3/3");
    expect(helpers.formatThreadFindCount(0, 0)).toBe("0/0");
  });

  test("n and N navigate from the find input after the query has been submitted once", () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      index % 10 === 0 ? `needle occurrence ${index}` : `filler row ${index}`,
    );
    const harness = createHarness({
      sidebarVisible: false,
      messages: [{ id: "find-input-nav", role: "user", text: lines.join("\n") }],
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    app.press("ctrl+f");
    app.type("needle");
    expect(screenText(app)).toContain("1/3");
    app.press("enter");
    expect(screenText(app)).toContain("2/3");
    expect(app.focused()).toBe("t3-thread-find/field");
    app.press("n");
    expect(screenText(app)).toContain("3/3");
    app.press("N");
    expect(screenText(app)).toContain("2/3");
  });
});
