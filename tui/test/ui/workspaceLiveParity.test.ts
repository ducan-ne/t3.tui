import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { createTestApp } from "tui";
import { renderRightPanel } from "../../src/diff/rightPanel.ts";
import { createPlainHighlighter } from "../../src/diff/highlighter.ts";
import { createRightPanelStore, getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import {
  createWorkspaceLiveProjection,
  workflowEntriesOfState,
  type WorkspaceLiveServicesLike,
} from "../../src/state/workspaceProjection.ts";
import { createT3Styles, type TuiAppActions, type TuiAppState } from "../../src/ui/index.ts";
import { renderWorkspaceView } from "../../src/ui/workspaceViews.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function workspaceHarness(initial: Partial<TuiAppState> = {}) {
  const harness = createHarness({ activeView: "pull-requests", ...initial });
  const app = createUiTestApp(harness, {
    columns: 110,
    rows: 30,
    renderOptions: {
      renderWorkspaceView: (frame, rect, state, actions) =>
        renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame)),
    },
  });
  return { harness, app };
}

function typedPr() {
  return {
    key: "pr-live-1",
    environmentId: "env",
    projectId: "p1",
    projectTitle: "t3code",
    repository: "t3code/t3",
    number: 128,
    title: "Projected pull request",
    url: "https://github.com/t3code/t3/pull/128",
    state: "open",
    isDraft: false,
    author: { login: "octo" },
    headBranch: "live-projection",
    baseBranch: "main",
    updatedAt: "2026-02-20T00:00:00.000Z",
    checksState: "success",
    additions: 20,
    deletions: 3,
    labels: [],
  };
}

function typedIssue() {
  return {
    key: "T3-128",
    displayKey: "T3-128",
    environmentId: "env",
    projectId: "p1",
    tracker: "linear",
    scope: "T3",
    title: "Projected issue",
    url: "https://linear.example/T3-128",
    state: "In Review",
    author: { login: "octo" },
    assignees: [{ login: "octo" }],
    commentCount: 1,
    comments: [{ id: "c1", author: "octo", body: "A real projected comment" }],
  };
}

describe("workspace live atom projections", () => {
  test("projects pull requests, issues, and usage from typed service atoms and invokes live commands", async () => {
    const registry = AtomRegistry.make();
    const calls: unknown[] = [];
    const usageSummary = {
      buckets: [{
        provider: "anthropic",
        model: "claude-sonnet",
        costUsd: 1.25,
        records: 4,
        totals: { uncachedInputTokens: 1000, cachedInputTokens: 200, cacheCreationTokens: 0, outputTokens: 300, reasoningTokens: 50 },
      }],
      sources: [],
      pricing: {},
      scanDurationMs: 3,
    };
    const services: WorkspaceLiveServicesLike = {
      pullRequests: {
        list: () => Atom.make(AsyncResult.success({ entries: [typedPr()], nextCursors: null })),
      },
      issues: {
        list: () => Atom.make(AsyncResult.success({ entries: [typedIssue()], nextCursors: { linear: "cursor-2" } })),
        listPage: {
          run: (_registry: unknown, target: unknown) => {
            calls.push(["listPage", target]);
            return Effect.succeed({ entries: [typedIssue()] });
          },
        },
      },
      server: {
        usageSummary: () => Atom.make(AsyncResult.success(usageSummary)),
        usageModelFilterAtom: () => Atom.make("anthropic/claude-sonnet"),
        refreshUsageRates: {
          run: (_registry: unknown, target: unknown) => {
            calls.push(["refreshUsageRates", target]);
            return Effect.succeed(true);
          },
        },
      },
    };
    const projection = createWorkspaceLiveProjection({
      services,
      registry,
      environmentIds: ["env"],
      environments: [{ environmentId: "env", phase: "connected" }],
    });
    const snapshot = registry.get(projection.atom);
    expect(snapshot.pullRequests.status).toBe("ready");
    expect(snapshot.pullRequests.entries[0]).toMatchObject({ key: "pr-live-1", checksState: "success", typed: true });
    expect(snapshot.issues.entries[0]?.comments[0]?.body).toBe("A real projected comment");
    expect(snapshot.usage.status).toBe("ready");
    expect(snapshot.usage.summary).toEqual(usageSummary);
    expect(snapshot.usage.modelFilter).toBe("anthropic/claude-sonnet");

    await projection.listNextIssuePage("env");
    expect(calls[0]).toEqual(["listPage", {
      environmentId: "env",
      input: expect.objectContaining({ cursors: { linear: "cursor-2" } }),
    }]);
    await projection.refreshUsageRates("env");
    expect(calls[1]).toEqual(["refreshUsageRates", { environmentId: "env", input: {} }]);
    projection.dispose();
    registry.dispose();
  });

  test("missing live commands fail explicitly instead of reporting a silent no-op success", async () => {
    const registry = AtomRegistry.make();
    const projection = createWorkspaceLiveProjection({
      services: {},
      registry,
      environmentIds: ["env"],
      environments: [{ environmentId: "env", phase: "connected" }],
    });
    await expect(projection.refreshUsageRates("env")).rejects.toThrow("Workspace live command is unavailable");
    projection.dispose();
    registry.dispose();
  });
});

describe("workspace live parity UI", () => {
  test("typed PR rows render state and checks, filter, and open in the right-panel dock", () => {
    const { harness, app } = workspaceHarness({ pullRequestEntries: [typedPr()], activeView: "pull-requests" });
    const screen = screenText(app);
    expect(screen).toContain("Projected pull request");
    expect(screen).toContain("checks success");
    expect(screen).toContain("open");
    app.type("projected");
    app.press("enter");
    const integratedStore = getRightPanelStoreForIntegrationKey(harness.actions);
    expect(integratedStore.activeSurface(rightPanelThreadKeyFor(harness.state))).toMatchObject({
      kind: "pull-request",
      key: "pr-live-1",
    });

    const store = createRightPanelStore();
    const panelHarness = createHarness({ pullRequestEntries: [typedPr()] });
    const panel = createTestApp({
      columns: 100,
      rows: 24,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, panelHarness.state, panelHarness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        rightPanelStore: store,
      }),
    });
    const threadKey = rightPanelThreadKeyFor(panelHarness.state);
    store.openPullRequest(threadKey, { key: "pr-live-1", number: 128, title: "Projected pull request", repository: "t3code/t3" });
    panel.frame.redraw();
    const detail = screenText(panel);
    expect(detail).toContain("#128 · Projected pull request");
    expect(detail).toContain("checks success");
    expect(detail).toContain("live-projection → main");
  });

  test("issue detail renders projected comments in the dock", () => {
    const store = createRightPanelStore();
    const harness = createHarness({ issueEntries: [typedIssue()] });
    const app = createTestApp({
      columns: 100,
      rows: 24,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        rightPanelStore: store,
      }),
    });
    store.openIssue(rightPanelThreadKeyFor(harness.state), { key: "T3-128", title: "Projected issue" });
    app.frame.redraw();
    const screen = screenText(app);
    expect(screen).toContain("T3-128 · Projected issue");
    expect(screen).toContain("In Review");
    expect(screen).toContain("octo: A real projected comment");
  });

  test("usage renders real token and cost buckets and clicking refresh invokes refreshUsageRates", () => {
    const usageSummary = {
      buckets: [{
        provider: "openai",
        model: "gpt-5",
        costUsd: 2.5,
        records: 7,
        totals: { uncachedInputTokens: 2000, cachedInputTokens: 500, cacheCreationTokens: 100, outputTokens: 700, reasoningTokens: 100 },
      }],
      sources: [],
      pricing: {},
      scanDurationMs: 2,
    };
    const { harness, app } = workspaceHarness({
      activeView: "usage",
      usageSummary,
      usageModelFilter: "openai/gpt-5",
    } as unknown as Partial<TuiAppState>);
    const refreshed: unknown[] = [];
    (harness.actions as TuiAppActions & { refreshUsageRates: (...args: unknown[]) => void }).refreshUsageRates = (...args) => {
      refreshed.push(args);
    };
    const screen = screenText(app);
    expect(screen).toContain("Model filter: openai/gpt-5");
    // Web parity: KPI cards carry the totals; the legacy "Input tokens:" / "Cost:" lines are gone.
    expect(screen).not.toContain("Input tokens:");
    expect(screen).toContain("Total Cost");
    expect(screen).toContain("$2.5000");
    expect(screen).toContain("Total Tokens");
    expect(screen).toContain("3.30K");
    expect(screen).toContain("2.00K in · 700 out");
    expect(screen).toContain("openai/gpt-5");
    expect(screen).toContain("[refresh rates]");
    const refresh = app.find("[refresh rates]");
    expect(refresh).not.toBeNull();
    app.click(refresh!.x, refresh!.y);
    expect(refreshed).toEqual([["env"]]);
  });

  test("workflow stop rows appear only for server-marked stoppable workflows and invoke stopWorkflow", () => {
    const stoppableSubagent = {
      id: "node-live",
      threadId: "t1",
      runId: "run-live",
      parentNodeId: "parent",
      origin: "provider_native",
      createdBy: { type: "user" },
      driver: "claudeAgent",
      providerInstanceId: "claude",
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: { driver: "claudeAgent", nativeId: "native-task-1", strength: "strong" },
      prompt: "run deployment workflow",
      title: "Deploy workflow",
      model: null,
      status: "running",
      result: null,
      startedAt: null,
      completedAt: null,
      updatedAt: new Date().toISOString(),
      workflow: {
        name: "Deploy workflow",
        runHandles: { runId: "run-live", scriptPath: "workflow.ts" },
        phases: [],
        agents: [{ index: 0, label: "deployer", state: "running" }],
      },
    };
    const unstoppableSubagent = { ...stoppableSubagent, id: "node-waiting", runId: "run-waiting", status: "waiting" };
    const entries = workflowEntriesOfState(createHarness({
      activeTurnSubagents: { subagents: [stoppableSubagent] },
    } as unknown as Partial<TuiAppState>).state);
    expect(entries[0]).toMatchObject({ runId: "run-live", stoppable: true });

    const { harness, app } = workspaceHarness({
      activeView: "workflows",
      activeTurnSubagents: { subagents: [stoppableSubagent, unstoppableSubagent] },
    } as unknown as Partial<TuiAppState>);
    const stopped: unknown[] = [];
    (harness.actions as TuiAppActions & { stopWorkflow: (...args: unknown[]) => void }).stopWorkflow = (...args) => {
      stopped.push(args);
    };
    const screen = screenText(app);
    expect(screen).toContain("[stop] Deploy workflow");
    expect(screen.match(/\[stop\]/g)).toHaveLength(1);
    const stop = app.find("[stop] Deploy workflow");
    expect(stop).not.toBeNull();
    app.click(stop!.x, stop!.y);
    expect(stopped).toEqual([[{ threadId: "t1", subagentId: "node-live" }]]);
  });

  test("disconnected environments render an explicit disconnected banner instead of empty success", () => {
    const { app } = workspaceHarness({
      activeView: "pull-requests",
      environments: [{ environmentId: "env", phase: "disconnected" }],
    });
    const screen = screenText(app);
    expect(screen).toContain("⚠ Environment disconnected");
    expect(screen).toContain("unavailable");
    expect(screen).not.toContain("No open pull requests reported by the server.");
  });
});
