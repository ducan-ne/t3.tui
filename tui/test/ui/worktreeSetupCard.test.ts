/**
 * Web's `WorktreeSetupCard.tsx` in the thread feed: the stages with their durations, the setup script's
 * output tail, and Details / Open terminal / Work locally / Cancel, each pressing the call web's card makes.
 * Placement follows `MessagesTimeline.logic.ts`: right after the first message.
 */
import { describe, expect, test } from "bun:test";

import { createT3Styles } from "../../src/ui/theme.ts";
import { buildThreadFeedLines } from "../../src/ui/threadFeed/render.ts";
import type { WorktreeSetupViewState } from "../../src/ui/types.ts";
import { toggleBackgroundSetupChip } from "../../src/ui/worktreeSetupCard.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const at = "2026-12-05T12:00:00.000Z";
const stage = (id: string, status: string, overrides: Record<string, unknown> = {}) => ({
  id, status, startedAt: at, endedAt: status === "running" || status === "pending" ? null : "2026-12-05T12:00:03.000Z", percent: null, detail: null, tail: [], ...overrides,
});
const snapshot = (overrides: Record<string, unknown> = {}) => ({
  threadId: "thread-1",
  phase: "running",
  startedAt: at,
  endedAt: null,
  branch: "t3code/feature",
  baseRef: "main",
  worktreePath: "/wt/feature",
  setupScript: { name: "Install", command: "bun install", terminalId: "setup-1" },
  stages: [
    stage("fetch", "done"),
    stage("checkout", "done"),
    stage("setup-script", "running", { tail: ["resolving", "installing"] }),
    stage("agent", "pending"),
  ],
  error: null,
  sequence: 2,
  ...overrides,
}) as never;

function mount(setup: Partial<WorktreeSetupViewState> & { snapshot: unknown }, extra: { openTerminal?: (id: string) => void } = {}) {
  const harness = createHarness({
    sidebarVisible: false,
    activeThreadId: "thread-1",
    messages: [],
    feedEntries: [
      { type: "message", id: "user-1", createdAt: at, message: { id: "user-1", role: "user", text: "build the thing", attachments: [], runId: null, streaming: false, visibility: "visible" } },
    ] as never[],
    worktreeSetup: { canWorkLocally: true, latestRunStarted: false, ...setup } as WorktreeSetupViewState,
  });
  const calls: [string, ...unknown[]][] = [];
  harness.actions.cancelWorktreeSetup = async (threadId) => {
    calls.push(["cancel", threadId]);
    return true;
  };
  harness.actions.worktreeSetupWorkLocally = async (threadId) => void calls.push(["workLocally", threadId]);
  const app = createUiTestApp(harness, { columns: 110, rows: 34, renderOptions: { openTerminalTab: (id) => void (extra.openTerminal ?? ((x) => calls.push(["terminal", x])))(id) } });
  app.frame.redraw();
  app.settle();
  return { app, calls, harness };
}

describe("worktree setup card", () => {
  test("shows each stage with its state, the script's name and its output tail, after the first message", () => {
    const { app } = mount({ snapshot: snapshot() });
    const text = screenText(app);
    expect(text).toContain("build the thing");
    expect(text).toContain("Fetch base branch");
    expect(text).toContain("Check out files");
    expect(text).toContain("Install");
    expect(text).toContain("Start agent");
    expect(text).toContain("3s");
    expect(text).toContain("installing");
    expect(text.indexOf("build the thing")).toBeLessThan(text.indexOf("Fetch base branch"));
    expect(text).toContain("[▸ Details]");
    expect(text).toContain("[Open terminal]");
    expect(text).toContain("[Work locally]");
    expect(text).toContain("[Cancel]");
  });

  test("Details expands the branch, base, path and script", () => {
    const { app } = mount({ snapshot: snapshot() });
    expect(screenText(app)).not.toContain("/wt/feature");
    app.click(app.find("[▸ Details]")!.x + 2, app.find("[▸ Details]")!.y);
    app.settle();
    const text = screenText(app);
    expect(text).toContain("[▾ Details]");
    expect(text).toContain("t3code/feature");
    expect(text).toContain("/wt/feature");
    expect(text).toContain("bun install");
  });

  test("while the project is checked there is no Cancel or Work locally, and Details names the project", () => {
    const checking = snapshot({ stages: [stage("check-project", "running"), stage("checkout", "pending")] });
    const { app } = mount({ snapshot: checking });
    expect(screenText(app)).not.toContain("[Cancel]");
    expect(screenText(app)).not.toContain("[Work locally]");
    // Details stays as the last test of this thread left it.
    const closed = app.find("[▸ Details]");
    if (closed) app.click(closed.x + 2, closed.y);
    app.settle();
    expect(screenText(app)).toContain("Project /work/t3code");
  });

  test("Cancel, Work locally and Open terminal each make web's call for this thread", () => {
    const { app, calls } = mount({ snapshot: snapshot() });
    for (const label of ["[Cancel]", "[Work locally]", "[Open terminal]"]) {
      const at = app.find(label)!;
      app.click(at.x + 2, at.y);
      app.settle();
    }
    expect(calls).toEqual([["cancel", "thread-1"], ["workLocally", "thread-1"], ["terminal", "setup-1"]]);
  });

  test("Work locally is offered only when this client holds the message to resend", () => {
    const { app } = mount({ snapshot: snapshot(), canWorkLocally: false });
    expect(screenText(app)).not.toContain("[Work locally]");
    expect(screenText(app)).toContain("[Cancel]");
  });

  test("a failed setup shows its header, the failed script's tail and the error, with no Cancel", () => {
    const { app } = mount({
      snapshot: snapshot({
        phase: "failed",
        endedAt: "2026-12-05T12:00:09.000Z",
        error: "setup script exited with 1",
        stages: [stage("fetch", "done"), stage("setup-script", "failed", { tail: ["npm ERR! boom"] })],
      }),
    });
    const text = screenText(app);
    expect(text).toContain("Worktree setup failed");
    expect(text).toContain("npm ERR! boom");
    expect(text).toContain("setup script exited with 1");
    expect(text).not.toContain("[Cancel]");
    expect(text).not.toContain("[Work locally]");
  });

  test("once the agent has started, a working row carries a Background setup chip that opens the progress", () => {
    const harness = createHarness({
      activeThreadId: "thread-chip",
      worktreeSetup: {
        canWorkLocally: false,
        latestRunStarted: true,
        snapshot: snapshot({ threadId: "thread-chip", stages: [stage("fetch", "done"), stage("setup-script", "running", { tail: ["slow step"] }), stage("agent", "done")] }),
      } as never,
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 20 });
    app.frame.redraw();
    const styles = createT3Styles(app.frame);
    const entries = [
      { type: "thinking", id: "thinking-1", createdAt: at, runId: null, label: "Thinking" },
    ];
    const build = () =>
      buildThreadFeedLines({
        frame: app.frame,
        state: harness.state,
        projection: { entries, feed: [], latestRun: null, activeWorkStartedAt: null, runtime: null } as never,
        columns: 100,
        styles,
        options: {},
        renderMarkdown: (source) => [[{ text: source, style: 0 }]],
      });
    const text = (lines: ReturnType<typeof build>) => lines.lines.map((line) => line.map((span) => span.text).join("")).join("\n");
    const closed = build();
    expect(text(closed)).toContain("Background setup");
    expect(text(closed)).not.toContain("slow step");
    expect(text(closed)).not.toContain("[Cancel]");
    expect(closed.actionRows.map((row) => row.action)).toEqual([{ kind: "worktree-setup", op: "background-chip", threadId: "thread-chip" } as never]);
    toggleBackgroundSetupChip("thread-chip");
    const open = build();
    expect(text(open)).toContain("slow step");
    expect(text(open)).not.toContain("[Cancel]");
    expect(text(open)).not.toContain("[Work locally]");
    toggleBackgroundSetupChip("thread-chip");
  });
});
