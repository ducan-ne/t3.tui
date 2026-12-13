/**
 * The Add provider wizard's sign-in step through the live store: an instance created by the wizard's own
 * actions keeps the wizard open on its sign-in step, the runtime opens that instance's sign-in session and
 * watches its install state while the step shows, Sign in runs `server.startProviderAuth` with the request
 * of web's ProviderAuthenticationSection, and closing the step ends the session and selects the instance in
 * Settings › Providers (`onCreated`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS, type ProviderAuthState, type ProviderInstallState, type ServerProvider } from "../../src/t3-bridge/index.ts";
import { createUiTestApp, screenText } from "../ui/testUtils.ts";
import type { UiHarness } from "../ui/testUtils.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const ENV = "env-a";
const INSTANCE = "codex_2";

const liveProvider = (overrides: Record<string, unknown> = {}): ServerProvider =>
  ({
    instanceId: INSTANCE,
    driver: "codex",
    displayName: "Codex",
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
  }) as unknown as ServerProvider;

const authState = (overrides: Record<string, unknown> = {}): ProviderAuthState =>
  ({
    instanceId: INSTANCE,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    methods: [{ id: "browser", name: "Browser" }],
    ...overrides,
  }) as unknown as ProviderAuthState;

const installState = (overrides: Record<string, unknown> = {}): ProviderInstallState =>
  ({
    driver: "codex",
    instanceId: INSTANCE,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
    ...overrides,
  }) as unknown as ProviderInstallState;

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function fixture(provider: ServerProvider) {
  live = isolatedLiveStore("t3-wizard-signin-test");
  const { store, services } = live;
  const config = {
    cwd: "/work",
    environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "server" } },
    settings: { ...DEFAULT_SERVER_SETTINGS },
    keybindings: [],
    issues: [],
    providers: [provider],
  };
  connectEnvironments(services, { [ENV]: config }, ["providers:manage", "settings:write"]);
  const subscriptions: Array<readonly [string, unknown]> = [];
  Reflect.set(services.server, "providersValueAtom", () => Atom.make<readonly ServerProvider[] | null>([provider]));
  Reflect.set(services.server, "settingsValueAtom", () => Atom.make(config.settings as never));
  const authAtom = Atom.make<AsyncResult.AsyncResult<ProviderAuthState, unknown>>(AsyncResult.success(authState()));
  const installAtom = Atom.make<AsyncResult.AsyncResult<ProviderInstallState, unknown>>(AsyncResult.success(installState()));
  Reflect.set(services.server, "providerAuthState", (input: unknown) => {
    subscriptions.push(["auth", input]);
    return authAtom;
  });
  Reflect.set(services.server, "providerInstallState", (input: unknown) => {
    subscriptions.push(["install", input]);
    return installAtom;
  });
  Reflect.set(services.session, "preparedConnectionValueAtom", () =>
    Atom.make(Option.some({ httpBaseUrl: "http://127.0.0.1:3773", target: { _tag: "DirectConnectionTarget" } })),
  );
  const creates = recordCommand(services.server, "updateSettings", () => Effect.succeed({ providerInstances: {} }));
  const starts = recordCommand(services.server, "startProviderAuth", () => Effect.succeed(authState({ phase: "waiting", flowId: "flow-1" })));
  const installs = recordCommand(services.server, "startProviderInstall", () => Effect.succeed(installState({ phase: "downloading", operationId: "op-1" })));
  refreshProjection(store);
  const harness = { get state() { return store.getState(); }, actions: store.actions, calls: [] } as unknown as UiHarness;
  const app = createUiTestApp(harness, { columns: 110, rows: 36 });
  store.subscribe(() => {
    app.frame.redraw();
    app.settle();
  });
  return { store, app, creates, starts, installs, subscriptions, authAtom, installAtom };
}

async function settle(app: ReturnType<typeof fixture>["app"]): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await Bun.sleep(5);
    app.frame.redraw();
    app.settle();
  }
}

function click(app: ReturnType<typeof fixture>["app"], label: string): void {
  const lines = app.screen();
  const y = lines.findIndex((line) => line.includes(label));
  if (y < 0) throw new Error(`"${label}" is not on screen:\n${lines.join("\n")}`);
  app.click(lines[y]!.indexOf(label) + 1, y);
}

describe("the Add provider wizard's sign-in step in the live store", () => {
  test("Sign in to Codex creates the instance, opens its sign-in session in the wizard, and Sign in sends web's request", async () => {
    const f = fixture(liveProvider());
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    await settle(f.app);
    click(f.app, "[Sign in to Codex]");
    await settle(f.app);

    // AddProviderInstanceDialog.tsx handleSave: `persistProviderInstance({ operation: "create", ... })`.
    expect(f.creates).toEqual([
      {
        environmentId: ENV,
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "create",
            instanceId: INSTANCE,
            instance: { driver: "codex", enabled: true, displayName: "Codex", config: { setupMode: "existing" } },
          },
        },
      },
    ]);
    const state = f.store.getState();
    expect(state.modal).toMatchObject({ kind: "add-provider", environmentId: ENV });
    expect(state.addProviderSignIn).toEqual({ environmentId: ENV, instanceId: INSTANCE });
    expect(state.providerAuth).toMatchObject({ environmentId: ENV, instanceId: INSTANCE, managedCodex: false });
    expect(f.subscriptions).toContainEqual(["auth", { environmentId: ENV, input: { instanceId: INSTANCE } }]);
    expect(screenText(f.app)).toContain("Sign in on Laptop.");

    // ProviderAuthenticationSection.tsx: `start({ environmentId, input: { instanceId, callbackMode, ... } })`.
    click(f.app, "[Sign in]");
    await settle(f.app);
    expect(f.starts).toEqual([{ environmentId: ENV, input: { instanceId: INSTANCE, callbackMode: "server" } }]);
  });

  test("a provider that installs itself watches its install state while the step shows, and Install runs provider.install.start", async () => {
    const f = fixture(liveProvider({ installed: false, setup: { canInstall: true, canAuthenticate: true } }));
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    await settle(f.app);
    click(f.app, "[Sign in to Codex]");
    await settle(f.app);

    // ProviderSetupSection.tsx: the install query for the instance, subscribed while the section is mounted.
    expect(f.subscriptions).toContainEqual(["install", { environmentId: ENV, input: { instanceId: INSTANCE } }]);
    const entries = f.store.getState().providerSetup ?? {};
    expect(Object.keys(entries)).toEqual([`${ENV}\u0000${INSTANCE}`]);
    expect(screenText(f.app)).toContain("[Install Codex]");

    click(f.app, "[Install Codex]");
    await settle(f.app);
    expect(f.installs).toEqual([{ environmentId: ENV, input: { instanceId: INSTANCE } }]);
  });

  test("Skip for now ends the sign-in session, returns to Settings and selects the instance there", async () => {
    const f = fixture(liveProvider());
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    await settle(f.app);
    click(f.app, "[Sign in to Codex]");
    await settle(f.app);
    expect(f.store.getState().providerAuth).not.toBeNull();

    click(f.app, "[Skip for now]");
    await settle(f.app);
    const state = f.store.getState();
    expect(state.modal).toEqual({ kind: "settings" });
    expect(state.providerAuth).toBeNull();
    expect(state.addProviderSignIn).toBeNull();
    expect(state.providerSetup).toEqual({});
    expect(state.providerCreated).toMatchObject({ environmentId: ENV, instanceId: INSTANCE });
  });

  test("another modal replacing the wizard also ends the session", async () => {
    const f = fixture(liveProvider());
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    await settle(f.app);
    click(f.app, "[Sign in to Codex]");
    await settle(f.app);
    f.store.actions.setModal({ kind: "command-palette" });
    expect(f.store.getState().providerAuth).toBeNull();
  });

  test("a fresh wizard starts without a sign-in target", async () => {
    const f = fixture(liveProvider());
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    await settle(f.app);
    click(f.app, "[Sign in to Codex]");
    await settle(f.app);
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    expect(f.store.getState().addProviderSignIn).toBeNull();
  });
});
