import { describe, expect, test } from "bun:test";
import { ComposerPromptHistory, recallableComposerPrompt } from "../../src/composer/promptHistory.ts";
import { ComposerStashStore } from "../../src/composer/stashStore.ts";


describe("recallableComposerPrompt", () => {
  test("strips send-time annotations, legacy context blocks, review comments, and ultrathink", () => {
    expect(
      recallableComposerPrompt(
        `Prompt\n<preview_annotation>\nComment: Render <preview_annotation>\n</preview_annotation>`,
      ),
    ).toBe("Prompt");

    const sent =
      "Ultrathink:\nInvestigate this\n\n<terminal_context>\n- Terminal 1 lines 12-13:\n  12 | git status\n</terminal_context>\n\n<element_context>\n- <button>:\n  url: https://example.com\n</element_context>";
    expect(recallableComposerPrompt(sent)).toBe("Investigate this");

    const review = '<review_comment filePath="src/app.ts">Keep this configurable.</review_comment>';
    expect(recallableComposerPrompt("Please update this.\n\n" + review)).toBe("Please update this.");
    expect(recallableComposerPrompt("Before\n\n" + review + "\n\nAfter")).toBe(
      "Before\n\n" + review + "\n\nAfter",
    );
  });

  test("preserves malformed nested annotations and strips dangling canonical context references", () => {
    const malformed =
      "Prompt\n<preview_annotation>\nouter literal\n<preview_annotation>\ninner\n</preview_annotation>";
    expect(recallableComposerPrompt(malformed)).toBe(malformed);
    expect(
      recallableComposerPrompt(
        "Look at [Terminal](t3-context://v1/terminal/term-1) please\n    indented  code\n![image](t3-context://v1/image/img-1)",
      ),
    ).toBe("Look at please\n    indented  code");
    expect(recallableComposerPrompt("![image](t3-context://v1/image/img-1)")).toBe("");
  });
});

describe("ComposerPromptHistory", () => {
  test("records per-thread history and suppresses consecutive duplicates", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "first");
    history.record("t1", "second");
    history.record("t1", "second");
    history.record("t2", "second");

    expect(history.entries("t1").map((entry) => entry.prompt)).toEqual(["first", "second"]);
    expect(history.entries("t2").map((entry) => entry.prompt)).toEqual(["second"]);
    expect(history.globalEntries().map((entry) => [entry.threadId, entry.prompt])).toEqual([
      ["t1", "first"],
      ["t1", "second"],
      ["t2", "second"],
    ]);
  });

  test("walks backward and forward while preserving the unfinished draft", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "one");
    history.record("t1", "two");
    history.record("t1", "three");

    expect(history.navigateUp("t1", "unfinished draft")).toBe("three");
    expect(history.pendingDraft("t1")).toBe("unfinished draft");
    expect(history.navigateUp("t1", "three")).toBe("two");
    expect(history.navigateDown("t1")).toBe("three");
    expect(history.navigateDown("t1")).toBe("unfinished draft");
    expect(history.position("t1")).toBeNull();
    expect(history.pendingDraft("t1")).toBeNull();
    expect(history.navigateDown("t1")).toBeNull();
  });

  test("restores an empty draft exactly and stops at the oldest entry", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "only");

    expect(history.navigateUp("t1", "")).toBe("only");
    expect(history.navigateUp("t1", "only")).toBeNull();
    expect(history.navigateDown("t1")).toBe("");
    expect(history.navigateDown("t1")).toBeNull();
  });


  test("recording a submitted prompt resets recall navigation for that thread", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "one");
    expect(history.navigateUp("t1", "")).toBe("one");
    history.record("t1", "two");
    expect(history.position("t1")).toBeNull();
    expect(history.navigateUp("t1", "")).toBe("two");
  });

  test("keeps navigation isolated by thread", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "thread one");
    history.record("t2", "thread two");

    expect(history.navigateUp("t1", "draft one")).toBe("thread one");
    expect(history.navigateUp("t2", "draft two")).toBe("thread two");
    expect(history.navigateDown("t1")).toBe("draft one");
    expect(history.navigateDown("t2")).toBe("draft two");
  });

  test("supports global recall across threads without mixing per-thread recall", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "from one");
    history.record("t2", "from two");

    expect(history.navigateUp("new", "new thread draft")).toBeNull();
    expect(history.navigateUp("new", "new thread draft", { scope: "global" })).toBe("from two");
    expect(history.navigateUp("new", "from two", { scope: "global" })).toBe("from one");
    expect(history.navigateDown("new", { scope: "global" })).toBe("from two");
    expect(history.navigateDown("new", { scope: "global" })).toBe("new thread draft");
  });

  test("bounds each thread's history", () => {
    const history = new ComposerPromptHistory({ maxEntries: 3 });
    for (let index = 0; index < 5; index += 1) history.record("t1", `prompt ${index}`);
    history.record("t2", "other");

    expect(history.entries("t1").map((entry) => entry.prompt)).toEqual([
      "prompt 2",
      "prompt 3",
      "prompt 4",
    ]);
    expect(history.entries("t2")).toHaveLength(1);
  });


  test("an edited recall is left intact, then becomes the fresh draft on the next recall", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "one");
    history.record("t1", "two");

    expect(history.navigateUp("t1", "")).toBe("two");
    expect(history.navigateUp("t1", "two edited")).toBeNull();
    expect(history.position("t1")).toBeNull();
    expect(history.navigateUp("t1", "two edited")).toBe("two");
    expect(history.pendingDraft("t1")).toBe("two edited");
    expect(history.navigateDown("t1")).toBe("two edited");
    expect(history.position("t1")).toBeNull();
  });

  test("navigateDown can detect an edited recall when the host supplies the current draft", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "one");
    expect(history.navigateUp("t1", "")).toBe("one");
    expect(history.navigateDown("t1", { currentDraft: "one edited" })).toBeNull();
    expect(history.position("t1")).toBeNull();
  });

  test("serializes and deserializes entries, navigation position, and pending drafts as JSON", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "one");
    history.record("t1", "two");
    history.record("t1", "three");
    expect(history.navigateUp("t1", "draft in progress")).toBe("three");
    expect(history.navigateUp("t1", "three")).toBe("two");

    const restored = ComposerPromptHistory.deserialize(
      JSON.parse(JSON.stringify(history.serialize())),
    );
    expect(restored.entries("t1").map((entry) => entry.prompt)).toEqual(["one", "two", "three"]);
    expect(restored.pendingDraft("t1")).toBe("draft in progress");
    expect(restored.navigateDown("t1")).toBe("three");
    expect(restored.navigateDown("t1")).toBe("draft in progress");
  });

  test("resetNavigation abandons the saved position and draft", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "one");
    expect(history.navigateUp("t1", "draft")).toBe("one");
    expect(history.resetNavigation("t1")).toBe(true);
    expect(history.position("t1")).toBeNull();
    expect(history.pendingDraft("t1")).toBeNull();
    expect(history.navigateDown("t1")).toBeNull();
  });
});

describe("ComposerStashStore", () => {
  const fixedNow = () => "2026-12-05T00:00:00.000Z";

  test("stashes entries newest-first with per-thread isolation", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    store.stash("t1", "first");
    store.stash("t1", "second", "second label");
    store.stash("t2", "other thread");

    expect(store.list("t1").map((entry) => entry.text)).toEqual(["second", "first"]);
    expect(store.list("t1")[0]?.label).toBe("second label");
    expect(store.list("t2").map((entry) => entry.text)).toEqual(["other thread"]);
    expect(store.count("t1")).toBe(2);
  });

  test("pop restores the newest entry and removes it", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    store.stash("t1", "older");
    store.stash("t1", "newer");

    expect(store.pop("t1")?.text).toBe("newer");
    expect(store.list("t1").map((entry) => entry.text)).toEqual(["older"]);
    expect(store.pop("missing")).toBeNull();
  });

  test("restore takes an arbitrary entry while remove deletes without restoring", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    const first = store.stash("t1", "first");
    const second = store.stash("t1", "second");
    const third = store.stash("t1", "third");

    expect(store.restore("t1", first!.id)?.text).toBe("first");
    expect(store.list("t1").map((entry) => entry.id)).toEqual([third!.id, second!.id]);
    expect(store.remove("t1", second!.id)).toBe(true);
    expect(store.remove("t1", second!.id)).toBe(false);
    expect(store.list("t1").map((entry) => entry.id)).toEqual([third!.id]);
  });

  test("clear removes only the requested thread and reports the removed count", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    store.stash("t1", "one");
    store.stash("t1", "two");
    store.stash("t2", "other");

    expect(store.clear("t1")).toBe(2);
    expect(store.count("t1")).toBe(0);
    expect(store.count("t2")).toBe(1);
  });

  test("a full stash refuses new entries instead of discarding older ones", () => {
    const store = new ComposerStashStore({ maxEntries: 2, now: fixedNow });
    expect(store.stash("t1", "one")).not.toBeNull();
    expect(store.stash("t1", "two")).not.toBeNull();
    expect(store.stash("t1", "overflow")).toBeNull();
    expect(store.list("t1").map((entry) => entry.text)).toEqual(["two", "one"]);
  });

  test("serializes and deserializes entries as JSON", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    store.stash("t1", "first", "label");
    store.stash("t2", "second");

    const restored = ComposerStashStore.deserialize(
      JSON.parse(JSON.stringify(store.serialize())),
      { now: fixedNow },
    );
    expect(restored.list("t1")).toMatchObject([{ text: "first", label: "label", createdAt: fixedNow() }]);
    expect(restored.list("t2").map((entry) => entry.text)).toEqual(["second"]);
    expect(restored.restore("t1", restored.list("t1")[0]?.id ?? "")?.text).toBe("first");
  });

  test("ignores empty prompts", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    expect(store.stash("t1", "")).toBeNull();
    expect(store.count("t1")).toBe(0);
  });
});
