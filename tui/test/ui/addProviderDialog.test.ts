/**
 * The Add provider dialog (tui/src/ui/addProviderDialog.ts) driven end to end through the harness: the
 * keys and clicks a user uses, and the instance each path hands to `actions.providerInstances.create`.
 * The wizard's rules are covered in test/state/addProviderWizard.test.ts and test/differential.
 */
import { describe, expect, test } from "bun:test";

import type { AcpRegistryActions } from "../../src/state/acpRegistry.ts";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import type { TuiEnvironmentSummary } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type TestApp = ReturnType<typeof createUiTestApp>;
type Call = readonly [string, ...unknown[]];

const agent = (overrides: Record<string, unknown> = {}) => ({
  id: "goose",
  name: "Goose",
  version: "1.2.0",
  description: "An agent that works through tasks",
  authors: [],
  license: null,
  website: "https://goose.example/docs",
  repository: "https://github.com/example/goose",
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/goose.svg",
  distribution: "npx",
  integrity: "sha256-x",
  ...overrides,
});

function serverConfig(settingsPatch: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): ServerConfig {
  return {
    environment: {
      label: "Laptop",
      serverVersion: "3.0.0",
      platform: { os: "darwin", arch: "arm64", machine: "laptop" },
      capabilities: { worktreesDirectory: true },
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings: [],
    issues: [],
    providers: [],
    ...extra,
  } as unknown as ServerConfig;
}

interface MountOptions {
  readonly config?: ServerConfig;
  readonly returnTo?: "settings";
  readonly manage?: boolean;
  readonly createResult?: boolean;
  readonly agents?: readonly Record<string, unknown>[];
  readonly columns?: number;
  readonly rows?: number;
}

function mount(options: MountOptions = {}) {
  const calls: Call[] = [];
  const opened: string[] = [];
  const environment: TuiEnvironmentSummary = {
    environmentId: "env",
    label: "Laptop",
    phase: "connected",
    serverConfig: options.config ?? serverConfig(),
    settingsWriteAllowed: true,
    providersManageAllowed: options.manage ?? true,
  };
  const harness: UiHarness = createHarness({
    modal: { kind: "add-provider", environmentId: "env", ...(options.returnTo === undefined ? {} : { returnTo: options.returnTo }) },
    environments: [environment],
  });
  const acpRegistry: AcpRegistryActions = {
    search: async (environmentId, query) => {
      calls.push(["search", environmentId, query]);
      return { ok: true, agents: (options.agents ?? [agent()]) as never };
    },
    prepare: async (environmentId, agentId) => {
      calls.push(["prepare", environmentId, agentId]);
      return { ok: true, result: { agentId, version: "1.2.1", distribution: "npx", prepared: true } as never };
    },
  };
  Object.assign(harness.actions, {
    providerInstances: {
      create: async (environmentId: string, instanceId: string, instance: unknown, createOptions: unknown) => {
        calls.push(["create", environmentId, instanceId, instance, createOptions]);
        return options.createResult ?? true;
      },
      addChatGptAccount: async (environmentId: string, instanceId: string, instance: unknown) => {
        calls.push(["addChatGptAccount", environmentId, instanceId, instance]);
        return options.createResult ?? true;
      },
    },
    addProviderWizard: {
      created: (environmentId: string, instanceId: string) => calls.push(["created", environmentId, instanceId]),
      watchSignIn: (environmentId: string, instanceId: string | null, signInOptions?: unknown) =>
        calls.push(signInOptions === undefined ? ["watchSignIn", environmentId, instanceId] : ["watchSignIn", environmentId, instanceId, signInOptions]),
    },
    acpRegistry,
  });
  const app = createUiTestApp(harness, {
    columns: options.columns ?? 110,
    rows: options.rows ?? 34,
    renderOptions: { onOpenExternalUrl: (url) => opened.push(url) },
  });
  app.frame.redraw();
  app.settle();
  return { app, harness, calls, opened };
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

/** Focuses the text field under `label` by clicking its input row. */
async function clickField(app: TestApp, label: string): Promise<void> {
  const lines = app.screen();
  const start = lines.findIndex((line) => line.includes(label));
  if (start < 0) throw new Error(`"${label}" is not on screen:\n${lines.join("\n")}`);
  const y = lines.findIndex((line, index) => index > start && line.includes("❯"));
  app.click(lines[y]!.indexOf("❯") + 2, y);
  await flush(app);
}

async function key(app: TestApp, ...names: string[]): Promise<void> {
  for (const name of names) app.press(name as never);
  await flush(app);
}

async function type(app: TestApp, value: string): Promise<void> {
  app.type(value);
  await flush(app);
}

const creates = (calls: readonly Call[]) => calls.filter((call) => call[0] === "create");
const erase = (count: number) => Array.from({ length: count }, () => "backspace");

describe("Add provider dialog", () => {
  test("opens on the provider step with the featured drivers, the steps and Codex's footer", async () => {
    const { app } = mount();
    await flush(app);
    const screen = screenText(app);
    expect(screen).toContain("Add provider");
    expect(screen).toContain("Add an account or configure a provider on Laptop.");
    expect(screen).toContain("1 Provider");
    expect(screen).toContain("2 Identity");
    expect(screen).toContain("3 Config");
    expect(screen).toContain("(●) Codex");
    expect(screen).toContain("( ) Claude");
    expect(screen).toContain("[Connect a ChatGPT account instead]");
    expect(screen).toContain("[Show more ▾]");
    expect(screen).toContain("[Cancel]");
    expect(screen).toContain("[Configure manually]");
    expect(screen).toContain("[Sign in to Codex]");
  });

  test("Provider → Identity → Config → Add instance creates the instance and returns to Settings", async () => {
    const { app, harness, calls } = mount({ returnTo: "settings" });
    await flush(app);
    await click(app, "( ) Claude");
    expect(screenText(app)).toContain("(●) Claude");
    expect(screenText(app)).toContain("[Next]");
    await click(app, "[Next]");

    // Identity: the label starts as the driver's own; replace it, then check the derived id.
    expect(screenText(app)).toContain("Instance ID");
    await key(app, ...erase(6));
    await type(app, "Work");
    expect(screenText(app)).toContain("claudeAgent_work");
    await key(app, "down", "down");
    await type(app, "#12ab34");
    await key(app, "enter");
    await click(app, "[Next]");

    // Config: the editor's Runtime fields.
    expect(screenText(app)).toContain("Binary path");
    expect(screenText(app)).toContain("Launch arguments");
    await type(app, "/opt/claude");
    await key(app, "down", "down", "down");
    expect(screenText(app)).toContain("Compact idle threads: ‹ Use default ›");
    await key(app, "right");
    expect(screenText(app)).toContain("Compact idle threads: ‹ When you return ›");
    await click(app, "[Add instance]");

    expect(creates(calls)).toEqual([
      [
        "create",
        "env",
        "claudeAgent_work",
        {
          driver: "claudeAgent",
          enabled: true,
          displayName: "Work",
          accentColor: "#12ab34",
          config: { binaryPath: "/opt/claude", idleCompaction: "onReturn" },
        },
        { announceAs: "Claude" },
      ],
    ]);
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
  });

  test("Sign in to Codex creates an existing-setup instance and stays open on the wizard's sign-in step", async () => {
    const { app, calls } = mount({ returnTo: "settings" });
    await flush(app);
    await click(app, "[Sign in to Codex]");
    expect(creates(calls)).toEqual([
      [
        "create",
        "env",
        "codex_2",
        { driver: "codex", enabled: true, displayName: "Codex", config: { setupMode: "existing" } },
        {},
      ],
    ]);
    expect(calls).toContainEqual(["created", "env", "codex_2"]);
    expect(calls).toContainEqual(["watchSignIn", "env", "codex_2"]);
    expect(calls.some((call) => call[0] === "openProviderAuth")).toBe(false);
    expect(screenText(app)).toContain("Add provider");
    expect(screenText(app)).toContain("[Skip for now]");
  });

  test("an invalid instance id blocks Next with web's message", async () => {
    const { app } = mount();
    await flush(app);
    await click(app, "( ) OpenCode");
    await click(app, "[Next]");
    await key(app, "down");
    await key(app, ...erase(10));
    await type(app, "9x");
    await click(app, "[Next]");
    const screen = screenText(app);
    expect(screen).toContain("Instance ID must start with a letter and use only letters, digits, '-', or '_'.");
    expect(screen).toContain("[Next]");
    expect(screen).not.toContain("Binary path");
  });

  test("Enter in the label field advances and Back returns", async () => {
    const { app } = mount();
    await flush(app);
    await click(app, "( ) OpenCode");
    await click(app, "[Next]");
    await key(app, "enter");
    expect(screenText(app)).toContain("Server URL");
    await click(app, "[Back]");
    expect(screenText(app)).toContain("Instance ID");
  });

  test("a secret field is masked and Clear drops it", async () => {
    const { app, calls } = mount();
    await flush(app);
    await click(app, "( ) OpenCode");
    await click(app, "[Next]");
    await key(app, "enter");
    await key(app, "down", "down");
    expect(screenText(app)).toContain("Server password");
    await type(app, "hunter2");
    expect(screenText(app)).not.toContain("hunter2");
    await key(app, "enter");
    expect(screenText(app)).toContain("[Clear Server password]");
    await click(app, "[Clear Server password]");
    expect(screenText(app)).not.toContain("[Clear Server password]");
    await click(app, "[Add instance]");
    expect(creates(calls)[0]![3]).toEqual({ driver: "opencode", enabled: true, displayName: "OpenCode" });
  });

  test("a text value its schema rejects shows the message and is not stored", async () => {
    const { app, calls } = mount();
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await key(app, "enter");
    await key(app, "down", "down");
    await type(app, "300k");
    await key(app, "enter");
    expect(screenText(app)).toContain("Enter a valid value. It was not saved.");
    await click(app, "[Add instance]");
    expect((creates(calls)[0]![3] as { config?: unknown }).config).toBeUndefined();
  });

  test("a policy that pins a config key shows it inert with the reason", async () => {
    const config = serverConfig(
      {},
      { managedPolicy: { organization: "Acme", limits: { providers: { lockedInstanceFields: { claudeAgent: ["config.binaryPath"] } } } } },
    );
    const { app } = mount({ config });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await key(app, "enter");
    const screen = screenText(app);
    expect(screen).toContain("Binary path: —  Managed by Acme.");
    expect(screen).toContain("CLAUDE_CONFIG_DIR path");
  });

  test("Cancel closes to the page that opened it, or to nothing", async () => {
    const settings = mount({ returnTo: "settings" });
    await flush(settings.app);
    await click(settings.app, "[Cancel]");
    expect(settings.harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);

    const plain = mount();
    await flush(plain.app);
    await key(plain.app, "escape");
    expect(plain.harness.calls.at(-1)).toEqual(["setModal", { kind: "none" }]);
  });

  test("without providers:manage the add button is disabled and nothing is created", async () => {
    const { app, calls } = mount({ manage: false });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await key(app, "enter");
    await click(app, "[Add instance]");
    expect(creates(calls)).toEqual([]);
  });

  test("a failed create keeps the dialog open", async () => {
    const { app, harness, calls } = mount({ createResult: false });
    await flush(app);
    await click(app, "[Sign in to Codex]");
    expect(creates(calls)).toHaveLength(1);
    expect(harness.state.modal.kind).toBe("add-provider");
    expect(screenText(app)).toContain("[Sign in to Codex]");
  });
});

describe("Show more: ACP Registry and other drivers", () => {
  async function openMore(options: MountOptions = {}) {
    const mounted = mount(options);
    await flush(mounted.app);
    await click(mounted.app, "[Show more ▾]");
    return mounted;
  }

  test("lists the more drivers, the registry search and its results", async () => {
    const { app, calls } = await openMore();
    const screen = screenText(app);
    expect(screen).toContain("[Show less ▴]");
    expect(screen).toContain("( ) fx");
    expect(screen).toContain("Kiro [Early Access]");
    expect(screen).toContain("── Or choose from ACP Registry ──");
    expect(screen).toContain("Search ACP Registry");
    expect(screen).toContain("[Enter manually]");
    expect(screen).toContain("[Local ACP command]");
    expect(screen).toContain("Goose");
    expect(screen).toContain("An agent that works through tasks");
    expect(calls).toContainEqual(["search", "env", ""]);
  });

  test("typing a query and pressing Enter searches the registry; About opens the agent's page", async () => {
    const { app, calls, opened } = await openMore();
    await clickField(app, "Search ACP Registry");
    await type(app, "goo");
    await key(app, "enter");
    expect(calls.filter((call) => call[0] === "search").map((call) => call[2])).toContain("goo");
    await click(app, "[About]");
    expect(opened).toEqual(["https://goose.example/docs"]);
  });

  test("a driver under Show more is selected and created like a featured one", async () => {
    const { app, calls } = await openMore();
    await click(app, "( ) fx");
    expect(screenText(app)).toContain("(●) fx");
    await click(app, "[Next]");
    await key(app, "enter");
    await click(app, "[Add instance]");
    expect(creates(calls)).toEqual([["create", "env", "fx", { driver: "fx", enabled: true, displayName: "fx" }, { announceAs: "fx" }]]);
  });

  test("Add prepares the agent and continues to its identity step, which creates it and signs in", async () => {
    const { app, calls, opened } = await openMore({ returnTo: "settings" });
    await click(app, "[Add]");
    expect(calls).toContainEqual(["prepare", "env", "goose"]);
    const screen = screenText(app);
    expect(screen).toContain("Goose");
    expect(screen).toContain("v1.2.1 · npx");
    expect(screen).toContain("[Docs]");
    expect(screen).toContain("[Continue to sign-in]");
    await click(app, "[Docs]");
    expect(opened).toEqual(["https://goose.example/docs"]);
    await click(app, "[Continue to sign-in]");
    expect(creates(calls)).toEqual([
      [
        "create",
        "env",
        "acpRegistry_goose",
        {
          driver: "acpRegistry",
          enabled: true,
          displayName: "Goose",
          config: {
            agentId: "goose",
            distribution: "auto",
            registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/goose.svg",
          },
        },
        {},
      ],
    ]);
    expect(calls).toContainEqual(["created", "env", "acpRegistry_goose"]);
    expect(calls).toContainEqual(["watchSignIn", "env", "acpRegistry_goose"]);
    expect(calls.some((call) => call[0] === "openProviderAuth")).toBe(false);
    expect(screenText(app)).toContain("3 Sign in");
  });

  test("an agent that is already added shows Added and cannot be added again", async () => {
    const config = serverConfig({
      providerInstances: { acpRegistry_goose: { driver: "acpRegistry", config: { source: "registry", agentId: "goose" } } },
    });
    const { app, calls } = await openMore({ config });
    expect(screenText(app)).toContain("[Added]");
    await click(app, "[Added]");
    expect(calls.filter((call) => call[0] === "prepare")).toEqual([]);
  });

  test("Next without choosing an agent shows web's message", async () => {
    const { app } = await openMore();
    await click(app, "[Enter manually]");
    await click(app, "[Search registry]");
    await click(app, "[Next]");
    expect(screenText(app)).toContain("Select an ACP or configure one manually.");
  });

  test("Local ACP command: executable, arguments and variables go into the created instance", async () => {
    const { app, calls } = await openMore();
    await click(app, "[Local ACP command]");
    const screen = screenText(app);
    expect(screen).toContain("Local ACP command");
    expect(screen).toContain("Run an installed ACP executable on Laptop.");
    expect(screen).toContain("Executable");
    expect(screen).toContain("[Search registry]");

    await clickField(app, "Executable name or path on this environment.");
    await type(app, "dsh");
    await key(app, "enter");
    await click(app, "[Add argument]");
    await clickField(app, "Argument 1");
    await type(app, "--stdio");
    await key(app, "enter");
    await key(app, "down", "down", "down", "enter");
    await clickField(app, "Environment variable name 1");
    await type(app, "DSH_TOKEN");
    await key(app, "enter");
    await clickField(app, "Environment variable value 1");
    await type(app, "s3cret");
    await key(app, "enter");
    expect(screenText(app)).not.toContain("s3cret");
    await click(app, "[Next]");
    expect(screenText(app)).toContain("[Add instance]");
    await click(app, "[Add instance]");
    expect(creates(calls)).toEqual([
      [
        "create",
        "env",
        "acpRegistry_local_acp",
        {
          driver: "acpRegistry",
          enabled: true,
          displayName: "Local ACP",
          config: { source: "local", commandArgs: ["--stdio"], commandPath: "dsh" },
          environment: [{ name: "DSH_TOKEN", value: "s3cret", sensitive: true }],
        },
        { announceAs: "ACP Registry" },
      ],
    ]);
  });

  test("a policy that leaves out the ACP Registry hides the search and its divider", async () => {
    const config = serverConfig({}, { managedPolicy: { organization: "Acme", limits: { providers: { allowedDrivers: ["codex", "fx"] } } } });
    const { app } = await openMore({ config });
    const screen = screenText(app);
    expect(screen).toContain("( ) fx");
    expect(screen).not.toContain("Search ACP Registry");
    expect(screen).not.toContain("ACP Registry ──");
    expect(screen).not.toContain("Claude");
  });
});

describe("Connect a ChatGPT account instead", () => {
  test("names the account, creates a managed Codex instance and stays open on its sign-in", async () => {
    const { app, calls } = mount({ returnTo: "settings" });
    await flush(app);
    await click(app, "[Connect a ChatGPT account instead]");
    const screen = screenText(app);
    expect(screen).toContain("Add ChatGPT account");
    expect(screen).toContain("Account name");
    expect(screen).toContain("Personal");
    await key(app, ...erase(8));
    await type(app, "Work");
    await key(app, "enter");
    expect(creates(calls)).toEqual([]);
    const [call] = calls.filter((candidate) => candidate[0] === "addChatGptAccount");
    expect(call![1]).toBe("env");
    expect(call![2]).toMatch(/^codex_[0-9a-f-]{36}$/);
    expect(call![3]).toEqual({
      driver: "codex",
      displayName: "ChatGPT - Work",
      enabled: true,
      config: { enabled: true, setupMode: "managed" },
    });
    expect(calls).toContainEqual(["created", "env", call![2]]);
    // web's ManagedCodexSetup `autoStart`: the account's sign-in starts on its own.
    expect(calls).toContainEqual(["watchSignIn", "env", call![2], { autoStart: {} }]);
    expect(calls.some((callEntry) => callEntry[0] === "openProviderAuth")).toBe(false);
    expect(screenText(app)).toContain("[Finish later]");
  });

  test("until the new account is in the provider list the dialog says the managed setup is being prepared", async () => {
    const { app, calls } = mount();
    await flush(app);
    await click(app, "[Connect a ChatGPT account instead]");
    await key(app, "enter");
    expect(calls.some((candidate) => candidate[0] === "addChatGptAccount")).toBe(true);
    await flush(app);
    expect(screenText(app)).toContain("Codex runtime");
    expect(screenText(app)).toContain("Preparing managed setup.");
  });

  test("the dialog closes itself once the new account connects with its plan shared", async () => {
    const { app, calls, harness } = mount({ returnTo: "settings" });
    await flush(app);
    await click(app, "[Connect a ChatGPT account instead]");
    await key(app, "enter");
    const [call] = calls.filter((candidate) => candidate[0] === "addChatGptAccount");
    const instanceId = call![2] as string;
    const connected = {
      instanceId,
      driver: "codex",
      displayName: "ChatGPT - Personal",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated", subscriptionSharing: true },
      models: [],
      slashCommands: [],
      skills: [],
      setup: { canAuthenticate: true, canInstall: true },
    };
    const environment = harness.state.environments![0]!;
    harness.state = {
      ...harness.state,
      environments: [{ ...environment, serverConfig: { ...environment.serverConfig!, providers: [connected] } as never }],
    };
    await flush(app);
    expect(harness.calls).toContainEqual(["setModal", { kind: "settings" }]);
    expect(calls.at(-1)).toEqual(["watchSignIn", "env", null]);
  });

  test("Cancel of the new account's sign-in also closes the dialog (web's onSignInCancelled)", async () => {
    const { app, calls, harness } = mount({ returnTo: "settings" });
    const cancelled: string[] = [];
    Object.assign(harness.actions, {
      providerAuth: {
        cancel: async () => {
          cancelled.push("cancel");
          return true;
        },
      },
    });
    await flush(app);
    await click(app, "[Connect a ChatGPT account instead]");
    await key(app, "enter");
    const [call] = calls.filter((candidate) => candidate[0] === "addChatGptAccount");
    const instanceId = call![2] as string;
    const provider = {
      instanceId,
      driver: "codex",
      displayName: "ChatGPT - Personal",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "unauthenticated" },
      models: [],
      slashCommands: [],
      skills: [],
      setup: { canAuthenticate: true, canInstall: true },
    };
    const environment = harness.state.environments![0]!;
    harness.state = {
      ...harness.state,
      environments: [{ ...environment, serverConfig: { ...environment.serverConfig!, providers: [provider] } as never }],
      providerAuth: {
        environmentId: "env",
        instanceId,
        provider: provider as never,
        managedCodex: true,
        readOnly: false,
        callbackMode: "server",
        auth: { instanceId, phase: "waiting", flowId: "flow-1", authorizationUrl: "https://auth.openai.com/a", expiresAt: null, message: null } as never,
        authError: null,
        install: { phase: "idle", installedVersion: "0.1.0", version: "0.1.0", source: "managed", downloadedBytes: 0, totalBytes: null, operationId: null } as never,
        installError: null,
        pending: false,
        error: null,
        awaitingSignIn: true,
        requestedMethodId: "chatgpt",
        startingAutomatically: false,
      },
    };
    await flush(app);
    await click(app, "[Cancel]");
    expect(cancelled).toEqual(["cancel"]);
    expect(harness.calls).toContainEqual(["setModal", { kind: "settings" }]);
  });

  test("Cancel closes the dialog", async () => {
    const { app, harness } = mount();
    await flush(app);
    await click(app, "[Connect a ChatGPT account instead]");
    await click(app, "[Cancel]");
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "none" }]);
  });
});
