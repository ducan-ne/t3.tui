/** HEIC detection, compared with the web module it is ported from (the rest of the policy needs a browser canvas). */
import { expect, test } from "bun:test";

import { isHeicImageFile } from "../../src/state/attachmentFiles.ts";
import { importWebLogic } from "./webLogic.ts";

// Web's HEIC decoder imports a bundler asset URL; isHeicImageFile never reaches it.
const web = await importWebLogic<{ isHeicImageFile: (file: { name: string; type: string }) => boolean }>("lib/imageCompression.ts");

const names = ["photo.heic", "photo.HEIF", "photo.png", "photo", "heic", ".heic", "a.heic.png", "a.heicx", ""];
const types = ["", "image/heic", "image/HEIF", "image/heif", "IMAGE/HEIC", "application/octet-stream", "Application/Octet-Stream", "binary/octet-stream", "video/mp2t", "image/heic; codecs=hevc", "image/png", "image/heics", "text/plain"];

test("isHeicImageFile matches web's for every name and MIME type combination", () => {
  for (const name of names) {
    for (const type of types) {
      expect(isHeicImageFile({ name, type })).toBe(web.isHeicImageFile({ name, type }));
    }
  }
});
