/** The clipboard image read behind the paste-attachment chord: which tool runs where, and what each outcome means. */
import { describe, expect, test } from "bun:test";

import { readClipboardImage, type ClipboardCommandRunner } from "../../src/platform/clipboard.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad]);
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const text = (value: string) => new TextEncoder().encode(value);

function runner(answers: Record<string, { status: number | null; stdout?: Uint8Array; error?: "missing" | "failed" }>) {
  const calls: Array<{ command: string; args: readonly string[]; timeoutMs: number }> = [];
  const run: ClipboardCommandRunner = (command, args, timeoutMs) => {
    calls.push({ command, args, timeoutMs });
    const answer = answers[command] ?? { status: null, error: "missing" as const };
    return { status: answer.status, stdout: answer.stdout ?? new Uint8Array(), ...(answer.error === undefined ? {} : { error: answer.error }) };
  };
  return { run, calls };
}

describe("macOS reads the clipboard's PNG through osascript", () => {
  test("«data PNGf<hex>» becomes the image, named image.png", () => {
    const { run, calls } = runner({ osascript: { status: 0, stdout: text(`«data PNGf${hex(PNG)}»\n`) } });
    const result = readClipboardImage({ platform: "darwin", env: {}, run, timeoutMs: 1234 });
    expect(result).toEqual({ status: "image", bytes: PNG, mimeType: "image/png", name: "image.png" });
    expect(calls).toEqual([{ command: "osascript", args: ["-e", "the clipboard as «class PNGf»"], timeoutMs: 1234 }]);
  });

  test("a clipboard without an image (osascript exits non-zero) is 'none'", () => {
    const { run } = runner({ osascript: { status: 1 } });
    expect(readClipboardImage({ platform: "darwin", env: {}, run })).toEqual({ status: "none" });
  });

  test("a timeout is 'failed', and a hex payload that is not a PNG is 'none'", () => {
    expect(readClipboardImage({ platform: "darwin", env: {}, run: runner({ osascript: { status: null, error: "failed" } }).run })).toEqual({ status: "unavailable", reason: "failed" });
    expect(readClipboardImage({ platform: "darwin", env: {}, run: runner({ osascript: { status: 0, stdout: text("«data PNGf0102»") } }).run })).toEqual({ status: "none" });
  });
});

describe("Linux reads it through wl-paste on Wayland, xclip on X11", () => {
  test("Wayland tries wl-paste first, with --type image/png", () => {
    const { run, calls } = runner({ "wl-paste": { status: 0, stdout: PNG } });
    expect(readClipboardImage({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" }, run })).toMatchObject({ status: "image", bytes: PNG });
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([["wl-paste", "--type", "image/png"]]);
  });

  test("X11 tries xclip -selection clipboard -t image/png -o, and falls back to wl-paste when xclip is missing", () => {
    const { run, calls } = runner({ "wl-paste": { status: 0, stdout: PNG } });
    expect(readClipboardImage({ platform: "linux", env: {}, run })).toMatchObject({ status: "image" });
    expect(calls.map((call) => [call.command, ...call.args])).toEqual([
      ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"],
      ["wl-paste", "--type", "image/png"],
    ]);
  });

  test("no tool installed is 'tool-missing'; a tool that finds no image is 'none'; text on the clipboard is not a PNG", () => {
    expect(readClipboardImage({ platform: "linux", env: {}, run: runner({}).run })).toEqual({ status: "unavailable", reason: "tool-missing" });
    expect(readClipboardImage({ platform: "linux", env: {}, run: runner({ xclip: { status: 1 } }).run })).toEqual({ status: "none" });
    expect(readClipboardImage({ platform: "linux", env: {}, run: runner({ xclip: { status: 0, stdout: text("hello") } }).run })).toEqual({ status: "none" });
  });
});

describe("where the clipboard is not the user's", () => {
  test("over SSH nothing is read (the tools would read the remote machine's clipboard)", () => {
    const { run, calls } = runner({ osascript: { status: 0, stdout: text(`«data PNGf${hex(PNG)}»`) } });
    expect(readClipboardImage({ platform: "darwin", env: { SSH_CONNECTION: "1.2.3.4 22 5.6.7.8 22" }, run })).toEqual({ status: "unavailable", reason: "ssh" });
    expect(readClipboardImage({ platform: "linux", env: { SSH_TTY: "/dev/pts/1" }, run })).toEqual({ status: "unavailable", reason: "ssh" });
    expect(calls).toEqual([]);
  });

  test("other platforms have no clipboard tool", () => {
    expect(readClipboardImage({ platform: "win32", env: {}, run: runner({}).run })).toEqual({ status: "unavailable", reason: "unsupported-platform" });
  });
});
