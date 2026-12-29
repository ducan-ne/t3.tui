/**
 * Settings › Providers, laid out as web's narrow layout stacks it (apps/web/src/components/settings/
 * ProviderSettingsPanel.tsx, ProviderInstanceDetail.tsx, ProviderModelsSection.tsx): the provider list and
 * its header, then everything about the selected provider. What the page says and writes comes from the
 * client-runtime modules web uses. The page's own state (selection, pending confirm, model filter, held
 * placements) lives in the settings pane and resets when another instance is selected, as web's detail remounts.
 */
import { mSource } from "gt-i18n";

import {
  DEFAULT_SERVER_SETTINGS,
  isManagedDriverAllowed,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  T3Providers,
  T3State,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type ServerConfig,
} from "../../t3-bridge/index.ts";
import { readCodexSetupMode, redactedPlaceholder } from "../../state/providerAuthFlow.ts";
import { providerLastCheckedAt } from "../../state/providerSettings.ts";
import {
  addCommandArgument,
  commitTextField,
  editCommandArgument,
  nextConfigForSelect,
  readSecretState,
  REJECTED_FIELD_TEXT,
  removeCommandArgument,
  type ProviderSettingsFieldModel,
} from "../../state/providerSettingsFields.ts";
import { applyPendingScopedWrites } from "../../state/scopedSettings.ts";
import { settingsScopeContextOf } from "../../state/settingsScopeContext.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { MIXED_VALUE, type SettingRow } from "./catalog.ts";
import { acpSessionRows } from "./providerAcpSessions.ts";
import { info, row, section, updateInstance, type OpenProvider, type PageContext } from "./providerPage.ts";
import { accountRows, codexCliSwitchRows, codexManagedRuntimeRows, urlAuthRows } from "./providerSetup.ts";
import { textGeneratorRows } from "./providerTextGenerators.ts";
import { instanceAdvisoryRows, providerUpdatesRows, uncheckedProvidersNote } from "./providerUpdates.ts";
import { usageSourceRows } from "./providerUsageSources.ts";

const {
  ProviderInstanceSettings: Instances,
  ProviderStatus,
  ProviderModels,
  ModelOrdering,
  CustomModelEditor,
  ProviderSettingsForm,
  ProviderEnvironmentVariables: Variables,
  ProviderUpdate,
  RelativeTime,
} = T3Providers;

export const PROVIDERS_FILTER_ROW_ID = "providers:filter:models";

export interface ProvidersPageState {
  /** The instance the detail shows; null shows the first listed one. */
  readonly selectedInstanceId: string | null;
  /** A removal waiting for its confirmation: an instance, or one of its custom models. */
  readonly confirm: { readonly kind: "remove" | "remove-model"; readonly instanceId: string; readonly slug?: string } | null;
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

/** What the page's rows depend on besides the app state: its own state and the saves in flight. */
export function providersPageKey(page: ProvidersPageState, actions: TuiAppActions): string {
  let held = "";
  for (const [slug, hidden] of page.heldPlacements) held += `${slug}${hidden ? "+" : "-"},`;
  const confirm = page.confirm === null ? "" : `${page.confirm.kind}:${page.confirm.instanceId}:${page.confirm.slug ?? ""}`;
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

/**
 * The Providers page rows: the scope's environment, its instances, the selected one's detail, usage sources,
 * text generators, then `advancedRows` (the environment's Advanced section), which web shows only beside an
 * editable list.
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
  const access = Instances.classifyProviderEnvironmentAccess({
    connectionPhase: environment.connection.phase,
    hasServerConfig: true,
    operateAccess: summary?.providerOperateAccess ?? "pending",
  });
  if (access.kind !== "editable" && access.kind !== "read-only") {
    const text = Instances.providerEnvironmentUnavailableText(access, {
      label: environment.label,
      connection: { phase: environment.connection.phase, error: summary?.errorMessage ?? null } as never,
    });
    return [section("providers", "Providers"), info("unavailable", text.title, { description: text.description })];
  }
  // Web's `useEnvironmentSettings`: the environment's own settings, with this client's pending writes.
  const [withPending] = applyPendingScopedWrites([environment], state.pendingScopedWrites ?? []);
  const settings = withPending?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const scope = scopeContext.scope;
  const projectScoped = scope.kind === "project" || scope.kind === "checkout";
  const context: PageContext = {
    state,
    actions,
    view,
    environmentId,
    environmentLabel: environment.label,
    summary,
    config: { ...(serverConfig as ServerConfig), settings },
    settings,
    providers: serverConfig.providers,
    readOnly: access.kind === "read-only",
    canWriteSettings: summary?.settingsWriteAllowed === true,
    managedPolicy: serverConfig.managedPolicy,
    projectIds: projectScoped ? scope.members.filter((member) => member.environmentId === environmentId).map((member) => member.id) : null,
  };
  // The server drops text generators under a provider allow-list.
  const generators = context.managedPolicy?.limits?.providers?.allowedDrivers === undefined ? textGeneratorRows(context) : [];
  const { rows, open } = listRows(context);
  return [...rows, ...(open === null ? [] : detailRows(context, open)), ...usageSourceRows(context), ...generators, ...advancedRows()];
}

/** The instance the detail shows. An instance the Add provider wizard created is selected until the user picks another. */
function selectedInstanceIdOf(context: PageContext): string | null {
  const created = context.state.providerCreated;
  if (created != null && created.environmentId === context.environmentId && context.view.state.sections.createdSeen !== created.token) {
    return created.instanceId;
  }
  return context.view.state.selectedInstanceId;
}

/** Selecting another instance remounts web's detail, which drops its filter, placements and confirm. */
function selectInstance(context: PageContext, instanceId: string | null): void {
  context.view.update({
    selectedInstanceId: instanceId,
    sections: { ...context.view.state.sections, createdSeen: context.state.providerCreated?.token ?? null },
    confirm: null,
    modelFilter: "",
    heldPlacements: new Map(),
    emailRevealed: false,
  });
  if (instanceId !== null) context.view.focusRow(providerEditorRowId(instanceId));
}

/** Web's `ProviderInstanceEntry`: the instance as its detail shows and edits it. */
function describeRow(context: PageContext, listRow: OpenProvider["row"]): OpenProvider {
  const saved = context.actions.providerInstances?.instance?.(context.environmentId, listRow.instanceId);
  const description = Instances.describeProviderInstance({
    config: context.config,
    providers: context.providers,
    row: saved === undefined ? listRow : { ...listRow, explicitInstance: saved },
    projectIds: context.projectIds,
  });
  const { enablement } = description;
  return {
    ...description,
    // On in some of a project's checkouts still runs there, so its status shows.
    enabled: enablement.enabled || enablement.mixed,
    live: description.provider,
  };
}

/** The list header (Checked, Refresh, updates, Add provider) and one row per instance. */
function listRows(context: PageContext): { readonly rows: SettingRow[]; readonly open: OpenProvider | null } {
  const { actions, environmentId } = context;
  const refresh = context.state.providerRefresh?.[environmentId];
  const refreshing = refresh?.refreshing === true;
  const checkedAt = providerLastCheckedAt(context.providers, refresh?.stamp ?? null);
  const now = Date.now();
  const checked = checkedAt === null ? "" : RelativeTime.formatRelativeTimeLabel(checkedAt, mSource, now);
  const nextLabelChange = checkedAt === null || refreshing ? null : RelativeTime.msUntilRelativeTimeChange(checkedAt, now);
  if (nextLabelChange !== null) context.view.refreshIn(nextLabelChange);
  // A policy that allows no provider leaves nothing to add.
  const canAddProvider = !context.readOnly && context.managedPolicy?.limits?.providers?.allowedDrivers?.length !== 0;
  const note = uncheckedProvidersNote(context);
  const rows: SettingRow[] = [
    section("providers", "Providers", note === null ? context.environmentLabel : `${context.environmentLabel} · ${note}`),
    row({
      id: "providers:action:refresh",
      label: "Refresh provider status",
      valueText: refreshing ? "Checking…" : checked === "" ? "Refresh" : `Checked ${checked}`,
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
  const selected = selectedInstanceIdOf(context);
  const instances = Instances.deriveProviderInstanceRows(
    context.settings,
    context.providers,
    (selected ?? undefined) as ProviderInstanceId | undefined,
  );
  // A provider that was asked for but is gone is not swapped for another account.
  const openRow = instances.find((candidate) => selected === null || candidate.instanceId === selected);
  let open: OpenProvider | null = null;
  for (const listRow of instances) {
    const described = describeRow(context, listRow);
    if (listRow === openRow) open = described;
    rows.push(providerListRow(context, described, listRow === openRow));
  }
  if (instances.length === 0) rows.push(info("none", "No providers yet. Add one to start working with an agent."));
  else if (openRow === undefined) rows.push(info("gone", "This provider is no longer available on this device."));
  return { rows, open };
}

function providerListRow(context: PageContext, open: OpenProvider, selected: boolean): SettingRow {
  const { instance, live, enabled, name } = open;
  const instanceId = open.row.instanceId;
  const version = ProviderUpdate.providerVersionState(live, { enabled, dispatching: isDispatching(context, instanceId) });
  const versionNotice = version.problem ?? version.advisory?.title;
  // Next to a green dot, the plan alone says it is signed in.
  const status = version.progress ?? open.summary.account ?? open.summary.headline;
  const accentColor = T3State.ProviderInstanceDisplayState.normalizeProviderAccentColor(instance.accentColor);
  return row({
    id: providerListRowId(instanceId),
    kind: "provider",
    dense: true,
    label: name,
    description: [open.versionLabel, status, versionNotice].filter(Boolean).join(" · "),
    searchTerms: ["provider instance agent", name, instanceId, open.row.driver],
    provider: {
      instanceId,
      driver: open.row.driver,
      ...(accentColor ? { accentColor } : {}),
      displayName: name,
      enabled,
      selected,
      tone: ProviderStatus.providerStatusTone(live, enabled),
      status,
      ...(open.versionLabel === null ? {} : { versionLabel: open.versionLabel }),
      ...(versionNotice === undefined
        ? {}
        : {
            versionNotice: {
              text: versionNotice,
              warning: version.problem !== null || (enabled && ProviderUpdate.hasProviderCompatibilityWarning(live)),
            },
          }),
    },
    open: () => selectInstance(context, instanceId),
  });
}

export const isDispatching = (context: PageContext, instanceId: ProviderInstanceId): boolean =>
  context.state.providerUpdates?.updating.includes(`${context.environmentId}\u0000${instanceId}`) === true;

/** Everything about one provider: how it is doing, its account, how it starts, and its models. */
function detailRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const account = accountRows(context, open);
  return [
    ...headerRows(context, open, account.length > 0),
    ...accountSection(context, open, account),
    ...launchRows(context, open),
    ...appearanceRows(context, open),
    ...acpSessionRows(context, open),
    ...modelRows(context, open),
  ];
}

/** The detail's header: name, its switch, its menu (remove or reset), then what needs attention. */
function headerRows(context: PageContext, open: OpenProvider, hasAccount: boolean): SettingRow[] {
  const { actions, environmentId } = context;
  const { instance, live, name, enablement } = open;
  const instanceId = open.row.instanceId;
  const rows: SettingRow[] = [
    row({
      id: providerEditorRowId(instanceId),
      kind: "section",
      label: name,
      description: [open.versionLabel, open.summary.headline].filter(Boolean).join(" · "),
    }),
  ];

  const deviceEnabled = enablement.deviceEnabled;
  const switchedOn = enablement.enabled;
  const fixed = Instances.isProviderSwitchFixed(open.row.driver);
  const session = context.summary?.sessionState;
  const canOverride =
    enablement.projectDenial === undefined &&
    context.canWriteSettings &&
    // Resending a project's whole entry can take more than settings:write.
    (!session || Instances.canWriteProviderOverride(session, context.settings, context.projectIds ?? [], instanceId));
  const blocked = fixed || (enablement.projectScoped ? !canOverride : context.readOnly);
  const denial =
    enablement.projectDenial !== undefined
      ? open.enablementNote
      : switchedOn || enablement.mixed || isManagedDriverAllowed(context.managedPolicy, instance.driver)
        ? undefined
        : open.enableDenial;
  const note = enablement.projectScoped
    ? [
        open.enablementNote,
        enablement.overridden ? `Device ${deviceEnabled ? "On" : "Off"}` : undefined,
        "Turning it on or off applies to this project. Everything below applies to the whole environment.",
      ]
    : [denial];
  const toggle = () => {
    const next = !switchedOn && open.enableDenial === undefined;
    if (enablement.projectScoped) {
      void actions.providerInstances?.writeProjectOverride(environmentId, context.projectIds ?? [], instanceId, next);
      return;
    }
    void updateInstance(context, open, Instances.withProviderEnabled(instance, next));
  };
  rows.push(
    row({
      id: `providers:enabled:${instanceId}`,
      kind: "boolean",
      label: `Enable ${name}`,
      valueText: enablement.mixed ? MIXED_VALUE : switchedOn ? "On" : "Off",
      description: note.filter(Boolean).join(" · "),
      searchTerms: ["enable disable turn on off provider", name],
      ...(blocked || (denial !== undefined && !switchedOn) ? { readOnly: true } : { run: toggle }),
      ...(enablement.overridden && canOverride
        ? { reset: () => void actions.providerInstances?.writeProjectOverride(environmentId, context.projectIds ?? [], instanceId, undefined) }
        : {}),
    }),
  );
  if (!context.readOnly) rows.push(...removalRows(context, open));

  rows.push(...codexCliSwitchRows(context, open, "notice"));

  if (enablement.projectScoped && hasAccount && !resolveProviderInstanceEnabled(instance)) {
    rows.push(
      row({
        id: `providers:turn-on:${instanceId}`,
        label: `${name} is off for this environment`,
        valueText: "Turn on",
        description: "Turn it on there to install it or sign in.",
        ...(context.readOnly || open.enableDenial !== undefined
          ? { readOnly: true }
          : { run: () => void updateInstance(context, open, Instances.withProviderEnabled(instance, true)) }),
      }),
    );
  }

  if (live?.auth.action !== undefined && !context.readOnly) rows.push(...urlAuthRows(context, open));
  else rows.push(...problemRows(context, open));
  rows.push(...instanceAdvisoryRows(context, open));
  return rows;
}

/** Why it is not working, where no account row already offers the fix. */
function problemRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { instance, live, enabled, name } = open;
  const instanceId = open.row.instanceId;
  const tone = ProviderStatus.providerStatusTone(live, enabled);
  const version = ProviderUpdate.providerVersionState(live, { enabled, dispatching: isDispatching(context, instanceId) });
  const fixedByAccountRow =
    !context.readOnly &&
    live !== undefined &&
    (live.installed
      ? live.auth.status === "unauthenticated" && Instances.canManageProviderAccount(live)
      : live.setup?.canInstall === true);
  if ((tone !== "warning" && tone !== "danger") || fixedByAccountRow || version.isReinstall || version.progress !== null) return [];
  const missing = Instances.missingProviderProgram(live, instance.config);
  const detail = missing?.detail ?? open.summary.detail;
  const rows: SettingRow[] = [
    info(`problem:${instanceId}`, (missing?.title ?? open.summary.headline).replaceAll("`", ""), {
      ...(detail ? { description: detail.replaceAll("`", "") } : {}),
    }),
  ];
  const command = missing?.installCommand;
  if (command !== undefined) {
    rows.push(
      row({
        id: `providers:action:copy-install-command:${instanceId}`,
        label: "Copy install command",
        valueText: "Copy",
        description: command,
        searchTerms: ["copy install command", name],
        run: () => context.actions.providerUpdates?.copyInstallCommand(command, name),
      }),
    );
  }
  return rows;
}

/** The header menu's "Remove provider" (an added instance) or "Reset to defaults" (saved settings), confirmed. */
function removalRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { actions, environmentId, view } = context;
  const instanceId = open.row.instanceId;
  const { isDefault } = open.row;
  if (isDefault && open.row.explicitInstance === undefined) return [];
  const label = isDefault ? "Reset to defaults" : "Remove provider";
  const id = `providers:remove:${instanceId}`;
  if (open.removalDenial !== undefined) {
    return [row({ id, label, valueText: isDefault ? "Reset" : "Remove", description: open.removalDenial, readOnly: true })];
  }
  const confirming = view.state.confirm?.kind === "remove" && view.state.confirm.instanceId === instanceId;
  if (!confirming) {
    return [
      row({
        id,
        label,
        valueText: isDefault ? "Reset" : "Remove",
        searchTerms: ["delete remove reset provider instance defaults"],
        run: () => {
          view.update({ confirm: { kind: "remove", instanceId } });
          view.focusRow(`providers:confirm:${instanceId}`);
        },
      }),
    ];
  }
  const { question, consequence } = Instances.providerInstanceRemovalPrompt(open.row);
  return [
    info(`confirm-question:${instanceId}`, question, { description: consequence }),
    row({
      id: `providers:confirm:${instanceId}`,
      label: isDefault ? "Yes, reset it" : "Yes, remove it",
      valueText: isDefault ? "Reset" : "Remove",
      description: "Confirm",
      run: () => {
        view.update({ confirm: null });
        void actions.providerInstances?.remove(environmentId, open.row).then((removed) => {
          if (removed && !isDefault) selectInstance(context, null);
        });
      },
    }),
    row({
      id: `providers:confirm-cancel:${instanceId}`,
      label: "No, keep it",
      valueText: "Cancel",
      description: "Keep the provider as it is.",
      run: () => {
        view.update({ confirm: null });
        view.focusRow(id);
      },
    }),
  ];
}

/** The Account section: the account, the fields that decide how it signs in, and its usage access. */
function accountSection(context: PageContext, open: OpenProvider, account: readonly SettingRow[]): SettingRow[] {
  const { instance, live, name, definition } = open;
  const instanceId = open.row.instanceId;
  const rows: SettingRow[] = [...account, ...codexCliSwitchRows(context, open, "switchBack")];
  const email = live?.auth.email?.trim();
  if (email && live?.auth.status === "authenticated") {
    const revealed = context.view.state.emailRevealed;
    rows.push(
      row({
        id: `providers:account-email:${instanceId}`,
        label: `Signed in as ${revealed ? email : redactedPlaceholder(email)}`,
        valueText: revealed ? "Hide email" : "Reveal email",
        searchTerms: ["account email signed in"],
        run: () => context.view.update({ emailRevealed: !revealed }),
      }),
    );
  }
  if (definition !== undefined) rows.push(...formRows(context, open, "signIn"));
  const reads = T3State.UsageAccessState.usageAccessReadsSentence(open.row.driver);
  if (reads !== null) {
    const allowed = instance.usageAccess === "allowed";
    rows.push(
      row({
        id: `providers:usage-access:${instanceId}`,
        kind: "boolean",
        label: "Show in Usage",
        valueText: allowed ? "On" : "Off",
        description: reads,
        searchTerms: ["usage access quota limits read show in usage", name],
        ...(context.readOnly
          ? { readOnly: true }
          : { run: () => void updateInstance(context, open, { ...instance, usageAccess: allowed ? "denied" : "allowed" }) }),
      }),
    );
  }
  return rows.length === 0 ? [] : [section(`account:${instanceId}`, "Account"), ...rows];
}

/** The driver's schema-derived fields: the ones that decide how it signs in, or the ones it launches with. */
function formRows(context: PageContext, open: OpenProvider, part: "signIn" | "launch"): SettingRow[] {
  return open.configFields
    .filter((field) => (field.signIn === true) === (part === "signIn"))
    .map((field) => configFieldRow(context, open, field));
}

function updateConfig(context: PageContext, open: OpenProvider, config: Record<string, unknown> | undefined) {
  return updateInstance(context, open, Instances.withProviderConfig(open.instance, config));
}

/** Launch settings: the program's fields and environment variables. */
function launchRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { instance, definition, live } = open;
  const instanceId = open.row.instanceId;
  const rows: SettingRow[] = [section(`launch:${instanceId}`, "Launch settings")];
  if (open.row.driver === "codex" && readCodexSetupMode(instance.config) === "managed") {
    // Managed Codex shows its runtime's paths instead of the form.
    rows.push(...codexManagedRuntimeRows(context, open));
  } else if (definition === undefined) {
    const reason =
      (String(instance.driver) === "grok" ? live?.unavailableReason : undefined) ??
      `This provider uses ${String(instance.driver)}, which this version of T3 Code doesn't include. Its settings are kept.`;
    rows.push(info(`driver:${instanceId}`, "Not supported", { description: reason }));
  } else {
    rows.push(...formRows(context, open, "launch"));
    if (open.hasCommandArguments) rows.push(...commandArgumentRows(context, open));
  }
  rows.push(...environmentRows(context, open));
  return rows;
}

/** Web's ProviderCommandArguments: a local ACP command's literal arguments, each change writing the whole list. */
function commandArgumentRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const instanceId = open.row.instanceId;
  const config = open.instance.config;
  const managedReason = open.locks?.configKeys.has("commandArgs") === true ? open.locks.reason : undefined;
  const inert = context.readOnly || managedReason !== undefined;
  const description = ["One literal argument per row, in launch order.", managedReason].filter(Boolean).join(" · ");
  return [
    row({
      id: `providers:args:${instanceId}`,
      label: "Arguments",
      valueText: "Add argument",
      description,
      searchTerms: ["arguments command args launch"],
      ...(inert ? { readOnly: true } : { run: () => void updateConfig(context, open, addCommandArgument(config)) }),
    }),
    ...ProviderSettingsForm.configuredCommandArgs(config).map((argument, index) =>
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
              saveText: (value: string) => void updateConfig(context, open, editCommandArgument(config, index, value)),
              reset: () => void updateConfig(context, open, removeCommandArgument(config, index)),
            }),
      }),
    ),
  ];
}

function configFieldRow(context: PageContext, open: OpenProvider, field: ProviderSettingsFieldModel): SettingRow {
  const config = open.instance.config;
  const id = `providers:config:${open.row.instanceId}:${field.key}`;
  const locked = open.locks?.configKeys.has(field.key) === true;
  const description = [field.description, locked ? open.locks?.reason : undefined].filter(Boolean).join(" · ") || field.key;
  const searchTerms = ["provider runtime config", field.key, field.label];
  const inert = context.readOnly || locked ? { readOnly: true } : null;
  const write = (next: Record<string, unknown> | undefined) => void updateConfig(context, open, next);
  const next = ProviderSettingsForm.nextProviderConfigWithFieldValue;
  if (field.control === "switch") {
    const checked = ProviderSettingsForm.readProviderConfigBoolean(config, field.key, field.defaultBooleanValue);
    return row({
      id,
      kind: "boolean",
      label: field.label,
      valueText: checked ? "On" : "Off",
      description,
      searchTerms,
      ...(inert ?? { run: () => write(next(config, field, !checked)) }),
    });
  }
  if (field.control === "select") {
    const options = field.options ?? [];
    const current = ProviderSettingsForm.readSelectValue(config, field.key, options);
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
                const chosen = options[(index + direction + options.length) % options.length];
                if (chosen !== undefined) write(nextConfigForSelect(config, field, chosen.value));
              },
            })),
    });
  }
  const value = ProviderSettingsForm.readProviderConfigString(config, field.key);
  if (field.secret) {
    const secret = readSecretState(config, field);
    const configured = field.acceptsSecretReference ? secret.configured : value.length > 0;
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
        saveText: (typed: string) => {
          if (typed.length > 0) write(next(config, field, typed));
        },
        ...(configured ? { reset: () => write(next(config, field, "")) } : {}),
      }),
    });
  }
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
      validateText: (typed: string) => (commitTextField(config, field, typed).rejected ? REJECTED_FIELD_TEXT : null),
      saveText: (typed: string) => {
        const outcome = commitTextField(config, field, typed);
        if (!outcome.rejected) write(outcome.config);
      },
    }),
  });
}

/** Web's ProviderEnvironmentSection: the instance's own variables, other than the sign-in key. */
function environmentRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { locks, environment, environmentFieldNames } = open;
  const instanceId = open.row.instanceId;
  const inert = context.readOnly || locks?.wholeEnvironment === true;
  // Every change publishes the whole list, unless a row would hold it back.
  const publish = (next: readonly ProviderInstanceEnvironmentVariable[]) => {
    const published = Variables.publishEnvironmentRows(next.map((variable, index) => ({ ...variable, id: String(index) })));
    if (published !== null) void updateInstance(context, open, open.withEnvironment(published));
  };
  const replace = (name: string, next: ProviderInstanceEnvironmentVariable | null) =>
    publish(environment.flatMap((variable) => (variable.name !== name ? [variable] : next === null ? [] : [next])));
  const hasStored = environment.some((variable) => variable.valueRedacted === true);
  const rows: SettingRow[] = [];
  if (!inert) {
    rows.push(
      row({
        id: `providers:env-add:${instanceId}`,
        kind: "text",
        label: "Add variable",
        valueText: "",
        textValue: "",
        description: "Environment variables are set each time this provider starts, for example an API key or a base URL.",
        searchTerms: ["add environment variable"],
        validateText: (name: string) => {
          const edited = Variables.editProviderEnvironmentVariable(
            environment,
            null,
            { name, sensitive: true, value: "" },
            { fieldNames: environmentFieldNames, managedNames: locks?.environmentNames },
          );
          return "issue" in edited ? Variables.environmentVariableIssueText(edited.issue, locks?.reason) : null;
        },
        saveText: (name: string) => publish([...environment, { name: name.trim(), value: "", sensitive: true }]),
      }),
    );
  } else if (locks?.wholeEnvironment === true) {
    rows.push(info(`env-managed:${instanceId}`, "Environment variables", { description: locks.reason }));
  }
  for (const variable of environment) {
    // A row named like a pinned variable is the policy's, with no way to edit or remove it.
    const locked = inert || locks?.environmentNames.has(variable.name) === true;
    const reference = typeof variable.value === "object" ? variable.value : undefined;
    const stored = variable.valueRedacted === true;
    const value = stored || typeof variable.value !== "string" ? "" : variable.value;
    const state = variable.sensitive ? "Secret, hidden once saved" : "Plain text";
    rows.push(
      row({
        id: `providers:env:${instanceId}:${variable.name}`,
        kind: "text",
        label: variable.name,
        valueText:
          reference !== undefined
            ? `${reference.provider} · ${reference.reference}`
            : stored
              ? "Configured"
              : variable.sensitive && value.length > 0
                ? "••••••"
                : value,
        textValue: variable.sensitive ? "" : value,
        description: [state, locked ? locks?.reason : undefined].filter(Boolean).join(" · "),
        searchTerms: ["environment variable", variable.name],
        ...(variable.sensitive ? { secretInput: true } : {}),
        ...(locked
          ? { readOnly: true }
          : {
              saveText: (next: string) => {
                if (variable.sensitive && stored && next === "") return;
                replace(variable.name, { ...variable, value: next, valueRedacted: false });
              },
              reset: () => replace(variable.name, null),
              // A stored secret is replaced before it can be marked plain text.
              ...(stored
                ? {}
                : {
                    secondary: {
                      key: "s",
                      label: variable.sensitive ? "Secret" : "Plain text",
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
  if (hasStored && !inert) {
    rows.push(info(`env-stored-note:${instanceId}`, "To rename a saved secret or make it plain text, enter its value again."));
  }
  return rows;
}

/** Appearance: the accent colour and the name shown in the model picker and in threads. */
function appearanceRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { instance, definition } = open;
  const instanceId = open.row.instanceId;
  const normalize = T3State.ProviderInstanceDisplayState.normalizeProviderAccentColor;
  const accentColor = normalize(instance.accentColor) ?? "";
  const write = (next: ProviderInstanceConfig) => void updateInstance(context, open, next);
  return [
    section(`appearance:${instanceId}`, "Appearance"),
    row({
      id: `providers:display-name:${instanceId}`,
      kind: "text",
      label: "Display name",
      valueText: instance.displayName ?? "",
      textValue: instance.displayName ?? "",
      placeholder: definition?.label ?? "Provider name",
      description: "Shown in the model picker and in threads.",
      searchTerms: ["provider display name label rename"],
      ...(context.readOnly ? { readOnly: true } : { saveText: (value: string) => write(Instances.withProviderDisplayName(instance, value)) }),
    }),
    row({
      id: `providers:accent-color:${instanceId}`,
      kind: "text",
      label: "Accent color",
      valueText: accentColor,
      textValue: accentColor,
      description: "A hex color like #2563eb marks this instance; empty clears it.",
      searchTerms: ["provider accent color hex badge"],
      ...(context.readOnly
        ? { readOnly: true }
        : {
            validateText: (value: string) =>
              value.trim().length === 0 || normalize(value) !== undefined ? null : "Enter a hex color like #2563eb.",
            saveText: (value: string) => write(Instances.withProviderAccentColor(instance, value.trim())),
          }),
    }),
  ];
}

interface BulkUndo {
  readonly instanceId: string;
  readonly message: string;
  readonly slugs: readonly string[];
  /** What the toggled models were before. */
  readonly hidden: boolean;
}

/** Models: the reported and custom models with their picker preferences, and Add custom model. */
function modelRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { actions, environmentId, view } = context;
  const { instance, live, definition } = open;
  if (definition === undefined) return [];
  const instanceId = open.row.instanceId;
  const driver = open.row.driver;
  const customModels =
    actions.providerInstances?.customModels(environmentId, instanceId, instance) ?? CustomModelEditor.readInstanceCustomModels(instance);
  const lists = {
    ...ProviderModels.providerModelLists({
      description: open,
      providers: context.providers,
      settings: context.settings,
      writes: [],
    }),
    customModels,
    models: ProviderModels.providerModelsForDisplay(live?.models, customModels),
  };
  const listing = ProviderModels.listProviderModels(lists, view.state.heldPlacements, view.state.modelFilter);
  const { rows: all, shown, filterable, filtering, builtIn, favoriteCount, flagMissingReasoning } = listing;
  const canWritePreferences = context.canWriteSettings;
  const canManageCustomModels = !context.readOnly;
  const canAddModels = canManageCustomModels && CustomModelEditor.supportsCustomModels(driver);
  const counts = ProviderModels.providerModelCounts(lists.models, listing, mSource);
  const updatePreferences = (patch: object) => void actions.updateModelPreferences?.(patch as Record<string, unknown>, environmentId);
  const setModelsHidden = (slugs: readonly string[], value: boolean) =>
    updatePreferences(ProviderModels.hideModelsPatch(instanceId, slugs, value));
  const setProviderModelOrder = (order: readonly string[]) => updatePreferences(ProviderModels.orderModelsPatch(instanceId, order));

  const note =
    all.length === 0
      ? "No models yet. They appear here once this provider is set up."
      : !canWritePreferences
        ? "This connection lacks permission to change settings on the selected environment."
        : builtIn.length > 0
          ? "Turn a model off to hide it from the model picker."
          : undefined;
  const rows: SettingRow[] = [section(`models:${instanceId}`, "Models", note)];

  if (canAddModels) {
    rows.push(
      row({
        id: `providers:add-custom-model:${instanceId}`,
        kind: "text",
        label: "Add custom model",
        valueText: "",
        textValue: "",
        description: `Model ID, e.g. ${CustomModelEditor.customModelPlaceholder(driver)}.`,
        searchTerms: ["add custom model id slug"],
        validateText: (value: string) =>
          CustomModelEditor.customModelSlugProblem(value.trim(), lists.models, customModels, mSource),
        saveText: async (value: string) => {
          const slug = value.trim();
          if (CustomModelEditor.customModelSlugProblem(slug, lists.models, customModels, mSource) !== null) return false;
          const saved =
            (await actions.providerInstances?.saveCustomModels(environmentId, instanceId, instance, [
              ...customModels,
              { slug, name: slug, capabilities: null },
            ])) ?? false;
          if (saved) {
            view.update({ modelFilter: "" });
            view.focusRow(providerModelRowId(instanceId, slug));
          }
          return saved;
        },
      }),
    );
  }
  if (filterable) {
    rows.push(
      row({
        id: PROVIDERS_FILTER_ROW_ID,
        kind: "text",
        label: "Filter models",
        valueText: view.state.modelFilter,
        textValue: view.state.modelFilter,
        description: filtering ? `${shown.length} of ${all.length} models · Esc clears` : counts,
        searchTerms: ["filter models search"],
        saveText: () => undefined,
      }),
    );
  }

  const bulk = ProviderModels.bulkHideModels(listing);
  if (canWritePreferences && builtIn.length > 1 && bulk.slugs.length > 0) {
    const count = bulk.slugs.length;
    const matches = count === 1 ? "match" : "matches";
    rows.push(
      row({
        id: `providers:models-bulk:${instanceId}`,
        label: filtering ? `${bulk.hidden ? "Hide" : "Show"} ${count} ${matches}` : bulk.hidden ? "Hide all" : "Show all",
        valueText: bulk.hidden ? "Hide" : "Show",
        searchTerms: ["hide show all models picker"],
        run: () => {
          const undo: BulkUndo = {
            instanceId,
            message: `${count} ${count === 1 ? "model" : "models"} ${bulk.hidden ? "hidden from" : "shown in"} the model picker`,
            slugs: bulk.slugs,
            hidden: !bulk.hidden,
          };
          view.update({ heldPlacements: new Map(), sections: { ...view.state.sections, bulkUndo: undo } });
          setModelsHidden(bulk.slugs, bulk.hidden);
        },
      }),
    );
  }
  const undo = view.state.sections.bulkUndo as BulkUndo | null | undefined;
  if (undo && undo.instanceId === instanceId && canWritePreferences) {
    rows.push(
      row({
        id: `providers:models-bulk-undo:${instanceId}`,
        label: undo.message,
        valueText: "Undo",
        run: () => {
          view.update({ sections: { ...view.state.sections, bulkUndo: null } });
          setModelsHidden(undo.slugs, undo.hidden);
        },
      }),
    );
  }
  if (filtering && shown.length === 0) {
    rows.push(
      row({
        id: `providers:models-empty:${instanceId}`,
        label: "No models match.",
        valueText: "Clear filter",
        run: () => view.update({ modelFilter: "" }),
      }),
    );
  }

  const hidden = new Set(lists.hiddenModels);
  const setHidden = (slug: string, next: boolean) => {
    if (!canWritePreferences || next === hidden.has(slug)) return;
    if (!view.state.heldPlacements.has(slug)) {
      view.update({ heldPlacements: new Map(view.state.heldPlacements).set(slug, hidden.has(slug)) });
    }
    setModelsHidden([slug], next);
  };
  const move = (slug: string, direction: "up" | "down") => {
    if (!canWritePreferences) return;
    const order = ProviderModels.moveProviderModel(all, slug, direction);
    if (order === null) return;
    keep(slug);
    setProviderModelOrder(order);
  };
  // A row that was just moved or starred stays on screen even if it lands below the fold.
  const showAll = view.state.sections.showAllModels === instanceId;
  const kept = view.state.sections.keptModels as { readonly instanceId: string; readonly slugs: readonly string[] } | undefined;
  const keptSlugs = new Set(kept?.instanceId === instanceId ? kept.slugs : []);
  const keep = (slug: string) => {
    if (keptSlugs.has(slug)) return;
    view.update({ sections: { ...view.state.sections, keptModels: { instanceId, slugs: [...keptSlugs, slug] } } });
  };
  const folded = ProviderModels.foldProviderModels(shown, keptSlugs);
  const visible = showAll ? shown : folded;

  const removeCustom = (slug: string) => {
    if (!canManageCustomModels) return;
    view.update({ confirm: { kind: "remove-model", instanceId, slug } });
    view.focusRow(`providers:model-confirm:${instanceId}`);
  };
  const forget = async (slug: string) => {
    const saved = await actions.providerInstances?.saveCustomModels(
      environmentId,
      instanceId,
      instance,
      customModels.filter((entry) => entry.slug !== slug),
    );
    if (saved !== true) return;
    if (!canWritePreferences) return;
    const patch = ProviderModels.forgetModelPatch(
      context.settings,
      context.providers,
      instanceId,
      lists,
      { lists: null, favorites: null },
      slug,
    );
    if (patch !== null) updatePreferences(patch);
  };
  const confirmSlug =
    view.state.confirm?.kind === "remove-model" && view.state.confirm.instanceId === instanceId ? view.state.confirm.slug : undefined;
  if (confirmSlug !== undefined) {
    const name = customModels.find((entry) => entry.slug === confirmSlug)?.name ?? confirmSlug;
    rows.push(
      info(`model-confirm-question:${instanceId}`, `Remove ${name}?`, {
        description: "This also removes its options, favorite and place in the list.",
      }),
      row({
        id: `providers:model-confirm:${instanceId}`,
        label: "Yes, remove it",
        valueText: "Remove",
        run: () => {
          view.update({ confirm: null });
          void forget(confirmSlug);
        },
      }),
      row({
        id: `providers:model-confirm-cancel:${instanceId}`,
        label: "No, keep it",
        valueText: "Cancel",
        run: () => view.update({ confirm: null }),
      }),
    );
  }

  const groupLabel = { favorite: "Favorites", visible: "All", hidden: "Hidden from picker" } as const;
  visible.forEach((listed, index) => {
    const { model, group } = listed;
    if (visible[index - 1]?.group !== group && (group === "hidden" || favoriteCount > 0)) {
      rows.push(info(`group-${group}:${instanceId}`, groupLabel[group]));
    }
    const at = all.indexOf(listed);
    const movable = !filtering && canWritePreferences && !listed.hidden;
    const capabilities = ProviderModels.describeModelCapabilities(model, flagMissingReasoning, mSource);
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
          hidden: listed.hidden,
          capabilities,
          ...(canWritePreferences
            ? {
                toggleFavorite: () => {
                  keep(model.slug);
                  void actions.toggleModelFavorite?.(instanceId, model.slug, environmentId);
                },
              }
            : {}),
          ...(canWritePreferences && !model.isCustom ? { toggleHidden: () => setHidden(model.slug, !listed.hidden) } : {}),
          ...(movable && all[at - 1]?.group === group ? { moveUp: () => move(model.slug, "up") } : {}),
          ...(movable && all[at + 1]?.group === group ? { moveDown: () => move(model.slug, "down") } : {}),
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
  if (folded.length < shown.length) {
    rows.push(
      row({
        id: `providers:models-show-all:${instanceId}`,
        label: showAll ? "Show less" : filtering ? `Show all ${shown.length} matches` : `Show all ${shown.length} models`,
        valueText: showAll ? "Less" : "More",
        run: () => view.update({ sections: { ...view.state.sections, showAllModels: showAll ? null : instanceId } }),
      }),
    );
  }
  return rows;
}
