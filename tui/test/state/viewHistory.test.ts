/**
 * Web's router history as the TUI keeps it (`state/viewHistory.ts`): the entries `window.history` would hold
 * for the places the sidebar, the palette and the chords open (`AppSidebarLayout` `registerNavigationHistoryCommands`,
 * `SidebarChrome` `useCanNavigateHistory`).
 */
import { describe, expect, test } from "bun:test";

import {
  EMPTY_VIEW_HISTORY,
  stepViewHistory,
  viewHistoryAvailability,
  viewLocationOf,
  visitViewLocation,
  type ViewHistorySnapshot,
  type ViewLocation,
} from "../../src/state/viewHistory.ts";
import type { ActiveDraftViewState } from "../../src/ui/types.ts";

const thread = (threadId: string): ViewLocation => ({ kind: "thread", threadId });
const draftView = (draftId: string, branch: string | null = null): ActiveDraftViewState => ({
  draftId, projectId: "p", environmentId: "env", projectTitle: "repo", envMode: "local", branch, worktreePath: null,
});
const draft = (draftId: string, branch: string | null = null): ViewLocation => ({ kind: "draft", draft: draftView(draftId, branch) });

const visitAll = (...locations: ViewLocation[]): ViewHistorySnapshot =>
  locations.reduce((history, location) => visitViewLocation(history, location), EMPTY_VIEW_HISTORY);
const keys = (history: ViewHistorySnapshot) => history.entries.map((entry) => entry.kind === "thread" ? `thread:${entry.threadId}` : entry.kind === "draft" ? `draft:${entry.draft.draftId}` : entry.kind === "view" ? `view:${entry.view}` : entry.kind);

describe("what the UI shows, in the router's terms (viewLocationOf)", () => {
  const base = { modal: { kind: "none" }, activeView: "threads" as const, activeDraft: null, activeThreadId: null };
  test("settings and utility views cover the thread behind them; a draft covers no thread", () => {
    expect(viewLocationOf({ ...base, activeThreadId: "t1" })).toEqual(thread("t1"));
    expect(viewLocationOf({ ...base, activeThreadId: "t1", activeView: "pull-requests" })).toEqual({ kind: "view", view: "pull-requests" });
    expect(viewLocationOf({ ...base, activeThreadId: "t1", modal: { kind: "settings" } })).toEqual({ kind: "settings" });
    expect(viewLocationOf({ ...base, activeDraft: draftView("d1") })).toEqual(draft("d1"));
    expect(viewLocationOf(base)).toEqual({ kind: "index" });
    // A dialog that is not a route (the palette) does not move the router.
    expect(viewLocationOf({ ...base, activeThreadId: "t1", modal: { kind: "command-palette" } })).toEqual(thread("t1"));
  });
});

describe("visiting places", () => {
  test("each new place is one entry and Back and Forward are available around the cursor", () => {
    const history = visitAll(thread("a"), thread("b"), { kind: "settings" });
    expect(keys(history)).toEqual(["thread:a", "thread:b", "settings"]);
    expect(viewHistoryAvailability(history)).toEqual({ canGoBack: true, canGoForward: false });
    expect(viewHistoryAvailability(EMPTY_VIEW_HISTORY)).toEqual({ canGoBack: false, canGoForward: false });
    expect(viewHistoryAvailability(visitAll(thread("a")))).toEqual({ canGoBack: false, canGoForward: false });
  });

  test("arriving at the place already shown adds nothing", () => {
    expect(keys(visitAll(thread("a"), thread("a"), thread("b"), thread("b")))).toEqual(["thread:a", "thread:b"]);
  });

  test("stepping back then forward walks the entries and stops at either end", () => {
    const history = visitAll(thread("a"), thread("b"), thread("c"));
    const back = stepViewHistory(history, "back")!;
    expect(back.location).toEqual(thread("b"));
    expect(viewHistoryAvailability(back.history)).toEqual({ canGoBack: true, canGoForward: true });
    const forward = stepViewHistory(back.history, "forward")!;
    expect(forward.location).toEqual(thread("c"));
    expect(stepViewHistory(forward.history, "forward")).toBeNull();
    expect(stepViewHistory(stepViewHistory(back.history, "back")!.history, "back")).toBeNull();
  });

  test("arriving somewhere new after going back drops what lay ahead", () => {
    const back = stepViewHistory(visitAll(thread("a"), thread("b"), thread("c")), "back")!;
    expect(keys(visitViewLocation(back.history, thread("d")))).toEqual(["thread:a", "thread:b", "thread:d"]);
  });

  test("the index that lands on a draft is replaced by that draft (IndexDraftLanding replaces)", () => {
    expect(keys(visitAll(thread("a"), { kind: "index" }, draft("d1")))).toEqual(["thread:a", "draft:d1"]);
  });

  test("a draft's entry keeps the latest view of it, so going back reopens it as it was left", () => {
    const history = visitAll(draft("d1"), draft("d1", "feature"), thread("a"));
    const back = stepViewHistory(history, "back")!;
    expect(back.location).toEqual(draft("d1", "feature"));
  });
});

describe("replacing (history.replaceState)", () => {
  test("a replace swaps the entry at the cursor and keeps the entries ahead", () => {
    const back = stepViewHistory(visitAll(thread("a"), thread("b"), thread("c")), "back")!;
    const replaced = visitViewLocation(back.history, thread("x"), { replace: true });
    expect(keys(replaced)).toEqual(["thread:a", "thread:x", "thread:c"]);
    expect(replaced.cursor).toBe(1);
  });

  test("a push at the same place adds nothing, but a replace swaps it even there", () => {
    const history = visitAll(thread("a"), thread("b"));
    expect(visitViewLocation(history, thread("b"))).toBe(history);
    expect(keys(visitViewLocation(history, thread("c"), { replace: true }))).toEqual(["thread:a", "thread:c"]);
  });

  test("a replace on an empty history is the first entry", () => {
    expect(keys(visitViewLocation(EMPTY_VIEW_HISTORY, thread("a"), { replace: true }))).toEqual(["thread:a"]);
  });
});

describe("closing Settings (useCloseAppModal)", () => {
  test("returns to the page that opened it and drops Settings and what lay ahead of it", () => {
    const closed = visitViewLocation(visitAll(thread("a"), thread("b"), { kind: "settings" }), thread("b"));
    expect(keys(closed)).toEqual(["thread:a", "thread:b"]);
    expect(closed.cursor).toBe(1);
    expect(viewHistoryAvailability(closed)).toEqual({ canGoBack: true, canGoForward: false });
  });

  test("with the opener's place changed meanwhile, Settings' entry is replaced by where it returns to", () => {
    const closed = visitViewLocation(visitAll(thread("a"), { kind: "settings" }), thread("z"));
    expect(keys(closed)).toEqual(["thread:a", "thread:z"]);
    expect(closed.cursor).toBe(1);
  });

  test("with Settings as the first entry, closing replaces it", () => {
    expect(keys(visitViewLocation(visitAll({ kind: "settings" }), thread("a")))).toEqual(["thread:a"]);
  });
});
