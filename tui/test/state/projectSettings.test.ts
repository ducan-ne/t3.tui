/**
 * Settings › Projects logic and writes against fake deps that record each request. Web keeps this behavior
 * in `hooks/useProjectGroupUpdate.ts` (the group update, pin) and `components/settings/ProjectSettingsPanel.tsx`
 * (rename, icon, archive, removal), so each test names the web code it mirrors.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  canOrganizeProjectGroup,
  canPinProjectGroup,
  createProjectSettings,
  IDLE_PROJECT_SETTINGS,
  projectSettingsTarget,
  type ProjectSettingsDependencies,
  type ProjectSettingsTarget,
  type ProjectSettingsView,
} from "../../src/state/projectSettings.ts";
import type { ProviderCommandResult } from "../../src/state/providerInstanceWrites.ts";
import { resolveSettingsScope, type SettingsScopeGroup, type SettingsScopeMember } from "../../src/state/scopedSettings.ts";
import { resolveSettingsScopeContext, type SettingsScopeContext } from "../../src/state/settingsScopeContext.ts";
import type { SettingsNotice } from "../../src/state/settingsWrites.ts";
import type { EnvironmentId, ProjectId } from "../../src/t3-bridge/index.ts";
import type { TuiEnvironmentSummary } from "../../src/ui/types.ts";

const LOCAL = "env-local" as EnvironmentId;
const REMOTE = "env-remote" as EnvironmentId;

function member(
  environmentId: EnvironmentId,
  id: string,
  extra: Partial<SettingsScopeMember> = {},
): SettingsScopeMember {
  return {
    id: id as ProjectId,
    environmentId,
    title: "repo",
    workspaceRoot: `/${environmentId}/${id}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    physicalProjectKey: `${environmentId}:${id}`,
    environmentLabel: environmentId === LOCAL ? "Laptop" : "Server",
    ...extra,
  } as SettingsScopeMember;
}

function group(members: readonly SettingsScopeMember[], extra: Partial<SettingsScopeGroup> = {}): SettingsScopeGroup {
  return {
    projectKey: "github.com/acme/repo",
    displayName: "acme/repo",
    workspaceRoot: members[0]!.workspaceRoot,
    archived: false,
    pinned: false,
    representative: members[0]!,
    memberProjects: members,
    ...extra,
  };
}

function targetOf(g: SettingsScopeGroup, members: readonly SettingsScopeMember[] = g.memberProjects): ProjectSettingsTarget {
  return {
    group: { ...g, title: members[0]!.title, faviconPath: null, projectIcon: null, memberProjects: members },
    allMembers: g.memberProjects,
    hasOtherMembers: members.length < g.memberProjects.length,
  };
}

const ok = (): ProviderCommandResult<unknown> => ({ _tag: "Success", value: undefined });
const failed = (message: string): ProviderCommandResult<unknown> => ({ _tag: "Failure", cause: Cause.fail(new Error(message)) });

interface Rig {
  readonly deps: ProjectSettingsDependencies;
  readonly updates: Array<{ environmentId: string; input: Record<string, unknown> }>;
  readonly deletes: Array<{ environmentId: string; input: Record<string, unknown> }>;
  readonly notices: SettingsNotice[];
  readonly views: ProjectSettingsView[];
  readonly scopes: unknown[];
  readonly clientPatches: unknown[];
  readonly confirms: Array<{ title: string; message: string; confirmLabel: string; destructive: boolean }>;
  readonly moves: Array<[string, string | null]>;
  readonly state: {
    ready: Set<string>;
    operate: Set<string>;
    reply: (request: { environmentId: string; input: Record<string, unknown> }) => ProviderCommandResult<unknown>;
    deleteReply: (request: { environmentId: string; input: Record<string, unknown> }) => ProviderCommandResult<unknown>;
    confirmed: boolean;
    onUpdate: () => void;
    threads: unknown[];
    unloaded: number;
    search: { project?: string; machine?: string; checkout?: string };
    context: SettingsScopeContext | null;
    grouping: { sidebarProjectGroupingMode: "repository" | "repository_path" | "separate"; sidebarProjectGroupingOverrides: Record<string, "repository" | "repository_path" | "separate"> };
  };
}

function rig(): Rig {
  const updates: Rig["updates"] = [];
  const deletes: Rig["deletes"] = [];
  const notices: SettingsNotice[] = [];
  const views: ProjectSettingsView[] = [];
  const scopes: unknown[] = [];
  const clientPatches: unknown[] = [];
  const confirms: Rig["confirms"] = [];
  const moves: Rig["moves"] = [];
  const state: Rig["state"] = {
    ready: new Set([LOCAL, REMOTE]),
    operate: new Set([LOCAL, REMOTE]),
    reply: () => ok(),
    deleteReply: () => ok(),
    confirmed: true,
    onUpdate: () => {},
    threads: [],
    unloaded: 0,
    search: {},
    context: null,
    grouping: { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: {} },
  };
  const deps: ProjectSettingsDependencies = {
    updateProject: async (request) => {
      updates.push(request as never);
      const result = state.reply(request as never);
      state.onUpdate();
      return result;
    },
    deleteProject: async (request) => {
      deletes.push(request as never);
      return state.deleteReply(request as never);
    },
    readSessionState: (environmentId) =>
      AsyncResult.success({ authenticated: true, permissions: state.operate.has(environmentId) ? ["orchestration:operate"] : [] } as never),
    environmentReady: (environmentId) => state.ready.has(environmentId),
    readContext: () => state.context ?? ({ search: state.search, groups: [] } as unknown as SettingsScopeContext),
    readGroupingSettings: () => state.grouping,
    selectScope: (search) => scopes.push(search),
    updateClientSettings: (patch) => clientPatches.push(patch),
    readThreads: () => state.threads as never,
    snapshotSequence: () => undefined,
    unloadedThreadCount: () => state.unloaded,
    waitForRemoval: async () => true,
    moveDraft: (from, to) => moves.push([`${from.environmentId}:${from.id}`, to === null ? null : `${to.environmentId}:${to.id}`]),
    confirm: async (request) => {
      confirms.push(request);
      return state.confirmed;
    },
    notify: (notice) => notices.push(notice),
    publish: (view) => views.push(view),
  };
  return { deps, updates, deletes, notices, views, scopes, clientPatches, confirms, moves, state };
}

const local = member(LOCAL, "p-local");
const remote = member(REMOTE, "p-remote");

describe("group update (web useProjectGroupUpdate.updateProjectGroup)", () => {
  test("rename sends one project.update {projectId, title} per member, in group order", async () => {
    const r = rig();
    const saved = await createProjectSettings(r.deps).actions.rename(targetOf(group([local, remote])), "  Renamed  ");
    expect(saved).toBe(true);
    expect(r.updates).toEqual([
      { environmentId: LOCAL, input: { projectId: "p-local", title: "Renamed" } },
      { environmentId: REMOTE, input: { projectId: "p-remote", title: "Renamed" } },
    ]);
    expect(r.notices).toEqual([]);
  });

  test("a failure on the second member stops there and names its environment: 'Failed to rename project on Server'", async () => {
    const r = rig();
    r.state.reply = (request) => (request.environmentId === REMOTE ? failed("server said no") : ok());
    const saved = await createProjectSettings(r.deps).actions.rename(targetOf(group([local, remote])), "Renamed");
    expect(saved).toBe(false);
    expect(r.updates.map((update) => update.environmentId)).toEqual([LOCAL, REMOTE]);
    expect(r.notices).toEqual([{ level: "error", title: "Failed to rename project on Server", description: "server said no" }]);
  });

  test("a lone checkout reports the bare title, and an unlabeled member says 'the current environment'", async () => {
    const one = rig();
    one.state.reply = () => failed("nope");
    await createProjectSettings(one.deps).actions.rename(targetOf(group([local])), "Renamed");
    expect(one.notices[0]?.title).toBe("Failed to rename project");

    const unlabeled = rig();
    unlabeled.state.reply = () => failed("nope");
    const a = member(LOCAL, "a", { environmentLabel: null });
    const b = member(REMOTE, "b", { environmentLabel: null });
    await createProjectSettings(unlabeled.deps).actions.rename(targetOf(group([a, b])), "Renamed");
    expect(unlabeled.notices[0]?.title).toBe("Failed to rename project on the current environment");
  });

  test("every member must be connected: nothing is written and the notice names the environment", async () => {
    const r = rig();
    r.state.ready.delete(REMOTE);
    await createProjectSettings(r.deps).actions.rename(targetOf(group([local, remote])), "Renamed");
    expect(r.updates).toEqual([]);
    expect(r.notices).toEqual([{ level: "error", title: "Failed to rename project", description: "Connect Server and try again." }]);
  });

  test("a member without operate scope blocks every write: 'This connection cannot change projects in Server.'", async () => {
    const r = rig();
    r.state.operate.delete(REMOTE);
    await createProjectSettings(r.deps).actions.rename(targetOf(group([local, remote])), "Renamed");
    expect(r.updates).toEqual([]);
    expect(r.notices).toEqual([
      { level: "error", title: "Failed to rename project", description: "This connection cannot change projects in Server." },
    ]);
  });

  test("access revoked during the first write stops before the next member", async () => {
    const r = rig();
    r.state.onUpdate = () => r.state.operate.delete(REMOTE);
    await createProjectSettings(r.deps).actions.rename(targetOf(group([local, remote])), "Renamed");
    expect(r.updates.map((update) => update.environmentId)).toEqual([LOCAL]);
    expect(r.notices[0]?.description).toBe("This connection cannot change projects in Server.");
  });

  test("an interrupted write is not reported", async () => {
    const r = rig();
    r.state.reply = () => ({ _tag: "Failure", cause: Cause.interrupt(), interrupted: true });
    await createProjectSettings(r.deps).actions.rename(targetOf(group([local])), "Renamed");
    expect(r.notices).toEqual([]);
  });
});

describe("rename (web ProjectSettingsPanel renameGroup)", () => {
  test("an empty title writes nothing and warns 'Project title cannot be empty'", async () => {
    const r = rig();
    const saved = await createProjectSettings(r.deps).actions.rename(targetOf(group([local])), "   ");
    expect(saved).toBe(false);
    expect(r.updates).toEqual([]);
    expect(r.notices.map((notice) => [notice.level, notice.title])).toEqual([["warning", "Project title cannot be empty"]]);
  });

  test("a title every member already has as a custom title is not written again", async () => {
    const r = rig();
    const named = member(LOCAL, "p", { title: "Mine", hasCustomTitle: true });
    expect(await createProjectSettings(r.deps).actions.rename(targetOf(group([named])), "Mine")).toBe(true);
    expect(r.updates).toEqual([]);
    // The same title on a member whose title is only the folder default still marks it as chosen.
    const folder = member(LOCAL, "q", { title: "Mine" });
    await createProjectSettings(r.deps).actions.rename(targetOf(group([folder])), "Mine");
    expect(r.updates).toEqual([{ environmentId: LOCAL, input: { projectId: "q", title: "Mine" } }]);
  });

  test("Reset on a scratch project writes the scratch title 'No project'", async () => {
    const r = rig();
    const scratch = member(LOCAL, "s", { title: "Chat", isScratch: true });
    await createProjectSettings(r.deps).actions.resetName(targetOf(group([scratch])));
    expect(r.updates).toEqual([{ environmentId: LOCAL, input: { projectId: "s", title: "No project" } }]);
  });
});

describe("project icon reset (web ProjectSettingsPanel setProjectIcon(defaultProjectIcon))", () => {
  test("each member gets its own default: no icon, or the scratch icon for a scratch project; the page locks while saving", async () => {
    const r = rig();
    const plain = member(LOCAL, "plain", { faviconPath: "icon.svg" });
    const scratch = member(REMOTE, "scratch", { isScratch: true });
    await createProjectSettings(r.deps).actions.resetIcon(targetOf(group([plain, scratch])));
    expect(r.updates).toEqual([
      { environmentId: LOCAL, input: { projectId: "plain", faviconPath: null, projectIcon: null } },
      {
        environmentId: REMOTE,
        input: { projectId: "scratch", faviconPath: null, projectIcon: { kind: "lucide", name: "message-square-dashed", color: "gray" } },
      },
    ]);
    expect(r.views).toEqual([{ ...IDLE_PROJECT_SETTINGS, savingIcon: true }, IDLE_PROJECT_SETTINGS]);
  });

  test("a failure is titled 'Failed to update project icon'", async () => {
    const r = rig();
    r.state.reply = () => failed("nope");
    await createProjectSettings(r.deps).actions.resetIcon(targetOf(group([local])));
    expect(r.notices[0]?.title).toBe("Failed to update project icon");
    expect(r.views.at(-1)).toEqual(IDLE_PROJECT_SETTINGS);
  });
});

describe("pin and archive (web useProjectPin, ProjectSettingsPanel organize)", () => {
  test("pinning a group pins every member; titles are 'Failed to pin project' / 'Failed to unpin project'", async () => {
    const r = rig();
    const settings = createProjectSettings(r.deps);
    await settings.actions.setGroupPinned([local, remote], true);
    expect(r.updates).toEqual([
      { environmentId: LOCAL, input: { projectId: "p-local", pinned: true } },
      { environmentId: REMOTE, input: { projectId: "p-remote", pinned: true } },
    ]);
    r.state.reply = () => failed("nope");
    await settings.actions.setGroupPinned([local], true);
    await settings.actions.setGroupPinned([local], false);
    expect(r.notices.map((notice) => notice.title)).toEqual(["Failed to pin project", "Failed to unpin project"]);
  });

  test("organize writes to every member of the project even when one machine is scoped, and locks the page meanwhile", async () => {
    const r = rig();
    const g = group([local, remote]);
    const scoped = targetOf(g, [remote]);
    await createProjectSettings(r.deps).actions.setArchived(scoped, true);
    expect(r.updates).toEqual([
      { environmentId: LOCAL, input: { projectId: "p-local", archived: true } },
      { environmentId: REMOTE, input: { projectId: "p-remote", archived: true } },
    ]);
    expect(r.views).toEqual([{ ...IDLE_PROJECT_SETTINGS, organizing: true }, IDLE_PROJECT_SETTINGS]);
  });

  test("archive failure titles: 'Failed to archive project' / 'Failed to unarchive project'", async () => {
    const r = rig();
    r.state.reply = () => failed("nope");
    const settings = createProjectSettings(r.deps);
    await settings.actions.setArchived(targetOf(group([local])), true);
    await settings.actions.setArchived(targetOf(group([local])), false);
    expect(r.notices.map((notice) => notice.title)).toEqual(["Failed to archive project", "Failed to unarchive project"]);
  });

  test("pinning needs operate scope and projectOrganization on every member's environment", () => {
    const environment = (environmentId: string, allowed: boolean, organization: boolean) =>
      ({
        environmentId,
        phase: "connected",
        orchestrationOperateAllowed: allowed,
        serverConfig: { environment: { capabilities: { projectOrganization: organization } } },
      }) as unknown as TuiEnvironmentSummary;
    const members = [local, remote];
    expect(canPinProjectGroup(members, [environment(LOCAL, true, true), environment(REMOTE, true, true)])).toBe(true);
    expect(canPinProjectGroup(members, [environment(LOCAL, true, true), environment(REMOTE, false, true)])).toBe(false);
    expect(canPinProjectGroup(members, [environment(LOCAL, true, true), environment(REMOTE, true, false)])).toBe(false);
    expect(canOrganizeProjectGroup(members, [environment(LOCAL, false, true), environment(REMOTE, false, true)])).toBe(true);
    expect(canPinProjectGroup(members, [environment(LOCAL, true, true)])).toBe(false);
  });
});

describe("removal (web ProjectSettingsPanel removeMembers)", () => {
  const thread = (environmentId: string, projectId: string) => ({
    environmentId,
    projectId,
    lineage: { rootThreadId: "t", parentThreadId: null, relationshipToParent: null },
  });

  test("confirms with planProjectRemoval's message, then deletes {projectId, force: true} per member", async () => {
    const r = rig();
    r.state.threads = [thread(LOCAL, "p-local"), thread(LOCAL, "p-local"), thread(REMOTE, "p-remote")];
    const g = group([local, remote]);
    await createProjectSettings(r.deps).actions.remove(targetOf(g), g.memberProjects);
    expect(r.confirms).toEqual([
      {
        title: "Remove project",
        message:
          'Remove project "acme/repo" and delete its 3 threads?\nThis removes 2 grouped project entries.\nThose threads and any archived threads are deleted from T3 Code. Provider sessions are kept.\nThis removes only the project entries, not the files on disk.\nThis action cannot be undone.',
        confirmLabel: "Remove",
        destructive: true,
      },
    ]);
    expect(r.deletes).toEqual([
      { environmentId: LOCAL, input: { projectId: "p-local", force: true } },
      { environmentId: REMOTE, input: { projectId: "p-remote", force: true } },
    ]);
  });

  test("threads this client does not hold count towards the confirm", async () => {
    const r = rig();
    r.state.unloaded = 4;
    const g = group([local]);
    await createProjectSettings(r.deps).actions.remove(targetOf(g), g.memberProjects);
    expect(r.confirms[0]?.message.split("\n")[0]).toBe('Remove project "repo" and delete its 4 threads?');
  });

  test("declining deletes nothing", async () => {
    const r = rig();
    r.state.confirmed = false;
    const g = group([local, remote]);
    await createProjectSettings(r.deps).actions.remove(targetOf(g), g.memberProjects);
    expect(r.deletes).toEqual([]);
    expect(r.scopes).toEqual([]);
  });

  test("a checkout removed from a larger group is a 'checkout' confirm, keeps the scope, and moves its draft to a remaining member", async () => {
    const r = rig();
    const g = group([local, remote]);
    await createProjectSettings(r.deps).actions.remove(targetOf(g, [remote]), [remote]);
    expect(r.confirms[0]).toMatchObject({ title: "Remove checkout" });
    expect(r.confirms[0]?.message.split("\n")[0]).toBe('Remove checkout "repo"?');
    expect(r.deletes).toEqual([{ environmentId: REMOTE, input: { projectId: "p-remote", force: true } }]);
    expect(r.moves).toEqual([[`${REMOTE}:p-remote`, `${LOCAL}:p-local`]]);
    expect(r.scopes).toEqual([]);
  });

  test("removing the whole group clears the scope's project and checkout but keeps its machine; its drafts have nowhere to go", async () => {
    const r = rig();
    r.state.search = { project: "github.com/acme/repo", machine: REMOTE };
    const g = group([local, remote]);
    await createProjectSettings(r.deps).actions.remove(targetOf(g), g.memberProjects);
    expect(r.scopes).toEqual([{ machine: REMOTE }]);
    expect(r.moves).toEqual([[`${LOCAL}:p-local`, null], [`${REMOTE}:p-remote`, null]]);
  });

  test("a machine that dropped during the confirm stops the removal (web checkProjectConnection)", async () => {
    const r = rig();
    const g = group([local, remote]);
    const droppingConfirm = async () => {
      r.state.ready.delete(REMOTE);
      return true;
    };
    await createProjectSettings({ ...r.deps, confirm: droppingConfirm }).actions.remove(targetOf(g), g.memberProjects);
    expect(r.deletes).toEqual([]);
    expect(r.notices).toEqual([{ level: "error", title: "Failed to remove project", description: "Connect Server and try again." }]);
  });

  test("a delete failure is 'Failed to remove \"<title>\"' and later members are left alone", async () => {
    const r = rig();
    r.state.deleteReply = () => failed("cannot delete");
    const g = group([local, remote]);
    await createProjectSettings(r.deps).actions.remove(targetOf(g), g.memberProjects);
    expect(r.deletes.map((request) => request.environmentId)).toEqual([LOCAL]);
    expect(r.notices).toEqual([{ level: "error", title: 'Failed to remove "repo"', description: "cannot delete" }]);
    expect(r.scopes).toEqual([]);
  });

  test("access is checked before the confirm and again after it: 'Failed to remove project'", async () => {
    const before = rig();
    before.state.operate.delete(LOCAL);
    const g = group([local]);
    await createProjectSettings(before.deps).actions.remove(targetOf(g), g.memberProjects);
    expect(before.confirms).toEqual([]);
    expect(before.notices[0]).toMatchObject({ title: "Failed to remove project", description: "This connection cannot change projects in Laptop." });

    const after = rig();
    const revokingConfirm = async () => {
      after.state.operate.delete(LOCAL);
      return true;
    };
    await createProjectSettings({ ...after.deps, confirm: revokingConfirm }).actions.remove(targetOf(g), g.memberProjects);
    expect(after.deletes).toEqual([]);
    expect(after.notices[0]?.title).toBe("Failed to remove project");
  });
});

describe("checkout grouping rule (web CheckoutGroupingSelect)", () => {
  test("stores the override under the checkout's physical key and removes it for 'inherit'", () => {
    const r = rig();
    const settings = createProjectSettings(r.deps);
    const checkout = member(LOCAL, "p");
    r.state.grouping = { sidebarProjectGroupingMode: "repository", sidebarProjectGroupingOverrides: { other: "repository_path" } };
    settings.actions.setCheckoutGrouping(checkout, "separate");
    r.state.grouping = {
      sidebarProjectGroupingMode: "repository",
      sidebarProjectGroupingOverrides: { [checkout.physicalProjectKey]: "separate", other: "repository_path" },
    };
    settings.actions.setCheckoutGrouping(checkout, "inherit");
    expect(r.clientPatches).toEqual([
      { sidebarProjectGroupingOverrides: { other: "repository_path", [checkout.physicalProjectKey]: "separate" } },
      { sidebarProjectGroupingOverrides: { other: "repository_path" } },
    ]);
  });

  test("the scope follows the checkout to the group it joins (web ProjectSettingsPanel keeps `lastSelection`)", () => {
    const r = rig();
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/repo",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" },
      displayName: "repo",
    };
    const project = (id: string, workspaceRoot: string) => ({
      id, environmentId: LOCAL, title: "repo", workspaceRoot, repositoryIdentity, defaultModelSelection: null, scripts: [],
      createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
    });
    const environments = [{ environmentId: LOCAL, label: "Laptop", phase: "connected" }] as unknown as TuiEnvironmentSummary[];
    const contextFor = (search: object) =>
      resolveSettingsScopeContext({
        mode: "scoped",
        search,
        projects: [project("a", "/work/a"), project("b", "/work/b")] as never,
        clientSettings: r.state.grouping,
        environments,
        pendingWrites: [],
      });
    const grouped = contextFor({});
    expect(grouped.groups).toHaveLength(1);
    const [, second] = grouped.groups[0]!.memberProjects;
    const search = { project: grouped.groups[0]!.projectKey, machine: LOCAL, checkout: second!.physicalProjectKey };
    r.state.context = contextFor(search);

    createProjectSettings(r.deps).actions.setCheckoutGrouping(second!, "separate");

    // Keeping "b" separate splits it out of the repository group; the page follows it.
    expect(r.scopes).toEqual([{ project: second!.physicalProjectKey, machine: LOCAL, checkout: second!.physicalProjectKey }]);
  });
});

describe("projectSettingsTarget (web ProjectsSettings: the panel shows for a project or checkout scope)", () => {
  const environments = [
    { environmentId: LOCAL, label: "Laptop" },
    { environmentId: REMOTE, label: "Server" },
  ];
  const g = group([local, remote]);
  const contextFor = (search: { project?: string; machine?: string; checkout?: string }) =>
    ({ scope: resolveSettingsScope(search, [g], environments as never) }) as unknown as SettingsScopeContext;

  test("a project scope is the whole group, a machine or checkout narrows the members, and the rest has no target", () => {
    const whole = projectSettingsTarget(contextFor({ project: g.projectKey }));
    expect(whole?.group.memberProjects).toEqual([local, remote]);
    expect(whole?.hasOtherMembers).toBe(false);

    const onRemote = projectSettingsTarget(contextFor({ project: g.projectKey, machine: REMOTE }));
    expect(onRemote?.group.memberProjects).toEqual([remote]);
    expect(onRemote?.allMembers).toEqual([local, remote]);
    expect(onRemote?.hasOtherMembers).toBe(true);
    // Web names a narrowed scope after its own members (deriveProjectGroupLabel).
    expect(onRemote?.group.displayName).toBe("repo");

    expect(projectSettingsTarget(contextFor({}))).toBeNull();
    expect(projectSettingsTarget(contextFor({ project: "missing" }))).toBeNull();
  });
});
