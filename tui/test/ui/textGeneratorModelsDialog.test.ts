/**
 * The text generator model list (web's TextGeneratorModelsDialog) and the wizard's task model picker as
 * the one modal they are here: what each shows, how search and Escape behave, Refresh, and the patch a pick sends.
 */
import { describe, expect, test } from "bun:test";

import type { ServerConfig } from "../../src/t3-bridge/index.ts";
import { textGeneratorModelsKey, type TextGeneratorModelsEntry } from "../../src/state/textGenerators.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { calls, CODEX, model, providersHarness } from "./providersPageHarness.ts";
import { createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const OPENAI = { kind: "openaiCompatible", baseUrl: "https://api.openai.com/v1", apiKey: "<redacted>", enabled: true };

const entry = (models: readonly string[], extra: Partial<TextGeneratorModelsEntry> = {}): TextGeneratorModelsEntry => ({
  signature: "s",
  models: models.map((id) => ({ id, name: id === "gpt-5" ? "GPT-5" : id })),
  error: null,
  loading: false,
  refreshing: false,
  ...extra,
});

function dialogHarness(
  modal: Extract<TuiAppState["modal"], { kind: "text-generator-models" }>["target"],
  lists: Record<string, TextGeneratorModelsEntry>,
  settings: Record<string, unknown> = {},
): UiHarness {
  const harness = providersHarness({
    settings: { textGenerators: { openai: OPENAI }, ...settings },
    state: {
      modal: { kind: "text-generator-models", environmentId: "env", target: modal, returnTo: "settings" },
      textGeneratorModels: lists,
    },
  });
  harness.actions.updateEnvironmentSettings = (patch, environmentId) => {
    harness.calls.push(["updateEnvironmentSettings", patch, environmentId]);
    return Promise.resolve();
  };
  (harness.actions as { textGenerators: unknown }).textGenerators = {
    refresh: async (environmentId: string, id: string) => {
      harness.calls.push(["textGenerators.refresh", environmentId, id]);
      return { count: 0 };
    },
  };
  return harness;
}

const many = ["gpt-5", ...Array.from({ length: 11 }, (_, index) => `model-${index}`)];
const key = textGeneratorModelsKey("env", "openai");

describe("Show models", () => {
  test("lists the generator's models with their count, and Refresh asks the server again", () => {
    const harness = dialogHarness({ kind: "generator", id: "openai" }, { [key]: entry(["gpt-5", "o4"]) });
    const app = createUiTestApp(harness);
    const screen = screenText(app);
    expect(screen).toContain("OpenAI models");
    expect(screen).toContain("2 models available. Pick one in a text generation model picker.");
    expect(screen).toContain("GPT-5  gpt-5");
    expect(screen).toContain("o4");
    expect(screen).not.toContain("Search models");
    app.press("ctrl+r");
    expect(calls(harness, "textGenerators.refresh")).toEqual([["textGenerators.refresh", "env", "openai"]]);
  });

  test("shows a load error instead of a list, and while loading says so", () => {
    const failed = createUiTestApp(dialogHarness({ kind: "generator", id: "openai" }, { [key]: entry([], { models: null, error: "401 Unauthorized" }) }));
    expect(screenText(failed)).toContain("The model list couldn't load.");
    expect(screenText(failed)).toContain("401 Unauthorized");
    const loading = createUiTestApp(dialogHarness({ kind: "generator", id: "openai" }, { [key]: entry([], { models: null, loading: true }) }));
    expect(screenText(loading)).toContain("Loading the model list.");
  });

  test("a refresh in flight shows it and cannot be started again", () => {
    const harness = dialogHarness({ kind: "generator", id: "openai" }, { [key]: entry(["gpt-5"], { refreshing: true }) });
    const app = createUiTestApp(harness);
    expect(screenText(app)).toContain("[Refreshing…]");
    app.press("ctrl+r");
    expect(calls(harness, "textGenerators.refresh")).toEqual([]);
  });

  test("search appears past 8 models, filters by id or name, and Escape clears it before it closes the dialog", () => {
    const harness = dialogHarness({ kind: "generator", id: "openai" }, { [key]: entry(many) });
    const app = createUiTestApp(harness);
    expect(screenText(app)).toContain("Search models");
    app.type("GPT");
    let screen = screenText(app);
    expect(screen).toContain("GPT-5  gpt-5");
    expect(screen).not.toContain("model-3");
    app.type("zzz");
    expect(screenText(app)).toContain("No models match.");
    app.press("escape");
    screen = screenText(app);
    expect(screen).toContain("model-3");
    expect(calls(harness, "setModal")).toEqual([]);
    app.press("escape");
    expect(calls(harness, "setModal")).toEqual([["setModal", { kind: "settings" }]]);
  });
});

describe("Task model picker", () => {
  const settings = {
    textGenerationModelSelection: { instanceId: "codex", model: "gpt-5.4" },
    sourceControlWriterModelSelection: null,
    providerModelPreferences: { codex: { hiddenModels: ["gpt-5.3"], modelOrder: [] } },
  };

  function picker(settingKey: "textGenerationModelSelection" | "sourceControlWriterModelSelection" | "speechPostProcessingModelSelection", lists = { [key]: entry(["gpt-5", "o4"]) }) {
    const harness = dialogHarness({ kind: "task", settingKey }, lists, settings);
    harness.state = {
      ...harness.state,
      environments: harness.state.environments?.map((environment) => ({
        ...environment,
        serverConfig: {
          ...environment.serverConfig!,
          providers: [{ ...CODEX, supportsTextGeneration: true, models: [model("gpt-5.4", "GPT-5.4"), model("gpt-5.3", "GPT-5.3")] }],
        } as unknown as ServerConfig,
      })),
    };
    return { harness, app: createUiTestApp(harness) };
  }

  test("groups each text generation provider's models and the enabled generators', hiding hidden ones and marking the current model", () => {
    const { app } = picker("textGenerationModelSelection");
    const screen = screenText(app);
    expect(screen).toContain("Thread titles and other generated text");
    expect(screen).toContain("codex");
    expect(screen).toContain("GPT-5.4  gpt-5.4 ✓");
    expect(screen).not.toContain("gpt-5.3");
    expect(screen).toContain("OpenAI");
    expect(screen).toContain("GPT-5  gpt-5");
  });

  test("Enter saves the highlighted model as this task's with pickModelSelection and closes (web :645)", () => {
    const { harness, app } = picker("sourceControlWriterModelSelection");
    app.press("down");
    app.press("enter");
    expect(calls(harness, "updateEnvironmentSettings")).toEqual([
      ["updateEnvironmentSettings", { sourceControlWriterModelSelection: { instanceId: "openai", model: "gpt-5" } }, "env"],
    ]);
    expect(calls(harness, "setModal")).toEqual([["setModal", { kind: "settings" }]]);
  });

  test("a generator whose models are still loading says so instead of listing nothing", () => {
    const { app } = picker("textGenerationModelSelection", {});
    expect(screenText(app)).toContain("OpenAI · loading models");
  });

  test("search narrows every provider's models", () => {
    const lists = { [key]: entry(["gpt-5", "o4", ...Array.from({ length: 10 }, (_, index) => `x-${index}`)]) };
    const { harness, app } = picker("textGenerationModelSelection", lists);
    app.type("o4");
    expect(screenText(app)).not.toContain("gpt-5.4");
    app.press("enter");
    expect(calls(harness, "updateEnvironmentSettings")[0]![1]).toEqual({ textGenerationModelSelection: { instanceId: "openai", model: "o4" } });
  });
});
