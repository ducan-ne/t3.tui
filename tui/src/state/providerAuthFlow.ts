/**
 * Pure rules of the provider sign-in flow, ported from the web client:
 * - `isWebUrl`                        apps/web/src/browser/webUrl.ts
 * - `settleAuthorizationPage`,
 *   `settleProviderInstall`,
 *   `readCodexSetupMode`              apps/web/src/components/settings/CodexSetupSection.logic.ts
 * - `isLocalConnection`,
 *   `readProviderAuthCallbackMode`    apps/web/src/components/settings/providerSignInRouting.ts
 * - `providerAuthStatus`              the derived flags and description at the top of
 *                                     ProviderAuthenticationSection.tsx
 * Differential tests (tui/test/differential/providerAuthFlow.test.ts) run the web modules next to these.
 */
import {
  T3Shared,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerProvider,
} from "../t3-bridge/index.ts";

export function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function readCodexSetupMode(config: unknown): "managed" | "existing" {
  return config !== null &&
    typeof config === "object" &&
    "setupMode" in config &&
    config.setupMode === "managed"
    ? "managed"
    : "existing";
}

const RUNNING_INSTALL_PHASES = new Set(["downloading", "extracting", "verifying"]);

/** Whether the `started` install left a usable runtime; `undefined` until settled. */
export function settleProviderInstall(
  started: ProviderInstallState,
  current: ProviderInstallState | null,
): boolean | undefined {
  const state = RUNNING_INSTALL_PHASES.has(started.phase)
    ? current?.operationId === started.operationId
      ? current
      : null
    : started;
  if (state === null || RUNNING_INSTALL_PHASES.has(state.phase)) return undefined;
  return state.phase !== "failed" && state.phase !== "cancelled" && state.installedVersion !== null;
}

/**
 * The authorization page of a sign-in flow: a URL once the flow waits on the browser, `null` once it
 * ends without one, `undefined` while it is still starting. A `flowId` limits this to one flow.
 */
export function settleAuthorizationPage(
  state: ProviderAuthState | null,
  flowId: string | null,
): string | null | undefined {
  if (state === null || state.flowId === null) return undefined;
  if (flowId !== null && state.flowId !== flowId) return undefined;
  if (state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled") return null;
  if (state.phase !== "waiting") return undefined;
  const url = state.interaction?.type === "browser" ? state.interaction.url : state.authorizationUrl;
  return url ?? undefined;
}

interface ConnectionLike {
  readonly httpBaseUrl: string;
  readonly target: { readonly _tag: string };
}

/**
 * Whether the server runs on this client's machine. An SSH tunnel also gives a loopback URL, but only
 * for the forwarded API port, so the provider's callback port on the remote stays unreachable.
 */
export const isLocalConnection = (connection: ConnectionLike | null): boolean =>
  connection !== null &&
  connection.target._tag !== "SshConnectionTarget" &&
  T3Shared.PreviewShared.isLoopbackHost(new URL(connection.httpBaseUrl).hostname);

/**
 * Where a provider's sign-in sends its callback: `server` when the TUI runs on the server's own
 * machine, so the vendor's page reaches the server's localhost, and `client` otherwise (the user then
 * pastes the final URL). The TUI has no desktop bridge to catch a client callback.
 */
export const readProviderAuthCallbackMode = (connection: ConnectionLike | null): "server" | "client" =>
  isLocalConnection(connection) ? "server" : "client";

const ACTIVE_PHASES = new Set(["starting", "waiting", "verifying"]);

export const providerAuthIsActive = (auth: ProviderAuthState | null): boolean =>
  auth !== null && ACTIVE_PHASES.has(auth.phase);

export interface ProviderAuthStatus {
  readonly active: boolean;
  readonly signedIn: boolean;
  readonly isDiscovering: boolean;
  readonly needsExternalSetup: boolean;
  readonly usesCredentials: boolean;
  readonly description: string;
  /** The failure message of a failed flow. */
  readonly statusMessage: string | null;
  /** The web row's `disabled`: read-only, a request in flight, an unreadable state or discovery. */
  readonly disabled: boolean;
  /** The URL the user opens in a browser, if the flow has one. */
  readonly url: string | null;
}

/** The generic Account row of ProviderAuthenticationSection.tsx. */
export function providerAuthStatus(input: {
  readonly provider: ServerProvider;
  readonly auth: ProviderAuthState | null;
  readonly queryError: string | null;
  readonly environmentLabel: string;
  readonly readOnly: boolean;
  readonly pending: boolean;
}): ProviderAuthStatus {
  const { provider, auth, queryError, environmentLabel } = input;
  const interaction = auth?.interaction;
  const active = providerAuthIsActive(auth);
  const signedIn =
    provider.auth.status === "authenticated" || (provider.auth.status === "unknown" && auth?.phase === "succeeded");
  const isDiscovering =
    provider.driver === "acpRegistry" && !active && !signedIn && queryError === null && auth?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (provider.setup?.canAuthenticate === false || (provider.driver === "acpRegistry" && auth?.methods?.length === 0));
  const usesCredentials =
    provider.driver === "antigravity" &&
    (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");
  const description = active
    ? auth?.phase === "starting"
      ? (auth.message ?? (usesCredentials ? "Connecting…" : "Starting sign-in…"))
      : auth?.phase === "verifying"
        ? usesCredentials
          ? "Checking credentials and loading models…"
          : "Checking your account…"
        : interaction?.type === "terminal"
          ? "Complete sign-in in the terminal below."
          : interaction?.type === "credentials"
            ? "Enter your credentials below."
            : "Finish signing in in your browser."
    : signedIn
      ? "Signed in."
      : isDiscovering
        ? "Discovering sign-in methods…"
        : needsExternalSetup
          ? "No in-app sign-in advertised. Follow the provider's docs to finish setup."
          : usesCredentials
            ? `Connect on ${environmentLabel} to load models.`
            : `Sign in on ${environmentLabel}.`;
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : (auth?.authorizationUrl ?? null);
  return {
    active,
    signedIn,
    isDiscovering,
    needsExternalSetup,
    usesCredentials,
    description,
    statusMessage: auth?.phase === "failed" ? auth.message : null,
    disabled: input.readOnly || input.pending || queryError !== null || isDiscovering,
    url,
  };
}

/** The label of the generic sign-in button. */
export function providerSignInLabel(status: ProviderAuthStatus, auth: ProviderAuthState | null): string {
  return status.signedIn
    ? "Change account"
    : auth?.phase === "failed" || auth?.phase === "cancelled"
      ? status.usesCredentials
        ? "Retry connection"
        : "Retry sign-in"
      : status.usesCredentials
        ? "Connect"
        : "Sign in";
}

/**
 * How the provider's terminal output reaches the emulator: `append` the new tail, `reset` to the
 * whole output, or nothing. `written` is the offset already in the emulator (ProviderAuthTerminal.tsx).
 */
export function terminalOutputUpdate(
  written: number,
  output: string,
  outputOffset: number | undefined,
):
  | { readonly kind: "none"; readonly written: number }
  | { readonly kind: "append"; readonly chunk: string; readonly written: number }
  | { readonly kind: "reset"; readonly output: string; readonly written: number } {
  const offset = outputOffset ?? output.length;
  const delta = offset - written;
  if (delta > 0 && delta <= output.length) return { kind: "append", chunk: output.slice(-delta), written: offset };
  if (delta !== 0) return { kind: "reset", output, written: offset };
  return { kind: "none", written: offset };
}

/** A terminal response split into the 4096-unit chunks `provider.auth.respond` accepts. */
export function chunkTerminalResponse<R extends { readonly data: string }>(
  response: R,
  size = 4_096,
): readonly R[] {
  const chunks: R[] = [];
  for (let offset = 0; offset < Math.max(1, response.data.length); offset += size) {
    chunks.push({ ...response, data: response.data.slice(offset, offset + size) });
  }
  return chunks;
}

/** What the provider sign-in dialog shows. The runtime keeps it current from the live subscriptions. */
export interface ProviderAuthView {
  readonly environmentId: string;
  readonly instanceId: string;
  /** The instance in the environment's provider list; null until the config arrives. */
  readonly provider: ServerProvider | null;
  /** A Codex instance in managed setup mode: ChatGPT sign-in with a T3 Code managed runtime. */
  readonly managedCodex: boolean;
  /** The session lacks `providers:manage`. */
  readonly readOnly: boolean;
  /** Where the provider sends its callback: `client` means the user pastes the final URL by hand. */
  readonly callbackMode: "server" | "client";
  /** `provider.auth.subscribe`; null before its first value. */
  readonly auth: ProviderAuthState | null;
  readonly authError: string | null;
  /** `provider.install.subscribe`; only watched for managed Codex. */
  readonly install: ProviderInstallState | null;
  readonly installError: string | null;
  /** A command is in flight. */
  readonly pending: boolean;
  /** The failure of the last command, shown under the flow. */
  readonly error: string | null;
  /** Managed Codex: a sign-in this client started has not settled yet. */
  readonly awaitingSignIn: boolean;
  /** Managed Codex: the method the last sign-in this client started asked for (web's `requestedMethodId`). */
  readonly requestedMethodId: string;
  /** Managed Codex: a setup the session was opened to run has not started yet (web's `startingAutomatically`). */
  readonly startingAutomatically: boolean;
}

export interface ManagedCodexStatus {
  readonly authenticated: boolean;
  readonly installed: boolean;
  readonly updateAvailable: boolean;
  readonly finishingSignIn: boolean;
  readonly authInProgress: boolean;
  readonly installActive: boolean;
  readonly authActive: boolean;
  readonly unavailable: boolean;
  readonly busy: boolean;
  readonly hasSavedAccount: boolean;
  readonly description: string;
}

/** The managed Codex card of CodexSetupSection.tsx (`ManagedCodexSetup`). */
export function managedCodexStatus(view: ProviderAuthView): ManagedCodexStatus {
  const { provider, auth, install, requestedMethodId } = view;
  const authenticated = provider?.auth.status === "authenticated";
  const installed = install?.installedVersion != null;
  const updateAvailable =
    installed && install?.source !== "local" && install?.version != null && install.version !== install.installedVersion;
  const finishingSignIn = view.awaitingSignIn && !authenticated && auth?.phase === "succeeded";
  const waitingForAuthState = view.awaitingSignIn && !authenticated && (auth === null || auth.phase === "idle");
  const authInProgress = finishingSignIn || waitingForAuthState || providerAuthIsActive(auth);
  const installActive = install !== null && RUNNING_INSTALL_PHASES.has(install.phase);
  const authActive = view.startingAutomatically || authInProgress || (view.pending && !installActive);
  const unavailable =
    view.readOnly || provider?.enabled !== true || view.pending || view.authError !== null || view.installError !== null;
  const busy = view.pending || authInProgress || installActive;
  const hasSavedAccount = auth?.methods?.some((method) => method.id.startsWith("chatgpt-profile:")) ?? false;
  const reconnectEmail = auth?.methods?.find((method) => method.id === "chatgpt")?.accountEmail;
  const requestedAccountEmail = auth?.methods?.find((method) => method.id === requestedMethodId)?.accountEmail;
  const runtimeDescription =
    install?.phase === "downloading"
      ? install.totalBytes === null
        ? `Downloading ${(install.downloadedBytes / 1_000_000).toFixed(1)} MB.`
        : `Downloading ${(install.downloadedBytes / 1_000_000).toFixed(1)} of ${(install.totalBytes / 1_000_000).toFixed(1)} MB.`
      : install?.phase === "extracting"
        ? "Installing Codex."
        : "Checking Codex.";
  const description = finishingSignIn
    ? "Finishing sign-in..."
    : installActive
      ? runtimeDescription
      : authActive || auth?.phase === "failed" || auth?.phase === "cancelled"
        ? auth?.phase === "waiting" && requestedAccountEmail
          ? `Continue as ${requestedAccountEmail} on OpenAI.`
          : (auth?.message ?? "Finish signing in in your browser.")
        : authenticated
          ? provider?.auth.email?.trim()
            ? `Signed in as ${provider.auth.email.trim()}.`
            : "Signed in with ChatGPT."
          : (reconnectEmail ?? "Use your ChatGPT subscription.");
  return {
    authenticated,
    installed,
    updateAvailable,
    finishingSignIn,
    authInProgress,
    installActive,
    authActive,
    unavailable,
    busy,
    hasSavedAccount,
    description,
  };
}

const REDACTED_TEXT_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** The placeholder shown for an email until the user reveals it (RedactedSensitiveText.tsx). */
export function redactedPlaceholder(value: string): string {
  let state = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    state ^= value.charCodeAt(index);
    state = Math.imul(state, 0x01000193);
  }
  const nextChar = () => {
    state = Math.imul(state ^ (state >>> 13), 0x85ebca6b);
    state = Math.imul(state ^ (state >>> 16), 0xc2b2ae35);
    return REDACTED_TEXT_ALPHABET[Math.abs(state) % REDACTED_TEXT_ALPHABET.length] ?? "x";
  };
  return Array.from(value, (char) => {
    if (char === "@" || char === "." || char === "-" || char === "_") return char;
    return nextChar();
  }).join("");
}
