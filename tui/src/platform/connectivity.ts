import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { T3Connection, type EnvironmentId } from "../t3-bridge/index.ts";
import { discoverLocalT3Server, type DiscoverLocalT3ServerOptions, type LocalT3ServerDiscovery } from "./discovery.ts";
import { resolveTuiConfigDir } from "./index.ts";

export const layerConnectivity = T3Connection.Connectivity.layer({
  status: Effect.succeed("unknown" as const),
  // Node has no portable network-interface signal. The socket supervisor owns retries; explicit
  // reconnects and process wakeups still reach it through the wakeups stream below.
  changes: Stream.empty,
});

export const layerWakeups = T3Connection.Wakeups.layer({
  changes: Stream.empty,
});

const unsupportedSsh = () =>
  new T3Connection.ConnectionBlockedError({
    reason: "unsupported",
    detail: "SSH environments are not available in t3-tui.",
  });

export const layerCapabilities = Layer.succeedContext(
  Context.make(
    T3Connection.ClientCapabilities.CloudSession,
    T3Connection.ClientCapabilities.CloudSession.of({
      identity: Effect.succeedNone,
      clerkToken: Effect.fail(
        new T3Connection.ConnectionBlockedError({
          reason: "authentication",
          detail: "T3 Connect sign-in is not available in t3-tui.",
        }),
      ),
    }),
  ).pipe(
    Context.add(
      T3Connection.ClientCapabilities.PrimaryEnvironmentAuth,
      T3Connection.ClientCapabilities.PrimaryEnvironmentAuth.of({ bearerToken: Effect.succeedNone }),
    ),
    Context.add(T3Connection.ClientCapabilities.AnalyticsDevice, { id: Effect.succeedNone }),
    Context.add(
      T3Connection.ClientCapabilities.RelayDeviceIdentity,
      T3Connection.ClientCapabilities.RelayDeviceIdentity.of({ deviceId: Effect.succeedNone }),
    ),
    Context.add(
      T3Connection.ClientCapabilities.ClientPresentation,
      T3Connection.ClientCapabilities.ClientPresentation.of({
        metadata: {
          label: "t3.tui",
          deviceType: "desktop",
          os: process.platform,
          surface: "cli",
        },
      }),
    ),
    Context.add(
      T3Connection.ClientCapabilities.SshEnvironmentGateway,
      T3Connection.ClientCapabilities.SshEnvironmentGateway.of({
        provision: () => Effect.fail(unsupportedSsh()),
        prepare: () => Effect.fail(unsupportedSsh()),
        disconnect: () => Effect.void,
      }),
    ),
  ),
);

interface EnvironmentDescriptorPayload {
  readonly environmentId?: string;
  readonly label?: string;
}

async function fetchJson(fetchImpl: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetchImpl(url, init);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`.trim());
  return response.json();
}

async function sessionTokenWorks(
  fetchImpl: typeof fetch,
  origin: string,
  token: string,
): Promise<boolean> {
  if (token.length === 0) return false;
  try {
    const payload = (await fetchJson(fetchImpl, `${origin}/api/auth/session`, {
      headers: { authorization: `Bearer ${token}` },
    })) as { readonly authenticated?: boolean };
    return payload.authenticated === true;
  } catch {
    return false;
  }
}

async function exchangePairingToken(
  fetchImpl: typeof fetch,
  origin: string,
  token: string,
): Promise<string | null> {
  try {
    const payload = (await fetchJson(fetchImpl, `${origin}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: token,
        subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap-token",
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
        client_label: "t3.tui",
        client_device_type: "desktop",
        client_os: process.platform,
      }),
    })) as { readonly access_token?: string };
    return typeof payload.access_token === "string" && payload.access_token.length > 0
      ? payload.access_token
      : null;
  } catch {
    return null;
  }
}


export const AUTO_ISSUE_LOCAL_TOKEN_DISABLE_ENV = "T3_TUI_NO_AUTO_ISSUE_TOKEN";
export const AUTO_ISSUE_LOCAL_TOKEN_DISABLE_FLAG = "--no-auto-issue-token";
export const READ_ONLY_LOCAL_TOKEN_MESSAGE =
  "Read-only probe: no usable cached or explicit T3 session token; automatic local token issuance is disabled.";

export function resolveAutoIssueLocalToken(input: {
  readonly explicit?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly argv?: ReadonlyArray<string>;
} = {}): boolean {
  if (input.explicit === false) return false;
  const env = input.env ?? process.env;
  if ((env[AUTO_ISSUE_LOCAL_TOKEN_DISABLE_ENV] ?? "").trim() === "1") return false;
  if ((input.argv ?? process.argv.slice(2)).includes(AUTO_ISSUE_LOCAL_TOKEN_DISABLE_FLAG)) return false;
  return input.explicit ?? true;
}

interface LocalTokenCache {
  readonly version: 1;
  readonly tokens: Record<string, string>;
}

function readCachedLocalToken(cachePath: string, key: string): string | null {
  try {
    if (!existsSync(cachePath)) return null;
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<LocalTokenCache>;
    const token = parsed.tokens?.[key];
    return typeof token === "string" && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

function writeCachedLocalToken(cachePath: string, key: string, token: string): void {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    let current: Record<string, string> = {};
    if (existsSync(cachePath)) {
      try {
        const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<LocalTokenCache>;
        if (parsed.tokens && typeof parsed.tokens === "object") {
          current = { ...parsed.tokens };
        }
      } catch {
        current = {};
      }
    }
    current[key] = token;
    const tmp = `${cachePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, tokens: current }, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, cachePath);
  } catch {
    // Non-fatal: session still works in-memory even if cache write fails
  }
}

function findT3CliExecutable(baseDir: string): string | null {
  const home = homedir();
  const candidates = [
    join(baseDir, "bin", "t3"),
    join(home, ".bun", "bin", "t3"),
    join(home, ".local", "bin", "t3"),
    "t3",
  ];
  for (const candidate of candidates) {
    if (candidate === "t3" || existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Zero-config local auth: mints a local session token via the installed `t3` CLI
 * (`t3 auth session issue --token-only --base-dir <baseDir>`) when connecting to
 * a discovered local T3 server with no explicit or cached token.
 */
export function issueLocalSessionTokenViaCli(baseDir: string): string | null {
  if (!resolveAutoIssueLocalToken()) return null;
  const cli = findT3CliExecutable(baseDir);
  if (!cli) return null;
  try {
    const stdout = execFileSync(
      cli,
      ["auth", "session", "issue", "--token-only", "--base-dir", baseDir, "--label", "t3.tui"],
      {
        encoding: "utf8",
        timeout: 8_000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const token = stdout.trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export interface BuildLocalRegistrationOptions {
  readonly autoIssueLocalToken?: boolean;
  readonly configDir?: string;
}

/**
 * Builds the platform-managed bearer registration for the discovered server. `token` is first
 * accepted as an access token; when it is not one, it is treated as a one-time pairing token and
 * exchanged. When connecting to a local runtime-discovered server with no supplied token, checks
 * `~/.t3/tui/local-session.json` and (if enabled) auto-issues a local session token via `t3` CLI
 * for a zero-config experience.
 */
export async function buildLocalPlatformRegistration(
  discovery: LocalT3ServerDiscovery,
  fetchImpl: typeof fetch = fetch,
  options: BuildLocalRegistrationOptions = {},
): Promise<InstanceType<typeof T3Connection.BearerConnectionRegistration> | null> {
  try {
    const descriptor = (await fetchJson(
      fetchImpl,
      `${discovery.httpBaseUrl}/.well-known/t3/environment`,
    )) as EnvironmentDescriptorPayload;
    if (typeof descriptor.environmentId !== "string" || descriptor.environmentId.length === 0) {
      return null;
    }
    const environmentId = descriptor.environmentId as EnvironmentId;
    const label = typeof descriptor.label === "string" && descriptor.label.length > 0
      ? descriptor.label
      : "Local T3 server";

    const cacheKey = `${environmentId}@${discovery.httpBaseUrl}`;
    const tokenCachePath = join(options.configDir ?? resolveTuiConfigDir(), "local-session.json");
    let bearerToken = discovery.token ?? "";

    if (bearerToken.length > 0) {
      if (!(await sessionTokenWorks(fetchImpl, discovery.httpBaseUrl, bearerToken))) {
        bearerToken = (await exchangePairingToken(fetchImpl, discovery.httpBaseUrl, bearerToken)) ?? bearerToken;
      }
    } else if (discovery.source === "runtime-file") {
      const cached = readCachedLocalToken(tokenCachePath, cacheKey);
      if (cached && (await sessionTokenWorks(fetchImpl, discovery.httpBaseUrl, cached))) {
        bearerToken = cached;
      } else if (resolveAutoIssueLocalToken({ explicit: options.autoIssueLocalToken })) {
        const minted = issueLocalSessionTokenViaCli(discovery.baseDir);
        if (minted && (await sessionTokenWorks(fetchImpl, discovery.httpBaseUrl, minted))) {
          bearerToken = minted;
          writeCachedLocalToken(tokenCachePath, cacheKey, minted);
        }
      }
    }

    const connectionId = `t3-tui-local-${environmentId}`;
    return new T3Connection.BearerConnectionRegistration({
      target: new T3Connection.BearerConnectionTarget({
        environmentId,
        label,
        connectionId,
      }),
      profile: new T3Connection.BearerConnectionProfile({
        connectionId,
        environmentId,
        label,
        httpBaseUrl: discovery.httpBaseUrl,
        wsBaseUrl: discovery.wsBaseUrl,
      }),
      credential: new T3Connection.BearerConnectionCredential({ token: bearerToken }),
    });
  } catch {
    return null;
  }
}


const relayUnavailableReason = new Error("T3 Connect relay is not available in t3.tui.");
const relayClientUnavailable = Effect.fail(
  new T3Connection.Relay.ManagedRelay.ManagedRelayUrlInvalidError({
    relayUrl: "http://relay.invalid",
  }),
);
const relayMethod = () => () => relayClientUnavailable;

export const layerDisabledRelay = Layer.succeedContext(
  Context.make(
    T3Connection.Relay.ManagedRelay.ManagedRelayDpopSigner,
    T3Connection.Relay.ManagedRelay.ManagedRelayDpopSigner.of({
      thumbprint: Effect.fail(
        new T3Connection.Relay.ManagedRelay.ManagedRelayDpopKeyLoadError({
          keyStore: "indexed-db",
          cause: relayUnavailableReason,
        }),
      ),
      createProof: (input) =>
        Effect.fail(
          new T3Connection.Relay.ManagedRelay.ManagedRelayDpopProofCreationError({
            method: input.method,
            url: input.url,
            cause: relayUnavailableReason,
          }),
        ),
    }),
  ).pipe(
    Context.add(
      T3Connection.Relay.ManagedRelay.ManagedRelayClient,
      T3Connection.Relay.ManagedRelay.ManagedRelayClient.of({
        relayUrl: "http://relay.invalid",
        listEnvironments: relayMethod(),
        listDevices: relayMethod(),
        createEnvironmentLinkChallenge: relayMethod(),
        linkEnvironment: relayMethod(),
        unlinkEnvironment: relayMethod(),
        getT3ChatLink: relayMethod(),
        createT3ChatLinkRequest: relayMethod(),
        unlinkT3Chat: relayMethod(),
        getEnvironmentStatus: relayMethod(),
        connectEnvironment: relayMethod(),
        registerDevice: relayMethod(),
        unregisterDevice: relayMethod(),
        registerLiveActivity: relayMethod(),
        getAgentActivitySnapshot: relayMethod(),
        resetTokenCache: Effect.void,
      }),
    ),
  ),
);

export interface LocalPlatformConnectionOptions extends DiscoverLocalT3ServerOptions {
  readonly fetchImpl?: typeof fetch;
  readonly pollMs?: number;
  readonly autoIssueLocalToken?: boolean;
  readonly configDir?: string;
}

export function makeLocalPlatformConnectionSourceLayer(
  options: LocalPlatformConnectionOptions = {},
) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const pollMs = options.pollMs ?? 3_000;
  const configDir = options.configDir ?? resolveTuiConfigDir(options.env ?? process.env);
  const discover = () => discoverLocalT3Server(options);
  const readRegistrations = Effect.tryPromise({
    try: async () => {
      const discovery = discover();
      if (discovery === null) return [];
      const registration = await buildLocalPlatformRegistration(discovery, fetchImpl, {
        configDir,
        autoIssueLocalToken: resolveAutoIssueLocalToken({
        env: options.env ?? process.env,
        argv: options.argv,
        ...(options.autoIssueLocalToken === undefined ? {} : { explicit: options.autoIssueLocalToken }),
      }),
      });
      return registration === null ? [] : [registration];
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => []));
  return Layer.succeed(
    T3Connection.PlatformConnectionSource.PlatformConnectionSource,
    T3Connection.PlatformConnectionSource.PlatformConnectionSource.of({
      registrations: Stream.concat(
        Stream.succeed(undefined),
        Stream.tick(`${pollMs} millis`),
      ).pipe(Stream.mapEffect(() => readRegistrations)),
    }),
  );
}

export function makeNodeConnectionPlatformLayer(
  options: LocalPlatformConnectionOptions = {},
) {
  return Layer.mergeAll(
    layerConnectivity,
    layerWakeups,
    layerCapabilities,
    layerDisabledRelay,
    makeLocalPlatformConnectionSourceLayer(options),
  );
}

export const layer = makeNodeConnectionPlatformLayer();

export const TUI_LONG_BACKGROUND_AFTER_MS = 10_000;

export type TuiApplicationActiveWakeup = Extract<
  T3Connection.Wakeups.ConnectionWakeup,
  "application-active-probe" | "application-active-long"
>;

/** Portable classifier ported from the mobile wakeups implementation. */
export function resolveApplicationActiveWakeup(input: {
  readonly nativeBackgroundDurationMs: number | undefined;
  readonly fallbackBackgroundedAtMs: number | null;
  readonly nowMs: number;
}): TuiApplicationActiveWakeup | null {
  if (
    input.nativeBackgroundDurationMs !== undefined &&
    Number.isFinite(input.nativeBackgroundDurationMs) &&
    input.nativeBackgroundDurationMs >= 0
  ) {
    return input.nativeBackgroundDurationMs >= TUI_LONG_BACKGROUND_AFTER_MS
      ? "application-active-long"
      : "application-active-probe";
  }
  if (input.fallbackBackgroundedAtMs === null) return null;
  return input.nowMs - input.fallbackBackgroundedAtMs >= TUI_LONG_BACKGROUND_AFTER_MS
    ? "application-active-long"
    : "application-active-probe";
}
