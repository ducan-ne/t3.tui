/**
 * Which unsent drafts the sidebar lists and what each row says, as web's `useSidebarDrafts` and `SidebarDraftRow`
 * (`components/sidebar/SidebarDraftBlock.tsx`) decide, over the TUI's stores.
 */
import { describe, expect, test } from "bun:test";

import {
  createSidebarDraftList,
  draftAttachmentCounts,
  draftHasUserContent,
  draftPreview,
  type SidebarDraftSource,
} from "../../src/state/sidebarDrafts.ts";
import type { DraftThreadSession } from "../../src/state/draftThreads.ts";
import { EMPTY_ATTACHMENTS_SNAPSHOT } from "../../src/state/composerAttachments.ts";

const session = (draftId: string, overrides: Partial<DraftThreadSession> = {}): DraftThreadSession => ({
  draftId, threadId: `thread-${draftId}` as never, projectId: "p1" as never, environmentId: "env" as never,
  logicalProjectKey: "env:p1", branch: null, worktreePath: null, envMode: "local", startFromOrigin: false,
  runtimeMode: "approval-required", interactionMode: "default", initialPrompt: "",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", status: "active", ...overrides,
}) as DraftThreadSession;

function source(input: {
  sessions: DraftThreadSession[];
  text?: Record<string, string>;
  attachments?: Record<string, number>;
}): SidebarDraftSource {
  return {
    sessions: input.sessions,
    textOf: (draftId) => input.text?.[draftId] ?? "",
    attachmentCountOf: (draftId) => input.attachments?.[draftId] ?? 0,
    viewOf: (draft) => ({ draftId: String(draft.draftId), projectId: String(draft.projectId), environmentId: String(draft.environmentId), projectTitle: "repo", envMode: "local", branch: draft.branch, worktreePath: draft.worktreePath }),
    projects: [{ id: "p1", environmentId: "env", title: "repo", workspaceRoot: "/work/repo" }],
  };
}

describe("a draft's row title (SidebarDraftRow preview)", () => {
  test("is the first line of the prompt, trimmed", () => {
    expect(draftPreview({ text: "  Fix the login bug\nand the logout one  ", attachmentCount: 0 })).toBe("Fix the login bug");
  });

  test("is the attachment count, singular or plural, when the prompt is blank", () => {
    expect(draftPreview({ text: "  \n", attachmentCount: 1 })).toBe("1 attachment");
    expect(draftPreview({ text: "", attachmentCount: 3 })).toBe("3 attachments");
  });

  test("a prompt or an attachment is content; whitespace is not (composerDraftHasUserContent)", () => {
    expect(draftHasUserContent({ text: " \n", attachmentCount: 0 })).toBe(false);
    expect(draftHasUserContent({ text: "x", attachmentCount: 0 })).toBe(true);
    expect(draftHasUserContent({ text: "", attachmentCount: 1 })).toBe(true);
  });

  test("the composer's attachment snapshot counts per draft, drafts only", () => {
    expect(draftAttachmentCounts({
      ...EMPTY_ATTACHMENTS_SNAPSHOT,
      drafts: { "draft:d1": { environmentId: "env", attachments: [{}, {}] }, t1: { environmentId: "env", attachments: [{}] } } as never,
      preparing: { "draft:d1": [{ id: "i", name: "n" }], "draft:d2": [{ id: "j", name: "m" }] } as never,
    })).toEqual({ d1: 3, d2: 1 });
  });
});

describe("which drafts are listed (useSidebarDrafts)", () => {
  test("only drafts with content, newest first", () => {
    const list = createSidebarDraftList();
    const drafts = list.list({
      source: source({
        sessions: [session("old", { createdAt: "2026-01-01T00:00:00.000Z" }), session("empty"), session("new", { createdAt: "2026-02-01T00:00:00.000Z" })],
        text: { old: "older", new: "newer" },
      }),
      scopedProjectKeys: null,
      routeDraftId: null,
    });
    expect(drafts.map((draft) => [draft.draftId, draft.preview, draft.projectTitle])).toEqual([["new", "newer", "repo"], ["old", "older", "repo"]]);
  });

  test("a draft whose project is out of the sidebar's scope is not listed", () => {
    const list = createSidebarDraftList();
    const sessions = [session("a"), session("b", { projectId: "p2" as never })];
    const input = { source: source({ sessions, text: { a: "x", b: "y" } }), routeDraftId: null };
    expect(list.list({ ...input, scopedProjectKeys: new Set(["env:p2"]) }).map((draft) => draft.draftId)).toEqual(["b"]);
  });

  test("the open draft keeps the row it arrived with: emptied it stays, and a draft opened empty is not listed", () => {
    const list = createSidebarDraftList();
    const sessions = [session("open")];
    const listed = (text: string, routeDraftId: string | null) =>
      list.list({ source: source({ sessions, text: { open: text } }), scopedProjectKeys: null, routeDraftId }).map((draft) => draft.preview);
    expect(listed("typed before", "open")).toEqual(["typed before"]);
    // Edits in the open draft do not move or retitle its row.
    expect(listed("typed before and after", "open")).toEqual(["typed before"]);
    expect(listed("", "open")).toEqual(["typed before"]);
    // Leaving it lists what it holds now (nothing).
    expect(listed("", null)).toEqual([]);
    // Arriving at an empty draft keeps it unlisted while it is typed into.
    expect(listed("", "open")).toEqual([]);
    expect(listed("now typed", "open")).toEqual([]);
  });

  test("the row carries the draft's view, path and branch for opening and the menu", () => {
    const list = createSidebarDraftList();
    const [draft] = list.list({
      source: source({ sessions: [session("a", { branch: "feature", worktreePath: "/work/wt" })], text: { a: "x" } }),
      scopedProjectKeys: null,
      routeDraftId: null,
    });
    expect(draft).toMatchObject({ workspacePath: "/work/wt", branch: "feature", view: { draftId: "a", projectId: "p1", branch: "feature" } });
  });
});
