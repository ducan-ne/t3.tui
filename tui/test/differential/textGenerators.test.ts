/** The TUI's text generator helpers (tui/src/state/textGenerators.ts) against web's apps/web/src/textGenerators.ts, fed the same inputs. */
import { describe, expect, test } from "bun:test";
import { plugin } from "bun";
import path from "node:path";

import {
  isProviderPickerReady,
  nextTextGeneratorId,
  TEXT_GENERATOR_PRESETS,
  textGeneratorDisplayName,
} from "../../src/state/textGenerators.ts";
import { deriveTextGeneratorWizard, openTextGeneratorWizard } from "../../src/state/textGeneratorWizard.ts";
import { importWebLogic } from "./webLogic.ts";

const depsStub = path.join(import.meta.dir, "stubs/textGeneratorsDeps.ts");
plugin({
  name: "t3-text-generators-stubs",
  setup(build) {
    build.onResolve(
      { filter: /^(gt-react|@effect\/atom-react|\.\/rpc\/atomRegistry|\.\/state\/query|\.\/state\/server|\.\/providerInstances)$/ },
      (args) => (args.importer.endsWith("apps/web/src/textGenerators.ts") ? { path: depsStub } : undefined),
    );
  },
});

const web = await importWebLogic<{
  TEXT_GENERATOR_PRESETS: typeof TEXT_GENERATOR_PRESETS;
  textGeneratorDisplayName: typeof textGeneratorDisplayName;
  nextTextGeneratorId: typeof nextTextGeneratorId;
  textGeneratorBrand(config: { kind: string; baseUrl: string }): string;
}>("textGenerators.ts");

const config = (overrides: Record<string, unknown> = {}) =>
  ({ kind: "openaiCompatible", baseUrl: "https://api.openai.com/v1", apiKey: "", enabled: true, ...overrides }) as never;

describe("text generator helpers match web", () => {
  test("the service presets", () => {
    expect(TEXT_GENERATOR_PRESETS.map(({ id, kind, baseUrl }) => ({ id, kind, baseUrl }))).toEqual(
      web.TEXT_GENERATOR_PRESETS.map(({ id, kind, baseUrl }) => ({ id, kind, baseUrl })),
    );
    expect(TEXT_GENERATOR_PRESETS.map((preset) => preset.label)).toEqual(web.TEXT_GENERATOR_PRESETS.map((preset) => preset.label));
  });

  test("the display name for labelled, preset, hosted and malformed configs", () => {
    const configs = [
      config({ label: "Work" }),
      config(),
      config({ baseUrl: "https://openrouter.ai/api/v1" }),
      config({ kind: "anthropic", baseUrl: "https://api.anthropic.com/v1" }),
      config({ kind: "anthropic", baseUrl: "https://api.openai.com/v1" }),
      config({ baseUrl: "http://localhost:11434/v1" }),
      config({ baseUrl: "not a url" }),
    ];
    for (const entry of configs) expect([entry, textGeneratorDisplayName(entry)]).toEqual([entry, web.textGeneratorDisplayName(entry)]);
  });

  test("the next id skips settings, live providers and driver defaults", () => {
    const settings = { providerInstances: { "openai-2": { driver: "codex" } }, textGenerators: { openai: config(), "openai-3": config() } } as never;
    const providers = [{ instanceId: "openai-4" }, { instanceId: "mine" }] as never;
    for (const base of ["openai", "codex", "mine", "fresh", "claudeAgent"]) {
      expect([base, nextTextGeneratorId(base, settings, providers)]).toEqual([base, web.nextTextGeneratorId(base, settings, providers)]);
    }
  });
});

const webInstances = await importWebLogic<{
  deriveProviderInstanceEntries(providers: readonly unknown[]): readonly unknown[];
  isProviderInstancePickerReady(entry: unknown): boolean;
}>("providerInstances.ts");

describe("the task picker offers the instances web's picker does", () => {
  test("isProviderPickerReady equals isProviderInstancePickerReady across status, availability and retained-model cases", () => {
    const base = { instanceId: "a", driver: "codex", displayName: "A", enabled: true, installed: true, version: null, auth: { status: "authenticated" }, checkedAt: "2026-01-01T00:00:00.000Z", slashCommands: [], skills: [], models: [{ slug: "m", name: "M", isCustom: false, capabilities: null }] };
    const subProviders = [{ name: "ok" }, { name: "down", unavailableReason: "no key" }];
    const cases = [
      {},
      { status: "warning" },
      { status: "warning", availability: "unavailable" },
      { status: "ready", availability: "unavailable" },
      { status: "ready", enabled: false },
      { status: "error" },
      { status: "error", modelsRetained: true },
      { status: "error", modelsRetained: true, enabled: false },
      { status: "warning", auth: { status: "unauthenticated" } },
      { status: "warning", models: [] },
      { status: "warning", subProviders, models: [{ slug: "m", name: "M", isCustom: false, capabilities: null, subProvider: "ok" }] },
      { status: "warning", subProviders, models: [{ slug: "m", name: "M", isCustom: false, capabilities: null, subProvider: "down" }] },
      { status: "error", subProviders },
      { status: "ready", installed: false },
    ];
    for (const overrides of cases) {
      const provider = { status: "ready", ...base, ...overrides } as never;
      const [entry] = webInstances.deriveProviderInstanceEntries([provider]);
      expect([overrides, isProviderPickerReady(provider)]).toEqual([overrides, webInstances.isProviderInstancePickerReady(entry)]);
    }
  });
});

describe("the wizard's Base URL field matches web", () => {
  test("an existing generator asks for its URL unless web's brand is a preset service (TextGeneratorsSettings.tsx showBaseUrl)", () => {
    const configs = [
      config(),
      config({ baseUrl: "https://openrouter.ai/api/v1" }),
      config({ baseUrl: "https://eu.openrouter.ai/api/v1" }),
      config({ kind: "anthropic", baseUrl: "https://api.anthropic.com/v1" }),
      config({ kind: "anthropic", baseUrl: "http://localhost:4000" }),
      config({ baseUrl: "http://localhost:11434/v1" }),
      config({ baseUrl: "http://my-ollama.lan/v1" }),
      config({ baseUrl: "https://llm.example.com/v1" }),
    ];
    for (const entry of configs) {
      const wizard = openTextGeneratorWizard({ id: "x", config: entry });
      const webShows = !["openai", "anthropic", "openrouter"].includes(web.textGeneratorBrand(entry));
      expect([entry, deriveTextGeneratorWizard(wizard, { textGenerators: { x: entry } } as never).showBaseUrl]).toEqual([entry, webShows]);
    }
  });
});
