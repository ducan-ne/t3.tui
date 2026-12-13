/**
 * The Setup section's commands and watches (web ProviderSetupSection.tsx / CodexSetupSection.tsx /
 * ProviderSettingsPanel.tsx `acceptUrlAuthentication`): each command's exact request, and what the
 * controller publishes while it runs, over fake client-runtime atoms and commands.
 */
import { describe, expect, test } from "bun:test";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  createProviderSetup,
  downloadProgress,
  installActionLabel,
  installationStatusMessage,
  providerSetupKey,
  providerSetupTargets,
  type ProviderSetupState,
} from "../../src/state/providerRuntimeInstall.ts";
import type { ProviderAuthState, ProviderInstallState, ServerProvider, ServerSettings } from "../../src/t3-bridge/index.ts";

const ENV = "env-a";

const install = (overrides: Partial<ProviderInstallState> = {}): ProviderInstallState =>
  ({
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
  }) as ProviderInstallState;

const auth = (overrides: Partial<ProviderAuthState> = {}): ProviderAuthState =>
  ({ instanceId: "antigravity", phase: "idle", flowId: null, authorizationUrl: null, expiresAt: null, message: null, ...overrides }) as ProviderAuthState;

const provider = (overrides: Record<string, unknown> = {}) =>
  ({ instanceId: "antigravity", driver: "antigravity", setup: { canAuthenticate: true, canInstall: true }, ...overrides }) as unknown as ServerProvider;

function fixture(initial: { readonly install?: ProviderInstallState; readonly auth?: ProviderAuthState } = {}) {
  const registry = AtomRegistry.make();
  const installAtoms = new Map<string, Atom.Writable<AsyncResult.AsyncResult<ProviderInstallState, unknown>>>();
  const authAtoms = new Map<string, Atom.Writable<AsyncResult.AsyncResult<ProviderAuthState, unknown>>>();
  const requests: Array<readonly [string, unknown]> = [];
  const results = new Map<string, () => Effect.Effect<unknown, unknown>>();
  const command = (name: string) => ({
    run: (_registry: unknown, request: unknown) => {
      requests.push([name, request]);
      return (results.get(name) ?? (() => Effect.succeed({})))();
    },
  });
  const key = (input: { environmentId: string; input: { instanceId: string } }) => `${input.environmentId}:${input.input.instanceId}`;
  const server = {
    providerInstallState: (input: never) => {
      const id = key(input);
      let atom = installAtoms.get(id);
      if (atom === undefined) {
        atom = Atom.make<AsyncResult.AsyncResult<ProviderInstallState, unknown>>(AsyncResult.success(initial.install ?? install()));
        installAtoms.set(id, atom);
      }
      return atom;
    },
    providerAuthState: (input: never) => {
      const id = key(input);
      let atom = authAtoms.get(id);
      if (atom === undefined) {
        atom = Atom.make<AsyncResult.AsyncResult<ProviderAuthState, unknown>>(AsyncResult.success(initial.auth ?? auth()));
        authAtoms.set(id, atom);
      }
      return atom;
    },
    startProviderInstall: command("startProviderInstall"),
    cancelProviderInstall: command("cancelProviderInstall"),
    removeProviderInstallation: command("removeProviderInstallation"),
    acceptAcpRegistryUrlAuth: command("acceptAcpRegistryUrlAuth"),
  };
  const published: ProviderSetupState[] = [];
  const notices: unknown[] = [];
  const opened: string[] = [];
  const controller = createProviderSetup({
    registry,
    server: server as never,
    openExternalUrl: (url) => void opened.push(url),
    notify: (notice) => void notices.push(notice),
    publish: (state) => void published.push(state),
  });
  return {
    registry,
    controller,
    requests,
    results,
    published,
    notices,
    opened,
    installAtoms,
    latest: () => published.at(-1) ?? {},
  };
}

describe("setup watches", () => {
  test("a synced instance publishes its install and auth state, and a released one disappears", () => {
    const f = fixture({ install: install({ phase: "downloading", downloadedBytes: 5, totalBytes: 10, operationId: "op-1" }) });
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    const entry = f.latest()[providerSetupKey(ENV, "antigravity")]!;
    expect(entry.install?.phase).toBe("downloading");
    expect(entry.auth?.phase).toBe("idle");
    expect(entry.pending).toBeNull();
    f.controller.sync([]);
    expect(f.latest()).toEqual({});
  });

  test("install progress is republished as the server streams it", () => {
    const f = fixture();
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    const atom = f.installAtoms.get(`${ENV}:antigravity`)!;
    f.registry.set(atom, AsyncResult.success(install({ phase: "downloading", downloadedBytes: 7_000_000, totalBytes: 14_000_000 })));
    expect(f.latest()[providerSetupKey(ENV, "antigravity")]?.install?.downloadedBytes).toBe(7_000_000);
  });

  test("an unreadable install state is reported as a status error", () => {
    const f = fixture();
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    const atom = f.installAtoms.get(`${ENV}:antigravity`)!;
    f.registry.set(atom, AsyncResult.failure(Cause.fail(new Error("socket closed"))) as never);
    expect(f.latest()[providerSetupKey(ENV, "antigravity")]?.installError).not.toBeNull();
  });
});

describe("setup commands", () => {
  test("Install sends provider.install.start with {instanceId} and shows the running label meanwhile", async () => {
    const f = fixture();
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    let release: () => void = () => undefined;
    f.results.set("startProviderInstall", () => Effect.promise(() => new Promise<{}>((resolve) => (release = () => resolve({})))));
    const done = f.controller.actions.startInstall(ENV, "antigravity");
    expect(f.latest()[providerSetupKey(ENV, "antigravity")]?.pending).toBe("Starting installation");
    // One command at a time: a second click while the first runs does nothing.
    expect(await f.controller.actions.startInstall(ENV, "antigravity")).toBe(false);
    release();
    expect(await done).toBe(true);
    expect(f.requests).toEqual([["startProviderInstall", { environmentId: ENV, input: { instanceId: "antigravity" } }]]);
    expect(f.latest()[providerSetupKey(ENV, "antigravity")]?.pending).toBeNull();
  });

  test("Cancel installation sends provider.install.cancel with {instanceId, operationId}", async () => {
    const f = fixture();
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    await f.controller.actions.cancelInstall(ENV, "antigravity", "op-9");
    expect(f.requests).toEqual([["cancelProviderInstall", { environmentId: ENV, input: { instanceId: "antigravity", operationId: "op-9" } }]]);
  });

  test("Remove downloaded runtime sends provider.install.remove with {instanceId}", async () => {
    const f = fixture();
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    expect(await f.controller.actions.removeRuntime(ENV, "antigravity")).toBe(true);
    expect(f.requests).toEqual([["removeProviderInstallation", { environmentId: ENV, input: { instanceId: "antigravity" } }]]);
  });

  test("a failed command shows the server's message under the section; an interrupt shows nothing", async () => {
    const f = fixture();
    f.controller.sync([{ environmentId: ENV, instanceId: "antigravity" }]);
    f.results.set("startProviderInstall", () => Effect.fail(new Error("Disk is full")));
    expect(await f.controller.actions.startInstall(ENV, "antigravity")).toBe(false);
    expect(f.latest()[providerSetupKey(ENV, "antigravity")]?.error).toBe("Disk is full");
    f.results.set("startProviderInstall", () => Effect.interrupt);
    expect(await f.controller.actions.startInstall(ENV, "antigravity")).toBe(false);
    expect(f.latest()[providerSetupKey(ENV, "antigravity")]?.error).toBeNull();
  });
});

describe("URL authentication (ProviderSettingsPanel.tsx acceptUrlAuthentication)", () => {
  const action = { elicitationId: "elicit-1", url: "https://agent.example/login" };

  test("Continue authentication opens the link and accepts the elicitation with {instanceId, elicitationId}", async () => {
    const f = fixture();
    f.results.set("acceptAcpRegistryUrlAuth", () => Effect.succeed({ accepted: true }));
    expect(await f.controller.actions.continueUrlAuth(ENV, "agent", action)).toBe(true);
    expect(f.opened).toEqual(["https://agent.example/login"]);
    expect(f.requests).toEqual([["acceptAcpRegistryUrlAuth", { environmentId: ENV, input: { instanceId: "agent", elicitationId: "elicit-1" } }]]);
    expect(f.notices).toEqual([]);
  });

  test("an elicitation the server no longer knows warns that the request expired", async () => {
    const f = fixture();
    f.results.set("acceptAcpRegistryUrlAuth", () => Effect.succeed({ accepted: false }));
    expect(await f.controller.actions.continueUrlAuth(ENV, "agent", action)).toBe(false);
    expect(f.notices).toEqual([
      { level: "warning", title: "Authentication request expired", description: "Refresh the provider and start the authentication flow again." },
    ]);
  });

  test("a failed accept reports the error, an interrupted one stays quiet", async () => {
    const f = fixture();
    f.results.set("acceptAcpRegistryUrlAuth", () => Effect.fail(new Error("Not allowed")));
    await f.controller.actions.continueUrlAuth(ENV, "agent", action);
    expect(f.notices).toEqual([{ level: "error", title: "Could not continue authentication", description: "Not allowed" }]);
    f.results.set("acceptAcpRegistryUrlAuth", () => Effect.interrupt);
    await f.controller.actions.continueUrlAuth(ENV, "agent", action);
    expect(f.notices).toHaveLength(1);
  });

  test("a link that is not http(s) is never opened", async () => {
    const f = fixture();
    await f.controller.actions.continueUrlAuth(ENV, "agent", { elicitationId: "e", url: "file:///etc/passwd" });
    expect(f.opened).toEqual([]);
  });
});

describe("setup targets (which instances ProviderSettingsPanel gives an install-aware section)", () => {
  const settings = (config: unknown) => ({ providerInstances: { codex: { driver: "codex", config } } }) as unknown as ServerSettings;
  test("antigravity, managed Codex and canInstall providers; existing-mode Codex and plain sign-in providers are not", () => {
    const providers = [
      provider({ instanceId: "antigravity", driver: "antigravity", setup: { canAuthenticate: true, canInstall: false } }),
      provider({ instanceId: "codex", driver: "codex", setup: { canAuthenticate: true, canInstall: false } }),
      provider({ instanceId: "claudeAgent", driver: "claudeAgent", setup: { canAuthenticate: true, canInstall: true } }),
      provider({ instanceId: "cursor", driver: "cursor", setup: { canAuthenticate: true, canInstall: false } }),
    ];
    const keys = (config: unknown) =>
      providerSetupTargets([{ environmentId: ENV, providers, settings: settings(config) }]).map((target) => target.instanceId);
    expect(keys({ setupMode: "managed" })).toEqual(["antigravity", "claudeAgent", "codex"]);
    expect(keys({ setupMode: "existing" })).toEqual(["antigravity", "claudeAgent"]);
  });
});

describe("runtime wording (ProviderSetupSection.tsx)", () => {
  const status = (installation: ProviderInstallState | null, overrides: Record<string, unknown> = {}) =>
    installationStatusMessage({ name: "Antigravity", installation, installed: false, usesCustomBinary: false, enabled: true, ...overrides });

  test("status line per phase", () => {
    expect(status(null)).toBe("Checking Antigravity.");
    expect(status(install({ phase: "downloading", downloadedBytes: 1_500_000, totalBytes: null }))).toBe("Downloading 1.5 MB.");
    expect(status(install({ phase: "downloading", downloadedBytes: 1_500_000, totalBytes: 3_000_000 }))).toBe("Downloading 1.5 MB of 3.0 MB.");
    expect(status(install({ phase: "extracting" }))).toBe("Extracting Antigravity.");
    expect(status(install({ phase: "verifying" }))).toBe("Checking Antigravity.");
    expect(status(install(), { installed: true })).toBe("Installed.");
    expect(status(install({ totalBytes: 41_200_000 }))).toBe("42 MB download.");
    expect(status(install())).toBe("Not installed.");
    expect(status(install(), { usesCustomBinary: true })).toBe("The configured Antigravity binary is unavailable.");
    expect(status(install(), { usesCustomBinary: true, enabled: false })).toBe("The configured Antigravity binary has not been checked.");
  });

  test("install button label and visibility", () => {
    const label = (installation: ProviderInstallState | null, overrides: Record<string, unknown> = {}) =>
      installActionLabel({
        name: "Antigravity",
        provider: provider(),
        installation,
        installed: false,
        usesCustomBinary: false,
        managedRuntime: false,
        ...overrides,
      });
    expect(label(install())).toBe("Install Antigravity");
    expect(label(install({ phase: "failed" }))).toBe("Retry installation");
    expect(label(install({ phase: "cancelled" }))).toBe("Retry installation");
    expect(label(install(), { installed: true })).toBeNull();
    expect(label(install(), { installed: true, managedRuntime: true })).toBe("Install managed runtime");
    expect(label(install({ installedVersion: "1.0.0", version: "1.0.0" }), { installed: true, managedRuntime: true })).toBe("Reinstall Antigravity");
    expect(label(install({ installedVersion: "1.0.0", version: "1.1.0" }), { installed: true, managedRuntime: true })).toBe("Update Antigravity");
    // The vendor scripts cannot reinstall a CLI they installed.
    expect(
      label(install({ installedVersion: "1.0.0" }), { installed: true, provider: provider({ driver: "claudeAgent" }) }),
    ).toBeNull();
    expect(label(install(), { usesCustomBinary: true })).toBeNull();
    expect(label(install({ phase: "downloading" }))).toBeNull();
    expect(label(install(), { provider: provider({ setup: { canAuthenticate: true, canInstall: false } }) })).toBeNull();
  });

  test("the progress bar fills with the downloaded share and only shows for a known size", () => {
    expect(downloadProgress(install({ phase: "downloading", downloadedBytes: 5, totalBytes: 10 }), 10)).toBe("█████░░░░░ 50%");
    expect(downloadProgress(install({ phase: "downloading", downloadedBytes: 5, totalBytes: null }))).toBeNull();
    expect(downloadProgress(install({ phase: "extracting", downloadedBytes: 5, totalBytes: 10 }))).toBeNull();
  });
});
