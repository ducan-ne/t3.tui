/** HEIC detection, compared with the web module it is ported from (the rest of the policy needs a browser canvas). */
import { plugin } from "bun";
import { expect, test } from "bun:test";
import path from "node:path";

import { isHeicImageFile } from "../../src/state/imageCompression.ts";
import { importWebLogic } from "./webLogic.ts";

// Web's HEIC decoder imports a bundler asset URL; isHeicImageFile never reaches it.
plugin({
  name: "t3-web-heic-decoder-stub",
  setup(build) {
    build.onResolve({ filter: /\/heicDecoder$/ }, (args) =>
      args.importer.includes("/t3/apps/web/") ? { path: path.join(import.meta.dir, "stubs/heicDecoder.ts") } : undefined,
    );
  },
});

const web = await importWebLogic<{ isHeicImageFile: (file: { name: string; type: string }) => boolean }>("lib/imageCompression.ts");

const names = ["photo.heic", "photo.HEIF", "photo.png", "photo", "heic", ".heic", "a.heic.png", "a.heicx", ""];
const types = ["", "image/heic", "image/HEIF", "image/heif", "IMAGE/HEIC", "application/octet-stream", "Application/Octet-Stream", "image/png", "image/heics", "text/plain"];

test("isHeicImageFile matches web's for every name and MIME type combination", () => {
  for (const name of names) {
    for (const type of types) {
      expect(isHeicImageFile({ name, type })).toBe(web.isHeicImageFile({ name, type }));
    }
  }
});
