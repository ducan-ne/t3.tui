/**
 * The Text generators section's rules and requests (state/textGenerators.ts) against what web sends:
 * apps/web/src/components/settings/TextGeneratorsSettings.tsx and apps/web/src/textGenerators.ts.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";

import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
  type TextGeneratorConfig,
} from "../../src/t3-bridge/index.ts";
import {
  createTextGenerators,
  enableTextGeneratorPatch,
  filterTextGeneratorModels,
  modelsSignature,
  nextTextGeneratorId,
  removeTextGeneratorPatch,
  resolveApiKey,
  saveTextGeneratorPatch,
  taskModelPatch,
  taskSelection,
  textGenerationTargets,
  textGeneratorDisplayName,
  textGeneratorModelsKey,
  type ListTextGeneratorModelsRequest,
  type TextGeneratorModelsState,
} from "../../src/state/textGenerators.ts";
import type { ProviderCommandResult } from "../../src/state/providerInstanceWrites.ts";
import type { SettingsNotice } from "../../src/state/settingsWrites.ts";

const env = "env-a" as EnvironmentId;
const id = (value: string) => value as ProviderInstanceId;

const generator = (overrides: Partial<TextGeneratorConfig> = {}): TextGeneratorConfig => ({
  kind: "openaiCompatible",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "<redacted>",
  enabled: true,
  ...overrides,
});

const settingsWith = (textGenerators: Record<string, TextGeneratorConfig>, rest: Partial<ServerSettings> = {}): ServerSettings =>
  ({ ...DEFAULT_SERVER_SETTINGS, textGenerators, ...rest }) as ServerSettings;

/** Compares a typed result with a plain literal. */
const plain = (value: unknown): unknown => value;

const success = <T>(value: T): ProviderCommandResult<T> => ({ _tag: "Success", value });
const failure = (message: string): ProviderCommandResult<never> => ({ _tag: "Failure", cause: Cause.fail(new Error(message)) });

function fixture(options: {
  settings?: ServerSettings;
  respond?: (request: ListTextGeneratorModelsRequest) => ProviderCommandResult<{ models: { id: string; name: string }[]; testedModel?: string }>;
} = {}) {
  let settings = options.settings ?? settingsWith({ openai: generator() });
  let models: TextGeneratorModelsState = {};
  const requests: ListTextGeneratorModelsRequest[] = [];
  const patches: { patch: ServerSettingsPatch; environmentId: EnvironmentId }[] = [];
  const notices: SettingsNotice[] = [];
  let onSaved: (() => void) | undefined;
  const actions = createTextGenerators({
    listModels: async (request) => {
      requests.push(request);
      return (options.respond ?? (() => success({ models: [{ id: "gpt-5", name: "GPT-5" }] })))(request);
    },
    readSettings: () => settings,
    updateEnvironmentSettings: async (patch, environmentId, saveOptions) => {
      patches.push({ patch, environmentId });
      onSaved = saveOptions?.onSaved;
    },
    models: { read: () => models, write: (update) => void (models = update(models)) },
    notify: (notice) => void notices.push(notice),
  });
  return {
    actions,
    requests,
    patches,
    notices,
    models: () => models,
    setSettings: (next: ServerSettings) => void (settings = next),
    saved: () => onSaved?.(),
  };
}

describe("display name and ids (web textGenerators.ts)", () => {
  test("a label wins, then the preset's name, then the host", () => {
    expect(textGeneratorDisplayName(generator({ label: "Mine" }))).toBe("Mine");
    expect(textGeneratorDisplayName(generator())).toBe("OpenAI");
    expect(textGeneratorDisplayName(generator({ baseUrl: "http://localhost:11434/v1" }))).toBe("localhost:11434");
  });

  test("a new id avoids provider instances, driver defaults and other generators", () => {
    const settings = settingsWith({ openai: generator(), "openai-2": generator() });
    expect(nextTextGeneratorId("openai", settings, [])).toBe(id("openai-3"));
    expect(nextTextGeneratorId("codex", settings, [])).toBe(id("codex-2"));
    expect(nextTextGeneratorId("custom", settings, [{ instanceId: id("custom") }])).toBe(id("custom-2"));
  });
});

describe("settings patches (web TextGeneratorsSettings.tsx)", () => {
  test("the switch sends the whole config again with enabled changed", () => {
    expect(plain(enableTextGeneratorPatch("openai", generator(), false))).toEqual({ textGenerators: { openai: { ...generator(), enabled: false } } });
  });

  test("Remove sends null for the entry", () => {
    expect(plain(removeTextGeneratorPatch("openai"))).toEqual({ textGenerators: { openai: null } });
  });

  test("Connect saves a new generator plain and an existing one as { update }, plain for an older server", () => {
    const config = generator();
    expect(plain(saveTextGeneratorPatch("openai", config, { saved: false, acceptsUpdates: true }))).toEqual({ textGenerators: { openai: config } });
    expect(plain(saveTextGeneratorPatch("openai", config, { saved: true, acceptsUpdates: true }))).toEqual({ textGenerators: { openai: { update: config } } });
    expect(plain(saveTextGeneratorPatch("openai", config, { saved: true, acceptsUpdates: false }))).toEqual({ textGenerators: { openai: config } });
  });

  test("a task picker sends pickModelSelection under the task's key", () => {
    const current = { instanceId: id("codex"), model: "gpt-5.4", options: [{ id: "effort", value: "high" }] } as never;
    expect(plain(taskModelPatch("sourceControlWriterModelSelection", current, "openai", "gpt-5"))).toEqual({
      sourceControlWriterModelSelection: { instanceId: "openai", model: "gpt-5" },
    });
    expect(plain(taskModelPatch("textGenerationModelSelection", current, "codex", "gpt-5.4"))).toEqual({ textGenerationModelSelection: current });
  });

  test("the API key is what was typed, else the saved marker or reference", () => {
    expect(resolveApiKey("  sk-new ", "<redacted>")).toBe("sk-new");
    expect(resolveApiKey("", "<redacted>")).toBe("<redacted>");
    expect(resolveApiKey("   ", undefined)).toBe("");
    const reference = { provider: "vault", reference: "secrets/openai" } as never;
    expect(resolveApiKey("", reference)).toBe(reference);
  });

  test("source control and voice follow the text generation model until they have their own", () => {
    const base = settingsWith({}, { textGenerationModelSelection: { instanceId: id("codex"), model: "a" } as never });
    expect(plain(taskSelection(base, "sourceControlWriterModelSelection"))).toEqual({ selection: { instanceId: "codex", model: "a" }, own: false });
    const own = { ...base, speechPostProcessingModelSelection: { instanceId: id("openai"), model: "b" } } as ServerSettings;
    expect(plain(taskSelection(own, "speechPostProcessingModelSelection"))).toEqual({ selection: { instanceId: "openai", model: "b" }, own: true });
  });
});

describe("model search (web TextGeneratorModelList)", () => {
  const models = [
    { id: "gpt-5", name: "GPT-5" },
    { id: "claude-x", name: "Sonnet" },
  ];
  test("matches the id or the name, ignoring case and surrounding space", () => {
    expect(filterTextGeneratorModels(models, " SONN ")).toEqual([models[1]!]);
    expect(filterTextGeneratorModels(models, "gpt")).toEqual([models[0]!]);
    expect(filterTextGeneratorModels(models, "")).toBe(models);
  });
});

describe("requests", () => {
  test("Connect checks the unsaved config first (listTextGeneratorModels {id, config}) then saves a new generator", async () => {
    const f = fixture({ settings: settingsWith({}) });
    const config = generator();
    const outcome = await f.actions.connect({ environmentId: env, id: id("openai"), savedId: null, config, acceptsUpdates: true });
    expect(outcome).toEqual({ status: "saved", modelCount: 1 });
    expect(plain(f.requests)).toEqual([{ environmentId: env, input: { id: "openai", config } }]);
    expect(plain(f.patches)).toEqual([{ environmentId: env, patch: { textGenerators: { openai: config } } }]);
  });

  test("Connect on a saved generator sends { update } when the server accepts it", async () => {
    const f = fixture();
    const config = generator({ label: "Work" });
    await f.actions.connect({ environmentId: env, id: id("openai"), savedId: id("openai"), config, acceptsUpdates: true });
    expect(plain(f.patches[0]!.patch)).toEqual({ textGenerators: { openai: { update: config } } });
  });

  test("a failed check saves nothing and returns the error", async () => {
    const f = fixture({ respond: () => failure("401 Unauthorized") });
    const outcome = await f.actions.connect({ environmentId: env, id: id("openai"), savedId: null, config: generator(), acceptsUpdates: true });
    expect(outcome).toEqual({ status: "failed", error: "401 Unauthorized" });
    expect(plain(f.patches)).toEqual([]);
  });

  test("a generator removed during the check is not saved again", async () => {
    const f = fixture({ settings: settingsWith({ openai: generator() }) });
    const respond = f.actions.connect({ environmentId: env, id: id("openai"), savedId: id("openai"), config: generator(), acceptsUpdates: true });
    f.setSettings(settingsWith({}));
    expect(await respond).toEqual({ status: "removed" });
    expect(plain(f.patches)).toEqual([]);
  });

  test("after the save lands the open lists are read again", async () => {
    const f = fixture();
    await f.actions.connect({ environmentId: env, id: id("openai"), savedId: id("openai"), config: generator(), acceptsUpdates: true });
    expect(f.requests).toHaveLength(1);
    f.saved();
    await Bun.sleep(0);
    expect(plain(f.requests[1])).toEqual({ environmentId: env, input: { id: "openai" } });
    expect(f.models()[textGeneratorModelsKey(env, "openai")]?.models).toEqual([{ id: "gpt-5", name: "GPT-5" }]);
  });

  test("Test asks for one model to answer (listTextGeneratorModels {id, test:true, model})", async () => {
    const f = fixture();
    expect(await f.actions.test(env, id("openai"), "gpt-5")).toBeNull();
    expect(plain(f.requests)).toEqual([{ environmentId: env, input: { id: "openai", test: true, model: "gpt-5" } }]);
    const failing = fixture({ respond: () => failure("model not found") });
    expect(await failing.actions.test(env, id("openai"), "nope")).toBe("model not found");
  });

  test("load reads a saved generator's models once per connection settings", async () => {
    const f = fixture();
    f.actions.load(env, id("openai"));
    f.actions.load(env, id("openai"));
    await Bun.sleep(0);
    expect(plain(f.requests)).toEqual([{ environmentId: env, input: { id: "openai" } }]);
    const entry = f.models()[textGeneratorModelsKey(env, "openai")]!;
    expect(entry).toMatchObject({ loading: false, error: null, signature: modelsSignature(generator()) });
    f.setSettings(settingsWith({ openai: generator({ apiKey: "<other>" }) }));
    f.actions.load(env, id("openai"));
    await Bun.sleep(0);
    expect(f.requests).toHaveLength(2);
  });

  test("Refresh skips the server's cache ({id, refresh:true}) and then reads the list again", async () => {
    const f = fixture();
    f.actions.load(env, id("openai"));
    await Bun.sleep(0);
    expect(await f.actions.refresh(env, id("openai"))).toEqual({ count: 1 });
    expect(plain(f.requests.slice(1))).toEqual([
      { environmentId: env, input: { id: "openai", refresh: true } },
      { environmentId: env, input: { id: "openai" } },
    ]);
    expect(f.models()[textGeneratorModelsKey(env, "openai")]?.refreshing).toBe(false);
  });

  test("a failed Refresh tells the user which generator's models did not load", async () => {
    const f = fixture({ respond: (request) => (request.input.refresh ? failure("rate limited") : success({ models: [] })) });
    expect(await f.actions.refresh(env, id("openai"))).toEqual({ error: "rate limited" });
    expect(f.notices).toEqual([{ level: "error", title: "Couldn't load OpenAI models", description: "rate limited" }]);
  });
});

describe("task picker targets (web useTextGenerationTargets)", () => {
  const provider = (instanceId: string, extra: Record<string, unknown> = {}) =>
    ({ instanceId, driver: instanceId, displayName: instanceId, enabled: true, status: "ready", availability: "available", models: [{ slug: "m1", name: "M1", isCustom: false }], ...extra }) as unknown as ServerProvider;
  const lists: TextGeneratorModelsState = {
    [textGeneratorModelsKey("env-a", "openai")]: {
      signature: "s",
      models: [{ id: "gpt-5", name: "GPT-5" }],
      error: null,
      loading: false,
      refreshing: false,
    },
  };

  test("lists text generation providers, then enabled generators, and a generator replaces a provider of its id", () => {
    const settings = settingsWith({ openai: generator(), off: generator({ enabled: false }) });
    const targets = textGenerationTargets({
      environmentId: "env-a",
      settings,
      providers: [provider("codex"), provider("openai"), provider("nope", { supportsTextGeneration: false })],
      selections: [{ instanceId: id("openai"), model: "gone" } as never],
      lists,
    });
    expect(targets.map((target) => [target.instanceId, target.generator])).toEqual([
      ["codex", false],
      ["openai", true],
    ]);
    expect(targets[1]!.models).toEqual([
      { slug: "gpt-5", name: "GPT-5" },
      { slug: "gone", name: "gone" },
    ]);
  });

  test("hidden models stay out, custom ones stay in, models that cannot write text stay out", () => {
    const settings = settingsWith({}, {
      providerModelPreferences: { codex: { hiddenModels: ["h"], modelOrder: [] } },
      providerInstances: { codex: { driver: "codex", config: { customModels: ["mine"] } } },
    } as never);
    const [target] = textGenerationTargets({
      environmentId: "env-a",
      settings,
      providers: [
        provider("codex", {
          models: [
            { slug: "m1", name: "M1", isCustom: false },
            { slug: "h", name: "H", isCustom: false },
            { slug: "x", name: "X", isCustom: false, supportsTextGeneration: false },
          ],
        }),
      ],
      selections: [],
      lists: {},
    });
    expect(target!.models.map((model) => model.slug)).toEqual(["m1", "mine"]);
  });

  test("a disabled or unavailable provider is not offered, as web's picker leaves it out", () => {
    const targets = textGenerationTargets({
      environmentId: "env-a",
      settings: settingsWith({}),
      providers: [provider("codex"), provider("off", { enabled: false }), provider("gone", { availability: "unavailable" }), provider("broken", { status: "error" })],
      selections: [],
      lists: {},
    });
    expect(targets.map((target) => target.instanceId)).toEqual(["codex"]);
  });

  test("a generator whose list has not loaded is loading, one that failed carries its error", () => {
    const settings = settingsWith({ openai: generator() });
    const base = { environmentId: "env-a", settings, providers: [], selections: [] };
    expect(textGenerationTargets({ ...base, lists: {} })[0]).toMatchObject({ loading: true, error: null });
    const failed = { [textGeneratorModelsKey("env-a", "openai")]: { signature: "s", models: null, error: "boom", loading: false, refreshing: false } };
    expect(textGenerationTargets({ ...base, lists: failed })[0]).toMatchObject({ loading: false, error: "boom" });
  });
});
