/**
 * Settings › Providers › Text generators against web's TextGeneratorsSettings.tsx: the generator list and
 * its switch, Edit, Show models and Remove confirm, the Add / Edit wizard (Connect → Use it) and the task
 * model pickers, with the exact settings patch and request each control sends.
 */
import { describe, expect, test } from "bun:test";

import type { ServerConfig } from "../../src/t3-bridge/index.ts";
import type { ConnectOutcome, TextGeneratorActions } from "../../src/state/textGenerators.ts";
import { screenText, setEnvironmentServerSettings, type UiHarness } from "./testUtils.ts";
import { calls, highlight, openProviders, pageText, providersHarness, rowById, type ProvidersFixture, type TestApp } from "./providersPageHarness.ts";

const OPENAI = { kind: "openaiCompatible", baseUrl: "https://api.openai.com/v1", apiKey: "<redacted>", enabled: true };
const LOCAL = { kind: "openaiCompatible", label: "Local", baseUrl: "http://localhost:11434/v1", apiKey: "", enabled: false };

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function generatorsHarness(fixture: ProvidersFixture & { readonly connect?: () => Promise<ConnectOutcome>; readonly test?: () => Promise<string | null> } = {}) {
  const { connect, test, ...rest } = fixture;
  const harness = providersHarness(rest);
  harness.actions.updateEnvironmentSettings = (patch, environmentId, options) => {
    harness.calls.push(["updateEnvironmentSettings", patch, environmentId, options]);
    return Promise.resolve();
  };
  harness.actions.openTextGeneratorModels = (environmentId, target, options) =>
    void harness.calls.push(["openTextGeneratorModels", environmentId, target, options]);
  (harness.actions as { textGenerators: TextGeneratorActions }).textGenerators = {
    check: async () => ({ models: [] }),
    connect: async (input) => {
      harness.calls.push(["textGenerators.connect", input]);
      return (await connect?.()) ?? { status: "saved", modelCount: 2 };
    },
    test: async (environmentId, id, model) => {
      harness.calls.push(["textGenerators.test", environmentId, id, model]);
      return (await test?.()) ?? null;
    },
    load: () => undefined,
    refresh: async () => ({ count: 0 }),
  };
  return harness;
}

/** Lets a request settle and the page rebuild with its result. */
async function settle(app: TestApp): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
  app.settle();
}

function press(app: TestApp, harness: UiHarness, rowId: string, key = "enter") {
  highlight(app, harness, rowId);
  app.press(key);
}

function typeInto(app: TestApp, harness: UiHarness, rowId: string, value: string) {
  highlight(app, harness, rowId);
  app.press("enter");
  app.press("ctrl+u");
  app.type(value);
  app.press("enter");
}

describe("Text generators list", () => {
  test("with none, the section explains itself and offers Add generator", () => {
    const harness = generatorsHarness();
    openProviders(harness);
    expect(rowById(harness, "providers:section:text-generators")?.label).toBe("Text generators");
    expect(pageText(harness)).toContain(
      "No text generators yet | Add a model API to write thread titles, commit messages, and other short text without starting a coding agent.",
    );
    expect(rowById(harness, "providers:text-generators:add")?.label).toBe("Add generator");
  });

  test("a managed provider allow-list hides the section", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    harness.state = {
      ...harness.state,
      environments: harness.state.environments?.map((environment) => ({
        ...environment,
        serverConfig: { ...environment.serverConfig!, managedPolicy: { organization: "Acme", lockedSettings: [], limits: { providers: { allowedDrivers: ["codex"] } } } } as unknown as ServerConfig,
      })),
    };
    openProviders(harness);
    expect(rowById(harness, "providers:section:text-generators")).toBeUndefined();
    expect(rowById(harness, "providers:text-generator:openai")).toBeUndefined();
  });

  test("each generator shows its name and URL, and Off ones say so", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI, local: LOCAL } } });
    openProviders(harness);
    expect(rowById(harness, "providers:text-generator:openai")).toMatchObject({ label: "OpenAI", valueText: "On", description: "api.openai.com/v1" });
    expect(rowById(harness, "providers:text-generator:local")).toMatchObject({ label: "Local", valueText: "Off", description: "Off · localhost:11434/v1" });
  });

  test("the switch sends the whole config with enabled flipped, keeping the key's redaction marker (web :176)", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator:openai");
    const [, patch, , options] = calls(harness, "updateEnvironmentSettings").at(-1)!;
    expect(patch).toEqual({ textGenerators: { openai: { ...OPENAI, enabled: false } } });
    expect(options).toBeUndefined();
  });

  test("a session without provider access sees the list but cannot change it", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } }, environment: { providerOperateAccess: "denied" } });
    const app = openProviders(harness);
    expect(rowById(harness, "providers:text-generators:add")).toBeUndefined();
    expect(rowById(harness, "providers:text-generator-edit:openai")).toBeUndefined();
    expect(rowById(harness, "providers:text-generator-remove:openai")).toBeUndefined();
    expect(rowById(harness, "providers:text-generator:openai")?.readOnly).toBe(true);
    highlight(app, harness, "providers:text-generator:openai");
    app.press("space");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
  });

  test("Show models opens the model list of an enabled generator, and is inert while it is off", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI, local: LOCAL } } });
    const app = openProviders(harness);
    expect(rowById(harness, "providers:text-generator-models:local")?.readOnly).toBe(true);
    press(app, harness, "providers:text-generator-models:openai");
    expect(calls(harness, "openTextGeneratorModels")).toEqual([
      ["openTextGeneratorModels", "env", { kind: "generator", id: "openai" }, { returnTo: "settings" }],
    ]);
  });
});

describe("Remove", () => {
  test("is confirmed first, naming the environment that holds the key, and then sends null for the entry (web :246)", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator-remove:openai");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
    expect(pageText(harness)).toContain("Remove OpenAI?");
    expect(pageText(harness)).toContain(
      "This deletes the API key stored on test-env. Anything set to use this generator falls back to the text generation model.",
    );
    press(app, harness, "providers:text-generators:remove-confirm");
    expect(calls(harness, "updateEnvironmentSettings").map((call) => [call[1], call[2]])).toEqual([[{ textGenerators: { openai: null } }, "env"]]);
    expect(rowById(harness, "providers:text-generators:remove-confirm")).toBeUndefined();
  });

  test("Cancel keeps the generator and sends nothing", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator-remove:openai");
    press(app, harness, "providers:text-generators:remove-cancel");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
    expect(rowById(harness, "providers:text-generator-remove:openai")).toBeDefined();
  });
});

describe("Add generator wizard", () => {
  test("Service cycles the presets, a custom endpoint asks for its Base URL, and Connect needs a key for a preset (web :328)", () => {
    const harness = generatorsHarness();
    const app = openProviders(harness);
    press(app, harness, "providers:text-generators:add");
    expect(rowById(harness, "providers:text-generators:wizard:preset")?.valueText).toBe("OpenAI");
    expect(rowById(harness, "providers:text-generators:wizard:base-url")).toBeUndefined();
    expect(rowById(harness, "providers:text-generators:wizard:api-key")?.label).toBe("API key");
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.readOnly).toBe(true);
    app.press("right");
    app.press("right");
    expect(rowById(harness, "providers:text-generators:wizard:preset")?.valueText).toBe("Anthropic");
    app.press("right");
    expect(rowById(harness, "providers:text-generators:wizard:preset")?.valueText).toBe("Custom");
    expect(rowById(harness, "providers:text-generators:wizard:base-url")?.textValue).toBe("");
    expect(rowById(harness, "providers:text-generators:wizard:api-key")?.label).toBe("API key (optional)");
    // A custom endpoint needs only a valid URL.
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.readOnly).toBe(true);
    typeInto(app, harness, "providers:text-generators:wizard:base-url", "http://localhost:11434/v1");
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.readOnly).toBeUndefined();
    typeInto(app, harness, "providers:text-generators:wizard:base-url", "ftp://nope");
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.readOnly).toBe(true);
  });

  test("Connect checks and saves the trimmed config under a fresh id, then Use it lists the model count", async () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generators:add");
    typeInto(app, harness, "providers:text-generators:wizard:api-key", "  sk-test  ");
    expect(rowById(harness, "providers:text-generators:wizard:api-key")?.valueText).toBe("•••••••");
    typeInto(app, harness, "providers:text-generators:wizard:name", " Work ");
    press(app, harness, "providers:text-generators:wizard:connect");
    await settle(app);
    expect(calls(harness, "textGenerators.connect")).toEqual([
      [
        "textGenerators.connect",
        {
          environmentId: "env",
          id: "openai-2",
          savedId: null,
          config: { kind: "openaiCompatible", label: "Work", baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", enabled: true },
          acceptsUpdates: false,
        },
      ],
    ]);
    expect(pageText(harness)).toContain("Work is connected and lists 2 models. | Switch any of these to it, or keep what they use now.");
    expect(rowById(harness, "providers:text-generators:wizard:done")).toBeDefined();
  });

  test("a failed check shows the error and stays on Connect without saving", async () => {
    const harness = generatorsHarness({ connect: async () => ({ status: "failed", error: "401 Unauthorized" }) });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generators:add");
    typeInto(app, harness, "providers:text-generators:wizard:api-key", "sk-bad");
    press(app, harness, "providers:text-generators:wizard:connect");
    await settle(app);
    expect(pageText(harness)).toContain("Could not connect | 401 Unauthorized");
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.label).toBe("Connect");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([]);
    // Editing a field clears the error, as web's onChange does.
    typeInto(app, harness, "providers:text-generators:wizard:api-key", "sk-good");
    expect(pageText(harness)).not.toContain("401 Unauthorized");
  });

  test("the form is locked while Connect checks", async () => {
    const pending = deferred<ConnectOutcome>();
    const harness = generatorsHarness({ connect: () => pending.promise });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generators:add");
    typeInto(app, harness, "providers:text-generators:wizard:api-key", "sk-test");
    press(app, harness, "providers:text-generators:wizard:connect");
    expect(rowById(harness, "providers:text-generators:wizard:connect")).toMatchObject({ label: "Connecting", readOnly: true });
    expect(rowById(harness, "providers:text-generators:wizard:api-key")?.readOnly).toBe(true);
    expect(rowById(harness, "providers:text-generators:wizard:preset")?.readOnly).toBe(true);
    pending.resolve({ status: "saved", modelCount: 1 });
    await settle(app);
    expect(pageText(harness)).toContain("OpenAI is connected and lists 1 model.");
  });

  test("Cancel closes the wizard without saving", () => {
    const harness = generatorsHarness();
    const app = openProviders(harness);
    press(app, harness, "providers:text-generators:add");
    press(app, harness, "providers:text-generators:wizard:cancel");
    expect(rowById(harness, "providers:text-generators:wizard:connect")).toBeUndefined();
    expect(rowById(harness, "providers:text-generators:add")).toBeDefined();
    expect(calls(harness, "textGenerators.connect")).toEqual([]);
  });

  test("Back returns to Connect and a second Connect updates the same generator", async () => {
    const harness = generatorsHarness({ capabilities: { textGeneratorUpdates: true } });
    // The save lands: the environment now holds the generator.
    const record = harness.actions.textGenerators!.connect;
    harness.actions.textGenerators!.connect = async (input) => {
      const outcome = await record(input);
      const serverConfig = harness.state.environments![0]!.serverConfig!;
      setEnvironmentServerSettings(harness, "env", { ...serverConfig.settings, textGenerators: { [input.id]: input.config } } as never);
      return outcome;
    };
    const app = openProviders(harness);
    press(app, harness, "providers:text-generators:add");
    typeInto(app, harness, "providers:text-generators:wizard:api-key", "sk-test");
    press(app, harness, "providers:text-generators:wizard:connect");
    await settle(app);
    press(app, harness, "providers:text-generators:wizard:back");
    expect(rowById(harness, "providers:text-generators:wizard:connect")).toBeDefined();
    press(app, harness, "providers:text-generators:wizard:connect");
    await settle(app);
    const requests = calls(harness, "textGenerators.connect").map((call) => call[1] as { id: string; savedId: string | null; acceptsUpdates: boolean });
    expect(requests.map(({ id, savedId, acceptsUpdates }) => ({ id, savedId, acceptsUpdates }))).toEqual([
      { id: "openai", savedId: null, acceptsUpdates: true },
      { id: "openai", savedId: "openai", acceptsUpdates: true },
    ]);
  });
});

describe("Edit generator wizard", () => {
  test("hides the service and a preset's URL, keeps the saved key unless one is typed, and saves under the same id", async () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator-edit:openai");
    expect(rowById(harness, "providers:text-generators:wizard:preset")).toBeUndefined();
    expect(rowById(harness, "providers:text-generators:wizard:base-url")).toBeUndefined();
    expect(rowById(harness, "providers:text-generators:wizard:api-key")).toMatchObject({ label: "API key (optional)", valueText: "Saved · type to replace" });
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.label).toBe("Save and continue");
    typeInto(app, harness, "providers:text-generators:wizard:name", "Primary");
    press(app, harness, "providers:text-generators:wizard:connect");
    await settle(app);
    expect(calls(harness, "textGenerators.connect").at(-1)![1]).toEqual({
      environmentId: "env",
      id: "openai",
      savedId: "openai",
      config: { ...OPENAI, label: "Primary" },
      acceptsUpdates: false,
    });
  });

  test("a custom endpoint keeps its Base URL field", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { local: LOCAL } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator-edit:local");
    expect(rowById(harness, "providers:text-generators:wizard:base-url")?.textValue).toBe("http://localhost:11434/v1");
  });

  test("Connect is unavailable once the generator was removed meanwhile", () => {
    const harness = generatorsHarness({ settings: { textGenerators: { openai: OPENAI } } });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator-edit:openai");
    // Another client removes it.
    harness.state = {
      ...harness.state,
      environments: harness.state.environments?.map((environment) => ({
        ...environment,
        serverConfig: { ...environment.serverConfig!, settings: { ...environment.serverConfig!.settings, textGenerators: {} } } as unknown as ServerConfig,
      })),
    };
    app.press("down");
    app.press("up");
    expect(pageText(harness)).toContain("This text generator no longer exists.");
    expect(rowById(harness, "providers:text-generators:wizard:connect")?.readOnly).toBe(true);
  });
});

describe("Use it: task models", () => {
  const settings = {
    textGenerators: { openai: OPENAI },
    textGenerationModelSelection: { instanceId: "codex", model: "gpt-5.4" },
    sourceControlWriterModelSelection: null,
    speechPostProcessingModelSelection: { instanceId: "openai", model: "gpt-5-mini" },
  };

  async function useIt(fixture: Parameters<typeof generatorsHarness>[0] = {}) {
    const harness = generatorsHarness({ settings, ...fixture });
    const app = openProviders(harness);
    press(app, harness, "providers:text-generator-edit:openai");
    press(app, harness, "providers:text-generators:wizard:connect");
    await settle(app);
    return { harness, app };
  }

  test("each task shows its model, and a task without its own follows the text generation model", async () => {
    const { harness } = await useIt();
    expect(rowById(harness, "providers:text-generators:task:textGenerationModelSelection")).toMatchObject({
      label: "Thread titles and other generated text",
      valueText: "gpt-5.4 · codex",
    });
    expect(rowById(harness, "providers:text-generators:task:sourceControlWriterModelSelection")).toMatchObject({
      label: "Commit messages, pull requests, and branch names",
      valueText: "gpt-5.4 · codex",
      description: "Follows the text generation model",
    });
    expect(rowById(harness, "providers:text-generators:task:speechPostProcessingModelSelection")).toMatchObject({
      label: "Voice transcript cleanup",
      valueText: "gpt-5-mini · OpenAI",
    });
  });

  test("a task's picker opens for that task's setting", async () => {
    const { harness, app } = await useIt();
    press(app, harness, "providers:text-generators:task:sourceControlWriterModelSelection");
    expect(calls(harness, "openTextGeneratorModels")).toEqual([
      ["openTextGeneratorModels", "env", { kind: "task", settingKey: "sourceControlWriterModelSelection" }, { returnTo: "settings" }],
    ]);
  });

  test("Test is offered only for a text generator's model, runs it, and reports that it answered", async () => {
    const { harness, app } = await useIt();
    expect(rowById(harness, "providers:text-generators:test:textGenerationModelSelection")).toBeUndefined();
    expect(rowById(harness, "providers:text-generators:test:sourceControlWriterModelSelection")).toBeUndefined();
    press(app, harness, "providers:text-generators:test:speechPostProcessingModelSelection");
    await settle(app);
    expect(calls(harness, "textGenerators.test")).toEqual([["textGenerators.test", "env", "openai", "gpt-5-mini"]]);
    expect(rowById(harness, "providers:text-generators:task:speechPostProcessingModelSelection")?.description).toBe("gpt-5-mini answered. It works.");
  });

  test("a failed Test shows the error under the task", async () => {
    const { harness, app } = await useIt({ test: async () => "model not found" });
    press(app, harness, "providers:text-generators:test:speechPostProcessingModelSelection");
    await settle(app);
    expect(rowById(harness, "providers:text-generators:task:speechPostProcessingModelSelection")?.description).toBe("model not found");
    expect(screenText(app)).toContain("Voice transcript cleanup");
  });
});
