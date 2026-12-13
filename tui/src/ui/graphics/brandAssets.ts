import { resolveTerminalBackgroundHex } from "../../platform/terminalTheme.ts";

export const BRAND_ICON_SIZE = 32;
const SAMPLES = 4;
const TAU = Math.PI * 2;

export type IconPolarity = "light" | "dark";
export type Rgb = readonly [number, number, number];
export type Contains = (x: number, y: number) => boolean;

export interface IconPalette {
  readonly accent: string;
  readonly secondary: string;
  readonly highlight: string;
  readonly shadow: string;
}

export function hexChannels(hex: string): Rgb {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const normalized = clean.length === 3
    ? clean.split("").map((part) => part + part).join("")
    : clean.padEnd(6, "0").slice(0, 6);
  return [
    Number.parseInt(normalized.slice(0, 2), 16) || 0,
    Number.parseInt(normalized.slice(2, 4), 16) || 0,
    Number.parseInt(normalized.slice(4, 6), 16) || 0,
  ];
}

export function createPixels(size = BRAND_ICON_SIZE): Uint8Array {
  return new Uint8Array(size * size * 4);
}

/** Strict `#rrggbb` check shared by every icon surface helper. */
export function isHexColor6(value: unknown): value is `#${string}` {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

/** Resolves an opaque `#rrggbb` surface background. `"default"` follows the terminal background probed through OSC 11 before the polarity fallback. */
export function resolveSurfaceBgHex(surfaceBg: string | number | undefined, polarity: IconPolarity = "dark"): `#${string}` {
  if (isHexColor6(surfaceBg)) return surfaceBg.toLowerCase() as `#${string}`;
  if (surfaceBg === undefined || surfaceBg === "default") return resolveTerminalBackgroundHex(polarity);
  return polarity === "light" ? "#ffffff" : "#18181b";
}

/** Cache keys must use the resolved opaque color: `undefined` changes with polarity and the OSC 11 probe. */
export function surfaceBgCacheKey(surfaceBg: string | number | undefined, polarity: IconPolarity = "dark"): `#${string}` {
  return resolveSurfaceBgHex(surfaceBg, polarity);
}

/** Flattens RGBA pixels onto an opaque `#rrggbb` surface so Kitty images never show terminal-default cutouts. */
export function compositeOntoSurface(
  pixels: Uint8Array,
  surfaceBg: string | number | undefined,
  polarity?: IconPolarity,
): Uint8Array {
  const bgHex = resolveSurfaceBgHex(surfaceBg, polarity);
  const bg = hexChannels(bgHex);
  const out = new Uint8Array(pixels);
  for (let at = 0; at < out.length; at += 4) {
    const alpha = (out[at + 3] ?? 0) / 255;
    for (let channel = 0; channel < 3; channel += 1) {
      out[at + channel] = Math.round((out[at + channel] ?? 0) * alpha + (bg[channel] ?? 0) * (1 - alpha));
    }
    out[at + 3] = 255;
  }
  return out;
}

export function blendPixel(
  pixels: Uint8Array,
  x: number,
  y: number,
  color: Rgb,
  alpha: number,
  size = BRAND_ICON_SIZE,
): void {
  if (alpha <= 0 || x < 0 || y < 0 || x >= size || y >= size) return;
  const at = (y * size + x) * 4;
  const sourceAlpha = Math.min(1, alpha);
  const destinationAlpha = (pixels[at + 3] ?? 0) / 255;
  const outAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
  if (outAlpha <= 0) return;
  for (let channel = 0; channel < 3; channel += 1) {
    const source = color[channel] ?? 0;
    const destination = pixels[at + channel] ?? 0;
    pixels[at + channel] = Math.round(
      (source * sourceAlpha + destination * destinationAlpha * (1 - sourceAlpha)) / outAlpha,
    );
  }
  pixels[at + 3] = Math.round(outAlpha * 255);
}

function coverage16(contains: Contains, x: number, y: number, size: number): number {
  let inside = 0;
  const scale = 16 / size;
  for (let sampleY = 0; sampleY < SAMPLES; sampleY += 1) {
    for (let sampleX = 0; sampleX < SAMPLES; sampleX += 1) {
      const px = (x + (sampleX + 0.5) / SAMPLES) * scale;
      const py = (y + (sampleY + 0.5) / SAMPLES) * scale;
      if (contains(px, py)) inside += 1;
    }
  }
  return inside / (SAMPLES * SAMPLES);
}

/** Paints a vector shape authored in a 16×16 coordinate system into a 32×32 RGBA bitmap. */
export function paintShape16(
  pixels: Uint8Array,
  contains: Contains,
  hex: string,
  opacity = 1,
  size = BRAND_ICON_SIZE,
): void {
  const color = hexChannels(hex);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const amount = coverage16(contains, x, y, size) * opacity;
      if (amount > 0) blendPixel(pixels, x, y, color, amount, size);
    }
  }
}

export function eraseShape16(pixels: Uint8Array, contains: Contains, size = BRAND_ICON_SIZE): void {
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const amount = coverage16(contains, x, y, size);
      if (amount <= 0) continue;
      const at = (y * size + x) * 4;
      pixels[at + 3] = Math.round((pixels[at + 3] ?? 0) * (1 - amount));
    }
  }
}

export function circle(cx: number, cy: number, radius: number): Contains {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };
}

export function roundedRect(x0: number, y0: number, width: number, height: number, radius: number): Contains {
  return (x, y) => {
    if (x < x0 || y < y0 || x > x0 + width || y > y0 + height) return false;
    const innerX0 = x0 + radius;
    const innerX1 = x0 + width - radius;
    const innerY0 = y0 + radius;
    const innerY1 = y0 + height - radius;
    if ((x >= innerX0 && x <= innerX1) || (y >= innerY0 && y <= innerY1)) return true;
    const cx = Math.max(innerX0, Math.min(x, innerX1));
    const cy = Math.max(innerY0, Math.min(y, innerY1));
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };
}

export function polygon(points: readonly (readonly [number, number])[]): Contains {
  return (x, y) => {
    let inside = false;
    for (let index = 0; index < points.length; index += 1) {
      const first = points[index];
      const second = points[(index + 1) % points.length];
      if (!first || !second) continue;
      const [x1, y1] = first;
      const [x2, y2] = second;
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside;
    }
    return inside;
  };
}

export function line(x1: number, y1: number, x2: number, y2: number, thickness: number): Contains {
  const radius = thickness / 2;
  const lengthSquared = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  return (x, y) => {
    if (lengthSquared === 0) return circle(x1, y1, radius)(x, y);
    const t = Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / lengthSquared));
    const px = x1 + t * (x2 - x1);
    const py = y1 + t * (y2 - y1);
    return circle(px, py, radius)(x, y);
  };
}

export function arc(cx: number, cy: number, radius: number, thickness: number, start: number, sweep: number): Contains {
  const half = thickness / 2;
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(distance - radius) > half) return false;
    const angle = Math.atan2(dy, dx);
    const relative = (angle - start + TAU * 2) % TAU;
    return relative <= sweep;
  };
}

export function polar(cx: number, cy: number, angle: number, radius: number): readonly [number, number] {
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

function sparkle(cx: number, cy: number, radius: number, waist = 0.28): Contains {
  const inner = radius * waist;
  return polygon([
    [cx, cy - radius],
    [cx + inner, cy - inner],
    [cx + radius, cy],
    [cx + inner, cy + inner],
    [cx, cy + radius],
    [cx - inner, cy + inner],
    [cx - radius, cy],
    [cx - inner, cy - inner],
  ]);
}

function renderClaude(pixels: Uint8Array, p: IconPalette): void {
  // Anthropic's radiating starburst: long cardinal/diagonal petals around a compact core.
  for (let index = 0; index < 12; index += 1) {
    const angle = -Math.PI / 2 + (index * TAU) / 12;
    const long = index % 2 === 0;
    const [x1, y1] = polar(8, 8, angle, long ? 1.85 : 2.45);
    const [x2, y2] = polar(8, 8, angle, long ? 7.35 : 6.15);
    paintShape16(pixels, line(x1, y1, x2, y2, long ? 1.15 : 0.9), long ? p.accent : p.secondary);
  }
  paintShape16(pixels, circle(8, 8, 2.1), p.accent);
  paintShape16(pixels, circle(7.35, 7.3, 0.78), p.highlight, 0.8);
}

function renderCodex(pixels: Uint8Array, p: IconPalette): void {
  // OpenAI/Codex hex knot: three interlocking rounded arcs with terminal lobes.
  const radius = 4.5;
  for (let index = 0; index < 3; index += 1) {
    const start = -Math.PI / 2 + (index * TAU) / 3;
    const color = index === 1 ? p.secondary : p.accent;
    paintShape16(pixels, arc(8, 8, radius, 1.42, start, Math.PI * 1.34), color);
    const [endX, endY] = polar(8, 8, start + Math.PI * 1.34, radius);
    paintShape16(pixels, circle(endX, endY, 0.95), index === 2 ? p.highlight : color);
  }
  paintShape16(pixels, circle(8, 8, 1.0), p.shadow, 0.9);
}

function renderGemini(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, sparkle(8, 8, 6.7, 0.22), p.accent);
  paintShape16(
    pixels,
    polygon([
      [8, 1.4], [9.45, 6.55], [8, 8], [6.55, 6.55],
    ]),
    p.highlight,
    0.38,
  );
  paintShape16(
    pixels,
    polygon([
      [8, 8], [9.45, 9.45], [8, 14.6], [10.9, 10.9],
    ]),
    p.secondary,
    0.72,
  );
  paintShape16(pixels, sparkle(12.3, 3.7, 1.75, 0.3), p.highlight, 0.95);
}

function renderCursor(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, polygon([[8, 1.25], [13.35, 4.05], [8, 6.9], [2.65, 4.05]]), p.highlight);
  paintShape16(pixels, polygon([[2.65, 4.05], [8, 6.9], [8, 13.35], [2.65, 10.5]]), p.secondary);
  paintShape16(pixels, polygon([[8, 6.9], [13.35, 4.05], [13.35, 10.5], [8, 13.35]]), p.shadow);
  paintShape16(pixels, line(8, 6.9, 8, 13.35, 0.48), p.accent, 0.78);
}

function renderCopilot(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, roundedRect(2.0, 4.35, 12, 7.3, 3.45), p.accent);
  eraseShape16(pixels, circle(5.8, 8.05, 1.35));
  eraseShape16(pixels, circle(10.2, 8.05, 1.35));
  paintShape16(pixels, line(4.2, 5.75, 11.8, 5.75, 0.72), p.highlight, 0.42);
  paintShape16(pixels, circle(5.8, 8.05, 0.42), p.highlight, 0.82);
  paintShape16(pixels, circle(10.2, 8.05, 0.42), p.highlight, 0.82);
}

function renderDevin(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, line(3.7, 2.55, 9.0, 8.0, 1.82), p.accent);
  paintShape16(pixels, line(9.0, 8.0, 3.7, 13.45, 1.82), p.accent);
  paintShape16(pixels, line(8.0, 4.25, 12.45, 8.0, 1.42), p.secondary);
  paintShape16(pixels, line(12.45, 8.0, 8.0, 11.75, 1.42), p.secondary);
  paintShape16(pixels, circle(9.0, 8.0, 0.78), p.highlight, 0.66);
}

function renderAntigravity(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, arc(8, 8.35, 5.3, 1.12, -Math.PI * 0.88, Math.PI * 1.42), p.secondary);
  paintShape16(pixels, polygon([[8, 1.55], [12.65, 12.9], [9.65, 12.9], [8, 8.3], [6.35, 12.9], [3.35, 12.9]]), p.accent);
  paintShape16(pixels, line(5.7, 9.5, 10.3, 9.5, 1.12), p.highlight, 0.88);
  paintShape16(pixels, circle(8, 4.1, 0.9), p.highlight, 0.85);
}

function renderOpenRouter(pixels: Uint8Array, p: IconPalette): void {
  eraseShape16(pixels, circle(8, 8, 7.4));
  paintShape16(pixels, arc(8, 8, 4.85, 2.15, -Math.PI * 0.2, Math.PI * 1.42), p.accent);
  paintShape16(pixels, polygon([[9.0, 2.7], [13.55, 5.0], [9.75, 7.0]]), p.accent);
  paintShape16(pixels, line(4.0, 9.75, 11.8, 9.75, 1.6), p.secondary);
  paintShape16(pixels, circle(8, 8, 1.05), p.highlight, 0.7);
}

function renderOllama(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, line(5.2, 4.4, 4.2, 1.8, 1.55), p.accent);
  paintShape16(pixels, line(10.8, 4.4, 11.8, 1.8, 1.55), p.accent);
  paintShape16(pixels, roundedRect(3.7, 4.1, 8.6, 8.5, 3.8), p.accent);
  eraseShape16(pixels, circle(6.15, 7.35, 0.78));
  eraseShape16(pixels, circle(9.85, 7.35, 0.78));
  paintShape16(pixels, roundedRect(6.25, 9.0, 3.5, 2.4, 1.1), p.secondary, 0.92);
  paintShape16(pixels, circle(8, 9.45, 0.42), p.shadow, 0.9);
}

function renderKiro(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, roundedRect(0.8, 0.8, 14.4, 14.4, 3.4), p.shadow);
  paintShape16(pixels, roundedRect(3.6, 3.0, 8.7, 10.9, 4.15), p.highlight);
  paintShape16(pixels, polygon([[3.8, 9.0], [2.25, 12.9], [5.1, 11.8], [5.7, 14.0], [8.0, 11.7], [11.9, 12.6], [10.8, 9.0]]), p.highlight);
  paintShape16(pixels, roundedRect(5.55, 6.0, 1.45, 2.15, 0.7), p.accent);
  paintShape16(pixels, roundedRect(9.0, 6.0, 1.45, 2.15, 0.7), p.accent);
}

function renderTrae(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, roundedRect(1.4, 2.2, 2.0, 9.8, 0.25), p.accent);
  paintShape16(pixels, roundedRect(3.4, 12.0, 11.8, 2.0, 0.25), p.accent);
  paintShape16(pixels, roundedRect(3.4, 2.2, 11.8, 2.0, 0.25), p.accent);
  paintShape16(pixels, roundedRect(13.2, 4.2, 2.0, 7.8, 0.25), p.accent);
  paintShape16(pixels, sparkle(7.6, 8.1, 1.35, 0.35), p.highlight);
  paintShape16(pixels, sparkle(11.0, 8.1, 1.35, 0.35), p.secondary);
}

function renderPi(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, roundedRect(2.1, 2.0, 8.4, 3.4, 0.6), p.accent);
  paintShape16(pixels, roundedRect(2.1, 5.4, 3.1, 8.7, 0.6), p.accent);
  paintShape16(pixels, roundedRect(7.4, 2.0, 3.1, 7.2, 0.6), p.secondary);
  paintShape16(pixels, roundedRect(10.5, 7.0, 3.4, 7.1, 0.6), p.accent);
  eraseShape16(pixels, roundedRect(4.7, 4.2, 2.2, 2.5, 0.35));
}

function renderOpenCode(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, roundedRect(1.2, 1.2, 13.6, 13.6, 1.25), p.accent);
  eraseShape16(pixels, roundedRect(3.0, 3.0, 10.0, 10.0, 0.75));
  paintShape16(pixels, roundedRect(4.5, 7.2, 7.0, 4.8, 0.55), p.shadow);
  paintShape16(pixels, line(6.3, 5.6, 4.3, 8.0, 1.0), p.secondary);
  paintShape16(pixels, line(4.3, 8.0, 6.3, 10.4, 1.0), p.secondary);
  paintShape16(pixels, line(9.7, 5.6, 11.7, 8.0, 1.0), p.highlight);
  paintShape16(pixels, line(11.7, 8.0, 9.7, 10.4, 1.0), p.highlight);
}

function renderMuse(pixels: Uint8Array, p: IconPalette): void {
  // Muse's stylized M-wave / tuning fork crest.
  paintShape16(pixels, roundedRect(2.0, 2.0, 12.0, 12.0, 3.2), p.shadow, 0.25);
  paintShape16(pixels, line(3.2, 12.2, 3.2, 4.2, 1.8), p.accent);
  paintShape16(pixels, line(3.2, 4.2, 8.0, 9.4, 1.8), p.secondary);
  paintShape16(pixels, line(8.0, 9.4, 12.8, 4.2, 1.8), p.secondary);
  paintShape16(pixels, line(12.8, 4.2, 12.8, 12.2, 1.8), p.accent);
  paintShape16(pixels, circle(8.0, 3.6, 1.25), p.highlight);
}

function renderAcp(pixels: Uint8Array, p: IconPalette): void {
  // ACP protocol bridge: connected node ring with inner link bar.
  paintShape16(pixels, arc(8, 8, 5.4, 1.6, 0, TAU), p.accent);
  eraseShape16(pixels, circle(8, 8, 3.4));
  paintShape16(pixels, line(4.4, 8.0, 11.6, 8.0, 1.35), p.secondary);
  paintShape16(pixels, circle(4.2, 8.0, 1.35), p.highlight);
  paintShape16(pixels, circle(11.8, 8.0, 1.35), p.highlight);
}

function renderGeneric(pixels: Uint8Array, p: IconPalette): void {
  paintShape16(pixels, roundedRect(2.7, 2.7, 10.6, 10.6, 3.0), p.shadow);
  eraseShape16(pixels, roundedRect(4.15, 4.15, 7.7, 7.7, 2.0));
  paintShape16(pixels, circle(8, 8, 1.85), p.accent);
  paintShape16(pixels, circle(7.3, 7.3, 0.58), p.highlight, 0.85);
}

export type BrandIconKind =
  | "claude" | "codex" | "gemini" | "antigravity" | "cursor" | "copilot" | "devin"
  | "openrouter" | "ollama" | "kiro" | "trae" | "pi" | "opencode" | "muse" | "acp" | "generic";

export function renderBrandIcon(
  kind: BrandIconKind,
  palette: IconPalette,
  size = BRAND_ICON_SIZE,
): Uint8Array {
  const pixels = createPixels(size);
  if (kind === "claude") renderClaude(pixels, palette);
  else if (kind === "codex") renderCodex(pixels, palette);
  else if (kind === "gemini") renderGemini(pixels, palette);
  else if (kind === "cursor") renderCursor(pixels, palette);
  else if (kind === "copilot") renderCopilot(pixels, palette);
  else if (kind === "devin") renderDevin(pixels, palette);
  else if (kind === "antigravity") renderAntigravity(pixels, palette);
  else if (kind === "openrouter") renderOpenRouter(pixels, palette);
  else if (kind === "ollama") renderOllama(pixels, palette);
  else if (kind === "kiro") renderKiro(pixels, palette);
  else if (kind === "trae") renderTrae(pixels, palette);
  else if (kind === "pi") renderPi(pixels, palette);
  else if (kind === "opencode") renderOpenCode(pixels, palette);
  else if (kind === "muse") renderMuse(pixels, palette);
  else if (kind === "acp") renderAcp(pixels, palette);
  else renderGeneric(pixels, palette);
  return pixels;
}
