import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { createAnsiFallbackTerminalEmulator } from "../../src/terminal/ansiFallback.ts";
import { createTerminalEmulator } from "../../src/terminal/emulator.ts";
import { createGhosttyVtTerminalEmulator, resolveGhosttyVtLibPath } from "../../src/terminal/ghosttyBackend.ts";
import type { TerminalEmulator } from "../../src/terminal/types.ts";

function plain(emulator: TerminalEmulator): string[] {
  return emulator.snapshot().lines.map((line) => line.map((span) => span.text).join(""));
}

describe("terminal emulators", () => {
  test.each(["t3-terminal-output", "libghostty-vt"] as const)("%s renders SGR styles, cursor controls, unicode, resize, and scrollback", (backend) => {
    const options = { cols: 10, rows: 4, scrollbackLines: 20 };
    const emulator = backend === "libghostty-vt"
      ? createGhosttyVtTerminalEmulator(options)
      : createAnsiFallbackTerminalEmulator(options);
    if (!emulator) {
      expect(resolveGhosttyVtLibPath()).toBeNull();
      return;
    }
    expect(emulator.backendName).toBe(backend);
    emulator.write("plain \x1b[1;31mred\x1b[0m");
    let snapshot = emulator.snapshot();
    expect(plain(emulator)[0]).toContain("plain red");
    const red = snapshot.lines[0]?.find((span) => span.text.includes("red"));
    expect(red?.style?.bold).toBe(true);
    expect(red?.style?.fg).toBe(1);

    emulator.write("\r\nsecond\rxx");
    expect(plain(emulator)[1]).toMatch(/^xx/);
    emulator.write("\x1b[2J\x1b[Hclear");
    expect(plain(emulator)[0]).toContain("clear");

    emulator.write("\r\nab\u4e2d\u6587");
    expect(plain(emulator).join("\n")).toContain("\u4e2d");
    expect(plain(emulator).join("\n")).toContain("\u6587");

    for (let index = 0; index < 8; index += 1) emulator.write(`\r\nline${index}`);
    expect(emulator.snapshot().scrollbackLines).toBeGreaterThan(0);

    emulator.resize(12, 3);
    snapshot = emulator.snapshot();
    expect(snapshot.cols).toBe(12);
    expect(snapshot.rows).toBe(3);
    expect(snapshot.lines).toHaveLength(3);
    emulator.dispose();
  });

  test.each(["t3-terminal-output", "libghostty-vt"] as const)("%s keeps the columns of text placed past cells nothing was written to", (backend) => {
    const options = { cols: 12, rows: 4, scrollbackLines: 20 };
    const emulator = backend === "libghostty-vt"
      ? createGhosttyVtTerminalEmulator(options)
      : createAnsiFallbackTerminalEmulator(options);
    if (!emulator) {
      expect(resolveGhosttyVtLibPath()).toBeNull();
      return;
    }
    emulator.write("a\x1b[10Gb\r\nx\ty\r\n\u4e2d\x1b[6Gz");
    expect(plain(emulator).slice(0, 3).map((line) => line.trimEnd())).toEqual(["a        b", "x       y", "\u4e2d   z"]);
  });

  test("libghostty-vt paints the background of an erased line", () => {
    const emulator = createGhosttyVtTerminalEmulator({ cols: 6, rows: 2, scrollbackLines: 0 });
    if (!emulator) {
      expect(resolveGhosttyVtLibPath()).toBeNull();
      return;
    }
    emulator.write("\x1b[44mhi\x1b[K");
    expect(emulator.snapshot().lines[0]).toEqual([{ text: "hi    ", style: { bg: 4 } }]);
  });

  test("fallback handles clear-screen, bounded scrollback, byte chunks, and alternate screen", () => {
    const emulator = createAnsiFallbackTerminalEmulator({ cols: 8, rows: 2, scrollbackLines: 3 });
    const bytes = new TextEncoder().encode("ab\r\ncd\r\nef\r\ngh\r\nij");
    emulator.write(bytes.slice(0, 3));
    emulator.write(bytes.slice(3));
    expect(emulator.snapshot().scrollbackLines).toBeLessThanOrEqual(3);
    emulator.write("\x1b[?1049h\x1b[2Jalt");
    expect(emulator.snapshot().alternateScreen).toBe(true);
    expect(plain(emulator)[0]).toContain("alt");
    emulator.write("\x1b[?1049l");
    expect(emulator.snapshot().alternateScreen).toBe(false);
    emulator.dispose();
  });

  test("createTerminalEmulator prefers native when available and falls back cleanly otherwise", () => {
    const automatic = createTerminalEmulator({ cols: 5, rows: 2 });
    expect(["libghostty-vt", "t3-terminal-output"]).toContain(automatic.backendName);
    automatic.dispose();
    const forcedFallback = createTerminalEmulator({ cols: 5, rows: 2, preferNative: false });
    expect(forcedFallback.backendName).toBe("t3-terminal-output");
    forcedFallback.dispose();
  });

  test("libghostty-vt builds and accepts live FFI calls when the library exists", () => {
    const library = resolveGhosttyVtLibPath();
    if (!library || !existsSync(library)) {
      expect(createGhosttyVtTerminalEmulator({ cols: 5, rows: 2 })).toBeNull();
      return;
    }
    const emulator = createGhosttyVtTerminalEmulator({ cols: 5, rows: 2 });
    expect(emulator).not.toBeNull();
    emulator!.write("\x1b]0;title\x07hi");
    const snapshot = emulator!.snapshot();
    expect(snapshot.lines[0]?.map((span) => span.text).join("")).toContain("hi");
    expect(snapshot.title).toBe("title");
    for (let index = 0; index < 5; index += 1) emulator!.write(`\r\nline${index}`);
    const before = emulator!.snapshot().lines.map((line) => line.map((span) => span.text).join("")).join("\n");
    emulator!.scrollViewport?.(1);
    const scrolled = emulator!.snapshot().lines.map((line) => line.map((span) => span.text).join("")).join("\n");
    if (emulator!.snapshot().scrollbackLines > 0) expect(scrolled).not.toBe(before);
    emulator!.dispose();
  });
});
