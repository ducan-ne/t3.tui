import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2SearchThreadsResult,
} from "../../src/t3-bridge/index.ts";
import {
  createThreadSearchController,
  renderThreadSearchIfOpen,
  type ThreadSearchRow,
} from "../../src/ui/threadSearch.ts";
import { createT3Styles } from "../../src/ui/theme.ts";

const env = EnvironmentId.make("env-a");

function row(input: {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly projectTitle: string;
}): ThreadSearchRow {
  const timestamp = "2026-12-05T12:00:00.000Z";
  return {
    environmentId: env,
    id: ThreadId.make(input.id),
    projectId: ProjectId.make(input.projectId),
    projectTitle: input.projectTitle,
    title: input.title,
    branch: null,
    createdAt: timestamp,
    latestUserMessageAt: timestamp,
    latestUserAuthoredMessageAt: timestamp,
    latestTurn: null,
    latestRun: null,
    session: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    source: {
      id: ThreadId.make(input.id),
      projectId: ProjectId.make(input.projectId),
      title: input.title,
      branch: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
      deletedAt: null,
      pinnedAt: null,
      settledAt: null,
      unsettledAt: null,
      settledOverride: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastSnoozeWakeAt: null,
      latestUserMessageAt: timestamp,
      latestUserAuthoredMessageAt: timestamp,
      modelSelection: null,
      runtimeMode: "approval-required",
      interactionMode: "default",
      pullRequests: [],
    },
  } as never;
}

function searchResult(): OrchestrationV2SearchThreadsResult {
  return {
    matches: [
      {
        threadId: ThreadId.make("title-hit"),
        projectId: ProjectId.make("p1"),
        source: "assistant",
        snippet: "The title hit also has a needle body match",
        messageCreatedAt: "2026-12-05T12:01:00.000Z",
      },
      {
        threadId: ThreadId.make("body-hit"),
        projectId: ProjectId.make("p1"),
        source: "user",
        snippet: "A message-body needle match rendered as a snippet",
        messageCreatedAt: "2026-12-05T12:02:00.000Z",
      },
    ],
  } as never;
}

describe("server-backed thread search parity", () => {
  test("local titles precede server message matches, duplicates collapse, snippets render, enter selects", () => {
    const registry = AtomRegistry.make();
    const threads = [
      row({ id: "title-hit", projectId: "p1", projectTitle: "T3", title: "Needle title match" }),
      row({ id: "body-hit", projectId: "p1", projectTitle: "T3", title: "Unrelated work" }),
    ];
    const opened: string[] = [];
    let searchInputs = 0;
    const controller = createThreadSearchController<never>({
      registry,
      environmentIds: [env],
      initialThreads: threads,
      debounceMs: 0,
      now: () => new Date("2026-12-05T12:03:00.000Z").getTime(),
      getSearchAtom: (_environmentId, input) => {
        searchInputs += 1;
        expect(input.query).toBe("needle");
        return Atom.make(AsyncResult.success(searchResult()));
      },
      onOpenThread: (target) => opened.push(String(target.threadId)),
    });
    controller.open();
    controller.setQuery("needle");

    const view = controller.results();
    expect(view.entries.map((entry) => String(entry.thread.id))).toEqual(["title-hit", "body-hit"]);
    expect(view.entries[0]?.kind).toBe("title");
    expect(view.entries[1]?.kind).toBe("message");
    expect(new Set(view.entries.map((entry) => entry.key)).size).toBe(view.entries.length);
    expect(searchInputs).toBeGreaterThan(0);

    const app = createTestApp({
      columns: 86,
      rows: 20,
      mouse: true,
      view: (frame) =>
        renderThreadSearchIfOpen(
          frame,
          { x: 0, y: 0, columns: 86, rows: 20 },
          controller,
          registry,
          createT3Styles(frame),
        ),
    });
    const screen = app.screen().join("\n");
    expect(screen).toContain("Needle title match");
    expect(screen).toContain("Unrelated work");
    expect(screen).toContain("message-body needle match rendered as a snippet");
    app.press("enter");
    expect(opened).toEqual(["title-hit"]);
    controller.dispose();
    registry.dispose();
  });

  test("clicking a rendered match selects that thread", () => {
    const registry = AtomRegistry.make();
    const threads = [
      row({ id: "title-hit", projectId: "p1", projectTitle: "T3", title: "Needle title match" }),
      row({ id: "body-hit", projectId: "p1", projectTitle: "T3", title: "Unrelated work" }),
    ];
    const opened: string[] = [];
    const controller = createThreadSearchController<never>({
      registry,
      environmentIds: [env],
      initialThreads: threads,
      debounceMs: 0,
      getSearchAtom: () => Atom.make(AsyncResult.success(searchResult())),
      onOpenThread: (target) => opened.push(String(target.threadId)),
    });
    controller.open();
    controller.setQuery("needle");
    const app = createTestApp({
      columns: 86,
      rows: 20,
      mouse: true,
      view: (frame) =>
        renderThreadSearchIfOpen(
          frame,
          { x: 0, y: 0, columns: 86, rows: 20 },
          controller,
          registry,
          createT3Styles(frame),
        ),
    });
    const point = app.find("Unrelated work");
    expect(point).toBeDefined();
    app.click(point!.x, point!.y);
    expect(opened).toEqual(["body-hit"]);
    controller.dispose();
    registry.dispose();
  });
});
