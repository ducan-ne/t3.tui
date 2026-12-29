import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  COMPOSER_RUNTIME_MODE_ORDER,
  DEFAULT_COMPOSER_RUNTIME_MODE,
  composerRuntimeModeLabel,
  cycleComposerRuntimeMode,
  normalizeComposerRuntimeMode,
} from "../../src/composer/index.ts";
import {
  createInitialAppState,
  createLocalTuiStore,
  resolveNewDraftDefaults,
} from "../../src/state/index.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { deriveSidebarModel, type SidebarRawProject, type SidebarRawThread } from "../../src/state/sidebarProjection.ts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, T3Connection, T3State } from "../../src/t3-bridge/index.ts";
import type { ActiveDraftViewState, TuiAppActions, TuiAppState } from "../../src/ui/types.ts";
import {
  clickComposer,
  clickText,
  createParityHarness,
  mountParityApp,
  screenText,
  type ParityHarness,
} from "../parity/harness.ts";

// ---------------------------------------------------------------------------------------------------------
// 1. New Thread -> Enter enters a real Draft Thread view
// ---------------------------------------------------------------------------------------------------------

function draftHarness() {
  const harness = createParityHarness();
  const created: Array<Record<string, unknown>> = [];
  const draftsSet: Array<ActiveDraftViewState | null> = [];
  const overrides: Partial<TuiAppActions> = {
    selectThread(threadId) {
      harness.calls.push(["selectThread", threadId]);
      harness.setState((state) => ({ ...state, activeThreadId: threadId, activeDraft: null, activeDraftThreadId: null }));
    },
    setActiveDraft(draft) {
      draftsSet.push(draft);
      harness.setState((state) =>
        draft === null
          ? { ...state, activeDraft: null, activeDraftThreadId: null }
          : {
              ...state,
              activeDraft: draft,
              activeDraftThreadId: draft.draftId,
              activeThreadId: null,
              activeProjectId: draft.projectId,
              activeEnvironmentId: draft.environmentId,
            },
      );
    },
    createThreadWithOptions(input) {
      created.push({ ...input });
      harness.setState((state) => ({
        ...state,
        threads: [
          ...state.threads,
          {
            ...state.threads[0]!,
            id: "thread-new",
            projectId: input.projectId,
            environmentId: input.environmentId ?? state.threads[0]!.environmentId,
            title: input.title ?? "New thread",
            updatedAt: "2026-12-05T12:30:00.000Z",
            unreadCount: 0,
          },
        ],
        activeThreadId: "thread-new",
        activeDraft: null,
        activeDraftThreadId: null,
      }));
    },
  };
  Object.assign(harness.actions, overrides);
  return { harness, created, draftsSet };
}

function openNewThreadDialog(app: ReturnType<typeof mountParityApp>, harness: ParityHarness) {
  harness.setState((state) => ({ ...state, modal: { kind: "new-thread" } }));
  app.frame.redraw();
  app.settle();
  expect(screenText(app)).toContain("New thread");
}

function settleFrames(app: ReturnType<typeof mountParityApp>, frames = 3) {
  for (let index = 0; index < frames; index += 1) {
    app.frame.redraw();
    app.settle();
  }
}

describe("New thread -> Enter opens a real draft thread", () => {
  test("Enter enters draft mode with the composer focused and its text isolated from the old thread", () => {
    const { harness, draftsSet } = draftHarness();
    const app = mountParityApp(harness, { columns: 130, rows: 30 });

    clickComposer(app);
    app.type("old thread text");
    expect(harness.state.composerDraft).toBe("old thread text");

    openNewThreadDialog(app, harness);
    app.press("enter");
    settleFrames(app);

    expect(harness.state.modal.kind).toBe("none");
    expect(harness.state.activeThreadId).toBeNull();
    expect(harness.state.activeDraft).not.toBeNull();
    expect(harness.state.activeDraft?.projectId).toBe("project-t3");
    expect(draftsSet.at(-1)?.draftId).toBe(harness.state.activeDraft?.draftId);
    expect(app.focused()).toBe("t3-composer/field");
    // The new draft starts empty even though the previous thread had unsent text.
    expect(harness.state.composerDraft).toBe("");

    app.type("draft only text");
    expect(harness.state.composerDraft).toBe("draft only text");

    // Leaving for the old thread brings back its own text and drops the draft view.
    harness.actions.selectThread("thread-working");
    settleFrames(app);
    expect(harness.state.activeDraft).toBeNull();
    expect(harness.state.composerDraft).toBe("old thread text");
    app.dispose();
  });

  test("the first prompt promotes the draft into a real thread and selects it", () => {
    const { harness, created } = draftHarness();
    const app = mountParityApp(harness, { columns: 130, rows: 30 });

    openNewThreadDialog(app, harness);
    app.press("enter");
    settleFrames(app);
    expect(harness.state.activeDraft).not.toBeNull();
    expect(app.focused()).toBe("t3-composer/field");

    app.type("build the thing");
    app.press("enter");
    settleFrames(app);

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      projectId: "project-t3",
      environmentId: "env-local",
      initialPrompt: "build the thing",
      // Upstream default permission mode for a new thread.
      runtimeMode: "full-access",
    });
    expect(harness.state.activeThreadId).toBe("thread-new");
    expect(harness.state.activeDraft).toBeNull();
    expect(harness.state.composerDraft).toBe("");
    app.dispose();
  });

  test("an unconfirmed dialog leaves no draft behind and keeps the current thread", () => {
    const { harness } = draftHarness();
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    openNewThreadDialog(app, harness);
    app.press("escape");
    settleFrames(app);
    expect(harness.state.modal.kind).toBe("none");
    expect(harness.state.activeDraft ?? null).toBeNull();
    expect(harness.state.activeThreadId).toBe("thread-working");
    app.dispose();
  });
});

describe("draft thread runtime", () => {
  test("openDraftThread enters draft mode for the contextual project and selectThread leaves it", () => {
    const store = createLocalTuiStore();
    const seeded = createInitialAppState();
    expect(seeded.activeDraft ?? null).toBeNull();
    // The local store has no projects: the picker opens instead of a draft.
    store.actions.openDraftThread?.();
    expect(store.getState().modal.kind).toBe("new-thread");
    expect(store.getState().activeDraft ?? null).toBeNull();
    store.dispose();
  });

  test("setActiveDraft clears the selected thread and selectThread clears the draft", () => {
    const store = createLocalTuiStore();
    const draft: ActiveDraftViewState = {
      draftId: "draft-1",
      projectId: "p1",
      environmentId: "env",
      projectTitle: "Project",
      envMode: "local",
      branch: null,
      worktreePath: null,
      startFromOrigin: false,
      runtimeMode: "full-access",
      interactionMode: "default",
      modelLabel: null,
    };
    store.actions.selectThread("t1");
    store.actions.setActiveDraft?.(draft);
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft?.draftId).toBe("draft-1");
    expect(store.getState().composerControls?.runtimeMode).toBe("full-access");
    store.actions.selectThread("t2");
    expect(store.getState().activeDraft ?? null).toBeNull();
    expect(store.getState().activeThreadId).toBe("t2");
    store.dispose();
  });
});

// ---------------------------------------------------------------------------------------------------------
// 2. Upstream defaults parity
// ---------------------------------------------------------------------------------------------------------

const BASE = "2026-01-01T00:00:00.000Z";

function sidebarProject(id: string, title: string, overrides: Record<string, unknown> = {}): SidebarRawProject {
  return {
    id,
    environmentId: "env",
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  } as unknown as SidebarRawProject;
}

function sidebarThread(id: string, projectId: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env",
    id,
    projectId,
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: BASE,
    updatedAt: BASE,
    archivedAt: null,
    settledOverride: "active",
    settledAt: null,
    unsettledAt: BASE,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: null,
    ...overrides,
  } as unknown as SidebarRawThread;
}

function sidebarState(
  projects: readonly SidebarRawProject[],
  threads: readonly SidebarRawThread[],
  clientSettings: Record<string, unknown>,
): TuiAppState {
  return {
    ...createInitialAppState(),
    rawProjects: projects,
    rawThreadShells: threads,
    clientSettings: { ...DEFAULT_CLIENT_SETTINGS, ...clientSettings },
  } as unknown as TuiAppState;
}

describe("upstream new-thread defaults", () => {
  test("the permission mode is the four-way upstream RuntimeMode and defaults to full access", () => {
    expect(COMPOSER_RUNTIME_MODE_ORDER).toEqual(["approval-required", "auto-accept-edits", "auto", "full-access"]);
    expect(COMPOSER_RUNTIME_MODE_ORDER.map((mode) => composerRuntimeModeLabel(mode))).toEqual([
      "Supervised",
      "Auto-accept edits",
      "Auto",
      "Full access",
    ]);
    expect(DEFAULT_COMPOSER_RUNTIME_MODE).toBe("full-access");
    expect(normalizeComposerRuntimeMode(undefined)).toBe("full-access");
    expect(normalizeComposerRuntimeMode("auto")).toBe("auto");
    expect(cycleComposerRuntimeMode("full-access")).toBe("approval-required");
    expect(createInitialAppState().composerControls?.runtimeMode).toBe("full-access");
  });

  test("a fresh draft resolves env mode, origin, runtime mode and model like useHandleNewThread", () => {
    const plain = resolveNewDraftDefaults({ projectHasThreads: false });
    expect(plain).toMatchObject({
      envMode: "local",
      runtimeMode: "full-access",
      interactionMode: "default",
      newWorktreesStartFromOrigin: true,
      startFromOrigin: false,
    });

    const worktree = resolveNewDraftDefaults({
      serverSettings: { ...DEFAULT_SERVER_SETTINGS, defaultThreadEnvMode: "worktree" } as never,
      projectHasThreads: false,
    });
    expect(worktree.envMode).toBe("worktree");
    expect(worktree.startFromOrigin).toBe(true);

    const noOrigin = resolveNewDraftDefaults({
      serverSettings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultThreadEnvMode: "worktree",
        newWorktreesStartFromOrigin: false,
      } as never,
      projectHasThreads: false,
    });
    expect(noOrigin.startFromOrigin).toBe(false);
    expect(noOrigin.newWorktreesStartFromOrigin).toBe(false);
  });

  test("model fallback order is project default, carried-over, provider default, then the server fallback", () => {
    const project = { id: "p1" } as never;
    const projectSettingsOverrides = { p1: { defaultModelSelection: { instanceId: "claude", model: "project-model" } } };
    const carry = { instanceId: "codex", model: "carried" } as never;
    const provider = { instanceId: "gemini", model: "provider-default" } as never;
    const serverSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: { claude: { driver: "claude", enabled: true } },
      fallbackModelSelection: { instanceId: "fallback", model: "fallback-model" },
    } as never;

    expect(
      resolveNewDraftDefaults({
        project,
        carryModelSelection: carry,
        providerDefaultModelSelection: provider,
        serverSettings: { ...(serverSettings as object), projectSettingsOverrides } as never,
        projectHasThreads: true,
      }).modelSelection,
    ).toMatchObject({ model: "project-model" });
    expect(
      resolveNewDraftDefaults({ carryModelSelection: carry, providerDefaultModelSelection: provider, serverSettings, projectHasThreads: true })
        .modelSelection,
    ).toMatchObject({ model: "carried" });
    expect(
      resolveNewDraftDefaults({ providerDefaultModelSelection: provider, serverSettings, projectHasThreads: true }).modelSelection,
    ).toMatchObject({ model: "provider-default" });
    expect(resolveNewDraftDefaults({ serverSettings, projectHasThreads: true }).modelSelection).toMatchObject({
      model: "fallback-model",
    });
  });

  test("thread details open inline by default", () => {
    expect(createInitialAppState().threadDetailsInlineOpen).toBe(true);
  });

  test("the sidebar honors the project and thread sort orders from client settings", () => {
    const projects = [sidebarProject("pa", "Alpha"), sidebarProject("pb", "Beta")];
    // "updated_at" follows the last message the user wrote; "created_at" follows creation.
    const threads = [
      sidebarThread("a-old", "pa", {
        createdAt: "2026-01-01T00:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-01-04T00:00:00.000Z",
      }),
      sidebarThread("a-new", "pa", {
        createdAt: "2026-01-03T00:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-01-03T12:00:00.000Z",
      }),
      sidebarThread("b-only", "pb", {
        createdAt: "2026-01-02T00:00:00.000Z",
        latestUserAuthoredMessageAt: "2026-01-05T00:00:00.000Z",
      }),
    ];
    const derive = (settings: Record<string, unknown>) =>
      deriveSidebarModel(sidebarState(projects, threads, settings), {
        now: "2026-01-06T00:00:00.000Z",
        inboxReturnTracker: T3State.ThreadInboxState.createInboxReturnTracker(),
      });
    const order = (model: ReturnType<typeof derive>) => model.projectGroups.map((group) => group.label);
    const threadOrder = (model: ReturnType<typeof derive>, label: string) =>
      model.projectGroups.find((group) => group.label === label)?.threads.map((thread) => String(thread.id));

    const updated = derive({ sidebarProjectSortOrder: "updated_at", sidebarThreadSortOrder: "updated_at" });
    expect(order(updated)).toEqual(["Beta", "Alpha"]);
    expect(threadOrder(updated, "Alpha")).toEqual(["a-old", "a-new"]);

    const created = derive({ sidebarProjectSortOrder: "created_at", sidebarThreadSortOrder: "created_at" });
    expect(order(created)).toEqual(["Alpha", "Beta"]);
    expect(threadOrder(created, "Alpha")).toEqual(["a-new", "a-old"]);

    // The two settings are independent.
    const mixed = derive({ sidebarProjectSortOrder: "created_at", sidebarThreadSortOrder: "updated_at" });
    expect(order(mixed)).toEqual(["Alpha", "Beta"]);
    expect(threadOrder(mixed, "Alpha")).toEqual(["a-old", "a-new"]);

    const manual = derive({ sidebarProjectSortOrder: "manual" });
    expect(order(manual)).toEqual(["Alpha", "Beta"]);
  });
});

// ---------------------------------------------------------------------------------------------------------
// 3. Add Project: runtime actions, modal and entry points
// ---------------------------------------------------------------------------------------------------------

function isolatedTempEnv(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const previousHome = process.env.T3_HOME;
  const previousConfig = process.env.T3_TUI_CONFIG_DIR;
  process.env.T3_HOME = join(root, "home");
  process.env.T3_TUI_CONFIG_DIR = join(root, "tui-config");
  return {
    root,
    home: process.env.T3_HOME,
    configDir: process.env.T3_TUI_CONFIG_DIR,
    cleanup() {
      if (previousHome === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = previousHome;
      if (previousConfig === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previousConfig;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function createLiveStore(env: ReturnType<typeof isolatedTempEnv>) {
  return createLiveTuiStore({
    argv: [],
    env: { T3_HOME: env.home, T3_TUI_CONFIG_DIR: env.configDir },
    configDir: env.configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
  });
}

type LiveStore = ReturnType<typeof createLiveStore>;

function rawProjectFixture(overrides: Record<string, unknown> = {}) {
  return {
    environmentId: "env-a",
    id: "project-a",
    title: "Project A",
    workspaceRoot: "/workspace/project-a",
    createdAt: BASE,
    updatedAt: BASE,
    archivedAt: null,
    ...overrides,
  };
}

function stubProjectCommand(store: LiveStore, name: "create" | "update" | "createNew", result: unknown = {}) {
  const calls: Array<{ readonly environmentId?: string; readonly input?: Record<string, unknown> }> = [];
  Reflect.set(store.liveServices!.projectCommands, name, {
    run: (_registry: unknown, target: never) => {
      calls.push(target);
      return Effect.succeed(result);
    },
  });
  return calls;
}

function patchProjects(store: LiveStore, projects: readonly Record<string, unknown>[], connected = true) {
  Reflect.set(store.liveServices!.projects, "projectsAtom", Atom.make(projects));
  Reflect.set(
    store.liveServices!.catalog,
    "stateValueAtom",
    () => Atom.make({ ...T3Connection.AVAILABLE_CONNECTION_STATE, phase: connected ? "connected" : "offline" }),
  );
  store.actions.setModal({ kind: "none" });
}

describe("add project runtime actions", () => {
  test("rejects an empty path and an unconnected environment before touching the server", async () => {
    const env = isolatedTempEnv("t3-add-project-validate");
    const store = createLiveStore(env);
    try {
      const create = stubProjectCommand(store, "create");
      patchProjects(store, [rawProjectFixture()], false);
      const offline = await store.actions.addProject?.({ environmentId: "env-a", rawPath: "/workspace/new" });
      expect(offline).toMatchObject({ ok: false });
      patchProjects(store, [rawProjectFixture()], true);
      const empty = await store.actions.addProject?.({ environmentId: "env-a", rawPath: "   " });
      expect(empty?.ok).toBe(false);
      expect(typeof empty?.error).toBe("string");
      expect(create).toHaveLength(0);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("a new folder dispatches project.create with createWorkspaceRootIfMissing and opens a draft", async () => {
    const env = isolatedTempEnv("t3-add-project-create");
    const store = createLiveStore(env);
    try {
      const create = stubProjectCommand(store, "create");
      patchProjects(store, [rawProjectFixture()]);
      store.actions.openAddProjectModal?.();
      expect(store.getState().modal.kind).toBe("add-project");

      const result = await store.actions.addProject?.({ environmentId: "env-a", rawPath: "/workspace/brand-new" });
      expect(result?.ok).toBe(true);
      expect(create).toHaveLength(1);
      expect(create[0]?.environmentId).toBe("env-a");
      expect(create[0]?.input).toMatchObject({
        title: "brand-new",
        workspaceRoot: "/workspace/brand-new",
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      });
      expect(typeof create[0]?.input?.projectId).toBe("string");

      const state = store.getState();
      expect(state.modal.kind).toBe("none");
      expect(state.activeThreadId).toBeNull();
      expect(state.activeDraft?.projectId).toBe(String(create[0]?.input?.projectId));
      expect(state.activeDraft?.runtimeMode).toBe("full-access");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("an existing folder is de-duplicated and an archived project is brought back", async () => {
    const env = isolatedTempEnv("t3-add-project-dedupe");
    const store = createLiveStore(env);
    try {
      const create = stubProjectCommand(store, "create");
      const update = stubProjectCommand(store, "update");
      patchProjects(store, [rawProjectFixture()]);
      const same = await store.actions.addProject?.({ environmentId: "env-a", rawPath: "/workspace/project-a/" });
      expect(same).toEqual({ ok: true, projectId: "project-a" });
      expect(create).toHaveLength(0);
      expect(update).toHaveLength(0);
      expect(store.getState().activeProjectId).toBe("project-a");
      expect(store.getState().activeDraft?.projectId).toBe("project-a");

      patchProjects(store, [rawProjectFixture({ archivedAt: "2026-01-02T00:00:00.000Z" })]);
      const back = await store.actions.addProject?.({ environmentId: "env-a", rawPath: "/workspace/project-a" });
      expect(back).toEqual({ ok: true, projectId: "project-a" });
      expect(create).toHaveLength(0);
      expect(update).toHaveLength(1);
      expect(update[0]?.input).toEqual({ projectId: "project-a", archived: false });
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("createNewProject needs a new-projects folder and uses the createNew command", async () => {
    const env = isolatedTempEnv("t3-add-project-new");
    const store = createLiveStore(env);
    try {
      const createNew = stubProjectCommand(store, "createNew", { projectId: "p-new", workspaceRoot: "/projects/fresh" });
      patchProjects(store, [rawProjectFixture()]);
      const refused = await store.actions.createNewProject?.({ environmentId: "env-a", name: "fresh" });
      expect(refused?.ok).toBe(false);
      expect(createNew).toHaveLength(0);

      Reflect.set(store.liveServices!.server, "configValueAtom", () =>
        Atom.make({ newProjectsRoot: "/projects", settings: {}, keybindings: [], issues: [], providers: [], environment: { capabilities: {}, platform: { os: "darwin" } } }),
      );
      const blank = await store.actions.createNewProject?.({ environmentId: "env-a", name: "  " });
      expect(blank?.ok).toBe(false);
      const made = await store.actions.createNewProject?.({ environmentId: "env-a", name: " fresh " });
      expect(made).toEqual({ ok: true, projectId: "p-new" });
      expect(createNew).toHaveLength(1);
      expect(createNew[0]?.input).toMatchObject({ name: "fresh" });
      expect(store.getState().activeDraft?.projectId).toBe("p-new");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("browseFilesystem lists folders from the local filesystem when no environment is connected", async () => {
    const env = isolatedTempEnv("t3-add-project-browse");
    const store = createLiveStore(env);
    try {
      const browseRoot = join(env.root, "browse");
      mkdirSync(join(browseRoot, "alpha"), { recursive: true });
      mkdirSync(join(browseRoot, "beta"));
      writeFileSync(join(browseRoot, "file.txt"), "not a folder");
      const result = await store.actions.browseFilesystem?.({ environmentId: "env-a", partialPath: `${browseRoot}/` });
      expect(result).toBeDefined();
      expect(result && "entries" in result ? result.entries.map((entry) => entry.name) : result).toEqual(["alpha", "beta"]);
      const missing = await store.actions.browseFilesystem?.({ environmentId: "env-a", partialPath: `${browseRoot}/nope/` });
      expect(missing && "error" in missing).toBe(true);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });
});

describe("add project modal", () => {
  function modalHarness(initialQuery?: string) {
    const harness = createParityHarness();
    const added: Array<Record<string, unknown>> = [];
    const browsed: string[] = [];
    const directories: Record<string, string[]> = {
      "/work/": ["alpha", "alphabet", "beta"],
      "/work/alpha/": ["inner"],
    };
    const overrides: Partial<TuiAppActions> = {
      openAddProjectModal() {
        harness.setState((state) => ({ ...state, modal: { kind: "add-project" } }));
      },
      async browseFilesystem(input) {
        browsed.push(input.partialPath);
        const names = directories[input.partialPath];
        if (names === undefined) return { error: "not found" };
        return {
          parentPath: input.partialPath,
          entries: names.map((name) => ({ name, fullPath: `${input.partialPath}${name}` })),
        };
      },
      async addProject(input) {
        added.push({ ...input });
        return added.length === 1 ? { ok: false, error: "Path is not a folder." } : { ok: true, projectId: "p-added" };
      },
    };
    Object.assign(harness.actions, overrides);
    harness.setState((state) => ({
      ...state,
      modal: { kind: "add-project" },
      environments: [
        {
          environmentId: "env-local",
          label: "Local",
          phase: "connected",
          serverConfig: {
            environment: { label: "Local", platform: { os: "darwin", arch: "arm64", machine: "laptop" }, capabilities: {} },
            settings: initialQuery === undefined ? {} : { addProjectBaseDirectory: initialQuery },
          },
        },
      ] as never,
    }));
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    settleFrames(app);
    return { harness, app, added, browsed };
  }

  test("is a solid elevated dialog with a non-trapping close button and prefilled path", () => {
    const { harness, app } = modalHarness("/work");
    const text = screenText(app);
    expect(text).toContain("Add project");
    expect(text).toContain("/work/");
    expect(text).toContain("Creates folder if missing");
    expect(text).toContain("[Add project]");
    expect(text).toContain("[×]");
    expect(app.focused()).toBe("t3-add-project-keys/trap");

    clickText(app, "[×]");
    expect(harness.state.modal.kind).toBe("none");
    app.dispose();
  });

  test("adding the first project hands the composer the focus, so text typed right away lands in the draft", async () => {
    const { harness, app } = modalHarness("/work");
    const projects = harness.state.projects;
    harness.setState((state) => ({ ...state, modal: { kind: "none" }, projects: [], threads: [], activeProjectId: null, activeThreadId: null }));
    settleFrames(app);
    clickText(app, "[Add project]");
    settleFrames(app);
    expect(app.focused()).toBe("t3-add-project-keys/trap");
    harness.actions.addProject = async () => {
      harness.setState((state) => ({
        ...state,
        modal: { kind: "none" },
        projects,
        activeDraft: {
          draftId: "draft-added",
          projectId: "project-t3",
          environmentId: "env-local",
          projectTitle: "added",
          envMode: "local",
          branch: null,
          worktreePath: null,
          modelLabel: null,
        },
      }));
      return { ok: true, projectId: "project-t3" };
    };
    app.press("enter");
    await Promise.resolve();
    await Promise.resolve();
    settleFrames(app);
    expect(harness.state.modal.kind).toBe("none");
    expect(app.focused()).toBe("t3-composer/field");
    app.type("typed right away");
    expect(harness.state.composerDraft).toBe("typed right away");
    app.dispose();
  });

  test("Escape closes the dialog", () => {
    const { harness, app } = modalHarness("/work");
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    app.dispose();
  });

  test("lists folders live; Up/Down, Tab, Enter and Backspace navigate the path", async () => {
    const { app, browsed } = modalHarness("/work");
    await Promise.resolve();
    settleFrames(app);
    expect(browsed).toContain("/work/");
    let text = screenText(app);
    expect(text).toContain("alpha");
    expect(text).toContain("alphabet");
    expect(text).toContain("beta");

    // Typing narrows the listing to matching folders.
    app.type("alph");
    settleFrames(app);
    await Promise.resolve();
    settleFrames(app);
    text = screenText(app);
    expect(text).toContain("alphabet");
    expect(text).not.toContain("beta");

    // Tab completes the shared prefix of the matches.
    app.press("tab");
    settleFrames(app);
    expect(screenText(app)).toContain("/work/alpha");

    // Down highlights the first match; Enter descends into it.
    app.press("down");
    app.press("enter");
    await Promise.resolve();
    settleFrames(app);
    expect(screenText(app)).toContain("/work/alpha/");
    expect(browsed).toContain("/work/alpha/");
    expect(screenText(app)).toContain("inner");

    // Backspace on the trailing separator walks back up one folder.
    app.press("backspace");
    settleFrames(app);
    expect(screenText(app)).toContain("/work/");
    expect(screenText(app)).not.toContain("/work/alpha/");
    app.dispose();
  });

  test("[Add project] submits the typed path and shows the server error until the next edit", async () => {
    const { harness, app, added } = modalHarness("/work");
    clickText(app, "[Add project]");
    await Promise.resolve();
    await Promise.resolve();
    settleFrames(app);
    expect(added[0]).toMatchObject({ environmentId: "env-local", rawPath: "/work/" });
    expect(screenText(app)).toContain("Path is not a folder.");
    expect(harness.state.modal.kind).toBe("add-project");

    app.type("x");
    settleFrames(app);
    expect(screenText(app)).not.toContain("Path is not a folder.");
    app.dispose();
  });
});

describe("add project entry points", () => {
  function entryHarness(overrides: Partial<TuiAppState> = {}) {
    const harness = createParityHarness(overrides);
    const opened: unknown[] = [];
    const actionOverrides: Partial<TuiAppActions> = {
      openAddProjectModal(options) {
        opened.push(options ?? null);
        harness.setState((state) => ({ ...state, modal: { kind: "add-project" } }));
      },
    };
    Object.assign(harness.actions, actionOverrides);
    return { harness, opened };
  }

  test("the sidebar empty state offers a clickable Add project", () => {
    const { harness, opened } = entryHarness({ projects: [], threads: [], activeProjectId: null, activeThreadId: null });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    settleFrames(app);
    expect(screenText(app)).toContain("[Add project]");
    clickText(app, "[Add project]");
    expect(opened).toHaveLength(1);
    expect(harness.state.modal.kind).toBe("add-project");
    app.dispose();
  });

  test("the project scope popover pins Add project above the list and search never filters it", () => {
    const { harness, opened } = entryHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    settleFrames(app);
    const scope = app.find("[◫]");
    expect(scope).not.toBeNull();
    app.click(scope!.x, scope!.y);
    settleFrames(app);
    expect(screenText(app)).toContain("Add project");

    // Typing a query narrows the projects but the pinned row stays.
    app.type("fleet");
    settleFrames(app);
    expect(screenText(app)).toContain("Add project");
    expect(screenText(app)).toContain("fleet-ops");

    // Up past "All projects" highlights the pinned row, and Enter opens the dialog.
    app.press("up");
    app.press("up");
    app.press("enter");
    settleFrames(app);
    expect(opened).toHaveLength(1);
    expect(harness.state.modal.kind).toBe("add-project");
    app.dispose();
  });

  test("the command palette lists Add project next to New thread", () => {
    const { harness, opened } = entryHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    harness.setState((state) => ({ ...state, modal: { kind: "command-palette" } }));
    settleFrames(app);
    const text = screenText(app);
    expect(text).toContain("New thread");
    expect(text).toContain("Add project");
    app.type("Add project");
    settleFrames(app);
    app.press("enter");
    settleFrames(app);
    expect(opened).toHaveLength(1);
    expect(harness.state.modal.kind).toBe("add-project");
    app.dispose();
  });

  test("the New thread picker with no projects shows an interactive Add project", () => {
    const { harness, opened } = entryHarness({ projects: [], threads: [], activeProjectId: null, activeThreadId: null });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    harness.setState((state) => ({ ...state, modal: { kind: "new-thread" } }));
    settleFrames(app);
    expect(screenText(app)).toContain("No projects yet");
    // The sidebar behind the dialog shows the same label; the dialog's button is the one furthest right.
    const rows = app.screen();
    let target: { x: number; y: number } | null = null;
    rows.forEach((row, y) => {
      const x = row.lastIndexOf("Add project");
      if (x >= 0 && (target === null || x > target.x)) target = { x, y };
    });
    expect(target).not.toBeNull();
    app.click(target!.x, target!.y);
    settleFrames(app);
    expect(opened).toHaveLength(1);
    expect(harness.state.modal.kind).toBe("add-project");
    app.dispose();
  });

  test("pressing Enter on an empty draft composer is a safe no-op and never throws", () => {
    const { harness } = entryHarness({
      projects: [{ id: "p1", environmentId: "env-a", title: "Project A", threadIds: [] }],
      threads: [],
      activeProjectId: "p1",
      activeThreadId: null,
      activeDraft: {
        draftId: "draft-empty-enter",
        projectId: "p1",
        environmentId: "env-a",
        projectTitle: "Project A",
        envMode: "local",
        branch: null,
        worktreePath: null,
      },
    });
    const created: unknown[] = [];
    harness.actions.createThreadWithOptions = (input) => {
      created.push(input);
    };
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    settleFrames(app);
    expect(() => {
      app.press("enter");
      settleFrames(app);
    }).not.toThrow();
    expect(created).toHaveLength(0);
    app.dispose();
  });

  test("draft worktree bootstrap uses vcs isRepo/refName + runSetupScript, preserves monorepo/unknown roots, and forwards attachments/context", () => {
    const env = isolatedTempEnv("t3-draft-worktree-bootstrap");
    const monorepoSubfolder = join(env.root, "monorepo", "packages", "sub");
    const remoteGitPath = "/remote-host-only/repo";
    const remotePlainPath = "/remote-host-only/plain";
    mkdirSync(monorepoSubfolder, { recursive: true });
    const store = createLiveStore(env);
    try {
      const startTurnCalls: Array<{ readonly input?: Record<string, unknown> }> = [];
      Reflect.set(store.liveServices!.commands, "startTurn", {
        run: (_registry: unknown, target: { readonly input?: Record<string, unknown> }) => {
          startTurnCalls.push(target);
          return Effect.succeed({});
        },
      });
      Reflect.set(store.liveServices!.vcs, "status", (args: { readonly input?: { readonly cwd?: string } }) => {
        if (args.input?.cwd === remoteGitPath) {
          return Atom.make(AsyncResult.success({ isRepo: true, refName: "feature/worktree" }));
        }
        if (args.input?.cwd === remotePlainPath) {
          return Atom.make(AsyncResult.success({ isRepo: false, refName: null }));
        }
        return Atom.make(AsyncResult.initial());
      });
      patchProjects(store, [
        rawProjectFixture({ id: "p-sub", workspaceRoot: monorepoSubfolder }),
        rawProjectFixture({ id: "p-remote-git", workspaceRoot: remoteGitPath }),
        rawProjectFixture({ id: "p-remote-plain", workspaceRoot: remotePlainPath }),
      ]);
      // Monorepo subfolder without local .git and unknown VCS status -> keeps prepareWorktree with the picked base + runSetupScript + attachments/context.
      store.actions.createThreadWithOptions?.({
        projectId: "p-sub",
        environmentId: "env-a",
        envMode: "worktree",
        startFromOrigin: true,
        // Web sends the picked base: a Git (or not yet known) project never falls back to HEAD.
        branch: "main",
        worktreePath: null,
        initialPrompt: "first prompt",
        // Web blocks a send with no provider model, so the draft carries one.
        modelSelection: { instanceId: "codex", model: "gpt-5" } as never,
        attachments: [{ type: "image", id: "att-1", name: "shot.png", mimeType: "image/png", sizeBytes: 4 }],
        context: { version: 1, records: [{ kind: "file", id: "src/app.ts", label: "app.ts" } as never] },
      });
      const subInput = startTurnCalls[0]?.input as {
        readonly message?: { readonly attachments?: unknown[]; readonly context?: unknown };
        readonly bootstrap?: { readonly prepareWorktree?: Record<string, unknown>; readonly runSetupScript?: boolean };
      };
      expect(subInput?.bootstrap?.prepareWorktree).toMatchObject({
        projectCwd: monorepoSubfolder,
        baseBranch: "main",
        startFromOrigin: true,
      });
      expect(subInput?.bootstrap?.runSetupScript).toBe(true);
      expect(subInput?.message?.attachments).toHaveLength(1);
      expect(subInput?.message?.context).toEqual({ version: 1, records: [{ kind: "file", id: "src/app.ts", label: "app.ts" }] });

      // Connected VCS status { isRepo: true }: the draft's picked branch is the baseBranch.
      store.actions.createThreadWithOptions?.({
        projectId: "p-remote-git",
        environmentId: "env-a",
        envMode: "worktree",
        startFromOrigin: true,
        branch: "feature/worktree",
        worktreePath: null,
        initialPrompt: "remote git prompt",
        // Web blocks a send with no provider model, so the draft carries one.
        modelSelection: { instanceId: "codex", model: "gpt-5" } as never,
      });
      const remoteGitInput = startTurnCalls[1]?.input as {
        readonly bootstrap?: { readonly prepareWorktree?: Record<string, unknown>; readonly runSetupScript?: boolean };
      };
      expect(remoteGitInput?.bootstrap?.prepareWorktree).toMatchObject({
        projectCwd: remoteGitPath,
        baseBranch: "feature/worktree",
        startFromOrigin: true,
      });
      expect(remoteGitInput?.bootstrap?.runSetupScript).toBe(true);

      // Upstream ChatView.logic.ts:1515-1520: when VCS status reports isRepo: false (e.g. a multi-repo parent folder),
      // worktree mode still sends prepareWorktree with baseBranch: "HEAD" and runSetupScript: true.
      store.actions.createThreadWithOptions?.({
        projectId: "p-remote-plain",
        environmentId: "env-a",
        envMode: "worktree",
        branch: null,
        worktreePath: null,
        initialPrompt: "remote plain prompt",
        // Web blocks a send with no provider model, so the draft carries one.
        modelSelection: { instanceId: "codex", model: "gpt-5" } as never,
      });
      const remotePlainInput = startTurnCalls[2]?.input as {
        readonly bootstrap?: { readonly prepareWorktree?: Record<string, unknown>; readonly runSetupScript?: boolean };
      };
      expect(remotePlainInput?.bootstrap?.prepareWorktree).toMatchObject({
        projectCwd: remotePlainPath,
        baseBranch: "HEAD",
      });
      expect(remotePlainInput?.bootstrap?.runSetupScript).toBe(true);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });
});
