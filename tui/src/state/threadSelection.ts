/**
 * The sidebar's multi-selection: web's `threadSelectionStore.ts` without zustand. The selection is client-only
 * state; keys are scoped thread keys (`environmentId:threadId`).
 */

export interface ThreadSelectionState {
  readonly selectedThreadKeys: ReadonlySet<string>;
  readonly anchorThreadKey: string | null;
}

export interface ThreadSelection {
  state(): ThreadSelectionState;
  /** The open thread looks selected, so a new selection starts from it. */
  toggleThread(threadKey: string, openThreadKey?: string | null): void;
  /** Requires ordered scoped thread keys from the same project. */
  rangeSelectTo(threadKey: string, orderedThreadKeys: readonly string[], openThreadKey?: string | null): void;
  clearSelection(): void;
  removeFromSelection(threadKeys: readonly string[]): void;
  hasSelection(): boolean;
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>();

export function getThreadKeysToDeselectAfterDelete(
  selectedThreadKeys: readonly string[],
  deletedThreadKeys: ReadonlySet<string>,
  hasThread: (threadKey: string) => boolean,
): string[] {
  return selectedThreadKeys.filter((key) => deletedThreadKeys.has(key) || !hasThread(key));
}

export function createThreadSelection(): ThreadSelection {
  let current: ThreadSelectionState = { selectedThreadKeys: EMPTY_SET, anchorThreadKey: null };
  return {
    state: () => current,

    toggleThread(threadKey, openThreadKey = null) {
      const next = new Set(current.selectedThreadKeys);
      if (next.size === 0 && openThreadKey !== null && openThreadKey !== threadKey) {
        next.add(openThreadKey);
        next.add(threadKey);
      } else if (next.has(threadKey)) {
        next.delete(threadKey);
      } else {
        next.add(threadKey);
      }
      const keptAnchor = current.anchorThreadKey === threadKey ? null : current.anchorThreadKey;
      current = {
        selectedThreadKeys: next,
        anchorThreadKey: next.has(threadKey) ? threadKey : keptAnchor,
      };
    },

    rangeSelectTo(threadKey, orderedThreadKeys, openThreadKey = null) {
      const anchor = current.selectedThreadKeys.size === 0 ? openThreadKey : current.anchorThreadKey;
      if (anchor === null) {
        const next = new Set(current.selectedThreadKeys);
        next.add(threadKey);
        current = { selectedThreadKeys: next, anchorThreadKey: threadKey };
        return;
      }
      const anchorIndex = orderedThreadKeys.indexOf(anchor);
      const targetIndex = orderedThreadKeys.indexOf(threadKey);
      if (anchorIndex === -1 || targetIndex === -1) {
        const next = new Set(current.selectedThreadKeys);
        next.add(threadKey);
        current = { selectedThreadKeys: next, anchorThreadKey: threadKey };
        return;
      }
      const start = Math.min(anchorIndex, targetIndex);
      const end = Math.max(anchorIndex, targetIndex);
      const next = new Set(current.selectedThreadKeys);
      for (let index = start; index <= end; index += 1) {
        const key = orderedThreadKeys[index];
        if (key !== undefined) next.add(key);
      }
      current = { selectedThreadKeys: next, anchorThreadKey: anchor };
    },

    clearSelection() {
      if (current.selectedThreadKeys.size === 0 && current.anchorThreadKey === null) return;
      current = { selectedThreadKeys: EMPTY_SET, anchorThreadKey: null };
    },

    removeFromSelection(threadKeys) {
      const toRemove = new Set(threadKeys);
      let changed = false;
      const next = new Set<string>();
      for (const key of current.selectedThreadKeys) {
        if (toRemove.has(key)) changed = true;
        else next.add(key);
      }
      if (!changed) return;
      const anchorThreadKey =
        current.anchorThreadKey !== null && toRemove.has(current.anchorThreadKey) ? null : current.anchorThreadKey;
      current = { selectedThreadKeys: next, anchorThreadKey };
    },

    hasSelection: () => current.selectedThreadKeys.size > 0,
  };
}
