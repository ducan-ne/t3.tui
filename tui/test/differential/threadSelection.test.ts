/**
 * `state/threadSelection.ts` against web's `threadSelectionStore.ts` (the zustand store behind Cmd/Ctrl+click and
 * Shift+click in `components/Sidebar.tsx` `handleThreadClick`): the same operations leave the same selection and anchor.
 */
import { plugin } from "bun";
import { describe, expect, test } from "bun:test";
import path from "node:path";

import { createThreadSelection, getThreadKeysToDeselectAfterDelete } from "../../src/state/threadSelection.ts";
import { importWebLogic } from "./webLogic.ts";

// zustand is not installed for the web app, which is not a workspace member; a minimal `create` stands in.
plugin({
  name: "zustand-stub",
  setup(build) {
    build.onResolve({ filter: /^zustand$/ }, () => ({ path: path.join(import.meta.dir, "stubs/zustand.ts") }));
  },
});

type WebStore = {
  getState(): {
    selectedThreadKeys: ReadonlySet<string>;
    anchorThreadKey: string | null;
    toggleThread(key: string, open?: string | null): void;
    rangeSelectTo(key: string, ordered: readonly string[], open?: string | null): void;
    clearSelection(): void;
    removeFromSelection(keys: readonly string[]): void;
    hasSelection(): boolean;
  };
  setState(state: object): void;
};
const web = await importWebLogic<{
  useThreadSelectionStore: WebStore;
  getThreadKeysToDeselectAfterDelete: typeof getThreadKeysToDeselectAfterDelete;
}>("threadSelectionStore.ts");

const ORDER = ["a", "b", "c", "d", "e", "f"];

/** A small deterministic sequence generator, so a failure reproduces. */
function* operations(seed: number, count: number) {
  let value = seed;
  const next = (limit: number) => {
    value = (value * 1103515245 + 12345) % 2147483648;
    return value % limit;
  };
  for (let index = 0; index < count; index += 1) {
    const kind = next(5);
    const key = ["a", "b", "c", "d", "e", "f", "zz"][next(7)]!;
    const open = [null, "a", "c", "f"][next(4)]!;
    yield { kind, key, open };
  }
}

describe("thread selection against web's threadSelectionStore", () => {
  test("random toggles, ranges, removals and clears agree with web", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      web.useThreadSelectionStore.setState({ selectedThreadKeys: new Set(), anchorThreadKey: null });
      const ours = createThreadSelection();
      for (const { kind, key, open } of operations(seed, 25)) {
        const store = web.useThreadSelectionStore.getState();
        if (kind === 0) {
          store.toggleThread(key, open);
          ours.toggleThread(key, open);
        } else if (kind === 1 || kind === 2) {
          store.rangeSelectTo(key, ORDER, open);
          ours.rangeSelectTo(key, ORDER, open);
        } else if (kind === 3) {
          store.removeFromSelection([key, "b"]);
          ours.removeFromSelection([key, "b"]);
        } else {
          store.clearSelection();
          ours.clearSelection();
        }
        const after = web.useThreadSelectionStore.getState();
        expect([...ours.state().selectedThreadKeys].sort()).toEqual([...after.selectedThreadKeys].sort());
        expect(ours.state().anchorThreadKey).toBe(after.anchorThreadKey);
        expect(ours.hasSelection()).toBe(after.hasSelection());
      }
    }
  });

  test("the open thread joins a new selection (web toggleThread with openThreadKey)", () => {
    const ours = createThreadSelection();
    ours.toggleThread("c", "a");
    expect([...ours.state().selectedThreadKeys].sort()).toEqual(["a", "c"]);
    expect(ours.state().anchorThreadKey).toBe("c");
  });

  test("keys to deselect after a delete match web", () => {
    const selected = ["a", "b", "c"];
    const deleted = new Set(["b"]);
    const has = (key: string) => key !== "c";
    expect(getThreadKeysToDeselectAfterDelete(selected, deleted, has)).toEqual(
      web.getThreadKeysToDeselectAfterDelete(selected, deleted, has),
    );
  });
});
