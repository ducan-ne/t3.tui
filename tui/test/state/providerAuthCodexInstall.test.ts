/**
 * The managed Codex card's install commands (CodexSetupSection.tsx): Cancel sends the running
 * operation's id, Update Codex re-runs the managed install, and neither runs when web's own gating
 * (read-only, busy, nothing to cancel) forbids it. Atoms and commands are recorders, as in providerAuth.test.ts.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";

const ENV = "env-a";

function fixture(options: { readonly install: Record<string, unknown>; readonly authenticated?: boolean; readonly scopes?: readonly string[] }) {
  const root = mkdtempSync(join(tmpdir(), "t3-codex-install-test-"));
  const home = join(root, "home");
  const configDir = join(root, "tui-config");
  const previous = [process.env.T3_HOME, process.env.T3_TUI_CONFIG_DIR] as const;
  process.env.T3_HOME = home;
  process.env.T3_TUI_CONFIG_DIR = configDir;
  const store = createLiveTuiStore({
    argv: [],
    env: { T3_HOME: home, T3_TUI_CONFIG_DIR: configDir },
    configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
  });
  const services = store.liveServices!;
  const install = { driver: "codex", operationId: null, phase: "idle", downloadedBytes: 0, totalBytes: null, version: null, installedVersion: null, canRemove: true, message: null, ...options.install };
  Reflect.set(services.server, "providerAuthState", () =>
    Atom.make(AsyncResult.success({ instanceId: "codex", phase: "idle", flowId: null, authorizationUrl: null, expiresAt: null, message: null })),
  );
  Reflect.set(services.server, "providerInstallState", () => Atom.make(AsyncResult.success(install)));
  Reflect.set(services.server, "providersValueAtom", () =>
    Atom.make([
      {
        instanceId: "codex",
        driver: "codex",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: options.authenticated === true ? "authenticated" : "unauthenticated" },
        models: [],
        setup: { canAuthenticate: true, canInstall: true },
      },
    ]),
  );
  Reflect.set(services.server, "settingsValueAtom", () =>
    Atom.make({ ...DEFAULT_SERVER_SETTINGS, providerInstances: { codex: { driver: "codex", config: { setupMode: "managed" } } } } as never),
  );
  Reflect.set(services.session, "sessionStateAtom", () =>
    Atom.make(AsyncResult.success({ authenticated: true, permissions: options.scopes ?? ["providers:manage"] })),
  );
  Reflect.set(services.session, "preparedConnectionValueAtom", () =>
    Atom.make(Option.some({ httpBaseUrl: "http://127.0.0.1:3773", target: { _tag: "DirectConnectionTarget" } })),
  );
  const calls: Array<readonly [string, unknown]> = [];
  for (const name of ["startProviderInstall", "cancelProviderInstall"]) {
    Reflect.set(services.server, name, {
      run: (_registry: unknown, request: unknown) => {
        calls.push([name, request]);
        return Effect.succeed(install);
      },
    });
  }
  store.actions.openProviderAuth?.("codex", ENV);
  return {
    store,
    calls,
    cleanup() {
      store.dispose();
      for (const [name, value] of [["T3_HOME", previous[0]], ["T3_TUI_CONFIG_DIR", previous[1]]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("managed Codex install commands", () => {
  test("Cancel sends provider.install.cancel {instanceId, operationId} for the running install", async () => {
    const f = fixture({ install: { phase: "downloading", operationId: "op-5", downloadedBytes: 1, totalBytes: 9 } });
    try {
      expect(await f.store.actions.providerAuth!.cancelInstall()).toBe(true);
      expect(f.calls).toEqual([["cancelProviderInstall", { environmentId: ENV, input: { instanceId: "codex", operationId: "op-5" } }]]);
    } finally {
      f.cleanup();
    }
  });

  test("Cancel without a running operation sends nothing", async () => {
    const f = fixture({ install: { phase: "idle", operationId: null } });
    try {
      expect(await f.store.actions.providerAuth!.cancelInstall()).toBe(false);
      expect(f.calls).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  test("a read-only session cannot cancel", async () => {
    const f = fixture({ install: { phase: "downloading", operationId: "op-5" }, scopes: [] });
    try {
      expect(await f.store.actions.providerAuth!.cancelInstall()).toBe(false);
      expect(f.calls).toEqual([]);
    } finally {
      f.cleanup();
    }
  });

  test("Update Codex sends provider.install.start {instanceId}", async () => {
    const f = fixture({ install: { installedVersion: "0.1.0", version: "0.2.0", source: "managed" }, authenticated: true });
    try {
      expect(await f.store.actions.providerAuth!.updateCodex()).toBe(true);
      expect(f.calls).toEqual([["startProviderInstall", { environmentId: ENV, input: { instanceId: "codex" } }]]);
    } finally {
      f.cleanup();
    }
  });

  test("Update Codex does not start a second install while one runs", async () => {
    const f = fixture({ install: { phase: "downloading", operationId: "op-5", installedVersion: "0.1.0", version: "0.2.0" }, authenticated: true });
    try {
      expect(await f.store.actions.providerAuth!.updateCodex()).toBe(false);
      expect(f.calls).toEqual([]);
    } finally {
      f.cleanup();
    }
  });
});
