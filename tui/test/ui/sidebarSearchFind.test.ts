/**
 * Picking a search row that is listed for its messages opens the thread with find open on the hit
 * (`Sidebar.tsx` `selectThreadSearchResult` > `openThreadFindOnQuery(threadKey, findForMessageMatch(match, query))`),
 * and thread find starts at the matched message (`threadFindStore.ts`).
 */
import { describe, expect, test } from "bun:test";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";
import type { ThreadSummary } from "../../src/ui/types.ts";
import { createBaseState, createHarness, createUiTestApp, screenText } from "./testUtils.ts";

type App = ReturnType<typeof createUiTestApp>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const thread = (id: string, title: string): ThreadSummary => ({
  id, projectId: "p1", environmentId: "env", title, status: "idle", updatedAt: "2026-12-01T00:00:00.000Z", unreadCount: 0,
});

function mounted() {
  const harness = createHarness({ sidebarWidth: 44, threads: [thread("a", "Deploy script"), thread("b", "Landing page")] });
  const finds: unknown[][] = [];
  harness.actions.openThreadFindOnQuery = (threadId, find) => void finds.push([threadId, find]);
  const app = createUiTestApp(harness, {
    columns: 120, rows: 30, shortcuts: true,
    renderOptions: {
      searchHistory: createMemorySearchQueryHistory(),
      sidebarSearch: {
        registry: AtomRegistry.make(),
        getSearchAtom: () =>
          Atom.make(AsyncResult.success({
            matches: [{ threadId: "b", projectId: "p1", source: "assistant", snippet: "we ran the deploy twice", messageCreatedAt: null, quality: 1, messageId: "m-77" }],
          } as never)) as never,
      },
    },
  });
  return { harness, app, finds };
}

async function search(app: App, query: string) {
  const field = app.find("Search");
  app.click(field!.x, field!.y);
  app.type(query);
  await sleep(180);
  app.frame.redraw();
  app.settle();
}

describe("a search result listed for a message opens find on it", () => {
  test("Enter on the row opens the thread, then find on the snippet's hit, starting at that message", async () => {
    const { app, harness, finds } = mounted();
    await search(app, "deploy");
    // The title match comes first; move to the message-only row.
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectThread", "b"]);
    expect(finds).toEqual([["b", { query: "deploy", start: { entryId: "m-77", occurrence: 0, near: { before: "we ran the ", after: " twice" } } }]]);
  });

  test("a click on the row does the same", async () => {
    const { app, harness, finds } = mounted();
    await search(app, "deploy");
    const row = app.find("we ran the deploy twice");
    app.click(row!.x, row!.y - 1);
    expect(harness.calls).toContainEqual(["selectThread", "b"]);
    expect(finds).toHaveLength(1);
    expect(finds[0]![0]).toBe("b");
  });

  test("a row listed for its title opens the thread without find", async () => {
    const { app, harness, finds } = mounted();
    await search(app, "deploy");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectThread", "a"]);
    expect(finds).toEqual([]);
  });
});

describe("the thread view opens find on a pending request", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const entry = (id: string, role: "user" | "assistant", text: string, runId: string) =>
    ({
      type: "message", id, createdAt: at,
      message: { id, role, text, attachments: [], runId, streaming: false, visibility: "visible", ...(role === "user" ? { inputIntent: "turn_start" } : {}) },
    }) as never;
  function threadApp(pending: { threadId: string; find: { query: string; start?: unknown } } | null) {
    const base = createBaseState();
    const harness = createHarness({
      sidebarVisible: false,
      messages: [],
      feedEntries: [
        entry("u1", "user", "Please implement the shell.", "run-1"),
        entry("a1", "assistant", "Implemented the shell.", "run-1"),
      ],
      ...(pending === null ? {} : { pendingThreadFind: pending as never }),
      activeThreadId: "t1",
      projects: base.projects,
    });
    const cleared: number[] = [];
    harness.actions.clearPendingThreadFind = () => void cleared.push(1);
    const app = createUiTestApp(harness, { columns: 120, rows: 30 });
    return { app, harness, cleared };
  }

  test("find opens with the query and the request is consumed", () => {
    const { app, cleared } = threadApp({ threadId: "t1", find: { query: "implement" } });
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toMatch(/\d+\/\d+/);
    expect(app.focused()).toBe("t3-thread-find/field");
    expect(cleared.length).toBeGreaterThan(0);
  });

  test("it starts at the matched message's hit", () => {
    const first = threadApp({ threadId: "t1", find: { query: "implement" } });
    first.app.frame.redraw();
    first.app.settle();
    expect(screenText(first.app)).toContain("1/2");
    const second = threadApp({ threadId: "t1", find: { query: "implement", start: { entryId: "a1", occurrence: 0 } } });
    second.app.frame.redraw();
    second.app.settle();
    expect(screenText(second.app)).toContain("2/2");
  });

  test("a request for another thread waits", () => {
    const { app, cleared } = threadApp({ threadId: "other", find: { query: "implement" } });
    app.frame.redraw();
    app.settle();
    expect(app.focused()).not.toBe("t3-thread-find/field");
    expect(cleared).toEqual([]);
  });
});
