/**
 * The Add / Edit text generator wizard's form rules, from web's TextGeneratorWizard
 * (components/settings/TextGeneratorsSettings.tsx): which fields it asks for, the config Connect checks and
 * saves, and when Connect is available. The state is plain data so the Providers page can keep it in its own
 * page state.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { TextGeneratorConfig, type ServerSettings } from "../t3-bridge/index.ts";
import {
  resolveApiKey,
  TEXT_GENERATOR_PRESETS,
  textGeneratorDisplayName,
  type TextGeneratorPreset,
} from "./textGenerators.ts";

const decodeTextGenerator = Schema.decodeUnknownOption(TextGeneratorConfig);

export interface TextGeneratorWizardState {
  /** The saved generator being edited (as it was when the wizard opened), or null for a new one. */
  readonly existing: { readonly id: string; readonly config: TextGeneratorConfig } | null;
  /** 0 = Connect, 1 = Use it. */
  readonly step: 0 | 1;
  readonly presetId: TextGeneratorPreset["id"];
  readonly baseUrl: string;
  readonly label: string;
  /** The key as typed; empty keeps the saved one. */
  readonly apiKey: string;
  readonly checking: boolean;
  readonly checkError: string | null;
  readonly modelCount: number;
  /** Fixed once saved, so editing the form again after Back updates the same generator. */
  readonly savedId: string | null;
}

export function openTextGeneratorWizard(editing: { readonly id: string; readonly config: TextGeneratorConfig } | null): TextGeneratorWizardState {
  const preset = TEXT_GENERATOR_PRESETS[0]!;
  return {
    existing: editing,
    step: 0,
    presetId: preset.id,
    baseUrl: editing?.config.baseUrl ?? preset.baseUrl,
    label: editing?.config.label ?? "",
    apiKey: "",
    checking: false,
    checkError: null,
    modelCount: 0,
    savedId: editing?.id ?? null,
  };
}

export const presetById = (id: TextGeneratorPreset["id"]): TextGeneratorPreset => TEXT_GENERATOR_PRESETS.find((preset) => preset.id === id)!;

export interface TextGeneratorWizardView {
  readonly preset: TextGeneratorPreset;
  /** What Connect checks and saves; null while the form does not decode (an invalid URL, say). */
  readonly config: TextGeneratorConfig | null;
  readonly keyRequired: boolean;
  /** Presets know their URL; only a custom endpoint, or one already saved as such, asks for it. */
  readonly showBaseUrl: boolean;
  readonly canConnect: boolean;
  readonly name: string;
  /** Another client or an agent removed the saved generator; saving would add it back. */
  readonly removed: boolean;
}

export function deriveTextGeneratorWizard(wizard: TextGeneratorWizardState, settings: Pick<ServerSettings, "textGenerators">): TextGeneratorWizardView {
  const { existing } = wizard;
  const preset = presetById(wizard.presetId);
  const apiKey = resolveApiKey(wizard.apiKey, existing?.config.apiKey);
  const label = wizard.label.trim();
  const decoded = decodeTextGenerator({
    kind: existing?.config.kind ?? preset.kind,
    ...(label === "" ? {} : { label }),
    baseUrl: wizard.baseUrl.trim(),
    apiKey,
    enabled: existing?.config.enabled ?? true,
  });
  const config = Option.isSome(decoded) ? decoded.value : null;
  const keyRequired = existing === null && preset.id !== "custom";
  const showBaseUrl =
    existing === null
      ? preset.id === "custom"
      : !hasServicePreset(existing.config);
  return {
    preset,
    config,
    keyRequired,
    showBaseUrl,
    canConnect: config !== null && (!keyRequired || apiKey !== ""),
    name: config === null ? preset.label : textGeneratorDisplayName(config),
    removed: wizard.savedId !== null && !Object.hasOwn(settings.textGenerators, wizard.savedId),
  };
}

/** Whether web's `textGeneratorBrand` names a preset service (openai, anthropic, openrouter): its URL is not asked for again. */
function hasServicePreset(config: Pick<TextGeneratorConfig, "kind" | "baseUrl">): boolean {
  if (config.kind === "anthropic") return true;
  let host = "";
  try {
    host = new URL(config.baseUrl).hostname;
  } catch {}
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai") || host === "api.openai.com";
}
