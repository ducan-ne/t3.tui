/**
 * The Add provider wizard's state (tui/src/state/addProviderWizard.ts) driven through fake actions:
 * the exact instance each path hands to `actions.providerInstances.create`, id derivation and collisions,
 * validation messages, navigation, the ACP Registry search and prepare, and the ChatGPT account screen.
 */
import { afterEach, describe, expect, test } from "bun:test";

import type { AcpRegistryPrepareOutcome, AcpRegistrySearchOutcome } from "../../src/state/acpRegistry.ts";
import {
  createAddProviderWizard,
  type AddProviderDeps,
  type AddProviderEnvironment,
  type AddProviderWizard,
} from "../../src/state/addProviderWizard.ts";
import { newEnvironmentDraftRow } from "../../src/state/providerSettingsFields.ts";
import type { SignInSource } from "../../src/state/providerWizardSignIn.ts";
import type { AcpRegistrySearchAgent, ManagedPolicySummary, ProviderInstanceConfig } from "../../src/t3-bridge/index.ts";

type CreateCall = { readonly instanceId: string; readonly instance: Record<string, unknown>; readonly options: { readonly announceAs?: string } };

const agent = (overrides: Partial<AcpRegistrySearchAgent> = {}): AcpRegistrySearchAgent =>
  ({
    id: "pi-acp",
    name: "Pi",
    version: "1.2.0",
    description: "A coding agent",
    authors: [],
    license: null,
    website: "https://pi.example",
    repository: null,
    icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
    distribution: "npx",
    integrity: "sha256-x",
    ...overrides,
  }) as unknown as AcpRegistrySearchAgent;

const policy = (limits: Record<string, unknown>) => ({ organization: "Acme", limits }) as unknown as ManagedPolicySummary;

function setup(
  options: {
    readonly environment?: Partial<AddProviderEnvironment>;
    readonly createResult?: boolean;
    readonly search?: (query: string) => Promise<AcpRegistrySearchOutcome>;
    readonly prepare?: (agentId: string) => Promise<AcpRegistryPrepareOutcome>;
    readonly noRegistry?: boolean;
    readonly debounceMs?: number;
    readonly signInSource?: SignInSource;
  } = {},
) {
  const calls = {
    create: [] as CreateCall[],
    chatGptAccounts: [] as { instanceId: string; instance: Record<string, unknown> }[],
    signIn: [] as string[],
    signInOptions: [] as unknown[],
    created: [] as string[],
    close: 0,
    changed: 0,
    search: [] as string[],
    prepare: [] as string[],
  };
  let environment: AddProviderEnvironment = {
    environmentLabel: "Laptop",
    providerInstances: {},
    managedPolicy: undefined,
    canManage: true,
    ...options.environment,
  };
  let uuid = 0;
  const deps: AddProviderDeps = {
    environment: () => environment,
    create: async (instanceId, instance, createOptions) => {
      calls.create.push({ instanceId, instance: instance as unknown as Record<string, unknown>, options: createOptions });
      return options.createResult ?? true;
    },
    addChatGptAccount: async (instanceId, instance) => {
      calls.chatGptAccounts.push({ instanceId, instance: instance as unknown as Record<string, unknown> });
      return options.createResult ?? true;
    },
    created: (instanceId) => calls.created.push(instanceId),
    watchSignIn: (instanceId, signInOptions) => {
      if (instanceId !== null) calls.signIn.push(instanceId);
      if (signInOptions !== undefined) calls.signInOptions.push(signInOptions);
    },
    signInSource: () => options.signInSource ?? { provider: undefined, auth: null, authError: null },
    close: () => {
      calls.close += 1;
    },
    ...(options.noRegistry
      ? {}
      : {
          acpRegistry: {
            search: async (query: string) => {
              calls.search.push(query);
              return options.search ? options.search(query) : { ok: true as const, agents: [] };
            },
            prepare: async (agentId: string) => {
              calls.prepare.push(agentId);
              return options.prepare
                ? options.prepare(agentId)
                : { ok: true as const, result: { agentId, version: "1.2.1", distribution: "npx", prepared: true } as never };
            },
          },
        }),
    randomUUID: () => `uuid-${++uuid}`,
    changed: () => {
      calls.changed += 1;
    },
    searchDebounceMs: options.debounceMs ?? 0,
  };
  const wizard = createAddProviderWizard(deps);
  wizards.push(wizard);
  return {
    wizard,
    calls,
    setEnvironment: (next: Partial<AddProviderEnvironment>) => {
      environment = { ...environment, ...next };
    },
  };
}

const wizards: AddProviderWizard[] = [];
afterEach(() => {
  for (const wizard of wizards.splice(0)) wizard.dispose();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a configured driver (Config step)", () => {
  test("label, accent colour and config become the instance; the driver's label announces it", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.setLabel("Work");
    wizard.setAccentColor("#AABBCC");
    expect(wizard.view().instanceId).toBe("claudeAgent_work");
    wizard.navigateToStep(1);
    wizard.navigateToStep(2);
    expect(wizard.state().step).toBe(2);
    wizard.setConfig({ binaryPath: "/opt/claude" });
    await wizard.save();
    expect(calls.create).toEqual([
      {
        instanceId: "claudeAgent_work",
        instance: { driver: "claudeAgent", enabled: true, displayName: "Work", accentColor: "#AABBCC", config: { binaryPath: "/opt/claude" } },
        options: { announceAs: "Claude" },
      },
    ]);
    expect(calls.close).toBe(1);
    expect(calls.signIn).toEqual([]);
  });

  test("an empty config and no colour leave both keys out, and a blank label leaves out displayName", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("opencode");
    wizard.setLabel("   ");
    wizard.setAccentColor("not-a-colour");
    await wizard.save();
    expect(calls.create[0]!.instanceId).toBe("opencode");
    expect(calls.create[0]!.instance).toEqual({ driver: "opencode", enabled: true });
  });

  test("an untouched wizard adds the first featured driver under its own label", async () => {
    const { wizard, calls } = setup();
    expect(wizard.state().driver).toBe("codex");
    wizard.selectDriver("opencode");
    await wizard.save();
    expect(calls.create[0]).toEqual({
      instanceId: "opencode",
      instance: { driver: "opencode", enabled: true, displayName: "OpenCode" },
      options: { announceAs: "OpenCode" },
    });
  });

  test("the config step writes a field the way the editor does and drops a cleared one", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("opencode");
    wizard.setConfig({ serverUrl: "http://127.0.0.1:4096", forkOwned: 1 });
    wizard.setConfig(undefined);
    expect(wizard.state().configByDriver).toEqual({});
    wizard.setConfig({ binaryPath: "/bin/opencode" });
    await wizard.save();
    expect(calls.create[0]!.instance.config).toEqual({ binaryPath: "/bin/opencode" });
  });
});

describe("Codex", () => {
  test("Sign in to Codex creates an existing-setup instance under the next free codex id and continues to its sign-in step", async () => {
    const { wizard, calls } = setup();
    expect(wizard.view().footer.map((button) => button.label)).toEqual(["Cancel", "Configure manually", "Sign in to Codex"]);
    wizard.pressFooter("sign-in-codex");
    await settle();
    expect(calls.create).toEqual([
      {
        instanceId: "codex_2",
        instance: { driver: "codex", enabled: true, displayName: "Codex", config: { setupMode: "existing" } },
        options: {},
      },
    ]);
    expect(calls.signIn).toEqual(["codex_2"]);
    expect(calls.created).toEqual(["codex_2"]);
    expect(wizard.state().createdInstanceId).toBe("codex_2");
    expect(wizard.state().step).toBe(2);
    expect(calls.close).toBe(0);
  });

  test("Configure manually keeps the config and still sets the existing setup mode", async () => {
    const { wizard, calls } = setup();
    wizard.setLabel("Home");
    wizard.pressFooter("configure-manually");
    expect(wizard.state().step).toBe(1);
    wizard.navigateToStep(2);
    wizard.setConfig({ homePath: "~/.codex-home" });
    await wizard.save();
    expect(calls.create[0]).toEqual({
      instanceId: "codex_home",
      instance: { driver: "codex", enabled: true, displayName: "Home", config: { homePath: "~/.codex-home", setupMode: "existing" } },
      options: { announceAs: "Codex" },
    });
  });

  test("an existing codex_2 moves the id on to codex_3", () => {
    const { wizard } = setup({ environment: { providerInstances: { codex_2: { driver: "codex" } } as never } });
    expect(wizard.view().instanceId).toBe("codex_3");
  });

  test("Sign in to Codex is disabled without providers:manage or with an invalid id", async () => {
    const { wizard, calls, setEnvironment } = setup({ environment: { canManage: false } });
    expect(wizard.view().footer.at(-1)).toMatchObject({ id: "sign-in-codex", disabled: true });
    wizard.pressFooter("sign-in-codex");
    await settle();
    expect(calls.create).toEqual([]);
    setEnvironment({ canManage: true });
    wizard.setInstanceId("9lives");
    expect(wizard.view().footer.at(-1)).toMatchObject({ disabled: true });
  });

  test("a policy that pins setupMode hides the ChatGPT account route", () => {
    const { wizard } = setup({
      environment: { managedPolicy: policy({ providers: { lockedInstanceFields: { codex: ["config.setupMode"] } } }) },
    });
    expect(wizard.view().offerChatGptAccount).toBe(false);
    expect(wizard.view().driverLocks?.reason).toBe("Managed by Acme.");
    expect(setup().wizard.view().offerChatGptAccount).toBe(true);
  });
});

describe("multiple accounts note", () => {
  test("shows for Codex or Claude once an account of that driver is signed in", () => {
    const providers = [{ driver: "codex", auth: { status: "authenticated" } }, { driver: "claudeAgent", auth: { status: "unauthenticated" } }];
    const { wizard } = setup({ environment: { providers } });
    expect(wizard.view().multipleAccountsNote).toBe("We do not recommend managing multiple Codex accounts in T3 Code.");
    wizard.selectDriver("claudeAgent");
    expect(wizard.view().multipleAccountsNote).toBeNull();
    wizard.selectDriver("opencode");
    expect(wizard.view().multipleAccountsNote).toBeNull();
  });
});

describe("identity validation and navigation", () => {
  test("an invalid override blocks Identity → Config with web's message and shows it", () => {
    const { wizard } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.navigateToStep(1);
    wizard.setInstanceId("");
    expect(wizard.view().showInstanceIdError).toBe(false);
    wizard.navigateToStep(2);
    expect(wizard.state().step).toBe(1);
    expect(wizard.view().showInstanceIdError).toBe(true);
    expect(wizard.view().instanceIdError).toBe("Instance ID is required.");
    wizard.setInstanceId("bad id");
    expect(wizard.view().instanceIdError).toBe("Instance ID must start with a letter and use only letters, digits, '-', or '_'.");
    wizard.setInstanceId("a".repeat(65));
    expect(wizard.view().instanceIdError).toBe("Instance ID must be 64 characters or fewer.");
    wizard.setInstanceId("claudeAgent");
    expect(wizard.view().instanceIdError).toBe("An instance named 'claudeAgent' already exists.");
    wizard.setInstanceId("claude_ok");
    wizard.navigateToStep(2);
    expect(wizard.state().step).toBe(2);
  });

  test("save refuses an invalid id and creates nothing", async () => {
    const { wizard, calls } = setup({ environment: { providerInstances: { claudeAgent_work: { driver: "claudeAgent" } } as never } });
    wizard.selectDriver("claudeAgent");
    wizard.setInstanceId("claudeAgent_work");
    await wizard.save();
    expect(calls.create).toEqual([]);
    expect(wizard.view().instanceIdError).toBe("An instance named 'claudeAgent_work' already exists.");
    expect(wizard.view().showInstanceIdError).toBe(true);
  });

  test("a label that collides derives the next free id, an override is taken as typed", async () => {
    const { wizard, calls } = setup({ environment: { providerInstances: { claudeAgent_work: { driver: "claudeAgent" } } as never } });
    wizard.selectDriver("claudeAgent");
    wizard.setLabel("Work");
    expect(wizard.view().instanceId).toBe("claudeAgent_work_2");
    wizard.setInstanceId("mine");
    await wizard.save();
    expect(calls.create[0]!.instanceId).toBe("mine");
    expect(calls.create[0]!.instance.displayName).toBe("Work");
  });

  test("identity drafts are kept per driver", () => {
    const { wizard } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.setLabel("Work");
    wizard.selectDriver("opencode");
    expect(wizard.view().label).toBe("OpenCode");
    wizard.selectDriver("claudeAgent");
    expect(wizard.view().label).toBe("Work");
  });

  test("Back steps back, Cancel at step 0 closes, Enter in the identity field advances", () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    expect(wizard.view().footer[0]!.label).toBe("Cancel");
    wizard.pressFooter("next");
    expect(wizard.state().step).toBe(1);
    expect(wizard.view().footer.map((button) => button.label)).toEqual(["Back", "Next"]);
    wizard.identityEnter();
    expect(wizard.state().step).toBe(2);
    expect(wizard.view().footer.map((button) => button.label)).toEqual(["Back", "Add instance"]);
    wizard.pressFooter("back");
    expect(wizard.state().step).toBe(1);
    wizard.pressFooter("back");
    wizard.pressFooter("back");
    expect(calls.close).toBe(1);
  });

  test("Enter in the identity field of an invalid id does not advance", () => {
    const { wizard } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.navigateToStep(1);
    wizard.setInstanceId("1x");
    wizard.identityEnter();
    expect(wizard.state().step).toBe(1);
  });

  test("a driver with no config fields has nothing to configure", () => {
    const { wizard } = setup();
    wizard.selectDriver("cursor");
    expect(wizard.view().hasConfigFields).toBe(false);
    wizard.selectDriver("codex");
    expect(wizard.view().hasConfigFields).toBe(true);
  });
});

describe("create outcomes and scope", () => {
  test("a failed create keeps the wizard open for another try", async () => {
    const { wizard, calls } = setup({ createResult: false });
    wizard.selectDriver("claudeAgent");
    await wizard.save();
    expect(calls.create).toHaveLength(1);
    expect(calls.close).toBe(0);
    expect(wizard.state().saving).toBe(false);
    expect(wizard.state().createdInstanceId).toBeNull();
  });

  test("without providers:manage nothing is sent", async () => {
    const { wizard, calls } = setup({ environment: { canManage: false } });
    wizard.selectDriver("claudeAgent");
    wizard.navigateToStep(1);
    wizard.navigateToStep(2);
    expect(wizard.view().footer.at(-1)).toMatchObject({ id: "add", disabled: true });
    await wizard.save();
    expect(calls.create).toEqual([]);
  });

  test("a second save while one is in flight, or after one succeeded, sends nothing", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    await Promise.all([wizard.save(), wizard.save()]);
    await wizard.save();
    expect(calls.create).toHaveLength(1);
  });
});

describe("managed policy", () => {
  test("drivers outside the allowed list are not offered, and the first allowed one is selected", () => {
    const { wizard } = setup({ environment: { managedPolicy: policy({ providers: { allowedDrivers: ["claudeAgent", "fx"] } }) } });
    const { options } = wizard.view();
    expect(options.featured.map((option) => String(option.driverKind))).toEqual(["claudeAgent"]);
    expect(options.more.map((option) => String(option.driverKind))).toEqual(["fx"]);
    expect(options.acpRegistryAllowed).toBe(false);
    expect(wizard.state().driver).toBe("claudeAgent");
  });

  test("with only the ACP Registry allowed it is the starting driver", () => {
    const { wizard } = setup({ environment: { managedPolicy: policy({ providers: { allowedDrivers: ["acpRegistry"] } }) } });
    expect(wizard.view().options.acpRegistryAllowed).toBe(true);
    expect(wizard.state().driver).toBe("acpRegistry");
  });

  test("the ACP Registry search does not start when the policy leaves it out", async () => {
    const { wizard, calls } = setup({ environment: { managedPolicy: policy({ providers: { allowedDrivers: ["codex"] } }) } });
    wizard.start();
    await settle();
    expect(calls.search).toEqual([]);
  });
});

describe("ACP Registry agents", () => {
  test("search lists the registry and leaves out agents a first-class driver covers", async () => {
    const { wizard, calls } = setup({
      search: async () => ({ ok: true, agents: [agent({ id: "goose", name: "Goose" }), agent({ id: "codex-acp", name: "Codex ACP" }), agent({ id: "pi-acp" }), agent({ id: "devin", name: "Devin" })] }),
    });
    wizard.start();
    await settle();
    expect(calls.search).toEqual([""]);
    expect(wizard.state().registry.results?.map((entry) => entry.id)).toEqual(["goose", "devin"]);
    expect(wizard.state().registry.loading).toBe(false);
  });

  test("typing searches after the debounce with the latest text only; a stale answer is dropped", async () => {
    const answers = new Map<string, (outcome: AcpRegistrySearchOutcome) => void>();
    const { wizard, calls } = setup({ search: (query) => new Promise((resolve) => answers.set(query, resolve)), debounceMs: 1 });
    wizard.typeRegistryQuery("p");
    wizard.typeRegistryQuery("pi");
    await settle();
    expect(calls.search).toEqual(["pi"]);
    wizard.typeRegistryQuery("pix");
    await settle();
    answers.get("pix")!({ ok: true, agents: [agent({ id: "pix-acp", name: "Pix" })] });
    await settle();
    answers.get("pi")!({ ok: true, agents: [agent()] });
    await settle();
    expect(wizard.state().registry.results?.map((entry) => entry.id)).toEqual(["pix-acp"]);
  });

  test("submitting searches at once with the trimmed query; a failed search shows its error", async () => {
    const { wizard, calls } = setup({ search: async () => ({ ok: false, error: "Registry unreachable." }), debounceMs: 1000 });
    wizard.typeRegistryQuery("  pi  ");
    await wizard.submitRegistryQuery();
    expect(calls.search).toEqual(["pi"]);
    expect(wizard.state().registry.text).toBe("pi");
    expect(wizard.state().registry.error).toBe("Registry unreachable.");
  });

  test("Add prepares the agent, then fills the identity step and creates it with the prepared version", async () => {
    const { wizard, calls } = setup({
      environment: { providerInstances: { acpRegistry_pi: { driver: "acpRegistry", config: { agentId: "pi-acp" } } } as never },
    });
    await wizard.prepareAgent(agent());
    expect(calls.prepare).toEqual(["pi-acp"]);
    const state = wizard.state();
    expect(state.step).toBe(1);
    expect(state.selectedAcp).toMatchObject({ id: "pi-acp", version: "1.2.1", name: "Pi" });
    expect(state.configByDriver.acpRegistry).toEqual({
      agentId: "pi-acp",
      distribution: "auto",
      registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
    });
    expect(wizard.view().instanceId).toBe("acpRegistry_pi_2");
    expect(wizard.view().summaries).toEqual(["Pi", "Pi", null]);
    expect(wizard.view().footer.map((button) => button.label)).toEqual(["Back", "Continue to sign-in"]);
    await wizard.save();
    expect(calls.create).toEqual([
      {
        instanceId: "acpRegistry_pi_2",
        instance: {
          driver: "acpRegistry",
          enabled: true,
          displayName: "Pi",
          config: {
            agentId: "pi-acp",
            distribution: "auto",
            registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/pi-acp.svg",
          },
        },
        options: {},
      },
    ]);
    expect(calls.signIn).toEqual(["acpRegistry_pi_2"]);
    expect(calls.close).toBe(0);
  });

  test("an icon outside the official registry CDN is not stored", async () => {
    const { wizard } = setup();
    await wizard.prepareAgent(agent({ icon: "https://evil.example/pi.svg" }));
    expect(wizard.state().configByDriver.acpRegistry).toEqual({ agentId: "pi-acp", distribution: "auto" });
  });

  test("Enter in the identity field and Next from it both create a registry agent", async () => {
    const first = setup();
    await first.wizard.prepareAgent(agent());
    first.wizard.identityEnter();
    await settle();
    expect(first.calls.create).toHaveLength(1);
    const second = setup();
    await second.wizard.prepareAgent(agent());
    second.wizard.navigateToStep(2);
    await settle();
    expect(second.calls.create).toHaveLength(1);
  });

  test("a failed prepare shows its error and stays on the provider step; an interrupted one is silent", async () => {
    const failing = setup({ prepare: async () => ({ ok: false, interrupted: false, error: "Download failed." }) });
    await failing.wizard.prepareAgent(agent());
    expect(failing.wizard.state().registry.prepareError).toBe("Download failed.");
    expect(failing.wizard.state().registry.preparingId).toBeNull();
    expect(failing.wizard.state().step).toBe(0);
    failing.wizard.typeRegistryQuery("x");
    expect(failing.wizard.state().registry.prepareError).toBeNull();

    const interrupted = setup({ prepare: async () => ({ ok: false, interrupted: true, error: "interrupted" }) });
    await interrupted.wizard.prepareAgent(agent());
    expect(interrupted.wizard.state().registry.prepareError).toBeNull();
  });

  test("preparing needs providers:manage and blocks navigation while it runs", async () => {
    const denied = setup({ environment: { canManage: false } });
    await denied.wizard.prepareAgent(agent());
    expect(denied.calls.prepare).toEqual([]);

    let finish!: (outcome: AcpRegistryPrepareOutcome) => void;
    const slow = setup({ prepare: () => new Promise((resolve) => (finish = resolve)) });
    const pending = slow.wizard.prepareAgent(agent());
    expect(slow.wizard.state().registry.preparingId).toBe("pi-acp");
    expect(slow.wizard.view().isPreparing).toBe(true);
    slow.wizard.back();
    slow.wizard.navigateToStep(1);
    expect(slow.wizard.state().step).toBe(0);
    finish({ ok: true, result: { agentId: "pi-acp", version: "1", distribution: "npx", prepared: true } as never });
    await pending;
    expect(slow.wizard.state().step).toBe(1);
  });

  test("Next from the provider step needs an agent or a manual id", () => {
    const { wizard } = setup();
    wizard.manualAcpConfiguration();
    wizard.searchRegistryAgain();
    wizard.navigateToStep(1);
    expect(wizard.state().step).toBe(0);
    expect(wizard.view().acpSelectionError).toBe("Select an ACP or configure one manually.");
    expect(wizard.state().hasAttemptedSubmit).toBe(true);
  });

  test("Enter manually: a typed registry id continues to the identity step and is created", async () => {
    const { wizard, calls } = setup();
    wizard.manualAcpConfiguration();
    expect(wizard.view().label).toBe("");
    expect(wizard.view().instanceId).toBe("acpRegistry_custom");
    wizard.setConfig({ agentId: "devin" });
    expect(wizard.view().summaries[0]).toBe("devin");
    wizard.navigateToStep(1);
    expect(wizard.state().step).toBe(1);
    wizard.setLabel("Devin");
    await wizard.save();
    expect(calls.create).toEqual([
      {
        instanceId: "acpRegistry_devin",
        instance: { driver: "acpRegistry", enabled: true, displayName: "Devin", config: { agentId: "devin" } },
        options: {},
      },
    ]);
    expect(calls.signIn).toEqual(["acpRegistry_devin"]);
  });
});

describe("Local ACP command", () => {
  test("starts from a local config and label, needs an executable, and creates with arguments and environment", async () => {
    const { wizard, calls } = setup();
    wizard.localAcpConfiguration();
    expect(wizard.state().configByDriver.acpRegistry).toEqual({ source: "local", commandArgs: [] });
    expect(wizard.view()).toMatchObject({ isLocalAcp: true, label: "Local ACP", instanceId: "acpRegistry_local_acp" });
    expect(wizard.view().steps).toEqual(["Provider", "Identity"]);
    expect(wizard.view().summaries[0]).toBe("Local ACP command");
    wizard.navigateToStep(1);
    expect(wizard.state().step).toBe(0);
    expect(wizard.view().acpSelectionError).toBe("Executable is required.");

    wizard.setConfig({ source: "local", commandArgs: ["--stdio"], commandPath: " dsh " });
    wizard.setEnvironmentRows([newEnvironmentDraftRow(), { name: "DSH_TOKEN", value: "s3cret", sensitive: true }]);
    wizard.navigateToStep(1);
    expect(wizard.state().step).toBe(1);
    expect(wizard.view().footer.map((button) => button.label)).toEqual(["Back", "Add instance"]);
    await wizard.save();
    expect(calls.create).toEqual([
      {
        instanceId: "acpRegistry_local_acp",
        instance: {
          driver: "acpRegistry",
          enabled: true,
          displayName: "Local ACP",
          config: { source: "local", commandArgs: ["--stdio"], commandPath: " dsh " },
          environment: [{ name: "DSH_TOKEN", value: "s3cret", sensitive: true }],
        },
        options: { announceAs: "ACP Registry" },
      },
    ]);
    expect(calls.close).toBe(1);
    expect(calls.signIn).toEqual([]);
  });

  test("without variables the instance carries no environment key", async () => {
    const { wizard, calls } = setup();
    wizard.localAcpConfiguration();
    wizard.setConfig({ source: "local", commandArgs: [], commandPath: "dsh" });
    await wizard.save();
    expect(calls.create[0]!.instance).toEqual({
      driver: "acpRegistry",
      enabled: true,
      displayName: "Local ACP",
      config: { source: "local", commandArgs: [], commandPath: "dsh" },
    });
  });

  test("a variable row that blocks publishing leaves the last published environment", async () => {
    const { wizard, calls } = setup();
    wizard.localAcpConfiguration();
    wizard.setConfig({ source: "local", commandArgs: [], commandPath: "dsh" });
    wizard.setEnvironmentRows([{ name: "OK", value: "1", sensitive: false }]);
    wizard.setEnvironmentRows([{ name: "OK", value: "1", sensitive: false }, { name: "1bad", value: "x", sensitive: true }]);
    await wizard.save();
    expect(calls.create[0]!.instance.environment).toEqual([{ name: "OK", value: "1", sensitive: false }]);
  });

  test("Search registry goes back to the registry list, and switching the source select to local makes it local", () => {
    const { wizard } = setup();
    wizard.localAcpConfiguration();
    wizard.searchRegistryAgain();
    expect(wizard.state().isManualAcpConfiguration).toBe(false);
    expect(wizard.view().isLocalAcp).toBe(false);
    wizard.manualAcpConfiguration();
    expect(wizard.view().isLocalAcp).toBe(false);
    wizard.setConfig({ source: "local" });
    expect(wizard.view().isLocalAcp).toBe(true);
    expect(wizard.view().fields.map((field) => field.key)).toEqual(["source", "commandPath"]);
  });

  test("Enter in the identity field creates a local instance", async () => {
    const { wizard, calls } = setup();
    wizard.localAcpConfiguration();
    wizard.setConfig({ source: "local", commandArgs: [], commandPath: "dsh" });
    wizard.navigateToStep(1);
    wizard.identityEnter();
    await settle();
    expect(calls.create).toHaveLength(1);
    expect(calls.close).toBe(1);
  });
});

describe("Connect a ChatGPT account instead", () => {
  test("Continue creates a managed Codex instance named ChatGPT - <name> and continues to its sign-in", async () => {
    const { wizard, calls } = setup();
    wizard.connectChatGptAccount();
    expect(wizard.state().screen).toBe("chatgpt");
    expect(wizard.state().chatgpt.name).toBe("Personal");
    wizard.setChatGptName("  Work ");
    await wizard.createChatGptAccount();
    expect(calls.chatGptAccounts).toEqual([
      {
        instanceId: "codex_uuid-1",
        instance: { driver: "codex", displayName: "ChatGPT - Work", enabled: true, config: { enabled: true, setupMode: "managed" } },
      },
    ]);
    expect(calls.create).toEqual([]);
    expect(calls.signIn).toEqual(["codex_uuid-1"]);
    // web's ManagedCodexSetup `autoStart`: the new account's sign-in starts on its own.
    expect(calls.signInOptions).toEqual([{ autoStart: {} }]);
    expect(calls.close).toBe(0);
  });

  test("the screen reads connected once the new account signs in with its plan shared (web's `connected`, which closes the dialog)", async () => {
    const provider = (auth: Record<string, unknown>) =>
      ({ instanceId: "codex_uuid-1", driver: "codex", enabled: true, installed: true, auth, setup: { canAuthenticate: true, canInstall: true } }) as never;
    const signedIn = setup({ signInSource: { provider: provider({ status: "authenticated", subscriptionSharing: true }), auth: null, authError: null } });
    expect(signedIn.wizard.view().chatGptConnected).toBe(false);
    signedIn.wizard.connectChatGptAccount();
    expect(signedIn.wizard.view().chatGptConnected).toBe(false);
    await signedIn.wizard.createChatGptAccount();
    expect(signedIn.wizard.view().chatGptConnected).toBe(true);

    const unshared = setup({ signInSource: { provider: provider({ status: "authenticated" }), auth: null, authError: null } });
    unshared.wizard.connectChatGptAccount();
    await unshared.wizard.createChatGptAccount();
    expect(unshared.wizard.view().chatGptConnected).toBe(false);
  });

  test("a blank name, a missing scope or a failed create hand off nothing", async () => {
    const blank = setup();
    blank.wizard.connectChatGptAccount();
    blank.wizard.setChatGptName("   ");
    await blank.wizard.createChatGptAccount();
    expect(blank.calls.chatGptAccounts).toEqual([]);

    const denied = setup({ environment: { canManage: false } });
    denied.wizard.connectChatGptAccount();
    await denied.wizard.createChatGptAccount();
    expect(denied.calls.chatGptAccounts).toEqual([]);

    const failed = setup({ createResult: false });
    failed.wizard.connectChatGptAccount();
    await failed.wizard.createChatGptAccount();
    expect(failed.calls.chatGptAccounts).toHaveLength(1);
    expect(failed.calls.signIn).toEqual([]);
    expect(failed.wizard.state().chatgpt.pending).toBe(false);
  });

  test("Cancel closes the wizard", () => {
    const { wizard, calls } = setup();
    wizard.connectChatGptAccount();
    wizard.cancel();
    expect(calls.close).toBe(1);
  });
});
