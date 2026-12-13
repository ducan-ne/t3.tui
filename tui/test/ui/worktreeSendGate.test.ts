/**
 * The first send of a worktree draft through the integrated app: web's `useComposerSend.ts` asks the project's
 * layout commands approved before the worktree thread starts; Cancel leaves the draft untouched.
 */
import { describe, expect, test } from "bun:test";

import type { ActiveDraftViewState, CreateThreadOptionsInput } from "../../src/ui/types.ts";
import { clickComposer, createParityHarness, mountParityApp } from "../parity/harness.ts";

function worktreeDraft(envMode: "local" | "worktree"): ActiveDraftViewState {
  return {
    draftId: "draft-1", projectId: "project-t3", environmentId: "env-local", projectTitle: "t3", envMode,
    branch: "main", worktreePath: null, startFromOrigin: false, runtimeMode: "full-access", interactionMode: "default", modelLabel: null,
  };
}

function mount(envMode: "local" | "worktree", outcome: { status: "proceed" } | { status: "cancelled" } | { status: "blocked"; message: string }, repositories?: unknown) {
  const harness = createParityHarness();
  const created: CreateThreadOptionsInput[] = [];
  const gates: { environmentId: string; projectId: string; projectTitle: string; draftUnchanged: boolean | undefined }[] = [];
  const draft = worktreeDraft(envMode);
  Object.assign(harness.actions, {
    ensureWorktreeLayoutApproved: async (input: { environmentId: string; projectId: string; projectTitle: string; draftUnchanged?: () => boolean }) => {
      gates.push({ ...input, draftUnchanged: input.draftUnchanged?.() });
      return outcome;
    },
    createThreadWithOptions: (input: CreateThreadOptionsInput) => {
      created.push(input);
      harness.setState((state) => ({ ...state, activeDraft: null, activeDraftThreadId: null, composerDraft: "" }));
    },
  });
  harness.setState((state) => ({ ...state, activeThreadId: null, activeDraft: draft, activeDraftThreadId: draft.draftId, ...(repositories === undefined ? {} : { worktreeRepositories: repositories as never }) }));
  const app = mountParityApp(harness, { columns: 130, rows: 30 });
  clickComposer(app);
  app.type("build the thing");
  app.press("enter");
  return { harness, app, created, gates };
}

describe("the worktree send gate", () => {
  test("a worktree draft asks for approval first and starts the thread once approved", async () => {
    const { app, created, gates } = mount("worktree", { status: "proceed" });
    await Bun.sleep(5);
    expect(gates).toEqual([{ environmentId: "env-local", projectId: "project-t3", projectTitle: "t3code", draftUnchanged: true }]);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ envMode: "worktree", projectId: "project-t3" });
    app.dispose();
  });

  test("Cancel leaves the draft untouched: no thread is started and the composer keeps its text", async () => {
    const { harness, app, created } = mount("worktree", { status: "cancelled" });
    await Bun.sleep(5);
    expect(created).toEqual([]);
    expect(harness.state.composerDraft).toBe("build the thing");
    app.dispose();
  });

  test("a blocked gate starts nothing either", async () => {
    const { harness, app, created } = mount("worktree", { status: "blocked", message: "no" });
    await Bun.sleep(5);
    expect(created).toEqual([]);
    expect(harness.state.composerDraft).toBe("build the thing");
    app.dispose();
  });

  test("a local draft is sent without asking", async () => {
    const { app, created, gates } = mount("local", { status: "cancelled" });
    await Bun.sleep(5);
    expect(gates).toEqual([]);
    expect(created).toHaveLength(1);
    app.dispose();
  });

  test("the draft's repository choice and a plain folder's base branch go with the first send", async () => {
    const { harness, app, created } = mount("worktree", { status: "proceed" }, {
      choices: [], selected: ["/work/api"], label: "1 repository", needsChoice: false, chosen: true,
      strategyRepositories: [{ path: "/work/api" }], offersBaseBranch: true, baseBranch: "release",
    });
    await Bun.sleep(5);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ repositories: [{ path: "/work/api" }], plainProjectBaseBranch: "release" });
    void harness;
    app.dispose();
  });

  test("with no choice made, no repositories are sent", async () => {
    const { app, created } = mount("worktree", { status: "proceed" }, {
      choices: [], selected: [], label: "All repositories", needsChoice: false, chosen: false,
      strategyRepositories: undefined, offersBaseBranch: false, baseBranch: "",
    });
    await Bun.sleep(5);
    expect(created[0]).not.toHaveProperty("repositories");
    expect(created[0]).not.toHaveProperty("plainProjectBaseBranch");
    app.dispose();
  });
});
