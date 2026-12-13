/**
 * Settings › Projects through the real runtime (`createLiveTuiStore`) with fake atoms and commands: two
 * environments holding one repository, so one project group with a checkout on each. Each write must reach
 * `projectCommands.update` / `.delete` with the request web's `useProjectGroupUpdate` and `removeMembers` send.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { projectSettingsTarget } from "../../src/state/projectSettings.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const repositoryIdentity = {
  canonicalKey: "github.com/acme/repo",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" },
  displayName: "acme/repo",
  name: "repo",
};

function project(environmentId: string, id: string, workspaceRoot: string) {
  return {
    environmentId, id, title: "repo", workspaceRoot, repositoryIdentity, defaultModelSelection: null, scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

const config = (label: string) => ({
  environment: { label, serverVersion: "3.0.0", capabilities: { projectOrganization: true }, platform: { os: "linux", arch: "x64", machine: label } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
});

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

/** Two environments, one project group; `projectsAtom` is writable so a delete can take its project away. */
function mounted(permissions: readonly string[] = ["orchestration:operate"]) {
  live = isolatedLiveStore("t3-project-settings-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config("Laptop"), "env-b": config("Server") }, permissions);
  const projectsAtom = Atom.make([project("env-a", "p-a", "/work/repo"), project("env-b", "p-b", "/srv/repo")] as unknown[]);
  Reflect.set(services.projects, "projectsAtom", projectsAtom);
  refreshProjection(store);
  const target = () => {
    const context = settingsScopeContextOf(store.getState(), "scoped");
    store.actions.selectSettingsScope?.({ project: context.groups[0]!.projectKey });
    return projectSettingsTarget(settingsScopeContextOf(store.getState(), "scoped"))!;
  };
  return { store, services, projectsAtom, target };
}

describe("Settings › Projects in the runtime", () => {
  test("rename sends one projectEnvironment.update {projectId, title} per member (useProjectGroupUpdate)", async () => {
    const { store, services, target } = mounted();
    const updates = recordCommand(services.projectCommands, "update");
    expect(await store.actions.projectSettings!.rename(target(), "Renamed")).toBe(true);
    expect(updates).toEqual([
      { environmentId: "env-a", input: { projectId: "p-a", title: "Renamed" } },
      { environmentId: "env-b", input: { projectId: "p-b", title: "Renamed" } },
    ]);
    expect(store.getState().settingsNotice).toBeNull();
  });

  test("a failure on the second member becomes the notice 'Failed to rename project on <environment>'", async () => {
    const { store, services, target } = mounted();
    const updates = recordCommand(services.projectCommands, "update", (request) =>
      request.environmentId === "env-b" ? Effect.fail(new Error("the server refused")) : Effect.succeed(undefined),
    );
    expect(await store.actions.projectSettings!.rename(target(), "Renamed")).toBe(false);
    expect(updates).toHaveLength(2);
    expect(store.getState().settingsNotice).toEqual({ level: "error", title: "Failed to rename project on Server", description: "the server refused" });
  });

  test("without operate scope nothing is sent and the notice says why", async () => {
    const { store, services, target } = mounted([]);
    const updates = recordCommand(services.projectCommands, "update");
    await store.actions.projectSettings!.rename(target(), "Renamed");
    expect(updates).toEqual([]);
    expect(store.getState().settingsNotice).toEqual({
      level: "error",
      title: "Failed to rename project",
      description: "This connection cannot change projects in Laptop.",
    });
  });

  test("Remove, once confirmed, sends project.delete {projectId, force: true} per member and clears the scope's project", async () => {
    const { store, services, projectsAtom, target } = mounted();
    const deletes = recordCommand(services.projectCommands, "delete", (request) => {
      services.registry.update(projectsAtom, (rows) => rows.filter((row) => (row as { id: string }).id !== request.input.projectId));
      return Effect.succeed(undefined);
    });
    const members = target().group.memberProjects;
    const removing = store.actions.projectSettings!.remove(target(), members);
    for (let tries = 0; tries < 50 && store.getState().modal.kind !== "confirm"; tries++) await Bun.sleep(1);
    const modal = store.getState().modal;
    if (modal.kind !== "confirm") throw new Error("the removal was not confirmed first");
    expect(modal).toMatchObject({ title: "Remove project", confirmLabel: "Remove", destructive: true });
    expect(modal.message.split("\n")[0]).toBe('Remove project "acme/repo"?');
    expect(deletes).toEqual([]);
    store.actions.resolveConfirm!(modal.confirmId, true);
    await removing;
    expect(deletes).toEqual([
      { environmentId: "env-a", input: { projectId: "p-a", force: true } },
      { environmentId: "env-b", input: { projectId: "p-b", force: true } },
    ]);
    expect(store.getState().settingsScope).toEqual({});
  });

  test("removing one checkout keeps the group and moves the active draft to the checkout that remains", async () => {
    const { store, services, projectsAtom, target } = mounted();
    recordCommand(services.projectCommands, "delete", (request) => {
      services.registry.update(projectsAtom, (rows) => rows.filter((row) => (row as { id: string }).id !== request.input.projectId));
      return Effect.succeed(undefined);
    });
    store.actions.setActiveDraft!({
      draftId: "draft-1", projectId: "p-b", environmentId: "env-b", projectTitle: "repo", envMode: "worktree",
      branch: "feature", worktreePath: "/srv/repo-wt",
    });
    const group = target();
    const removed = group.group.memberProjects.filter((member) => member.id === "p-b");
    const removing = store.actions.projectSettings!.remove({ ...group, group: { ...group.group, memberProjects: removed }, hasOtherMembers: true }, removed);
    for (let tries = 0; tries < 50 && store.getState().modal.kind !== "confirm"; tries++) await Bun.sleep(1);
    const modal = store.getState().modal;
    if (modal.kind !== "confirm") throw new Error("the removal was not confirmed first");
    expect(modal.title).toBe("Remove checkout");
    store.actions.resolveConfirm!(modal.confirmId, true);
    await removing;
    expect(store.getState().activeDraft).toMatchObject({ draftId: "draft-1", projectId: "p-a", environmentId: "env-a", branch: null, worktreePath: null });
    expect(store.getState().settingsScope?.project).toBeString();
  });

  test("pinProject pins every member of the project's group with web's request, and only where pinning is allowed", async () => {
    const { store, services } = mounted();
    const updates = recordCommand(services.projectCommands, "update");
    expect(store.getState().projects.map((summary) => [summary.id, summary.pinned, summary.canPin])).toEqual([
      ["p-a", false, true],
      ["p-b", false, true],
    ]);
    store.actions.pinProject!("p-b", true);
    await Bun.sleep(5);
    expect(updates).toEqual([
      { environmentId: "env-a", input: { projectId: "p-a", pinned: true } },
      { environmentId: "env-b", input: { projectId: "p-b", pinned: true } },
    ]);
  });

  test("pinProject does nothing without operate scope", async () => {
    const { store, services } = mounted([]);
    const updates = recordCommand(services.projectCommands, "update");
    expect(store.getState().projects.map((summary) => summary.canPin)).toEqual([false, false]);
    store.actions.pinProject!("p-a", true);
    await Bun.sleep(5);
    expect(updates).toEqual([]);
  });

  test("openProjectSettings selects the project's group (no machine) and opens the Projects page", () => {
    const { store } = mounted();
    const key = settingsScopeContextOf(store.getState(), "scoped").groups[0]!.projectKey;
    store.actions.selectSettingsScope?.({ machine: "env-b" });
    store.actions.openProjectSettings!("p-b");
    expect(store.getState().settingsScope).toEqual({ project: key });
    expect(store.getState().settingsCategory).toBe("projects");
    expect(store.getState().modal.kind).toBe("settings");
  });

  test("the grouping rule is stored as a client setting keyed by the checkout, and the page follows the checkout to its new group", () => {
    const { store, target } = mounted();
    const group = target();
    const checkout = group.group.memberProjects.find((member) => member.id === "p-b")!;
    const key = group.group.projectKey;
    store.actions.selectSettingsScope?.({ project: key, machine: "env-b", checkout: checkout.physicalProjectKey });

    store.actions.projectSettings!.setCheckoutGrouping(checkout, "separate");
    expect(store.getState().clientSettings?.sidebarProjectGroupingOverrides).toEqual({ [checkout.physicalProjectKey]: "separate" });
    // Keeping the checkout separate takes it out of the repository group, so its settings page moves with it.
    expect(store.getState().settingsScope).toEqual({ project: checkout.physicalProjectKey, machine: "env-b", checkout: checkout.physicalProjectKey });

    store.actions.projectSettings!.setCheckoutGrouping(checkout, "inherit");
    expect(store.getState().clientSettings?.sidebarProjectGroupingOverrides).toEqual({});
    expect(store.getState().settingsScope).toEqual({ project: key, machine: "env-b", checkout: checkout.physicalProjectKey });
  });
});
