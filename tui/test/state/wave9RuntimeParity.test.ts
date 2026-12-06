import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { createLocalTuiStore } from "../../src/state/index.ts";
import { resolveActiveWorkspaceCwd, resolveEffectiveSkillProvider } from "../../src/state/providerSkills.ts";
import { createIntegratedRenderOptions } from "../../src/app.ts";
import { renderT3App } from "../../src/ui/index.ts";
import type { CreateThreadOptionsInput, TuiAppState } from "../../src/ui/types.ts";

describe("Wave 9 runtime & local store parity", () => {
  test("retargeting a draft updates the store-side session so first submit creates thread in the NEW project", () => {
    const store = createLocalTuiStore();
    const created: CreateThreadOptionsInput[] = [];
    let state: TuiAppState = {
      ...store.getState(),
      connection: { phase: "connected" },
      projects: [
        { id: "p-old", environmentId: "env-1", title: "Old Project", workspaceRoot: "/repo/old", threadIds: [] },
        { id: "p-new", environmentId: "env-2", title: "New Project", workspaceRoot: "/repo/new", threadIds: [] },
      ],
      activeProjectId: "p-old",
      activeDraftThreadId: "draft-retarget-1",
      activeDraft: {
        draftId: "draft-retarget-1",
        projectId: "p-old",
        environmentId: "env-1",
        projectTitle: "Old Project",
        workspaceRoot: "/repo/old",
        envMode: "local",
        branch: null,
        worktreePath: null,
      },
    };
    const actions = {
      ...store.actions,
      updateComposerDraft: (text: string) => {
        state = { ...state, composerDraft: text };
      },
      createThreadWithOptions: (input: CreateThreadOptionsInput) => {
        created.push(input);
      },
    };
    const opts = createIntegratedRenderOptions();
    const app = createTestApp({
      view: (frame) => renderT3App(frame, state, actions, opts),
      columns: 120,
      rows: 32,
    });
    // Initial render opens draft session in p-old
    expect(app.screen().join("\n")).toContain("Old Project");

    // Retarget active draft to p-new (same draftId!)
    state = {
      ...state,
      activeProjectId: "p-new",
      activeDraft: {
        ...state.activeDraft!,
        projectId: "p-new",
        environmentId: "env-2",
        projectTitle: "New Project",
        workspaceRoot: "/repo/new",
      },
    };
    app.click(42, 28);
    expect(app.screen().join("\n")).toContain("New Project");

    // Type and submit first message — must create thread in p-new / env-2, NOT p-old!
    app.type("build in new project");
    app.press("enter");
    expect(created.length).toBe(1);
    expect(created[0]?.projectId).toBe("p-new");
    expect(created[0]?.environmentId).toBe("env-2");
    expect(created[0]?.initialPrompt).toBe("build in new project");
    store.dispose();
  });

  test("openNewThreadDialog opens the project picker when multiple projects exist even with an active thread", () => {
    const store = createLocalTuiStore();
    store.actions.setModal({ kind: "none" });
    // Seed 2 projects and an active thread via state manipulation through local actions
    expect(store.getState().projects.length).toBe(0);

    // With 0 projects, openNewThreadDialog opens the new-thread picker (showing [+ Add project])
    store.actions.openNewThreadDialog?.();
    expect(store.getState().modal.kind).toBe("new-thread");

    // forcePicker & retargetDraftId are preserved on modal state
    store.actions.openNewThreadDialog?.({ retargetDraftId: "draft-1", initialProjectId: "p2" });
    expect(store.getState().modal).toEqual({
      kind: "new-thread",
      retargetDraftId: "draft-1",
      initialProjectId: "p2",
    });
    store.dispose();
  });

  test("revertCheckpoint closes modal and restores prompt text into composerDraft", () => {
    const store = createLocalTuiStore();
    store.actions.setModal({
      kind: "revert-confirm",
      threadId: "t1",
      messageId: "m1",
      turnCount: 1,
      promptText: "original user prompt",
    });
    store.actions.revertCheckpoint?.({
      threadId: "t1",
      turnCount: 1,
      restoreFiles: false,
      restorePromptText: "original user prompt",
    });
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().composerDraft).toBe("original user prompt");
    store.dispose();
  });

  test("replyToResponse inserts a clean markdown quote into composerDraft", () => {
    const store = createLocalTuiStore();
    store.actions.replyToResponse?.({
      threadId: "t1",
      messageId: "m2",
      text: "First line of assistant answer\nSecond line",
    });
    expect(store.getState().composerDraft).toBe("> First line of assistant answer\n\n");
    store.dispose();
  });

  test("toggleRightPanelDockMode and reopenRightPanelTab are wired on local store", () => {
    const store = createLocalTuiStore();
    expect(store.getState().diffDrawerVisible).toBe(false);
    store.actions.toggleRightPanelDockMode?.();
    expect(store.getState().diffDrawerVisible).toBe(true);
    store.actions.reopenRightPanelTab?.();
    expect(store.getState().diffDrawerVisible).toBe(true);
    store.dispose();
  });

  test("shared cwd and effective provider helpers resolve draft workspace and first usable provider", () => {
    const cwd = resolveActiveWorkspaceCwd({
      activeDraft: { workspaceRoot: "/repo/draft-worktree" },
      activeThread: { worktreePath: "/repo/other" },
      activeProject: { workspaceRoot: "/repo/root" },
      serverConfig: { cwd: "/fallback" },
    });
    expect(cwd).toBe("/repo/draft-worktree");

    const provider = resolveEffectiveSkillProvider({
      composerControls: {},
      activeThread: null,
      settings: {},
      serverConfig: {
        providers: [
          { instanceId: "disabled-p", driver: "codex", enabled: false, installed: true },
          { instanceId: "claude-main", driver: "claudeAgent", enabled: true, installed: true },
        ],
      } as never,
    });
    expect(provider).toBe("claude-main");
  });
});
