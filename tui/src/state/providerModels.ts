/**
 * The Models section of web's provider instance editor: which models it lists and in what order
 * (apps/web/src/modelOrdering.ts, ProviderInstanceCard.tsx `deriveProviderModelsForDisplay`,
 * ProviderModelsSection.tsx), and how its custom model input validates a slug.
 */
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { T3Features, T3Shared, type ServerProviderModel } from "../t3-bridge/index.ts";
import type { CustomModelDefinition } from "./customModelSaves.ts";

/** Web shows the filter input once an instance reports more models than this. */
export const MODEL_FILTER_THRESHOLD = 8;
export const MAX_CUSTOM_MODEL_LENGTH = 256;

function rankByValue(values: readonly string[]): ReadonlyMap<string, number> {
  return new Map(values.map((value, index) => [value, index] as const));
}

function byOptionalRank<T>(rank: (item: T) => number | undefined): Order.Order<T> {
  return Order.mapInput(Order.Number, (item: T) => rank(item) ?? Number.POSITIVE_INFINITY);
}

/** Web's `sortModelsForProviderInstance`: favourites first when grouped, then the saved order, then as reported. */
export function sortModelsForProviderInstance<T extends { readonly slug: string }>(
  models: readonly T[],
  options: {
    readonly modelOrder?: readonly string[];
    readonly favoriteModels?: ReadonlySet<string> | readonly string[];
    readonly groupFavorites?: boolean;
  } = {},
): T[] {
  const favoriteModels = options.favoriteModels instanceof Set ? options.favoriteModels : new Set(options.favoriteModels ?? []);
  const orderBySlug = rankByValue(options.modelOrder ?? []);
  const originalOrder = rankByValue(models.map((model) => model.slug));
  const orders: Order.Order<T>[] = [
    ...(options.groupFavorites === true
      ? [Order.mapInput(Order.flip(Order.Boolean), (model: T) => favoriteModels.has(model.slug))]
      : []),
    byOptionalRank((model) => orderBySlug.get(model.slug)),
    byOptionalRank((model) => originalOrder.get(model.slug)),
  ];
  return Arr.sort(models, Order.combineAll(orders));
}

/** The server's built-in models, then the saved custom models it does not report itself. */
export function providerModelsForDisplay(
  liveModels: readonly ServerProviderModel[] | undefined,
  customModels: readonly CustomModelDefinition[],
): ServerProviderModel[] {
  const liveCustom = new Map((liveModels ?? []).filter((model) => model.isCustom).map((model) => [model.slug, model] as const));
  const serverModels = (liveModels ?? []).filter((model) => !model.isCustom);
  const serverSlugs = new Set(serverModels.map((model) => model.slug));
  const custom = customModels.flatMap((entry): ServerProviderModel[] =>
    serverSlugs.has(entry.slug)
      ? []
      : [
          {
            slug: entry.slug,
            name: entry.name,
            isCustom: true,
            capabilities: entry.capabilities ?? liveCustom.get(entry.slug)?.capabilities ?? null,
          } as ServerProviderModel,
        ],
  );
  return [...serverModels, ...custom];
}

/**
 * The rows web lists: the reported models plus favourites the provider no longer reports
 * (disabled, signed out, model removed), so their star can still be cleared.
 */
export function listedModels(models: readonly ServerProviderModel[], favoriteModels: readonly string[]): ServerProviderModel[] {
  const reported = new Set(models.map((model) => model.slug));
  const unreported = favoriteModels.flatMap((slug): ServerProviderModel[] =>
    reported.has(slug) ? [] : [{ slug, name: slug, isCustom: false, capabilities: null } as ServerProviderModel],
  );
  return [...models, ...unreported];
}

/**
 * The models placed in the Hidden group. A row toggled on its own keeps its placement (its value in
 * `heldPlacements`) until a bulk toggle or a fresh editor regroups the list.
 */
export function placedHiddenModels(
  listed: readonly Pick<ServerProviderModel, "slug">[],
  hiddenModels: readonly string[],
  heldPlacements: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const hidden = new Set(hiddenModels);
  return new Set(listed.filter((model) => heldPlacements.get(model.slug) ?? hidden.has(model.slug)).map((model) => model.slug));
}

export type ModelGroup = "favorite" | "visible" | "hidden";

/** Custom models always show in the picker, so only a built-in model is placed among the hidden. */
export function modelGroup(
  model: Pick<ServerProviderModel, "slug" | "isCustom">,
  favoriteModels: ReadonlySet<string>,
  placedHidden: ReadonlySet<string>,
): ModelGroup {
  if (favoriteModels.has(model.slug)) return "favorite";
  return !model.isCustom && placedHidden.has(model.slug) ? "hidden" : "visible";
}

/** Web's `groupModelsForDisplay`: Favorites, then the models shown in the picker, then the hidden ones. */
export function groupModelsForDisplay<T extends Pick<ServerProviderModel, "slug" | "isCustom">>(
  models: readonly T[],
  options: {
    readonly favoriteModels: ReadonlySet<string>;
    readonly hiddenModels: ReadonlySet<string>;
    readonly modelOrder: readonly string[];
  },
): T[] {
  const ordered = sortModelsForProviderInstance(models, {
    favoriteModels: options.favoriteModels,
    groupFavorites: true,
    modelOrder: options.modelOrder,
  });
  const groupOf = (model: T) => modelGroup(model, options.favoriteModels, options.hiddenModels);
  return [
    ...ordered.filter((model) => groupOf(model) === "favorite"),
    ...ordered.filter((model) => groupOf(model) === "visible"),
    ...ordered.filter((model) => groupOf(model) === "hidden"),
  ];
}

/** Web's Enable all / Disable all: shows every built-in model when all are hidden, else hides them all. */
export function nextHiddenModelsForBulkToggle(
  models: readonly Pick<ServerProviderModel, "slug" | "isCustom">[],
  hiddenModels: readonly string[],
): string[] {
  const builtIn = models.filter((model) => !model.isCustom).map((model) => model.slug);
  const builtInSet = new Set(builtIn);
  if (builtIn.every((slug) => hiddenModels.includes(slug))) return hiddenModels.filter((slug) => !builtInSet.has(slug));
  return [...new Set([...hiddenModels, ...builtIn])];
}

/** Web's filter: a model whose name or slug contains the text, compared in NFC lower case. */
export function filterModels<T extends Pick<ServerProviderModel, "slug" | "name">>(models: readonly T[], filter: string): T[] {
  const normalized = filter.trim().normalize("NFC").toLowerCase();
  if (normalized.length === 0) return [...models];
  return models.filter(
    (model) =>
      model.name.normalize("NFC").toLowerCase().includes(normalized) ||
      model.slug.normalize("NFC").toLowerCase().includes(normalized),
  );
}

/** The order after moving a model one place within its group, or null when it cannot move. */
export function movedModelOrder(
  displayModels: readonly Pick<ServerProviderModel, "slug" | "isCustom">[],
  favoriteModels: ReadonlySet<string>,
  placedHidden: ReadonlySet<string>,
  slug: string,
  direction: -1 | 1,
): string[] | null {
  const index = displayModels.findIndex((model) => model.slug === slug);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= displayModels.length) return null;
  const groupOf = (model: Pick<ServerProviderModel, "slug" | "isCustom">) => modelGroup(model, favoriteModels, placedHidden);
  if (groupOf(displayModels[index]!) !== groupOf(displayModels[nextIndex]!)) return null;
  const next = displayModels.map((model) => model.slug);
  [next[index], next[nextIndex]] = [next[nextIndex]!, next[index]!];
  return next;
}

/** The Add custom model input's check (web `handleAdd`): the slug to save, or the message to show. */
export function validateCustomModelSlug(
  input: string,
  models: readonly Pick<ServerProviderModel, "slug" | "isCustom">[],
  customModels: readonly Pick<CustomModelDefinition, "slug">[],
): { readonly slug: string } | { readonly error: string } {
  const normalized = T3Shared.ModelShared.normalizeCustomModelSlug(input);
  if (!normalized) return { error: "Enter a model slug." };
  if (models.some((model) => !model.isCustom && model.slug === normalized)) return { error: "That model is already built in." };
  if (normalized.length > MAX_CUSTOM_MODEL_LENGTH) {
    return { error: `Model slugs must be ${MAX_CUSTOM_MODEL_LENGTH} characters or less.` };
  }
  if (customModels.some((entry) => entry.slug === normalized)) return { error: "That custom model is already saved." };
  return { slug: normalized };
}

/** Web's placeholder for the Add custom model input. */
export function customModelPlaceholder(driver: string): string {
  return CUSTOM_MODEL_PLACEHOLDER_BY_KIND[driver] ?? "model-slug";
}

const CUSTOM_MODEL_PLACEHOLDER_BY_KIND: Readonly<Record<string, string>> = {
  codex: "gpt-6.7-codex-ultra-preview",
  claudeAgent: "claude-sonnet-5",
  cursor: "claude-sonnet-4-6",
  opencode: "openai/gpt-5",
  pi: "anthropic/claude-sonnet-5",
};

const PROVIDER_ALIAS_SLUGS = new Set(["default", "auto"]);

export function hasReasoningControl(model: Pick<ServerProviderModel, "capabilities">): boolean {
  return (model.capabilities?.optionDescriptors ?? []).some(T3Features.ModelTraits.isReasoningControl);
}

/**
 * Web's capability labels. Reasoning is the norm, so only its absence is labelled, and only when
 * other models have it; custom models, unknown capabilities and alias slugs prove nothing.
 */
export function describeModelCapabilities(model: ServerProviderModel, flagMissingReasoning: boolean): string[] {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const labels: string[] = [];
  const hasFastMode = descriptors.some(
    (descriptor) =>
      descriptor.id === "fastMode" ||
      (descriptor.id === "serviceTier" &&
        descriptor.type === "select" &&
        descriptor.options.some((option) => option.id === "fast" || option.label === "Fast")),
  );
  if (hasFastMode) labels.push("Fast mode");
  if (flagMissingReasoning && !model.isCustom && model.capabilities && !PROVIDER_ALIAS_SLUGS.has(model.slug) && !hasReasoningControl(model)) {
    labels.push("No reasoning");
  }
  return labels;
}

/** Web's count line: "N models · N favorites · N hidden". */
export function modelCountsLabel(modelCount: number, favoriteCount: number, hiddenCount: number): string {
  return [
    `${modelCount} ${modelCount === 1 ? "model" : "models"}`,
    ...(favoriteCount > 0 ? [`${favoriteCount} ${favoriteCount === 1 ? "favorite" : "favorites"}`] : []),
    ...(hiddenCount > 0 ? [`${hiddenCount} hidden`] : []),
  ].join(" · ");
}

/** Web's `modelListChanges`: each model whose membership differs between the lists, and whether it is now in. */
export function modelListChanges(
  current: readonly string[],
  next: readonly string[],
): { readonly model: string; readonly selected: boolean }[] {
  const currentSet = new Set(current);
  const nextSet = new Set(next.map((model) => model.trim()).filter(Boolean));
  return [...new Set([...currentSet, ...nextSet])]
    .filter((model) => currentSet.has(model) !== nextSet.has(model))
    .map((model) => ({ model, selected: nextSet.has(model) }));
}
