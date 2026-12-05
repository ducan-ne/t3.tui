#!/usr/bin/env bun
/**
 * Syncs root package.json workspaces.packages, workspaces.catalog, and
 * patchedDependencies from the t3 submodule's pnpm-workspace.yaml and
 * packages/* manifests.
 *
 * Run after updating the t3/ git submodule:
 *   bun run sync:t3 && bun install
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const T3_ROOT = join(ROOT, "t3");
const T3_PACKAGES_DIR = join(T3_ROOT, "packages");
const PNPM_WORKSPACE_PATH = join(T3_ROOT, "pnpm-workspace.yaml");
const ROOT_PKG_PATH = join(ROOT, "package.json");

const ENTRY_T3_PACKAGES = [
  "@t3tools/client-runtime",
  "@t3tools/contracts",
  "@t3tools/shared",
] as const;

interface PackageManifest {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function parseYamlMapSection(yamlText: string, sectionName: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = yamlText.split(/\r?\n/);
  let inSection = false;

  for (const rawLine of lines) {
    if (!inSection) {
      if (rawLine.trim() === `${sectionName}:`) {
        inSection = true;
      }
      continue;
    }

    if (rawLine.length > 0 && !rawLine.startsWith(" ") && !rawLine.startsWith("\t") && !rawLine.startsWith("#")) {
      break;
    }

    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    // Match `"key": value` or `key: value`
    const match = trimmed.match(/^(?:"([^"]+)"|'([^']+)'|([^:\s]+))\s*:\s*(.+)$/);
    if (!match) continue;
    const key = match[1] ?? match[2] ?? match[3];
    let value = match[4]!.trim();
    // Strip inline comments outside quotes
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      const hashIndex = value.indexOf(" #");
      if (hashIndex !== -1) {
        value = value.slice(0, hashIndex).trim();
      }
    }
    if (key && value) {
      result[key] = value;
    }
  }

  return result;
}

function main() {
  if (!existsSync(PNPM_WORKSPACE_PATH)) {
    throw new Error(`Missing ${PNPM_WORKSPACE_PATH}. Did you initialize the t3 submodule?`);
  }

  const pnpmWorkspaceText = readFileSync(PNPM_WORKSPACE_PATH, "utf8");
  const t3Catalog = parseYamlMapSection(pnpmWorkspaceText, "catalog");
  const t3Patched = parseYamlMapSection(pnpmWorkspaceText, "patchedDependencies");

  // Index all t3/packages/* manifests
  const pkgByName = new Map<string, { dir: string; manifest: PackageManifest }>();
  for (const entry of readdirSync(T3_PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(T3_PACKAGES_DIR, entry.name, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PackageManifest;
    pkgByName.set(manifest.name, { dir: `t3/packages/${entry.name}`, manifest });
  }

  // Compute transitive runtime workspace:* closure from ENTRY_T3_PACKAGES
  const visited = new Set<string>();
  const stack: string[] = [...ENTRY_T3_PACKAGES];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    const record = pkgByName.get(current);
    if (!record) {
      throw new Error(`Expected t3 package ${current} not found under t3/packages/`);
    }
    visited.add(current);
    for (const [dep, ver] of [
      ...Object.entries(record.manifest.dependencies ?? {}),
      ...Object.entries(record.manifest.devDependencies ?? {}),
    ]) {
      if (ver === "workspace:*" && pkgByName.has(dep) && !visited.has(dep)) {
        stack.push(dep);
      }
    }
  }

  const workspaceDirs = [
    "tui",
    ...[...visited].map((name) => pkgByName.get(name)!.dir).sort(),
  ];

  // Collect all catalog: dependencies used by those packages (both runtime deps and devDeps so bun install resolves cleanly)
  const neededCatalogKeys = new Set<string>([
    "@pierre/diffs",
    "@types/node",
    "effect",
  ]);
  const usedRuntimeDeps = new Set<string>();

  for (const name of visited) {
    const { manifest } = pkgByName.get(name)!;
    for (const [dep, ver] of Object.entries(manifest.dependencies ?? {})) {
      usedRuntimeDeps.add(dep);
      if (ver === "catalog:") neededCatalogKeys.add(dep);
    }
    for (const [dep, ver] of Object.entries(manifest.devDependencies ?? {})) {
      if (ver === "catalog:") neededCatalogKeys.add(dep);
    }
  }

  const catalog: Record<string, string> = {};
  const missingCatalog: string[] = [];
  for (const key of [...neededCatalogKeys].sort()) {
    const version = t3Catalog[key];
    if (!version) {
      missingCatalog.push(key);
    } else {
      catalog[key] = version;
    }
  }

  if (missingCatalog.length > 0) {
    throw new Error(`Catalog keys missing from t3/pnpm-workspace.yaml: ${missingCatalog.join(", ")}`);
  }

  // Only carry over patches that apply to packages actually used by our runtime closure (e.g. @pierre/diffs)
  const patchedDependencies: Record<string, string> = {};
  for (const [pkgSpec, patchRelPath] of Object.entries(t3Patched)) {
    const atIdx = pkgSpec.lastIndexOf("@");
    const pkgName = atIdx > 0 ? pkgSpec.slice(0, atIdx) : pkgSpec;
    if (usedRuntimeDeps.has(pkgName)) {
      patchedDependencies[pkgSpec] = `t3/${patchRelPath.replace(/^\.\//, "")}`;
    }
  }

  const rootPkg = JSON.parse(readFileSync(ROOT_PKG_PATH, "utf8")) as Record<string, unknown>;
  rootPkg.workspaces = {
    packages: workspaceDirs,
    catalog,
  };
  rootPkg.patchedDependencies = patchedDependencies;
  rootPkg.overrides = {
    effect: catalog.effect,
    "@pierre/diffs": catalog["@pierre/diffs"],
  };

  writeFileSync(ROOT_PKG_PATH, `${JSON.stringify(rootPkg, null, 2)}\n`, "utf8");
  console.log(
    `Synced root package.json: ${workspaceDirs.length} workspaces (${visited.size} from t3/packages), ${Object.keys(catalog).length} catalog entries, ${Object.keys(patchedDependencies).length} patchedDependencies.`,
  );
}

main();
