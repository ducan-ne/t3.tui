import { describe, expect, test } from "bun:test";
import type { Line } from "tui";

import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";
import type { RenderMarkdownLineOptions, TuiAppState } from "../../src/ui/types.ts";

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

  test("a connected empty thread asks for a prompt without announcing a connection", () => {
    const harness = createHarness({ sidebarVisible: false, messages: [] });
    const screen = screenText(createUiTestApp(harness, { columns: 110, rows: 26 }));
    expect(screen).toContain("Ask anything in the composer below.");
    expect(screen).not.toContain("Connected to T3 Code");
  });
});
