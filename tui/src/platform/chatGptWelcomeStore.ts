/**
 * Which ChatGPT plan connections already showed their one-time welcome. Web keeps the keys in
 * localStorage (`t3:chatgpt-sharing-welcome:v1`, ChatGptWelcomeCoordinator.tsx); the TUI keeps the same
 * JSON list of keys in its own config directory.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { resolveTuiConfigDir } from "./index.ts";

const FILE = "chatgpt-sharing-welcome.json";

export function readAcknowledgedChatGptProfiles(env: NodeJS.ProcessEnv = process.env): string[] {
  try {
    const path = join(resolveTuiConfigDir(env), FILE);
    if (!existsSync(path)) return [];
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/** Best effort, as web's localStorage write: a failure only means the welcome shows again next time. */
export function writeAcknowledgedChatGptProfiles(keys: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  try {
    const path = join(resolveTuiConfigDir(env), FILE);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(keys)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
  } catch {
    // Not remembering is harmless.
  }
}
