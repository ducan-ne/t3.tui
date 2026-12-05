import { describe, expect, test } from "bun:test";
import {
  COMPOSER_UNDO_GROUP_DELAY,
  ComposerUndoHistory,
  changeKindForComposerEdit,
  classifyComposerTextChange,
  composerSnapshot,
  shouldCloseComposerUndoGroup,
} from "../../src/composer/index.ts";

function clock() {
  let time = 0;
  return {
    now: () => time,
    advance(ms: number) { time += ms; },
  };
}

function edit(history: ComposerUndoHistory, before: string, after: string, time?: number, cause?: "typing" | "paste" | "delete" | "newline" | "rewrite") {
  history.recordEdit(
    composerSnapshot(before, before.length),
    composerSnapshot(after, after.length),
    { ...(time === undefined ? {} : { time }), ...(cause === undefined ? {} : { cause }) },
  );
}

describe("composer change classification", () => {
  test("classifies pure insertion, pure deletion, and replacement", () => {
    expect(classifyComposerTextChange("abc", "abcx")).toBe("insert");
    expect(classifyComposerTextChange("abc", "ab")).toBe("delete");
    expect(classifyComposerTextChange("abc", "axc")).toBe("other");
    expect(classifyComposerTextChange("abc", "abc")).toBeNull();
  });

  test("explicit edit causes force independent boundaries", () => {
    expect(changeKindForComposerEdit("a", "ab", { cause: "paste" })).toBe("other");
    expect(changeKindForComposerEdit("ab", "a", { cause: "delete" })).toBe("delete");
  });
});

describe("undo grouping rules", () => {
  test("typing coalesces inside the delay", () => {
    expect(shouldCloseComposerUndoGroup("insert", "insert", COMPOSER_UNDO_GROUP_DELAY - 1)).toBe(false);
    expect(shouldCloseComposerUndoGroup("delete", "delete", COMPOSER_UNDO_GROUP_DELAY - 1)).toBe(false);
  });

  test("switching insert/delete starts a new group", () => {
    expect(shouldCloseComposerUndoGroup("delete", "insert", 0)).toBe(true);
    expect(shouldCloseComposerUndoGroup("insert", "delete", 0)).toBe(true);
  });

  test("time gaps and non-typing edits close groups", () => {
    expect(shouldCloseComposerUndoGroup("insert", "insert", COMPOSER_UNDO_GROUP_DELAY)).toBe(true);
    expect(shouldCloseComposerUndoGroup("other", "other", 0)).toBe(true);
    expect(shouldCloseComposerUndoGroup("other", "insert", 0)).toBe(true);
  });
});

describe("ComposerUndoHistory", () => {
  test("restores text, cursor, and selection on undo/redo", () => {
    const timer = clock();
    const history = new ComposerUndoHistory({ now: timer.now });
    history.recordEdit(
      composerSnapshot("hello world", 11, 6),
      composerSnapshot("hello", 5, null),
      { cause: "delete", time: timer.now() },
    );
    const undone = history.undo(composerSnapshot("hello", 5, null));
    expect(undone).toEqual(composerSnapshot("hello world", 11, 6));
    expect(history.canRedo).toBe(true);
    const redone = history.redo(undone!);
    expect(redone).toEqual(composerSnapshot("hello", 5, null));
  });

  test("consecutive typing bursts collapse into one undo unit", () => {
    const timer = clock();
    const history = new ComposerUndoHistory({ now: timer.now });
    edit(history, "", "h", timer.now(), "typing");
    timer.advance(20);
    edit(history, "h", "he", timer.now(), "typing");
    timer.advance(20);
    edit(history, "he", "hello", timer.now(), "typing");
    expect(history.size).toBe(1);
    expect(history.undo(composerSnapshot("hello", 5))).toEqual(composerSnapshot("", 0));
    expect(history.canUndo).toBe(false);
  });

  test("time gaps split typing bursts", () => {
    const timer = clock();
    const history = new ComposerUndoHistory({ now: timer.now });
    edit(history, "", "one", timer.now(), "typing");
    timer.advance(COMPOSER_UNDO_GROUP_DELAY + 1);
    edit(history, "one", "onetwo", timer.now(), "typing");
    expect(history.size).toBe(2);
  });

  test("paste, cut-like replacements, newlines, and rewrites get their own units", () => {
    const timer = clock();
    const history = new ComposerUndoHistory({ now: timer.now });
    edit(history, "", "one", timer.now(), "paste");
    timer.advance(1);
    edit(history, "one", "one two", timer.now(), "paste");
    timer.advance(1);
    edit(history, "one two", "one\ntwo", timer.now(), "newline");
    timer.advance(1);
    edit(history, "one\ntwo", "replacement", timer.now(), "rewrite");
    expect(history.size).toBe(4);
  });

  test("new edits clear redo and large histories are bounded", () => {
    const timer = clock();
    const history = new ComposerUndoHistory({ now: timer.now, limit: 2 });
    edit(history, "", "a", timer.now(), "paste");
    timer.advance(1);
    edit(history, "a", "b", timer.now(), "paste");
    timer.advance(1);
    edit(history, "b", "c", timer.now(), "paste");
    expect(history.size).toBe(2);
    expect(history.undo(composerSnapshot("c", 1))).toEqual(composerSnapshot("b", 1));
    expect(history.redo(composerSnapshot("b", 1))).toEqual(composerSnapshot("c", 1));
    history.recordEdit(composerSnapshot("b", 1), composerSnapshot("x", 1), { cause: "paste", time: timer.now() });
    expect(history.canRedo).toBe(false);
  });

  test("serializes and restores both stacks", () => {
    const timer = clock();
    const history = new ComposerUndoHistory({ now: timer.now });
    edit(history, "", "x", timer.now(), "paste");
    const copy = ComposerUndoHistory.deserialize(history.serialize());
    expect(copy.serialize()).toEqual(history.serialize());
  });
});
