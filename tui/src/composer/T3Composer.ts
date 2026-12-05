import {
  drawBox,
  paint,
  text,
  truncate,
  widthOf,
  type Rect,
  type StyleInput,
} from "tui";
import {
  T3Composer as BaseT3Composer,
  type T3ComposerAutocompleteInput,
  type T3ComposerAutocompleteSuggestion,
  type T3ComposerProps,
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

function autocompletePopoverRect(
  parent: Parameters<typeof BaseT3Composer.Field>[0],
  fieldRect: Rect,
): { rect: Rect; rowCount: number } | null {
  const autocomplete = parent.api.autocomplete();
  if (!autocomplete.open || autocomplete.items.length === 0) return null;
  const maxRows = Math.max(1, parent.props.maxAutocompleteRows ?? 5);
  const rowCount = Math.min(maxRows, autocomplete.items.length);
  if (rowCount <= 0 || fieldRect.y - rowCount - 2 < parent.frame.rect.y) return null;
  const widths = autocomplete.items.map((item) => widthOf(labelOf(item)) + widthOf(item.description ?? "") + 7);
  const columns = Math.max(
    22,
    Math.min(64, Math.max(...widths), Math.max(1, parent.frame.rect.columns - fieldRect.x - 1)),
  );
  const rect = {
    x: fieldRect.x,
    y: fieldRect.y - rowCount - 2,
    columns: Math.max(8, Math.min(columns, parent.frame.rect.columns - fieldRect.x)),
    rows: rowCount + 2,
  };
  return { rect, rowCount };
}

function drawOpaqueAutocompletePopover(
  parent: Parameters<typeof BaseT3Composer.Field>[0],
  fieldRect: Rect,
): void {
  const found = autocompletePopoverRect(parent, fieldRect);
  if (!found) return;
  const { frame } = parent;
  const autocomplete = parent.api.autocomplete();
  const surfaceInput: StyleInput = parent.props.autocompleteStyle ?? { fg: "default" };
  paint(frame, found.rect, surfaceInput);
  const inner = drawBox(frame.cells, found.rect, {
    border: "rounded",
    style: frame.styles.style({ dim: true }),
    titleStyle: frame.styles.style({ bold: true }),
  });
  const firstItemIndex = Math.max(0, Math.min(
    autocomplete.items.length - found.rowCount,
    autocomplete.index - found.rowCount + 1,
  ));
  for (let row = 0; row < found.rowCount; row += 1) {
    const itemIndex = firstItemIndex + row;
    const item = autocomplete.items[itemIndex];
    if (!item) continue;
    const y = inner.y + row;
    const rowRect = { x: inner.x, y, columns: inner.columns, rows: 1 };
    const highlighted = itemIndex === autocomplete.index;
    paint(frame, rowRect, highlighted ? (parent.props.autocompleteHighlightStyle ?? { inverse: true }) : surfaceInput);
    const marker = highlighted ? "❯" : " ";
    const label = `${marker} ${labelOf(item)}`;
    text(frame, rowRect.x, y, truncate(label, rowRect.columns), highlighted ? (parent.props.autocompleteHighlightStyle ?? { inverse: true }) : surfaceInput, rowRect);
    if (item.description) {
      const labelWidth = widthOf(label);
      const room = rowRect.columns - labelWidth - 2;
      if (room > 4) {
        text(
          frame,
          rowRect.x + labelWidth + 2,
          y,
          truncate(item.description, room),
          highlighted ? (parent.props.autocompleteHighlightStyle ?? { inverse: true }) : frame.theme.muted,
          rowRect,
        );
      }
    }
  }
}

type BaseField = typeof BaseT3Composer.Field;

const EnhancedField = ((
  parent: Parameters<BaseField>[0],
  rect: Rect,
  body?: Parameters<BaseField>[2],
  item?: Parameters<BaseField>[3],
) => {
  BaseT3Composer.Field(parent, rect, body ?? null, item);
  if (!body) drawOpaqueAutocompletePopover(parent, rect);
}) as BaseField;

/** Composer primitive with an opaque bordered autocomplete surface. */
export const T3Composer = {
  ...BaseT3Composer,
  Root: BaseT3Composer.Root,
  Field: EnhancedField,
};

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
  };
}

function slashCommandSuggestion(command: TuiProviderSlashCommand): T3ComposerAutocompleteSuggestion {
  return {
    value: command.name,
    label: `/${command.name}`,
    replacement: `/${command.name} `,
    description: command.description ?? command.inputHint ?? command.provider,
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
