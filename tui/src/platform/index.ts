import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Isolated local directory for t3.tui state, cache, and auth credentials.
 * Never opens ~/.t3/userdata/statev2.sqlite for writing.
 */
export function resolveTuiConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.T3_TUI_CONFIG_DIR && env.T3_TUI_CONFIG_DIR.trim().length > 0) {
    return env.T3_TUI_CONFIG_DIR;
  }
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const base = xdgConfigHome && xdgConfigHome.length > 0 ? xdgConfigHome : join(homedir(), ".config");
  return join(base, "t3-tui");
}

/**
 * Optional read-only path to T3 Desktop's client-settings.json for shared UI prefs.
 */
export function resolveDesktopClientSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const t3Home = env.T3_HOME?.trim() || join(homedir(), ".t3");
  return join(t3Home, "userdata", "client-settings.json");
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
