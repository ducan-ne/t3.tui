/**
 * Lets a differential test load web modules that import UI packages this workspace does not install (react,
 * zustand, @dnd-kit, base-ui, lucide, ...). Every bare specifier the web app cannot resolve from the tui workspace
 * becomes a stub module whose named exports are the names web's sources import from it, each an inert callable.
 * `importWebLogic` registers its own plugin first, so only what it leaves unresolved reaches this one.
 */
import { plugin } from "bun";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "../../..");
const webSrc = path.join(repoRoot, "t3/apps/web/src");
const tuiDir = path.join(repoRoot, "tui");

let namesBySpecifier: Map<string, Set<string>> | null = null;
let registered = false;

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

function scan(): Map<string, Set<string>> {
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

export function registerWebUiStubs(): void {
  if (registered) return;
  registered = true;
  plugin({
    name: "t3-web-ui-stubs",
    setup(build) {
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (!args.importer.startsWith(webSrc)) return undefined;
        try {
          Bun.resolveSync(args.path, tuiDir);
          return undefined;
        } catch {
          return { path: args.path, namespace: "web-ui-stub" };
        }
      });
      build.onLoad({ filter: /.*/, namespace: "web-ui-stub" }, (args) => {
        // The JSX transform imports these implicitly.
        const jsx = /^react\/jsx/.test(args.path) ? ["jsx", "jsxs", "jsxDEV", "Fragment"] : [];
        // zustand keeps real behavior: web modules keep their state in its stores, and a test reads them back.
        if (args.path === "zustand") {
          return {
            loader: "js",
            contents: [
              "export const create = (initializer) => {",
              "  if (initializer === undefined) return (next) => create(next);",
              "  let state;",
              "  const listeners = new Set();",
              "  const setState = (partial) => {",
              "    const next = typeof partial === 'function' ? partial(state) : partial;",
              "    state = { ...state, ...next };",
              "    for (const listener of listeners) listener(state);",
              "  };",
              "  const getState = () => state;",
              "  state = initializer(setState, getState);",
              "  const hook = (selector = (value) => value) => selector(state);",
              "  hook.getState = getState; hook.setState = setState;",
              "  hook.subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };",
              "  return hook;",
              "};",
            ].join("\n"),
          };
        }
        const names = [...new Set([...(scan().get(args.path) ?? []), ...jsx])];
        const contents = [
          "const handler = { get: (_t, p) => (p === 'then' ? undefined : stub), apply: () => stub, construct: () => stub };",
          "const stub = new Proxy(function () {}, handler);",
          "export default stub;",
          ...names.map((name) => `export const ${name} = stub;`),
        ].join("\n");
        return { contents, loader: "js" };
      });
    },
  });
}
