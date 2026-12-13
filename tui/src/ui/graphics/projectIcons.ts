import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { inflateSync } from "node:zlib";
import { createImage, drawImage, text, type Color, type Frame, type Image, type Rect } from "tui";
import { resolveTerminalCellAspectRatio } from "../../platform/liveTtyOutput.ts";
import { resolveTerminalPolarity } from "../../platform/terminalTheme.ts";
import { blendPixel, compositeOntoSurface, createPixels, hexChannels, isHexColor6, paintShape16, roundedRect, surfaceBgCacheKey, type Rgb } from "./brandAssets.ts";
import { applyImageSurfaceBg, cellAspectCacheKey, ICON_COLUMNS, LruCache, padSquareRgbaForSlot } from "./iconSlot.ts";
import type { ProjectSummary } from "../types.ts";

export type ProjectIconPolarity = "light" | "dark";
const SIZE = 32;
const FONT_HEIGHT = 7;
/** Favicons larger than this on disk, or taller/wider than {@link MAX_FAVICON_DIMENSION}, are ignored. */
const MAX_FAVICON_BYTES = 2 * 1024 * 1024;
const MAX_FAVICON_DIMENSION = 1024;
/** How long a missing favicon path is remembered, so absent files are not re-stat'ed on every frame. */
const MISSING_FAVICON_TTL_MS = 2000;
const NEGATIVE_CACHE_LIMIT = 256;

interface RasterImage {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

export interface ProjectIconMetadataInput {
  readonly kind?: string;
  readonly value?: string;
  readonly color?: string;
}

export interface ProjectIconSource {
  /** A full project summary; its icon fields fill in whatever the explicit fields below leave unset. */
  readonly project?: ProjectSummary;
  readonly title?: string;
  readonly workspaceRoot?: string;
  readonly faviconPath?: string | null;
  readonly projectIcon?: ProjectIconMetadataInput | null;
  readonly iconUrl?: string | null;
}

export type ProjectIconInput = string | ProjectIconSource;

const FONT: Record<string, readonly string[]> = {
  A:["01110","10001","10001","11111","10001","10001","10001"],B:["11110","10001","10001","11110","10001","10001","11110"],C:["01111","10000","10000","10000","10000","10000","01111"],D:["11110","10001","10001","10001","10001","10001","11110"],E:["11111","10000","10000","11110","10000","10000","11111"],F:["11111","10000","10000","11110","10000","10000","10000"],G:["01111","10000","10000","10011","10001","10001","01111"],H:["10001","10001","10001","11111","10001","10001","10001"],I:["11111","00100","00100","00100","00100","00100","11111"],J:["00111","00010","00010","00010","00010","10010","01100"],K:["10001","10010","10100","11000","10100","10010","10001"],L:["10000","10000","10000","10000","10000","10000","11111"],M:["10001","11011","10101","10101","10001","10001","10001"],N:["10001","11001","10101","10011","10001","10001","10001"],O:["01110","10001","10001","10001","10001","10001","01110"],P:["11110","10001","10001","11110","10000","10000","10000"],Q:["01110","10001","10001","10001","10101","10010","01101"],R:["11110","10001","10001","11110","10100","10010","10001"],S:["01111","10000","10000","01110","00001","00001","11110"],T:["11111","00100","00100","00100","00100","00100","00100"],U:["10001","10001","10001","10001","10001","10001","01110"],V:["10001","10001","10001","10001","10001","01010","00100"],W:["10001","10001","10001","10101","10101","11011","10001"],X:["10001","10001","01010","00100","01010","10001","10001"],Y:["10001","10001","01010","00100","00100","00100","00100"],Z:["11111","00001","00010","00100","01000","10000","11111"],"0":["01110","10001","10011","10101","11001","10001","01110"],"1":["00100","01100","00100","00100","00100","00100","01110"],"2":["01110","10001","00001","00010","00100","01000","11111"],"3":["11110","00001","00001","01110","00001","00001","11110"],"4":["00010","00110","01010","10010","11111","00010","00010"],"5":["11111","10000","11110","00001","00001","10001","01110"],"6":["00110","01000","10000","11110","10001","10001","01110"],"7":["11111","00001","00010","00100","01000","01000","01000"],"8":["01110","10001","10001","01110","10001","10001","01110"],"9":["01110","10001","10001","01111","00001","00010","01100"]," ":["00000","00000","00000","00000","00000","00000","00000"],"?":["01110","10001","00001","00010","00100","00000","00100"],
};

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function hex(red: number, green: number, blue: number): `#${string}` {
  const part = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  return `#${part(red)}${part(green)}${part(blue)}`;
}

function clamp01(value: number): number { return Math.max(0, Math.min(1, value)); }

function mixChannel(base: number, target: number, amount: number): number {
  return Math.round(base + (target - base) * clamp01(amount));
}

function validHex(value: string | undefined | null): value is string {
  return typeof value === "string" && isHexColor6(value.trim());
}

function sourceOf(input: ProjectIconInput): ProjectIconSource {
  if (typeof input === "string") return { title: input };
  const project = input.project;
  if (!project) return input;
  return {
    title: input.title ?? project.title,
    workspaceRoot: input.workspaceRoot ?? project.workspaceRoot,
    faviconPath: input.faviconPath ?? project.faviconPath,
    projectIcon: input.projectIcon ?? project.projectIcon,
    iconUrl: input.iconUrl ?? project.iconUrl,
  };
}

function titleOf(input: ProjectIconInput): string {
  const source = sourceOf(input);
  return source.title?.trim() || "project";
}

export function projectAccentHex(projectTitle: string, polarity: ProjectIconPolarity = "dark", explicitColor?: string | null): `#${string}` {
  if (validHex(explicitColor)) return explicitColor.trim().toLowerCase() as `#${string}`;
  const palette: readonly Rgb[] = [
    [217,119,87],[16,163,127],[99,102,241],[14,165,233],[245,158,11],[236,72,153],
    [132,204,22],[34,197,94],[6,182,212],[168,85,247],[239,68,68],[249,115,22],
  ];
  const color = palette[hashString(projectTitle.trim().toLowerCase() || "project") % palette.length] ?? [148,163,184];
  const target = polarity === "light" ? 35 : 245;
  const amount = polarity === "light" ? 0.08 : 0.2;
  return hex(
    mixChannel(color[0] ?? 0, target, amount),
    mixChannel(color[1] ?? 0, target, amount),
    mixChannel(color[2] ?? 0, target, amount),
  );
}

function metadataGlyph(input: ProjectIconInput): string | null {
  const meta = sourceOf(input).projectIcon;
  if (!meta?.value) return null;
  if (meta.kind === "emoji" || meta.kind === "monogram") return Array.from(meta.value)[0] ?? null;
  return null;
}

export function projectMonogramLetter(projectTitle: string): string {
  const first = Array.from(projectTitle.trim())[0];
  return (first ?? "?").toUpperCase();
}

function paeth(left: number, above: number, upperLeft: number): number {
  const estimate = left + above - upperLeft;
  const a = Math.abs(estimate - left);
  const b = Math.abs(estimate - above);
  const c = Math.abs(estimate - upperLeft);
  return a <= b && a <= c ? left : b <= c ? above : upperLeft;
}

function unpackPacked(row: Uint8Array, bitDepth: number, width: number): number[] {
  const mask = (1 << bitDepth) - 1;
  const values: number[] = [];
  const bits = bitDepth;
  for (let index = 0; index < width; index += 1) {
    const bit = index * bits;
    const byte = row[Math.floor(bit / 8)] ?? 0;
    const shift = 8 - bits - (bit % 8);
    values.push((byte >> shift) & mask);
  }
  return values;
}

function decodePng(data: Uint8Array): RasterImage | null {
  try {
    if (data.length < 8 || data[0] !== 0x89 || data[1] !== 0x50) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let offset = 8;
    let width = 0, height = 0, bitDepth = 8, colorType = 6, interlace = 0;
    const compressed: Uint8Array[] = [];
    let compressedLength = 0;
    let palette: Rgb[] = [];
    let transparency: number[] = [];
    while (offset + 8 <= data.length) {
      const length = view.getUint32(offset, false);
      const type = String.fromCharCode(data[offset + 4] ?? 0, data[offset + 5] ?? 0, data[offset + 6] ?? 0, data[offset + 7] ?? 0);
      if (offset + 12 + length > data.length) break;
      const body = data.subarray(offset + 8, offset + 8 + length);
      if (type === "IHDR") {
        width = view.getUint32(offset + 8, false); height = view.getUint32(offset + 12, false);
        bitDepth = data[offset + 16] ?? 8; colorType = data[offset + 17] ?? 6; interlace = data[offset + 20] ?? 0;
      } else if (type === "PLTE") {
        palette = [];
        for (let at = 0; at + 2 < body.length; at += 3) palette.push([body[at] ?? 0, body[at + 1] ?? 0, body[at + 2] ?? 0]);
      } else if (type === "tRNS") {
        transparency = Array.from(body);
      } else if (type === "IDAT") {
        compressed.push(body);
        compressedLength += body.length;
      } else if (type === "IEND") break;
      offset += length + 12;
    }
    if (!width || !height || width > MAX_FAVICON_DIMENSION || height > MAX_FAVICON_DIMENSION || interlace !== 0 || compressedLength === 0) return null;
    const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
    if (![0,2,3,4,6].includes(colorType) || ![1,2,4,8,16].includes(bitDepth)) return null;
    const bpp = Math.max(1, Math.ceil(channels * bitDepth / 8));
    const stride = Math.ceil(width * channels * bitDepth / 8);
    const joined = new Uint8Array(compressedLength);
    let joinedAt = 0;
    for (const chunk of compressed) {
      joined.set(chunk, joinedAt);
      joinedAt += chunk.length;
    }
    const expected = (stride + 1) * height;
    const raw = inflateSync(joined, { maxOutputLength: expected });
    if (raw.length < expected) return null;
    const pixels = new Uint8Array(width * height * 4);
    let previous = new Uint8Array(stride);
    let inputAt = 0;
    for (let y = 0; y < height; y += 1) {
      const filter = raw[inputAt] ?? 0;
      inputAt += 1;
      const scan = raw.subarray(inputAt, inputAt + stride);
      inputAt += stride;
      const row = new Uint8Array(stride);
      for (let x = 0; x < stride; x += 1) {
        const value = scan[x] ?? 0;
        const left = x >= bpp ? row[x - bpp] ?? 0 : 0;
        const above = previous[x] ?? 0;
        const upperLeft = x >= bpp ? previous[x - bpp] ?? 0 : 0;
        row[x] = filter === 1 ? (value + left) & 255
          : filter === 2 ? (value + above) & 255
          : filter === 3 ? (value + Math.floor((left + above) / 2)) & 255
          : filter === 4 ? (value + paeth(left, above, upperLeft)) & 255
          : value;
      }
      previous = row;
      for (let x = 0; x < width; x += 1) {
        const out = (y * width + x) * 4;
        let r = 0, g = 0, b = 0, a = 255;
        if (colorType === 6) {
          const at = x * channels * (bitDepth / 8);
          r = row[at] ?? 0; g = row[at + 1] ?? 0; b = row[at + 2] ?? 0; a = row[at + 3] ?? 255;
        } else if (colorType === 2) {
          const at = x * channels * (bitDepth / 8);
          r = row[at] ?? 0; g = row[at + 1] ?? 0; b = row[at + 2] ?? 0;
        } else if (colorType === 4) {
          const at = x * channels * (bitDepth / 8);
          r = g = b = row[at] ?? 0; a = row[at + 1] ?? 255;
        } else if (colorType === 3) {
          const index = bitDepth === 8 ? row[x] ?? 0 : unpackPacked(row, bitDepth, width)[x] ?? 0;
          const color = palette[index] ?? [0,0,0];
          r = color[0]; g = color[1]; b = color[2]; a = transparency[index] ?? 255;
        } else {
          const sample = bitDepth === 8 ? row[x] ?? 0 : bitDepth === 16 ? row[x * 2] ?? 0 : Math.round(((unpackPacked(row, bitDepth, width)[x] ?? 0) / ((1 << bitDepth) - 1)) * 255);
          r = g = b = sample;
        }
        pixels[out] = r; pixels[out + 1] = g; pixels[out + 2] = b; pixels[out + 3] = a;
      }
    }
    return { width, height, pixels };
  } catch { return null; }
}

function decodeIcoBmp(data: Uint8Array): RasterImage | null {
  try {
    if (data.length < 40) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const width = view.getInt32(4, true);
    const encodedHeight = view.getInt32(8, true);
    const height = Math.floor(Math.abs(encodedHeight) / 2);
    const bits = view.getUint16(14, true);
    const compression = view.getUint32(18, true);
    if (width <= 0 || height <= 0 || width > MAX_FAVICON_DIMENSION || height > MAX_FAVICON_DIMENSION) return null;
    if (compression !== 0 || (bits !== 32 && bits !== 24)) return null;
    const offset = view.getUint32(0, true) + (bits === 24 ? (view.getUint32(32, true) || 0) : 0);
    const rowSize = Math.floor((bits * width + 31) / 32) * 4;
    const pixels = new Uint8Array(width * height * 4);
    let alphaSeen = false;
    for (let y = 0; y < height; y += 1) {
      const sourceY = encodedHeight > 0 ? height - 1 - y : y;
      for (let x = 0; x < width; x += 1) {
        const source = offset + sourceY * rowSize + x * (bits / 8);
        const out = (y * width + x) * 4;
        pixels[out] = data[source + 2] ?? 0;
        pixels[out + 1] = data[source + 1] ?? 0;
        pixels[out + 2] = data[source] ?? 0;
        pixels[out + 3] = bits === 32 ? data[source + 3] ?? 0 : 255;
        if ((pixels[out + 3] ?? 0) > 0) alphaSeen = true;
      }
    }
    if (!alphaSeen) for (let at = 3; at < pixels.length; at += 4) pixels[at] = 255;
    return { width, height, pixels };
  } catch { return null; }
}

function decodeIco(data: Uint8Array): RasterImage | null {
  try {
    if (data.length < 6 || data[0] !== 0 || data[1] !== 0 || data[2] !== 1) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = view.getUint16(4, true);
    let bestOffset = 0, bestLength = 0, bestScore = -1;
    for (let index = 0; index < count; index += 1) {
      const at = 6 + index * 16;
      if (at + 16 > data.length) break;
      const width = data[at] || 256;
      const height = data[at + 1] || 256;
      const length = view.getUint32(at + 8, true);
      const offset = view.getUint32(at + 12, true);
      const score = Math.min(width, 64) * 1000 + Math.min(height, 64) - Math.abs(width - 32);
      if (score > bestScore && offset + length <= data.length) { bestScore = score; bestOffset = offset; bestLength = length; }
    }
    if (!bestLength) return null;
    const image = data.subarray(bestOffset, bestOffset + bestLength);
    return decodePng(image) ?? decodeIcoBmp(image);
  } catch { return null; }
}

function scaleRaster(source: RasterImage): Uint8Array {
  const pixels = createPixels(SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const sx = Math.min(source.width - 1, Math.floor((x + 0.5) * source.width / SIZE));
      const sy = Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / SIZE));
      const from = (sy * source.width + sx) * 4;
      const to = (y * SIZE + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) pixels[to + channel] = source.pixels[from + channel] ?? 0;
    }
  }
  // Favicons are displayed as rounded workspace tiles; soften the corners instead of hard-cropping.
  const mask = createPixels(SIZE);
  paintShape16(mask, roundedRect(0.15, 0.15, 15.7, 15.7, 4.0), "#ffffff", 1, SIZE);
  for (let index = 0; index < SIZE * SIZE; index += 1) {
    pixels[index * 4 + 3] = Math.round((pixels[index * 4 + 3] ?? 0) * ((mask[index * 4 + 3] ?? 0) / 255));
  }
  return pixels;
}

interface FaviconFile {
  readonly path: string;
  readonly mtimeMs: number;
  readonly size: number;
}

const faviconPixelCache = new LruCache<Uint8Array>(64);
/** Missing paths (until a deadline) and undecodable files (forever, keyed by mtime and size). */
const negativeFaviconCache = new Map<string, number>();

function rememberNegative(key: string, until: number): void {
  negativeFaviconCache.delete(key);
  negativeFaviconCache.set(key, until);
  while (negativeFaviconCache.size > NEGATIVE_CACHE_LIMIT) {
    const oldest = negativeFaviconCache.keys().next().value;
    if (oldest === undefined) break;
    negativeFaviconCache.delete(oldest);
  }
}

function isRemembered(key: string, now: number): boolean {
  const until = negativeFaviconCache.get(key);
  return until !== undefined && until > now;
}

function insideRoot(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function faviconCandidates(source: ProjectIconSource): string[] {
  const root = source.workspaceRoot;
  const candidates: string[] = [];
  const add = (path: string | null | undefined) => {
    if (!path) return;
    let resolved: string;
    if (isAbsolute(path)) resolved = path;
    else if (!root) return;
    else {
      // Relative favicon paths come from project metadata: they must stay inside the workspace.
      resolved = resolve(root, path);
      if (!insideRoot(root, resolved)) return;
    }
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };
  add(source.faviconPath);
  if (root) {
    for (const name of ["favicon.png", "favicon.ico", "public/favicon.png", "public/favicon.ico", "app/favicon.ico", "src/app/favicon.ico"]) {
      add(join(root, name));
    }
  }
  return candidates;
}

/** The first existing, plausibly sized favicon file, without reading or decoding it. */
function locateFavicon(source: ProjectIconSource): FaviconFile | null {
  const now = Date.now();
  for (const path of faviconCandidates(source)) {
    if (isRemembered(`missing:${path}`, now)) continue;
    try {
      const stat = statSync(path, { throwIfNoEntry: false });
      if (!stat || !stat.isFile() || stat.size === 0 || stat.size > MAX_FAVICON_BYTES) {
        rememberNegative(`missing:${path}`, now + MISSING_FAVICON_TTL_MS);
        continue;
      }
      if (isRemembered(`bad:${path}:${stat.mtimeMs}:${stat.size}`, now)) continue;
      return { path, mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
      rememberNegative(`missing:${path}`, now + MISSING_FAVICON_TTL_MS);
    }
  }
  return null;
}

function faviconStamp(file: FaviconFile | null): string {
  return file ? `${file.path}@${file.mtimeMs}:${file.size}` : "";
}

function loadFaviconPixels(file: FaviconFile): Uint8Array | null {
  const key = faviconStamp(file);
  const cached = faviconPixelCache.get(key);
  if (cached) return cached;
  try {
    const data = readFileSync(file.path);
    const decoded = file.path.toLowerCase().endsWith(".ico") ? decodeIco(data) : decodePng(data);
    if (decoded) return faviconPixelCache.set(key, scaleRaster(decoded));
  } catch { /* undecodable: remembered below */ }
  rememberNegative(`bad:${file.path}:${file.mtimeMs}:${file.size}`, Number.POSITIVE_INFINITY);
  return null;
}

function paintScaledLetter(pixels: Uint8Array, letter: string, color: Rgb): void {
  const glyph = FONT[letter.toUpperCase()] ?? FONT["?"] ?? FONT[" "];
  const cell = 3.2;
  const width = 5 * cell;
  const x0 = (SIZE - width) / 2;
  const y0 = 5;
  for (let row = 0; row < FONT_HEIGHT; row += 1) {
    const line = glyph?.[row] ?? "00000";
    for (let column = 0; column < line.length; column += 1) {
      if (line[column] !== "1") continue;
      for (let py = 0; py < cell; py += 1) {
        for (let px = 0; px < cell; px += 1) {
          const x = Math.floor(x0 + column * cell + px);
          const y = Math.floor(y0 + row * cell + py);
          // Slight vertical highlight creates a crisp anti-aliased tile without muddying the glyph.
          blendPixel(pixels, x, y, color, row === 0 ? 0.9 : 1, SIZE);
        }
      }
    }
  }
}

function renderGeneratedProjectIcon(input: ProjectIconInput, polarity: ProjectIconPolarity): Uint8Array {
  const title = titleOf(input);
  const meta = sourceOf(input).projectIcon;
  const accent = projectAccentHex(title, polarity, meta?.color ?? null);
  const pixels = createPixels(SIZE);
  const accentChannels = hexChannels(accent);
  const target = polarity === "light" ? 255 : 10;
  const bg: Rgb = [
    mixChannel(accentChannels[0], target, polarity === "light" ? 0.18 : 0.16),
    mixChannel(accentChannels[1], target, polarity === "light" ? 0.18 : 0.16),
    mixChannel(accentChannels[2], target, polarity === "light" ? 0.18 : 0.16),
  ];
  const fg: Rgb = polarity === "light" ? [255,255,255] : [15,23,42];
  paintShape16(pixels, roundedRect(0.1, 0.1, 15.8, 15.8, 4.2), hex(bg[0], bg[1], bg[2]), 1, SIZE);
  paintShape16(pixels, roundedRect(0.35, 0.35, 15.3, 10.5, 3.8), hex(
    mixChannel(accentChannels[0], 255, 0.12), mixChannel(accentChannels[1], 255, 0.12), mixChannel(accentChannels[2], 255, 0.12),
  ), 0.24, SIZE);
  if (meta?.kind === "lucide") {
    // Compact lucide-style project glyph: a crisp folder mark, colorized by metadata.
    paintShape16(pixels, roundedRect(4, 5, 8, 7, 1.1), accent, 1, SIZE);
    paintShape16(pixels, roundedRect(4, 3.7, 4.3, 2.2, 0.8), accent, 1, SIZE);
    paintShape16(pixels, roundedRect(5, 7.1, 5.5, 1.1, 0.4), polarity === "light" ? "#ffffff" : "#0f172a", 0.5, SIZE);
  } else {
    const monogram = meta?.kind === "monogram" && meta.value ? (Array.from(meta.value)[0] ?? projectMonogramLetter(title)) : projectMonogramLetter(title);
    paintScaledLetter(pixels, monogram, fg);
  }
  return pixels;
}

function wantsFavicon(source: ProjectIconSource): boolean {
  return source.projectIcon?.kind === "favicon" || Boolean(source.faviconPath) || Boolean(source.workspaceRoot);
}

function renderProjectPixels(input: ProjectIconInput, polarity: ProjectIconPolarity, favicon: FaviconFile | null): Uint8Array {
  const pixels = favicon ? loadFaviconPixels(favicon) : null;
  return pixels ?? renderGeneratedProjectIcon(input, polarity);
}

function locateFor(input: ProjectIconInput): FaviconFile | null {
  const source = sourceOf(input);
  return wantsFavicon(source) ? locateFavicon(source) : null;
}

function cacheKey(input: ProjectIconInput, polarity: ProjectIconPolarity, favicon: FaviconFile | null): string {
  const source = sourceOf(input);
  return [
    titleOf(input), polarity, source.workspaceRoot ?? "", source.faviconPath ?? "", source.projectIcon?.kind ?? "",
    source.projectIcon?.value ?? "", source.projectIcon?.color ?? "", faviconStamp(favicon),
  ].join(":");
}

const projectImageCache = new LruCache<Image>();

export function getProjectIconImage(projectTitle: string, polarity: ProjectIconPolarity = "dark", source: ProjectIconSource = {}): Image {
  const input: ProjectIconInput = { ...source, title: projectTitle };
  const favicon = locateFor(input);
  const key = cacheKey(input, polarity, favicon);
  return projectImageCache.get(key) ?? projectImageCache.set(key, createImage(renderProjectPixels(input, polarity, favicon), SIZE, SIZE));
}

export function getProjectIconGlyph(
  projectTitle: string,
  polarity: ProjectIconPolarity = "dark",
  source: ProjectIconSource = {},
): { glyph: string; fg: `#${string}` } {
  const input: ProjectIconInput = { ...source, title: projectTitle };
  const explicit = metadataGlyph(input);
  const metaColor = sourceOf(input).projectIcon?.color;
  return {
    glyph: explicit ?? projectMonogramLetter(projectTitle),
    fg: projectAccentHex(projectTitle, polarity, metaColor ?? null),
  };
}

export interface DrawProjectIconOptions {
  readonly polarity?: ProjectIconPolarity;
  readonly preferPixelImage?: boolean;
  readonly surfaceBg?: Color;
}

const projectFrameImageCache = new WeakMap<Frame, LruCache<Image>>();

function getProjectIconImageForFrame(frame: Frame, input: ProjectIconInput, polarity: ProjectIconPolarity, surfaceBg?: string | number): Image {
  let cache = projectFrameImageCache.get(frame);
  if (!cache) {
    cache = new LruCache<Image>();
    projectFrameImageCache.set(frame, cache);
  }
  const favicon = locateFor(input);
  const cellAspectRatio = resolveTerminalCellAspectRatio();
  const key = `${cacheKey(input, polarity, favicon)}:${surfaceBgCacheKey(surfaceBg, polarity)}:${cellAspectCacheKey(cellAspectRatio)}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const padded = padSquareRgbaForSlot(
    renderProjectPixels(input, polarity, favicon),
    SIZE,
    cellAspectRatio,
    ICON_COLUMNS,
    1,
  );
  return cache.set(key, createImage(compositeOntoSurface(padded.rgba, surfaceBg, polarity), padded.width, padded.height));
}

/**
 * Draws a 32×32 workspace favicon or monogram tile through Kitty graphics in a two-cell slot.
 * Without Kitty graphics (or in a one-cell slot) it draws the project's crisp colored monogram on
 * `surfaceBg`. The returned width is the slot width, so labels stay aligned.
 */
export function drawProjectIcon(
  frame: Frame,
  rect: Rect,
  projectTitle: string,
  options: DrawProjectIconOptions & ProjectIconSource = {},
): number {
  if (rect.columns <= 0 || rect.rows <= 0) return 0;
  const input: ProjectIconInput = {
    project: options.project,
    title: projectTitle,
    workspaceRoot: options.workspaceRoot,
    faviconPath: options.faviconPath,
    projectIcon: options.projectIcon,
    iconUrl: options.iconUrl,
  };
  const polarity = options.polarity ?? resolveTerminalPolarity();
  const columns = options.preferPixelImage !== false && rect.columns >= ICON_COLUMNS ? ICON_COLUMNS : 1;
  const slot: Rect = { x: rect.x, y: rect.y, columns, rows: 1 };
  if (columns === ICON_COLUMNS && frame.graphics) {
    drawImage(frame, slot, getProjectIconImageForFrame(frame, input, polarity, options.surfaceBg));
    applyImageSurfaceBg(frame, slot, options.surfaceBg, polarity);
    return columns;
  }
  const fallback = getProjectIconGlyph(projectTitle, polarity, sourceOf(input));
  const style = { fg: fallback.fg, bold: true, ...(options.surfaceBg === undefined ? {} : { bg: options.surfaceBg }) };
  text(frame, slot.x, slot.y, columns === ICON_COLUMNS ? `${fallback.glyph} ` : fallback.glyph, style, slot);
  return columns;
}

export function resetProjectIconCache(frame?: Frame): void {
  projectImageCache.clear();
  faviconPixelCache.clear();
  negativeFaviconCache.clear();
  if (frame) projectFrameImageCache.delete(frame);
}
