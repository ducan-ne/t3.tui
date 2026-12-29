/**
 * A newest turn too long to load whole: its prompt, a gap row and its latest rows, as web's
 * `TimelineHistoryGap` draws it.
 */
import { describe, expect, test } from "bun:test";
import * as DateTime from "effect/DateTime";

import { stepTranscriptTurn } from "../../src/ui/threadView.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const at = DateTime.makeUnsafe("2026-12-01T10:00:00.000Z");
const GAP = "Load skipped items";

type Row = ReturnType<typeof row>;

function row(threadId: string, id: string, ordinal: number, runId: string, fields: Record<string, unknown>) {
  return {
    position: ordinal,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: id,
    item: {
      id, threadId, runId, ordinal, nodeId: null, providerThreadId: null, providerTurnId: null,
      nativeItemRef: null, parentItemId: null, status: "completed", title: null,
      startedAt: at, completedAt: at, updatedAt: at, ...fields,
    },
  };
}

const prompt = (threadId: string, id: string, ordinal: number, runId: string, text: string, inputIntent = "turn_start") =>
  row(threadId, id, ordinal, runId, {
    type: "user_message", createdBy: "user", creationSource: "web", messageId: id, inputIntent, text, attachments: [],
  });

const reply = (threadId: string, ordinal: number, runId: string, text = `reply ${ordinal}.`) =>
  row(threadId, `a-${ordinal}`, ordinal, runId, { type: "assistant_message", messageId: `a-${ordinal}`, text, streaming: false });

const replies = (threadId: string, from: number, to: number, runId = "run-1") =>
  Array.from({ length: to - from + 1 }, (_, index) => reply(threadId, from + index, runId));

function run(id: string, status: "running" | "completed", ordinal = 1) {
  return {
    id, ordinal, status, requestedAt: at, startedAt: at, completedAt: status === "completed" ? at : null,
    userMessageId: "u1", rootNodeId: null, activeAttemptId: null, providerInstanceId: "codex",
  };
}

function projection(threadId: string, rows: readonly Row[], runs: readonly unknown[] = []) {
  return {
    visibleTurnItems: rows, turnItems: rows.map((entry) => entry.item), runs, messages: [], nodes: [], attempts: [],
    subagents: [], providerThreads: [], providerTurns: [], providerSessions: [], plans: [], checkpoints: [],
    checkpointScopes: [], runtimeRequests: [], thread: { id: threadId, lineage: { parentThreadId: null } },
  } as unknown as TuiAppState["activeThreadProjection"];
}

const seamAt = (entry: Row, runId?: string) => ({
  seamItemId: entry.sourceItemId,
  ordinal: entry.item.ordinal,
  ...(runId === undefined ? {} : { runId }),
});

/** A prompt at ordinal 1 and replies `from`..`to`, with the rows between them left out. */
function gapped(threadId: string, from = 50, to = 52, extra: Partial<TuiAppState> = {}) {
  const latest = replies(threadId, from, to);
  return {
    harness: createHarness({
      sidebarVisible: false,
      activeThreadId: threadId,
      messages: [],
      activeThreadProjection: projection(threadId, [prompt(threadId, "u1", 1, "run-1", "the long prompt"), ...latest], [run("run-1", "running")]),
      historyGaps: [seamAt(latest[0]!)],
      ...extra,
    }),
    latest,
  };
}

/** What the loader does once a page fills the gap: rows appear above the seam, and the seam moves or goes. */
function fill(harness: UiHarness, threadId: string, rows: readonly Row[], gaps: TuiAppState["historyGaps"] = [], app?: App) {
  const current = harness.state.activeThreadProjection!.visibleTurnItems as unknown as readonly Row[];
  const merged = [...current, ...rows].sort((a, b) => a.item.ordinal - b.item.ordinal);
  harness.state = {
    ...harness.state,
    historyGaps: gaps,
    activeThreadProjection: projection(threadId, merged, harness.state.activeThreadProjection!.runs),
  };
  if (app !== undefined) redraw(app);
}

function loads(harness: UiHarness) {
  harness.actions.loadEarlierHistory = (seam) => {
    harness.calls.push(["loadEarlierHistory", seam]);
  };
}

type App = ReturnType<typeof createUiTestApp>;

const open = (harness: UiHarness, rows = 30) => createUiTestApp(harness, { columns: 100, rows });

function redraw(app: App): void {
  app.frame.redraw();
  app.settle();
}

const lineOf = (app: App, needle: string) => app.screen().findIndex((line) => line.includes(needle));

function click(app: App, needle: string): void {
  const found = app.find(needle);
  expect(found).not.toBeNull();
  app.click(found!.x, found!.y);
}

function scrollToTop(app: App): void {
  for (let step = 0; step < 100; step += 1) app.wheel(40, 8, "up");
}

describe("history gap row", () => {
  test("sits between the prompt and the latest rows, and a click loads that gap", () => {
    const { harness } = gapped("gap-click");
    loads(harness);
    const app = open(harness);

    expect(lineOf(app, "the long prompt")).toBeLessThan(lineOf(app, GAP));
    expect(lineOf(app, GAP)).toBeLessThan(lineOf(app, "reply 50."));
    click(app, GAP);
    expect(harness.calls).toContainEqual(["loadEarlierHistory", "a-50"]);
  });

  test("is reached with Tab and pressed with Enter", () => {
    const { harness } = gapped("gap-keys");
    loads(harness);
    const app = open(harness);

    click(app, "reply 52.");
    for (let step = 0; step < 40 && harness.calls.every(([name]) => name !== "loadEarlierHistory"); step += 1) {
      app.press("tab");
      if (app.focused()?.startsWith("t3-feed-action")) app.press("enter");
    }
    expect(harness.calls).toContainEqual(["loadEarlierHistory", "a-50"]);
  });

  test("reads as loading and takes no second request while the page is on its way", () => {
    const { harness } = gapped("gap-loading", 50, 52, { historyLoading: true });
    loads(harness);
    const app = open(harness);

    expect(screenText(app)).toContain("Loading skipped items…");
    expect(screenText(app)).not.toContain(GAP);
    // With nothing older to load, the loading banner for earlier turns stays away, as web's control does.
    expect(screenText(app)).not.toContain("Loading earlier turns");
    click(app, "Loading skipped items…");
    expect(harness.calls.filter(([name]) => name === "loadEarlierHistory")).toHaveLength(0);
  });

  test("shows a failed load at the gap, and Retry asks for the same gap", () => {
    const { harness } = gapped("gap-error", 50, 52, { historyError: "Could not load earlier activity." });
    loads(harness);
    const app = open(harness);

    expect(screenText(app)).toContain("Could not load earlier activity.");
    expect(screenText(app)).toContain(GAP);
    expect(screenText(app)).not.toContain("Failed to load earlier turns");
    click(app, "[Retry]");
    expect(harness.calls).toContainEqual(["loadEarlierHistory", "a-50"]);
    harness.calls.length = 0;
    click(app, GAP);
    expect(harness.calls).toContainEqual(["loadEarlierHistory", "a-50"]);
  });

  test("Load earlier turns stays separate from the gap", () => {
    const { harness } = gapped("gap-and-earlier", 50, 52, { hasEarlierHistory: true });
    loads(harness);
    const app = open(harness);

    click(app, "↑ Load earlier turns");
    expect(harness.calls).toContainEqual(["loadEarlierHistory", undefined]);
    harness.calls.length = 0;
    click(app, GAP);
    expect(harness.calls).toContainEqual(["loadEarlierHistory", "a-50"]);
  });

  test("a collapsed Worked for fold stands for a gap inside its run", () => {
    const threadId = "gap-fold";
    const rows = [
      prompt(threadId, "u1", 1, "run-1", "the long prompt"),
      reply(threadId, 50, "run-1", "working on it."),
      row(threadId, "c-51", 51, "run-1", { type: "command_execution", input: "make check", output: "ok", exitCode: 0 }),
      reply(threadId, 52, "run-1", "all done."),
    ];
    const harness = createHarness({
      sidebarVisible: false,
      activeThreadId: threadId,
      messages: [],
      activeThreadProjection: projection(threadId, rows, [run("run-1", "completed")]),
      historyGaps: [seamAt(rows[1]!, "run-1")],
    });
    const app = open(harness);

    expect(screenText(app)).toContain("Worked for");
    expect(screenText(app)).not.toContain(GAP);
    click(app, "Worked for");
    expect(lineOf(app, "the long prompt")).toBeLessThan(lineOf(app, GAP));
    expect(lineOf(app, GAP)).toBeLessThan(lineOf(app, "working on it."));
  });

  test("follows new output below the gap while the turn runs", () => {
    const threadId = "gap-follow";
    const { harness } = gapped(threadId, 50, 80);
    const app = open(harness, 20);
    expect(screenText(app)).toContain("reply 80.");

    fill(harness, threadId, replies(threadId, 81, 83), harness.state.historyGaps, app);
    expect(screenText(app)).toContain("reply 83.");
  });

  test("filling the gap keeps the rows being read below it in place", () => {
    const threadId = "gap-below";
    const { harness, latest } = gapped(threadId, 50, 80);
    const app = open(harness, 20);
    for (let step = 0; step < 4; step += 1) app.wheel(40, 8, "up");
    const before = app.screen().filter((line) => /reply \d+\./.test(line));
    expect(before.length).toBeGreaterThan(2);
    expect(screenText(app)).not.toContain(GAP);

    fill(harness, threadId, replies(threadId, 40, 49), [seamAt(reply(threadId, 40, "run-1"))], app);
    expect(app.screen().filter((line) => /reply \d+\./.test(line))).toEqual(before);
    expect(latest.length).toBe(31);
  });

  for (const [name, gaps] of [["partly", "a-40"], ["fully", null]] as const) {
    test(`filling the gap ${name} keeps the prompt being read above it in place`, () => {
      const threadId = `gap-above-${name}`;
      const { harness } = gapped(threadId, 50, 80);
      const app = open(harness, 20);
      scrollToTop(app);
      const promptLine = lineOf(app, "the long prompt");
      expect(promptLine).toBeGreaterThanOrEqual(0);
      expect(screenText(app)).toContain(GAP);

      fill(harness, threadId, replies(threadId, 40, 49), gaps === null ? [] : [seamAt(reply(threadId, 40, "run-1"))], app);
      expect(lineOf(app, "the long prompt")).toBe(promptLine);
      expect(screenText(app)).toContain("reply 40.");
      expect(screenText(app).includes(GAP)).toBe(gaps !== null);
    });
  }

  test("reading above the gap stays put while the turn writes below it", () => {
    const threadId = "gap-stream";
    const { harness } = gapped(threadId, 50, 80);
    const app = open(harness, 20);
    scrollToTop(app);
    // The scrollbar thumb on the right shrinks as rows arrive, so compare the transcript's own cells.
    const transcript = () => app.screen().slice(0, 12).map((line) => line.slice(0, 60));
    const before = transcript();

    fill(harness, threadId, replies(threadId, 81, 85), harness.state.historyGaps, app);
    expect(transcript()).toEqual(before);
  });

  test("earlier turns loaded above an open gap do not move the view", () => {
    const threadId = "gap-prepend";
    const { harness } = gapped(threadId, 50, 80, { hasEarlierHistory: true });
    const app = open(harness, 20);
    scrollToTop(app);
    const promptLine = lineOf(app, "the long prompt");

    const older = [prompt(threadId, "u0", -10, "run-0", "an older prompt"), reply(threadId, -9, "run-0", "older answer.")];
    harness.state = { ...harness.state, hasEarlierHistory: false };
    fill(harness, threadId, older, harness.state.historyGaps, app);
    expect(lineOf(app, "the long prompt")).toBe(promptLine);
    scrollToTop(app);
    expect(screenText(app)).toContain("an older prompt");
  });

  test("turn jumps land on the prompt with the gap open", () => {
    const threadId = "gap-jump";
    const { harness } = gapped(threadId, 50, 80);
    const older = [prompt(threadId, "u0", -10, "run-0", "an older prompt"), ...replies(threadId, -9, -2, "run-0")];
    fill(harness, threadId, older, harness.state.historyGaps);
    const app = open(harness, 20);
    expect(screenText(app)).not.toContain("the long prompt");

    scrollToTop(app);
    expect(stepTranscriptTurn("next")).toBe(true);
    redraw(app);
    expect(lineOf(app, "the long prompt")).toBe(1);
    expect(lineOf(app, GAP)).toBeGreaterThan(1);
  });

  test("thread find does not count the gap row", () => {
    const { harness } = gapped("gap-find");
    const app = open(harness);
    click(app, "reply 52.");
    app.press("ctrl+f");
    app.type("skipped");
    expect(screenText(app)).toContain("0/0");
  });

  test("a prompt past the gap gets no rewind target, as web's", () => {
    const threadId = "gap-revert";
    const rows = [
      prompt(threadId, "u1", 1, "run-1", "the long prompt"),
      prompt(threadId, "u3", 51, "run-3", "a queued prompt", "queued_turn"),
      reply(threadId, 52, "run-3"),
    ];
    const harness = createHarness({
      sidebarVisible: false,
      activeThreadId: threadId,
      messages: [],
      activeThreadProjection: {
        ...projection(threadId, rows)!,
        checkpoints: [{ id: "cp-1", scopeId: "scope-1", status: "ready", ordinalWithinScope: 1, appRunOrdinal: 1 }],
      } as unknown as TuiAppState["activeThreadProjection"],
      checkpoints: [{
        runId: "run-1", checkpointTurnCount: 1, checkpointRef: "ref-1", status: "ready", files: [],
        assistantMessageId: null, completedAt: "2026-12-01T10:00:00.000Z",
      } as never],
    });
    const ungapped = open(harness);
    expect(screenText(ungapped)).toContain("[✎]");

    harness.state = { ...harness.state, historyGaps: [seamAt(rows[1]!)] };
    expect(screenText(open(harness))).not.toContain("[✎]");
  });
});
