/**
 * The sidebar search covers what the sidebar's Settled shelf has loaded so far: web searches `searchableThreads`,
 * which includes the older settled pages, because they are in the shell list. A thread that is settled and older
 * than the shelf's first page matches by title once its page is loaded, and not before.
 */
import { describe, expect, test } from "bun:test";

import { createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";
import { createBaseState, createHarness, createUiTestApp } from "./testUtils.ts";

const raw = (id: string, title: string) => ({
  environmentId: "env", id, projectId: "p1", title, providerInstanceId: "codex",
  modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
  branch: null, worktreePath: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
  forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null, activeProviderThreadId: null,
  latestRun: null, runtime: null, latestUserMessageAt: null, latestUserAuthoredMessageAt: null,
  hasPendingApprovals: false, hasPendingUserInput: false, hasActionableProposedPlan: false, pendingBackgroundTasks: [],
  providerInstanceHistory: [], goal: null, itemCount: 0, visibleItemCount: 0, pullRequests: [], issues: [],
  createdAt: "2025-01-01T00:00:00.000Z", updatedAt: "2025-01-02T00:00:00.000Z", archivedAt: null,
  settledOverride: "settled", settledAt: "2025-01-02T00:00:00.000Z", unsettledAt: null, snoozedUntil: null, snoozedAt: null,
  pinnedAt: null, deletedAt: null, opens: [],
});

function shelf(threads: readonly unknown[]) {
  return {
    threads, scopes: [], pages: new Map(), environments: new Map(), frontier: null, listedCount: threads.length,
    loading: false, failed: false,
    isListed: () => true, unloadedCount: () => 0, retry() {}, setScope() {}, setExpanded() {}, setVisibleCount() {}, dispose() {},
  } as never;
}

function mounted(loaded: readonly unknown[]) {
  const base = createBaseState();
  const harness = createHarness({ sidebarWidth: 44 });
  harness.state = { ...harness.state, projects: base.projects };
  const app = createUiTestApp(harness, {
    columns: 120, rows: 30,
    renderOptions: { olderSettledShelf: shelf(loaded), searchHistory: createMemorySearchQueryHistory() },
  });
  return { app, harness };
}

function search(app: ReturnType<typeof mounted>["app"], query: string) {
  const field = app.find("Search");
  app.click(field!.x, field!.y);
  app.type(query);
}

describe("older settled pages in the sidebar search", () => {
  test("a loaded older settled thread is found by its title", () => {
    const { app } = mounted([raw("old1", "Ancient migration notes")]);
    search(app, "ancient");
    expect(app.screen().map((row) => row.slice(0, 44)).join("\n")).toContain("Ancient migration notes");
  });

  test("one the shelf has not loaded is not", () => {
    const { app } = mounted([]);
    search(app, "ancient");
    expect(app.screen().map((row) => row.slice(0, 44)).join("\n")).not.toContain("Ancient migration notes");
  });

  test("opening it selects it like any result", () => {
    const { app, harness } = mounted([raw("old1", "Ancient migration notes")]);
    search(app, "ancient");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectThread", "old1"]);
  });
});
