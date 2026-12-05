import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Isolated local directory for t3.tui state, cache, and auth credentials.
 * Defaults to `~/.t3/tui` (keeping everything cleanly under `~/.t3` while NEVER
 * writing to `~/.t3/userdata/statev2.sqlite` or T3 Desktop's own files).
 */
export function resolveTuiConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.T3_TUI_CONFIG_DIR && env.T3_TUI_CONFIG_DIR.trim().length > 0) {
    return env.T3_TUI_CONFIG_DIR.trim();
  }
  const t3Home = env.T3_HOME?.trim();
  const base = t3Home && t3Home.length > 0 ? t3Home : join(homedir(), ".t3");
  return join(base, "tui");
}

/**
 * Read-only path to T3 Desktop's client-settings.json for shared UI prefs.
 */
export function resolveDesktopClientSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const t3Home = env.T3_HOME?.trim() || join(homedir(), ".t3");
  return join(t3Home, "userdata", "client-settings.json");
}

/**
 * Read-only path to T3 Desktop's connection-catalog.json for seeding remote environments.
 */
export function resolveDesktopConnectionCatalogPath(env: NodeJS.ProcessEnv = process.env): string {
  const t3Home = env.T3_HOME?.trim() || join(homedir(), ".t3");
  return join(t3Home, "userdata", "connection-catalog.json");
}

export interface LocalServerDiscoveryResult {
  readonly origin: string;
  readonly source: "env" | "runtime-file" | "default";
}

export function discoverLocalServerSync(env: NodeJS.ProcessEnv = process.env): LocalServerDiscoveryResult | null {
  const explicitOrigin = env.T3_SERVER_URL?.trim() || env.T3_ORIGIN?.trim();
  if (explicitOrigin) {
    return { origin: explicitOrigin.replace(/\/+$/, ""), source: "env" };
  }
  return null;
}

export * from "./discovery.ts";
export * as TuiStorage from "./storage.ts";
export * from "./clientSettings.ts";
export * as TuiConnectivity from "./connectivity.ts";
export * from "./i18n.ts";
export * from "./websocketPolyfill.ts";
