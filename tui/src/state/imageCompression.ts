import { loadImageCodec, type ImageCodec, type ImageSize, type NativeImage } from "../platform/imageCodec.ts";
import { T3Features } from "../t3-bridge/index.ts";
import { isHeicImageFile } from "./attachmentFiles.ts";

/**
 * Attachment image preparation: a port of the policy in t3/apps/web/src/lib/imageCompression.ts
 * (`prepareImageForAttachment`, `compressImageToByteLimit`, `fitImageFileToMaxEdge`, `reencodeWithinBudget`,
 * `encodeWithinBudget`). The decision order is web's; the pixel work is native (platform/imageCodec.ts).
 *
 * Deviations from web, all from the codec being the Rust `image` crate instead of a browser canvas:
 * - Re-encodes are always JPEG. Web prefers WebP when the browser can encode it; the crate has no lossy WebP.
 * - HEIC and HEIF are `unreadable`; the crate cannot decode them.
 * - ICC profiles are dropped, so a Display P3 source is read as sRGB. Web keeps the canvas color space.
 *
 * Every native call blocks the TUI's only thread, so the source is decoded once and the event loop gets a
 * macrotask between calls, letting the TUI draw while an image prepares.
 */

const { IMAGE_ATTACHMENT_MAX_EDGE, downscalableImageMimeType, fitImageAttachmentSize } = T3Features.ImageAttachmentSize;

/** Attachment contracts cap names at 255 characters. */
const MAX_ATTACHMENT_NAME_LENGTH = 255;
/** Bound source decoding: enormous images can exhaust memory before resizing. */
export const MAX_COMPRESSIBLE_SOURCE_BYTES = 50 * 1024 * 1024;
const QUALITY_STEPS = [0.92, 0.85, 0.78, 0.68] as const;
const FALLBACK_SCALE_STEPS = [0.75, 0.55] as const;
const JPEG_MIME_TYPE = "image/jpeg";
const JPEG_DATA_URL_PREFIX_LENGTH = `data:${JPEG_MIME_TYPE};base64,`.length;

export interface ImageAttachmentSource {
  readonly bytes: Uint8Array;
  readonly name: string;
  readonly mimeType: string;
}

export type ImageCompressionFailureReason = "too-large" | "unreadable";

export type PreparedImageAttachment =
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly name: string;
      readonly recompressed: boolean;
      readonly imageSize?: ImageSize;
    }
  | { readonly ok: false; readonly reason: ImageCompressionFailureReason };

type Failure = { readonly ok: false; readonly reason: ImageCompressionFailureReason };
type Reencoded =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly imageSize: ImageSize }
  | Failure;

const unreadable: Failure = { ok: false, reason: "unreadable" };
const tooLarge: Failure = { ok: false, reason: "too-large" };

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function fileNameForJpeg(name: string): string {
  const extension = ".jpg";
  const dotIndex = name.lastIndexOf(".");
  let base = (dotIndex > 0 ? name.slice(0, dotIndex) : name).slice(0, MAX_ATTACHMENT_NAME_LENGTH - extension.length);
  // Don't leave half of a surrogate pair where the name was cut.
  const last = base.length > 0 ? base.charCodeAt(base.length - 1) : 0;
  if (last >= 0xd800 && last <= 0xdbff) base = base.slice(0, -1);
  return `${base}${extension}`;
}

function dataUrlLength(byteLength: number): number {
  return JPEG_DATA_URL_PREFIX_LENGTH + 4 * Math.ceil(byteLength / 3);
}

/** `null` when the image already fits, or cannot be decoded or encoded. */
async function fitImageToMaxEdge(
  codec: ImageCodec,
  bytes: Uint8Array,
  mimeType: "image/png" | "image/jpeg",
): Promise<{ bytes: Uint8Array; imageSize: ImageSize } | null> {
  const header = codec.readSize(bytes);
  if (!header || !fitImageAttachmentSize(header)) return null;
  await yieldToEventLoop();
  const image = codec.decode(bytes);
  if (!image) return null;
  let resized: NativeImage | undefined;
  try {
    const imageSize = fitImageAttachmentSize(image);
    if (!imageSize) return null;
    await yieldToEventLoop();
    resized = image.resize(imageSize.width, imageSize.height);
    await yieldToEventLoop();
    const encoded =
      mimeType === "image/png" ? resized.encodePng() : resized.encodeJpeg(Math.round(QUALITY_STEPS[0] * 100));
    return { bytes: encoded, imageSize };
  } finally {
    resized?.free();
    image.free();
  }
}

async function fitImageFileToMaxEdge(
  codec: ImageCodec | null,
  file: ImageAttachmentSource,
): Promise<{ bytes: Uint8Array; mimeType: string; imageSize: ImageSize } | null> {
  const mimeType = downscalableImageMimeType(file.mimeType);
  if (!mimeType || !codec || file.bytes.byteLength > MAX_COMPRESSIBLE_SOURCE_BYTES) return null;
  try {
    const fitted = await fitImageToMaxEdge(codec, file.bytes, mimeType);
    return fitted ? { ...fitted, mimeType } : null;
  } catch {
    return null;
  }
}

async function encodeWithinBudget(
  image: NativeImage,
  maxDimension: number,
  budgetChars: number,
): Promise<{ bytes: Uint8Array; imageSize: ImageSize } | null> {
  const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const target = width === image.width && height === image.height ? image : image.resize(width, height);
  try {
    for (const quality of QUALITY_STEPS) {
      await yieldToEventLoop();
      const encoded = target.encodeJpeg(Math.round(quality * 100));
      if (dataUrlLength(encoded.byteLength) <= budgetChars) {
        return { bytes: encoded, imageSize: { width, height } };
      }
    }
    return null;
  } finally {
    if (target !== image) target.free();
  }
}

async function reencodeWithinBudget(
  codec: ImageCodec | null,
  bytes: Uint8Array,
  budgetChars: number,
): Promise<Reencoded> {
  if (!codec) return tooLarge;

  let image: NativeImage | null;
  try {
    await yieldToEventLoop();
    image = codec.decode(bytes);
  } catch {
    return unreadable;
  }
  if (!image) return unreadable;

  try {
    // Shrink the previous target; using the max edge leaves smaller images unchanged.
    const baseDimension = Math.min(IMAGE_ATTACHMENT_MAX_EDGE, Math.max(image.width, image.height));
    let encodeFailed = false;
    for (const dimensionScale of [1, ...FALLBACK_SCALE_STEPS]) {
      const targetDimension = Math.max(1, Math.round(baseDimension * dimensionScale));
      let encoded: Awaited<ReturnType<typeof encodeWithinBudget>>;
      try {
        encoded = await encodeWithinBudget(image, targetDimension, budgetChars);
      } catch {
        encodeFailed = true;
        continue;
      }
      encodeFailed = false;
      if (encoded) return { ok: true, bytes: encoded.bytes, imageSize: encoded.imageSize };
    }
    return encodeFailed ? unreadable : tooLarge;
  } finally {
    image.free();
  }
}

/** A readable header is not proof: a truncated file keeps its dimensions but fails to decode. */
function isDecodableImage(codec: ImageCodec | null, bytes: Uint8Array): boolean {
  if (!codec) return true;
  try {
    const image = codec.decode(bytes);
    image?.free();
    return image !== null;
  } catch {
    return false;
  }
}

async function compressImageToByteLimit(
  codec: ImageCodec | null,
  file: ImageAttachmentSource,
  maxBytes: number,
): Promise<PreparedImageAttachment> {
  if (file.bytes.byteLength === 0) return unreadable;
  const fitted = await fitImageFileToMaxEdge(codec, file);
  if (fitted && fitted.bytes.byteLength <= maxBytes) {
    return {
      ok: true,
      bytes: fitted.bytes,
      mimeType: fitted.mimeType,
      name: file.name,
      recompressed: true,
      imageSize: fitted.imageSize,
    };
  }
  if (!fitted && file.bytes.byteLength <= maxBytes) {
    await yieldToEventLoop();
    return isDecodableImage(codec, file.bytes)
      ? { ok: true, bytes: file.bytes, mimeType: file.mimeType, name: file.name, recompressed: false }
      : unreadable;
  }
  if (file.bytes.byteLength > MAX_COMPRESSIBLE_SOURCE_BYTES) return tooLarge;
  const budgetChars = Math.floor(maxBytes / 3) * 4;
  const reencoded = await reencodeWithinBudget(codec, fitted?.bytes ?? file.bytes, budgetChars);
  if (!reencoded.ok) return reencoded;
  return {
    ok: true,
    bytes: reencoded.bytes,
    mimeType: JPEG_MIME_TYPE,
    name: fileNameForJpeg(file.name || "image"),
    recompressed: true,
    imageSize: reencoded.imageSize,
  };
}

/** The policy over an explicit codec; `null` means no native codec is available, like a browser without canvas. */
export function prepareImageWithCodec(
  codec: ImageCodec | null,
  file: ImageAttachmentSource,
  maxBytes: number,
): Promise<PreparedImageAttachment> {
  if (isHeicImageFile({ name: file.name, type: file.mimeType })) {
    return Promise.resolve(file.bytes.byteLength > MAX_COMPRESSIBLE_SOURCE_BYTES ? tooLarge : unreadable);
  }
  return compressImageToByteLimit(codec, file, maxBytes);
}

/** What the composer intake calls for every image before it joins a draft; tests pass their own. */
export type PrepareImageForAttachment = (input: ImageAttachmentSource, maxBytes: number) => Promise<PreparedImageAttachment>;

export const prepareImageForAttachment: PrepareImageForAttachment = (input, maxBytes) =>
  prepareImageWithCodec(loadImageCodec(), input, maxBytes);
