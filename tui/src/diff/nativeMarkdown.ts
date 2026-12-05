import { clusterAt, clusterEnd, clusterWidth, mergeStyles, truncate, widthOf, type Line, type StyleInput, type Styles, type Theme } from "tui";
import {
  createUint64OutParam,
  getNodeFfi,
  readUint64OutParam,
  uint64Argument,
  type PorfforNodeFfi,
} from "../platform/nodeFfi.ts";
import { resolveTerminalPolarity, type T3ThemeModeInput, type TerminalPolarity } from "../platform/terminalTheme.ts";
import { createT3ElevatedSurfaceInputs } from "../ui/theme.ts";
import {
  compileHighlightedTokenLines,
  wrapHighlightedLine,
  type HighlightBackend,
  type HighlightedTokenSpan,
} from "./highlighter.ts";
import type { HighlightedMarkdown } from "./markdown.ts";
import { createRuneHighlightBackend, resolveRuneHighlightsLibPath } from "./runeBackend.ts";
import {
  parseT3MarkdownAstJson,
  resolveT3InlineCodeLinkTarget,
  resolveT3MarkdownLinkTarget,
  type T3MarkdownAstDocument,
  type T3MarkdownBlock,
  type T3MarkdownLinkTarget,
  type T3MarkdownSpan,
} from "./t3MarkdownLinks.ts";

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
  readonly onCopyCode?: (code: string) => void;
  readonly polarity?: TerminalPolarity;
  readonly workspaceCwd?: string;
}

export interface MarkdownCodeCopyTarget {
  readonly key: string;
  readonly language: string;
  readonly code: string;
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly label: string;
  readonly onCopyCode?: (code: string) => void;
  copy(clipboard?: (code: string) => void): void;
}

export interface MarkdownLinkHitTarget {
  readonly lineIndex: number;
  readonly startCol: number;
  readonly endCol: number;
  readonly target: T3MarkdownLinkTarget;
}

export interface MarkdownLinkLineTarget {
  readonly target: T3MarkdownLinkTarget;
  readonly startCol: number;
  readonly endCol: number;
}

export interface NativeMarkdownRenderResult {
  readonly lines: Line[];
  readonly copyTargets: readonly MarkdownCodeCopyTarget[];
  readonly linkTargets: readonly MarkdownLinkHitTarget[];
}

export interface MarkdownCodeCopyLineTarget {
  readonly target: MarkdownCodeCopyTarget;
  readonly column: number;
  readonly width: number;
}

export interface NativeMarkdownBackend {
  readonly name: "rune-markdown";
  renderToLines(
    source: string,
    columns: number,
    options?: NativeMarkdownLinesOptions,
  ): readonly RenderedTerminalLine[] | null;
  renderAst?(
    source: string,
    columns: number,
    options?: NativeMarkdownLinesOptions,
  ): T3MarkdownAstDocument | null;
  cacheStats(): { readonly size: number; readonly hits: number; readonly misses: number };
  clearCache(): void;
}

export interface NativeHighlightedMarkdownOptions extends NativeMarkdownBackendOptions {
  readonly backend?: NativeMarkdownBackend | null;
  readonly highlightBackend?: HighlightBackend | null;
  readonly themeMode?: T3ThemeModeInput;
}

export interface NativeHighlightedMarkdown extends HighlightedMarkdown {
  readonly backendName: string;
  lines(source: string, columns: number, options?: NativeMarkdownLinesOptions): Line[];
  render(source: string, columns: number, options?: NativeMarkdownLinesOptions): NativeMarkdownRenderResult;
  cacheStats(): { readonly size: number; readonly hits: number; readonly misses: number };
  clearCache(): void;
}

type FfiFunction = (...args: unknown[]) => unknown;

interface NativeSymbolTable {
  readonly t3_md_render_json: FfiFunction;
  readonly t3_md_render_ast_json?: FfiFunction;
  readonly t3_hl_free: FfiFunction;
}

interface BunFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly args: readonly string[]; readonly returns: string }>,
  ) => { readonly symbols: Partial<NativeSymbolTable> };
  readonly toArrayBuffer: (pointer: unknown, byteOffset: number, byteLength: number) => ArrayBuffer;
}

interface NativeRuntime {
  readonly renderJson: (
    source: Uint8Array,
    sourceLength: number,
    columns: number,
    streaming: number,
    outLength: Uint8Array,
  ) => unknown;
  readonly renderAstJson?: (
    source: Uint8Array,
    sourceLength: number,
    columns: number,
    streaming: number,
    outLength: Uint8Array,
  ) => unknown;
  readonly free: (pointer: unknown, length: number) => void;
  readonly read: (pointer: unknown, length: number) => Uint8Array;
}

type MarkdownSegment =
  | { readonly kind: "markdown"; readonly source: string }
  | {
      readonly kind: "code";
      readonly source: string;
      readonly lang?: string;
      readonly info?: string;
      readonly closed: boolean;
    };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const backendCache = new Map<string, NativeMarkdownBackend>();
const copyTargetsByLinePart = new WeakMap<object, readonly MarkdownCodeCopyTarget[]>();
const linkTargetsByLinePart = new WeakMap<object, readonly Omit<MarkdownLinkHitTarget, "lineIndex">[]>();
const copyFeedbackUntil = new Map<string, number>();
const copyCallbackIds = new WeakMap<(code: string) => void, number>();
let nextCopyCallbackId = 1;
let nextMarkdownRendererId = 1;

export const MARKDOWN_CODE_COPY_FEEDBACK_MS = 1200;
const OPEN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function asBunFfi(value: unknown): BunFfiLike | null {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const candidate = value as Partial<BunFfiLike>;
  if (typeof candidate.dlopen !== "function" || typeof candidate.toArrayBuffer !== "function") return null;
  return candidate as BunFfiLike;
}

function globalBunFfi(): BunFfiLike | null {
  const bun = (globalThis as { readonly Bun?: { readonly FFI?: unknown } }).Bun;
  return asBunFfi(bun?.FFI);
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
    let renderAstJson = symbols.t3_md_render_ast_json;
    if (typeof renderAstJson !== "function") {
      try {
        renderAstJson = ffi.dlopen(libraryPath, {
          t3_md_render_ast_json: {
            args: ["ptr", "usize", "u32", "u8", "ptr"],
            returns: "ptr",
          },
        }).symbols.t3_md_render_ast_json;
      } catch {}
    }
    const free = symbols.t3_hl_free;
    if (typeof renderJson !== "function" || typeof free !== "function") return null;

    return {
      renderJson: (source, sourceLength, columns, streaming, outLength) =>
        renderJson(source, sourceLength, columns, streaming, outLength),
      ...(typeof renderAstJson === "function"
        ? {
            renderAstJson: (source: Uint8Array, sourceLength: number, columns: number, streaming: number, outLength: Uint8Array) =>
              renderAstJson(source, sourceLength, columns, streaming, outLength),
          }
        : {}),
      free: (pointer, length) => {
        free(pointer, length);
      },
      read: (pointer, length) => new Uint8Array(ffi.toArrayBuffer(pointer, 0, length)),
    };
  } catch {
    return null;
  }
}

function createPorfforRuntime(ffi: PorfforNodeFfi, libraryPath: string): NativeRuntime | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_md_render_json: {
        arguments: ["buffer", "uint64", "uint32", "uint8", "buffer"],
        return: "pointer",
      },
      t3_hl_free: { arguments: ["pointer", "uint64"], return: "void" },
    });
    const functions = library.functions;
    const renderJson = functions.t3_md_render_json;
    let renderAstJson = functions.t3_md_render_ast_json;
    if (typeof renderAstJson !== "function") {
      try {
        renderAstJson = ffi.dlopen(libraryPath, {
          t3_md_render_ast_json: {
            arguments: ["buffer", "uint64", "uint32", "uint8", "buffer"],
            return: "pointer",
          },
        }).functions.t3_md_render_ast_json;
      } catch {}
    }
    const free = functions.t3_hl_free;
    if (typeof renderJson !== "function" || typeof free !== "function") return null;

    return {
      renderJson: (source, sourceLength, columns, streaming, outLength) =>
        renderJson(source, uint64Argument(sourceLength), columns, streaming, outLength),
      ...(typeof renderAstJson === "function"
        ? {
            renderAstJson: (source: Uint8Array, sourceLength: number, columns: number, streaming: number, outLength: Uint8Array) =>
              renderAstJson(source, uint64Argument(sourceLength), columns, streaming, outLength),
          }
        : {}),
      free: (pointer, length) => {
        free(pointer, uint64Argument(length));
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

  const nodeFfi = getNodeFfi();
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
  const outLength = createUint64OutParam();
  const width = Math.max(1, Math.min(0xffffffff, Math.floor(columns)));
  const pointer = runtime.renderJson(sourceBytes, sourceBytes.byteLength, width, streaming ? 1 : 0, outLength);
  if (isNullPointer(pointer)) return null;

  const length = readUint64OutParam(outLength);
  if (!Number.isSafeInteger(length) || length <= 0) return null;

  let json: string;
  try {
    json = textDecoder.decode(runtime.read(pointer, length));
  } finally {
    runtime.free(pointer, length);
  }
  return parseRenderedLines(json);
}

function renderAstWithRuntime(
  runtime: NativeRuntime,
  source: string,
  columns: number,
  streaming: boolean,
): T3MarkdownAstDocument | null {
  if (runtime.renderAstJson === undefined) return null;
  const sourceBytes = textEncoder.encode(source);
  const outLength = createUint64OutParam();
  const width = Math.max(1, Math.min(0xffffffff, Math.floor(columns)));
  const pointer = runtime.renderAstJson(sourceBytes, sourceBytes.byteLength, width, streaming ? 1 : 0, outLength);
  if (isNullPointer(pointer)) return null;
  const length = readUint64OutParam(outLength);
  if (!Number.isSafeInteger(length) || length <= 0) return null;
  let json: string;
  try {
    json = textDecoder.decode(runtime.read(pointer, length));
  } finally {
    runtime.free(pointer, length);
  }
  return parseT3MarkdownAstJson(json);
}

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
    renderAst(source, columns, renderOptions = {}) {
      try {
        return renderAstWithRuntime(runtime, source, Math.max(1, Math.floor(columns)), renderOptions.streaming === true);
      } catch {
        return null;
      }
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

function fenceLanguage(info: string): string | undefined {
  let first = info.trim().split(/\s+/)[0] ?? "";
  if (first.startsWith("{") && first.endsWith("}")) first = first.slice(1, -1);
  if (first.startsWith(".")) first = first.slice(1);
  first = first.replace(/\{.*$/, "");
  return first || undefined;
}

function closingFence(line: string, marker: string): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  const candidate = match?.[1];
  return candidate !== undefined && candidate[0] === marker[0] && candidate.length >= marker.length;
}

export function splitMarkdownFenceSegments(source: string): readonly MarkdownSegment[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const segments: MarkdownSegment[] = [];
  let markdown: string[] = [];
  const flushMarkdown = () => {
    if (markdown.length === 0) return;
    segments.push({ kind: "markdown", source: markdown.join("\n") });
    markdown = [];
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = OPEN_FENCE.exec(line);
    if (!fence) {
      markdown.push(line);
      index += 1;
      continue;
    }

    flushMarkdown();
    const marker = fence[1] ?? "```";
    const info = (fence[2] ?? "").trim();
    const body: string[] = [];
    index += 1;
    let closed = false;
    while (index < lines.length && !closingFence(lines[index] ?? "", marker)) {
      body.push(lines[index] ?? "");
      index += 1;
    }
    if (index < lines.length) {
      closed = true;
      index += 1;
    }
    segments.push({
      kind: "code",
      source: body.join("\n"),
      ...(fenceLanguage(info) ? { lang: fenceLanguage(info) } : {}),
      ...(info ? { info } : {}),
      closed,
    });
  }
  flushMarkdown();
  const normalized: MarkdownSegment[] = [];
  for (const [index, segment] of segments.entries()) {
    if (segment.kind !== "markdown") {
      normalized.push(segment);
      continue;
    }
    let rows = segment.source.split("\n");
    if (index > 0) while (rows[0] === "") rows = rows.slice(1);
    if (index < segments.length - 1) while (rows[rows.length - 1] === "") rows = rows.slice(0, -1);
    if (rows.length > 0) normalized.push({ kind: "markdown", source: rows.join("\n") });
  }
  return normalized;
}

function blank(line: Line | undefined): boolean {
  return line === undefined || line.every((span) => span.text.trim() === "");
}

function appendSpan(line: Line, text: string, style: number): void {
  if (!text) return;
  const last = line[line.length - 1];
  if (last && last.style === style) last.text += text;
  else line.push({ text, style });
}

function lineWidth(line: Line): number {
  return line.reduce((width, span) => width + widthOf(span.text), 0);
}

function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function activeCopyKeys(now = Date.now()): string {
  for (const [key, until] of copyFeedbackUntil) {
    if (until <= now) copyFeedbackUntil.delete(key);
  }
  return [...copyFeedbackUntil.keys()].sort().join("|");
}

function isCopyTargetCopied(key: string): boolean {
  const until = copyFeedbackUntil.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  copyFeedbackUntil.delete(key);
  return false;
}

export function clearMarkdownCodeCopyFeedback(): void {
  copyFeedbackUntil.clear();
}

export function activateMarkdownCodeCopyTarget(
  target: MarkdownCodeCopyTarget,
  clipboard?: (code: string) => void,
): void {
  if (target.onCopyCode) target.onCopyCode(target.code);
  else if (clipboard) clipboard(target.code);
  else return;
  copyFeedbackUntil.set(target.key, Date.now() + MARKDOWN_CODE_COPY_FEEDBACK_MS);
}

export function markdownCodeCopyTargetsForLine(line: Line): readonly MarkdownCodeCopyTarget[] {
  const direct = copyTargetsByLinePart.get(line);
  if (direct) return direct;
  const targets: MarkdownCodeCopyTarget[] = [];
  for (const span of line) {
    for (const target of copyTargetsByLinePart.get(span) ?? []) {
      if (!targets.includes(target)) targets.push(target);
    }
  }
  return targets;
}

export function markdownCodeCopyLineTargets(line: Line): readonly MarkdownCodeCopyLineTarget[] {
  const targets = markdownCodeCopyTargetsForLine(line);
  return targets.flatMap((target) => {
    let prefixWidth = 0;
    for (const span of line) {
      if ((copyTargetsByLinePart.get(span) ?? []).includes(target)) {
        return [{ target, column: prefixWidth + target.column, width: target.width }];
      }
      prefixWidth += widthOf(span.text);
    }
    return [];
  });
}

export function markdownCodeCopyTargetAt(
  targets: readonly MarkdownCodeCopyTarget[],
  row: number,
  column: number,
): MarkdownCodeCopyTarget | null {
  for (const target of targets) {
    if (target.row === row && column >= target.column && column < target.column + target.width) return target;
  }
  return null;
}

export function markdownLinkTargetsForLine(line: Line): readonly Omit<MarkdownLinkHitTarget, "lineIndex">[] {
  const direct = linkTargetsByLinePart.get(line);
  if (direct !== undefined) return direct;
  const targets: Omit<MarkdownLinkHitTarget, "lineIndex">[] = [];
  for (const span of line) targets.push(...(linkTargetsByLinePart.get(span) ?? []));
  return targets;
}

export function markdownLinkLineTargets(line: Line): readonly MarkdownLinkLineTarget[] {
  const direct = linkTargetsByLinePart.get(line);
  if (direct !== undefined) return direct.map((target) => ({ target: target.target, startCol: target.startCol, endCol: target.endCol }));
  const targets: MarkdownLinkLineTarget[] = [];
  let prefixWidth = 0;
  for (const span of line) {
    for (const target of linkTargetsByLinePart.get(span) ?? []) {
      targets.push({
        target: target.target,
        startCol: prefixWidth + target.startCol,
        endCol: prefixWidth + target.endCol,
      });
    }
    prefixWidth += widthOf(span.text);
  }
  return targets;
}

function copyCallbackId(callback: ((code: string) => void) | undefined): number {
  if (!callback) return 0;
  let id = copyCallbackIds.get(callback);
  if (id === undefined) {
    id = nextCopyCallbackId++;
    copyCallbackIds.set(callback, id);
  }
  return id;
}

function pushPaddedSpan(line: Line, text: string, style: number): void {
  appendSpan(line, text, style);
}

function fitLineToWidth(line: Line, width: number, paddingStyle: number): Line {
  const fitted: Line = [];
  let used = 0;
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > width) {
        appendSpan(fitted, " ".repeat(Math.max(0, width - used)), paddingStyle);
        return fitted;
      }
      appendSpan(fitted, span.text.slice(at, end), span.style);
      used += cellWidth;
      at = end;
    }
  }
  appendSpan(fitted, " ".repeat(Math.max(0, width - used)), paddingStyle);
  return fitted;
}

function buildHeaderLine(
  width: number,
  language: string,
  copied: boolean,
  styles: Styles,
  headerInput: StyleInput,
): { readonly line: Line; readonly copyColumn: number; readonly copyWidth: number; readonly label: string } {
  const headerStyle = styles.style(headerInput);
  const copyStyle = styles.style(mergeStyles(headerInput, { bold: true }));
  const label = copied ? "[copied]" : "[copy]";
  const innerWidth = Math.max(0, width - 2);
  const maxLanguageWidth = Math.max(0, innerWidth - widthOf(label) - 3);
  const languageText = truncate(language, maxLanguageWidth, "");
  const prefix = languageText ? ` ${languageText}` : " ";
  const prefixWidth = widthOf(prefix);
  let copyWidth = Math.max(0, Math.min(widthOf(label), innerWidth - prefixWidth - 1));
  let copyText = label.slice(0, copyWidth);
  copyWidth = widthOf(copyText);
  let separatorWidth = innerWidth - prefixWidth - copyWidth - 1;
  if (separatorWidth < 0) {
    copyWidth = Math.max(0, copyWidth + separatorWidth);
    copyText = copyText.slice(0, copyWidth);
    copyWidth = widthOf(copyText);
    separatorWidth = innerWidth - prefixWidth - copyWidth - 1;
  }
  if (separatorWidth < 0) separatorWidth = 0;

  const line: Line = [];
  pushPaddedSpan(line, "┌", headerStyle);
  pushPaddedSpan(line, prefix, headerStyle);
  pushPaddedSpan(line, "─".repeat(separatorWidth), headerStyle);
  pushPaddedSpan(line, copyText, copyStyle);
  pushPaddedSpan(line, " ┐", headerStyle);
  return {
    line,
    copyColumn: 1 + prefixWidth + separatorWidth,
    copyWidth,
    label: copyText,
  };
}

function plainTokenLines(code: string): readonly (readonly HighlightedTokenSpan[])[] {
  return code.replace(/\r\n?/g, "\n").split("\n").map((row) => (row.length > 0 ? [{ text: row }] : []));
}

function renderCodeBlock(
  segment: Extract<MarkdownSegment, { readonly kind: "code" }>,
  width: number,
  row: number,
  blockIndex: number,
  polarity: TerminalPolarity,
  styles: Styles,
  highlightBackend: HighlightBackend | null,
  onCopyCode: ((code: string) => void) | undefined,
  copyScope: string,
): { readonly lines: Line[]; readonly target: MarkdownCodeCopyTarget } {
  const surfaces = createT3ElevatedSurfaceInputs(polarity);
  const bodyInput = surfaces.codeBlockBg;
  const bodyStyle = styles.style(bodyInput);
  const language = segment.lang ?? "code";
  const key = `${copyScope}:${blockIndex}:${language}:${hashText(segment.source)}`;
  const copied = isCopyTargetCopied(key);
  const header = buildHeaderLine(width, language, copied, styles, surfaces.codeBlockHeader);

  const tokenLines = highlightBackend?.tokenizeToLines(segment.source, segment.lang) ?? plainTokenLines(segment.source);
  const highlighted = compileHighlightedTokenLines(tokenLines, styles, {
    polarity,
    baseStyle: bodyInput,
  });
  const padded = width >= 6;
  const left = padded ? "│ " : "│";
  const right = padded ? " │" : "│";
  const contentWidth = Math.max(1, width - widthOf(left) - widthOf(right));
  const headerLine = fitLineToWidth(header.line, width, bodyStyle);
  const lines: Line[] = [headerLine];

  for (const highlightedLine of highlighted) {
    for (const wrapped of wrapHighlightedLine(highlightedLine, contentWidth)) {
      const bodyLine: Line = [];
      pushPaddedSpan(bodyLine, left, bodyStyle);
      for (const span of wrapped) pushPaddedSpan(bodyLine, span.text, span.style);
      const paddingWidth = Math.max(0, contentWidth - lineWidth(wrapped));
      pushPaddedSpan(bodyLine, `${" ".repeat(paddingWidth)}${right}`, bodyStyle);
      lines.push(fitLineToWidth(bodyLine, width, bodyStyle));
    }
  }

  const bottom: Line = [];
  pushPaddedSpan(bottom, `└${"─".repeat(Math.max(0, width - 2))}┘`, bodyStyle);
  lines.push(fitLineToWidth(bottom, width, bodyStyle));

  const target: MarkdownCodeCopyTarget = {
    key,
    language,
    code: segment.source,
    row,
    column: header.copyColumn,
    width: header.copyWidth,
    label: header.label,
    ...(onCopyCode ? { onCopyCode } : {}),
    copy(clipboard) {
      activateMarkdownCodeCopyTarget(this, clipboard);
    },
  };
  copyTargetsByLinePart.set(headerLine, [target]);
  for (const span of headerLine) copyTargetsByLinePart.set(span, [target]);
  return { lines, target };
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


interface AstRenderContext {
  readonly styles: Styles;
  readonly width: number;
  readonly polarity: TerminalPolarity;
  readonly workspaceCwd?: string;
  readonly highlightBackend: HighlightBackend | null;
  readonly onCopyCode?: (code: string) => void;
  readonly copyScope: string;
}

interface AstRenderOutput {
  readonly lines: Line[];
  readonly copyTargets: MarkdownCodeCopyTarget[];
}

function shiftAstOutput(output: AstRenderOutput, rows: number): AstRenderOutput {
  return {
    lines: output.lines,
    copyTargets: output.copyTargets.map((target) => ({ ...target, row: target.row + rows })),
  };
}

function combineAstOutputs(outputs: readonly AstRenderOutput[]): AstRenderOutput {
  const lines: Line[] = [];
  const copyTargets: MarkdownCodeCopyTarget[] = [];
  for (const output of outputs) {
    if (output.lines.length === 0) continue;
    if (lines.length > 0 && !blank(lines[lines.length - 1])) lines.push([]);
    const separator = lines.length > 0 && lines[lines.length - 1]?.length === 0 ? 0 : 0;
    const shifted = shiftAstOutput(output, lines.length + separator);
    lines.push(...shifted.lines);
    copyTargets.push(...shifted.copyTargets);
  }
  return { lines, copyTargets };
}

function astLinkTarget(span: T3MarkdownSpan, workspaceCwd?: string): T3MarkdownLinkTarget {
  if (span.href) {
    return resolveT3MarkdownLinkTarget({
      href: span.href,
      label: span.text,
      ...(workspaceCwd === undefined ? {} : { workspaceCwd }),
    });
  }
  if (span.code === true) return resolveT3InlineCodeLinkTarget(span.text, workspaceCwd);
  return { kind: "none" };
}

function oscLinkForTarget(target: T3MarkdownLinkTarget, href: string | undefined): string | undefined {
  if (target.kind === "external-url") return target.url;
  if (target.kind === "workspace-file") return `file://${target.path}`;
  if (href?.startsWith("http://") || href?.startsWith("https://")) return href;
  return undefined;
}

function astSpanInput(span: T3MarkdownSpan, target: T3MarkdownLinkTarget): StyleInput {
  const input: StyleInput = {};
  if (span.bold) input.bold = true;
  if (span.italic) input.italic = true;
  if (span.strike) input.strikethrough = true;
  if (span.code) input.fg = 6;
  if (span.footnoteRef) input.dim = true;
  if (target.kind !== "none" || span.href) {
    input.fg = 4;
    input.underline = true;
    const link = oscLinkForTarget(target, span.href);
    if (link) input.link = link;
  }
  return input;
}

function recordLineLink(line: Line, startCol: number, endCol: number, target: T3MarkdownLinkTarget, spanStartCol = 0): void {
  if (target.kind === "none" || endCol <= startCol) return;
  const existing = linkTargetsByLinePart.get(line) ?? [];
  const last = existing[existing.length - 1];
  const entry = last && last.target.kind === target.kind && last.endCol === startCol && JSON.stringify(last.target) === JSON.stringify(target)
    ? { ...last, endCol }
    : { startCol, endCol, target };
  const next = last && entry.startCol === last.startCol ? [...existing.slice(0, -1), entry] : [...existing, entry];
  linkTargetsByLinePart.set(line, next);
  const span = line[line.length - 1];
  if (span) {
    const relativeEntry = {
      ...entry,
      startCol: Math.max(0, entry.startCol - spanStartCol),
      endCol: Math.max(0, entry.endCol - spanStartCol),
    };
    const spanTargets = linkTargetsByLinePart.get(span) ?? [];
    const existingIndex = spanTargets.findIndex((candidate) => candidate.startCol === relativeEntry.startCol && JSON.stringify(candidate.target) === JSON.stringify(relativeEntry.target));
    if (existingIndex < 0) linkTargetsByLinePart.set(span, [...spanTargets, relativeEntry]);
    else linkTargetsByLinePart.set(span, spanTargets.map((candidate, index) => index === existingIndex ? relativeEntry : candidate));
  }
}

function renderAstInlineSpans(spans: readonly T3MarkdownSpan[], width: number, context: AstRenderContext, forceBold = false): Line[] {
  const rows: Line[] = [[]];
  let used = 0;
  const maxWidth = Math.max(1, width);
  const newline = () => {
    rows.push([]);
    used = 0;
  };
  for (const span of spans) {
    const target = astLinkTarget(span, context.workspaceCwd);
    const style = context.styles.style({ ...astSpanInput(span, target), ...(forceBold ? { bold: true } : {}) });
    let at = 0;
    let spanStartCol = used;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > maxWidth && used > 0) {
        newline();
        spanStartCol = 0;
      }
      const startCol = used;
      appendSpan(rows[rows.length - 1]!, span.text.slice(at, end), style);
      used += cellWidth;
      recordLineLink(rows[rows.length - 1]!, startCol, used, target, spanStartCol);
      at = end;
    }
  }
  return rows;
}

function plainSpanText(spans: readonly T3MarkdownSpan[]): string {
  return spans.map((span) => span.text).join("");
}

function prefixAstOutput(output: AstRenderOutput, firstPrefix: string, laterPrefix: string, style: number): AstRenderOutput {
  return {
    lines: output.lines.map((line, index) => [
      { text: index === 0 ? firstPrefix : laterPrefix, style },
      ...line,
    ]),
    copyTargets: output.copyTargets,
  };
}

function renderAstBlocks(blocks: readonly T3MarkdownBlock[], width: number, context: AstRenderContext, depth = 0): AstRenderOutput {
  const outputs: AstRenderOutput[] = [];
  for (const block of blocks) {
    outputs.push(renderAstBlock(block, width, context, depth));
  }
  return combineAstOutputs(outputs);
}

function renderAstTable(block: Extract<T3MarkdownBlock, { kind: "table" }>, width: number, context: AstRenderContext): Line[] {
  const rows = [block.header, ...block.rows];
  const columnCount = Math.max(1, block.alignments.length, block.header.length, ...block.rows.map((row) => row.length));
  const chrome = 3 * columnCount + 4;
  const available = Math.max(columnCount * 3, width - chrome);
  const widths: number[] = [];
  for (let column = 0; column < columnCount; column += 1) {
    widths[column] = Math.max(3, ...rows.map((row) => widthOf(plainSpanText(row[column] ?? []))));
  }
  const total = widths.reduce((sum, value) => sum + value, 0);
  if (total > available) {
    let remaining = available;
    for (let column = 0; column < columnCount; column += 1) {
      const columnsLeft = columnCount - column;
      const proportional = Math.max(3, Math.floor((widths[column]! / total) * available));
      widths[column] = Math.min(widths[column]!, Math.max(3, Math.min(proportional, remaining - (columnsLeft - 1) * 3)));
      remaining -= widths[column]!;
    }
  }
  const rowWidth = widths.reduce((sum, value) => sum + value, 0) + chrome;
  const borderStyle = context.styles.style({ dim: true });
  const headerStyle = context.styles.style({ bold: true });
  const bodyStyle = context.styles.style({});
  const horizontal = (left: string, joiner: string, right: string) =>
    [[{ text: left + widths.map((value) => "─".repeat(value + 2)).join(joiner) + right, style: borderStyle }]];
  const renderRow = (cells: readonly (readonly T3MarkdownSpan[])[], header: boolean): Line => {
    const line: Line = [{ text: "│ ", style: borderStyle }];
    for (let column = 0; column < columnCount; column += 1) {
      if (column > 0) appendSpan(line, " │ ", borderStyle);
      const value = truncate(plainSpanText(cells[column] ?? []), widths[column]!, "");
      appendSpan(line, value + " ".repeat(Math.max(0, widths[column]! - widthOf(value))), header ? headerStyle : bodyStyle);
    }
    appendSpan(line, " │", borderStyle);
    return fitLineToWidth(line, Math.min(width, rowWidth), bodyStyle);
  };
  return [
    ...horizontal("┌", "┬", "┐"),
    renderRow(block.header, true),
    ...horizontal("├", "┼", "┤"),
    ...block.rows.map((row) => renderRow(row, false)),
    ...horizontal("└", "┴", "┘"),
  ];
}

function renderAstBlock(block: T3MarkdownBlock, width: number, context: AstRenderContext, depth: number): AstRenderOutput {
  switch (block.kind) {
    case "heading":
      return { lines: renderAstInlineSpans(block.spans, width, context, true), copyTargets: [] };
    case "paragraph":
      return { lines: renderAstInlineSpans(block.spans, width, context), copyTargets: [] };
    case "code_block": {
      const rendered = renderCodeBlock(
        { kind: "code", source: block.rawCode, lang: block.lang ?? undefined, closed: true },
        width,
        0,
        0,
        context.polarity,
        context.styles,
        context.highlightBackend,
        context.onCopyCode,
        context.copyScope,
      );
      return { lines: rendered.lines, copyTargets: [rendered.target] };
    }
    case "blockquote": {
      const inner = renderAstBlocks(block.blocks, Math.max(4, width - 2), context, depth + 1);
      const alertStyle = context.styles.style(
        block.alert === "warning" || block.alert === "caution"
          ? { fg: 3, bold: true }
          : block.alert === "important"
            ? { fg: 5, bold: true }
            : { fg: 4, bold: true },
      );
      const prefixed = prefixAstOutput(inner, "│ ", "│ ", alertStyle);
      if (!block.alert) return prefixed;
      return {
        lines: [[{ text: `▌${block.alert.toUpperCase()}`, style: alertStyle }], ...prefixed.lines],
        copyTargets: prefixed.copyTargets.map((target) => ({ ...target, row: target.row + 1 })),
      };
    }
    case "list": {
      const outputs: AstRenderOutput[] = [];
      block.items.forEach((item, index) => {
        const inner = renderAstBlocks(item.blocks, Math.max(4, width - 4), context, depth + 1);
        const marker = item.checked === true ? "☑ " : item.checked === false ? "☐ " : block.ordered ? `${(block.start ?? 1) + index}. ` : "• ";
        outputs.push(prefixAstOutput(inner, marker, "  ", context.styles.style({ fg: item.checked === true ? 2 : 4 })));
      });
      return combineAstOutputs(outputs);
    }
    case "table":
      return { lines: renderAstTable(block, width, context), copyTargets: [] };
    case "rule":
      return { lines: [[{ text: "─".repeat(Math.max(1, width)), style: context.styles.style({ dim: true }) }]], copyTargets: [] };
    case "footnote": {
      const inner = renderAstBlocks(block.blocks, Math.max(4, width - block.label.length - 5), context, depth + 1);
      return prefixAstOutput(inner, `[^${block.label}]: `, "    ", context.styles.style({ dim: true }));
    }
  }
}

function renderAstDocument(document: T3MarkdownAstDocument, width: number, context: AstRenderContext): NativeMarkdownRenderResult {
  const rendered = renderAstBlocks(document.blocks, width, context);
  const linkTargets: MarkdownLinkHitTarget[] = [];
  rendered.lines.forEach((line, lineIndex) => {
    for (const target of markdownLinkTargetsForLine(line)) {
      linkTargets.push({ ...target, lineIndex });
    }
  });
  return { lines: rendered.lines, copyTargets: rendered.copyTargets, linkTargets };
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

function appendRows(out: Line[], rows: readonly Line[]): void {
  if (rows.length === 0) return;
  if (out.length > 0 && !blank(out[out.length - 1])) out.push([]);
  out.push(...rows);
}

export function createNativeHighlightedMarkdown(
  styles: Styles,
  theme: Theme,
  fallbackMarkdown?: HighlightedMarkdown,
  options: NativeHighlightedMarkdownOptions = {},
): NativeHighlightedMarkdown {
  const copyScope = `markdown-${nextMarkdownRendererId++}`;
  const backend = options.backend === undefined ? createNativeMarkdownBackend(options) : options.backend;
  const highlightBackend = options.highlightBackend === undefined
    ? createRuneHighlightBackend({ libraryPath: options.libraryPath })
    : options.highlightBackend;
  const maxEntries = Math.max(1, options.maxCacheEntries ?? 512);
  const cache = new Map<string, NativeMarkdownRenderResult>();
  let hits = 0;
  let misses = 0;

  const renderFallback = (source: string, columns: number): Line[] => {
    if (fallbackMarkdown) return fallbackMarkdown.lines(source, columns);
    return plainFallbackLines(source, styles);
  };

  const renderMarkdownSegment = (source: string, width: number, streaming: boolean): Line[] => {
    const rendered = backend?.renderToLines(source, width, { streaming });
    return rendered ? compileRenderedLines(rendered, styles, theme) : renderFallback(source, width);
  };

  const renderUncached = (source: string, width: number, renderOptions: NativeMarkdownLinesOptions): NativeMarkdownRenderResult => {
    const streaming = renderOptions.streaming === true;
    const polarity = renderOptions.polarity ?? resolveTerminalPolarity(options.themeMode);
    const ast = backend?.renderAst?.(source, width, { streaming });
    if (ast !== null && ast !== undefined) {
      return renderAstDocument(ast, width, {
        styles,
        width,
        polarity,
        highlightBackend,
        ...(renderOptions.workspaceCwd === undefined ? {} : { workspaceCwd: renderOptions.workspaceCwd }),
        ...(renderOptions.onCopyCode === undefined ? {} : { onCopyCode: renderOptions.onCopyCode }),
        copyScope,
      });
    }
    const segments = splitMarkdownFenceSegments(source);
    if (!segments.some((segment) => segment.kind === "code")) {
      return { lines: renderMarkdownSegment(source, width, streaming), copyTargets: [], linkTargets: [] };
    }

    const rows: Line[] = [];
    const copyTargets: MarkdownCodeCopyTarget[] = [];
    let blockIndex = 0;
    for (const segment of segments) {
      if (segment.kind === "markdown") {
        appendRows(rows, renderMarkdownSegment(segment.source, width, streaming));
        continue;
      }

      const separator = rows.length > 0 && !blank(rows[rows.length - 1]) ? 1 : 0;
      const blockRow = rows.length + separator;
      const block = renderCodeBlock(
        segment,
        width,
        blockRow,
        blockIndex,
        polarity,
        styles,
        highlightBackend,
        renderOptions.onCopyCode,
        copyScope,
      );
      blockIndex += 1;
      if (separator) rows.push([]);
      rows.push(...block.lines);
      copyTargets.push(block.target);
    }
    return { lines: rows, copyTargets, linkTargets: [] };
  };

  const api: NativeHighlightedMarkdown = {
    backendName: backend?.name ?? "fallback",
    lines(source, columns, lineOptions = {}) {
      return api.render(source, columns, lineOptions).lines;
    },
    render(source, columns, renderOptions = {}) {
      const width = Math.max(1, Math.floor(columns));
      const streaming = renderOptions.streaming === true;
      const polarity = renderOptions.polarity ?? resolveTerminalPolarity(options.themeMode);
      const callbackId = copyCallbackId(renderOptions.onCopyCode);
      const copyState = activeCopyKeys();
      const key = `${width}\0${streaming ? 1 : 0}\0${polarity}\0${callbackId}\0${copyState}\0${renderOptions.workspaceCwd ?? ""}\0${source}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        hits += 1;
        cache.delete(key);
        cache.set(key, cached);
        return cached;
      }

      misses += 1;
      const result = renderUncached(source, width, { ...renderOptions, polarity });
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
  return api;
}
