import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveTuiConfigDir } from "./index.ts";
import { setActiveUiIconStyle, type UiIconStyle } from "../ui/icons.ts";

export type TerminalPolarity = "light" | "dark";
export type T3ThemeMode = TerminalPolarity | "system";
export type T3ThemeModeInput = T3ThemeMode | { readonly theme?: unknown } | null | undefined;

export interface TerminalPolarityDetectionOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: string;
  readonly readMacOSInterfaceStyle?: () => string | null;
}

export interface Osc11InputStream {
  readonly isTTY?: boolean;
  on(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
  removeListener(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
}

export interface Osc11OutputStream {
  readonly isTTY?: boolean;
  write(chunk: string): unknown;
}

export interface Osc11ProbeOptions {
  readonly input?: Osc11InputStream;
  readonly output?: Osc11OutputStream;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly onPolarity?: (polarity: TerminalPolarity) => void;
  readonly redraw?: () => void;
}

let cachedMacOSInterfaceStyle: string | null | undefined;
let activeTerminalPolarity: TerminalPolarity | null = null;
let activeTerminalBackgroundHex: `#${string}` | null = null;

function normalizeThemeMode(value: unknown): T3ThemeMode | null {
  return value === "light" || value === "dark" || value === "system" ? value : null;
}

export function resolveT3ThemeMode(
  clientSettings?: { readonly theme?: unknown } | null,
  env: NodeJS.ProcessEnv = process.env,
): T3ThemeMode {
  return normalizeThemeMode(env.T3_TUI_THEME) ?? normalizeThemeMode(clientSettings?.theme) ?? "system";
}

function modeFromInput(input: T3ThemeModeInput, env: NodeJS.ProcessEnv): T3ThemeMode {
  if (input === "light" || input === "dark") return input;
  return resolveT3ThemeMode(typeof input === "object" ? input : null, env);
}

export function polarityFromColorFgBg(value: string | undefined): TerminalPolarity | null {
  if (!value) return null;
  const parts = value.trim().split(";");
  const last = parts[parts.length - 1];
  if (!last || !/^\d{1,2}$/.test(last)) return null;
  const index = Number.parseInt(last, 10);
  if (index === 7 || index === 15) return "light";
  if ((index >= 0 && index <= 6) || index === 8) return "dark";
  return null;
}

function readMacOSInterfaceStyle(): string | null {
  try {
    return execFileSync("defaults", ["read", "-g", "AppleInterfaceStyle"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

export function polarityFromMacOSInterfaceStyle(style: string | null): TerminalPolarity | null {
  if (style === null) return "light";
  return /dark/i.test(style) ? "dark" : "light";
}

export function detectTerminalPolaritySync(options: TerminalPolarityDetectionOptions = {}): TerminalPolarity {
  const env = options.env ?? process.env;
  const colorFgBg = polarityFromColorFgBg(env.COLORFGBG);
  if (colorFgBg) return colorFgBg;

  const platform = options.platform ?? process.platform;
  if (platform === "darwin") {
    let style: string | null;
    if (options.readMacOSInterfaceStyle) {
      style = options.readMacOSInterfaceStyle();
    } else {
      if (cachedMacOSInterfaceStyle === undefined) cachedMacOSInterfaceStyle = readMacOSInterfaceStyle();
      style = cachedMacOSInterfaceStyle;
    }
    const macOS = polarityFromMacOSInterfaceStyle(style);
    if (macOS) return macOS;
  }
  return "dark";
}

export function setActiveTerminalPolarity(polarity: TerminalPolarity | null): void {
  activeTerminalPolarity = polarity;
}

export function resolveTerminalPolarity(
  input: T3ThemeModeInput = undefined,
  options: TerminalPolarityDetectionOptions = {},
): TerminalPolarity {
  const mode = modeFromInput(input, options.env ?? process.env);
  if (mode !== "system") return mode;
  return activeTerminalPolarity ?? detectTerminalPolaritySync(options);
}

export function getActiveTerminalPolarity(
  input: T3ThemeModeInput = undefined,
  options: TerminalPolarityDetectionOptions = {},
): TerminalPolarity {
  return resolveTerminalPolarity(input, options);
}

function normalizeHex(hex: string): `#${string}` | null {
  const short = /^#([0-9a-f]{3})$/i.exec(hex);
  if (short?.[1]) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase() as `#${string}`;
  }
  const long = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex);
  return long?.[1] ? (`#${long[1].toLowerCase()}` as `#${string}`) : null;
}

const LIGHT_SYNTAX_COLORS: Readonly<Record<string, `#${string}`>> = {
  "#ff7b72": "#cf222e",
  "#79c0ff": "#0550ae",
  "#ffa657": "#953800",
  "#a5d6ff": "#0a3069",
  "#8b949e": "#57606a",
  "#d2a8ff": "#8250df",
  "#7ee787": "#1a7f37",
  "#ffa198": "#cf222e",
  "#c9d1d9": "#1f2328",
};

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function rgbChannels(hex: string): readonly [number, number, number] | null {
  const normalized = normalizeHex(hex);
  if (!normalized) return null;
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

function contrastOnLightCode(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map(channelLuminance) as [number, number, number];
  return (0.69 + 0.05) / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

function readableOnLightCode(hex: `#${string}`, minContrast = 4.5): `#${string}` {
  const initial = rgbChannels(hex);
  if (!initial) return hex;
  let rgb: [number, number, number] = [...initial];
  if (contrastOnLightCode(rgb) >= minContrast) return hex;
  let iterations = 0;
  while (contrastOnLightCode(rgb) < minContrast && iterations < 80) {
    rgb = rgb.map((channel) => Math.floor(channel * 0.96)) as [number, number, number];
    iterations += 1;
  }
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}` as `#${string}`;
}

export function adaptSyntaxHexForPolarity(hex: string, polarity: TerminalPolarity): string {
  const normalized = normalizeHex(hex);
  if (!normalized) return hex;
  if (polarity === "dark") return normalized;
  return LIGHT_SYNTAX_COLORS[normalized] ?? readableOnLightCode(normalized);
}

function componentLuminance(text: string): number {
  const digits = Math.max(1, text.length);
  const maximum = 16 ** digits - 1;
  return Number.parseInt(text, 16) / maximum;
}

function linearChannel(value: number): number {
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function osc11Match(response: string): RegExpExecArray | null {
  return /rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i.exec(response);
}

export function polarityFromOsc11Rgb(response: string): TerminalPolarity | null {
  const match = osc11Match(response);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const r = linearChannel(componentLuminance(match[1]));
  const g = linearChannel(componentLuminance(match[2]));
  const b = linearChannel(componentLuminance(match[3]));
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.5 ? "light" : "dark";
}

function component8(text: string): number {
  const digits = Math.max(1, text.length);
  const maximum = 16 ** digits - 1;
  return Math.max(0, Math.min(255, Math.round((Number.parseInt(text, 16) / maximum) * 255)));
}

/** The exact background color an OSC 11 response reports, as `#rrggbb` when it can be read. */
export function terminalBackgroundHexFromOsc11Rgb(response: string): `#${string}` | null {
  const match = osc11Match(response);
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const hex = [match[1], match[2], match[3]]
    .map((component) => component8(component).toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}` as `#${string}`;
}

/** Test and startup hook for the terminal background learned through OSC 11. */
export function setActiveTerminalBackgroundHex(hex: `#${string}` | null): void {
  activeTerminalBackgroundHex = hex;
}

/** The terminal's own background if OSC 11 answered; otherwise the polarity's conservative fallback. */
export function resolveTerminalBackgroundHex(polarity: TerminalPolarity): `#${string}` {
  return activeTerminalBackgroundHex ?? (polarity === "light" ? "#ffffff" : "#18181b");
}

function isTestEnvironment(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV === "test" || env.BUN_TEST === "1" || env.VITEST === "true" || env.T3_TUI_TEST === "1";
}

export function probeTerminalBackgroundOsc11(options: Osc11ProbeOptions = {}): Promise<TerminalPolarity | null> {
  const env = options.env ?? process.env;
  const input = options.input ?? (process.stdin as Osc11InputStream);
  const output = options.output ?? (process.stdout as Osc11OutputStream);
  const timeoutMs = Math.max(1, options.timeoutMs ?? 60);

  if (
    isTestEnvironment(env) ||
    input.isTTY !== true ||
    output.isTTY !== true ||
    env.TERM === "dumb" ||
    typeof output.write !== "function" ||
    typeof input.on !== "function" ||
    typeof input.removeListener !== "function"
  ) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let buffer = "";
    let settled = false;
    const decoder = new TextDecoder();
    const cleanup = () => {
      clearTimeout(timer);
      input.removeListener("data", onData);
    };
    const settle = (polarity: TerminalPolarity | null, backgroundHex: `#${string}` | null = null) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (polarity) {
        activeTerminalPolarity = polarity;
        if (backgroundHex !== null) activeTerminalBackgroundHex = backgroundHex;
        options.onPolarity?.(polarity);
        options.redraw?.();
      }
      resolve(polarity);
    };
    const onData = (chunk: string | Uint8Array) => {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      if (buffer.length > 4096) buffer = buffer.slice(-1024);
      const polarity = polarityFromOsc11Rgb(buffer);
      if (polarity) settle(polarity, terminalBackgroundHexFromOsc11Rgb(buffer));
    };
    const timer = setTimeout(() => settle(null), timeoutMs);
    (timer as { unref?: () => void }).unref?.();

    input.on("data", onData);
    try {
      output.write("\x1b]11;?\x07");
    } catch {
      settle(null);
    }
  });
}

function tuiIconStylePath(env: NodeJS.ProcessEnv): string {
  return join(resolveTuiConfigDir(env), "icon-style.json");
}

/** Saved Icon Style from the TUI config dir (never `~/.t3/userdata`); `null` when nothing was saved yet. */
export function loadPersistedTuiIconStyle(env: NodeJS.ProcessEnv = process.env): UiIconStyle | null {
  try {
    const parsed = JSON.parse(readFileSync(tuiIconStylePath(env), "utf8")) as { readonly style?: unknown };
    return parsed.style === "nerd" || parsed.style === "unicode" ? parsed.style : null;
  } catch {
    return null;
  }
}

export function savePersistedTuiIconStyle(style: UiIconStyle, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const path = tuiIconStylePath(env);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify({ style }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {}
}

/** Load the saved Icon Style (if any) and make it the live style; the single startup/first-use hook. */
export function applyPersistedTuiIconStyle(env: NodeJS.ProcessEnv = process.env): UiIconStyle | null {
  const style = loadPersistedTuiIconStyle(env);
  if (style !== null) setActiveUiIconStyle(style);
  return style;
}
