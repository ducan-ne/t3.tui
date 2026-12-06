import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerSettings,
} from "../../t3-bridge/index.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { activeEnvironmentId } from "../../state/workspaceProjection.ts";
import { assertSafeServerSettingsPatch } from "../../state/serverSettingsSafety.ts";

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
const serverSettingsWriteGenerations = new WeakMap<TuiAppActions, number>();

export function serverSettingsFailure(actions: TuiAppActions): string | undefined {
  return serverSettingsFailures.get(actions);
}

export const SERVER_SETTINGS_OFFLINE_NOTICE = "Reconnect to change server settings";

/** Server-scoped settings are read-only until the environment is connected. */
export function serverSettingsReadOnly(state: TuiAppState): boolean {
  return state.connection.phase !== "connected";
}

/** Persisted failures from the client and server settings stores, ready for the settings status line. */
export function settingsErrorLines(state: TuiAppState, actions: TuiAppActions): readonly string[] {
  const lines: string[] = [];
  if (state.clientSettingsError) lines.push(`Client settings update failed: ${state.clientSettingsError}`);
  const serverFailure = state.serverSettingsError ?? serverSettingsFailure(actions);
  if (serverFailure) lines.push(`Server settings update failed: ${serverFailure}`);
  return lines;
}

export function settingsEnvironmentId(state: TuiAppState): string {
  return state.activeEnvironmentId ?? activeEnvironmentId(state) ?? "local";
}

export function updateServerSettings(
  actions: TuiAppActions,
  patch: Record<string, unknown>,
  environmentId?: string,
): void {
  try {
    const generation = (serverSettingsWriteGenerations.get(actions) ?? 0) + 1;
    serverSettingsWriteGenerations.set(actions, generation);
    assertSafeServerSettingsPatch(patch);
    const result = actions.updateServerSettings?.(patch, environmentId);
    if (result && typeof (result as Promise<void>).then === "function") {
      void (result as Promise<void>).then(
        () => {
          if (serverSettingsWriteGenerations.get(actions) === generation) serverSettingsFailures.delete(actions);
        },
        (error) => {
          if (serverSettingsWriteGenerations.get(actions) === generation) {
            serverSettingsFailures.set(actions, error instanceof Error ? error.message : String(error));
          }
        },
      );
    } else {
      serverSettingsFailures.delete(actions);
    }
  } catch (error) {
    serverSettingsFailures.set(actions, error instanceof Error ? error.message : String(error));
  }
}

export function unknownRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
