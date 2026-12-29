/**
 * Project actions through the real runtime (`createLiveTuiStore`) with fake atoms and commands: cloning
 * (web's palette flow and `ProjectCloneToastCoordinator`), removing a failed clone (`useRemoveClonedProject`),
 * the scratch project (`useScratchProject`), opening a folder (`useOpenLocalWorkspace`) and the grouped pin.
 * Each action must reach its command with the request web sends, on the environment web picks, under web's gate.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

/** The environment of "this computer" must report this computer's OS, as `t3 <dir>` is a path on it. */
const HOST_OS = process.platform === "win32" ? "windows" : process.platform;
const OTHER_OS = HOST_OS === "windows" ? "linux" : "windows";

const config = (label: string, extra: Record<string, unknown> = {}) => ({
  environment: { label, serverVersion: "3.0.0", capabilities: { projectOrganization: true }, platform: { os: HOST_OS, arch: "x64", machine: label } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
  ...extra,
});

function project(environmentId: string, id: string, workspaceRoot: string, extra: Record<string, unknown> = {}) {
  return {
    environmentId, id, title: id, workspaceRoot, defaultModelSelection: null, scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", ...extra,
  };
}

function snapshot(projectId: string, extra: Record<string, unknown> = {}) {
  return {
    projectId, remoteUrl: "git@github.com:acme/repo.git", destinationPath: "/work/acme/repo", repository: null,
    phase: "running", stage: "receiving", percent: 40, detail: null, error: null,
    startedAt: "2026-12-12T10:00:00.000Z", endedAt: null, sequence: 1, ...extra,
  };
}

const OPERATE = "orchestration:operate";
const SOURCE_CONTROL = "source-control:write";

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mounted(options: {
  readonly permissions?: readonly string[];
  readonly projects?: readonly unknown[];
  readonly configs?: Record<string, unknown>;
  readonly clones?: Record<string, readonly unknown[]>;
} = {}) {
  live = isolatedLiveStore("t3-project-actions-runtime");
  const { store, services } = live;
  connectEnvironments(
    services,
    options.configs ?? { "env-a": config("Laptop", { scratchWorkspaceRoot: "/scratch", newProjectsRoot: "/new" }) },
    options.permissions ?? [OPERATE, SOURCE_CONTROL],
  );
  const projectsAtom = Atom.make([...(options.projects ?? [])] as unknown[]);
  Reflect.set(services.projects, "projectsAtom", projectsAtom);
  const clonesAtom = Atom.make<Record<string, readonly unknown[]>>(options.clones ?? {});
  Reflect.set(services.sourceControl, "projectClones", ({ environmentId }: { environmentId: string }) =>
    Atom.make((get) => AsyncResult.success(get(clonesAtom)[environmentId] ?? [])));
  refreshProjection(store);
  return { store, services, projectsAtom, clonesAtom };
}

describe("clone, through the runtime", () => {
  test("startProjectClone sends projectClone.start {projectId, title, createdAt, remoteUrl, destinationPath} (CommandPalette submitAddProjectCloneFlow)", async () => {
    const { store, services } = mounted();
    const starts = recordCommand(services.sourceControl, "startProjectClone", (request) =>
      Effect.succeed({ projectId: request.input.projectId, cwd: "/work/acme/repo", remoteUrl: request.input.remoteUrl, repository: null }));
    const result = await store.actions.startProjectClone!({
      environmentId: "env-a", remoteUrl: "git@github.com:acme/repo.git", destinationPath: "/work/acme/repo",
    });
    expect(result.ok).toBe(true);
    expect(starts).toHaveLength(1);
    const request = starts[0] as { environmentId: string; input: Record<string, unknown> };
    expect(request.environmentId).toBe("env-a");
    expect(Object.keys(request.input).sort()).toEqual(["createdAt", "destinationPath", "projectId", "remoteUrl", "title"]);
    expect(request.input).toMatchObject({ remoteUrl: "git@github.com:acme/repo.git", destinationPath: "/work/acme/repo", title: "repo" });
    expect(Number.isNaN(Date.parse(String(request.input.createdAt)))).toBe(false);
    expect(result.projectId).toBe(request.input.projectId as string);
  });

  test("closing the app while a started clone waits for its project drops the wait instead of reading the closed store", async () => {
    const { store, services } = mounted();
    recordCommand(services.sourceControl, "startProjectClone", (request) =>
      Effect.succeed({ projectId: request.input.projectId, cwd: "/work/acme/repo", remoteUrl: request.input.remoteUrl, repository: null }));
    const rejections: unknown[] = [];
    const heard = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", heard);
    try {
      expect((await store.actions.startProjectClone!({
        environmentId: "env-a", remoteUrl: "git@github.com:acme/repo.git", destinationPath: "/work/acme/repo",
      })).ok).toBe(true);
      live!.cleanup();
      live = null;
      // Past web's three-second wait for the cloned project.
      await new Promise((resolve) => setTimeout(resolve, 3_200));
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", heard);
    }
  }, 6_000);

  test("a clone needs both source-control:write and orchestration:operate, and says so without sending", async () => {
    for (const permissions of [[OPERATE], [SOURCE_CONTROL], []]) {
      live?.cleanup();
      const { store, services } = mounted({ permissions });
      const starts = recordCommand(services.sourceControl, "startProjectClone");
      const result = await store.actions.startProjectClone!({ environmentId: "env-a", remoteUrl: "https://x/y.git", destinationPath: "/work/y" });
      expect(result).toEqual({ ok: false, error: "This connection needs permission to write source control and add projects." });
      expect(starts).toEqual([]);
    }
  });

  test("a destination that is relative or a Windows path on a POSIX host is refused the way web refuses it", async () => {
    const { store, services } = mounted();
    const starts = recordCommand(services.sourceControl, "startProjectClone");
    expect(await store.actions.startProjectClone!({ environmentId: "env-a", remoteUrl: "https://x/y.git", destinationPath: "C:\\work\\y" }))
      .toEqual({ ok: false, error: "Windows-style paths are only supported on Windows." });
    expect(await store.actions.startProjectClone!({ environmentId: "env-a", remoteUrl: "https://x/y.git", destinationPath: "./y" }))
      .toEqual({ ok: false, error: "Relative paths require an active project." });
    // A folder name ending in whitespace would be stored as its trimmed sibling.
    expect(await store.actions.startProjectClone!({ environmentId: "env-a", remoteUrl: "https://x/y.git", destinationPath: "/srv/y / " }))
      .toEqual({ ok: false, error: "This folder's name ends in whitespace, which project paths cannot keep. Rename the folder, then choose it again." });
    expect(starts).toEqual([]);
  });

  test("a failed start returns the server's message", async () => {
    const { store, services } = mounted();
    recordCommand(services.sourceControl, "startProjectClone", () => Effect.fail(new Error("destination is not empty")));
    expect(await store.actions.startProjectClone!({ environmentId: "env-a", remoteUrl: "https://x/y.git", destinationPath: "/work/y" }))
      .toEqual({ ok: false, error: "destination is not empty" });
  });

  test("the clones every environment reports become rows with web's toast text: running, failed and cancelled keep their message, and finished ones are kept for the announcement", () => {
    const { store, clonesAtom, services } = mounted();
    services.registry.set(clonesAtom, {
      "env-a": [
        snapshot("p-run"),
        snapshot("p-fail", { phase: "failed", error: "fatal: could not read from remote" }),
        snapshot("p-cancel", { phase: "cancelled" }),
        snapshot("p-done", { phase: "done", percent: 100 }),
      ],
    });
    expect(store.getState().projectClones?.map((row) => [row.projectId, row.phase, row.title, row.description])).toEqual([
      ["p-run", "running", "Cloning repo", "Receiving objects · 40%"],
      ["p-fail", "failed", "Failed to clone repo", "fatal: could not read from remote"],
      ["p-cancel", "cancelled", "Cancelled cloning repo", "/work/acme/repo"],
      ["p-done", "done", "Cloned repo", "/work/acme/repo"],
    ]);
  });

  test("a clone that finishes puts web's success message in the status line, once", () => {
    const { store, clonesAtom, services } = mounted();
    services.registry.set(clonesAtom, { "env-a": [snapshot("p-1")] });
    expect(store.getState().statusMessage).toBeUndefined();
    services.registry.set(clonesAtom, { "env-a": [snapshot("p-1", { phase: "done", percent: 100 })] });
    expect(store.getState().statusMessage).toBe("Cloned repo · /work/acme/repo");
    store.actions.setModal({ kind: "none" });
    expect(store.getState().statusMessage).toBe("Cloned repo · /work/acme/repo");
  });

  test("Cancel sends projectClone.cancel {projectId} and Retry sends projectClone.retry {projectId} to that environment (ProjectCloneToastCoordinator)", async () => {
    const { store, services } = mounted();
    const cancels = recordCommand(services.sourceControl, "cancelProjectClone", () => Effect.succeed({ applied: true }));
    const retries = recordCommand(services.sourceControl, "retryProjectClone", () => Effect.succeed({ applied: true }));
    store.actions.cancelProjectClone!({ environmentId: "env-a", projectId: "p-1" });
    store.actions.retryProjectClone!({ environmentId: "env-a", projectId: "p-2" });
    await Bun.sleep(5);
    expect(cancels).toEqual([{ environmentId: "env-a", input: { projectId: "p-1" } }]);
    expect(retries).toEqual([{ environmentId: "env-a", input: { projectId: "p-2" } }]);
  });

  test("a failed Cancel is reported as 'Failed to cancel clone' with the server's message", async () => {
    const { store, services } = mounted();
    recordCommand(services.sourceControl, "cancelProjectClone", () => Effect.fail(new Error("not running")));
    store.actions.cancelProjectClone!({ environmentId: "env-a", projectId: "p-1" });
    await Bun.sleep(5);
    expect(store.getState().statusMessage).toBe("Failed to cancel clone: not running");
  });
});

describe("Remove on a failed clone (useRemoveClonedProject)", () => {
  test("sends an unforced project.delete {projectId} and drops the project's draft", async () => {
    const { store, services, projectsAtom } = mounted({ projects: [project("env-a", "p-1", "/work/acme/repo")] });
    const deletes = recordCommand(services.projectCommands, "delete", (request) => {
      services.registry.update(projectsAtom, (rows) => rows.filter((row) => (row as { id: string }).id !== request.input.projectId));
      return Effect.succeed(undefined);
    });
    store.actions.setActiveDraft!({ draftId: "draft-1", projectId: "p-1", environmentId: "env-a", projectTitle: "p-1", envMode: "local", branch: null, worktreePath: null });
    expect(await store.actions.removeClonedProject!({ environmentId: "env-a", projectId: "p-1" })).toBe(true);
    expect(deletes).toEqual([{ environmentId: "env-a", input: { projectId: "p-1" } }]);
    expect(store.getState().activeDraft).toBeNull();
  });

  test("removing the project whose draft is open goes to the index: a draft opens in the most recent project left, carrying nothing (navigate({ to: '/' }))", async () => {
    const { store, services, projectsAtom } = mounted({
      projects: [
        project("env-a", "p-1", "/work/acme/repo", { updatedAt: "2026-07-03T00:00:00.000Z" }),
        project("env-a", "p-2", "/work/old", { updatedAt: "2026-07-01T00:00:00.000Z" }),
        project("env-a", "p-3", "/work/newer", { updatedAt: "2026-07-02T00:00:00.000Z" }),
      ],
    });
    recordCommand(services.projectCommands, "delete", (request) => {
      services.registry.update(projectsAtom, (rows) => rows.filter((row) => (row as { id: string }).id !== request.input.projectId));
      return Effect.succeed(undefined);
    });
    store.actions.setActiveDraft!({ draftId: "draft-1", projectId: "p-1", environmentId: "env-a", projectTitle: "p-1", envMode: "local", branch: null, worktreePath: null, interactionMode: "plan" });
    expect(store.getState().composerControls?.interactionMode).toBe("plan");
    expect(await store.actions.removeClonedProject!({ environmentId: "env-a", projectId: "p-1" })).toBe(true);
    // Nothing carries over from the draft left behind, as nothing does from web's "/".
    expect(store.getState().activeDraft).toMatchObject({ projectId: "p-3", environmentId: "env-a", interactionMode: "default" });
    expect(store.getState().activeDraft?.draftId).not.toBe("draft-1");
    expect(store.getState().activeThreadId).toBeNull();
  });

  test("removing a project while another project's draft is open leaves that draft open", async () => {
    const { store, services, projectsAtom } = mounted({
      projects: [project("env-a", "p-1", "/work/acme/repo"), project("env-a", "p-2", "/work/other")],
    });
    recordCommand(services.projectCommands, "delete", (request) => {
      services.registry.update(projectsAtom, (rows) => rows.filter((row) => (row as { id: string }).id !== request.input.projectId));
      return Effect.succeed(undefined);
    });
    store.actions.setActiveDraft!({ draftId: "draft-2", projectId: "p-2", environmentId: "env-a", projectTitle: "p-2", envMode: "local", branch: null, worktreePath: null });
    expect(await store.actions.removeClonedProject!({ environmentId: "env-a", projectId: "p-1" })).toBe(true);
    expect(store.getState().activeDraft?.draftId).toBe("draft-2");
  });

  test("a refused delete says 'Failed to remove project' and keeps the draft", async () => {
    const { store, services } = mounted({ projects: [project("env-a", "p-1", "/work/acme/repo")] });
    recordCommand(services.projectCommands, "delete", () => Effect.fail(new Error("the project has threads")));
    store.actions.setActiveDraft!({ draftId: "draft-1", projectId: "p-1", environmentId: "env-a", projectTitle: "p-1", envMode: "local", branch: null, worktreePath: null });
    expect(await store.actions.removeClonedProject!({ environmentId: "env-a", projectId: "p-1" })).toBe(false);
    expect(store.getState().statusMessage).toBe("Failed to remove project: the project has threads");
    expect(store.getState().activeDraft?.draftId).toBe("draft-1");
  });
});

describe("Start without a project (useScratchProject)", () => {
  test("sends projects.openScratch {} to the environment that offers a scratch folder, then opens a draft in the project it returns", async () => {
    const scratch = project("env-a", "scratch-1", "/scratch/one", { title: "Scratch" });
    const { store, services, projectsAtom } = mounted();
    const opens = recordCommand(services.projectCommands, "openScratch", () => {
      services.registry.update(projectsAtom, (rows) => [...rows, scratch]);
      return Effect.succeed(scratch);
    });
    expect(store.actions.scratchEnvironmentId!()).toBe("env-a");
    await store.actions.startScratchThread!();
    expect(opens).toEqual([{ environmentId: "env-a", input: {} }]);
    expect(store.getState().activeDraft).toMatchObject({ projectId: "scratch-1", environmentId: "env-a" });
  });

  test("the first environment wins, and one that is not connected or has no scratch folder is skipped", () => {
    const { store } = mounted({
      configs: { "env-a": config("Laptop"), "env-b": config("Server", { scratchWorkspaceRoot: "/srv/scratch" }) },
    });
    expect(store.actions.scratchEnvironmentId!()).toBe("env-b");
  });

  test("no environment with a scratch folder: there is nothing to start", async () => {
    const { store, services } = mounted({ configs: { "env-a": config("Laptop") } });
    const opens = recordCommand(services.projectCommands, "openScratch");
    expect(store.actions.scratchEnvironmentId!()).toBeNull();
    await store.actions.startScratchThread!();
    expect(opens).toEqual([]);
  });

  test("a failed open says 'Could not start without a project' with the reason", async () => {
    const { store, services } = mounted();
    recordCommand(services.projectCommands, "openScratch", () => Effect.fail(new Error("disk full")));
    await store.actions.startScratchThread!();
    expect(store.getState().statusMessage).toBe("Could not start without a project: disk full");
    expect(store.getState().activeDraft).toBeNull();
  });
});

describe("Opening a folder (useOpenLocalWorkspace)", () => {
  test("a folder the server has no project for becomes project.create {createWorkspaceRootIfMissing: false, defaultModelSelection: null} and a draft", async () => {
    const { store, services, projectsAtom } = mounted();
    const creates = recordCommand(services.projectCommands, "create", (request) => {
      services.registry.update(projectsAtom, (rows) => [...rows, project("env-a", request.input.projectId, request.input.workspaceRoot, { title: request.input.title })]);
      return Effect.succeed(undefined);
    });
    const result = await store.actions.openLocalWorkspace!("/work/new-app");
    expect(result).toEqual({ ok: true, projectId: (creates[0] as { input: { projectId: string } }).input.projectId });
    expect(creates).toEqual([
      {
        environmentId: "env-a",
        input: {
          projectId: expect.any(String), title: "new-app", workspaceRoot: "/work/new-app",
          createWorkspaceRootIfMissing: false, defaultModelSelection: null,
        },
      },
    ]);
    expect(store.getState().activeDraft).toMatchObject({ projectId: result.projectId, environmentId: "env-a" });
  });

  test("a folder that already is a project opens it, and unarchives it first with project.update {archived: false}", async () => {
    const { store, services } = mounted({ projects: [project("env-a", "p-1", "/work/old", { archivedAt: "2026-11-01T00:00:00.000Z" })] });
    const creates = recordCommand(services.projectCommands, "create");
    const updates = recordCommand(services.projectCommands, "update");
    expect(await store.actions.openLocalWorkspace!("/work/old")).toEqual({ ok: true, projectId: "p-1" });
    expect(creates).toEqual([]);
    expect(updates).toEqual([{ environmentId: "env-a", input: { projectId: "p-1", archived: false } }]);
    expect(store.getState().activeDraft).toMatchObject({ projectId: "p-1" });
  });

  test("only this computer's environment takes it: the platform must match, and a refusal names why", async () => {
    const { store, services } = mounted({
      configs: { "env-a": config("Laptop", { environment: { label: "Laptop", capabilities: {}, platform: { os: OTHER_OS, arch: "x64", machine: "x" } } }) },
    });
    const creates = recordCommand(services.projectCommands, "create");
    const result = await store.actions.openLocalWorkspace!("/work/new-app");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("Cross-platform path mapping is not supported.");
    expect(creates).toEqual([]);
  });
});

function provider(kind: string, label: string, ready: boolean) {
  return {
    kind, label, status: ready ? "available" : "missing", version: Option.none(), installHint: `Install ${label}`, detail: Option.none(),
    auth: { status: ready ? "authenticated" : "unauthenticated", account: Option.none(), host: Option.none(), detail: Option.none() },
  };
}

describe("the clone dialog's sources and repository lookup (CommandPalette buildAddProjectSourceGroups, submitAddProjectCloneFlow)", () => {
  const withBase = (extra: Record<string, unknown> = {}) =>
    config("Laptop", { settings: { ...DEFAULT_SERVER_SETTINGS, addProjectBaseDirectory: "/work", ...extra } });

  test("the Git URL comes first, then the offered providers: ready ones before the ones that need setup, with web's hint", async () => {
    const { store, services } = mounted({
      configs: { "env-a": withBase({ offeredSourceControlProviders: { github: true, gitlab: true } }) },
    });
    Reflect.set(services.sourceControl, "discovery", () =>
      Atom.make(AsyncResult.success({
        versionControlSystems: [],
        sourceControlProviders: [provider("github", "GitHub", true), provider("gitlab", "GitLab", false)],
      })));
    const sources = await store.actions.loadCloneSources!("env-a");
    expect(sources.map((source) => [source.source, source.label, source.ready])).toEqual([
      ["url", "Git URL", true],
      ["github", "GitHub repository", true],
      ["gitlab", "GitLab repository", false],
    ]);
    expect(sources[0]).toMatchObject({ hint: "Clone from a remote URL", setupHint: null });
    expect(sources[2]?.setupHint).toContain("GitLab");
  });

  test("a URL is taken as typed and its destination is <add-project folder>/<repository>", async () => {
    const { store } = mounted({ configs: { "env-a": withBase() } });
    expect(await store.actions.lookupCloneRepository!({ environmentId: "env-a", source: "url", repository: "https://example.com/acme/repo.git" }))
      .toEqual({ ok: true, remoteUrl: "https://example.com/acme/repo.git", destinationPath: "/work/repo", repository: null });
  });

  test("a provider repository is looked up with sourceControl.lookupRepository {provider, repository}, and its clone URL is the provider's default", async () => {
    const { store, services } = mounted({ configs: { "env-a": withBase() } });
    const lookups: unknown[] = [];
    Reflect.set(services.sourceControl, "repository", (target: unknown) => {
      lookups.push(target);
      return Atom.make(AsyncResult.success({
        provider: "github", nameWithOwner: "acme/repo", url: "https://github.com/acme/repo", sshUrl: "git@github.com:acme/repo.git",
      }));
    });
    const result = await store.actions.lookupCloneRepository!({ environmentId: "env-a", source: "github", repository: " acme/repo " });
    expect(lookups).toEqual([{ environmentId: "env-a", input: { provider: "github", repository: "acme/repo" } }]);
    expect(result).toMatchObject({ ok: true, destinationPath: "/work/repo", repository: "acme/repo" });
    expect((result as { remoteUrl: string }).remoteUrl).toMatch(/^(https:\/\/github\.com\/acme\/repo|git@github\.com:acme\/repo\.git)$/);
  });

  test("an incomplete GitHub name is refused before any lookup, and a failed lookup returns the server's message", async () => {
    const { store, services } = mounted({ configs: { "env-a": withBase() } });
    const lookups: unknown[] = [];
    Reflect.set(services.sourceControl, "repository", (target: unknown) => {
      lookups.push(target);
      return Atom.make(AsyncResult.fail(new Error("Repository not found.")));
    });
    expect(await store.actions.lookupCloneRepository!({ environmentId: "env-a", source: "github", repository: "acme/" }))
      .toEqual({ ok: false, error: "Enter the full owner/repository name." });
    expect(lookups).toEqual([]);
    expect(await store.actions.lookupCloneRepository!({ environmentId: "env-a", source: "github", repository: "acme/missing" }))
      .toEqual({ ok: false, error: "Repository not found." });
  });
});

describe("New project, publishing it (useNewProject)", () => {
  const discovery = (account: string | null) =>
    Atom.make(AsyncResult.success({
      versionControlSystems: [],
      sourceControlProviders: [{
        ...provider("github", "GitHub", true),
        auth: { status: "authenticated", account: account === null ? Option.none() : Option.some(account), host: Option.none(), detail: Option.none() },
      }],
    }));

  function create() {
    const { store, services, projectsAtom } = mounted({ configs: { "env-a": config("Laptop", { newProjectsRoot: "/new", settings: { ...DEFAULT_SERVER_SETTINGS, offeredSourceControlProviders: { github: true } } }) } });
    Reflect.set(services.sourceControl, "discovery", () => discovery("octocat"));
    const created = recordCommand(services.projectCommands, "createNew", () => {
      services.registry.update(projectsAtom, (rows) => [...rows, project("env-a", "p-new", "/new/my-app", { title: "my-app" })]);
      return Effect.succeed({ projectId: "p-new", workspaceRoot: "/new/my-app" });
    });
    const published = recordCommand(services.sourceControl, "publishRepository", () =>
      Effect.succeed({ repository: { nameWithOwner: "octocat/my-app" }, remoteUrl: "git@github.com:octocat/my-app.git" }));
    return { store, created, published };
  }

  test("the hosts it can publish to are the offered providers that are set up", async () => {
    const { store } = create();
    expect(await store.actions.loadPublishTargets!("env-a")).toEqual([{ kind: "github", label: "GitHub" }]);
  });

  test("publishing sends sourceControl.publishRepository {cwd, provider, repository: <owner>/<folder>, visibility: 'private'}", async () => {
    const { store, created, published } = create();
    const result = await store.actions.createNewProject!({ environmentId: "env-a", name: "my-app", publishTo: "github" });
    expect(result).toEqual({ ok: true, projectId: "p-new" });
    expect(created).toEqual([{ environmentId: "env-a", input: { name: "my-app" } }]);
    await Bun.sleep(5);
    expect(published).toEqual([
      { environmentId: "env-a", input: { cwd: "/new/my-app", provider: "github", repository: "octocat/my-app", visibility: "private" } },
    ]);
    expect(store.getState().statusMessage).toBe("Published to GitHub: octocat/my-app");
  });

  test("without the option nothing is published", async () => {
    const { store, published } = create();
    await store.actions.createNewProject!({ environmentId: "env-a", name: "my-app" });
    await Bun.sleep(5);
    expect(published).toEqual([]);
  });

  test("a refused publish keeps the project and says how to try again", async () => {
    const { store, services } = (() => {
      const made = create();
      return { store: made.store, services: live!.services };
    })();
    recordCommand(services.sourceControl, "publishRepository", () => Effect.fail(new Error("name already taken")));
    expect(await store.actions.createNewProject!({ environmentId: "env-a", name: "my-app", publishTo: "github" })).toEqual({ ok: true, projectId: "p-new" });
    await Bun.sleep(5);
    expect(store.getState().statusMessage).toBe("Could not create the GitHub repository: name already taken Use Publish Repository in the Git menu to try again.");
  });
});

describe("pinning outside settings (useProjectPin)", () => {
  test("a refused pin from the sidebar says so in the status line, as web's toast does", async () => {
    const { store, services } = mounted({ projects: [project("env-a", "p-1", "/work/one")] });
    recordCommand(services.projectCommands, "update", () => Effect.fail(new Error("the server refused")));
    store.actions.pinProject!("p-1", true);
    await Bun.sleep(5);
    expect(store.getState().statusMessage).toBe("Failed to pin project: the server refused");
  });

  test("a pin writes project.update {projectId, pinned} to every checkout of the group", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/repo",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" },
      displayName: "acme/repo", name: "repo",
    };
    const { store, services } = mounted({
      configs: { "env-a": config("Laptop"), "env-b": config("Server") },
      projects: [
        project("env-a", "p-a", "/work/repo", { repositoryIdentity }),
        project("env-b", "p-b", "/srv/repo", { repositoryIdentity }),
      ],
    });
    const updates = recordCommand(services.projectCommands, "update");
    store.actions.pinProject!("p-a", true);
    await Bun.sleep(5);
    expect(updates).toEqual([
      { environmentId: "env-a", input: { projectId: "p-a", pinned: true } },
      { environmentId: "env-b", input: { projectId: "p-b", pinned: true } },
    ]);
  });
});
