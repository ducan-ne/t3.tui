import * as nodeFfi from "node:ffi";
import type { PorfforNodeFfi } from "./nodeFfi.ts";

export {
  createUint64OutParam,
  findSharedLibraryPath,
  int64Argument,
  readUint64OutParam,
  uint64Argument,
} from "./nodeFfi.ts";
export type { PorfforNodeFfi } from "./nodeFfi.ts";

export function getNodeFfi(): PorfforNodeFfi | null {
  return nodeFfi as unknown as PorfforNodeFfi;
}
