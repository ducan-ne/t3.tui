/**
 * The Add ChatGPT account screen through the live store: the dialog's own actions create the managed Codex
 * instance, the runtime opens its sign-in session while the dialog shows it, and closing the dialog ends the
 * session and selects the instance in Settings › Providers (web's AddCodexAccountDialog).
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
const INSTANCE = "codex_00000000-0000-4000-8000-000000000000";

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
    setup: { canAuthenticate: true, canInstall: true },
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

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function fixture(provider: ServerProvider) {
  live = isolatedLiveStore("t3-chatgpt-signin-test");
  const { store, services } = live;
  const config = {
    cwd: "/work",
    environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "server" } },
    // As the server publishes the account once it is saved.
    settings: { ...DEFAULT_SERVER_SETTINGS, providerInstances: { [INSTANCE]: { driver: "codex", enabled: true, config: { setupMode: "managed" } } } },
    keybindings: [],
    issues: [],
    providers: [provider],
  };
  connectEnvironments(services, { [ENV]: config }, ["providers:manage", "settings:write"]);
  const subscriptions: Array<readonly [string, unknown]> = [];
  const providersAtom = Atom.make<readonly ServerProvider[] | null>([provider]);
  Reflect.set(services.server, "providersValueAtom", () => providersAtom);
  Reflect.set(services.server, "settingsValueAtom", () => Atom.make(config.settings as never));
  const authAtom = Atom.make<AsyncResult.AsyncResult<ProviderAuthState, unknown>>(AsyncResult.success(authState()));
  // The setup starts once the runtime's install state is known.
  const installAtom = Atom.make<AsyncResult.AsyncResult<ProviderInstallState, unknown>>(
    AsyncResult.success({ driver: "codex", instanceId: INSTANCE, operationId: null, phase: "idle", downloadedBytes: 0, totalBytes: null, version: null, installedVersion: null, canRemove: false, message: null } as unknown as ProviderInstallState),
  );
  Reflect.set(services.server, "providerInstallState", () => installAtom);
  Reflect.set(services.server, "providerAuthState", (input: unknown) => {
    subscriptions.push(["auth", input]);
    return authAtom;
  });
  Reflect.set(services.session, "preparedConnectionValueAtom", () =>
    Atom.make(Option.some({ httpBaseUrl: "http://127.0.0.1:3773", target: { _tag: "DirectConnectionTarget" } })),
  );
  const creates = recordCommand(services.server, "updateSettings", () => Effect.succeed({ providerInstances: {} }));
  const installs = recordCommand(services.server, "startProviderInstall", () => Effect.succeed({ phase: "downloading", operationId: "op-1" } as never));
  refreshProjection(store);
  const harness = { get state() { return store.getState(); }, actions: store.actions, calls: [] } as unknown as UiHarness;
  const app = createUiTestApp(harness, { columns: 110, rows: 36 });
  store.subscribe(() => {
    app.frame.redraw();
    app.settle();
  });
  return { store, app, creates, installs, subscriptions };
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

/** Opens the dialog on the ChatGPT screen and adds the account. */
async function addAccount(f: ReturnType<typeof fixture>): Promise<void> {
  const real = crypto.randomUUID;
  crypto.randomUUID = () => "00000000-0000-4000-8000-000000000000";
  try {
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    await settle(f.app);
    click(f.app, ") Codex");
    click(f.app, "[Next]");
    click(f.app, "[Connect a ChatGPT account instead]");
    click(f.app, "[Continue]");
    click(f.app, "[Add provider]");
    await settle(f.app);
  } finally {
    crypto.randomUUID = real;
  }
}

describe("the Add ChatGPT account screen in the live store", () => {
  test("adding the account creates a managed Codex instance and starts its sign-in in the dialog", async () => {
    const f = fixture(liveProvider());
    await addAccount(f);

    expect(f.creates).toMatchObject([
      {
        environmentId: ENV,
        input: {
          patch: {
            providerInstances: {
              [INSTANCE]: { driver: "codex", displayName: "ChatGPT - Personal", enabled: true, config: { enabled: true, setupMode: "managed" } },
            },
          },
        },
      },
    ]);
    const state = f.store.getState();
    expect(state.modal).toMatchObject({ kind: "add-provider", environmentId: ENV });
    expect(state.addProviderSignIn).toEqual({ environmentId: ENV, instanceId: INSTANCE });
    expect(state.providerAuth).toMatchObject({ environmentId: ENV, instanceId: INSTANCE, managedCodex: true });
    expect(f.subscriptions).toContainEqual(["auth", { environmentId: ENV, input: { instanceId: INSTANCE } }]);
    // `autoStart`: the setup starts without a press, with the managed runtime's download first.
    expect(f.installs).toEqual([{ environmentId: ENV, input: { instanceId: INSTANCE } }]);
    expect(screenText(f.app)).toContain("ChatGPT - Personal");
  });

  test("Finish later ends the sign-in session, returns to Settings and selects the instance there", async () => {
    const f = fixture(liveProvider());
    await addAccount(f);
    click(f.app, "[Finish later]");
    await settle(f.app);
    const state = f.store.getState();
    expect(state.modal).toEqual({ kind: "settings" });
    expect(state.providerAuth).toBeNull();
    expect(state.addProviderSignIn).toBeNull();
    expect(state.providerCreated).toMatchObject({ environmentId: ENV, instanceId: INSTANCE });
  });

  test("another modal replacing the dialog also ends the session, and a fresh dialog starts without one", async () => {
    const f = fixture(liveProvider());
    await addAccount(f);
    f.store.actions.setModal({ kind: "command-palette" });
    expect(f.store.getState().providerAuth).toBeNull();
    f.store.actions.openAddProvider?.(ENV, { returnTo: "settings" });
    expect(f.store.getState().addProviderSignIn).toBeNull();
  });
});
