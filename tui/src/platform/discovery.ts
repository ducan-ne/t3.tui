import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface CliConnectionArgs {
  readonly url?: string;
  readonly token?: string;
  readonly baseDir?: string;
}

export interface T3ServerRuntimeMetadata {
  readonly version: 1;
  readonly pid: number;
  readonly ownerId?: string;
  readonly host?: string;
  readonly privateNetworkOnly?: boolean;
  readonly port: number;
  readonly origin: string;
  readonly devUrl?: string;
  readonly startedAt: string;
  readonly serviceManaged?: boolean;
  readonly serverVersion?: string;
}

export interface LocalT3ServerDiscovery {
  readonly origin: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly token?: string;
  readonly source: "cli" | "env" | "runtime-file";
  readonly baseDir: string;
  readonly runtimeStatePath?: string;
  readonly runtime?: T3ServerRuntimeMetadata;
}

export interface DiscoverLocalT3ServerOptions {
  readonly argv?: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly isProcessAlive?: (pid: number) => boolean;
}

const trimValue = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
};

export function normalizeServerOrigin(value: string): string {
  const url = new URL(value);
  url.pathname = url.pathname.replace(/\/+$/, "");
  url.search = "";
  url.hash = "";
  const pathname = url.pathname === "/" ? "" : url.pathname;
  return `${url.origin}${pathname}`;
}

export function websocketBaseUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString().replace(/\/$/, "");
}

export function parseCliConnectionArgs(argv: ReadonlyArray<string>): CliConnectionArgs {
  const parsed: { url?: string; token?: string; baseDir?: string } = {};
  const readValue = (index: number, arg: string, name: string): readonly [string | undefined, number] => {
    const inline = arg.slice(name.length + 1);
    if (arg.startsWith(`${name}=`)) return [trimValue(inline), index];
    if (arg === name) return [trimValue(argv[index + 1]), index + 1];
    return [undefined, index];
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    for (const name of ["--url", "--token", "--base-dir"] as const) {
      const [value, nextIndex] = readValue(index, arg, name);
      if (value === undefined) continue;
      index = nextIndex;
      if (name === "--url") parsed.url = value;
      else if (name === "--token") parsed.token = value;
      else parsed.baseDir = value;
      break;
    }
  }
  return parsed;
}

export function resolveT3BaseDir(env: NodeJS.ProcessEnv = process.env, homeDir = homedir()): string {
  return trimValue(env.T3_HOME) ?? join(homeDir, ".t3");
}

/** Signal 0 only probes existence; EPERM still means the process exists. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function readRuntimeMetadata(path: string): T3ServerRuntimeMetadata | null {
  try {
    if (!existsSync(path)) return null;
    const decoded = JSON.parse(readFileSync(path, "utf8")) as Partial<T3ServerRuntimeMetadata>;
    if (
      decoded.version !== 1 ||
      typeof decoded.pid !== "number" ||
      typeof decoded.port !== "number" ||
      typeof decoded.origin !== "string" ||
      typeof decoded.startedAt !== "string"
    ) {
      return null;
    }
    return decoded as T3ServerRuntimeMetadata;
  } catch {
    return null;
  }
}

function withToken(
  discovery: Omit<LocalT3ServerDiscovery, "token" | "httpBaseUrl" | "wsBaseUrl">,
  token: string | undefined,
): LocalT3ServerDiscovery {
  const origin = normalizeServerOrigin(discovery.origin);
  return {
    ...discovery,
    origin,
    httpBaseUrl: origin,
    wsBaseUrl: websocketBaseUrl(origin),
    ...(token === undefined ? {} : { token }),
  };
}

/**
 * Finds the local server a TUI should use. Explicit CLI input wins over environment variables;
 * either can name a remote origin directly. Otherwise the server's runtime record is accepted
 * only while its recorded pid is alive, matching the server CLI's stale-record rule. Both
 * `userdata` (normal) and `dev` (development) state variants are read, never written.
 */
export function discoverLocalT3Server(
  options: DiscoverLocalT3ServerOptions = {},
): LocalT3ServerDiscovery | null {
  const env = options.env ?? process.env;
  const cli = parseCliConnectionArgs(options.argv ?? process.argv.slice(2));
  const homeDir = options.homeDir ?? homedir();
  const baseDir = cli.baseDir ?? resolveT3BaseDir(env, homeDir);
  const token = cli.token ?? trimValue(env.T3_AUTH_TOKEN);
  const explicitOrigin = cli.url ?? trimValue(env.T3_SERVER_URL) ?? trimValue(env.T3_ORIGIN);
  if (explicitOrigin !== undefined) {
    return withToken(
      {
        origin: explicitOrigin,
        source: cli.url !== undefined ? "cli" : "env",
        baseDir,
      },
      token,
    );
  }

  const alive = options.isProcessAlive ?? isProcessAlive;
  const candidates = [
    join(baseDir, "userdata", "server-runtime.json"),
    join(baseDir, "dev", "server-runtime.json"),
  ];
  for (const runtimeStatePath of candidates) {
    const runtime = readRuntimeMetadata(runtimeStatePath);
    if (runtime === null || !alive(runtime.pid)) continue;
    return withToken(
      {
        origin: runtime.origin,
        source: "runtime-file",
        baseDir,
        runtimeStatePath,
        runtime,
      },
      token,
    );
  }
  return null;
}
