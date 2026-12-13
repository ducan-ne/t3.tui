/**
 * A group draft keeps its group on the draft-store session (web's `setLogicalProjectDraftThreadId(..., { group })` in
 * `hooks/useHandleNewThread.ts`, read by `draftSendGroup`), so it still sends into the group after the user left it and
 * reopened it from its draft row.
 */
import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";

import { createIntegratedRenderOptions } from "../../src/app.ts";
import { ComposerDraftStore } from "../../src/composer/index.ts";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const AUTH = { id: "ga", name: "Auth" };

describe("a group draft left and reopened from its draft row", () => {
  test("the draft row gives the group back to the view, so the send still carries it", () => {
    const registry = AtomRegistry.make();
    const draftThreadStore = createDraftThreadStore(registry);
    const draftStore = new ComposerDraftStore();
    const base = createHarness().state;
    const project = base.projects[0]!;
    const harness = createHarness({
      sidebarWidth: 44,
      activeDraft: {
        draftId: "dg", projectId: project.id, environmentId: project.environmentId, projectTitle: project.title,
        envMode: "local", branch: null, worktreePath: null, group: AUTH,
      },
      activeDraftThreadId: "dg",
    });
    const opened: unknown[] = [];
    harness.actions.setActiveDraft = (view) => void opened.push(view);
    draftStore.setText("draft:dg", "Fix the login flow");
    const app = createUiTestApp(harness, {
      columns: 120, rows: 30,
      renderOptions: createIntegratedRenderOptions({ registry, draftThreadStore, draftStore }),
    });
    app.settle();
    // The store session carries the group, under its own scope key beside the project's ordinary draft.
    expect(registry.get(draftThreadStore.sessionsAtom).map((session) => session.group)).toEqual([AUTH]);

    // Leave for another thread: a draft with text stays.
    harness.state = { ...harness.state, activeDraft: null, activeDraftThreadId: null, activeThreadId: base.threads[0]!.id };
    app.frame.redraw();
    app.settle();
    expect(registry.get(draftThreadStore.sessionsAtom)).toHaveLength(1);
    expect(screenText(app)).toContain("Fix the login flow");

    const row = app.find("Fix the login flow")!;
    app.click(row.x, row.y);
    expect(opened).toEqual([expect.objectContaining({ draftId: "dg", group: AUTH })]);
  });

  test("a group draft is its own draft of the project: an ordinary open does not reuse it, and a group open reuses only its own", async () => {
    const registry = AtomRegistry.make();
    const store = createDraftThreadStore(registry);
    const grouped = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env", group: AUTH }));
    const ordinary = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env" }));
    expect(ordinary.draftId).not.toBe(grouped.draftId);
    expect(ordinary.group).toBeUndefined();
    const again = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env", group: AUTH }));
    expect(again.draftId).toBe(grouped.draftId);
    const other = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env", group: { id: "gb", name: "Billing" } }));
    expect(other.draftId).not.toBe(grouped.draftId);
    await Effect.runPromise(store.discardDraft(grouped.draftId));
    const afterDiscard = await Effect.runPromise(store.openDraft({ projectId: "p1", environmentId: "env", group: AUTH }));
    expect(afterDiscard.draftId).not.toBe(grouped.draftId);
  });
});
