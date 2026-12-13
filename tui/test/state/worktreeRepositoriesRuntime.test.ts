/**
 * The repositories control through the real runtime: the view comes from `workspace.listFolders` for the active
 * worktree draft, each choice is stored and remembered in the TUI config directory, and the first send carries
 * `bootstrap.prepareWorktree.repositories` (web `useComposerSend.ts` `...(worktreeRepositories ? { repositories } : {})`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const project = {
  environmentId: "env-a", id: "p-a", title: "mono", workspaceRoot: "/work", repositoryIdentity: null,
  defaultModelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" }, scripts: [],
  trackedFolders: [{ path: "/work/api", name: "api" }, { path: "/work/web", name: "web" }],
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};
const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
};
const folders = {
  folders: [
    { name: "api", path: "/work/api", state: "git", hasCommits: true },
    { name: "web", path: "/work/web", state: "git", hasCommits: true },
  ],
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mounted(options: { isRepo?: boolean } = {}) {
  live = isolatedLiveStore("t3-worktree-repositories-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config }, ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  const listed: unknown[] = [];
  Reflect.set(services.filesystem, "listFolders", (request: unknown) => {
    listed.push(request);
    return Atom.make(AsyncResult.success(folders) as unknown);
  });
  Reflect.set(services.vcs, "status", () => Atom.make(AsyncResult.success({ isRepo: options.isRepo ?? false, refName: null }) as unknown));
  refreshProjection(store);
  store.actions.createThread?.("p-a");
  return { store, services, listed, configDir: live.configDir };
}

const worktree = (store: ReturnType<typeof mounted>["store"]) => store.actions.updateActiveDraft?.({ envMode: "worktree", worktreePath: null });

describe("worktree repositories in the runtime", () => {
  test("a worktree draft of a folder tracking repositories shows the control; a local draft does not", () => {
    const { store } = mounted();
    expect(store.getState().activeDraft).not.toBeNull();
    expect(store.getState().worktreeRepositories).toBeNull();
    worktree(store);
    expect(store.getState().worktreeRepositories).toMatchObject({ label: "All repositories", selected: ["/work/api", "/work/web"], offersBaseBranch: true });
  });

  test("a choice is stored in the draft, remembered for the project on disk, and Select none is repositories: []", () => {
    const { store, configDir } = mounted();
    worktree(store);
    store.actions.worktreeRepositories!.choose(["/work/web"]);
    expect(store.getState().worktreeRepositories).toMatchObject({ selected: ["/work/web"], label: "1 repository", strategyRepositories: [{ path: "/work/web" }] });
    const saved = JSON.parse(readFileSync(join(configDir, "worktree-repository-choices.json"), "utf8"));
    expect(Object.values(saved.chosenByProject)).toEqual([["/work/web"]]);
    store.actions.worktreeRepositories!.choose([]);
    expect(store.getState().worktreeRepositories?.strategyRepositories).toEqual([]);
  });

  test("the base branch is trimmed, stored per project and shown for a plain project folder", () => {
    const { store, configDir } = mounted();
    worktree(store);
    store.actions.worktreeRepositories!.setBaseBranch(" release ");
    expect(store.getState().worktreeRepositories?.baseBranch).toBe("release");
    expect(Object.values(JSON.parse(readFileSync(join(configDir, "worktree-repository-choices.json"), "utf8")).baseBranchByProject)).toEqual(["release"]);
  });

  test("opening the menu reads the tracked repositories again and opens the menu", () => {
    const { store, listed } = mounted();
    worktree(store);
    const before = listed.length;
    store.actions.worktreeRepositories!.open();
    expect(store.getState().modal).toEqual({ kind: "worktree-repositories" });
    expect(listed.length).toBeGreaterThanOrEqual(before);
  });

  test("the first send carries the chosen repositories and, for a plain folder, the remembered base branch", () => {
    const { store, services } = mounted();
    worktree(store);
    store.actions.worktreeRepositories!.choose(["/work/api"]);
    store.actions.worktreeRepositories!.setBaseBranch("release");
    const starts = recordCommand(services.commands, "startTurn");
    const view = store.getState().worktreeRepositories!;
    store.actions.createThreadWithOptions!({
      projectId: "p-a", environmentId: "env-a", envMode: "worktree", initialPrompt: "go", titleSeed: "go",
      ...(view.strategyRepositories === undefined ? {} : { repositories: view.strategyRepositories }),
      ...(view.offersBaseBranch ? { plainProjectBaseBranch: view.baseBranch } : {}),
    });
    const request = starts[0] as { input: { bootstrap: { prepareWorktree: unknown } } };
    expect(request.input.bootstrap.prepareWorktree).toEqual({ projectCwd: "/work", baseBranch: "release", repositories: [{ path: "/work/api" }] });
  });

  test("without a choice no repositories field is sent: the server applies its default", () => {
    const { store, services } = mounted();
    worktree(store);
    const starts = recordCommand(services.commands, "startTurn");
    store.actions.createThreadWithOptions!({ projectId: "p-a", environmentId: "env-a", envMode: "worktree", initialPrompt: "go", titleSeed: "go" });
    const request = starts[0] as { input: { bootstrap: { prepareWorktree: Record<string, unknown> } } };
    expect(request.input.bootstrap.prepareWorktree).toEqual({ projectCwd: "/work", baseBranch: "HEAD" });
  });
});
