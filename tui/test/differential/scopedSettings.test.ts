/**
 * The TUI's settings scope and write planner (tui/src/state/scopedSettings.ts) against the web
 * client's own (apps/web/src/components/settings/{settingsScope,settingsScopeAxis,scopedSettings}.ts),
 * fed the same environments, projects, scopes and patches.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";

import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "../../src/t3-bridge/index.ts";
import * as Tui from "../../src/state/scopedSettings.ts";
import { importWebLogic, registerWebUiStubs } from "./webLogic.ts";

// The web modules are typed by their TUI counterparts: importing their own types would pull the
// web app's sources into the TUI typecheck.
type TuiScoped = typeof Tui;
type WebScoped = Pick<
  TuiScoped,
  | "selectScopedSettingsEnvironments"
  | "resolveScopedSettingsTargets"
  | "scopedSettingsAreMixed"
  | "scopedSettingsSource"
  | "planScopedSettingsPatch"
  | "planScopedSettingsClear"
  | "listProjectOverrides"
  | "planProjectOverridesClear"
  | "applyPendingScopedWrites"
  | "settlePendingScopedWrites"
  | "createScopedSettingsWriter"
  | "narrowSettingsScope"
  | "pickSettingField"
  | "overrideChangesField"
>;
type WebScope = Pick<TuiScoped, "resolveSettingsScope">;
interface WebAxis {
  readonly ALL_ENVIRONMENTS_VALUE: string;
  readonly ALL_PROJECTS_VALUE: string;
  settingsScopeEnvironmentLabels(...args: Parameters<TuiScoped["settingsScopeEnvironmentLabels"]>): ReturnType<TuiScoped["settingsScopeEnvironmentLabels"]>;
  settingsScopeEnvironmentLabel(...args: Parameters<TuiScoped["settingsScopeEnvironmentLabel"]>): string;
  settingsScopeProjectMachines(...args: Parameters<TuiScoped["settingsScopeProjectMachines"]>): string[];
  countProjectDisplayNames(groups: readonly Tui.SettingsScopeGroup[]): ReadonlyMap<string, number>;
  environmentAxisValue(search: Tui.SettingsScopeSearch, resolvedEnvironmentId?: string | null): string;
  projectScopeMenuGroups(...args: Parameters<TuiScoped["projectScopeMenuGroups"]>): readonly Tui.SettingsScopeGroup[];
  settingsScopeCheckoutLabel(...args: Parameters<TuiScoped["settingsScopeCheckoutLabel"]>): string;
  selectSingleEnvironmentScope(...args: Parameters<TuiScoped["selectSingleEnvironmentScope"]>): Tui.SettingsScopeSearch;
  selectEnvironmentAxis(search: Tui.SettingsScopeSearch, value: string): Tui.SettingsScopeSearch;
  selectProjectAxis(search: Tui.SettingsScopeSearch, value: string): Tui.SettingsScopeSearch;
  settingsScopeCheckoutChoices(...args: Parameters<TuiScoped["settingsScopeCheckoutChoices"]>): readonly Tui.SettingsScopeMember[];
  selectCheckoutAxis(search: Tui.SettingsScopeSearch, checkout: Tui.SettingsScopeMember | null): Tui.SettingsScopeSearch;
}
interface WebGrouping {
  buildSidebarProjectSnapshots(input: Omit<Parameters<TuiScoped["buildSettingsScopeGroups"]>[0], "settings"> & {
    readonly settings: Parameters<TuiScoped["buildSettingsScopeGroups"]>[0]["settings"];
  }): Tui.SettingsScopeGroup[];
}

// The planner asks web's `versionSkew`, which pulls in React storage hooks.
registerWebUiStubs();
const web = await importWebLogic<WebScoped>("components/settings/scopedSettings.ts");
const webScope = await importWebLogic<WebScope>("components/settings/settingsScope.ts");
const webAxis = await importWebLogic<WebAxis>("components/settings/settingsScopeAxis.ts");
const webGrouping = await importWebLogic<WebGrouping>("sidebarProjectGrouping.ts");

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");
const envC = EnvironmentId.make("env-c");
const envD = EnvironmentId.make("env-d");
const projectA1 = ProjectId.make("project-a1");
const projectA2 = ProjectId.make("project-a2");
const projectB1 = ProjectId.make("project-b1");
const projectC1 = ProjectId.make("project-c1");

function settingsWith(patch: Partial<Record<keyof ServerSettings, unknown>>): ServerSettings {
  return { ...DEFAULT_SERVER_SETTINGS, ...patch } as ServerSettings;
}

const settingsA = settingsWith({
  defaultAutoPull: true,
  branchNamePrefix: "a",
  enableAgentBrowserAccess: false,
  idleCompaction: "beforeCacheExpires",
  compactIdleThreads: true,
  worktreeCleanup: { mode: "custom", rules: { worktreeKeepWhen: "never", worktreeAfterDays: 3 } },
  defaultModelSelection: { instanceId: "codex", model: "gpt-6", options: [{ id: "reasoningEffort", value: "high" }] },
  projectSettingsOverrides: {
    [projectA1]: {
      branchNamePrefix: "a1",
      sourceControlWritingStyle: { mode: "custom", customInstructions: "short", followChangeRequestTemplates: false },
      pullRequestMergeMethod: "squash",
    },
    [projectA2]: { defaultAutoPull: false },
  },
});
const settingsB = settingsWith({
  branchNamePrefix: "b",
  compactIdleThreads: false,
  projectSettingsOverrides: { [projectB1]: { defaultRuntimeMode: "approval-required" } },
});
const settingsC = settingsWith({ branchNamePrefix: "c" });

const environments: Tui.ScopedSettingsEnvironment[] = [
  { environmentId: envA, label: "Laptop", connection: { phase: "connected" }, serverConfig: { settings: settingsA } },
  { environmentId: envB, label: "Server", connection: { phase: "connected" }, serverConfig: { settings: settingsB } },
  { environmentId: envC, label: "Offline", connection: { phase: "offline" }, serverConfig: { settings: settingsC } },
  { environmentId: envD, label: "Booting", connection: { phase: "connected" }, serverConfig: null },
];

function project(id: ProjectId, environmentId: EnvironmentId, workspaceRoot: string, title: string, remote: string | null) {
  return {
    id,
    environmentId,
    title,
    workspaceRoot,
    repositoryIdentity:
      remote === null
        ? null
        : { canonicalKey: remote, locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${remote}.git` }, displayName: title },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  } as never;
}

// One repository checked out twice on env-a and once on env-b, plus a project only env-c has.
const projects = [
  project(projectA1, envA, "/work/app", "app", "github.com/acme/app"),
  project(projectA2, envA, "/work/app-copy", "app", "github.com/acme/app"),
  project(projectB1, envB, "/srv/app", "app", "github.com/acme/app"),
  project(projectC1, envC, "/home/tool", "tool", null),
];
const labels = new Map(environments.map((environment) => [environment.environmentId, environment.label]));
const groupingSettings = {
  sidebarProjectGroupingMode: DEFAULT_CLIENT_SETTINGS.sidebarProjectGroupingMode,
  sidebarProjectGroupingOverrides: DEFAULT_CLIENT_SETTINGS.sidebarProjectGroupingOverrides,
};
const tuiGroups = Tui.buildSettingsScopeGroups({
  projects,
  settings: groupingSettings,
  primaryEnvironmentId: envA,
  resolveEnvironmentLabel: (id) => labels.get(id) ?? null,
});
const webGroups = webGrouping
  .buildSidebarProjectSnapshots({
    projects,
    settings: groupingSettings,
    primaryEnvironmentId: envA,
    resolveEnvironmentLabel: (id) => labels.get(id) ?? null,
  })
  .sort((a, b) => a.displayName.localeCompare(b.displayName));

const appGroup = tuiGroups.find((group) => group.memberProjects.length === 3)!;
const toolGroup = tuiGroups.find((group) => group.memberProjects.length === 1)!;

const searches: Tui.SettingsScopeSearch[] = [
  {},
  { machine: envA },
  { machine: envC },
  { machine: "env-gone" },
  { project: appGroup.projectKey },
  { project: appGroup.projectKey, machine: envA },
  { project: appGroup.projectKey, machine: envB },
  { project: appGroup.projectKey, machine: envC },
  { project: appGroup.projectKey, checkout: appGroup.memberProjects.find((m) => m.id === projectA2)!.physicalProjectKey },
  { project: appGroup.projectKey, checkout: "gone" },
  { project: toolGroup.projectKey },
  { project: "gone" },
  { checkout: "orphan" },
];

const environmentRefs = environments.map(({ environmentId, label }) => ({ environmentId, label }));

/** The fields both scopes carry; the web group carries extra sidebar presentation fields. */
function scopeShape(scope: Tui.ResolvedSettingsScope | ReturnType<WebScope["resolveSettingsScope"]>) {
  return {
    kind: scope.kind,
    label: scope.label,
    environmentIds: scope.environmentIds,
    members: scope.members.map((member) => [member.environmentId, member.id, member.physicalProjectKey]),
    ...("environmentId" in scope ? { environmentId: scope.environmentId } : {}),
    ...("group" in scope ? { group: scope.group.projectKey } : {}),
    ...("checkout" in scope ? { checkout: scope.checkout.physicalProjectKey } : {}),
    ...("reason" in scope ? { reason: scope.reason, message: scope.message } : {}),
  };
}

const scopes = searches.map((search) => ({
  search,
  tui: Tui.resolveSettingsScope(search, tuiGroups, environmentRefs),
  web: webScope.resolveSettingsScope(search, webGroups, environmentRefs),
}));

const patches: Record<string, Tui.ScopedSettingsPatch> = {
  "client key": { notificationMode: "off" } as never,
  "environment-wide server key": { guestSharingEnabled: true },
  "project-scoped scalar": { branchNamePrefix: "feature" },
  "project-scoped null on non-nullable key": { branchNamePrefix: null } as never,
  "project-scoped null on nullable key": { pullRequestMergeMethod: null },
  "struct field": { sourceControlWritingStyle: { customInstructions: "terse" } } as never,
  "model change": { defaultModelSelection: { instanceId: "claude", model: "sonnet" } } as never,
  "model options only": { textGenerationModelSelection: { options: [{ id: "reasoningEffort", value: "high" }] } } as never,
  "worktree cleanup custom": { worktreeCleanup: { mode: "custom", rules: { worktreeOnMerge: true } } } as never,
  "worktree cleanup off": { worktreeCleanup: { mode: "off" } } as never,
  "storage cleanup worktree rule": { storageCleanup: { worktreeOnDelete: true } } as never,
  "storage cleanup other rule": { storageCleanup: { logsAfterDays: 14 } } as never,
  "idle compaction": { idleCompaction: "never" } as never,
  "client and server keys": { notificationMode: "off", branchNamePrefix: "mixed" } as never,
  "empty patch": {},
};

describe("settings scope resolution matches web", () => {
  test("project groups have the same keys, names and members", () => {
    expect(tuiGroups.map((group) => [group.projectKey, group.displayName, group.memberProjects.map((m) => [m.environmentId, m.id, m.physicalProjectKey, m.environmentLabel])])).toEqual(
      webGroups.map((group) => [group.projectKey, group.displayName, group.memberProjects.map((m) => [m.environmentId, m.id, m.physicalProjectKey, m.environmentLabel])]),
    );
  });

  for (const { search, tui, web: webResolved } of scopes) {
    test(`resolves ${JSON.stringify(search)}`, () => {
      expect(scopeShape(tui)).toEqual(scopeShape(webResolved));
    });
  }

  test("single-environment pages pin the same environment", () => {
    for (const { search, tui, web: webResolved } of scopes) {
      for (const primary of [envA, envB, null]) {
        expect(Tui.selectSingleEnvironmentScope(search, tui, environments, primary)).toEqual(
          webAxis.selectSingleEnvironmentScope(search, webResolved, environments as never, primary),
        );
      }
    }
  });

  test("single-environment pages skip a disconnected first environment", () => {
    const reordered = [environments[2]!, environments[3]!, environments[1]!, environments[0]!];
    const refs = reordered.map(({ environmentId, label }) => ({ environmentId, label }));
    for (const search of [{}, { project: appGroup.projectKey }]) {
      const tuiScope = Tui.resolveSettingsScope(search, tuiGroups, refs);
      const webResolved = webScope.resolveSettingsScope(search, webGroups, refs);
      expect(Tui.selectSingleEnvironmentScope(search, tuiScope, reordered, null)).toEqual(
        webAxis.selectSingleEnvironmentScope(search, webResolved, reordered as never, null),
      );
    }
    expect(Tui.selectSingleEnvironmentScope({}, Tui.resolveSettingsScope({}, tuiGroups, refs), reordered, null)).toEqual({ machine: envD });
  });

  test("axis selections and checkout choices match", () => {
    for (const { search } of scopes) {
      expect(Tui.selectEnvironmentAxis(search, envB)).toEqual(webAxis.selectEnvironmentAxis(search, envB));
      expect(Tui.selectEnvironmentAxis(search, null)).toEqual(webAxis.selectEnvironmentAxis(search, webAxis.ALL_ENVIRONMENTS_VALUE));
      expect(Tui.selectProjectAxis(search, appGroup.projectKey)).toEqual(webAxis.selectProjectAxis(search, appGroup.projectKey));
      expect(Tui.selectProjectAxis(search, null)).toEqual(webAxis.selectProjectAxis(search, webAxis.ALL_PROJECTS_VALUE));
      for (const index of [0, 1]) {
        const tuiGroup = tuiGroups[index]!;
        const webGroup = webGroups[index]!;
        expect(Tui.settingsScopeCheckoutChoices(tuiGroup, search).map((m) => m.physicalProjectKey)).toEqual(
          webAxis.settingsScopeCheckoutChoices(webGroup, search).map((m) => m.physicalProjectKey),
        );
      }
      const checkout = appGroup.memberProjects[1]!;
      expect(Tui.selectCheckoutAxis(search, checkout)).toEqual(webAxis.selectCheckoutAxis(search, checkout as never));
      expect(Tui.selectCheckoutAxis(search, null)).toEqual(webAxis.selectCheckoutAxis(search, null));
    }
  });

  test("scope menus show the same values and labels", () => {
    // Two environments share a label, once with distinct addresses and once with the same one.
    const menuEnvironments: Tui.SettingsScopeMenuEnvironment[][] = [
      environments.map(({ environmentId, label }) => ({ environmentId, label })),
      [
        { environmentId: envA, label: "Mac", displayUrl: "http://mac.local:3773" },
        { environmentId: envB, label: "Mac", displayUrl: "http://studio.local:3773" },
        { environmentId: envC, label: "Box" },
      ],
      [
        { environmentId: envA, label: "Mac", displayUrl: "http://mac.local:3773" },
        { environmentId: envB, label: "Mac", displayUrl: "https://mac.local:3773/" },
        { environmentId: envC, label: "Mac", displayUrl: "not a url" },
      ],
      [{ environmentId: envA, label: "Only" }],
    ];
    for (const menu of menuEnvironments) {
      for (const environment of menu) {
        expect(Tui.settingsScopeEnvironmentLabels(environment, menu)).toEqual(webAxis.settingsScopeEnvironmentLabels(environment, menu));
        expect(Tui.settingsScopeEnvironmentLabel(environment, menu)).toBe(webAxis.settingsScopeEnvironmentLabel(environment, menu));
      }
      for (const [index, group] of tuiGroups.entries()) {
        for (const includeAddresses of [false, true]) {
          expect(Tui.settingsScopeProjectMachines(group, menu, includeAddresses)).toEqual(
            webAxis.settingsScopeProjectMachines(webGroups[index]!, menu, includeAddresses),
          );
        }
      }
    }
    for (const { search, tui, web: webResolved } of scopes) {
      expect(Tui.environmentAxisValue(search, tui) ?? webAxis.ALL_ENVIRONMENTS_VALUE).toBe(
        webAxis.environmentAxisValue(search, webResolved.kind === "checkout" ? webResolved.environmentId : null),
      );
      expect(Tui.projectScopeMenuGroups(tuiGroups, search).map((group) => group.projectKey)).toEqual(
        webAxis.projectScopeMenuGroups(webGroups, search).map((group) => group.projectKey),
      );
    }
    for (const [index, group] of tuiGroups.entries()) {
      expect([group.workspaceRoot, group.archived]).toEqual([webGroups[index]!.workspaceRoot, webGroups[index]!.archived]);
      const checkouts = Tui.settingsScopeCheckoutChoices(group, { machine: envA });
      for (const checkout of checkouts) {
        expect(Tui.settingsScopeCheckoutLabel(checkout, checkouts)).toBe(webAxis.settingsScopeCheckoutLabel(checkout, checkouts));
      }
    }
    const sameFolder = appGroup.memberProjects.map((member) => ({ ...member, workspaceRoot: `/${member.environmentId}/app` }));
    for (const checkout of sameFolder) {
      expect(Tui.settingsScopeCheckoutLabel(checkout, sameFolder)).toBe(webAxis.settingsScopeCheckoutLabel(checkout, sameFolder));
    }
  });
});

describe("settings targets match web", () => {
  for (const { search, tui, web: webResolved } of scopes) {
    test(`targets, mixed and source for ${JSON.stringify(search)}`, () => {
      const tuiSelected = Tui.selectScopedSettingsEnvironments(tui, environments, envA);
      const webSelected = web.selectScopedSettingsEnvironments(webResolved, environments as never, envA);
      expect(tuiSelected.environment?.environmentId ?? null).toEqual(webSelected.environment?.environmentId ?? null);
      const tuiTargets = Tui.resolveScopedSettingsTargets(tui, tuiSelected.connectedEnvironments);
      const webTargets = web.resolveScopedSettingsTargets(webResolved, webSelected.connectedEnvironments);
      expect(tuiTargets).toEqual(webTargets as never);
      for (const keys of [["branchNamePrefix"], ["defaultAutoPull", "branchNamePrefix"], ["guestSharingEnabled"], ["sourceControlWritingStyle"]] as const) {
        expect(Tui.scopedSettingsAreMixed(tuiTargets, keys)).toBe(web.scopedSettingsAreMixed(webTargets, keys));
        expect(Tui.scopedSettingsSource(tuiTargets, keys)).toBe(web.scopedSettingsSource(webTargets, keys));
      }
    });
  }
});

describe("settings write plans match web", () => {
  for (const { search, tui, web: webResolved } of scopes) {
    for (const [name, patch] of Object.entries(patches)) {
      test(`${name} in ${JSON.stringify(search)}`, () => {
        for (const deviceOnly of [false, true]) {
          expect(Tui.planScopedSettingsPatch(tui, environments, patch, { deviceOnly })).toEqual(
            web.planScopedSettingsPatch(webResolved, environments as never, patch as never, { deviceOnly }) as never,
          );
        }
      });
    }
    test(`override clears in ${JSON.stringify(search)}`, () => {
      for (const [keys, field] of [
        [["branchNamePrefix"], undefined],
        [["sourceControlWritingStyle"], "customInstructions"],
        [["sourceControlWritingStyle"], ["customInstructions", "mode"]],
        [["sourceControlWritingStyle", "pullRequestMergeMethod"], undefined],
        [["defaultAutoPull"], undefined],
      ] as const) {
        expect(Tui.planScopedSettingsClear(tui, environments, keys, field)).toEqual(
          web.planScopedSettingsClear(webResolved, environments as never, keys, field) as never,
        );
      }
    });
  }

  test("listing and clearing overrides across environments", () => {
    for (const [keys, field] of [
      [["branchNamePrefix"], undefined],
      [["sourceControlWritingStyle"], "customInstructions"],
      [["sourceControlWritingStyle"], "mode"],
      [["sourceControlWritingStyle"], ["mode", "followChangeRequestTemplates"]],
      [["defaultAutoPull", "defaultRuntimeMode"], undefined],
      [["guestSharingEnabled"], undefined],
    ] as const) {
      const listed = Tui.listProjectOverrides(environments, keys, field);
      expect(listed).toEqual(web.listProjectOverrides(environments as never, keys, field));
      const scopedKeys = (keys as readonly string[]).filter(Tui.isProjectScopedSettingKey);
      expect(Tui.planProjectOverridesClear(environments, listed, scopedKeys, field)).toEqual(
        web.planProjectOverridesClear(environments as never, listed, scopedKeys, field) as never,
      );
    }
  });
});

describe("narrowing a scope to the targets that take a write matches web", () => {
  for (const { search, tui, web: webResolved } of scopes) {
    test(JSON.stringify(search), () => {
      const targets = Tui.resolveScopedSettingsTargets(tui, environments.filter(Tui.isConnectedWithConfig));
      const kept = targets.slice(0, 1);
      expect(scopeShape(Tui.narrowSettingsScope(tui, kept))).toEqual(
        scopeShape(web.narrowSettingsScope(webResolved, kept)),
      );
    });
  }
});

describe("pending writes match web", () => {
  test("applying and settling queued writes gives the same settings", () => {
    const { tui, web: webResolved } = scopes[0]!;
    const tuiPlan = (current: readonly Tui.ScopedSettingsEnvironment[]) =>
      Tui.planScopedSettingsPatch(tui, current, { idleCompaction: "onReturn" } as never);
    const webPlan = (current: never) => web.planScopedSettingsPatch(webResolved, current, { idleCompaction: "onReturn" } as never);
    const save = {};
    const writes = (plan: typeof tuiPlan | typeof webPlan) => [
      { save, environmentId: envA, patch: { branchNamePrefix: "queued" } as ServerSettingsPatch },
      { save, environmentId: envB, patch: { idleCompaction: "onReturn" } as ServerSettingsPatch, plan },
      { save, environmentId: envB, patch: { branchNamePrefix: "later" } as ServerSettingsPatch, settledOver: settingsB },
      { save, environmentId: envB, patch: { branchNamePrefix: "stale" } as ServerSettingsPatch, settledOver: settingsA },
    ];
    expect(Tui.applyPendingScopedWrites(environments, writes(tuiPlan) as never)).toEqual(
      web.applyPendingScopedWrites(environments as never, writes(webPlan) as never) as never,
    );
    const read = (environmentId: EnvironmentId) =>
      environments.find((environment) => environment.environmentId === environmentId)?.serverConfig?.settings;
    // Each side keeps its own planner function on the write; compare everything else.
    const withoutPlan = (pending: readonly { readonly plan?: unknown }[]) => pending.map(({ plan: _plan, ...rest }) => rest);
    for (const saved of [undefined, settingsA, settingsWith({ branchNamePrefix: "pushed" })]) {
      expect(withoutPlan(Tui.settlePendingScopedWrites(writes(tuiPlan) as never, { save, environmentId: envA }, read, saved))).toEqual(
        withoutPlan(web.settlePendingScopedWrites(writes(webPlan) as never, { save, environmentId: envA }, read, saved)),
      );
    }
  });
});

describe("the scoped writer sends what web sends", () => {
  type Persist = Tui.ScopedSettingsPersistServer;

  /** Each environment echoes a save back as its new settings after the response. */
  function fakeServer(responses: (request: Parameters<Persist>[0]) => Awaited<ReturnType<Persist>>) {
    const settings = new Map(environments.flatMap((environment) =>
      environment.serverConfig ? [[environment.environmentId, environment.serverConfig.settings] as const] : []));
    const requests: unknown[] = [];
    const persist: Persist = async (request) => {
      requests.push(request);
      const result = responses(request);
      if (result._tag === "Success" && result.value) settings.set(request.environmentId, result.value);
      return result;
    };
    return { requests, persist, read: (environmentId: EnvironmentId) => settings.get(environmentId) ?? null };
  }

  const ok = (request: Parameters<Persist>[0]) => {
    const previous = environments.find((environment) => environment.environmentId === request.environmentId)!.serverConfig!.settings;
    return { _tag: "Success" as const, value: settingsWith({ ...previous, ...request.input.patch } as never) };
  };
  const dropsUnknown = (request: Parameters<Persist>[0]) => {
    const previous = environments.find((environment) => environment.environmentId === request.environmentId)!.serverConfig!.settings;
    return { _tag: "Success" as const, value: previous };
  };
  const failsOnB = (request: Parameters<Persist>[0]) =>
    request.environmentId === envB ? { _tag: "Failure" as const, cause: Cause.fail(new Error("denied on b")) } : ok(request);

  for (const [name, responses] of [["saved", ok], ["dropped", dropsUnknown], ["one environment fails", failsOnB]] as const) {
    for (const { search, tui, web: webResolved } of [scopes[0]!, scopes[4]!, scopes[8]!]) {
      test(`${name}: two quick saves in ${JSON.stringify(search)}`, async () => {
        const tuiServer = fakeServer(responses);
        const webServer = fakeServer(responses);
        const tuiWrite = Tui.createScopedSettingsWriter(tuiServer.read);
        const webWrite = web.createScopedSettingsWriter(webServer.read);
        const tuiClient: unknown[] = [];
        const webClient: unknown[] = [];
        const run = async (patch: Tui.ScopedSettingsPatch) => {
          const [tuiOutcome, webOutcome] = await Promise.all([
            tuiWrite(environments, (current) => Tui.planScopedSettingsPatch(tui, current, patch), tuiServer.persist, (p) => tuiClient.push(p)),
            webWrite(environments as never, (current) => web.planScopedSettingsPatch(webResolved, current, patch as never), webServer.persist as never, (p) => webClient.push(p)),
          ]);
          expect(tuiOutcome).toEqual(webOutcome as never);
        };
        await Promise.all([
          run({ branchNamePrefix: "first", notificationMode: "off" } as never),
          run({ sourceControlWritingStyle: { customInstructions: "second" } } as never),
          // Servers trim strings: " a " against a saved "a" is no change, not a dropped key.
          run({ branchNamePrefix: " a " } as never),
        ]);
        expect(tuiServer.requests).toEqual(webServer.requests);
        expect(tuiClient).toEqual(webClient);
      });
    }
  }

  test("a server as new as this client that drops a key has retired it", async () => {
    const newer = environments.map((environment) =>
      environment.serverConfig
        ? { ...environment, serverConfig: { ...environment.serverConfig, environment: { serverVersion: "9999.0.0" } } }
        : environment,
    );
    const { tui, web: webResolved } = scopes[0]!;
    const patch: Tui.ScopedSettingsPatch = { branchNamePrefix: "retired" };
    const tuiServer = fakeServer(dropsUnknown);
    const webServer = fakeServer(dropsUnknown);
    const tuiOutcome = await Tui.createScopedSettingsWriter(tuiServer.read)(
      newer, (current) => Tui.planScopedSettingsPatch(tui, current, patch), tuiServer.persist, () => {});
    const webOutcome = await web.createScopedSettingsWriter(webServer.read)(
      newer as never, (current) => web.planScopedSettingsPatch(webResolved, current, patch as never), webServer.persist as never, () => {});
    expect(tuiOutcome.failedEnvironments[0]?.message).toContain("no longer exists");
    expect(tuiOutcome).toEqual(webOutcome as never);
  });

  test("queued saves replan from the newest response while echoes arrive late", async () => {
    const { applyServerSettingsPatch } = await import("@t3tools/shared/serverSettings");
    /** The server applies each save; this client sees the first save's echo only when the third save starts. */
    function laggingServer() {
      const server = new Map<EnvironmentId, ServerSettings>();
      const view = new Map<EnvironmentId, ServerSettings>();
      for (const environment of environments) {
        if (environment.serverConfig) {
          server.set(environment.environmentId, environment.serverConfig.settings);
          view.set(environment.environmentId, environment.serverConfig.settings);
        }
      }
      const sent = new Map<EnvironmentId, ServerSettings[]>();
      const reads = new Map<EnvironmentId, number>();
      const requests: unknown[] = [];
      const persist: Persist = async (request) => {
        requests.push(request);
        const next = applyServerSettingsPatch(server.get(request.environmentId)!, request.input.patch);
        server.set(request.environmentId, next);
        sent.set(request.environmentId, [...(sent.get(request.environmentId) ?? []), next]);
        return { _tag: "Success", value: next };
      };
      const read = (environmentId: EnvironmentId) => {
        const count = (reads.get(environmentId) ?? 0) + 1;
        reads.set(environmentId, count);
        const first = sent.get(environmentId)?.[0];
        if (count === 5 && first) view.set(environmentId, first);
        return view.get(environmentId) ?? null;
      };
      return { requests, persist, read };
    }

    for (const { tui, web: webResolved } of [scopes[0]!, scopes[4]!]) {
      const tuiServer = laggingServer();
      const webServer = laggingServer();
      const tuiWrite = Tui.createScopedSettingsWriter(tuiServer.read);
      const webWrite = web.createScopedSettingsWriter(webServer.read);
      const save = (patch: Tui.ScopedSettingsPatch) =>
        Promise.all([
          tuiWrite(environments, (current) => Tui.planScopedSettingsPatch(tui, current, patch), tuiServer.persist, () => {}),
          webWrite(environments as never, (current) => web.planScopedSettingsPatch(webResolved, current, patch as never), webServer.persist as never, () => {}),
        ]);
      await Promise.all([
        save({ branchNamePrefix: "one" }),
        save({ sourceControlWritingStyle: { customInstructions: "two" } } as never),
        save({ defaultAutoPull: false }),
      ]);
      expect(tuiServer.requests).toEqual(webServer.requests);
      expect(tuiServer.requests.length).toBeGreaterThan(2);
    }
  });
});
