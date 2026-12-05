import { paint, type Frame, type Rect } from "tui";
import { T3Features } from "../t3-bridge/index.ts";
import type { ProviderModelOption } from "../ui/types.ts";

export interface ComposerModelPickerOption extends ProviderModelOption {
  readonly contextWindow?: number | string;
  readonly capabilityBadges?: readonly string[];
  readonly unavailableReason?: string;
  readonly isUnavailable?: boolean;
  readonly isFavorite?: boolean;
  readonly isPinned?: boolean;
  readonly isRecent?: boolean;
  readonly supportsReasoningEffort?: boolean;
  readonly effortOptions?: readonly string[];
}

export interface ComposerModelPickerGroup {
  readonly key: string;
  readonly label: string;
  readonly provider?: string;
  readonly options: readonly ComposerModelPickerOption[];
}

function searchable(option: ComposerModelPickerOption): T3Features.ModelSearch.ModelPickerSearchableModel {
  return {
    driverKind: option.provider,
    providerDisplayName: option.providerLabel,
    name: option.label,
    slug: option.model,
    ...(option.capabilityBadges?.includes("shortName") ? { shortName: option.label } : {}),
    isFavorite: option.isFavorite === true || option.isPinned === true,
  };
}

function legacySubsequenceScore(option: ComposerModelPickerOption, query: string): number | null {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return 0;
  const haystack = `${option.providerLabel} ${option.provider} ${option.label} ${option.model}`.toLowerCase();
  let total = 0;
  for (const token of tokens) {
    let queryIndex = 0;
    let gaps = 0;
    let previous = -1;
    for (let index = 0; index < haystack.length && queryIndex < token.length; index += 1) {
      if (haystack[index] !== token[queryIndex]) continue;
      if (previous >= 0) gaps += index - previous - 1;
      previous = index;
      queryIndex += 1;
    }
    if (queryIndex !== token.length) return null;
    total += gaps + (previous - token.length + 1);
  }
  return total;
}

export function rankComposerModelPickerOptions(
  options: readonly ComposerModelPickerOption[],
  query: string,
): ComposerModelPickerOption[] {
  const ranked = T3Features.ModelSearch.rankModelPickerSearch(options, query, searchable);
  if (query.trim().length === 0) return ranked;
  const included = new Set(ranked);
  const fallback = options
    .filter((option) => !included.has(option))
    .flatMap((option) => {
      const score = legacySubsequenceScore(option, query);
      return score === null ? [] : [{ option, score }];
    })
    .sort((left, right) => left.score - right.score)
    .map((entry) => entry.option);
  return [...ranked, ...fallback];
}

export function groupComposerModelPickerOptions(
  options: readonly ComposerModelPickerOption[],
  query: string,
): ComposerModelPickerGroup[] {
  const ranked = rankComposerModelPickerOptions(options, query);
  const searching = query.trim().length > 0;
  const groups: ComposerModelPickerGroup[] = [];
  const pushGroup = (key: string, label: string, values: readonly ComposerModelPickerOption[], provider?: string) => {
    if (values.length > 0) groups.push({ key, label, options: values, ...(provider === undefined ? {} : { provider }) });
  };
  if (!searching) {
    const recent = ranked.filter((option) => option.isRecent === true);
    const pinned = ranked.filter((option) => option.isRecent !== true && (option.isPinned === true || option.isFavorite === true));
    pushGroup("recent", "Recent", recent);
    pushGroup("pinned", "Pinned", pinned);
  }
  const grouped = new Map<string, ComposerModelPickerOption[]>();
  const labels = new Map<string, string>();
  for (const option of ranked) {
    if (!searching && (option.isRecent === true || option.isPinned === true || option.isFavorite === true)) continue;
    const key = option.provider;
    const list = grouped.get(key) ?? [];
    list.push(option);
    grouped.set(key, list);
    labels.set(key, option.providerLabel);
  }
  for (const [provider, values] of grouped) {
    pushGroup(`provider:${provider}`, labels.get(provider) ?? provider, values, provider);
  }
  return groups;
}

export function composerModelPickerBadges(option: ComposerModelPickerOption): readonly string[] {
  const badges: string[] = [];
  if (option.contextWindow !== undefined) {
    const raw = typeof option.contextWindow === "number" ? option.contextWindow : Number.parseInt(option.contextWindow, 10);
    badges.push(Number.isFinite(raw) && raw >= 1000 ? `${Math.round(raw / 1000)}k` : String(option.contextWindow));
  }
  for (const badge of option.capabilityBadges ?? []) {
    if (!badges.includes(badge)) badges.push(badge);
  }
  if (option.isUnavailable === true || option.unavailableReason !== undefined) badges.push("unavailable");
  return badges;
}

export function composerModelSupportsEffort(option: ComposerModelPickerOption | undefined): boolean {
  if (!option) return false;
  if (option.supportsReasoningEffort !== undefined) return option.supportsReasoningEffort;
  if (option.effortOptions !== undefined) return option.effortOptions.length > 0;
  const capabilityText = JSON.stringify(option).toLowerCase();
  return capabilityText.includes("reasoning") || capabilityText.includes("thought_level") || capabilityText.includes("effort");
}

export function composerModelEffortOptions(option: ComposerModelPickerOption | undefined): readonly string[] {
  return option?.effortOptions ?? (composerModelSupportsEffort(option) ? ["low", "medium", "high", "max"] : []);
}

export function paintModelPickerSurface(frame: Frame, rect: Rect, style: number): void {
  paint(frame, rect, style);
}

export function encodeComposerModelPickerValue(provider: string, model: string): string {
  return JSON.stringify([provider, model]);
}

export function decodeComposerModelPickerValue(value: string): { provider: string; model: string } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    const [provider, model] = parsed;
    return typeof provider === "string" && typeof model === "string" ? { provider, model } : null;
  } catch {
    return null;
  }
}
