/**
 * Web's recent-thread switcher rules (apps/web/src/components/recentThreads: recentThreadSwitcher.logic.ts,
 * recentThreadVisits.logic.ts and recentThreadVisitsStore.ts), compared with them in
 * test/differential/recentThreads.test.ts. The dialog is ui/recentThreadSwitcher.ts.
 */
import type { KeybindingCommand } from "../t3-bridge/index.ts";

export const RECENT_THREAD_LIMIT = 10;

// Drafts share the list with threads. Thread ids never start with a colon.
const DRAFT_KEY_PREFIX = ":draft:";
export const recentDraftKey = (draftId: string) => `${DRAFT_KEY_PREFIX}${draftId}`;
export const recentDraftIdOf = (key: string) => (key.startsWith(DRAFT_KEY_PREFIX) ? key.slice(DRAFT_KEY_PREFIX.length) : null);

/** A visit moves its thread to the front: most recent first, in memory only. */
export function recordThreadVisit(visits: readonly string[], key: string): readonly string[] {
  return visits[0] === key ? visits : [key, ...visits.filter((visited) => visited !== key)];
}

/** Visits come first and are never cut; fill candidates top the list up to the limit. */
export function recentThreadList(
  visits: readonly string[],
  visibleKeys: ReadonlySet<string>,
  fill: readonly { readonly key: string; readonly recentUse: number }[],
): { readonly keys: readonly string[]; readonly ownCount: number } {
  const keys = visits.filter((key) => visibleKeys.has(key));
  const ownCount = keys.length;
  if (ownCount >= RECENT_THREAD_LIMIT) return { keys, ownCount };
  const seen = new Set(keys);
  for (const candidate of fill.toSorted((left, right) => right.recentUse - left.recentUse)) {
    if (keys.length >= RECENT_THREAD_LIMIT) break;
    if (seen.has(candidate.key) || !visibleKeys.has(candidate.key)) continue;
    seen.add(candidate.key);
    keys.push(candidate.key);
  }
  return { keys, ownCount };
}

export interface SwitcherOpen {
  readonly order: readonly string[];
  readonly highlight: number;
  /** The first row is not the thread on screen, so choosing it switches. */
  readonly covered: boolean;
}

export type SwitcherEvent =
  | { readonly type: "tab"; readonly backwards: boolean }
  | { readonly type: "commit" }
  | { readonly type: "choose"; readonly index: number }
  | { readonly type: "cancel" };

export interface SwitcherResult {
  readonly state: SwitcherOpen | null;
  readonly switchTo: string | null;
}

const closed: SwitcherResult = { state: null, switchTo: null };

export function openSwitcher(
  order: readonly string[],
  options: { readonly backwards: boolean; readonly covered: boolean; readonly ownCount: number },
): SwitcherResult {
  if (order.length === 0 || (order.length === 1 && !options.covered)) return closed;
  const highlight = options.covered
    ? 0
    : options.backwards
      ? options.ownCount >= 2
        ? options.ownCount - 1
        : order.length - 1
      : 1;
  return { state: { order, highlight, covered: options.covered }, switchTo: null };
}

function choose(state: SwitcherOpen, index: number): SwitcherResult {
  const key = state.order[index];
  if (key === undefined || (index === 0 && !state.covered)) return closed;
  return { state: null, switchTo: key };
}

export function updateSwitcher(state: SwitcherOpen, event: SwitcherEvent): SwitcherResult {
  const count = state.order.length;
  switch (event.type) {
    case "tab":
      return { state: { ...state, highlight: (state.highlight + (event.backwards ? -1 : 1) + count) % count }, switchTo: null };
    case "commit":
      return choose(state, state.highlight);
    case "choose":
      return choose(state, event.index);
    case "cancel":
      return closed;
  }
}

/** A key-down while the list is open. The list lasts while Ctrl is held, as it was opened. */
export function switcherKeyEvent(
  press: { readonly key: string; readonly ctrlKey: boolean; readonly shiftKey: boolean },
  command: KeybindingCommand | null,
): SwitcherEvent | null {
  if (press.key === "Escape") return { type: "cancel" };
  // Ctrl's release was missed, such as when it was released over another window.
  if (!press.ctrlKey) return { type: "commit" };
  if (command === "thread.recent.next") return { type: "tab", backwards: false };
  if (command === "thread.recent.previous") return { type: "tab", backwards: true };
  if (press.key === "Tab") return { type: "tab", backwards: press.shiftKey };
  if (press.key === "Enter") return { type: "commit" };
  return null;
}
