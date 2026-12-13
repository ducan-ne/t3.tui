/**
 * API text generators as web's Settings › Providers › Text generators section handles them
 * (apps/web/src/textGenerators.ts, components/settings/TextGeneratorsSettings.tsx): the service presets,
 * display names, new ids, the settings patches each change sends, the model lists behind
 * `server.listTextGeneratorModels` (check an unsaved config, list, refresh, test) and the targets the
 * task model pickers choose from (`useTextGenerationTargets`).
 *
 * Model lists are published into the app state (`textGeneratorModels`) so the rows and the model dialog
 * draw from state; `createTextGenerators` owns the requests that fill it.
 */
import * as Cause from "effect/Cause";

import {
  isSecretReference,
  T3Features,
  T3Shared,
  T3State,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
  type TextGeneratorConfig,
  type TextGeneratorKind,
  type TextGeneratorModel,
  type TextGeneratorUpdate,
} from "../t3-bridge/index.ts";
import { storedCustomModels, type ProviderCommandResult } from "./providerInstanceWrites.ts";
import { sortModelsForProviderInstance } from "./providerModels.ts";
import type { SettingsNotice } from "./settingsWrites.ts";

export interface TextGeneratorPreset {
  readonly id: "openai" | "openrouter" | "anthropic" | "custom";
  readonly label: string;
  readonly kind: TextGeneratorKind;
  /** Empty for a custom server, whose URL the user enters. */
  readonly baseUrl: string;
}

export const TEXT_GENERATOR_PRESETS: readonly TextGeneratorPreset[] = [
  { id: "openai", label: "OpenAI", kind: "openaiCompatible", baseUrl: "https://api.openai.com/v1" },
  { id: "openrouter", label: "OpenRouter", kind: "openaiCompatible", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "anthropic", label: "Anthropic", kind: "anthropic", baseUrl: "https://api.anthropic.com/v1" },
  { id: "custom", label: "Custom (OpenAI-compatible)", kind: "openaiCompatible", baseUrl: "" },
];

/** The text tasks a generator can write, in the order the settings pages show them (web's TASKS). */
export const TEXT_GENERATOR_TASKS = [
  { key: "textGenerationModelSelection", label: "Thread titles and other generated text" },
  { key: "sourceControlWriterModelSelection", label: "Commit messages, pull requests, and branch names" },
  { key: "speechPostProcessingModelSelection", label: "Voice transcript cleanup" },
] as const;

export type TextGeneratorTaskKey = (typeof TEXT_GENERATOR_TASKS)[number]["key"];

export function textGeneratorDisplayName(config: Pick<TextGeneratorConfig, "label" | "baseUrl" | "kind">): string {
  if (config.label) return config.label;
  const preset = TEXT_GENERATOR_PRESETS.find((candidate) => candidate.baseUrl === config.baseUrl && candidate.kind === config.kind);
  if (preset) return preset.label;
  try {
    return new URL(config.baseUrl).host;
  } catch {
    return config.baseUrl;
  }
}

/**
 * A new text generator id. Selections name a text generator by the same id as a provider instance, so it
 * must not match a configured instance, a driver's default instance, or another text generator.
 */
export function nextTextGeneratorId(
  base: string,
  settings: Pick<ServerSettings, "providerInstances" | "textGenerators">,
  providers: readonly Pick<ServerProvider, "instanceId">[],
): ProviderInstanceId {
  const taken = new Set<string>([
    ...Object.keys(settings.providerInstances),
    ...Object.keys(settings.textGenerators),
    ...providers.map((provider) => provider.instanceId),
    ...T3Features.ProviderClients.providerClients.definitions.map((definition) => definition.driverKind),
  ]);
  let id = base;
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
  return id as ProviderInstanceId;
}

/** The task's own selection, or the text generation model it follows (web's `own ?? settings.textGenerationModelSelection`). */
export function taskSelection(settings: ServerSettings, key: TextGeneratorTaskKey): { readonly selection: ModelSelection; readonly own: boolean } {
  const own = settings[key];
  return own === null || own === undefined ? { selection: settings.textGenerationModelSelection, own: false } : { selection: own, own: true };
}

/** Whether a text generator's model is selected, the only kind a Test can try cheaply. */
export function isTextGeneratorSelection(settings: Pick<ServerSettings, "textGenerators">, selection: Pick<ModelSelection, "instanceId">): boolean {
  return Object.hasOwn(settings.textGenerators, selection.instanceId);
}

// ---- Settings patches (what web's `updateSettings` calls send) -------------------------------------------

/** Web's Switch: the whole config again with `enabled` changed; the stored key travels as its redaction marker. */
export const enableTextGeneratorPatch = (id: string, config: TextGeneratorConfig, enabled: boolean): ServerSettingsPatch =>
  ({ textGenerators: { [id]: { ...config, enabled } } }) as ServerSettingsPatch;

/** Web's Remove confirm: `null` removes the entry. */
export const removeTextGeneratorPatch = (id: string): ServerSettingsPatch => ({ textGenerators: { [id]: null } }) as ServerSettingsPatch;

/**
 * Web's Connect save: a new generator is a plain upsert, an existing one `{ update }`, which a server that
 * does not know `textGeneratorUpdates` would reject, so it gets the plain upsert it always took.
 */
export function saveTextGeneratorPatch(
  id: string,
  config: TextGeneratorConfig,
  options: { readonly saved: boolean; readonly acceptsUpdates: boolean },
): ServerSettingsPatch {
  const entry: TextGeneratorConfig | TextGeneratorUpdate = options.saved ? { update: config } : config;
  return { textGenerators: { [id]: "update" in entry && !options.acceptsUpdates ? entry.update : entry } } as ServerSettingsPatch;
}

/** Web's task picker: `pickModelSelection(selection, instanceId, model)` under the task's key. */
export const taskModelPatch = (key: TextGeneratorTaskKey, current: ModelSelection, instanceId: string, model: string): ServerSettingsPatch =>
  ({ [key]: T3Shared.ModelShared.pickModelSelection(current, instanceId as ProviderInstanceId, model) }) as ServerSettingsPatch;

// ---- The API key a form sends ----------------------------------------------------------------------------

/** What an edit form sends as the key: what was typed, else the saved key (a literal arrives as its redaction marker). */
export function resolveApiKey(typed: string, saved: TextGeneratorConfig["apiKey"] | undefined): TextGeneratorConfig["apiKey"] {
  if (isSecretReference(saved) && typed.trim() === "") return saved;
  return typed.trim() || (typeof saved === "string" ? saved : "");
}

// ---- Model lists ------------------------------------------------------------------------------------------

export interface TextGeneratorModelsEntry {
  /** The connection settings the list was asked for: editing them asks again instead of reusing a stale list. */
  readonly signature: string;
  readonly models: readonly TextGeneratorModel[] | null;
  readonly error: string | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
}

export type TextGeneratorModelsState = Readonly<Record<string, TextGeneratorModelsEntry>>;

export const textGeneratorModelsKey = (environmentId: string, id: string) => `${environmentId}\u0000${id}`;

export const modelsSignature = (config: Pick<TextGeneratorConfig, "kind" | "baseUrl" | "apiKey">) =>
  JSON.stringify([config.kind, config.baseUrl, config.apiKey]);

/** The models whose id or name contains the query, case-insensitively (web's TextGeneratorModelList). */
export function filterTextGeneratorModels<T extends { readonly id: string; readonly name: string }>(models: readonly T[], query: string): readonly T[] {
  const needle = query.trim().toLowerCase();
  return needle === "" ? models : models.filter((model) => model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle));
}

/** Web shows the search input once a list holds more models than this. */
export const TEXT_GENERATOR_MODEL_SEARCH_THRESHOLD = 8;

// ---- Task picker targets ---------------------------------------------------------------------------------

export interface TextGenerationTarget {
  readonly instanceId: string;
  readonly displayName: string;
  readonly generator: boolean;
  readonly models: readonly { readonly slug: string; readonly name: string }[];
  readonly loading: boolean;
  readonly error: string | null;
}

/**
 * The environment's text generation providers plus its enabled text generators, for the task pickers
 * (web's `useTextGenerationTargets` with `getTextGenerationModelOptionsByInstance`). Text generators replace
 * a provider instance with the same id. A generator keeps a selected model its list does not hold.
 */
export function textGenerationTargets(input: {
  readonly environmentId: string;
  readonly settings: ServerSettings;
  readonly providers: readonly ServerProvider[];
  readonly selections: readonly ModelSelection[];
  readonly lists: TextGeneratorModelsState;
}): TextGenerationTarget[] {
  const { settings } = input;
  const providers = input.providers
    .filter(
      (provider) =>
        provider.supportsTextGeneration !== false &&
        !Object.hasOwn(settings.textGenerators, provider.instanceId) &&
        isProviderPickerReady(provider),
    )
    .map((provider): TextGenerationTarget => ({
      instanceId: provider.instanceId,
      displayName: provider.displayName ?? provider.instanceId,
      generator: false,
      models: providerTextGenerationModels(settings, provider),
      loading: false,
      error: null,
    }));
  const generators = (Object.entries(settings.textGenerators) as [ProviderInstanceId, TextGeneratorConfig][])
    .filter(([, config]) => config.enabled)
    .map(([id, config]): TextGenerationTarget => {
      const entry = input.lists[textGeneratorModelsKey(input.environmentId, id)];
      const discovered = (entry?.models ?? []).map((model) => ({ slug: model.id, name: model.name }));
      const missing = [...new Set(input.selections.flatMap((selection) => (selection.instanceId === id && selection.model ? [selection.model] : [])))]
        .filter((slug) => !discovered.some((model) => model.slug === slug))
        .map((slug) => ({ slug, name: slug }));
      return {
        instanceId: id,
        displayName: textGeneratorDisplayName(config),
        generator: true,
        models: [...discovered, ...missing],
        loading: entry === undefined || entry.loading,
        error: entry?.error ?? null,
      };
    });
  return [...providers, ...generators];
}

/**
 * Web's `isProviderInstancePickerReady`: the picker offers an instance's models when it is enabled, available
 * and ready (or warning only for sub-providers that report no problem of their own), or when a failed or late
 * check left an earlier check's models.
 */
export function isProviderPickerReady(provider: ServerProvider): boolean {
  const available = provider.availability !== "unavailable";
  if (provider.enabled && available) {
    if (provider.status === "ready") return true;
    if (provider.status === "warning") {
      const usable = new Set(provider.subProviders?.flatMap((subProvider) => (subProvider.unavailableReason === undefined ? [subProvider.name] : [])));
      if (provider.models.some((model) => model.subProvider !== undefined && usable.has(model.subProvider))) return true;
    }
  }
  if (!provider.enabled || !available || provider.subProviders !== undefined) return false;
  if (provider.modelsRetained === true) return true;
  return provider.status === "warning" && provider.installed && provider.auth.status === "authenticated" && provider.models.length > 0;
}

/** Web's `getTextGenerationModelOptionsForInstance`: built-in and custom models, hidden ones left out, in the saved order. */
function providerTextGenerationModels(settings: ServerSettings, provider: ServerProvider): { readonly slug: string; readonly name: string }[] {
  const builtIn = provider.models.filter((model) => !model.isCustom);
  const builtInSlugs = new Set(builtIn.map((model) => model.slug));
  const instance = settings.providerInstances?.[provider.instanceId] as ProviderInstanceConfig | undefined;
  const customModels = instance === undefined ? [] : storedCustomModels(instance);
  const seen = new Set(builtInSlugs);
  const custom = customModels.flatMap((entry) => {
    if (seen.has(entry.slug)) return [];
    seen.add(entry.slug);
    return [{ slug: entry.slug, name: entry.name, isCustom: true }];
  });
  const preferences = settings.providerModelPreferences?.[provider.instanceId];
  const hidden = new Set(preferences?.hiddenModels ?? []);
  const unsupported = new Set(provider.models.filter((model) => model.supportsTextGeneration === false).map((model) => model.slug));
  const options = [...builtIn.map((model) => ({ slug: model.slug, name: model.name, isCustom: false })), ...custom].filter(
    (option) => (option.isCustom || !hidden.has(option.slug)) && !unsupported.has(option.slug),
  );
  return sortModelsForProviderInstance(options, { modelOrder: preferences?.modelOrder ?? [] }).map(({ slug, name }) => ({ slug, name }));
}

// ---- Requests --------------------------------------------------------------------------------------------

export interface ListTextGeneratorModelsRequest {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly id: ProviderInstanceId;
    readonly config?: TextGeneratorConfig;
    readonly refresh?: boolean;
    readonly test?: boolean;
    readonly model?: string;
  };
}

export interface TextGeneratorDependencies {
  /** `server.listTextGeneratorModels`. */
  readonly listModels: (
    request: ListTextGeneratorModelsRequest,
  ) => Promise<ProviderCommandResult<{ readonly models: readonly TextGeneratorModel[]; readonly testedModel?: string }>>;
  readonly readSettings: (environmentId: EnvironmentId) => ServerSettings | null;
  /** `actions.updateEnvironmentSettings`: web's `useUpdateEnvironmentSettings` for the environment. */
  readonly updateEnvironmentSettings: (
    patch: ServerSettingsPatch,
    environmentId: EnvironmentId,
    options?: { readonly onSaved?: () => void },
  ) => Promise<void>;
  readonly models: {
    readonly read: () => TextGeneratorModelsState;
    readonly write: (update: (current: TextGeneratorModelsState) => TextGeneratorModelsState) => void;
  };
  readonly notify: (notice: SettingsNotice) => void;
}

export type ConnectOutcome =
  | { readonly status: "saved"; readonly modelCount: number }
  | { readonly status: "failed"; readonly error: string }
  /** Another client or an agent removed the saved generator; saving would add it back. */
  | { readonly status: "removed" };

export interface TextGeneratorActions {
  /** Web's `checkTextGeneratorConfig`: lists the models unsaved settings reach, to check them before saving. */
  check(environmentId: EnvironmentId, id: ProviderInstanceId, config: TextGeneratorConfig): Promise<{ readonly models: readonly TextGeneratorModel[] } | { readonly error: string }>;
  /** The wizard's Connect: check, then save (a new generator, or `{ update }` of a saved one). */
  connect(input: {
    readonly environmentId: EnvironmentId;
    readonly id: ProviderInstanceId;
    /** The id the wizard already saved or is editing; null for a generator not saved yet. */
    readonly savedId: ProviderInstanceId | null;
    readonly config: TextGeneratorConfig;
    readonly acceptsUpdates: boolean;
  }): Promise<ConnectOutcome>;
  /** Web's `testTextGeneratorModel`: resolves to the error, if any. */
  test(environmentId: EnvironmentId, id: ProviderInstanceId, model: string): Promise<string | null>;
  /** Reads a saved generator's models unless the list for these settings is loaded or loading. */
  load(environmentId: EnvironmentId, id: ProviderInstanceId): void;
  /** Web's `refreshTextGeneratorModels`: asks the API again, skipping the server's cache. */
  refresh(environmentId: EnvironmentId, id: ProviderInstanceId): Promise<{ readonly count: number } | { readonly error: string }>;
}

function failureText(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return (error instanceof Error ? T3State.ClientErrors.errorDisplayMessage(error) : null) ?? "The environment request failed.";
}

export function createTextGenerators(deps: TextGeneratorDependencies): TextGeneratorActions {
  const settingsOf = (environmentId: EnvironmentId) => deps.readSettings(environmentId);
  const writeEntry = (key: string, entry: TextGeneratorModelsEntry) => deps.models.write((current) => ({ ...current, [key]: entry }));

  /** Reads the saved generator's list again (the server's cache already holds a refreshed one). */
  async function reread(environmentId: EnvironmentId, id: ProviderInstanceId): Promise<void> {
    const config = settingsOf(environmentId)?.textGenerators[id];
    if (config === undefined) return;
    const key = textGeneratorModelsKey(environmentId, id);
    const signature = modelsSignature(config);
    const previous = deps.models.read()[key];
    writeEntry(key, { signature, models: previous?.models ?? null, error: null, loading: true, refreshing: previous?.refreshing ?? false });
    const result = await deps.listModels({ environmentId, input: { id } });
    const latest = deps.models.read()[key];
    // A newer request for other settings owns the entry now.
    if (latest !== undefined && latest.signature !== signature) return;
    writeEntry(key, {
      signature,
      models: result._tag === "Success" ? result.value.models : null,
      error: result._tag === "Success" ? null : failureText(result.cause),
      loading: false,
      refreshing: latest?.refreshing ?? false,
    });
  }

  const check: TextGeneratorActions["check"] = async (environmentId, id, config) => {
    const result = await deps.listModels({ environmentId, input: { id, config } });
    return result._tag === "Success" ? { models: result.value.models } : { error: failureText(result.cause) };
  };

  return {
    check,
    async connect({ environmentId, id, savedId, config, acceptsUpdates }) {
      const checked = await check(environmentId, id, config);
      if ("error" in checked) return { status: "failed", error: checked.error };
      // A removal can land during the check, after the form read the settings.
      const latest = settingsOf(environmentId);
      if (savedId !== null && latest !== null && !Object.hasOwn(latest.textGenerators, savedId)) return { status: "removed" };
      void deps.updateEnvironmentSettings(saveTextGeneratorPatch(id, config, { saved: savedId !== null, acceptsUpdates }), environmentId, {
        onSaved: () => void reread(environmentId, id),
      });
      return { status: "saved", modelCount: checked.models.length };
    },
    async test(environmentId, id, model) {
      const result = await deps.listModels({ environmentId, input: { id, test: true, model } });
      return result._tag === "Success" ? null : failureText(result.cause);
    },
    load(environmentId, id) {
      const config = settingsOf(environmentId)?.textGenerators[id];
      if (config === undefined) return;
      const current = deps.models.read()[textGeneratorModelsKey(environmentId, id)];
      if (current !== undefined && current.signature === modelsSignature(config) && (current.loading || current.models !== null)) return;
      void reread(environmentId, id);
    },
    async refresh(environmentId, id) {
      const key = textGeneratorModelsKey(environmentId, id);
      const mark = (refreshing: boolean) =>
        deps.models.write((current) => {
          const entry = current[key];
          return entry === undefined ? current : { ...current, [key]: { ...entry, refreshing } };
        });
      mark(true);
      const result = await deps.listModels({ environmentId, input: { id, refresh: true } });
      await reread(environmentId, id);
      mark(false);
      if (result._tag === "Success") return { count: result.value.models.length };
      const error = failureText(result.cause);
      const config = settingsOf(environmentId)?.textGenerators[id];
      deps.notify({
        level: "error",
        title: `Couldn't load ${config === undefined ? id : textGeneratorDisplayName(config)} models`,
        description: error,
      });
      return { error };
    },
  };
}
