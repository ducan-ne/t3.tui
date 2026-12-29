/**
 * The Add provider dialog's state (tui/src/state/addProviderWizard.ts) driven through fake actions, as web's
 * AddProviderInstanceDialog.tsx behaves: the Provider and Details steps, the instance each choice hands to
 * `create`, names and ids, validation, the ACP Registry search, and the ChatGPT account screen.
 */
import { afterEach, describe, expect, test } from "bun:test";

import type { AcpRegistryPrepareOutcome, AcpRegistrySearchOutcome } from "../../src/state/acpRegistry.ts";
import {
  createAddProviderWizard,
  type AddProviderDeps,
  type AddProviderEnvironment,
  type AddProviderWizard,
  type ProviderWriteOutcome,
} from "../../src/state/addProviderWizard.ts";
import { T3Providers, type AcpRegistrySearchAgent, type ManagedPolicySummary, type ServerProvider } from "../../src/t3-bridge/index.ts";

const agent = (overrides: Partial<AcpRegistrySearchAgent> = {}): AcpRegistrySearchAgent =>
  ({
    id: "goose",
    name: "Goose",
    version: "1.2.0",
    description: "A coding agent",
    authors: [],
    license: null,
    website: "https://pi.example",
    repository: null,
    icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/goose.svg",
    distribution: "npx",
    integrity: "sha256-x",
    ...overrides,
  }) as unknown as AcpRegistrySearchAgent;

const policy = (limits: Record<string, unknown>) => ({ organization: "Acme", limits }) as unknown as ManagedPolicySummary;

function setup(
  options: {
    readonly environment?: Partial<AddProviderEnvironment>;
    readonly outcome?: ProviderWriteOutcome;
    readonly search?: (query: string) => Promise<AcpRegistrySearchOutcome>;
    readonly prepare?: (agentId: string) => Promise<AcpRegistryPrepareOutcome>;
    readonly debounceMs?: number;
  } = {},
) {
  const calls = {
    create: [] as { instanceId: string; instance: Record<string, unknown> }[],
    chatGptAccounts: [] as { instanceId: string; instance: Record<string, unknown> }[],
    signIn: [] as unknown[],
    created: [] as string[],
    close: 0,
    search: [] as [string, boolean][],
    prepare: [] as string[],
  };
  let environment: AddProviderEnvironment = {
    environmentLabel: "Laptop",
    settings: { providerInstances: {} },
    managedPolicy: undefined,
    canManage: true,
    providers: [],
    ...options.environment,
  };
  let account: ServerProvider | undefined;
  let uuid = 0;
  const outcome = options.outcome ?? { created: true as const };
  const deps: AddProviderDeps = {
    environment: () => environment,
    create: async (instanceId, instance) => {
      calls.create.push({ instanceId, instance: instance as unknown as Record<string, unknown> });
      return outcome;
    },
    addChatGptAccount: async (instanceId, instance) => {
      calls.chatGptAccounts.push({ instanceId, instance: instance as unknown as Record<string, unknown> });
      return outcome;
    },
    created: (instanceId) => calls.created.push(instanceId),
    watchSignIn: (instanceId, signInOptions) => calls.signIn.push([instanceId, signInOptions]),
    provider: () => account,
    close: () => {
      calls.close += 1;
    },
    acpRegistry: {
      search: async (query, searchOptions) => {
        calls.search.push([query, searchOptions?.refresh === true]);
        return options.search ? options.search(query) : { ok: true as const, agents: [] };
      },
      prepare: async (agentId) => {
        calls.prepare.push(agentId);
        return options.prepare
          ? options.prepare(agentId)
          : { ok: true as const, result: { agentId, version: "1.2.1", distribution: "npx", prepared: true } as never };
      },
    },
    randomUUID: () => `uuid-${++uuid}`,
    changed: () => undefined,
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
    setAccount: (next: ServerProvider) => {
      account = next;
    },
  };
}

const wizards: AddProviderWizard[] = [];
afterEach(() => {
  for (const wizard of wizards.splice(0)) wizard.dispose();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const footer = (wizard: AddProviderWizard) => wizard.view().footer.map((button) => [button.label, button.disabled]);

describe("the Provider step", () => {
  test("lists every built-in provider, featured first, marking the ones already set up and selecting the first that is not", () => {
    const { wizard } = setup();
    const view = wizard.view();
    expect(view.steps).toEqual(["Provider", "Details"]);
    const definitions = T3Providers.NewProvider.NEW_PROVIDER_DEFINITIONS;
    expect(view.options.map((option) => option.driverKind)).toEqual([
      ...definitions.filter((option) => option.featured !== false),
      ...definitions.filter((option) => option.featured === false),
    ].map((option) => option.driverKind));
    // Codex and Claude are always listed, so they read as added.
    expect([view.added.has("codex"), view.added.has("claudeAgent"), view.added.has(view.selectedDriver)]).toEqual([true, true, false]);
    expect(view.selectedDriver).toBe(view.options.find((option) => !view.added.has(option.driverKind))!.driverKind);
    expect(footer(wizard)).toEqual([["Cancel", false], ["Next", false]]);
  });

  test("Next opens Details for the selected provider, Back returns with it still selected, Cancel closes", () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    expect([wizard.state().step, wizard.view().summaries[0]]).toEqual([1, "Claude"]);
    expect(footer(wizard)).toEqual([["Back", false], ["Add provider", false]]);
    wizard.pressFooter("back");
    expect([wizard.state().step, String(wizard.view().selectedDriver)]).toEqual([0, "claudeAgent"]);
    wizard.pressFooter("cancel");
    expect(calls.close).toBe(1);
  });

  test("a policy's allow-list leaves drivers and the registry out; with none left only the agents remain", () => {
    const only = setup({ environment: { managedPolicy: policy({ providers: { allowedDrivers: ["claudeAgent"] } }) } });
    expect(only.wizard.view().options.map((option) => option.driverKind)).toEqual(["claudeAgent" as never]);
    expect(only.wizard.view().agentsAllowed).toBe(false);
    only.wizard.start();
    expect(only.calls.search).toEqual([]);

    const agents = setup({ environment: { managedPolicy: policy({ providers: { allowedDrivers: ["acpRegistry"] } }) } });
    expect(agents.wizard.view().options).toEqual([]);
    expect(footer(agents.wizard)).toEqual([["Cancel", false]]);
    agents.wizard.goToStep(1);
    expect(agents.wizard.state().step).toBe(0);
  });
});

describe("names and instance ids", () => {
  test("the suggested name carries the first free number, and the id follows it without repeating it", () => {
    const { wizard } = setup({ environment: { settings: { providerInstances: { claudeAgent_2: { driver: "claudeAgent" } } as never } } });
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    expect([wizard.view().label, wizard.view().instanceId]).toEqual(["Claude 3", "claudeAgent_3"]);
    wizard.setLabel("Work");
    expect(wizard.view().instanceId).toBe("claudeAgent_work");
    wizard.setInstanceId("mine");
    wizard.setLabel("Other");
    expect(wizard.view().instanceId).toBe("mine");
  });

  test("drafts are kept per provider", () => {
    const { wizard } = setup();
    wizard.selectDriver("opencode");
    wizard.pressFooter("next");
    wizard.setLabel("Mine");
    wizard.pressFooter("back");
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    expect(wizard.view().label).not.toBe("Mine");
    wizard.pressFooter("back");
    wizard.selectDriver("opencode");
    wizard.pressFooter("next");
    expect(wizard.view().label).toBe("Mine");
  });
});

describe("Add provider", () => {
  test("creates the instance, selects it and closes, with no sign-in of its own", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    wizard.setLabel("Work");
    wizard.setAccentColor("#AABBCC");
    wizard.setConfig({ binaryPath: "/opt/claude" });
    await wizard.submit();
    expect(calls.create).toEqual([
      {
        instanceId: "claudeAgent_work",
        instance: { driver: "claudeAgent", enabled: true, displayName: "Work", accentColor: "#AABBCC", config: { binaryPath: "/opt/claude" } },
      },
    ]);
    expect([calls.created, calls.close, calls.signIn]).toEqual([["claudeAgent_work"], 1, []]);
  });

  test("Codex keeps the CLI's setup mode and closes like any other provider", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("codex");
    wizard.pressFooter("next");
    wizard.setLabel("Home");
    await wizard.submit();
    expect(calls.create[0]).toEqual({
      instanceId: "codex_home",
      instance: { driver: "codex", enabled: true, displayName: "Home", config: { setupMode: "existing" } },
    });
    expect([calls.close, calls.signIn]).toEqual([1, []]);
  });

  test("a name or id problem shows only once Add was tried, opens Advanced for the id and names what to fix", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    wizard.setLabel("");
    expect([wizard.view().nameProblem, wizard.view().advancedOpen]).toEqual([null, false]);
    expect(await wizard.submit()).toBe("label");
    expect(wizard.view().nameProblem).toBe("Enter a name.");

    wizard.setLabel("Work");
    wizard.setInstanceId("9x");
    // An id typed by hand is judged as it is typed.
    expect(wizard.view().instanceIdProblem).toBe("Start the ID with a letter, then use only letters, digits, '-', or '_'.");
    expect(await wizard.submit()).toBe("instance-id");
    expect([wizard.view().advancedOpen, calls.create]).toEqual([true, []]);
  });

  test("a rejected settings field blocks the add and opens Advanced", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    expect(await wizard.submit({ rejectedField: "advanced-autoCompactWindow" })).toBe("advanced-autoCompactWindow");
    expect([wizard.view().advancedOpen, calls.create]).toEqual([true, []]);
  });

  test("a failed add stays open with the reason, which the next edit clears", async () => {
    const { wizard, calls } = setup({ outcome: { created: false, error: "revision conflict" } });
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    await wizard.submit();
    expect([wizard.view().saveError, calls.close, calls.created]).toEqual(["revision conflict", 0, []]);
    wizard.setLabel("Again");
    expect(wizard.view().saveError).toBeNull();
  });

  test("without providers:manage the button is disabled and nothing is sent", async () => {
    const { wizard, calls } = setup({ environment: { canManage: false } });
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    expect(footer(wizard)).toEqual([["Back", false], ["Add provider", true]]);
    await wizard.submit();
    expect(calls.create).toEqual([]);
  });

  test("while one add is in flight the footer reads Adding… and a second sends nothing", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    const first = wizard.submit();
    expect(footer(wizard)).toEqual([["Back", true], ["Adding…", true]]);
    await wizard.submit();
    await first;
    expect(calls.create).toHaveLength(1);
  });

  test("Codex and Claude warn about a second account once one is signed in", () => {
    const providers = [{ driver: "codex", enabled: true, auth: { status: "authenticated" } }] as never;
    const { wizard } = setup({ environment: { providers } });
    wizard.selectDriver("codex");
    wizard.pressFooter("next");
    expect(wizard.view().multipleAccountsProvider).toBe("Codex");
    wizard.pressFooter("back");
    wizard.selectDriver("claudeAgent");
    wizard.pressFooter("next");
    expect(wizard.view().multipleAccountsProvider).toBeNull();
  });
});

describe("Codex's account choice", () => {
  test("a ChatGPT account replaces the form, Continue opens its own screen, and a locked setup mode removes the choice", async () => {
    const { wizard, calls } = setup();
    wizard.selectDriver("codex");
    wizard.pressFooter("next");
    expect(wizard.view().codexAccount).toBe("cli");
    wizard.setCodexAccount("chatgpt");
    expect(footer(wizard)).toEqual([["Back", false], ["Continue", false]]);
    await wizard.submit();
    expect([wizard.state().screen, calls.create]).toEqual(["chatgpt", []]);

    const locked = setup({ environment: { managedPolicy: policy({ providers: { lockedInstanceFields: { codex: ["config.setupMode"] } } }) } });
    locked.wizard.selectDriver("codex");
    locked.wizard.pressFooter("next");
    expect(locked.wizard.view().codexAccount).toBeNull();
  });

  test("the account screen creates a managed Codex instance and signs it in, then reads connected", async () => {
    const { wizard, calls, setAccount } = setup();
    wizard.selectDriver("codex");
    wizard.pressFooter("next");
    wizard.setCodexAccount("chatgpt");
    await wizard.submit();
    expect(wizard.state().chatgpt.name).toBe("Personal");
    wizard.setChatGptName(" Work ");
    await wizard.createChatGptAccount();
    expect(calls.chatGptAccounts).toEqual([
      {
        instanceId: "codex_uuid-1",
        instance: { driver: "codex", displayName: "ChatGPT - Work", enabled: true, config: { enabled: true, setupMode: "managed" } },
      },
    ]);
    expect([calls.created, calls.signIn, calls.close]).toEqual([["codex_uuid-1"], [["codex_uuid-1", { autoStart: {} }]], 0]);
    expect(wizard.view().chatGptConnected).toBe(false);
    setAccount({ driver: "codex", auth: { status: "authenticated", subscriptionSharing: true } } as never);
    expect(wizard.view().chatGptConnected).toBe(true);
  });

  test("a failed account add shows why and can be tried again", async () => {
    const { wizard, calls } = setup({ outcome: { created: false, error: "conflict" } });
    wizard.selectDriver("codex");
    wizard.pressFooter("next");
    wizard.setCodexAccount("chatgpt");
    await wizard.submit();
    await wizard.createChatGptAccount();
    expect([wizard.state().chatgpt.error, wizard.state().chatgpt.pending, calls.signIn]).toEqual(["conflict", false, []]);
  });
});

describe("agents from the ACP Registry", () => {
  test("search leaves out agents T3 Code runs itself; typing is debounced; submitting the same query again reloads", async () => {
    const owned = T3Providers.NewProvider.NEW_PROVIDER_DEFINITIONS.flatMap((definition) => definition.acpRegistryAgentIds ?? [])[0]!;
    const { wizard, calls } = setup({ search: async () => ({ ok: true, agents: [agent(), agent({ id: owned as never })] }) });
    wizard.start();
    await settle();
    expect(wizard.state().registry.results?.map((entry) => String(entry.id))).toEqual(["goose"]);
    wizard.typeRegistryQuery("g");
    wizard.typeRegistryQuery("go");
    await settle();
    await wizard.submitRegistryQuery();
    expect(calls.search).toEqual([["", false], ["go", false], ["go", true]]);
    wizard.retryRegistrySearch();
    expect(calls.search.at(-1)).toEqual(["go", true]);
  });

  test("Choose downloads the agent and opens Details named after it; Add provider stores the registry config and closes", async () => {
    const { wizard, calls } = setup();
    await wizard.chooseAgent(agent());
    expect(calls.prepare).toEqual(["goose"]);
    expect([wizard.state().step, wizard.view().summaries[0], wizard.view().label, wizard.view().instanceId]).toEqual([1, "Goose", "Goose", "acpRegistry_goose"]);
    await wizard.submit();
    expect(calls.create[0]!.instance).toEqual({
      driver: "acpRegistry",
      enabled: true,
      displayName: "Goose",
      config: { agentId: "goose", distribution: "auto", registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/goose.svg" },
    });
    expect([calls.close, calls.signIn]).toEqual([1, []]);
  });

  test("a failed download shows under its agent and stays on the list; an interrupted one is silent", async () => {
    const failed = setup({ prepare: async () => ({ ok: false, interrupted: false, error: "no network" }) });
    await failed.wizard.chooseAgent(agent());
    expect([failed.wizard.state().step, failed.wizard.state().registry.prepareError]).toEqual([0, { agentId: "goose", message: "no network" }]);
    const interrupted = setup({ prepare: async () => ({ ok: false, interrupted: true, error: "x" }) });
    await interrupted.wizard.chooseAgent(agent());
    expect(interrupted.wizard.state().registry.prepareError).toBeNull();
  });

  test("while an agent downloads, Next waits", async () => {
    let done: (outcome: AcpRegistryPrepareOutcome) => void = () => undefined;
    const { wizard } = setup({ prepare: () => new Promise((resolve) => (done = resolve)) });
    const choosing = wizard.chooseAgent(agent());
    expect(footer(wizard)).toEqual([["Cancel", false], ["Next", true]]);
    wizard.pressFooter("next");
    expect(wizard.state().step).toBe(0);
    done({ ok: false, interrupted: true, error: "" });
    await choosing;
  });

  test("Run a local command needs a command and a name, and keeps arguments and variables", async () => {
    const { wizard, calls } = setup();
    wizard.openManual("command");
    expect([wizard.view().summaries[0], wizard.view().label]).toEqual(["Local command", ""]);
    expect(wizard.view().requiredFields.map((field) => field.label)).toEqual(["Command"]);
    expect(await wizard.submit()).toBe("label");
    wizard.setLabel("DeepSeek");
    expect(await wizard.submit()).toBe("required-commandPath");
    expect(wizard.view().requiredProblem).toBe("Enter the command that starts the agent.");
    wizard.setConfig({ source: "local", commandPath: "dsh", commandArgs: ["--acp"] });
    wizard.toggleAdvanced();
    wizard.setEnvironmentRows([T3Providers.ProviderEnvironmentVariables.makeEnvironmentDraftRow(), { id: "row", name: "DSH_TOKEN", value: "s3cret", sensitive: true }]);
    await wizard.submit();
    expect(calls.create[0]).toEqual({
      instanceId: "acpRegistry_deepseek",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "DeepSeek",
        config: { source: "local", commandPath: "dsh", commandArgs: ["--acp"] },
        environment: [{ name: "DSH_TOKEN", value: "s3cret", sensitive: true }],
      },
    });
  });

  test("a variable row that blocks publishing keeps the last published variables", () => {
    const { wizard } = setup();
    wizard.openManual("command");
    wizard.setEnvironmentRows([{ id: "a", name: "A", value: "1", sensitive: false }]);
    wizard.setEnvironmentRows([{ id: "a", name: "A", value: "1", sensitive: false }, { id: "b", name: "", value: "2", sensitive: true }]);
    expect(wizard.view().draft.environment).toEqual([{ name: "A", value: "1", sensitive: false }]);
    expect(wizard.view().draft.environmentRows).toHaveLength(2);
  });

  test("Enter a registry ID needs the ID; the command and sign-in method sit under Advanced", async () => {
    const { wizard, calls } = setup();
    wizard.openManual("agentId");
    expect(wizard.view().summaries[0]).toBe("Registry ID");
    expect([wizard.view().requiredFields.map((field) => field.key), wizard.view().advancedFields.map((field) => field.key)]).toEqual([
      ["agentId"],
      ["commandPath", "authMethodId"],
    ]);
    wizard.setLabel("Devin");
    expect(await wizard.submit()).toBe("required-agentId");
    expect(wizard.view().requiredProblem).toBe("Enter the agent's ID as the ACP Registry lists it, such as devin.");
    wizard.setConfig({ agentId: "devin" });
    await wizard.submit();
    expect(calls.create[0]!.instance).toEqual({ driver: "acpRegistry", enabled: true, displayName: "Devin", config: { agentId: "devin" } });
  });
});
