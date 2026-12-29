/**
 * Settings scope and write planning, ported from the web client
 * (`apps/web/src/components/settings/{settingsScope,settingsScopeAxis,scopedSettings}.ts`).
 * `tui/test/differential/scopedSettings.test.ts` runs both on the same inputs.
 */
import * as Cause from "effect/Cause";
import * as Equal from "effect/Equal";

import {
  ClientSettingsSchema,
  globalIdleCompaction,
  idleCompactionPatch,
  isNullableProjectSettingsOverride,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  ServerSettings,
  T3Connection,
  T3Shared,
  T3State,
  type ClientSettings,
  type ClientSettingsPatch,
  type EnvironmentId,
  type ProjectId,
  type ProjectScopedServerSettingKey,
  type ProjectSettingsOverrides,
  type ServerProvider,
  type ServerSettingsPatch,
  type T3ProjectFile,
} from "../t3-bridge/index.ts";
import { serverIsBehind } from "./versionSkew.ts";

const { clearProjectSettingsOverrides, resolveProjectSettings, resolveWorktreeCleanup } = T3Shared.ProjectSettings;
const { applyServerSettingsPatch } = T3Shared.ServerSettingsShared;
const { resolveServerBackgroundActivitySettings } = T3Shared.BackgroundActivitySettings;
type ProjectSettingSource = T3Shared.ProjectSettings.ProjectSettingSource;
type EnvironmentProject = T3State.ModelsState.EnvironmentProject;

export type ScopedSettingsPatch = ServerSettingsPatch & ClientSettingsPatch;

// ── Scope ────────────────────────────────────────────────────────────────────

export interface SettingsScopeSearch {
  readonly project?: string | undefined;
  readonly machine?: string | undefined;
  readonly checkout?: string | undefined;
}

export interface SettingsScopeMember extends EnvironmentProject {
  readonly physicalProjectKey: string;
  readonly environmentLabel: string | null;
}

export interface SettingsScopeGroup {
  readonly projectKey: string;
  readonly displayName: string;
  /** The representative checkout's root, as web's project snapshot spreads its representative. */
  readonly workspaceRoot: string;
  readonly archived: boolean;
  /** Any member is pinned, as web's project group snapshot. */
  readonly pinned: boolean;
  /** The checkout whose fields web's project snapshot spreads over the group. */
  readonly representative: SettingsScopeMember;
  readonly memberProjects: readonly SettingsScopeMember[];
}

export interface SettingsScopeEnvironmentRef {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

type ScopeTargets = {
  readonly label: string;
  readonly members: readonly SettingsScopeMember[];
  readonly environmentIds: readonly EnvironmentId[];
};

export type ResolvedSettingsScope = ScopeTargets &
  (
    | { readonly kind: "all" }
    | { readonly kind: "environment"; readonly environmentId: EnvironmentId }
    | { readonly kind: "project"; readonly group: SettingsScopeGroup; readonly environmentId: EnvironmentId | null }
    | {
        readonly kind: "checkout";
        readonly group: SettingsScopeGroup;
        readonly checkout: SettingsScopeMember;
        readonly environmentId: EnvironmentId;
      }
    | {
        readonly kind: "unavailable";
        readonly reason: "project-required" | "project-missing" | "environment-missing" | "checkout-missing";
        readonly message: string;
      }
  );

/** The settings page's project list: the sidebar's project groups, by name. */
export function buildSettingsScopeGroups(input: {
  readonly projects: readonly EnvironmentProject[];
  readonly settings: Pick<ClientSettings, "sidebarProjectGroupingMode" | "sidebarProjectGroupingOverrides">;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly resolveEnvironmentLabel: (environmentId: EnvironmentId) => string | null;
}): SettingsScopeGroup[] {
  return T3State.ProjectGroupingState.buildProjectGroups({
    projects: input.projects,
    groupScratchProjects: false,
    settings: {
      sidebarProjectGroupingMode: input.settings.sidebarProjectGroupingMode,
      sidebarProjectGroupingOverrides: input.settings.sidebarProjectGroupingOverrides,
    },
    preferredEnvironmentId: input.primaryEnvironmentId,
  })
    .map((group): SettingsScopeGroup => {
      const memberProjects = group.members.map(({ physicalProjectKey, project }) => ({
        ...project,
        physicalProjectKey,
        environmentLabel: input.resolveEnvironmentLabel(project.environmentId),
      }));
      const representative =
        memberProjects.find(
          (member) =>
            member.environmentId === group.representative.environmentId && member.id === group.representative.id,
        ) ?? memberProjects[0]!;
      return {
        projectKey: group.key,
        displayName: group.label,
        workspaceRoot: representative.workspaceRoot,
        archived: group.archived,
        pinned: group.pinned,
        representative,
        memberProjects,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** An unavailable selection never broadens a subsequent write. */
export function resolveSettingsScope(
  search: SettingsScopeSearch,
  groups: readonly SettingsScopeGroup[],
  environments: readonly SettingsScopeEnvironmentRef[],
): ResolvedSettingsScope {
  const unavailable = (
    reason: Extract<ResolvedSettingsScope, { kind: "unavailable" }>["reason"],
    message: string,
  ): ResolvedSettingsScope => ({
    kind: "unavailable",
    reason,
    label: "Unavailable selection",
    message,
    members: [],
    environmentIds: [],
  });

  if (search.checkout && !search.project) {
    return unavailable("project-required", "Select a project to choose one of its checkouts.");
  }

  const environment = environments.find((candidate) => candidate.environmentId === search.machine);
  if (search.machine && !environment) {
    return unavailable("environment-missing", "This environment is no longer available.");
  }

  if (search.project) {
    const group = groups.find((candidate) => candidate.projectKey === search.project);
    if (!group) return unavailable("project-missing", "This project is no longer available.");
    const members = group.memberProjects.filter(
      (member) =>
        (search.machine === undefined || member.environmentId === search.machine) &&
        (search.checkout === undefined || member.physicalProjectKey === search.checkout),
    );
    if (members.length === 0) {
      return unavailable(
        "checkout-missing",
        search.checkout
          ? "This checkout is no longer available in the selected project and environment."
          : "This project has no checkout on this environment.",
      );
    }
    if (search.checkout) {
      const checkout = members[0]!;
      const checkoutEnvironment = environments.find(
        (candidate) => candidate.environmentId === checkout.environmentId,
      );
      if (!checkoutEnvironment) {
        return unavailable("environment-missing", "This checkout's environment is no longer available.");
      }
      const sharesEnvironment = group.memberProjects.some(
        (member) =>
          member.environmentId === checkout.environmentId &&
          member.physicalProjectKey !== checkout.physicalProjectKey,
      );
      return {
        kind: "checkout",
        group,
        checkout,
        environmentId: checkout.environmentId,
        label: `${group.displayName} / ${checkoutEnvironment.label}${sharesEnvironment ? ` · ${checkout.workspaceRoot}` : ""}`,
        members,
        environmentIds: [checkout.environmentId],
      };
    }
    return {
      kind: "project",
      group,
      environmentId: environment?.environmentId ?? null,
      label: `${group.displayName} / ${environment?.label ?? "All checkouts"}`,
      members,
      environmentIds: [...new Set(members.map((member) => member.environmentId))],
    };
  }
  if (environment) {
    return {
      kind: "environment",
      environmentId: environment.environmentId,
      label: environment.label,
      members: [],
      environmentIds: [environment.environmentId],
    };
  }
  return {
    kind: "all",
    label: "All environments",
    members: [],
    environmentIds: environments.map((candidate) => candidate.environmentId),
  };
}

/** Pages that edit one environment's state (Providers) pin the selection to one environment. */
export function selectSingleEnvironmentScope(
  search: SettingsScopeSearch,
  scope: ResolvedSettingsScope,
  environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly connection: { readonly phase: T3Connection.EnvironmentConnectionPhase };
  }[],
  primaryEnvironmentId: string | null,
): SettingsScopeSearch {
  if (search.machine || scope.kind === "unavailable") return search;
  const selectedIds = new Set(scope.environmentIds);
  const candidates = environments.filter((environment) => selectedIds.has(environment.environmentId));
  const selected =
    candidates.find((environment) => environment.environmentId === primaryEnvironmentId) ??
    candidates.find((environment) => environment.connection.phase === "connected") ??
    candidates[0];
  return selected ? { ...search, machine: selected.environmentId } : search;
}

export function selectEnvironmentAxis(search: SettingsScopeSearch, environmentId: EnvironmentId | null): SettingsScopeSearch {
  return {
    ...(search.project ? { project: search.project } : {}),
    ...(environmentId === null ? {} : { machine: environmentId }),
  };
}

export function selectProjectAxis(search: SettingsScopeSearch, projectKey: string | null): SettingsScopeSearch {
  return {
    ...(projectKey === null ? {} : { project: projectKey }),
    ...(search.machine ? { machine: search.machine } : {}),
  };
}

/** Empty unless the selection spans several checkouts of one environment, which only this axis can split. */
export function settingsScopeCheckoutChoices(
  group: SettingsScopeGroup,
  search: Pick<SettingsScopeSearch, "machine" | "checkout">,
): readonly SettingsScopeMember[] {
  const selected = group.memberProjects.find((member) => member.physicalProjectKey === search.checkout);
  const environmentId = search.machine ?? selected?.environmentId;
  const members =
    environmentId === undefined
      ? group.memberProjects
      : group.memberProjects.filter((member) => member.environmentId === environmentId);
  return members.length > 1 && members.every((member) => member.environmentId === members[0]!.environmentId)
    ? members
    : [];
}

export function selectCheckoutAxis(search: SettingsScopeSearch, checkout: SettingsScopeMember | null): SettingsScopeSearch {
  const { checkout: _previous, ...rest } = search;
  return checkout ? { ...rest, machine: checkout.environmentId, checkout: checkout.physicalProjectKey } : rest;
}

// ── Scope menus (web `SettingsScopeSentence`) ────────────────────────────────

export interface SettingsScopeMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl?: string | undefined;
}

export function settingsScopeEnvironmentAddress(environment: SettingsScopeMenuEnvironment): string {
  if (!environment.displayUrl) return environment.environmentId;
  try {
    return new URL(environment.displayUrl).host || environment.displayUrl;
  } catch {
    return environment.displayUrl;
  }
}

/** Environments sharing a label are told apart by address, or by id when the address repeats too. */
export function settingsScopeEnvironmentLabels(
  environment: SettingsScopeMenuEnvironment,
  environments: readonly SettingsScopeMenuEnvironment[],
): { readonly primary: string; readonly secondary: string } {
  const duplicates = environments.filter(
    (other) => other.environmentId !== environment.environmentId && other.label === environment.label,
  );
  const address = settingsScopeEnvironmentAddress(environment);
  const secondary = duplicates.some((other) => other.displayUrl === environment.displayUrl)
    ? environment.environmentId
    : duplicates.some((other) => settingsScopeEnvironmentAddress(other) === address)
      ? environment.displayUrl || environment.environmentId
      : address;
  return { primary: environment.label, secondary: duplicates.length ? secondary : "" };
}

export function settingsScopeEnvironmentLabel(
  environment: SettingsScopeMenuEnvironment,
  environments: readonly SettingsScopeMenuEnvironment[],
): string {
  const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
  return secondary ? `${primary} · ${secondary}` : primary;
}

export function settingsScopeProjectMachines(
  group: SettingsScopeGroup,
  environments: readonly SettingsScopeMenuEnvironment[],
  includeAddresses = false,
): string[] {
  const machines = group.memberProjects.map((member) => {
    const environment = environments.find((entry) => entry.environmentId === member.environmentId);
    if (!environment) return member.environmentLabel ?? member.environmentId;
    const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
    const address = secondary || (includeAddresses ? settingsScopeEnvironmentAddress(environment) : "");
    return includeAddresses || address ? `${primary} · ${address}` : primary;
  });
  return Array.from(new Set(machines));
}

/** The environment a scope edits; a checkout implies its environment. `null` means all environments. */
export function environmentAxisValue(search: SettingsScopeSearch, scope: ResolvedSettingsScope): string | null {
  return search.machine ?? (scope.kind === "checkout" ? scope.environmentId : null);
}

/** Picking an environment narrows the project menu to projects it holds. */
export function projectScopeMenuGroups(
  groups: readonly SettingsScopeGroup[],
  search: Pick<SettingsScopeSearch, "machine">,
): readonly SettingsScopeGroup[] {
  const { machine } = search;
  if (machine === undefined) return groups;
  return groups.filter((group) => group.memberProjects.some((member) => member.environmentId === machine));
}

/** The project menu's second line: a path, or the machines when two projects share a name. */
export function settingsScopeProjectLocation(
  group: SettingsScopeGroup,
  groups: readonly SettingsScopeGroup[],
  environments: readonly SettingsScopeMenuEnvironment[],
): string {
  const machinesOf = (candidate: SettingsScopeGroup) => settingsScopeProjectMachines(candidate, environments, true).join(", ");
  const machines = machinesOf(group);
  const sameName = groups.filter((candidate) => candidate.displayName === group.displayName);
  const location =
    sameName.length <= 1
      ? environments.length > 1
        ? group.workspaceRoot
        : ""
      : sameName.filter((candidate) => machinesOf(candidate) === machines).length > 1
        ? `${machines} · ${group.workspaceRoot}`
        : machines;
  return group.archived ? ["Archived", location].filter(Boolean).join(" · ") : location;
}

/** Repeated folder names fall back to the full path so the closed menu still identifies the checkout. */
export function settingsScopeCheckoutLabel(
  checkout: SettingsScopeMember,
  checkouts: readonly SettingsScopeMember[],
): string {
  const name = T3Shared.PathShared.fileDisplayName(checkout.workspaceRoot);
  return checkouts.filter((other) => T3Shared.PathShared.fileDisplayName(other.workspaceRoot) === name).length > 1
    ? checkout.workspaceRoot
    : name;
}

// ── Targets ──────────────────────────────────────────────────────────────────

export interface ScopedSettingsEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: { readonly phase: T3Connection.EnvironmentConnectionPhase };
  readonly serverConfig: {
    readonly settings: ServerSettings;
    readonly environment?: { readonly serverVersion: string };
    readonly providers?: readonly ServerProvider[];
  } | null;
}

const SERVER_KEYS = new Set<string>(Object.keys(ServerSettings.fields));
const CLIENT_KEYS = new Set<string>(Object.keys(ClientSettingsSchema.fields));
const PROJECT_SCOPED_KEYS = new Set<string>(PROJECT_SCOPED_SERVER_SETTING_KEYS);

export function isProjectScopedSettingKey(key: string): key is ProjectScopedServerSettingKey {
  return PROJECT_SCOPED_KEYS.has(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isConnectedWithConfig(
  environment: Pick<ScopedSettingsEnvironment, "connection" | "serverConfig">,
) {
  return environment.connection.phase === "connected" && environment.serverConfig !== null;
}

/**
 * A server save shown before its environment pushes the new settings back. It applies while in
 * flight, and after success only until that environment's settings change from `settledOver`.
 */
export interface PendingScopedWrite {
  readonly save: object;
  readonly environmentId: EnvironmentId;
  readonly patch: ServerSettingsPatch;
  /** Until the save is sent, its patch is planned again over the saves queued before it. */
  readonly plan?: ((environments: readonly ScopedSettingsEnvironment[]) => ScopedSettingsPlan) | undefined;
  readonly settledOver?: ServerSettings;
}

const pendingWriteApplies = (write: PendingScopedWrite, settings: ServerSettings | undefined) =>
  settings !== undefined && (write.settledOver === undefined || write.settledOver === settings);

/** Settles one environment's write: a failure or an already-pushed result drops it. */
export function settlePendingScopedWrites(
  writes: readonly PendingScopedWrite[],
  target: Pick<PendingScopedWrite, "save" | "environmentId">,
  readSettings: (environmentId: EnvironmentId) => ServerSettings | undefined,
  saved?: ServerSettings,
): readonly PendingScopedWrite[] {
  return writes.flatMap((write) => {
    const current = readSettings(write.environmentId);
    if (write.save !== target.save || write.environmentId !== target.environmentId) {
      return pendingWriteApplies(write, current) ? [write] : [];
    }
    if (saved === undefined || current === undefined || Equal.equals(current, saved)) return [];
    return [{ ...write, settledOver: current }];
  });
}

export function applyPendingScopedWrites<T extends ScopedSettingsEnvironment>(
  environments: readonly T[],
  writes: readonly PendingScopedWrite[],
): readonly T[] {
  if (writes.length === 0) return environments;
  return environments.map((environment) => {
    const config = environment.serverConfig;
    if (config === null) return environment;
    const settings = writes.reduce(
      (current, write) =>
        write.environmentId === environment.environmentId && pendingWriteApplies(write, config.settings)
          ? applyServerSettingsPatch(
              current,
              write
                .plan?.([{ ...environment, serverConfig: { ...config, settings: current } }])
                .serverWrites.find((next) => next.environmentId === write.environmentId)?.patch ?? write.patch,
            )
          : current,
      config.settings,
    );
    if (settings === config.settings) return environment;
    // Legacy servers read `compactIdleThreads`, so project the mode back onto it.
    const { idleCompaction: _mode, ...legacy } = settings;
    const projected =
      config.settings.idleCompaction === undefined
        ? { ...legacy, ...idleCompactionPatch(config.settings, globalIdleCompaction(settings)) }
        : settings;
    return { ...environment, serverConfig: { ...config, settings: projected } };
  });
}

/** The representative supplies display values, never the set of write targets. */
export function selectScopedSettingsEnvironments<T extends ScopedSettingsEnvironment>(
  scope: ResolvedSettingsScope,
  available: readonly T[],
  primaryEnvironmentId: EnvironmentId | null,
) {
  const selectedIds = new Set(scope.environmentIds);
  const environments = available.filter((environment) => selectedIds.has(environment.environmentId));
  const connectedEnvironments = environments.filter(isConnectedWithConfig);
  const environment =
    connectedEnvironments.find((candidate) => candidate.environmentId === primaryEnvironmentId) ??
    connectedEnvironments[0] ??
    null;
  const configPending = T3State.SharedSettingsState.isSettingsConfigPending(environments);
  return { environments, connectedEnvironments, environment, configPending };
}

export interface ScopedSettingsTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly projectId: ProjectId | null;
  readonly settings: ServerSettings;
  readonly sources: Readonly<Record<ProjectScopedServerSettingKey, ProjectSettingSource>>;
}

export function resolveScopedSettingsTargets(
  scope: ResolvedSettingsScope,
  connectedEnvironments: readonly ScopedSettingsEnvironment[],
  // A member absent here has no file tier yet; null is a missing or invalid file.
  projectFiles?: ReadonlyMap<string, T3ProjectFile | null>,
): readonly ScopedSettingsTarget[] {
  const byId = new Map(connectedEnvironments.map((environment) => [environment.environmentId, environment]));
  if (scope.kind === "project" || scope.kind === "checkout") {
    return scope.members.flatMap((member) => {
      const environment = byId.get(member.environmentId);
      if (!environment?.serverConfig) return [];
      const projectFile = projectFiles?.get(member.physicalProjectKey);
      const resolved =
        projectFile === undefined
          ? resolveProjectSettings(environment.serverConfig.settings, member.id)
          : resolveProjectSettings(environment.serverConfig.settings, member.id, null, projectFile);
      return [
        {
          environmentId: member.environmentId,
          label: environment.label,
          projectId: member.id,
          settings: resolved.settings,
          sources: resolved.sources,
        },
      ];
    });
  }
  return connectedEnvironments.flatMap((environment) =>
    environment.serverConfig
      ? [
          {
            environmentId: environment.environmentId,
            label: environment.label,
            projectId: null,
            settings: environment.serverConfig.settings,
            sources: resolveProjectSettings(environment.serverConfig.settings, null).sources,
          },
        ]
      : [],
  );
}

/** `scope` with only the environments or checkouts in `targets`. */
export function narrowSettingsScope(
  scope: ResolvedSettingsScope,
  targets: readonly ScopedSettingsTarget[],
): ResolvedSettingsScope {
  return {
    ...scope,
    environmentIds: scope.environmentIds.filter((id) => targets.some((target) => target.environmentId === id)),
    members: scope.members.filter((member) =>
      targets.some((target) => target.environmentId === member.environmentId && target.projectId === member.id),
    ),
  };
}

export function scopedSettingsAreMixed(
  targets: readonly Pick<ScopedSettingsTarget, "settings">[],
  keys: readonly (keyof ServerSettings)[],
): boolean {
  const first = targets[0];
  return (
    first !== undefined &&
    targets.some((candidate) => keys.some((key) => !Equal.equals(first.settings[key], candidate.settings[key])))
  );
}

export type ScopedSettingSource = ProjectSettingSource | "mixed";

export function scopedSettingsSource(
  targets: readonly Pick<ScopedSettingsTarget, "sources">[],
  keys: readonly (keyof ServerSettings)[],
): ScopedSettingSource {
  const scoped = keys.filter(isProjectScopedSettingKey);
  if (scoped.length === 0 || targets.length === 0) return "environment";
  const sources = new Set(targets.flatMap((target) => scoped.map((key) => target.sources[key])));
  return sources.size > 1
    ? "mixed"
    : sources.has("project")
      ? "project"
      : sources.has("t3.json")
        ? "t3.json"
        : "environment";
}

// ── Plans ────────────────────────────────────────────────────────────────────

export interface ScopedServerWrite {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverVersion: string | undefined;
  readonly patch: ServerSettingsPatch;
  readonly previous: ServerSettings;
}

export interface ScopedSettingsPlan {
  readonly clientPatch: ClientSettingsPatch;
  readonly hasClientWrite: boolean;
  readonly serverWrites: readonly ScopedServerWrite[];
  readonly unavailableReason: string | null;
}

function projectOverrideWrites(
  scope: Extract<ResolvedSettingsScope, { kind: "project" | "checkout" }>,
  environments: readonly ScopedSettingsEnvironment[],
  update: (
    current: ProjectSettingsOverrides,
    settings: ServerSettings,
    projectId: ProjectId,
  ) => ProjectSettingsOverrides | null,
): ScopedServerWrite[] {
  const byId = new Map(environments.map((environment) => [environment.environmentId, environment]));
  const writes = new Map<EnvironmentId, ScopedServerWrite>();
  for (const member of scope.members) {
    const environment = byId.get(member.environmentId);
    if (!environment?.serverConfig || environment.connection.phase !== "connected") continue;
    const settings = environment.serverConfig.settings;
    const entry = update(settings.projectSettingsOverrides[member.id] ?? {}, settings, member.id);
    const existing = writes.get(member.environmentId);
    writes.set(member.environmentId, {
      environmentId: member.environmentId,
      label: environment.label,
      serverVersion: environment.serverConfig.environment?.serverVersion,
      previous: settings,
      patch: {
        projectSettingsOverrides: {
          ...existing?.patch.projectSettingsOverrides,
          [member.id]: entry,
        },
      },
    });
  }
  return [...writes.values()];
}

/** Puts an idle compaction mode in the form each destination server reads. */
function forDestination(previous: ServerSettings, patch: ServerSettingsPatch): ServerSettingsPatch {
  if (patch.idleCompaction === undefined) return patch;
  const { idleCompaction, compactIdleThreads: _legacy, ...rest } = patch;
  return { ...rest, ...idleCompactionPatch(previous, idleCompaction) };
}

const MODEL_SELECTION_KEYS = new Set([
  "defaultModelSelection",
  "sourceControlWriterModelSelection",
  "reviewGuideModelSelection",
  "textGenerationModelSelection",
]);

export function planScopedSettingsPatch(
  scope: ResolvedSettingsScope,
  environments: readonly ScopedSettingsEnvironment[],
  patch: ScopedSettingsPatch,
  options?: { readonly deviceOnly?: boolean },
): ScopedSettingsPlan {
  const isProjectScope = scope.kind === "project" || scope.kind === "checkout";
  const refusesClientKeys = isProjectScope && options?.deviceOnly !== true;
  const clientKeys = Object.keys(patch).filter((key) => CLIENT_KEYS.has(key) && !SERVER_KEYS.has(key));
  const serverPatch = Object.fromEntries(
    Object.entries(patch).filter(([key]) => SERVER_KEYS.has(key)),
  ) as ServerSettingsPatch;
  const serverKeys = Object.keys(serverPatch);
  const { connectedEnvironments } = selectScopedSettingsEnvironments(scope, environments, null);
  // Client settings are stored per device, so a project has nowhere to keep an override.
  const unscopableKeys = isProjectScope
    ? [
        ...(refusesClientKeys ? clientKeys : []),
        ...serverKeys.filter((key) => !isProjectScopedSettingKey(key)),
      ]
    : [];
  const clientPatch = Object.fromEntries(
    refusesClientKeys ? [] : Object.entries(patch).filter(([key]) => clientKeys.includes(key)),
  ) as ClientSettingsPatch;
  const serverWrites: ScopedServerWrite[] =
    serverKeys.length === 0
      ? []
      : isProjectScope
        ? unscopableKeys.length > 0
          ? []
          : projectOverrideWrites(scope, environments, (current, settings, projectId) => {
              // Override entries store whole objects; complete partial patches from each target's effective value.
              const effective = resolveProjectSettings(settings, projectId).settings;
              const next: Record<string, unknown> = { ...current };
              for (const [key, value] of Object.entries<unknown>(serverPatch)) {
                if (key === "worktreeCleanup" && serverPatch.worktreeCleanup != null) {
                  next[key] =
                    serverPatch.worktreeCleanup.mode === "custom"
                      ? {
                          mode: "custom",
                          rules: {
                            ...resolveWorktreeCleanup(settings, projectId),
                            ...serverPatch.worktreeCleanup.rules,
                          },
                        }
                      : { mode: "off" };
                  continue;
                }
                // Inherit sends null; remove overrides whose keys cannot store null.
                if (value === null && !isNullableProjectSettingsOverride(key as ProjectScopedServerSettingKey)) {
                  delete next[key];
                  continue;
                }
                const base: unknown = effective[key as keyof ServerSettings];
                // A new model must not inherit the previous model's options.
                if (
                  isPlainObject(value) &&
                  isPlainObject(base) &&
                  MODEL_SELECTION_KEYS.has(key) &&
                  (value.instanceId !== undefined || value.model !== undefined)
                ) {
                  next[key] = { instanceId: base.instanceId, model: base.model, ...value };
                  continue;
                }
                next[key] = isPlainObject(value) && isPlainObject(base) ? { ...base, ...value } : value;
              }
              return next as ProjectSettingsOverrides;
            })
        : scope.kind === "all" || scope.kind === "environment"
          ? connectedEnvironments.flatMap((environment) => {
              const previous = environment.serverConfig?.settings;
              if (!previous) return [];
              return [
                {
                  environmentId: environment.environmentId,
                  label: environment.label,
                  serverVersion: environment.serverConfig?.environment?.serverVersion,
                  previous,
                  patch: forDestination(
                    previous,
                    previous.worktreeCleanup != null &&
                      serverPatch.storageCleanup &&
                      Object.keys(serverPatch.storageCleanup).some((key) => key.startsWith("worktree"))
                      ? {
                          ...serverPatch,
                          worktreeCleanup: {
                            mode: "custom",
                            rules: {
                              ...resolveWorktreeCleanup(previous, null),
                              ...Object.fromEntries(
                                Object.entries(serverPatch.storageCleanup).filter(([key]) =>
                                  key.startsWith("worktree"),
                                ),
                              ),
                            },
                          },
                        }
                      : serverPatch,
                  ),
                },
              ];
            })
          : [];
  const hasClientWrite = Object.keys(clientPatch).length > 0;
  const hasWrite = hasClientWrite || serverWrites.length > 0;
  const unavailableReason =
    hasWrite || Object.keys(patch).length === 0
      ? null
      : scope.kind === "unavailable"
        ? scope.message
        : unscopableKeys.length > 0
          ? "This setting is environment-wide and cannot be overridden by a project."
          : isProjectScope
            ? "Connect the selected checkouts, or update their environments, to save a project override."
            : scope.kind === "environment"
              ? `Connect ${scope.label} to save this setting.`
              : "Connect an environment to save this setting.";
  return { clientPatch, hasClientWrite, serverWrites, unavailableReason };
}

/** The fields of an object setting a row edits: one, or several (the rest belong to other rows). */
export type SettingField = string | readonly string[];

/** A row's part of an object setting value; any other value comes back as is. */
export function pickSettingField(value: unknown, field: SettingField | undefined): unknown {
  if (field === undefined || typeof value !== "object" || value === null) return value;
  const record = value as Record<string, unknown>;
  return typeof field === "string" ? record[field] : Object.fromEntries(field.map((name) => [name, record[name]]));
}

/** A row that edits fields of an object setting resets only those fields, keeping the rest of the override. */
function clearProjectOverrideField(
  settings: ServerSettings,
  projectId: ProjectId,
  keys: readonly ProjectScopedServerSettingKey[],
  field: SettingField | undefined,
): ProjectSettingsOverrides | null {
  const current = settings.projectSettingsOverrides[projectId];
  if (field === undefined || current === undefined) {
    return clearProjectSettingsOverrides(settings, projectId, keys);
  }
  const names = typeof field === "string" ? [field] : field;
  const next: Record<string, unknown> = { ...current };
  for (const key of keys) {
    const override = next[key];
    const inherited: unknown = settings[key];
    if (
      typeof override === "object" &&
      override !== null &&
      typeof inherited === "object" &&
      inherited !== null &&
      names.every((name) => Object.hasOwn(inherited, name))
    ) {
      const kept = { ...override, ...(pickSettingField(inherited, names) as object) };
      if (!Equal.equals(kept, inherited)) {
        next[key] = kept;
        continue;
      }
    }
    delete next[key];
  }
  return Object.keys(next).length === 0 ? null : (next as ProjectSettingsOverrides);
}

export function planScopedSettingsClear(
  scope: ResolvedSettingsScope,
  environments: readonly ScopedSettingsEnvironment[],
  keys: readonly ProjectScopedServerSettingKey[],
  field?: SettingField,
): ScopedSettingsPlan {
  const serverWrites =
    scope.kind === "project" || scope.kind === "checkout"
      ? projectOverrideWrites(scope, environments, (_current, settings, projectId) =>
          clearProjectOverrideField(settings, projectId, keys, field),
        )
      : [];
  return {
    clientPatch: {},
    hasClientWrite: false,
    serverWrites,
    unavailableReason:
      serverWrites.length > 0
        ? null
        : "Connect the selected checkouts, or update their environments, to reset this override.",
  };
}

export interface ProjectOverrideEntry {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/** For a row that edits one field of an object setting, an override counts only when that field differs. */
export function overrideChangesField(override: unknown, inherited: unknown, field: SettingField | undefined): boolean {
  if (field === undefined) return true;
  return !Equal.equals(pickSettingField(override, field), pickSettingField(inherited, field));
}

export function listProjectOverrides(
  environments: readonly ScopedSettingsEnvironment[],
  keys: readonly (keyof ServerSettings)[],
  field?: SettingField,
): readonly ProjectOverrideEntry[] {
  const scoped = keys.filter(isProjectScopedSettingKey);
  if (scoped.length === 0) return [];
  return environments.flatMap((environment) => {
    const settings = environment.serverConfig?.settings;
    if (!settings) return [];
    return Object.entries(settings.projectSettingsOverrides).flatMap(([projectId, entry]) =>
      scoped.some((key) => Object.hasOwn(entry, key) && overrideChangesField(entry[key], settings[key], field))
        ? [{ environmentId: environment.environmentId, projectId: projectId as ProjectId }]
        : [],
    );
  });
}

export function planProjectOverridesClear(
  environments: readonly ScopedSettingsEnvironment[],
  entries: readonly ProjectOverrideEntry[],
  keys: readonly ProjectScopedServerSettingKey[],
  field?: SettingField,
): ScopedSettingsPlan {
  const byId = new Map(environments.map((environment) => [environment.environmentId, environment]));
  const writes = new Map<EnvironmentId, ScopedServerWrite>();
  for (const { environmentId, projectId } of entries) {
    const environment = byId.get(environmentId);
    if (!environment?.serverConfig || environment.connection.phase !== "connected") continue;
    const settings = environment.serverConfig.settings;
    const existing = writes.get(environmentId);
    writes.set(environmentId, {
      environmentId,
      label: environment.label,
      serverVersion: environment.serverConfig.environment?.serverVersion,
      previous: settings,
      patch: {
        projectSettingsOverrides: {
          ...existing?.patch.projectSettingsOverrides,
          [projectId]: clearProjectOverrideField(settings, projectId, keys, field),
        },
      },
    });
  }
  const serverWrites = [...writes.values()];
  return {
    clientPatch: {},
    hasClientWrite: false,
    serverWrites,
    unavailableReason: serverWrites.length > 0 ? null : "Connect the environments to reset these overrides.",
  };
}

// ── Persisting ───────────────────────────────────────────────────────────────

function writeWasDropped(value: unknown, before: unknown, saved: unknown): boolean {
  if (value === null) return before != null && Equal.equals(saved, before);
  if (isPlainObject(value) && !Array.isArray(before) && !Array.isArray(saved)) {
    const field = (source: unknown, key: string) => (isPlainObject(source) ? source[key] : undefined);
    return Object.entries(value).some(([key, next]) => writeWasDropped(next, field(before, key), field(saved, key)));
  }
  const unchanged =
    typeof value === "string" && typeof before === "string" ? value.trim() === before : Equal.equals(value, before);
  return !unchanged && Equal.equals(saved, before);
}

/** Older servers silently drop unknown keys; report them so rows cannot stay mixed forever. */
function droppedSettingKeys(write: ScopedServerWrite, saved: ServerSettings | undefined) {
  if (saved === undefined) return [];
  return Object.entries(write.patch).flatMap(([key, value]) => {
    if (key === "backgroundActivity" && write.patch.backgroundActivity !== undefined) {
      // Servers normalize this object, so compare effective values rather than the raw patch.
      const before = resolveServerBackgroundActivitySettings(write.previous);
      const expected = resolveServerBackgroundActivitySettings(
        applyServerSettingsPatch(write.previous, { backgroundActivity: write.patch.backgroundActivity }),
      );
      const after = resolveServerBackgroundActivitySettings(saved);
      const fields = Object.keys(before) as Array<keyof typeof before>;
      return fields.some(
        (field) => !Equal.equals(expected[field], before[field]) && Equal.equals(after[field], before[field]),
      )
        ? [key]
        : [];
    }
    return writeWasDropped(value, write.previous[key as keyof ServerSettings], saved[key as keyof ServerSettings])
      ? [key]
      : [];
  });
}

export interface ScopedSettingsPersistResult {
  readonly _tag: "Success" | "Failure";
  readonly cause?: Cause.Cause<unknown>;
  readonly value?: ServerSettings;
}

export type ScopedSettingsPersistServer = (input: {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly patch: ServerSettingsPatch };
}) => Promise<ScopedSettingsPersistResult>;

export interface ScopedSettingsOutcome {
  readonly failedEnvironments: readonly (ScopedServerWrite & { readonly message: string })[];
  readonly savedEnvironments: readonly ScopedServerWrite[];
  readonly savedEnvironmentCount: number;
}

export type ScopedSettingsWriter = (
  environments: readonly ScopedSettingsEnvironment[],
  plan: (environments: readonly ScopedSettingsEnvironment[]) => ScopedSettingsPlan,
  persistServer: ScopedSettingsPersistServer,
  persistClient: (patch: ClientSettingsPatch) => void,
) => Promise<ScopedSettingsOutcome>;

const OWN_ECHO_LIMIT = 8;

/**
 * Project overrides are whole entries built from this client's copy of the settings, and that
 * copy hears about a save only when the server pushes it back. So saves to one environment run
 * one at a time, each planned as it starts from the newest settings this client holds: the
 * previous save's response, unless an independently changed copy has arrived.
 */
export function createScopedSettingsWriter(
  readSettings: (environmentId: EnvironmentId) => ServerSettings | null,
): ScopedSettingsWriter {
  const queues = new Map<EnvironmentId, Promise<unknown>>();
  const responses = new Map<
    EnvironmentId,
    { readonly settings: ServerSettings; readonly copy: ServerSettings; readonly saved: readonly ServerSettings[] }
  >();
  return (environments, plan, persistServer, persistClient) =>
    persistScopedSettingsPlan(
      plan(environments),
      (planned) => {
        const { environmentId } = planned;
        const save = (queues.get(environmentId) ?? Promise.resolve()).then(async () => {
          const copy = readSettings(environmentId);
          const response = responses.get(environmentId);
          // A copy equal to one of our earlier responses is a delayed echo, older than the latest.
          // Echoes arrive in order, so a seen echo and the responses before it cannot arrive again.
          const sinceEcho = (saved: readonly ServerSettings[], settings: ServerSettings) => {
            const index = saved.findIndex((entry) => Equal.equals(entry, settings));
            return index === -1 ? null : saved.slice(index + 1);
          };
          const echoed = copy === null || !response || response.copy === copy ? null : sinceEcho(response.saved, copy);
          const continues = copy !== null && response !== undefined && (response.copy === copy || echoed !== null);
          const settings = continues ? response.settings : copy;
          const replanned = settings === null ? null : plan(withSettings(environments, environmentId, settings));
          const write = replanned?.serverWrites.find((next) => next.environmentId === environmentId) ?? planned;
          const result = await persistServer({ environmentId, input: { patch: write.patch } });
          const savedCopy = readSettings(environmentId);
          if (result._tag === "Success" && result.value !== undefined && savedCopy !== null) {
            // A changed copy may be a newer remote push or the delayed echo of our previous save.
            const history = [...(continues ? (echoed ?? response.saved) : []), result.value];
            const savedEcho = savedCopy === copy ? history : sinceEcho(history, savedCopy);
            if (savedEcho !== null || Equal.equals(savedCopy, settings)) {
              responses.set(environmentId, {
                settings: result.value,
                copy: savedCopy,
                saved: (savedEcho ?? history).slice(-OWN_ECHO_LIMIT),
              });
            } else {
              responses.delete(environmentId);
            }
          }
          return { write, result };
        });
        queues.set(
          environmentId,
          save.catch(() => undefined),
        );
        return save;
      },
      persistClient,
    );
}

function withSettings(
  environments: readonly ScopedSettingsEnvironment[],
  environmentId: EnvironmentId,
  settings: ServerSettings,
) {
  return environments.map((environment) =>
    environment.environmentId === environmentId && environment.serverConfig
      ? { ...environment, serverConfig: { ...environment.serverConfig, settings } }
      : environment,
  );
}

async function persistScopedSettingsPlan(
  plan: ScopedSettingsPlan,
  persistWrite: (write: ScopedServerWrite) => Promise<{
    readonly write: ScopedServerWrite;
    readonly result: ScopedSettingsPersistResult;
  }>,
  persistClient: (patch: ClientSettingsPatch) => void,
): Promise<ScopedSettingsOutcome> {
  if (plan.hasClientWrite) persistClient(plan.clientPatch);
  const results = await Promise.allSettled(plan.serverWrites.map(persistWrite));
  // A queued write is replanned before it is sent, so judge the write that was sent.
  const writes = results.map((result, index) =>
    result.status === "fulfilled" ? result.value.write : plan.serverWrites[index]!,
  );
  const saved = (index: number) => {
    const result = results[index];
    return (
      result?.status === "fulfilled" &&
      result.value.result._tag === "Success" &&
      droppedSettingKeys(writes[index]!, result.value.result.value).length === 0
    );
  };
  const failedEnvironments = writes.flatMap((environment, index) => {
    if (saved(index)) return [];
    const result = results[index];
    if (result?.status === "fulfilled" && result.value.result._tag === "Success") {
      // A newer server drops keys it retired, so only an older one is fixed by updating it.
      const retired = environment.serverVersion !== undefined && !serverIsBehind(environment.serverVersion);
      return [
        {
          ...environment,
          message: retired
            ? "This setting no longer exists in the T3 Code version this environment runs."
            : "This environment does not support this setting. Update T3 Code on it.",
        },
      ];
    }
    const error: unknown =
      result?.status === "rejected"
        ? result.reason
        : result?.status === "fulfilled" && result.value.result.cause
          ? Cause.squash(result.value.result.cause)
          : undefined;
    return [
      {
        ...environment,
        message:
          error instanceof Error
            ? (T3State.ClientErrors.errorDisplayMessage(error) ?? error.message)
            : "The save failed. Try reconnecting and saving again.",
      },
    ];
  });
  const savedEnvironments = writes.filter((_, index) => saved(index));
  return { failedEnvironments, savedEnvironments, savedEnvironmentCount: savedEnvironments.length };
}
