import { describe, expect, test } from "bun:test";
import {
  ComposerContextId,
  EnvironmentId,
  ThreadId,
  type ChatAttachment,
  type ComposerContextRecord,
} from "../../../src/t3-bridge/index.ts";
import { T3Shared } from "../../../src/t3-bridge/index.ts";
import {
  ComposerDraftStore,
  composerSnapshot,
} from "../../../src/composer/index.ts";
import { ComposerStashStore } from "../../../src/composer/stashStore.ts";
import {
  ComposerPromptHistory,
  recallableComposerPrompt,
} from "../../../src/composer/promptHistory.ts";
import { buildComposerSubmissionPayload } from "../../../src/state/composerProjection.ts";

/**
 * @ported-from t3/apps/web/src/composerDraftStore.test.ts
 * @ported-from t3/apps/web/src/promptStashStore.test.ts
 * @ported-from t3/apps/web/src/components/chat/composerPromptHistory.test.ts
 * @ported-from t3/apps/web/src/lib/composerContextRecords.test.ts
 * @ported-from t3/apps/web/src/components/composerAttachmentInsertion.test.ts
 */

const mentionRecord: ComposerContextRecord = {
  version: 1,
  kind: "mention",
  contextId: ComposerContextId.make("mention_src-app-ts"),
  label: "src/app.ts",
  path: "src/app.ts",
};

const terminalRecord: ComposerContextRecord = {
  version: 1,
  kind: "terminal",
  contextId: ComposerContextId.make("terminal_ctx-1"),
  label: "Terminal 1 lines 3-4",
  terminalLabel: "Terminal 1",
  lineStart: 3,
  lineEnd: 4,
  text: "pnpm test\npassing",
} as ComposerContextRecord;

const fileAttachment: ChatAttachment = {
  type: "file",
  id: "attachment-file-1",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 12,
};

function fixedNow(): string {
  return "2026-12-05T00:00:00.000Z";
}

describe("web composer draft persistence", () => {
  test("keeps text, cursor, selection, undo history, and context records independent per thread", () => {
    const store = new ComposerDraftStore();
    store.setText("thread-a", "first draft", 5, 2);
    store.setText("thread-b", "other draft", 99);
    store.recordEdit("thread-a", composerSnapshot("first draft", 5, 2), composerSnapshot("first draft edited", 17), { cause: "typing" });
    store.addPendingContextReference("thread-a", mentionRecord);
    store.addPendingContextReference("thread-b", terminalRecord);

    expect(store.get("thread-a")).toMatchObject({ text: "first draft edited", cursor: 17, selectionAnchor: null });
    expect(store.get("thread-a").pendingContextReferences).toEqual([mentionRecord]);
    expect(store.get("thread-b")).toMatchObject({ text: "other draft", cursor: "other draft".length, selectionAnchor: null });
    expect(store.get("thread-b").pendingContextReferences).toEqual([terminalRecord]);
    expect(store.undo("thread-a")).toMatchObject({ text: "first draft", cursor: 5, selectionAnchor: 2 });
    expect(store.get("thread-b").text).toBe("other draft");
  });

  test("replaces a pending context record by context id and removes it without touching other kinds", () => {
    const store = new ComposerDraftStore();
    const updated = { ...mentionRecord, label: "src/app.ts updated" };
    store.addPendingContextReference("t", mentionRecord);
    store.addPendingContextReference("t", terminalRecord);
    store.addPendingContextReference("t", updated);
    expect(store.get("t").pendingContextReferences).toEqual([updated, terminalRecord]);
    store.removePendingContextReference("t", mentionRecord.contextId);
    expect(store.get("t").pendingContextReferences).toEqual([terminalRecord]);
    store.clearPendingContextReferences("t");
    expect(store.get("t").pendingContextReferences).toEqual([]);
  });

  test("serializes and hydrates JSON-safe drafts including cursor clamps, undo stacks, and context payloads", () => {
    const store = new ComposerDraftStore();
    store.recordEdit("t", composerSnapshot("", 0), composerSnapshot("persisted", 9), { cause: "paste" });
    store.addPendingContextReference("t", mentionRecord);
    const wire = JSON.parse(JSON.stringify(store.serialize())) as Record<string, Parameters<typeof ComposerDraftStore.deserialize>[0][string]>;
    wire["t"] = { ...wire["t"]!, cursor: 999, selectionAnchor: 999 };

    const restored = ComposerDraftStore.deserialize(wire);
    expect(restored.get("t")).toMatchObject({ text: "persisted", cursor: 9, selectionAnchor: 9 });
    expect(restored.get("t").pendingContextReferences).toEqual([mentionRecord]);
    expect(restored.undo("t")).toMatchObject({ text: "", cursor: 0 });
    expect(restored.redo("t")).toMatchObject({ text: "persisted", cursor: 9 });
  });

  test("clear and delete distinguish reset drafts from removed per-thread ownership", () => {
    const store = new ComposerDraftStore();
    store.setText("a", "invested");
    store.setText("b", "other");
    store.clear("a");
    expect(store.has("a")).toBe(true);
    expect(store.get("a")).toMatchObject({ text: "", cursor: 0, pendingContextReferences: [] });
    expect(store.delete("a")).toBe(true);
    expect(store.delete("a")).toBe(false);
    expect(store.peek("a")).toBeNull();
    expect(store.get("b").text).toBe("other");
  });
});

describe("web composer context records and attachment payload projection", () => {
  test("projects mention context into provider markers and one structured envelope entry", () => {
    const reference = T3Shared.ComposerContextReferences.formatComposerContextReference(mentionRecord);
    const payload = buildComposerSubmissionPayload({
      text: `inspect ${reference} please`,
      pendingContextReferences: [mentionRecord],
      attachments: [fileAttachment],
    });
    expect(payload.text).toBe(`inspect ${reference} please`);
    expect(payload.attachments).toEqual([fileAttachment]);
    expect(payload.context).toEqual({ version: 1, records: [mentionRecord] });
    expect(payload.providerText).toContain(`[Mention: src/app.ts; ref=${mentionRecord.contextId}]`);
    expect(payload.providerText).toContain("<t3_context version=\"1\">");
    expect(payload.providerText).toContain('kind="mention"');
    expect(payload.providerText).toContain("path: src/app.ts");
  });

  test("keeps unbound example links literal inside inline code while binding real chips", () => {
    const boundReference = T3Shared.ComposerContextReferences.formatComposerContextReference(mentionRecord);
    const unboundReference = T3Shared.ComposerContextReferences.formatComposerContextReference({
      kind: "mention",
      contextId: ComposerContextId.make("mention_unbound"),
      label: "unbound.ts",
    });
    const payload = buildComposerSubmissionPayload({
      text: `example \`${unboundReference}\` real ${boundReference}`,
      pendingContextReferences: [mentionRecord],
    });
    expect(payload.providerText).toContain(unboundReference);
    expect(payload.providerText).toContain(`[Mention: src/app.ts; ref=${mentionRecord.contextId}]`);
    expect(payload.providerText.match(/kind="mention"/g)).toHaveLength(1);
  });

  test("colliding duplicate record ids are treated as unavailable rather than guessing a backing record", () => {
    const collision: ComposerContextRecord = { ...mentionRecord, path: "src/other.ts", label: "src/other.ts" };
    const reference = T3Shared.ComposerContextReferences.formatComposerContextReference(mentionRecord);
    const payload = buildComposerSubmissionPayload({
      text: reference,
      pendingContextReferences: [mentionRecord, collision],
    });
    expect(payload.providerText).toContain('unavailable="true"');
    expect(payload.providerText).not.toContain("path: src/other.ts");
  });

  test("thread context records encode environment and thread identity in the provider envelope", () => {
    const threadRecord: ComposerContextRecord = {
      version: 1,
      kind: "thread",
      contextId: ComposerContextId.make("thread_thread-1"),
      label: "Investigate sidebar",
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      title: "Investigate sidebar",
    } as ComposerContextRecord;
    const reference = T3Shared.ComposerContextReferences.formatComposerContextReference(threadRecord);
    const payload = buildComposerSubmissionPayload({ text: reference, pendingContextReferences: [threadRecord] });
    expect(payload.providerText).toContain("threadId: thread-1");
    expect(payload.providerText).toContain("environmentId: env-1");
    expect(payload.providerText).toContain("t3_thread_read");
  });
});

describe("web composer prompt stash", () => {
  test("stashes newest-first per thread and pop/restore/remove preserve LIFO semantics", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    const first = store.stash("t1", "first", "first label");
    store.stash("t1", "second");
    store.stash("t2", "other thread");
    expect(store.list("t1").map((entry) => entry.text)).toEqual(["second", "first"]);
    expect(store.pop("t1")?.text).toBe("second");
    expect(store.restore("t1", first?.id ?? "")?.label).toBe("first label");
    expect(store.count("t1")).toBe(0);
    expect(store.count("t2")).toBe(1);
    expect(store.pop("missing")).toBeNull();
  });

  test("a full stash refuses new entries instead of discarding older ones", () => {
    const store = new ComposerStashStore({ maxEntries: 2, now: fixedNow });
    expect(store.stash("t", "one")).not.toBeNull();
    expect(store.stash("t", "two")).not.toBeNull();
    expect(store.stash("t", "overflow")).toBeNull();
    expect(store.list("t").map((entry) => entry.text)).toEqual(["two", "one"]);
  });

  test("serialization round-trips valid entries and drops malformed records without changing ordinals", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    store.stash("t", "first", "label");
    store.stash("t", "second");
    const wire = JSON.parse(JSON.stringify(store.serialize())) as {
      entries: unknown[];
    };
    wire.entries.push({ id: 42, text: null }, "not an entry");
    const restored = ComposerStashStore.deserialize(wire, { now: fixedNow });
    expect(restored.list("t").map((entry) => entry.text)).toEqual(["second", "first"]);
    const next = restored.stash("t", "third");
    expect(next?.ordinal).toBe(3);
    expect(restored.list("t")[0]?.text).toBe("third");
  });

  test("empty prompts are ignored and clear removes only the requested thread", () => {
    const store = new ComposerStashStore({ now: fixedNow });
    expect(store.stash("t1", "")).toBeNull();
    store.stash("t1", "one");
    store.stash("t2", "two");
    expect(store.clear("t1")).toBe(1);
    expect(store.count("t1")).toBe(0);
    expect(store.count("t2")).toBe(1);
  });
});

describe("web composer prompt history recall", () => {
  test("strips send-time annotations, legacy context blocks, ultrathink, and only trailing review comments", () => {
    expect(recallableComposerPrompt("Prompt\n<preview_annotation>\nComment: Render <preview_annotation>\n</preview_annotation>")).toBe("Prompt");
    const sent = "Ultrathink:\nInvestigate this\n\n<terminal_context>\n- Terminal 1 lines 12-13:\n  12 | git status\n</terminal_context>\n\n<element_context>\n- <button>:\n  url: https://example.com\n</element_context>";
    expect(recallableComposerPrompt(sent)).toBe("Investigate this");
    const review = '<review_comment filePath="src/app.ts">Keep this configurable.</review_comment>';
    expect(recallableComposerPrompt(`Please update this.\n\n${review}`)).toBe("Please update this.");
    expect(recallableComposerPrompt(`Before\n\n${review}\n\nAfter`)).toBe(`Before\n\n${review}\n\nAfter`);
  });

  test("preserves malformed nested annotations and strips dangling canonical context references", () => {
    const malformed = "Prompt\n<preview_annotation>\nouter literal\n<preview_annotation>\ninner\n</preview_annotation>";
    expect(recallableComposerPrompt(malformed)).toBe(malformed);
    expect(recallableComposerPrompt("Look at [Terminal](t3-context://v1/terminal/term-1) please\n    indented  code\n![image](t3-context://v1/image/img-1)")).toBe("Look at please\n    indented  code");
    expect(recallableComposerPrompt("![image](t3-context://v1/image/img-1)")).toBe("");
  });

  test("attachment-only and plan-implementation bootstrap prompts are not recallable user text", () => {
    expect(recallableComposerPrompt("[User attached one or more files without additional text. Respond using the conversation context and the attached files.]")).toBe("");
    expect(recallableComposerPrompt("PLEASE IMPLEMENT THIS PLAN:\n1. do the thing")).toBe("");
  });

  test("collapses consecutive duplicates and walks backward/forward while preserving the unfinished draft", () => {
    const history = new ComposerPromptHistory();
    history.record("t", "one");
    history.record("t", "two");
    history.record("t", "two");
    expect(history.entries("t").map((entry) => entry.prompt)).toEqual(["one", "two"]);
    expect(history.navigateUp("t", "unfinished draft")).toBe("two");
    expect(history.pendingDraft("t")).toBe("unfinished draft");
    expect(history.navigateUp("t", "two")).toBe("one");
    expect(history.navigateDown("t")).toBe("two");
    expect(history.navigateDown("t")).toBe("unfinished draft");
    expect(history.position("t")).toBeNull();
  });

  test("edited recall is left intact, then becomes the fresh draft on the next recall", () => {
    const history = new ComposerPromptHistory();
    history.record("t", "one");
    history.record("t", "two");
    expect(history.navigateUp("t", "")).toBe("two");
    expect(history.navigateUp("t", "two edited")).toBeNull();
    expect(history.position("t")).toBeNull();
    expect(history.navigateUp("t", "two edited")).toBe("two");
    expect(history.pendingDraft("t")).toBe("two edited");
    expect(history.navigateDown("t")).toBe("two edited");
  });

  test("keeps per-thread navigation isolated while supporting global recall for a new thread", () => {
    const history = new ComposerPromptHistory();
    history.record("one", "from one");
    history.record("two", "from two");
    expect(history.navigateUp("one", "draft one")).toBe("from one");
    expect(history.navigateUp("two", "draft two")).toBe("from two");
    expect(history.navigateDown("one")).toBe("draft one");
    expect(history.navigateDown("two")).toBe("draft two");

    expect(history.navigateUp("new", "new thread draft")).toBeNull();
    expect(history.navigateUp("new", "new thread draft", { scope: "global" })).toBe("from two");
    expect(history.navigateUp("new", "from two", { scope: "global" })).toBe("from one");
    expect(history.navigateDown("new", { scope: "global" })).toBe("from two");
    expect(history.navigateDown("new", { scope: "global" })).toBe("new thread draft");
  });

  test("serializes entries, recall position, and pending draft as JSON", () => {
    const history = new ComposerPromptHistory();
    history.record("t", "one");
    history.record("t", "two");
    expect(history.navigateUp("t", "draft in progress")).toBe("two");
    const restored = ComposerPromptHistory.deserialize(JSON.parse(JSON.stringify(history.serialize())));
    expect(restored.entries("t").map((entry) => entry.prompt)).toEqual(["one", "two"]);
    expect(restored.pendingDraft("t")).toBe("draft in progress");
    expect(restored.navigateDown("t")).toBe("draft in progress");
  });
});
