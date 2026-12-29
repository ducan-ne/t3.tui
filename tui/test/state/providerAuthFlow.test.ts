/** The derived flags, descriptions and terminal-output rules of the provider sign-in flow, as the web components compute them inline. */
import { describe, expect, test } from "bun:test";

import {
  chunkTerminalResponse,
  managedCodexStatus,
  providerAuthStatus,
  providerSignInLabel,
  readProviderAuthCallbackMode,
  terminalOutputUpdate,
  type ProviderAuthView,
} from "../../src/state/providerAuthFlow.ts";
import type { ProviderAuthState, ServerProvider } from "../../src/t3-bridge/index.ts";

const provider = (overrides: Record<string, unknown> = {}) =>
  ({
    instanceId: "p",
    driver: "claudeAgent",
    enabled: true,
    installed: true,
    auth: { status: "unauthenticated" },
    setup: { canAuthenticate: true, canInstall: false },
    ...overrides,
  }) as unknown as ServerProvider;
const auth = (overrides: Record<string, unknown> = {}) =>
  ({ instanceId: "p", phase: "idle", flowId: null, authorizationUrl: null, expiresAt: null, message: null, ...overrides }) as unknown as ProviderAuthState;
const status = (p: ServerProvider, a: ProviderAuthState | null, extra: Partial<Parameters<typeof providerAuthStatus>[0]> = {}) =>
  providerAuthStatus({ provider: p, auth: a, queryError: null, environment: "Laptop", readOnly: false, pending: false, ...extra });

describe("generic sign-in status", () => {
  test("describes each phase of the flow", () => {
    expect(status(provider(), auth()).description).toBe("Sign in to use it on Laptop.");
    // With one environment there is no place to name.
    expect(status(provider(), auth(), { environment: null }).description).toBe("Sign in to use it here.");
    expect(status(provider(), auth({ phase: "starting" })).description).toBe("Starting sign-in…");
    expect(status(provider(), auth({ phase: "starting", message: "Launching CLI" })).description).toBe("Launching CLI");
    expect(status(provider(), auth({ phase: "waiting" })).description).toBe("Waiting for you to finish in your browser…");
    expect(status(provider(), auth({ phase: "verifying" })).description).toBe("Checking your account…");
    expect(status(provider(), auth({ phase: "waiting", interaction: { type: "terminal", id: "i", output: "" } })).description).toBe(
      "Complete sign-in in the terminal below.",
    );
    expect(status(provider(), auth({ phase: "waiting", interaction: { type: "credentials", id: "i", fields: [] } })).description).toBe(
      "Enter your credentials below.",
    );
    expect(status(provider({ auth: { status: "authenticated" } }), auth()).description).toBe("Signed in.");
  });

  test("credential providers connect instead of signing in", () => {
    const keyed = provider({ driver: "antigravity", auth: { status: "unauthenticated", type: "gemini-api-key" } });
    const result = status(keyed, auth());
    expect(result.usesCredentials).toBe(true);
    expect(result.description).toBe("Not connected.");
    expect(providerSignInLabel(result, auth())).toBe("Connect");
    expect(providerSignInLabel(result, auth({ phase: "failed" }))).toBe("Retry connection");
    expect(status(keyed, auth({ phase: "starting" })).description).toBe("Connecting…");
    expect(status(keyed, auth({ phase: "verifying" })).description).toBe("Checking credentials and loading models…");
  });

  test("sign-in button labels", () => {
    const plain = status(provider(), auth());
    expect(providerSignInLabel(plain, auth())).toBe("Sign in");
    expect(providerSignInLabel(plain, auth({ phase: "cancelled" }))).toBe("Retry sign-in");
    expect(providerSignInLabel(status(provider({ auth: { status: "authenticated" } }), auth()), auth())).toBe("Switch account");
  });

  test("unknown auth counts as signed in once a flow succeeded", () => {
    expect(status(provider({ auth: { status: "unknown" } }), auth({ phase: "succeeded" })).signedIn).toBe(true);
    expect(status(provider({ auth: { status: "unknown" } }), auth()).signedIn).toBe(false);
  });

  test("a provider that advertises no sign-in needs external setup", () => {
    expect(status(provider({ setup: { canAuthenticate: false, canInstall: false } }), auth()).needsExternalSetup).toBe(true);
    const registry = provider({ driver: "acpRegistry" });
    expect(status(registry, auth({ methods: [] })).needsExternalSetup).toBe(true);
    expect(status(registry, auth()).isDiscovering).toBe(true);
    expect(status(registry, auth()).description).toBe("Checking how to sign in…");
    expect(status(registry, auth()).disabled).toBe(true);
  });

  test("controls are disabled while read-only, pending or unable to read the state", () => {
    expect(status(provider(), auth(), { readOnly: true }).disabled).toBe(true);
    expect(status(provider(), auth(), { pending: true }).disabled).toBe(true);
    expect(status(provider(), auth(), { queryError: "x" }).disabled).toBe(true);
    expect(status(provider(), auth()).disabled).toBe(false);
  });

  test("the link comes from the interaction, else from the flow", () => {
    expect(status(provider(), auth({ phase: "waiting", authorizationUrl: "https://a.example/" })).url).toBe("https://a.example/");
    expect(
      status(
        provider(),
        auth({ phase: "waiting", authorizationUrl: "https://a.example/", interaction: { type: "browser", id: "i", url: "https://b.example/", requiresConsent: false } }),
      ).url,
    ).toBe("https://b.example/");
    expect(status(provider(), auth({ phase: "waiting", interaction: { type: "terminal", id: "i", output: "" } })).url).toBeNull();
  });
});

describe("managed Codex status", () => {
  const view = (overrides: Partial<ProviderAuthView> = {}): ProviderAuthView => ({
    environmentId: "e",
    instanceId: "p",
    provider: provider({ driver: "codex" }),
    managedCodex: true,
    readOnly: false,
    callbackMode: "server",
    auth: auth(),
    authError: null,
    install: null,
    installError: null,
    pending: false,
    error: null,
    awaitingSignIn: false,
    requestedMethodId: "chatgpt",
    startingAutomatically: false,
    ...overrides,
  });
  const install = (overrides: Record<string, unknown> = {}) =>
    ({ operationId: "op", phase: "idle", downloadedBytes: 0, totalBytes: null, version: "1.0.0", installedVersion: "1.0.0", source: "managed", ...overrides }) as never;

  test("an idle account invites a ChatGPT connection", () => {
    const result = managedCodexStatus(view({ install: install() }));
    expect(result.description).toBe("Use your ChatGPT subscription.");
    expect(result.installed).toBe(true);
    expect(result.authActive).toBe(false);
    expect(result.busy).toBe(false);
    expect(result.unavailable).toBe(false);
  });

  test("an update is available when a managed runtime lags the published version", () => {
    expect(managedCodexStatus(view({ install: install({ version: "2.0.0" }) })).updateAvailable).toBe(true);
    expect(managedCodexStatus(view({ install: install({ version: "2.0.0", source: "local" }) })).updateAvailable).toBe(false);
    expect(managedCodexStatus(view({ install: install({ installedVersion: null }) })).updateAvailable).toBe(false);
  });

  test("a sign-in this client started stays in progress until it settles", () => {
    expect(managedCodexStatus(view({ awaitingSignIn: true, auth: null })).authInProgress).toBe(true);
    expect(managedCodexStatus(view({ awaitingSignIn: true, auth: auth({ phase: "succeeded" }) })).description).toBe("Finishing sign-in...");
    expect(managedCodexStatus(view({ awaitingSignIn: true, auth: auth({ phase: "waiting" }) })).authActive).toBe(true);
    expect(managedCodexStatus(view({ awaitingSignIn: false, auth: auth({ phase: "waiting" }) })).description).toBe("Finish signing in in your browser.");
  });

  test("a setup the session was opened to run counts as signing in until it starts, but does not make the card busy (web's startingAutomatically)", () => {
    const starting = managedCodexStatus(view({ startingAutomatically: true, install: install() }));
    expect(starting.authActive).toBe(true);
    expect(starting.busy).toBe(false);
    expect(managedCodexStatus(view({ install: install() })).authActive).toBe(false);
  });

  test("describes a requested account, a connected account and an install", () => {
    const methods = [{ id: "chatgpt-profile:a", name: "n", description: null, type: "agent", accountEmail: "me@example.com" }];
    expect(managedCodexStatus(view({ requestedMethodId: "chatgpt-profile:a", auth: auth({ phase: "waiting", methods }) })).description).toBe("Continue as me@example.com on OpenAI.");
    expect(managedCodexStatus(view({ auth: auth({ methods: [{ ...methods[0]!, id: "chatgpt" }] }) })).description).toBe("Previously signed in as me@example.com.");
    expect(managedCodexStatus(view()).description).toBe("Use your ChatGPT subscription.");
    expect(managedCodexStatus(view(), "Laptop").description).toBe("Sign in to use it on Laptop.");
    expect(managedCodexStatus(view({ provider: provider({ driver: "codex", displayName: "Codex", enabled: false }) }), "Laptop").description).toBe("Turn on Codex to sign in.");
    expect(managedCodexStatus(view({ provider: provider({ auth: { status: "authenticated", email: " me@example.com " } }) })).description).toBe("Signed in as me@example.com.");
    expect(managedCodexStatus(view({ provider: provider({ auth: { status: "authenticated" } }) })).description).toBe("Signed in with ChatGPT.");
    expect(managedCodexStatus(view({ install: install({ phase: "downloading", downloadedBytes: 1_500_000, totalBytes: 3_000_000 }) })).description).toBe("Downloading 1.5 of 3.0 MB.");
    expect(managedCodexStatus(view({ install: install({ phase: "downloading", downloadedBytes: 1_500_000 }) })).description).toBe("Downloading 1.5 MB.");
    expect(managedCodexStatus(view({ install: install({ phase: "extracting" }) })).description).toBe("Installing Codex.");
    expect(managedCodexStatus(view({ install: install({ phase: "verifying" }) })).description).toBe("Checking Codex.");
  });

  test("setup is unavailable while read-only, disabled, pending or unreadable", () => {
    for (const overrides of [
      { readOnly: true },
      { provider: provider({ enabled: false }) },
      { pending: true },
      { authError: "x" },
      { installError: "x" },
    ] as Array<Partial<ProviderAuthView>>) {
      expect(managedCodexStatus(view(overrides)).unavailable).toBe(true);
    }
  });
});

describe("sign-in terminal output", () => {
  test("appends the tail the emulator has not seen", () => {
    expect(terminalOutputUpdate(0, "abc", undefined)).toEqual({ kind: "append", chunk: "abc", written: 3 });
    expect(terminalOutputUpdate(3, "abcdef", 6)).toEqual({ kind: "append", chunk: "def", written: 6 });
  });
  test("resets when the output was trimmed or restarted", () => {
    expect(terminalOutputUpdate(10, "xyz", 3)).toEqual({ kind: "reset", output: "xyz", written: 3 });
    expect(terminalOutputUpdate(0, "ab", 50)).toEqual({ kind: "reset", output: "ab", written: 50 });
  });
  test("does nothing when it is up to date", () => {
    expect(terminalOutputUpdate(3, "abc", undefined)).toEqual({ kind: "none", written: 3 });
  });
  test("responses are cut into chunks of 4096 and an empty one still goes out", () => {
    expect(chunkTerminalResponse({ type: "terminal", data: "x".repeat(9_000) }).map((chunk) => chunk.data.length)).toEqual([4_096, 4_096, 808]);
    expect(chunkTerminalResponse({ type: "terminal", data: "", size: { cols: 80, rows: 24 } })).toEqual([{ type: "terminal", data: "", size: { cols: 80, rows: 24 } }]);
  });
});

describe("callback mode", () => {
  test("is server only for a direct loopback connection", () => {
    const local = { httpBaseUrl: "http://localhost:3773", target: { _tag: "DirectConnectionTarget" } };
    expect(readProviderAuthCallbackMode(local)).toBe("server");
    expect(readProviderAuthCallbackMode({ ...local, httpBaseUrl: "https://devbox.example.com" })).toBe("client");
    expect(readProviderAuthCallbackMode({ ...local, target: { _tag: "SshConnectionTarget" } })).toBe("client");
    expect(readProviderAuthCallbackMode(null)).toBe("client");
  });
});
