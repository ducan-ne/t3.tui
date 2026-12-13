import {
  ANTIGRAVITY_DEFAULT_MODEL,
  isProviderAvailable,
  resolveProjectProviderInstanceEnabled,
  type ProjectId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
  T3Shared,
} from "../t3-bridge/index.ts";
import { sortModelsForProviderInstance } from "./providerModels.ts";

type ProviderModelPreferences = {
  readonly hiddenModels?: ReadonlyArray<string>;
  readonly modelOrder?: ReadonlyArray<string>;
};

export interface ComposerProviderPickerEntry {
  readonly snapshot: ServerProvider;
  readonly enabled: boolean;
  readonly pickerReady: boolean;
  readonly models: ReadonlyArray<ServerProvider["models"][number]>;
}

function normalizedSettings(settings: Partial<ServerSettings> | null | undefined) {
  return {
    providerInstances: settings?.providerInstances ?? {},
    projectSettingsOverrides: settings?.projectSettingsOverrides ?? {},
  } as Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">;
}

/**
 * Web's provider picker health rule (providerInstances.ts): ready is healthy; a warning is
 * healthy only when one of its catalog rows belongs to a sub-provider without its own error.
 */
export function isProviderSnapshotPickerHealthy(
  snapshot: Pick<ServerProvider, "status" | "subProviders" | "models">,
  enabled: boolean,
  available: boolean,
): boolean {
  if (!enabled || !available) return false;
  if (snapshot.status === "ready") return true;
  if (snapshot.status !== "warning") return false;
  const usable = new Set(
    snapshot.subProviders?.flatMap((subProvider) =>
      subProvider.unavailableReason === undefined ? [subProvider.name] : []
    ),
  );
  return (snapshot.models ?? []).some(
    (model) => model.subProvider !== undefined && usable.has(model.subProvider),
  );
}

export function isProviderSnapshotPickerReady(
  snapshot: Pick<
    ServerProvider,
    "status" | "auth" | "availability" | "installed" | "models" | "modelsRetained" | "subProviders"
  >,
  enabled: boolean,
): boolean {
  const available = isProviderAvailable(snapshot as ServerProvider);
  if (isProviderSnapshotPickerHealthy(snapshot, enabled, available)) return true;
  if (!enabled || !available || snapshot.subProviders !== undefined) return false;
  if (snapshot.modelsRetained === true) return true;
  return (
    snapshot.status === "warning" &&
    snapshot.installed === true &&
    snapshot.auth?.status === "authenticated" &&
    (snapshot.models ?? []).length > 0
  );
}

function pickerModelPreferences(
  settings: Partial<ServerSettings> | null | undefined,
  instanceId: string,
): ProviderModelPreferences {
  const preferences = settings?.providerModelPreferences?.[instanceId as ProviderInstanceId];
  return {
    hiddenModels: preferences?.hiddenModels ?? [],
    modelOrder: preferences?.modelOrder ?? [],
  };
}

function customModelsForInstance(
  settings: Partial<ServerSettings> | null | undefined,
  snapshot: ServerProvider,
): ReadonlyArray<ServerProvider["models"][number]> {
  if (snapshot.driver === "antigravity") return [];
  const instance = settings?.providerInstances?.[snapshot.instanceId];
  const config = instance?.config;
  if (config === null || typeof config !== "object" || Array.isArray(config)) return [];
  const entries = T3Shared.ModelShared.readCustomModelEntries((config as Record<string, unknown>).customModels);
  const reportedModels = snapshot.models ?? [];
  const builtInSlugs = new Set(reportedModels.filter((model) => !model.isCustom).map((model) => model.slug));
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    if (entry.slug.length > 256 || builtInSlugs.has(entry.slug) || seen.has(entry.slug)) return [];
    seen.add(entry.slug);
    return [{
      slug: entry.slug,
      name: entry.name,
      isCustom: true,
      capabilities: entry.capabilities ?? null,
    } as ServerProvider["models"][number]];
  });
}

/** The model rows a picker may offer for one instance: hidden models out, saved order applied. */
export function pickerVisibleModels(
  snapshot: ServerProvider,
  settings: Partial<ServerSettings> | null | undefined,
): ReadonlyArray<ServerProvider["models"][number]> {
  const preferences = pickerModelPreferences(settings, snapshot.instanceId);
  const hidden = new Set(preferences.hiddenModels ?? []);
  // Server custom-model snapshots can lag removals; like web, settings own custom rows.
  const models = [
    ...(snapshot.models ?? []).filter((model) => !model.isCustom),
    ...customModelsForInstance(settings, snapshot),
  ];
  return sortModelsForProviderInstance(
    models.filter((model) =>
      model.slug !== ANTIGRAVITY_DEFAULT_MODEL && (model.isCustom === true || !hidden.has(model.slug))
    ),
    { modelOrder: preferences.modelOrder ?? [] },
  );
}

/** The project-aware enabled rule web applies before a provider appears in composer surfaces. */
export function providerInstanceEnabledForPicker(
  snapshot: Pick<ServerProvider, "instanceId" | "enabled">,
  settingsInput: Partial<ServerSettings> | null | undefined,
  projectId: string | null,
): boolean {
  const settings = normalizedSettings(settingsInput);
  const hasSettingsShape = settingsInput !== null && settingsInput !== undefined &&
    (Object.hasOwn(settingsInput, "providerInstances") || Object.hasOwn(settingsInput, "projectSettingsOverrides"));
  return hasSettingsShape
    ? resolveProjectProviderInstanceEnabled(settings, projectId as ProjectId | null, snapshot.instanceId)
    : snapshot.enabled !== false;
}

/**
 * Project the server's provider snapshots the way web's composer picker does. Disabled instances
 * leave the picker entirely; enabled setup entries stay so their rail icon can carry the badge.
 */
export function composerProviderPickerEntries(input: {
  readonly providers: ReadonlyArray<ServerProvider> | null | undefined;
  readonly settings: Partial<ServerSettings> | null | undefined;
  readonly projectId: string | null;
}): ComposerProviderPickerEntry[] {
  return (input.providers ?? []).flatMap((snapshot) => {
    const enabled = providerInstanceEnabledForPicker(snapshot, input.settings, input.projectId);
    if (!enabled) return [];
    return [{
      snapshot,
      enabled,
      pickerReady: isProviderSnapshotPickerReady(snapshot, enabled),
      models: pickerVisibleModels(snapshot, input.settings),
    }];
  });
}
