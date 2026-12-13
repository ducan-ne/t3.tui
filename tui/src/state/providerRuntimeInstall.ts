/**
 * The Providers page's Setup section as web's ProviderSetupSection.tsx, CodexSetupSection.tsx and the
 * URL-auth link of ProviderInstanceCard.tsx / ProviderSettingsPanel.tsx run it, over the same
 * client-runtime atoms and commands: `providerInstallState` (provider.install.subscribe),
 * `providerAuthState` (provider.auth.subscribe), `startProviderInstall`, `cancelProviderInstall`,
 * `removeProviderInstallation`, `refreshProviders` and `acceptAcpRegistryUrlAuth`.
 *
 * Web subscribes to an instance's install and auth state while its editor is mounted. The controller
 * watches every instance whose setup section reads them (`providerSetupTargets`) for as long as the
 * runtime tells it to (`sync`), and publishes the latest values with the in-flight command and its
 * failure per instance, so the page can show progress, Cancel and Remove.
 */
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";

import {
  T3State,
  type AcpRegistryUrlAuthAction,
  type EnvironmentId,
  type ProviderAuthState,
  type ProviderInstallState,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "../t3-bridge/index.ts";
import { isWebUrl, readCodexSetupMode } from "./providerAuthFlow.ts";
import type { SettingsNotice } from "./settingsWrites.ts";

type ServerAtoms = ReturnType<typeof T3State.ServerState.createServerEnvironmentAtoms>;

/** What the setup section of one provider instance shows. */
export interface ProviderSetupEntry {
  /** `provider.install.subscribe`; null before its first value (web: "Checking …"). */
  readonly install: ProviderInstallState | null;
  readonly installError: string | null;
  /** `provider.auth.subscribe`; null before its first value. */
  readonly auth: ProviderAuthState | null;
  readonly authError: string | null;
  /** The label of the command in flight ("Starting installation"); web's `pendingLabel`. */
  readonly pending: string | null;
  /** The failure of the last command, shown under the section. */
  readonly error: string | null;
}

export type ProviderSetupState = Readonly<Record<string, ProviderSetupEntry>>;

export const providerSetupKey = (environmentId: string, instanceId: string): string => `${environmentId}\u0000${instanceId}`;

export interface ProviderSetupTarget {
  readonly environmentId: string;
  readonly instanceId: string;
}

export interface ProviderSetupEnvironment {
  readonly environmentId: string;
  readonly providers: readonly ServerProvider[];
  readonly settings: ServerSettings | null;
}

/**
 * The instances whose editor shows an install-aware Setup section (ProviderSettingsPanel.tsx): the
 * antigravity runtime, managed Codex, and every provider that reports `setup.canInstall`.
 */
export function providerSetupTargets(environments: readonly ProviderSetupEnvironment[]): ProviderSetupTarget[] {
  const targets: ProviderSetupTarget[] = [];
  for (const environment of environments) {
    for (const provider of environment.providers) {
      const driver = String(provider.driver);
      const managedCodex =
        driver === "codex" &&
        readCodexSetupMode(environment.settings?.providerInstances?.[provider.instanceId as ProviderInstanceId]?.config) === "managed";
      if (driver === "antigravity" || managedCodex || provider.setup?.canInstall === true) {
        targets.push({ environmentId: environment.environmentId, instanceId: String(provider.instanceId) });
      }
    }
  }
  return targets.sort((left, right) =>
    providerSetupKey(left.environmentId, left.instanceId).localeCompare(providerSetupKey(right.environmentId, right.instanceId)),
  );
}

export const installIsActive = (install: ProviderInstallState | null | undefined): boolean =>
  install?.phase === "downloading" || install?.phase === "extracting" || install?.phase === "verifying";

export const authIsActive = (auth: ProviderAuthState | null | undefined): boolean =>
  auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";

const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/** ProviderSetupSection's "Runtime" status line. */
export function installationStatusMessage(input: {
  readonly name: string;
  readonly installation: ProviderInstallState | null;
  readonly installed: boolean;
  readonly usesCustomBinary: boolean;
  readonly enabled: boolean;
}): string {
  const { name, installation, installed, usesCustomBinary, enabled } = input;
  if (installation === null) return `Checking ${name}.`;
  if (installation.phase === "downloading") {
    return installation.totalBytes === null
      ? `Downloading ${megabytes(installation.downloadedBytes)} MB.`
      : `Downloading ${megabytes(installation.downloadedBytes)} MB of ${megabytes(installation.totalBytes)} MB.`;
  }
  if (installation.phase === "extracting") return `Extracting ${name}.`;
  if (installation.phase === "verifying") return `Checking ${name}.`;
  if (installed) return "Installed.";
  if (usesCustomBinary) {
    return enabled ? `The configured ${name} binary is unavailable.` : `The configured ${name} binary has not been checked.`;
  }
  return installation.totalBytes ? `${Math.ceil(installation.totalBytes / 1_000_000)} MB download.` : "Not installed.";
}

/** The label of ProviderSetupSection's install button, or null when it shows none. */
export function installActionLabel(input: {
  readonly name: string;
  readonly provider: ServerProvider;
  readonly installation: ProviderInstallState | null;
  readonly installed: boolean;
  readonly usesCustomBinary: boolean;
  readonly managedRuntime: boolean;
}): string | null {
  const { name, provider, installation, installed, usesCustomBinary, managedRuntime } = input;
  if (installIsActive(installation) || provider.setup?.canInstall !== true || usesCustomBinary) return null;
  const reinstallable =
    managedRuntime ||
    !installed ||
    // The vendor scripts (Claude Code, and Codex outside ChatGPT account mode) stop at an installed CLI,
    // so they cannot reinstall it.
    (installation?.installedVersion != null && provider.driver !== "claudeAgent" && provider.driver !== "codex");
  if (!reinstallable) return null;
  if (installation?.installedVersion) {
    return installation.version && installation.version !== installation.installedVersion ? `Update ${name}` : `Reinstall ${name}`;
  }
  if (installation?.phase === "failed" || installation?.phase === "cancelled") return "Retry installation";
  return installed ? "Install managed runtime" : `Install ${name}`;
}

/** A text progress bar for a download of known size, or null. */
export function downloadProgress(installation: ProviderInstallState | null, width = 20): string | null {
  if (installation?.phase !== "downloading" || installation.totalBytes === null || installation.totalBytes <= 0) return null;
  const ratio = Math.min(1, Math.max(0, installation.downloadedBytes / installation.totalBytes));
  const filled = Math.round(ratio * width);
  return `${"█".repeat(filled)}${"░".repeat(width - filled)} ${Math.round(ratio * 100)}%`;
}

export interface ProviderSetupDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly server: ServerAtoms;
  /** Opens a link in the system browser. */
  readonly openExternalUrl?: ((url: string) => void) | undefined;
  readonly notify: (notice: SettingsNotice) => void;
  readonly publish: (state: ProviderSetupState) => void;
}

/** What the page's controls run. Commands resolve true on success. */
export interface ProviderSetupActions {
  /** ProviderSetupSection's Install / Update / Reinstall / Retry and CodexSetupSection's Update Codex. */
  startInstall(environmentId: string, instanceId: string): Promise<boolean>;
  /** Cancel installation, with the running operation's id. */
  cancelInstall(environmentId: string, instanceId: string, operationId: string): Promise<boolean>;
  /** Remove downloaded runtime; the page has confirmed it. */
  removeRuntime(environmentId: string, instanceId: string): Promise<boolean>;
  /** CodexSetupSection's Disconnect: `provider.auth.logout {instanceId}`, with no confirm. */
  logout(environmentId: string, instanceId: string): Promise<boolean>;
  /** Reads the auth and install state again (web's "Retry setup status"). */
  retryStatus(environmentId: string, instanceId: string): void;
  /** Opens a web link in the system browser. */
  openUrl(url: string): void;
  /** ProviderInstanceCard's "Continue authentication": opens the link and accepts the elicitation. */
  continueUrlAuth(environmentId: string, instanceId: string, action: Pick<AcpRegistryUrlAuthAction, "elicitationId" | "url">): Promise<boolean>;
}

export interface ProviderSetupController {
  /** Watches exactly these instances; others are released. */
  sync(targets: readonly ProviderSetupTarget[]): void;
  readonly actions: ProviderSetupActions;
  dispose(): void;
}

interface Watched {
  entry: ProviderSetupEntry;
  readonly disposers: Array<() => void>;
}

const EMPTY_ENTRY: ProviderSetupEntry = { install: null, installError: null, auth: null, authError: null, pending: null, error: null };

function queryError(result: AsyncResult.AsyncResult<unknown, unknown>): string | null {
  if (result._tag !== "Failure") return null;
  const error = Cause.squash(result.cause);
  return (error instanceof Error ? T3State.ClientErrors.errorDisplayMessage(error) : null) ?? "The environment request failed.";
}

export function createProviderSetup(deps: ProviderSetupDeps): ProviderSetupController {
  const { registry } = deps;
  const watched = new Map<string, Watched>();
  let disposed = false;

  const publish = () => {
    if (disposed) return;
    const state: Record<string, ProviderSetupEntry> = {};
    for (const [key, value] of watched) state[key] = value.entry;
    deps.publish(state);
  };

  const target = (environmentId: string, instanceId: string) => ({
    environmentId: environmentId as EnvironmentId,
    input: { instanceId: instanceId as ProviderInstanceId },
  });

  const patch = (key: string, next: Partial<ProviderSetupEntry>) => {
    const value = watched.get(key);
    if (value === undefined) return;
    value.entry = { ...value.entry, ...next };
    publish();
  };

  const watch = (key: string, environmentId: string, instanceId: string): Watched => {
    const value: Watched = { entry: EMPTY_ENTRY, disposers: [] };
    watched.set(key, value);
    value.disposers.push(
      registry.subscribe(
        deps.server.providerInstallState(target(environmentId, instanceId) as never) as Atom.Atom<AsyncResult.AsyncResult<ProviderInstallState, unknown>>,
        (result) => patch(key, { install: AsyncResult.getOrElse(result, () => null), installError: queryError(result) }),
        { immediate: true },
      ),
      registry.subscribe(
        deps.server.providerAuthState(target(environmentId, instanceId) as never) as Atom.Atom<AsyncResult.AsyncResult<ProviderAuthState, unknown>>,
        (result) => patch(key, { auth: AsyncResult.getOrElse(result, () => null), authError: queryError(result) }),
        { immediate: true },
      ),
    );
    return value;
  };

  const failureText = (cause: Cause.Cause<unknown>, generic: string) => {
    const failure = Cause.squash(cause);
    return failure instanceof Error ? (T3State.ClientErrors.thrownErrorMessage(failure) ?? failure.message) : generic;
  };

  /** web's `runCommand`: one command at a time per instance; a failure shows under the section, an interrupt is silent. */
  const run = async (environmentId: string, instanceId: string, label: string, request: () => Effect.Effect<unknown, unknown>): Promise<boolean> => {
    const key = providerSetupKey(environmentId, instanceId);
    const value = watched.get(key) ?? watch(key, environmentId, instanceId);
    if (value.entry.pending !== null) return false;
    patch(key, { pending: label, error: null });
    let succeeded = false;
    let error: string | null = null;
    try {
      const exit = await Effect.runPromiseExit(request());
      if (Exit.isSuccess(exit)) succeeded = true;
      else if (!Cause.hasInterruptsOnly(exit.cause)) error = failureText(exit.cause, "Provider setup failed.");
    } catch {
      error = "Provider setup failed. Try again.";
    }
    patch(key, { pending: null, error });
    return succeeded;
  };

  const openUrl = (url: string) => {
    if (isWebUrl(url)) deps.openExternalUrl?.(url);
  };

  const actions: ProviderSetupActions = {
    startInstall: (environmentId, instanceId) =>
      run(environmentId, instanceId, "Starting installation", () =>
        deps.server.startProviderInstall.run(registry, target(environmentId, instanceId) as never),
      ),
    cancelInstall: (environmentId, instanceId, operationId) =>
      run(environmentId, instanceId, "Cancelling installation", () =>
        deps.server.cancelProviderInstall.run(registry, { environmentId, input: { instanceId, operationId } } as never),
      ),
    removeRuntime: (environmentId, instanceId) =>
      run(environmentId, instanceId, "Removing runtime", () =>
        deps.server.removeProviderInstallation.run(registry, target(environmentId, instanceId) as never),
      ),
    logout: (environmentId, instanceId) =>
      run(environmentId, instanceId, "Signing out", () => deps.server.logoutProviderAuth.run(registry, target(environmentId, instanceId) as never)),
    retryStatus(environmentId, instanceId) {
      registry.refresh(deps.server.providerAuthState(target(environmentId, instanceId) as never));
      registry.refresh(deps.server.providerInstallState(target(environmentId, instanceId) as never));
    },
    openUrl,
    async continueUrlAuth(environmentId, instanceId, action) {
      openUrl(action.url);
      const exit = await Effect.runPromiseExit(
        deps.server.acceptAcpRegistryUrlAuth.run(registry, {
          environmentId,
          input: { instanceId, elicitationId: action.elicitationId },
        } as never),
      );
      if (Exit.isSuccess(exit)) {
        if ((exit.value as { readonly accepted: boolean }).accepted) return true;
        deps.notify({
          level: "warning",
          title: "Authentication request expired",
          description: "Refresh the provider and start the authentication flow again.",
        });
        return false;
      }
      if (!Cause.hasInterruptsOnly(exit.cause)) {
        deps.notify({
          level: "error",
          title: "Could not continue authentication",
          description: failureText(exit.cause, "The authentication request expired."),
        });
      }
      return false;
    },
  };

  return {
    sync(targets) {
      if (disposed) return;
      const wanted = new Map(targets.map((entry) => [providerSetupKey(entry.environmentId, entry.instanceId), entry]));
      let changed = false;
      for (const [key, value] of watched) {
        if (wanted.has(key)) continue;
        for (const dispose of value.disposers) dispose();
        watched.delete(key);
        changed = true;
      }
      for (const [key, entry] of wanted) {
        if (watched.has(key)) continue;
        watch(key, entry.environmentId, entry.instanceId);
        changed = true;
      }
      if (changed) publish();
    },
    actions,
    dispose() {
      for (const value of watched.values()) for (const dispose of value.disposers) dispose();
      watched.clear();
      disposed = true;
    },
  };
}
