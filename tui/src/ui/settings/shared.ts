import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerSettings,
} from "../../t3-bridge/index.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import type { ScopedSettingsPatch } from "../../state/scopedSettings.ts";
import type { SettingsNotice } from "../../state/settingsWrites.ts";
import {
  settingsRowScopeState,
  settingsScopeContextOf,
  type SettingsRowScopeInput,
  type SettingsRowScopeState,
  type SettingsScopeMode,
} from "../../state/settingsScopeContext.ts";

export function clientSettingsOf(state: TuiAppState): ClientSettings {
  return state.clientSettings ?? DEFAULT_CLIENT_SETTINGS;
}

/** Pages whose scope picker is hidden: their client settings save on this device in any scope. */
const DEVICE_ONLY_CATEGORIES = new Set(["general", "appearance", "chat", "diffs", "environments", "about", "tui"]);

/** How a settings category writes, as web's settings route decides per page. */
export function settingsScopeModeOf(category: string): SettingsScopeMode {
  if (category === "providers") return "singleEnvironment";
  return DEVICE_ONLY_CATEGORIES.has(category) ? "deviceOnly" : "scoped";
}

/** The values a settings page shows: the selected scope's representative target (web `useScopedSettings`). */
export function serverSettingsOf(state: TuiAppState, mode: SettingsScopeMode = "scoped"): ServerSettings {
  return settingsScopeContextOf(state, mode).target?.settings ?? DEFAULT_SERVER_SETTINGS;
}

export function updateClientSettings(
  actions: TuiAppActions,
  patch: Record<string, unknown>,
): void {
  actions.updateClientSettings?.(patch);
}

export function updateScopedSettings(
  actions: TuiAppActions,
  patch: ScopedSettingsPatch,
  mode: SettingsScopeMode,
): void {
  void actions.updateScopedSettings?.(patch, { mode });
}

export interface ServerRowBinding extends SettingsRowScopeState {
  readonly settings: ServerSettings;
  readonly readOnly: boolean;
  /** The inheritance summary or the reason the row is read-only, when it is worth showing. */
  readonly scopeNote: string | undefined;
  write(patch: ScopedSettingsPatch): void;
  /** Reset for a row whose value is `current`: the key's default, or the project override's inherited value. */
  resetFor(key: string, current: unknown, fallback?: unknown): { readonly reset?: () => void };
}

/** Binds one server-backed settings row to the page's scope, as web's `SettingsRow` does. */
export function serverRowBinding(
  state: TuiAppState,
  actions: TuiAppActions,
  category: string,
  input: Omit<SettingsRowScopeInput, "serverScoped">,
): ServerRowBinding {
  const mode = settingsScopeModeOf(category);
  const context = settingsScopeContextOf(state, mode);
  const scope = settingsRowScopeState(context, { ...input, serverScoped: true });
  const note =
    scope.inertReason ??
    (scope.inheritance === null || scope.inheritance.state === "default" || scope.inheritance.state === "environment"
      ? undefined
      : scope.inheritance.summary);
  const overriding =
    scope.overridingProjects.length === 0
      ? undefined
      : `Overridden by ${scope.overridingProjects.map((project) => project.label).join(", ")}`;
  return {
    ...scope,
    settings: context.target?.settings ?? DEFAULT_SERVER_SETTINGS,
    readOnly: scope.inertReason !== null,
    scopeNote: [note, overriding].filter((part) => part !== undefined).join(" · ") || undefined,
    write: (patch) => updateScopedSettings(actions, patch, mode),
    resetFor(key, current, fallback = (DEFAULT_SERVER_SETTINGS as unknown as Record<string, unknown>)[key]) {
      if (scope.reset === "override") {
        return { reset: () => void actions.clearScopedSettings?.(scope.scopedKeys, input.settingField, { mode }) };
      }
      if (scope.reset === "none" || fallback === undefined || Object.is(fallback, current)) return {};
      return { reset: () => updateScopedSettings(actions, { [key]: fallback } as ScopedSettingsPatch, mode) };
    },
  };
}

export function cycleValue<T>(values: readonly T[], current: T): T {
  const index = values.indexOf(current);
  return values[(index + 1) % values.length] ?? values[0] ?? current;
}

export function onOff(value: boolean): string {
  return value ? "On" : "Off";
}

/** A notice as web's toast reads: the title, then the description when it has one. */
export function settingsNoticeText(notice: SettingsNotice): string {
  return notice.description ? `${notice.title}: ${notice.description}` : notice.title;
}

/** Persisted client settings failures and the latest settings notice, for the settings status line. */
export function settingsNoticeLines(state: TuiAppState): readonly { readonly text: string; readonly success: boolean }[] {
  const lines: { text: string; success: boolean }[] = [];
  if (state.clientSettingsError) lines.push({ text: `Client settings update failed: ${state.clientSettingsError}`, success: false });
  const notice = state.settingsNotice;
  if (notice) {
    for (const text of settingsNoticeText(notice).split("\n")) lines.push({ text, success: notice.level === "success" });
  }
  return lines;
}

export function unknownRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
