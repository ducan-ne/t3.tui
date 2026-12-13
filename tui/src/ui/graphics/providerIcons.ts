import { createImage, drawImage, text, type Color, type Frame, type Image, type Rect } from "tui";
import { resolveTerminalCellAspectRatio } from "../../platform/liveTtyOutput.ts";
import {
  BRAND_ICON_SIZE,
  compositeOntoSurface,
  surfaceBgCacheKey,
  renderBrandIcon,
  type BrandIconKind,
  type IconPalette,
} from "./brandAssets.ts";
import { resolveTerminalPolarity } from "../../platform/terminalTheme.ts";
import { applyImageSurfaceBg, cellAspectCacheKey, ICON_COLUMNS, LruCache, padSquareRgbaForSlot } from "./iconSlot.ts";

export type ProviderIconKind = BrandIconKind;
export type ProviderIconPolarity = "light" | "dark";

export interface ProviderIconIdentity {
  readonly driver?: string;
  readonly acpRegistryAgentId?: string;
  readonly provider?: string;
  readonly instanceId?: string;
  readonly model?: string;
  readonly label?: string;
  readonly providerLabel?: string;
  readonly accentColor?: string;
  readonly iconUrl?: string;
}

export type ProviderIconInput = string | ProviderIconIdentity;

const LIGHT = "#0f0f0f";
const DARK = "#f5f5f5";

function palette(accent: string, secondary: string, highlight: string, shadow: string): IconPalette {
  return { accent, secondary, highlight, shadow };
}

const PROVIDER_PALETTES: Record<ProviderIconKind, Record<ProviderIconPolarity, IconPalette>> = {
  claude: {
    dark: palette("#e0805f", "#f0a582", "#ffd0b8", "#934326"),
    light: palette("#d97757", "#df7d58", "#f2ae8e", "#84381f"),
  },
  codex: {
    dark: palette("#22c39a", "#5eead4", "#b8fff4", "#0f766e"),
    light: palette("#10a37f", "#14b8a6", "#5eead4", "#115e59"),
  },
  gemini: {
    dark: palette("#4285f4", "#9b72cb", "#dbeafe", "#4c1d95"),
    light: palette("#4285f4", "#9b72cb", "#93c5fd", "#4c1d95"),
  },
  antigravity: {
    dark: palette("#7db4f0", "#5b87bf", "#d7e9ff", "#2d557f"),
    light: palette("#3f78b5", "#5b87bf", "#a9cff2", "#284e76"),
  },
  cursor: {
    dark: palette(DARK, "#94a3b8", "#f8fafc", "#475569"),
    light: palette(LIGHT, "#475569", "#cbd5e1", "#334155"),
  },
  copilot: {
    dark: palette("#818cf8", "#a5b4fc", "#e0e7ff", "#4338ca"),
    light: palette("#4f46e5", "#6366f1", "#c7d2fe", "#3730a3"),
  },
  devin: {
    dark: palette("#34d399", "#6ee7b7", "#d1fae5", "#047857"),
    light: palette("#059669", "#10b981", "#6ee7b7", "#065f46"),
  },
  openrouter: {
    dark: palette(DARK, "#c9d1d9", "#ffffff", "#57606a"),
    light: palette("#03080a", "#24292f", "#57606a", "#6e7781"),
  },
  ollama: {
    dark: palette(DARK, "#c9d1d9", "#ffffff", "#57606a"),
    light: palette(LIGHT, "#57606a", "#8c959f", "#24292f"),
  },
  kiro: {
    dark: palette("#9046ff", "#b986ff", "#ffffff", "#6d28d9"),
    light: palette("#9046ff", "#a855f7", "#ffffff", "#6d28d9"),
  },
  trae: {
    dark: palette(DARK, "#a3a3a3", "#ffffff", "#525252"),
    light: palette(LIGHT, "#525252", "#737373", "#171717"),
  },
  pi: {
    dark: palette(DARK, "#c4c4c4", "#ffffff", "#5f5f5f"),
    light: palette(LIGHT, "#3f3f3f", "#6b6b6b", "#000000"),
  },
  opencode: {
    dark: palette("#f1ecec", "#8f8a8a", "#ffffff", "#4b4646"),
    light: palette("#211e1e", "#595454", "#817b7b", "#cfcecd"),
  },
  muse: {
    dark: palette("#c084fc", "#e879f9", "#fae8ff", "#7e22ce"),
    light: palette("#9333ea", "#c026d3", "#f3e8ff", "#6b21a8"),
  },
  acp: {
    dark: palette("#38bdf8", "#818cf8", "#e0f2fe", "#0369a1"),
    light: palette("#0284c7", "#4f46e5", "#bae6fd", "#075985"),
  },
  generic: {
    dark: palette("#94a3b8", "#cbd5e1", "#e2e8f0", "#475569"),
    light: palette("#64748b", "#94a3b8", "#cbd5e1", "#334155"),
  },
};

const FALLBACK_GLYPHS: Record<ProviderIconKind, { readonly glyph: string; readonly fg: `#${string}` }> = {
  claude: { glyph: "A", fg: "#d97757" },
  codex: { glyph: "O", fg: "#10a37f" },
  gemini: { glyph: "G", fg: "#4285f4" },
  antigravity: { glyph: "A", fg: "#5b87bf" },
  cursor: { glyph: "C", fg: "#94a3b8" },
  copilot: { glyph: "P", fg: "#6366f1" },
  devin: { glyph: "D", fg: "#10b981" },
  openrouter: { glyph: "R", fg: "#94a3b8" },
  ollama: { glyph: "O", fg: "#94a3b8" },
  kiro: { glyph: "K", fg: "#9046ff" },
  trae: { glyph: "T", fg: "#94a3b8" },
  pi: { glyph: "π", fg: "#94a3b8" },
  opencode: { glyph: "<", fg: "#94a3b8" },
  muse: { glyph: "M", fg: "#c084fc" },
  acp: { glyph: "A", fg: "#38bdf8" },
  generic: { glyph: "*", fg: "#94a3b8" },
};

function normalized(value: string | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

/** `pi`, `pi-acp`, and `pi-coding-agent` are the Pi agent; `pi-hole` and friends are not. */
function isPiText(value: string): boolean {
  const tokens = value.split(/[\s/_-]+/).filter(Boolean);
  if (tokens[0] === "pi" && (tokens.length === 1 || tokens[1] === "acp" || (tokens[1] === "coding" && tokens[2] === "agent"))) {
    return true;
  }
  return tokens.some((token, index) => token === "pi" && tokens[index + 1] === "acp");
}

function kindFromText(value: string): ProviderIconKind | null {
  if (!value) return null;
  if (/claude|anthropic/.test(value)) return "claude";
  // Hosts that proxy other vendors' models must win over the vendor-name checks below.
  if (/ollama/.test(value)) return "ollama";
  if (/openrouter/.test(value)) return "openrouter";
  if (/codex|openai|gpt|chatgpt|\bo[134](?:[.-]|\b)/.test(value)) return "codex";
  if (/antigravity/.test(value)) return "antigravity";
  if (/gemini|google|bard/.test(value)) return "gemini";
  if (/copilot|github/.test(value)) return "copilot";
  if (/cursor|grok-build/.test(value)) return "cursor";
  if (/devin|cognition|\bswe\b/.test(value)) return "devin";
  if (/kiro/.test(value)) return "kiro";
  if (/trae/.test(value)) return "trae";
  if (isPiText(value)) return "pi";
  if (/opencode|open-code/.test(value)) return "opencode";
  if (/\bmuse\b/.test(value)) return "muse";
  if (/\bacp\b/.test(value)) return "acp";
  return null;
}

function kindFromDriver(driver: string): ProviderIconKind | null {
  const exact = normalized(driver).replaceAll("-", "").replaceAll("_", "");
  if (exact === "claudeagent" || exact === "anthropic") return "claude";
  if (exact === "codex" || exact === "openai" || exact === "openaicompatible") return "codex";
  if (exact === "antigravity" || exact === "gemini" || exact === "google") return "antigravity";
  if (exact === "cursor") return "cursor";
  if (exact === "copilot" || exact === "githubcopilot") return "copilot";
  if (exact === "devin") return "devin";
  if (exact === "openrouter") return "openrouter";
  if (exact === "ollama") return "ollama";
  if (exact === "kiro") return "kiro";
  if (exact === "trae") return "trae";
  if (exact === "pi") return "pi";
  if (exact === "opencode") return "opencode";
  if (exact === "muse") return "muse";
  if (exact === "acp" || exact === "acpregistry") return "acp";
  return null;
}

/** Resolves structured provider metadata before falling back to legacy instance/model text. */
export function resolveProviderIconKind(input: ProviderIconInput): ProviderIconKind {
  if (typeof input === "string") return kindFromText(normalized(input)) ?? "generic";
  const driver = normalized(input.driver);
  if (driver === "acpregistry") {
    const agent = kindFromText(normalized(input.acpRegistryAgentId));
    if (agent) return agent;
    const official = kindFromText(normalized(input.iconUrl));
    if (official) return official;
  }
  const byDriver = kindFromDriver(input.driver ?? "");
  if (byDriver) return byDriver;
  for (const value of [input.acpRegistryAgentId, input.provider, input.instanceId, input.model, input.providerLabel, input.label]) {
    const resolved = kindFromText(normalized(value));
    if (resolved) return resolved;
  }
  return "generic";
}

function renderedProviderPixels(
  kind: ProviderIconKind,
  polarity: ProviderIconPolarity,
  accentColor?: string,
  surfaceBg?: string | number,
  cellAspectRatio = resolveTerminalCellAspectRatio(),
): { readonly width: number; readonly height: number; readonly pixels: Uint8Array } {
  const padded = padSquareRgbaForSlot(
    renderBrandIcon(kind, paletteFor(kind, polarity, accentColor), BRAND_ICON_SIZE),
    BRAND_ICON_SIZE,
    cellAspectRatio,
    ICON_COLUMNS,
    1,
  );
  return {
    width: padded.width,
    height: padded.height,
    pixels: compositeOntoSurface(padded.rgba, surfaceBg, polarity),
  };
}

/** Strict `#rgb` / `#rrggbb` accent, normalized to lowercase `#rrggbb`; anything else is rejected. */
function normalizeAccent(accentColor: string | undefined): `#${string}` | null {
  const value = accentColor?.trim().toLowerCase();
  if (value === undefined) return null;
  if (/^#[0-9a-f]{6}$/.test(value)) return value as `#${string}`;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(value);
  return short ? (`#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` as `#${string}`) : null;
}

function paletteFor(
  kind: ProviderIconKind,
  polarity: ProviderIconPolarity,
  accentColor?: string,
): IconPalette {
  const base = PROVIDER_PALETTES[kind][polarity];
  const accent = kind === "generic" ? normalizeAccent(accentColor) : null;
  if (accent === null) return base;
  return {
    accent,
    secondary: accent,
    highlight: polarity === "light" ? "#ffffff" : "#f8fafc",
    shadow: accent,
  };
}

const providerImageCache = new LruCache<Image>();

export function getProviderIconImage(
  kind: ProviderIconKind,
  polarity: ProviderIconPolarity = "dark",
  accentColor?: string,
): Image {
  const key = `${kind}:${polarity}:${accentColor ?? ""}`;
  return (
    providerImageCache.get(key) ??
    providerImageCache.set(
      key,
      createImage(renderBrandIcon(kind, paletteFor(kind, polarity, accentColor), BRAND_ICON_SIZE), BRAND_ICON_SIZE, BRAND_ICON_SIZE),
    )
  );
}

export function getProviderIconGlyph(kind: ProviderIconKind, accentColor?: string): { glyph: string; fg: `#${string}` } {
  const fallback = FALLBACK_GLYPHS[kind];
  return { glyph: fallback.glyph, fg: (kind === "generic" ? normalizeAccent(accentColor) : null) ?? fallback.fg };
}

export interface DrawProviderIconOptions {
  readonly polarity?: ProviderIconPolarity;
  readonly preferPixelImage?: boolean;
  readonly surfaceBg?: Color;
}

const providerFrameImageCache = new WeakMap<Frame, LruCache<Image>>();

function identityAccent(input: ProviderIconInput): string | undefined {
  return typeof input === "string" ? undefined : input.accentColor;
}

function getProviderIconImageForFrame(
  frame: Frame,
  kind: ProviderIconKind,
  polarity: ProviderIconPolarity,
  accentColor?: string,
  surfaceBg?: string | number,
): Image {
  let cache = providerFrameImageCache.get(frame);
  if (!cache) {
    cache = new LruCache<Image>();
    providerFrameImageCache.set(frame, cache);
  }
  const cellAspectRatio = resolveTerminalCellAspectRatio();
  const key = `${kind}:${polarity}:${accentColor ?? ""}:${surfaceBgCacheKey(surfaceBg, polarity)}:${cellAspectCacheKey(cellAspectRatio)}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const rendered = renderedProviderPixels(kind, polarity, accentColor, surfaceBg, cellAspectRatio);
  return cache.set(key, createImage(rendered.pixels, rendered.width, rendered.height));
}

/**
 * Draws a 32×32 RGBA brand icon through Kitty graphics in a two-cell slot. Without Kitty graphics
 * (or in a one-cell slot) it draws the provider's crisp colored monogram on `surfaceBg` instead of a
 * muddy half-block approximation. The returned width is the slot width, so labels stay aligned.
 */
export function drawProviderIcon(
  frame: Frame,
  rect: Rect,
  providerOrModel: ProviderIconInput,
  options: DrawProviderIconOptions = {},
): number {
  if (rect.columns <= 0 || rect.rows <= 0) return 0;
  const kind = resolveProviderIconKind(providerOrModel);
  const columns = options.preferPixelImage !== false && rect.columns >= ICON_COLUMNS ? ICON_COLUMNS : 1;
  const slot: Rect = { x: rect.x, y: rect.y, columns, rows: 1 };
  const polarity = options.polarity ?? resolveTerminalPolarity();
  if (columns === ICON_COLUMNS && frame.graphics) {
    drawImage(
      frame,
      slot,
      getProviderIconImageForFrame(frame, kind, polarity, identityAccent(providerOrModel), options.surfaceBg),
    );
    applyImageSurfaceBg(frame, slot, options.surfaceBg, polarity);
    return columns;
  }

  const fallback = getProviderIconGlyph(kind, identityAccent(providerOrModel));
  const style = { fg: fallback.fg, bold: true, ...(options.surfaceBg === undefined ? {} : { bg: options.surfaceBg }) };
  text(frame, slot.x, slot.y, columns === ICON_COLUMNS ? `${fallback.glyph} ` : fallback.glyph, style, slot);
  return columns;
}

export function resetProviderIconCache(frame?: Frame): void {
  providerImageCache.clear();
  if (frame) providerFrameImageCache.delete(frame);
}
