/**
 * The Add provider dialog (tui/src/ui/addProviderDialog.ts) driven end to end through the harness: the
 * keys and clicks a user uses, and the instance each path hands to `actions.providerInstances.create`.
 * The dialog's rules are covered in test/state/addProviderWizard.test.ts.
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
  readonly createError?: string;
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
      create: async (environmentId: string, instanceId: string, instance: unknown) => {
        calls.push(["create", environmentId, instanceId, instance]);
        return options.createError === undefined ? { created: true } : { created: false, error: options.createError };
      },
      addChatGptAccount: async (environmentId: string, instanceId: string, instance: unknown) => {
        calls.push(["addChatGptAccount", environmentId, instanceId, instance]);
        return options.createError === undefined ? { created: true } : { created: false, error: options.createError };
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
    rows: options.rows ?? 40,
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
  test("opens on the Provider step: every provider with what is already added, the agents, Cancel and Next", async () => {
    const { app, calls } = mount({ rows: 60 });
    await flush(app);
    const screen = screenText(app);
    expect(screen).toContain("Add an account or configure a provider on Laptop.");
    expect(screen).toContain("[1 Provider]");
    expect(screen).toContain("[2 Details]");
    expect(screen).toMatch(/\( \) Codex +Added/);
    expect(screen).toMatch(/\( \) Claude +Added/);
    // The first provider not set up yet is selected.
    expect(screen).toMatch(/\(●\) /);
    expect(screen).toContain("More agents");
    expect(screen).toContain("Agents from the ACP Registry, an open list of coding agents.");
    expect(screen).toContain("Set up manually [Run a local command] [Enter a registry ID]");
    expect(screen).toContain("Search ACP Registry");
    expect(screen).toContain("Goose [About] [Choose]");
    expect(screen).toContain("[Cancel]");
    expect(screen).toContain("[Next]");
    expect(screen).not.toContain("Show more");
    expect(calls.filter((call) => call[0] === "search")).toEqual([["search", "env", ""]]);
  });

  test("Next opens Details; Enter in the name adds the provider, closes to Settings and starts no sign-in", async () => {
    const { app, harness, calls } = mount({ returnTo: "settings" });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    const screen = screenText(app);
    expect(screen).toContain("[1 Provider: Claude]");
    expect(screen).toContain("Claude 2");
    expect(screen).toContain("Accent color");
    expect(screen).toContain("Optional marker shown in the picker.");
    expect(screen).toContain("[▸ Advanced]");
    expect(screen).not.toContain("Instance ID");
    expect(screen).toContain("[Back]");
    // The name is focused, so typing replaces nothing until it is erased.
    await key(app, ...erase(8));
    await type(app, "Work");
    await key(app, "enter");
    expect(creates(calls)).toEqual([["create", "env", "claudeAgent_work", { driver: "claudeAgent", enabled: true, displayName: "Work" }]]);
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
    expect(calls).toContainEqual(["created", "env", "claudeAgent_work"]);
    expect(calls.some((call) => call[0] === "watchSignIn")).toBe(false);
  });

  test("Advanced holds the instance id and the provider's settings", async () => {
    const { app, calls } = mount({ returnTo: "settings", rows: 60 });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await click(app, "[▸ Advanced]");
    const screen = screenText(app);
    expect(screen).toContain("Instance ID");
    expect(screen).toContain("How settings files refer to this provider. It can't be changed later.");
    expect(screen).toContain("Command");
    expect(screen).toContain("Launch arguments");
    await clickField(app, "Program to run, as a name or a full path.");
    await type(app, "/opt/claude");
    await click(app, "[Add provider]");
    expect((creates(calls)[0]![3] as { config?: unknown }).config).toEqual({ binaryPath: "/opt/claude" });
  });

  test("an id typed wrong says so at once, and Add opens Advanced on it", async () => {
    const { app, calls } = mount({ rows: 60 });
    await flush(app);
    await click(app, "( ) OpenCode");
    await click(app, "[Next]");
    await click(app, "[▸ Advanced]");
    await clickField(app, "How settings files refer to this provider.");
    await key(app, ...erase(12));
    await type(app, "9x");
    expect(screenText(app)).toContain("Start the ID with a letter, then use only letters, digits, '-', or '_'.");
    await click(app, "[▾ Advanced]");
    await click(app, "[Add provider]");
    expect(screenText(app)).toContain("Start the ID with a letter");
    expect(creates(calls)).toEqual([]);
  });

  test("Back returns to the Provider step with the choice still selected, keeping the draft", async () => {
    const { app } = mount({ rows: 60 });
    await flush(app);
    await click(app, "( ) OpenCode");
    await click(app, "[Next]");
    await key(app, ...erase(12));
    await type(app, "Mine");
    await click(app, "[Back]");
    expect(screenText(app)).toContain("(●) OpenCode");
    await click(app, "[2 Details]");
    expect(screenText(app)).toContain("❯ Mine");
  });

  test("a secret setting is masked and Clear drops it", async () => {
    const { app, calls } = mount({ rows: 60 });
    await flush(app);
    await click(app, "( ) OpenCode");
    await click(app, "[Next]");
    await click(app, "[▸ Advanced]");
    await clickField(app, "Only if that server asks for one.");
    await type(app, "hunter2");
    expect(screenText(app)).not.toContain("hunter2");
    await key(app, "up");
    expect(screenText(app)).toContain("[Clear Server password]");
    await click(app, "[Clear Server password]");
    expect(screenText(app)).not.toContain("[Clear Server password]");
    await click(app, "[Add provider]");
    expect((creates(calls)[0]![3] as { config?: unknown }).config).toBeUndefined();
  });

  test("a value a setting rejects is not stored and holds the add back", async () => {
    const { app, calls } = mount({ rows: 60 });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await click(app, "[▸ Advanced]");
    await clickField(app, "From 100,000 to 1,000,000 tokens.");
    await type(app, "300k");
    await click(app, "[Add provider]");
    expect(screenText(app)).toContain("Enter a valid value. It was not saved.");
    expect(creates(calls)).toEqual([]);
  });

  test("a policy that pins a config key shows it inert with the reason", async () => {
    const config = serverConfig(
      {},
      { managedPolicy: { organization: "Acme", limits: { providers: { lockedInstanceFields: { claudeAgent: ["config.binaryPath"] } } } } },
    );
    const { app } = mount({ config, rows: 60 });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await click(app, "[▸ Advanced]");
    const screen = screenText(app);
    expect(screen).toContain("Command: —  Managed by Acme.");
    expect(screen).toContain("Config folder");
  });

  test("Cancel closes to the page that opened it, or to nothing; Esc does too", async () => {
    const settings = mount({ returnTo: "settings" });
    await flush(settings.app);
    await click(settings.app, "[Cancel]");
    expect(settings.harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
    const none = mount();
    await flush(none.app);
    await key(none.app, "escape");
    expect(none.harness.calls.at(-1)).toEqual(["setModal", { kind: "none" }]);
  });

  test("without providers:manage the dialog says so and Add provider is disabled", async () => {
    const { app, calls } = mount({ manage: false });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    expect(screenText(app)).toContain("This session can view providers but can't change their settings.");
    await click(app, "[Add provider]");
    expect(creates(calls)).toEqual([]);
  });

  test("a failed add shows the reason in the dialog, which stays open", async () => {
    const { app, harness } = mount({ createError: "revision conflict" });
    await flush(app);
    await click(app, "( ) Claude");
    await click(app, "[Next]");
    await click(app, "[Add provider]");
    expect(screenText(app)).toContain("revision conflict");
    expect(screenText(app)).toContain("[Add provider]");
    expect(harness.calls.filter((call) => call[0] === "setModal")).toEqual([]);
  });

  test("Codex says it uses the CLI's sign-in, and offers a ChatGPT account instead", async () => {
    const { app } = mount();
    await flush(app);
    await click(app, "( ) Codex");
    await click(app, "[Next]");
    expect(screenText(app)).toContain("Uses the Codex CLI on Laptop and its sign-in.");
    await click(app, "[Connect a ChatGPT account instead]");
    const screen = screenText(app);
    expect(screen).toContain("Use Codex CLI instead");
    expect(screen).toContain("With a ChatGPT account, T3 Code installs its own copy of Codex");
    expect(screen).not.toContain("Accent color");
    expect(screen).toContain("[Continue]");
    await click(app, "[Use the Codex CLI]");
    expect(screenText(app)).toContain("Accent color");
  });
});

describe("agents from the ACP Registry", () => {
  test("Enter searches at once, About opens the agent's page, Esc clears the query before it closes", async () => {
    const { app, calls, opened, harness } = mount({ rows: 60 });
    await flush(app);
    await clickField(app, "Search ACP Registry");
    await type(app, "goose");
    await key(app, "enter");
    expect(calls).toContainEqual(["search", "env", "goose"]);
    await click(app, "[About]");
    expect(opened).toEqual(["https://goose.example/docs"]);
    await clickField(app, "Search ACP Registry");
    await key(app, "escape");
    expect(harness.calls.filter((call) => call[0] === "setModal")).toEqual([]);
    expect(screenText(app)).toContain("Search agents…");
    await key(app, "escape");
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "none" }]);
  });

  test("Choose downloads the agent and opens its Details; Add provider creates it and closes", async () => {
    const { app, calls, harness, opened } = mount({ returnTo: "settings", rows: 60 });
    await flush(app);
    await click(app, "[Choose]");
    expect(calls).toContainEqual(["prepare", "env", "goose"]);
    const screen = screenText(app);
    expect(screen).toContain("Goose");
    expect(screen).toContain("Version 1.2.1");
    await click(app, "[Source]");
    expect(opened).toEqual(["https://github.com/example/goose"]);
    await click(app, "[Add provider]");
    expect(creates(calls)[0]!.slice(2)).toEqual([
      "acpRegistry_goose",
      {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Goose",
        config: { agentId: "goose", distribution: "auto", registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/goose.svg" },
      },
    ]);
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "settings" }]);
    expect(calls.some((call) => call[0] === "watchSignIn")).toBe(false);
  });

  test("an agent that is already added reads Added and cannot be chosen", async () => {
    const config = serverConfig({ providerInstances: { goose: { driver: "acpRegistry", config: { agentId: "goose" } } } });
    const { app } = mount({ config, rows: 60 });
    await flush(app);
    expect(screenText(app)).toContain("Goose [About] Added");
    expect(screenText(app)).not.toContain("[Choose]");
  });

  test("Run a local command: command, arguments and variables go into the created instance", async () => {
    const { app, calls } = mount({ returnTo: "settings", rows: 70 });
    await flush(app);
    await click(app, "[Run a local command]");
    expect(screenText(app)).toContain("[1 Provider: Local command]");
    await type(app, "DeepSeek");
    await click(app, "[Add provider]");
    expect(screenText(app)).toContain("Enter the command that starts the agent.");
    // The command is what is missing, so it is focused.
    await type(app, "dsh");
    await click(app, "[Add argument]");
    await clickField(app, "Argument 1");
    await type(app, "--acp");
    await click(app, "[▸ Advanced]");
    expect(screenText(app)).toContain("Set each time this provider starts, for example an API key or a base URL.");
    await click(app, "[Add variable]");
    await clickField(app, "Environment variable name 1");
    await type(app, "DSH_TOKEN");
    await key(app, "down");
    await type(app, "s3cret");
    expect(screenText(app)).not.toContain("s3cret");
    await click(app, "[Add provider]");
    expect(creates(calls)[0]![3]).toEqual({
      driver: "acpRegistry",
      enabled: true,
      displayName: "DeepSeek",
      config: { source: "local", commandPath: "dsh", commandArgs: ["--acp"] },
      environment: [{ name: "DSH_TOKEN", value: "s3cret", sensitive: true, valueRedacted: false }],
    });
  });

  test("a policy that leaves out the ACP Registry hides the agents", async () => {
    const config = serverConfig({}, { managedPolicy: { organization: "Acme", limits: { providers: { allowedDrivers: ["codex", "claudeAgent"] } } } });
    const { app } = mount({ config });
    await flush(app);
    expect(screenText(app)).not.toContain("More agents");
    expect(screenText(app)).not.toContain("Set up manually");
  });
});

/** Codex's Details step, switched to a ChatGPT account, then Continue: the Add ChatGPT account screen. */
async function openChatGpt(app: TestApp): Promise<void> {
  await click(app, "( ) Codex");
  await click(app, "[Next]");
  await click(app, "[Connect a ChatGPT account instead]");
  await click(app, "[Continue]");
}

describe("Connect a ChatGPT account instead", () => {
  test("names the account, creates a managed Codex instance and stays open on its sign-in", async () => {
    const { app, calls } = mount({ returnTo: "settings" });
    await flush(app);
    await openChatGpt(app);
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
    await openChatGpt(app);
    await key(app, "enter");
    expect(calls.some((candidate) => candidate[0] === "addChatGptAccount")).toBe(true);
    await flush(app);
    expect(screenText(app)).toContain("ChatGPT account");
    expect(screenText(app)).toContain("Preparing sign-in.");
  });

  test("the dialog closes itself once the new account connects with its plan shared", async () => {
    const { app, calls, harness } = mount({ returnTo: "settings" });
    await flush(app);
    await openChatGpt(app);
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
    await openChatGpt(app);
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
    await openChatGpt(app);
    await click(app, "[Cancel]");
    expect(harness.calls.at(-1)).toEqual(["setModal", { kind: "none" }]);
  });
});
