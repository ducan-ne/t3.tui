import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { dirname, join } from "node:path";

import * as Schema from "effect/Schema";

import { ClientSettingsSchema, DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "../t3-bridge/index.ts";
import { resolveDesktopClientSettingsPath, resolveTuiConfigDir } from "./index.ts";

export interface ClientSettingsLoadResult {
  readonly settings: ClientSettings;
  readonly desktopPath: string;
  readonly overridePath: string;
  readonly desktopFound: boolean;
  readonly overrideFound: boolean;
  readonly errors: readonly string[];
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Keys whose object values replace the prior map atomically instead of deep-merging stale entries. */
const ATOMIC_REPLACE_KEYS = new Set<string>(["threadDetailsItems", "sidebarProjectGroupingOverrides"]);

function mergeJson(base: unknown, override: unknown): unknown {
  if (isPlainObject(base) && isPlainObject(override)) {
    const merged: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(override)) {
      merged[key] =
        key in merged && !ATOMIC_REPLACE_KEYS.has(key)
          ? mergeJson(merged[key], value)
          : value;
    }
    return merged;
  }
  return override === undefined ? base : override;
}

function readJsonObject(path: string): { readonly value?: unknown; readonly error?: string } {
  try {
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return isPlainObject(parsed) ? { value: parsed } : { error: `${path}: expected a JSON object` };
  } catch (error) {
    return { error: `${path}: ${error instanceof Error ? error.message : String(error)}` };
  }
}

const decodeSettings = Schema.decodeUnknownSync(ClientSettingsSchema);

/**
 * Reads the desktop client's settings without ever opening its SQLite state. TUI-specific
 * overrides win key-by-key; nested plain objects merge so an override can change one preference
 * without copying the whole desktop document.
 */
export function loadClientSettings(env: NodeJS.ProcessEnv = process.env): ClientSettingsLoadResult {
  const desktopPath = resolveDesktopClientSettingsPath(env);
  const overridePath = join(resolveTuiConfigDir(env), "client-settings.json");
  const errors: string[] = [];
  const desktop = readJsonObject(desktopPath);
  const override = readJsonObject(overridePath);
  if (desktop.error) errors.push(desktop.error);
  if (override.error) errors.push(override.error);

  let merged: unknown = DEFAULT_CLIENT_SETTINGS;
  if (desktop.value !== undefined) merged = mergeJson(merged, desktop.value);
  if (override.value !== undefined) merged = mergeJson(merged, override.value);
  try {
    return {
      settings: decodeSettings(merged),
      desktopPath,
      overridePath,
      desktopFound: desktop.value !== undefined,
      overrideFound: override.value !== undefined,
      errors,
    };
  } catch (error) {
    errors.push(`client settings failed validation: ${error instanceof Error ? error.message : String(error)}`);
    return {
      settings: DEFAULT_CLIENT_SETTINGS,
      desktopPath,
      overridePath,
      desktopFound: desktop.value !== undefined,
      overrideFound: override.value !== undefined,
      errors,
    };
  }
}

export function saveClientSettingsOverride(
  patch: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): ClientSettingsLoadResult {
  const desktopPath = resolveDesktopClientSettingsPath(env);
  const overridePath = join(resolveTuiConfigDir(env), "client-settings.json");
  const desktop = readJsonObject(desktopPath);
  const currentOverride = readJsonObject(overridePath);
  const nextOverride = mergeJson(currentOverride.value ?? {}, patch);

  let merged: unknown = DEFAULT_CLIENT_SETTINGS;
  if (desktop.value !== undefined) merged = mergeJson(merged, desktop.value);
  merged = mergeJson(merged, nextOverride);
  try {
    decodeSettings(merged);
  } catch (error) {
    const result = loadClientSettings(env);
    return {
      ...result,
      errors: [
        ...result.errors,
        `client settings override rejected: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }

  try {
    mkdirSync(dirname(overridePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${overridePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporaryPath, `${JSON.stringify(nextOverride, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    try {
      chmodSync(temporaryPath, 0o600);
      renameSync(temporaryPath, overridePath);
    } catch (error) {
      try {
        unlinkSync(temporaryPath);
      } catch {
      }
      throw error;
    }
  } catch (error) {
    const result = loadClientSettings(env);
    return {
      ...result,
      errors: [
        ...result.errors,
        `client settings override write failed: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  return loadClientSettings(env);
}

/** Watches both settings files and re-reads the merged document. Best-effort: missing files are ignored. */
export function watchClientSettings(
  listener: (result: ClientSettingsLoadResult) => void,
  env: NodeJS.ProcessEnv = process.env,
): () => void {
  const result = () => listener(loadClientSettings(env));
  const watchers: FSWatcher[] = [];
  for (const path of [resolveDesktopClientSettingsPath(env), join(resolveTuiConfigDir(env), "client-settings.json")]) {
    try {
      watchers.push(watch(path, { persistent: false }, result));
    } catch {
      // A missing or unreadable settings file simply never fires; the next explicit load still works.
    }
  }
  return () => {
    for (const watcher of watchers.splice(0)) watcher.close();
  };
}
