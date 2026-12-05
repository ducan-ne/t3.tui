import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type PorfforFfiFunction = (...args: unknown[]) => unknown;

export interface PorfforFfiFunctionDefinition {
  readonly arguments: readonly string[];
  readonly return: string;
}

export interface PorfforDynamicLibrary {
  readonly functions: Readonly<Record<string, PorfforFfiFunction | undefined>>;
}

export interface PorfforNodeFfi {
  readonly dlopen: (
    path: string,
    definitions: Readonly<Record<string, PorfforFfiFunctionDefinition>>,
  ) => PorfforDynamicLibrary;
  readonly toArrayBuffer: (pointer: unknown, byteLength: number) => ArrayBuffer;
}

export function getNodeFfi(): PorfforNodeFfi | null {
  return null;
}

const UINT64_OUT_BYTES = 8;
const hostLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export function createUint64OutParam(): Uint8Array {
  return new Uint8Array(UINT64_OUT_BYTES);
}

export function readUint64OutParam(out: Uint8Array): number {
  if (out.byteLength < UINT64_OUT_BYTES) return 0;
  const view = new DataView(out.buffer, out.byteOffset, UINT64_OUT_BYTES);
  const value = view.getBigUint64(0, hostLittleEndian);
  return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(value);
}

export function uint64Argument(value: number): bigint {
  return BigInt(Math.max(0, Math.floor(value)));
}

export function int64Argument(value: number): bigint {
  return BigInt(Math.trunc(value));
}

export interface SharedLibraryPathSearch {
  readonly libraryNames: readonly string[];
  readonly nativeRelativeDir: string;
  readonly artifactDirs?: readonly string[];
  readonly moduleUrl?: string;
  readonly envPath?: string;
  readonly customPath?: string;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function resolveLibraryCandidate(pathOrDirectory: string, libraryNames: readonly string[]): string | null {
  const expanded = resolve(pathOrDirectory);
  if (isFile(expanded)) return expanded;
  if (!isDirectory(expanded)) return null;
  for (const name of libraryNames) {
    const candidate = join(expanded, name);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function moduleDirectory(moduleUrl: string | undefined): string | null {
  if (!moduleUrl) return null;
  try {
    return dirname(fileURLToPath(moduleUrl));
  } catch {
    return null;
  }
}

function addRoot(roots: Set<string>, root: string | null | undefined): void {
  if (!root) return;
  roots.add(resolve(root));
}

function addDirectCandidates(candidates: string[], directory: string | null, libraryNames: readonly string[]): void {
  if (!directory) return;
  for (const name of libraryNames) candidates.push(join(directory, name));
}

function parentChain(root: string, depth: number): string {
  let current = root;
  for (let index = 0; index < depth; index += 1) current = dirname(current);
  return current;
}

function defaultCandidates(search: SharedLibraryPathSearch): string[] {
  const candidates: string[] = [];
  const directDirectories: string[] = [];
  const roots = new Set<string>();
  const moduleDir = moduleDirectory(search.moduleUrl);

  let execDir: string | null = null;
  try {
    if (typeof process.execPath === "string" && process.execPath.length > 0) {
      execDir = dirname(resolve(process.execPath));
    }
  } catch {}

  if (execDir) directDirectories.push(execDir);
  if (moduleDir) {
    directDirectories.push(moduleDir);
    const sourceLayoutDist = resolve(moduleDir, "..", "..", "dist");
    directDirectories.push(sourceLayoutDist);
  }

  for (const directory of directDirectories) addDirectCandidates(candidates, directory, search.libraryNames);

  try {
    const cwd = process.cwd();
    addRoot(roots, cwd);
    addRoot(roots, resolve(cwd, ".."));
  } catch {}
  if (moduleDir) {
    for (let depth = 0; depth <= 5; depth += 1) addRoot(roots, parentChain(moduleDir, depth));
  }
  if (execDir) {
    addRoot(roots, execDir);
    addRoot(roots, resolve(execDir, ".."));
    addRoot(roots, resolve(execDir, "..", ".."));
  }

  const artifactDirs = search.artifactDirs ?? ["dist", "lib", join("target", "release")];
  for (const root of roots) {
    for (const artifactDir of artifactDirs) {
      const directory = artifactDir.length > 0
        ? join(root, search.nativeRelativeDir, artifactDir)
        : join(root, search.nativeRelativeDir);
      for (const name of search.libraryNames) candidates.push(join(directory, name));
    }
  }
  return candidates;
}

export function findSharedLibraryPath(search: SharedLibraryPathSearch): string | null {
  if (search.customPath !== undefined) {
    return search.customPath.trim().length > 0
      ? resolveLibraryCandidate(search.customPath, search.libraryNames)
      : null;
  }
  if (search.envPath && search.envPath.trim().length > 0) {
    const resolved = resolveLibraryCandidate(search.envPath, search.libraryNames);
    if (resolved) return resolved;
  }
  for (const candidate of defaultCandidates(search)) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}
