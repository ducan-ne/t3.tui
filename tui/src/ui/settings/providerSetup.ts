/**
 * The Account section's install and sign-in rows (web ProviderSetupSection.tsx, CodexSetupSection.tsx,
 * ProviderAuthenticationSection.tsx and the sign-in key row, as ProviderSettingsPanel.tsx picks them), a
 * managed Codex's launch paths, and the URL-auth request an agent raises.
 */
import { mSource } from "gt-i18n";

import {
  resolveProviderInstanceEnabled,
  T3Providers,
  T3Shared,
  T3State,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
} from "../../t3-bridge/index.ts";
import type { ProviderAuthAutoStart } from "../../state/providerAuth.ts";
import { managedCodexStatus, readCodexSetupMode, signInPlace } from "../../state/providerAuthFlow.ts";
import { providerSetupKey } from "../../state/providerRuntimeInstall.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";
import { info, row, updateInstance, type OpenProvider, type PageContext } from "./providerPage.ts";

const {
  ProviderInstanceSettings: Instances,
  ProviderInstall,
  ProviderSignIn,
  ProviderUpdate,
  ProviderEnvironmentVariables: Variables,
  CodexCliSwitch,
} = T3Providers;
const { ProviderInstanceDisplayState } = T3State;

const MEGABYTES = new Intl.NumberFormat("en", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A text progress bar for a download of known size. */
function progressBar(percent: number, width = 20): string {
  const filled = Math.round((percent / 100) * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)} ${percent}%`;
}

interface SetupSectionState {
  /** The instance whose "Remove downloaded runtime" waits for its confirmation. */
  readonly confirmRemove: string | null;
  /** The managed Codex whose Sign out waits for its confirmation. */
  readonly confirmSignOut?: string | null;
}

const sectionState = (context: PageContext): SetupSectionState =>
  (context.view.state.sections.setup as SetupSectionState | undefined) ?? { confirmRemove: null };

const updateSection = (context: PageContext, next: SetupSectionState) =>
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

/** ProviderAuthenticationSection's Account row: the dialog holds its method select, sign-in and sign-out. */
function authenticationRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { live } = open;
  if (live === undefined) return [];
  const instanceId = open.row.instanceId;
  const signedIn = ProviderSignIn.isProviderSignedIn(live, null);
  const methods = context.state.providerSetup?.[providerSetupKey(context.environmentId, instanceId)]?.auth ?? null;
  const environment = signInPlace(context.state.environments, context.environmentId);
  const canStart = live.enabled && live.installed;
  const description =
    canStart && open.signInKey !== undefined && live.auth.status === "unauthenticated" && (environment === null || ProviderSignIn.signsInOutsideApp(live, methods))
      ? open.signInKey.choice
      : ProviderSignIn.providerAccountStatus(live, methods, { discovering: false, environment }, mSource);
  return [
    accountRow(instanceId, "Account", signedIn ? "Manage" : "Sign in", description, {
      run: () => openSignIn(context, instanceId),
    }),
    ...(open.signInKey === undefined ? [] : [useSignInKeyRow(context, open)]),
  ];
}

/** "Use API key" and the like: swaps the account for the key's field. */
function useSignInKeyRow(context: PageContext, open: OpenProvider): SettingRow {
  const key = open.signInKey!;
  const instanceId = open.row.instanceId;
  return row({
    id: `providers:use-sign-in-key:${instanceId}`,
    label: key.action,
    valueText: "Use",
    searchTerms: ["api key token sign in", key.label],
    ...rowAction(!context.readOnly, () => {
      context.view.update({ sections: { ...context.view.state.sections, signInKey: instanceId } });
      context.view.focusRow(`providers:sign-in-key:${instanceId}`);
    }),
  });
}

/** ProviderSignInKeyRow: the key used instead of a sign-in, shown while one is set or being entered. */
function signInKeyRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const key = open.signInKey;
  if (key === undefined) return [];
  const { instance, locks } = open;
  const instanceId = open.row.instanceId;
  const variable = instance.environment?.find((candidate) => candidate.name === key.name);
  const entering = context.view.state.sections.signInKey === instanceId;
  if (variable === undefined && !entering) return [];
  const managedReason = locks?.wholeEnvironment === true || locks?.environmentNames.has(key.name) === true ? locks.reason : undefined;
  // A saved secret comes back redacted: it shows as configured and an empty commit keeps it.
  const configured = variable?.valueRedacted === true;
  const reference = typeof variable?.value === "object" ? variable.value : undefined;
  const value = configured || typeof variable?.value !== "string" ? "" : variable.value;
  const stopEntering = () => context.view.update({ sections: { ...context.view.state.sections, signInKey: null } });
  const write = (next: string) =>
    void updateInstance(
      context,
      open,
      Instances.withProviderEnvironment(instance, Variables.nextProviderEnvironmentWithFieldValue(instance.environment, key, next)),
    );
  return [
    row({
      id: `providers:sign-in-key:${instanceId}`,
      kind: "text",
      label: key.label,
      valueText:
        reference !== undefined
          ? `${reference.provider} · ${reference.reference}`
          : configured
            ? "Configured"
            : value.length > 0
              ? "••••••"
              : "",
      textValue: "",
      ...(key.placeholder ? { placeholder: key.placeholder } : {}),
      description: [key.description, managedReason].filter(Boolean).join(" · ") || key.name,
      searchTerms: ["environment variable api key", key.name, key.label],
      secretInput: true,
      ...(context.readOnly || managedReason !== undefined
        ? { readOnly: true }
        : {
            saveText: (next: string) => {
              if (next !== "") write(next);
            },
            // Goes back to signing in, removing the key if one is set.
            reset: () => {
              stopEntering();
              if (variable !== undefined) write("");
            },
          }),
    }),
    ...(variable === undefined
      ? [row({ id: `providers:sign-in-key-cancel:${instanceId}`, label: "Sign in instead", valueText: "Cancel", run: stopEntering })]
      : []),
  ];
}

/**
 * ProviderSetupSection's installation rows: what the program is doing, with Install, Update or Cancel, and
 * the downloaded runtime's removal. `tail` is what follows the account, null when the section stops before it
 * (read-only, or the environment predates setup). `managedRuntime` is Antigravity's: it can download a runtime
 * next to a CLI on PATH. `name` is what web's section shows for the provider.
 */
function providerSetupSection(
  context: PageContext,
  input: {
    readonly instanceId: ProviderInstanceId;
    readonly live: ServerProvider | undefined;
    readonly name: string;
    readonly managedRuntime: boolean;
    /** Web's `binaryPath` prop: the configured binary of a managed-runtime provider (Antigravity); unset elsewhere. */
    readonly binaryPath?: string;
    /** Whether the instance is on. */
    readonly enabled: boolean;
  },
): { readonly rows: SettingRow[]; readonly tail: SettingRow[] | null } {
  const { actions, environmentId, environmentLabel, readOnly } = context;
  const { live, instanceId, name, managedRuntime, binaryPath, enabled } = input;
  if (readOnly) {
    return { rows: [info(`setup-unavailable:${instanceId}`, "Setup unavailable", { description: "Provider setup is read-only." })], tail: null };
  }
  if (live === undefined || live.setup === undefined) {
    return { rows: [info(`setup-update-required:${instanceId}`, "Update required", { description: `Update this environment to manage ${name}.` })], tail: null };
  }
  const entry = context.state.providerSetup?.[providerSetupKey(environmentId, instanceId)];
  const installation = entry?.install ?? null;
  const customBinary = Boolean(binaryPath?.trim());
  const runtime = ProviderInstall.providerRuntimeState(live, installation, { name, enabled, customBinary, managedRuntime }, MEGABYTES);
  // The page's header offers version updates.
  const offer =
    runtime.install !== null &&
    installation !== null &&
    (enabled || runtime.installed) &&
    !(runtime.install.isUpdate && ProviderUpdate.providerVersionState(live, { enabled, dispatching: false }).run !== null)
      ? runtime.install
      : null;
  const locked = entry?.pending != null || (entry?.installError ?? entry?.authError ?? null) !== null;
  const signingIn = ProviderSignIn.isProviderSignInActive(entry?.auth ?? null);
  const queryError = entry?.authError ?? entry?.installError ?? null;
  const problem = entry?.error ?? queryError ?? (runtime.failed ? runtime.message : null);
  const rows: SettingRow[] = [];
  // The account row says when a check is still running.
  const quiet =
    (runtime.installed || !enabled || ProviderInstanceDisplayState.isProviderCheckPending(live)) &&
    runtime.running === null &&
    offer === null &&
    problem === null;
  if (!quiet) {
    const installerNote = offer === null ? null : ProviderInstall.vendorInstallerNote(live, installation);
    const note =
      runtime.running !== null || !enabled || runtime.installed
        ? null
        : customBinary
          ? "Check the command below."
          : live.setup.canInstall !== true
            ? "T3 Code can't install it here. Install it yourself or set its command below."
            : installerNote === null
              ? null
              : typeof installerNote === "string"
                ? installerNote
                : mSource(installerNote);
    const message = !runtime.failed && runtime.message !== runtime.status && runtime.message !== note ? runtime.message : null;
    const details = [note, message].filter(Boolean).join(" · ");
    rows.push(info(`setup-runtime:${instanceId}`, "Installation", { valueText: runtime.status, ...(details === "" ? {} : { description: details }) }));
    const percent = runtime.running?.percent;
    if (percent != null) rows.push(info(`setup-progress:${instanceId}`, `${name} download`, { valueText: progressBar(percent) }));
    if (problem !== null) rows.push(info(`setup-error:${instanceId}`, "Setup error", { description: problem }));
  }
  const operationId = runtime.running?.operationId;
  if (queryError !== null) {
    rows.push(
      row({
        id: `providers:setup-retry-status:${instanceId}`,
        label: "Retry setup status",
        valueText: "Retry",
        run: () => actions.providerSetup?.retryStatus(environmentId, instanceId),
      }),
    );
  } else if (operationId) {
    rows.push(
      row({
        id: `providers:setup-cancel-install:${instanceId}`,
        label: "Cancel installation",
        valueText: "Cancel",
        searchTerms: ["cancel installation stop download"],
        ...rowAction(entry?.pending == null, () => void actions.providerSetup?.cancelInstall(environmentId, instanceId, operationId)),
      }),
    );
  } else if (offer !== null) {
    rows.push(
      row({
        id: `providers:setup-install:${instanceId}`,
        label: offer.label,
        valueText: "Run",
        searchTerms: ["install update reinstall retry runtime download"],
        ...rowAction(!locked && !signingIn, () => void actions.providerSetup?.startInstall(environmentId, instanceId)),
      }),
    );
  }
  if (runtime.canRemove) {
    const blocked = locked || signingIn;
    if (sectionState(context).confirmRemove !== instanceId) {
      rows.push(
        row({
          id: `providers:setup-remove:${instanceId}`,
          label: "Remove downloaded runtime",
          valueText: "Remove",
          searchTerms: ["remove delete uninstall downloaded runtime"],
          ...rowAction(!blocked, () => {
            updateSection(context, { confirmRemove: instanceId });
            context.view.focusRow(`providers:setup-remove-confirm:${instanceId}`);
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
  return { rows, tail: [] };
}

/** The page's ProviderSetupSection: the install rows, then the account, or the key used in its place. */
function pageSetupSection(context: PageContext, open: OpenProvider, managedRuntime: boolean): SettingRow[] {
  const { instance, live, definition } = open;
  const instanceId = open.row.instanceId;
  // The name web's section uses: the driver's label, not the instance's display name.
  const name = definition?.label ?? live?.displayName ?? String(open.row.driver);
  const { rows, tail } = providerSetupSection(context, {
    instanceId,
    live,
    name,
    managedRuntime,
    ...(managedRuntime ? { binaryPath: configuredBinaryPath(instance.config) } : {}),
    enabled: resolveProviderInstanceEnabled(instance),
  });
  if (tail === null) return rows;
  const keyRows = signInKeyRows(context, open);
  return [...rows, ...(keyRows.length > 0 ? keyRows : authenticationRows(context, open)), ...tail];
}

/** CodexSetupSection for managed Codex: the ChatGPT account, the runtime's update and cancel, and Use existing CLI. */
function codexSetupSection(context: PageContext, open: OpenProvider): SettingRow[] {
  const { actions, environmentId, readOnly } = context;
  const { instance, live } = open;
  const instanceId = open.row.instanceId;
  if (live?.setup?.canAuthenticate !== true) {
    return [info(`codex-account:${instanceId}`, "ChatGPT account", { description: "Preparing sign-in…" })];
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
  }, signInPlace(context.state.environments, environmentId));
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
    account("Switch account", rowAction(idle, () => openSignIn(context, instanceId, { accountPicker: true })));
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
    const name = live.displayName ?? "Codex";
    if (sectionState(context).confirmSignOut !== instanceId) {
      rows.push(
        row({
          id: `providers:codex-disconnect:${instanceId}`,
          label: "Sign out",
          valueText: "Sign out",
          searchTerms: ["disconnect sign out logout chatgpt account"],
          ...rowAction(!readOnly && !status.busy, () => {
            updateSection(context, { confirmRemove: null, confirmSignOut: instanceId });
            context.view.focusRow(`providers:codex-sign-out-confirm:${instanceId}`);
          }),
        }),
      );
    } else {
      rows.push(
        info(
          `codex-sign-out-question:${instanceId}`,
          `Sign out of ${name}? This stops running threads that share this sign-in. Thread history is kept.`,
        ),
        row({
          id: `providers:codex-sign-out-confirm:${instanceId}`,
          label: "Yes, sign out",
          valueText: "Sign out",
          run: () => {
            updateSection(context, { confirmRemove: null, confirmSignOut: null });
            void actions.providerSetup?.logout(environmentId, instanceId);
          },
        }),
        row({
          id: `providers:codex-sign-out-cancel:${instanceId}`,
          label: "No, stay signed in",
          valueText: "Cancel",
          run: () => updateSection(context, { confirmRemove: null, confirmSignOut: null }),
        }),
      );
    }
  } else {
    // ChatGptConnectionButton: a saved account reconnects through the picker; otherwise `setup()` runs at once.
    account(
      pending ? "Setting up..." : status.hasSavedAccount ? "Reconnect account" : "Continue with ChatGPT",
      rowAction(idle && (status.installed ? live.setup.canAuthenticate : live.setup.canInstall === true), () =>
        openSignIn(context, instanceId, status.hasSavedAccount ? { accountPicker: true } : { autoStart: {} }),
      ),
    );
  }
  if (status.authenticated) {
    rows.push(
      row({
        id: `providers:chatgpt-manage-usage:${instanceId}`,
        label: "ChatGPT usage",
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

/** The account rows the instance gets, as ProviderSettingsPanel.tsx picks them. */
export function accountRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { instance, live, signInKey } = open;
  const instanceId = open.row.instanceId;
  const driver = String(open.row.driver);
  if (driver === "antigravity") return pageSetupSection(context, open, true);
  if (driver === "codex" && readCodexSetupMode(instance.config) === "managed") return codexSetupSection(context, open);
  const keyRows = signInKeyRows(context, open);
  if (context.readOnly) return keyRows;
  if (live?.setup?.canInstall === true) return pageSetupSection(context, open, false);
  if (keyRows.length > 0) return keyRows;
  if (live !== undefined && Instances.canManageProviderAccount(live)) return authenticationRows(context, open);
  if (signInKey === undefined) return [];
  const description =
    driver === "cursor" && live?.setup?.canAuthenticate === false
      ? `Uses the CURSOR_API_KEY set on ${context.environmentLabel}.`
      : live !== undefined && !live.enabled
        ? ProviderSignIn.providerAccountStatus(live, null, { discovering: false }, mSource)
        : "";
  return [
    ...(description === "" ? [] : [info(`account-status:${instanceId}`, "Account", { description })]),
    useSignInKeyRow(context, open),
  ];
}

/** An agent's URL-auth request (the live snapshot's `auth.action`): what it asks for, and Continue authentication. */
export function urlAuthRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const { live } = open;
  const instanceId = open.row.instanceId;
  const rows: SettingRow[] = [];
  const urlAuth = live?.auth.action;
  if (urlAuth !== undefined && !context.readOnly) {
    rows.push(
      info(`url-auth:${instanceId}`, "Sign in to continue", { description: `${urlAuth.message} · ${urlAuth.url}` }),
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
export function codexManagedRuntimeRows(context: PageContext, open: OpenProvider): SettingRow[] {
  const instanceId = open.row.instanceId;
  const entry = context.state.providerSetup?.[providerSetupKey(context.environmentId, instanceId)];
  const paths = open.live?.runtimePaths;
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
    pathRow(
      "codex-binary-path",
      "Command",
      "The copy of Codex that T3 Code installed.",
      executablePath,
      entry?.installError != null ? "Could not read runtime path" : "Not installed",
    ),
    pathRow("codex-home-path", "Config folder", "Where Codex keeps its settings and sessions.", paths?.homePath ?? "", "Unavailable"),
    ...(paths?.shadowHomePath
      ? [
          pathRow(
            "codex-shadow-home-path",
            "Account folder",
            "Holds this account's sign-in. Everything else is shared with the config folder.",
            paths.shadowHomePath,
            "",
          ),
        ]
      : []),
  ];
}

/** Web's `useCodexCliSwitch`: a ChatGPT connection moves to the Codex CLI, and back, after a confirmation. */
export function codexCliSwitchRows(context: PageContext, open: OpenProvider, part: "notice" | "switchBack"): SettingRow[] {
  if (context.readOnly || String(open.row.driver) !== "codex") return [];
  const instanceId = open.row.instanceId;
  const input = { instanceId, instance: open.instance, provider: open.live, policy: context.managedPolicy };
  const offered = part === "notice" ? CodexCliSwitch.codexCliSwitch(input) : null;
  if (offered?.kind === "updateServer") {
    return [
      info(`codex-cli-update:${instanceId}`, "Switch to Codex CLI", {
        description: "Update T3 Code on this environment to switch to the Codex CLI.",
      }),
    ];
  }
  const next = part === "notice" ? (offered?.kind === "ready" ? offered.next : null) : CodexCliSwitch.chatGptSwitchBack(input);
  if (next === null) return [];
  const id = `providers:codex-${part === "notice" ? "use-existing-cli" : "switch-back"}:${instanceId}`;
  if (context.view.state.sections.codexCliSwitch !== id) {
    return [
      row({
        id,
        label: part === "notice" ? "Switch to Codex CLI" : "ChatGPT connection",
        valueText: part === "notice" ? "Switch" : "Switch back",
        description:
          part === "notice"
            ? "Switch in a few clicks, use your same account."
            : "Switch back if Codex CLI sign-in fails or uses the wrong account.",
        searchTerms: ["switch codex cli chatgpt connection existing"],
        run: () => {
          context.view.update({ sections: { ...context.view.state.sections, codexCliSwitch: id } });
          context.view.focusRow(`${id}:confirm`);
        },
      }),
    ];
  }
  const email = open.live?.auth.email?.trim();
  const threads = "Threads running now stop. Thread history is kept, and Codex continues each thread from a summary.";
  const account = email ? `may not be ${email} or may be an API key` : "may be a different account or an API key";
  const close = () => context.view.update({ sections: { ...context.view.state.sections, codexCliSwitch: null } });
  return [
    info(
      `codex-cli-question:${instanceId}`,
      part === "notice" ? `Switch ${open.name} to the CLI?` : `Switch ${open.name} back to the ChatGPT connection?`,
      {
        description:
          part === "notice"
            ? `${threads} Codex will use the Codex CLI sign-in on ${context.environmentLabel}, which ${account}. Check the account after switching and sign in if needed. You can switch back from this page.`
            : threads,
      },
    ),
    row({
      id: `${id}:confirm`,
      label: part === "notice" ? "Yes, switch" : "Yes, switch back",
      valueText: "Switch",
      run: () => {
        close();
        void updateInstance(context, open, next);
      },
    }),
    row({ id: `${id}:cancel`, label: "No, keep it", valueText: "Cancel", run: close }),
  ];
}
