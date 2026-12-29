import {
  activeTriggerAtCursor,
  T3Composer as BaseT3Composer,
  type T3ComposerAutocompleteInput,
  type T3ComposerAutocompleteStatus,
  type T3ComposerAutocompleteSuggestion,
} from "./widget.ts";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
  type ComposerSlashCommand,
  type ComposerSlashSearchItem,
  type ComposerTrigger,
} from "./logic.ts";
import {
  searchProviderSkills,
  type TuiProviderSkill,
  type TuiProviderSlashCommand,
} from "../state/providerSkills.ts";
import { T3Features } from "../t3-bridge/index.ts";

export { activeTriggerAtCursor };
export type {
  T3ComposerAutocompleteInput,
  T3ComposerAutocompleteStatus,
  T3ComposerAutocompleteSuggestion,
  T3ComposerProps,
} from "./widget.ts";

function labelOf(suggestion: T3ComposerAutocompleteSuggestion): string {
  return suggestion.label ?? suggestion.value;
}

function normalizeSuggestion(input: T3ComposerAutocompleteInput): T3ComposerAutocompleteSuggestion {
  return typeof input === "string" ? { value: input, label: input } : input;
}

/**
 * The base primitive now owns the opaque, surface-painted autocomplete popover and its mouse
 * regions. Keeping this wrapper as a direct export avoids a second overlapping popup while
 * preserving the public composer component name.
 */
export const T3Composer = BaseT3Composer;

export interface ProviderAutocompleteInput {
  readonly trigger: ComposerTrigger | null;
  readonly skills: readonly TuiProviderSkill[];
  readonly providerSlashCommands: readonly TuiProviderSlashCommand[];
  readonly localSlashCommands?: readonly T3ComposerAutocompleteInput[];
  /** Offers `/fork` (web `forkAvailable`): the thread has a reply to branch from. */
  readonly forkAvailable?: boolean;
  /** Defaults to `true` when undefined, matching T3 Code web. */
  readonly showSkillsInSlashMenu?: boolean;
  /** Optional hard cap; the popup scrolls, so callers normally leave it unset. */
  readonly limit?: number;
}

export interface ProviderAutocompleteItem extends T3ComposerAutocompleteSuggestion {
  readonly id: string;
  readonly type: "slash-command" | "provider-slash-command" | "skill";
  readonly payload?: unknown;
}

function skillDescription(skill: TuiProviderSkill): string {
  return skill.shortDescription ?? skill.description ?? (skill.scope ? `${skill.scope} skill` : "skill");
}

const SKILL_SOURCE_BADGES = {
  app: "App",
  repo: "Repo",
  project: "Project",
  personal: "Personal",
  system: "System",
  other: "Provider",
} as const;

/** Web's right-aligned skill source badge: `Repo` in the `/` menu, `Repo Skill` in the `$` menu. */
export function skillSourceBadge(skill: TuiProviderSkill, showSkillSuffix: boolean): string {
  const label = SKILL_SOURCE_BADGES[T3Features.ProviderSkills.resolveProviderSkillSourceKind({ path: skill.path, scope: skill.scope })];
  return showSkillSuffix ? `${label} Skill` : label;
}

/**
 * Built-in slash commands, first in the `/` menu with web's copy. `/side`, `/btw`, and `/clear` are offered
 * only at the start of a prompt (see `slashCommandItemsForPromptPosition`).
 */
export const WEB_BUILTIN_SLASH_COMMANDS: readonly T3ComposerAutocompleteSuggestion[] = [
  { value: "model", label: "/model", replacement: "/model ", description: "Switch response model for this thread" },
  { value: "side", label: "/side", replacement: "/side ", description: "Ask a side question in a new side chat" },
  { value: "btw", label: "/btw", replacement: "/btw ", description: "Same as /side" },
  { value: "clear", label: "/clear", replacement: "/clear ", description: "Start a fresh session; earlier messages stay visible" },
];

const FORK_SLASH_COMMAND: T3ComposerAutocompleteSuggestion = {
  value: "fork",
  label: "/fork",
  replacement: "/fork ",
  description: "Branch off from the last response",
};

function skillItem(skill: TuiProviderSkill, trigger: "/" | "$"): ProviderAutocompleteItem {
  const bare = skill.displayName?.trim() || skill.name;
  return {
    id: `skill:${skill.provider}:${skill.name}`,
    type: "skill",
    value: skill.name,
    // `/` lists `/skill:name` with a muted prefix; `$` lists the bare name.
    label: trigger === "/" ? `/skill:${skill.name}` : bare,
    ...(trigger === "/" ? { labelPrefix: "/skill:" } : {}),
    replacement: `$${skill.name} `,
    description: skillDescription(skill),
    badge: skillSourceBadge(skill, trigger === "$"),
    iconProvider: { provider: skill.provider },
    payload: skill.raw ?? skill,
  };
}

/**
 * The single source of truth for `/` and `$` completions. `/` ranks local commands, provider slash commands, and
 * provider skills (shown as `/skill:<name>`, inserting `$<name> `) together like T3 Code web
 * (exact -> prefix -> word/substring -> fuzzy); `$` ranks skills only. Nothing is capped, so a long
 * built-in list can never push provider commands or skills out of the scrolling popup.
 */
export function buildProviderAutocompleteItems(input: ProviderAutocompleteInput): ProviderAutocompleteItem[] {
  const trigger = input.trigger;
  if (!trigger) return [];
  const cap = (items: ProviderAutocompleteItem[]): ProviderAutocompleteItem[] =>
    input.limit === undefined ? items : items.slice(0, input.limit);
  if (trigger.kind === "skill") {
    return cap(
      searchProviderSkills(input.skills, trigger.query).map((skill) => skillItem(skill, "$")),
    );
  }
  if (trigger.kind !== "slash-command") return [];

  const visibleSkills = input.showSkillsInSlashMenu === false ? [] : input.skills;
  const skillNames = new Set(visibleSkills.map((skill) => skill.name.trim().toLowerCase()));
  const byEntry = new Map<ComposerSlashSearchItem, ProviderAutocompleteItem>();
  const entries: ComposerSlashSearchItem[] = [];
  const add = (entry: ComposerSlashSearchItem, item: ProviderAutocompleteItem) => {
    byEntry.set(entry, item);
    entries.push(entry);
  };

  const seenLocal = new Set<string>();
  // Web's built-ins lead the menu; a host command with the same name never shadows them.
  const builtins = input.forkAvailable === true
    ? [...WEB_BUILTIN_SLASH_COMMANDS.slice(0, -1), FORK_SLASH_COMMAND, ...WEB_BUILTIN_SLASH_COMMANDS.slice(-1)]
    : WEB_BUILTIN_SLASH_COMMANDS;
  for (const local of [...builtins, ...(input.localSlashCommands ?? []).map(normalizeSuggestion)]) {
    if (seenLocal.has(local.value)) continue;
    seenLocal.add(local.value);
    const label = labelOf(local);
    add(
      {
        id: `slash:${local.value}`,
        type: "slash-command",
        command: local.value as ComposerSlashCommand,
        label,
        description: local.description ?? "",
      },
      { ...local, id: `slash:${local.value}`, type: "slash-command", label },
    );
  }
  for (const command of input.providerSlashCommands) {
    if (skillNames.has(command.name.trim().toLowerCase())) continue;
    const description = command.description ?? command.inputHint ?? "provider command";
    const id = `provider-slash:${command.provider}:${command.name}`;
    add(
      {
        id,
        type: "provider-slash-command",
        command: { name: command.name },
        provider: command.provider,
        label: `/${command.name}`,
        description,
      },
      {
        id,
        type: "provider-slash-command",
        value: command.name,
        label: `/${command.name}`,
        replacement: `/${command.name} `,
        description,
        iconProvider: { provider: command.provider },
        payload: command.raw ?? command,
      },
    );
  }
  for (const skill of visibleSkills) {
    const item = skillItem(skill, "/");
    add(
      {
        id: item.id,
        type: "skill",
        provider: skill.provider,
        skill: {
          name: skill.name,
          displayName: skill.displayName ?? null,
          shortDescription: skill.shortDescription ?? null,
          description: skill.description ?? null,
          scope: skill.scope ?? null,
          path: skill.path,
          enabled: true,
        },
        label: item.label ?? item.value,
        description: item.description ?? "",
      },
      item,
    );
  }
  const positioned = slashCommandItemsForPromptPosition(entries, trigger.rangeStart === 0);
  return cap(
    searchSlashCommandItems(positioned, trigger.query).flatMap((entry) => {
      const item = byEntry.get(entry);
      return item ? [item] : [];
    }),
  );
}

/** Plain-suggestion view of {@link buildProviderAutocompleteItems} for the composer popup. */
export function buildProviderAutocompleteSuggestions(
  input: ProviderAutocompleteInput,
): T3ComposerAutocompleteSuggestion[] {
  return buildProviderAutocompleteItems(input).map((item) => ({
    value: item.value,
    ...(item.label === undefined ? {} : { label: item.label }),
    ...(item.replacement === undefined ? {} : { replacement: item.replacement }),
    ...(item.description === undefined ? {} : { description: item.description }),
    ...(item.iconProvider === undefined ? {} : { iconProvider: item.iconProvider }),
    ...(item.badge === undefined ? {} : { badge: item.badge }),
    ...(item.labelPrefix === undefined ? {} : { labelPrefix: item.labelPrefix }),
    ...(item.icon === undefined ? {} : { icon: item.icon }),
    ...(item.iconTone === undefined ? {} : { iconTone: item.iconTone }),
  }));
}

/**
 * The status row for an active trigger with no suggestions. `scanning` is true while provider skills or
 * workspace paths are still loading. Returns null when no trigger is active.
 */
export function composerAutocompleteStatus(
  trigger: ComposerTrigger | null,
  options: {
    readonly scanning?: boolean;
    /** False when the project has no pull-request source (web: "Pull requests are not available for this project."). */
    readonly pullRequestsAvailable?: boolean;
    /** True when pull requests could not be read for this project. */
    readonly pullRequestsError?: boolean;
  } = {},
): T3ComposerAutocompleteStatus | null {
  if (!trigger) return null;
  const loading = options.scanning === true;
  switch (trigger.kind) {
    case "skill":
      return { trigger: "$", message: loading ? "Loading…" : "No skills found. Try / to browse provider commands." };
    case "slash-command":
      return { trigger: "/", message: loading ? "Loading…" : "No matching command." };
    case "path":
      return { trigger: "@", message: loading ? "Loading…" : "No matching files or folders." };
    case "pull-request": {
      if (options.pullRequestsAvailable === false) {
        return { trigger: "#", message: "Pull requests are not available for this project." };
      }
      if (loading) return { trigger: "#", message: "Loading…" };
      if (options.pullRequestsError === true) {
        return { trigger: "#", message: "Pull requests could not be read for this project." };
      }
      return {
        trigger: "#",
        message: trigger.query ? `No pull request matches ${trigger.query}.` : "No pull requests found in this repository.",
      };
    }
  }
}
