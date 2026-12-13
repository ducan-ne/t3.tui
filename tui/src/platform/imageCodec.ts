import { resolveRuneHighlightsLibPath } from "../diff/runeBackend.ts";
import {
  createUint64OutParam,
  getNodeFfi,
  readUint64OutParam,
  uint64Argument,
  type PorfforNodeFfi,
} from "./nodeFfi.ts";

/**
 * Native pixel work for attachment preparation: the `t3_img_*` C ABI in native/rune-highlights-ffi/src/image.rs.
 * Bun reaches it through `Bun.FFI` and the Porffor binary through the `node:ffi` shim, like diff/runeBackend.ts.
 * Every call blocks the calling thread, so callers decode once and yield to the event loop between calls.
 */
export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** A decoded image held in native memory until `free`. Calls throw when the native side fails. */
export interface NativeImage extends ImageSize {
  /** A new image scaled to exactly `width` x `height`. */
  resize(width: number, height: number): NativeImage;
  encodePng(): Uint8Array;
  /** `quality` is a percentage, 1 to 100. Transparent pixels are flattened onto white. */
  encodeJpeg(quality: number): Uint8Array;
  free(): void;
}

export interface ImageCodec {
  /** Reads the size from the header without decoding pixels. */
  readSize(bytes: Uint8Array): ImageSize | null;
  /** Decodes PNG, JPEG, GIF or WebP, applying the EXIF orientation. */
  decode(bytes: Uint8Array): NativeImage | null;
  /** `rgba` holds `width * height * 4` bytes. */
  fromRgba(width: number, height: number, rgba: Uint8Array): NativeImage | null;
}

type FfiFunction = (...args: unknown[]) => unknown;

interface NativeRuntime {
  readonly info: (data: Uint8Array, length: number, outDims: Uint8Array) => number;
  readonly decode: (data: Uint8Array, length: number) => unknown;
  readonly fromRgba: (data: Uint8Array, length: number, width: number, height: number) => unknown;
  readonly dimensions: (image: unknown, outDims: Uint8Array) => number;
  readonly resize: (image: unknown, width: number, height: number) => unknown;
  readonly encodePng: (image: unknown, outLength: Uint8Array) => unknown;
  readonly encodeJpeg: (image: unknown, quality: number, outLength: Uint8Array) => unknown;
  readonly free: (image: unknown) => void;
  readonly freeBytes: (pointer: unknown, length: number) => void;
  readonly read: (pointer: unknown, length: number) => Uint8Array;
}

interface BunFfiLike {
  readonly dlopen: (
    path: string,
    definitions: Record<string, { readonly args: readonly string[]; readonly returns: string }>,
  ) => { readonly symbols: Record<string, FfiFunction | undefined> };
  readonly toArrayBuffer: (pointer: unknown, byteOffset: number, byteLength: number) => ArrayBuffer;
}

const SYMBOLS = [
  "t3_img_info",
  "t3_img_decode",
  "t3_img_from_rgba",
  "t3_img_dimensions",
  "t3_img_resize",
  "t3_img_encode_png",
  "t3_img_encode_jpeg",
  "t3_img_free",
  "t3_img_free_bytes",
] as const;

const DIMS_BYTES = 8;
const codecCache = new Map<string, ImageCodec | null>();

function asBunFfi(value: unknown): BunFfiLike | null {
  if ((typeof value !== "object" && typeof value !== "function") || value === null) return null;
  const candidate = value as Partial<BunFfiLike>;
  if (typeof candidate.dlopen !== "function" || typeof candidate.toArrayBuffer !== "function") return null;
  return candidate as BunFfiLike;
}

function isNullPointer(pointer: unknown): boolean {
  return pointer == null || pointer === 0 || pointer === 0n;
}

function createBunRuntime(ffi: BunFfiLike, libraryPath: string): NativeRuntime | null {
  try {
    const { symbols } = ffi.dlopen(libraryPath, {
      t3_img_info: { args: ["ptr", "usize", "ptr"], returns: "i32" },
      t3_img_decode: { args: ["ptr", "usize"], returns: "ptr" },
      t3_img_from_rgba: { args: ["ptr", "usize", "i32", "i32"], returns: "ptr" },
      t3_img_dimensions: { args: ["ptr", "ptr"], returns: "i32" },
      t3_img_resize: { args: ["ptr", "i32", "i32"], returns: "ptr" },
      t3_img_encode_png: { args: ["ptr", "ptr"], returns: "ptr" },
      t3_img_encode_jpeg: { args: ["ptr", "i32", "ptr"], returns: "ptr" },
      t3_img_free: { args: ["ptr"], returns: "void" },
      t3_img_free_bytes: { args: ["ptr", "usize"], returns: "void" },
    });
    for (const name of SYMBOLS) if (typeof symbols[name] !== "function") return null;
    return {
      info: (data, length, outDims) => symbols.t3_img_info!(data, length, outDims) as number,
      decode: (data, length) => symbols.t3_img_decode!(data, length),
      fromRgba: (data, length, width, height) => symbols.t3_img_from_rgba!(data, length, width, height),
      dimensions: (image, outDims) => symbols.t3_img_dimensions!(image, outDims) as number,
      resize: (image, width, height) => symbols.t3_img_resize!(image, width, height),
      encodePng: (image, outLength) => symbols.t3_img_encode_png!(image, outLength),
      encodeJpeg: (image, quality, outLength) => symbols.t3_img_encode_jpeg!(image, quality, outLength),
      free: (image) => {
        symbols.t3_img_free!(image);
      },
      freeBytes: (pointer, length) => {
        symbols.t3_img_free_bytes!(pointer, length);
      },
      read: (pointer, length) => new Uint8Array(ffi.toArrayBuffer(pointer, 0, length)),
    };
  } catch {
    return null;
  }
}

function createPorfforRuntime(ffi: PorfforNodeFfi, libraryPath: string): NativeRuntime | null {
  try {
    const { functions } = ffi.dlopen(libraryPath, {
      t3_img_info: { arguments: ["buffer", "uint64", "buffer"], return: "int32" },
      t3_img_decode: { arguments: ["buffer", "uint64"], return: "pointer" },
      t3_img_from_rgba: { arguments: ["buffer", "uint64", "int32", "int32"], return: "pointer" },
      t3_img_dimensions: { arguments: ["pointer", "buffer"], return: "int32" },
      t3_img_resize: { arguments: ["pointer", "int32", "int32"], return: "pointer" },
      t3_img_encode_png: { arguments: ["pointer", "buffer"], return: "pointer" },
      t3_img_encode_jpeg: { arguments: ["pointer", "int32", "buffer"], return: "pointer" },
      t3_img_free: { arguments: ["pointer"], return: "void" },
      t3_img_free_bytes: { arguments: ["pointer", "uint64"], return: "void" },
    });
    for (const name of SYMBOLS) if (typeof functions[name] !== "function") return null;
    return {
      info: (data, length, outDims) => functions.t3_img_info!(data, uint64Argument(length), outDims) as number,
      decode: (data, length) => functions.t3_img_decode!(data, uint64Argument(length)),
      fromRgba: (data, length, width, height) =>
        functions.t3_img_from_rgba!(data, uint64Argument(length), width, height),
      dimensions: (image, outDims) => functions.t3_img_dimensions!(image, outDims) as number,
      resize: (image, width, height) => functions.t3_img_resize!(image, width, height),
      encodePng: (image, outLength) => functions.t3_img_encode_png!(image, outLength),
      encodeJpeg: (image, quality, outLength) => functions.t3_img_encode_jpeg!(image, quality, outLength),
      free: (image) => {
        functions.t3_img_free!(image);
      },
      freeBytes: (pointer, length) => {
        functions.t3_img_free_bytes!(pointer, uint64Argument(length));
      },
      read: (pointer, length) => new Uint8Array(ffi.toArrayBuffer(pointer, length)),
    };
  } catch {
    return null;
  }
}

function createNativeRuntime(libraryPath: string): NativeRuntime | null {
  const bunFfi = asBunFfi((globalThis as { readonly Bun?: { readonly FFI?: unknown } }).Bun?.FFI);
  if (bunFfi) {
    const runtime = createBunRuntime(bunFfi, libraryPath);
    if (runtime) return runtime;
  }
  const nodeFfi = getNodeFfi();
  return nodeFfi ? createPorfforRuntime(nodeFfi, libraryPath) : null;
}

/** Native-endian u32 width and height written by `t3_img_info` and `t3_img_dimensions`. */
function readDims(out: Uint8Array): ImageSize {
  const view = new DataView(out.buffer, out.byteOffset, DIMS_BYTES);
  return { width: view.getUint32(0, true), height: view.getUint32(4, true) };
}

function takeBytes(runtime: NativeRuntime, pointer: unknown, outLength: Uint8Array, what: string): Uint8Array {
  if (isNullPointer(pointer)) throw new Error(`native image ${what} failed`);
  const length = readUint64OutParam(outLength);
  try {
    return runtime.read(pointer, length).slice();
  } finally {
    runtime.freeBytes(pointer, length);
  }
}

function wrapImage(runtime: NativeRuntime, handle: unknown): NativeImage | null {
  if (isNullPointer(handle)) return null;
  const out = new Uint8Array(DIMS_BYTES);
  if (runtime.dimensions(handle, out) !== 1) {
    runtime.free(handle);
    return null;
  }
  const { width, height } = readDims(out);
  return {
    width,
    height,
    resize: (targetWidth, targetHeight) => {
      const resized = wrapImage(runtime, runtime.resize(handle, targetWidth, targetHeight));
      if (!resized) throw new Error("native image resize failed");
      return resized;
    },
    encodePng: () => {
      const outLength = createUint64OutParam();
      return takeBytes(runtime, runtime.encodePng(handle, outLength), outLength, "png encode");
    },
    encodeJpeg: (quality) => {
      const outLength = createUint64OutParam();
      return takeBytes(runtime, runtime.encodeJpeg(handle, quality, outLength), outLength, "jpeg encode");
    },
    free: () => {
      runtime.free(handle);
    },
  };
}

function createCodec(runtime: NativeRuntime): ImageCodec {
  return {
    readSize(bytes) {
      const out = new Uint8Array(DIMS_BYTES);
      return runtime.info(bytes, bytes.byteLength, out) === 1 ? readDims(out) : null;
    },
    decode: (bytes) => wrapImage(runtime, runtime.decode(bytes, bytes.byteLength)),
    fromRgba: (width, height, rgba) => wrapImage(runtime, runtime.fromRgba(rgba, rgba.byteLength, width, height)),
  };
}

/**
 * The native image codec, or `null` when the shared library or an FFI runtime is unavailable.
 * `libraryPath` overrides the rune-highlights library location (tests).
 */
export function loadImageCodec(libraryPath?: string): ImageCodec | null {
  const path = resolveRuneHighlightsLibPath(libraryPath);
  if (!path) return null;
  const cached = codecCache.get(path);
  if (cached !== undefined) return cached;
  const runtime = createNativeRuntime(path);
  const codec = runtime ? createCodec(runtime) : null;
  codecCache.set(path, codec);
  return codec;
}
