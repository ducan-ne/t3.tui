/** Stands in for web's HEIC decoder module (a bundler asset import `bun test` cannot resolve); intake never decodes. */
export const loadHeicDecoder = async () => {
  throw new Error("heic decoder is not available in tests");
};
