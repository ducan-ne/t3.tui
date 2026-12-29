/**
 * What may become an attachment, compared with the web module it is ported from
 * (`components/chat/composerAttachmentFiles.ts`) over every name and MIME type combination.
 */
import { describe, expect, test } from "bun:test";

import { mSource } from "gt-i18n";

import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  composerImageDedupKey,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  fileFitsUploadLimit,
  isHeicImageFile,
  normalizedImageMimeType,
} from "../../src/state/attachmentFiles.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<any>("components/chat/composerAttachmentFiles.ts");
const webCompression = await importWebLogic<any>("lib/imageCompression.ts");

const names = [
  "shot.png", "photo.JPG", "photo.jpeg", "anim.gif", "pic.webp", "pic.bmp", "pic.avif", "pic.tiff", "drawing.svg", "raw.DNG", "live.heic", "live.HEIF",
  "photo.jfif", "notes.txt", "clip.mp4", "clip.ts", "archive", ".png", "a.png.txt", "",
];
const types = [
  "", "image/png", "IMAGE/PNG", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/svg+xml", "image/heic", "image/heif", "image/dng", "image/x-adobe-dng",
  "application/octet-stream", "binary/octet-stream", "application/unknown", "image/jpg", "image/x-dng", "text/plain", "video/mp4", "video/mp2t", "video/vnd.dlna.mpeg-tts", "application/pdf",
];
/** Web's resolver in the test's source language: the i18n stub's `msg` is plain text, client-runtime's is a message. */
const resolveMessage = (message: unknown) => (typeof message === "string" ? message : mSource(message as never));
const files = names.flatMap((name) => types.map((type) => ({ name, type })));

describe("classification matches web", () => {
  test("classifyComposerAttachmentFile", () => {
    for (const file of files) expect([file, classifyComposerAttachmentFile(file)]).toEqual([file, web.classifyComposerAttachmentFile(file)]);
  });
  test("composerFileAttachmentMimeType", () => {
    for (const file of files) expect([file, composerFileAttachmentMimeType(file)]).toEqual([file, web.composerFileAttachmentMimeType(file)]);
  });
  test("the type an image with an empty or generic type is given (normalizeComposerImageFileMimeType)", () => {
    for (const file of files) {
      // A `File` keeps its type lowercase; the TUI's paths carry the lowercase types its table yields.
      const source = new File([new Uint8Array(1)], file.name, { type: file.type });
      expect([file, normalizedImageMimeType({ name: source.name, type: source.type })]).toEqual([file, web.normalizeComposerImageFileMimeType(source).type]);
    }
  });
  test("isHeicImageFile", () => {
    for (const file of files) expect([file, isHeicImageFile(file)]).toEqual([file, webCompression.isHeicImageFile(file)]);
  });
});

const configs = [
  null,
  { environment: { capabilities: {} } },
  { environment: { capabilities: { fileAttachments: { maxUploadBytes: 10 * 1024 * 1024 } } } },
  { environment: { capabilities: { fileAttachments: { maxUploadBytes: 500 * 1024 * 1024 } } } },
  { environment: { capabilities: { fileAttachments: { maxUploadBytes: 5 * 1024 * 1024 * 1024, tailscalePeer: true } } } },
];
const connections = [
  null,
  { target: { _tag: "BearerConnectionTarget" }, httpBaseUrl: "http://127.0.0.1:3773" },
  { target: { _tag: "BearerConnectionTarget" }, httpBaseUrl: "https://t3.example.com" },
  { target: { _tag: "RelayConnectionTarget" }, httpBaseUrl: "https://relay.example.com" },
  { target: { _tag: "PrimaryConnectionTarget" }, httpBaseUrl: "http://100.64.1.2:3773" },
];

describe("limits match web", () => {
  test("environmentFileUploadLimit follows the route", () => {
    for (const config of configs) {
      for (const connection of connections) {
        expect([config, connection, environmentFileUploadLimit(config as never, connection as never)]).toEqual([config, connection, web.environmentFileUploadLimit(config, connection)]);
      }
    }
  });

  const states = [true, false].flatMap((known) => [true, false].flatMap((supports) => [null, 100, 5000].map((max) => ({ attachmentUploadsCapabilityKnown: known, supportsAttachmentUploads: supports, maxFileAttachmentBytes: max }))));
  test("fileAttachmentStagingLimit", () => {
    for (const state of states) expect([state, fileAttachmentStagingLimit(state)]).toEqual([state, web.fileAttachmentStagingLimit(state)]);
  });

  const uploaded = [{}, { uploadedAttachmentId: "a", uploadEnvironmentId: "env-a" }, { uploadedAttachmentId: "a", uploadEnvironmentId: "env-b" }];
  test("fileFitsUploadLimit and fileAttachmentCapabilityBlockReason", () => {
    for (const extra of uploaded) {
      for (const sizeBytes of [0, 100, 101]) {
        const file = { name: "big.bin", sizeBytes, ...extra };
        for (const limit of [null, 100]) expect(fileFitsUploadLimit(file, limit, "env-a")).toBe(web.fileFitsUploadLimit(file, limit, "env-a"));
        for (const state of states) {
          const input = { ...state, files: [file], environmentId: "env-a", indirectRoute: null };
          expect([input, fileAttachmentCapabilityBlockReason(input)]).toEqual([input, web.fileAttachmentCapabilityBlockReason(input, resolveMessage)]);
        }
      }
    }
    const none = { ...states[0]!, files: [], environmentId: "env-a", indirectRoute: null };
    expect(fileAttachmentCapabilityBlockReason(none)).toBe(web.fileAttachmentCapabilityBlockReason(none));
  });

  test("a file over an indirect route's limit names the connection that takes it", () => {
    const limit = 50 * 1024 * 1024;
    for (const indirectRoute of [null, "t3-connect", "other"] as const) {
      for (const sizeBytes of [limit + 1, 6 * 1024 * 1024 * 1024]) {
        for (const maxFileAttachmentBytes of [limit, 1000]) {
          const input = { attachmentUploadsCapabilityKnown: true, supportsAttachmentUploads: true, maxFileAttachmentBytes, files: [{ name: "big.bin", sizeBytes }], environmentId: "env-a", indirectRoute };
          expect([input, fileAttachmentCapabilityBlockReason(input)]).toEqual([input, web.fileAttachmentCapabilityBlockReason(input, resolveMessage)]);
        }
      }
    }
  });
});

describe("the image dedupe key matches web's (name, type, size and a hash of the bytes)", () => {
  test("composerImageDedupKey", async () => {
    for (const bytes of [new Uint8Array(), new Uint8Array([1]), new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array(1000).map((_, index) => index % 251)]) {
      const file = new File([bytes], "a.png", { type: "image/png" });
      await web.readComposerImageBytes(file);
      const image = { name: "a.png", mimeType: "image/png", sizeBytes: bytes.length, file };
      expect(composerImageDedupKey(image, bytes)).toBe(web.composerImageDedupKey(image));
    }
  });
});
