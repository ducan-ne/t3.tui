/**
 * The Providers page's Advanced section row for the provider health check interval (web
 * ProviderSettingsPanel.tsx): seconds, 0 turns the background refresh off, `r` resets it to the Background
 * activity profile's own interval. Both write through `useUpdateEnvironmentSettings` for the page's environment.
 */
import {
  normalizeIntervalSeconds,
  PROVIDER_HEALTH_INTERVAL_STEP_SECONDS,
  providerHealthInterval,
  providerHealthIntervalPatch,
  providerHealthIntervalResetPatch,
} from "../../state/providerHealthInterval.ts";
import { settingsScopeContextOf } from "../../state/settingsScopeContext.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../t3-bridge/index.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { SettingRow } from "./catalog.ts";
import { row } from "./providerPage.ts";

/** The text a typed interval must parse from: a whole number of seconds, at least 0. */
function parseSeconds(value: string): number | null {
  const trimmed = value.trim();
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
}

export function providerHealthIntervalRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const context = settingsScopeContextOf(state, "singleEnvironment");
  const environmentId = context.environment?.environmentId;
  const summary = state.environments?.find((candidate) => candidate.environmentId === environmentId);
  const settings = context.target?.settings ?? DEFAULT_SERVER_SETTINGS;
  const { seconds, defaultSeconds } = providerHealthInterval(settings);
  const canWriteSettings = summary?.settingsWriteAllowed === true && environmentId !== undefined;
  const description = `Refresh provider status, versions, and models in the background. Set to 0 to disable. Counts in steps of ${PROVIDER_HEALTH_INTERVAL_STEP_SECONDS} seconds; this interval is configured here, then the shared Background activity policy decides whether provider probes may run when the timer fires. Custom intervals appear as Advanced in Maintenance settings.`;
  return row({
    id: "providers:advanced:health-check-interval",
    kind: "text",
    label: "Health check interval",
    valueText: seconds === 0 ? "Off" : `${seconds} seconds`,
    textValue: String(seconds),
    description,
    searchTerms: ["Health check interval", "provider health check", "refresh availability versions auth state models background probes seconds off"],
    validateText: (value: string) => (parseSeconds(value) === null ? "Enter a whole number of seconds, 0 or more." : null),
    ...(canWriteSettings
      ? {
          saveText: (value: string) => {
            const parsed = parseSeconds(value);
            if (parsed === null) return;
            const next = normalizeIntervalSeconds(parsed, 0);
            // Web commits only a changed value.
            if (next === seconds) return;
            void actions.updateEnvironmentSettings?.(providerHealthIntervalPatch(settings, next), environmentId);
          },
          ...(seconds !== defaultSeconds
            ? { reset: () => void actions.updateEnvironmentSettings?.(providerHealthIntervalResetPatch(settings), environmentId) }
            : {}),
        }
      : { readOnly: true }),
  });
}

/** Web's "Automatically update provider CLIs" switch, above the health check interval. */
export function providerAutoUpdateRow(state: TuiAppState, actions: TuiAppActions): SettingRow {
  const context = settingsScopeContextOf(state, "singleEnvironment");
  const environmentId = context.environment?.environmentId;
  const summary = state.environments?.find((candidate) => candidate.environmentId === environmentId);
  const enabled = (context.target?.settings ?? DEFAULT_SERVER_SETTINGS).autoUpdateProviders;
  return row({
    id: "providers:advanced:auto-update",
    kind: "boolean",
    label: "Automatically update provider CLIs",
    valueText: enabled ? "On" : "Off",
    description: "Install newer provider CLIs when no agent is working. Needs provider update checks; pinned or manually installed CLIs are left alone.",
    searchTerms: ["auto update provider CLIs automatically install newer"],
    ...(summary?.providersManageAllowed === true && environmentId !== undefined
      ? { run: () => void actions.updateEnvironmentSettings?.({ autoUpdateProviders: !enabled }, environmentId) }
      : { readOnly: true }),
  });
}
