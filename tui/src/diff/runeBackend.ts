import {
  createUint64OutParam,
  findSharedLibraryPath,
  getNodeFfi,
  readUint64OutParam,
  uint64Argument,
  type PorfforNodeFfi,
} from "../platform/nodeFfi.ts";
import type { HighlightBackend, HighlightedTokenSpan } from "./highlighter.ts";

export interface RuneHighlightBackendOptions {
  readonly libraryPath?: string;
}

type TokenLines = readonly (readonly HighlightedTokenSpan[])[];
type FfiFunction = (...args: unknown[]) => unknown;

interface NativeSymbolTable {
  readonly t3_hl_supports_lang: FfiFunction;
  readonly t3_hl_tokenize_json: FfiFunction;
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
  readonly tokenizeJson: (
    code: Uint8Array,
    codeLength: number,
    lang: Uint8Array,
    langLength: number,
    outLength: Uint8Array,
  ) => unknown;
  readonly free: (pointer: unknown, length: number) => void;
  readonly read: (pointer: unknown, length: number) => Uint8Array;
}

const sharedLibraryNames = [
  "librune_highlights_ffi.dylib",
  "librune_highlights_ffi.so",
  "rune_highlights_ffi.dll",
  "librune_highlights_ffi.dll",
] as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const backendCache = new Map<string, HighlightBackend>();

/**
 * Resolves the compiled rune-highlights shared library.
 * `T3_RUNE_HIGHLIGHTS_LIB` may point at either the library file or its directory.
 */
export function resolveRuneHighlightsLibPath(customPath?: string): string | null {
  return findSharedLibraryPath({
    customPath,
    envPath: typeof process === "undefined" ? undefined : process.env.T3_RUNE_HIGHLIGHTS_LIB,
    libraryNames: sharedLibraryNames,
    nativeRelativeDir: "native/rune-highlights-ffi",
    artifactDirs: ["dist", "lib", "target/release"],
    moduleUrl: import.meta.url,
  });
}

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
      t3_hl_supports_lang: { args: ["ptr", "usize"], returns: "i32" },
      t3_hl_tokenize_json: {
        args: ["ptr", "usize", "ptr", "usize", "ptr"],
        returns: "ptr",
      },
      t3_hl_free: { args: ["ptr", "usize"], returns: "void" },
    });
    const symbols = library.symbols;
    const tokenizeJson = symbols.t3_hl_tokenize_json;
    const free = symbols.t3_hl_free;
    if (typeof tokenizeJson !== "function" || typeof free !== "function") return null;

    return {
      tokenizeJson: (code, codeLength, lang, langLength, outLength) =>
        tokenizeJson(code, codeLength, lang, langLength, outLength),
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
      t3_hl_supports_lang: { arguments: ["buffer", "uint64"], return: "int32" },
      t3_hl_tokenize_json: {
        arguments: ["buffer", "uint64", "buffer", "uint64", "buffer"],
        return: "pointer",
      },
      t3_hl_free: { arguments: ["pointer", "uint64"], return: "void" },
    });
    const functions = library.functions;
    const tokenizeJson = functions.t3_hl_tokenize_json;
    const free = functions.t3_hl_free;
    if (typeof tokenizeJson !== "function" || typeof free !== "function") return null;

    return {
      tokenizeJson: (code, codeLength, lang, langLength, outLength) =>
        tokenizeJson(code, uint64Argument(codeLength), lang, uint64Argument(langLength), outLength),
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

function parseTokenLines(json: string): TokenLines | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;

  const lines: HighlightedTokenSpan[][] = [];
  for (const lineValue of parsed) {
    if (!Array.isArray(lineValue)) return null;
    const line: HighlightedTokenSpan[] = [];
    for (const tokenValue of lineValue) {
      if (typeof tokenValue !== "object" || tokenValue === null || Array.isArray(tokenValue)) return null;
      const record = tokenValue as Record<string, unknown>;
      if (typeof record.text !== "string") return null;

      const token: {
        text: string;
        fg?: `#${string}`;
        bold?: boolean;
        italic?: boolean;
        underline?: boolean;
      } = { text: record.text };
      if (record.fg !== undefined) {
        if (typeof record.fg !== "string" || !isHexColor(record.fg)) return null;
        token.fg = record.fg;
      }
      if (record.bold !== undefined) {
        if (typeof record.bold !== "boolean") return null;
        token.bold = record.bold;
      }
      if (record.italic !== undefined) {
        if (typeof record.italic !== "boolean") return null;
        token.italic = record.italic;
      }
      if (record.underline !== undefined) {
        if (typeof record.underline !== "boolean") return null;
        token.underline = record.underline;
      }
      line.push(token);
    }
    lines.push(line);
  }
  return lines;
}

function tokenizeWithRuntime(
  runtime: NativeRuntime,
  code: string,
  lang: string | undefined,
): TokenLines | null {
  const normalizedLang = lang?.trim().toLowerCase();
  if (!normalizedLang) return null;

  const codeBytes = textEncoder.encode(code);
  const langBytes = textEncoder.encode(normalizedLang);
  const outLength = createUint64OutParam();
  const pointer = runtime.tokenizeJson(codeBytes, codeBytes.byteLength, langBytes, langBytes.byteLength, outLength);
  if (isNullPointer(pointer)) return null;

  const length = readUint64OutParam(outLength);
  if (!Number.isSafeInteger(length) || length <= 0) return null;

  let json: string;
  try {
    json = textDecoder.decode(runtime.read(pointer, length));
  } finally {
    runtime.free(pointer, length);
  }
  return parseTokenLines(json);
}

/**
 * Synchronously creates the native rune-highlights backend.
 *
 * Bun is served through its synchronous global `Bun.FFI`; Porffor native binaries are
 * served through the platform `node:ffi` shim. If neither FFI runtime nor the shared
 * library is available, this returns `null` rather than falling
 * back to heuristic regex tokenization.
 */
export function createRuneHighlightBackend(options: RuneHighlightBackendOptions = {}): HighlightBackend | null {
  const libraryPath = resolveRuneHighlightsLibPath(options.libraryPath);
  if (!libraryPath) return null;

  const cached = backendCache.get(libraryPath);
  if (cached) return cached;

  const runtime = createNativeRuntime(libraryPath);
  if (!runtime) return null;

  const backend: HighlightBackend = {
    name: "rune-highlights",
    tokenizeToLines(code, lang) {
      try {
        return tokenizeWithRuntime(runtime, code, lang);
      } catch {
        return null;
      }
    },
  };
  backendCache.set(libraryPath, backend);
  return backend;
}

export function createRuneHighlightBackendSync(options: RuneHighlightBackendOptions = {}): HighlightBackend | null {
  return createRuneHighlightBackend(options);
}

export async function loadRuneHighlightBackend(
  options: RuneHighlightBackendOptions = {},
): Promise<HighlightBackend | null> {
  return createRuneHighlightBackend(options);
}
