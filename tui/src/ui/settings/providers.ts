/**
 * Settings › Providers, laid out as web's narrow layout stacks it (apps/web/src/components/settings/
 * ProviderSettingsPanel.tsx, ProviderInstanceCard.tsx, ProviderModelsSection.tsx): the environment's
 * provider instances and Add provider, then the selected instance's editor. Writes go through
 * `actions.providerInstances` (one `providerInstanceMutation` per change) and the model preference
 * patches web sends. The page's own state (selection, pending confirm, model filter, held placements)
 * lives in the settings pane and resets when another instance is selected, as web's editor remounts.
 */
import {
  DEFAULT_SERVER_SETTINGS,
  disallowedProviderMessage,
  isManagedDriverAllowed,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  T3Connection,
  T3Features,
  T3State,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "../../t3-bridge/index.ts";
import type { CustomModelDefinition } from "../../state/customModelSaves.ts";
import { readCodexSetupMode, redactedPlaceholder } from "../../state/providerAuthFlow.ts";
import { resetTurnsProviderOff, storedCustomModels } from "../../state/providerInstanceWrites.ts";
import {
  customModelPlaceholder,
  describeModelCapabilities,
  filterModels,
  groupModelsForDisplay,
  hasReasoningControl,
  listedModels,
  MODEL_FILTER_THRESHOLD,
  modelCountsLabel,
  modelGroup,
  modelListChanges,
  type ModelGroup,
  movedModelOrder,
  nextHiddenModelsForBulkToggle,
  placedHiddenModels,
  providerModelsForDisplay,
  validateCustomModelSlug,
} from "../../state/providerModels.ts";
import {
  classifyProviderEnvironmentAccess,
  providerInstanceListRows,
  providerInstanceName,
  providerLastCheckedAt,
  type ProviderInstanceListRow,
} from "../../state/providerSettings.ts";
import {
  addCommandArgument,
  clearSecretField,
  commitTextField,
  configuredCommandArgs,
  deriveProviderSettingsFields,
  editCommandArgument,
  isLocalAcpConfig,
  managedInstanceLocks,
  nextConfigForSelect,
  nextProviderConfigWithFieldValue,
  publishEnvironmentRows,
  readProviderConfigBoolean,
  readProviderConfigString,
  readSecretState,
  readSelectValue,
  REJECTED_FIELD_TEXT,
  removeCommandArgument,
  type ManagedInstanceLocks,
} from "../../state/providerSettingsFields.ts";
import {
  getProviderStatusKey,
  getProviderSummary,
  getProviderVersionLabel,
  providerAuthLabel,
  type ProviderStatusKey,
} from "../../state/providerStatus.ts";
import { applyPendingScopedWrites } from "../../state/scopedSettings.ts";
import { settingsScopeContextOf } from "../../state/settingsScopeContext.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";
import { acpSessionRows } from "./providerAcpSessions.ts";
import {
  info,
  row,
  section,
  updateEnvironment,
  type InstancePresentation,
  type PageContext,
} from "./providerPage.ts";
import { codexManagedRuntimeRows, setupRows, urlAuthRows } from "./providerSetup.ts";
import { textGeneratorRows } from "./providerTextGenerators.ts";
import { instanceAdvisoryRows, providerUpdatesRows } from "./providerUpdates.ts";
import { usageSourceRows } from "./providerUsageSources.ts";

export const PROVIDERS_FILTER_ROW_ID = "providers:filter:models";

export interface ProvidersPageState {
  /** The instance the editor shows; null shows the first listed one. */
  readonly selectedInstanceId: string | null;
  /** A Delete or Reset waiting for its confirmation. */
  readonly confirm: { readonly kind: "delete" | "reset"; readonly instanceId: string } | null;
  readonly modelFilter: string;
  /** Web's held placements: a model shown or hidden on its own keeps its group until the list regroups. */
  readonly heldPlacements: ReadonlyMap<string, boolean>;
  /** The account email, redacted by default, is shown. */
  readonly emailRevealed: boolean;
  /** Advanced when the "Checked …" label is due to change, so the page is built again. */
  readonly tick: number;
  /**
   * Each section module's own state (a pending confirm, an open panel…), under the module's key. It must
   * be JSON-serializable: it is part of the key that decides when the page is built again. Selecting
   * another instance keeps it, so a section about one instance stores that instance's id with it.
   */
  readonly sections: Readonly<Record<string, unknown>>;
}

export const FRESH_PROVIDERS_PAGE_STATE: ProvidersPageState = {
  selectedInstanceId: null,
  confirm: null,
  modelFilter: "",
  heldPlacements: new Map(),
  emailRevealed: false,
  tick: 0,
  sections: {},
};

export interface ProvidersPageView {
  readonly state: ProvidersPageState;
  update(patch: Partial<ProvidersPageState>): void;
  /** Highlights `rowId` once the rows are rebuilt with it. */
  focusRow(rowId: string): void;
  /** Builds the page again in `delayMs`, replacing any earlier request (web re-renders its relative time). */
  refreshIn(delayMs: number): void;
}

/** A page shown outside the settings pane (search, tests): its first instance, nothing to remember. */
export function detachedProvidersPageView(): ProvidersPageView {
  return { state: FRESH_PROVIDERS_PAGE_STATE, update: () => undefined, focusRow: () => undefined, refreshIn: () => undefined };
}

/** What the page's rows depend on besides the app state: its own state and the custom model saves in flight. */
export function providersPageKey(page: ProvidersPageState, actions: TuiAppActions): string {
  let held = "";
  for (const [slug, hidden] of page.heldPlacements) held += `${slug}${hidden ? "+" : "-"},`;
  const confirm = page.confirm === null ? "" : `${page.confirm.kind}:${page.confirm.instanceId}`;
  return [
    page.selectedInstanceId ?? "",
    confirm,
    page.modelFilter,
    held,
    page.emailRevealed ? "1" : "0",
    String(page.tick),
    JSON.stringify(page.sections),
    String(actions.providerInstances?.revision?.() ?? 0),
  ].join("\u0001");
}

export const providerListRowId = (instanceId: string) => `providers:instance:${instanceId}`;
export const providerEditorRowId = (instanceId: string) => `providers:editor:${instanceId}`;
export const providerModelRowId = (instanceId: string, slug: string) => `providers:model:${instanceId}:${slug}`;


/** Web's PROVIDER_PRESENTATION (components/usage/usageProviders.ts): the drivers T3 Code reads usage for. */
const USAGE_READING_DRIVERS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "grok",
  "cursor",
  "opencode",
  "antigravity",
  "pi",
  "muse",
]);

/** Web's UsageAccessReads: what turning on usage access lets T3 Code read for the agent. */
function usageAccessReads(driver: string): string {
  switch (driver) {
    case "claudeAgent":
      return "Reads its session history, and its sign-in to match limits to your account and ask Anthropic for your reset credits.";
    case "opencode":
      return "Reads its usage database, and its Go key to ask OpenCode for your Go limits.";
    case "antigravity":
      return "Reads its conversation history, and its sign-in to ask Google for your limits.";
    case "cursor":
      return "Asks Grok Build for your account's usage, using the API key you gave T3 Code.";
    default:
      return "Reads its session history.";
  }
}

const COMPATIBILITY_LABELS = { broken: "Incompatible", unsupported: "Unsupported" } as const;

interface ProjectOverride {
  /** The representative project's own override, when it has one. */
  readonly value: boolean | undefined;
  readonly effectiveEnabled: boolean;
}


function presentInstance(
  listRow: ProviderInstanceListRow,
  live: ServerProvider | undefined,
  projectOverride: ProjectOverride | undefined,
): InstancePresentation {
  const instance = listRow.explicitInstance ?? ({ driver: listRow.driver } as ProviderInstanceConfig);
  const enabled = projectOverride?.effectiveEnabled ?? resolveProviderInstanceEnabled(instance);
  const effectiveProvider = live === undefined ? undefined : { ...live, enabled };
  const compatibility = enabled ? live?.compatibilityAdvisory : undefined;
  const statusKey: ProviderStatusKey = enabled ? getProviderStatusKey(effectiveProvider) : "disabled";
  const summary = enabled ? getProviderSummary(effectiveProvider) : { headline: "Disabled", detail: null };
  const hasCompatibilityWarning =
    compatibility !== undefined && compatibility.status !== "supported" && compatibility.status !== "unknown";
  const driverOption = T3Features.ProviderClients.providerClients.get(instance.driver);
  return {
    instance,
    live,
    driverOption,
    enabled,
    displayName: instance.displayName?.trim() || driverOption?.label || String(instance.driver),
    accentColor: T3State.ProviderInstanceDisplayState.normalizeProviderAccentColor(instance.accentColor) ?? undefined,
    statusKey,
    headline: summary.headline,
    inlineStatusDetail: hasCompatibilityWarning
      ? (COMPATIBILITY_LABELS[compatibility.status as keyof typeof COMPATIBILITY_LABELS] ?? "Limited support")
      : summary.detail,
    needsAttention: statusKey === "warning" || statusKey === "error",
    versionLabel: getProviderVersionLabel(live?.version),
  };
}


/**
 * The Providers page rows: the scope's environment, its instances, the selected one's editor, then
 * `advancedRows` (the environment's Advanced section), which web shows only beside an editable list.
 */
export function providersPageRows(
  state: TuiAppState,
  actions: TuiAppActions,
  view: ProvidersPageView,
  advancedRows: () => readonly SettingRow[],
): SettingRow[] {
  const scopeContext = settingsScopeContextOf(state, "singleEnvironment");
  const environment = scopeContext.environment;
  const summary =
    environment === null ? undefined : state.environments?.find((candidate) => candidate.environmentId === environment.environmentId);
  const serverConfig = summary?.serverConfig;
  if (environment === null || environment.serverConfig === null || serverConfig === null || serverConfig === undefined) {
    const scope = scopeContext.scope;
    return [
      section("providers", "Providers"),
      info(
        "no-environment",
        scope.kind === "environment"
          ? `Reconnect ${scope.label} to set up its providers.`
          : "Connect an environment to set up its providers.",
      ),
    ];
  }
  const environmentId = environment.environmentId;
  const access = classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: true,
    operateAccess: summary?.providerOperateAccess ?? "pending",
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    const title =
      access.kind === "loading"
        ? "Loading provider settings"
        : access.kind === "error"
          ? "Could not connect to this device"
          : "Provider settings are unavailable";
    const description =
      access.kind === "loading"
        ? access.reason === "permissions"
          ? "Checking what this session is allowed to change."
          : `Waiting for ${environment.label}'s configuration.`
        : T3Connection.connectionStatusTitle({ phase: environment.connection.phase, error: summary?.errorMessage ?? null } as never);
    return [section("providers", "Providers"), info("unavailable", title, { description })];
  }
  // Web's `useEnvironmentSettings`: the environment's own settings, with this client's pending writes.
  const [withPending] = applyPendingScopedWrites([environment], state.pendingScopedWrites ?? []);
  const settings = withPending?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const scope = scopeContext.scope;
  const projectIds =
    scope.kind === "project" || scope.kind === "checkout"
      ? scope.members.filter((member) => member.environmentId === environmentId).map((member) => member.id)
      : [];
  const context: PageContext = {
    state,
    actions,
    view,
    environmentId,
    environmentLabel: environment.label,
    summary,
    settings,
    providers: serverConfig.providers,
    readOnly: access.kind === "read-only",
    canWriteSettings: summary?.settingsWriteAllowed === true,
    managedPolicy: serverConfig.managedPolicy,
    projectIds,
    // Older servers silently ignore project provider overrides, so web hides them there.
    showProjectOverride:
      projectIds.length > 0 && serverConfig.environment.capabilities.projectProviderInstanceOverrides === true,
  };
  return [...listRows(context), ...editorRows(context), ...usageSourceRows(context), ...textGeneratorRows(context), ...advancedRows()];
}

function projectOverrideFor(context: PageContext, instanceId: ProviderInstanceId): ProjectOverride | undefined {
  const projectId = context.projectIds[0];
  if (!context.showProjectOverride || projectId === undefined) return undefined;
  return {
    value: context.settings.projectSettingsOverrides?.[projectId]?.providerInstances?.[instanceId]?.enabled,
    effectiveEnabled: resolveProjectProviderInstanceEnabled(context.settings, projectId, instanceId),
  };
}

/** The instance the editor shows. An instance the Add provider wizard created is selected until the user picks another (web's `onCreated={setSelectedInstanceId}`). */
function selectedInstanceIdOf(context: PageContext): string | null {
  const created = context.state.providerCreated;
  if (created != null && created.environmentId === context.environmentId && context.view.state.sections.createdSeen !== created.token) {
    return created.instanceId;
  }
  return context.view.state.selectedInstanceId;
}

function instanceRows(context: PageContext): ProviderInstanceListRow[] {
  const selected = selectedInstanceIdOf(context);
  return providerInstanceListRows(context.settings, context.providers, (selected ?? undefined) as ProviderInstanceId | undefined);
}

function selectedListRow(context: PageContext, rows: readonly ProviderInstanceListRow[]): ProviderInstanceListRow | undefined {
  const selected = selectedInstanceIdOf(context);
  return rows.find((candidate) => candidate.instanceId === selected) ?? rows[0];
}

/** Selecting another instance remounts web's editor, which drops its filter, placements and confirm. */
function selectInstance(context: PageContext, instanceId: string): void {
  context.view.update({
    selectedInstanceId: instanceId,
    sections: { ...context.view.state.sections, createdSeen: context.state.providerCreated?.token ?? null },
    confirm: null,
    modelFilter: "",
    heldPlacements: new Map(),
    emailRevealed: false,
  });
  context.view.focusRow(providerEditorRowId(instanceId));
}

function listRows(context: PageContext): SettingRow[] {
  const { actions, environmentId } = context;
  const refresh = context.state.providerRefresh?.[environmentId];
  const refreshing = refresh?.refreshing === true;
  const checkedAt = providerLastCheckedAt(context.providers, refresh?.stamp ?? null);
  const now = Date.now();
  const checked = checkedAt === null ? undefined : providerCheckedLabel(checkedAt, now);
  const nextLabelChange = checkedAt === null || refreshing ? null : msUntilCheckedLabelChange(checkedAt, now);
  if (nextLabelChange !== null) context.view.refreshIn(nextLabelChange);
  // A policy that allows no provider leaves nothing to add.
  const canAddProvider = !context.readOnly && context.managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const rows: SettingRow[] = [
    section("providers", "Providers", context.environmentLabel),
    row({
      id: "providers:action:refresh",
      label: "Refresh provider status",
      valueText: refreshing ? "Refreshing providers" : (checked ?? "Refresh"),
      description: "Re-checks every provider, reloads secrets and refreshes model lists.",
      searchTerms: ["refresh provider status checked models reload"],
      ...(refreshing || context.summary?.orchestrationReadAllowed !== true
        ? { readOnly: true }
        : { run: () => void actions.providerInstances?.refresh(environmentId) }),
    }),
    ...providerUpdatesRows(context),
  ];
  if (context.readOnly) {
    rows.push(
      info("limited-permissions", "Limited permissions", {
        description: `This session can view ${context.environmentLabel}'s providers but can't change their settings.`,
      }),
    );
  }
  const instances = instanceRows(context);
  const selected = selectedListRow(context, instances);
  for (const listRow of instances) {
    const live = context.providers.find((provider) => provider.instanceId === listRow.instanceId);
    const projectOverride = projectOverrideFor(context, listRow.instanceId);
    const presentation = presentInstance(listRow, live, projectOverride);
    rows.push(providerListRow(context, listRow, presentation, projectOverride, selected?.instanceId === listRow.instanceId));
  }
  if (canAddProvider) {
    rows.push(
      row({
        id: "providers:action:add-provider",
        label: "Add provider",
        valueText: "Add",
        description: "Add another provider instance to this environment.",
        searchTerms: ["add provider instance new agent"],
        run: () => actions.openAddProvider?.(environmentId, { returnTo: "settings" }),
      }),
    );
  }
  if (instances.length === 0) rows.push(info("none", "No providers configured."));
  return rows;
}

function providerListRow(
  context: PageContext,
  listRow: ProviderInstanceListRow,
  presentation: InstancePresentation,
  projectOverride: ProjectOverride | undefined,
  selected: boolean,
): SettingRow {
  const { actions, environmentId } = context;
  const { instance, enabled, displayName } = presentation;
  const managedDriverReason = isManagedDriverAllowed(context.managedPolicy, instance.driver)
    ? undefined
    : disallowedProviderMessage(context.managedPolicy?.organization, presentation.driverOption?.label ?? String(instance.driver));
  // The policy refuses switching it on; switching it off stays the user's call.
  const toggleBlocked =
    String(instance.driver) === "grok" ||
    context.readOnly ||
    (projectOverride !== undefined && !context.canWriteSettings) ||
    (!enabled && managedDriverReason !== undefined);
  // Web's ProjectOverrideInheritance: the project's value applies, over the device's.
  const overrideSource =
    projectOverride?.value === undefined
      ? null
      : `Overridden for this project · device ${resolveProviderInstanceEnabled(instance) ? "On" : "Off"}`;
  const summary = [
    `${presentation.headline}${presentation.needsAttention && presentation.inlineStatusDetail ? ` · ${presentation.inlineStatusDetail}` : ""}`,
    overrideSource,
  ]
    .filter(Boolean)
    .join(" · ");
  const resetOverride =
    projectOverride?.value === undefined || context.readOnly || !context.canWriteSettings
      ? undefined
      : () => void actions.providerInstances?.writeProjectOverride(environmentId, context.projectIds, listRow.instanceId, undefined);
  return row({
    id: providerListRowId(listRow.instanceId),
    kind: "provider",
    dense: true,
    label: displayName,
    valueText: enabled ? "On" : "Off",
    description: managedDriverReason !== undefined && !enabled ? `${summary} · ${managedDriverReason}` : summary,
    searchTerms: ["provider instance agent", displayName, listRow.instanceId, listRow.driver],
    provider: {
      instanceId: listRow.instanceId,
      driver: listRow.driver,
      ...(presentation.accentColor === undefined ? {} : { accentColor: presentation.accentColor }),
      displayName,
      enabled,
      selected,
      statusKey: presentation.statusKey,
      summary,
      ...(presentation.versionLabel === null ? {} : { versionLabel: presentation.versionLabel }),
      ...(projectOverride?.value === undefined ? {} : { projectOverride: projectOverride.value }),
    },
    open: () => selectInstance(context, listRow.instanceId),
    ...(toggleBlocked
      ? {}
      : {
          run: () => {
            if (projectOverride !== undefined) {
              void actions.providerInstances?.writeProjectOverride(environmentId, context.projectIds, listRow.instanceId, !enabled);
              return;
            }
            void actions.providerInstances?.update(environmentId, listRow.instanceId, instance, { ...instance, enabled: !enabled });
          },
        }),
    ...(resetOverride === undefined ? {} : { reset: resetOverride }),
  });
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Web's `msUntilRelativeTimeChange`: how long the "Checked …" label keeps its text, at most a day. */
export function msUntilCheckedLabelChange(isoDate: string, nowMs: number): number | null {
  const time = Date.parse(isoDate);
  if (Number.isNaN(time)) return null;
  const elapsedMs = Math.max(0, nowMs - time);
  const unitMs = elapsedMs < HOUR_MS ? MINUTE_MS : elapsedMs < DAY_MS ? HOUR_MS : DAY_MS;
  return Math.min(time + (Math.floor(elapsedMs / unitMs) + 1) * unitMs - nowMs, DAY_MS);
}

/** Web's "Checked …" label: "just now" under a minute, then the elapsed minutes, hours or days. */
export function providerCheckedLabel(isoDate: string, nowMs: number): string {
  const time = Date.parse(isoDate);
  if (Number.isNaN(time)) return "Checked unavailable";
  const elapsedMs = Math.max(0, nowMs - time);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "Checked just now";
  if (minutes < 60) return `Checked ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Checked ${hours}h ago`;
  return `Checked ${Math.floor(hours / 24)}d ago`;
}

function editorRows(context: PageContext): SettingRow[] {
  const instances = instanceRows(context);
  const listRow = selectedListRow(context, instances);
  if (listRow === undefined) return [];
  const live = context.providers.find((provider) => provider.instanceId === listRow.instanceId);
  const projectOverride = projectOverrideFor(context, listRow.instanceId);
  const presentation = presentInstance(listRow, live, projectOverride);
  return [
    ...identityRows(context, listRow, presentation),
    ...setupRows(context, listRow, presentation),
    ...runtimeRows(context, listRow, presentation),
    ...environmentRows(context, listRow, presentation),
    ...acpSessionRows(context, listRow, presentation),
    ...modelRows(context, listRow, presentation),
  ];
}

/** The editor's first section: status, name and colour, usage access, and Delete or Reset. */
function identityRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { actions, environmentId, view } = context;
  const { instance, live, enabled, displayName } = presentation;
  const instanceId = listRow.instanceId;
  const update = (next: ProviderInstanceConfig) => actions.providerInstances?.update(environmentId, instanceId, instance, next);
  const badge = presentation.driverOption?.badgeLabel;
  const rows: SettingRow[] = [
    row({
      id: providerEditorRowId(instanceId),
      kind: "section",
      label: displayName,
      description: [String(instanceId), badge, presentation.versionLabel].filter(Boolean).join(" · "),
    }),
  ];

  // Status: the account (its email redacted until revealed) or the summary, then notices.
  const authEmail = live?.auth.email?.trim();
  const isAuthenticated = enabled && live?.auth.status === "authenticated";
  const authLabel = isAuthenticated && live !== undefined ? (providerAuthLabel(live.auth) ?? null) : null;
  const shownEmail = authEmail && (view.state.emailRevealed ? authEmail : redactedPlaceholder(authEmail));
  const status =
    isAuthenticated && authEmail
      ? [`Authenticated as ${shownEmail}`, authLabel, presentation.inlineStatusDetail].filter(Boolean).join(" · ")
      : [presentation.headline, presentation.inlineStatusDetail].filter(Boolean).join(" · ");
  rows.push(
    row({
      id: `providers:status:${instanceId}`,
      kind: isAuthenticated && authEmail ? "action" : "info",
      label: "Status",
      valueText: isAuthenticated && authEmail ? (view.state.emailRevealed ? "Hide email" : "Reveal email") : undefined,
      description: status,
      searchTerms: ["provider status authenticated version", status],
      ...(isAuthenticated && authEmail ? { run: () => view.update({ emailRevealed: !view.state.emailRevealed }) } : {}),
    }),
  );

  rows.push(...instanceAdvisoryRows(context, listRow, presentation), ...urlAuthRows(context, listRow, presentation));

  const editable = !context.readOnly;
  rows.push(
    row({
      id: `providers:display-name:${instanceId}`,
      kind: "text",
      label: "Display name",
      valueText: instance.displayName ?? "",
      textValue: instance.displayName ?? "",
      description: `Empty uses ${presentation.driverOption?.label ?? "the instance label"}.`,
      searchTerms: ["provider display name label rename"],
      ...(editable
        ? {
            saveText: (value: string) => {
              const trimmed = value.trim();
              const { displayName: _omit, ...rest } = instance;
              void update((trimmed.length > 0 ? { ...rest, displayName: trimmed } : rest) as ProviderInstanceConfig);
            },
          }
        : { readOnly: true }),
    }),
    row({
      id: `providers:accent-color:${instanceId}`,
      kind: "text",
      label: "Accent color",
      valueText: presentation.accentColor ?? "",
      textValue: presentation.accentColor ?? "",
      description: "A hex color like #2563eb marks this instance; empty clears it.",
      searchTerms: ["provider accent color hex badge"],
      ...(editable
        ? {
            validateText: (value: string) =>
              value.trim().length === 0 || T3State.ProviderInstanceDisplayState.normalizeProviderAccentColor(value) !== undefined
                ? null
                : "Enter a hex color like #2563eb.",
            saveText: (value: string) => {
              const normalized = T3State.ProviderInstanceDisplayState.normalizeProviderAccentColor(value.trim());
              const { accentColor: _omit, ...rest } = instance;
              void update((normalized ? { ...rest, accentColor: normalized } : rest) as ProviderInstanceConfig);
            },
          }
        : { readOnly: true }),
    }),
  );
  if (USAGE_READING_DRIVERS.has(String(instance.driver))) {
    const allowed = instance.usageAccess === "allowed";
    rows.push(
      row({
        id: `providers:usage-access:${instanceId}`,
        kind: "boolean",
        label: "Usage access",
        valueText: allowed ? "On" : "Off",
        description: usageAccessReads(String(instance.driver)),
        searchTerms: ["usage access quota limits read"],
        ...(editable
          ? { run: () => void update({ ...instance, usageAccess: allowed ? "denied" : "allowed" }) }
          : { readOnly: true }),
      }),
    );
  }
  rows.push(...removalRows(context, listRow, presentation));
  return rows;
}

/** Delete (an added instance) or Reset (a configured default slot), each confirmed first. */
function removalRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { actions, environmentId, view } = context;
  const instanceId = listRow.instanceId;
  const kind = !listRow.isDefault ? "delete" : listRow.isDirty ? "reset" : null;
  if (kind === null) return [];
  const name = providerInstanceName(presentation.instance);
  // Web's accessible names for the editor header's trash and reset buttons.
  const label =
    kind === "delete"
      ? `Delete instance ${instanceId}`
      : `Reset ${presentation.driverOption?.label ?? String(listRow.driver)} provider settings to default`;
  const valueText = kind === "delete" ? "Delete" : "Reset";
  if (context.readOnly) return [row({ id: `providers:${kind}:${instanceId}`, label, valueText, readOnly: true })];
  const confirming = view.state.confirm?.kind === kind && view.state.confirm.instanceId === instanceId;
  if (!confirming) {
    return [
      row({
        id: `providers:${kind}:${instanceId}`,
        label,
        valueText,
        description: kind === "delete" ? "Removes this provider instance." : "Removes this provider's saved settings.",
        searchTerms: ["delete remove reset provider instance defaults"],
        run: () => {
          view.update({ confirm: { kind, instanceId } });
          view.focusRow(`providers:confirm:${instanceId}`);
        },
      }),
    ];
  }
  const question =
    kind === "delete" ? `Remove the ${name} provider instance?` : `Reset the ${name} provider to its defaults?`;
  const consequence =
    kind === "reset" && resetTurnsProviderOff(context.settings, listRow.driver) ? " It will also be turned off." : "";
  return [
    info(`confirm-question:${instanceId}`, question, {
      description: `Its saved settings, including any custom binary path, will be removed.${consequence}`,
    }),
    row({
      id: `providers:confirm:${instanceId}`,
      label: kind === "delete" ? "Yes, delete it" : "Yes, reset it",
      valueText,
      description: "Confirm",
      run: () => {
        view.update({ confirm: null });
        if (kind === "delete") void actions.providerInstances?.remove(environmentId, instanceId, presentation.instance);
        else void actions.providerInstances?.resetDefault(environmentId, listRow.driver);
      },
    }),
    row({
      id: `providers:confirm-cancel:${instanceId}`,
      label: "No, keep it",
      valueText: "Cancel",
      description: "Keep the provider as it is.",
      run: () => {
        view.update({ confirm: null });
        view.focusRow(`providers:${kind}:${instanceId}`);
      },
    }),
  ];
}



/** Runtime: the driver's schema-derived config form, or why an unknown driver's config is kept as is. */
function runtimeRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { instance, driverOption, live } = presentation;
  const instanceId = listRow.instanceId;
  if (driverOption === undefined) {
    const reason =
      (String(instance.driver) === "grok" ? live?.unavailableReason : undefined) ??
      `This instance uses ${String(instance.driver)}, which is not available in this build. Its configuration is preserved.`;
    return [section(`runtime:${instanceId}`, "Runtime"), info(`driver:${instanceId}`, "Driver", { description: reason })];
  }
  // Managed Codex shows its runtime's paths instead of the form.
  if (String(instance.driver) === "codex" && readCodexSetupMode(instance.config) === "managed") {
    return codexManagedRuntimeRows(context, listRow, presentation);
  }
  if (deriveProviderSettingsFields(driverOption).length === 0) return [];
  const locks = managedInstanceLocks(context.managedPolicy, instance.driver);
  const updateConfig = (nextConfig: Record<string, unknown> | undefined) => {
    const { config: _omit, ...rest } = instance;
    return context.actions.providerInstances?.update(
      context.environmentId,
      instanceId,
      instance,
      (nextConfig === undefined ? rest : { ...rest, config: nextConfig }) as ProviderInstanceConfig,
    );
  };
  const rows: SettingRow[] = [section(`runtime:${instanceId}`, "Runtime")];
  for (const field of deriveProviderSettingsFields(driverOption, instance.config)) {
    rows.push(configFieldRow(context, instanceId, instance.config, field, locks, updateConfig));
  }
  if (isLocalAcpConfig(driverOption, instance.config)) rows.push(...commandArgumentRows(context, instanceId, instance.config, locks, updateConfig));
  return rows;
}

/** Web's ProviderCommandArguments: a local ACP command's literal arguments, each change writing the whole list. */
function commandArgumentRows(
  context: PageContext,
  instanceId: string,
  config: unknown,
  locks: ManagedInstanceLocks | undefined,
  updateConfig: (next: Record<string, unknown> | undefined) => unknown,
): SettingRow[] {
  const managedReason = locks?.configKeys.has("commandArgs") === true ? locks.reason : undefined;
  const inert = context.readOnly || managedReason !== undefined;
  const description = ["One literal argument per row, in launch order.", managedReason].filter(Boolean).join(" · ");
  return [
    row({
      id: `providers:args:${instanceId}`,
      label: "Arguments",
      valueText: "Add argument",
      description,
      searchTerms: ["arguments command args launch"],
      ...(inert ? { readOnly: true } : { run: () => void updateConfig(addCommandArgument(config)) }),
    }),
    ...configuredCommandArgs(config).map((argument, index) =>
      row({
        id: `providers:arg:${instanceId}:${index}`,
        kind: "text",
        label: `Argument ${index + 1}`,
        valueText: argument,
        textValue: argument,
        description: inert ? description : `Remove argument ${index + 1} with r.`,
        searchTerms: ["argument", argument],
        ...(inert
          ? { readOnly: true }
          : {
              saveText: (value: string) => void updateConfig(editCommandArgument(config, index, value)),
              reset: () => void updateConfig(removeCommandArgument(config, index)),
            }),
      }),
    ),
  ];
}

function configFieldRow(
  context: PageContext,
  instanceId: string,
  config: unknown,
  field: ReturnType<typeof deriveProviderSettingsFields>[number],
  locks: ManagedInstanceLocks | undefined,
  updateConfig: (next: Record<string, unknown> | undefined) => unknown,
): SettingRow {
  const id = `providers:config:${instanceId}:${field.key}`;
  const locked = locks?.configKeys.has(field.key) === true;
  const description = [field.description, locked ? locks?.reason : undefined].filter(Boolean).join(" · ") || field.key;
  const searchTerms = ["provider runtime config", field.key, field.label];
  const inert = context.readOnly || locked ? { readOnly: true } : null;
  if (field.control === "switch") {
    const checked = readProviderConfigBoolean(config, field.key, field.defaultBooleanValue);
    return row({
      id,
      kind: "boolean",
      label: field.label,
      valueText: checked ? "On" : "Off",
      description,
      searchTerms,
      ...(inert ?? { run: () => void updateConfig(nextProviderConfigWithFieldValue(config, field, !checked)) }),
    });
  }
  if (field.control === "select") {
    const options = field.options ?? [];
    const current = readSelectValue(config, field.key, options);
    const index = Math.max(0, options.findIndex((option) => option.value === current));
    return row({
      id,
      kind: "choice",
      label: field.label,
      valueText: options[index]?.label ?? current,
      choiceLabels: options.map((option) => option.label),
      description,
      searchTerms: [...searchTerms, ...options.map((option) => option.label)],
      ...(inert ??
        (options.length === 0
          ? { readOnly: true }
          : {
              run: (direction: 1 | -1) => {
                const next = options[(index + direction + options.length) % options.length];
                if (next !== undefined) void updateConfig(nextConfigForSelect(config, field, next.value));
              },
            })),
    });
  }
  if (field.secret) {
    const secret = readSecretState(config, field);
    const configured = field.acceptsSecretReference ? secret.configured : readProviderConfigString(config, field.key).length > 0;
    return row({
      id,
      kind: "text",
      label: field.label,
      valueText:
        secret.reference !== undefined
          ? `${secret.reference.provider} · ${secret.reference.reference}`
          : configured
            ? "Configured"
            : "",
      textValue: "",
      description,
      searchTerms,
      secretInput: true,
      ...(inert ?? {
        // An empty entry keeps the saved secret; `r` clears it.
        saveText: (value: string) => {
          if (value.length > 0) void updateConfig(nextProviderConfigWithFieldValue(config, field, value));
        },
        ...(configured ? { reset: () => void updateConfig(clearSecretField(config, field)) } : {}),
      }),
    });
  }
  const value = readProviderConfigString(config, field.key);
  return row({
    id,
    kind: "text",
    label: field.label,
    valueText: value,
    textValue: value,
    description,
    ...(field.placeholder ? { placeholder: field.placeholder } : {}),
    searchTerms,
    ...(field.control === "password" ? { secretInput: true } : {}),
    ...(inert ?? {
      validateText: (next: string) => (commitTextField(config, field, next).rejected ? REJECTED_FIELD_TEXT : null),
      saveText: (next: string) => {
        const outcome = commitTextField(config, field, next);
        if (!outcome.rejected) void updateConfig(outcome.config);
      },
    }),
  });
}

/** Web's ProviderEnvironmentSection: the instance's own variables, other than the driver's Setup fields. */
function environmentRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { instance, driverOption } = presentation;
  const instanceId = listRow.instanceId;
  const locks = managedInstanceLocks(context.managedPolicy, instance.driver);
  const fieldNames = new Set((driverOption?.environmentFields ?? []).map((field) => field.name));
  const dedicated = (instance.environment ?? []).filter((variable) => fieldNames.has(variable.name));
  const generic = (instance.environment ?? []).filter((variable) => !fieldNames.has(variable.name));
  const inert = context.readOnly || locks?.wholeEnvironment === true;
  // Every change publishes the whole list, unless a row would hold it back.
  const publish = (next: readonly ProviderInstanceEnvironmentVariable[]) => {
    const published = publishEnvironmentRows(next.map((variable) => ({ ...variable, sensitive: variable.sensitive })));
    if (published !== null) void updateEnvironment(context, listRow, instance, [...dedicated, ...published]);
  };
  const replace = (name: string, next: ProviderInstanceEnvironmentVariable | null) =>
    publish(generic.flatMap((variable) => (variable.name !== name ? [variable] : next === null ? [] : [next])));
  const rows: SettingRow[] = [
    section(
      `environment:${instanceId}`,
      "Environment",
      locks?.wholeEnvironment === true ? locks.reason : "API keys, base URLs, and other per-instance CLI settings.",
    ),
  ];
  for (const variable of generic) {
    // A row named like a pinned variable is the policy's, with no way to edit or remove it.
    const locked = inert || locks?.environmentNames.has(variable.name) === true;
    const reference = typeof variable.value === "object" ? variable.value : undefined;
    const configured = variable.valueRedacted === true;
    const value = configured || typeof variable.value !== "string" ? "" : variable.value;
    rows.push(
      row({
        id: `providers:env:${instanceId}:${variable.name}`,
        kind: "text",
        label: variable.name,
        valueText:
          reference !== undefined
            ? `${reference.provider} · ${reference.reference}`
            : configured
              ? "Configured"
              : variable.sensitive && value.length > 0
                ? "••••••"
                : value,
        textValue: variable.sensitive ? "" : value,
        description: [variable.sensitive ? "Sensitive, stored separately" : "Plain text", locked ? locks?.reason : undefined]
          .filter(Boolean)
          .join(" · "),
        searchTerms: ["environment variable", variable.name],
        ...(variable.sensitive ? { secretInput: true } : {}),
        ...(locked
          ? { readOnly: true }
          : {
              saveText: (next: string) => {
                if (variable.sensitive && configured && next === "") return;
                replace(variable.name, { ...variable, value: next, valueRedacted: false });
              },
              reset: () => replace(variable.name, null),
              // A stored secret is replaced before it can be marked plain text.
              ...(configured
                ? {}
                : {
                    secondary: {
                      key: "s",
                      label: variable.sensitive ? "Sensitive" : "Plain text",
                      run: () => {
                        const sensitive = !variable.sensitive;
                        replace(variable.name, {
                          ...variable,
                          sensitive,
                          ...(sensitive && variable.valueRedacted === undefined
                            ? {}
                            : { valueRedacted: sensitive ? variable.valueRedacted : false }),
                        } as ProviderInstanceEnvironmentVariable);
                      },
                    },
                  }),
            }),
      }),
    );
  }
  if (!inert) {
    rows.push(
      row({
        id: `providers:env-add:${instanceId}`,
        kind: "text",
        label: "Add variable",
        valueText: "",
        textValue: "",
        description: "Its name; a new variable is sensitive until marked plain text.",
        searchTerms: ["add environment variable"],
        validateText: (name: string) =>
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name.trim())
            ? generic.some((variable) => variable.name === name.trim()) || fieldNames.has(name.trim())
              ? "That variable is already set."
              : locks?.environmentNames.has(name.trim()) === true
                ? locks.reason
                : null
            : "Use letters, digits and underscores, not starting with a digit.",
        saveText: (name: string) => publish([...generic, { name: name.trim(), value: "", sensitive: true }]),
      }),
    );
  } else if (generic.length === 0) {
    rows.push(info(`env-none:${instanceId}`, "No variables."));
  }
  return rows;
}

/** Models: the reported and custom models with their picker preferences, and Add custom model. */
function modelRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { actions, environmentId, view } = context;
  const { instance, live, driverOption } = presentation;
  if (driverOption === undefined) return [];
  const instanceId = listRow.instanceId;
  const driver = String(instance.driver);
  const customModels: readonly CustomModelDefinition[] =
    actions.providerInstances?.customModels(environmentId, instanceId, instance) ?? storedCustomModels(instance);
  const models = providerModelsForDisplay(live?.models, customModels);
  const preferences = context.settings.providerModelPreferences?.[instanceId];
  const hiddenModels = preferences?.hiddenModels ?? [];
  const modelOrder = preferences?.modelOrder ?? [];
  const favoriteModels = (context.settings.favorites ?? [])
    .filter((favorite) => String(favorite.provider) === String(instanceId))
    .map((favorite) => favorite.model);
  const favoriteSet = new Set(favoriteModels);
  const hiddenSet = new Set(hiddenModels);
  const listed = listedModels(models, favoriteModels);
  const placed = placedHiddenModels(listed, hiddenModels, view.state.heldPlacements);
  const display = groupModelsForDisplay(listed, { favoriteModels: favoriteSet, hiddenModels: placed, modelOrder });
  const favoriteCount = display.filter((model) => favoriteSet.has(model.slug)).length;
  const hiddenCount = display.filter((model) => !model.isCustom && hiddenSet.has(model.slug)).length;
  const flagMissingReasoning = models.some(hasReasoningControl);
  const showFilter = models.length > MODEL_FILTER_THRESHOLD;
  const isFiltering = showFilter && view.state.modelFilter.trim().length > 0;
  const visible = isFiltering ? filterModels(display, view.state.modelFilter) : display;
  const builtInModels = models.filter((model) => !model.isCustom);
  const allBuiltInHidden = builtInModels.length > 0 && builtInModels.every((model) => hiddenModels.includes(model.slug));
  const canWritePreferences = context.canWriteSettings;
  const canManageCustomModels = !context.readOnly;
  const counts = modelCountsLabel(models.length, favoriteCount, hiddenCount);
  const updatePreferences = (patch: Record<string, unknown>) => void actions.updateModelPreferences?.(patch, environmentId);

  const rows: SettingRow[] = [
    section(
      `models:${instanceId}`,
      "Models",
      "Model preferences and custom models are saved on the selected environment and shared across connected devices.",
    ),
  ];
  if (showFilter) {
    rows.push(
      row({
        id: PROVIDERS_FILTER_ROW_ID,
        kind: "text",
        label: "Filter models",
        valueText: view.state.modelFilter,
        textValue: view.state.modelFilter,
        description: isFiltering ? `${visible.length} of ${display.length} models · Esc clears` : "Type to narrow the list by name or slug.",
        searchTerms: ["filter models search"],
        saveText: () => undefined,
      }),
    );
  }
  if (builtInModels.length > 0) {
    rows.push(
      row({
        id: `providers:models-bulk:${instanceId}`,
        label: allBuiltInHidden ? "Enable all" : "Disable all",
        valueText: counts,
        description: allBuiltInHidden ? "Shows every built-in model in the picker." : "Hides every built-in model from the picker.",
        searchTerms: ["enable disable all models picker hide show"],
        ...(canWritePreferences
          ? {
              run: () => {
                view.update({ heldPlacements: new Map() });
                const next = new Set(nextHiddenModelsForBulkToggle(models, hiddenModels));
                updatePreferences({
                  setModelsHidden: builtInModels.map((model) => ({ provider: instanceId, model: model.slug, hidden: next.has(model.slug) })),
                });
              },
            }
          : { readOnly: true }),
      }),
    );
  } else {
    rows.push(info(`models-count:${instanceId}`, counts));
  }
  if (visible.length === 0) {
    rows.push(info(`models-empty:${instanceId}`, isFiltering ? "No models match." : "No models reported for this provider yet."));
  }

  const groupOf = (model: ServerProviderModel): ModelGroup => modelGroup(model, favoriteSet, placed);
  const setHidden = (slug: string, hidden: boolean) => {
    if (!canWritePreferences || hidden === hiddenSet.has(slug)) return;
    if (!view.state.heldPlacements.has(slug)) {
      view.update({ heldPlacements: new Map(view.state.heldPlacements).set(slug, hiddenSet.has(slug)) });
    }
    updatePreferences({ setModelsHidden: [{ provider: instanceId, model: slug, hidden }] });
  };
  const move = (slug: string, direction: -1 | 1) => {
    if (!canWritePreferences) return;
    const next = movedModelOrder(display, favoriteSet, placed, slug, direction);
    if (next !== null) updatePreferences({ setProviderModelOrder: { provider: instanceId, modelOrder: next } });
  };
  const removeCustom = (slug: string) => {
    if (!canManageCustomModels) return;
    void actions.providerInstances?.saveCustomModels(
      environmentId,
      instanceId,
      instance,
      customModels.filter((entry) => entry.slug !== slug),
    );
    updatePreferences({ setProviderModelOrder: { provider: instanceId, modelOrder: modelOrder.filter((model) => model !== slug) } });
    updatePreferences({
      setModelFavorites: modelListChanges(favoriteModels, favoriteModels.filter((model) => model !== slug)).map(
        ({ model, selected }) => ({ provider: instanceId, model, favorite: selected }),
      ),
    });
  };

  visible.forEach((model, index) => {
    const group = groupOf(model);
    const previous = visible[index - 1];
    if (previous === undefined || groupOf(previous) !== group) {
      if (group === "favorite" && favoriteCount > 0) rows.push(info(`group-favorite:${instanceId}`, "Favorites"));
      if (group === "visible" && favoriteCount > 0) rows.push(info(`group-all:${instanceId}`, "All"));
      if (group === "hidden") rows.push(info(`group-hidden:${instanceId}`, "Hidden from picker"));
    }
    const at = display.indexOf(model);
    const before = display[at - 1];
    const after = display[at + 1];
    const isHidden = !model.isCustom && hiddenSet.has(model.slug);
    const movable = !isHidden && !isFiltering && canWritePreferences;
    const capabilities = describeModelCapabilities(model, flagMissingReasoning);
    rows.push(
      row({
        id: providerModelRowId(instanceId, model.slug),
        kind: "model",
        label: model.name,
        valueText: model.slug,
        description: [model.slug, model.isCustom ? "custom" : undefined, ...capabilities].filter(Boolean).join(" · "),
        searchTerms: ["model", model.name, model.slug],
        dense: true,
        model: {
          instanceId,
          slug: model.slug,
          name: model.name,
          isCustom: model.isCustom,
          favorite: group === "favorite",
          hidden: isHidden,
          capabilities,
          ...(canWritePreferences ? { toggleFavorite: () => void actions.toggleModelFavorite?.(instanceId, model.slug, environmentId) } : {}),
          ...(canWritePreferences && !model.isCustom ? { toggleHidden: () => setHidden(model.slug, !isHidden) } : {}),
          ...(movable && before !== undefined && groupOf(before) === group ? { moveUp: () => move(model.slug, -1) } : {}),
          ...(movable && after !== undefined && groupOf(after) === group ? { moveDown: () => move(model.slug, 1) } : {}),
          ...(model.isCustom && canManageCustomModels
            ? {
                edit: () => actions.openCustomModelEditor?.(environmentId, instanceId, model.slug, { returnTo: "settings" }),
                remove: () => removeCustom(model.slug),
              }
            : {}),
        },
      }),
    );
  });

  if (driver !== "antigravity" && canManageCustomModels) {
    rows.push(
      row({
        id: `providers:add-custom-model:${instanceId}`,
        kind: "text",
        label: "Add custom model",
        valueText: "",
        textValue: "",
        description: `A model slug the provider accepts, e.g. ${customModelPlaceholder(driver)}.`,
        searchTerms: ["add custom model slug"],
        validateText: (value: string) => {
          const result = validateCustomModelSlug(value, models, customModels);
          return "error" in result ? result.error : null;
        },
        saveText: async (value: string) => {
          const result = validateCustomModelSlug(value, models, customModels);
          if ("error" in result) return false;
          const saved =
            (await actions.providerInstances?.saveCustomModels(environmentId, instanceId, instance, [
              ...customModels,
              { slug: result.slug, name: result.slug, capabilities: null },
            ])) ?? false;
          if (saved) {
            view.update({ modelFilter: "" });
            view.focusRow(providerModelRowId(instanceId, result.slug));
          }
          return saved;
        },
      }),
    );
  }
  return rows;
}

export type { ProviderDriverKind };
