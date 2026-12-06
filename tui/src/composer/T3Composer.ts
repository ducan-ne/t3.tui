import {
  T3Composer as BaseT3Composer,
  type T3ComposerAutocompleteInput,
  type T3ComposerAutocompleteSuggestion,
} from "./widget.ts";
import type { ComposerTrigger } from "./logic.ts";
import {
  filterProviderSlashCommands,
  searchProviderSkills,
  type TuiProviderSkill,
  type TuiProviderSlashCommand,
} from "../state/providerSkills.ts";

export type {
  T3ComposerAutocompleteInput,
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
  readonly showSkillsInSlashMenu?: boolean;
  readonly limit?: number;
}

function skillSuggestion(skill: TuiProviderSkill): T3ComposerAutocompleteSuggestion {
  return {
    value: skill.name,
    label: `$${skill.displayName?.trim() || skill.name}`,
    replacement: `$${skill.name} `,
    description: skill.shortDescription ?? skill.description ?? skill.provider,
    iconProvider: { provider: skill.provider },
  };
}

function slashCommandSuggestion(command: TuiProviderSlashCommand): T3ComposerAutocompleteSuggestion {
  return {
    value: command.name,
    label: `/${command.name}`,
    replacement: `/${command.name} `,
    description: command.description ?? command.inputHint ?? command.provider,
    iconProvider: { provider: command.provider },
  };
}

function textOfSuggestion(input: T3ComposerAutocompleteInput): string {
  const suggestion = normalizeSuggestion(input);
  return `${suggestion.value} ${labelOf(suggestion)} ${suggestion.description ?? ""}`.toLowerCase();
}

/** Ranks `$` and `/` completions from the live provider projection while leaving `@`/`#` to their callers. */
export function buildProviderAutocompleteSuggestions(
  input: ProviderAutocompleteInput,
): T3ComposerAutocompleteSuggestion[] {
  const trigger = input.trigger;
  if (!trigger) return [];
  const limit = input.limit ?? 20;
  if (trigger.kind === "skill") {
    return searchProviderSkills(input.skills, trigger.query, limit).map(skillSuggestion);
  }
  if (trigger.kind !== "slash-command") return [];
  const query = trigger.query.trim().toLowerCase();
  const providerCommands = filterProviderSlashCommands(input.providerSlashCommands, trigger.query).map(slashCommandSuggestion);
  const skills = input.showSkillsInSlashMenu === false
    ? []
    : searchProviderSkills(input.skills, trigger.query, Math.max(0, limit - providerCommands.length)).map(skillSuggestion);
  const builtins = (input.localSlashCommands ?? [])
    .map(normalizeSuggestion)
    .filter((item) => query.length === 0 || textOfSuggestion(item).includes(query));
  return [...builtins, ...providerCommands, ...skills].slice(0, limit);
}
