/**
 * The Providers page's health check interval (ProviderSettingsPanel.tsx's Advanced section and
 * SettingsPanels.logic.ts): seconds, in steps of 30, where 0 turns the background refresh off. A change
 * rewrites the whole Background activity override from the resolved settings, as web does.
 */
import * as Duration from "effect/Duration";

import { T3Providers, T3Shared, type ServerSettings } from "../t3-bridge/index.ts";

const { getBackgroundActivityPresetSettings, resolveServerBackgroundActivitySettings } =
  T3Shared.BackgroundActivitySettings;

export const PROVIDER_HEALTH_INTERVAL_STEP_SECONDS = 30;

export function durationToSeconds(duration: Duration.Duration): number {
  return Math.round(Duration.toMillis(duration) / 1_000);
}

export function normalizeIntervalSeconds(value: number | null, minimum = 0): number {
  if (value === null || !Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.round(value));
}

const { backgroundActivityOverrideSettings } = T3Providers.ProviderAdvanced;

/** What the row shows (web's `providerHealthRefreshIntervalSeconds`) and what Reset returns to. */
export function providerHealthInterval(settings: ServerSettings) {
  const resolved = resolveServerBackgroundActivitySettings(settings);
  return {
    resolved,
    seconds: durationToSeconds(resolved.providerHealthRefreshInterval),
    defaultSeconds: durationToSeconds(getBackgroundActivityPresetSettings(resolved.profile).providerHealthRefreshInterval),
  };
}

/** The patch web's field sends on commit: the whole override, with this interval changed. */
export function providerHealthIntervalPatch(settings: ServerSettings, seconds: number) {
  return backgroundActivityOverrideSettings(settings.backgroundActivity, providerHealthInterval(settings).resolved, {
    providerHealthRefreshInterval: Duration.seconds(seconds),
  });
}

/** The patch web's Reset sends: the same override without a custom interval. */
export function providerHealthIntervalResetPatch(settings: ServerSettings) {
  return backgroundActivityOverrideSettings(settings.backgroundActivity, providerHealthInterval(settings).resolved, {
    providerHealthRefreshInterval: undefined,
  });
}
