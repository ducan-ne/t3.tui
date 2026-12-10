import * as nodeFfi from "node:ffi";
import type { PorfforDynamicLibrary, PorfforFfiFunctionDefinition, PorfforNodeFfi } from "./nodeFfi.ts";

export {
  createUint64OutParam,
  int64Argument,
  readUint64OutParam,
  uint64Argument,
} from "./nodeFfi.ts";
export type { PorfforNodeFfi } from "./nodeFfi.ts";

declare const Porffor: { readonly link: (strings: TemplateStringsArray) => void };

// rune-highlights and libghostty-vt are linked into this binary; scripts/build-porf.ts provides the package.
Porffor.link`t3-tui-native`;

/** The native libraries live in the executable itself. */
export function findSharedLibraryPath(): string {
  return process.execPath;
}

const ffi = nodeFfi as unknown as {
  readonly dlopen: (
    path: string | null,
    definitions: Readonly<Record<string, PorfforFfiFunctionDefinition>>,
  ) => PorfforDynamicLibrary;
  readonly toArrayBuffer: PorfforNodeFfi["toArrayBuffer"];
};

// glibc opens the executable's own symbols with a null path. macOS returns RTLD_DEFAULT for that, which does not
// survive Porffor keeping library handles as doubles, so open the executable by its path there.
const executablePath = process.platform === "darwin" ? process.execPath : null;

const executableFfi: PorfforNodeFfi = {
  dlopen: (_path, definitions) => ffi.dlopen(executablePath, definitions),
  toArrayBuffer: ffi.toArrayBuffer,
};

export function getNodeFfi(): PorfforNodeFfi {
  return executableFfi;
}
