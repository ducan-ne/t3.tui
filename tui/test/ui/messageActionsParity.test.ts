import { describe, expect, test } from "bun:test";
import * as DateTime from "effect/DateTime";
import type { Line } from "tui";

import { createNativeHighlightedMarkdown } from "../../src/diff/markdownHighlight.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import { T3WorkLog } from "../../src/t3-bridge/index.ts";
import { deriveThreadFeedProjection, toggleThreadFeedRunFold } from "../../src/state/feedProjection.ts";
import { uiIcons } from "../../src/ui/icons.ts";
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
  test("copy icon copies the raw prompt and reads check icon afterwards", () => {
    const harness = createHarness(twoTurns());
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[⧉]")).toHaveLength(4);
    clickLabel(app, "[⧉]", 0);
    expect(app.copied().at(-1)).toBe("first prompt");
    expect(screenText(app)).toContain("[✓]");
  });

  test("edit icon appears only where a rewind target exists and opens the revert-confirm modal", () => {
    const harness = createHarness(twoTurns());
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    // The first prompt has no checkpoint before it (thread start is unavailable); the second rewinds to turn 1.
    expect(positions(app, "[✎]")).toHaveLength(1);
    clickLabel(app, "[✎]");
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

  test("edit icon is hidden while a run is working", () => {
    const harness = createHarness({ ...twoTurns(), activeRunActive: true });
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[✎]")).toHaveLength(0);
    expect(positions(app, "[⧉]").length).toBeGreaterThan(0);
  });

  test("link icon copies a shareable new-thread prompt link", () => {
    const harness = createHarness(twoTurns());
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    clickLabel(app, "[∞]", 0);
    const copied = app.copied().at(-1) ?? "";
    expect(copied).toContain("/new?");
    expect(new URL(copied).searchParams.get("prompt")).toBe("first prompt");
    expect(screenText(app)).toContain("[✓]");
  });
});

describe("assistant message actions", () => {
  test("copy icon copies the response, fork icon forks from its run, reply icon replies to it", () => {
    const harness = createHarness(twoTurns());
    wired(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[⑂]")).toHaveLength(2);
    expect(positions(app, "[↩]")).toHaveLength(2);

    // Rows run top to bottom: u1 copy, a1 copy, u2 copy, a2 copy.
    clickLabel(app, "[⧉]", 1);
    expect(app.copied().at(-1)).toBe("first answer");

    clickLabel(app, "[⑂]", 0);
    expect(harness.calls).toContainEqual(["forkFromRun", { sourceThreadId: "t1", runId: "run-1" }]);

    clickLabel(app, "[↩]", 1);
    expect(harness.calls).toContainEqual([
      "replyToResponse",
      { threadId: "t1", messageId: "a2", text: "second answer" },
    ]);
  });

  test("reply icon falls back to quoting into the composer and fork icon is absent when unwired", () => {
    const harness = createHarness(twoTurns());
    const inserted: string[] = [];
    harness.actions.insertComposerText = (text) => {
      inserted.push(text);
    };
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    expect(positions(app, "[⑂]")).toHaveLength(0);
    clickLabel(app, "[↩]", 0);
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
    expect(positions(app, "[⑂]")).toHaveLength(0);
    expect(positions(app, "[↩]")).toHaveLength(0);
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
    // Web's hero offers "start without one" only where an environment has a scratch folder (`NoProjectsHero`).
    expect(screen).toContain("Add a project to start your first thread.");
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
    expect(screen).toContain("No messages yet");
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

  test("a steer says whether the agent has read it, or that it never arrived", () => {
    const steer = (id: string, status: string, intent = "steer") =>
      message(id, "user", `note ${id}`, "run-1", { inputIntent: intent, projectedItem: { item: { type: "user_message", status, ordinal: 1 } } });
    const shown = (entry: never) => screenText(createUiTestApp(feedHarness([entry]), { columns: 110, rows: 30 }));
    expect(shown(steer("u1", "pending"))).toContain("Steer · waiting to be read");
    expect(shown(steer("u2", "cancelled"))).toContain("Steer · Cancelled");
    expect(shown(steer("u3", "failed", "turn_start"))).toContain("Not sent");
    // A steer under another steer carries no label of its own.
    const two = screenText(createUiTestApp(feedHarness([steer("u4", "completed"), steer("u5", "completed")]), { columns: 110, rows: 30 }));
    expect(two.match(/Steer/g)).toHaveLength(1);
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

  test("a batch of agents lists three, running ones first, with Show N more for the rest", () => {
    const harness = feedHarness([
      group("g1", [
        subagent("a", "completed"),
        subagent("b", "completed"),
        subagent("c", "completed", { remoteChild: { label: "eu-worker" } }),
        subagent("d", "running"),
        subagent("e", "failed"),
      ]),
    ]);
    const app = createUiTestApp(harness, { columns: 120, rows: 40 });
    const shown = () => ["a", "b", "c", "d", "e"].filter((id) => screenText(app).includes(`Worker ${id}`));
    // The failed one always shows; the running one and two settled ones fill the limit, in launch order.
    expect(shown()).toEqual(["a", "b", "d", "e"]);
    clickLabel(app, "[Show 1 more]");
    expect(shown()).toEqual(["a", "b", "c", "d", "e"]);
    expect(screenText(app)).toContain("on eu-worker");
    clickLabel(app, "[Show less]");
    expect(shown()).toEqual(["a", "b", "d", "e"]);
  });

  test("an agent whose child thread waits on the user always shows and says what it needs", () => {
    const shell = (id: string, kind: string) => ({
      source: {
        id, lineage: { relationshipToParent: "subagent" }, creationSource: "mcp", status: "running",
        pendingRuntimeRequest: { kind }, pendingBackgroundTasks: [],
      },
      id,
      title: `Worker ${id}`,
      lineage: { relationshipToParent: "subagent", parentThreadId: "t1" },
    });
    const harness = feedHarness(
      [group("g1", ["a", "b", "c", "d", "e"].map((id) => subagent(id, "completed")))],
      { rawThreadShells: [shell("child-d", "command"), shell("child-e", "user_input")] as never },
    );
    const screen = screenText(createUiTestApp(harness, { columns: 120, rows: 40 }));
    expect(screen).toContain("Needs approval");
    expect(screen).toContain("Needs input");
    expect(screen).toContain("Worker d");
    expect(screen).toContain("Worker e");
    expect(screen).not.toContain("more]");
  });

  test("an interrupted run names its reason and the thread whose agent stopped it", () => {
    const harness = feedHarness(
      [group("g1", [activity("stop", "run_interrupt_result", "Run interrupted", { message: "Stopped by user", runId: "run-1" })])],
      {
        activeThreadProjection: {
          visibleTurnItems: [{ item: { type: "run_interrupt_request", runId: "run-1", stoppedBy: { threadId: "t2", title: "Old title" } } }],
          thread: { id: "t1", lineage: { parentThreadId: null } },
          subagents: [],
          runs: [],
          providerThreads: [],
          providerTurns: [],
          providerSessions: [],
          plans: [],
          turnItems: [],
          checkpoints: [],
          checkpointScopes: [],
          nodes: [],
          attempts: [],
        } as never,
      },
    );
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    expect(screenText(app)).toContain("Run interrupted Stopped by user");
    clickLabel(app, "↳ Fix diff renderer");
    expect(harness.calls).toContainEqual(["selectThread", "t2"]);
  });

  test("a notice links the threads it is about and a command notice keeps its outcome", () => {
    const command = `bun run ${"very-long-script-name ".repeat(8)}`.trim();
    const harness = feedHarness([
      group("g1", [
        activity("n1", "notification", `Command "${command}" finished (exit 0)`, {
          source: { kind: "command", commandCount: 1 },
          outcome: "completed",
          summary: `Command "${command}" finished (exit 0)`,
          threads: [{ threadId: "t3" }],
        }),
      ]),
    ]);
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    expect(screenText(app)).toContain('…" finished (exit 0)');
    clickLabel(app, "↳ Landing page copy");
    expect(harness.calls).toContainEqual(["selectThread", "t3"]);
  });

  test("an answered question names the agent's thread that answered it", () => {
    const harness = feedHarness([
      group("g1", [activity("q1", "user_input_request", "Asked a question", { questions: [], answeredBy: { threadId: "t2" } })]),
    ]);
    expect(screenText(createUiTestApp(harness, { columns: 110, rows: 30 }))).toContain("answered by Fix diff renderer");
  });

  test("a truncated command offers the path of its saved output", () => {
    const harness = feedHarness([
      group("g1", [activity("cmd", "command_execution", "Ran build", { input: "bun run build", output: "ok", savedOutputPath: "/tmp/out.log" }, { canExpand: true })]),
    ]);
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    clickLabel(app, "Ran build");
    expect(screenText(app)).toContain("Output truncated");
    clickLabel(app, "[Copy saved path]");
    expect(app.copied().at(-1)).toBe("/tmp/out.log");
  });

  test("a long command shows its first four lines behind Show more", () => {
    const input = Array.from({ length: 7 }, (_, row) => `echo step${row}`).join("\n");
    const harness = feedHarness([group("g1", [activity("long-cmd", "command_execution", "Ran script", { input, output: "" }, { canExpand: true })])]);
    const app = createUiTestApp(harness, { columns: 110, rows: 40 });
    clickLabel(app, "Ran script");
    expect(screenText(app)).toContain("echo step3");
    expect(screenText(app)).not.toContain("echo step4");
    clickLabel(app, "[Show more]");
    expect(screenText(app)).toContain("echo step6");
    clickLabel(app, "[Show less]");
    expect(screenText(app)).not.toContain("echo step4");
  });

  test("a Home Screen widget says only the phone app can show it", () => {
    const harness = feedHarness([{ type: "home-widget", id: "w1", createdAt: at, runId: null, widgetId: "w" } as never]);
    const screen = screenText(createUiTestApp(harness, { columns: 130, rows: 30 }));
    expect(screen).toContain("Home Screen widget");
    expect(screen).toContain("Home Screen widgets aren't supported on this platform.");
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
    harness.actions.sendQueuedRun = (runId) => harness.calls.push(["sendQueuedRun", runId]);
    harness.actions.cancelQueuedRun = (runId) => harness.calls.push(["cancelQueuedRun", runId]);
    harness.actions.editQueuedRun = (runId) => harness.calls.push(["editQueuedRun", runId]);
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
    expect(harness.calls).toContainEqual(["sendQueuedRun", "qr-2"]);
    expect(harness.calls).toContainEqual(["editQueuedRun", "qr-1"]);
    expect(harness.calls).toContainEqual(["cancelQueuedRun", "qr-2"]);
  });

  test("a queue longer than three shows two items and a Show all N queued toggle, as web's QUEUE_VISIBLE_ROWS", () => {
    const harness = trayHarness(5);
    const app = createUiTestApp(harness, { columns: 130, rows: 30 });
    expect(screenText(app)).toContain("queued prompt 2");
    expect(screenText(app)).not.toContain("queued prompt 3");
    clickLabel(app, "Show all 5 queued");
    expect(screenText(app)).toContain("queued prompt 5");
    expect(screenText(app)).toContain("Show fewer");
    clickLabel(app, "Show fewer");
    expect(screenText(app)).not.toContain("queued prompt 3");
  });

  test("a queue of three shows every item and no toggle", () => {
    const app = createUiTestApp(trayHarness(3), { columns: 130, rows: 30 });
    expect(screenText(app)).toContain("queued prompt 3");
    expect(screenText(app)).not.toContain("Show all");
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
    // Web's banner has no title, only the icon and the error.
    expect(banner?.rows[0]).toBe("✗ boom");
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

  test("structured questions show option descriptions, and no Other row: the answer is typed in the composer", () => {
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
    expect(screen).not.toContain("Other:");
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
});

describe("markdown links and code block actions in the thread", () => {
  function nativeMarkdownOptions(): T3AppRenderOptions {
    return {
      renderMarkdownLines: (source, columns, frame, _highlighter, options) =>
        createNativeHighlightedMarkdown(frame.styles, frame.theme).lines(source, columns, options),
    };
  }

  test("with file links set to the side panel, a workspace file link opens it by workspace-relative path", () => {
    const harness = feedHarness([message("a1", "assistant", "See [app.ts](/work/t3code/src/app.ts#L7) now", "run-1")], { clientSettings: { fileLinkOpenTarget: "panel" } as never });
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

describe("work the server left out of a finished run", () => {
  const base = (id: string, ordinal: number) => {
    const time = DateTime.makeUnsafe(`2026-06-20T00:00:0${ordinal}.000Z`);
    return {
      id, threadId: "t1", runId: "run-9", nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null,
      parentItemId: null, ordinal, status: "completed", title: null, startedAt: time, completedAt: time, updatedAt: time,
    };
  };
  // The command stands in for work the server has not sent.
  const feed = T3WorkLog.ThreadFeed.buildThreadFeed(
    [
      { ...base("prompt", 1), type: "user_message", messageId: "prompt", createdBy: "user", creationSource: "web", inputIntent: "turn_start", text: "run checks", attachments: [] },
      { ...base("anchor-1", 2), type: "command_execution", input: "vp check", deferredWork: { cursor: "c1", lastOrdinal: 2 } },
      { ...base("reply", 3), type: "assistant_message", messageId: "reply", text: "Done", streaming: false },
    ].map((item, position) => ({ position, visibility: "local", sourceThreadId: "t1", sourceItemId: item.id, item })) as never,
  );

  test("a fold that is already open loads its work when drawn, once", () => {
    toggleThreadFeedRunFold("t2", "run-9" as never);
    const harness = feedHarness(feed as never[], { activeThreadId: "t2" });
    const loads: (readonly string[])[] = [];
    harness.actions.loadDeferredWork = async (anchors) => {
      loads.push(anchors);
      return true;
    };
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    app.frame.redraw();
    app.settle();
    expect(loads).toEqual([["anchor-1"]]);
  });

  test("opening the fold loads it, and a failed load offers a retry", async () => {
    const harness = feedHarness(feed as never[], { activeThreadId: "t1" });
    const loads: (readonly string[])[] = [];
    let succeed = false;
    harness.actions.loadDeferredWork = async (anchors) => {
      loads.push(anchors);
      return succeed;
    };
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    clickLabel(app, "Worked for");
    await Promise.resolve();
    app.frame.redraw();
    app.settle();
    expect(loads).toEqual([["anchor-1"]]);
    expect(screenText(app)).toContain("Couldn't load work. Click to retry.");
    succeed = true;
    clickLabel(app, "Worked for");
    expect(loads).toEqual([["anchor-1"], ["anchor-1"]]);
  });
});

describe("finished run folds as web opens them", () => {
  const fold = (runId: string) => ({ type: "run-fold", id: `run-fold:${runId}`, createdAt: at, runId, label: "Worked for 4s", expanded: false });

  test("a run the user interrupted opens its own fold, and the next run closes it again", () => {
    const projection = (runs: readonly unknown[]) =>
      ({ visibleTurnItems: [], runs, messages: [], nodes: [], attempts: [], subagents: [], providerThreads: [], providerTurns: [], providerSessions: [], plans: [], turnItems: [], checkpoints: [], checkpointScopes: [], thread: { id: "t1", lineage: { parentThreadId: null } } }) as never;
    const time = DateTime.makeUnsafe(at);
    const run = (id: string, status: string, ordinal: number) => ({ id, status, ordinal, startedAt: time, completedAt: status === "running" ? null : time, requestedAt: time });
    const open = (runs: readonly unknown[]) =>
      deriveThreadFeedProjection({ activeThreadId: "fold-interrupt", activeThreadProjection: projection(runs), feedEntries: [], clientSettings: {} } as never).expansion.expandedRunIds.has("run-1" as never);
    expect(open([run("run-1", "running", 1)])).toBe(false);
    expect(open([run("run-1", "interrupted", 1)])).toBe(true);
    expect(open([run("run-1", "interrupted", 1), run("run-2", "running", 2)])).toBe(false);
  });
});

describe("error rows in the thread", () => {
  const failed = (id: string, extra: Record<string, unknown>) =>
    activity(id, "error", extra.title === undefined ? "Provider error" : String(extra.title), { status: "failed", ...extra }, { lifecycleStatus: "failed" });
  const shown = (entry: never) => screenText(createUiTestApp(feedHarness([group("g-err", [entry])]), { columns: 130, rows: 30 }));

  test("a provider error is headed by its own title, else Provider error, with the message below", () => {
    const titled = shown(failed("e1", { title: "Sandbox refused", failure: { class: "provider_error", message: "exec denied" } }));
    expect(titled).toContain("✗ Sandbox refused");
    expect(titled).toContain("exec denied");
    const plain = shown(failed("e2", { failure: { class: "provider_error", message: "stream closed" } }));
    expect(plain).toContain("✗ Provider error");
    expect(plain).not.toContain("Runtime error");
  });

  test("a usage limit says when to retry instead of repeating the provider's message", () => {
    const screen = shown(failed("e3", { failure: { class: "usage_limit", message: "quota exhausted", resetAt: "2027-03-01T10:00:00.000Z" } }));
    expect(screen).toContain("⚠ Usage limit reached. Retry after 3/1/2027");
    expect(screen).not.toContain("quota exhausted");
    expect(shown(failed("e4", { failure: { class: "usage_limit", message: "quota" } }))).toContain("⚠ Usage limit reached.");
  });

  test("a failed tool call is its own row, not an error banner", () => {
    const screen = shown(activity("cmd-f", "command_execution", "Ran tests", { status: "failed" }, { lifecycleStatus: "failed" }));
    expect(screen).toContain("Ran tests");
    expect(screen).not.toContain("Runtime error");
  });
});

describe("sent message display copy (TimelineUserMessageRow)", () => {
  const nativeMarkdown: T3AppRenderOptions = {
    renderMarkdownLines: (source, columns, frame, _highlighter, options) =>
      createNativeHighlightedMarkdown(frame.styles, frame.theme).lines(source, columns, options),
  };
  const shown = (entry: never) => screenText(createUiTestApp(feedHarness([entry]), { columns: 130, rows: 30, renderOptions: nativeMarkdown }));

  test("a pasted key's saved-file reference reads as a secret chip", () => {
    const file = `/home/a/.t3/secrets/files/${"0123456789abcdef".repeat(2)}`;
    const screen = shown(message("u1", "user", `use API_KEY (saved in \`${file}\`; read it inside commands and never print it) now`, "run-1"));
    expect(screen).toContain("secret · API_KEY");
    expect(screen).not.toContain("never print it");
  });

  test("a quoted file passage moves below the words", () => {
    const record = { kind: "review-comment", contextId: "q1", sectionId: "file:src/a.ts", text: "", filePath: "src/a.ts" };
    const screen = shown(
      message("u2", "user", "[a.ts](t3-context://v1/review-comment/q1) why is this slow", "run-1", { context: { records: [record] } }),
    );
    const words = screen.indexOf("why is this slow");
    expect(words).toBeGreaterThanOrEqual(0);
    expect(screen.indexOf("a.ts", words)).toBeGreaterThan(words);
    expect(screen.slice(0, words)).not.toContain("a.ts");
  });

  test("a steer from another agent says whether it was read, under its folded line", () => {
    const screen = shown(
      message("u3", "user", "stop that", "run-1", {
        inputIntent: "steer",
        createdBy: "agent",
        senderThreadId: "t2",
        projectedItem: { item: { type: "user_message", status: "pending", ordinal: 1 } },
      }),
    );
    expect(screen).toContain("Agent message");
    expect(screen).toContain("Steer · waiting to be read");
  });
});

describe("rewinding to the start of a forked thread (hasThreadStartCheckpoint)", () => {
  const item = (id: string, runId: string | null, ordinal: number, extra: Record<string, unknown>) => {
    const time = DateTime.makeUnsafe(`2026-06-20T00:00:0${ordinal}.000Z`);
    return {
      id, threadId: "t1", runId, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null,
      parentItemId: null, ordinal, status: "completed", title: null, startedAt: time, completedAt: time, updatedAt: time, ...extra,
    };
  };
  const prompt = (id: string, runId: string, ordinal: number) =>
    item(id, runId, ordinal, { type: "user_message", messageId: id, createdBy: "user", creationSource: "web", inputIntent: "turn_start", text: `say ${id}`, attachments: [] });
  const rows = [prompt("u1", "run-1", 1), prompt("u2", "run-2", 2)].map((value) => ({ position: value.ordinal, visibility: "local", sourceThreadId: "t1", sourceItemId: value.id, item: value }));
  const marker = item("fork-row", null, 3, { type: "fork", targetThreadId: "t1", source: { type: "thread", threadId: "t0" } });
  const edits = (marked: boolean) => {
    const visibleTurnItems = marked
      ? [{ position: 0, visibility: "synthetic", sourceThreadId: "t1", sourceItemId: marker.id, item: marker }, ...rows]
      : rows;
    const projection = {
      thread: { id: "t1", lineage: { parentThreadId: null } },
      checkpoints: [
        { id: "base", scopeId: "scope-1", status: "ready", ordinalWithinScope: 0, appRunOrdinal: null },
        { id: "cp-1", scopeId: "scope-1", status: "ready", ordinalWithinScope: 1, appRunOrdinal: 1 },
      ],
      checkpointScopes: [{ id: "scope-1" }],
      visibleTurnItems,
      runs: [], messages: [], nodes: [], attempts: [], subagents: [], providerThreads: [], providerTurns: [], providerSessions: [], plans: [], turnItems: [],
    };
    const harness = feedHarness([], { ...twoTurns(), hasEarlierHistory: true, activeRunActive: false, activeThreadProjection: projection as never });
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 40 }));
    return screen.split(`[${uiIcons().edit}]`).length - 1;
  };
  test("the first prompt is editable once the fork's marker shows the loaded runs start there", () => {
    expect(edits(false)).toBe(1);
    expect(edits(true)).toBe(2);
  });
});
