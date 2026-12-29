import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { widthOf } from "tui";

import {
  measureInlineThreadDetailsWidth,
  renderThreadDetailsPanel,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  toggleThreadDetailsOpen,
} from "../../src/ui/threadDetails/index.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function installActions(harness: UiHarness): void {
  harness.actions.toggleThreadDetails = () => {
    harness.calls.push(["toggleThreadDetails"]);
    harness.state = {
      ...harness.state,
      threadDetailsOpen: harness.state.threadDetailsOpen !== true,
    };
  };
  harness.actions.setThreadDetailsInlineOpen = (open) => {
    harness.calls.push(["setThreadDetailsInlineOpen", open]);
    harness.state = { ...harness.state, threadDetailsInlineOpen: open };
  };
  harness.actions.updateThreadDetailsOrder = (order) => {
    harness.calls.push(["updateThreadDetailsOrder", order]);
    harness.state = {
      ...harness.state,
      clientSettings: {
        ...(harness.state.clientSettings ?? {}),
        threadDetailsOrder: [...order],
      } as unknown as TuiAppState["clientSettings"],
    };
  };
  harness.actions.updateClientSettings = (patch) => {
    harness.calls.push(["updateClientSettings", patch]);
    harness.state = {
      ...harness.state,
      clientSettings: {
        ...(harness.state.clientSettings ?? {}),
        ...patch,
      } as unknown as TuiAppState["clientSettings"],
    };
  };
  harness.actions.setActiveView = (view) => {
    harness.calls.push(["setActiveView", view]);
  };
  harness.actions.openRightPanelSurface = (kind, key) => {
    harness.calls.push(["openRightPanelSurface", kind, key]);
  };
}

function richState(): Partial<TuiAppState> {
  return {
    sidebarVisible: false,
    activeContextWindow: {
      usedTokens: 42_000,
      maxTokens: 200_000,
      usedPercentage: 21,
      remainingTokens: 158_000,
      autoCompactThreshold: 160_000,
    } as unknown as TuiAppState["activeContextWindow"],
    usageSummary: {
      rateLimits: [
        {
          provider: "claude",
          window: {
            id: "5h",
            label: "5h",
            usedPercent: 18,
          },
        },
      ],
    },
    serverConfig: {
      environment: { capabilities: {} },
      settings: {},
      providers: [],
      hostPressure: {
        cpu: "none",
        memory: "elevated",
        disk: "none",
        diskFreeBytes: 120 * 1024 * 1024 * 1024,
        cpuUtilization: 0.45,
        memoryUsedPercent: 62,
      },
    } as unknown as TuiAppState["serverConfig"],
    pullRequestEntries: [
      {
        number: 101,
        title: "First PR",
        projectId: "p1",
        threadId: "t1",
        headBranch: "main",
        state: "open",
        checksState: "passing",
      },
      {
        number: 102,
        title: "Second chained PR",
        projectId: "p1",
        threadId: "t1",
        headBranch: "main",
        state: "open",
        isDraft: true,
      },
    ],
    issueEntries: [
      {
        key: "T3-42",
        displayKey: "T3-42",
        title: "Parity issue",
        projectId: "p1",
        state: "open",
      },
    ],
    activeThreadProjection: {
      thread: {
        id: "t1",
        projectId: "p1",
        title: "Implement TUI shell",
        branch: "main",
        worktreePath: "/work/t3code/.worktrees/t1",
        lineage: {
          parentThreadId: "t-parent",
          relationshipToParent: "subagent",
        },
      },
      runs: [],
      plans: [],
      turnItems: [
        {
          id: "todo-1",
          type: "todo_list",
          steps: [
            { id: "s1", text: "Read upstream", status: "completed", durationMs: 12_000 },
            { id: "s2", text: "Implement card", status: "running" },
            { id: "s3", text: "Run tests", status: "pending" },
          ],
        },
      ],
      visibleTurnItems: [],
      pendingApprovals: [],
      pendingUserInputs: [],
      providerThreads: [],
      attempts: [],
      nodes: [],
      providerTurns: [],
      providerSessions: [],
      activities: [],
      subagents: [],
    } as unknown as TuiAppState["activeThreadProjection"],
    threads: [
      {
        id: "t-parent",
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
        worktreePath: "/work/t3code/.worktrees/t1",
        parentThreadId: "t-parent",
        status: "working",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      },
      {
        id: "t-child",
        projectId: "p1",
        environmentId: "env",
        title: "Child side chat",
        parentThreadId: "t1",
        status: "working",
        updatedAt: "2026-01-01T00:00:00.000Z",
        unreadCount: 0,
      },
    ],
    terminalSessions: [
      { id: "srv-1", title: "Vite dev", status: "running", isServer: true },
    ],
    activeQueueWorkflow: {
      activeRun: null,
      queuedRuns: [{ run: { id: "q1" }, text: "Follow-up automation" }],
    } as unknown as TuiAppState["activeQueueWorkflow"],
  };
}

describe("Thread Details upstream desktop layout parity", () => {
  test("measureInlineThreadDetailsWidth computes cardWidth and fits threshold", () => {
    const harness = createHarness({ sidebarVisible: false });
    installActions(harness);

    // Wide terminal (110 cols): round(110 * 0.28) = 31; 110 - 31 - 2 = 77 >= 54 -> fits, returns 32
    expect(
      measureInlineThreadDetailsWidth(
        { x: 0, y: 0, columns: 110, rows: 30 },
        harness.state,
        harness.actions,
      ),
    ).toBe(32);

    // Narrow terminal (80 cols): cardWidth = 28; 80 - 28 - 2 = 50 < 54 -> does not fit, returns 0
    expect(
      measureInlineThreadDetailsWidth(
        { x: 0, y: 0, columns: 80, rows: 30 },
        harness.state,
        harness.actions,
      ),
    ).toBe(0);

    // Short terminal (9 rows < 10) -> does not fit, returns 0
    expect(
      measureInlineThreadDetailsWidth(
        { x: 0, y: 0, columns: 110, rows: 9 },
        harness.state,
        harness.actions,
      ),
    ).toBe(0);

    // Explicitly toggled off -> returns 0
    harness.state = { ...harness.state, threadDetailsInlineOpen: false };
    expect(
      measureInlineThreadDetailsWidth(
        { x: 0, y: 0, columns: 110, rows: 30 },
        harness.state,
        harness.actions,
      ),
    ).toBe(0);
  });

  test("inline docked card renders open by default on wide terminals without backdrop or focus trap", () => {
    const harness = createHarness(richState());
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    const screen = screenText(app);

    // Renders inline content without title bar or in-list Customize section
    expect(screen).toContain("Run on · test-env");
    // Locked server worktree row shows the worktree basename (or "Local checkout"), not a generic label.
    expect(screen).toContain("▸ t1");
    expect(screen).toContain("Open in editor");
    expect(screen).toContain("#101: First PR");
    expect(screen).toContain("T3-42: Parity issue");
    expect(screen).not.toContain("Thread details");
    expect(screen).not.toContain("Customize");

    // Chat transcript & composer stay interactive (no focus trap, no backdrop scrim)
    const composer = app.find("Ask anything");
    if (composer !== null) {
      app.click(composer.x, composer.y);
    }
    expect(app.focused()).not.toBe("t3-thread-details/content");

    // Toggling via Ctrl+I hides inline card while keeping popover closed
    app.press("ctrl+i");
    expect(harness.state.threadDetailsInlineOpen).toBe(false);
    expect(harness.state.threadDetailsOpen).not.toBe(true);
    expect(screenText(app)).not.toContain("Run on · test-env");

    // Ctrl+I again reopens inline card
    app.press("ctrl+i");
    expect(harness.state.threadDetailsInlineOpen).toBe(true);
    expect(screenText(app)).toContain("Run on · test-env");
  });

  test("narrow terminal falls back to popover anchored top-right and closes on Escape", () => {
    const harness = createHarness(richState());
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 72, rows: 28 });

    // Closed by default on narrow terminal
    expect(screenText(app)).not.toContain("Run on · test-env");

    // Ctrl+I opens popover
    app.press("ctrl+i");
    expect(harness.state.threadDetailsOpen).toBe(true);
    expect(screenText(app)).toContain("Run on · test-env");

    // Escape closes popover
    app.press("escape");
    expect(harness.state.threadDetailsOpen).toBe(false);
    expect(screenText(app)).not.toContain("Run on · test-env");
  });

  test("pressing m or clicking [Choose what to show] opens Show in thread details customize menu", () => {
    const harness = createHarness(richState());
    installActions(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });

    // Focus the card by clicking an item, then press 'm'
    const editorRow = app.find("Open in editor");
    expect(editorRow).not.toBeNull();
    app.click(editorRow!.x, editorRow!.y);
    app.press("m");

    let screen = screenText(app);
    expect(screen).toContain("Show in thread details");
    expect(screen).toContain("[✓] Environment");
    expect(screen).toContain("[✓] Local checkout or worktree");
    expect(screen).toContain("[ ] Git actions");
    expect(screen).toContain("[ ] Usage limits");
    expect(screen).toContain("[Reset to default]");

    // Toggle Usage limits ON
    const usageMenu = app.find("[ ] Usage limits");
    expect(usageMenu).not.toBeNull();
    app.click(usageMenu!.x, usageMenu!.y);
    expect(
      (harness.state.clientSettings?.threadDetailsItems as Record<string, boolean> | undefined)
        ?.usage,
    ).toBe(true);

    // Click Reset to default
    const resetBtn = app.find("[Reset to default]");
    expect(resetBtn).not.toBeNull();
    app.click(resetBtn!.x, resetBtn!.y);
    expect(harness.state.clientSettings?.threadDetailsItems).toEqual({});
    expect(harness.state.clientSettings?.threadDetailsOrder).toEqual([]);

    app.press("escape");
    expect(screenText(app)).not.toContain("Show in thread details");

    // When all blocks are hidden, [Choose what to show] appears centered
    harness.state = {
      ...harness.state,
      clientSettings: {
        threadDetailsItems: {
          environment: false,
          openIn: false,
          scripts: false,
          branch: false,
          gitActions: false,
          changes: false,
          servers: false,
          automations: false,
          lineage: false,
          sideChats: false,
          tasks: false,
          usage: false,
          context: false,
          machineLoad: false,
        },
      } as unknown as TuiAppState["clientSettings"],
    };
    const emptyApp = createUiTestApp(harness, { columns: 120, rows: 32 });
    const chooseBtn = emptyApp.find("[Choose what to show]");
    expect(chooseBtn).not.toBeNull();
    emptyApp.click(chooseBtn!.x, chooseBtn!.y);
    expect(screenText(emptyApp)).toContain("Show in thread details");
  });

  test("canonical visibility defaults, hairline bars, collapsible tasks & PRs, [ / ] reorder, and draft hiding", () => {
    // Default visibility check
    const defaults = resolveThreadDetailsVisibility({});
    expect(defaults.environment).toBe(true);
    expect(defaults.openIn).toBe(true);
    expect(defaults.scripts).toBe(true);
    expect(defaults.branch).toBe(true);
    expect(defaults.gitActions).toBe(false);
    expect(defaults.workspace).toBe(true);
    expect(defaults.repositories).toBe(true);
    expect(defaults.changes).toBe(true);
    expect(defaults.servers).toBe(true);
    expect(defaults.automations).toBe(true);
    expect(defaults.lineage).toBe(true);
    expect(defaults.sideChats).toBe(true);
    expect(defaults.tasks).toBe(false);
    expect(defaults.usage).toBe(false);
    expect(defaults.context).toBe(false);
    expect(defaults.machineLoad).toBe(false);

    // threadDetailsUsageEnabled turns on usage & context
    const legacyUsage = resolveThreadDetailsVisibility({ threadDetailsUsageEnabled: true });
    expect(legacyUsage.usage).toBe(true);
    expect(legacyUsage.context).toBe(true);

    // Enable tasks, usage, context, machineLoad
    const harness = createHarness({
      ...richState(),
      clientSettings: {
        threadDetailsItems: {
          tasks: true,
          usage: true,
          context: true,
          machineLoad: true,
        },
      } as unknown as TuiAppState["clientSettings"],
    });
    installActions(harness);
    // The inline card caps its height above the composer and drops to compact density (non-interactive Tasks)
    // when it cannot fit, so use a terminal tall enough for the full-density card.
    const app = createUiTestApp(harness, { columns: 120, rows: 48 });
    let screen = screenText(app);

    // Hairline bars for Context, Usage limits, and Machine Load
    expect(screen).toContain("Context");
    expect(screen).toContain("42k/200k");
    expect(screen).toContain("5h");
    expect(screen).toContain("82% left");
    expect(screen).toContain("CPU");
    expect(screen).toContain("45%");
    expect(screen).toContain("Mem");
    expect(screen).toContain("62%");
    expect(screen).toContain("Disk");
    expect(screen).toContain("━");

    // Clicking usage limit row opens "usage" workspace view
    const usageRow = app.find("82% left");
    expect(usageRow).not.toBeNull();
    app.click(usageRow!.x, usageRow!.y);
    expect(harness.calls).toContainEqual(["setActiveView", "usage"]);

    // Collapsible PRs: #101 shown, #102 hidden behind Show 1 more
    expect(screen).toContain("#101: First PR");
    expect(screen).not.toContain("#102: Second chained PR");
    const showMorePr = app.find("Show 1 more");
    expect(showMorePr).not.toBeNull();
    app.click(showMorePr!.x, showMorePr!.y);
    screen = screenText(app);
    expect(screen).toContain("#102: Second chained PR");
    expect(screen).toContain("Show less");

    // Collapsible Tasks: collapsed by default showing current step + count
    expect(screen).toContain("Tasks · Implement card");
    expect(screen).toContain("1/3 ▸");
    const tasksRow = app.find("1/3 ▸");
    expect(tasksRow).not.toBeNull();
    app.click(tasksRow!.x, tasksRow!.y);
    screen = screenText(app);
    expect(screen).toContain("✓ Read upstream");
    expect(screen).toContain("12s");
    expect(screen).toContain("◐ Implement card");
    expect(screen).toContain("○ Run tests");

    // [ and ] reorder blocks
    app.press("]");
    expect(
      harness.calls.some(([name]) => name === "updateThreadDetailsOrder"),
    ).toBe(true);
    const order = resolveThreadDetailsOrder(harness.state.clientSettings ?? {});
    expect(order.length).toBeGreaterThan(0);

    // Draft awareness hides Servers, Automations, Lineage/Side chats
    const draftHarness = createHarness({
      ...richState(),
      activeDraft: {
        draftId: "d1",
        projectId: "p1",
        environmentId: "env",
        projectTitle: "t3code",
        envMode: "worktree",
        branch: "feat/draft",
        worktreePath: null,
      },
    });
    installActions(draftHarness);
    const draftApp = createUiTestApp(draftHarness, { columns: 120, rows: 32 });
    const draftScreen = screenText(draftApp);
    expect(draftScreen).toContain("feat/draft");
    expect(draftScreen).not.toContain("Vite dev");
    expect(draftScreen).toContain("New worktree");
    // A queued prompt above the composer shares the automation's label, so only inspect the card lane (right of the transcript).
    const draftCardLane = draftApp.screen().map((row) => row.slice(84)).join("\n");
    expect(draftCardLane).not.toContain("Follow-up automation");
    expect(draftScreen).not.toContain("Parent: Parent mission");
    expect(draftScreen).not.toContain("Child side chat");
  });

  test("narrow popover traps clicks/keys inside the card, Usage does not force Context ON, and clientSettings reset persists", async () => {
    const { saveClientSettingsOverride, loadClientSettings } = await import("../../src/platform/clientSettings.ts");
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    // 1. Turning Usage ON does NOT force Context ON.
    const vis = resolveThreadDetailsVisibility({ threadDetailsItems: { usage: true } });
    expect(vis.usage).toBe(true);
    expect(vis.context).toBe(false);

    // 2. Atomic replace for threadDetailsItems persists toggling back to default and Reset to default.
    const dir = mkdtempSync(join(tmpdir(), "t3-td-persist-"));
    try {
      const env = { ...process.env, T3_HOME: dir, T3_TUI_CONFIG_DIR: join(dir, "cfg") };
      saveClientSettingsOverride({ threadDetailsItems: { tasks: true } }, env);
      expect(loadClientSettings(env).settings.threadDetailsItems).toEqual({ tasks: true });
      saveClientSettingsOverride({ threadDetailsItems: {} }, env);
      expect(loadClientSettings(env).settings.threadDetailsItems).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // 3. Narrow popover is trapped: clicking a row inside activates it instead of dismissing, and `m` opens customize menu.
    const harness = createHarness({ ...richState(), sidebarVisible: false });
    installActions(harness);
    const opened: string[] = [];
    harness.actions.openRightPanelSurface = (kind, key) => {
      opened.push(`${kind}:${key}`);
    };
    const app = createUiTestApp(harness, { columns: 72, rows: 28 });
    app.press("ctrl+i");
    expect(screenText(app)).toContain("#101");
    const pr = app.find("#101");
    expect(pr).not.toBeNull();
    app.click(pr!.x, pr!.y);
    expect(opened).toContain("pull-request:101");
    expect(harness.state.threadDetailsOpen).toBe(true);
    app.type("m");
    expect(screenText(app)).toContain("Show in thread details");
    app.press("escape");

    // 4. Resizing narrow (popover open) -> wide -> narrow clears threadDetailsOpen so popover does not reopen unasked.
    expect(harness.state.threadDetailsOpen).toBe(true);
    app.resize(120, 32);
    app.frame.redraw();
    expect(harness.state.threadDetailsOpen).toBe(false);
    app.resize(72, 28);
    app.frame.redraw();
    expect(harness.state.threadDetailsOpen).toBe(false);
    expect(screenText(app)).not.toContain("#101");
  });

  test("all non-ASCII glyphs in tui/src/ui/threadDetails/ have widthOf === 1 and zero inverse/any/ts-ignore", () => {
    const dir = join(import.meta.dir, "../../src/ui/threadDetails");
    const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(3);

    for (const file of files) {
      const content = readFileSync(join(dir, file), "utf8");
      expect(content).not.toContain("as any");
      expect(content).not.toContain("@ts-ignore");
      expect(content).not.toContain("@ts-expect-error");
      expect(content).not.toContain("@t3tools/");
      expect(content).not.toMatch(/inverse\s*:\s*true/);

      for (const ch of content) {
        const code = ch.codePointAt(0) ?? 0;
        if (code > 127) {
          expect(widthOf(ch)).toBe(1);
        }
      }
    }
  });
});
