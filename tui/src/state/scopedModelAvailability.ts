/**
 * Which targets cannot run a model being saved, ported from web's `targetsLackingModel`
 * (apps/web/src/components/settings/useScopedModelAvailability.ts).
 */
import * as Equal from "effect/Equal";

import {
  DEFAULT_SERVER_SETTINGS,
  isProviderCheckoutInvestigationCapable,
  resolveReportedProviderEnabled,
  T3Shared,
  textGeneratorForSelection,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
} from "../t3-bridge/index.ts";
import type { ScopedSettingsEnvironment, ScopedSettingsTarget } from "./scopedSettings.ts";

type ModelSettingKey = Extract<keyof ServerSettings, `${string}ModelSelection`>;

const isModelSettingKey = (key: string): key is ModelSettingKey => key.endsWith("ModelSelection");

function lacksModel(
  target: ScopedSettingsTarget,
  providers: readonly ServerProvider[] | undefined,
  key: ModelSettingKey,
  { instanceId, model }: { readonly instanceId: ProviderInstanceId; readonly model: string },
  source: { readonly settings: ServerSettings; readonly driver: string | undefined },
): boolean {
  if (key !== "defaultModelSelection" && key !== "fallbackModelSelection") {
    const shownGenerator = textGeneratorForSelection(source.settings, instanceId);
    const generator = textGeneratorForSelection(target.settings, instanceId);
    if (shownGenerator !== undefined || generator !== undefined) {
      // Only the shown environment's model list is loaded; elsewhere it must reach the same API.
      return (
        !generator?.enabled ||
        generator.kind !== shownGenerator?.kind ||
        generator.baseUrl !== shownGenerator.baseUrl
      );
    }
  }
  if (!providers) return false;
  const eligible =
    key === "reviewGuideModelSelection" ? providers.filter(isProviderCheckoutInvestigationCapable) : providers;
  const provider = eligible.find((candidate) => candidate.instanceId === instanceId);
  if (
    !provider ||
    !resolveReportedProviderEnabled(target.settings, target.projectId, provider) ||
    provider.availability === "unavailable" ||
    (source.driver !== undefined && provider.driver !== source.driver)
  ) {
    return true;
  }
  const textGeneration = key !== "defaultModelSelection" && key !== "fallbackModelSelection";
  const listed =
    provider.models.some(
      (candidate) =>
        !candidate.isCustom && candidate.slug === model && !(textGeneration && candidate.supportsTextGeneration === false),
    ) ||
    (provider.driver !== "antigravity" &&
      T3Shared.ModelShared.readCustomModelEntries(
        (target.settings.providerInstances?.[instanceId]?.config as { readonly customModels?: unknown } | undefined)?.customModels,
      ).some((entry) => entry.slug === model));
  return !listed || T3Shared.ListedModels.isModelHidden(target.settings, provider, model);
}

/** The targets that cannot run a model `patch` sets, read when it is saved. */
export function targetsLackingModel(
  targets: readonly ScopedSettingsTarget[],
  source: ScopedSettingsTarget,
  patch: ServerSettingsPatch,
  environments: readonly ScopedSettingsEnvironment[],
): readonly ScopedSettingsTarget[] {
  const providersOf = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig?.providers;
  return Object.keys(patch)
    .filter(isModelSettingKey)
    .flatMap((key) => {
      const { instanceId, model } = patch[key] ?? {};
      // A reset goes everywhere: a server without the default model falls back by itself.
      if (instanceId === undefined || model === undefined || Equal.equals(patch[key], DEFAULT_SERVER_SETTINGS[key])) {
        return [];
      }
      const driver = providersOf(source.environmentId)?.find((provider) => provider.instanceId === instanceId)?.driver;
      return targets.filter((target) =>
        lacksModel(target, providersOf(target.environmentId), key, { instanceId, model }, { settings: source.settings, driver }),
      );
    });
}
