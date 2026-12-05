import { defineConfig } from "rolldown";

export default defineConfig({
  input: "src/main.ts",
  platform: "node",
  external: [/^node:/],
  output: {
    file: "dist/main.mjs",
    format: "esm",
    codeSplitting: false,
    sourcemap: true,
    banner: "#!/usr/bin/env node",
  },
  resolve: {
    extensions: [".ts", ".tsx", ".mts", ".js", ".mjs", ".json"],
  },
});
