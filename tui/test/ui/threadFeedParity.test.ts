import { afterEach, describe, expect, test } from "bun:test";

import {
  deriveThreadFeedProjection,
  registerThreadFeedCommandOutputResolver,
} from "../../src/state/feedProjection.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const at = "2026-01-01T00:00:00.000Z";

function activity(id: string, type: string, summary: string, item: Record<string, unknown> = {}) {
  return {
    id,
    summary,
    detail: null,
    icon: type === "subagent" ? "agent" : type === "command_execution" ? "command" : "zap",
    lifecycleStatus: "completed",
    live: false,
    prominent: false,
    status: "neutral",
    workEntry: { itemType: type, label: summary, toolLifecycleStatus: "completed" },
    projectedItem: { item: { id, type, status: "completed", ...item } },
  } as never;
}

function everyKindFixture() {
  const group = (id: string, runId: string | null, activities: never[]) =>
    ({ type: "activity-group", id, createdAt: at, runId, activities }) as never;
  return [
    { type: "message", id: "user-1", createdAt: at, message: { id: "user-1", role: "user", text: "build it", attachments: [], runId: "run-1", streaming: false, visibility: "visible" } },
    { type: "sent-message", id: "sent-1", createdAt: at, runId: "run-1", text: "externally sent", attachments: [{}] },
    { type: "thinking", id: "think-1", createdAt: at, runId: null, label: "Thinking" },
    group("plan-group", null, [activity("plan-item", "proposed_plan", "Plan ready", { markdown: "1. Ship it" })]),
    group("subagent-group", null, [activity("subagent-item", "subagent", "Research worker", { prompt: "Research", childThreadId: "t2", result: "done" })]),
    group("command-group", null, [activity("command-item", "command_execution", "Run tests")]),
    group("error-group", null, [activity("error-item", "runtime.error", "Provider failed", { failure: { class: "usage_limit", message: "quota exhausted" } })]),
    group("compact-group", "run-1", [activity("compact-item", "compaction", "Context compacted")]),
    group("handoff-group", "run-1", [activity("handoff-item", "handoff", "Context handoff")]),
    { type: "html-render", id: "html-1", createdAt: at, runId: "run-1", render: { title: "Preview HTML", summary: "Rendered artifact", html: "<h1>Hello</h1>", url: "file:///tmp/preview.html" } },
    { type: "mcp-app", id: "mcp-1", createdAt: at, runId: "run-1", sourceThreadId: "t1", itemId: "mcp-item", revision: "r1", app: { title: "MCP Dashboard", description: "Interactive app" } },
    { type: "viewed-images", id: "images-1", createdAt: at, runId: "run-1", images: [{ path: "/tmp/screenshot.png", pending: false }] },
  ] as never[];
}

afterEach(() => {
  registerThreadFeedCommandOutputResolver(null);
});

describe("upstream thread feed parity", () => {
  test("renders every upstream feed entry kind in order without silent omission", () => {
    const harness = createHarness({ sidebarVisible: false, messages: [], feedEntries: everyKindFixture() });
    const app = createUiTestApp(harness, { columns: 130, rows: 48 });
    const screen = screenText(app);

    for (const expected of [
      "build it",
      "externally sent",
      "1 attachment",
      "Plan ready",
      "[Implement Plan]",
      "Research worker",
      "[Open child thread]",
      "Run tests",
      "Usage limit reached",
      "Context compacted",
      "Context handoff",
      "Preview HTML",
      "MCP Dashboard",
    ]) {
      expect(screen).toContain(expected);
    }
  });

  test("toolCallVisibility showAll and hideAll follow upstream deriveThreadFeedPresentation", () => {
    const feedEntries = [
      { type: "message", id: "user-v", createdAt: at, message: { id: "user-v", role: "user", text: "go", attachments: [], runId: "run-v", streaming: false, visibility: "visible" } },
      { type: "activity-group", id: "group-v", createdAt: at, runId: "run-v", activities: [activity("tool-v", "command_execution", "Run tool")] },
    ] as never[];
    const visible = deriveThreadFeedProjection(createHarness({
      activeThreadId: "visibility-show",
      messages: [],
      feedEntries,
      clientSettings: { toolCallVisibility: "showAll" } as never,
    }).state);
    const hidden = deriveThreadFeedProjection(createHarness({
      activeThreadId: "visibility-hide",
      messages: [],
      feedEntries,
      clientSettings: { toolCallVisibility: "hideAll" } as never,
    }).state);
    expect(visible.toolCallVisibility).toBe("showAll");
    expect(hidden.toolCallVisibility).toBe("hideAll");
  });

  test("context window usage renders in thread details when enabled without header clutter", () => {
    const defaultHarness = createHarness({
      sidebarVisible: false,
      activeContextWindow: { usedTokens: 42_000, maxTokens: 200_000, usedPercentage: 21, updatedAt: at } as never,
    });
    const defaultApp = createUiTestApp(defaultHarness, { columns: 150, rows: 34 });
    const defaultDetails = defaultApp.find("[Details ▾]");
    expect(defaultDetails).not.toBeNull();
    defaultApp.click(defaultDetails!.x, defaultDetails!.y);
    expect(screenText(defaultApp)).not.toContain("Context & Usage");

    const harness = createHarness({
      sidebarVisible: false,
      activeContextWindow: { usedTokens: 42_000, maxTokens: 200_000, usedPercentage: 21, updatedAt: at } as never,
      clientSettings: { threadDetailsItems: { usage: true } } as never,
    });
    const app = createUiTestApp(harness, { columns: 150, rows: 34 });
    expect(app.screen()[2] ?? "").not.toContain("42k/200k");

    const details = app.find("[Details ▾]");
    expect(details).not.toBeNull();
    app.click(details!.x, details!.y);

    const screen = screenText(app);
    expect(screen).not.toContain("[ctx 42k/200k 21%]");
    expect(screen).toContain("Context & Usage");
    expect(screen).toContain("42k/200k");
    expect(screen).toContain("21%");
  });

  test("queued run bar invokes promoteQueuedRun and cancelQueuedRun", () => {
    const harness = createHarness({
      sidebarVisible: false,
      activeQueueWorkflow: {
        activeRun: null,
        queuedRuns: [{ run: { id: "queued-run-1" }, text: "queued prompt", attachments: [], messageId: "qm1" }],
        isHeld: false,
        canPromoteToSteer: true,
        promoteSkipsCompaction: false,
        canSendNow: false,
      } as never,
    });
    harness.actions.promoteQueuedRun = (runId) => harness.calls.push(["promoteQueuedRun", runId]);
    harness.actions.cancelQueuedRun = (runId) => harness.calls.push(["cancelQueuedRun", runId]);
    const app = createUiTestApp(harness, { columns: 130, rows: 24 });
    expect(screenText(app)).toContain("1 queued prompt");
    const steer = app.find("[Steer now]");
    const cancel = app.find("[Cancel]");
    app.click(steer!.x + 1, steer!.y);
    app.click(cancel!.x + 1, cancel!.y);
    expect(harness.calls).toContainEqual(["promoteQueuedRun", "queued-run-1"]);
    expect(harness.calls).toContainEqual(["cancelQueuedRun", "queued-run-1"]);
  });

  test("live command output resolver updates expanded command card lines", () => {
    registerThreadFeedCommandOutputResolver(() => ({
      output: { text: "first stdout\nsecond stdout", truncated: false },
      running: true,
    }) as never);
    const harness = createHarness({ sidebarVisible: false, messages: [], feedEntries: everyKindFixture() });
    const app = createUiTestApp(harness, { columns: 130, rows: 48 });
    expect(screenText(app)).toContain("first stdout");
    expect(screenText(app)).toContain("second stdout");
  });
});
