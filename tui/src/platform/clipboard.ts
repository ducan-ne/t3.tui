/**
 * Reads an image off the OS clipboard, for the paste-attachment chord (`ctrl+v`). A terminal's paste
 * carries text only, so a picture on the clipboard has to be asked for: `osascript` on macOS,
 * `wl-paste` or `xclip` on Linux. The read is local to the machine the TUI runs on, so over SSH
 * (where that machine is not the one the user copied on) there is nothing to read.
 */
import { spawnSync } from "node:child_process";

export type ClipboardImageResult =
  | { readonly status: "image"; readonly bytes: Uint8Array; readonly mimeType: "image/png"; readonly name: string }
  /** The clipboard holds no image. */
  | { readonly status: "none" }
  /** No way to read it here: over SSH, no clipboard tool installed, or the tool failed or timed out. */
  | { readonly status: "unavailable"; readonly reason: "ssh" | "unsupported-platform" | "tool-missing" | "failed" };

export interface ClipboardCommandResult {
  /** `null` when the tool is not installed or could not run in time. */
  readonly status: number | null;
  readonly stdout: Uint8Array;
  readonly error?: "missing" | "failed";
}

export type ClipboardCommandRunner = (command: string, args: readonly string[], timeoutMs: number) => ClipboardCommandResult;

export interface ReadClipboardImageOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly run?: ClipboardCommandRunner;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;
const MAX_CLIPBOARD_BYTES = 128 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
export const CLIPBOARD_IMAGE_NAME = "image.png";

const spawnRunner: ClipboardCommandRunner = (command, args, timeoutMs) => {
  const result = spawnSync(command, [...args], { timeout: timeoutMs, maxBuffer: MAX_CLIPBOARD_BYTES, stdio: ["ignore", "pipe", "ignore"] });
  if (result.error !== undefined) {
    return { status: null, stdout: new Uint8Array(), error: (result.error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "failed" };
  }
  return { status: result.status, stdout: new Uint8Array(result.stdout ?? []) };
};

function isPng(bytes: Uint8Array): boolean {
  return bytes.length > PNG_SIGNATURE.length && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** `osascript` prints the clipboard's PNG as `«data PNGf<hex>»`. */
function pngFromOsascript(stdout: Uint8Array): Uint8Array | null {
  const match = /«data PNGf([0-9A-Fa-f]+)»/.exec(new TextDecoder().decode(stdout));
  if (match === null || match[1]!.length % 2 !== 0) return null;
  const hex = match[1]!;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

export function readClipboardImage(options: ReadClipboardImageOptions = {}): ClipboardImageResult {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const run = options.run ?? spawnRunner;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (env.SSH_CONNECTION !== undefined || env.SSH_TTY !== undefined) return { status: "unavailable", reason: "ssh" };

  let attempts: ReadonlyArray<{ readonly command: string; readonly args: readonly string[]; readonly decode: (stdout: Uint8Array) => Uint8Array | null }>;
  if (platform === "darwin") {
    attempts = [{ command: "osascript", args: ["-e", "the clipboard as «class PNGf»"], decode: pngFromOsascript }];
  } else if (platform === "linux") {
    const wayland = { command: "wl-paste", args: ["--type", "image/png"], decode: (stdout: Uint8Array) => stdout };
    const x11 = { command: "xclip", args: ["-selection", "clipboard", "-t", "image/png", "-o"], decode: (stdout: Uint8Array) => stdout };
    attempts = env.WAYLAND_DISPLAY !== undefined && env.WAYLAND_DISPLAY !== "" ? [wayland, x11] : [x11, wayland];
  } else {
    return { status: "unavailable", reason: "unsupported-platform" };
  }

  let sawTool = false;
  let failed = false;
  for (const attempt of attempts) {
    const result = run(attempt.command, attempt.args, timeoutMs);
    if (result.error === "missing") continue;
    sawTool = true;
    if (result.error === "failed" || result.status === null) {
      failed = true;
      continue;
    }
    // A tool that ran but found no image exits non-zero or prints nothing.
    if (result.status !== 0) continue;
    const bytes = attempt.decode(result.stdout);
    if (bytes !== null && isPng(bytes)) return { status: "image", bytes, mimeType: "image/png", name: CLIPBOARD_IMAGE_NAME };
  }
  if (!sawTool) return { status: "unavailable", reason: "tool-missing" };
  return failed ? { status: "unavailable", reason: "failed" } : { status: "none" };
}
