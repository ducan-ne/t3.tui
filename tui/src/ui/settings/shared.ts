import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerSettings,
} from "../../t3-bridge/index.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";

export function clientSettingsOf(state: TuiAppState): ClientSettings {
  return state.clientSettings ?? DEFAULT_CLIENT_SETTINGS;
}

export function serverSettingsOf(state: TuiAppState): ServerSettings {
  return state.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
}

export function updateClientSettings(
  actions: TuiAppActions,
  patch: Record<string, unknown>,
): void {
  actions.updateClientSettings?.(patch);
}

export function cycleValue<T>(values: readonly T[], current: T): T {
  const index = values.indexOf(current);
  return values[(index + 1) % values.length] ?? values[0] ?? current;
}

export function onOff(value: boolean): string {
  return value ? "On" : "Off";
}

const serverSettingsFailures = new WeakMap<TuiAppActions, string>();

export function serverSettingsFailure(actions: TuiAppActions): string | undefined {
  return serverSettingsFailures.get(actions);
}

export function updateServerSettings(
  actions: TuiAppActions,
  patch: Record<string, unknown>,
): void {
  try {
    actions.updateServerSettings?.(patch);
    serverSettingsFailures.delete(actions);
  } catch (error) {
    serverSettingsFailures.set(actions, error instanceof Error ? error.message : String(error));
  }
}
