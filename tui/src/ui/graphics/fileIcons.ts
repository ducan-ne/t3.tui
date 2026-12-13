import { realpathSync, readFileSync, statSync } from "node:fs";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { createImage, drawImage, text, type Color, type Frame, type Image, type Rect } from "tui";
import { resolveTerminalCellAspectRatio } from "../../platform/liveTtyOutput.ts";
import { resolveTerminalPolarity } from "../../platform/terminalTheme.ts";
import { blendPixel, compositeOntoSurface, hexChannels, surfaceBgCacheKey, type Contains, type Rgb } from "./brandAssets.ts";
import { applyImageSurfaceBg, cellAspectCacheKey, ICON_COLUMNS, LruCache, padSquareRgbaForSlot } from "./iconSlot.ts";
import { getProviderIconImage, resolveProviderIconKind, type ProviderIconPolarity } from "./providerIcons.ts";

/** File-type badges and subagent avatars are generated at this size, then scaled by the terminal. */
export const FILE_ICON_SIZE = 32;
const AVATAR_SIZE = 32;
const SAMPLES = 3;

export type FileIconKind =
  | "ts" | "js" | "rs" | "json" | "md" | "py" | "css" | "html" | "sh" | "yml"
  | "go" | "rb" | "java" | "kt" | "swift" | "c" | "cpp" | "h" | "cs" | "php"
  | "sql" | "xml" | "svg" | "vue" | "svelte" | "zig" | "lua" | "lock" | "env"
  | "docker" | "make" | "folder" | "file";

export type SubagentAvatarStatus = "completed" | "running" | "failed" | "canceled";

/**
 * What a Kitty graphics overlay draws. Markdown and feed rows only record this description; the
 * thread viewport draws it once the row's final screen position is known.
 */
export type OverlaySource =
  | { readonly kind: "file"; readonly path: string; readonly directory?: boolean }
  | { readonly kind: "avatar"; readonly provider: string; readonly status?: SubagentAvatarStatus }
  | { readonly kind: "image"; readonly path: string };

// ── File-type badges ─────────────────────────────────────────────────────────

interface BadgeStyle {
  readonly color: string;
  readonly label: string;
  readonly ink?: string;
}

const BADGES: Record<Exclude<FileIconKind, "folder" | "file">, BadgeStyle> = {
  ts: { color: "#3178c6", label: "TS" },
  js: { color: "#f0db4f", label: "JS", ink: "#1f1f1f" },
  rs: { color: "#c2410c", label: "RS" },
  json: { color: "#ca8a04", label: "{}" },
  md: { color: "#4f8fb8", label: "MD" },
  py: { color: "#3776ab", label: "PY" },
  css: { color: "#8b5cf6", label: "CS" },
  html: { color: "#e34c26", label: "<>" },
  sh: { color: "#16a34a", label: "SH" },
  yml: { color: "#cb171e", label: "YM" },
  go: { color: "#00add8", label: "GO" },
  rb: { color: "#cc342d", label: "RB" },
  java: { color: "#b07219", label: "JV" },
  kt: { color: "#7f52ff", label: "KT" },
  swift: { color: "#f05138", label: "SW" },
  c: { color: "#555555", label: "C" },
  cpp: { color: "#00599c", label: "C+" },
  h: { color: "#555555", label: "H" },
  cs: { color: "#178600", label: "C#" },
  php: { color: "#4f5d95", label: "PH" },
  sql: { color: "#e38c00", label: "SQ" },
  xml: { color: "#0060ac", label: "XM" },
  svg: { color: "#ffb13b", label: "SV", ink: "#1f1f1f" },
  vue: { color: "#41b883", label: "VU" },
  svelte: { color: "#ff3e00", label: "SV" },
  zig: { color: "#ec915c", label: "ZG" },
  lua: { color: "#000080", label: "LU" },
  lock: { color: "#64748b", label: "LK" },
  env: { color: "#eab308", label: "EN", ink: "#1f1f1f" },
  docker: { color: "#2496ed", label: "DK" },
  make: { color: "#427819", label: "MK" },
};

const EXTENSION_KIND: Readonly<Record<string, FileIconKind>> = {
  ts: "ts", tsx: "ts", mts: "ts", cts: "ts",
  js: "js", jsx: "js", mjs: "js", cjs: "js",
  rs: "rs",
  json: "json", jsonc: "json",
  md: "md", mdx: "md", markdown: "md",
  py: "py",
  css: "css", scss: "css", less: "css",
  html: "html", htm: "html",
  sh: "sh", zsh: "sh", bash: "sh",
  yml: "yml", yaml: "yml", toml: "yml",
  go: "go",
  rb: "rb",
  java: "java",
  kt: "kt", kts: "kt",
  swift: "swift",
  c: "c",
  cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp",
  h: "h",
  cs: "cs",
  php: "php",
  sql: "sql",
  xml: "xml",
  svg: "svg",
  vue: "vue",
  svelte: "svelte",
  zig: "zig",
  lua: "lua",
  lock: "lock",
  env: "env",
};

const EXACT_FILENAME_KIND: Readonly<Record<string, FileIconKind>> = {
  dockerfile: "docker",
  makefile: "make",
};

/** 3x5 pixel glyphs, one row string per scanline, for the badge labels. */
const GLYPHS: Readonly<Record<string, readonly string[]>> = {
  A: ["010", "101", "111", "101", "101"],
  B: ["110", "101", "110", "101", "110"],
  C: ["111", "100", "100", "100", "111"],
  D: ["110", "101", "101", "101", "110"],
  E: ["111", "100", "110", "100", "111"],
  G: ["111", "100", "101", "101", "111"],
  H: ["101", "101", "111", "101", "101"],
  J: ["001", "001", "001", "101", "111"],
  K: ["101", "101", "110", "101", "101"],
  L: ["100", "100", "100", "100", "111"],
  M: ["101", "111", "111", "101", "101"],
  N: ["101", "111", "111", "111", "101"],
  O: ["111", "101", "101", "101", "111"],
  P: ["111", "101", "111", "100", "100"],
  Q: ["111", "101", "101", "111", "001"],
  R: ["110", "101", "110", "101", "101"],
  S: ["111", "100", "111", "001", "111"],
  T: ["111", "010", "010", "010", "010"],
  U: ["101", "101", "101", "101", "111"],
  V: ["101", "101", "101", "101", "010"],
  W: ["101", "101", "111", "111", "101"],
  X: ["101", "101", "010", "101", "101"],
  Y: ["101", "101", "010", "010", "010"],
  Z: ["111", "001", "010", "100", "111"],
  "{": ["011", "010", "110", "010", "011"],
  "}": ["110", "010", "011", "010", "110"],
  "<": ["001", "010", "100", "010", "001"],
  ">": ["100", "010", "001", "010", "100"],
  "+": ["000", "010", "111", "010", "000"],
  "#": ["101", "111", "101", "111", "101"],
};

export function fileIconKind(path: string, directory = false): FileIconKind {
  if (directory || path.endsWith("/")) return "folder";
  const name = path.slice(path.lastIndexOf("/") + 1);
  const exact = EXACT_FILENAME_KIND[name.toLowerCase()];
  if (exact !== undefined) return exact;
  if (name.toLowerCase() === ".env" || name.toLowerCase().startsWith(".env.")) return "env";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "file";
  return EXTENSION_KIND[name.slice(dot + 1).toLowerCase()] ?? "file";
}

export function fileIconGlyph(path: string, directory = false): { readonly glyph: string; readonly fg: `#${string}` } {
  const kind = fileIconKind(path, directory);
  if (kind === "folder") return { glyph: "▸", fg: "#f59e0b" };
  if (kind === "file") return { glyph: "◫", fg: "#94a3b8" };
  const badge = BADGES[kind];
  return { glyph: badge.label.slice(0, 1), fg: badge.color as `#${string}` };
}

function coverage(contains: Contains, x: number, y: number): number {
  let inside = 0;
  for (let sy = 0; sy < SAMPLES; sy += 1) {
    for (let sx = 0; sx < SAMPLES; sx += 1) {
      if (contains(x + (sx + 0.5) / SAMPLES, y + (sy + 0.5) / SAMPLES)) inside += 1;
    }
  }
  return inside / (SAMPLES * SAMPLES);
}

function fill(pixels: Uint8Array, size: number, contains: Contains, color: Rgb, opacity = 1): void {
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const amount = coverage(contains, x, y) * opacity;
      if (amount > 0) blendPixel(pixels, x, y, color, amount, size);
    }
  }
}

function rounded(x0: number, y0: number, width: number, height: number, radius: number): Contains {
  return (x, y) => {
    if (x < x0 || y < y0 || x > x0 + width || y > y0 + height) return false;
    const cx = x < x0 + radius ? x0 + radius : x > x0 + width - radius ? x0 + width - radius : x;
    const cy = y < y0 + radius ? y0 + radius : y > y0 + height - radius ? y0 + height - radius : y;
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
  };
}

function drawLabel(pixels: Uint8Array, size: number, label: string, ink: Rgb): void {
  const scale = Math.max(2, Math.round(size / 11));
  const glyphWidth = 3 * scale;
  const total = label.length * glyphWidth + (label.length - 1) * scale;
  let x0 = Math.round((size - total) / 2);
  const y0 = Math.round((size - 5 * scale) / 2);
  for (const char of label) {
    const rows = GLYPHS[char];
    if (rows) {
      rows.forEach((row, ry) => {
        for (let rx = 0; rx < 3; rx += 1) {
          if (row[rx] !== "1") continue;
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) blendPixel(pixels, x0 + rx * scale + dx, y0 + ry * scale + dy, ink, 1, size);
          }
        }
      });
    }
    x0 += glyphWidth + scale;
  }
}

function renderFileIcon(kind: FileIconKind): Uint8Array {
  const size = FILE_ICON_SIZE;
  const pixels = new Uint8Array(size * size * 4);
  if (kind === "folder") {
    fill(pixels, size, rounded(2, 5, 13.5, 8, 2.5), hexChannels("#d97706"));
    fill(pixels, size, rounded(2, 9.5, 28, 18.5, 4), hexChannels("#f59e0b"));
    fill(pixels, size, rounded(2, 9.5, 28, 5.5, 2.5), hexChannels("#fbbf24"), 0.55);
    return pixels;
  }
  if (kind === "file") {
    const page = rounded(5, 3, 22, 26, 3.2);
    const cut: Contains = (x, y) => x > 19.5 && y < 10.5 && x - 19.5 > y - 3;
    fill(pixels, size, (x, y) => page(x, y) && !cut(x, y), hexChannels("#64748b"));
    fill(pixels, size, (x, y) => x >= 19.5 && y <= 10.5 && x - 19.5 <= y - 3 && page(x, y), hexChannels("#cbd5e1"));
    for (const y of [14.5, 19, 23.5]) fill(pixels, size, rounded(9.5, y, 13, 1.8, 0.8), hexChannels("#e2e8f0"), 0.9);
    return pixels;
  }
  const badge = BADGES[kind];
  fill(pixels, size, rounded(1.5, 1.5, 29, 29, 7.5), hexChannels(badge.color));
  fill(pixels, size, rounded(1.5, 1.5, 29, 12, 6.5), hexChannels("#ffffff"), 0.12);
  drawLabel(pixels, size, badge.label, hexChannels(badge.ink ?? "#ffffff"));
  return pixels;
}

const fileIconCache = new Map<FileIconKind, Image>();

export function getFileIconImage(kind: FileIconKind): Image {
  let image = fileIconCache.get(kind);
  if (image === undefined) {
    image = createImage(renderFileIcon(kind), FILE_ICON_SIZE, FILE_ICON_SIZE);
    fileIconCache.set(kind, image);
  }
  return image;
}

// ── Status-badged subagent avatars ──────────────────────────────────────────

const STATUS_COLORS: Record<SubagentAvatarStatus, string> = {
  completed: "#22c55e",
  running: "#f59e0b",
  failed: "#ef4444",
  canceled: "#64748b",
};

export function subagentAvatarStatus(status: string | null | undefined): SubagentAvatarStatus {
  switch (status) {
    case "completed":
    case "success":
    case "settled":
      return "completed";
    case "failed":
    case "error":
      return "failed";
    case "canceled":
    case "cancelled":
    case "interrupted":
    case "idle":
      return "canceled";
    default:
      return "running";
  }
}

const avatarCache = new LruCache<Image>(96);

/** Circular provider logo with a bright status dot in its top-right corner. Cached per input. */
export function subagentAvatarImage(
  providerOrTitle: string,
  status: SubagentAvatarStatus | string | null | undefined,
  polarity: ProviderIconPolarity = "dark",
): Image {
  const kind = resolveProviderIconKind(providerOrTitle);
  const resolved = subagentAvatarStatus(status);
  const key = `${kind}:${resolved}:${polarity}`;
  const cached = avatarCache.get(key);
  if (cached !== undefined) return cached;
  const size = AVATAR_SIZE;
  const logo = getProviderIconImage(kind, polarity).pixels;
  const pixels = new Uint8Array(size * size * 4);
  const centerX = size / 2;
  const centerY = size / 2 + 1;
  // Round the logo into a disc so every provider reads as an avatar.
  const disc: Contains = (x, y) => (x - centerX) ** 2 + (y - centerY) ** 2 <= 13 ** 2;
  const plate = polarity === "dark" ? "#27272a" : "#f4f4f5";
  fill(pixels, size, disc, hexChannels(plate));
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      const alpha = (logo[at + 3] ?? 0) / 255;
      if (alpha > 0) blendPixel(pixels, x, y, [logo[at] ?? 0, logo[at + 1] ?? 0, logo[at + 2] ?? 0], alpha, size);
    }
  }
  // Notch the avatar around the dot, then paint the dot.
  const dotX = size - 7;
  const dotY = 7;
  const notch: Contains = (x, y) => (x - dotX) ** 2 + (y - dotY) ** 2 <= 7.4 ** 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const cut = coverage(notch, x, y);
      if (cut <= 0) continue;
      const at = (y * size + x) * 4;
      pixels[at + 3] = Math.round((pixels[at + 3] ?? 0) * (1 - cut));
    }
  }
  fill(pixels, size, (x, y) => (x - dotX) ** 2 + (y - dotY) ** 2 <= 5.4 ** 2, hexChannels(STATUS_COLORS[resolved]));
  return avatarCache.set(key, createImage(pixels, size, size));
}

// ── Drawing ─────────────────────────────────────────────────────────────────

export interface OverlayVerticalCrop {
  readonly startRow: number;
  readonly visibleRows: number;
  readonly totalRows: number;
}

export interface DrawOverlayOptions {
  readonly polarity?: ProviderIconPolarity;
  readonly surfaceBg?: Color;
  readonly crop?: OverlayVerticalCrop;
}

const slotImageCache = new LruCache<Image>(192);

function slotAdjustedSquareImage(
  cacheKeyPrefix: string,
  base: Image,
  surfaceBg?: Color,
  polarity?: ProviderIconPolarity,
  cellAspectRatio = resolveTerminalCellAspectRatio(),
): Image {
  const resolvedPolarity = polarity ?? resolveTerminalPolarity();
  const key = `${cacheKeyPrefix}:${surfaceBgCacheKey(surfaceBg, resolvedPolarity)}:${resolvedPolarity}:${cellAspectCacheKey(cellAspectRatio)}`;
  const cached = slotImageCache.get(key);
  if (cached !== undefined) return cached;
  const padded = padSquareRgbaForSlot(base.pixels, base.width, cellAspectRatio, ICON_COLUMNS, 1);
  const composited = compositeOntoSurface(
    padded.rgba,
    typeof surfaceBg === "string" || typeof surfaceBg === "number" ? surfaceBg : undefined,
    resolvedPolarity,
  );
  return slotImageCache.set(key, createImage(composited, padded.width, padded.height));
}

function slot(rect: Rect): Rect {
  return { x: rect.x, y: rect.y, columns: Math.min(rect.columns, ICON_COLUMNS), rows: Math.min(rect.rows, 1) };
}

export function drawFileIcon(frame: Frame, rect: Rect, path: string, options: DrawOverlayOptions & { readonly directory?: boolean } = {}): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  if (rect.columns === 1 || !frame.graphics) {
    const fallback = fileIconGlyph(path, options.directory);
    const style = { fg: fallback.fg, bold: true, ...(options.surfaceBg === undefined ? {} : { bg: options.surfaceBg }) };
    text(frame, rect.x, rect.y, fallback.glyph, style, { x: rect.x, y: rect.y, columns: 1, rows: 1 });
    return;
  }
  const target = slot(rect);
  const polarity = options.polarity ?? resolveTerminalPolarity();
  const kind = fileIconKind(path, options.directory);
  const image = slotAdjustedSquareImage(`file:${kind}`, getFileIconImage(kind), options.surfaceBg, polarity);
  drawImage(frame, target, image);
  applyImageSurfaceBg(frame, target, options.surfaceBg, polarity);
}

export function drawSubagentAvatar(
  frame: Frame,
  rect: Rect,
  providerOrTitle: string,
  status: SubagentAvatarStatus | string | null | undefined,
  options: DrawOverlayOptions = {},
): void {
  if (rect.columns < ICON_COLUMNS || rect.rows <= 0) return;
  const target = slot(rect);
  const polarity = options.polarity ?? resolveTerminalPolarity();
  const kind = resolveProviderIconKind(providerOrTitle);
  const resolved = subagentAvatarStatus(status);
  const image = slotAdjustedSquareImage(
    `avatar:${kind}:${resolved}:${polarity}`,
    subagentAvatarImage(providerOrTitle, status, polarity),
    options.surfaceBg,
    polarity,
  );
  drawImage(frame, target, image);
  applyImageSurfaceBg(frame, target, options.surfaceBg, polarity);
}

/** Draws one recorded overlay into `rect`. Only call when `frame.graphics === true`. */
export function drawOverlaySource(frame: Frame, rect: Rect, source: OverlaySource, options: DrawOverlayOptions = {}): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  switch (source.kind) {
    case "file":
      drawFileIcon(frame, rect, source.path, { ...options, ...(source.directory === undefined ? {} : { directory: source.directory }) });
      return;
    case "avatar": {
      if (source.status !== undefined) {
        drawSubagentAvatar(frame, rect, source.provider, source.status, options);
        return;
      }
      // Without a status the plain provider logo is drawn, e.g. for a thread link.
      const target = slot(rect);
      const polarity = options.polarity ?? resolveTerminalPolarity();
      const kind = resolveProviderIconKind(source.provider);
      const image = slotAdjustedSquareImage(
        `provider:${kind}:${polarity}`,
        getProviderIconImage(kind, polarity),
        options.surfaceBg,
        polarity,
      );
      drawImage(frame, target, image);
      applyImageSurfaceBg(frame, target, options.surfaceBg, polarity);
      return;
    }
    case "image": {
      const image = getLocalImage(source.path);
      if (image === null) return;
      const crop = options.crop;
      if (crop !== undefined && crop.totalRows > 0 && (crop.startRow > 0 || crop.visibleRows < crop.totalRows)) {
        const cropped = cropLocalImageRows(image, crop);
        if (cropped === null) return;
        drawImage(frame, rect, cropped);
      } else {
        drawImage(frame, rect, image.image);
      }
      applyImageSurfaceBg(frame, rect, options.surfaceBg, options.polarity ?? resolveTerminalPolarity());
      return;
    }
  }
}

// ── Local PNG images ────────────────────────────────────────────────────────

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_PNG_BYTES = 8 * 1024 * 1024;
/** Pixel cap keeps synchronous decoding fast and prevents pathological allocations. */
const MAX_PNG_PIXELS = 4_194_304;
const MAX_INFLATE_BYTES = 16 * 1024 * 1024;
/** Decoded pixels are box-downscaled to this bound before they are sent to the terminal. */
const MAX_IMAGE_PIXELS_WIDE = 384;
const MAX_IMAGE_PIXELS_TALL = 256;
export const MAX_INLINE_IMAGE_COLUMNS = 24;
export const MAX_INLINE_IMAGE_ROWS = 8;

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  /** RGBA, 4 bytes per pixel. */
  readonly pixels: Uint8Array;
}

function channelsOf(colorType: number): number {
  return colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decodes non-interlaced PNGs of every color type and bit depth using two rolling scanline buffers.
 * When `maxWidth`/`maxHeight` are given, downscales directly during scanline unfiltering without
 * allocating a full-resolution RGBA buffer.
 */
function decodePngInternal(data: Uint8Array, maxWidth?: number, maxHeight?: number): (DecodedPng & { readonly sourceWidth: number; readonly sourceHeight: number }) | null {
  if (data.length < 33 || PNG_SIGNATURE.some((byte, index) => data[index] !== byte)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = -1;
  const idat: Uint8Array[] = [];
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  let offset = 8;
  while (offset + 8 <= data.length) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(data[offset + 4] ?? 0, data[offset + 5] ?? 0, data[offset + 6] ?? 0, data[offset + 7] ?? 0);
    const start = offset + 8;
    if (start + length > data.length) return null;
    const body = data.subarray(start, start + length);
    if (type === "IHDR") {
      if (length < 13) return null;
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      depth = body[8] ?? 0;
      colorType = body[9] ?? -1;
      if ((body[12] ?? 0) !== 0 || (body[10] ?? 0) !== 0 || (body[11] ?? 0) !== 0) return null;
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    offset = start + length + 4;
  }
  const channels = channelsOf(colorType);
  if (width <= 0 || height <= 0 || channels === 0 || ![1, 2, 4, 8, 16].includes(depth) || idat.length === 0) return null;
  if (width * height > MAX_PNG_PIXELS || (colorType === 3 && (palette === null || depth > 8))) return null;
  const bitsPerPixel = channels * depth;
  const bytesPerPixel = Math.max(1, bitsPerPixel >> 3);
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const expectedRaw = (stride + 1) * height;
  if (expectedRaw > MAX_INFLATE_BYTES) return null;
  let raw: Uint8Array;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedRaw });
  } catch {
    return null;
  }
  if (raw.length < expectedRaw) return null;

  const factor =
    maxWidth !== undefined && maxHeight !== undefined
      ? Math.min(1, maxWidth / width, maxHeight / height)
      : 1;
  const downscale = factor < 1;
  const outWidth = downscale ? Math.max(1, Math.round(width * factor)) : width;
  const outHeight = downscale ? Math.max(1, Math.round(height * factor)) : height;
  const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;

  let prevRow = new Uint8Array(stride);
  let currRow = new Uint8Array(stride);

  const sampleRow = (row: Uint8Array, index: number): number => {
    if (depth === 8) return row[index] ?? 0;
    if (depth === 16) return row[index * 2] ?? 0;
    const bit = index * depth;
    const byte = row[bit >> 3] ?? 0;
    const shift = 8 - depth - (bit & 7);
    return (byte >> shift) & ((1 << depth) - 1);
  };

  const unfilterRow = (y: number): boolean => {
    const filter = raw[y * (stride + 1)] ?? 0;
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bytesPerPixel ? (currRow[x - bytesPerPixel] ?? 0) : 0;
      const up = y > 0 ? (prevRow[x] ?? 0) : 0;
      const upLeft = y > 0 && x >= bytesPerPixel ? (prevRow[x - bytesPerPixel] ?? 0) : 0;
      const value = raw[src + x] ?? 0;
      let out: number;
      if (filter === 0) out = value;
      else if (filter === 1) out = value + left;
      else if (filter === 2) out = value + up;
      else if (filter === 3) out = value + ((left + up) >> 1);
      else if (filter === 4) out = value + paeth(left, up, upLeft);
      else return false;
      currRow[x] = out & 0xff;
    }
    return true;
  };

  const pixels = new Uint8Array(outWidth * outHeight * 4);
  if (!downscale) {
    for (let y = 0; y < height; y += 1) {
      if (!unfilterRow(y)) return null;
      const rowOffset = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const at = rowOffset + x * 4;
        if (colorType === 3) {
          const index = sampleRow(currRow, x);
          pixels[at] = palette?.[index * 3] ?? 0;
          pixels[at + 1] = palette?.[index * 3 + 1] ?? 0;
          pixels[at + 2] = palette?.[index * 3 + 2] ?? 0;
          pixels[at + 3] = transparency?.[index] ?? 255;
        } else if (colorType === 0 || colorType === 4) {
          const gray = Math.round(sampleRow(currRow, x * channels) * scale);
          pixels[at] = gray;
          pixels[at + 1] = gray;
          pixels[at + 2] = gray;
          pixels[at + 3] = colorType === 4 ? sampleRow(currRow, x * channels + 1) : 255;
        } else {
          pixels[at] = sampleRow(currRow, x * channels);
          pixels[at + 1] = sampleRow(currRow, x * channels + 1);
          pixels[at + 2] = sampleRow(currRow, x * channels + 2);
          pixels[at + 3] = colorType === 6 ? sampleRow(currRow, x * channels + 3) : 255;
        }
      }
      const swap = prevRow;
      prevRow = currRow;
      currRow = swap;
    }
    return { width: outWidth, height: outHeight, pixels, sourceWidth: width, sourceHeight: height };
  }

  // Streaming box-filter downscale: accumulate directly into tiny outWidth x outHeight buffers.
  const totalOut = outWidth * outHeight;
  const accR = new Float64Array(totalOut);
  const accG = new Float64Array(totalOut);
  const accB = new Float64Array(totalOut);
  const accA = new Float64Array(totalOut);
  const accN = new Uint32Array(totalOut);
  for (let y = 0; y < height; y += 1) {
    if (!unfilterRow(y)) return null;
    const dy = Math.min(outHeight - 1, Math.floor((y * outHeight) / height));
    const dyBase = dy * outWidth;
    for (let x = 0; x < width; x += 1) {
      let r: number;
      let g: number;
      let b: number;
      let a: number;
      if (colorType === 3) {
        const index = sampleRow(currRow, x);
        r = palette?.[index * 3] ?? 0;
        g = palette?.[index * 3 + 1] ?? 0;
        b = palette?.[index * 3 + 2] ?? 0;
        a = transparency?.[index] ?? 255;
      } else if (colorType === 0 || colorType === 4) {
        const gray = Math.round(sampleRow(currRow, x * channels) * scale);
        r = gray;
        g = gray;
        b = gray;
        a = colorType === 4 ? sampleRow(currRow, x * channels + 1) : 255;
      } else {
        r = sampleRow(currRow, x * channels);
        g = sampleRow(currRow, x * channels + 1);
        b = sampleRow(currRow, x * channels + 2);
        a = colorType === 6 ? sampleRow(currRow, x * channels + 3) : 255;
      }
      const dx = Math.min(outWidth - 1, Math.floor((x * outWidth) / width));
      const idx = dyBase + dx;
      accR[idx] = (accR[idx] ?? 0) + r * a;
      accG[idx] = (accG[idx] ?? 0) + g * a;
      accB[idx] = (accB[idx] ?? 0) + b * a;
      accA[idx] = (accA[idx] ?? 0) + a;
      accN[idx] = (accN[idx] ?? 0) + 1;
    }
    const swap = prevRow;
    prevRow = currRow;
    currRow = swap;
  }
  for (let idx = 0; idx < totalOut; idx += 1) {
    const out = idx * 4;
    const alpha = accA[idx] ?? 0;
    const count = accN[idx] ?? 1;
    if (alpha > 0) {
      pixels[out] = Math.round((accR[idx] ?? 0) / alpha);
      pixels[out + 1] = Math.round((accG[idx] ?? 0) / alpha);
      pixels[out + 2] = Math.round((accB[idx] ?? 0) / alpha);
    }
    pixels[out + 3] = Math.round(alpha / Math.max(1, count));
  }
  return { width: outWidth, height: outHeight, pixels, sourceWidth: width, sourceHeight: height };
}

/** Decodes non-interlaced PNGs of every color type and bit depth. Returns null for anything else. */
export function decodePng(data: Uint8Array): DecodedPng | null {
  const decoded = decodePngInternal(data);
  return decoded === null ? null : { width: decoded.width, height: decoded.height, pixels: decoded.pixels };
}

function cropLocalImageRows(local: LocalImage, crop: OverlayVerticalCrop): Image | null {
  const { width, height, pixels } = local.image;
  if (width <= 0 || height <= 0 || crop.totalRows <= 0 || crop.visibleRows <= 0) return null;
  const startPy = Math.max(0, Math.min(height - 1, Math.floor((crop.startRow * height) / crop.totalRows)));
  const endPy = Math.max(startPy + 1, Math.min(height, Math.ceil(((crop.startRow + crop.visibleRows) * height) / crop.totalRows)));
  const cropHeight = endPy - startPy;
  const rowBytes = width * 4;
  const croppedPixels = pixels.subarray(startPy * rowBytes, endPy * rowBytes);
  return createImage(croppedPixels, width, cropHeight);
}

export interface LocalImage {
  readonly image: Image;
  /** Cell box the image is shown in, bounded to `MAX_INLINE_IMAGE_COLUMNS` x `MAX_INLINE_IMAGE_ROWS`. */
  readonly columns: number;
  readonly rows: number;
}

const localImageCache = new LruCache<LocalImage | null>(32);

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function insideRoot(real: string, root: string): boolean {
  return real === root || real.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * Resolves a markdown image source to a real `.png` path that lives inside `workspaceCwd` or `/tmp`.
 * Symlinks are resolved first, so a link that escapes those roots is rejected.
 */
export function resolveSafeLocalPngPath(src: string, workspaceCwd: string | undefined): string | null {
  let candidate = src.trim();
  if (candidate.length === 0 || /^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) && !/^file:\/\//i.test(candidate)) return null;
  try {
    if (/^file:\/\//i.test(candidate)) candidate = fileURLToPath(candidate);
    else {
      candidate = decodeURIComponent(candidate.split(/[?#]/, 1)[0] ?? candidate);
      if (!candidate.startsWith("/")) {
        if (workspaceCwd === undefined) return null;
        candidate = `${workspaceCwd.replace(/\/$/, "")}/${candidate}`;
      }
    }
  } catch {
    return null;
  }
  if (!/\.png$/i.test(candidate)) return null;
  const real = realOrNull(candidate);
  if (real === null) return null;
  const roots = [workspaceCwd === undefined ? null : realOrNull(workspaceCwd), realOrNull("/tmp")];
  if (!roots.some((root) => root !== null && insideRoot(real, root))) return null;
  try {
    const info = statSync(real);
    if (!info.isFile() || info.size > MAX_PNG_BYTES || info.size === 0) return null;
  } catch {
    return null;
  }
  return real;
}

/** Decodes (once) the PNG at an already validated real path into a bounded, cached Kitty image. */
export function getLocalImage(realPath: string): LocalImage | null {
  const cellAspect = resolveTerminalCellAspectRatio();
  let stamp: string;
  try {
    const info = statSync(realPath);
    if (!info.isFile() || info.size > MAX_PNG_BYTES) return null;
    stamp = `${realPath}\0${info.size}\0${info.mtimeMs}\0${cellAspectCacheKey(cellAspect)}`;
  } catch {
    return null;
  }
  const cached = localImageCache.get(stamp);
  if (cached !== undefined) return cached;
  let loaded: LocalImage | null = null;
  try {
    const bounded = decodePngInternal(readFileSync(realPath), MAX_IMAGE_PIXELS_WIDE, MAX_IMAGE_PIXELS_TALL);
    if (bounded !== null) {
      const scale = Math.min(
        MAX_INLINE_IMAGE_COLUMNS / bounded.sourceWidth,
        (MAX_INLINE_IMAGE_ROWS * cellAspect) / bounded.sourceHeight,
      );
      loaded = {
        image: createImage(bounded.pixels, bounded.width, bounded.height),
        columns: Math.max(1, Math.min(MAX_INLINE_IMAGE_COLUMNS, Math.round(bounded.sourceWidth * scale))),
        rows: Math.max(1, Math.min(MAX_INLINE_IMAGE_ROWS, Math.round((bounded.sourceHeight * scale) / cellAspect))),
      };
    }
  } catch {
    loaded = null;
  }
  return localImageCache.set(stamp, loaded);
}

/** Validates `src` and loads it in one step; null means "show the `[image: alt]` fallback". */
export function resolveLocalImage(src: string, workspaceCwd: string | undefined): (LocalImage & { readonly path: string }) | null {
  const path = resolveSafeLocalPngPath(src, workspaceCwd);
  if (path === null) return null;
  const image = getLocalImage(path);
  return image === null ? null : { ...image, path };
}
