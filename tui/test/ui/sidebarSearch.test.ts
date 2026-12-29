/**
 * The sidebar's thread search through the real sidebar UI: web's `Sidebar.tsx` search (`useThreadSearch` message
 * search on the server, the "Searching thread messages…" line, result rows, ArrowUp / ArrowDown / Enter) and
 * the recent searches the empty, focused field lists (`SidebarRecentSearches`, Clear search history), as
 * `Sidebar.search.browser.test.tsx` drives them.
 */
import { describe, expect, test } from "bun:test";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { createTestApp } from "tui";

import { createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";
import { renderT3App } from "../../src/ui/index.ts";
import type { SidebarSearchHost } from "../../src/ui/sidebarSearch.ts";
import type { T3AppRenderOptions, ThreadSummary, TuiAppState } from "../../src/ui/types.ts";
import { createBaseState, createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type App = ReturnType<typeof createUiTestApp>;

const thread = (id: string, title: string, projectId = "p1"): ThreadSummary => ({
  id, projectId, environmentId: "env", title, status: "idle", updatedAt: "2026-12-01T00:00:00.000Z", unreadCount: 0,
});

interface SearchCall {
  readonly environmentId: string;
  readonly input: Record<string, unknown>;
}

function mounted(options: {
  readonly state?: Partial<TuiAppState>;
  readonly matches?: readonly Record<string, unknown>[];
  readonly failure?: boolean;
} = {}) {
  const harness: UiHarness = createHarness({ sidebarWidth: 44, ...options.state });
  const history = createMemorySearchQueryHistory();
  const calls: SearchCall[] = [];
  const registry = AtomRegistry.make();
  const app = createUiTestApp(harness, {
    columns: 120,
    rows: 30,
    shortcuts: true,
    renderOptions: {
      searchHistory: history,
      sidebarSearch: {
        registry,
        getSearchAtom: (environmentId, input) => {
          calls.push({ environmentId, input: { ...input } });
          return Atom.make(
            options.failure === true
              ? AsyncResult.failure({ _tag: "Fail", error: new Error("search failed") } as never)
              : AsyncResult.success({ matches: options.matches ?? [] } as never),
          ) as never;
        },
      },
    },
  });
  return { harness, app, history, calls };
}

const sidebar = (app: App) => app.screen().map((row) => row.slice(0, 44)).join("\n");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Focuses the search field, as a click on it does. */
function focusSearch(app: App) {
  const field = app.find("Search");
  expect(field).not.toBeNull();
  app.click(field!.x, field!.y);
  expect(app.focused()).toBe("t3-sidebar-filter/field");
}
async function typeQuery(app: App, query: string) {
  focusSearch(app);
  app.type(query);
  // The query reaches the server after web's debounce (THREAD_SEARCH_DEBOUNCE_MS).
  await sleep(180);
  app.frame.redraw();
  app.settle();
}
const message = (threadId: string, snippet: string, projectId = "p1") => ({
  threadId, projectId, source: "assistant", snippet, messageCreatedAt: null, quality: 1,
});

describe("search results", () => {
  test("title matches list as rows, and the server's message matches follow with their text", async () => {
    const { app, calls } = mounted({
      state: { threads: [thread("a", "Deploy script"), thread("b", "Landing page"), thread("c", "Unrelated chat")] },
      matches: [message("b", "we ran the deploy twice"), message("c", "no deploy here")],
    });
    await typeQuery(app, "deploy");
    const text = sidebar(app);
    expect(text.indexOf("Deploy script")).toBeGreaterThan(-1);
    expect(text.indexOf("Deploy script")).toBeLessThan(text.indexOf("Landing page"));
    expect(text).toContain("we ran the deploy twice");
    // Results are a flat list: the project tree's headings are gone.
    expect(text).not.toContain("▾");
    expect(calls.at(-1)).toEqual({ environmentId: "env", input: { query: "deploy" } });
  });

  test("while the server's answer is awaited with nothing to list, the sidebar says it is searching", () => {
    const { app } = mounted({ state: { threads: [thread("a", "Alpha")] } });
    focusSearch(app);
    app.type("zzzzz");
    expect(sidebar(app)).toContain("Searching thread messages…");
  });

  test("with no match anywhere it says No threads found, and when no environment could search, that it could not", async () => {
    const none = mounted({ state: { threads: [thread("a", "Alpha")] } });
    await typeQuery(none.app, "zzzzz");
    expect(sidebar(none.app)).toContain("No threads found");
    const failed = mounted({ state: { threads: [thread("a", "Alpha")] }, failure: true });
    await typeQuery(failed.app, "zzzzz");
    expect(sidebar(failed.app)).toContain("Couldn't search thread messages");
  });

  test("a query goes to the host the app serves now: the connected app's search replaces the offline one's", async () => {
    const harness = createHarness({ sidebarWidth: 44, threads: [thread("a", "Alpha"), thread("b", "Landing page")] });
    const calls: SearchCall[] = [];
    const offline: SidebarSearchHost = {
      registry: AtomRegistry.make(),
      getSearchAtom: () => Atom.make(AsyncResult.success({ matches: [] } as never)) as never,
    };
    const connected: SidebarSearchHost = {
      registry: AtomRegistry.make(),
      getSearchAtom: (environmentId, input) => {
        calls.push({ environmentId, input: { ...input } });
        return Atom.make(AsyncResult.success({ matches: [message("b", "the needle sits here")] } as never)) as never;
      },
    };
    let renderOptions: T3AppRenderOptions = { sidebarSearch: offline };
    const app = createTestApp({
      columns: 120,
      rows: 30,
      mouse: true,
      view: (frame) => renderT3App(frame, harness.state, harness.actions, renderOptions),
    });
    // The app draws with the offline options until its connection is up, then swaps in the connected ones (app.ts).
    renderOptions = { sidebarSearch: connected };
    app.frame.redraw();
    await typeQuery(app, "needle");
    expect(calls.at(-1)).toEqual({ environmentId: "env", input: { query: "needle" } });
    expect(sidebar(app)).toContain("the needle sits here");
  });

  test("a scoped sidebar asks only for its projects' messages", async () => {
    const { app, calls } = mounted({
      state: { threads: [thread("a", "Alpha", "p2")], activeProjectScope: new Set(["env:p2"]) },
    });
    await typeQuery(app, "needle");
    expect(calls.at(-1)).toEqual({ environmentId: "env", input: { query: "needle", projectIds: ["p2"] } });
  });

  test("ArrowDown and ArrowUp move the highlighted result and Enter opens it", async () => {
    const { app, harness } = mounted({
      state: { threads: [thread("a", "Alpha one"), thread("b", "Alpha two"), thread("c", "Alpha three")] },
    });
    await typeQuery(app, "alpha");
    const listed = [["Alpha one", "a"], ["Alpha two", "b"], ["Alpha three", "c"]]
      .map(([title, id]) => ({ id: id!, y: app.find(title!)?.y ?? -1 }))
      .sort((left, right) => left.y - right.y)
      .map((entry) => entry.id);
    expect(listed).toHaveLength(3);
    app.press("down");
    app.press("down");
    app.press("up");
    app.press("enter");
    // Down, down, up is the second row of the list.
    expect(harness.calls.filter((call) => call[0] === "selectThread")).toEqual([["selectThread", listed[1]]]);
    expect(harness.calls).toContainEqual(["selectProject", "p1"]);
  });

  test("clicking a result opens it and remembers the query", async () => {
    const { app, harness, history } = mounted({ state: { threads: [thread("a", "Alpha one"), thread("b", "Beta two")] } });
    await typeQuery(app, "beta");
    const row = app.find("Beta two");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(harness.calls).toContainEqual(["selectThread", "b"]);
    expect(history.queries()).toEqual(["beta"]);
  });
});

describe("recent searches (SidebarThreadHeader)", () => {
  test("Esc clears the field and remembers the query; an Enter that finds nothing remembers it too", async () => {
    const { app, history } = mounted({ state: { threads: [thread("a", "Alpha")] } });
    await typeQuery(app, "alpha");
    app.press("escape");
    expect(history.queries()).toEqual(["alpha"]);
    // The field (the list's first row) is empty.
    expect(app.screen()[2]).not.toContain("alpha");
    // The field keeps focus, so it now lists the recent searches.
    expect(sidebar(app)).toContain("Clear search history");
    app.type("nothing");
    app.press("enter");
    expect(history.queries()).toEqual(["nothing", "alpha"]);
  });

  test("the empty field, once focused, lists them newest first over the threads, ending with Clear search history", async () => {
    const { app, history } = mounted({ state: { threads: [thread("a", "Alpha one"), thread("b", "Beta one")] } });
    history.remember("alpha");
    history.remember("beta");
    focusSearch(app);
    const text = sidebar(app);
    expect(text).not.toContain("Alpha one");
    expect(text.indexOf("beta")).toBeGreaterThan(-1);
    expect(text.indexOf("beta")).toBeLessThan(text.indexOf("alpha"));
    expect(text.indexOf("alpha")).toBeLessThan(text.indexOf("Clear search history"));
    const choice = app.find("alpha");
    app.click(choice!.x, choice!.y);
    expect(app.focused()).toBe("t3-sidebar-filter/field");
    await sleep(180);
    app.frame.redraw();
    app.settle();
    expect(sidebar(app)).toContain("⌕ alpha");
    expect(sidebar(app)).toContain("Alpha one");
  });

  test("the arrows highlight a recent search, wrapping, and Enter searches it", () => {
    const { app, history } = mounted();
    history.remember("alpha");
    history.remember("beta");
    focusSearch(app);
    app.press("down");
    app.press("down");
    app.press("enter");
    expect(sidebar(app)).toContain("⌕ alpha");
    expect(sidebar(app)).not.toContain("Clear search history");
  });

  test("Escape leaves the recent searches and brings the threads back", () => {
    const { app, history } = mounted({ state: { threads: [thread("a", "Alpha one")] } });
    history.remember("zzz");
    focusSearch(app);
    app.press("escape");
    expect(app.focused()).not.toBe("t3-sidebar-filter/field");
    expect(sidebar(app)).toContain("Alpha one");
  });

  test("Clear search history empties it and lists the threads again", () => {
    const { app, history } = mounted({ state: { threads: [thread("a", "Alpha one")] } });
    history.remember("alpha");
    focusSearch(app);
    const clear = app.find("Clear search history");
    expect(clear).not.toBeNull();
    app.click(clear!.x, clear!.y);
    expect(history.queries()).toEqual([]);
    expect(sidebar(app)).not.toContain("Clear search history");
    expect(sidebar(app)).toContain("Alpha one");
  });

  test("with nothing remembered, the focused field keeps the threads listed", () => {
    const { app } = mounted();
    focusSearch(app);
    app.press("up");
    expect(sidebar(app)).not.toContain("Clear search history");
  });
});
