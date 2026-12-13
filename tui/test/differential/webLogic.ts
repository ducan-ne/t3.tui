/**
 * Loads pure logic modules from the upstream web client (t3/apps/web) inside `bun test`, so a test
 * can feed the same input to the web function and to its TUI counterpart and compare the results.
 * tui/src never imports t3/apps; only differential tests do, through this helper.
 *
 * The web app is not a workspace member, so its imports are rewritten as each of its files loads: bare
 * @t3tools/* and effect imports resolve from the tui workspace, its i18n (gt-react, ~/i18n/messages)
 * resolves to stubs that return source text, and a test adds its own redirects with `redirectWebImports`.
 * The rewrite happens in `onLoad`, because a runtime plugin's `onResolve` is not consulted for these
 * imports on every Bun release.
 */
import { plugin } from "bun";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const webAppsRoot = path.join(repoRoot, "t3/apps/");
const webSrc = path.join(repoRoot, "t3/apps/web/src");
const tuiDir = path.join(repoRoot, "tui");
const stub = (name: string) => path.join(import.meta.dir, "stubs", name);

/** Returns the absolute path `specifier`, imported by `importer`, should load instead, or undefined to keep it. */
export type WebImportRule = (specifier: string, importer: string) => string | undefined;

// A test's own redirects come first, in the order they were added; the shared ones after them.
const testRules: WebImportRule[] = [];
const sharedRules: WebImportRule[] = [
  (specifier) => (specifier === "gt-react" ? stub("gt-react.ts") : undefined),
  (specifier) => (/i18n\/messages$/.test(specifier) ? stub("messages.ts") : undefined),
  (specifier) => (/\/lib\/utils$/.test(specifier) ? stub("webUtils.ts") : undefined),
  (specifier) => (/\/TraitsPicker$/.test(specifier) ? stub("TraitsPicker.ts") : undefined),
  (specifier) => (/\/heicDecoder$/.test(specifier) ? stub("heicDecoder.ts") : undefined),
  // Web modules keep their state in zustand stores, and tests read it back, so it keeps real behavior.
  (specifier) => (specifier === "zustand" ? stub("zustand.ts") : undefined),
  (specifier) => (/^(@t3tools\/|effect(\/|$))/.test(specifier) ? Bun.resolveSync(specifier, tuiDir) : undefined),
];
let uiStubs = false;

export function redirectWebImports(rule: WebImportRule): void {
  testRules.push(rule);
}

// As Bun's own loader does: imports used only as types are dropped, and warnings do not fail the load.
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts", target: "bun", trimUnusedImports: true, logLevel: "error" }),
  tsx: new Bun.Transpiler({
    loader: "tsx",
    target: "bun",
    trimUnusedImports: true,
    logLevel: "error",
    tsconfig: { compilerOptions: { jsx: "react-jsx" } },
  }),
};

// `from "x"`, `import "x"`, `import("x")` in transpiled JavaScript.
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\2/g;

function redirect(specifier: string, importer: string): string | undefined {
  for (const rule of [...testRules, ...sharedRules]) {
    const target = rule(specifier, importer);
    if (target !== undefined) return target;
  }
  if (uiStubs && importer.startsWith(webSrc) && /^[^./]/.test(specifier)) {
    try {
      Bun.resolveSync(specifier, tuiDir);
    } catch {
      return uiStubModule(specifier);
    }
  }
  return undefined;
}

let registered = false;
function register() {
  if (registered) return;
  registered = true;
  plugin({
    name: "t3-web-logic",
    setup(build) {
      build.onLoad({ filter: /\/t3\/apps\/.*\.tsx?$/ }, (args) => {
        if (!args.path.startsWith(webAppsRoot)) return undefined;
        const transpiler = args.path.endsWith(".tsx") ? transpilers.tsx : transpilers.ts;
        const source = transpiler.transformSync(readFileSync(args.path, "utf8"));
        const contents = source.replace(SPECIFIER, (match, prefix: string, quote: string, specifier: string) => {
          const target = redirect(specifier, args.path);
          return target === undefined ? match : `${prefix}${quote}${target}${quote}`;
        });
        return { contents, loader: "js" };
      });
    },
  });
}

/** `importWebLogic("components/settings/scopedSettings.ts")` imports t3/apps/web/src/<file>. */
export async function importWebLogic<T = Record<string, unknown>>(file: string): Promise<T> {
  register();
  return (await import(path.join(webSrc, file))) as T;
}

// ── UI package stubs ────────────────────────────────────────────────────────
// Some web modules import UI packages this workspace does not install (react, @dnd-kit, base-ui,
// lucide, ...). With `registerWebUiStubs`, every bare specifier the web app cannot resolve from the tui
// workspace becomes a stub module whose named exports are the names web's sources import from it, each an
// inert callable.

let namesBySpecifier: Map<string, Set<string>> | null = null;
let stubDir: string | null = null;
const stubModules = new Map<string, string>();

export function registerWebUiStubs(): void {
  uiStubs = true;
}

function* sourceFiles(directory: string): Generator<string> {
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) {
      if (entry !== "node_modules") yield* sourceFiles(full);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.(test|browser\.test)\./.test(entry)) {
      yield full;
    }
  }
}

function importedNames(): Map<string, Set<string>> {
  if (namesBySpecifier !== null) return namesBySpecifier;
  const found = new Map<string, Set<string>>();
  const importPattern = /import\s+(?!type\b)([^"'`;]*?)\s+from\s+["']([^"'./][^"']*)["']/g;
  for (const file of sourceFiles(webSrc)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(importPattern)) {
      const specifier = match[2]!;
      const names = found.get(specifier) ?? new Set<string>();
      for (const part of match[1]!.matchAll(/\{([^}]*)\}/g)) {
        for (const raw of part[1]!.split(",")) {
          const name = raw.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim();
          if (/^[A-Za-z_$][\w$]*$/.test(name) && !raw.trim().startsWith("type ")) names.add(name);
        }
      }
      found.set(specifier, names);
    }
  }
  namesBySpecifier = found;
  return found;
}

function uiStubModule(specifier: string): string {
  const existing = stubModules.get(specifier);
  if (existing !== undefined) return existing;
  stubDir ??= mkdtempSync(path.join(tmpdir(), "t3-web-ui-stubs-"));
  // The JSX transform imports these implicitly.
  const jsx = /^react\/jsx/.test(specifier) ? ["jsx", "jsxs", "jsxDEV", "Fragment"] : [];
  const names = [...new Set([...(importedNames().get(specifier) ?? []), ...jsx])];
  const contents = [
    "const handler = { get: (_t, p) => (p === 'then' ? undefined : stub), apply: () => stub, construct: () => stub };",
    "const stub = new Proxy(function () {}, handler);",
    "export default stub;",
    ...names.map((name) => `export const ${name} = stub;`),
  ].join("\n");
  const file = path.join(stubDir, `${specifier.replace(/[^\w.-]/g, "_")}.mjs`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
  stubModules.set(specifier, file);
  return file;
}
