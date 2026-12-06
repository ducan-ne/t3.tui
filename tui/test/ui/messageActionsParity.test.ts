import { describe, expect, test } from "bun:test";
import type { Line } from "tui";

import { createNativeHighlightedMarkdown } from "../../src/diff/markdownHighlight.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import { formatDayAwareTimestamp } from "../../src/ui/threadFeed/render.ts";
import { threadErrorBannerLines, unwrapThreadErrorMessage } from "../../src/ui/threadView.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";
import type { RenderMarkdownLineOptions, T3AppRenderOptions, TuiAppState } from "../../src/ui/types.ts";

const at = "2026-01-01T00:00:00.000Z";

function message(
  id: string,
  role: "user" | "assistant",
  text: string,
  runId: string,
  extra: Record<string, unknown> = {},
) {
  return {
    type: "message",
    id,
    createdAt: at,
    message: {
      id,
      role,
      text,
      attachments: [],
      runId,
      streaming: false,
      visibility: "visible",
      ...(role === "user" ? { inputIntent: "turn_start" } : {}),
      ...extra,
    },
  } as never;
}

function checkpoint(runId: string, turnCount: number, assistantMessageId: string) {
  return {
    checkpointId: `cp-${turnCount}`,
    scopeId: "scope-1",
    runId,
    checkpointTurnCount: turnCount,
    checkpointRef: `ref-${turnCount}`,
    status: "ready",
    files: [],
    assistantMessageId,
    completedAt: at,
  } as never;
}

function twoTurns(): Partial<TuiAppState> {
  return {
    sidebarVisible: false,
    messages: [],
    feedEntries: [
      message("u1", "user", "first prompt", "run-1"),
      message("a1", "assistant", "first answer", "run-1"),
      message("u2", "user", "second prompt", "run-2"),
      message("a2", "assistant", "second answer", "run-2"),
    ],
    checkpoints: [checkpoint("run-1", 1, "a1"), checkpoint("run-2", 2, "a2")],
  };
}

function positions(app: ReturnType<typeof createUiTestApp>, needle: string): { x: number; y: number }[] {
  const found: { x: number; y: number }[] = [];
  for (const [y, row] of app.screen().entries()) {
    let from = 0;
    for (;;) {
      const x = row.indexOf(needle, from);
      if (x < 0) break;
      found.push({ x, y });
      from = x + needle.length;
    }
  }
  return found;
}

function clickLabel(app: ReturnType<typeof createUiTestApp>, label: string, index = 0): void {
  const at = positions(app, label)[index];
  expect(at).toBeDefined();
  app.click(at!.x + 1, at!.y);
}

function wired(harness: UiHarness): void {
  harness.actions.forkFromRun = (input) => {
    harness.calls.push(["forkFromRun", input]);
  };
  harness.actions.replyToResponse = (input) => {
    harness.calls.push(["replyToResponse", input]);
  };
}

describe("user message actions", () => {
  test("[Copy] copies the raw prompt and reads Copied afterwards", () => {
    const harness = createHarness(twoTurns());
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[Copy]")).toHaveLength(4);
    clickLabel(app, "[Copy]", 0);
    expect(app.copied().at(-1)).toBe("first prompt");
    expect(screenText(app)).toContain("[Copied]");
  });

  test("[Edit] appears only where a rewind target exists and opens the revert-confirm modal", () => {
    const harness = createHarness(twoTurns());
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    // The first prompt has no checkpoint before it (thread start is unavailable); the second rewinds to turn 1.
    expect(positions(app, "[Edit]")).toHaveLength(1);
    clickLabel(app, "[Edit]");
    expect(harness.calls).toContainEqual([
      "setModal",
      {
        kind: "revert-confirm",
        threadId: "t1",
        messageId: "u2",
        turnCount: 1,
        checkpointId: "cp-1",
        scopeId: "scope-1",
        promptText: "second prompt",
      },
    ]);
  });

  test("[Edit] is hidden while a run is working", () => {
    const harness = createHarness({ ...twoTurns(), activeRunActive: true });
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[Edit]")).toHaveLength(0);
    expect(positions(app, "[Copy]").length).toBeGreaterThan(0);
  });

  test("[Link] copies a shareable new-thread prompt link", () => {
    const harness = createHarness(twoTurns());
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    clickLabel(app, "[Link]", 0);
    const copied = app.copied().at(-1) ?? "";
    expect(copied).toContain("/new?");
    expect(new URL(copied).searchParams.get("prompt")).toBe("first prompt");
    expect(screenText(app)).toContain("[Copied link]");
  });
});

describe("assistant message actions", () => {
  test("[Copy] copies the response, [Fork] forks from its run, [Reply] replies to it", () => {
    const harness = createHarness(twoTurns());
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[Fork]")).toHaveLength(2);
    expect(positions(app, "[Reply]")).toHaveLength(2);

    // Rows run top to bottom: u1 copy, a1 copy, u2 copy, a2 copy.
    clickLabel(app, "[Copy]", 1);
    expect(app.copied().at(-1)).toBe("first answer");

    clickLabel(app, "[Fork]", 0);
    expect(harness.calls).toContainEqual(["forkFromRun", { sourceThreadId: "t1", runId: "run-1" }]);

    clickLabel(app, "[Reply]", 1);
    expect(harness.calls).toContainEqual([
      "replyToResponse",
      { threadId: "t1", messageId: "a2", text: "second answer" },
    ]);
  });

  test("[Reply] falls back to quoting into the composer and [Fork] is absent when unwired", () => {
    const harness = createHarness(twoTurns());
    const inserted: string[] = [];
    harness.actions.insertComposerText = (text) => {
      inserted.push(text);
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[Fork]")).toHaveLength(0);
    clickLabel(app, "[Reply]", 0);
    expect(inserted).toEqual(["> first answer\n\n"]);
  });

  test("a streaming response has no action row", () => {
    const harness = createHarness({
      sidebarVisible: false,
      messages: [],
      feedEntries: [
        message("u1", "user", "go", "run-1"),
        message("a1", "assistant", "partial", "run-1", { streaming: true }),
      ],
    });
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[Fork]")).toHaveLength(0);
    expect(positions(app, "[Reply]")).toHaveLength(0);
  });
});

describe("thread links and subagent cards", () => {
  const subagent = {
    id: "node-1",
    threadId: "t1",
    runId: "run-1",
    driver: "codex",
    providerInstanceId: "codex-work",
    childThreadId: "child-1",
    title: "Subagent: /root/audit_worker",
    status: "completed",
  };
  const turnSubagents = {
    runId: "run-1",
    turnActive: false,
    latestTurn: true,
    subagents: [subagent],
    liveCount: 0,
    settledCount: 1,
  } as never;

  test("a subagent notification card shows the real, formatted subagent title", () => {
    const harness = createHarness({
      sidebarVisible: false,
      messages: [],
      activeTurnSubagents: turnSubagents,
      feedEntries: [
        {
          type: "activity-group",
          id: "group-1",
          createdAt: at,
          runId: "run-1",
          activities: [
            {
              id: "note-1",
              summary: 'Delegated task "x" finished',
              detail: null,
              icon: "agent",
              lifecycleStatus: "completed",
              live: false,
              prominent: false,
              status: "neutral",
              workEntry: { itemType: "notification", label: "x", toolLifecycleStatus: "completed" },
              projectedItem: {
                item: {
                  id: "note-1",
                  type: "notification",
                  outcome: "completed",
                  source: { kind: "subagent", childThreadId: "child-1" },
                },
              },
            },
          ],
        } as never,
      ],
    });
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    expect(screenText(app)).toContain("Audit Worker");
  });

  test("assistant markdown receives a resolver that knows subagent threads", () => {
    let seen: RenderMarkdownLineOptions | undefined;
    const harness = createHarness({
      ...twoTurns(),
      activeTurnSubagents: turnSubagents,
    });
    const app = createUiTestApp(harness, {
      columns: 120,
      rows: 40,
      renderOptions: {
        renderMarkdownLines: (source, _columns, _frame, _highlighter, options) => {
          seen = options;
          return [[{ text: source, style: 0 }]] satisfies Line[];
        },
      },
    });
    expect(screenText(app)).toContain("first answer");
    expect(seen?.threadLinkVersion).toBeTypeOf("string");
    expect(seen?.resolveThreadLink?.("child-1")).toEqual({
      title: "Subagent: /root/audit_worker",
      driver: "codex",
      providerInstanceId: "codex-work",
      isSubagent: true,
      status: "completed",
    });
    expect(seen?.resolveThreadLink?.("t2")).toMatchObject({ title: "Fix diff renderer", projectId: "p1", isSubagent: false });
    expect(seen?.resolveThreadLink?.("unknown")).toBeUndefined();
  });
});

describe("draft hero and empty states", () => {
  const draft = {
    draftId: "d1",
    projectId: "p1",
    environmentId: "env",
    projectTitle: "t3code",
    envMode: "local" as const,
    branch: "main",
    worktreePath: null,
  };

  test("the draft hero names the project in a clickable pill that reopens the picker", () => {
    const harness = createHarness({ sidebarVisible: false, activeThreadId: null, messages: [], activeDraft: draft });
    harness.actions.openNewThreadDialog = (options) => {
      harness.calls.push(["openNewThreadDialog", options]);
    };
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const screen = screenText(app);
    expect(screen).toContain("What should we build in [t3code ▾]?");
    expect(screen).not.toContain("What should we work on?");
    clickLabel(app, "[t3code ▾]");
    expect(harness.calls).toContainEqual([
      "openNewThreadDialog",
      { forcePicker: true, retargetDraftId: "d1", initialProjectId: "p1" },
    ]);
  });

  test("a narrow hero drops the project from the headline but keeps the pill", () => {
    const harness = createHarness({
      sidebarVisible: false,
      activeThreadId: null,
      messages: [],
      activeDraft: { ...draft, projectTitle: "a-very-long-project-name-indeed" },
    });
    const app = createUiTestApp(harness, { columns: 40, rows: 26 });
    const screen = screenText(app);
    expect(screen).toContain("What should we build?");
    expect(screen).toContain("▾]");
  });

  test("with no projects the hero invites adding one", () => {
    const harness = createHarness({
      sidebarVisible: false,
      projects: [],
      threads: [],
      activeProjectId: null,
      activeThreadId: null,
      messages: [],
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const screen = screenText(app);
    expect(screen).toContain("What should we work on?");
    expect(screen).toContain("Add a project, or start without one.");
    expect(screen).not.toContain("Connected to T3 Code");
    clickLabel(app, "[+ Add project]");
    expect(harness.calls).toContainEqual(["setModal", { kind: "add-project" }]);
  });

  test("offline never claims to be connected", () => {
    for (const phase of ["error", "disconnected", "connecting"] as const) {
      const empty = createHarness({
        sidebarVisible: false,
        connection: { phase, errorMessage: phase === "error" ? "socket closed" : undefined } as TuiAppState["connection"],
        projects: [],
        threads: [],
        activeProjectId: null,
        activeThreadId: null,
        messages: [],
      });
      const emptyScreen = screenText(createUiTestApp(empty, { columns: 110, rows: 26 }));
      expect(emptyScreen).not.toContain("Connected to T3 Code");
      expect(emptyScreen).toMatch(/Not connected to T3 Code|Connecting to T3 Code/);

      const withThread = createHarness({
        sidebarVisible: false,
        connection: { phase } as TuiAppState["connection"],
        messages: [],
      });
      const threadScreen = screenText(createUiTestApp(withThread, { columns: 110, rows: 26 }));
      expect(threadScreen).not.toContain("Connected to T3 Code");
    }
  });

  test("an offline error offers [Reconnect]", () => {
    const harness = createHarness({
      sidebarVisible: false,
      connection: { phase: "error" },
      projects: [],
      threads: [],
      activeProjectId: null,
      activeThreadId: null,
      messages: [],
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    clickLabel(app, "[Reconnect]");
    expect(harness.calls).toContainEqual(["reconnect"]);
  });

  test("a connected empty thread invites the first message without announcing a connection", () => {
    const harness = createHarness({ sidebarVisible: false, messages: [] });
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 26 }));
    expect(screen).toContain("Send a message to start the conversation.");
    expect(screen).not.toContain("Ask anything in the composer below.");
    expect(screen).not.toContain("Connected to T3 Code");
  });

  test("with no thread selected the canvas asks to pick one", () => {
    const harness = createHarness({ sidebarVisible: false, activeThreadId: null, messages: [] });
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 26 }));
    expect(screen).toContain("Pick a thread to continue");
    expect(screen).toContain("Select an existing thread or create a new one to get started.");
  });
});

// ── Wave 10 track 3: user blocks, tool inspector, plan card, queue tray, prompts ─────────────────

function activity(id: string, type: string, summary: string, item: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    id,
    summary,
    detail: null,
    icon: type === "command_execution" ? "command" : "zap",
    lifecycleStatus: "completed",
    live: false,
    prominent: false,
    status: "neutral",
    canExpand: false,
    workEntry: { itemType: type, label: summary, toolLifecycleStatus: "completed" },
    projectedItem: { item: { id, type, status: "completed", ...item } },
    ...extra,
  } as never;
}

function group(id: string, activities: never[], runId: string | null = null) {
  return { type: "activity-group", id, createdAt: at, runId, activities } as never;
}

function feedHarness(feedEntries: never[], extra: Partial<TuiAppState> = {}) {
  return createHarness({ sidebarVisible: false, messages: [], feedEntries, ...extra });
}

describe("user message blocks", () => {
  test("a user turn has no role header, renders markdown, and ends with a day-aware timestamp", () => {
    const harness = feedHarness([message("u1", "user", "please **ship** it", "run-1")]);
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 30 }));
    expect(screen).toContain("▌ ");
    expect(screen).not.toContain("❯ user");
    expect(screen).toContain("please");
    expect(screen).toContain(`· ${formatDayAwareTimestamp(at)}`);
  });

  test("the timestamp honors the client time format", () => {
    expect(formatDayAwareTimestamp("2026-01-01T15:04:00.000Z", "24-hour", Date.parse("2026-01-01T20:00:00.000Z"))).toMatch(/^\d{1,2}[:.]04$/);
    const now = Date.parse("2026-01-02T12:00:00.000Z");
    expect(formatDayAwareTimestamp("2026-01-01T12:00:00.000Z", "locale", now)).toStartWith("yesterday at ");
    expect(formatDayAwareTimestamp("2025-06-01T12:00:00.000Z", "locale", now)).toContain("2025");
    expect(formatDayAwareTimestamp("not a date")).toBe("");
  });

  test("a steer message carries a Steer badge", () => {
    const harness = feedHarness([message("u1", "user", "actually do X", "run-1", { inputIntent: "steer" })]);
    expect(screenText(createUiTestApp(harness, { columns: 110, rows: 30 }))).toContain("Steer");
  });

  test("a tall message collapses behind [Show full message] and expands with [Show less]", () => {
    const body = Array.from({ length: 24 }, (_, index) => `row ${index + 1}`).join("\n\n");
    const harness = feedHarness([message("u1", "user", body, "run-1")]);
    const app = createUiTestApp(harness, { columns: 110, rows: 60 });
    expect(screenText(app)).toContain("row 1");
    expect(screenText(app)).not.toContain("row 24");
    clickLabel(app, "[Show full message]");
    expect(screenText(app)).toContain("row 24");
    expect(screenText(app)).toContain("[Show less]");
    clickLabel(app, "[Show less]");
    expect(screenText(app)).not.toContain("row 24");
  });

  test("an automation prompt folds into one summary row that expands on click", () => {
    const harness = feedHarness([
      message("u1", "user", "Nightly runbook\nstep one\nstep two", "run-1", { scheduledTaskId: "task-1" }),
    ]);
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    expect(screenText(app)).toContain("▸ Automation · Nightly runbook");
    expect(screenText(app)).not.toContain("step two");
    clickLabel(app, "Automation");
    expect(screenText(app)).toContain("▾ Automation");
    expect(screenText(app)).toContain("step two");
  });
});

describe("assistant message status", () => {
  test("a settled empty response says so and an interrupted one is badged", () => {
    const harness = feedHarness([
      message("u1", "user", "go", "run-1"),
      message("a1", "assistant", "", "run-1"),
      message("a2", "assistant", "partial text", "run-2", { projectedItem: { item: { status: "interrupted" } } }),
    ]);
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 30 }));
    expect(screen).toContain("(empty response)");
    expect(screen).toContain("[interrupted]");
  });
});

describe("tool inspector", () => {
  test("a command row expands to its command, bounded output and exit badge", () => {
    const harness = feedHarness([
      group("g1", [
        activity("cmd", "command_execution", "Run tests", { input: "bun test", output: "line one\nline two", exitCode: 1 }),
      ]),
    ]);
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    expect(screenText(app)).toContain("▸");
    expect(screenText(app)).not.toContain("$ bun test");
    clickLabel(app, "Run tests");
    const screen = screenText(app);
    expect(screen).toContain("▾");
    expect(screen).toContain("$ bun test");
    expect(screen).toContain("line two");
    expect(screen).toContain("exit 1");
    clickLabel(app, "Run tests");
    expect(screenText(app)).not.toContain("exit 1");
  });

  test("a file change lists files with +add -del and [Open diff] opens the diff panel", () => {
    const harness = feedHarness([
      group("g1", [
        activity("edit", "file_change", "Edited app.ts", {
          fileName: "src/app.ts",
          additions: 4,
          deletions: 2,
          changes: [{ operation: "edit", path: "src/app.ts" }],
        }),
      ]),
    ]);
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    clickLabel(app, "Edited app.ts");
    expect(screenText(app)).toContain("edit src/app.ts");
    expect(screenText(app)).toContain("+4 -2");
    clickLabel(app, "[Open diff]");
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
    const surfaces = getRightPanelStoreForIntegrationKey(harness.actions).surfaces(rightPanelThreadKeyFor(harness.state));
    expect(surfaces.some((surface) => surface.kind === "diff")).toBe(true);
  });

  test("searches and dynamic tools summarize their query, matches, args and output", () => {
    const harness = feedHarness([
      group("g1", [activity("fs", "file_search", "Searched files", { pattern: "needle", results: [{ fileName: "a/b.ts", line: 3 }] })]),
      group("g2", [activity("ws", "web_search", "Searched web", { patterns: ["effect docs"], results: [{ title: "Docs", url: "https://effect.website" }] })]),
      group("g3", [activity("dt", "dynamic_tool", "Called lookup", { toolName: "lookup", input: { id: 7 }, output: "found it" })]),
    ]);
    const app = createUiTestApp(harness, { columns: 110, rows: 40 });
    clickLabel(app, "Searched files");
    clickLabel(app, "Searched web");
    clickLabel(app, "Called lookup");
    const screen = screenText(app);
    for (const expected of ["pattern: needle", "a/b.ts:3", "query: effect docs", "Docs — https://effect.website", "lookup", "args", "found it"]) {
      expect(screen).toContain(expected);
    }
  });
});

describe("proposed plan card", () => {
  const planMarkdown = `# Ship it\n\n${Array.from({ length: 30 }, (_, index) => `- step ${index + 1}`).join("\n")}`;
  const planHarness = () => feedHarness([group("g1", [activity("plan", "proposed_plan", "Plan ready", { markdown: planMarkdown })])]);

  test("shows the heading as the title and collapses long plans behind [Expand plan]", () => {
    const harness = planHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 60 });
    expect(screenText(app)).toContain("Plan · Ship it");
    expect(screenText(app)).toContain("step 5");
    expect(screenText(app)).not.toContain("step 30");
    clickLabel(app, "[Expand plan]");
    expect(screenText(app)).toContain("step 30");
    clickLabel(app, "[Collapse plan]");
    expect(screenText(app)).not.toContain("step 30");
  });

  test("[Copy] copies the raw plan and [Implement Plan] submits", () => {
    const harness = planHarness();
    const app = createUiTestApp(harness, { columns: 110, rows: 60 });
    clickLabel(app, "[Copy]");
    expect(app.copied().at(-1)).toBe(planMarkdown);
    clickLabel(app, "[Implement Plan]");
    expect(harness.calls).toContainEqual(["submitComposer", "Implement the plan"]);
  });
});

describe("subagent groups and lifecycle events", () => {
  const subagent = (id: string, status: string, extra: Record<string, unknown> = {}) =>
    activity(id, "subagent", `Worker ${id}`, { prompt: "do it", status, childThreadId: `child-${id}`, ...extra }, { live: status === "running" });

  test("several consecutive subagents fold into one collapsible group row", () => {
    const harness = feedHarness([
      group("g1", [subagent("a", "running"), subagent("b", "completed", { remoteChild: { label: "eu-worker" } })]),
    ]);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(screenText(app)).toContain("▸ 2 subagents · 1 working · 1 finished");
    expect(screenText(app)).not.toContain("Worker a");
    clickLabel(app, "2 subagents");
    const screen = screenText(app);
    expect(screen).toContain("▾ 2 subagents");
    expect(screen).toContain("Worker a");
    expect(screen).toContain("on eu-worker");
  });

  test("a lone subagent stays a plain card", () => {
    const harness = feedHarness([group("g1", [subagent("a", "completed")])]);
    const screen = screenText(createUiTestApp(harness, { columns: 120, rows: 40 }));
    expect(screen).toContain("Worker a");
    expect(screen).not.toContain("subagents");
  });

  test("interrupt, fork and thread-created events read as labelled rows with buttons", () => {
    const harness = feedHarness([
      message("u1", "user", "retry me", "run-1"),
      group("g1", [activity("stop", "run_interrupt_result", "Run interrupted", { message: "stopped" })]),
      group("g2", [activity("fork", "fork", "Thread forked", { source: { type: "run", threadId: "t2", runId: "run-9" }, targetThreadId: "t1" })]),
      group("g3", [activity("made", "thread_created", "Thread created", { targetThreadId: "t2", targetModel: "gpt-5" })]),
    ]);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    const screen = screenText(app);
    expect(screen).toContain("Run interrupted");
    expect(screen).toContain("Forked from conversation");
    expect(screen).toContain("Created thread · Fix diff renderer");
    expect(screen).not.toContain("● ");
    clickLabel(app, "[Retry]");
    expect(harness.calls).toContainEqual(["submitComposer", "retry me"]);
    clickLabel(app, "[Open]");
    clickLabel(app, "[Open chat]");
    expect(harness.calls.filter((call) => call[0] === "selectThread")).toEqual([
      ["selectThread", "t2"],
      ["selectThread", "t2"],
    ]);
  });
});

describe("queued runs tray", () => {
  const queued = (count: number) => ({
    activeRun: null,
    queuedRuns: Array.from({ length: count }, (_, index) => ({
      run: { id: `qr-${index + 1}` },
      text: `queued prompt ${index + 1}`,
      attachments: [],
      messageId: `qm-${index + 1}`,
    })),
    isHeld: false,
    canPromoteToSteer: true,
    promoteSkipsCompaction: false,
    canSendNow: false,
  }) as never;

  function trayHarness(count: number) {
    const harness = createHarness({ sidebarVisible: false, activeQueueWorkflow: queued(count) });
    harness.actions.promoteQueuedRun = (runId) => harness.calls.push(["promoteQueuedRun", runId]);
    harness.actions.cancelQueuedRun = (runId) => harness.calls.push(["cancelQueuedRun", runId]);
    harness.actions.editQueuedRun = (runId, text) => harness.calls.push(["editQueuedRun", runId, text]);
    return harness;
  }

  test("sits directly above the composer with per-item Send now, Edit and Cancel", () => {
    const harness = trayHarness(2);
    const app = createUiTestApp(harness, { columns: 130, rows: 30 });
    const first = positions(app, "queued prompt 1")[0]!;
    const composer = positions(app, "Ask anything")[0]!;
    expect(first.y).toBeLessThan(composer.y);
    expect(composer.y - first.y).toBeLessThanOrEqual(3);
    expect(positions(app, "[Send now]")).toHaveLength(2);
    clickLabel(app, "[Send now]", 1);
    clickLabel(app, "[Edit]", 0);
    clickLabel(app, "[Cancel]", 1);
    expect(harness.calls).toContainEqual(["promoteQueuedRun", "qr-2"]);
    expect(harness.calls).toContainEqual(["editQueuedRun", "qr-1", "queued prompt 1"]);
    expect(harness.calls).toContainEqual(["cancelQueuedRun", "qr-2"]);
  });

  test("shows three items and a Show all N queued toggle", () => {
    const harness = trayHarness(5);
    const app = createUiTestApp(harness, { columns: 130, rows: 30 });
    expect(screenText(app)).toContain("queued prompt 3");
    expect(screenText(app)).not.toContain("queued prompt 4");
    clickLabel(app, "Show all 5 queued");
    expect(screenText(app)).toContain("queued prompt 5");
    expect(screenText(app)).toContain("Show fewer");
    clickLabel(app, "Show fewer");
    expect(screenText(app)).not.toContain("queued prompt 4");
  });
});

describe("thread error banner", () => {
  test("unwraps JSON error payloads to their message", () => {
    expect(unwrapThreadErrorMessage('{"error":{"message":"Rate limited","type":"x"}}')).toBe("Rate limited");
    expect(unwrapThreadErrorMessage('{"error":"plain failure"}')).toBe("plain failure");
    expect(unwrapThreadErrorMessage('{"message":"top level"}')).toBe("top level");
    expect(unwrapThreadErrorMessage('{"error":{"message":"{\\"error\\":{\\"message\\":\\"nested\\"}}"}}')).toBe("nested");
    expect(unwrapThreadErrorMessage("not json {")).toBe("not json {");
  });

  test("hides once dismissed and wraps within three rows", () => {
    const runtime = { lastError: '{"error":{"message":"boom"}}', lastErrorClass: "provider_error" } as never;
    const banner = threadErrorBannerLines(runtime, 60, undefined);
    expect(banner?.rows[0]).toBe("✗ Runtime error · boom");
    expect(banner?.usage).toBe(false);
    expect(threadErrorBannerLines(runtime, 60, banner?.raw)).toBeNull();
    const long = threadErrorBannerLines({ lastError: "word ".repeat(200) } as never, 40, undefined);
    expect(long?.rows.length).toBe(3);
  });
});

describe("history banner and jump pill", () => {
  test("the earlier-history banner reads Load earlier turns and Loading earlier turns…", () => {
    const harness = createHarness({ sidebarVisible: false, hasEarlierHistory: true });
    harness.actions.loadEarlierHistory = () => harness.calls.push(["loadEarlierHistory"]);
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    clickLabel(app, "↑ Load earlier turns");
    expect(harness.calls).toContainEqual(["loadEarlierHistory"]);
    const loading = createHarness({ sidebarVisible: false, hasEarlierHistory: true, historyLoading: true });
    expect(screenText(createUiTestApp(loading, { columns: 110, rows: 26 }))).toContain("Loading earlier turns…");
  });

  test("the jump pill adds a compact activity summary while a run is working", () => {
    const body = Array.from({ length: 80 }, (_, index) => `row ${index}`).join("\n");
    const idle = createHarness({ sidebarVisible: false, messages: [{ id: "u", role: "user", text: body }] });
    const idleApp = createUiTestApp(idle, { columns: 110, rows: 24 });
    idleApp.wheel(20, 8, "up");
    expect(screenText(idleApp)).toContain("[↓ Jump to latest]");
    const working = createHarness({
      sidebarVisible: false,
      activeRunActive: true,
      messages: [{ id: "u", role: "user", text: body }],
    });
    const workingApp = createUiTestApp(working, { columns: 110, rows: 24 });
    workingApp.wheel(20, 8, "up");
    expect(screenText(workingApp)).toContain("[↓ Jump to latest · Working]");
  });
});

describe("approval, user input and secret prompts", () => {
  test("an approval shows its reason, app and warning; a non-live one is read-only", () => {
    const approval = {
      id: "ap1",
      requestId: "ap1",
      title: "Run command",
      description: "Run the build",
      reason: "touches the network",
      appName: "Codex",
      warning: "irreversible",
      options: [{ id: "accept", decision: "accept", label: "Accept" }],
    };
    const live = createHarness({ sidebarVisible: false, pendingApproval: { ...approval, responseCapability: "live" } as never });
    const liveScreen = screenText(createUiTestApp(live, { columns: 110, rows: 34 }));
    for (const expected of ["Reason: touches the network", "App: Codex", "⚠ irreversible", "1 Accept"]) {
      expect(liveScreen).toContain(expected);
    }
    expect(liveScreen).not.toContain("Read-only");

    const readOnly = createHarness({ sidebarVisible: false, pendingApproval: { ...approval, responseCapability: "not_resumable" } as never });
    const app = createUiTestApp(readOnly, { columns: 110, rows: 34 });
    expect(screenText(app)).toContain("Read-only");
    expect(screenText(app)).not.toContain("1 Accept");
  });

  test("structured questions show option descriptions and an Other row", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "in1",
        prompt: "Pick one",
        questions: [
          {
            id: "q1",
            question: "Which path?",
            options: [
              { id: "a", label: "Fast", description: "skips the checks", preview: "run quickly" },
              { id: "b", label: "Safe" },
            ],
          },
        ],
      } as never,
    });
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 34 }));
    expect(screen).toContain("— skips the checks");
    expect(screen).toContain("⟨run quickly⟩");
    expect(screen).toContain("Other:");
    const closed = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "in2",
        prompt: "Pick one",
        questions: [{ id: "q1", question: "Which path?", allowCustomAnswer: false, options: [{ id: "a", label: "Fast" }] }],
      } as never,
    });
    expect(screenText(createUiTestApp(closed, { columns: 110, rows: 34 }))).not.toContain("Other:");
  });

  test("a secret request masks typed characters, Enter submits and Esc cancels", () => {
    const secretState = {
      sidebarVisible: false,
      pendingSecretRequest: { id: "sec1", title: "API key needed", secretName: "OPENAI_API_KEY" },
    } as Partial<TuiAppState>;
    const harness = createHarness(secretState);
    harness.actions.respondSecretRequest = (id, value) => harness.calls.push(["respondSecretRequest", id, value]);
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    expect(screenText(app)).toContain("Secret requested");
    app.click(positions(app, "OPENAI_API_KEY")[0]!.x + 2, positions(app, "OPENAI_API_KEY")[0]!.y);
    app.type("hunter2");
    expect(screenText(app)).toContain("OPENAI_API_KEY: •••••••");
    expect(screenText(app)).not.toContain("hunter2");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondSecretRequest", "sec1", "hunter2"]);

    const cancel = createHarness(secretState);
    cancel.actions.respondSecretRequest = (id, value) => cancel.calls.push(["respondSecretRequest", id, value]);
    const cancelApp = createUiTestApp(cancel, { columns: 110, rows: 34 });
    clickLabel(cancelApp, "[Cancel]");
    expect(cancel.calls).toContainEqual(["respondSecretRequest", "sec1", null]);
  });
});

describe("markdown links and code block actions in the thread", () => {
  function nativeMarkdownOptions(): T3AppRenderOptions {
    return {
      renderMarkdownLines: (source, columns, frame, _highlighter, options) =>
        createNativeHighlightedMarkdown(frame.styles, frame.theme).lines(source, columns, options),
    };
  }

  test("a workspace file link opens the right panel by workspace-relative path", () => {
    const harness = feedHarness([message("a1", "assistant", "See [app.ts](/work/t3code/src/app.ts#L7) now", "run-1")]);
    const app = createUiTestApp(harness, { columns: 110, rows: 30, renderOptions: nativeMarkdownOptions() });
    clickLabel(app, "app.ts");
    const surfaces = getRightPanelStoreForIntegrationKey(harness.actions).surfaces(rightPanelThreadKeyFor(harness.state));
    const file = surfaces.find((surface) => surface.kind === "file");
    expect(file).toMatchObject({ kind: "file", relativePath: "src/app.ts" });
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
  });

  test("shell blocks get [Run] and every block gets a [Wrap] toggle", () => {
    const harness = feedHarness([message("a1", "assistant", "```sh\necho hello-world-from-a-very-long-line " + "x".repeat(150) + "\n```", "run-1")]);
    harness.actions.runShellCommandInTerminal = (command) => harness.calls.push(["runShellCommandInTerminal", command]);
    const app = createUiTestApp(harness, { columns: 110, rows: 40, renderOptions: nativeMarkdownOptions() });
    expect(screenText(app)).toContain("[Run]");
    expect(screenText(app)).toContain("[Wrap]");
    expect(screenText(app)).toContain("[copy]");
    const wrappedRows = app.screen().filter((row) => row.includes("xxxxxxxx")).length;
    expect(wrappedRows).toBeGreaterThan(1);
    clickLabel(app, "[Wrap]");
    expect(screenText(app)).toContain("[No wrap]");
    expect(app.screen().filter((row) => row.includes("xxxxxxxx")).length).toBe(1);
    clickLabel(app, "[Run]");
    expect(harness.calls.find((call) => call[0] === "runShellCommandInTerminal")?.[1]).toContain("echo hello-world-from-a-very-long-line");
    clickLabel(app, "[No wrap]");
    expect(screenText(app)).toContain("[Wrap]");
  });

  test("[Run] is absent without a registered runner and on non-shell blocks", () => {
    const withoutRunner = feedHarness([message("a1", "assistant", "```sh\necho hi\n```", "run-1")]);
    expect(screenText(createUiTestApp(withoutRunner, { columns: 110, rows: 30, renderOptions: nativeMarkdownOptions() }))).not.toContain("[Run]");
    const ts = feedHarness([message("a1", "assistant", "```ts\nconst a = 1;\n```", "run-1")]);
    ts.actions.runShellCommandInTerminal = () => {};
    const screen = screenText(createUiTestApp(ts, { columns: 110, rows: 30, renderOptions: nativeMarkdownOptions() }));
    expect(screen).not.toContain("[Run]");
    expect(screen).toContain("[Wrap]");
  });
});
