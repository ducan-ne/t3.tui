import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Atom } from "effect/reactivity";
import {
  isProviderWorkspaceSnapshotPending,
  T3Features,
  T3Shared,
  type ServerConfig,
  type ServerProvider,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
  type ServerSettings,
} from "../t3-bridge/index.ts";
import { providerInstanceEnabledForPicker } from "./providerPickerVisibility.ts";

export interface TuiProviderSkill {
  readonly name: string;
  readonly description?: string;
  readonly provider: string;
  readonly scope?: string;
  readonly path: string;
  readonly displayName?: string;
  readonly shortDescription?: string;
  readonly source: "server" | "workspace" | "local";
  readonly raw?: ServerProviderSkill;
}

export interface TuiProviderSlashCommand {
  readonly name: string;
  readonly description?: string;
  readonly provider: string;
  readonly inputHint?: string;
  readonly raw?: ServerProviderSlashCommand;
}

export interface ProviderSkillsProjectionInput {
  readonly serverConfig?: ServerConfig | null;
  readonly workspaceCwd?: string | null;
  readonly selectedProvider?: string | null;
  readonly activeProjectId?: string | null;
  readonly activeProjectRoot?: string | null;
  readonly activeThreadWorktreePath?: string | null;
  readonly includeLocalFallback?: boolean;
  readonly localSkillDirectories?: readonly string[];
  /** Defaults to `true` when undefined, matching T3 Code web. */
  readonly showSkillsInSlashMenu?: boolean;
  /** Forces `scanning` while a workspace snapshot request is in flight (e.g. `state.providerSkillsScanning`). */
  readonly scanning?: boolean;
}

export interface ProviderSkillsProjection {
  readonly workspaceCwd: string | null;
  readonly skills: readonly TuiProviderSkill[];
  readonly providerSlashCommands: readonly TuiProviderSlashCommand[];
  readonly providers: readonly ServerProvider[];
  readonly scanning: boolean;
}

function displaySkillName(skill: Pick<ServerProviderSkill, "name"> & { readonly displayName?: string }): string {
  return skill.displayName?.trim() || skill.name;
}

function providerLabel(provider: ServerProvider): string {
  return provider.displayName ?? provider.instanceId;
}

function providerIsUsable(
  provider: ServerProvider,
  settings?: Partial<ServerSettings> | null,
  projectId?: string | null,
): boolean {
  return provider.installed === true && providerInstanceEnabledForPicker(provider, settings, projectId ?? null);
}

function nonEmpty(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export interface ActiveWorkspaceCwdInput {
  readonly activeDraft?: { readonly workspaceRoot?: string | null } | null;
  readonly activeThread?: { readonly worktreePath?: string | null } | null;
  readonly activeProject?: { readonly workspaceRoot?: string | null } | null;
  readonly serverConfig?: { readonly cwd?: string | null } | null;
}

/**
 * The single workspace-cwd key the composer, runtime snapshot refresh, and projection all share:
 * `activeDraft.workspaceRoot ?? activeThread.worktreePath ?? activeProject.workspaceRoot ?? serverConfig.cwd`.
 */
export function resolveActiveWorkspaceCwd(input: ActiveWorkspaceCwdInput): string | null {
  return (
    nonEmpty(input.activeDraft?.workspaceRoot) ??
    nonEmpty(input.activeThread?.worktreePath) ??
    nonEmpty(input.activeProject?.workspaceRoot) ??
    nonEmpty(input.serverConfig?.cwd) ??
    null
  );
}

export interface EffectiveSkillProviderInput {
  readonly composerControls?: { readonly provider?: string | null } | null;
  readonly activeThread?: { readonly provider?: string | null } | null;
  readonly activeDraft?: { readonly provider?: string | null } | null;
  readonly settings?: { readonly defaultProvider?: string | null } | null;
  readonly serverConfig?: { readonly providers?: readonly ServerProvider[]; readonly settings?: Partial<ServerSettings> | null } | null;
  readonly activeProjectId?: string | null;
}

/**
 * Same fallback chain as the controls bar: composer controls -> thread provider -> draft provider ->
 * `settings.defaultProvider` -> first usable provider. Draft threads with no explicit provider still resolve one.
 */
export function resolveEffectiveSkillProvider(input: EffectiveSkillProviderInput): string | null {
  return (
    nonEmpty(input.composerControls?.provider) ??
    nonEmpty(input.activeThread?.provider) ??
    nonEmpty(input.activeDraft?.provider) ??
    nonEmpty(input.settings?.defaultProvider) ??
    (input.serverConfig?.providers ?? []).find((provider) => providerIsUsable(provider, input.serverConfig?.settings, input.activeProjectId))?.instanceId ??
    null
  );
}

function workspaceCwd(input: ProviderSkillsProjectionInput): string | null {
  return (
    nonEmpty(input.workspaceCwd) ??
    nonEmpty(input.activeThreadWorktreePath) ??
    nonEmpty(input.activeProjectRoot) ??
    nonEmpty(input.serverConfig?.cwd) ??
    null
  );
}

/** True while any provider still has a pending workspace snapshot for `cwd`. */
export function isProviderSkillsScanning(
  providers: readonly ServerProvider[],
  cwd: string | null,
  forced = false,
): boolean {
  return (
    forced ||
    (cwd !== null &&
      providers.some(
        (provider) =>
          provider.workspaceSnapshots?.some(
            (snapshot) => snapshot.cwd === cwd && isProviderWorkspaceSnapshotPending(snapshot),
          ) === true,
      ))
  );
}

/**
 * True when no usable provider has a workspace snapshot (pending or complete) for `cwd`: before snapshot
 * hydration, or offline, local skill folders may supplement the (then empty) server catalog.
 */
export function shouldIncludeLocalSkillFallback(
  serverConfig: { readonly providers?: readonly ServerProvider[]; readonly settings?: Partial<ServerSettings> | null } | null | undefined,
  cwd: string | null,
  projectId?: string | null,
): boolean {
  if (cwd === null) return true;
  return !(serverConfig?.providers ?? []).some(
    (provider) =>
      providerIsUsable(provider, serverConfig?.settings, projectId) && provider.workspaceSnapshots?.some((snapshot) => snapshot.cwd === cwd) === true,
  );
}

function matchesProviderSelector(provider: ServerProvider, selector: string): boolean {
  const loose = provider as ServerProvider & { readonly provider?: string; readonly id?: string };
  return (
    provider.instanceId === selector ||
    provider.driver === selector ||
    loose.provider === selector ||
    loose.id === selector
  );
}

function serverSkills(provider: ServerProvider, cwd: string | null): readonly ServerProviderSkill[] {
  return T3Features.ProviderSkills.resolveProviderSkillsForCwd(provider, cwd) ?? [];
}

function serverSlashCommands(
  provider: ServerProvider,
  cwd: string | null,
): readonly ServerProviderSlashCommand[] {
  return T3Features.ProviderSkills.resolveProviderSlashCommandsForCwd(provider, cwd) ?? [];
}

function skillFromServer(
  skill: ServerProviderSkill,
  provider: ServerProvider,
  source: TuiProviderSkill["source"],
): TuiProviderSkill {
  return {
    name: skill.name,
    ...(skill.description === undefined ? {} : { description: skill.description }),
    provider: provider.instanceId,
    ...(skill.scope === undefined ? {} : { scope: skill.scope }),
    path: skill.path,
    ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
    ...(skill.shortDescription === undefined ? {} : { shortDescription: skill.shortDescription }),
    source,
    raw: skill,
  };
}

function commandFromServer(
  command: ServerProviderSlashCommand,
  provider: ServerProvider,
): TuiProviderSlashCommand {
  return {
    name: command.name,
    ...(command.description === undefined ? {} : { description: command.description }),
    provider: provider.instanceId,
    ...(command.input?.hint === undefined ? {} : { inputHint: command.input.hint }),
    raw: command,
  };
}

function parseSkillMarkdown(markdown: string, fallbackName: string): {
  readonly name: string;
  readonly description?: string;
  readonly displayName?: string;
} {
  const frontmatter = /^---\s*\r?\n([\s\S]*?)\r?\n---/u.exec(markdown)?.[1];
  let name = fallbackName;
  let description: string | undefined;
  let displayName: string | undefined;
  if (frontmatter) {
    for (const line of frontmatter.split(/\r?\n/u)) {
      const match = /^([A-Za-z0-9_-]+):\s*(.*)$/u.exec(line.trim());
      if (!match) continue;
      const key = match[1]?.toLowerCase();
      const value = (match[2] ?? "").trim().replace(/^['"]|['"]$/gu, "");
      if (!value) continue;
      if (key === "name") name = value;
      else if (key === "description") description = value;
      else if (key === "displayname" || key === "display-name" || key === "title") displayName = value;
    }
  }
  if (!description) {
    description = markdown
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0 && !line.startsWith("---") && !line.startsWith("#"));
  }
  return {
    name,
    ...(description === undefined ? {} : { description }),
    ...(displayName === undefined ? {} : { displayName }),
  };
}

function scanSkillDirectory(directory: string, provider: string, scope: string): TuiProviderSkill[] {
  if (!existsSync(directory)) return [];
  let entries: readonly import("node:fs").Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true, encoding: "utf8" });
  } catch {
    return [];
  }
  const skills: TuiProviderSkill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const path = join(directory, entry.name, "SKILL.md");
    if (!existsSync(path)) continue;
    try {
      const parsed = parseSkillMarkdown(readFileSync(path, "utf8"), entry.name);
      skills.push({
        name: parsed.name,
        ...(parsed.description === undefined ? {} : { description: parsed.description }),
        provider,
        scope,
        path,
        ...(parsed.displayName === undefined ? {} : { displayName: parsed.displayName }),
        source: "local",
      });
    } catch {}
  }
  return skills;
}

const localProviderSkillsCache = new Map<string, TuiProviderSkill[]>();

export function clearLocalProviderSkillsCache(): void {
  localProviderSkillsCache.clear();
}

export function discoverLocalProviderSkills(
  cwd: string | null,
  options: {
    readonly provider?: string;
    readonly directories?: readonly string[];
    readonly includeHome?: boolean;
  } = {},
): TuiProviderSkill[] {
  const provider = options.provider ?? "local";
  const directories = [...(options.directories ?? [])];
  if (cwd) {
    directories.push(join(cwd, ".agents", "skills"), join(cwd, ".claude", "skills"));
  }
  if (options.includeHome !== false) {
    const home = homedir();
    directories.push(join(home, ".agents", "skills"), join(home, ".claude", "skills"));
  }
  const cacheKey = JSON.stringify([cwd, provider, directories, options.includeHome !== false]);
  const cached = localProviderSkillsCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const seen = new Set<string>();
  const discovered = directories.flatMap((directory) => scanSkillDirectory(directory, provider, "project")).filter((skill) => {
    const key = skill.name.trim().toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  localProviderSkillsCache.set(cacheKey, discovered);
  return discovered;
}

export function collectProviderSkillsAndCommands(
  input: ProviderSkillsProjectionInput,
): ProviderSkillsProjection {
  const cwd = workspaceCwd(input);
  const usableProviders = (input.serverConfig?.providers ?? []).filter((provider) =>
    providerIsUsable(provider, input.serverConfig?.settings, input.activeProjectId),
  );
  const selector = nonEmpty(input.selectedProvider);
  const selectedProvider = selector === null
    ? undefined
    : usableProviders.find((provider) => provider.instanceId === selector) ??
      usableProviders.find((provider) => matchesProviderSelector(provider, selector));
  // An empty or unmatched selection never hides every provider: fall back to all usable ones.
  const providers = (selectedProvider === undefined ? usableProviders : [selectedProvider])
    .slice()
    .sort((left, right) => Number(right === selectedProvider) - Number(left === selectedProvider));
  const rawSkills = providers.flatMap((provider) =>
    serverSkills(provider, cwd).map((skill) => ({ provider, skill })),
  );
  const invocable = rawSkills.filter(({ skill }) => T3Features.ProviderSkills.isProviderSkillUserInvocable(skill));
  const seen = new Set<string>();
  const skills = invocable.flatMap(({ provider, skill }) => {
    const key = skill.name.trim().toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    const workspace = provider.workspaceSnapshots?.some(
      (snapshot) =>
        snapshot.cwd === cwd && snapshot.skills.some((candidate) => candidate.name === skill.name),
    ) === true;
    return [skillFromServer(skill, provider, workspace ? "workspace" : "server")];
  });
  const slashMenuSkillNames = new Set(
    (input.showSkillsInSlashMenu === false ? [] : skills).map((skill) => skill.name.trim().toLowerCase()),
  );
  const seenCommands = new Set<string>();
  const providerSlashCommands = providers.flatMap((provider) =>
    serverSlashCommands(provider, cwd).flatMap((command) => {
      const key = command.name.trim().toLowerCase();
      if (slashMenuSkillNames.has(key) || seenCommands.has(key)) return [];
      seenCommands.add(key);
      return [commandFromServer(command, provider)];
    }),
  );
  // Server snapshots stay authoritative; local skill folders only add names the server did not report.
  const wantsLocal = input.includeLocalFallback !== false &&
    (input.serverConfig == null || input.includeLocalFallback === true);
  const localSkills = wantsLocal
    ? discoverLocalProviderSkills(cwd, { directories: input.localSkillDirectories ?? [] })
    : [];
  const mergedSkills = [...skills];
  const mergedNames = new Set(skills.map((skill) => skill.name.trim().toLowerCase()));
  for (const skill of localSkills) {
    const key = skill.name.trim().toLowerCase();
    if (mergedNames.has(key)) continue;
    mergedNames.add(key);
    mergedSkills.push(skill);
  }
  return {
    workspaceCwd: cwd,
    skills: mergedSkills,
    providerSlashCommands,
    providers,
    scanning: isProviderSkillsScanning(providers, cwd, input.scanning === true),
  };
}

function toServerSkill(skill: TuiProviderSkill): ServerProviderSkill {
  return skill.raw ?? {
    name: skill.name,
    ...(skill.description === undefined ? {} : { description: skill.description }),
    path: skill.path,
    ...(skill.scope === undefined ? {} : { scope: skill.scope }),
    enabled: true,
    ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
    ...(skill.shortDescription === undefined ? {} : { shortDescription: skill.shortDescription }),
  } as ServerProviderSkill;
}

export function scoreProviderSkill(skill: TuiProviderSkill, query: string): number | null {
  const asServer = toServerSkill(skill);
  const normalizedName = asServer.name.toLowerCase();
  const normalizedLabel = displaySkillName(asServer).toLowerCase();
  const normalizedShortDescription = asServer.shortDescription?.toLowerCase() ?? "";
  const normalizedDescription = asServer.description?.toLowerCase() ?? "";
  const normalizedScope = asServer.scope?.toLowerCase() ?? "";
  const score = (input: Parameters<typeof T3Shared.SearchRanking.scoreQueryMatch>[0]) =>
    T3Shared.SearchRanking.scoreQueryMatch(input);
  const scores = [
    score({ value: normalizedName, query, exactBase: 0, prefixBase: 2, boundaryBase: 4, includesBase: 6, fuzzyBase: 100, boundaryMarkers: ["-", "_", "/"] }),
    score({ value: normalizedLabel, query, exactBase: 1, prefixBase: 3, boundaryBase: 5, includesBase: 7, fuzzyBase: 110 }),
    score({ value: normalizedShortDescription, query, exactBase: 20, prefixBase: 22, boundaryBase: 24, includesBase: 26 }),
    score({ value: normalizedDescription, query, exactBase: 30, prefixBase: 32, boundaryBase: 34, includesBase: 36 }),
    score({ value: normalizedScope, query, exactBase: 40, prefixBase: 42, includesBase: 44 }),
  ].filter((value): value is number => value !== null);
  return scores.length === 0 ? null : Math.min(...scores);
}

export function searchProviderSkills(
  skills: readonly TuiProviderSkill[],
  queryInput: string,
  limit = Number.POSITIVE_INFINITY,
): TuiProviderSkill[] {
  const query = T3Shared.SearchRanking.normalizeSearchQuery(queryInput, { trimLeadingPattern: /^\p{Sc}+/u });
  if (!query) return [...skills];
  const ranked: { item: TuiProviderSkill; score: number; tieBreaker: string }[] = [];
  for (const skill of skills) {
    const score = scoreProviderSkill(skill, query);
    if (score === null) continue;
    T3Shared.SearchRanking.insertRankedSearchResult(
      ranked,
      {
        item: skill,
        score,
        tieBreaker: `${displaySkillName(toServerSkill(skill)).toLowerCase()}\u0000${skill.name}`,
      },
      limit,
    );
  }
  return ranked.map((entry) => entry.item);
}

export function filterProviderSlashCommands(
  commands: readonly TuiProviderSlashCommand[],
  queryInput: string,
): TuiProviderSlashCommand[] {
  const query = T3Shared.SearchRanking.normalizeSearchQuery(queryInput, { trimLeadingPattern: /^\/+/u });
  if (!query) return [...commands];
  return commands.filter((command) =>
    command.name.toLowerCase().includes(query) || (command.description ?? "").toLowerCase().includes(query),
  );
}

/** Derives one atom from an app-state atom and a small selector. */
export function createProviderSkillsProjection<State>(input: {
  readonly stateAtom: Atom.Atom<State>;
  readonly select: (state: State) => ProviderSkillsProjectionInput;
}): Atom.Atom<ProviderSkillsProjection> {
  return Atom.make((get) => collectProviderSkillsAndCommands(input.select(get(input.stateAtom))));
}

export function createProviderSkillsProjectionValue(
  input: ProviderSkillsProjectionInput,
): ProviderSkillsProjection {
  return collectProviderSkillsAndCommands(input);
}
