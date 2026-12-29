/**
 * The composer's branch toolbar through the real runtime (`createLiveTuiStore`) with recorded commands.
 * Web's call sites are in `BranchToolbarBranchSelector.tsx` (`selectBranch`, `createRef`, `setThreadBranch`,
 * `handleOpenChange`), `BranchToolbar.tsx` (`onUsePreviousWorktree`), `useComposerSelection.ts`
 * (`onEnvModeChange`, `onStartFromOriginChange`), `useDraftEnvironmentRouting.ts` (`onEnvironmentChange`),
 * `useEnvironmentPin.ts` (`setPinned`) and `useComposerSend.ts` (the `prepareWorktree` bootstrap).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { invokeTuiKeybindingCommand } from "../../src/platform/keybindingHandlers.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const identity = {
  canonicalKey: "github.com/acme/repo",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" },
  displayName: "acme/repo",
  name: "repo",
};

const project = (environmentId: string, id: string, workspaceRoot: string) => ({
  environmentId, id, title: "repo", workspaceRoot, repositoryIdentity: identity, defaultModelSelection: null, scripts: [],
  createdAt: BASE, updatedAt: BASE,
});

const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: "main", worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "default",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});

const config = (label: string, capabilities: Record<string, unknown> = {}) => ({
  environment: { label, serverVersion: "3.0.0", capabilities, platform: { os: "linux", arch: "x64", machine: label } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
});

const ref = (name: string, extra: Record<string, unknown> = {}) => ({
  name, current: false, isDefault: false, isRemote: false, worktreePath: null, ...extra,
});

const FIRST_PAGE = {
  refs: [ref("main", { current: true, isDefault: true }), ref("feature/x"), ref("origin/feature/y", { isRemote: true, remoteName: "origin" })],
  isRepo: true, hasPrimaryRemote: true, nextCursor: 3, totalCount: 4,
};
const SECOND_PAGE = { refs: [ref("zeta")], isRepo: true, hasPrimaryRemote: true, nextCursor: null, totalCount: 4 };

const settle = async () => {
  for (let tick = 0; tick < 6; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

interface Options {
  readonly permissions?: readonly string[];
  readonly threads?: readonly Record<string, unknown>[];
  readonly pinned?: readonly string[];
  readonly status?: Record<string, unknown>;
  readonly capabilities?: Record<string, unknown>;
  readonly page?: (input: any) => typeof FIRST_PAGE | typeof SECOND_PAGE;
}

function mounted(options: Options = {}) {
  live = isolatedLiveStore("t3-branch-toolbar");
  const { store, services } = live;
  connectEnvironments(
    services,
    { "env-a": config("Laptop", options.capabilities), "env-b": config("Studio") },
    options.permissions ?? ["orchestration:operate", "source-control:write"],
  );
  Reflect.set(services.projects, "projectsAtom", Atom.make([project("env-a", "p-a", "/work/repo"), project("env-b", "p-b", "/srv/repo")] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make((options.threads ?? [shell("t1")]) as never));
  Reflect.set(services.vcs, "status", () =>
    Atom.make(AsyncResult.success(options.status ?? { isRepo: true, refName: "main", workingTree: { rootPath: "/work/repo" } })) as never,
  );
  const listed: any[] = [];
  Reflect.set(services.vcs, "listRefs", (target: { readonly environmentId: string; readonly input: any }) => {
    listed.push(target);
    const page = options.page?.(target.input) ?? (target.input.cursor === undefined ? FIRST_PAGE : SECOND_PAGE);
    return Atom.make(AsyncResult.success(page)) as never;
  });
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  const record = (target: object, command: string, reply?: (request: any) => Effect.Effect<unknown, unknown>) =>
    recordCommand(target, command, (request) => {
      calls.push({ command, request });
      return reply?.(request) ?? Effect.succeed(undefined);
    });
  record(services.vcs, "refreshLocalStatusForPicker");
  record(services.vcs, "switchRef", (request) => Effect.succeed({ refName: request.input.refName.replace(/^origin\//, "") }));
  record(services.vcs, "createRef", (request) => Effect.succeed({ refName: request.input.refName }));
  record(services.vcs, "readRefs", () => Effect.succeed({ refs: [], isRepo: true, hasPrimaryRemote: true, nextCursor: null, totalCount: 0 }));
  record(services.commands, "updateMetadata");
  record(services.commands, "stopSession");
  record(services.environmentCatalog, "setPinned");
  refreshProjection(store);
  return { store, services, calls, listed, record };
}

function mountedThread(options: Options = {}) {
  const context = mounted(options);
  context.store.actions.selectThread("t1");
  return context;
}

const DRAFT: {
  draftId: string; projectId: string; environmentId: string; projectTitle: string; workspaceRoot: string;
  envMode: "local" | "worktree"; branch: string | null; worktreePath: string | null; startFromOrigin: boolean;
} = {
  draftId: "d1", projectId: "p-a", environmentId: "env-a", projectTitle: "repo", workspaceRoot: "/work/repo",
  envMode: "local", branch: null, worktreePath: null, startFromOrigin: false,
};
function mountedDraft(options: Options = {}, draft: Partial<typeof DRAFT> = {}) {
  const context = mounted(options);
  context.store.actions.setActiveDraft?.({ ...DRAFT, ...draft });
  return context;
}

const picker = (store: ReturnType<typeof mounted>["store"]) => store.getState().branchToolbarPicker!;
const values = (store: ReturnType<typeof mounted>["store"]) => picker(store).items.map((item) => item.value);
const commandsOf = (calls: ReturnType<typeof mounted>["calls"]) => calls.map((call) => call.command);

describe("the branch picker lists refs through vcs.listRefs (BranchToolbarBranchSelector `usePaginatedBranches`)", () => {
  test("opening refreshes the checkout's status and lists the first page", () => {
    const { store, calls, listed } = mountedThread();
    expect(store.actions.branchToolbar!.open("branch")).toBe(true);
    expect(store.getState().modal.kind).toBe("branch-toolbar");
    expect(calls).toEqual([{ command: "refreshLocalStatusForPicker", request: { environmentId: "env-a", input: { cwd: "/work/repo" } } }]);
    expect(listed.at(-1)).toEqual({ environmentId: "env-a", input: { cwd: "/work/repo", limit: 100 } });
    expect(values(store)).toEqual(["main", "feature/x", "origin/feature/y"]);
    expect(picker(store).status).toBe("Showing 3 of 4 refs");
    expect(picker(store).items.map((item) => item.detail)).toEqual(["current", null, "remote"]);
    expect(picker(store).items[0]!.selected).toBe(true);
  });

  test("a search sends the query to the server and scrolls back to a fresh first page", () => {
    const { store, listed } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("feat");
    expect(listed.at(-1)).toEqual({ environmentId: "env-a", input: { cwd: "/work/repo", query: "feat", limit: 100 } });
    expect(picker(store).query).toBe("feat");
  });

  test("a query with spaces is sanitized for the server (refs cannot contain spaces)", () => {
    const { store, listed } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("new feature");
    expect(listed.at(-1)!.input.query).toBe("new-feature");
  });

  test("the end of the list loads the next page by cursor, once", () => {
    const { store, listed } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.loadMore();
    store.actions.branchToolbar!.loadMore();
    expect(listed.filter((target) => target.input.cursor === 3)).toHaveLength(1);
    expect(listed.at(-1)).toEqual({ environmentId: "env-a", input: { cwd: "/work/repo", cursor: 3, limit: 100 } });
    expect(values(store)).toEqual(["main", "feature/x", "origin/feature/y", "zeta"]);
    expect(picker(store).hasNextPage).toBe(false);
  });

  test("a name that matches no ref offers Create new ref", () => {
    const { store } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("brand new");
    expect(picker(store).items.map((item) => item.label)).toContain('Create new ref "brand-new"');
  });

  test("Create is not offered without source-control:write", () => {
    const { store } = mountedThread({ permissions: ["orchestration:operate"] });
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("brand new");
    expect(picker(store).items.some((item) => item.kind === "create")).toBe(false);
  });
});

describe("the picker's loading texts (BranchPicker `ComboboxEmpty`)", () => {
  test("the first page reads Loading refs... in the empty list, not as a status line", () => {
    const { store } = mountedThread();
    Reflect.set(store.liveServices!.vcs, "listRefs", () => Atom.make(AsyncResult.initial(true)) as never);
    store.actions.branchToolbar!.open("branch");
    expect(picker(store).emptyText).toBe("Loading refs...");
    expect(picker(store).status).toBeNull();
  });
});

describe("choosing a ref on a started thread (selectBranch → vcs.switchRef → thread.metadata.update)", () => {
  test("a local branch is checked out in the thread's checkout, then written to the thread", async () => {
    const { store, calls } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("feature/x");
    await settle();
    expect(calls).toEqual([
      { command: "switchRef", request: { environmentId: "env-a", input: { cwd: "/work/repo", refName: "feature/x" } } },
      { command: "updateMetadata", request: { environmentId: "env-a", input: { threadId: "t1", branch: "feature/x", worktreePath: null } } },
    ]);
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().branchToolbarPicker).toBeNull();
  });

  test("a remote ref is checked out by its remote name and the thread gets the local branch the server reports", async () => {
    const { store, calls } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("origin/feature/y");
    await settle();
    expect(calls[0]).toEqual({ command: "switchRef", request: { environmentId: "env-a", input: { cwd: "/work/repo", refName: "origin/feature/y" } } });
    expect(calls[1]!.request.input).toEqual({ threadId: "t1", branch: "feature/y", worktreePath: null });
  });

  test("a failed checkout writes nothing to the thread and says why", async () => {
    const { store, calls, record } = mountedThread();
    record(store.liveServices!.vcs, "switchRef", () => Effect.fail(new Error("local changes would be overwritten")));
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("feature/x");
    await settle();
    expect(commandsOf(calls)).toEqual(["switchRef"]);
    expect(store.getState().statusMessage).toContain("Failed to switch ref.");
    expect(store.getState().statusMessage).toContain("local changes would be overwritten");
  });

  test("a ref checked out in another worktree moves the thread there, after Git confirms it, without stopping its session", async () => {
    const { store, calls, record } = mountedThread({
      threads: [shell("t1", { runtime: { status: "idle", activeRunId: null, providerInstanceId: "codex" } })],
      page: () => ({ ...FIRST_PAGE, refs: [ref("main", { current: true }), ref("wt-branch", { worktreePath: "/work/repo-wt" })] }),
    });
    record(store.liveServices!.vcs, "readRefs", () => Effect.succeed({ refs: [ref("wt-branch", { current: true, worktreePath: "/work/repo-wt" })], isRepo: true, hasPrimaryRemote: true, nextCursor: null, totalCount: 1 }));
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("wt-branch");
    await settle();
    expect(calls.map((call) => call.command)).toEqual(["readRefs", "updateMetadata"]);
    expect(calls[0]!.request.input).toEqual({ cwd: "/work/repo-wt", query: "wt-branch", refKind: "local", limit: 1 });
    expect(calls[1]!.request.input).toEqual({ threadId: "t1", branch: "wt-branch", worktreePath: "/work/repo-wt" });
  });

  const fromWorktree = () =>
    mountedThread({
      threads: [shell("t1", { branch: "feat/wt", worktreePath: "/work/repo-wt" })],
      status: { isRepo: true, refName: "feat/wt", workingTree: { rootPath: "/work/repo-wt" } },
    });
  const toRoot = { command: "updateMetadata", request: { environmentId: "env-a", input: { threadId: "t1", branch: "main", worktreePath: null } } };
  const checkoutMain = { command: "switchRef", request: { environmentId: "env-a", input: { cwd: "/work/repo", refName: "main" } } };

  test("a pick that moves the thread writes the thread before Git changes the shared checkout", async () => {
    const { store, calls } = fromWorktree();
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("main");
    await settle();
    expect(calls).toEqual([toRoot, checkoutMain]);
  });

  test("a refused move leaves Git untouched and says why", async () => {
    const { store, calls, record } = fromWorktree();
    record(store.liveServices!.commands, "updateMetadata", () => Effect.fail(new Error("background work is still running")));
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("main");
    await settle();
    expect(commandsOf(calls)).toEqual(["updateMetadata"]);
    expect(store.getState().statusMessage).toBe("Failed to switch ref. background work is still running");
  });

  test("a checkout that fails after the move puts the thread back", async () => {
    const { store, calls, record } = fromWorktree();
    record(store.liveServices!.vcs, "switchRef", () => Effect.fail(new Error("local changes would be overwritten")));
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("main");
    await settle();
    expect(calls).toEqual([
      toRoot,
      { command: "switchRef", request: expect.anything() },
      { command: "updateMetadata", request: { environmentId: "env-a", input: { threadId: "t1", branch: "feat/wt", worktreePath: "/work/repo-wt", expectedBranch: "main" } } },
    ]);
    expect(store.getState().statusMessage).toContain("local changes would be overwritten");
  });

  test("a thread.metadata.update that fails after a checkout says so", async () => {
    const { store, record } = mountedThread();
    record(store.liveServices!.commands, "updateMetadata", () => Effect.fail(new Error("thread is gone")));
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.select("feature/x");
    await settle();
    expect(store.getState().statusMessage).toBe("Failed to switch ref. thread is gone");
  });

  test("a running turn blocks a worktree change: the ref is disabled with web's notice", () => {
    const { store } = mountedThread({
      threads: [shell("t1", { runtime: { status: "running", activeRunId: "run-1", providerInstanceId: "codex" } })],
      page: () => ({ ...FIRST_PAGE, refs: [ref("main", { current: true }), ref("wt-branch", { worktreePath: "/work/repo-wt" })] }),
    });
    store.actions.branchToolbar!.open("branch");
    expect(picker(store).items.find((item) => item.value === "wt-branch")!.disabled).toBe(true);
    expect(picker(store).notice).toBe("Stop the current turn to switch worktrees.");
  });

  test("without source-control:write a plain checkout is not offered: the refs are disabled and nothing is sent", async () => {
    const { store, calls } = mountedThread({ permissions: ["orchestration:operate"] });
    store.actions.branchToolbar!.open("branch");
    expect(picker(store).items.every((item) => item.disabled)).toBe(true);
    calls.length = 0;
    store.actions.branchToolbar!.select("feature/x");
    await settle();
    expect(calls).toEqual([]);
  });

  test("without orchestration:operate a started thread's refs are disabled", () => {
    const { store } = mountedThread({ permissions: ["source-control:write"] });
    store.actions.branchToolbar!.open("branch");
    expect(picker(store).items.every((item) => item.disabled)).toBe(true);
  });

  test("Create new ref sends vcs.createRef {cwd, refName, switchRef:true}, then writes the thread's branch", async () => {
    const { store, calls } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("brand new");
    calls.length = 0;
    store.actions.branchToolbar!.select("__create_new_branch__:brand new");
    await settle();
    expect(calls).toEqual([
      { command: "createRef", request: { environmentId: "env-a", input: { cwd: "/work/repo", refName: "brand-new", switchRef: true } } },
      { command: "updateMetadata", request: { environmentId: "env-a", input: { threadId: "t1", branch: "brand-new", worktreePath: null } } },
    ]);
  });
});

describe("choosing a ref for a draft (setThreadBranch on a draft: the draft context, no metadata write)", () => {
  test("Current checkout: the ref is checked out, then becomes the draft's branch", async () => {
    const { store, calls } = mountedDraft();
    store.actions.branchToolbar!.open("branch");
    calls.length = 0;
    store.actions.branchToolbar!.select("feature/x");
    await settle();
    expect(commandsOf(calls)).toEqual(["switchRef"]);
    expect(store.getState().activeDraft).toMatchObject({ branch: "feature/x", envMode: "local", worktreePath: null });
  });

  test("New worktree: the pick is only the base branch, with no checkout, and Start from remote follows the switch", async () => {
    const { store, calls } = mountedDraft({}, { envMode: "worktree", startFromOrigin: true });
    store.actions.branchToolbar!.open("branch");
    expect(picker(store).title).toBe("Base branch");
    expect(picker(store).startFromOrigin).toBe(true);
    store.actions.branchToolbar!.toggleStartFromOrigin();
    expect(store.getState().activeDraft!.startFromOrigin).toBe(false);
    expect(picker(store).startFromOrigin).toBe(false);
    calls.length = 0;
    store.actions.branchToolbar!.select("origin/feature/y");
    await settle();
    expect(commandsOf(calls)).toEqual([]);
    expect(store.getState().activeDraft).toMatchObject({ branch: "origin/feature/y", envMode: "worktree", worktreePath: null });
  });

  test("New worktree has no Create new ref", () => {
    const { store } = mountedDraft({}, { envMode: "worktree" });
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("brand new");
    expect(picker(store).items.some((item) => item.kind === "create")).toBe(false);
  });

  test("a New worktree draft without a base takes the default branch once refs load (web's default-base effect)", async () => {
    const { store } = mountedDraft({}, { envMode: "worktree" });
    refreshProjection(store);
    await settle();
    expect(store.getState().activeDraft!.branch).toBe("main");
  });
});

describe("Workspace (BranchToolbarEnvModeSelector, useComposerSelection `onEnvModeChange`)", () => {
  test("composer.workspace opens it on a draft, with Previous worktree from the project's latest other worktree", () => {
    const { store } = mountedDraft({
      threads: [
        shell("old", { branch: "feat/old", worktreePath: "/wt/old", updatedAt: "2026-02-01T00:00:00.000Z" }),
        shell("older", { branch: "feat/older", worktreePath: "/wt/older", updatedAt: "2026-01-15T00:00:00.000Z" }),
      ],
    });
    expect(invokeTuiKeybindingCommand("composer.workspace", store.getState(), store.actions)).toBe(true);
    expect(picker(store).items.map((item) => [item.value, item.label, item.detail])).toEqual([
      ["local", "Current checkout", null],
      ["worktree", "New worktree", null],
      ["previous-worktree", "Previous worktree", "feat/old"],
    ]);
  });

  test("choosing New worktree sets the draft's mode and Start from remote from the project's setting", () => {
    const { store } = mountedDraft();
    store.actions.branchToolbar!.open("workspace");
    store.actions.branchToolbar!.select("worktree");
    expect(store.getState().activeDraft).toMatchObject({ envMode: "worktree", startFromOrigin: DEFAULT_SERVER_SETTINGS.newWorktreesStartFromOrigin });
  });

  test("choosing Previous worktree sets branch, worktreePath and envMode=worktree (resolvePreviousWorktreeSeed)", () => {
    const { store } = mountedDraft({ threads: [shell("old", { branch: "feat/old", worktreePath: "/wt/old", updatedAt: "2026-02-01T00:00:00.000Z" })] });
    store.actions.branchToolbar!.open("workspace");
    store.actions.branchToolbar!.select("previous-worktree");
    expect(store.getState().activeDraft).toMatchObject({ branch: "feat/old", worktreePath: "/wt/old", envMode: "worktree" });
  });

  test("composer.previousWorktree does it in one keystroke, and is false with no previous worktree", () => {
    const withSeed = mountedDraft({ threads: [shell("old", { branch: "feat/old", worktreePath: "/wt/old" })] });
    expect(invokeTuiKeybindingCommand("composer.previousWorktree", withSeed.store.getState(), withSeed.store.actions)).toBe(true);
    expect(withSeed.store.getState().activeDraft).toMatchObject({ branch: "feat/old", worktreePath: "/wt/old", envMode: "worktree" });
    live!.cleanup();
    live = null;
    const without = mountedDraft();
    expect(invokeTuiKeybindingCommand("composer.previousWorktree", without.store.getState(), without.store.actions)).toBe(false);
  });

  test("a started thread's workspace is locked: composer.workspace does nothing", () => {
    const { store } = mountedThread();
    expect(invokeTuiKeybindingCommand("composer.workspace", store.getState(), store.actions)).toBe(false);
    expect(store.getState().modal.kind).toBe("none");
  });

  test("composer.branch opens the picker, and does nothing outside a Git project", () => {
    const git = mountedThread();
    expect(invokeTuiKeybindingCommand("composer.branch", git.store.getState(), git.store.actions)).toBe(true);
    live!.cleanup();
    live = null;
    const plain = mountedThread({ status: { isRepo: false, refName: null } });
    expect(invokeTuiKeybindingCommand("composer.branch", plain.store.getState(), plain.store.actions)).toBe(false);
  });
});

describe("Run on (BranchToolbarEnvironmentSelector, useDraftEnvironmentRouting `onEnvironmentChange`)", () => {
  test("lists the project's machines, pinned first, and choosing one retargets the draft to that machine's project", async () => {
    const { store } = mountedDraft();
    expect(invokeTuiKeybindingCommand("composer.host", store.getState(), store.actions)).toBe(true);
    expect(picker(store).items.map((item) => [item.value, item.label, item.selected])).toEqual([
      ["env-a", "Laptop", true],
      ["env-b", "Studio", false],
    ]);
    store.actions.branchToolbar!.select("env-b");
    await settle();
    expect(store.getState().activeDraft).toMatchObject({ environmentId: "env-b", projectId: "p-b", workspaceRoot: "/srv/repo", worktreePath: null, branch: null });
  });

  test("a worktree base branch follows the draft only where that machine has it", async () => {
    const { store, record } = mountedDraft({}, { envMode: "worktree", branch: "feature/x" });
    record(store.liveServices!.vcs, "readRefs", () => Effect.succeed({ refs: [ref("feature/x")], isRepo: true, hasPrimaryRemote: true, nextCursor: null, totalCount: 1 }));
    store.actions.branchToolbar!.open("host");
    store.actions.branchToolbar!.select("env-b");
    await settle();
    expect(store.getState().activeDraft).toMatchObject({ environmentId: "env-b", branch: "feature/x" });
  });

  test("composer.cycleHost moves to the next machine and wraps", async () => {
    const { store } = mountedDraft();
    expect(invokeTuiKeybindingCommand("composer.cycleHost", store.getState(), store.actions)).toBe(true);
    await settle();
    expect(store.getState().activeDraft!.environmentId).toBe("env-b");
    expect(invokeTuiKeybindingCommand("composer.cycleHost", store.getState(), store.actions)).toBe(true);
    await settle();
    expect(store.getState().activeDraft!.environmentId).toBe("env-a");
  });

  test("a started thread only shows its machine: composer.host and composer.cycleHost do nothing", () => {
    const { store } = mountedThread();
    expect(invokeTuiKeybindingCommand("composer.host", store.getState(), store.actions)).toBe(false);
    expect(invokeTuiKeybindingCommand("composer.cycleHost", store.getState(), store.actions)).toBe(false);
  });

  test("the pin button writes environmentCatalog.setPinned {environmentId, pinned} and a pinned machine lists first", async () => {
    const { store, calls } = mountedDraft();
    store.actions.branchToolbar!.open("host");
    calls.length = 0;
    store.actions.branchToolbar!.togglePin("env-b");
    await settle();
    expect(calls).toEqual([{ command: "setPinned", request: { environmentId: "env-b", pinned: true } }]);
  });

  test("a pinned machine sorts first, with a separator before the first unpinned one", () => {
    const { store } = mountedDraft({ pinned: ["env-b"] });
    Reflect.set(store.liveServices!.catalog, "catalogValueAtom", Atom.make({
      isReady: true,
      entries: new Map([["env-a", { enabled: true }], ["env-b", { enabled: true, pinned: true }]]),
    }));
    refreshProjection(store);
    store.actions.branchToolbar!.open("host");
    expect(picker(store).items.map((item) => [item.value, item.pinned, item.separatorBefore])).toEqual([
      ["env-b", true, false],
      ["env-a", false, true],
    ]);
  });
});

describe("the New worktree send (useComposerSend `planComposerTurn` + the prepareWorktree bootstrap)", () => {
  const startTurns = (calls: ReturnType<typeof mounted>["calls"]) => calls.filter((call) => call.command === "startTurn");
  const send = (store: ReturnType<typeof mounted>["store"], input: Record<string, unknown>) =>
    store.actions.createThreadWithOptions?.({
      projectId: "p-a", environmentId: "env-a", envMode: "worktree", worktreePath: null, initialPrompt: "go",
      modelSelection: { instanceId: "codex", model: "gpt-5" } as never, ...input,
    } as never);

  test("a Git project's worktree draft without a base is not sent: web blocks until a base is picked", () => {
    const { store, calls, record } = mountedDraft();
    record(store.liveServices!.commands, "startTurn");
    send(store, { branch: null });
    expect(startTurns(calls)).toEqual([]);
    expect(store.getState().statusMessage).toBe("Select a base branch before sending in New worktree mode.");
  });

  test("the draft send is held at the composer too (checkDraftSendReady), so the typed text is kept", () => {
    // No ref is listed, so there is no default base to take.
    const { store } = mountedDraft({ page: () => ({ ...FIRST_PAGE, refs: [] }) }, { envMode: "worktree" });
    expect(store.actions.branchToolbar!.checkDraftSendReady()).toBe(false);
    expect(store.getState().statusMessage).toBe("Select a base branch before sending in New worktree mode.");
    store.actions.updateActiveDraft?.({ branch: "main" });
    expect(store.actions.branchToolbar!.checkDraftSendReady()).toBe(true);
  });

  test("the picked base is prepareWorktree's baseBranch, and startFromOrigin is sent only when on", () => {
    const { store, calls, record } = mountedDraft();
    record(store.liveServices!.commands, "startTurn");
    send(store, { branch: "feature/x", startFromOrigin: true });
    send(store, { branch: "feature/x", startFromOrigin: false });
    const [on, off] = startTurns(calls).map((call) => call.request.input.bootstrap);
    expect(on.prepareWorktree).toEqual({ projectCwd: "/work/repo", baseBranch: "feature/x", startFromOrigin: true });
    expect(off.prepareWorktree).toEqual({ projectCwd: "/work/repo", baseBranch: "feature/x" });
    expect(on.runSetupScript).toBe(true);
  });

  test("before the checkout's status is known, a server that launches without a base gets none", () => {
    const { store, calls, record } = mountedDraft({ status: {}, capabilities: { worktreeLaunchWithoutBaseRef: true }, page: () => ({ ...FIRST_PAGE, refs: [] }) }, { envMode: "worktree" });
    record(store.liveServices!.commands, "startTurn");
    expect(store.actions.branchToolbar!.checkDraftSendReady()).toBe(true);
    send(store, { branch: null, plainProjectBaseBranch: "release" });
    expect(startTurns(calls)[0]!.request.input.bootstrap.prepareWorktree).toEqual({ projectCwd: "/work/repo", plainProjectBaseBranch: "release" });
  });

  test("an older server still needs a base while the status is unknown", () => {
    const { store, calls, record } = mountedDraft({ status: {}, page: () => ({ ...FIRST_PAGE, refs: [] }) }, { envMode: "worktree" });
    record(store.liveServices!.commands, "startTurn");
    expect(store.actions.branchToolbar!.checkDraftSendReady()).toBe(false);
    send(store, { branch: null });
    expect(startTurns(calls)).toEqual([]);
  });

  test("a draft on a previous worktree carries its path and skips prepareWorktree", () => {
    const { store, calls, record } = mountedDraft();
    record(store.liveServices!.commands, "startTurn");
    send(store, { envMode: "worktree", branch: "feat/old", worktreePath: "/wt/old" });
    const bootstrap = startTurns(calls)[0]!.request.input.bootstrap;
    expect(bootstrap.prepareWorktree).toBeUndefined();
    expect(bootstrap.createThread).toMatchObject({ branch: "feat/old", worktreePath: "/wt/old" });
  });
});

describe("opening and closing (BranchPicker `handleOpenChange`)", () => {
  test("closing drops the search, and the next open starts clean", () => {
    const { store } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.branchToolbar!.setQuery("feat");
    store.actions.branchToolbar!.close();
    expect(store.getState().modal.kind).toBe("none");
    expect(store.getState().branchToolbarPicker).toBeNull();
    store.actions.branchToolbar!.open("branch");
    expect(picker(store).query).toBe("");
    expect(values(store)).toEqual(["main", "feature/x", "origin/feature/y"]);
  });

  test("another dialog taking the modal ends the picker", () => {
    const { store } = mountedThread();
    store.actions.branchToolbar!.open("branch");
    store.actions.setModal({ kind: "command-palette" });
    expect(store.getState().branchToolbarPicker).toBeNull();
  });

  test("one picker is open at a time", () => {
    const { store } = mountedDraft();
    expect(store.actions.branchToolbar!.open("workspace")).toBe(true);
    expect(store.actions.branchToolbar!.open("branch")).toBe(false);
    expect(picker(store).picker).toBe("workspace");
  });

  test("Copy branch name hands the name to the clipboard action", () => {
    const { store } = mountedThread();
    const copied: unknown[] = [];
    Reflect.set(store.actions, "copyToClipboard", (text: string, label?: string) => copied.push([text, label]));
    store.actions.branchToolbar!.copyBranchName("feature/x");
    expect(copied).toEqual([["feature/x", "branch name"]]);
  });
});

describe("the keymap commands are handled, not listed as missing", () => {
  test("composer.branch/workspace/host/previousWorktree/cycleHost leave the unhandled set and have dispatch handlers", async () => {
    const { TUI_UNHANDLED_KEYBINDING_COMMANDS, isKeybindingCommandHandled } = await import("../../src/platform/keybindingHandlers.ts");
    for (const command of ["composer.branch", "composer.workspace", "composer.host", "composer.previousWorktree", "composer.cycleHost"]) {
      expect(TUI_UNHANDLED_KEYBINDING_COMMANDS.has(command)).toBe(false);
      expect(isKeybindingCommandHandled(command)).toBe(true);
    }
  });
});
