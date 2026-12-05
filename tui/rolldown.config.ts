import { defineConfig } from "rolldown";

export default defineConfig({
  input: "src/main.ts",
  platform: "node",
  external: [
    // Keep Node builtins external
    /^node:/,
    // @pierre/highlights ships a .wasm binary loaded relative to its package
    "@pierre/highlights",
    /^@pierre\/highlights\//,
  ],
  output: {
    file: "dist/main.mjs",
    format: "esm",
    sourcemap: true,
    banner: "#!/usr/bin/env node",
  },
  resolve: {
    extensions: [".ts", ".tsx", ".mts", ".js", ".mjs", ".json"],
  },
});
