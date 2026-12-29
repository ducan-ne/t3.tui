/**
 * Discarding a draft shows web's "Discarded" undo notice (`lib/discardComposerDraft.ts`): Undo puts the draft
 * back unless it has new content ("The draft has new content.", "Failed to restore draft"), and the draft's
 * attachments are released on commit or when Undo fails, not when the draft is discarded.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import { createIntegratedRenderOptions } from "../../src/app.ts";
import { ComposerDraftStore } from "../../src/composer/draftStore.ts";
import { createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import { threadUndoShortSummary, threadUndoSummary, threadUndoneSummary } from "../../src/state/threadUndoNotice.ts";
import { DEFAULT_SERVER_SETTINGS, T3State } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp } from "../ui/testUtils.ts";
import { connectEnvironments, isolatedLiveStore, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } }, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
};
const view = (draftId: string) => ({
  draftId, projectId: "p-a", environmentId: "env-a", projectTitle: "repo", envMode: "local" as const, branch: null, worktreePath: null,
});

let live: IsolatedLiveStore | null = null;
let files = "";
afterEach(() => {
  live?.cleanup();
  live = null;
  if (files !== "") rmSync(files, { recursive: true, force: true });
  files = "";
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function mountedWithAttachment() {
  live = isolatedLiveStore("t3-draft-discard");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  refreshProjection(store);
  files = mkdtempSync(join(tmpdir(), "t3-draft-files-"));
  const path = join(files, "notes.txt");
  writeFileSync(path, "hello");
  store.actions.setActiveDraft?.(view("d1"));
  await store.actions.composerAttachments?.addPaths([path]);
  await settle();
  expect(store.getState().draftAttachmentCounts).toEqual({ d1: 1 });
  return { store };
}

describe("the notice", () => {
  test("says Discarded, counting drafts as web's copy does", () => {
    expect(threadUndoSummary("Discarded", 1)).toBe("Discarded 1 draft");
    expect(threadUndoSummary("Discarded", 2)).toBe("Discarded 2 drafts");
    expect(threadUndoneSummary("Discarded", 1)).toBe("Undid discard of 1 draft");
    expect(threadUndoneSummary("Discarded", 3)).toBe("Undid discard of 3 drafts");
    expect(threadUndoShortSummary("Discarded", 1)).toBe("Discarded,");
    expect(threadUndoShortSummary("Discarded", 2)).toBe("Discarded 2,");
  });

  test("discarding shows it, and Undo restores the draft and keeps its attachments", async () => {
    const { store } = await mountedWithAttachment();
    let restored = 0;
    store.actions.forgetDraft?.("d1", () => {
      restored += 1;
      return { ok: true };
    });
    await settle();
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Discarded", count: 1, summary: "Discarded,", fullSummary: "Discarded 1 draft" });
    // Held until the commit, so Undo has them to give back.
    expect(store.getState().draftAttachmentCounts).toEqual({ d1: 1 });
    expect(store.actions.undoThreadAction?.()).toBe(true);
    await settle();
    expect(restored).toBe(1);
    expect(store.getState().threadUndoNotice).toBeNull();
    expect(store.getState().draftAttachmentCounts).toEqual({ d1: 1 });
    // The draft's history entry resolves as a live draft again.
    expect(store.getState().statusMessage ?? "").not.toContain("Failed");
  });

  test("the commit (the notice expiring or being replaced) releases the attachments", async () => {
    const { store } = await mountedWithAttachment();
    store.actions.forgetDraft?.("d1", () => ({ ok: true }));
    await settle();
    expect(store.getState().draftAttachmentCounts).toEqual({ d1: 1 });
    T3State.ThreadUndoState.invalidate("discard", "draft:d1");
    await settle();
    expect(store.getState().draftAttachmentCounts ?? {}).toEqual({});
  });

  test("a draft with new content refuses the undo: 'Failed to restore draft', the notice and the attachments stay", async () => {
    const { store } = await mountedWithAttachment();
    let refusals = 1;
    store.actions.forgetDraft?.("d1", () => (refusals-- > 0 ? { ok: false, message: "The draft has new content." } : { ok: true }));
    await settle();
    expect(store.actions.undoThreadAction?.()).toBe(true);
    await settle();
    expect(store.getState().statusMessage).toContain("Failed to restore draft");
    expect(store.getState().statusMessage).toContain("The draft has new content.");
    expect(store.getState().threadUndoNotice).toMatchObject({ action: "Discarded", count: 1 });
    expect(store.getState().draftAttachmentCounts).toEqual({ d1: 1 });
    expect(store.actions.undoThreadAction?.()).toBe(true);
    await settle();
    expect(store.getState().threadUndoNotice).toBeNull();
    expect(store.getState().draftAttachmentCounts).toEqual({ d1: 1 });
  });

  test("a draft that cannot be restored at all is released at once, with no notice", async () => {
    const { store } = await mountedWithAttachment();
    store.actions.forgetDraft?.("d1");
    await settle();
    expect(store.getState().threadUndoNotice).toBeNull();
    expect(store.getState().draftAttachmentCounts ?? {}).toEqual({});
  });
});

describe("the app's side (createIntegratedRenderOptions > sidebarDrafts.discard)", () => {
  function app() {
    const registry = AtomRegistry.make();
    const draftThreadStore = createDraftThreadStore(registry);
    const draftStore = new ComposerDraftStore();
    const harness = createHarness({ sidebarWidth: 44 });
    const restores: Array<() => { ok: true } | { ok: false; message: string }> = [];
    harness.actions.forgetDraft = (_id, restore) => void (restore !== undefined && restores.push(restore));
    const renderOptions = createIntegratedRenderOptions({ registry, draftThreadStore, draftStore, searchHistory: createMemorySearchQueryHistory() });
    const testApp = createUiTestApp(harness, { columns: 120, rows: 30, renderOptions });
    Effect.runSync(draftThreadStore.openDraft({ draftId: "d1", projectId: "p1", environmentId: "env", branch: "feature" }));
    draftStore.setText("draft:d1", "Port the sidebar");
    testApp.frame.redraw();
    testApp.settle();
    return { renderOptions, draftThreadStore, draftStore, registry, restores, testApp };
  }

  test("Undo puts back the session (its project mapping and branch) and the composer text", () => {
    const { renderOptions, draftThreadStore, draftStore, registry, restores } = app();
    const before = registry.get(draftThreadStore.sessionsAtom)[0]!;
    renderOptions.sidebarDrafts!.discard("d1");
    expect(registry.get(draftThreadStore.sessionsAtom)).toEqual([]);
    expect(draftStore.peek("draft:d1")).toBeNull();
    expect(restores).toHaveLength(1);
    expect(restores[0]!()).toEqual({ ok: true });
    expect(registry.get(draftThreadStore.sessionsAtom)).toEqual([before]);
    expect(draftStore.peek("draft:d1")?.text).toBe("Port the sidebar");
    // Reopening the project's draft finds the restored one, as before the discard.
    expect(Effect.runSync(draftThreadStore.openDraft({ projectId: "p1", environmentId: "env" })).draftId).toBe("d1");
  });

  test("with new content in the composer by then, Undo fails with web's message and restores nothing", () => {
    const { renderOptions, draftThreadStore, draftStore, registry, restores } = app();
    renderOptions.sidebarDrafts!.discard("d1");
    draftStore.setText("draft:d1", "typed meanwhile");
    expect(restores[0]!()).toEqual({ ok: false, message: "The draft has new content." });
    expect(registry.get(draftThreadStore.sessionsAtom)).toEqual([]);
  });
});
