/**
 * The editor's Setup section (web ProviderSetupSection.tsx, CodexSetupSection.tsx and
 * ProviderAuthenticationSection.tsx, as ProviderInstanceCard.tsx picks one) and the URL-auth request
 * an agent raises.
 */
import {
  resolveProviderInstanceEnabled,
  T3Shared,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
} from "../../t3-bridge/index.ts";
import type { ProviderAuthAutoStart } from "../../state/providerAuth.ts";
import { managedCodexStatus, readCodexSetupMode } from "../../state/providerAuthFlow.ts";
import {
  authIsActive,
  downloadProgress,
  installActionLabel,
  installationStatusMessage,
  installIsActive,
  providerSetupKey,
} from "../../state/providerRuntimeInstall.ts";
import type { ProviderInstanceListRow } from "../../state/providerSettings.ts";
import { managedInstanceLocks } from "../../state/providerSettingsFields.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";
import {
  info,
  nextEnvironmentWithFieldValue,
  row,
  section,
  updateEnvironment,
  type InstancePresentation,
  type PageContext,
} from "./providerPage.ts";

interface SetupSectionState {
  /** The instance whose "Remove downloaded runtime" waits for its confirmation. */
  readonly confirmRemove: string | null;
}

/** What the Setup section reads of its host: the Providers page, or the Add provider wizard's sign-in step. */
export interface SetupSectionContext {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly view: {
    readonly state: { readonly sections: Readonly<Record<string, unknown>> };
    update(patch: { readonly sections: Readonly<Record<string, unknown>> }): void;
    focusRow(rowId: string): void;
  };
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
}

const sectionState = (context: SetupSectionContext): SetupSectionState =>
  (context.view.state.sections.setup as SetupSectionState | undefined) ?? { confirmRemove: null };

const updateSection = (context: SetupSectionContext, next: SetupSectionState) =>
  context.view.update({ sections: { ...context.view.state.sections, setup: next } });

const configuredBinaryPath = (config: unknown): string =>
  config !== null && typeof config === "object" && typeof (config as { binaryPath?: unknown }).binaryPath === "string"
    ? (config as { binaryPath: string }).binaryPath.trim()
    : "";

/**
 * Opens the sign-in dialog over the page, where ProviderAuthenticationSection / CodexSetupSection's flows
 * run: as it opens, `autoStart` runs managed Codex's setup and `accountPicker` shows its account picker.
 */
function openSignIn(
  context: PageContext,
  instanceId: ProviderInstanceId,
  options: { readonly autoStart?: ProviderAuthAutoStart; readonly accountPicker?: boolean } = {},
): void {
  context.actions.openProviderAuth?.(instanceId, context.environmentId, { returnTo: "settings", ...options });
}

/** A press that does nothing while web's button is disabled. */
type RowAction = { readonly run: () => void } | { readonly readOnly: true };

function rowAction(enabled: boolean, run: () => void): RowAction {
  return enabled ? { run } : { readOnly: true };
}

/** The Account row: the section's first control, with the account's state as its description. */
function accountRow(instanceId: ProviderInstanceId, label: string, valueText: string, description: string, action: RowAction): SettingRow {
  return row({
    id: `providers:account:${instanceId}`,
    label,
    valueText,
    description,
    searchTerms: ["account sign in login authenticate chatgpt"],
    ...action,
  });
}

/** The generic Account row of ProviderAuthenticationSection: the dialog holds its method select and sign-in. */
function genericAccountRow(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow {
  const signedIn = presentation.live?.auth.status === "authenticated";
  return accountRow(
    listRow.instanceId,
    "Account",
    signedIn ? "Manage" : "Sign in",
    signedIn ? `${presentation.displayName} is signed in.` : `Sign in to use ${presentation.displayName}.`,
    { run: () => openSignIn(context, listRow.instanceId) },
  );
}

/**
 * ProviderSetupSection: the environment and Enable, then the managed runtime's install, update, cancel
 * and remove with its progress; `rows` stops where the account goes and `tail` is what follows it (the
 * setup error and Retry setup status), null when the section stops before the account (read-only, or the
 * environment predates setup). `managedRuntime` is Antigravity's: it can download a runtime next to a CLI
 * on PATH. `name` is what web's section shows for the provider.
 */
export function providerSetupSection(
  context: SetupSectionContext,
  input: {
    readonly instanceId: ProviderInstanceId;
    readonly live: ServerProvider | undefined;
    readonly name: string;
    readonly managedRuntime: boolean;
    /** Web's `binaryPath` prop: the configured binary of a managed-runtime provider (Antigravity); unset elsewhere. */
    readonly binaryPath?: string;
    /** Web's `enabled` / `onEnable` props: the page reads the instance and enables it; the wizard reads the live provider and does nothing. */
    readonly enabled: boolean;
    readonly onEnable: () => void;
  },
): { readonly rows: SettingRow[]; readonly tail: SettingRow[] | null } {
  const { actions, environmentId, environmentLabel, readOnly } = context;
  const { live, instanceId, name, managedRuntime, binaryPath, enabled, onEnable } = input;
  const rows: SettingRow[] = [info(`setup-environment:${instanceId}`, "Environment", { valueText: environmentLabel, description: "Device that runs this provider." })];
  if (!enabled && !readOnly) {
    rows.push(
      row({
        id: `providers:setup-enable:${instanceId}`,
        label: `Enable ${name}`,
        valueText: "Enable",
        searchTerms: ["enable provider turn on"],
        run: onEnable,
      }),
    );
  }
  if (readOnly) return { rows: [...rows, info(`setup-unavailable:${instanceId}`, "Setup unavailable", { description: "Provider setup is read-only." })], tail: null };
  if (live === undefined || live.setup === undefined) {
    return { rows: [...rows, info(`setup-update-required:${instanceId}`, "Update required", { description: `Update this environment to manage ${name}.` })], tail: null };
  }
  const entry = context.state.providerSetup?.[providerSetupKey(environmentId, instanceId)];
  const installation = entry?.install ?? null;
  const authActive = authIsActive(entry?.auth);
  const installActive = installIsActive(installation);
  const usesCustomBinary = Boolean(binaryPath?.trim());
  const installed = live.installed || (!usesCustomBinary && installation?.installedVersion != null);
  const queryError = entry?.authError ?? entry?.installError ?? null;
  const actionsDisabled = entry?.pending != null || queryError !== null;
  const statusMessage = installationStatusMessage({ name, installation, installed, usesCustomBinary, enabled });

  const notes = [`Install and manage ${name}.`];
  if (usesCustomBinary) notes.push("Uses the custom binary path below. Installation keeps that path.");
  if (!installed && live.setup.canInstall !== true && !usesCustomBinary) {
    notes.push("Automatic installation unavailable. Set a binary path or use another environment.");
  }
  rows.push(info(`setup-runtime:${instanceId}`, "Runtime", { valueText: statusMessage, description: notes.join(" · ") }));
  const progress = downloadProgress(installation);
  if (progress !== null) rows.push(info(`setup-progress:${instanceId}`, `${name} download`, { valueText: progress }));
  if (!installActive && installation?.message && installation.message !== statusMessage) {
    rows.push(info(`setup-install-message:${instanceId}`, "Installation", { description: installation.message }));
  }

  const operationId = installation?.operationId;
  if (installActive && operationId) {
    rows.push(
      row({
        id: `providers:setup-cancel-install:${instanceId}`,
        label: "Cancel installation",
        valueText: "Cancel",
        searchTerms: ["cancel installation stop download"],
        ...(actionsDisabled ? { readOnly: true } : { run: () => void actions.providerSetup?.cancelInstall(environmentId, instanceId, operationId) }),
      }),
    );
  } else {
    const label = installActionLabel({ name, provider: live, installation, installed, usesCustomBinary, managedRuntime });
    if (label !== null) {
      rows.push(
        row({
          id: `providers:setup-install:${instanceId}`,
          label,
          valueText: "Run",
          searchTerms: ["install update reinstall retry runtime download"],
          ...(actionsDisabled || authActive
            ? { readOnly: true }
            : { run: () => void actions.providerSetup?.startInstall(environmentId, instanceId) }),
        }),
      );
    }
  }
  if (installation?.canRemove === true && !installActive) {
    const blocked = actionsDisabled || authActive;
    if (sectionState(context).confirmRemove !== instanceId) {
      rows.push(
        row({
          id: `providers:setup-remove:${instanceId}`,
          label: "Remove downloaded runtime",
          valueText: "Remove",
          searchTerms: ["remove delete uninstall downloaded runtime"],
          ...(blocked
            ? { readOnly: true }
            : {
                run: () => {
                  updateSection(context, { confirmRemove: instanceId });
                  context.view.focusRow(`providers:setup-remove-confirm:${instanceId}`);
                },
              }),
        }),
      );
    } else {
      rows.push(
        info(
          `setup-remove-question:${instanceId}`,
          `Remove the downloaded Antigravity runtime from ${environmentLabel}? Google sign-in and thread history are kept.`,
        ),
        row({
          id: `providers:setup-remove-confirm:${instanceId}`,
          label: "Yes, remove it",
          valueText: "Remove",
          description: "Confirm",
          run: () => {
            updateSection(context, { confirmRemove: null });
            void actions.providerSetup?.removeRuntime(environmentId, instanceId);
          },
        }),
        row({
          id: `providers:setup-remove-cancel:${instanceId}`,
          label: "No, keep it",
          valueText: "Cancel",
          description: "Keep the downloaded runtime.",
          run: () => {
            updateSection(context, { confirmRemove: null });
            context.view.focusRow(`providers:setup-remove:${instanceId}`);
          },
        }),
      );
    }
  }
  const tail: SettingRow[] = [];
  const error = entry?.error ?? queryError;
  if (error !== null && error !== undefined) {
    tail.push(info(`setup-error:${instanceId}`, "Setup error", { description: error }));
    if (queryError !== null) {
      tail.push(
        row({
          id: `providers:setup-retry-status:${instanceId}`,
          label: "Retry setup status",
          valueText: "Retry",
          run: () => actions.providerSetup?.retryStatus(environmentId, instanceId),
        }),
      );
    }
  }
  return { rows, tail };
}

/** The Providers page's Setup section: the account row sits where web's ProviderAuthenticationSection does. */
function pageSetupSection(
  context: PageContext,
  listRow: ProviderInstanceListRow,
  presentation: InstancePresentation,
  managedRuntime: boolean,
): SettingRow[] {
  const { live } = presentation;
  // The name web's section uses: the driver's label, not the instance's display name.
  const name = presentation.driverOption?.label ?? live?.displayName ?? String(listRow.driver);
  const { instance } = presentation;
  const { rows, tail } = providerSetupSection(context, {
    instanceId: listRow.instanceId,
    live,
    name,
    managedRuntime,
    ...(managedRuntime ? { binaryPath: configuredBinaryPath(instance.config) } : {}),
    enabled: resolveProviderInstanceEnabled(instance),
    onEnable: () => void context.actions.providerInstances?.enable(context.environmentId, listRow.instanceId, { ...instance, enabled: true }),
  });
  return tail === null ? rows : [...rows, genericAccountRow(context, listRow, presentation), ...tail];
}

/** CodexSetupSection for managed Codex: the ChatGPT account, the runtime's update and cancel, and Use existing CLI. */
function codexSetupSection(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { actions, environmentId, readOnly } = context;
  const { instance, live } = presentation;
  const instanceId = listRow.instanceId;
  if (live?.setup?.canAuthenticate !== true) {
    return [info(`codex-account:${instanceId}`, "ChatGPT account", { description: "Preparing sign-in." })];
  }
  const entry = context.state.providerSetup?.[providerSetupKey(environmentId, instanceId)];
  const status = managedCodexStatus({
    environmentId,
    instanceId,
    provider: live,
    managedCodex: true,
    readOnly,
    callbackMode: "server",
    auth: entry?.auth ?? null,
    authError: entry?.authError ?? null,
    install: entry?.install ?? null,
    installError: entry?.installError ?? null,
    pending: entry?.pending != null,
    error: entry?.error ?? null,
    awaitingSignIn: false,
    requestedMethodId: "chatgpt",
    startingAutomatically: false,
  });
  const installation = entry?.install ?? null;
  const pending = entry?.pending != null;
  const idle = !status.unavailable && !status.busy;
  const rows: SettingRow[] = [];
  // web's card buttons, one row each; the dialog is the card, where a started setup shows its progress.
  const account = (valueText: string, action: RowAction) =>
    rows.push(accountRow(instanceId, "ChatGPT account", valueText, status.description, action));
  const operationId = installation?.operationId;
  if (status.authActive) {
    // The card holds the sign-in in progress: its page, Cancel, and the pasted final URL. As in web, a command
    // the card runs counts as signing in (`pending && !installActive`).
    const progress = status.finishingSignIn
      ? "Finishing sign-in..."
      : entry?.auth?.phase === "waiting"
        ? "Finish sign-in"
        : "Signing in...";
    account(progress, { run: () => openSignIn(context, instanceId) });
  } else if (status.installActive) {
    account("Installing", { run: () => openSignIn(context, instanceId) });
    rows.push(
      row({
        id: `providers:codex-cancel-install:${instanceId}`,
        label: "Cancel installation",
        valueText: "Cancel",
        ...rowAction(!pending && !readOnly && Boolean(operationId), () =>
          void actions.providerSetup?.cancelInstall(environmentId, instanceId, operationId!),
        ),
      }),
    );
  } else if (status.authenticated) {
    account("Change account", rowAction(idle, () => openSignIn(context, instanceId, { accountPicker: true })));
    if (status.updateAvailable) {
      rows.push(
        row({
          id: `providers:codex-update:${instanceId}`,
          label: "Update Codex",
          valueText: "Update",
          ...rowAction(idle, () => void actions.providerSetup?.startInstall(environmentId, instanceId)),
        }),
      );
    }
    rows.push(
      row({
        id: `providers:codex-disconnect:${instanceId}`,
        label: "Disconnect",
        valueText: "Sign out",
        searchTerms: ["disconnect sign out logout chatgpt account"],
        ...rowAction(idle, () => void actions.providerSetup?.logout(environmentId, instanceId)),
      }),
    );
  } else {
    // ChatGptConnectionButton: a saved account reconnects through the picker; otherwise `setup()` runs at once.
    account(
      pending ? "Setting up..." : status.hasSavedAccount ? "Reconnect account" : "Continue with ChatGPT",
      rowAction(idle && (status.installed ? live.setup.canAuthenticate : live.setup.canInstall === true), () =>
        openSignIn(context, instanceId, status.hasSavedAccount ? { accountPicker: true } : { autoStart: {} }),
      ),
    );
    if (status.hasSavedAccount) {
      rows.push(
        row({
          id: `providers:codex-different-account:${instanceId}`,
          label: "Use a different account",
          valueText: "Sign in",
          searchTerms: ["use a different chatgpt account sign in"],
          ...rowAction(idle, () => openSignIn(context, instanceId, { autoStart: { methodId: "chatgpt-change-account" } })),
        }),
      );
    }
    rows.push(
      row({
        id: `providers:codex-use-existing-cli:${instanceId}`,
        label: "Use existing CLI",
        valueText: "Switch",
        description: "Run the Codex CLI already installed on this device instead of the one T3 Code manages.",
        searchTerms: ["use existing cli codex managed setup mode"],
        ...rowAction(!readOnly && !status.busy, () =>
          void actions.providerInstances?.enable(environmentId, instanceId, {
            ...instance,
            enabled: true,
            config: {
              ...(instance.config !== null && typeof instance.config === "object" ? instance.config : {}),
              enabled: true,
              setupMode: "existing",
            },
          } as ProviderInstanceConfig),
        ),
      }),
    );
  }
  if (status.authenticated) {
    rows.push(
      row({
        id: `providers:chatgpt-manage-usage:${instanceId}`,
        label: "Manage usage",
        valueText: "Open",
        description: T3Shared.UsageLimits.CHATGPT_USAGE_URL,
        searchTerms: ["manage usage chatgpt plan limits"],
        run: () => actions.providerSetup?.openUrl(T3Shared.UsageLimits.CHATGPT_USAGE_URL),
      }),
    );
  }
  const auth = entry?.auth;
  if (auth?.phase === "idle" && auth.message?.startsWith("Signed out locally.")) {
    rows.push(info(`codex-logout-warning:${instanceId}`, "Signed out", { description: auth.message }));
  }
  const error =
    entry?.error ??
    (entry?.installError != null || entry?.authError != null
      ? "Could not read Codex setup status. Reconnect and try again."
      : installation?.phase === "failed"
        ? installation.message
        : null);
  if (error) rows.push(info(`codex-error:${instanceId}`, "Codex setup", { description: error }));
  return rows;
}

/** Setup: the section the instance gets (as ProviderSettingsPanel.tsx picks it) and the driver's environment fields. */
export function setupRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { actions, environmentId } = context;
  const { instance, live } = presentation;
  const instanceId = listRow.instanceId;
  const driver = String(listRow.driver);
  const rows: SettingRow[] = [];
  const managedCodex = driver === "codex" && readCodexSetupMode(instance.config) === "managed";
  if (driver === "antigravity") rows.push(...pageSetupSection(context, listRow, presentation, true));
  else if (managedCodex) rows.push(...codexSetupSection(context, listRow, presentation));
  else if (!context.readOnly && live?.setup?.canInstall === true) rows.push(...pageSetupSection(context, listRow, presentation, false));
  else if (!context.readOnly && live !== undefined && (live.setup?.canAuthenticate === true || (String(live.driver) === "acpRegistry" && live.installed))) {
    rows.push(genericAccountRow(context, listRow, presentation));
  } else if (!context.readOnly && driver === "cursor" && live?.setup?.canAuthenticate === false) {
    rows.push(
      info(`grok-build-account:${instanceId}`, "Grok Build account", {
        description: "Using CURSOR_API_KEY. Remove it from this provider's environment to use browser sign-in.",
      }),
    );
  }
  const fields = presentation.driverOption?.environmentFields ?? [];
  const locks = managedInstanceLocks(context.managedPolicy, instance.driver);
  for (const field of fields) {
    const variable = instance.environment?.find((candidate) => candidate.name === field.name);
    const managedReason =
      locks?.wholeEnvironment === true || locks?.environmentNames.has(field.name) === true ? locks.reason : undefined;
    const sensitive = field.sensitive !== false;
    // A saved secret comes back redacted: it shows as configured and an empty commit keeps it.
    const configured = variable?.valueRedacted === true;
    const reference = typeof variable?.value === "object" ? variable.value : undefined;
    const value = configured || typeof variable?.value !== "string" ? "" : variable.value;
    rows.push(
      row({
        id: `providers:env-field:${instanceId}:${field.name}`,
        kind: "text",
        label: field.label,
        valueText:
          reference !== undefined
            ? `${reference.provider} · ${reference.reference}`
            : configured
              ? "Configured"
              : sensitive && value.length > 0
                ? "••••••"
                : value,
        textValue: sensitive ? "" : value,
        description: [field.description, managedReason].filter(Boolean).join(" · ") || field.name,
        searchTerms: ["environment variable api key", field.name, field.label],
        ...(sensitive ? { secretInput: true } : {}),
        ...(context.readOnly || managedReason !== undefined
          ? { readOnly: true }
          : {
              saveText: (next: string) => {
                if (sensitive && configured && next === "") return;
                void updateEnvironment(context, listRow, instance, nextEnvironmentWithFieldValue(instance.environment, field, next));
              },
              ...(variable === undefined
                ? {}
                : {
                    reset: () =>
                      void updateEnvironment(
                        context,
                        listRow,
                        instance,
                        (instance.environment ?? []).filter((candidate) => candidate.name !== field.name),
                      ),
                  }),
            }),
      }),
    );
  }
  return rows.length === 0 ? [] : [section(`setup:${instanceId}`, "Setup"), ...rows];
}

/** An agent's URL-auth request (the live snapshot's `auth.action`): what it asks for, and Continue authentication. */
export function urlAuthRows(context: PageContext, listRow: ProviderInstanceListRow, presentation: InstancePresentation): SettingRow[] {
  const { live } = presentation;
  const instanceId = listRow.instanceId;
  const rows: SettingRow[] = [];
  const urlAuth = live?.auth.action;
  if (urlAuth !== undefined && !context.readOnly) {
    rows.push(
      info(`url-auth:${instanceId}`, "Authentication requested", { description: `${urlAuth.message} · ${urlAuth.url}` }),
      row({
        id: `providers:url-auth-continue:${instanceId}`,
        label: "Continue authentication",
        valueText: "Open",
        description: "Opens the link in your browser and tells the agent you are continuing.",
        searchTerms: ["continue authentication url auth agent login"],
        run: () => void context.actions.providerSetup?.continueUrlAuth(context.environmentId, instanceId, urlAuth),
      }),
    );
  }
  return rows;
}

/** Managed Codex's Runtime section (web CodexManagedRuntimeFields): its runtime's paths, read-only. */
export function codexManagedRuntimeRows(
  context: PageContext,
  listRow: ProviderInstanceListRow,
  presentation: InstancePresentation,
): SettingRow[] {
  const instanceId = listRow.instanceId;
  const entry = context.state.providerSetup?.[providerSetupKey(context.environmentId, instanceId)];
  const paths = presentation.live?.runtimePaths;
  const executablePath = entry?.install?.executablePath ?? "";
  const pathRow = (id: string, label: string, description: string, value: string, placeholder: string) =>
    row({
      id: `providers:${id}:${instanceId}`,
      kind: "text",
      label,
      valueText: value.length > 0 ? value : placeholder,
      textValue: value,
      description,
      readOnly: true,
    });
  return [
    section(`runtime:${instanceId}`, "Runtime"),
    pathRow(
      "codex-binary-path",
      "Binary path",
      "Selected by T3 Code.",
      executablePath,
      entry?.installError != null ? "Could not read runtime path" : "Not installed",
    ),
    pathRow(
      "codex-home-path",
      "CODEX_HOME path",
      "Shared Codex config, sessions, and state.",
      paths?.homePath ?? "",
      "Unavailable",
    ),
    pathRow(
      "codex-shadow-home-path",
      "Shadow home path",
      paths?.shadowHomePath
        ? "Account-specific home sharing the Codex state above."
        : "This instance uses the shared Codex home directly.",
      paths?.shadowHomePath ?? "",
      paths === undefined ? "Unavailable" : "Not used",
    ),
  ];
}
