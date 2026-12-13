/**
 * The Providers page's health check interval (ProviderSettingsPanel.tsx's Advanced section and
 * SettingsPanels.logic.ts): seconds, in steps of 30, where 0 turns the background refresh off. A change
 * rewrites the whole Background activity override from the resolved settings, as web does.
 */
import * as Duration from "effect/Duration";

import {
  T3Shared,
  type BackgroundActivitySettings,
  type ServerSettings,
} from "../t3-bridge/index.ts";

const { getBackgroundActivityBaseProfile, getBackgroundActivityPresetSettings, resolveServerBackgroundActivitySettings } =
  T3Shared.BackgroundActivitySettings;

export const PROVIDER_HEALTH_INTERVAL_STEP_SECONDS = 30;

type BackgroundActivityOverridePatch = Partial<{
  [K in keyof BackgroundActivitySettings["overrides"]]: BackgroundActivitySettings["overrides"][K] | undefined;
}>;

export function durationToSeconds(duration: Duration.Duration): number {
  return Math.round(Duration.toMillis(duration) / 1_000);
}

export function normalizeIntervalSeconds(value: number | null, minimum = 0): number {
  if (value === null || !Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.round(value));
}

export function backgroundActivityOverrideSettings(
  current: BackgroundActivitySettings,
  resolved: ReturnType<typeof resolveServerBackgroundActivitySettings>,
  overrides: BackgroundActivityOverridePatch,
) {
  const nextOverrides: BackgroundActivityOverridePatch = {
    automaticGitFetchInterval: resolved.automaticGitFetchInterval,
    providerHealthRefreshInterval: resolved.providerHealthRefreshInterval,
    hostPowerMonitorActiveInterval: resolved.hostPowerMonitorActiveInterval,
    hostPowerMonitorIdleInterval: resolved.hostPowerMonitorIdleInterval,
    pauseWhenHostLocked: resolved.pauseWhenHostLocked,
    pauseWhenHostLowPower: resolved.pauseWhenHostLowPower,
    pauseWhenClientLowPower: resolved.pauseWhenClientLowPower,
    pauseWhenOnBattery: resolved.pauseWhenOnBattery,
    ...overrides,
  };
  for (const [key, value] of Object.entries(nextOverrides)) {
    if (value === undefined) delete nextOverrides[key as keyof typeof nextOverrides];
  }
  return {
    backgroundActivity: {
      schemaVersion: 1 as const,
      profile: "custom" as const,
      baseProfile: getBackgroundActivityBaseProfile(current),
      overrides: nextOverrides as BackgroundActivitySettings["overrides"],
    },
  };
}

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
