/**
 * The settings page's resolved scope, as web's `SettingsScopeProvider` computes it
 * (apps/web/src/components/settings/SettingsScopeContext.tsx): the selected project, environment
 * and checkout, the environments a write reaches, and the target whose values the rows show.
 */
import * as Equal from "effect/Equal";

import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  globalIdleCompaction,
  isManagedSettingPath,
  type ClientSettings,
  type EnvironmentId,
  type ExecutionEnvironmentCapabilities,
  type ProjectId,
  type ProjectScopedServerSettingKey,
  type ServerSettings,
  type T3Connection,
  type T3State,
} from "../t3-bridge/index.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../ui/types.ts";
import {
  applyPendingScopedWrites,
  buildSettingsScopeGroups,
  isProjectScopedSettingKey,
  listProjectOverrides,
  overrideChangesField,
  pickSettingField,
  scopedSettingsAreMixed,
  scopedSettingsSource,
  resolveScopedSettingsTargets,
  resolveSettingsScope,
  selectScopedSettingsEnvironments,
  selectSingleEnvironmentScope,
  type PendingScopedWrite,
  type ResolvedSettingsScope,
  type ScopedSettingsEnvironment,
  type ScopedSettingsTarget,
  type SettingField,
  type SettingsScopeGroup,
  type SettingsScopeSearch,
} from "./scopedSettings.ts";

/**
 * How a settings page writes: `scoped` pages show the scope picker; `deviceOnly` pages hide it and
 * save client settings on this device in any scope; `singleEnvironment` pages edit one environment.
 */
export type SettingsScopeMode = "scoped" | "deviceOnly" | "singleEnvironment";

export interface SettingsScopeContext {
  readonly mode: SettingsScopeMode;
  readonly search: SettingsScopeSearch;
  readonly scope: ResolvedSettingsScope;
  readonly groups: readonly SettingsScopeGroup[];
  /** Every known environment, in catalog order. */
  readonly availableEnvironments: readonly ScopedSettingsEnvironment[];
  /** The environments the scope selects, connected or not. */
  readonly environments: readonly ScopedSettingsEnvironment[];
  readonly connectedEnvironments: readonly ScopedSettingsEnvironment[];
  /** No selected environment is ready yet, but one is on its way. */
  readonly configPending: boolean;
  /** Supplies display values, never the set of write targets. */
  readonly environment: ScopedSettingsEnvironment | null;
  readonly targets: readonly ScopedSettingsTarget[];
  readonly target: ScopedSettingsTarget | null;
  readonly primaryEnvironmentId: EnvironmentId | null;
}

function upstreamConnectionPhase(phase: TuiEnvironmentSummary["phase"]): T3Connection.EnvironmentConnectionPhase {
  switch (phase) {
    case "connected":
    case "reconnecting":
    case "error":
      return phase;
    case "disconnected":
      return "offline";
    default:
      return "connecting";
  }
}

export function toScopedSettingsEnvironment(environment: TuiEnvironmentSummary): ScopedSettingsEnvironment & {
  readonly settingsWriteAllowed: boolean;
  readonly managedPolicy: unknown;
  readonly capabilities: ExecutionEnvironmentCapabilities | null;
} {
  return {
    environmentId: environment.environmentId as EnvironmentId,
    label: environment.label ?? environment.environmentId,
    connection: { phase: upstreamConnectionPhase(environment.phase) },
    serverConfig: environment.serverConfig ?? null,
    settingsWriteAllowed: environment.settingsWriteAllowed === true,
    managedPolicy: (environment.serverConfig as { readonly managedPolicy?: unknown } | null | undefined)?.managedPolicy,
    capabilities: environment.serverConfig?.environment?.capabilities ?? null,
  };
}

/** Whether every connected environment in scope reports `capability`, as web's settings rows check before showing. */
export function connectedEnvironmentsSupport(
  context: Pick<SettingsScopeContext, "connectedEnvironments">,
  capability: keyof ExecutionEnvironmentCapabilities,
): boolean {
  return (context.connectedEnvironments as readonly ReturnType<typeof toScopedSettingsEnvironment>[]).every(
    (environment) => environment.capabilities?.[capability] === true,
  );
}

export function resolveSettingsScopeContext(input: {
  readonly mode: SettingsScopeMode;
  readonly search: SettingsScopeSearch;
  readonly projects: readonly T3State.ModelsState.EnvironmentProject[];
  readonly clientSettings: Pick<ClientSettings, "sidebarProjectGroupingMode" | "sidebarProjectGroupingOverrides">;
  readonly environments: readonly TuiEnvironmentSummary[];
  readonly pendingWrites: readonly PendingScopedWrite[];
}): SettingsScopeContext {
  const availableEnvironments = input.environments.map(toScopedSettingsEnvironment);
  // The TUI has no serving origin; its first catalog environment stands in for web's primary.
  const primaryEnvironmentId = availableEnvironments[0]?.environmentId ?? null;
  const labels = new Map(availableEnvironments.map((environment) => [environment.environmentId, environment.label]));
  const groups = buildSettingsScopeGroups({
    projects: input.projects,
    settings: input.clientSettings,
    primaryEnvironmentId,
    resolveEnvironmentLabel: (environmentId) => labels.get(environmentId) ?? null,
  });
  const search =
    input.mode === "singleEnvironment"
      ? selectSingleEnvironmentScope(
          input.search,
          resolveSettingsScope(input.search, groups, availableEnvironments),
          availableEnvironments,
          primaryEnvironmentId,
        )
      : input.search;
  const scope = resolveSettingsScope(search, groups, availableEnvironments);
  const selected = selectScopedSettingsEnvironments(scope, availableEnvironments, primaryEnvironmentId);
  const targets = resolveScopedSettingsTargets(
    scope,
    applyPendingScopedWrites(selected.connectedEnvironments, input.pendingWrites),
  );
  const target =
    targets.find((candidate) => candidate.environmentId === selected.environment?.environmentId) ??
    targets[0] ??
    null;
  return { mode: input.mode, search, scope, groups, availableEnvironments, ...selected, targets, target, primaryEnvironmentId };
}

const contexts = new WeakMap<TuiAppState, Map<SettingsScopeMode, SettingsScopeContext>>();

/** One resolution per state and mode: every row of a settings page reads it. */
export function settingsScopeContextOf(state: TuiAppState, mode: SettingsScopeMode): SettingsScopeContext {
  let byMode = contexts.get(state);
  if (byMode === undefined) {
    byMode = new Map();
    contexts.set(state, byMode);
  }
  const cached = byMode.get(mode);
  if (cached !== undefined) return cached;
  const context = resolveSettingsScopeContext({
    mode,
    search: state.settingsScope ?? {},
    projects: state.rawProjects ?? [],
    clientSettings: state.clientSettings ?? DEFAULT_CLIENT_SETTINGS,
    environments: state.environments ?? [],
    pendingWrites: state.pendingScopedWrites ?? [],
  });
  byMode.set(mode, context);
  return context;
}

// ── Rows ─────────────────────────────────────────────────────────────────────

export type SettingInheritanceState = "mixed" | "overridden" | "inherited" | "environment" | "default";

export interface SettingOverridingProject {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
  readonly projectKey: string;
}

export interface SettingsRowScopeInput {
  /** Written through the server, so it needs a connected environment that grants settings:write. */
  readonly serverScoped?: boolean;
  /** Saved on this device, so a project cannot override it and the row is read-only there. */
  readonly devicePreference?: boolean;
  readonly settingKeys?: readonly (keyof ServerSettings)[];
  /** Dot paths inside a setting an administrator can lock. */
  readonly managedPaths?: readonly string[];
  /** The fields of an object setting this row edits. */
  readonly settingField?: SettingField;
}

export interface SettingsRowScopeState {
  /** Why the control cannot be changed, or null. */
  readonly inertReason: string | null;
  readonly mixed: boolean;
  /** Where the shown value comes from; null when the row shows no inheritance. */
  readonly inheritance: { readonly state: SettingInheritanceState; readonly summary: string } | null;
  /** The row's reset: its own reset, the project override's reset to the inherited value, or none. */
  readonly reset: "own" | "override" | "none";
  readonly scopedKeys: readonly ProjectScopedServerSettingKey[];
  /** Outside a project scope: the projects that override this row. */
  readonly overridingProjects: readonly SettingOverridingProject[];
  readonly canWriteSettings: boolean;
}

function settingValueForLayer(settings: ServerSettings, key: keyof ServerSettings): unknown {
  return key === "idleCompaction" || key === "compactIdleThreads" ? globalIdleCompaction(settings) : settings[key];
}

export function isEnvironmentSettingCustomized(settings: ServerSettings, key: keyof ServerSettings, field?: SettingField): boolean {
  return !Equal.equals(
    pickSettingField(settingValueForLayer(settings, key), field),
    pickSettingField(settingValueForLayer(DEFAULT_SERVER_SETTINGS, key), field),
  );
}

/** What web's `SettingsRow` (apps/web/src/components/settings/settingsLayout.tsx) derives for one row. */
export function settingsRowScopeState(
  context: SettingsScopeContext,
  input: SettingsRowScopeInput,
): SettingsRowScopeState {
  const settingKeys = input.settingKeys ?? [];
  const serverScoped = input.serverScoped === true;
  const field = input.settingField;
  const connected = context.connectedEnvironments as readonly ReturnType<typeof toScopedSettingsEnvironment>[];
  const canWriteSettings = connected.length > 0 && connected.every((target) => target.settingsWriteAllowed);
  const lockablePaths = [...settingKeys, ...(input.managedPaths ?? [])];
  const managedBy =
    lockablePaths.length === 0
      ? undefined
      : (connected
          .map((environment) => environment.managedPolicy)
          .find(
            (policy) =>
              policy !== undefined &&
              policy !== null &&
              lockablePaths.some((path) => isManagedSettingPath(policy as never, path)),
          ) as { readonly organization?: string } | undefined)?.organization;
  const isProjectScope = context.scope.kind === "project" || context.scope.kind === "checkout";
  const scopedKeys = settingKeys.filter(isProjectScopedSettingKey);
  const environmentWide = isProjectScope && serverScoped && scopedKeys.length === 0;
  const deviceReadOnly = isProjectScope && input.devicePreference === true && context.mode !== "deviceOnly";
  const mixed = scopedSettingsAreMixed(context.targets, settingKeys);
  const environmentSettingsById = new Map(
    context.connectedEnvironments.flatMap((environment) =>
      environment.serverConfig ? [[environment.environmentId, environment.serverConfig.settings] as const] : [],
    ),
  );
  // A project override that leaves this row's fields alone is inherited for this row.
  const source = isProjectScope
    ? scopedSettingsSource(
        context.targets.map((target) => ({
          sources: Object.fromEntries(
            scopedKeys.map((key) => [
              key,
              target.sources[key] === "project" &&
              !overrideChangesField(target.settings[key], environmentSettingsById.get(target.environmentId)?.[key], field)
                ? "environment"
                : target.sources[key],
            ]),
          ) as ScopedSettingsTarget["sources"],
        })),
        scopedKeys,
      )
    : null;
  const unavailable = serverScoped && (!canWriteSettings || context.connectedEnvironments.length === 0);
  const inheritedFrom =
    source === "environment" && context.scope.environmentIds.length === 1
      ? (context.environments.find((environment) => environment.environmentId === context.scope.environmentIds[0])
          ?.label ?? null)
      : null;
  const overridingProjects: SettingOverridingProject[] =
    isProjectScope || scopedKeys.length === 0
      ? []
      : listProjectOverrides(context.connectedEnvironments, scopedKeys, field).flatMap((entry) => {
          const group = context.groups.find((candidate) =>
            candidate.memberProjects.some(
              (member) => member.environmentId === entry.environmentId && member.id === entry.projectId,
            ),
          );
          return group ? [{ ...entry, label: group.displayName, projectKey: group.projectKey }] : [];
        });
  const reset: SettingsRowScopeState["reset"] =
    unavailable || deviceReadOnly || managedBy !== undefined
      ? "none"
      : isProjectScope && scopedKeys.length > 0
        ? source === "project" || source === "mixed"
          ? "override"
          : "none"
        : "own";
  const lacking = connected.filter((target) => !target.settingsWriteAllowed).map((target) => target.label);
  const inertReason =
    managedBy !== undefined
      ? `Managed by ${managedBy}.`
      : unavailable
        ? connected.length === 0
          ? context.configPending
            ? "Loading…"
            : "Reconnect the selected environment to change this setting."
          : lacking.length > 0
            ? `This connection lacks permission to change settings on ${lacking.join(", ")}.`
            : "This connection lacks permission to change settings on the selected environment."
        : environmentWide
          ? "Environment-wide setting. Select All projects to change it."
          : deviceReadOnly
            ? "Saved on this device. Select All projects to change it."
            : null;
  const customized = settingKeys.some((key) =>
    context.targets.some((candidate) => {
      const environmentSettings = environmentSettingsById.get(candidate.environmentId);
      return environmentSettings !== undefined && isEnvironmentSettingCustomized(environmentSettings, key, field);
    }),
  );
  const inheritance =
    !serverScoped || settingKeys.length === 0
      ? null
      : mixed
        ? { state: "mixed" as const, summary: "Mixed across selected environments" }
        : source === "project"
          ? { state: "overridden" as const, summary: "Overridden for this project" }
          : source === "t3.json"
            ? { state: "inherited" as const, summary: "Inherited from the repository's t3.json" }
            : source === "environment" && scopedKeys.length > 0
              ? {
                  state: "inherited" as const,
                  summary: inheritedFrom === null ? "Inherited from environment" : `Inherited from ${inheritedFrom}`,
                }
              : customized
                ? { state: "environment" as const, summary: "Set on the environment" }
                : { state: "default" as const, summary: "Built-in default" };
  return { inertReason, mixed, inheritance, reset, scopedKeys, overridingProjects, canWriteSettings };
}
