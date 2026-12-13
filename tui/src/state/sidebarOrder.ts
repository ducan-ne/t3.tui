/**
 * The sidebar's visible row order across projects, which web's `orderedRowKeys` (Sidebar.tsx) feeds to
 * the jump chords (`thread.jump.N`), thread traversal (`thread.previous` / `thread.next`) and the jump
 * labels on the rows: unsent drafts first, then every listed thread in the order the sidebar draws them.
 *
 * The sidebar publishes the order it drew, per `actions` object, so a chord reads what the user sees
 * and two apps in one process never share an order.
 */
import type { ActiveDraftViewState, TuiAppActions } from "../ui/types.ts";

export type SidebarRowRef =
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly threadId: string;
      readonly projectId: string;
      readonly environmentId: string;
    }
  | { readonly kind: "draft"; readonly key: string; readonly draftId: string; readonly view: ActiveDraftViewState };

export const sidebarThreadRowKey = (threadId: string) => `thread:${threadId}`;
export const sidebarDraftRowKey = (draftId: string) => `draft:${draftId}`;

const published = new WeakMap<TuiAppActions, readonly SidebarRowRef[]>();

export function publishSidebarRowOrder(actions: TuiAppActions, rows: readonly SidebarRowRef[]): void {
  published.set(actions, rows);
}

/** The order the sidebar last drew for these actions; undefined before it has drawn. */
export function publishedSidebarRowOrder(actions: TuiAppActions): readonly SidebarRowRef[] | undefined {
  return published.get(actions);
}

/** Web's `resolveAdjacentThreadId`: the row before or after the current one, none past either end. */
export function resolveAdjacentRowKey(input: {
  readonly keys: readonly string[];
  readonly currentKey: string | null;
  readonly direction: "previous" | "next";
}): string | null {
  const { keys, currentKey, direction } = input;
  if (keys.length === 0) return null;
  if (currentKey === null) return direction === "previous" ? (keys.at(-1) ?? null) : (keys[0] ?? null);
  const currentIndex = keys.indexOf(currentKey);
  if (currentIndex === -1) return null;
  if (direction === "previous") return currentIndex > 0 ? (keys[currentIndex - 1] ?? null) : null;
  return currentIndex < keys.length - 1 ? (keys[currentIndex + 1] ?? null) : null;
}
