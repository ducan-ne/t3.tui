/**
 * Provider sign-in through the live store: the exact RPC payloads of web's ProviderAuthenticationSection
 * and CodexSetupSection, and the flow semantics around them. Commands and atoms of `liveServices.server`
 * are replaced by recorders (pattern of liveProviderCatalogsAndHistory.test.ts).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { managedCodexStatus } from "../../src/state/providerAuthFlow.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { DEFAULT_SERVER_SETTINGS, type ProviderAuthState, type ProviderInstallState, type ServerProvider } from "../../src/t3-bridge/index.ts";
import type { UiHarness } from "../ui/testUtils.ts";
import { createUiTestApp, screenText } from "../ui/testUtils.ts";

const ENV = "env-a";

function isolatedStore(onOpenExternalUrl?: (url: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "t3-provider-auth-test-"));
  const previousHome = process.env.T3_HOME;
  const previousConfig = process.env.T3_TUI_CONFIG_DIR;
  const home = join(root, "home");
  const configDir = join(root, "tui-config");
  process.env.T3_HOME = home;
  process.env.T3_TUI_CONFIG_DIR = configDir;
  const store = createLiveTuiStore({
    argv: [],
    env: { T3_HOME: home, T3_TUI_CONFIG_DIR: configDir },
    configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
    ...(onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl }),
  });
  return {
    store,
    cleanup() {
      store.dispose();
      if (previousHome === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = previousHome;
      if (previousConfig === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previousConfig;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function authState(overrides: Partial<ProviderAuthState> = {}): ProviderAuthState {
  return {
    instanceId: "claude-main",
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    ...overrides,
  } as ProviderAuthState;
}

function installState(overrides: Partial<ProviderInstallState> = {}): ProviderInstallState {
  return {
    driver: "codex",
    instanceId: "codex-main",
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  } as unknown as ProviderInstallState;
}

function provider(overrides: Record<string, unknown> = {}): ServerProvider {
  return {
    instanceId: "claude-main",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: false },
    ...overrides,
  } as unknown as ServerProvider;
}

interface FixtureOptions {
  readonly instanceId?: string;
  readonly provider?: ServerProvider;
  readonly auth?: ProviderAuthState;
  readonly install?: ProviderInstallState;
  readonly settingsConfig?: unknown;
  readonly scopes?: readonly string[];
  readonly httpBaseUrl?: string;
  readonly targetTag?: string;
  readonly onOpenExternalUrl?: (url: string) => void;
  /** What each recorded command resolves with. */
  readonly results?: Record<string, unknown | ((request: unknown) => Effect.Effect<unknown, unknown>)>;
}

function fixture(options: FixtureOptions = {}) {
  const { store, cleanup } = isolatedStore(options.onOpenExternalUrl);
  const services = store.liveServices!;
  const instanceId = options.instanceId ?? "claude-main";
  const authAtom = Atom.make<AsyncResult.AsyncResult<ProviderAuthState, unknown>>(
    AsyncResult.success(options.auth ?? authState({ instanceId } as never)),
  );
  const installAtom = Atom.make<AsyncResult.AsyncResult<ProviderInstallState, unknown>>(
    AsyncResult.success(options.install ?? installState({ instanceId } as never)),
  );
  const providerAtom = Atom.make<readonly ServerProvider[] | null>([options.provider ?? provider({ instanceId })]);
  const settingsAtom = Atom.make({
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: { driver: options.provider?.driver ?? "claudeAgent", config: options.settingsConfig } },
  } as never);
  const subscriptions: unknown[] = [];
  Reflect.set(services.server, "providerAuthState", (input: unknown) => {
    subscriptions.push(["auth", input]);
    return authAtom;
  });
  Reflect.set(services.server, "providerInstallState", (input: unknown) => {
    subscriptions.push(["install", input]);
    return installAtom;
  });
  Reflect.set(services.server, "providersValueAtom", () => providerAtom);
  Reflect.set(services.server, "settingsValueAtom", () => settingsAtom);
  Reflect.set(services.session, "sessionStateAtom", () =>
    Atom.make(AsyncResult.success({ authenticated: true, permissions: options.scopes ?? ["providers:manage"] })),
  );
  Reflect.set(services.session, "preparedConnectionValueAtom", () =>
    Atom.make(
      Option.some({
        httpBaseUrl: options.httpBaseUrl ?? "http://127.0.0.1:3773",
        target: { _tag: options.targetTag ?? "DirectConnectionTarget" },
      }),
    ),
  );
  const calls: Array<readonly [string, unknown]> = [];
  for (const name of [
    "startProviderAuth",
    "respondProviderAuth",
    "completeProviderAuth",
    "cancelProviderAuth",
    "logoutProviderAuth",
    "removeProviderAuthMethod",
    "startProviderInstall",
    "cancelProviderInstall",
    "refreshProviders",
  ]) {
    Reflect.set(services.server, name, {
      run: (_registry: unknown, request: unknown) => {
        calls.push([name, request]);
        const result = options.results?.[name];
        if (typeof result === "function") return (result as (request: unknown) => Effect.Effect<unknown, unknown>)(request);
        return Effect.succeed(result ?? authState({ instanceId } as never));
      },
    });
  }
  const open = () => store.actions.openProviderAuth?.(instanceId, ENV);
  return {
    store,
    cleanup,
    calls,
    subscriptions,
    authAtom,
    installAtom,
    providerAtom,
    registry: store.registry,
    open,
    view: () => store.getState().providerAuth ?? null,
    actions: () => store.actions.providerAuth!,
    callsOf: (name: string) => calls.filter(([called]) => called === name).map(([, request]) => request),
  };
}

function waitingFlow(overrides: Partial<ProviderAuthState> = {}): ProviderAuthState {
  return authState({
    phase: "waiting",
    flowId: "flow-1",
    authorizationUrl: "https://claude.ai/oauth/authorize?code_challenge=abc",
    ...overrides,
  } as never);
}

describe("provider sign-in runtime", () => {
  test("opening the dialog subscribes to provider.auth.subscribe with the instance and publishes the live state", () => {
    const f = fixture();
    try {
      f.open();
      expect(f.subscriptions).toContainEqual(["auth", { environmentId: ENV, input: { instanceId: "claude-main" } }]);
      expect(f.store.getState().modal).toEqual({ kind: "provider-auth", environmentId: ENV, instanceId: "claude-main" });
      expect(f.view()).toMatchObject({
        environmentId: ENV,
        instanceId: "claude-main",
        readOnly: false,
        managedCodex: false,
        pending: false,
        error: null,
        auth: { phase: "idle" },
        provider: { instanceId: "claude-main" },
        callbackMode: "server",
      });
      f.registry.set(f.authAtom, AsyncResult.success(waitingFlow()));
      f.store.actions.setModal({ kind: "provider-auth", environmentId: ENV, instanceId: "claude-main" });
      expect(f.view()?.auth).toMatchObject({ phase: "waiting", flowId: "flow-1" });
    } finally {
      f.cleanup();
    }
  });

  test("a failed subscription is shown as the query error", () => {
    const f = fixture();
    try {
      f.registry.set(f.authAtom, AsyncResult.fail(new Error("provider is offline")));
      f.open();
      expect(f.view()).toMatchObject({ auth: null, authError: "provider is offline" });
    } finally {
      f.cleanup();
    }
  });

  test("closing the dialog drops the sign-in session", () => {
    const f = fixture();
    try {
      f.open();
      expect(f.view()).not.toBeNull();
      f.store.actions.setModal({ kind: "none" });
      expect(f.view()).toBeNull();
      expect(f.store.getState().providerAuth).toBeNull();
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.start sends {instanceId, callbackMode:'server'} for a local server and no method by default", async () => {
    const f = fixture();
    try {
      f.open();
      expect(await f.actions().signIn()).toBe(true);
      expect(f.callsOf("startProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "claude-main", callbackMode: "server" } }]);
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.start sends the selected method only when the instance advertises it", async () => {
    const f = fixture({
      auth: authState({
        methods: [
          { id: "claudeai", name: "Claude account", description: null, type: "agent" },
          { id: "console", name: "Console", description: null, type: "agent" },
        ],
      } as never),
    });
    try {
      f.open();
      await f.actions().signIn("console");
      await f.actions().signIn("unknown-method");
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "claude-main", callbackMode: "server", methodId: "console" } },
        { environmentId: ENV, input: { instanceId: "claude-main", callbackMode: "server" } },
      ]);
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.start uses callbackMode 'client' for a remote server and for an ssh tunnel", async () => {
    for (const connection of [
      { httpBaseUrl: "https://devbox.example.com", targetTag: "DirectConnectionTarget" },
      { httpBaseUrl: "http://127.0.0.1:41000", targetTag: "SshConnectionTarget" },
    ]) {
      const f = fixture(connection);
      try {
        f.open();
        await f.actions().signIn();
        expect(f.callsOf("startProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "claude-main", callbackMode: "client" } }]);
      } finally {
        f.cleanup();
      }
    }
  });

  test("the view says a remote server needs the callback pasted by hand", () => {
    const f = fixture({ httpBaseUrl: "https://devbox.example.com" });
    try {
      f.open();
      expect(f.view()?.callbackMode).toBe("client");
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.complete sends {instanceId, flowId, callbackUrl} for the current flow", async () => {
    const f = fixture({ auth: waitingFlow() });
    try {
      f.open();
      expect(await f.actions().complete("http://localhost:1455/auth/callback?code=abc&state=xyz")).toBe(true);
      expect(f.callsOf("completeProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "claude-main", flowId: "flow-1", callbackUrl: "http://localhost:1455/auth/callback?code=abc&state=xyz" } },
      ]);
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.cancel sends {instanceId, flowId}; without a flow nothing is sent", async () => {
    const f = fixture({ auth: waitingFlow() });
    try {
      f.open();
      expect(await f.actions().cancel()).toBe(true);
      expect(f.callsOf("cancelProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "claude-main", flowId: "flow-1" } }]);
      f.registry.set(f.authAtom, AsyncResult.success(authState()));
      expect(await f.actions().cancel()).toBe(false);
      expect(f.callsOf("cancelProviderAuth")).toHaveLength(1);
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.logout sends {instanceId}", async () => {
    const f = fixture({ provider: provider({ auth: { status: "authenticated" } }) });
    try {
      f.open();
      expect(await f.actions().logout()).toBe(true);
      expect(f.callsOf("logoutProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "claude-main" } }]);
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.respond sends the credentials the provider asked for", async () => {
    const f = fixture({
      auth: waitingFlow({
        authorizationUrl: null,
        interaction: {
          type: "credentials",
          id: "interaction-7",
          fields: [
            { name: "apiKey", label: "API key", secret: true },
            { name: "project", label: "Project", secret: false },
          ],
        },
      }),
    });
    try {
      f.open();
      expect(await f.actions().respond({ type: "credentials", values: { apiKey: "sk-test", project: "demo" } })).toBe(true);
      expect(f.callsOf("respondProviderAuth")).toEqual([
        {
          environmentId: ENV,
          input: {
            instanceId: "claude-main",
            flowId: "flow-1",
            interactionId: "interaction-7",
            response: { type: "credentials", values: { apiKey: "sk-test", project: "demo" } },
          },
        },
      ]);
    } finally {
      f.cleanup();
    }
  });

  test("provider.auth.respond carries terminal input in order, in chunks of at most 4096 units", async () => {
    const f = fixture({
      auth: waitingFlow({
        authorizationUrl: null,
        interaction: { type: "terminal", id: "interaction-t", output: "Paste code: " },
      }),
    });
    try {
      f.open();
      f.actions().sendTerminal({ type: "terminal", data: "a".repeat(4_096) + "b".repeat(10) });
      f.actions().sendTerminal({ type: "terminal", data: "", size: { cols: 80, rows: 24 } });
      await Bun.sleep(10);
      const responses = f.callsOf("respondProviderAuth").map((request) => (request as { input: { response: { type: string; data: string; size?: unknown } } }).input);
      expect(responses.map((input) => input.response.data.length)).toEqual([4_096, 10, 0]);
      expect(responses[2]!.response).toEqual({ type: "terminal", data: "", size: { cols: 80, rows: 24 } });
      expect(f.callsOf("respondProviderAuth")[0]).toMatchObject({
        environmentId: ENV,
        input: { instanceId: "claude-main", flowId: "flow-1", interactionId: "interaction-t", response: { type: "terminal" } },
      });
    } finally {
      f.cleanup();
    }
  });

  test("a failed terminal send clears the queue and reports the terminal as unavailable", async () => {
    const f = fixture({
      auth: waitingFlow({ authorizationUrl: null, interaction: { type: "terminal", id: "interaction-t", output: "" } }),
      results: { respondProviderAuth: () => Effect.fail(new Error("gone")) },
    });
    try {
      f.open();
      f.actions().sendTerminal({ type: "terminal", data: "x" });
      f.actions().sendTerminal({ type: "terminal", data: "y" });
      await Bun.sleep(10);
      expect(f.callsOf("respondProviderAuth")).toHaveLength(1);
      expect(f.view()?.error).toBe("The provider sign-in terminal is no longer available.");
    } finally {
      f.cleanup();
    }
  });

  test("Open browser accepts a consent request first, then opens the link", async () => {
    const opened: string[] = [];
    const f = fixture({
      onOpenExternalUrl: (url) => opened.push(url),
      auth: waitingFlow({
        interaction: { type: "browser", id: "interaction-b", url: "https://claude.ai/oauth/authorize?x=1", requiresConsent: true, acceptsCallback: true },
      }),
    });
    try {
      f.open();
      expect(await f.actions().openBrowser()).toBe(true);
      expect(f.callsOf("respondProviderAuth")).toEqual([
        {
          environmentId: ENV,
          input: { instanceId: "claude-main", flowId: "flow-1", interactionId: "interaction-b", response: { type: "browser", action: "accept" } },
        },
      ]);
      expect(opened).toEqual(["https://claude.ai/oauth/authorize?x=1"]);
    } finally {
      f.cleanup();
    }
  });

  test("Open browser skips consent when the interaction needs none, and opens the flow's authorization url", async () => {
    const opened: string[] = [];
    const f = fixture({ onOpenExternalUrl: (url) => opened.push(url), auth: waitingFlow() });
    try {
      f.open();
      await f.actions().openBrowser();
      expect(f.callsOf("respondProviderAuth")).toEqual([]);
      expect(opened).toEqual(["https://claude.ai/oauth/authorize?code_challenge=abc"]);
    } finally {
      f.cleanup();
    }
  });

  test("Open browser refuses a link that is not http(s) and says so", async () => {
    const opened: string[] = [];
    const f = fixture({
      onOpenExternalUrl: (url) => opened.push(url),
      auth: waitingFlow({ authorizationUrl: null, interaction: { type: "deviceCode", id: "interaction-d", url: "https://device.example/", userCode: "ABCD" } }),
    });
    try {
      f.open();
      // The contract only accepts http(s) urls; a hostile server value must still not reach the opener.
      f.registry.set(f.authAtom, AsyncResult.success(waitingFlow({ authorizationUrl: "javascript:alert(1)" as never })));
      expect(await f.actions().openBrowser()).toBe(false);
      expect(opened).toEqual([]);
      expect(f.view()?.error).toBe("This sign-in link is not a web address, so it was not opened.");
    } finally {
      f.cleanup();
    }
  });

  test("Copy link copies the sign-in link, then accepts a consent request", async () => {
    const f = fixture({
      auth: waitingFlow({
        interaction: { type: "browser", id: "interaction-b", url: "https://claude.ai/oauth/authorize?x=1", requiresConsent: true },
      }),
    });
    try {
      const copied: Array<readonly [string, string | undefined]> = [];
      const original = f.store.actions.copyToClipboard;
      f.store.actions.copyToClipboard = (text, label) => {
        copied.push([text, label]);
      };
      f.open();
      expect(await f.actions().copyLink()).toBe(true);
      expect(copied).toEqual([["https://claude.ai/oauth/authorize?x=1", "sign-in link"]]);
      expect(f.callsOf("respondProviderAuth")).toHaveLength(1);
      f.store.actions.copyToClipboard = original;
    } finally {
      f.cleanup();
    }
  });

  test("a failed command shows the error's message under the flow, and an unknown failure the generic text", async () => {
    const f = fixture({ results: { startProviderAuth: () => Effect.fail(new Error("Claude CLI is not installed.")) } });
    try {
      f.open();
      expect(await f.actions().signIn()).toBe(false);
      expect(f.view()).toMatchObject({ error: "Claude CLI is not installed.", pending: false });
      Reflect.set(f.store.liveServices!.server, "startProviderAuth", { run: () => Effect.fail("boom") });
      await f.actions().signIn();
      expect(f.view()?.error).toBe("Provider sign-in failed. Try again.");
    } finally {
      f.cleanup();
    }
  });

  test("a session without providers:manage is read-only and sends nothing", async () => {
    const f = fixture({ auth: waitingFlow(), scopes: ["settings:write"] });
    try {
      f.open();
      expect(f.view()?.readOnly).toBe(true);
      expect(await f.actions().signIn()).toBe(false);
      expect(await f.actions().cancel()).toBe(false);
      expect(await f.actions().logout()).toBe(false);
      expect(f.calls).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  test("Retry setup status reads the auth state again", () => {
    const f = fixture();
    try {
      let reads = 0;
      const counted = Atom.make((): AsyncResult.AsyncResult<ProviderAuthState, unknown> => {
        reads += 1;
        return AsyncResult.fail(new Error("stream dropped"));
      });
      Reflect.set(f.store.liveServices!.server, "providerAuthState", () => counted);
      f.open();
      expect(f.view()?.authError).toBe("stream dropped");
      const before = reads;
      f.actions().retryStatus();
      expect(reads).toBeGreaterThan(before);
    } finally {
      f.cleanup();
    }
  });
});

describe("managed Codex sign-in runtime", () => {
  const codex = (overrides: Record<string, unknown> = {}) =>
    provider({ instanceId: "codex-main", driver: "codex", displayName: "Codex", ...overrides });
  // CodexManagedProvider always reports `setup: { canAuthenticate: true, canInstall: true }`.
  const managed = (extra: Partial<FixtureOptions> = {}): FixtureOptions => ({
    instanceId: "codex-main",
    provider: codex({ setup: { canAuthenticate: true, canInstall: true } }),
    settingsConfig: { setupMode: "managed" },
    auth: authState({ instanceId: "codex-main" } as never),
    install: installState({ instanceId: "codex-main", installedVersion: "0.1.0", version: "0.1.0", source: "managed" } as never),
    ...extra,
  });

  test("a codex instance in managed setup mode publishes the managed view and watches its install state", () => {
    const f = fixture(managed());
    try {
      f.open();
      expect(f.view()).toMatchObject({ managedCodex: true, install: { installedVersion: "0.1.0" } });
      expect(f.subscriptions).toContainEqual(["install", { environmentId: ENV, input: { instanceId: "codex-main" } }]);
    } finally {
      f.cleanup();
    }
  });

  test("Continue with ChatGPT signs in with methodId 'chatgpt' and opens the authorization page once the flow waits", async () => {
    const opened: string[] = [];
    const f = fixture({
      ...managed(),
      onOpenExternalUrl: (url) => opened.push(url),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-9" } as never) },
    });
    try {
      f.open();
      const done = f.actions().setupCodex();
      await Bun.sleep(5);
      expect(f.callsOf("startProviderInstall")).toEqual([]);
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt", callbackMode: "server" } },
      ]);
      expect(opened).toEqual([]);
      f.registry.set(
        f.authAtom,
        AsyncResult.success(authState({ instanceId: "codex-main", phase: "waiting", flowId: "flow-9", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=1" } as never)),
      );
      expect(await done).toBe(true);
      expect(opened).toEqual(["https://auth.openai.com/oauth/authorize?s=1"]);
      expect(f.view()?.awaitingSignIn).toBe(true);
    } finally {
      f.cleanup();
    }
  });

  test("Continue with ChatGPT installs the runtime first and signs in once the install settles", async () => {
    const opened: string[] = [];
    const f = fixture({
      ...managed(),
      install: installState({ instanceId: "codex-main" } as never),
      onOpenExternalUrl: (url) => opened.push(url),
      results: {
        startProviderInstall: installState({ instanceId: "codex-main", operationId: "op-1", phase: "downloading", version: "0.2.0" } as never),
        startProviderAuth: authState({
          instanceId: "codex-main",
          phase: "waiting",
          flowId: "flow-2",
          authorizationUrl: "https://auth.openai.com/oauth/authorize?s=2",
        } as never),
      },
    });
    try {
      f.open();
      const done = f.actions().setupCodex();
      await Bun.sleep(5);
      expect(f.callsOf("startProviderInstall")).toEqual([{ environmentId: ENV, input: { instanceId: "codex-main" } }]);
      expect(f.callsOf("startProviderAuth")).toEqual([]);
      f.registry.set(
        f.installAtom,
        AsyncResult.success(installState({ instanceId: "codex-main", operationId: "op-1", phase: "succeeded", version: "0.2.0", installedVersion: "0.2.0" } as never)),
      );
      expect(await done).toBe(true);
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt", callbackMode: "server" } },
      ]);
      expect(opened).toEqual(["https://auth.openai.com/oauth/authorize?s=2"]);
    } finally {
      f.cleanup();
    }
  });

  test("a failed install never starts the sign-in", async () => {
    const f = fixture({
      ...managed(),
      install: installState({ instanceId: "codex-main" } as never),
      results: { startProviderInstall: installState({ instanceId: "codex-main", operationId: "op-1", phase: "failed", message: "disk full" } as never) },
    });
    try {
      f.open();
      expect(await f.actions().setupCodex()).toBe(false);
      expect(f.callsOf("startProviderAuth")).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  test("for a remote server the sign-in uses callbackMode 'client' and leaves opening the page to the user", async () => {
    const opened: string[] = [];
    const f = fixture({
      ...managed(),
      httpBaseUrl: "https://devbox.example.com",
      onOpenExternalUrl: (url) => opened.push(url),
      results: {
        startProviderAuth: authState({ instanceId: "codex-main", phase: "waiting", flowId: "flow-3", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=3" } as never),
      },
    });
    try {
      f.open();
      await f.actions().setupCodex();
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt", callbackMode: "client" } },
      ]);
      expect(opened).toEqual([]);
      f.registry.set(
        f.authAtom,
        AsyncResult.success(authState({ instanceId: "codex-main", phase: "waiting", flowId: "flow-3", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=3" } as never)),
      );
      expect(await f.actions().openCodexPage()).toBe(true);
      expect(opened).toEqual(["https://auth.openai.com/oauth/authorize?s=3"]);
    } finally {
      f.cleanup();
    }
  });

  test("Use a different account and a saved account start the sign-in with their method ids", async () => {
    const f = fixture({
      ...managed(),
      auth: authState({
        instanceId: "codex-main",
        methods: [{ id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com", canRemove: true }],
      } as never),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-4" } as never) },
    });
    try {
      f.open();
      void f.actions().setupCodex("chatgpt-change-account");
      await Bun.sleep(5);
      f.registry.set(f.authAtom, AsyncResult.success(authState({ instanceId: "codex-main", phase: "cancelled", flowId: "flow-4" } as never)));
      await Bun.sleep(5);
      void f.actions().setupCodex("chatgpt-profile:abc");
      await Bun.sleep(5);
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt-change-account", callbackMode: "server" } },
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt-profile:abc", callbackMode: "server" } },
      ]);
    } finally {
      f.cleanup();
    }
  });

  test("Cancel stops the sign-in with {instanceId, flowId} and forgets the pending sign-in", async () => {
    const f = fixture({
      ...managed(),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-5" } as never) },
    });
    try {
      f.open();
      void f.actions().setupCodex();
      await Bun.sleep(5);
      f.registry.set(f.authAtom, AsyncResult.success(authState({ instanceId: "codex-main", phase: "waiting", flowId: "flow-5", authorizationUrl: "https://auth.openai.com/a" } as never)));
      await Bun.sleep(5);
      expect(f.view()?.awaitingSignIn).toBe(true);
      expect(await f.actions().cancel()).toBe(true);
      expect(f.callsOf("cancelProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "codex-main", flowId: "flow-5" } }]);
      expect(f.view()?.awaitingSignIn).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  test("Disconnect logs out with {instanceId}; Remove connection sends {instanceId, methodId}", async () => {
    const f = fixture(managed({ provider: codex({ auth: { status: "authenticated" } }) }));
    try {
      f.open();
      await f.actions().logout();
      await f.actions().removeMethod("chatgpt-profile:abc");
      expect(f.callsOf("logoutProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "codex-main" } }]);
      expect(f.callsOf("removeProviderAuthMethod")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt-profile:abc" } },
      ]);
    } finally {
      f.cleanup();
    }
  });

  test("a sign-in that succeeds asks the server to refresh the provider once", async () => {
    const f = fixture({
      ...managed(),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-6" } as never) },
    });
    try {
      f.open();
      void f.actions().setupCodex();
      await Bun.sleep(5);
      f.registry.set(f.authAtom, AsyncResult.success(authState({ instanceId: "codex-main", phase: "succeeded", flowId: "flow-6" } as never)));
      await Bun.sleep(5);
      f.registry.set(f.authAtom, AsyncResult.success(authState({ instanceId: "codex-main", phase: "succeeded", flowId: "flow-6", message: "ok" } as never)));
      await Bun.sleep(5);
      expect(f.callsOf("refreshProviders")).toEqual([{ environmentId: ENV, input: { instanceId: "codex-main" } }]);
    } finally {
      f.cleanup();
    }
  });

  test("Continue with ChatGPT is ignored while the provider is disabled or a command is running", async () => {
    const f = fixture(managed({ provider: codex({ enabled: false }) }));
    try {
      f.open();
      expect(await f.actions().setupCodex()).toBe(false);
      expect(f.calls).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  test("opened to set up (web's autoStart), the session runs setup once it knows the install state, and only once", async () => {
    const f = fixture({
      ...managed(),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-a" } as never) },
    });
    try {
      f.registry.set(f.installAtom, AsyncResult.initial(true));
      f.store.actions.openProviderAuth?.("codex-main", ENV, { returnTo: "settings", autoStart: {} });
      // Nothing starts before the install state is known; meanwhile the card reads as starting (web's `startingAutomatically`).
      expect(f.view()?.startingAutomatically).toBe(true);
      expect(managedCodexStatus(f.view()!).authActive).toBe(true);
      await Bun.sleep(5);
      expect(f.calls).toEqual([]);
      f.registry.set(
        f.installAtom,
        AsyncResult.success(installState({ instanceId: "codex-main", installedVersion: "0.1.0", version: "0.1.0", source: "managed" } as never)),
      );
      await Bun.sleep(5);
      expect(f.callsOf("startProviderInstall")).toEqual([]);
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt", callbackMode: "server" } },
      ]);
      expect(f.view()?.startingAutomatically).toBe(false);
      f.registry.set(f.authAtom, AsyncResult.success(authState({ instanceId: "codex-main", phase: "cancelled", flowId: "flow-a" } as never)));
      await Bun.sleep(5);
      expect(f.callsOf("startProviderAuth")).toHaveLength(1);
    } finally {
      f.cleanup();
    }
  });

  test("opened to set up a different account, the session signs in with 'chatgpt-change-account' and asks for that account", async () => {
    const f = fixture({
      ...managed(),
      auth: authState({
        instanceId: "codex-main",
        methods: [{ id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com" }],
      } as never),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-b" } as never) },
    });
    try {
      f.store.actions.openProviderAuth?.("codex-main", ENV, { returnTo: "settings", autoStart: { methodId: "chatgpt-change-account" } });
      await Bun.sleep(5);
      expect(f.store.getState().modal).toEqual({ kind: "provider-auth", environmentId: ENV, instanceId: "codex-main", returnTo: "settings" });
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt-change-account", callbackMode: "server" } },
      ]);
      expect(f.view()?.requestedMethodId).toBe("chatgpt-change-account");
    } finally {
      f.cleanup();
    }
  });

  test("opened on the account picker, the dialog starts nothing", async () => {
    const f = fixture(managed());
    try {
      f.store.actions.openProviderAuth?.("codex-main", ENV, { returnTo: "settings", accountPicker: true });
      await Bun.sleep(5);
      expect(f.store.getState().modal).toEqual({
        kind: "provider-auth",
        environmentId: ENV,
        instanceId: "codex-main",
        returnTo: "settings",
        accountPicker: true,
      });
      expect(f.view()?.startingAutomatically).toBe(false);
      expect(f.calls).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  test("the install state is watched once the provider arrives after the settings, as for an instance just created", () => {
    const f = fixture(managed());
    try {
      f.registry.set(f.providerAtom, []);
      f.open();
      expect(f.view()?.managedCodex).toBe(false);
      expect(f.subscriptions.filter((entry) => (entry as readonly unknown[])[0] === "install")).toEqual([]);
      f.registry.set(f.providerAtom, [codex({ setup: { canAuthenticate: true, canInstall: true } })]);
      expect(f.view()).toMatchObject({ managedCodex: true, install: { installedVersion: "0.1.0" } });
      expect(f.subscriptions).toContainEqual(["install", { environmentId: ENV, input: { instanceId: "codex-main" } }]);
    } finally {
      f.cleanup();
    }
  });

  test("the Add ChatGPT account step watches the new account's sign-in and starts it on its own", async () => {
    const f = fixture({
      ...managed(),
      results: { startProviderAuth: authState({ instanceId: "codex-main", phase: "starting", flowId: "flow-w" } as never) },
    });
    try {
      f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
      f.store.actions.addProviderWizard!.watchSignIn(ENV, "codex-main", { autoStart: {} });
      await Bun.sleep(5);
      expect(f.store.getState().addProviderSignIn).toEqual({ environmentId: ENV, instanceId: "codex-main" });
      expect(f.callsOf("startProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "codex-main", methodId: "chatgpt", callbackMode: "server" } },
      ]);
    } finally {
      f.cleanup();
    }
  });
});

describe("provider sign-in end to end", () => {
  test("the dialog drives the live store: sign in, follow the live flow, paste the callback", async () => {
    const opened: string[] = [];
    const f = fixture({ onOpenExternalUrl: (url) => opened.push(url), provider: provider({ driver: "cursor" }) });
    try {
      const live = { get state() { return f.store.getState(); }, actions: f.store.actions, calls: [] } as unknown as UiHarness;
      const app = createUiTestApp(live, { columns: 100, rows: 30, renderOptions: { onOpenExternalUrl: (url) => opened.push(url) } });
      f.store.subscribe(() => {
        app.frame.redraw();
        app.settle();
      });
      f.open();
      app.frame.redraw();
      app.settle();
      expect(screenText(app)).toContain("Sign in · Claude");
      expect(screenText(app)).toContain("[Sign in]");

      app.press("enter");
      await Bun.sleep(5);
      expect(f.callsOf("startProviderAuth")).toEqual([{ environmentId: ENV, input: { instanceId: "claude-main", callbackMode: "server" } }]);

      f.registry.set(f.authAtom, AsyncResult.success(waitingFlow()));
      await Bun.sleep(5);
      app.frame.redraw();
      app.settle();
      expect(screenText(app)).toContain("Link: https://claude.ai/oauth/authorize?code_challenge=abc");

      app.press("enter");
      await Bun.sleep(5);
      expect(opened).toEqual(["https://claude.ai/oauth/authorize?code_challenge=abc"]);

      app.press("down");
      app.type("http://localhost:1455/auth/callback?code=abc");
      app.press("enter");
      await Bun.sleep(5);
      expect(f.callsOf("completeProviderAuth")).toEqual([
        { environmentId: ENV, input: { instanceId: "claude-main", flowId: "flow-1", callbackUrl: "http://localhost:1455/auth/callback?code=abc" } },
      ]);

      app.press("escape");
      await Bun.sleep(5);
      expect(f.store.getState().modal).toEqual({ kind: "none" });
      expect(f.view()).toBeNull();
    } finally {
      f.cleanup();
    }
  });
});
