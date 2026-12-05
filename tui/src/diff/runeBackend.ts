import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

interface PorfforFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly arguments: readonly string[]; readonly return: string }>,
  ) => { readonly functions: Partial<NativeSymbolTable> };
  readonly toArrayBuffer: (pointer: unknown, byteLength: number) => ArrayBuffer;
}

interface NativeRuntime {
  readonly tokenizeJson: (
    code: Uint8Array,
    codeLength: number,
    lang: Uint8Array,
    langLength: number,
    outLength: BigUint64Array,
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
const nodeRequire = createRequire(import.meta.url);
const backendCache = new Map<string, HighlightBackend>();

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function resolveLibraryCandidate(pathOrDirectory: string): string | null {
  const expanded = resolve(pathOrDirectory);
  if (isFile(expanded)) return expanded;
  if (!isDirectory(expanded)) return null;
  for (const name of sharedLibraryNames) {
    const candidate = join(expanded, name);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function moduleDirectory(): string | null {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return null;
  }
}

function addCandidateRoots(roots: Set<string>, root: string | null): void {
  if (!root) return;
  roots.add(resolve(root));
}

function defaultLibraryCandidates(): string[] {
  const crateRelative = join("native", "rune-highlights-ffi");
  const roots = new Set<string>();

  try {
    const cwd = process.cwd();
    addCandidateRoots(roots, cwd);
    addCandidateRoots(roots, resolve(cwd, ".."));
  } catch {
    // process.cwd() can be unavailable in embedded runtimes.
  }

  const moduleDir = moduleDirectory();
  if (moduleDir) {
    // Source layout: tui/src/diff/runeBackend.ts -> repository root is ../../..
    addCandidateRoots(roots, resolve(moduleDir, "..", "..", ".."));
    // Bundled layout: tui/dist/main.mjs -> repository root is ../..
    addCandidateRoots(roots, resolve(moduleDir, "..", ".."));
  }

  const candidates: string[] = [];
  if (typeof process !== "undefined" && typeof process.argv?.[0] === "string" && process.argv[0].length > 0) {
    try {
      const execDir = dirname(resolve(process.argv[0]));
      for (const name of sharedLibraryNames) candidates.push(join(execDir, name));
      addCandidateRoots(roots, resolve(execDir, "..", ".."));
      addCandidateRoots(roots, resolve(execDir, ".."));
    } catch {
      // ignore invalid argv[0]
    }
  }
  for (const root of roots) {
    for (const artifactsDir of [join("target", "release"), "dist"]) {
      const directory = join(root, crateRelative, artifactsDir);
      for (const name of sharedLibraryNames) candidates.push(join(directory, name));
    }
  }
  return candidates;
}

/**
 * Resolves the compiled rune-highlights shared library.
 * `T3_RUNE_HIGHLIGHTS_LIB` may point at either the library file or its directory.
 */
export function resolveRuneHighlightsLibPath(customPath?: string): string | null {
  if (customPath !== undefined) {
    return customPath.trim().length > 0 ? resolveLibraryCandidate(customPath) : null;
  }

  const envPath = typeof process === "undefined" ? undefined : process.env.T3_RUNE_HIGHLIGHTS_LIB;
  if (envPath && envPath.trim().length > 0) {
    const resolved = resolveLibraryCandidate(envPath);
    if (resolved) return resolved;
  }

  for (const candidate of defaultLibraryCandidates()) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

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

function createPorfforRuntime(ffi: PorfforFfiLike, libraryPath: string): NativeRuntime | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_hl_supports_lang: { arguments: ["pointer", "uint64"], return: "int32" },
      t3_hl_tokenize_json: {
        arguments: ["pointer", "uint64", "pointer", "uint64", "pointer"],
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
        tokenizeJson(code, codeLength, lang, langLength, outLength),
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
  const outLength = new BigUint64Array(1);
  const pointer = runtime.tokenizeJson(codeBytes, codeBytes.byteLength, langBytes, langBytes.byteLength, outLength);
  if (isNullPointer(pointer)) return null;

  const length = Number(outLength[0] ?? 0n);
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
 * served through `node:ffi` loaded with a literal `createRequire` specifier. If neither
 * FFI runtime or the shared library is available, this returns `null` rather than falling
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
