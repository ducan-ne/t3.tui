/**
 * The Add provider wizard's sign-in step (web's ProviderWizardAuthenticationStep.tsx) through the dialog: the
 * three branches (Setup section, authentication section, Account row), the footer's Done / Skip for now, and
 * the keys and clicks that move through it. The state rules are in test/state/providerWizardSignIn.test.ts;
 * the runtime's side (the session and the watched install state) is in test/state/wizardSignInRuntime.test.ts.
 */
import { describe, expect, test } from "bun:test";

import type { ProviderAuthView } from "../../src/state/providerAuthFlow.ts";
import { providerSetupKey, type ProviderSetupEntry } from "../../src/state/providerRuntimeInstall.ts";
import { DEFAULT_SERVER_SETTINGS, type ProviderAuthState, type ServerConfig, type ServerProvider } from "../../src/t3-bridge/index.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type TestApp = ReturnType<typeof createUiTestApp>;
type Call = readonly [string, ...unknown[]];

const INSTANCE = "codex_2";

const provider = (overrides: Record<string, unknown> = {}): ServerProvider =>
  ({
    instanceId: INSTANCE,
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    auth: { status: "unauthenticated" },
    setup: { canInstall: false, canAuthenticate: true },
    ...overrides,
  }) as unknown as ServerProvider;

const flow = (overrides: Record<string, unknown> = {}): ProviderAuthState =>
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

const session = (live: ServerProvider | null, auth: ProviderAuthState | null, overrides: Partial<ProviderAuthView> = {}): ProviderAuthView => ({
  environmentId: "env",
  instanceId: INSTANCE,
  provider: live,
  managedCodex: false,
  readOnly: false,
  callbackMode: "server",
  auth,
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

function serverConfig(providers: readonly ServerProvider[]): ServerConfig {
  return {
    environment: {
      label: "Laptop",
      serverVersion: "3.0.0",
      platform: { os: "darwin", arch: "arm64", machine: "laptop" },
      capabilities: { worktreesDirectory: true },
    },
    settings: DEFAULT_SERVER_SETTINGS,
    keybindings: [],
    issues: [],
    providers,
  } as unknown as ServerConfig;
}

/** Opens the wizard and creates a Codex instance with "Sign in to Codex": the dialog is then on its sign-in step. */
async function mountSignIn(options: {
  readonly provider?: ServerProvider | null;
  readonly auth?: ProviderAuthState | null;
  readonly view?: Partial<ProviderAuthView>;
  readonly setup?: ProviderSetupEntry;
  readonly rows?: number;
}) {
  const calls: Call[] = [];
  const opened: string[] = [];
  const live = options.provider === undefined ? provider() : options.provider;
  const environment: TuiEnvironmentSummary = {
    environmentId: "env",
    label: "Laptop",
    phase: "connected",
    serverConfig: serverConfig(live === null ? [] : [live]),
    settingsWriteAllowed: true,
    providersManageAllowed: true,
  };
  const harness: UiHarness = createHarness({
    modal: { kind: "add-provider", environmentId: "env", returnTo: "settings" },
    environments: [environment],
  });
  const record = (name: string) => async (...args: unknown[]) => {
    calls.push([name, ...args]);
    return true;
  };
  Object.assign(harness.actions, {
    providerInstances: {
      create: async (...args: unknown[]) => {
        calls.push(["create", ...args]);
        return true;
      },
      addChatGptAccount: async () => true,
    },
    addProviderWizard: {
      created: (...args: unknown[]) => calls.push(["created", ...args]),
      watchSignIn: (...args: unknown[]) => calls.push(["watchSignIn", ...args]),
    },
    providerAuth: {
      signIn: record("signIn"),
      openBrowser: record("openBrowser"),
      copyLink: record("copyLink"),
      cancel: record("cancel"),
      complete: record("complete"),
      respond: record("respond"),
      logout: record("logout"),
      sendTerminal: (...args: unknown[]) => calls.push(["sendTerminal", ...args]),
      retryStatus: (...args: unknown[]) => calls.push(["retryStatus", ...args]),
    },
    providerSetup: {
      startInstall: record("startInstall"),
      cancelInstall: record("cancelInstall"),
      removeRuntime: record("removeRuntime"),
      retryStatus: (...args: unknown[]) => calls.push(["setupRetryStatus", ...args]),
      openUrl: (url: string) => calls.push(["openUrl", url]),
    },
  });
  const app = createUiTestApp(harness, { columns: 110, rows: options.rows ?? 36, renderOptions: { onOpenExternalUrl: (url) => opened.push(url) } });
  const update = async (patch: Partial<TuiAppState>) => {
    harness.state = { ...harness.state, ...patch };
    await flush(app);
  };
  await flush(app);
  await click(app, "[Sign in to Codex]");
  await update({
    providerAuth: options.auth === null && options.view === undefined ? null : session(live, options.auth === undefined ? flow() : options.auth, options.view),
    ...(options.setup === undefined ? {} : { providerSetup: { [providerSetupKey("env", INSTANCE)]: options.setup } }),
  });
  return { app, harness, calls, opened, update };
}

async function flush(app: TestApp): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    app.frame.redraw();
    app.settle();
  }
}

function locate(app: TestApp, label: string): { readonly x: number; readonly y: number } {
  const lines = app.screen();
  const y = lines.findIndex((line) => line.includes(label));
  if (y < 0) throw new Error(`"${label}" is not on screen:\n${lines.join("\n")}`);
  return { x: lines[y]!.indexOf(label) + 1, y };
}

async function click(app: TestApp, label: string): Promise<void> {
  const at = locate(app, label);
  app.click(at.x, at.y);
  await flush(app);
}

async function key(app: TestApp, ...names: string[]): Promise<void> {
  for (const name of names) app.press(name as never);
  await flush(app);
}

const names = (calls: readonly Call[]) => calls.map((call) => call[0]);
const callsOf = (calls: readonly Call[], name: string) => calls.filter((call) => call[0] === name);
const WAITING = flow({ phase: "waiting", flowId: "flow-1", authorizationUrl: "https://auth.example.test/start" });

describe("the sign-in step after Sign in to Codex", () => {
  test("keeps the wizard open on step 3 with the new instance and no separate dialog", async () => {
    const { app, calls } = await mountSignIn({});
    const screen = screenText(app);
    expect(screen).toContain("Add provider");
    expect(screen).toContain("3 Config");
    expect(screen).toContain("Sign in on Laptop.");
    expect(names(calls)).toContain("created");
    expect(callsOf(calls, "watchSignIn")).toEqual([["watchSignIn", "env", INSTANCE]]);
    expect(names(calls)).not.toContain("openProviderAuth");
  });

  test("Sign in runs provider.auth.start's action with no method chosen (ProviderAuthenticationSection)", async () => {
    const { app, calls } = await mountSignIn({});
    await click(app, "[Sign in]");
    expect(callsOf(calls, "signIn")).toEqual([["signIn", ""]]);
  });

  test("a second advertised method turns the method select on, and Sign in sends the chosen one", async () => {
    const { app, calls } = await mountSignIn({
      auth: flow({
        methods: [
          { id: "browser", name: "Browser" },
          { id: "device", name: "Device code" },
        ],
      }),
    });
    expect(screenText(app)).toContain("Sign-in method: ‹ Provider default ›");
    await click(app, "Sign-in method");
    expect(screenText(app)).toContain("‹ Browser ›");
    await click(app, "[Sign in]");
    expect(callsOf(calls, "signIn")).toEqual([["signIn", "browser"]]);
  });

  test("a running flow shows its link, Open browser, Copy link, the paste help and Cancel, and disables Skip for now", async () => {
    const { app, calls } = await mountSignIn({ auth: WAITING });
    const screen = screenText(app);
    expect(screen).toContain("Finish signing in in your browser.");
    expect(screen).toContain("Link: https://auth.example.test/start");
    expect(screen).toContain("If the final localhost page does not load, paste its full URL here.");
    await click(app, "[Open browser]");
    await click(app, "[Copy link]");
    await click(app, "[Cancel]");
    expect(names(calls).filter((name) => ["openBrowser", "copyLink", "cancel"].includes(name))).toEqual(["openBrowser", "copyLink", "cancel"]);
    const before = calls.length;
    await click(app, "[Skip for now]");
    expect(calls.length).toBe(before);
    expect(screenText(app)).toContain("Add provider");
  });

  test("a pasted callback URL is completed on Enter", async () => {
    const { app, calls } = await mountSignIn({ auth: WAITING });
    await key(app, "tab");
    app.type("http://localhost:1455/auth/callback?code=abc");
    await key(app, "enter");
    expect(callsOf(calls, "complete")).toEqual([["complete", "http://localhost:1455/auth/callback?code=abc"]]);
  });

  test("Tab and Shift+Tab move between controls like the arrows", async () => {
    const { app, calls } = await mountSignIn({ auth: WAITING });
    // Open browser → paste field → Continue → Skip for now (disabled, skipped) → back around.
    await key(app, "tab", "tab");
    app.type("x");
    await flush(app);
    // Focus is on Continue now, not the field: Enter presses it with an empty paste box and does nothing.
    await key(app, "enter");
    expect(callsOf(calls, "complete")).toEqual([]);
    await key(app, "shift+tab" as never);
    app.type("http://localhost/cb");
    await key(app, "enter");
    expect(callsOf(calls, "complete")).toEqual([["complete", "http://localhost/cb"]]);
  });

  test("Skip for now closes back to Settings and ends the sign-in session", async () => {
    const { app, harness, calls } = await mountSignIn({});
    expect(screenText(app)).toContain("[Skip for now]");
    await click(app, "[Skip for now]");
    expect(callsOf(calls, "watchSignIn").at(-1)).toEqual(["watchSignIn", "env", null]);
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
  });

  test("Done replaces Skip for now once the instance is signed in", async () => {
    const { app, harness, calls } = await mountSignIn({ provider: provider({ auth: { status: "authenticated" }, setup: { canInstall: false, canAuthenticate: false } }), auth: flow({ methods: [] }) });
    const screen = screenText(app);
    expect(screen).toContain("Signed in.");
    expect(screen).toContain("[Done]");
    expect(screen).not.toContain("Skip for now");
    await click(app, "[Done]");
    expect(callsOf(calls, "watchSignIn").at(-1)).toEqual(["watchSignIn", "env", null]);
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
  });

  test("Escape closes the wizard even while a flow runs, and the flow is not cancelled (web only unmounts)", async () => {
    const { app, harness, calls } = await mountSignIn({ auth: WAITING });
    await key(app, "escape");
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
    expect(callsOf(calls, "watchSignIn").at(-1)).toEqual(["watchSignIn", "env", null]);
    expect(names(calls)).not.toContain("cancel");
  });

  test("the step list is disabled once the instance exists", async () => {
    const { app, calls } = await mountSignIn({});
    await click(app, "2 Identity");
    expect(screenText(app)).toContain("[Skip for now]");
    expect(screenText(app)).not.toContain("Instance ID");
    expect(callsOf(calls, "create")).toHaveLength(1);
  });
});

describe("the Account row branch", () => {
  test("while methods are discovered: Discovering sign-in methods… and a disabled Sign in", async () => {
    const { app, calls } = await mountSignIn({ auth: null });
    const screen = screenText(app);
    expect(screen).toContain("Account");
    expect(screen).toContain("Discovering sign-in methods…");
    expect(screen).toContain("[Sign in]");
    await click(app, "[Sign in]");
    expect(names(calls)).not.toContain("signIn");
  });

  test("without an in-app sign-in: web's message and Open docs for a web link", async () => {
    const { app, opened } = await mountSignIn({
      provider: provider({ setup: { canInstall: false, canAuthenticate: false, documentationUrl: "https://example.test/docs" } }),
      auth: flow({ methods: [] }),
    });
    expect(screenText(app)).toContain("No in-app sign-in advertised. Follow the provider's docs to finish setup.");
    await click(app, "[Open docs]");
    expect(opened).toEqual(["https://example.test/docs"]);
  });

  test("a query error or the flow's own message replaces the hint, and a non-web docs link offers nothing", async () => {
    const withMessage = await mountSignIn({
      provider: provider({ setup: { canInstall: false, canAuthenticate: false, documentationUrl: "file:///tmp/docs" } }),
      auth: flow({ methods: [], message: "Run `codex login` in a terminal." }),
    });
    expect(screenText(withMessage.app)).toContain("Run `codex login` in a terminal.");
    expect(screenText(withMessage.app)).not.toContain("[Open docs]");
    const withError = await mountSignIn({ auth: flow({ methods: [] }), view: { authError: "The environment request failed." } });
    expect(screenText(withError.app)).toContain("The environment request failed.");
  });
});

describe("the Setup section branch", () => {
  const installable = (overrides: Record<string, unknown> = {}) =>
    provider({ installed: false, setup: { canInstall: true, canAuthenticate: true }, ...overrides });
  const entry = (overrides: Partial<ProviderSetupEntry> = {}): ProviderSetupEntry => ({
    install: null,
    installError: null,
    auth: null,
    authError: null,
    pending: null,
    error: null,
    ...overrides,
  });
  const installState = (overrides: Record<string, unknown>) =>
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
    }) as never;

  test("shows the environment, the runtime and Install, then the sign-in below them", async () => {
    const { app, calls } = await mountSignIn({
      provider: installable(),
      auth: flow(),
      setup: entry({ install: installState({}) }),
    });
    const screen = screenText(app);
    expect(screen).toContain("Environment: Laptop");
    expect(screen).toContain("Runtime: Not installed.");
    expect(screen).toContain("[Install Codex]");
    expect(screen).toContain("Sign in on Laptop.");
    await click(app, "[Install Codex]");
    expect(callsOf(calls, "startInstall")).toEqual([["startInstall", "env", INSTANCE]]);
  });

  test("a running installation offers Cancel installation with its operation id", async () => {
    const { app, calls } = await mountSignIn({
      provider: installable(),
      setup: entry({ install: installState({ phase: "downloading", operationId: "op-1", downloadedBytes: 5_000_000, totalBytes: 10_000_000 }) }),
    });
    const screen = screenText(app);
    expect(screen).toContain("Downloading 5.0 MB of 10.0 MB.");
    expect(screen).not.toContain("[Install Codex]");
    await click(app, "[Cancel installation]");
    expect(callsOf(calls, "cancelInstall")).toEqual([["cancelInstall", "env", INSTANCE, "op-1"]]);
  });

  test("Remove downloaded runtime asks first, then removes", async () => {
    const { app, calls } = await mountSignIn({
      provider: installable({ installed: true }),
      setup: entry({ install: installState({ installedVersion: "1.0.0", canRemove: true }) }),
    });
    await click(app, "[Remove downloaded runtime]");
    expect(callsOf(calls, "removeRuntime")).toEqual([]);
    expect(screenText(app)).toContain("Remove the downloaded Antigravity runtime from Laptop?");
    await click(app, "[No, keep it]");
    expect(callsOf(calls, "removeRuntime")).toEqual([]);
    await click(app, "[Remove downloaded runtime]");
    await click(app, "[Yes, remove it]");
    expect(callsOf(calls, "removeRuntime")).toEqual([["removeRuntime", "env", INSTANCE]]);
  });

  test("a disabled provider shows Enable, which does nothing in the wizard (ProviderWizardAuthenticationStep passes a no-op)", async () => {
    const { app, harness, calls } = await mountSignIn({
      provider: installable({ enabled: false }),
      setup: entry({ install: installState({}) }),
    });
    Object.assign(harness.actions.providerInstances!, { enable: (...args: unknown[]) => calls.push(["enable", ...args]) });
    expect(screenText(app)).toContain("[Enable Codex]");
    await click(app, "[Enable Codex]");
    expect(callsOf(calls, "enable")).toEqual([]);
  });

  test("while it installs the footer follows the sign-in flow, which is not active", async () => {
    const { app } = await mountSignIn({
      provider: installable(),
      setup: entry({ install: installState({ phase: "downloading", operationId: "op-1", downloadedBytes: 1, totalBytes: 10 }) }),
    });
    expect(screenText(app)).toContain("[Skip for now]");
  });
});

describe("the provider's sign-in terminal inside the step", () => {
  const terminalFlow = (output: string) =>
    flow({ phase: "waiting", flowId: "flow-1", authorizationUrl: null, interaction: { type: "terminal", id: "t1", output } });
  const sent = (calls: readonly Call[]) =>
    callsOf(calls, "sendTerminal").map(([, response]) => response as { readonly data: string; readonly size?: { readonly cols: number; readonly rows: number } });

  test("shows the provider's output and reports the terminal's size", async () => {
    const { app, calls } = await mountSignIn({ auth: terminalFlow("Paste code here> ") });
    expect(screenText(app)).toContain("Complete sign-in in the terminal below.");
    expect(screenText(app)).toContain("Paste code here>");
    const sizes = sent(calls).filter((response) => response.size !== undefined);
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toMatchObject({ data: "", size: { cols: expect.any(Number), rows: expect.any(Number) } });
  });

  test("keystrokes go to the provider once the terminal has focus, until Ctrl+] leaves it", async () => {
    const { app, calls } = await mountSignIn({ auth: terminalFlow("> ") });
    await key(app, "tab");
    expect(screenText(app)).toContain("Ctrl+] leave terminal");
    app.type("ab");
    await flush(app);
    expect(sent(calls).filter((response) => response.size === undefined).map((response) => response.data)).toEqual(["a", "b"]);
    app.press("ctrl+]" as never);
    await flush(app);
    expect(screenText(app)).not.toContain("Ctrl+] leave terminal");
  });
});
