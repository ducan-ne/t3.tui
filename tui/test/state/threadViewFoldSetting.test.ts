/**
 * Web's Labs "Fold background updates" (`client.foldBackgroundUpdates`): a brief background update folds once a
 * newer reply replaces it. The fold itself is client-runtime's; this checks the setting reaches it.
 */
import { describe, expect, test } from "bun:test";
import * as DateTime from "effect/DateTime";

import { deriveThreadFeedProjection } from "../../src/state/feedProjection.ts";
import { T3WorkLog } from "../../src/t3-bridge/index.ts";
import type { TuiAppState } from "../../src/ui/types.ts";

const base = (id: string, runId: string, ordinal: number) => {
  const at = DateTime.makeUnsafe(`2026-06-20T00:00:${String(ordinal + 1).padStart(2, "0")}.000Z`);
  return {
    id, threadId: "thread-1", runId, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: null,
    parentItemId: null, ordinal, status: "completed", title: null, startedAt: at, completedAt: at, updatedAt: at,
  };
};
const reply = (id: string, runId: string, ordinal: number, text: string) =>
  ({ ...base(id, runId, ordinal), type: "assistant_message", messageId: id, text, streaming: false });
const notice = (id: string, runId: string, ordinal: number) =>
  ({ ...base(id, runId, ordinal), type: "notification", source: { kind: "monitor" }, outcome: "updated", summary: "#1: new comments" });

const feedEntries = T3WorkLog.ThreadFeed.buildThreadFeed(
  [
    { ...base("prompt", "run-1", 0), type: "user_message", messageId: "prompt", createdBy: "user", creationSource: "web", inputIntent: "turn_start", text: "watch the PR", attachments: [] },
    reply("launched", "run-1", 1, "Watching it."),
    notice("watch-notice", "watch-1", 2),
    reply("watch-update", "watch-1", 3, "One new comment."),
    notice("second-notice", "watch-2", 4),
    reply("final", "watch-2", 5, "All checks passed."),
  ].map((item, position) => ({ position, visibility: "local", sourceThreadId: "thread-1", sourceItemId: item.id, item })) as never,
);

const shown = (foldBackgroundUpdates: boolean) =>
  deriveThreadFeedProjection({
    activeThreadId: `fold-${foldBackgroundUpdates}`,
    activeThreadProjection: null,
    feedEntries,
    clientSettings: { toolCallVisibility: "showAll", foldBackgroundUpdates },
  } as unknown as TuiAppState).entries.map((entry) => entry.id);

describe("fold background updates", () => {
  test("the fold background updates setting reaches the feed", () => {
    expect(shown(false).some((id) => id.includes("watch-update"))).toBe(true);
    expect(shown(true).some((id) => id.includes("watch-update"))).toBe(false);
    expect(shown(true).some((id) => id.includes("final"))).toBe(true);
  });
});
