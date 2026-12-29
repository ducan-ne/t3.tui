#!/usr/bin/env bun
/**
 * Mechanical inventory of the upstream T3 Code client surface pinned in `t3/`.
 *
 * Writes a JSON inventory with:
 *   1. keybinding commands (`STATIC_KEYBINDING_COMMANDS`, `script.<id>.run`), default bindings, `when` keys
 *   2. every ServerSettings / ClientSettings key, with patch semantics probed through the upstream
 *      `applyServerSettingsPatch` (server) and the web client-settings persistence (client)
 *   3. web routes (`t3/apps/web/src/routes/*`)
 *   4. RPC/WS methods and orchestration commands, with web (and TUI) call sites
 *   5. every `*.test.*` / `*.spec.*` file in `t3/apps/web`, with a content hash
 *   6. per-file event-handler counts for web components
 * scripts/check-test-parity.ts runs it and checks parity/manifest.json against the upstream parts.
 *
 * Deterministic: the same `t3/` commit and `tui/src` tree produce byte-identical output.
 *   bun scripts/parity-inventory.ts --out <file>
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dir, "..");
const t3Root = path.join(repoRoot, "t3");
const webRoot = path.join(t3Root, "apps/web");
const webSrc = path.join(webRoot, "src");
const clientRuntimeSrc = path.join(t3Root, "packages/client-runtime/src");
const tuiSrc = path.join(repoRoot, "tui/src");

// Bun isolates workspace dependencies, so upstream packages resolve from the `tui` workspace.
const load = (specifier: string) => import(Bun.resolveSync(specifier, path.join(repoRoot, "tui")));
const ts: typeof import("typescript") = (await load("typescript")).default;
const contracts = Object.assign(
  {},
  await load("@t3tools/contracts/keybindings"),
  await load("@t3tools/contracts/rpc"),
  await load("@t3tools/contracts/orchestrationV2"),
  await load("@t3tools/contracts/clientRpcPermissions"),
  await load("@t3tools/contracts/providerInstance"),
);
const settings = await load("@t3tools/contracts/settings");
const sharedKeybindings = await load("@t3tools/shared/keybindings");
const sharedServerSettings = await load("@t3tools/shared/serverSettings");
const Schema = await load("effect/Schema");
const SchemaAST = await load("effect/SchemaAST");
const RpcSchema = await load("effect/rpc/RpcSchema");

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Site = string; // "<repo-relative path>:<line>"

const rel = (absolute: string) => path.relative(repoRoot, absolute).split(path.sep).join("/");
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const uniqueSorted = (values: Iterable<string>) => [...new Set(values)].sort(compareSites);

function compareSites(a: string, b: string): number {
  const [fileA, lineA] = splitSite(a);
  const [fileB, lineB] = splitSite(b);
  return fileA === fileB ? lineA - lineB : byString(fileA, fileB);
}

function splitSite(site: string): [string, number] {
  const index = site.lastIndexOf(":");
  const line = Number(site.slice(index + 1));
  return Number.isInteger(line) ? [site.slice(0, index), line] : [site, 0];
}

// ---------------------------------------------------------------------------------------------
// Source walking and parsing
// ---------------------------------------------------------------------------------------------

const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "build", "coverage"]);
const TEST_FILE = /\.(test|spec)\.[^.]+$/;
const TEST_DIRECTORY = /(^|\/)(test|tests|__tests__|__mocks__|testing|test-utils|fixtures)(\/|$)/;

function walk(directory: string, accept: (absolute: string) => boolean): string[] {
  const output: string[] = [];
  if (!existsSync(directory)) return output;
  for (const name of readdirSync(directory).sort(byString)) {
    if (name.startsWith(".") || SKIPPED_DIRECTORIES.has(name)) continue;
    const absolute = path.join(directory, name);
    if (statSync(absolute).isDirectory()) output.push(...walk(absolute, accept));
    else if (accept(absolute)) output.push(absolute);
  }
  return output;
}

const isSource = (absolute: string) => /\.(ts|tsx|mts)$/.test(absolute) && !absolute.endsWith(".d.ts");
const isProductSource = (root: string) => (absolute: string) =>
  isSource(absolute) &&
  !TEST_FILE.test(absolute) &&
  !/\.stories\.tsx?$/.test(absolute) &&
  !TEST_DIRECTORY.test(path.relative(root, absolute).split(path.sep).join("/"));

const parsed = new Map<string, import("typescript").SourceFile>();
function parse(absolute: string): import("typescript").SourceFile {
  const cached = parsed.get(absolute);
  if (cached) return cached;
  const kind = absolute.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(absolute, readFileSync(absolute, "utf8"), ts.ScriptTarget.Latest, true, kind);
  parsed.set(absolute, file);
  return file;
}

function visit(node: import("typescript").Node, fn: (node: import("typescript").Node) => void): void {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

const site = (file: import("typescript").SourceFile, node: import("typescript").Node): Site =>
  `${rel(file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;

function stringLiteralText(node: import("typescript").Node): string | null {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) return null;
  const parent = node.parent;
  if (parent && (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent))) {
    return null;
  }
  if (parent && ts.isExternalModuleReference(parent)) return null;
  return node.text;
}

function propertyNameText(name: import("typescript").PropertyName | undefined): string | null {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isPrivateIdentifier(name)) return name.text;
  return null;
}

const webFiles = walk(webSrc, isProductSource(webSrc));
const clientRuntimeFiles = walk(clientRuntimeSrc, isProductSource(clientRuntimeSrc));
const tuiFiles = walk(tuiSrc, isProductSource(tuiSrc));

// Section 4 resolves references with the TypeScript checker over web, client-runtime and tui
// sources. Only those sources resolve; other packages stay unresolved (typed `any`), which keeps
// checking cheap and does not affect resolving bindings declared in these sources.
const universe = new Set([...webFiles, ...clientRuntimeFiles, ...tuiFiles]);
const clientRuntimeRoot = path.join(t3Root, "packages/client-runtime");
const clientRuntimeExportMap: Record<string, unknown> =
  JSON.parse(readFileSync(path.join(clientRuntimeRoot, "package.json"), "utf8")).exports ?? {};

function resolveFileCandidate(base: string): string | null {
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (universe.has(candidate)) return candidate;
  }
  return null;
}

function exportTarget(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return exportTarget(record.import ?? record.default ?? record.types);
  }
  return null;
}

/** Relative imports, the web `~/` alias and `@t3tools/client-runtime` subpaths (package exports map). */
function resolveSpecifier(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith(".")) return resolveFileCandidate(path.resolve(path.dirname(fromFile), specifier));
  if (specifier.startsWith("~/") && fromFile.startsWith(`${webSrc}/`)) return resolveFileCandidate(path.join(webSrc, specifier.slice(2)));
  const prefix = "@t3tools/client-runtime";
  if (specifier !== prefix && !specifier.startsWith(`${prefix}/`)) return null;
  const subpath = specifier === prefix ? "." : `./${specifier.slice(prefix.length + 1)}`;
  let target = exportTarget(clientRuntimeExportMap[subpath]);
  if (target === null) {
    for (const [pattern, value] of Object.entries(clientRuntimeExportMap)) {
      if (!pattern.includes("*")) continue;
      const [head, tail] = pattern.split("*") as [string, string];
      if (subpath.startsWith(head) && subpath.endsWith(tail)) {
        target = exportTarget(value)?.replace("*", subpath.slice(head.length, subpath.length - tail.length)) ?? null;
        break;
      }
    }
  }
  return target === null ? null : resolveFileCandidate(path.join(clientRuntimeRoot, target));
}

const compilerOptions: import("typescript").CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  allowImportingTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};
const compilerHost = ts.createCompilerHost(compilerOptions, true);
compilerHost.resolveModuleNameLiterals = (literals, containingFile) =>
  literals.map((literal) => {
    const resolved = resolveSpecifier(containingFile, literal.text);
    return {
      resolvedModule:
        resolved === null
          ? undefined
          : { resolvedFileName: resolved, extension: resolved.endsWith(".tsx") ? ts.Extension.Tsx : ts.Extension.Ts, isExternalLibraryImport: false },
    };
  });
const program = ts.createProgram([...universe], compilerOptions, compilerHost);
const checker = program.getTypeChecker();
for (const file of program.getSourceFiles()) if (universe.has(file.fileName)) parsed.set(file.fileName, file);

/** All string-literal occurrences per text, for the given files. */
function indexStringLiterals(files: string[]): Map<string, Site[]> {
  const index = new Map<string, Site[]>();
  for (const absolute of files) {
    const file = parse(absolute);
    visit(file, (node) => {
      const text = stringLiteralText(node);
      if (text === null || text.length === 0 || text.length > 96) return;
      const sites = index.get(text) ?? [];
      sites.push(site(file, node));
      index.set(text, sites);
    });
  }
  return index;
}

const webLiterals = indexStringLiterals(webFiles);
const tuiLiterals = indexStringLiterals(tuiFiles);
const literalSites = (index: Map<string, Site[]>, text: string) => uniqueSorted(index.get(text) ?? []);

// ---------------------------------------------------------------------------------------------
// 1. Keybinding commands
// ---------------------------------------------------------------------------------------------

type KeybindingRule = { key: string; command: string; when?: string };
type WhenNode =
  | { type: "identifier"; name: string }
  | { type: "not"; node: WhenNode }
  | { type: "and" | "or"; left: WhenNode; right: WhenNode };

function whenIdentifiers(node: WhenNode | null, into = new Set<string>()): Set<string> {
  if (!node) return into;
  if (node.type === "identifier") into.add(node.name);
  else if (node.type === "not") whenIdentifiers(node.node, into);
  else {
    whenIdentifiers(node.left, into);
    whenIdentifiers(node.right, into);
  }
  return into;
}

const staticCommands: readonly string[] = contracts.STATIC_KEYBINDING_COMMANDS;
const defaultKeybindings: readonly KeybindingRule[] = sharedKeybindings.DEFAULT_KEYBINDINGS;
const commandGroups: Record<string, readonly string[]> = {
  threadJump: contracts.THREAD_JUMP_KEYBINDING_COMMANDS,
  modelPickerJump: contracts.MODEL_PICKER_JUMP_KEYBINDING_COMMANDS,
};

function bindingEntry(rule: KeybindingRule) {
  const whenAst: WhenNode | null = rule.when ? sharedKeybindings.parseKeybindingWhenExpression(rule.when) : null;
  return {
    key: rule.key,
    when: rule.when ?? null,
    whenKeys: [...whenIdentifiers(whenAst)].sort(byString),
    shortcut: sharedKeybindings.parseKeybindingShortcut(rule.key) as Json,
  };
}

const commands = staticCommands.map((id) => ({
  id,
  namespace: id.split(".")[0]!,
  group: Object.entries(commandGroups).find(([, members]) => members.includes(id))?.[0] ?? null,
  defaultBindings: defaultKeybindings.filter((rule) => rule.command === id).map(bindingEntry),
  webReferences: literalSites(webLiterals, id),
  tuiReferences: literalSites(tuiLiterals, id),
}));

const unknownDefaultCommands = defaultKeybindings
  .map((rule) => rule.command)
  .filter((command) => !staticCommands.includes(command));

/** Template literals such as `script.${id}.run` build the dynamic project-script commands. */
function scriptCommandSites(files: string[]): Site[] {
  const sites: Site[] = [];
  for (const absolute of files) {
    const file = parse(absolute);
    visit(file, (node) => {
      if (ts.isTemplateExpression(node) && node.head.text === "script.") sites.push(site(file, node));
      const text = stringLiteralText(node);
      if (text !== null && /^script\.[a-z0-9][a-z0-9-]*\.run$/.test(text)) sites.push(site(file, node));
    });
  }
  return uniqueSorted(sites);
}

/** Object-literal properties named after a `when` key: where a client supplies that context. */
function whenKeyProviders(files: string[], keys: Set<string>): Map<string, Site[]> {
  const providers = new Map<string, Site[]>();
  for (const absolute of files) {
    const file = parse(absolute);
    visit(file, (node) => {
      if (!(ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))) return;
      if (!ts.isObjectLiteralExpression(node.parent)) return;
      const name = propertyNameText(node.name);
      if (name === null || !keys.has(name)) return;
      const sites = providers.get(name) ?? [];
      sites.push(site(file, node));
      providers.set(name, sites);
    });
  }
  return providers;
}

function interfaceProperties(absolute: string, interfaceName: string): string[] {
  const names: string[] = [];
  visit(parse(absolute), (node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === interfaceName) {
      for (const member of node.members) {
        const name = member.name ? propertyNameText(member.name) : null;
        if (name !== null) names.push(name);
      }
    }
  });
  return names.sort(byString);
}

/** Command palette entries: object literals with a `value` in the web palette modules. */
function paletteItems(): Array<{ value: string; label: string | null; site: Site }> {
  const items: Array<{ value: string; label: string | null; site: Site }> = [];
  const files = webFiles.filter((absolute) => /^CommandPalette[^/]*\.tsx?$/.test(path.basename(absolute)));
  for (const absolute of files) {
    const file = parse(absolute);
    visit(file, (node) => {
      if (!ts.isObjectLiteralExpression(node)) return;
      let value: string | null = null;
      let label: string | null = null;
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const name = propertyNameText(property.name);
        if (name === "value") {
          const initializer = property.initializer;
          value =
            stringLiteralText(initializer) ??
            (ts.isTemplateExpression(initializer) ? `${initializer.head.text}\${…}` : null);
        }
        if (name === "label") {
          visit(property.initializer, (inner) => {
            const text = label === null ? stringLiteralText(inner) : null;
            if (text) label = text;
          });
        }
      }
      if (value !== null) items.push({ value, label, site: site(file, node) });
    });
  }
  return items.sort((a, b) => byString(a.value, b.value) || compareSites(a.site, b.site));
}

const webKeybindingsFile = path.join(webSrc, "keybindings.ts");
const declaredContextKeys = interfaceProperties(webKeybindingsFile, "ShortcutMatchContext");
const defaultWhenKeys = new Set(commands.flatMap((command) => command.defaultBindings.flatMap((b) => b.whenKeys)));
const allWhenKeys = new Set([...declaredContextKeys, ...defaultWhenKeys]);
const webWhenProviders = whenKeyProviders(webFiles, allWhenKeys);
const tuiWhenProviders = whenKeyProviders(tuiFiles, allWhenKeys);

const whenContextKeys = [...allWhenKeys].sort(byString).map((key) => ({
  key,
  declaredInShortcutMatchContext: declaredContextKeys.includes(key),
  usedByDefaultBindingsOf: commands
    .filter((command) => command.defaultBindings.some((binding) => binding.whenKeys.includes(key)))
    .map((command) => command.id),
  webProviders: uniqueSorted(webWhenProviders.get(key) ?? []),
  tuiProviders: uniqueSorted(tuiWhenProviders.get(key) ?? []),
}));

// ---------------------------------------------------------------------------------------------
// 2. Settings keys and patch semantics
// ---------------------------------------------------------------------------------------------

type Ast = { _tag: string; [key: string]: any };

function resolveAst(ast: Ast): Ast {
  let current = ast;
  for (let guard = 0; current._tag === "Suspend" && guard < 16; guard++) current = current.thunk();
  return current;
}

function astName(ast: Ast): string | null {
  const annotations = ast.annotations ?? {};
  const name = annotations.identifier ?? annotations.title;
  return typeof name === "string" ? name : null;
}

function describeAst(input: Ast, depth = 0): string {
  const ast = resolveAst(input);
  const name = astName(ast);
  if (depth > 0 && name) return name;
  switch (ast._tag) {
    case "Literal":
      return JSON.stringify(ast.literal);
    case "Union": {
      const members = (ast.types as Ast[]).map((member) => describeAst(member, depth + 1));
      return members.length > 8 ? `${members.slice(0, 8).join(" | ")} | …(${members.length})` : members.join(" | ");
    }
    case "Arrays": {
      const element = ast.rest?.[0] ?? ast.elements?.[0];
      return `Array<${element ? describeAst(element, depth + 1) : "never"}>`;
    }
    case "Objects": {
      if (ast.propertySignatures.length === 0 && ast.indexSignatures.length > 0) {
        const index = ast.indexSignatures[0];
        return `Record<${describeAst(index.parameter, depth + 1)}, ${describeAst(index.type, depth + 1)}>`;
      }
      if (depth > 1) return name ?? "Struct";
      const fields = (ast.propertySignatures as Ast[]).map((property) => String(property.name)).sort(byString);
      return `Struct{${fields.join(",")}}`;
    }
    case "Declaration":
      return name ?? "Declaration";
    default:
      return name && depth > 0 ? name : ast._tag;
  }
}

/** The patch value shape decides which structural probe applies. */
function shapeOf(input: Ast): { shape: "record" | "struct" | "array" | "scalar"; nullable: boolean; ast: Ast } {
  const ast = resolveAst(input);
  if (ast._tag === "Union") {
    const members = (ast.types as Ast[]).map(resolveAst);
    const nonNull = members.filter((member) => member._tag !== "Null" && member._tag !== "Undefined");
    const nullable = nonNull.length !== members.length;
    if (nonNull.length === 1) return { ...shapeOf(nonNull[0]!), nullable: nullable || shapeOf(nonNull[0]!).nullable };
    // A union of structs (e.g. a config or an `{ update }` wrapper) probes through its widest member.
    const structs = nonNull.filter((member) => member._tag === "Objects" && member.propertySignatures.length > 0);
    if (structs.length === nonNull.length && structs.length > 0) {
      const widest = [...structs].sort((a, b) => b.propertySignatures.length - a.propertySignatures.length)[0]!;
      return { shape: "struct", nullable, ast: widest };
    }
    return { shape: "scalar", nullable, ast };
  }
  if (ast._tag === "Objects") {
    const shape = ast.propertySignatures.length === 0 && ast.indexSignatures.length > 0 ? "record" : "struct";
    return { shape, nullable: false, ast };
  }
  if (ast._tag === "Arrays") return { shape: "array", nullable: false, ast };
  return { shape: "scalar", nullable: false, ast };
}

/** Encoded candidate values for an AST, used to build a decodable probe patch. */
function encodedCandidates(input: Ast, depth = 0): unknown[] {
  if (depth > 6) return [];
  const ast = resolveAst(SchemaAST.toEncoded(input));
  switch (ast._tag) {
    case "Boolean":
      return [true, false];
    case "String":
      return ["probe-value", "probe"];
    case "Number":
      return [7, 1, 2, 3, 5, 10, 14, 30, 45, 60, 90, 120, 1000, 45_000, 600_000];
    case "Literal":
      return [ast.literal];
    case "Null":
      return [null];
    case "Union":
      return (ast.types as Ast[]).flatMap((member) => encodedCandidates(member, depth + 1)).slice(0, 24);
    case "Arrays": {
      const element = ast.rest?.[0] ?? ast.elements?.[0];
      const sample = element ? encodedCandidates(element, depth + 1)[0] : undefined;
      return sample === undefined ? [[]] : [[sample], []];
    }
    case "Objects": {
      if (ast.propertySignatures.length === 0) return [{}];
      const value: Record<string, unknown> = {};
      for (const property of ast.propertySignatures as Ast[]) {
        if (SchemaAST.isOptional(property.type)) continue;
        const candidate = encodedCandidates(property.type, depth + 1)[0];
        if (candidate === undefined) return [];
        value[String(property.name)] = candidate;
      }
      return [value];
    }
    default:
      return [];
  }
}

function canonical(value: unknown): Json {
  if (value === undefined) return null;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof (record as { toJSON?: unknown }).toJSON === "function") return canonical((record as any).toJSON());
    const output: Record<string, Json> = {};
    for (const key of Object.keys(record).sort(byString)) {
      if (record[key] !== undefined) output[key] = canonical(record[key]);
    }
    return output;
  }
  return String(value);
}

const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const serverFields: Record<string, any> = settings.ServerSettings.fields;
const serverPatchFields: Record<string, any> = settings.ServerSettingsPatch.fields;
const clientServerPatchFields: Record<string, any> = settings.ClientServerSettingsPatch.fields;
const clientFields: Record<string, any> = settings.ClientSettingsSchema.fields;
// `ClientSettingsPatch` is `Partial<ClientSettings>`: every client key can be patched.
const clientPatchFields = clientFields;
const projectScopedKeys = new Set<string>(settings.PROJECT_SCOPED_SERVER_SETTING_KEYS ?? []);
const projectOverrideFields = new Set(Object.keys(settings.ProjectSettingsOverrides.fields));
const apply = sharedServerSettings.applyServerSettingsPatch as (current: any, patch: any) => any;
const defaults = settings.DEFAULT_SERVER_SETTINGS;
const encodedServerDefaults = Schema.encodeSync(settings.ServerSettings)(defaults) as Record<string, unknown>;
const normalizedDefaults = apply(defaults, {}) as Record<string, unknown>;
const encodedClientDefaults = Schema.encodeSync(settings.ClientSettingsSchema)(
  settings.DEFAULT_CLIENT_SETTINGS,
) as Record<string, unknown>;

const changedKeys = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !same(before[key], after[key]))
    .sort(byString);

/** A decoded single-key patch that changes stored settings, if one can be built from the schema. */
function decodedProbe(key: string, preferNull = false): Record<string, unknown> | null {
  const candidates = encodedCandidates(serverPatchFields[key].ast);
  const ordered = preferNull
    ? candidates.filter((value) => value === null)
    : [...candidates.filter((value) => value !== null), ...candidates.filter((value) => value === null)];
  for (const candidate of ordered) {
    let patch: Record<string, unknown>;
    try {
      patch = Schema.decodeUnknownSync(settings.ServerSettingsPatch)({ [key]: candidate });
    } catch {
      continue;
    }
    if (preferNull) return patch;
    try {
      // Applying any patch normalizes derived keys, so compare against an empty patch, not raw defaults.
      const changed = changedKeys(normalizedDefaults, apply(defaults, patch));
      if (Object.hasOwn(serverFields, key) ? changed.includes(key) : changed.length > 0) return patch;
    } catch {
      continue;
    }
  }
  return null;
}

type Semantics = {
  kind: string;
  detail: string[];
  sideEffects: string[];
  probe: "decoded" | "structural" | "none";
};

// Synthetic keys the schema does not know: they reveal whether a merge keeps stored keys it was not sent.
const UNKNOWN_KEEP = "__probeKeep";
const UNKNOWN_NESTED = "__probeNested";

const structFieldNames = (ast: Ast) =>
  (ast.propertySignatures as Ast[]).map((property) => String(property.name)).sort(byString);

function probeServerPatchKey(key: string): Semantics {
  const { shape, nullable, ast } = shapeOf(serverPatchFields[key].ast);
  const stored = Object.hasOwn(serverFields, key);
  const detail: string[] = [];
  /** Applies `patch` over defaults + `current`, diffed against the same state normalized by an empty patch. */
  const attempt = (current: Record<string, unknown>, patch: Record<string, unknown>) => {
    try {
      const state = { ...defaults, ...current };
      const base = apply(state, {}) as Record<string, unknown>;
      const result = apply(state, patch) as Record<string, unknown>;
      return { base, result, sideEffects: changedKeys(base, result).filter((changed) => changed !== key) };
    } catch (error) {
      detail.push(`probe threw: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      return null;
    }
  };
  const nullDetail = () => {
    const nullPatch = decodedProbe(key, true);
    const nonNull = decodedProbe(key);
    const run = nullPatch && nonNull ? attempt({ [key]: nonNull[key] }, nullPatch) : null;
    if (run) detail.push(run.result[key] === null ? "null stores null" : `null stores ${JSON.stringify(canonical(run.result[key]))}`);
  };
  /** Which known fields survive when a patch omits them (only reported when the answer is mixed). */
  const omittedFieldReport = (fields: string[], patchedField: string, read: (state: Record<string, any>) => any, wrap: (value: unknown) => Record<string, unknown>) => {
    const fullOld = Object.fromEntries(fields.map((field) => [field, `old-${field}`]));
    const run = attempt(wrap(fullOld), wrap({ [patchedField]: "new-patched" }));
    if (!run) return;
    const value = read(run.result) ?? {};
    const others = fields.filter((field) => field !== patchedField);
    const retained = others.filter((field) => value[field] === `old-${field}`);
    const dropped = others.filter((field) => value[field] !== `old-${field}`);
    if (retained.length > 0 && dropped.length > 0) {
      detail.push(`omitted fields retained: ${retained.join(", ")}; dropped: ${dropped.join(", ")}`);
    }
  };

  if (!stored) {
    const patch = decodedProbe(key);
    if (!patch) return { kind: "operation", detail: ["no decodable probe value"], sideEffects: [], probe: "none" };
    const run = attempt({}, patch);
    return { kind: "operation", detail, sideEffects: run ? changedKeys(run.base, run.result) : [], probe: "decoded" };
  }

  if (shape === "scalar") {
    const patch = decodedProbe(key);
    if (!patch) return { kind: "unprobed", detail: ["no decodable probe value"], sideEffects: [], probe: "none" };
    const run = attempt({}, patch);
    if (!run) return { kind: "custom", detail, sideEffects: [], probe: "decoded" };
    const kind = same(run.result[key], patch[key]) ? "replace" : "transformed";
    if (kind === "transformed") {
      detail.push(`patched ${JSON.stringify(canonical(patch[key]))} stored as ${JSON.stringify(canonical(run.result[key]))}`);
    }
    if (nullable) nullDetail();
    return { kind, detail, sideEffects: run.sideEffects, probe: "decoded" };
  }

  if (shape === "array") {
    const run = attempt({ [key]: ["probe-old"] }, { [key]: ["probe-new"] });
    if (!run) return { kind: "custom", detail, sideEffects: [], probe: "structural" };
    const replaced = same(run.result[key], ["probe-new"]);
    if (!replaced) detail.push(`["probe-old"] patched with ["probe-new"] stored as ${JSON.stringify(canonical(run.result[key]))}`);
    return { kind: replaced ? "replace" : "custom", detail, sideEffects: run.sideEffects, probe: "structural" };
  }

  if (shape === "struct") {
    const fields = structFieldNames(ast);
    const patched = fields[0]!;
    const kept = fields[1];
    const currentValue = {
      ...(((defaults as Record<string, unknown>)[key] ?? {}) as object),
      [patched]: "old-patched",
      ...(kept === undefined ? {} : { [kept]: "old-kept" }),
      [UNKNOWN_KEEP]: "old",
      [UNKNOWN_NESTED]: { keep: 1, set: 1 },
    };
    const run = attempt({ [key]: currentValue }, { [key]: { [patched]: "new-patched", [UNKNOWN_NESTED]: { set: 2 } } });
    if (!run) return { kind: "custom", detail, sideEffects: [], probe: "structural" };
    const value = (run.result[key] ?? {}) as Record<string, any>;
    if (value[patched] !== "new-patched") {
      return { kind: "custom", detail: [...detail, `field ${patched} not stored verbatim`], sideEffects: run.sideEffects, probe: "structural" };
    }
    const keepsKnown = kept === undefined ? Object.hasOwn(value, UNKNOWN_KEEP) : value[kept] === "old-kept";
    detail.push(`probed fields: ${patched}${kept === undefined ? "" : `, ${kept}`}`);
    detail.push(Object.hasOwn(value, UNKNOWN_KEEP) ? "unknown stored keys kept" : "unknown stored keys dropped");
    if (fields.length > 2) omittedFieldReport(fields, patched, (state) => state[key], (value) => ({ [key]: value }));
    if (nullable) nullDetail();
    const nested = value[UNKNOWN_NESTED];
    const kind = !keepsKnown ? "replace" : nested?.keep === 1 && nested?.set === 2 ? "deep-merge" : "merge-fields";
    return { kind, detail, sideEffects: run.sideEffects, probe: "structural" };
  }

  // record
  const entry = shapeOf((ast.indexSignatures[0] as Ast).type);
  const objectEntries = entry.shape === "struct" || entry.shape === "record";
  const entryFields = entry.shape === "struct" ? structFieldNames(entry.ast) : [];
  const patchedField = entryFields[0] ?? "set";
  const keptField = entryFields[1] ?? (entry.shape === "record" ? "kept" : undefined);
  const entryA = objectEntries
    ? {
        [patchedField]: "old-patched",
        ...(keptField === undefined ? {} : { [keptField]: "old-kept" }),
        [UNKNOWN_KEEP]: "old",
        [UNKNOWN_NESTED]: { keep: 1, set: 1 },
      }
    : "old-a";
  const entryB = objectEntries ? { [patchedField]: "old-b" } : "old-b";
  const patchA = objectEntries ? { [patchedField]: "new-patched", [UNKNOWN_NESTED]: { set: 2 } } : "new-a";
  const run = attempt({ [key]: { "probe-a": entryA, "probe-b": entryB } }, { [key]: { "probe-a": patchA } });
  if (!run) return { kind: "custom", detail, sideEffects: [], probe: "structural" };
  const map = (run.result[key] ?? {}) as Record<string, any>;
  const keepsOthers = Object.hasOwn(map, "probe-b");
  let entryKind: string;
  if (objectEntries) {
    const a = (map["probe-a"] ?? {}) as Record<string, any>;
    if (a[patchedField] !== "new-patched") {
      entryKind = "custom";
      detail.push(`entry field ${patchedField} not stored verbatim`);
    } else {
      const keepsKnown = keptField === undefined ? Object.hasOwn(a, UNKNOWN_KEEP) : a[keptField] === "old-kept";
      entryKind = !keepsKnown ? "replace" : a[UNKNOWN_NESTED]?.keep === 1 && a[UNKNOWN_NESTED]?.set === 2 ? "deep-merge" : "merge-fields";
      detail.push(`probed entry fields: ${patchedField}${keptField === undefined ? "" : `, ${keptField}`}`);
      detail.push(Object.hasOwn(a, UNKNOWN_KEEP) ? "unknown stored entry keys kept" : "unknown stored entry keys dropped");
      if (entryFields.length > 2) {
        omittedFieldReport(entryFields, patchedField, (state) => state[key]?.["probe-a"], (value) => ({ [key]: { "probe-a": value } }));
      }
    }
  } else {
    entryKind = map["probe-a"] === "new-a" ? "replace" : "custom";
  }
  if (entry.nullable || nullable) {
    const nullRun = attempt({ [key]: { "probe-a": entryA, "probe-b": entryB } }, { [key]: { "probe-a": null } });
    if (nullRun) {
      const nullMap = (nullRun.result[key] ?? {}) as Record<string, unknown>;
      detail.push(
        !Object.hasOwn(nullMap, "probe-a")
          ? "null entry removes it"
          : nullMap["probe-a"] === null
            ? "null entry stored as null"
            : `null entry stores ${JSON.stringify(canonical(nullMap["probe-a"]))}`,
      );
    }
  }
  return {
    kind: keepsOthers ? `merge-entries(${entryKind})` : `replace-map(${entryKind})`,
    detail,
    sideEffects: run.sideEffects,
    probe: "structural",
  };
}

/** Lines in the upstream patch function that name each destructured or replaced key. */
function explicitPatchHandling(): Map<string, Site[]> {
  const absolute = path.join(t3Root, "packages/shared/src/serverSettings.ts");
  const file = parse(absolute);
  const sitesByKey = new Map<string, Site[]>();
  visit(file, (node) => {
    if (!ts.isFunctionDeclaration(node) || node.name?.text !== "applyServerSettingsPatch") return;
    visit(node, (inner) => {
      let key: string | null = null;
      if (ts.isBindingElement(inner)) key = propertyNameText(inner.propertyName as any) ?? (ts.isIdentifier(inner.name) ? inner.name.text : null);
      if (ts.isPropertyAccessExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === "patch") key = inner.name.text;
      if (key === null || !Object.hasOwn(serverPatchFields, key)) return;
      const sites = sitesByKey.get(key) ?? [];
      sites.push(site(file, inner));
      sitesByKey.set(key, sites);
    });
  });
  return sitesByKey;
}

const explicitHandling = explicitPatchHandling();

function requiredScopes(key: string): string[] {
  const patch = decodedProbe(key) ?? { [key]: encodedServerDefaults[key] ?? {} };
  try {
    return [...settings.requiredScopesForServerSettingsPatch(patch)].map(String).sort(byString);
  } catch {
    return [];
  }
}

/** Identifier and string-literal sites of the given names in the given files. */
function mentionIndex(files: string[], names: Set<string>): Map<string, Site[]> {
  const index = new Map<string, Site[]>();
  for (const absolute of files) {
    const file = parse(absolute);
    visit(file, (node) => {
      const name = ts.isIdentifier(node) ? node.text : stringLiteralText(node);
      if (name === null || !names.has(name)) return;
      const sites = index.get(name) ?? [];
      sites.push(site(file, node));
      index.set(name, sites);
    });
  }
  return index;
}

const settingsKeyNames = new Set([
  ...Object.keys(serverFields), ...Object.keys(serverPatchFields), ...Object.keys(clientFields), ...Object.keys(clientPatchFields),
]);
const tuiSettingsMentions = mentionIndex(tuiFiles, settingsKeyNames);
const webSettingsMentions = mentionIndex(webFiles, settingsKeyNames);
const tuiMentions = (key: string) => uniqueSorted(tuiSettingsMentions.get(key) ?? []);
const webMentions = (key: string) => uniqueSorted(webSettingsMentions.get(key) ?? []);

const serverKeys = [...new Set([...Object.keys(serverFields), ...Object.keys(serverPatchFields)])].sort(byString);
const serverSettingsInventory = serverKeys.map((key) => {
  const stored = Object.hasOwn(serverFields, key);
  const patchable = Object.hasOwn(serverPatchFields, key);
  return {
    key,
    stored,
    type: stored ? describeAst(serverFields[key].ast) : null,
    patchType: patchable ? describeAst(serverPatchFields[key].ast) : null,
    default: stored ? canonical(encodedServerDefaults[key]) : null,
    patchable,
    clientWritable: Object.hasOwn(clientServerPatchFields, key),
    projectScoped: projectScopedKeys.has(key),
    projectOverridable: projectOverrideFields.has(key),
    requiredScopes: patchable ? requiredScopes(key) : [],
    patchSemantics: patchable ? probeServerPatchKey(key) : { kind: "not-patchable", detail: [], sideEffects: [], probe: "none" },
    upstreamPatchHandling: uniqueSorted(explicitHandling.get(key) ?? []),
    webMentions: webMentions(key),
    tuiMentions: tuiMentions(key),
  };
});

function functionSite(absolute: string, functionName: string): Site | null {
  const file = parse(absolute);
  let found: Site | null = null;
  visit(file, (node) => {
    if (found === null && ts.isFunctionDeclaration(node) && node.name?.text === functionName) found = site(file, node);
  });
  return found;
}

const webClientPersistSite = functionSite(path.join(webSrc, "hooks/useSettings.ts"), "persistClientSettingsPatch");
const webSplitPatchSite = functionSite(path.join(webSrc, "hooks/useSettings.ts"), "splitPatch");
const clientKeys = [...new Set([...Object.keys(clientFields), ...Object.keys(clientPatchFields)])].sort(byString);
const clientSettingsInventory = clientKeys.map((key) => {
  const stored = Object.hasOwn(clientFields, key);
  const routedToServer = Object.hasOwn(serverFields, key);
  return {
    key,
    stored,
    type: stored ? describeAst(clientFields[key].ast) : null,
    default: stored ? canonical(encodedClientDefaults[key]) : null,
    patchable: Object.hasOwn(clientPatchFields, key),
    routedTo: routedToServer ? "server" : "client",
    patchSemantics: {
      kind: routedToServer ? "server-patch" : "replace",
      detail: routedToServer
        ? [`web splitPatch routes this key to server.updateSettings (${webSplitPatchSite})`]
        : [`web persistClientSettingsPatch shallow-merges {...current, ...patch} (${webClientPersistSite})`],
    },
    webMentions: webMentions(key),
    tuiMentions: tuiMentions(key),
  };
});

// ---------------------------------------------------------------------------------------------
// 3. Routes
// ---------------------------------------------------------------------------------------------

const routeFiles = walk(path.join(webSrc, "routes"), (absolute) => isSource(absolute) && !TEST_FILE.test(absolute));
const routes = routeFiles
  .filter((absolute) => !absolute.endsWith("routeTree.gen.ts"))
  .map((absolute) => {
    const file = parse(absolute);
    let routePath: string | null = null;
    let declaration: Site | null = null;
    const options: string[] = [];
    let component: string | null = null;
    visit(file, (node) => {
      if (!ts.isCallExpression(node)) return;
      const callee = node.expression;
      // createFileRoute("/path")({ ...options })
      if (ts.isCallExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "createFileRoute") {
        const argument = callee.arguments[0];
        routePath = argument ? stringLiteralText(argument) : null;
        declaration = site(file, node);
        const optionsArgument = node.arguments[0];
        if (optionsArgument && ts.isObjectLiteralExpression(optionsArgument)) {
          for (const property of optionsArgument.properties) {
            const name = property.name ? propertyNameText(property.name as any) : null;
            if (name) options.push(name);
            if (name === "component" && ts.isPropertyAssignment(property)) component = property.initializer.getText(file);
          }
        }
      }
      if (ts.isIdentifier(callee) && callee.text === "createRootRoute") {
        routePath = "__root__";
        declaration = site(file, node);
      }
    });
    const pathValue = routePath as string | null;
    return {
      file: rel(absolute),
      path: pathValue,
      declaration,
      kind:
        pathValue === "__root__"
          ? "root"
          : pathValue?.startsWith("/_chat/settings/")
            ? "settings"
            : pathValue === "/_chat/settings"
              ? "settings-layout"
              : pathValue?.startsWith("/_chat")
                ? "chat"
                : "standalone",
      options: options.sort(byString),
      component,
    };
  });

// ---------------------------------------------------------------------------------------------
// 4. RPC methods and orchestration commands, with call sites
// ---------------------------------------------------------------------------------------------

const methodConstants = new Map<string, string>(); // method -> constant expression
for (const [name, value] of Object.entries(contracts.WS_METHODS as Record<string, string>)) {
  methodConstants.set(value, `WS_METHODS.${name}`);
}
for (const [name, value] of Object.entries(contracts.ORCHESTRATION_V2_WS_METHODS as Record<string, string>)) {
  if (!methodConstants.has(value)) methodConstants.set(value, `ORCHESTRATION_V2_WS_METHODS.${name}`);
}
const constantLookup = new Map<string, string>(); // "WS_METHODS.x" -> method
for (const [name, value] of Object.entries(contracts.WS_METHODS as Record<string, string>)) constantLookup.set(`WS_METHODS.${name}`, value);
for (const [name, value] of Object.entries(contracts.ORCHESTRATION_V2_WS_METHODS as Record<string, string>)) {
  constantLookup.set(`ORCHESTRATION_V2_WS_METHODS.${name}`, value);
}

const groupRequests = contracts.WsRpcGroup.requests as ReadonlyMap<string, any>;
const allMethods = [...new Set([...groupRequests.keys(), ...methodConstants.keys()])].sort(byString);
const methodSet = new Set(allMethods);

const orchestrationCommandTypes = (contracts.OrchestrationV2Command.members as any[])
  .map((member) => member.fields?.type?.ast)
  .filter(Boolean)
  .map((ast: Ast) => resolveAst(ast))
  .filter((ast: Ast) => ast._tag === "Literal")
  .map((ast: Ast) => String(ast.literal))
  .sort(byString) as string[];
const orchestrationCommandSet = new Set(orchestrationCommandTypes);

type Target = string; // "rpc:<method>" | "cmd:<type>"

/** Direct target references in a file: method constants, method strings, `type: "<command>"`. */
function directTargets(file: import("typescript").SourceFile): Array<{ target: Target; node: import("typescript").Node }> {
  const found: Array<{ target: Target; node: import("typescript").Node }> = [];
  visit(file, (node) => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      const method = constantLookup.get(`${node.expression.text}.${node.name.text}`);
      if (method) found.push({ target: `rpc:${method}`, node });
      return;
    }
    const text = stringLiteralText(node);
    if (text === null) return;
    if (methodSet.has(text)) found.push({ target: `rpc:${text}`, node });
    if (orchestrationCommandSet.has(text) && writesCommandType(node)) found.push({ target: `cmd:${text}`, node });
  });
  return found;
}

/** A command type literal written as a `type:` value or passed to a call, through `as const` and conditionals. */
function writesCommandType(literal: import("typescript").Node): boolean {
  let node = literal;
  while (
    node.parent &&
    (ts.isAsExpression(node.parent) || ts.isSatisfiesExpression(node.parent) || ts.isParenthesizedExpression(node.parent) ||
      (ts.isConditionalExpression(node.parent) && node.parent.condition !== node))
  ) {
    node = node.parent;
  }
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node && propertyNameText(parent.name) === "type";
  return ts.isCallExpression(parent) && parent.arguments.some((argument) => argument === node);
}

// --- References between bindings, resolved by the TypeScript checker ---
//
// A binding is a declaration that can own code: a variable, function, class, binding element, or
// an object/class member. A binding reaches the targets written inside it and the targets of every
// binding it references. Objects of property accesses are not references (the member is), and JSX
// tags are not references (rendering a component does not call its RPCs).

type TsNode = import("typescript").Node;

function bindingName(node: TsNode): string | null {
  if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isBindingElement(node)) {
    return node.name !== undefined && ts.isIdentifier(node.name) ? node.name.text : null;
  }
  if (
    ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node) || ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) || ts.isGetAccessorDeclaration(node)
  ) {
    return propertyNameText(node.name);
  }
  return null;
}

const bindingKey = (node: TsNode, name: string) => `${rel(node.getSourceFile().fileName)}#${name}@${node.getStart()}`;

function symbolKeys(symbol: import("typescript").Symbol | undefined): string[] {
  if (!symbol) return [];
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const keys: string[] = [];
  for (const declaration of target.declarations ?? []) {
    if (!universe.has(declaration.getSourceFile().fileName)) continue;
    const name = bindingName(declaration);
    if (name !== null) keys.push(bindingKey(declaration, name));
  }
  return keys;
}

/** The declarations an object binding element reads, from the type of its pattern. */
function bindingElementSources(element: import("typescript").BindingElement): string[] {
  if (!ts.isObjectBindingPattern(element.parent)) return [];
  const name = element.propertyName ? propertyNameText(element.propertyName) : ts.isIdentifier(element.name) ? element.name.text : null;
  return name === null ? [] : symbolKeys(checker.getTypeAtLocation(element.parent).getProperty(name));
}

/** Identifier elements of a destructuring declaration whose source property does not resolve. */
function unresolvedElementKeys(pattern: import("typescript").BindingPattern, into: string[] = []): string[] {
  for (const element of pattern.elements) {
    if (!ts.isBindingElement(element)) continue;
    if (ts.isIdentifier(element.name)) {
      if (bindingElementSources(element).length === 0) into.push(bindingKey(element, element.name.text));
    } else {
      unresolvedElementKeys(element.name, into);
    }
  }
  return into;
}

const ownerCache = new Map<TsNode, string[]>();
/** Every binding containing a node. Unresolved destructuring elements own their initializer. */
function ownersOf(node: TsNode): string[] {
  const parent = node.parent;
  if (!parent || ts.isSourceFile(parent)) return [];
  const cached = ownerCache.get(parent);
  if (cached) return cached;
  const owners = [...ownersOf(parent)];
  const name = bindingName(parent);
  if (name !== null) owners.push(bindingKey(parent, name));
  else if (ts.isVariableDeclaration(parent) && !ts.isIdentifier(parent.name)) owners.push(...unresolvedElementKeys(parent.name));
  ownerCache.set(parent, owners);
  return owners;
}

function referencedIdentifiers(node: TsNode, found: import("typescript").Identifier[] = []): import("typescript").Identifier[] {
  if (
    ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ||
    ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isJsxClosingElement(node)
  ) {
    return found;
  }
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) return referencedIdentifiers(node.attributes, found);
  if (ts.isIdentifier(node)) {
    const parent = node.parent;
    if (!(parent && ts.isPropertyAccessExpression(parent) && parent.expression === node)) found.push(node);
    return found;
  }
  ts.forEachChild(node, (child) => {
    referencedIdentifiers(child, found);
  });
  return found;
}

type Reference = { site: Site; via: string; keys: string[] };
const directTargetsByKey = new Map<string, Set<Target>>();
const edges = new Map<string, Set<string>>();
const referencesByFile = new Map<string, Reference[]>();
const directSitesByFile = new Map<string, Array<{ target: Target; site: Site }>>();
const addEdges = (owners: string[], keys: string[]) => {
  for (const owner of owners) {
    const set = edges.get(owner) ?? new Set<string>();
    for (const key of keys) if (key !== owner) set.add(key);
    edges.set(owner, set);
  }
};

for (const absolute of universe) {
  const file = parse(absolute);
  const direct = directTargets(file);
  directSitesByFile.set(absolute, direct.map(({ target, node }) => ({ target, site: site(file, node) })));
  for (const { target, node } of direct) {
    for (const owner of ownersOf(node)) {
      const set = directTargetsByKey.get(owner) ?? new Set<Target>();
      set.add(target);
      directTargetsByKey.set(owner, set);
    }
  }
  visit(file, (node) => {
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) addEdges([bindingKey(node, node.name.text)], bindingElementSources(node));
  });
  const references: Reference[] = [];
  for (const identifier of referencedIdentifiers(file)) {
    const parent = identifier.parent;
    const symbol =
      parent && ts.isShorthandPropertyAssignment(parent) && parent.name === identifier
        ? checker.getShorthandAssignmentValueSymbol(parent)
        : checker.getSymbolAtLocation(identifier);
    const owners = ownersOf(identifier);
    const keys = symbolKeys(symbol).filter((key) => !owners.includes(key));
    if (keys.length === 0) continue;
    addEdges(owners, keys);
    references.push({ site: site(file, identifier), via: identifier.text, keys });
  }
  referencesByFile.set(absolute, references);
}

// A binding reaching many targets is infrastructure (a client, a page, a router), not a call site for each.
const MAX_RPC_TARGETS = 3;
const MAX_COMMAND_TARGETS = 6;
const isSpecific = (targets: Set<Target>) => {
  let rpc = 0;
  let commands = 0;
  for (const target of targets) {
    if (target.startsWith("rpc:")) rpc += 1;
    else commands += 1;
  }
  return rpc <= MAX_RPC_TARGETS && commands <= MAX_COMMAND_TARGETS;
};

// A binding that names targets itself (a command declaring its `tag`, a dispatch writing its `type`)
// reaches exactly those: what it references is implementation, such as request helpers. Any other
// binding reaches the targets of the bindings it references, except through infrastructure (shared
// helpers such as command factories and clients reach everything; following them would make every
// caller infrastructure). Bindings are settled successors-first over strongly connected components,
// so a binding's status never depends on visiting order.

/** Tarjan's algorithm, iterative. Components come out successors-first. */
function stronglyConnectedComponents(nodes: string[], successors: (node: string) => string[]): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  for (const root of nodes) {
    if (index.has(root)) continue;
    const frames: Array<{ node: string; next: string[]; at: number }> = [];
    const enter = (node: string) => {
      index.set(node, counter);
      low.set(node, counter);
      counter += 1;
      stack.push(node);
      onStack.add(node);
      frames.push({ node, next: successors(node), at: 0 });
    };
    enter(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      if (frame.at < frame.next.length) {
        const successor = frame.next[frame.at++]!;
        if (!index.has(successor)) enter(successor);
        else if (onStack.has(successor)) low.set(frame.node, Math.min(low.get(frame.node)!, index.get(successor)!));
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.node);
        components.push(component.sort(byString));
      }
    }
  }
  return components;
}

const reachable = new Map<string, Set<Target>>();
const infrastructure = new Set<string>();
/** Direct targets plus the settled sets of successors outside `members`. */
function contribution(member: string, members: Set<string>): Set<Target> {
  const set = new Set<Target>(directTargetsByKey.get(member) ?? []);
  if (set.size > 0) return set;
  for (const successor of edges.get(member) ?? []) {
    if (members.has(successor) || infrastructure.has(successor)) continue;
    for (const target of reachable.get(successor) ?? []) set.add(target);
  }
  return set;
}
function componentsOf(nodes: string[]): string[][] {
  const inside = new Set(nodes);
  const successors = (node: string) =>
    directTargetsByKey.has(node) ? [] : [...(edges.get(node) ?? [])].filter((successor) => inside.has(successor));
  return stronglyConnectedComponents(nodes, successors);
}
const graphNodes = [...new Set([...directTargetsByKey.keys(), ...edges.keys(), ...[...edges.values()].flatMap((set) => [...set])])].sort(byString);
// Pending components, the next one to settle last; every successor of a component settles before it.
const pending = componentsOf(graphNodes).reverse();
while (pending.length > 0) {
  const component = pending.pop()!;
  const members = new Set(component);
  const locals = component.map((member) => ({ member, set: contribution(member, members) }));
  const union = new Set<Target>(locals.flatMap((entry) => [...entry.set]));
  if (isSpecific(union)) {
    if (union.size > 0) for (const member of component) reachable.set(member, union);
    continue;
  }
  if (component.length === 1) {
    infrastructure.add(component[0]!);
    continue;
  }
  // A cycle over the cap: members over it on their own are infrastructure, else the largest
  // contributor is; the rest of the cycle is settled again without them.
  const over = locals.filter((entry) => !isSpecific(entry.set));
  const largest = locals.reduce((best, entry) => (entry.set.size > best.set.size ? entry : best));
  for (const entry of over.length > 0 ? over : [largest]) infrastructure.add(entry.member);
  for (const rest of componentsOf(component.filter((member) => !infrastructure.has(member))).reverse()) pending.push(rest);
}

function callSites(files: string[]): Map<Target, { sites: Set<Site>; via: Set<string> }> {
  const output = new Map<Target, { sites: Set<Site>; via: Set<string> }>();
  const add = (target: Target, at: Site, via: string) => {
    const entry = output.get(target) ?? { sites: new Set<Site>(), via: new Set<string>() };
    entry.sites.add(at);
    entry.via.add(via);
    output.set(target, entry);
  };
  for (const absolute of files) {
    for (const { target, site: at } of directSitesByFile.get(absolute) ?? []) add(target, at, "direct");
    for (const reference of referencesByFile.get(absolute) ?? []) {
      if (reference.keys.some((key) => infrastructure.has(key))) continue;
      const targets = new Set<Target>();
      for (const key of reference.keys) for (const target of reachable.get(key) ?? []) targets.add(target);
      if (targets.size === 0 || !isSpecific(targets)) continue;
      for (const target of targets) add(target, reference.site, reference.via);
    }
  }
  return output;
}

const webCallSites = callSites(webFiles);
const tuiCallSites = callSites(tuiFiles);
const clientGuardScopes = contracts.CLIENT_GUARDED_RPC_SCOPES as Record<string, unknown>;

function scopeList(value: unknown): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value.map(String).sort(byString);
  if (typeof value === "function") return ["(payload-dependent)"];
  return [String(value)];
}

const rpcMethods = allMethods.map((method) => {
  const rpc = groupRequests.get(method);
  const web = webCallSites.get(`rpc:${method}`);
  const tui = tuiCallSites.get(`rpc:${method}`);
  return {
    method,
    constant: methodConstants.get(method) ?? null,
    inWsRpcGroup: rpc !== undefined,
    kind: rpc === undefined ? null : RpcSchema.isStreamSchema(rpc.successSchema) ? "stream" : "unary",
    payload: rpc === undefined ? null : describeAst(rpc.payloadSchema.ast),
    clientGuardScopes: scopeList(clientGuardScopes[method]),
    webCallSites: uniqueSorted(web?.sites ?? []),
    webVia: [...(web?.via ?? [])].sort(byString),
    tuiCallSites: uniqueSorted(tui?.sites ?? []),
    tuiVia: [...(tui?.via ?? [])].sort(byString),
  };
});

const orchestrationCommands = orchestrationCommandTypes.map((type) => {
  const web = webCallSites.get(`cmd:${type}`);
  const tui = tuiCallSites.get(`cmd:${type}`);
  return {
    type,
    rpc: contracts.ORCHESTRATION_V2_WS_METHODS.dispatchCommand as string,
    webCallSites: uniqueSorted(web?.sites ?? []),
    webVia: [...(web?.via ?? [])].sort(byString),
    tuiCallSites: uniqueSorted(tui?.sites ?? []),
    tuiVia: [...(tui?.via ?? [])].sort(byString),
  };
});

const updateSettingsRpc = groupRequests.get(contracts.WS_METHODS.serverUpdateSettings);
const settingsWritePaths = {
  server: {
    rpc: contracts.WS_METHODS.serverUpdateSettings as string,
    payload: updateSettingsRpc ? describeAst(updateSettingsRpc.payloadSchema.ast) : null,
    patchKeysRejectedForClients: Object.keys(serverPatchFields)
      .filter((key) => !Object.hasOwn(clientServerPatchFields, key))
      .sort(byString),
    providerInstanceMutationOperations: (contracts.ProviderInstanceMutation.members as any[])
      .map((member) => String(resolveAst(member.fields.operation.ast).literal))
      .sort(byString),
    applyPatch: functionSite(path.join(t3Root, "packages/shared/src/serverSettings.ts"), "applyServerSettingsPatch"),
    applyProviderInstanceMutation: functionSite(path.join(t3Root, "apps/server/src/serverSettings.ts"), "applyProviderInstanceMutation"),
  },
  client: {
    persistPatch: webClientPersistSite,
    splitServerKeys: webSplitPatchSite,
  },
};

// ---------------------------------------------------------------------------------------------
// 5. Web test files
// ---------------------------------------------------------------------------------------------

const webTests = walk(webRoot, (absolute) => TEST_FILE.test(path.basename(absolute))).map((absolute) => {
  const content = readFileSync(absolute);
  const name = path.basename(absolute);
  return {
    path: rel(absolute),
    sha256: createHash("sha256").update(content).digest("hex"),
    kind: /\.browser\.test\./.test(name)
      ? "browser"
      : /\.spec\./.test(name)
        ? "spec"
        : /\.integration\.test\./.test(name)
          ? "integration"
          : "unit",
    lines: content.toString("utf8").split("\n").length,
  };
});

// ---------------------------------------------------------------------------------------------
// 6. Event handlers per web file
// ---------------------------------------------------------------------------------------------

const ACTION_HANDLERS = [
  "onClick", "onDoubleClick", "onContextMenu", "onSelect", "onSubmit", "onKeyDown", "onValueChange",
  "onCheckedChange", "onPressedChange", "onChange", "onDrop", "onDragStart",
] as const;
const AUXILIARY_HANDLERS = [
  "onAuxClick", "onMouseDown", "onPointerDown", "onKeyUp", "onInput", "onPaste", "onOpenChange",
] as const;
const HOTKEY_HOOK = /^use[A-Z]\w*(Shortcut|Shortcuts|Hotkey|Hotkeys|Keybinding|Keybindings)$/;

const handlerCounts = webFiles
  .map((absolute) => {
    const file = parse(absolute);
    const counts: Record<string, number> = {};
    let hotkeyHooks = 0;
    let keyListeners = 0;
    let atomCommands = 0;
    visit(file, (node) => {
      let handlerName: string | null = null;
      if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) handlerName = node.name.text;
      else if (
        (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node) || ts.isShorthandPropertyAssignment(node)) &&
        ts.isObjectLiteralExpression(node.parent)
      ) {
        handlerName = propertyNameText(node.name);
      }
      if (handlerName && ((ACTION_HANDLERS as readonly string[]).includes(handlerName) || (AUXILIARY_HANDLERS as readonly string[]).includes(handlerName))) {
        counts[handlerName] = (counts[handlerName] ?? 0) + 1;
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee) && HOTKEY_HOOK.test(callee.text)) hotkeyHooks += 1;
        if (ts.isIdentifier(callee) && (callee.text === "useAtomCommand" || callee.text === "useOrchestrationCommand")) atomCommands += 1;
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === "addEventListener" &&
          node.arguments[0] &&
          ["keydown", "keyup"].includes(stringLiteralText(node.arguments[0]) ?? "")
        ) {
          keyListeners += 1;
        }
      }
    });
    const actions = ACTION_HANDLERS.reduce((sum, name) => sum + (counts[name] ?? 0), 0);
    const sortedCounts = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => byString(a, b)));
    return {
      file: rel(absolute),
      total: actions + hotkeyHooks + keyListeners,
      actionHandlers: actions,
      hotkeyHooks,
      keyListeners,
      atomCommands,
      handlers: sortedCounts,
    };
  })
  .filter((entry) => entry.total > 0 || entry.atomCommands > 0);

// ---------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------

const git = (...args: string[]) => execFileSync("git", ["-C", t3Root, ...args], { encoding: "utf8" }).trim();

const inventory = {
  schemaVersion: 1,
  generator: "scripts/parity-inventory.ts",
  upstream: {
    repository: "pingdotgg/t3code",
    commit: git("rev-parse", "HEAD"),
    commitDate: git("show", "-s", "--format=%cI", "HEAD"),
  },
  summary: {
    staticCommands: commands.length,
    defaultKeybindings: defaultKeybindings.length,
    whenContextKeys: whenContextKeys.length,
    staticCommandsWithoutTuiReference: commands.filter((command) => command.tuiReferences.length === 0).length,
    serverSettingsKeys: serverSettingsInventory.filter((entry) => entry.stored).length,
    serverPatchKeys: serverSettingsInventory.filter((entry) => entry.patchable).length,
    clientSettingsKeys: clientSettingsInventory.filter((entry) => entry.stored).length,
    routes: routes.length,
    settingsRoutes: routes.filter((route) => route.kind === "settings").length,
    rpcMethods: rpcMethods.length,
    rpcMethodsCalledByWeb: rpcMethods.filter((entry) => entry.webCallSites.length > 0).length,
    rpcMethodsCalledByTui: rpcMethods.filter((entry) => entry.tuiCallSites.length > 0).length,
    orchestrationCommands: orchestrationCommands.length,
    webTests: webTests.length,
    webTestsByKind: Object.fromEntries(
      [...new Set(webTests.map((test) => test.kind))].sort(byString).map((kind) => [kind, webTests.filter((test) => test.kind === kind).length]),
    ),
    filesWithHandlers: handlerCounts.length,
    actionHandlers: handlerCounts.reduce((sum, entry) => sum + entry.actionHandlers, 0),
  },
  commands: {
    static: commands,
    patterns: [
      {
        id: "script.<id>.run",
        pattern: "^script\\.[a-z0-9][a-z0-9-]*\\.run$",
        maxIdLength: contracts.MAX_SCRIPT_ID_LENGTH as number,
        webReferences: scriptCommandSites(webFiles),
        tuiReferences: scriptCommandSites(tuiFiles),
      },
    ],
    unknownDefaultCommands,
    paletteItems: paletteItems(),
    whenContextKeys,
  },
  settings: {
    writePaths: settingsWritePaths,
    server: serverSettingsInventory,
    client: clientSettingsInventory,
  },
  routes,
  rpc: {
    methods: rpcMethods,
    orchestrationCommands,
  },
  webTests,
  handlers: handlerCounts,
};

const serialized = `${JSON.stringify(inventory, null, 2)}\n`;

const outFlag = process.argv.indexOf("--out");
const outFile = outFlag === -1 ? undefined : process.argv[outFlag + 1];
if (outFile === undefined) {
  console.error("usage: bun scripts/parity-inventory.ts --out <file>");
  process.exit(2);
}
writeFileSync(outFile, serialized);

// Imported upstream runtimes can leave timers alive; the inventory is complete at this point.
process.exit(0);
