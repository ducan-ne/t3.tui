import {
  createUint64OutParam,
  findSharedLibraryPath,
  getNodeFfi,
  int64Argument,
  readUint64OutParam,
  uint64Argument,
  type PorfforNodeFfi,
} from "../platform/nodeFfi.ts";
import type {
  TerminalEmulator,
  TerminalEmulatorOptions,
  TerminalScreenLine,
  TerminalScreenSnapshot,
  TerminalSpanStyle,
} from "./types.ts";

type FfiFunction = (...args: unknown[]) => unknown;

interface NativeSymbolTable {
  readonly t3_vt_new: FfiFunction;
  readonly t3_vt_free: FfiFunction;
  readonly t3_vt_resize: FfiFunction;
  readonly t3_vt_feed: FfiFunction;
  readonly t3_vt_scroll_viewport: FfiFunction;
  readonly t3_vt_snapshot_json: FfiFunction;
  readonly t3_vt_free_snapshot: FfiFunction;
}

interface BunFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly args: readonly string[]; readonly returns: string }>,
  ) => { readonly symbols: Partial<NativeSymbolTable> };
  readonly toArrayBuffer: (pointer: unknown, byteOffset: number, byteLength: number) => ArrayBuffer;
}

interface NativeRuntime {
  readonly create: (cols: number, rows: number) => unknown;
  readonly dispose: (handle: unknown) => void;
  readonly resize: (handle: unknown, cols: number, rows: number) => number;
  readonly feed: (handle: unknown, bytes: Uint8Array) => void;
  readonly scrollViewport: (handle: unknown, delta: number) => void;
  readonly snapshotJson: (handle: unknown) => string | null;
}

interface NativeLineSpan {
  readonly text?: string;
  readonly fg?: number | string;
  readonly bg?: number | string;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly inverse?: boolean;
  readonly strikethrough?: boolean;
}

interface NativeSnapshot {
  readonly lines?: readonly (readonly NativeLineSpan[])[];
  readonly cols?: number;
  readonly rows?: number;
  readonly cursor?: { readonly x?: number; readonly y?: number; readonly visible?: boolean };
  readonly scrollbackLines?: number;
  readonly alternateScreen?: boolean;
  readonly title?: string;
}

const sharedLibraryNames = [
  "libt3-ghostty-vt.dylib",
  "libt3-ghostty-vt.so",
  "t3-ghostty-vt.dll",
  "libt3-ghostty-vt.dll",
] as const;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const runtimeCache = new Map<string, NativeRuntime | null>();

/** Resolves the optional thin libghostty-vt wrapper. `T3_GHOSTTY_VT_LIB` may be a file or directory. */
export function resolveGhosttyVtLibPath(customPath?: string): string | null {
  return findSharedLibraryPath({
    customPath,
    envPath: typeof process === "undefined" ? undefined : process.env.T3_GHOSTTY_VT_LIB,
    libraryNames: sharedLibraryNames,
    nativeRelativeDir: "native/ghostty-vt-ffi",
    artifactDirs: ["lib", "dist", ""],
    moduleUrl: import.meta.url,
  });
}

function asBunFfi(value: unknown): BunFfiLike | null {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const candidate = value as Partial<BunFfiLike>;
  return typeof candidate.dlopen === "function" && typeof candidate.toArrayBuffer === "function" ? candidate as BunFfiLike : null;
}

function globalBunFfi(): BunFfiLike | null {
  return asBunFfi((globalThis as { readonly Bun?: { readonly FFI?: unknown } }).Bun?.FFI);
}

function isNullPointer(pointer: unknown): boolean {
  return pointer == null || pointer === 0 || pointer === 0n;
}

function createBunRuntime(ffi: BunFfiLike, libraryPath: string): NativeRuntime | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_vt_new: { args: ["u16", "u16"], returns: "ptr" },
      t3_vt_free: { args: ["ptr"], returns: "void" },
      t3_vt_resize: { args: ["ptr", "u16", "u16"], returns: "i32" },
      t3_vt_feed: { args: ["ptr", "ptr", "usize"], returns: "void" },
      t3_vt_scroll_viewport: { args: ["ptr", "isize"], returns: "i32" },
      t3_vt_snapshot_json: { args: ["ptr", "ptr"], returns: "ptr" },
      t3_vt_free_snapshot: { args: ["ptr", "usize"], returns: "void" },
    });
    const symbols = library.symbols;
    if (["t3_vt_new", "t3_vt_free", "t3_vt_resize", "t3_vt_feed", "t3_vt_scroll_viewport", "t3_vt_snapshot_json", "t3_vt_free_snapshot"].some((name) => typeof symbols[name as keyof NativeSymbolTable] !== "function")) return null;
    return {
      create: (cols, rows) => symbols.t3_vt_new!(cols, rows),
      dispose: (handle) => symbols.t3_vt_free!(handle),
      resize: (handle, cols, rows) => Number(symbols.t3_vt_resize!(handle, cols, rows)),
      feed: (handle, bytes) => symbols.t3_vt_feed!(handle, bytes, bytes.byteLength),
      scrollViewport: (handle, delta) => symbols.t3_vt_scroll_viewport!(handle, -delta),
      snapshotJson: (handle) => {
        const outLength = createUint64OutParam();
        const pointer = symbols.t3_vt_snapshot_json!(handle, outLength);
        if (isNullPointer(pointer)) return null;
        const length = readUint64OutParam(outLength);
        try {
          return textDecoder.decode(new Uint8Array(ffi.toArrayBuffer(pointer, 0, length)));
        } finally {
          symbols.t3_vt_free_snapshot!(pointer, length);
        }
      },
    };
  } catch {
    return null;
  }
}

function createPorfforRuntime(ffi: PorfforNodeFfi, libraryPath: string): NativeRuntime | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_vt_new: { arguments: ["uint16", "uint16"], return: "pointer" },
      t3_vt_free: { arguments: ["pointer"], return: "void" },
      t3_vt_resize: { arguments: ["pointer", "uint16", "uint16"], return: "int32" },
      t3_vt_feed: { arguments: ["pointer", "buffer", "uint64"], return: "void" },
      t3_vt_scroll_viewport: { arguments: ["pointer", "int64"], return: "int32" },
      t3_vt_snapshot_json: { arguments: ["pointer", "buffer"], return: "pointer" },
      t3_vt_free_snapshot: { arguments: ["pointer", "uint64"], return: "void" },
    });
    const functions = library.functions;
    if (["t3_vt_new", "t3_vt_free", "t3_vt_resize", "t3_vt_feed", "t3_vt_scroll_viewport", "t3_vt_snapshot_json", "t3_vt_free_snapshot"].some((name) => typeof functions[name as keyof NativeSymbolTable] !== "function")) return null;
    return {
      create: (cols, rows) => functions.t3_vt_new!(cols, rows),
      dispose: (handle) => functions.t3_vt_free!(handle),
      resize: (handle, cols, rows) => Number(functions.t3_vt_resize!(handle, cols, rows)),
      feed: (handle, bytes) => functions.t3_vt_feed!(handle, bytes, uint64Argument(bytes.byteLength)),
      scrollViewport: (handle, delta) => functions.t3_vt_scroll_viewport!(handle, int64Argument(-delta)),
      snapshotJson: (handle) => {
        const outLength = createUint64OutParam();
        const pointer = functions.t3_vt_snapshot_json!(handle, outLength);
        if (isNullPointer(pointer)) return null;
        const length = readUint64OutParam(outLength);
        try {
          return textDecoder.decode(new Uint8Array(ffi.toArrayBuffer(pointer, length)));
        } finally {
          functions.t3_vt_free_snapshot!(pointer, uint64Argument(length));
        }
      },
    };
  } catch {
    return null;
  }
}

function createNativeRuntime(libraryPath: string): NativeRuntime | null {
  const cached = runtimeCache.get(libraryPath);
  if (cached !== undefined) return cached;
  let runtime: NativeRuntime | null = null;
  const bunFfi = globalBunFfi();
  if (bunFfi) runtime = createBunRuntime(bunFfi, libraryPath);
  if (!runtime) {
    const nodeFfi = getNodeFfi();
    if (nodeFfi) runtime = createPorfforRuntime(nodeFfi, libraryPath);
  }
  runtimeCache.set(libraryPath, runtime);
  return runtime;
}

function lineFromNative(spans: readonly NativeLineSpan[] | undefined): TerminalScreenLine {
  return (spans ?? []).flatMap((span) => {
    if (typeof span.text !== "string" || span.text.length === 0) return [];
    const style: TerminalSpanStyle = {
      ...(span.fg !== undefined ? { fg: span.fg as TerminalSpanStyle["fg"] } : {}),
      ...(span.bg !== undefined ? { bg: span.bg as TerminalSpanStyle["bg"] } : {}),
      ...(span.bold ? { bold: true } : {}),
      ...(span.dim ? { dim: true } : {}),
      ...(span.italic ? { italic: true } : {}),
      ...(span.underline ? { underline: true } : {}),
      ...(span.inverse ? { inverse: true } : {}),
      ...(span.strikethrough ? { strikethrough: true } : {}),
    };
    return [Object.keys(style).length === 0 ? { text: span.text } : { text: span.text, style }];
  });
}

export class GhosttyVtTerminalEmulator implements TerminalEmulator {
  readonly backendName = "libghostty-vt" as const;
  cols: number;
  rows: number;
  private readonly runtime: NativeRuntime;
  private handle: unknown;
  private disposed = false;
  /** The primary screen's scrolled rows. The library does not report it, so it is counted here. */
  private offset = 0;
  private alternate = false;

  constructor(runtime: NativeRuntime, options: TerminalEmulatorOptions) {
    this.runtime = runtime;
    this.cols = Math.max(1, options.cols | 0);
    this.rows = Math.max(1, options.rows | 0);
    this.handle = runtime.create(this.cols, this.rows);
    if (isNullPointer(this.handle)) throw new Error("libghostty-vt terminal allocation failed");
  }

  write(chunk: string | Uint8Array): void {
    if (this.disposed) return;
    const bytes = typeof chunk === "string" ? textEncoder.encode(chunk) : chunk;
    // A scrolled viewport stays on its rows, so it falls further behind as output adds rows.
    const before = this.offset > 0 ? this.snapshot() : null;
    this.runtime.feed(this.handle, bytes);
    if (before === null) return;
    const after = this.snapshot();
    if (after.alternateScreen) return;
    const added = before.alternateScreen ? 0 : Math.max(0, after.scrollbackLines - before.scrollbackLines);
    this.offset = Math.min(after.scrollbackLines, this.offset + added);
  }

  get viewportOffset(): number {
    return this.alternate ? 0 : this.offset;
  }

  resize(cols: number, rows: number): void {
    if (this.disposed) return;
    const nextCols = Math.max(1, cols | 0);
    const nextRows = Math.max(1, rows | 0);
    if (this.runtime.resize(this.handle, nextCols, nextRows) === 0) {
      this.cols = nextCols;
      this.rows = nextRows;
    }
  }

  scrollViewport(delta: number): void {
    if (this.disposed) return;
    this.runtime.scrollViewport(this.handle, delta);
    const { alternateScreen, scrollbackLines } = this.snapshot();
    if (!alternateScreen) this.offset = Math.max(0, Math.min(scrollbackLines, this.offset + delta));
  }

  history(): readonly string[] {
    const current = this.snapshot();
    const { scrollbackLines, rows } = current;
    const text = (line: TerminalScreenLine) => line.map((span) => span.text).join("");
    if (this.disposed || scrollbackLines === 0) return current.lines.map(text);
    // Only the viewport can be read: page it from the top, then put it back.
    const offset = this.offset;
    const total = scrollbackLines + rows;
    const lines: string[] = [];
    this.runtime.scrollViewport(this.handle, scrollbackLines);
    while (lines.length < total) {
      const page = this.snapshot().lines;
      // The last page stops at the bottom, so it repeats rows already read.
      lines.push(...page.slice(Math.max(0, rows - (total - lines.length))).map(text));
      this.runtime.scrollViewport(this.handle, -rows);
    }
    this.runtime.scrollViewport(this.handle, -scrollbackLines);
    if (offset > 0) this.runtime.scrollViewport(this.handle, offset);
    return lines;
  }

  snapshot(): TerminalScreenSnapshot {
    const json = this.disposed ? null : this.runtime.snapshotJson(this.handle);
    if (json !== null) {
      try {
        const parsed = JSON.parse(json) as NativeSnapshot;
        this.alternate = parsed.alternateScreen ?? false;
        return {
          backendName: this.backendName,
          cols: parsed.cols ?? this.cols,
          rows: parsed.rows ?? this.rows,
          lines: Array.from({ length: parsed.rows ?? this.rows }, (_, index) => lineFromNative(parsed.lines?.[index])),
          cursor: {
            x: parsed.cursor?.x ?? 0,
            y: parsed.cursor?.y ?? 0,
            visible: parsed.cursor?.visible ?? true,
          },
          scrollbackLines: parsed.scrollbackLines ?? 0,
          alternateScreen: parsed.alternateScreen ?? false,
          ...(typeof parsed.title === "string" && parsed.title.length > 0 ? { title: parsed.title } : {}),
        };
      } catch {}
    }
    return {
      backendName: this.backendName,
      cols: this.cols,
      rows: this.rows,
      lines: Array.from({ length: this.rows }, () => []),
      cursor: { x: 0, y: 0, visible: true },
      scrollbackLines: 0,
      alternateScreen: false,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.runtime.dispose(this.handle);
    this.handle = null;
  }
}

/** Creates the native emulator, or null when the optional shared library/runtime is unavailable. */
export function createGhosttyVtTerminalEmulator(options: TerminalEmulatorOptions): TerminalEmulator | null {
  const libraryPath = resolveGhosttyVtLibPath(options.libraryPath);
  if (!libraryPath) return null;
  const runtime = createNativeRuntime(libraryPath);
  if (!runtime) return null;
  try {
    return new GhosttyVtTerminalEmulator(runtime, options);
  } catch {
    return null;
  }
}
