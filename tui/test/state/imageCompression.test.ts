/**
 * Attachment image preparation, driven through the real native library (bun:ffi), mirroring the policy in
 * t3/apps/web/src/lib/imageCompression.ts. Images are generated here by the codec itself; nothing is committed.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";

import type { PrepareImageForAttachment } from "../../src/state/imageCompression.ts";
import { loadImageCodec, type ImageCodec, type NativeImage } from "../../src/platform/imageCodec.ts";
import {
  MAX_COMPRESSIBLE_SOURCE_BYTES,
  prepareImageForAttachment,
  prepareImageWithCodec,
} from "../../src/state/imageCompression.ts";

const codec: ImageCodec = (() => {
  const loaded = loadImageCodec();
  if (!loaded) throw new Error("native image codec did not load; run `bun scripts/build-rune-highlights.ts`");
  return loaded;
})();

// The intake takes this function as a dependency; this fails to typecheck if the shapes drift apart.
export const intakeDependency: PrepareImageForAttachment = prepareImageForAttachment;

const BIG_BUDGET = 40 * 1024 * 1024;

// Native encodes of generated noise are CPU bound and the machine is shared.
setDefaultTimeout(60_000);

/** Smooth, compressible content. */
function gradientRgba(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      rgba[at] = x % 256;
      rgba[at + 1] = y % 256;
      rgba[at + 2] = (x + y) % 256;
      rgba[at + 3] = 255;
    }
  }
  return rgba;
}

/** Incompressible content, so encoded sizes track quality and scale. */
function noiseRgba(width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  let state = 0x9e3779b9;
  for (let at = 0; at < rgba.length; at += 4) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    rgba[at] = state & 255;
    rgba[at + 1] = (state >>> 8) & 255;
    rgba[at + 2] = (state >>> 16) & 255;
    rgba[at + 3] = 255;
  }
  return rgba;
}

function withImage<T>(rgba: Uint8Array, width: number, height: number, use: (image: NativeImage) => T): T {
  const image = codec.fromRgba(width, height, rgba);
  if (!image) throw new Error("fromRgba failed");
  try {
    return use(image);
  } finally {
    image.free();
  }
}

function pngOf(rgba: Uint8Array, width: number, height: number): Uint8Array {
  return withImage(rgba, width, height, (image) => image.encodePng());
}

function jpegOf(rgba: Uint8Array, width: number, height: number, quality: number): Uint8Array {
  return withImage(rgba, width, height, (image) => image.encodeJpeg(quality));
}

/** JPEG bytes of `source` decoded, scaled to `width` x `height` when given, encoded at `quality`. */
function reencoded(source: Uint8Array, quality: number, size?: { width: number; height: number }): Uint8Array {
  const image = codec.decode(source);
  if (!image) throw new Error("decode failed");
  const resized = size ? image.resize(size.width, size.height) : image;
  try {
    return resized.encodeJpeg(quality);
  } finally {
    if (resized !== image) resized.free();
    image.free();
  }
}

/** The smallest `maxBytes` whose data-URL budget (web's `floor(maxBytes / 3) * 4`) admits `byteLength` JPEG bytes. */
function budgetAdmitting(byteLength: number): number {
  return 3 * (Math.ceil(byteLength / 3) + 6);
}

/** The largest `maxBytes` whose budget rejects `byteLength` JPEG bytes. */
function budgetRejecting(byteLength: number): number {
  return 3 * (Math.ceil(byteLength / 3) + 5) + 2;
}

function sizeOf(bytes: Uint8Array) {
  const size = codec.readSize(bytes);
  if (!size) throw new Error("unreadable result");
  return size;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes[0] === 0xff && bytes[1] === 0xd8;
}

describe("image preparation (web imageCompression policy, native codec)", () => {
  test("fits a 3000x1500 PNG to 2000x1000 and keeps it a PNG", async () => {
    const source = pngOf(gradientRgba(3000, 1500), 3000, 1500);
    const result = await prepareImageForAttachment({ bytes: source, name: "wide.png", mimeType: "image/png" }, BIG_BUDGET);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mimeType).toBe("image/png");
    expect(result.name).toBe("wide.png");
    expect(result.recompressed).toBe(true);
    expect(result.imageSize).toEqual({ width: 2000, height: 1000 });
    expect(isPng(result.bytes)).toBe(true);
    expect(sizeOf(result.bytes)).toEqual({ width: 2000, height: 1000 });
  });

  test("fits an oversized JPEG to the max edge and keeps it a JPEG, normalizing image/jpg", async () => {
    const source = jpegOf(gradientRgba(1500, 2500), 1500, 2500, 90);
    const result = await prepareImageForAttachment({ bytes: source, name: "tall.jpg", mimeType: "image/jpg" }, BIG_BUDGET);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.name).toBe("tall.jpg");
    expect(result.imageSize).toEqual({ width: 1200, height: 2000 });
    expect(isJpeg(result.bytes)).toBe(true);
    expect(sizeOf(result.bytes)).toEqual({ width: 1200, height: 2000 });
  });

  test("passes an image that fits through unchanged", async () => {
    const source = pngOf(gradientRgba(200, 100), 200, 100);
    const result = await prepareImageForAttachment({ bytes: source, name: "small.png", mimeType: "image/png" }, BIG_BUDGET);
    expect(result).toEqual({ ok: true, bytes: source, mimeType: "image/png", name: "small.png", recompressed: false });
    if (result.ok) expect(result.bytes).toBe(source);
  });

  test("passes a type the codec does not fit (GIF, WebP) through when within budget, whatever its size", async () => {
    const bytes = new Uint8Array(Buffer.from("R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64"));
    const result = await prepareImageForAttachment({ bytes, name: "anim.gif", mimeType: "image/gif" }, 1024);
    expect(result).toEqual({ ok: true, bytes, mimeType: "image/gif", name: "anim.gif", recompressed: false });
  });

  test("re-encodes an over-budget image as JPEG at the first quality step that fits", async () => {
    const [width, height] = [1000, 800];
    const source = pngOf(noiseRgba(width, height), width, height);
    const q92 = reencoded(source, 92).byteLength;
    const q85 = reencoded(source, 85).byteLength;
    expect(q85).toBeLessThan(q92);
    // Between q85 and q92: the first step is rejected and the second is accepted.
    const maxBytes = budgetAdmitting(q85);
    expect(maxBytes).toBeLessThan(budgetRejecting(q92) + 1);

    const result = await prepareImageForAttachment({ bytes: source, name: "noise.png", mimeType: "image/png" }, maxBytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.name).toBe("noise.jpg");
    expect(result.recompressed).toBe(true);
    expect(result.imageSize).toEqual({ width, height });
    expect(result.bytes).toEqual(reencoded(source, 85));
    expect(result.bytes.byteLength).toBeLessThanOrEqual(maxBytes);
  });

  test("walks the quality steps in order: 92, 85, 78, then 68", async () => {
    const source = pngOf(noiseRgba(600, 600), 600, 600);
    for (const quality of [92, 85, 78, 68]) {
      const maxBytes = budgetAdmitting(reencoded(source, quality).byteLength);
      const result = await prepareImageForAttachment({ bytes: source, name: "n.png", mimeType: "image/png" }, maxBytes);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.bytes).toEqual(reencoded(source, quality));
    }
  });

  test("shrinks to 75%, then 55% of the edge once no quality fits, then reports too-large", async () => {
    const [width, height] = [1000, 800];
    const source = pngOf(noiseRgba(width, height), width, height);
    const at75 = { width: 750, height: 600 };
    const at55 = { width: 550, height: 440 };

    const budget75 = budgetAdmitting(reencoded(source, 68, at75).byteLength);
    const scaled75 = await prepareImageForAttachment({ bytes: source, name: "n.png", mimeType: "image/png" }, budget75);
    expect(scaled75.ok).toBe(true);
    if (scaled75.ok) {
      expect(scaled75.imageSize).toEqual(at75);
      expect(scaled75.bytes).toEqual(reencoded(source, 68, at75));
    }

    const budget55 = budgetAdmitting(reencoded(source, 68, at55).byteLength);
    const scaled55 = await prepareImageForAttachment({ bytes: source, name: "n.png", mimeType: "image/png" }, budget55);
    expect(scaled55.ok).toBe(true);
    if (scaled55.ok) {
      expect(scaled55.imageSize).toEqual(at55);
      expect(scaled55.bytes).toEqual(reencoded(source, 68, at55));
    }

    const tooSmall = budgetRejecting(reencoded(source, 68, at55).byteLength);
    expect(await prepareImageForAttachment({ bytes: source, name: "n.png", mimeType: "image/png" }, tooSmall)).toEqual({
      ok: false,
      reason: "too-large",
    });
  });

  test("an oversized image that is still over budget after fitting re-encodes from the 2000px fit", async () => {
    const [width, height] = [2400, 1200];
    const source = pngOf(noiseRgba(width, height), width, height);
    const fitted = { width: 2000, height: 1000 };
    const maxBytes = budgetAdmitting(reencoded(source, 85, fitted).byteLength);
    const result = await prepareImageForAttachment({ bytes: source, name: "big.png", mimeType: "image/png" }, maxBytes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.mimeType).toBe("image/jpeg");
    expect(result.name).toBe("big.jpg");
    expect(result.imageSize).toEqual(fitted);
    expect(sizeOf(result.bytes)).toEqual(fitted);
    expect(result.bytes.byteLength).toBeLessThanOrEqual(maxBytes);
  });

  test("a corrupt image over budget is unreadable", async () => {
    const png = pngOf(gradientRgba(300, 300), 300, 300);
    const truncated = png.slice(0, Math.floor(png.byteLength / 2));
    expect(await prepareImageForAttachment({ bytes: truncated, name: "cut.png", mimeType: "image/png" }, 100)).toEqual({
      ok: false,
      reason: "unreadable",
    });
    const garbage = new Uint8Array(2048).fill(7);
    expect(await prepareImageForAttachment({ bytes: garbage, name: "junk.jpg", mimeType: "image/jpeg" }, 100)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  test("a truncated image within budget is unreadable: a readable header is not proof (web isDecodableImage)", async () => {
    const png = pngOf(gradientRgba(300, 300), 300, 300);
    const truncated = png.slice(0, Math.floor(png.byteLength / 2));
    expect(codec.readSize(truncated)).toEqual({ width: 300, height: 300 });
    expect(await prepareImageForAttachment({ bytes: truncated, name: "cut.png", mimeType: "image/png" }, BIG_BUDGET)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  test("an empty file is unreadable", async () => {
    expect(await prepareImageForAttachment({ bytes: new Uint8Array(0), name: "e.png", mimeType: "image/png" }, 100)).toEqual({
      ok: false,
      reason: "unreadable",
    });
  });

  test("HEIC is unreadable by MIME type or by extension when the type is missing", async () => {
    const bytes = new Uint8Array(64).fill(1);
    const unreadable = { ok: false, reason: "unreadable" } as const;
    expect(await prepareImageForAttachment({ bytes, name: "p.heic", mimeType: "image/heic" }, BIG_BUDGET)).toEqual(unreadable);
    expect(await prepareImageForAttachment({ bytes, name: "p.bin", mimeType: "image/HEIF" }, BIG_BUDGET)).toEqual(unreadable);
    expect(await prepareImageForAttachment({ bytes, name: "p.HEIC", mimeType: "" }, BIG_BUDGET)).toEqual(unreadable);
    expect(await prepareImageForAttachment({ bytes, name: "p.heif", mimeType: "application/octet-stream" }, BIG_BUDGET)).toEqual(
      unreadable,
    );
  });

  test("a source over 50 MB is too-large", async () => {
    const bytes = new Uint8Array(MAX_COMPRESSIBLE_SOURCE_BYTES + 1);
    expect(await prepareImageForAttachment({ bytes, name: "huge.png", mimeType: "image/png" }, 1024 * 1024)).toEqual({
      ok: false,
      reason: "too-large",
    });
    expect(await prepareImageForAttachment({ bytes, name: "huge.heic", mimeType: "image/heic" }, BIG_BUDGET)).toEqual({
      ok: false,
      reason: "too-large",
    });
  });

  test("a renamed re-encode follows the MIME type: .jpg, 255 characters, no split surrogate pair", async () => {
    const source = pngOf(noiseRgba(200, 200), 200, 200);
    const maxBytes = budgetAdmitting(reencoded(source, 92).byteLength);
    const run = async (name: string) => {
      const result = await prepareImageForAttachment({ bytes: source, name, mimeType: "image/png" }, maxBytes);
      expect(result.ok).toBe(true);
      return result.ok ? result.name : "";
    };
    expect(await run("holiday.png")).toBe("holiday.jpg");
    expect(await run("archive.tar.png")).toBe("archive.tar.jpg");
    expect(await run("noextension")).toBe("noextension.jpg");
    expect(await run(".hidden")).toBe(".hidden.jpg");
    expect(await run("")).toBe("image.jpg");

    const long = await run(`${"a".repeat(300)}.png`);
    expect(long).toBe(`${"a".repeat(251)}.jpg`);
    expect(long.length).toBe(255);

    // 250 + the high half of a surrogate pair would land on the cut.
    const emoji = await run(`${"a".repeat(250)}😀tail.png`);
    expect(emoji).toBe(`${"a".repeat(250)}.jpg`);
  });

  test("keeps the event loop turning between native calls", async () => {
    const source = pngOf(noiseRgba(600, 600), 600, 600);
    const maxBytes = budgetAdmitting(reencoded(source, 68).byteLength);
    const pending = prepareImageForAttachment({ bytes: source, name: "n.png", mimeType: "image/png" }, maxBytes);
    let timerFired = false;
    setTimeout(() => {
      timerFired = true;
    }, 0);
    let settled = false;
    const done = pending.then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The preparation is mid-flight (it has several quality steps to walk) and our timer already ran.
    expect(timerFired).toBe(true);
    expect(settled).toBe(false);
    expect((await done).ok).toBe(true);
  });

  test("without a native codec an image within budget passes through and an over-budget one is too-large", async () => {
    const bytes = pngOf(gradientRgba(40, 40), 40, 40);
    const input = { bytes, name: "a.png", mimeType: "image/png" };
    expect(await prepareImageWithCodec(null, input, BIG_BUDGET)).toEqual({
      ok: true,
      bytes,
      mimeType: "image/png",
      name: "a.png",
      recompressed: false,
    });
    expect(await prepareImageWithCodec(null, input, 10)).toEqual({ ok: false, reason: "too-large" });
  });
});

describe("native image codec", () => {
  test("reads the size from the header and decodes with the same size", () => {
    const bytes = pngOf(gradientRgba(321, 123), 321, 123);
    expect(codec.readSize(bytes)).toEqual({ width: 321, height: 123 });
    const image = codec.decode(bytes);
    expect(image && { width: image.width, height: image.height }).toEqual({ width: 321, height: 123 });
    image?.free();
  });

  test("returns null for unreadable bytes and throws for a failed encode", () => {
    const junk = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(codec.readSize(junk)).toBeNull();
    expect(codec.decode(junk)).toBeNull();
    expect(codec.fromRgba(2, 2, new Uint8Array(4))).toBeNull();
    const image = codec.fromRgba(1, 1, new Uint8Array(4));
    expect(image).not.toBeNull();
    expect(() => image!.encodeJpeg(0)).toThrow();
    expect(() => image!.resize(0, 5)).toThrow();
    image!.free();
  });

  test("flattens transparent pixels onto white when encoding JPEG", () => {
    const rgba = new Uint8Array(16 * 16 * 4); // fully transparent black
    const jpeg = jpegOf(rgba, 16, 16, 90);
    const decoded = codec.decode(jpeg)!;
    const png = decoded.encodePng();
    decoded.free();
    // A white 16x16 image compresses to a tiny PNG; a black one does too, so compare through a second JPEG pass.
    const again = reencoded(png, 100);
    const white = jpegOf(new Uint8Array(16 * 16 * 4).fill(255), 16, 16, 90);
    expect(Math.abs(again.byteLength - white.byteLength)).toBeLessThan(64);
  });
});

describe("image preparation step timings", () => {
  // Release-library timings for the report; run with T3_IMAGE_TIMINGS=1 bun test tui/test/state/imageCompression.test.ts
  test.skipIf(!process.env.T3_IMAGE_TIMINGS)("prints how long each native step blocks the thread", () => {
    const [width, height] = [4000, 3000];
    const rgba = noiseRgba(width, height);
    const png = pngOf(rgba, width, height);
    const jpeg = jpegOf(rgba, width, height, 92);
    const time = <T>(fn: () => T): [T, string] => {
      const start = performance.now();
      const value = fn();
      return [value, `${(performance.now() - start).toFixed(1)}ms`];
    };
    for (const [label, bytes] of [
      ["noisy 4000x3000 PNG", png],
      ["noisy 4000x3000 JPEG", jpeg],
    ] as const) {
      const [, info] = time(() => codec.readSize(bytes));
      const [image, decode] = time(() => codec.decode(bytes)!);
      const [resized, resize] = time(() => image.resize(2000, 1500));
      const [, jpegEncode] = time(() => resized.encodeJpeg(92));
      const [, pngEncode] = time(() => resized.encodePng());
      console.log(
        `${label} (${(bytes.byteLength / 1048576).toFixed(1)} MB): size ${info}, decode ${decode}, resize to 2000x1500 ${resize}, jpeg q92 encode ${jpegEncode}, png encode ${pngEncode}`,
      );
      resized.free();
      image.free();
    }
  });
});
