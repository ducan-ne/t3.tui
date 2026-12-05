import { createImage, drawImage, text, type Frame, type Image, type Rect } from "tui";

export type ProjectIconPolarity = "light" | "dark";

const ICON_SIZE = 16;
const SAMPLES = 4;

type Rgb = readonly [number, number, number];
type Contains = (x: number, y: number) => boolean;

interface ProjectAccent {
  readonly name: string;
  readonly light: `#${string}`;
  readonly dark: `#${string}`;
}

const PROJECT_ACCENTS: readonly ProjectAccent[] = [
  { name: "gray", light: "#4b5563", dark: "#9ca3af" },
  { name: "red", light: "#dc2626", dark: "#f87171" },
  { name: "orange", light: "#ea580c", dark: "#fb923c" },
  { name: "amber", light: "#d97706", dark: "#fbbf24" },
  { name: "yellow", light: "#ca8a04", dark: "#facc15" },
  { name: "lime", light: "#65a30d", dark: "#a3e635" },
  { name: "green", light: "#16a34a", dark: "#4ade80" },
  { name: "emerald", light: "#059669", dark: "#34d399" },
  { name: "teal", light: "#0d9488", dark: "#2dd4bf" },
  { name: "cyan", light: "#0891b2", dark: "#22d3ee" },
  { name: "sky", light: "#0284c7", dark: "#38bdf8" },
  { name: "blue", light: "#2563eb", dark: "#60a5fa" },
  { name: "indigo", light: "#4f46e5", dark: "#818cf8" },
  { name: "violet", light: "#7c3aed", dark: "#a78bfa" },
  { name: "purple", light: "#9333ea", dark: "#c084fc" },
  { name: "fuchsia", light: "#c026d3", dark: "#e879f9" },
  { name: "pink", light: "#db2777", dark: "#f472b6" },
  { name: "rose", light: "#e11d48", dark: "#fb7185" },
];

const FONT_5X7: Record<string, readonly string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10011", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  "#": ["01010", "11111", "01010", "01010", "01010", "11111", "01010"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
};

function channels(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function toHexPart(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

function mixHex(foreground: string, background: string, foregroundWeight: number): `#${string}` {
  const fg = channels(foreground);
  const bg = channels(background);
  const weight = Math.max(0, Math.min(1, foregroundWeight));
  return `#${fg
    .map((channel, index) => toHexPart(channel * weight + (bg[index] ?? 0) * (1 - weight)))
    .join("")}` as `#${string}`;
}

function blendPixel(pixels: Uint8Array, x: number, y: number, color: Rgb, alpha: number): void {
  if (alpha <= 0 || x < 0 || y < 0 || x >= ICON_SIZE || y >= ICON_SIZE) return;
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
      if (contains(x + (sampleX + 0.5) / SAMPLES, y + (sampleY + 0.5) / SAMPLES)) inside += 1;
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

function normalizeProjectTitle(projectTitle: string): string {
  return projectTitle.normalize("NFKC").trim();
}

function accentForProject(projectTitle: string): ProjectAccent {
  const seed = normalizeProjectTitle(projectTitle).toLocaleLowerCase("en-US") || "project";
  let index = 0;
  for (const glyph of seed) {
    index = (index * 31 + (glyph.codePointAt(0) ?? 0)) % PROJECT_ACCENTS.length;
  }
  return PROJECT_ACCENTS[index] ?? PROJECT_ACCENTS[11]!;
}

export function projectAccentHex(projectTitle: string, polarity: ProjectIconPolarity = "dark"): `#${string}` {
  const accent = accentForProject(projectTitle);
  return polarity === "light" ? accent.light : accent.dark;
}

export function projectMonogramLetter(projectTitle: string): string {
  const normalized = normalizeProjectTitle(projectTitle);
  const characters = Array.from(normalized);
  const first = characters[0];
  const firstUpper = first ? Array.from(first.toLocaleUpperCase("en-US"))[0] : undefined;
  if (firstUpper && /^[A-Z0-9]$/.test(firstUpper)) return firstUpper;
  for (const character of characters) {
    const upper = Array.from(character.toLocaleUpperCase("en-US"))[0];
    if (upper && /^[A-Z0-9]$/.test(upper)) return upper;
  }
  return "#";
}

function paintLetter(pixels: Uint8Array, letter: string, hex: string): void {
  const rows = FONT_5X7[letter] ?? FONT_5X7["#"] ?? [];
  const color = channels(hex);
  const left = 5;
  const top = 4;
  for (let row = 0; row < rows.length; row += 1) {
    const bits = rows[row] ?? "";
    for (let column = 0; column < bits.length; column += 1) {
      if (bits[column] === "1") blendPixel(pixels, left + column, top + row, color, 1);
    }
  }
}

function renderProjectIcon(projectTitle: string, polarity: ProjectIconPolarity): Uint8Array {
  const pixels = new Uint8Array(ICON_SIZE * ICON_SIZE * 4);
  const accent = projectAccentHex(projectTitle, polarity);
  const canvas = polarity === "light" ? "#ffffff" : "#0f172a";
  const fill = mixHex(accent, canvas, polarity === "light" ? 0.16 : 0.22);
  const border = mixHex(accent, canvas, polarity === "light" ? 0.5 : 0.62);
  paintShape(pixels, roundedRect(0.35, 0.35, 15.3, 15.3, 3.7), border);
  paintShape(pixels, roundedRect(1.2, 1.2, 13.6, 13.6, 2.9), fill);
  paintLetter(pixels, projectMonogramLetter(projectTitle), accent);
  return pixels;
}

const projectImageCache = new Map<string, Image>();

export function getProjectIconImage(projectTitle: string, polarity: ProjectIconPolarity = "dark"): Image {
  const key = `${polarity}:${normalizeProjectTitle(projectTitle).toLocaleLowerCase("en-US") || "project"}`;
  const cached = projectImageCache.get(key);
  if (cached) return cached;
  const image = createImage(renderProjectIcon(projectTitle, polarity), ICON_SIZE, ICON_SIZE);
  projectImageCache.set(key, image);
  return image;
}

export function getProjectIconGlyph(
  projectTitle: string,
  polarity: ProjectIconPolarity = "dark",
): { glyph: string; fg: `#${string}` } {
  return { glyph: projectMonogramLetter(projectTitle), fg: projectAccentHex(projectTitle, polarity) };
}

export interface DrawProjectIconOptions {
  readonly polarity?: ProjectIconPolarity;
  readonly preferPixelImage?: boolean;
}

export function drawProjectIcon(
  frame: Frame,
  rect: Rect,
  projectTitle: string,
  options: DrawProjectIconOptions = {},
): number {
  if (rect.columns <= 0 || rect.rows <= 0) return 0;
  const polarity = options.polarity ?? "dark";
  if (frame.graphics && options.preferPixelImage !== false && rect.columns >= 2) {
    const columns = 2;
    drawImage(frame, { x: rect.x, y: rect.y, columns, rows: 1 }, getProjectIconImage(projectTitle, polarity));
    return columns;
  }

  const fallback = getProjectIconGlyph(projectTitle, polarity);
  const end = text(frame, rect.x, rect.y, fallback.glyph, { fg: fallback.fg, bold: true }, rect);
  return Math.max(0, end - rect.x);
}
