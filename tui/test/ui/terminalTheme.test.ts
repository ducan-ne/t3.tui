import { afterEach, describe, expect, test } from "bun:test";
import { createStyles } from "tui";
import {
  adaptSyntaxHexForPolarity,
  detectTerminalPolaritySync,
  polarityFromOsc11Rgb,
  probeTerminalBackgroundOsc11,
  resolveTerminalBackgroundHex,
  terminalBackgroundHexFromOsc11Rgb,
  resolveT3ThemeMode,
  resolveTerminalPolarity,
  setActiveTerminalPolarity,
  type Osc11InputStream,
} from "../../src/platform/terminalTheme.ts";
import { createT3Styles } from "../../src/ui/theme.ts";

function rgbValue(hex: string): number {
  return 0x1000000 + Number.parseInt(hex.slice(1), 16);
}

class FakeOsc11Input implements Osc11InputStream {
  readonly isTTY = true;
  private readonly listeners = new Set<(chunk: string | Uint8Array) => void>();

  on(_event: "data", listener: (chunk: string | Uint8Array) => void): void {
    this.listeners.add(listener);
  }

  removeListener(_event: "data", listener: (chunk: string | Uint8Array) => void): void {
    this.listeners.delete(listener);
  }

  emit(chunk: string): void {
    for (const listener of [...this.listeners]) listener(chunk);
  }

  listenerCount(): number {
    return this.listeners.size;
  }
}

afterEach(() => {
  setActiveTerminalPolarity(null);
});

describe("terminal theme polarity", () => {
  test("resolves explicit settings and environment overrides before system detection", () => {
    expect(resolveT3ThemeMode({ theme: "light" }, {})).toBe("light");
    expect(resolveT3ThemeMode({ theme: "dark" }, { T3_TUI_THEME: "light" })).toBe("light");
    expect(resolveT3ThemeMode({ theme: "system" }, {})).toBe("system");
    expect(resolveTerminalPolarity("light", { env: {}, platform: "linux" })).toBe("light");
    expect(resolveTerminalPolarity("dark", { env: {}, platform: "linux" })).toBe("dark");
    expect(resolveTerminalPolarity("system", { env: { T3_TUI_THEME: "light" }, platform: "linux" })).toBe("light");
  });

  test("detects COLORFGBG synchronously and caches injected macOS polarity behavior", () => {
    expect(detectTerminalPolaritySync({ env: { COLORFGBG: "15;0" }, platform: "linux" })).toBe("dark");
    expect(detectTerminalPolaritySync({ env: { COLORFGBG: "0;15" }, platform: "linux" })).toBe("light");
    expect(detectTerminalPolaritySync({ env: { COLORFGBG: "0;7" }, platform: "linux" })).toBe("light");
    expect(detectTerminalPolaritySync({ env: { COLORFGBG: "15;8" }, platform: "linux" })).toBe("dark");
    expect(
      detectTerminalPolaritySync({
        env: {},
        platform: "darwin",
        readMacOSInterfaceStyle: () => "Dark\n",
      }),
    ).toBe("dark");
    expect(
      detectTerminalPolaritySync({
        env: {},
        platform: "darwin",
        readMacOSInterfaceStyle: () => null,
      }),
    ).toBe("light");
    expect(detectTerminalPolaritySync({ env: {}, platform: "linux" })).toBe("dark");
  });

  test("parses OSC 11 RGB background responses by luminance", () => {
    expect(polarityFromOsc11Rgb("rgb:ffff/ffff/ffff")).toBe("light");
    expect(polarityFromOsc11Rgb("rgb:0000/0000/0000")).toBe("dark");
    expect(polarityFromOsc11Rgb("rgb:f/f/f")).toBe("light");
    expect(polarityFromOsc11Rgb("not-a-response")).toBeNull();
    expect(terminalBackgroundHexFromOsc11Rgb("rgb:0000/0000/0000")).toBe("#000000");
    expect(terminalBackgroundHexFromOsc11Rgb("rgb:ffff/ffff/ffff")).toBe("#ffffff");
  });

  test("probes OSC 11 only on interactive non-test TTYs and updates active polarity", async () => {
    const input = new FakeOsc11Input();
    const writes: string[] = [];
    const output = { isTTY: true, write: (chunk: string) => writes.push(chunk) };
    const seen: string[] = [];
    let redraws = 0;
    const probe = probeTerminalBackgroundOsc11({
      input,
      output,
      env: { NODE_ENV: "production", TERM: "xterm-256color" },
      timeoutMs: 1000,
      onPolarity: (polarity) => seen.push(polarity),
      redraw: () => {
        redraws += 1;
      },
    });
    input.emit("\x1b]11;rgb:ffff/ffff/ffff\x07");
    await expect(probe).resolves.toBe("light");
    expect(writes).toEqual(["\x1b]11;?\x07"]);
    expect(seen).toEqual(["light"]);
    expect(redraws).toBe(1);
    expect(input.listenerCount()).toBe(0);
    expect(resolveTerminalPolarity("system", { env: {}, platform: "linux" })).toBe("light");
    expect(resolveTerminalBackgroundHex("light")).toBe("#ffffff");
  });

  test("OSC 11 probe resolves null immediately in headless or test environments", async () => {
    const input = new FakeOsc11Input();
    const writes: string[] = [];
    const output = { isTTY: true, write: (chunk: string) => writes.push(chunk) };
    await expect(
      probeTerminalBackgroundOsc11({ input, output, env: { NODE_ENV: "test" }, timeoutMs: 5 }),
    ).resolves.toBeNull();
    expect(writes).toEqual([]);

    output.isTTY = false;
    await expect(
      probeTerminalBackgroundOsc11({ input, output, env: { NODE_ENV: "production" }, timeoutMs: 5 }),
    ).resolves.toBeNull();
    expect(writes).toEqual([]);
  });

  test("adapts dark syntax palette entries to crisp light-terminal ink colors", () => {
    expect(adaptSyntaxHexForPolarity("#ff7b72", "light")).toBe("#cf222e");
    expect(adaptSyntaxHexForPolarity("#79c0ff", "light")).toBe("#0550ae");
    expect(adaptSyntaxHexForPolarity("#ffa657", "light")).toBe("#953800");
    expect(adaptSyntaxHexForPolarity("#a5d6ff", "light")).toBe("#0a3069");
    expect(adaptSyntaxHexForPolarity("#8b949e", "light")).toBe("#57606a");
    expect(adaptSyntaxHexForPolarity("#ff7b72", "dark")).toBe("#ff7b72");
    const adaptedWhite = adaptSyntaxHexForPolarity("#ffffff", "light");
    expect(adaptedWhite).toMatch(/^#[0-9a-f]{6}$/);
    expect(adaptedWhite).not.toBe("#ffffff");
  });

  test("creates opaque elevated surfaces for both polarities while leaving root backgrounds transparent", () => {
    const styles = createStyles();
    const host = { styles };
    const light = createT3Styles(host, "light");
    const dark = createT3Styles(host, "dark");

    expect(light.polarity).toBe("light");
    expect(dark.polarity).toBe("dark");
    expect(styles.backgrounds[light.background]).toBe(-1);
    expect(styles.backgrounds[light.pane]).toBe(-1);
    expect(styles.backgrounds[dark.background]).toBe(-1);
    expect(styles.backgrounds[dark.pane]).toBe(-1);

    expect(styles.backgrounds[light.modalFrame]).toBe(rgbValue("#f4f5f7"));
    expect(styles.foregrounds[light.modalFrame]).toBe(rgbValue("#1f2328"));
    expect(styles.backgrounds[light.popoverSelected]).toBe(rgbValue("#dbeafe"));
    expect(styles.backgrounds[light.codeBlockBg]).toBe(rgbValue("#f6f8fa"));
    expect(styles.backgrounds[light.codeBlockHeader]).toBe(rgbValue("#eaeef2"));
    expect(styles.backgrounds[light.pillSurface]).toBe(rgbValue("#e8ecf0"));

    expect(styles.backgrounds[dark.modalFrame]).toBe(rgbValue("#1c1f26"));
    expect(styles.foregrounds[dark.modalFrame]).toBe(rgbValue("#e6edf3"));
    expect(styles.backgrounds[dark.popoverSelected]).toBe(rgbValue("#2d4a7a"));
    expect(styles.backgrounds[dark.codeBlockBg]).toBe(rgbValue("#161920"));
    expect(styles.backgrounds[dark.codeBlockHeader]).toBe(rgbValue("#222732"));
    expect(styles.backgrounds[dark.pillSurface]).toBe(rgbValue("#262b36"));
  });
});
