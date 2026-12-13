import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { buildUnifiedComposerSuggestions } from "../../src/state/composerProjection.ts";
import { createLocalTuiStore } from "../../src/state/index.ts";
import { collectProviderSkillsAndCommands } from "../../src/state/providerSkills.ts";
import { createLiveTuiStore, type TuiLiveServices } from "../../src/state/runtime.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import { activeEnvironmentId } from "../../src/state/workspaceProjection.ts";
import { issueLocalSessionTokenViaCli } from "../../src/platform/connectivity.ts";
import { DEFAULT_SERVER_SETTINGS, T3Connection, type ServerConfig, type ServerProvider } from "../../src/t3-bridge/index.ts";
import type { T3State } from "../../src/t3-bridge/index.ts";
import { createT3Styles } from "../../src/ui/index.ts";
import { renderWorkspaceView } from "../../src/ui/workspaceViews.ts";
import { createHarness, createUiTestApp, screenText } from "../ui/testUtils.ts";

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

function createIsolatedLiveStore(env: ReturnType<typeof isolatedTempEnv>) {
  return createLiveTuiStore({
    argv: [],
    env: {
      T3_HOME: env.home,
      T3_TUI_CONFIG_DIR: env.configDir,
    },
    configDir: env.configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
  });
}

function shellFixture(): T3State.ModelsState.EnvironmentThreadShell {
  return {
    environmentId: "env-a",
    id: "thread-a",
    projectId: "project-a",
    title: "Live history thread",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    branch: "feature/live",
    worktreePath: "/workspace/project-a",
    modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" },
    runtimeMode: "full-access",
    interactionMode: "default",
    runtime: {
      mode: "sandbox",
      providerInstanceId: "claude-main",
      activityStartedAt: "2026-01-02T00:00:00.000Z",
    },
    lineage: { parentThreadId: "thread-parent" },
    forkedFrom: null,
    latestRun: null,
    providerInstanceHistory: ["codex-main", "claude-main"],
    pendingBackgroundTasks: [{ kind: "subagent" }, { kind: "command" }],
    issues: [{ key: "T3-1" }, { key: "T3-2" }],
    pullRequests: [{
      host: "github.com",
      repository: "owner/repo",
      number: 42,
      url: "https://github.com/owner/repo/pull/42",
      source: "manual",
      linkedAt: "2026-01-01T12:00:00.000Z",
      snapshot: {
        state: "open",
        title: "Live pull request",
        headBranch: "feature/live",
        baseBranch: "main",
        isDraft: false,
        updatedAt: "2026-01-02T00:00:00.000Z",
        syncedAt: "2026-01-02T00:00:00.000Z",
      },
      stack: null,
      watch: null,
    }],
    linkedPullRequest: null,
    branchPullRequest: null,
    activeOrderKey: "active-key",
    pinOrderKey: "pin-key",
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    lastVisitedAt: null,
    archivedAt: null,
    pinnedAt: null,
    tags: [],
  } as unknown as T3State.ModelsState.EnvironmentThreadShell;
}

function patchLiveAtoms(
  services: TuiLiveServices,
  shell: T3State.ModelsState.EnvironmentThreadShell,
) {
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell]));
  // A send needs the `orchestration:operate` scope, as web's `onSend` does.
  Reflect.set(services.session, "sessionStateAtom", () =>
    Atom.make(AsyncResult.success({ authenticated: true, permissions: ["orchestration:operate"] })));
  Reflect.set(services.threadDetails, "historyAtom", () =>
    Atom.make({
      historyCursor: "cursor-1",
      hasMoreHistory: true,
      loading: true,
      error: "history failed",
      expanded: false,
      latestLocalTurnOrdinal: null,
    }),
  );
  Reflect.set(services.terminal, "metadata", () =>
    Atom.make(AsyncResult.success([
      { threadId: shell.id, hasRunningSubprocess: true, status: "running" },
      { threadId: shell.id, hasRunningSubprocess: false, status: "running" },
    ])),
  );
}

/** Tests patch atoms in place; any UI write recomputes the heavy projection (typing deliberately does not). */
function refreshProjection(store: ReturnType<typeof createIsolatedLiveStore>) {
  store.actions.setModal({ kind: "none" });
}

function projectFixture(overrides: Record<string, unknown> = {}) {
  return {
    environmentId: "env-a",
    id: "project-a",
    title: "Project A",
    workspaceRoot: "/workspace/project-a",
    ...overrides,
  };
}

function recordCommand(store: ReturnType<typeof createIsolatedLiveStore>, name: string) {
  const calls: Array<{ readonly environmentId?: string; readonly input?: Record<string, unknown> }> = [];
  Reflect.set(store.liveServices!.commands, name, {
    run: (_registry: unknown, target: never) => {
      calls.push(target);
      return Effect.succeed({});
    },
  });
  return calls;
}

function workspaceProvider(): ServerProvider {
  return {
    instanceId: "claude-main",
    driver: "claude",
    displayName: "Claude",
    enabled: true,
    installed: true,
    status: "ready",
    models: [],
    skills: [{ name: "machine-skill", path: "/machine/SKILL.md", enabled: true }],
    slashCommands: [{ name: "machine-command", description: "Machine command" }],
    workspaceSnapshots: [{
      cwd: "/workspace/project-a",
      checkedAt: "2026-01-01T00:01:00.000Z",
      skills: [{
        name: "project-review",
        displayName: "Project Review",
        description: "Review this workspace",
        path: "/workspace/project-a/.claude/skills/project-review/SKILL.md",
        enabled: true,
      }],
      slashCommands: [{ name: "project-inspect", description: "Inspect this workspace" }],
    }],
  } as unknown as ServerProvider;
}

const usageSummary = {
  sinceDay: "2026-02-01",
  untilDay: "2026-02-07",
  timeZone: "UTC",
  buckets: [
    { day: "2026-02-01", provider: "claude", model: "sonnet", costUsd: 2, records: 2, sessions: 1, totals: { uncachedInputTokens: 700, cachedInputTokens: 300, cacheCreationTokens: 100, outputTokens: 200, reasoningTokens: 0 } },
    { day: "2026-02-02", provider: "codex", model: "gpt-5", costUsd: 1, records: 1, sessions: 1, totals: { uncachedInputTokens: 500, cachedInputTokens: 500, cacheCreationTokens: 0, outputTokens: 100, reasoningTokens: 0 } },
  ],
  sources: [],
  pricing: {},
  scanDurationMs: 1,
};

describe("live provider catalogs, history, details, and usage filter safety", () => {
  test("projects live history state, rich thread metadata, and dispatches loadEarlierHistory", () => {
    const env = isolatedTempEnv("t3-live-history-test");
    const store = createIsolatedLiveStore(env);
    try {
      const shell = shellFixture();
      patchLiveAtoms(store.liveServices!, shell);
      refreshProjection(store);

      const projected = store.getState();
      expect(projected.activeThreadId).toBe("thread-a");
      expect(projected.hasEarlierHistory).toBe(true);
      expect(projected.historyLoading).toBe(true);
      expect(projected.historyError).toBe("history failed");
      const thread = projected.threads.find((entry) => entry.id === "thread-a");
      expect(thread).toMatchObject({
        parentThreadId: "thread-parent",
        runningTerminalCount: 1,
        pullRequestNumber: 42,
        pullRequestState: "open",
        linkedIssueCount: 2,
        runningSubagentCount: 1,
        workingStartedAt: "2026-01-02T00:00:00.000Z",
      });
      expect(thread?.providerStack).toEqual(["codex-main", "claude-main"]);

      const calls: unknown[] = [];
      Reflect.set(store.liveServices!.commands, "loadEarlierHistory", {
        run: (_registry: unknown, target: unknown) => {
          calls.push(target);
          return Effect.succeed({});
        },
      });
      store.actions.loadEarlierHistory?.();
      expect(calls).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a" } }]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("projects workspace provider skills and slash commands for slash and dollar triggers", () => {
    const env = isolatedTempEnv("t3-provider-catalog-test");
    try {
      const provider = workspaceProvider();
      const serverConfig = {
        cwd: "/workspace/project-a",
        providers: [provider],
      } as unknown as ServerConfig;
      const projection = collectProviderSkillsAndCommands({
        serverConfig,
        workspaceCwd: "/workspace/project-a",
        selectedProvider: "claude-main",
        includeLocalFallback: false,
      });
      expect(projection.workspaceCwd).toBe("/workspace/project-a");
      expect(projection.skills).toHaveLength(1);
      expect(projection.skills[0]).toMatchObject({
        name: "project-review",
        provider: "claude-main",
        source: "workspace",
      });
      expect(projection.providerSlashCommands.map((command) => command.name)).toEqual(["project-inspect"]);

      const otherProvider = {
        ...workspaceProvider(),
        instanceId: "codex-main",
        driver: "codex",
        skills: [{ name: "other-skill", path: "/other/SKILL.md", enabled: true }],
        slashCommands: [{ name: "other-command" }],
        workspaceSnapshots: [],
      } as unknown as ServerProvider;
      const pendingProvider = {
        ...provider,
        workspaceSnapshots: provider.workspaceSnapshots?.map((snapshot) => ({
          ...snapshot,
          slashCommandsPending: true,
        })),
      } as unknown as ServerProvider;
      const pendingProjection = collectProviderSkillsAndCommands({
        serverConfig: { ...serverConfig, providers: [otherProvider, pendingProvider] } as unknown as ServerConfig,
        workspaceCwd: "/workspace/project-a",
        selectedProvider: "claude-main",
        includeLocalFallback: false,
      });
      expect(pendingProjection.scanning).toBe(true);
      expect(pendingProjection.skills.map((skill) => skill.name)).toEqual(["project-review"]);
      expect(pendingProjection.providerSlashCommands.map((command) => command.name)).toEqual(["project-inspect"]);

      const shadowedProvider = {
        ...provider,
        workspaceSnapshots: provider.workspaceSnapshots?.map((snapshot) => ({
          ...snapshot,
          slashCommands: [...snapshot.slashCommands, { name: "project-review" }],
        })),
      } as unknown as ServerProvider;
      const shadowedConfig = { ...serverConfig, providers: [shadowedProvider] } as unknown as ServerConfig;
      expect(collectProviderSkillsAndCommands({
        serverConfig: shadowedConfig,
        workspaceCwd: "/workspace/project-a",
        selectedProvider: "claude-main",
        includeLocalFallback: false,
      }).providerSlashCommands.map((command) => command.name)).toEqual(["project-inspect"]);
      expect(collectProviderSkillsAndCommands({
        serverConfig: shadowedConfig,
        workspaceCwd: "/workspace/project-a",
        selectedProvider: "claude-main",
        includeLocalFallback: false,
        showSkillsInSlashMenu: false,
      }).providerSlashCommands.map((command) => command.name)).toEqual(["project-inspect", "project-review"]);

      const slash = buildUnifiedComposerSuggestions({
        trigger: { kind: "slash-command", query: "", rangeStart: 0, rangeEnd: 1 },
        serverConfig,
        selectedProvider: "claude-main",
        workspaceCwd: "/workspace/project-a",
      });
      expect(slash).toContainEqual(expect.objectContaining({
        id: "provider-slash:claude-main:project-inspect",
        type: "provider-slash-command",
      }));
      expect(slash).toContainEqual(expect.objectContaining({
        id: "skill:claude-main:project-review",
        type: "skill",
      }));

      const skills = buildUnifiedComposerSuggestions({
        trigger: { kind: "skill", query: "project", rangeStart: 0, rangeEnd: 8 },
        serverConfig,
        selectedProvider: "claude-main",
        workspaceCwd: "/workspace/project-a",
      });
      expect(skills[0]).toMatchObject({
        id: "skill:claude-main:project-review",
        type: "skill",
        replacement: "$project-review ",
      });
    } finally {
      env.cleanup();
    }
  });

  test("toggles thread details in live and local stores", () => {
    const env = isolatedTempEnv("t3-thread-details-test");
    const live = createIsolatedLiveStore(env);
    const local = createLocalTuiStore();
    try {
      expect(live.getState().threadDetailsOpen).toBe(false);
      const liveToggle = live.actions.toggleThreadDetails;
      expect(liveToggle).toBeDefined();
      liveToggle?.();
      expect(live.getState().threadDetailsOpen).toBe(true);
      liveToggle?.();
      expect(live.getState().threadDetailsOpen).toBe(false);

      expect(local.getState().threadDetailsOpen).toBe(false);
      const localToggle = local.actions.toggleThreadDetails;
      expect(localToggle).toBeDefined();
      localToggle?.();
      expect(local.getState().threadDetailsOpen).toBe(true);
    } finally {
      live.dispose();
      local.dispose();
      env.cleanup();
    }
  });


  test("approval and user-input projections preserve request contracts and exact responses", async () => {
    const env = isolatedTempEnv("t3-request-contract-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, shellFixture());
      Reflect.set(store.liveServices!.session, "sessionStateAtom", () =>
        Atom.make(AsyncResult.success({ authenticated: true, permissions: ["orchestration:operate"] })));
      Reflect.set(store.liveServices!.threadDetails, "pendingRequestsAtom", () => Atom.make({
        approvals: [{
          requestId: "approval-request-1",
          requestKind: "command",
          detail: "Run tests",
          reason: "needs approval",
          responseCapability: "live",
          options: [
            { decision: "acceptForSession", label: "Accept for session" },
            { decision: "decline", label: "Decline" },
          ],
        }],
        userInputs: [{
          requestId: "input-request-1",
          questions: [{
            id: "question-real",
            header: "Question",
            question: "Pick a value",
            options: [{ id: "one", label: "One" }],
            allowCustomAnswer: true,
          }],
        }],
      }));
      refreshProjection(store);
      await Promise.resolve();
      expect(store.getState().pendingApproval).toMatchObject({
        id: "approval-request-1",
        requestId: "approval-request-1",
        requestKind: "command",
        detail: "Run tests",
        reason: "needs approval",
        responseCapability: "live",
      });
      expect(store.getState().pendingApproval?.options?.[0]).toMatchObject({ decision: "acceptForSession" });
      expect(store.getState().pendingUserInput).toMatchObject({
        id: "input-request-1",
        requestId: "input-request-1",
      });
      expect(store.getState().pendingUserInput?.questions?.[0]).toMatchObject({ id: "question-real" });

      const approvalCalls: unknown[] = [];
      const inputCalls: unknown[] = [];
      Reflect.set(store.liveServices!.commands, "respondToApproval", {
        run: (_registry: unknown, target: unknown) => {
          approvalCalls.push(target);
          return Effect.succeed({});
        },
      });
      Reflect.set(store.liveServices!.commands, "respondToUserInput", {
        run: (_registry: unknown, target: unknown) => {
          inputCalls.push(target);
          return Effect.succeed({});
        },
      });
      store.actions.respondApproval("approval-request-1", "acceptForSession");
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.actions.respondUserInput("input-request-1", { "question-real": "chosen" });
      await new Promise((resolve) => setTimeout(resolve, 0));
      store.actions.respondUserInput("input-request-1", { "question-real": ["a", "b"] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(approvalCalls).toEqual([{
        environmentId: "env-a",
        input: { threadId: "thread-a", requestId: "approval-request-1", decision: "acceptForSession" },
      }]);
      expect(inputCalls).toEqual([
        { environmentId: "env-a", input: { threadId: "thread-a", requestId: "input-request-1", answers: { "question-real": "chosen" } } },
        { environmentId: "env-a", input: { threadId: "thread-a", requestId: "input-request-1", answers: { "question-real": ["a", "b"] } } },
      ]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("draft submission carries composer instance, model, runtime mode, and effort options", async () => {
    const env = isolatedTempEnv("t3-draft-submit-contract-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, shellFixture());
      refreshProjection(store);
      const startTurnCalls: unknown[] = [];
      Reflect.set(store.liveServices!.commands, "startTurn", {
        run: (_registry: unknown, target: unknown) => {
          startTurnCalls.push(target);
          return Effect.succeed({});
        },
      });
      Reflect.set(store.liveServices!.commands, "setModelSelection", {
        run: () => Effect.succeed({}),
      });
      recordCommand(store, "setRuntimeMode");
      store.actions.selectProviderModel?.("claude-main", "sonnet");
      store.actions.setEffort?.("high");
      store.actions.setRuntimeMode?.("auto");
      store.actions.updateComposerDraft("ship it");
      // The mode differs from the thread's, so web's pre-send write settles before the turn starts.
      await store.actions.submitComposerPayload?.({ text: "ship it" });
      const target = startTurnCalls[0] as { readonly input?: Record<string, unknown> } | undefined;
      const modelSelection = target?.input?.modelSelection as Record<string, unknown> | undefined;
      expect(modelSelection).toMatchObject({ instanceId: "claude-main", model: "sonnet" });
      expect(modelSelection?.options).toEqual([{ id: "effort", value: "high" }]);
      expect(target?.input?.runtimeMode).toBe("auto");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("6B-3: typing updates composerDraft without recomputing the heavy projection", () => {
    const env = isolatedTempEnv("t3-composer-draft-split-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, shellFixture());
      Reflect.set(store.liveServices!.projects, "projectsAtom", Atom.make([projectFixture()]));
      refreshProjection(store);
      const before = store.getState();
      let emitted = 0;
      const unsubscribe = store.subscribe(() => { emitted += 1; });
      store.actions.updateComposerDraft("typing");
      store.actions.insertComposerText?.(" more");
      unsubscribe();
      const after = store.getState();
      expect(emitted).toBe(2);
      expect(after.composerDraft).toBe("typing more");
      expect(after.projects).toBe(before.projects);
      expect(after.threads).toBe(before.threads);
      expect(after.messages).toBe(before.messages);
      expect(after.rawThreadShells).toBe(before.rawThreadShells);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("6A-3: auto-accept-edits is never escalated to auto and explicit changes still apply", async () => {
    const env = isolatedTempEnv("t3-runtime-mode-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, { ...shellFixture(), runtimeMode: "auto-accept-edits" } as never);
      refreshProjection(store);
      const calls = recordCommand(store, "startTurn");
      recordCommand(store, "setRuntimeMode");
      expect(store.getState().composerControls?.runtimeMode).toBe("auto-accept-edits");
      store.actions.submitComposer("first");
      expect(calls[0]?.input?.runtimeMode).toBe("auto-accept-edits");
      store.actions.setRuntimeMode?.("full-access");
      expect(store.getState().composerControls?.runtimeMode).toBe("full-access");
      await store.actions.submitComposerPayload?.({ text: "second" });
      expect(calls[1]?.input?.runtimeMode).toBe("full-access");
      store.actions.setRuntimeMode?.("auto");
      await store.actions.submitComposerPayload?.({ text: "third" });
      expect(calls[2]?.input?.runtimeMode).toBe("auto");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("6A-4: valueless user-input options submit the trimmed label, never the index", () => {
    const env = isolatedTempEnv("t3-user-input-label-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, shellFixture());
      Reflect.set(store.liveServices!.threadDetails, "pendingRequestsAtom", () => Atom.make({
        userInputs: [{
          requestId: "input-label",
          questions: [{
            id: "q1",
            question: "Proceed?",
            options: [{ label: " Yes " }, { label: "No" }, { id: "explicit", label: "Maybe" }],
          }],
        }],
      }));
      refreshProjection(store);
      const options = store.getState().pendingUserInput?.questions?.[0]?.options ?? [];
      expect(options.map((option) => option.id)).toEqual(["Yes", "No", "explicit"]);
      expect(options[0]?.label).toBe(" Yes ");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("6A-5: workspaceProjection.activeEnvironmentId honors state.activeEnvironmentId first", () => {
    const base = createLocalTuiStore().getState();
    const state = {
      ...base,
      activeEnvironmentId: "env-selected",
      threads: [{ id: "t", environmentId: "env-thread", projectId: "p", title: "t" }],
      activeThreadId: "t",
    } as unknown as typeof base;
    expect(activeEnvironmentId(state)).toBe("env-selected");
    expect(activeEnvironmentId({ ...state, activeEnvironmentId: null })).toBe("env-thread");
  });

  test("6A-1/2: draft controls (including effort) win over the active thread and survive promotion", () => {
    const env = isolatedTempEnv("t3-draft-promotion-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, { ...shellFixture(), runtimeMode: "approval-required" } as never);
      Reflect.set(store.liveServices!.projects, "projectsAtom", Atom.make([projectFixture()]));
      refreshProjection(store);
      const setSelectionCalls = recordCommand(store, "setModelSelection");
      const startTurnCalls = recordCommand(store, "startTurn");
      const createCalls = recordCommand(store, "create");

      store.liveServices!.setActiveDraft({
        draftId: "draft-1",
        projectId: "project-a",
        environmentId: "env-a",
        modelSelection: { instanceId: "codex-main", model: "gpt-5", options: [{ id: "effort", value: "low" }] } as never,
        runtimeMode: "auto-accept-edits",
        interactionMode: "plan",
      });
      expect(store.getState().activeDraftThreadId).toBe("draft-1");
      expect(store.getState().composerControls).toMatchObject({
        provider: "codex-main",
        model: "gpt-5",
        effort: "low",
        interactionMode: "plan",
      });

      store.actions.setEffort?.("high");
      store.actions.selectProviderModel?.("codex-main", "gpt-5-mini");
      expect(setSelectionCalls).toHaveLength(0);
      expect(store.getState().composerControls).toMatchObject({ provider: "codex-main", model: "gpt-5-mini", effort: "high" });

      store.actions.createThreadWithOptions?.({
        projectId: "project-a",
        environmentId: "env-a",
        initialPrompt: "hello",
        runtimeMode: "full-access",
      });
      store.liveServices!.setActiveDraft(null);
      expect(createCalls).toHaveLength(0);
      const bootstrap = (startTurnCalls[0]?.input?.bootstrap as { readonly createThread: Record<string, unknown> }).createThread;
      expect(bootstrap.modelSelection).toEqual({
        instanceId: "codex-main",
        model: "gpt-5-mini",
        options: [{ id: "effort", value: "high" }],
      });
      expect(bootstrap.runtimeMode).toBe("auto-accept-edits");
      // Web's draft send always bootstraps with DEFAULT_INTERACTION_MODE (its composer has no plan toggle).
      expect(bootstrap.interactionMode).toBe("default");
      expect(startTurnCalls[0]?.input?.runtimeMode).toBe("auto-accept-edits");

      // Promoting a draft navigates to the newly created thread; returning to thread-a restores its controls.
      expect(store.getState().activeDraftThreadId).toBeNull();
      expect(store.getState().activeThreadId).not.toBe("thread-a");
      store.actions.selectThread("thread-a");
      expect(store.getState().composerControls).toMatchObject({ provider: "claude-main", runtimeMode: "approval-required" });
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("6B-4: active thread provider wins over a selection made in a different thread", async () => {
    const env = isolatedTempEnv("t3-provider-priority-test");
    const store = createIsolatedLiveStore(env);
    try {
      const other = {
        ...shellFixture(),
        id: "thread-b",
        modelSelection: { instanceId: "codex-main", model: "gpt-5" },
      } as unknown as T3State.ModelsState.EnvironmentThreadShell;
      patchLiveAtoms(store.liveServices!, shellFixture());
      Reflect.set(store.liveServices!.threads, "navigationThreadShellsAtom", Atom.make([shellFixture(), other]));
      refreshProjection(store);
      const calls = recordCommand(store, "startTurn");
      recordCommand(store, "setModelSelection");
      store.actions.selectThread("thread-a");
      store.actions.selectProviderModel?.("claude-main", "opus");
      await store.actions.submitComposerPayload?.({ text: "explicit" });
      expect(calls[0]?.input?.modelSelection).toMatchObject({ instanceId: "claude-main", model: "opus" });
      store.actions.selectThread("thread-b");
      await store.actions.submitComposerPayload?.({ text: "other thread" });
      expect(calls[1]?.input?.modelSelection).toMatchObject({ instanceId: "codex-main", model: "gpt-5" });
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("6B-6/7/8: browse anchors at the worktree, projectIcon normalizes, badges come from option descriptors", () => {
    const env = isolatedTempEnv("t3-projection-normalization-test");
    const store = createIsolatedLiveStore(env);
    try {
      patchLiveAtoms(store.liveServices!, shellFixture());
      Reflect.set(store.liveServices!.projects, "projectsAtom", Atom.make([
        projectFixture({ workspaceRoot: "/workspace/project-root", projectIcon: { kind: "emoji", emoji: "🚀", color: "red" } }),
      ]));
      Reflect.set(store.liveServices!.catalog, "catalogValueAtom", Atom.make({
        isReady: true,
        entries: new Map([["env-a", { enabled: true }]]),
      }));
      Reflect.set(store.liveServices!.server, "configValueAtom", () => Atom.make({
        cwd: "/workspace/project-a",
        environment: { label: "env", serverVersion: "3.0.0", capabilities: {} },
        settings: {},
        keybindings: [],
        issues: [],
        providers: [{
          instanceId: "claude-main",
          driver: "claude",
          displayName: "Claude",
          enabled: true,
          installed: true,
          status: "ready",
          models: [{
            slug: "sonnet",
            name: "Sonnet",
            capabilities: { optionDescriptors: [{ id: "effort", label: "Reasoning", type: "select", options: [{ id: "low" }, { id: "high" }] }] },
          }],
        }],
      }));
      const browseInputs: Array<Record<string, unknown>> = [];
      Reflect.set(store.liveServices!.filesystem, "browse", (target: { readonly input: Record<string, unknown> }) => {
        browseInputs.push(target.input);
        return Atom.make(AsyncResult.success({ entries: [{ name: "a.ts", fullPath: "/workspace/project-a/a.ts" }] }));
      });
      refreshProjection(store);
      const state = store.getState();
      expect(browseInputs.at(-1)?.cwd).toBe("/workspace/project-a");
      expect(state.workspaceFiles).toEqual(["a.ts"]);
      expect(state.projects[0]?.projectIcon).toEqual({ kind: "emoji", value: "🚀", color: "red" });
      const model = state.settings.providerModels?.find((entry) => entry.model === "sonnet");
      expect(model?.capabilityBadges).toEqual(["Reasoning"]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("the composer picker omits disabled providers and applies hidden-model and ordering preferences", () => {
    const env = isolatedTempEnv("t3-picker-visibility-test");
    const store = createIsolatedLiveStore(env);
    try {
      const model = (slug: string, overrides: Record<string, unknown> = {}) => ({
        slug,
        name: slug,
        isCustom: false,
        capabilities: null,
        ...overrides,
      });
      Reflect.set(store.liveServices!.server, "configValueAtom", () => Atom.make({
        cwd: "/workspace/project-a",
        environment: { label: "env", serverVersion: "3.0.0", capabilities: {} },
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            codex: { driver: "codex", enabled: true, config: { customModels: [{ slug: "custom", name: "custom" }] } },
            fx: { driver: "fx", enabled: false, config: {} },
          },
          providerModelPreferences: {
            codex: { hiddenModels: ["hidden"], modelOrder: ["zeta", "alpha"] },
          },
        },
        keybindings: [],
        issues: [],
        providers: [
          {
            instanceId: "fx",
            driver: "fx",
            displayName: "fx",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models: [model("fx-alpha")],
          },
          {
            instanceId: "codex",
            driver: "codex",
            displayName: "Codex",
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            models: [model("alpha"), model("hidden"), model("zeta"), model("custom", { isCustom: true })],
          },
        ],
      }));
      Reflect.set(store.liveServices!.projects, "projectsAtom", Atom.make([projectFixture()]));
      refreshProjection(store);
      const rows = store.getState().settings.providerModels ?? [];
      expect(rows.filter((entry) => entry.provider === "fx")).toEqual([]);
      expect(rows.filter((entry) => entry.provider === "codex").map((entry) => entry.model)).toEqual(["zeta", "alpha", "custom"]);
      expect(rows.every((entry) => entry.pickerReady !== false)).toBe(true);

      store.actions.createThread("project-a");
      expect(store.getState().composerControls).toMatchObject({ provider: "codex", model: "zeta" });
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("a scoped settings save calls server.updateSettings on each connected environment and reports failures as a notice", async () => {
    const env = isolatedTempEnv("t3-settings-scoped-write-test");
    const store = createIsolatedLiveStore(env);
    try {
      const configFor = (label: string) => ({
        environment: { label, serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "server" } },
        settings: DEFAULT_SERVER_SETTINGS,
        keybindings: [],
        issues: [],
        providers: [],
      });
      const configs: Record<string, ReturnType<typeof configFor>> = { "env-a": configFor("Laptop"), "env-b": configFor("Server") };
      Reflect.set(store.liveServices!.catalog, "catalogValueAtom", Atom.make({
        isReady: true,
        entries: new Map([["env-a", { enabled: true }], ["env-b", { enabled: true }]]),
      }));
      Reflect.set(store.liveServices!.catalog, "stateValueAtom", () =>
        Atom.make({ ...T3Connection.AVAILABLE_CONNECTION_STATE, phase: "connected" }));
      Reflect.set(store.liveServices!.server, "configValueAtom", (environmentId: string) => Atom.make(configs[environmentId] ?? null));
      Reflect.set(store.liveServices!.session, "sessionStateAtom", () =>
        Atom.make(AsyncResult.success({ authenticated: true, permissions: ["settings:write"] })));
      const requests: unknown[] = [];
      Reflect.set(store.liveServices!.server, "updateSettings", {
        run: (_registry: unknown, request: { readonly environmentId: string; readonly input: { readonly patch: Record<string, unknown> } }) => {
          requests.push(request);
          return request.environmentId === "env-b"
            ? Effect.fail(new Error("rpc failed"))
            : Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...request.input.patch });
        },
      });
      refreshProjection(store);
      expect(store.getState().environments?.map((environment) => environment.settingsWriteAllowed)).toEqual([true, true]);

      await store.actions.updateScopedSettings?.({ branchNamePrefix: "feature" });
      expect(requests).toEqual([
        { environmentId: "env-a", input: { patch: { branchNamePrefix: "feature" } } },
        { environmentId: "env-b", input: { patch: { branchNamePrefix: "feature" } } },
      ]);
      const notice = store.getState().settingsNotice;
      expect(notice?.title).toBe("Setting saved on some environments");
      expect(notice?.description).toContain("rpc failed");
      expect(notice?.description).toContain("Saved on Laptop.");
      // The saved value shows until the config stream echoes it; the failed write is dropped.
      expect(store.getState().pendingScopedWrites?.map((write) => [String(write.environmentId), write.patch as Record<string, unknown>])).toEqual([
        ["env-a", { branchNamePrefix: "feature" }],
      ]);
      expect(settingsScopeContextOf(store.getState(), "scoped").targets.map((target) => [String(target.environmentId), target.settings.branchNamePrefix])).toEqual([
        ["env-a", "feature"],
        ["env-b", DEFAULT_SERVER_SETTINGS.branchNamePrefix],
      ]);
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("a project scope save writes that project's override on its environment, not the environment default", async () => {
    const env = isolatedTempEnv("t3-settings-project-scope-test");
    const store = createIsolatedLiveStore(env);
    try {
      const config = {
        environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "server" } },
        settings: DEFAULT_SERVER_SETTINGS,
        keybindings: [],
        issues: [],
        providers: [],
      };
      Reflect.set(store.liveServices!.catalog, "catalogValueAtom", Atom.make({ isReady: true, entries: new Map([["env-a", { enabled: true }]]) }));
      Reflect.set(store.liveServices!.catalog, "stateValueAtom", () =>
        Atom.make({ ...T3Connection.AVAILABLE_CONNECTION_STATE, phase: "connected" }));
      Reflect.set(store.liveServices!.server, "configValueAtom", () => Atom.make(config));
      Reflect.set(store.liveServices!.session, "sessionStateAtom", () =>
        Atom.make(AsyncResult.success({ authenticated: true, permissions: ["settings:write"] })));
      Reflect.set(store.liveServices!.projects, "projectsAtom", Atom.make([projectFixture()]));
      const requests: unknown[] = [];
      Reflect.set(store.liveServices!.server, "updateSettings", {
        run: (_registry: unknown, request: { readonly input: { readonly patch: Record<string, unknown> } }) => {
          requests.push(request);
          return Effect.succeed({ ...DEFAULT_SERVER_SETTINGS, ...request.input.patch });
        },
      });
      refreshProjection(store);
      const [group] = settingsScopeContextOf(store.getState(), "scoped").groups;
      store.actions.selectSettingsScope?.({ project: group!.projectKey });
      expect(settingsScopeContextOf(store.getState(), "scoped").scope.kind).toBe("project");

      await store.actions.updateScopedSettings?.({ branchNamePrefix: "feature" });
      expect(requests).toEqual([
        { environmentId: "env-a", input: { patch: { projectSettingsOverrides: { "project-a": { branchNamePrefix: "feature" } } } } },
      ]);
      expect(settingsScopeContextOf(store.getState(), "scoped").target?.settings.branchNamePrefix).toBe("feature");
    } finally {
      store.dispose();
      env.cleanup();
    }
  });

  test("connected empty server catalog never scans local provider skill directories", () => {
    const env = isolatedTempEnv("t3-provider-skills-offline-test");
    try {
      const skillDir = join(env.root, "skills", "local-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), "---\nname: local-skill\ndescription: Local only\n---\nbody\n");
      const emptyServerConfig = {
        cwd: env.root,
        providers: [{
          instanceId: "claude-main",
          driver: "claude",
          enabled: true,
          installed: true,
          status: "ready",
          models: [],
          skills: [],
          slashCommands: [],
          workspaceSnapshots: [],
        }],
      } as unknown as ServerConfig;
      const connected = collectProviderSkillsAndCommands({
        serverConfig: emptyServerConfig,
        workspaceCwd: env.root,
        selectedProvider: "claude-main",
        localSkillDirectories: [join(env.root, "skills")],
      });
      expect(connected.skills).toEqual([]);
      const offline = collectProviderSkillsAndCommands({
        workspaceCwd: env.root,
        includeLocalFallback: true,
        localSkillDirectories: [join(env.root, "skills")],
      });
      expect(offline.skills.map((skill) => skill.name)).toContain("local-skill");
    } finally {
      env.cleanup();
    }
  });

  test("local token issuance is disabled by kill-switch and autoIssueLocalToken false", () => {
    const env = isolatedTempEnv("t3-token-safety-test");
    const previous = process.env.T3_TUI_NO_AUTO_ISSUE_TOKEN;
    process.env.T3_TUI_NO_AUTO_ISSUE_TOKEN = "1";
    try {
      expect(issueLocalSessionTokenViaCli(env.home)).toBeNull();
      const store = createIsolatedLiveStore(env);
      try {
        expect(store.getState().connection.phase).not.toBe("connected");
      } finally {
        store.dispose();
      }
    } finally {
      if (previous === undefined) delete process.env.T3_TUI_NO_AUTO_ISSUE_TOKEN;
      else process.env.T3_TUI_NO_AUTO_ISSUE_TOKEN = previous;
      env.cleanup();
    }
  });

  test("usage model row filtering and clearing stay local and never write server settings", () => {
    const env = isolatedTempEnv("t3-usage-filter-test");
    try {
      const harness = createHarness({ activeView: "usage", usageSummary } as never);
      const patches: unknown[] = [];
      const clearCalls: unknown[] = [];
      harness.actions.updateScopedSettings = (patch) => {
        patches.push(patch);
        return Promise.resolve();
      };
      harness.actions.clearUsageModelFilter = () => {
        clearCalls.push(true);
      };
      const app = createUiTestApp(harness, {
        columns: 110,
        rows: 34,
        renderOptions: {
          renderWorkspaceView: (frame, rect, state, actions) =>
            renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame)),
        },
      });

      const row = app.find("sonnet");
      expect(row).not.toBeNull();
      app.click(row!.x, row!.y);
      expect(patches).toEqual([]);
      expect(screenText(app)).toContain("model: claude/sonnet");
      expect(screenText(app)).not.toContain("gpt-5");

      const clear = app.find("×");
      expect(clear).not.toBeNull();
      app.click(clear!.x, clear!.y);
      expect(patches).toEqual([]);
      expect(clearCalls).toHaveLength(1);
      expect(screenText(app)).not.toContain("model: claude/sonnet");
      expect(screenText(app)).toContain("gpt-5");

      const store = createIsolatedLiveStore(env);
      try {
        const settingsCalls: unknown[] = [];
        Reflect.set(store.liveServices!.server, "updateSettings", {
          run: (_registry: unknown, target: unknown) => {
            settingsCalls.push(target);
            return Effect.succeed({});
          },
        });
        store.actions.clearUsageModelFilter?.();
        expect(settingsCalls).toEqual([]);
      } finally {
        store.dispose();
      }
    } finally {
      env.cleanup();
    }
  });
});
