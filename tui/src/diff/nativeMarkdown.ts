import { createRequire } from "node:module";
import { mergeStyles, type Line, type StyleInput, type Styles, type Theme } from "tui";
import type { HighlightedMarkdown } from "./markdown.ts";
import { resolveRuneHighlightsLibPath } from "./runeBackend.ts";

export type RenderedTerminalRole =
  | "default"
  | "heading"
  | "muted"
  | "code"
  | "link"
  | "accent"
  | "success"
  | "warning"
  | "quote"
  | "table_border";

export type RenderedTerminalRoleName = RenderedTerminalRole | (string & {});

export interface RenderedTerminalSpan {
  readonly text: string;
  readonly fg?: `#${string}`;
  readonly role?: RenderedTerminalRoleName;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikethrough?: boolean;
  readonly dim?: boolean;
}

export type RenderedTerminalLine = readonly RenderedTerminalSpan[];

export interface NativeMarkdownBackendOptions {
  readonly libraryPath?: string;
  readonly maxCacheEntries?: number;
  readonly cacheScope?: string;
}

export interface NativeMarkdownLinesOptions {
  readonly streaming?: boolean;
}

export interface NativeMarkdownBackend {
  readonly name: "rune-markdown";
  renderToLines(
    source: string,
    columns: number,
    options?: NativeMarkdownLinesOptions,
  ): readonly RenderedTerminalLine[] | null;
  cacheStats(): { readonly size: number; readonly hits: number; readonly misses: number };
  clearCache(): void;
}

export interface NativeHighlightedMarkdownOptions extends NativeMarkdownBackendOptions {
  readonly backend?: NativeMarkdownBackend | null;
}

export interface NativeHighlightedMarkdown extends HighlightedMarkdown {
  readonly backendName: string;
  lines(source: string, columns: number, options?: NativeMarkdownLinesOptions): Line[];
  cacheStats(): { readonly size: number; readonly hits: number; readonly misses: number };
  clearCache(): void;
}

type FfiFunction = (...args: unknown[]) => unknown;

interface NativeSymbolTable {
  readonly t3_md_render_json: FfiFunction;
  readonly t3_hl_free: FfiFunction;
}

interface BunFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly args: readonly string[]; readonly returns: string }>,
  ) => { readonly symbols: Partial<NativeSymbolTable> };
  readonly toArrayBuffer: (pointer: unknown, byteOffset: number, byteLength: number) => ArrayBuffer;
}

interface PorfforFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly arguments: readonly string[]; readonly return: string }>,
  ) => { readonly functions: Partial<NativeSymbolTable> };
  readonly toArrayBuffer: (pointer: unknown, byteLength: number) => ArrayBuffer;
}

interface NativeRuntime {
  readonly renderJson: (
    source: Uint8Array,
    sourceLength: number,
    columns: number,
    streaming: number,
    outLength: BigUint64Array,
  ) => unknown;
  readonly free: (pointer: unknown, length: number) => void;
  readonly read: (pointer: unknown, length: number) => Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const nodeRequire = createRequire(import.meta.url);
const backendCache = new Map<string, NativeMarkdownBackend>();

function asBunFfi(value: unknown): BunFfiLike | null {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const candidate = value as Partial<BunFfiLike>;
  if (typeof candidate.dlopen !== "function" || typeof candidate.toArrayBuffer !== "function") return null;
  return candidate as BunFfiLike;
}

function asPorfforFfi(value: unknown): PorfforFfiLike | null {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const candidate = value as Partial<PorfforFfiLike>;
  if (typeof candidate.dlopen !== "function" || typeof candidate.toArrayBuffer !== "function") return null;
  return candidate as PorfforFfiLike;
}

function globalBunFfi(): BunFfiLike | null {
  const bun = (globalThis as { readonly Bun?: { readonly FFI?: unknown } }).Bun;
  return asBunFfi(bun?.FFI);
}

function requiredNodeFfi(): PorfforFfiLike | null {
  try {
    // Keep this literal specifier exactly as written: Porffor's module linker uses it to
    // compile node:ffi into native binaries even though the call is inside a fallback path.
    return asPorfforFfi(nodeRequire("node:ffi"));
  } catch {
    return null;
  }
}

function createBunRuntime(ffi: BunFfiLike, libraryPath: string): NativeRuntime | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_md_render_json: {
        args: ["ptr", "usize", "u32", "u8", "ptr"],
        returns: "ptr",
      },
      t3_hl_free: { args: ["ptr", "usize"], returns: "void" },
    });
    const symbols = library.symbols;
    const renderJson = symbols.t3_md_render_json;
    const free = symbols.t3_hl_free;
    if (typeof renderJson !== "function" || typeof free !== "function") return null;

    return {
      renderJson: (source, sourceLength, columns, streaming, outLength) =>
        renderJson(source, sourceLength, columns, streaming, outLength),
      free: (pointer, length) => {
        free(pointer, length);
      },
      read: (pointer, length) => new Uint8Array(ffi.toArrayBuffer(pointer, 0, length)),
    };
  } catch {
    return null;
  }
}

function createPorfforRuntime(ffi: PorfforFfiLike, libraryPath: string): NativeRuntime | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_md_render_json: {
        arguments: ["pointer", "uint64", "uint32", "uint8", "pointer"],
        return: "pointer",
      },
      t3_hl_free: { arguments: ["pointer", "uint64"], return: "void" },
    });
    const functions = library.functions;
    const renderJson = functions.t3_md_render_json;
    const free = functions.t3_hl_free;
    if (typeof renderJson !== "function" || typeof free !== "function") return null;

    return {
      renderJson: (source, sourceLength, columns, streaming, outLength) =>
        renderJson(source, sourceLength, columns, streaming, outLength),
      free: (pointer, length) => {
        free(pointer, length);
      },
      read: (pointer, length) => new Uint8Array(ffi.toArrayBuffer(pointer, length)),
    };
  } catch {
    return null;
  }
}

function createNativeRuntime(libraryPath: string): NativeRuntime | null {
  const bunFfi = globalBunFfi();
  if (bunFfi) {
    const runtime = createBunRuntime(bunFfi, libraryPath);
    if (runtime) return runtime;
  }

  const nodeFfi = requiredNodeFfi();
  if (!nodeFfi) return null;
  return createPorfforRuntime(nodeFfi, libraryPath);
}

function isNullPointer(pointer: unknown): boolean {
  return pointer == null || pointer === 0 || pointer === 0n;
}

function isHexColor(value: string): value is `#${string}` {
  if (value.length !== 7 || value[0] !== "#") return false;
  for (let index = 1; index < 7; index += 1) {
    const code = value.charCodeAt(index);
    const isHex = (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
    if (!isHex) return false;
  }
  return true;
}

function booleanField(record: Record<string, unknown>, key: string): boolean | undefined | null {
  const value = record[key];
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : null;
}

function parseRenderedLines(json: string): readonly RenderedTerminalLine[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const lines: RenderedTerminalLine[] = [];
  for (const lineValue of parsed) {
    if (!Array.isArray(lineValue)) return null;
    const line: RenderedTerminalSpan[] = [];
    for (const spanValue of lineValue) {
      if (typeof spanValue !== "object" || spanValue === null || Array.isArray(spanValue)) return null;
      const record = spanValue as Record<string, unknown>;
      if (typeof record.text !== "string") return null;

      const span: {
        text: string;
        fg?: `#${string}`;
        role?: RenderedTerminalRoleName;
        bold?: boolean;
        italic?: boolean;
        underline?: boolean;
        strikethrough?: boolean;
        dim?: boolean;
      } = { text: record.text };
      if (record.fg !== undefined) {
        if (typeof record.fg !== "string" || !isHexColor(record.fg)) return null;
        span.fg = record.fg;
      }
      if (record.role !== undefined) {
        if (typeof record.role !== "string") return null;
        span.role = record.role as RenderedTerminalRoleName;
      }
      for (const key of ["bold", "italic", "underline", "strikethrough", "dim"] as const) {
        const value = booleanField(record, key);
        if (value === null) return null;
        if (value !== undefined) span[key] = value;
      }
      line.push(span);
    }
    lines.push(line);
  }
  return lines;
}

function renderWithRuntime(
  runtime: NativeRuntime,
  source: string,
  columns: number,
  streaming: boolean,
): readonly RenderedTerminalLine[] | null {
  const sourceBytes = textEncoder.encode(source);
  const outLength = new BigUint64Array(1);
  const width = Math.max(1, Math.min(0xffffffff, Math.floor(columns)));
  const pointer = runtime.renderJson(sourceBytes, sourceBytes.byteLength, width, streaming ? 1 : 0, outLength);
  if (isNullPointer(pointer)) return null;

  const length = Number(outLength[0] ?? 0n);
  if (!Number.isSafeInteger(length) || length <= 0) return null;

  let json: string;
  try {
    json = textDecoder.decode(runtime.read(pointer, length));
  } finally {
    runtime.free(pointer, length);
  }
  return parseRenderedLines(json);
}

/** Synchronously creates the native Rust Markdown renderer backed by the rune-highlights FFI library. */
export function createNativeMarkdownBackend(options: NativeMarkdownBackendOptions = {}): NativeMarkdownBackend | null {
  const libraryPath = resolveRuneHighlightsLibPath(options.libraryPath);
  if (!libraryPath) return null;

  const cacheKey = `${libraryPath}\0${Math.max(1, options.maxCacheEntries ?? 256)}\0${options.cacheScope ?? "shared"}`;
  const cachedBackend = backendCache.get(cacheKey);
  if (cachedBackend) return cachedBackend;

  const runtime = createNativeRuntime(libraryPath);
  if (!runtime) return null;

  const maxEntries = Math.max(1, options.maxCacheEntries ?? 256);
  const cache = new Map<string, readonly RenderedTerminalLine[]>();
  let hits = 0;
  let misses = 0;

  const backend: NativeMarkdownBackend = {
    name: "rune-markdown",
    renderToLines(source, columns, renderOptions = {}) {
      const width = Math.max(1, Math.floor(columns));
      const streaming = renderOptions.streaming === true;
      const key = `${width}\0${streaming ? 1 : 0}\0${source}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        hits += 1;
        cache.delete(key);
        cache.set(key, cached);
        return cached;
      }

      misses += 1;
      let rendered: readonly RenderedTerminalLine[] | null = null;
      try {
        rendered = renderWithRuntime(runtime, source, width, streaming);
      } catch {
        rendered = null;
      }
      if (rendered === null) return null;

      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, rendered);
      return rendered;
    },
    cacheStats() {
      return { size: cache.size, hits, misses };
    },
    clearCache() {
      cache.clear();
      hits = 0;
      misses = 0;
    },
  };
  backendCache.set(cacheKey, backend);
  return backend;
}

function roleStyle(role: RenderedTerminalRoleName | undefined, theme: Theme): StyleInput {
  switch (role) {
    case "heading":
      return theme.heading;
    case "muted":
    case "quote":
      return theme.muted;
    case "code":
      return theme.code;
    case "link":
      return theme.link;
    case "accent":
      return theme.primary;
    case "success":
      return theme.success;
    case "warning":
      return { fg: 3 };
    case "table_border":
      return theme.border;
    default:
      return {};
  }
}

function inputForSpan(span: RenderedTerminalSpan, theme: Theme): StyleInput {
  const over: StyleInput = {};
  if (span.fg) over.fg = span.fg;
  if (span.bold) over.bold = true;
  if (span.italic) over.italic = true;
  if (span.underline) over.underline = true;
  if (span.strikethrough) over.strikethrough = true;
  if (span.dim) over.dim = true;
  return mergeStyles(roleStyle(span.role, theme), over);
}

function compileRenderedLines(
  rendered: readonly RenderedTerminalLine[],
  styles: Styles,
  theme: Theme,
): Line[] {
  return rendered.map((renderedLine) => {
    const line: Line = [];
    for (const span of renderedLine) {
      if (span.text.length === 0) continue;
      const style = styles.style(inputForSpan(span, theme));
      const last = line[line.length - 1];
      if (last && last.style === style) last.text += span.text;
      else line.push({ text: span.text, style });
    }
    return line;
  });
}

function plainFallbackLines(source: string, styles: Styles): Line[] {
  const plain = styles.style({});
  return source.replace(/\r\n?/g, "\n").split("\n").map((row) => (row.length > 0 ? [{ text: row, style: plain }] : []));
}

/**
 * Creates a `HighlightedMarkdown` implementation whose Markdown parsing, GFM layout, streaming
 * stabilization, and fenced-code syntax colors all come from the native Rust shared library.
 * The optional fallback is used only when the library or an individual FFI call is unavailable.
 */
export function createNativeHighlightedMarkdown(
  styles: Styles,
  theme: Theme,
  fallbackMarkdown?: HighlightedMarkdown,
  options: NativeHighlightedMarkdownOptions = {},
): NativeHighlightedMarkdown {
  const backend = options.backend === undefined ? createNativeMarkdownBackend(options) : options.backend;
  const maxEntries = Math.max(1, options.maxCacheEntries ?? 512);
  const cache = new Map<string, Line[]>();
  let hits = 0;
  let misses = 0;

  const renderFallback = (source: string, columns: number): Line[] => {
    if (fallbackMarkdown) return fallbackMarkdown.lines(source, columns);
    return plainFallbackLines(source, styles);
  };

  return {
    backendName: backend?.name ?? "fallback",
    lines(source, columns, lineOptions = {}) {
      const width = Math.max(1, Math.floor(columns));
      const streaming = lineOptions.streaming === true;
      const key = `${width}\0${streaming ? 1 : 0}\0${source}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        hits += 1;
        cache.delete(key);
        cache.set(key, cached);
        return cached;
      }

      misses += 1;
      const rendered = backend?.renderToLines(source, width, { streaming });
      const result = rendered ? compileRenderedLines(rendered, styles, theme) : renderFallback(source, width);
      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, result);
      return result;
    },
    cacheStats() {
      return { size: cache.size, hits, misses };
    },
    clearCache() {
      cache.clear();
      hits = 0;
      misses = 0;
    },
  };
}
