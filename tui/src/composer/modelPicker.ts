import { paint, type Frame, type Rect } from "tui";
import { T3Features } from "../t3-bridge/index.ts";
import type { ProviderModelOption, ProviderOptionDescriptor } from "../ui/types.ts";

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
    ...(option.shortName === undefined
      ? option.capabilityBadges?.includes("shortName")
        ? { shortName: option.label }
        : {}
      : { shortName: option.shortName }),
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Web strips a leading sub-provider qualifier from display names (`OpenAI GPT-5` under OpenAI becomes `GPT-5`). */
function stripLeadingSubProvider(value: string, subProvider: string | undefined): string {
  const qualifier = subProvider?.trim();
  if (!qualifier) return value;
  const pattern = new RegExp(`^${escapeRegExp(qualifier)}(?:\\s*[.:/-]\\s*|\\s+)`, "iu");
  return value.replace(pattern, "").trim() || value;
}

type ComposerModelNameOption = Pick<ComposerModelPickerOption, "provider" | "driver" | "shortName" | "label" | "model" | "subProvider">;

function driverForModelName(option: ComposerModelNameOption): Parameters<typeof T3Features.ProviderClients.resolveModelShortName>[1] {
  return (option.driver ?? option.provider ?? null) as Parameters<typeof T3Features.ProviderClients.resolveModelShortName>[1];
}

/** Web's model row name: the full catalog label, with only a duplicated sub-provider qualifier removed. */
export function composerModelRowDisplayName(option: ComposerModelNameOption): string {
  return stripLeadingSubProvider(option.label || option.model, option.subProvider);
}

/** Web's compact trigger name: the provider-family short name when one is derivable, otherwise the row name. */
export function composerModelTriggerDisplayName(option: ComposerModelNameOption): string {
  const label = option.label || option.model;
  const shortName = T3Features.ProviderClients.resolveModelShortName(
    {
      name: label,
      ...(option.shortName === undefined ? {} : { shortName: option.shortName }),
    },
    driverForModelName(option),
  );
  return stripLeadingSubProvider(shortName ?? label, option.subProvider);
}

/** Web's row badges: `New` for a new catalog model and `Unavailable`; capabilities stay in the footer controls. */
export function composerModelPickerBadges(option: ComposerModelPickerOption): readonly string[] {
  const unavailable = option.isUnavailable === true || option.unavailableReason !== undefined || isUnavailableAuthStatus(option.authStatus);
  const badges: string[] = [];
  if (option.badge !== undefined && option.badge.length > 0) {
    badges.push(option.badge.toLowerCase() === "new" ? "New" : option.badge);
  }
  if (unavailable && !badges.some((badge) => badge.toLowerCase() === "unavailable")) badges.push("Unavailable");
  return badges;
}

/** True only when the model really exposes an effort control (a descriptor, an effort list, or an explicit flag). */
export function composerModelSupportsEffort(option: ComposerModelPickerOption | undefined): boolean {
  if (!option) return false;
  return composerModelOptionControls(option).some((control) => control.role === "effort");
}

export function composerModelEffortOptions(option: ComposerModelPickerOption | undefined): readonly string[] {
  const control = composerModelOptionControls(option).find((candidate) => candidate.role === "effort");
  return control === undefined ? [] : control.values.map((value) => value.value);
}

const DEFAULT_EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;
const EFFORT_DESCRIPTOR_ID = /^(?:effort|reasoning(?:[_-]?effort)?|thinking(?:[_-]?level)?|thought[_-]?level)$/iu;

export type ComposerModelOptionRole = "effort" | "speed" | "ultracode" | "other";

export interface ComposerModelOptionValue {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

/** One dynamic control of a model (effort, speed, ultracode, or any other select/boolean descriptor). */
export interface ComposerModelOptionControl {
  readonly id: string;
  readonly label: string;
  readonly role: ComposerModelOptionRole;
  readonly kind: "select" | "boolean";
  /** Boolean controls use the values `off` and `on`. */
  readonly values: readonly ComposerModelOptionValue[];
  /** The current value, or null when the model reports none. */
  readonly current: string | null;
}

function roleOfDescriptor(descriptor: ProviderOptionDescriptor): ComposerModelOptionRole {
  if (descriptor.id === "fastMode" || descriptor.id === "serviceTier") return "speed";
  if (descriptor.id === "ultracode") return "ultracode";
  if (descriptor.role === "effort" || EFFORT_DESCRIPTOR_ID.test(descriptor.id)) return "effort";
  return "other";
}

/**
 * The model's real option controls, in descriptor order. A model with no reasoning/effort descriptor and no
 * effort list yields no `effort` control, so nothing ever shows a made-up `medium`.
 */
export function composerModelOptionControls(
  option: ComposerModelPickerOption | undefined,
  input: {
    readonly effort?: string | null | undefined;
    readonly overrides?: Readonly<Record<string, string | boolean>> | undefined;
  } = {},
): ComposerModelOptionControl[] {
  if (!option) return [];
  const read = (id: string, fallback: string | boolean | undefined): string | boolean | undefined =>
    input.overrides?.[id] ?? option.providerOptionValues?.[id] ?? fallback;
  const controls: ComposerModelOptionControl[] = [];
  for (const descriptor of option.providerOptions ?? []) {
    const role = roleOfDescriptor(descriptor);
    const raw = read(descriptor.id, role === "effort" ? (input.effort ?? undefined) : undefined) ?? descriptor.defaultValue;
    if (descriptor.kind === "boolean") {
      const on = raw === true || raw === "true" || raw === "on";
      controls.push({
        id: descriptor.id,
        label: descriptor.label,
        role,
        kind: "boolean",
        values: [
          { value: "off", label: role === "speed" ? "Standard" : "Off" },
          { value: "on", label: role === "speed" ? "Fast" : "On" },
        ],
        current: on ? "on" : "off",
      });
      continue;
    }
    if (descriptor.values.length === 0) continue;
    controls.push({
      id: descriptor.id,
      label: descriptor.label,
      role,
      kind: "select",
      values: descriptor.values.map((value) => ({
        value,
        label: descriptor.optionLabels?.[value] ?? value,
        ...(descriptor.optionDescriptions?.[value] === undefined ? {} : { description: descriptor.optionDescriptions[value] }),
      })),
      current: typeof raw === "string" ? raw : null,
    });
  }
  if (!controls.some((control) => control.role === "effort")) {
    const levels =
      option.effortOptions ??
      option.reasoningEffortOptions ??
      (option.supportsReasoningEffort === true ? DEFAULT_EFFORT_LEVELS : undefined);
    if (levels !== undefined && levels.length > 0) {
      const current = input.overrides?.effort ?? input.effort;
      controls.unshift({
        id: "effort",
        label: "Effort",
        role: "effort",
        kind: "select",
        values: levels.map((level) => ({ value: level, label: level })),
        current: typeof current === "string" ? current : null,
      });
    }
  }
  return controls;
}

/** The value `actions.setModelOption` expects for `value` of `control`. */
export function composerModelOptionControlValue(control: ComposerModelOptionControl, value: string): string | boolean {
  return control.kind === "boolean" ? value === "on" : value;
}

/** The control's next value in `direction`, clamped at either end unless `wrap`. */
export function stepComposerModelOptionControl(
  control: ComposerModelOptionControl,
  direction: 1 | -1,
  wrap = true,
): string | null {
  const values = control.values.map((value) => value.value);
  if (values.length === 0) return null;
  const index = control.current === null ? -1 : values.indexOf(control.current);
  if (index < 0) return direction === 1 ? (values[0] ?? null) : (values[values.length - 1] ?? null);
  const next = index + direction;
  if (wrap) return values[(next + values.length) % values.length] ?? null;
  return values[Math.max(0, Math.min(values.length - 1, next))] ?? null;
}

export type ComposerEffortDisplay = "label" | "bars";

function effortBars(index: number, count: number): string {
  const total = Math.max(1, Math.min(count, 5));
  const filled = Math.max(1, Math.min(total, Math.round(((index + 1) / count) * total)));
  return `${"▰".repeat(filled)}${"▱".repeat(total - filled)}`;
}

function isFastValue(control: ComposerModelOptionControl): boolean {
  if (control.current === null) return false;
  if (control.kind === "boolean") return control.current === "on";
  return /fast|priority/iu.test(control.current);
}

/**
 * What the model trigger shows after the model name, derived only from the model's real controls: the
 * effort word (or bars per `effortDisplay`), `⚡` for Fast/service tier, and an Ultracode badge.
 */
export function composerModelTriggerSuffix(
  controls: readonly ComposerModelOptionControl[],
  effortDisplay: ComposerEffortDisplay = "label",
): string {
  const parts: string[] = [];
  const effort = controls.find((control) => control.role === "effort");
  if (effort && effort.current !== null) {
    const index = effort.values.findIndex((value) => value.value === effort.current);
    if (effort.kind === "boolean") {
      parts.push(`${effort.label} ${effort.current === "on" ? "On" : "Off"}`);
    } else if (effortDisplay === "bars" && index >= 0) {
      parts.push(effortBars(index, effort.values.length));
    } else {
      parts.push(effort.values[index]?.label ?? effort.current);
    }
  }
  const speed = controls.find((control) => control.role === "speed");
  if (speed && isFastValue(speed)) parts.push("⚡");
  const ultracode = controls.find((control) => control.role === "ultracode");
  if (ultracode && ultracode.current === "on") parts.push("✦ Ultracode");
  return parts.join(" ");
}

/** Models split into the always-listed ones and the `isLegacy` ones web hides behind `Show more`. */
export function splitLegacyComposerModels<T extends { readonly isLegacy?: boolean }>(
  options: readonly T[],
): { readonly current: readonly T[]; readonly legacy: readonly T[] } {
  return {
    current: options.filter((option) => option.isLegacy !== true),
    legacy: options.filter((option) => option.isLegacy === true),
  };
}

/** A favorite the user can actually pick (not unavailable). */
export function composerPickableFavorites(
  options: readonly ComposerModelPickerOption[],
  favoriteKeys: ReadonlySet<string>,
): ComposerModelPickerOption[] {
  return options.filter(
    (option) =>
      favoriteKeys.has(composerProviderModelKey(option.provider, option.model)) &&
      option.pickerReady !== false &&
      option.isUnavailable !== true &&
      option.unavailableReason === undefined &&
      !isUnavailableAuthStatus(option.authStatus),
  );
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
    const unavailable = entry.options.length === 0 || entry.options.every((option) =>
      option.pickerReady === false || option.isUnavailable === true || option.unavailableReason !== undefined
    );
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

/** Rows the picker list may show. Setup-provider entries remain in `options` only so the rail exists. */
export function composerPickerRowOptions(
  options: readonly ComposerModelPickerOption[],
): ComposerModelPickerOption[] {
  return options.filter((option) => option.pickerReady !== false);
}

export function filterComposerModelPickerOptions(input: {
  readonly options: readonly ComposerModelPickerOption[];
  readonly selectedProvider: ComposerModelPickerProviderSelection;
  readonly query: string;
  readonly favoriteKeys?: ReadonlySet<string>;
}): ComposerModelPickerOption[] {
  const rowOptions = composerPickerRowOptions(input.options);
  const query = input.query.trim();
  if (query.length > 0) return rankComposerModelPickerOptions(rowOptions, query);
  const favoriteKeys = input.favoriteKeys ?? composerFavoriteKeySet(undefined, rowOptions);
  const filtered = input.selectedProvider === "favorites"
    ? rowOptions.filter((option) => favoriteKeys.has(composerProviderModelKey(option.provider, option.model)))
    : rowOptions.filter((option) => (option.instanceId ?? option.provider) === input.selectedProvider);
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
