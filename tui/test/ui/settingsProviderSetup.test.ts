/**
 * Settings › Providers › Setup against web's ProviderSetupSection, CodexSetupSection,
 * CodexManagedRuntimeFields and the URL-auth Continue of ProviderInstanceCard: the rows each instance
 * gets, and the exact call each control makes.
 */
import { describe, expect, test } from "bun:test";

import {
  providerSetupKey,
  type ProviderSetupEntry,
  type ProviderSetupState,
} from "../../src/state/providerRuntimeInstall.ts";
import type { ProviderInstallState } from "../../src/t3-bridge/index.ts";
import {
  calls,
  highlight,
  liveProvider,
  openProviders,
  pageText,
  providersHarness,
  rowById,
  type ProvidersFixture,
} from "./providersPageHarness.ts";
import type { UiHarness } from "./testUtils.ts";

const ENV = "env";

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

const entry = (overrides: Partial<ProviderSetupEntry> = {}): ProviderSetupEntry => ({
  install: null,
  installError: null,
  auth: null,
  authError: null,
  pending: null,
  error: null,
  ...overrides,
});

function setupState(instanceId: string, value: ProviderSetupEntry): ProviderSetupState {
  return { [providerSetupKey(ENV, instanceId)]: value };
}

/** Records every call of the Setup section's action group. */
function recordSetup(harness: UiHarness): void {
  const record =
    (name: string, result: unknown = true) =>
    (...args: unknown[]) => {
      harness.calls.push([`providerSetup.${name}`, ...args]);
      return Promise.resolve(result);
    };
  (harness.actions as { providerSetup: unknown }).providerSetup = {
    startInstall: record("startInstall"),
    cancelInstall: record("cancelInstall"),
    removeRuntime: record("removeRuntime"),
    continueUrlAuth: record("continueUrlAuth"),
    logout: record("logout"),
    retryStatus: (...args: unknown[]) => void harness.calls.push(["providerSetup.retryStatus", ...args]),
    openUrl: (...args: unknown[]) => void harness.calls.push(["providerSetup.openUrl", ...args]),
  } as never;
}

const antigravity = (overrides: Record<string, unknown> = {}) =>
  liveProvider("antigravity", "antigravity", {
    displayName: "Antigravity",
    installed: false,
    auth: { status: "unauthenticated" },
    setup: { canAuthenticate: true, canInstall: true },
    ...overrides,
  });

function setupHarness(fixture: ProvidersFixture & { readonly instance?: Record<string, unknown> } = {}) {
  const { instance, ...rest } = fixture;
  const harness = providersHarness({
    providers: [antigravity()],
    settings: { providerInstances: { antigravity: { driver: "antigravity", enabled: true, ...instance } } },
    ...rest,
  });
  recordSetup(harness);
  const app = openProviders(harness);
  // The list shows the default slots first: select the instance under test, as Enter on its row does.
  const [instanceId] = Object.keys(
    (rest.settings?.providerInstances as Record<string, unknown> | undefined) ?? { antigravity: 0 },
  );
  highlight(app, harness, `providers:instance:${instanceId}`);
  app.press("enter");
  return { harness, app };
}

describe("ProviderSetupSection for Antigravity", () => {
  test("a fresh instance shows its environment, the download size and an Install button that starts the install", () => {
    const { harness, app } = setupHarness({
      state: { providerSetup: setupState("antigravity", entry({ install: install({ totalBytes: 41_200_000 }) })) },
    });
    expect(rowById(harness, "providers:info:setup-environment:antigravity")).toMatchObject({
      label: "Environment",
      valueText: "test-env",
      description: "Device that runs this provider.",
    });
    expect(rowById(harness, "providers:info:setup-runtime:antigravity")).toMatchObject({
      label: "Runtime",
      valueText: "42 MB download.",
      description: "Install and manage Antigravity.",
    });
    highlight(app, harness, "providers:setup-install:antigravity");
    expect(rowById(harness, "providers:setup-install:antigravity")?.label).toBe("Install Antigravity");
    app.press("enter");
    // web ProviderSetupSection `startInstall(target)`: provider.install.start {instanceId}.
    expect(calls(harness, "providerSetup.startInstall")).toEqual([["providerSetup.startInstall", ENV, "antigravity"]]);
  });

  test("before the first install state arrives it says it is checking", () => {
    const { harness } = setupHarness();
    expect(rowById(harness, "providers:info:setup-runtime:antigravity")?.valueText).toBe("Checking Antigravity.");
  });

  test("a running download shows its progress and Cancel installation sends the operation id; no Install button", () => {
    const { harness, app } = setupHarness({
      state: {
        providerSetup: setupState(
          "antigravity",
          entry({ install: install({ phase: "downloading", operationId: "op-7", downloadedBytes: 5_000_000, totalBytes: 10_000_000 }) }),
        ),
      },
    });
    expect(rowById(harness, "providers:info:setup-runtime:antigravity")?.valueText).toBe("Downloading 5.0 MB of 10.0 MB.");
    expect(rowById(harness, "providers:info:setup-progress:antigravity")?.valueText).toContain("50%");
    expect(rowById(harness, "providers:setup-install:antigravity")).toBeUndefined();
    highlight(app, harness, "providers:setup-cancel-install:antigravity");
    app.press("enter");
    // web: cancelInstall({ environmentId, input: { instanceId, operationId } }).
    expect(calls(harness, "providerSetup.cancelInstall")).toEqual([["providerSetup.cancelInstall", ENV, "antigravity", "op-7"]]);
  });

  test("an installed runtime offers Reinstall, or Update when the server has a newer version", () => {
    const installed = { installedVersion: "1.0.0", version: "1.0.0", canRemove: true };
    const first = setupHarness({
      providers: [antigravity({ installed: true })],
      state: { providerSetup: setupState("antigravity", entry({ install: install(installed) })) },
    });
    expect(rowById(first.harness, "providers:setup-install:antigravity")?.label).toBe("Reinstall Antigravity");
    expect(rowById(first.harness, "providers:info:setup-runtime:antigravity")?.valueText).toBe("Installed.");
    const second = setupHarness({
      providers: [antigravity({ installed: true })],
      state: { providerSetup: setupState("antigravity", entry({ install: install({ ...installed, version: "1.1.0" }) })) },
    });
    expect(rowById(second.harness, "providers:setup-install:antigravity")?.label).toBe("Update Antigravity");
  });

  test("a failed install offers Retry installation and shows the server's message once", () => {
    const { harness } = setupHarness({
      state: { providerSetup: setupState("antigravity", entry({ install: install({ phase: "failed", message: "Checksum mismatch" }) })) },
    });
    expect(rowById(harness, "providers:setup-install:antigravity")?.label).toBe("Retry installation");
    expect(rowById(harness, "providers:info:setup-install-message:antigravity")?.description).toBe("Checksum mismatch");
  });

  test("a custom binary path keeps its path: no install button, and the status says it is unavailable", () => {
    const { harness } = setupHarness({
      instance: { config: { binaryPath: "/opt/agy" } },
      state: { providerSetup: setupState("antigravity", entry({ install: install() })) },
    });
    expect(rowById(harness, "providers:setup-install:antigravity")).toBeUndefined();
    expect(rowById(harness, "providers:info:setup-runtime:antigravity")).toMatchObject({
      valueText: "The configured Antigravity binary is unavailable.",
      description: expect.stringContaining("Uses the custom binary path below. Installation keeps that path."),
    });
  });

  test("Remove downloaded runtime asks first, with web's copy, and sends provider.install.remove only on yes", () => {
    const { harness, app } = setupHarness({
      providers: [antigravity({ installed: true })],
      state: {
        providerSetup: setupState("antigravity", entry({ install: install({ installedVersion: "1.0.0", version: "1.0.0", canRemove: true }) })),
      },
    });
    highlight(app, harness, "providers:setup-remove:antigravity");
    app.press("enter");
    expect(calls(harness, "providerSetup.removeRuntime")).toEqual([]);
    expect(rowById(harness, "providers:info:setup-remove-question:antigravity")?.label).toBe(
      "Remove the downloaded Antigravity runtime from test-env? Google sign-in and thread history are kept.",
    );
    // No, keep it.
    highlight(app, harness, "providers:setup-remove-cancel:antigravity");
    app.press("enter");
    expect(calls(harness, "providerSetup.removeRuntime")).toEqual([]);
    expect(rowById(harness, "providers:setup-remove:antigravity")).toBeDefined();
    // Yes.
    highlight(app, harness, "providers:setup-remove:antigravity");
    app.press("enter");
    highlight(app, harness, "providers:setup-remove-confirm:antigravity");
    app.press("enter");
    expect(calls(harness, "providerSetup.removeRuntime")).toEqual([["providerSetup.removeRuntime", ENV, "antigravity"]]);
  });

  test("a disabled instance offers Enable <name>, which upserts the instance as enabled", () => {
    const { harness, app } = setupHarness({ instance: { enabled: false, displayName: "My AG" } });
    expect(rowById(harness, "providers:setup-enable:antigravity")?.label).toBe("Enable Antigravity");
    highlight(app, harness, "providers:setup-enable:antigravity");
    app.press("enter");
    // web: onEnable → enableInstance(instanceId, { ...instance, enabled: true }).
    expect(calls(harness, "providerInstances.enable")).toEqual([
      ["providerInstances.enable", ENV, "antigravity", { driver: "antigravity", enabled: true, displayName: "My AG" }],
    ]);
  });

  test("a running command disables the buttons and shows its failure under the section", () => {
    const { harness } = setupHarness({
      state: { providerSetup: setupState("antigravity", entry({ install: install(), pending: "Starting installation", error: "Disk is full" })) },
    });
    expect(rowById(harness, "providers:setup-install:antigravity")?.run).toBeUndefined();
    expect(rowById(harness, "providers:info:setup-error:antigravity")?.description).toBe("Disk is full");
  });

  test("an unreadable status disables the buttons and offers Retry setup status", () => {
    const { harness, app } = setupHarness({
      state: { providerSetup: setupState("antigravity", entry({ install: install(), installError: "The environment request failed." })) },
    });
    expect(rowById(harness, "providers:setup-install:antigravity")?.run).toBeUndefined();
    highlight(app, harness, "providers:setup-retry-status:antigravity");
    app.press("enter");
    expect(calls(harness, "providerSetup.retryStatus")).toEqual([["providerSetup.retryStatus", ENV, "antigravity"]]);
  });

  test("an active sign-in disables Install, as web's authActive does", () => {
    const { harness } = setupHarness({
      state: {
        providerSetup: setupState(
          "antigravity",
          entry({ install: install(), auth: { instanceId: "antigravity", phase: "waiting", flowId: "f", authorizationUrl: null, expiresAt: null, message: null } as never }),
        ),
      },
    });
    expect(rowById(harness, "providers:setup-install:antigravity")?.run).toBeUndefined();
  });

  test("the account follows the runtime and opens the sign-in dialog", () => {
    const { harness, app } = setupHarness({ state: { providerSetup: setupState("antigravity", entry({ install: install() })) } });
    const text = pageText(harness);
    expect(text.indexOf("Runtime")).toBeLessThan(text.indexOf("Account"));
    highlight(app, harness, "providers:account:antigravity");
    app.press("enter");
    expect(calls(harness, "openProviderAuth")).toEqual([["openProviderAuth", "antigravity", ENV, { returnTo: "settings" }]]);
  });

  test("a read-only session sees only the environment and that setup is unavailable", () => {
    const { harness } = setupHarness({ environment: { providerOperateAccess: "denied" } });
    expect(rowById(harness, "providers:info:setup-unavailable:antigravity")).toMatchObject({
      label: "Setup unavailable",
      description: "Provider setup is read-only.",
    });
    expect(rowById(harness, "providers:setup-enable:antigravity")).toBeUndefined();
    expect(rowById(harness, "providers:setup-install:antigravity")).toBeUndefined();
  });

  test("a server that does not report setup asks for an update", () => {
    const { harness } = setupHarness({ providers: [antigravity({ setup: undefined })] });
    expect(rowById(harness, "providers:info:setup-update-required:antigravity")).toMatchObject({
      label: "Update required",
      description: "Update this environment to manage Antigravity.",
    });
  });
});

describe("ProviderSetupSection for a provider that can install itself", () => {
  const claude = (overrides: Record<string, unknown> = {}) =>
    liveProvider("claudeAgent", "claudeAgent", { displayName: "Claude", installed: false, setup: { canAuthenticate: true, canInstall: true }, ...overrides });

  test("an uninstalled provider offers Install <name>; once installed by a vendor script it offers nothing", () => {
    const fresh = setupHarness({
      providers: [claude()],
      settings: { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true } } },
      state: { providerSetup: setupState("claudeAgent", entry({ install: install({ driver: "claudeAgent" as never }) })) },
    });
    expect(rowById(fresh.harness, "providers:setup-install:claudeAgent")?.label).toBe("Install Claude");
    const installed = setupHarness({
      providers: [claude({ installed: true })],
      settings: { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true } } },
      state: {
        providerSetup: setupState("claudeAgent", entry({ install: install({ driver: "claudeAgent" as never, installedVersion: "2.0.0" }) })),
      },
    });
    expect(rowById(installed.harness, "providers:setup-install:claudeAgent")).toBeUndefined();
  });

  test("a read-only session gets no setup section at all", () => {
    const { harness } = setupHarness({
      providers: [claude()],
      settings: { providerInstances: { claudeAgent: { driver: "claudeAgent", enabled: true } } },
      environment: { providerOperateAccess: "denied" },
    });
    expect(pageText(harness)).not.toContain("Setup unavailable");
  });
});

describe("CodexSetupSection for managed Codex", () => {
  const codex = (overrides: Record<string, unknown> = {}) =>
    liveProvider("codex", "codex", {
      displayName: "Codex",
      auth: { status: "unauthenticated" },
      setup: { canAuthenticate: true, canInstall: true },
      runtimePaths: { homePath: "/home/u/.codex", shadowHomePath: null },
      ...overrides,
    });
  const managed = (fixture: ProvidersFixture = {}) =>
    setupHarness({
      providers: [codex()],
      settings: { providerInstances: { codex: { driver: "codex", enabled: true, config: { setupMode: "managed", binaryPath: "" } } } },
      ...fixture,
    });

  test("signed out, Continue with ChatGPT runs setup on the press (the sign-in dialog shows its progress) and Use existing CLI is offered", () => {
    const { harness, app } = managed({
      state: { providerSetup: setupState("codex", entry({ install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.98.0" }) })) },
    });
    expect(rowById(harness, "providers:account:codex")).toMatchObject({
      label: "ChatGPT account",
      valueText: "Continue with ChatGPT",
      description: "Use your ChatGPT subscription.",
    });
    expect(rowById(harness, "providers:codex-use-existing-cli:codex")).toBeDefined();
    expect(rowById(harness, "providers:codex-different-account:codex")).toBeUndefined();
    highlight(app, harness, "providers:account:codex");
    app.press("enter");
    // web's ChatGptConnectionButton: `setup()`, the default ChatGPT method, installing the runtime first when needed.
    expect(calls(harness, "openProviderAuth")).toEqual([["openProviderAuth", "codex", ENV, { returnTo: "settings", autoStart: {} }]]);
  });

  test("a saved account makes the row Reconnect account, which opens the account picker, and Use a different account sets up with 'chatgpt-change-account'", () => {
    const methods = [{ id: "chatgpt-profile:abc", name: "me@example.com", description: null, type: "agent", accountEmail: "me@example.com" }];
    const { harness, app } = managed({
      state: {
        providerSetup: setupState(
          "codex",
          entry({ install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.98.0" }), auth: { phase: "idle", methods } as never }),
        ),
      },
    });
    expect(rowById(harness, "providers:account:codex")?.valueText).toBe("Reconnect account");
    highlight(app, harness, "providers:account:codex");
    app.press("enter");
    highlight(app, harness, "providers:codex-different-account:codex");
    expect(rowById(harness, "providers:codex-different-account:codex")).toMatchObject({ label: "Use a different account" });
    app.press("enter");
    expect(calls(harness, "openProviderAuth")).toEqual([
      ["openProviderAuth", "codex", ENV, { returnTo: "settings", accountPicker: true }],
      ["openProviderAuth", "codex", ENV, { returnTo: "settings", autoStart: { methodId: "chatgpt-change-account" } }],
    ]);
  });

  test("signed in, the row is Change account (the account picker) and Disconnect signs out from the page", () => {
    const { harness, app } = managed({
      providers: [codex({ auth: { status: "authenticated", email: "me@example.com" } })],
      state: { providerSetup: setupState("codex", entry({ install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.98.0" }) })) },
    });
    expect(rowById(harness, "providers:account:codex")).toMatchObject({ valueText: "Change account", description: "Signed in as me@example.com." });
    highlight(app, harness, "providers:account:codex");
    app.press("enter");
    expect(calls(harness, "openProviderAuth")).toEqual([["openProviderAuth", "codex", ENV, { returnTo: "settings", accountPicker: true }]]);
    highlight(app, harness, "providers:codex-disconnect:codex");
    expect(rowById(harness, "providers:codex-disconnect:codex")?.label).toBe("Disconnect");
    app.press("enter");
    // web's Disconnect: `logoutAuth(target)`, with no confirm.
    expect(calls(harness, "providerSetup.logout")).toEqual([["providerSetup.logout", ENV, "codex"]]);
  });

  test("a sign-in in progress makes the row Finish sign-in, which opens the card without starting anything", () => {
    const { harness, app } = managed({
      state: {
        providerSetup: setupState(
          "codex",
          entry({
            install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.98.0" }),
            auth: { phase: "waiting", flowId: "flow-1", authorizationUrl: "https://auth.openai.com/a" } as never,
          }),
        ),
      },
    });
    expect(rowById(harness, "providers:account:codex")?.valueText).toBe("Finish sign-in");
    expect(rowById(harness, "providers:codex-disconnect:codex")).toBeUndefined();
    highlight(app, harness, "providers:account:codex");
    app.press("enter");
    expect(calls(harness, "openProviderAuth")).toEqual([["openProviderAuth", "codex", ENV, { returnTo: "settings" }]]);
  });

  test("while a page command runs the card reads as signing in and offers none of its buttons, as web's does", () => {
    const { harness } = managed({
      providers: [codex({ auth: { status: "authenticated" } })],
      state: {
        providerSetup: setupState(
          "codex",
          entry({ pending: "Signing out", install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.98.0" }) }),
        ),
      },
    });
    // web: `authActive = … || (pending && !installActive)`, so the waiting control replaces Change account and Disconnect.
    expect(rowById(harness, "providers:account:codex")?.valueText).toBe("Signing in...");
    expect(rowById(harness, "providers:codex-disconnect:codex")).toBeUndefined();
  });

  test("Use existing CLI switches the instance to existing setup mode with one instance upsert", () => {
    const { harness, app } = managed();
    highlight(app, harness, "providers:codex-use-existing-cli:codex");
    app.press("enter");
    // web onModeChange (ProviderSettingsPanel.tsx): enableInstance with enabled and setupMode "existing".
    expect(calls(harness, "providerInstances.enable")).toEqual([
      [
        "providerInstances.enable",
        ENV,
        "codex",
        { driver: "codex", enabled: true, config: { setupMode: "existing", binaryPath: "", enabled: true } },
      ],
    ]);
  });

  test("a running install shows its progress and Cancel instead of Use existing CLI", () => {
    const { harness, app } = managed({
      state: {
        providerSetup: setupState(
          "codex",
          entry({ install: install({ driver: "codex" as never, phase: "downloading", operationId: "op-3", downloadedBytes: 2_000_000, totalBytes: 8_000_000 }) }),
        ),
      },
    });
    expect(rowById(harness, "providers:account:codex")?.description).toBe("Downloading 2.0 of 8.0 MB.");
    expect(rowById(harness, "providers:codex-use-existing-cli:codex")).toBeUndefined();
    highlight(app, harness, "providers:codex-cancel-install:codex");
    app.press("enter");
    expect(calls(harness, "providerSetup.cancelInstall")).toEqual([["providerSetup.cancelInstall", ENV, "codex", "op-3"]]);
  });

  test("signed in with a newer runtime it offers Update Codex, and Manage usage opens the ChatGPT usage page", () => {
    const { harness, app } = managed({
      providers: [codex({ auth: { status: "authenticated", email: "me@example.com" } })],
      state: {
        providerSetup: setupState(
          "codex",
          entry({ install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.99.0", source: "managed" as never }) }),
        ),
      },
    });
    expect(rowById(harness, "providers:account:codex")).toMatchObject({ valueText: "Change account", description: "Signed in as me@example.com." });
    expect(rowById(harness, "providers:codex-use-existing-cli:codex")).toBeUndefined();
    highlight(app, harness, "providers:codex-update:codex");
    app.press("enter");
    expect(calls(harness, "providerSetup.startInstall")).toEqual([["providerSetup.startInstall", ENV, "codex"]]);
    highlight(app, harness, "providers:chatgpt-manage-usage:codex");
    app.press("enter");
    expect(calls(harness, "providerSetup.openUrl")).toEqual([["providerSetup.openUrl", "https://chatgpt.com/#settings/Usage"]]);
  });

  test("an up-to-date signed-in runtime offers no update", () => {
    const { harness } = managed({
      providers: [codex({ auth: { status: "authenticated" } })],
      state: { providerSetup: setupState("codex", entry({ install: install({ driver: "codex" as never, installedVersion: "0.98.0", version: "0.98.0" }) })) },
    });
    expect(rowById(harness, "providers:codex-update:codex")).toBeUndefined();
  });

  test("a failed install shows the server's message", () => {
    const { harness } = managed({
      state: { providerSetup: setupState("codex", entry({ install: install({ driver: "codex" as never, phase: "failed", message: "Network unreachable" }) })) },
    });
    expect(rowById(harness, "providers:info:codex-error:codex")?.description).toBe("Network unreachable");
  });

  test("the Runtime section lists the runtime's paths read-only, as CodexManagedRuntimeFields does", () => {
    const { harness } = managed({
      providers: [codex({ runtimePaths: { homePath: "/home/u/.codex", shadowHomePath: "/home/u/.t3/shadow/codex" } })],
      state: {
        providerSetup: setupState("codex", entry({ install: install({ driver: "codex" as never, installedVersion: "0.98.0", executablePath: "/t3/codex/bin/codex" }) })),
      },
    });
    expect(rowById(harness, "providers:codex-binary-path:codex")).toMatchObject({
      label: "Binary path",
      valueText: "/t3/codex/bin/codex",
      description: "Selected by T3 Code.",
      readOnly: true,
    });
    expect(rowById(harness, "providers:codex-home-path:codex")).toMatchObject({
      label: "CODEX_HOME path",
      valueText: "/home/u/.codex",
      description: "Shared Codex config, sessions, and state.",
    });
    expect(rowById(harness, "providers:codex-shadow-home-path:codex")).toMatchObject({
      label: "Shadow home path",
      valueText: "/home/u/.t3/shadow/codex",
      description: "Account-specific home sharing the Codex state above.",
    });
  });

  test("without a runtime the paths say so", () => {
    const { harness } = managed({
      providers: [codex({ runtimePaths: undefined })],
      state: { providerSetup: setupState("codex", entry({ install: install({ driver: "codex" as never }) })) },
    });
    expect(rowById(harness, "providers:codex-binary-path:codex")?.valueText).toBe("Not installed");
    expect(rowById(harness, "providers:codex-home-path:codex")?.valueText).toBe("Unavailable");
    expect(rowById(harness, "providers:codex-shadow-home-path:codex")).toMatchObject({
      valueText: "Unavailable",
      description: "This instance uses the shared Codex home directly.",
    });
  });

  test("a Codex instance in existing setup mode keeps the driver's own runtime form and has no managed rows", () => {
    const harness = providersHarness({ settings: { providerInstances: { codex: { driver: "codex", enabled: true } } } });
    openProviders(harness);
    expect(rowById(harness, "providers:codex-use-existing-cli:codex")).toBeUndefined();
    expect(rowById(harness, "providers:codex-binary-path:codex")).toBeUndefined();
  });
});

describe("URL authentication request", () => {
  const withAction = () =>
    liveProvider("agent", "acpRegistry", {
      displayName: "Agent",
      installed: true,
      auth: {
        status: "unauthenticated",
        action: { elicitationId: "elicit-1", url: "https://agent.example/login", message: "Sign in to Agent" },
      },
      setup: { canAuthenticate: false, canInstall: false },
    });

  test("Continue authentication hands the elicitation to the action, which opens the link and accepts it", () => {
    const harness = providersHarness({
      providers: [withAction()],
      settings: { providerInstances: { agent: { driver: "acpRegistry", enabled: true, config: { agentId: "agent" } } } },
    });
    recordSetup(harness);
    const app = openProviders(harness);
    highlight(app, harness, "providers:instance:agent");
    app.press("enter");
    expect(rowById(harness, "providers:info:url-auth:agent")?.description).toBe("Sign in to Agent · https://agent.example/login");
    highlight(app, harness, "providers:url-auth-continue:agent");
    app.press("enter");
    expect(calls(harness, "providerSetup.continueUrlAuth")).toEqual([
      [
        "providerSetup.continueUrlAuth",
        ENV,
        "agent",
        { elicitationId: "elicit-1", url: "https://agent.example/login", message: "Sign in to Agent" },
      ],
    ]);
  });

  test("a read-only session sees no request", () => {
    const harness = providersHarness({
      providers: [withAction()],
      settings: { providerInstances: { agent: { driver: "acpRegistry", enabled: true, config: { agentId: "agent" } } } },
      environment: { providerOperateAccess: "denied" },
    });
    expect(rowById(harness, "providers:url-auth-continue:agent")).toBeUndefined();
  });
});
