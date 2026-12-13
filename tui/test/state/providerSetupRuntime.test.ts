/**
 * The runtime's wiring of the Setup section: while Settings is open it watches the install and auth
 * state of the instances whose editor reads them, publishes that into `TuiAppState.providerSetup`, and
 * runs the page's commands with web's exact requests (liveServices atoms and commands are replaced by
 * recorders, as providerAuth.test.ts does).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { providerSetupKey } from "../../src/state/providerRuntimeInstall.ts";

const ENV = "env-a";

function isolatedStore(onOpenExternalUrl?: (url: string) => void) {
  const root = mkdtempSync(join(tmpdir(), "t3-provider-setup-test-"));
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

const install = (overrides: Record<string, unknown> = {}) => ({
  driver: "antigravity",
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: null,
  version: null,
  installedVersion: null,
  canRemove: false,
  message: null,
  ...overrides,
});

function fixture(onOpenExternalUrl?: (url: string) => void) {
  const { store, cleanup } = isolatedStore(onOpenExternalUrl);
  const services = store.liveServices!;
  const installAtom = Atom.make<AsyncResult.AsyncResult<unknown, unknown>>(AsyncResult.success(install()));
  const subscriptions: unknown[] = [];
  Reflect.set(services.catalog, "catalogValueAtom", Atom.make({ isReady: true, entries: new Map([[ENV, { enabled: true }]]) }));
  Reflect.set(services.server, "configValueAtom", () =>
    Atom.make({
      cwd: "/work",
      environment: { label: "env", serverVersion: "3.0.0", capabilities: {} },
      settings: { providerInstances: { antigravity: { driver: "antigravity" }, plain: { driver: "claudeAgent" } } },
      keybindings: [],
      issues: [],
      providers: [
        { instanceId: "antigravity", driver: "antigravity", enabled: true, installed: false, setup: { canAuthenticate: true, canInstall: true } },
        { instanceId: "plain", driver: "claudeAgent", enabled: true, installed: true, setup: { canAuthenticate: true, canInstall: false } },
      ],
    }),
  );
  Reflect.set(services.server, "providerInstallState", (input: unknown) => {
    subscriptions.push(["install", input]);
    return installAtom;
  });
  Reflect.set(services.server, "providerAuthState", (input: unknown) => {
    subscriptions.push(["auth", input]);
    return Atom.make(AsyncResult.success({ instanceId: "antigravity", phase: "idle", flowId: null, authorizationUrl: null, expiresAt: null, message: null }));
  });
  const calls: Array<readonly [string, unknown]> = [];
  for (const name of ["startProviderInstall", "cancelProviderInstall", "removeProviderInstallation", "acceptAcpRegistryUrlAuth", "logoutProviderAuth"]) {
    Reflect.set(services.server, name, {
      run: (_registry: unknown, request: unknown) => {
        calls.push([name, request]);
        return Effect.succeed({ accepted: true });
      },
    });
  }
  return { store, cleanup, installAtom, subscriptions, calls, registry: store.registry };
}

describe("provider setup runtime", () => {
  test("opening Settings watches the install-aware instances only; closing it releases them", () => {
    const f = fixture();
    try {
      expect(f.store.getState().providerSetup).toEqual({});
      f.store.actions.setModal({ kind: "settings" });
      const setup = f.store.getState().providerSetup!;
      expect(Object.keys(setup)).toEqual([providerSetupKey(ENV, "antigravity")]);
      expect(setup[providerSetupKey(ENV, "antigravity")]).toMatchObject({ install: { phase: "idle" }, auth: { phase: "idle" }, pending: null });
      expect(f.subscriptions).toContainEqual(["install", { environmentId: ENV, input: { instanceId: "antigravity" } }]);
      f.registry.set(f.installAtom, AsyncResult.success(install({ phase: "downloading", downloadedBytes: 3, totalBytes: 9, operationId: "op-1" })));
      expect(f.store.getState().providerSetup![providerSetupKey(ENV, "antigravity")]?.install).toMatchObject({ phase: "downloading", downloadedBytes: 3 });
      f.store.actions.setModal({ kind: "none" });
      expect(f.store.getState().providerSetup).toEqual({});
    } finally {
      f.cleanup();
    }
  });

  test("the page's commands send web's requests through the store's actions", async () => {
    const opened: string[] = [];
    const f = fixture((url) => opened.push(url));
    try {
      f.store.actions.setModal({ kind: "settings" });
      const actions = f.store.actions.providerSetup!;
      await actions.startInstall(ENV, "antigravity");
      await actions.cancelInstall(ENV, "antigravity", "op-1");
      await actions.removeRuntime(ENV, "antigravity");
      await actions.continueUrlAuth(ENV, "plain", { elicitationId: "e-1", url: "https://agent.example/login" });
      await actions.logout(ENV, "antigravity");
      expect(f.calls).toEqual([
        ["startProviderInstall", { environmentId: ENV, input: { instanceId: "antigravity" } }],
        ["cancelProviderInstall", { environmentId: ENV, input: { instanceId: "antigravity", operationId: "op-1" } }],
        ["removeProviderInstallation", { environmentId: ENV, input: { instanceId: "antigravity" } }],
        ["acceptAcpRegistryUrlAuth", { environmentId: ENV, input: { instanceId: "plain", elicitationId: "e-1" } }],
        // CodexSetupSection's Disconnect: `logoutAuth(target)`.
        ["logoutProviderAuth", { environmentId: ENV, input: { instanceId: "antigravity" } }],
      ]);
      expect(opened).toEqual(["https://agent.example/login"]);
    } finally {
      f.cleanup();
    }
  });
});
