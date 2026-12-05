import { createImage, drawImage, text, type Frame, type Image, type Rect } from "tui";

export type ProviderIconKind = "claude" | "codex" | "gemini" | "cursor" | "copilot" | "devin" | "generic";
export type ProviderIconPolarity = "light" | "dark";

const ICON_SIZE = 16;
const SAMPLES = 4;
const TAU = Math.PI * 2;

type Rgb = readonly [number, number, number];
type Contains = (x: number, y: number) => boolean;

interface ProviderPalette {
  readonly accent: string;
  readonly secondary: string;
  readonly highlight: string;
  readonly shadow: string;
}

const PROVIDER_PALETTES: Record<ProviderIconKind, Record<ProviderIconPolarity, ProviderPalette>> = {
  claude: {
    dark: { accent: "#e0805f", secondary: "#f0a582", highlight: "#ffd0b8", shadow: "#934326" },
    light: { accent: "#c96442", secondary: "#df7d58", highlight: "#f2ae8e", shadow: "#84381f" },
  },
  codex: {
    dark: { accent: "#2dd4bf", secondary: "#5eead4", highlight: "#b8fff4", shadow: "#0f766e" },
    light: { accent: "#0d9488", secondary: "#14b8a6", highlight: "#5eead4", shadow: "#115e59" },
  },
  gemini: {
    dark: { accent: "#60a5fa", secondary: "#a78bfa", highlight: "#dbeafe", shadow: "#4c1d95" },
    light: { accent: "#2563eb", secondary: "#7c3aed", highlight: "#93c5fd", shadow: "#4c1d95" },
  },
  cursor: {
    dark: { accent: "#cbd5e1", secondary: "#94a3b8", highlight: "#f8fafc", shadow: "#475569" },
    light: { accent: "#64748b", secondary: "#94a3b8", highlight: "#cbd5e1", shadow: "#334155" },
  },
  copilot: {
    dark: { accent: "#818cf8", secondary: "#a5b4fc", highlight: "#e0e7ff", shadow: "#4338ca" },
    light: { accent: "#4f46e5", secondary: "#6366f1", highlight: "#c7d2fe", shadow: "#3730a3" },
  },
  devin: {
    dark: { accent: "#34d399", secondary: "#6ee7b7", highlight: "#d1fae5", shadow: "#047857" },
    light: { accent: "#059669", secondary: "#10b981", highlight: "#6ee7b7", shadow: "#065f46" },
  },
  generic: {
    dark: { accent: "#94a3b8", secondary: "#cbd5e1", highlight: "#e2e8f0", shadow: "#475569" },
    light: { accent: "#64748b", secondary: "#94a3b8", highlight: "#cbd5e1", shadow: "#334155" },
  },
};

const FALLBACK_GLYPHS: Record<ProviderIconKind, { readonly glyph: string; readonly fg: `#${string}` }> = {
  claude: { glyph: "A", fg: "#d97757" },
  codex: { glyph: "O", fg: "#14b8a6" },
  gemini: { glyph: "G", fg: "#6366f1" },
  cursor: { glyph: "C", fg: "#94a3b8" },
  copilot: { glyph: "P", fg: "#6366f1" },
  devin: { glyph: "D", fg: "#10b981" },
  generic: { glyph: "*", fg: "#94a3b8" },
};

function channels(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function blankPixels(): Uint8Array {
  return new Uint8Array(ICON_SIZE * ICON_SIZE * 4);
}

function blendPixel(pixels: Uint8Array, x: number, y: number, color: Rgb, alpha: number): void {
  if (alpha <= 0) return;
  const at = (y * ICON_SIZE + x) * 4;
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

function coverage(contains: Contains, x: number, y: number): number {
  let inside = 0;
  for (let sampleY = 0; sampleY < SAMPLES; sampleY += 1) {
    for (let sampleX = 0; sampleX < SAMPLES; sampleX += 1) {
      const px = x + (sampleX + 0.5) / SAMPLES;
      const py = y + (sampleY + 0.5) / SAMPLES;
      if (contains(px, py)) inside += 1;
    }
  }
  return inside / (SAMPLES * SAMPLES);
}

function paintShape(pixels: Uint8Array, contains: Contains, hex: string, opacity = 1): void {
  const color = channels(hex);
  for (let y = 0; y < ICON_SIZE; y += 1) {
    for (let x = 0; x < ICON_SIZE; x += 1) {
      const amount = coverage(contains, x, y) * opacity;
      if (amount > 0) blendPixel(pixels, x, y, color, amount);
    }
  }
}

function eraseShape(pixels: Uint8Array, contains: Contains): void {
  for (let y = 0; y < ICON_SIZE; y += 1) {
    for (let x = 0; x < ICON_SIZE; x += 1) {
      const amount = coverage(contains, x, y);
      if (amount <= 0) continue;
      const at = (y * ICON_SIZE + x) * 4;
      const alpha = pixels[at + 3] ?? 0;
      pixels[at + 3] = Math.round(alpha * (1 - amount));
    }
  }
}

function circle(cx: number, cy: number, radius: number): Contains {
  return (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy <= radius * radius;
  };
}

function roundedRect(x0: number, y0: number, width: number, height: number, radius: number): Contains {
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

function polygon(points: readonly (readonly [number, number])[]): Contains {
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

function line(x1: number, y1: number, x2: number, y2: number, thickness: number): Contains {
  const radius = thickness / 2;
  const lengthSquared = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  return (x, y) => {
    if (lengthSquared === 0) {
      const dx = x - x1;
      const dy = y - y1;
      return dx * dx + dy * dy <= radius * radius;
    }
    const t = Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / lengthSquared));
    const px = x1 + t * (x2 - x1);
    const py = y1 + t * (y2 - y1);
    const dx = x - px;
    const dy = y - py;
    return dx * dx + dy * dy <= radius * radius;
  };
}

function arc(cx: number, cy: number, radius: number, thickness: number, start: number, sweep: number): Contains {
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

function polar(cx: number, cy: number, angle: number, radius: number): readonly [number, number] {
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

function renderClaude(pixels: Uint8Array, palette: ProviderPalette): void {
  for (let index = 0; index < 8; index += 1) {
    const angle = -Math.PI / 2 + (index * Math.PI) / 4;
    const long = index % 2 === 0;
    const [x1, y1] = polar(8, 8, angle, long ? 2.1 : 2.7);
    const [x2, y2] = polar(8, 8, angle, long ? 7.25 : 6.15);
    paintShape(pixels, line(x1, y1, x2, y2, long ? 1.3 : 1.05), long ? palette.accent : palette.secondary);
  }
  paintShape(pixels, circle(8, 8, 2.2), palette.accent);
  paintShape(pixels, circle(7.35, 7.35, 0.85), palette.highlight, 0.9);
}

function renderCodex(pixels: Uint8Array, palette: ProviderPalette): void {
  const radius = 4.45;
  for (let index = 0; index < 3; index += 1) {
    const start = -Math.PI / 2 + (index * TAU) / 3;
    const color = index === 1 ? palette.secondary : palette.accent;
    paintShape(pixels, arc(8, 8, radius, 1.45, start, Math.PI * 1.32), color);
    const [endX, endY] = polar(8, 8, start + Math.PI * 1.32, radius);
    paintShape(pixels, circle(endX, endY, 0.92), index === 2 ? palette.highlight : color);
  }
  paintShape(pixels, circle(8, 8, 1.05), palette.shadow, 0.88);
}

function renderGemini(pixels: Uint8Array, palette: ProviderPalette): void {
  paintShape(
    pixels,
    polygon([
      [8, 0.9],
      [8, 8],
      [5.6, 8],
    ]),
    palette.secondary,
  );
  paintShape(
    pixels,
    polygon([
      [8, 0.9],
      [10.4, 8],
      [8, 8],
    ]),
    palette.accent,
  );
  paintShape(
    pixels,
    polygon([
      [5.6, 8],
      [8, 8],
      [8, 15.1],
    ]),
    palette.shadow,
  );
  paintShape(
    pixels,
    polygon([
      [8, 8],
      [10.4, 8],
      [8, 15.1],
    ]),
    palette.secondary,
  );
  paintShape(
    pixels,
    polygon([
      [8, 2.2],
      [9.55, 8],
      [8, 13.8],
      [6.45, 8],
    ]),
    palette.accent,
    0.5,
  );
  paintShape(
    pixels,
    polygon([
      [12.5, 2.8],
      [13.1, 4.6],
      [14.2, 5.2],
      [13.1, 5.8],
      [12.5, 7.6],
      [11.9, 5.8],
      [10.8, 5.2],
      [11.9, 4.6],
    ]),
    palette.highlight,
  );
}

function renderCursor(pixels: Uint8Array, palette: ProviderPalette): void {
  paintShape(
    pixels,
    polygon([
      [8, 1.4],
      [13.2, 4.1],
      [8, 6.9],
      [2.8, 4.1],
    ]),
    palette.highlight,
  );
  paintShape(
    pixels,
    polygon([
      [2.8, 4.1],
      [8, 6.9],
      [8, 13.2],
      [2.8, 10.4],
    ]),
    palette.secondary,
  );
  paintShape(
    pixels,
    polygon([
      [8, 6.9],
      [13.2, 4.1],
      [13.2, 10.4],
      [8, 13.2],
    ]),
    palette.shadow,
  );
  paintShape(pixels, line(8, 6.9, 8, 13.2, 0.55), palette.accent, 0.75);
}

function renderCopilot(pixels: Uint8Array, palette: ProviderPalette): void {
  paintShape(pixels, roundedRect(2.1, 4.5, 11.8, 7.1, 3.4), palette.accent);
  eraseShape(pixels, circle(5.8, 8.1, 1.35));
  eraseShape(pixels, circle(10.2, 8.1, 1.35));
  paintShape(pixels, line(4.2, 5.8, 11.8, 5.8, 0.75), palette.highlight, 0.42);
  paintShape(pixels, circle(5.8, 8.1, 0.42), palette.highlight, 0.8);
  paintShape(pixels, circle(10.2, 8.1, 0.42), palette.highlight, 0.8);
}

function renderDevin(pixels: Uint8Array, palette: ProviderPalette): void {
  paintShape(pixels, line(3.7, 2.7, 9.0, 8.0, 1.85), palette.accent);
  paintShape(pixels, line(9.0, 8.0, 3.7, 13.3, 1.85), palette.accent);
  paintShape(pixels, line(8.0, 4.3, 12.4, 8.0, 1.45), palette.secondary);
  paintShape(pixels, line(12.4, 8.0, 8.0, 11.7, 1.45), palette.secondary);
  paintShape(pixels, circle(9.0, 8.0, 0.8), palette.highlight, 0.65);
}

function renderGeneric(pixels: Uint8Array, palette: ProviderPalette): void {
  paintShape(pixels, roundedRect(3.0, 3.0, 10.0, 10.0, 2.8), palette.shadow);
  eraseShape(pixels, roundedRect(4.45, 4.45, 7.1, 7.1, 1.8));
  paintShape(pixels, circle(8, 8, 1.7), palette.accent);
  paintShape(pixels, circle(7.35, 7.35, 0.55), palette.highlight, 0.85);
}

function renderProviderIcon(kind: ProviderIconKind, polarity: ProviderIconPolarity): Uint8Array {
  const pixels = blankPixels();
  const palette = PROVIDER_PALETTES[kind][polarity];
  if (kind === "claude") renderClaude(pixels, palette);
  else if (kind === "codex") renderCodex(pixels, palette);
  else if (kind === "gemini") renderGemini(pixels, palette);
  else if (kind === "cursor") renderCursor(pixels, palette);
  else if (kind === "copilot") renderCopilot(pixels, palette);
  else if (kind === "devin") renderDevin(pixels, palette);
  else renderGeneric(pixels, palette);
  return pixels;
}

export function resolveProviderIconKind(providerOrModel: string): ProviderIconKind {
  const value = providerOrModel.trim().toLowerCase();
  if (/claude|anthropic/.test(value)) return "claude";
  if (/codex|openai|gpt|chatgpt|\bo[134](?:[.-]|\b)/.test(value)) return "codex";
  if (/gemini|google|bard/.test(value)) return "gemini";
  if (/cursor/.test(value)) return "cursor";
  if (/copilot|github/.test(value)) return "copilot";
  if (/devin|cognition|\bswe\b/.test(value)) return "devin";
  return "generic";
}

const providerImageCache = new Map<string, Image>();

export function getProviderIconImage(kind: ProviderIconKind, polarity: ProviderIconPolarity = "dark"): Image {
  const key = `${kind}:${polarity}`;
  const cached = providerImageCache.get(key);
  if (cached) return cached;
  const image = createImage(renderProviderIcon(kind, polarity), ICON_SIZE, ICON_SIZE);
  providerImageCache.set(key, image);
  return image;
}

export function getProviderIconGlyph(kind: ProviderIconKind): { glyph: string; fg: `#${string}` } {
  const fallback = FALLBACK_GLYPHS[kind];
  return { glyph: fallback.glyph, fg: fallback.fg };
}

export interface DrawProviderIconOptions {
  readonly polarity?: ProviderIconPolarity;
  readonly preferPixelImage?: boolean;
}

export function drawProviderIcon(
  frame: Frame,
  rect: Rect,
  providerOrModel: string,
  options: DrawProviderIconOptions = {},
): number {
  if (rect.columns <= 0 || rect.rows <= 0) return 0;
  const kind = resolveProviderIconKind(providerOrModel);
  const preferPixelImage = options.preferPixelImage !== false;
  if (frame.graphics && preferPixelImage && rect.columns >= 2) {
    const columns = 2;
    drawImage(
      frame,
      { x: rect.x, y: rect.y, columns, rows: 1 },
      getProviderIconImage(kind, options.polarity ?? "dark"),
    );
    return columns;
  }

  const fallback = getProviderIconGlyph(kind);
  const end = text(frame, rect.x, rect.y, fallback.glyph, { fg: fallback.fg, bold: true }, rect);
  return Math.max(0, end - rect.x);
}
