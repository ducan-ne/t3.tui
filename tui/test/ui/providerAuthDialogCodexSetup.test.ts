/**
 * The managed Codex card against CodexSetupSection.tsx: Cancel while the runtime installs, Update Codex,
 * Manage usage, and the "Having trouble signing in?" help.
 */
import { describe, expect, test } from "bun:test";

import type { ProviderAuthActions } from "../../src/state/providerAuth.ts";
import type { ProviderAuthView } from "../../src/state/providerAuthFlow.ts";
import type { ProviderAuthState, ProviderInstallState, ServerProvider } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const codex = (overrides: Record<string, unknown> = {}) =>
  ({
    instanceId: "codex-main",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "unauthenticated" },
    models: [],
    slashCommands: [],
    skills: [],
    setup: { canAuthenticate: true, canInstall: true },
    ...overrides,
  }) as unknown as ServerProvider;

const auth = (overrides: Record<string, unknown> = {}) =>
  ({ instanceId: "codex-main", phase: "idle", flowId: null, authorizationUrl: null, expiresAt: null, message: null, ...overrides }) as unknown as ProviderAuthState;

const install = (overrides: Record<string, unknown> = {}) =>
  ({
    driver: "codex",
    instanceId: "codex-main",
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: "0.1.0",
    installedVersion: "0.1.0",
    source: "managed",
    canRemove: true,
    message: null,
    ...overrides,
  }) as unknown as ProviderInstallState;

const view = (overrides: Partial<ProviderAuthView> = {}): ProviderAuthView => ({
  environmentId: "env",
  instanceId: "codex-main",
  provider: codex(),
  managedCodex: true,
  readOnly: false,
  callbackMode: "server",
  auth: auth(),
  authError: null,
  install: install(),
  installError: null,
  pending: false,
  error: null,
  awaitingSignIn: false,
  requestedMethodId: "chatgpt",
  startingAutomatically: false,
  ...overrides,
});

function mount(initial: ProviderAuthView) {
  const opened: string[] = [];
  const harness: UiHarness = createHarness({
    modal: { kind: "provider-auth", environmentId: "env", instanceId: "codex-main" },
    providerAuth: initial,
  });
  const calls: Array<readonly [string, ...unknown[]]> = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return Promise.resolve(true);
    };
  const providerAuth = {
    signIn: record("signIn"),
    setupCodex: record("setupCodex"),
    openBrowser: record("openBrowser"),
    openCodexPage: record("openCodexPage"),
    copyLink: record("copyLink"),
    respond: record("respond"),
    sendTerminal: () => undefined,
    complete: record("complete"),
    cancel: record("cancel"),
    cancelInstall: record("cancelInstall"),
    updateCodex: record("updateCodex"),
    logout: record("logout"),
    removeMethod: record("removeMethod"),
    retryStatus: () => undefined,
  } as unknown as ProviderAuthActions;
  Object.assign(harness.actions, { providerAuth });
  const app = createUiTestApp(harness, {
    columns: 100,
    rows: 30,
    renderOptions: { onOpenExternalUrl: (url) => opened.push(url) },
  });
  app.frame.redraw();
  app.settle();
  return { app, calls, opened };
}

const waiting = () => auth({ phase: "waiting", flowId: "flow-c", authorizationUrl: "https://auth.openai.com/oauth/authorize?s=1" });

describe("managed Codex card: runtime install", () => {
  test("Cancel while the runtime installs cancels that install", async () => {
    const { app, calls } = mount(
      view({ install: install({ phase: "downloading", operationId: "op-4", downloadedBytes: 1_000_000, totalBytes: 4_000_000, installedVersion: null }) }),
    );
    expect(screenText(app)).toContain("Downloading 1.0 of 4.0 MB.");
    expect(screenText(app)).toContain("[Cancel]");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["cancelInstall"]]);
  });

  test("an install that has no operation id yet cannot be cancelled", async () => {
    const { app, calls } = mount(view({ install: install({ phase: "downloading", operationId: null, installedVersion: null }) }));
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([]);
  });

  test("signed in with a newer managed runtime it offers Update Codex", async () => {
    const { app, calls } = mount(
      view({ provider: codex({ auth: { status: "authenticated" } }), install: install({ installedVersion: "0.1.0", version: "0.2.0" }) }),
    );
    expect(screenText(app)).toContain("[Update Codex]");
    app.press("enter");
    await Promise.resolve();
    expect(calls).toEqual([["updateCodex"]]);
  });

  test("an up-to-date runtime offers no update", () => {
    const { app } = mount(view({ provider: codex({ auth: { status: "authenticated" } }) }));
    expect(screenText(app)).not.toContain("Update Codex");
  });
});

describe("managed Codex card: Manage usage", () => {
  test("a connected account links to the ChatGPT usage page", () => {
    const { app, opened } = mount(view({ provider: codex({ auth: { status: "authenticated" } }) }));
    expect(screenText(app)).toContain("[ChatGPT usage ↗]");
    app.press("down");
    app.press("enter");
    expect(opened).toEqual(["https://chatgpt.com/#settings/Usage"]);
  });

  test("a signed-out card has no usage link", () => {
    const { app } = mount(view());
    expect(screenText(app)).not.toContain("Manage usage");
  });
});

describe("managed Codex card: Having trouble signing in?", () => {
  test("on this machine the help is collapsed until toggled, and then offers the paste and the browser retry", async () => {
    const { app, calls } = mount(view({ awaitingSignIn: true, auth: waiting() }));
    expect(screenText(app)).toContain("Having trouble signing in? ▸");
    expect(screenText(app)).not.toContain("paste the URL from the final");
    expect(screenText(app)).not.toContain("Try sign-in in your browser");
    app.press("down");
    app.press("enter");
    expect(screenText(app)).toContain("Having trouble signing in? ▾");
    expect(screenText(app)).toContain("[Try sign-in in your browser]");
    // Toggling again collapses it.
    app.press("up");
    app.press("down");
    app.press("enter");
    expect(screenText(app)).not.toContain("paste the URL from the final");
    expect(calls).toEqual([]);
  });

  test("for a remote server the paste is always shown and there is nothing to toggle", () => {
    const { app } = mount(view({ callbackMode: "client", awaitingSignIn: true, auth: waiting() }));
    expect(screenText(app)).not.toContain("Having trouble signing in?");
    expect(screenText(app)).toContain("paste the URL from the final");
  });
});
