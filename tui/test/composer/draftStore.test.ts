import { describe, expect, test } from "bun:test";
import { ComposerContextId } from "../../src/t3-bridge/index.ts";
import { ComposerDraftStore, composerSnapshot } from "../../src/composer/index.ts";

describe("ComposerDraftStore", () => {
  test("keeps independent text, cursor and selection per thread", () => {
    const store = new ComposerDraftStore();
    store.setText("a", "first", 2, 1);
    store.setText("b", "second", 5);
    expect(store.get("a")).toMatchObject({ text: "first", cursor: 2, selectionAnchor: 1 });
    expect(store.get("b")).toMatchObject({ text: "second", cursor: 5, selectionAnchor: null });
  });

  test("records edits and restores undo/redo state per thread", () => {
    const store = new ComposerDraftStore();
    store.recordEdit("a", composerSnapshot("", 0), composerSnapshot("typed", 5), { cause: "paste" });
    expect(store.undo("a")).toMatchObject({ text: "", cursor: 0 });
    expect(store.redo("a")).toMatchObject({ text: "typed", cursor: 5 });
    expect(store.get("other").text).toBe("");
  });

  test("tracks pending context references by context id", () => {
    const store = new ComposerDraftStore();
    const contextId = ComposerContextId.make("terminal_ctx-1");
    store.addPendingContextReference("a", { version: 1 as const, contextId, kind: "terminal", label: "one", payload: null });
    store.addPendingContextReference("a", { version: 1 as const, contextId, kind: "terminal", label: "updated", payload: null });
    expect(store.get("a").pendingContextReferences).toHaveLength(1);
    expect(store.get("a").pendingContextReferences[0]?.label).toBe("updated");
    store.removePendingContextReference("a", contextId);
    expect(store.get("a").pendingContextReferences).toEqual([]);
  });

  test("serializes and deserializes JSON-safe drafts including undo history", () => {
    const store = new ComposerDraftStore();
    store.recordEdit("a", composerSnapshot("", 0), composerSnapshot("x", 1), { cause: "paste" });
    const restored = ComposerDraftStore.deserialize(JSON.parse(JSON.stringify(store.serialize())));
    expect(restored.get("a")).toMatchObject({ text: "x", cursor: 1 });
    expect(restored.undo("a")).toMatchObject({ text: "" });
  });
});
