/**
 * The app's side of the sidebar's draft rows (`createIntegratedRenderOptions` > `sidebarDrafts`): the drafts web keeps in
 * `composerDraftStore`, here the draft sessions, the composer's text per draft and the attachment counts, and what
 * `discardComposerDraft` does with them. Drawn through the real sidebar.
 */
import { describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { createIntegratedRenderOptions } from "../../src/app.ts";
import { ComposerDraftStore } from "../../src/composer/draftStore.ts";
import { createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import { createHarness, createUiTestApp, screenText } from "../ui/testUtils.ts";

function mounted(extra: Parameters<typeof createHarness>[0] = {}) {
  const registry = AtomRegistry.make();
  const draftThreadStore = createDraftThreadStore(registry);
  const draftStore = new ComposerDraftStore();
  const harness = createHarness({ sidebarWidth: 44, ...extra });
  const forgotten: string[] = [];
  harness.actions.forgetDraft = (draftId) => void forgotten.push(draftId);
  harness.actions.setActiveDraft = (draft) => void harness.calls.push(["setActiveDraft", draft]);
  const renderOptions = createIntegratedRenderOptions({ registry, draftThreadStore, draftStore, searchHistory: createMemorySearchQueryHistory() });
  const app = createUiTestApp(harness, { columns: 120, rows: 30, renderOptions });
  const open = (draftId: string, text: string, input: { branch?: string | null } = {}) => {
    Effect.runSync(draftThreadStore.openDraft({ draftId, projectId: "p1", environmentId: "env", ...input }));
    if (text.length > 0) draftStore.setText(`draft:${draftId}`, text);
  };
  const redraw = () => {
    app.frame.redraw();
    app.settle();
  };
  return { app, harness, draftThreadStore, draftStore, forgotten, open, redraw, registry };
}

const sidebar = (app: ReturnType<typeof mounted>["app"]) => app.screen().map((row) => row.slice(0, 44)).join("\n");

describe("what the sidebar lists from the app's stores", () => {
  test("a draft with composer text is listed with its first line; one without is not", () => {
    const { app, open, redraw } = mounted();
    open("typed", "Port the sidebar\nand its tests");
    open("blank", "");
    redraw();
    expect(sidebar(app)).toContain("Port the sidebar");
    expect(sidebar(app).match(/✎/g)).toHaveLength(1);
  });

  test("a draft holding attachments is listed by their count", () => {
    const { app, open, redraw } = mounted({ draftAttachmentCounts: { files: 2 } });
    open("files", "");
    redraw();
    expect(sidebar(app)).toContain("2 attachments");
  });

  test("opening a row opens the draft as its session says: project, branch and mode", () => {
    const { app, harness, open, redraw } = mounted();
    open("typed", "Port the sidebar", { branch: "feature/sidebar" });
    redraw();
    const row = app.find("Port the sidebar");
    app.click(row!.x, row!.y);
    expect(harness.calls).toContainEqual([
      "setActiveDraft",
      expect.objectContaining({ draftId: "typed", projectId: "p1", environmentId: "env", projectTitle: "t3code", branch: "feature/sidebar", envMode: "local" }),
    ]);
  });
});

describe("discarding a draft (discardComposerDraft)", () => {
  test("[x] removes the draft's session and composer text, and the view history forgets it", () => {
    const { app, harness, draftThreadStore, draftStore, forgotten, open, redraw, registry } = mounted();
    open("typed", "Port the sidebar");
    redraw();
    const row = app.find("Port the sidebar");
    app.input(`\x1b[<35;${row!.x + 1};${row!.y + 1}M`);
    redraw();
    const close = app.find("[×]");
    app.click(close!.x, close!.y);
    expect(registry.get(draftThreadStore.sessionsAtom)).toEqual([]);
    expect(draftStore.peek("draft:typed")?.text ?? "").toBe("");
    expect(forgotten).toEqual(["typed"]);
    expect(harness.calls.some((call) => call[0] === "setActiveDraft")).toBe(false);
    redraw();
    expect(screenText(app)).not.toContain("Port the sidebar");
  });
});
