import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

/** Self-update from GitHub releases (`t3-tui upgrade`). Shells out to curl/tar, which every supported platform ships. */

const REPOSITORY = "ducan-ne/t3.tui";
const SUPPORTED_PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"] as const;

export interface UpgradeIO {
  /** Follows redirects and returns the final URL. */
  resolveFinalUrl(url: string): string;
  download(url: string, destination: string): void;
  extract(archive: string, destination: string): void;
  log(message: string): void;
}

export interface UpgradeOptions {
  /** Version of the running binary. */
  readonly version: string;
  /** Absolute path of the running binary; its directory is the install directory. */
  readonly execPath: string;
  readonly platform: string;
  readonly arch: string;
  readonly checkOnly: boolean;
  readonly io: UpgradeIO;
}

export function defaultUpgradeIO(): UpgradeIO {
  return {
    resolveFinalUrl: (url) =>
      execFileSync("curl", ["-fsSL", "-o", "/dev/null", "-w", "%{url_effective}", url], { encoding: "utf8" }).trim(),
    download: (url, destination) => {
      execFileSync("curl", ["-fsSL", "-o", destination, url], { stdio: "inherit" });
    },
    extract: (archive, destination) => {
      execFileSync("tar", ["-xzf", archive, "-C", destination]);
    },
    log: (message) => console.log(message),
  };
}

/** Parses `x.y.z` (optionally `v`-prefixed, ignoring any pre-release suffix) into numeric parts. */
export function parseVersion(value: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. */
export function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** Homebrew owns files under its Cellar; overwriting them would desync `brew`. */
export function isHomebrewInstall(execPath: string): boolean {
  return execPath.includes("/Cellar/");
}

function sha256Of(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function expectedChecksum(sums: string, archiveName: string): string | null {
  for (const line of sums.split("\n")) {
    const match = /^([0-9a-f]{64})\s+\*?(\S+)$/.exec(line.trim());
    if (match && match[2] === archiveName) return match[1] ?? null;
  }
  return null;
}

/** Returns the process exit code. */
export function runUpgrade(options: UpgradeOptions): number {
  const { io } = options;
  if (isHomebrewInstall(options.execPath)) {
    io.log("t3-tui was installed with Homebrew. Upgrade it with: brew upgrade t3-tui");
    return 0;
  }

  const platform = `${options.platform}-${options.arch}`;
  if (!(SUPPORTED_PLATFORMS as readonly string[]).includes(platform)) {
    io.log(`No prebuilt t3-tui release for ${platform}.`);
    return 1;
  }
  const current = parseVersion(options.version);
  if (!current) {
    io.log(`Cannot parse the current version "${options.version}".`);
    return 1;
  }

  // `/releases/latest` redirects to `/releases/tag/<tag>`; unlike the REST API it isn't rate limited per IP.
  let tag: string;
  try {
    const finalUrl = io.resolveFinalUrl(`https://github.com/${REPOSITORY}/releases/latest`);
    const found = /\/releases\/tag\/([^/?#]+)$/.exec(finalUrl);
    if (!found?.[1]) throw new Error(`unexpected redirect target ${finalUrl}`);
    tag = found[1];
  } catch (error) {
    io.log(`Could not determine the latest release: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const latest = parseVersion(tag);
  if (!latest) {
    io.log(`Cannot parse the latest release tag "${tag}".`);
    return 1;
  }

  if (compareVersions(latest, current) <= 0) {
    io.log(`t3-tui ${options.version} is up to date.`);
    return 0;
  }
  const latestVersion = tag.replace(/^v/, "");
  if (options.checkOnly) {
    io.log(`Update available: ${options.version} → ${latestVersion} (run: t3-tui upgrade)`);
    return 0;
  }

  const installDir = dirname(options.execPath);
  const archiveName = `t3-tui-${platform}.tar.gz`;
  const baseUrl = `https://github.com/${REPOSITORY}/releases/download/${tag}`;
  let workDir: string | null = null;
  try {
    // Inside the install dir so the final renames stay on one filesystem.
    workDir = mkdtempSync(join(installDir, ".t3-tui-upgrade-"));
    const archivePath = join(workDir, archiveName);
    const sumsPath = join(workDir, "SHA256SUMS");
    io.log(`Downloading t3-tui ${latestVersion} for ${platform}…`);
    io.download(`${baseUrl}/${archiveName}`, archivePath);
    io.download(`${baseUrl}/SHA256SUMS`, sumsPath);

    const expected = expectedChecksum(readFileSync(sumsPath, "utf8"), archiveName);
    if (!expected) throw new Error(`SHA256SUMS has no entry for ${archiveName}`);
    if (sha256Of(archivePath) !== expected) throw new Error("checksum mismatch; refusing to install");

    const extractDir = join(workDir, "extract");
    mkdirSync(extractDir);
    io.extract(archivePath, extractDir);

    // Libraries first, binary last, so a failure never leaves a new binary without its libraries.
    const names = readdirSync(extractDir).sort((a, b) => Number(a === "t3-tui") - Number(b === "t3-tui"));
    if (!names.includes("t3-tui")) throw new Error("archive does not contain t3-tui");
    for (const name of names) {
      const source = join(extractDir, name);
      chmodSync(source, 0o755);
      renameSync(source, join(installDir, name));
    }
  } catch (error) {
    const code = (error as { code?: string }).code;
    io.log(
      code === "EACCES" || code === "EPERM"
        ? `No write permission for ${installDir}. Re-run with sufficient permissions, or reinstall.`
        : `Upgrade failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  } finally {
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  }

  io.log(`Upgraded t3-tui ${options.version} → ${latestVersion}.`);
  return 0;
}
