import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { resolveTuiConfigDir } from "./index.ts";

export interface T3ServerLaunchCommand {
  readonly command: string;
  readonly args: readonly string[];
  /** The command users recognize from the onboarding copy (`-y` is only an npx non-interactive detail). */
  readonly display: string;
  readonly usesNpx: boolean;
}

export interface ResolveT3ServerLaunchCommandOptions {
  readonly baseDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly fileExists?: (path: string) => boolean;
}

export interface StartT3ServerOptions extends ResolveT3ServerLaunchCommandOptions {
  readonly onError?: (message: string) => void;
  /** A non-zero exit before the server is ready almost always means the launcher failed. */
  readonly onExit?: (code: number | null, signal: string | null) => void;
}

export type StartT3ServerResult =
  | { readonly ok: true; readonly command: T3ServerLaunchCommand; readonly pid: number | undefined }
  | { readonly ok: false; readonly command: T3ServerLaunchCommand; readonly errorMessage: string };

function pathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): readonly string[] {
  return (env.PATH ?? "").split(platform === "win32" ? ";" : ":").filter((entry) => entry.length > 0);
}

function executableNames(name: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): readonly string[] {
  if (platform !== "win32") return [name];
  const extensions = (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter((entry) => entry.length > 0);
  return extensions.map((extension) => `${name}${extension.toLowerCase()}`);
}

function executableOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean,
): boolean {
  for (const entry of pathEntries(env, platform)) {
    for (const executable of executableNames(name, platform, env)) {
      if (fileExists(join(entry, executable))) return true;
    }
  }
  return false;
}

function installedT3Executable(
  options: Required<Pick<ResolveT3ServerLaunchCommandOptions, "baseDir" | "env" | "platform" | "homeDir" | "fileExists">>,
): string | null {
  const names = executableNames("t3", options.platform, options.env);
  const directories = [
    join(options.baseDir, "bin"),
    join(options.homeDir, ".bun", "bin"),
    join(options.homeDir, ".local", "bin"),
  ];
  for (const directory of directories) {
    for (const name of names) {
      const candidate = join(directory, name);
      if (options.fileExists(candidate)) return candidate;
    }
  }
  return executableOnPath("t3", options.env, options.platform, options.fileExists) ? "t3" : null;
}

/** The server command used for onboarding: an installed `t3` first, otherwise the documented npx path. */
export function resolveT3ServerLaunchCommand(options: ResolveT3ServerLaunchCommandOptions): T3ServerLaunchCommand {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? homedir();
  const fileExists = options.fileExists ?? existsSync;
  const baseDir = options.baseDir;
  const installed = installedT3Executable({ baseDir, env, platform, homeDir, fileExists });
  if (installed !== null) {
    return {
      command: installed,
      args: ["serve", "--no-browser", "--base-dir", baseDir],
      display: "t3 serve",
      usesNpx: false,
    };
  }
  return {
    command: platform === "win32" ? "npx.cmd" : "npx",
    args: ["-y", "t3", "serve", "--no-browser", "--base-dir", baseDir],
    display: "npx t3 serve",
    usesNpx: true,
  };
}

/** Starts the server detached from the terminal UI; discovery's existing poll picks it up when ready. */
export function startT3ServerDetached(options: StartT3ServerOptions): StartT3ServerResult {
  const command = resolveT3ServerLaunchCommand(options);
  try {
    const child = spawn(command.command, [...command.args], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: options.env ?? process.env,
    });
    child.once("error", (error) => {
      options.onError?.(error instanceof Error ? error.message : String(error));
    });
    child.once("exit", (code, signal) => {
      if (code !== 0) options.onExit?.(code, signal);
    });
    child.unref();
    return { ok: true, command, pid: child.pid };
  } catch (error) {
    return {
      ok: false,
      command,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

interface PersistedServerLaunchPreferences {
  readonly autoStart?: unknown;
}

function serverLaunchPreferencesPath(env: NodeJS.ProcessEnv): string {
  return join(resolveTuiConfigDir(env), "server-launch.json");
}

/** TUI-owned onboarding preference; deliberately outside the server's userdata database. */
export function loadServerLaunchAutoStart(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    const parsed = JSON.parse(readFileSync(serverLaunchPreferencesPath(env), "utf8")) as PersistedServerLaunchPreferences;
    return parsed.autoStart === true;
  } catch {
    return false;
  }
}

export function saveServerLaunchAutoStart(autoStart: boolean, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const path = serverLaunchPreferencesPath(env);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ autoStart }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {}
}
