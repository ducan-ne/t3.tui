import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerSettings,
} from "../../t3-bridge/index.ts";
import { paint, text, truncate, type Frame, type Rect } from "tui";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import { activeEnvironmentId } from "../../state/workspaceProjection.ts";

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

export function settingsEnvironmentId(state: TuiAppState): string {
  return activeEnvironmentId(state) ?? state.settings.environmentName ?? "local";
}

export function updateServerSettings(
  actions: TuiAppActions,
  patch: Record<string, unknown>,
  environmentId?: string,
): void {
  try {
    actions.updateServerSettings?.(patch, environmentId);
    serverSettingsFailures.delete(actions);
  } catch (error) {
    serverSettingsFailures.set(actions, error instanceof Error ? error.message : String(error));
  }
}

export function unknownRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function paintSettingsSurface(frame: Frame, rect: Rect, styles: T3Styles): void {
  paint(frame, rect, styles.text);
}

export function renderSettingsSectionTitle(frame: Frame, rect: Rect, title: string, detail: string, styles: T3Styles): void {
  if (rect.rows <= 0) return;
  text(frame, rect.x, rect.y, truncate(title, rect.columns), styles.paneTitle, rect);
  if (rect.rows > 1) text(frame, rect.x, rect.y + 1, truncate(detail, rect.columns), styles.muted, rect);
}
