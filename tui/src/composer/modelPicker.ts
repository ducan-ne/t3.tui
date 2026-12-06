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
  readonly subProvider?: string;
  readonly badge?: "new" | string;
}

export interface ComposerModelPickerGroup {
  readonly key: string;
  readonly label: string;
  readonly provider?: string;
  readonly options: readonly ComposerModelPickerOption[];
}

export interface ComposerProviderRailEntry {
  readonly id: string;
  readonly label: string;
  readonly driver?: string;
  readonly accentColor?: string;
  readonly acpRegistryAgentId?: string;
  readonly iconUrl?: string;
  readonly provider?: string;
  readonly status: "ready" | "disabled" | "setup";
  readonly options: readonly ComposerModelPickerOption[];
}

export type ComposerModelPickerProviderSelection = string | "favorites";

export interface ComposerModelFavoriteRef {
  readonly provider: string;
  readonly model: string;
}

/** Auth states in which a model or provider cannot be selected until the user finishes setup. */
export function isUnavailableAuthStatus(authStatus: string | undefined): boolean {
  return authStatus === "unauthenticated" || authStatus === "required" || authStatus === "setup" || authStatus === "disabled";
}

function searchable(option: ComposerModelPickerOption): T3Features.ModelSearch.ModelPickerSearchableModel {
  return {
    driverKind: option.driver ?? option.provider,
    providerDisplayName: option.providerLabel,
    name: option.label,
    slug: option.model,
    ...(option.capabilityBadges?.includes("shortName") ? { shortName: option.label } : {}),
    ...(option.subProvider === undefined ? {} : { subProvider: option.subProvider }),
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
    badges.push(formatComposerContextWindow(option.contextWindow));
  }
  for (const badge of option.capabilityBadges ?? []) {
    if (!badges.includes(badge)) badges.push(badge);
  }
  if (option.badge !== undefined && !badges.includes(option.badge)) badges.push(option.badge);
  if (isUnavailableAuthStatus(option.authStatus) && option.authStatus !== undefined) badges.push(option.authStatus);
  if (option.isUnavailable === true || option.unavailableReason !== undefined) badges.push("unavailable");
  return badges;
}

export function formatComposerContextWindow(value: number | string): string {
  if (typeof value === "string") {
    const numeric = Number.parseInt(value.replaceAll(",", ""), 10);
    if (!Number.isFinite(numeric)) return value;
    return formatComposerContextWindow(numeric);
  }
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions.toFixed(0) : millions.toFixed(1).replace(/\.0$/u, "")}m`;
  }
  if (value >= 1000) return `${Math.round(value / 1000)}k`;
  return String(value);
}

export function composerModelSupportsEffort(option: ComposerModelPickerOption | undefined): boolean {
  if (!option) return false;
  if (option.supportsReasoningEffort !== undefined) return option.supportsReasoningEffort;
  if (option.effortOptions !== undefined) return option.effortOptions.length > 0;
  if (option.reasoningEffortOptions !== undefined) return option.reasoningEffortOptions.length > 0;
  const capabilityText = JSON.stringify(option).toLowerCase();
  return capabilityText.includes("reasoning") || capabilityText.includes("thought_level") || capabilityText.includes("effort");
}

export function composerModelEffortOptions(option: ComposerModelPickerOption | undefined): readonly string[] {
  return option?.effortOptions ?? option?.reasoningEffortOptions ?? (composerModelSupportsEffort(option) ? ["low", "medium", "high", "max"] : []);
}

export function composerProviderModelKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`;
}

export function deriveComposerProviderRailEntries(
  options: readonly ComposerModelPickerOption[],
): ComposerProviderRailEntry[] {
  const entries = new Map<string, { label: string; driver?: string; accentColor?: string; acpRegistryAgentId?: string; iconUrl?: string; provider?: string; options: ComposerModelPickerOption[] }>();
  for (const option of options) {
    const id = option.instanceId ?? option.provider;
    const existing = entries.get(id) ?? {
      label: option.providerLabel || id,
      options: [],
      ...(option.driver === undefined ? {} : { driver: option.driver }),
      ...(option.accentColor === undefined ? {} : { accentColor: option.accentColor }),
      ...(option.acpRegistryAgentId === undefined ? {} : { acpRegistryAgentId: option.acpRegistryAgentId }),
      ...(option.iconUrl === undefined ? {} : { iconUrl: option.iconUrl }),
      provider: option.provider,
    };
    existing.options.push(option);
    entries.set(id, existing);
  }
  return [...entries.entries()].map(([id, entry]) => {
    const unavailable = entry.options.length === 0 || entry.options.every((option) => option.isUnavailable === true || option.unavailableReason !== undefined);
    const unauthenticated = entry.options.some((option) => isUnavailableAuthStatus(option.authStatus));
    return {
      id,
      label: entry.label,
      ...(entry.driver === undefined ? {} : { driver: entry.driver }),
      ...(entry.accentColor === undefined ? {} : { accentColor: entry.accentColor }),
      ...(entry.acpRegistryAgentId === undefined ? {} : { acpRegistryAgentId: entry.acpRegistryAgentId }),
      ...(entry.iconUrl === undefined ? {} : { iconUrl: entry.iconUrl }),
      ...(entry.provider === undefined ? {} : { provider: entry.provider }),
      status: unauthenticated || unavailable ? "setup" : "ready",
      options: entry.options,
    } satisfies ComposerProviderRailEntry;
  });
}

export function composerFavoriteKeySet(
  favorites: readonly ComposerModelFavoriteRef[] | undefined,
  options: readonly ComposerModelPickerOption[],
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const favorite of favorites ?? []) keys.add(composerProviderModelKey(favorite.provider, favorite.model));
  for (const option of options) {
    if (option.isFavorite === true || option.isPinned === true) keys.add(composerProviderModelKey(option.provider, option.model));
  }
  return keys;
}

export function filterComposerModelPickerOptions(input: {
  readonly options: readonly ComposerModelPickerOption[];
  readonly selectedProvider: ComposerModelPickerProviderSelection;
  readonly query: string;
  readonly favoriteKeys?: ReadonlySet<string>;
}): ComposerModelPickerOption[] {
  const query = input.query.trim();
  if (query.length > 0) return rankComposerModelPickerOptions(input.options, query);
  const favoriteKeys = input.favoriteKeys ?? composerFavoriteKeySet(undefined, input.options);
  const filtered = input.selectedProvider === "favorites"
    ? input.options.filter((option) => favoriteKeys.has(composerProviderModelKey(option.provider, option.model)))
    : input.options.filter((option) => (option.instanceId ?? option.provider) === input.selectedProvider);
  return rankComposerModelPickerOptions(filtered, "");
}

export function adjacentComposerModelPickerProvider(input: {
  readonly entries: readonly ComposerProviderRailEntry[];
  readonly selected: ComposerModelPickerProviderSelection;
  readonly direction: 1 | -1;
  readonly includeFavorites?: boolean;
}): ComposerModelPickerProviderSelection {
  const values: ComposerModelPickerProviderSelection[] = [
    ...(input.includeFavorites === false ? [] : ["favorites" as const]),
    ...input.entries.map((entry) => entry.id),
  ];
  if (values.length === 0) return input.selected;
  const index = values.indexOf(input.selected);
  if (index < 0) return input.direction === 1 ? (values[0] ?? input.selected) : (values[values.length - 1] ?? input.selected);
  return values[(index + input.direction + values.length) % values.length] ?? input.selected;
}

export function toggleComposerModelFavorite(
  favorites: readonly ComposerModelFavoriteRef[],
  provider: string,
  model: string,
): ComposerModelFavoriteRef[] {
  const key = composerProviderModelKey(provider, model);
  const exists = favorites.some((favorite) => composerProviderModelKey(favorite.provider, favorite.model) === key);
  if (exists) {
    return favorites.filter((favorite) => composerProviderModelKey(favorite.provider, favorite.model) !== key);
  }
  return [...favorites, { provider, model }];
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
