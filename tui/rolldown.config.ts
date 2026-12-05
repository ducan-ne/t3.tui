import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "rolldown";

const configDir = dirname(fileURLToPath(import.meta.url));
const porfNodeFfiPath = resolve(configDir, "src", "platform", "nodeFfi.porf.ts");

function porfNodeFfiAliasPlugin() {
  return {
    name: "t3-porf-node-ffi",
    resolveId(source: string, importer: string | undefined) {
      if (!source.endsWith("nodeFfi.ts")) return null;
      if (importer && resolve(importer) === porfNodeFfiPath) return null;
      return porfNodeFfiPath;
    },
  };
}

const porfTarget = process.env.T3_TUI_TARGET === "porf";

export default defineConfig({
  input: "src/main.ts",
  platform: "node",
  external: [/^node:/],
  plugins: porfTarget ? [porfNodeFfiAliasPlugin()] : [],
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
