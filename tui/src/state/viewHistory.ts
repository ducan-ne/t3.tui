/**
 * The view history behind Back and Forward: what web's router records (a thread, a draft, Settings, a
 * workspace view such as Pull requests) as one entry per place the user has been. Web asks the browser
 * (`window.history.back()`, `useCanNavigateHistory`); the terminal has no browser, so the runtime keeps
 * the same list of places itself, fed by every change of the view in `uiAtom`.
 *
 * Entries follow the router's rules: arriving at the place already shown adds nothing, arriving somewhere
 * new drops what lay ahead, and the index (`/`) that lands on a draft is replaced by that draft, as
 * `IndexDraftLanding` navigates with `replace`.
 */
import type { ActiveDraftViewState, WorkspaceViewKind } from "../ui/types.ts";

export type ViewLocation =
  | { readonly kind: "index" }
  | { readonly kind: "thread"; readonly threadId: string }
  /** The draft as the view last showed it, so going back reopens it as it was left. */
  | { readonly kind: "draft"; readonly draft: ActiveDraftViewState }
  | { readonly kind: "view"; readonly view: Exclude<WorkspaceViewKind, "threads"> }
  | { readonly kind: "settings" };

export interface ViewHistorySnapshot {
  readonly entries: readonly ViewLocation[];
  readonly cursor: number;
}

export const EMPTY_VIEW_HISTORY: ViewHistorySnapshot = { entries: [], cursor: -1 };

/** What the history shows the UI: whether the Go back / Go forward buttons and chords have somewhere to go. */
export interface ViewHistoryAvailability {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
}

export function viewHistoryAvailability(history: ViewHistorySnapshot): ViewHistoryAvailability {
  return { canGoBack: history.cursor > 0, canGoForward: history.cursor < history.entries.length - 1 };
}

export function viewLocationKey(location: ViewLocation): string {
  switch (location.kind) {
    case "index":
    case "settings":
      return location.kind;
    case "thread":
      return `thread:${location.threadId}`;
    case "draft":
      return `draft:${location.draft.draftId}`;
    case "view":
      return `view:${location.view}`;
  }
}

/** The UI's place, in the router's terms: Settings and utility views cover the thread or draft behind them. */
export function viewLocationOf(ui: {
  readonly modal: { readonly kind: string };
  readonly activeView?: WorkspaceViewKind;
  readonly activeDraft?: ActiveDraftViewState | null;
  readonly activeThreadId: string | null;
}): ViewLocation {
  if (ui.modal.kind === "settings") return { kind: "settings" };
  if (ui.activeView !== undefined && ui.activeView !== "threads") return { kind: "view", view: ui.activeView };
  if (ui.activeDraft != null) return { kind: "draft", draft: ui.activeDraft };
  if (ui.activeThreadId !== null) return { kind: "thread", threadId: ui.activeThreadId };
  return { kind: "index" };
}

/**
 * The user arrived at `location`. A push (the default) drops the entries ahead; a `replace` swaps the entry at
 * the cursor and keeps them, as `history.replaceState` does. Closing Settings is web's `useCloseAppModal`:
 * back to the page that opened it, with Settings and what lay ahead of it dropped.
 */
export function visitViewLocation(
  history: ViewHistorySnapshot,
  location: ViewLocation,
  options: { readonly replace?: boolean } = {},
): ViewHistorySnapshot {
  const current = history.entries[history.cursor];
  const swapCurrent = (): ViewHistorySnapshot => ({
    ...history,
    entries: history.entries.map((entry, index) => (index === history.cursor ? location : entry)),
  });
  if (current === undefined) return { entries: [location], cursor: 0 };
  if (options.replace === true) return swapCurrent();
  if (viewLocationKey(current) === viewLocationKey(location)) {
    // The same place: a draft's controls may have changed, so keep the latest view of it.
    return location.kind === "draft" ? swapCurrent() : history;
  }
  // The index that lands on a draft is replaced by it, as `IndexDraftLanding` navigates with `replace`.
  if (current.kind === "index" && location.kind === "draft") return swapCurrent();
  if (current.kind === "settings") {
    const opener = history.entries[history.cursor - 1];
    if (opener !== undefined && viewLocationKey(opener) === viewLocationKey(location)) {
      return { entries: history.entries.slice(0, history.cursor), cursor: history.cursor - 1 };
    }
    // No page to step back to: web replaces Settings' entry with the page it returns to.
    return swapCurrent();
  }
  const kept = history.entries.slice(0, history.cursor + 1);
  return { entries: [...kept, location], cursor: kept.length };
}

export function stepViewHistory(
  history: ViewHistorySnapshot,
  direction: "back" | "forward",
): { readonly history: ViewHistorySnapshot; readonly location: ViewLocation } | null {
  const cursor = history.cursor + (direction === "back" ? -1 : 1);
  const location = history.entries[cursor];
  return location === undefined ? null : { history: { ...history, cursor }, location };
}
