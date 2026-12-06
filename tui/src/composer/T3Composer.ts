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

function skillItem(skill: TuiProviderSkill, label: string): ProviderAutocompleteItem {
  return {
    id: `skill:${skill.provider}:${skill.name}`,
    type: "skill",
    value: skill.name,
    label,
    replacement: `$${skill.name} `,
    description: skillDescription(skill),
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
      searchProviderSkills(input.skills, trigger.query).map((skill) =>
        skillItem(skill, `$${skill.displayName?.trim() || skill.name}`),
      ),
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
  for (const local of (input.localSlashCommands ?? []).map(normalizeSuggestion)) {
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
    const item = skillItem(skill, `/skill:${skill.name}`);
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
  }));
}

/**
 * The status row for an active trigger with no suggestions. `scanning` is true while provider skills or
 * workspace paths are still loading. Returns null when no trigger is active.
 */
export function composerAutocompleteStatus(
  trigger: ComposerTrigger | null,
  options: { readonly scanning?: boolean } = {},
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
    case "pull-request":
      return { trigger: "#", message: loading ? "Loading…" : "No matching pull requests." };
  }
}
