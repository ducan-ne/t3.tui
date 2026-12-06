import type { TerminalOutput } from "tui";
import { findSharedLibraryPath, getNodeFfi, type PorfforNodeFfi } from "./nodeFfi.ts";


const ESC = 0x1b;
const ANY_EVENT_MOUSE_ENABLE = "\x1b[?1003h";
const BUTTON_MOTION_MOUSE_ENABLE = "\x1b[?1002h";
const ANY_EVENT_MOUSE_DISABLE = "\x1b[?1003l";
const BUTTON_MOTION_MOUSE_DISABLE = "\x1b[?1002l";
const MOUSE_SEQUENCE_PREFIX = "\x1b[?1003";

const ENABLE_BYTES = asciiBytes(ANY_EVENT_MOUSE_ENABLE);
const ENABLE_TRANSLATED_BYTES = asciiBytes(BUTTON_MOTION_MOUSE_ENABLE);
const DISABLE_BYTES = asciiBytes(ANY_EVENT_MOUSE_DISABLE);
const DISABLE_TRANSLATED_BYTES = asciiBytes(BUTTON_MOTION_MOUSE_DISABLE + ANY_EVENT_MOUSE_DISABLE);

function asciiBytes(value: string): Uint8Array {
  return Uint8Array.from(value, (char) => char.charCodeAt(0));
}

function bytesMatch(data: Uint8Array, offset: number, sequence: Uint8Array): boolean {
  if (offset + sequence.length > data.length) return false;
  for (let index = 0; index < sequence.length; index += 1) {
    if (data[offset + index] !== sequence[index]) return false;
  }
  return true;
}

/** True when `data[offset..]` is a strict prefix of a mouse-mode control sequence still being streamed. */
function bytesArePartialPrefix(data: Uint8Array, offset: number): boolean {
  const length = data.length - offset;
  if (length >= ENABLE_BYTES.length) return false;
  for (let index = 0; index < length; index += 1) {
    if (data[offset + index] !== MOUSE_SEQUENCE_PREFIX.charCodeAt(index)) return false;
  }
  return true;
}

function concatBytes(pieces: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const piece of pieces) length += piece.length;
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const piece of pieces) {
    joined.set(piece, offset);
    offset += piece.length;
  }
  return joined;
}

export interface MouseTrackingTranslator {
  readonly pushString: (chunk: string) => string;
  readonly pushBytes: (chunk: Uint8Array) => Uint8Array;
  /** Returns (and clears) any partially received control-sequence prefix held back between writes. */
  readonly flush: () => string;
}

/**
 * Translates terminal mouse mode controls written by the underlying TUI driver. Any-event
 * tracking (`1003`) floods the app with redraw-causing idle pointer moves, while button-motion
 * tracking (`1002`) preserves press/release/drag/wheel behavior without that flood.
 *
 * String and byte writes share one pending prefix buffer, so a sequence split across a string write
 * and a byte write still translates. Chunks without an ESC byte (large Kitty graphics frames, plain
 * text) bypass scanning entirely.
 */
export function createMouseTrackingTranslator(options: { readonly anyEventMouse?: boolean } = {}): MouseTrackingTranslator {
  // Any-event tracking passes through untouched so passive hover reaches the pane splitters. Idle
  // moves are cheap because no handler outside `PaneSplitter` answers a `move` event.
  if (options.anyEventMouse === true) {
    return { pushString: (chunk) => chunk, pushBytes: (chunk) => chunk, flush: () => "" };
  }
  let pending = "";
  return {
    pushString(chunk) {
      if (pending === "" && !chunk.includes("\x1b")) return chunk;
      const data = pending + chunk;
      pending = "";
      let output = "";
      let copyFrom = 0;
      let index = data.indexOf("\x1b");
      while (index !== -1) {
        const rest = data.slice(index);
        if (rest.length < ANY_EVENT_MOUSE_ENABLE.length && MOUSE_SEQUENCE_PREFIX.startsWith(rest)) {
          output += data.slice(copyFrom, index);
          pending = rest;
          copyFrom = data.length;
          break;
        }
        if (rest.startsWith(ANY_EVENT_MOUSE_ENABLE)) {
          output += data.slice(copyFrom, index) + BUTTON_MOTION_MOUSE_ENABLE;
          index += ANY_EVENT_MOUSE_ENABLE.length;
          copyFrom = index;
        } else if (rest.startsWith(ANY_EVENT_MOUSE_DISABLE)) {
          output += data.slice(copyFrom, index) + BUTTON_MOTION_MOUSE_DISABLE + ANY_EVENT_MOUSE_DISABLE;
          index += ANY_EVENT_MOUSE_DISABLE.length;
          copyFrom = index;
        } else {
          index += 1;
        }
        index = data.indexOf("\x1b", index);
      }
      return output + data.slice(copyFrom);
    },
    pushBytes(chunk) {
      if (pending === "" && chunk.indexOf(ESC) === -1) return chunk;
      const data = pending === "" ? chunk : concatBytes([asciiBytes(pending), chunk]);
      pending = "";
      const pieces: Uint8Array[] = [];
      let copyFrom = 0;
      let index = data.indexOf(ESC);
      while (index !== -1) {
        if (bytesArePartialPrefix(data, index)) {
          pieces.push(data.subarray(copyFrom, index));
          pending = String.fromCharCode(...data.subarray(index));
          copyFrom = data.length;
          break;
        }
        if (bytesMatch(data, index, ENABLE_BYTES)) {
          pieces.push(data.subarray(copyFrom, index), ENABLE_TRANSLATED_BYTES);
          index += ENABLE_BYTES.length;
          copyFrom = index;
        } else if (bytesMatch(data, index, DISABLE_BYTES)) {
          pieces.push(data.subarray(copyFrom, index), DISABLE_TRANSLATED_BYTES);
          index += DISABLE_BYTES.length;
          copyFrom = index;
        } else {
          index += 1;
        }
        index = data.indexOf(ESC, index);
      }
      if (copyFrom < data.length) pieces.push(data.subarray(copyFrom));
      return concatBytes(pieces);
    },
    flush() {
      const value = pending;
      pending = "";
      return value;
    },
  };
}

export interface TtyWinsize {
  readonly columns: number;
  readonly rows: number;
}

export type TtyWinsizeReader = () => TtyWinsize | null;
export type NativeTtyWinsizeReader = (fd?: number) => TtyWinsize | null;

export interface LiveTtyOutput extends TerminalOutput {
  readonly columns: number;
  readonly rows: number;
  on(event: "resize", listener: () => void): void;
  off(event: "resize", listener: () => void): void;
  removeListener(event: "resize", listener: () => void): void;
  dispose(): void;
  checkResizeNow(): boolean;
}

export interface CreateLiveTtyOutputOptions {
  readonly baseOutput?: TerminalOutput;
  readonly readWinsize?: TtyWinsizeReader;
  readonly pollIntervalMs?: number;
  readonly fd?: number;
  /** Forward `?1003h` (any-event mouse) as is instead of downgrading it to button-motion `?1002h`. */
  readonly anyEventMouse?: boolean;
}

type FfiFunction = (...args: unknown[]) => unknown;

interface NativeSymbolTable {
  readonly t3_tty_winsize?: FfiFunction;
  readonly t3_tty_cell_aspect?: FfiFunction;
}

interface BunFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly args: readonly string[]; readonly returns: string }>,
  ) => { readonly symbols?: Partial<NativeSymbolTable> };
}

export interface NativeWinsizeLibraryShape {
  readonly t3_tty_winsize?: unknown;
  readonly t3_tty_cell_aspect?: unknown;
  readonly symbols?: unknown;
  readonly functions?: unknown;
}

export type NativeWinsizeFfiLoader = (() => unknown) | NativeWinsizeLibraryShape;

const sharedLibraryNames = [
  "librune_highlights_ffi.dylib",
  "librune_highlights_ffi.so",
  "rune_highlights_ffi.dll",
  "librune_highlights_ffi.dll",
] as const;

export const DEFAULT_TERMINAL_CELL_ASPECT_RATIO = 2.15;

const nativeSymbolCache = new Map<string, FfiFunction | null>();
const nativeCellAspectCache = new Map<string, FfiFunction | null>();
let cachedTerminalCellAspectRatio: number | null = null;
let testTerminalCellAspectRatioOverride: number | null = null;

function validWinsize(columns: unknown, rows: unknown): TtyWinsize | null {
  if (typeof columns !== "number" || typeof rows !== "number") return null;
  if (!Number.isFinite(columns) || !Number.isFinite(rows)) return null;
  const nextColumns = Math.floor(columns);
  const nextRows = Math.floor(rows);
  if (nextColumns <= 0 || nextRows <= 0 || nextColumns > 10000 || nextRows > 10000) return null;
  return { columns: nextColumns, rows: nextRows };
}

function normalizeWinsize(value: unknown): TtyWinsize | null {
  if ((typeof value === "object" && value !== null) || typeof value === "function") {
    const record = value as { readonly columns?: unknown; readonly rows?: unknown };
    return validWinsize(record.columns, record.rows);
  }
  return null;
}

function winsizeFromPackedNativeValue(value: unknown): TtyWinsize | null {
  const direct = normalizeWinsize(value);
  if (direct) return direct;

  let packed: number;
  if (typeof value === "bigint") {
    if (value < 0n || value > 0xffffffffn) return null;
    packed = Number(value);
  } else if (typeof value === "number" && Number.isFinite(value)) {
    packed = value < 0 ? value >>> 0 : Math.floor(value);
  } else {
    return null;
  }

  if (packed <= 0 || packed > 0xffffffff) return null;
  const columns = Math.floor(packed / 0x10000) & 0xffff;
  const rows = packed % 0x10000;
  return validWinsize(columns, rows);
}

const hostLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function readU16OutParam(bytes: Uint8Array): number {
  if (bytes.byteLength < 2) return 0;
  return new DataView(bytes.buffer, bytes.byteOffset, 2).getUint16(0, hostLittleEndian);
}

function asBunFfi(value: unknown): BunFfiLike | null {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const candidate = value as Partial<BunFfiLike>;
  return typeof candidate.dlopen === "function" ? candidate as BunFfiLike : null;
}

function globalBunFfi(): BunFfiLike | null {
  return asBunFfi((globalThis as { readonly Bun?: { readonly FFI?: unknown } }).Bun?.FFI);
}

export function resolveTtyWinsizeLibPath(customPath?: string): string | null {
  return findSharedLibraryPath({
    customPath,
    envPath: typeof process === "undefined" ? undefined : process.env.T3_RUNE_HIGHLIGHTS_LIB,
    libraryNames: sharedLibraryNames,
    nativeRelativeDir: "native/rune-highlights-ffi",
    artifactDirs: ["dist", "lib", "target/release"],
    moduleUrl: import.meta.url,
  });
}

function symbolFromUnknown(value: unknown, depth = 0): FfiFunction | null {
  if (depth > 3 || value === null || (typeof value !== "object" && typeof value !== "function")) return null;
  if (typeof value === "function") return value as FfiFunction;
  const record = value as NativeWinsizeLibraryShape;
  if (typeof record.t3_tty_winsize === "function") return record.t3_tty_winsize as FfiFunction;
  return symbolFromUnknown(record.symbols, depth + 1) ?? symbolFromUnknown(record.functions, depth + 1);
}

function createBunWinsizeSymbol(ffi: BunFfiLike, libraryPath: string): FfiFunction | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_tty_winsize: { args: ["i32", "ptr", "ptr"], returns: "i32" },
    });
    return typeof library.symbols?.t3_tty_winsize === "function" ? library.symbols.t3_tty_winsize : null;
  } catch {
    return null;
  }
}

function createPorfforWinsizeSymbol(ffi: PorfforNodeFfi, libraryPath: string): FfiFunction | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_tty_winsize: { arguments: ["int32", "buffer", "buffer"], return: "int32" },
    });
    const symbol = library.functions.t3_tty_winsize;
    return typeof symbol === "function" ? symbol : null;
  } catch {
    return null;
  }
}

function loadDefaultWinsizeSymbol(): FfiFunction | null {
  const libraryPath = resolveTtyWinsizeLibPath();
  if (!libraryPath) return null;
  const cached = nativeSymbolCache.get(libraryPath);
  if (cached !== undefined) return cached;

  let symbol: FfiFunction | null = null;
  const bunFfi = globalBunFfi();
  if (bunFfi) symbol = createBunWinsizeSymbol(bunFfi, libraryPath);
  if (!symbol) {
    const nodeFfi = getNodeFfi();
    if (nodeFfi) symbol = createPorfforWinsizeSymbol(nodeFfi, libraryPath);
  }
  nativeSymbolCache.set(libraryPath, symbol);
  return symbol;
}

function createBunCellAspectSymbol(ffi: BunFfiLike, libraryPath: string): FfiFunction | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_tty_cell_aspect: { args: ["i32"], returns: "f64" },
    });
    return typeof library.symbols?.t3_tty_cell_aspect === "function" ? library.symbols.t3_tty_cell_aspect : null;
  } catch {
    return null;
  }
}

function createPorfforCellAspectSymbol(ffi: PorfforNodeFfi, libraryPath: string): FfiFunction | null {
  try {
    const library = ffi.dlopen(libraryPath, {
      t3_tty_cell_aspect: { arguments: ["int32"], return: "double" },
    });
    const symbol = library.functions.t3_tty_cell_aspect;
    return typeof symbol === "function" ? symbol : null;
  } catch {
    return null;
  }
}

function loadDefaultCellAspectSymbol(): FfiFunction | null {
  const libraryPath = resolveTtyWinsizeLibPath();
  if (!libraryPath) return null;
  const cached = nativeCellAspectCache.get(libraryPath);
  if (cached !== undefined) return cached;

  let symbol: FfiFunction | null = null;
  const bunFfi = globalBunFfi();
  if (bunFfi) symbol = createBunCellAspectSymbol(bunFfi, libraryPath);
  if (!symbol) {
    const nodeFfi = getNodeFfi();
    if (nodeFfi) symbol = createPorfforCellAspectSymbol(nodeFfi, libraryPath);
  }
  nativeCellAspectCache.set(libraryPath, symbol);
  return symbol;
}

function validCellAspectRatio(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.max(1.4, Math.min(3.2, value));
}

export function refreshTerminalCellAspectRatio(fd = 1): number {
  if (testTerminalCellAspectRatioOverride !== null) return testTerminalCellAspectRatioOverride;
  if (typeof process !== "undefined" && process.stdout?.isTTY !== true) {
    cachedTerminalCellAspectRatio = null;
    return DEFAULT_TERMINAL_CELL_ASPECT_RATIO;
  }
  const symbol = loadDefaultCellAspectSymbol();
  if (!symbol) {
    cachedTerminalCellAspectRatio = null;
    return DEFAULT_TERMINAL_CELL_ASPECT_RATIO;
  }
  try {
    const nativeFd = Number.isFinite(fd) ? Math.max(0, Math.floor(fd)) : 1;
    const ratio = validCellAspectRatio(symbol(nativeFd));
    cachedTerminalCellAspectRatio = ratio;
    return ratio ?? DEFAULT_TERMINAL_CELL_ASPECT_RATIO;
  } catch {
    cachedTerminalCellAspectRatio = null;
    return DEFAULT_TERMINAL_CELL_ASPECT_RATIO;
  }
}

export function resolveTerminalCellAspectRatio(): number {
  if (testTerminalCellAspectRatioOverride !== null) return testTerminalCellAspectRatioOverride;
  if (cachedTerminalCellAspectRatio !== null) return cachedTerminalCellAspectRatio;
  return refreshTerminalCellAspectRatio();
}

export function setTerminalCellAspectRatioForTests(ratio: number | null): void {
  testTerminalCellAspectRatioOverride = ratio === null ? null : validCellAspectRatio(ratio);
  if (ratio === null) cachedTerminalCellAspectRatio = null;
}

// `t3_tty_winsize(fd, out_cols, out_rows)` writes native-endian u16 values and returns 1, or returns 0 when unavailable.
export function createNativeWinsizeReader(ffiLoader?: NativeWinsizeFfiLoader): NativeTtyWinsizeReader {
  let attempted = false;
  let symbol: FfiFunction | null = null;
  const outColumns = new Uint8Array(2);
  const outRows = new Uint8Array(2);

  return (fd = 1) => {
    if (!attempted) {
      attempted = true;
      try {
        const loaded = typeof ffiLoader === "function" ? ffiLoader() : ffiLoader;
        symbol = ffiLoader === undefined ? loadDefaultWinsizeSymbol() : symbolFromUnknown(loaded);
      } catch {
        symbol = null;
      }
    }
    if (!symbol) return null;
    const nativeFd = Number.isFinite(fd) ? Math.max(0, Math.floor(fd)) : 1;
    outColumns.fill(0);
    outRows.fill(0);
    try {
      const result = symbol(nativeFd, outColumns, outRows);
      const columns = readU16OutParam(outColumns);
      const rows = readU16OutParam(outRows);
      return validWinsize(columns, rows) ?? winsizeFromPackedNativeValue(result);
    } catch {
      return null;
    }
  };
}

function baseWinsize(output: TerminalOutput | undefined): TtyWinsize {
  return validWinsize(output?.columns, output?.rows) ?? { columns: 80, rows: 24 };
}

function outputFd(output: TerminalOutput | undefined): number {
  if ((typeof output !== "object" && typeof output !== "function") || output === null) return 1;
  const fd = (output as { readonly fd?: unknown }).fd;
  return typeof fd === "number" && Number.isFinite(fd) && fd >= 0 ? Math.floor(fd) : 1;
}

function unrefTimer(timer: unknown): void {
  if ((typeof timer !== "object" && typeof timer !== "function") || timer === null) return;
  const unref = (timer as { readonly unref?: unknown }).unref;
  if (typeof unref === "function") {
    try {
      (unref as () => void).call(timer);
    } catch {}
  }
}

function defaultBaseOutput(): TerminalOutput {
  return {
    isTTY: typeof process !== "undefined" ? process.stdout?.isTTY === true : false,
    get columns() {
      return typeof process === "undefined" ? 80 : process.stdout?.columns || 80;
    },
    get rows() {
      return typeof process === "undefined" ? 24 : process.stdout?.rows || 24;
    },
    write(bytes) {
      if (typeof process === "undefined") return false;
      return process.stdout?.write(bytes);
    },
    on(event, listener) {
      if (typeof process !== "undefined") process.stdout?.on(event, listener);
    },
    off(event, listener) {
      if (typeof process !== "undefined") process.stdout?.off(event, listener);
    },
    removeListener(event, listener) {
      if (typeof process !== "undefined") process.stdout?.removeListener(event, listener);
    },
  };
}

class LiveTtyOutputImpl implements LiveTtyOutput {
  private readonly baseOutput: TerminalOutput;
  private readonly fd: number;
  private readonly hasCustomReader: boolean;
  private readonly readWinsize: () => TtyWinsize;
  private readonly listeners = new Set<() => void>();
  private readonly timer: ReturnType<typeof setInterval> | null = null;
  private readonly resizeHandler: () => void;
  private readonly signalResizeHandler: () => void;
  private readonly mouseTranslator: MouseTrackingTranslator;
  private currentColumns: number;
  private currentRows: number;
  private disposed = false;
  private baseSubscribed = false;
  private processSubscribed = false;

  constructor(options: CreateLiveTtyOutputOptions) {
    this.mouseTranslator = createMouseTrackingTranslator({ anyEventMouse: options.anyEventMouse === true });
    this.baseOutput = options.baseOutput ?? defaultBaseOutput();
    const nativeReader = createNativeWinsizeReader();
    const fd = options.fd ?? outputFd(options.baseOutput);
    this.fd = fd;
    const customReader = options.readWinsize;
    this.hasCustomReader = Boolean(customReader);
    this.readWinsize = () => {
      if (customReader) {
        try {
          const custom = normalizeWinsize(customReader());
          if (custom) return custom;
        } catch {}
      }
      if (!customReader) {
        const native = nativeReader(fd);
        if (native) return native;
      }
      return baseWinsize(this.baseOutput);
    };

    if (!this.hasCustomReader) refreshTerminalCellAspectRatio(this.fd);
    const initial = this.readWinsize();
    this.currentColumns = initial.columns;
    this.currentRows = initial.rows;
    this.resizeHandler = () => {
      this.checkResizeNow();
    };
    this.signalResizeHandler = () => {
      if (!this.hasCustomReader) refreshTerminalCellAspectRatio(this.fd);
      this.checkResizeNow();
    };

    if (typeof this.baseOutput.on === "function") {
      try {
        this.baseOutput.on("resize", this.signalResizeHandler);
        this.baseSubscribed = true;
      } catch {}
    }

    if (typeof process !== "undefined" && typeof process.on === "function") {
      try {
        process.on("SIGWINCH", this.signalResizeHandler);
        this.processSubscribed = true;
      } catch {}
    }

    const interval = Math.max(1, Math.floor(options.pollIntervalMs ?? 150));
    this.timer = setInterval(this.resizeHandler, interval);
    unrefTimer(this.timer);
  }

  get isTTY(): boolean | undefined {
    return this.baseOutput.isTTY;
  }

  get columns(): number {
    return this.currentColumns;
  }

  get rows(): number {
    return this.currentRows;
  }

  write(bytes: Uint8Array | string): unknown {
    if (typeof bytes === "string") return this.baseOutput.write(this.mouseTranslator.pushString(bytes));
    return this.baseOutput.write(this.mouseTranslator.pushBytes(bytes));
  }

  on(event: "resize", listener: () => void): void {
    if (event === "resize" && !this.disposed) this.listeners.add(listener);
  }

  off(event: "resize", listener: () => void): void {
    if (event === "resize") this.listeners.delete(listener);
  }

  removeListener(event: "resize", listener: () => void): void {
    this.off(event, listener);
  }

  checkResizeNow(): boolean {
    if (this.disposed) return false;
    let next: TtyWinsize;
    try {
      next = this.readWinsize();
    } catch {
      return false;
    }
    if (next.columns === this.currentColumns && next.rows === this.currentRows) return false;
    if (!this.hasCustomReader) refreshTerminalCellAspectRatio(this.fd);
    this.currentColumns = next.columns;
    this.currentRows = next.rows;
    for (const listener of Array.from(this.listeners)) listener();
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // A held-back partial control sequence is real output; never swallow it.
    const unsent = this.mouseTranslator.flush();
    if (unsent !== "") {
      try {
        this.baseOutput.write(unsent);
      } catch {}
    }
    if (this.timer) clearInterval(this.timer);
    this.listeners.clear();

    if (this.baseSubscribed) {
      try {
        if (typeof this.baseOutput.off === "function") this.baseOutput.off("resize", this.signalResizeHandler);
        else if (typeof this.baseOutput.removeListener === "function") this.baseOutput.removeListener("resize", this.signalResizeHandler);
      } catch {}
      this.baseSubscribed = false;
    }

    if (this.processSubscribed) {
      try {
        if (typeof process !== "undefined" && typeof process.removeListener === "function") {
          process.removeListener("SIGWINCH", this.signalResizeHandler);
        }
      } catch {}
      this.processSubscribed = false;
    }
  }
}

export function createLiveTtyOutput(options: CreateLiveTtyOutputOptions = {}): LiveTtyOutput {
  return new LiveTtyOutputImpl(options);
}
