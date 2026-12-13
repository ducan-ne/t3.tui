/** Stands in for web's HEIC decoder module, which needs a bundler asset import `bun test` cannot resolve. */
export const loadHeicDecoder = async () => {
  throw new Error("heic decoder is not available in tests");
};
