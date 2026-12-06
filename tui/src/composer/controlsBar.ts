import {
  clusterAt,
  clusterEnd,
  controllable,
  createListNavigation,
  definePrimitive,
  drawBox,
  drawMatches,
  paint,
  scrollIntoView,
  text,
  truncate,
  widthOf,
  type ChangeDetails,
  type Color,
  type Controllable,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
} from "tui";
import { drawProviderIcon } from "../ui/graphics/providerIcons.ts";
import { createSurfacePalette, createT3ElevatedSurfaceInputs } from "../ui/theme.ts";
import { drawIconWithGap } from "../ui/graphics/iconSlot.ts";
import { resolveTerminalPolarity } from "../platform/terminalTheme.ts";
import type {
  ComposerInteractionMode,
  ComposerRuntimeMode,
  ProviderModelOption,
  TuiAppActions,
  TuiAppState,
} from "../ui/types.ts";
import type { ComposerStashEntry, ComposerStashStore } from "./stashStore.ts";
import {
  clientSettingsOf,
  serverSettingsOf,
  settingsEnvironmentId,
  updateClientSettings,
  updateServerSettings,
} from "../ui/settings/shared.ts";
import {
  adjacentComposerModelPickerProvider,
  composerFavoriteKeySet,
  composerModelEffortOptions,
  composerModelPickerBadges,
  composerProviderModelKey,
  decodeComposerModelPickerValue,
  deriveComposerProviderRailEntries,
  encodeComposerModelPickerValue,
  filterComposerModelPickerOptions,
  groupComposerModelPickerOptions,
  isUnavailableAuthStatus,
  paintModelPickerSurface,
  rankComposerModelPickerOptions,
  toggleComposerModelFavorite,
  type ComposerModelFavoriteRef,
  type ComposerModelPickerOption,
  type ComposerModelPickerProviderSelection,
  type ComposerProviderRailEntry,
} from "./modelPicker.ts";

export const COMPOSER_EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;
/** Upstream 4-way `RuntimeMode` order and default. */
export const COMPOSER_RUNTIME_MODE_ORDER = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
export type UpstreamComposerRuntimeMode = (typeof COMPOSER_RUNTIME_MODE_ORDER)[number];
export const DEFAULT_COMPOSER_RUNTIME_MODE: UpstreamComposerRuntimeMode = "full-access";

export function normalizeComposerRuntimeMode(mode: ComposerRuntimeMode | undefined): UpstreamComposerRuntimeMode {
  return mode ?? DEFAULT_COMPOSER_RUNTIME_MODE;
}

export type ComposerControlPillKind =
  | "model"
  | "effort"
  | "interaction-mode"
  | "runtime-mode"
  | "stash"
  | "stop"
  | "send";

export interface ComposerControlPill {
  readonly kind: ComposerControlPillKind;
  readonly label: string;
  readonly priority: number;
}

export interface ComposerControlPillLayout extends ComposerControlPill {
  readonly x: number;
  readonly columns: number;
}

export interface ProviderModelOptionGroup {
  readonly provider: string;
  readonly providerLabel: string;
  readonly options: readonly ProviderModelOption[];
}

export interface ComposerControlsBarProps extends RootProps {
  readonly provider?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly runtimeMode?: ComposerRuntimeMode;
  readonly defaultRuntimeMode?: ComposerRuntimeMode;
  readonly interactionMode?: ComposerInteractionMode;
  readonly providerModels?: readonly ProviderModelOption[];
  readonly unifiedModelPicker?: boolean;
  readonly webComposer?: boolean;
  readonly stashCount?: number;
  readonly canStopRun?: boolean;
  readonly composerRunning?: boolean;
  readonly canSend?: boolean;
  readonly favoriteModels?: readonly ComposerModelFavoriteRef[];
  /** The one-row bar's rect. The model picker floats above it without changing layout height. */
  readonly anchorRect?: Rect;
  readonly popoverAnchorRect?: Rect;
  readonly deferPopover?: boolean;
  readonly maxPickerRows?: number;
  readonly modelPickerOpen?: boolean;
  readonly defaultModelPickerOpen?: boolean;
  readonly onModelPickerOpenChange?: (open: boolean, details: ChangeDetails) => void;
  readonly onSelectProviderModel?: (provider: string, model: string) => void;
  readonly onProviderModelSelect?: (provider: string, model: string) => void;
  readonly onSelectModel?: (model: string) => void;
  readonly onModelChange?: (model: string) => void;
  readonly onSetEffort?: (effort: string) => void;
  readonly onEffortChange?: (effort: string) => void;
  readonly onSetInteractionMode?: (mode: ComposerInteractionMode) => void;
  readonly onInteractionModeChange?: (mode: ComposerInteractionMode) => void;
  readonly onSetRuntimeMode?: (mode: ComposerRuntimeMode) => void;
  readonly onRuntimeModeChange?: (mode: ComposerRuntimeMode) => void;
  readonly onToggleModelFavorite?: (provider: string, model: string) => void;
  readonly onPopStash?: () => void;
  readonly onRestoreStash?: () => void;
  readonly onStopRun?: () => void;
  readonly onStopActiveRun?: () => void;
  readonly onSend?: () => void;
}

type ComposerPickerFocusArea = "providers" | "models" | "effort" | "permissions" | "plan";

interface ComposerControlsBarState {
  readonly pickerOpen: Controllable<boolean>;
  pickerQuery: string;
  pickerHighlighted: string;
  pickerOffset: number;
  pickerProviderSelection: ComposerModelPickerProviderSelection;
  pickerProviderOffset: number;
  pickerManualScroll: boolean;
  pickerProviderManualScroll: boolean;
  pickerFocusArea: ComposerPickerFocusArea;
  pickerFavoriteOverrides: Record<string, boolean>;
}

type PickerRow =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly label: string;
    }
  | {
      readonly kind: "option";
      readonly key: string;
      readonly value: string;
      readonly option: ProviderModelOption;
    };

interface PillPartLike {
  readonly frame: Frame;
  readonly rect: Rect;
  readonly focused: boolean;
  readonly core: { readonly id: string };
  readonly props: ComposerControlsBarProps;
  readonly api: {
    pill(kind: ComposerControlPillKind): ComposerControlPill | undefined;
    selectedOption?(): ProviderModelOption | undefined;
    activatePill(
      kind: ComposerControlPillKind,
      key: Key | null,
      coreId: string,
      frame: Frame,
    ): void;
  };
}

const PICKER_FOCUS_ORDER: readonly ComposerPickerFocusArea[] = [
  "providers",
  "models",
  "effort",
  "permissions",
  "plan",
];

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function encodePickerValue(provider: string, model: string): string {
  return encodeComposerModelPickerValue(provider, model);
}

function decodePickerValue(value: string): { provider: string; model: string } | null {
  return decodeComposerModelPickerValue(value);
}

export function cycleComposerEffort(current: string, direction: 1 | -1 = 1): string {
  const index = COMPOSER_EFFORT_LEVELS.indexOf(current as (typeof COMPOSER_EFFORT_LEVELS)[number]);
  if (index < 0) return direction === 1 ? "low" : "max";
  const next = (index + direction + COMPOSER_EFFORT_LEVELS.length) % COMPOSER_EFFORT_LEVELS.length;
  return COMPOSER_EFFORT_LEVELS[next] ?? "medium";
}

export function cycleComposerRuntimeMode(
  current: ComposerRuntimeMode,
  direction: 1 | -1 = 1,
): ComposerRuntimeMode {
  const index = COMPOSER_RUNTIME_MODE_ORDER.indexOf(normalizeComposerRuntimeMode(current));
  const next = (index + direction + COMPOSER_RUNTIME_MODE_ORDER.length) % COMPOSER_RUNTIME_MODE_ORDER.length;
  return COMPOSER_RUNTIME_MODE_ORDER[next] ?? DEFAULT_COMPOSER_RUNTIME_MODE;
}

export function toggleComposerInteractionMode(current: ComposerInteractionMode): ComposerInteractionMode {
  return current === "plan" ? "default" : "plan";
}

const COMPOSER_RUNTIME_MODE_LABELS: Readonly<Record<UpstreamComposerRuntimeMode, string>> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

export function composerRuntimeModeLabel(mode: ComposerRuntimeMode): string {
  return COMPOSER_RUNTIME_MODE_LABELS[normalizeComposerRuntimeMode(mode)];
}

function composerRuntimeModeSegmentLabel(mode: ComposerRuntimeMode): string {
  return composerRuntimeModeLabel(mode);
}

function composerRuntimeModeLegacyLabel(mode: ComposerRuntimeMode): string {
  const normalized = normalizeComposerRuntimeMode(mode);
  return normalized === "approval-required" ? "supervised" : normalized;
}

/** Fuzzy-filters provider/model choices with the same ranking implementation as the web picker. */
export function filterProviderModelOptions(
  options: readonly ProviderModelOption[],
  query: string,
): ProviderModelOption[] {
  return rankComposerModelPickerOptions(options as readonly ComposerModelPickerOption[], query);
}

/** Groups ranked matches by provider, with Recent/Pinned sections when those annotations exist. */
export function groupProviderModelOptions(
  options: readonly ProviderModelOption[],
  query: string,
): ProviderModelOptionGroup[] {
  return groupComposerModelPickerOptions(options as readonly ComposerModelPickerOption[], query).map((group) => ({
    provider: group.provider ?? group.key,
    providerLabel: group.label,
    options: group.options,
  }));
}

/** Lays out as many pills as fit in one row, truncating the elastic model pill before dropping low-priority pills. */
export function layoutComposerControlPills(
  pills: readonly ComposerControlPill[],
  columns: number,
): ComposerControlPillLayout[] {
  if (columns <= 0 || pills.length === 0) return [];
  type Mutable = ComposerControlPill & { columns: number; label: string };
  const visible: Mutable[] = pills.map((pill) => ({
    ...pill,
    label: pill.label,
    columns: widthOf(pill.label),
  }));
  const total = (items: readonly Mutable[]) =>
    items.reduce((sum, pill) => sum + pill.columns, 0) + Math.max(0, items.length - 1);

  while (total(visible) > columns && visible.length > 1) {
    const modelIndex = visible.findIndex((pill) => pill.kind === "model");
    let truncatedModel = false;
    if (modelIndex >= 0) {
      const others = visible.filter((_, index) => index !== modelIndex);
      const available =
        columns - (others.reduce((sum, pill) => sum + pill.columns, 0) + Math.max(0, visible.length - 1));
      const model = visible[modelIndex];
      if (model && available >= 8 && available < model.columns) {
        model.label = truncate(model.label, available);
        model.columns = widthOf(model.label);
        truncatedModel = true;
      }
    }
    if (truncatedModel) continue;

    let removeAt = 0;
    for (let index = 1; index < visible.length; index += 1) {
      const candidate = visible[index];
      const current = visible[removeAt];
      if (!candidate || !current) continue;
      if (candidate.priority < current.priority || (candidate.priority === current.priority && index > removeAt)) {
        removeAt = index;
      }
    }
    visible.splice(removeAt, 1);
  }

  if (visible.length === 1 && total(visible) > columns) {
    const only = visible[0];
    if (only) {
      only.label = truncate(only.label, columns);
      only.columns = widthOf(only.label);
    }
  }

  const out: ComposerControlPillLayout[] = [];
  let x = 0;
  for (const pill of visible) {
    if (x >= columns) break;
    const width = Math.min(pill.columns, columns - x);
    if (width <= 0) break;
    out.push({ ...pill, label: truncate(pill.label, width), columns: width, x });
    x += width + 1;
  }
  return out;
}

function cycleModelEffort(
  option: ComposerModelPickerOption | undefined,
  current: string,
  direction: 1 | -1,
): string {
  const levels = composerModelEffortOptions(option);
  if (levels.length === 0) return cycleComposerEffort(current, direction);
  const index = levels.indexOf(current);
  if (index < 0) return direction === 1 ? (levels[0] ?? current) : (levels[levels.length - 1] ?? current);
  return levels[(index + direction + levels.length) % levels.length] ?? current;
}

/** Computes the floating picker's rect. It opens upward from the bar and remains inside the frame. */
export function resolveComposerModelPickerRect(
  frameRect: Rect,
  anchorRect: Rect,
  maxPickerRows = 6,
): Rect {
  const columns = Math.max(34, Math.min(Math.max(34, anchorRect.columns), frameRect.columns - 2));
  const wantedRows = Math.max(16, Math.min(maxPickerRows + 8, Math.max(6, frameRect.rows - 1)));
  // Short terminals: stay above the anchor instead of sliding down over the composer card.
  const roomAbove = Math.max(8, anchorRect.y - frameRect.y);
  const rows = Math.max(6, Math.min(wantedRows, roomAbove, Math.max(6, frameRect.rows - 1)));
  const maxX = frameRect.x + Math.max(0, frameRect.columns - columns);
  const x = clamp(anchorRect.x, frameRect.x, maxX);
  const maxY = frameRect.y + Math.max(0, frameRect.rows - rows);
  const y = clamp(anchorRect.y - rows, frameRect.y, maxY);
  return { x, y, columns: Math.min(columns, frameRect.columns), rows: Math.min(rows, frameRect.rows) };
}

function surfacePalette(frame: Frame, selected = false) {
  const polarity = resolveTerminalPolarity();
  const inputs = createT3ElevatedSurfaceInputs(polarity);
  const bg: Color = (selected ? inputs.popoverSelected.bg : inputs.popoverSurface.bg) ?? (polarity === "light" ? "#f4f5f7" : "#1c1f26");
  const selectedBg: Color = inputs.popoverSelected.bg ?? (polarity === "light" ? "#dbeafe" : "#2d4a7a");
  return createSurfacePalette(frame, bg, polarity, selectedBg);
}

function pillSurfacePalette(frame: Frame) {
  const polarity = resolveTerminalPolarity();
  const inputs = createT3ElevatedSurfaceInputs(polarity);
  const bg: Color = inputs.pillSurface.bg ?? (polarity === "light" ? "#e8ecf0" : "#262b36");
  const selectedBg: Color = inputs.popoverSelected.bg ?? (polarity === "light" ? "#dbeafe" : "#2d4a7a");
  return createSurfacePalette(frame, bg, polarity, selectedBg);
}

function pillStyle(part: PillPartLike, kind: ComposerControlPillKind): StyleInput | number {
  if (part.props.webComposer !== true) {
    if (part.focused) return part.frame.theme.highlight;
    switch (kind) {
      case "model": return { fg: 4, bold: true };
      case "effort": return { fg: 6 };
      case "interaction-mode": return { fg: 3, bold: true };
      case "runtime-mode": {
        const mode = normalizeComposerRuntimeMode(part.props.runtimeMode);
        if (mode === "full-access") return { fg: 1, bold: true };
        if (mode === "approval-required") return { fg: 3, bold: true };
        return { dim: true };
      }
      case "stash": return { fg: 5 };
      case "stop": return { fg: 1, bold: true };
      case "send": return { fg: 2, bold: true };
    }
  }
  const palette = pillSurfacePalette(part.frame);
  if (part.focused) return palette.selected;
  if (kind === "send" && part.props.canSend === false) return palette.muted;
  if (kind === "stop" && part.props.composerRunning === true && part.props.canStopRun !== true) return palette.muted;
  const colored = (fg: Color, bold = false) => part.frame.styles.style({ bg: palette.bg, fg, bold });
  switch (kind) {
    case "model": return colored(resolveTerminalPolarity() === "light" ? "#0969da" : "#58a6ff", true);
    case "effort": return colored(resolveTerminalPolarity() === "light" ? "#8250df" : "#d2a8ff");
    case "interaction-mode": return colored(resolveTerminalPolarity() === "light" ? "#9a6700" : "#d29922", true);
    case "runtime-mode": {
      const mode = normalizeComposerRuntimeMode(part.props.runtimeMode);
      if (mode === "full-access") return colored(resolveTerminalPolarity() === "light" ? "#cf222e" : "#f85149", true);
      if (mode === "approval-required") return colored(resolveTerminalPolarity() === "light" ? "#9a6700" : "#d29922", true);
      return palette.muted;
    }
    case "stash": return colored(resolveTerminalPolarity() === "light" ? "#8250df" : "#d2a8ff");
    case "stop": return colored(resolveTerminalPolarity() === "light" ? "#cf222e" : "#f85149", true);
    case "send": return colored(resolveTerminalPolarity() === "light" ? "#1a7f37" : "#3fb950", true);
  }
}

function drawPill(part: PillPartLike, kind: ComposerControlPillKind): void {
  const pill = part.api.pill(kind);
  if (!pill) return;
  const palette = pillSurfacePalette(part.frame);
  if (part.props.webComposer === true) paint(part.frame, part.rect, part.focused ? palette.selected : palette.base);
  text(
    part.frame,
    part.rect.x,
    part.rect.y,
    truncate(pill.label, part.rect.columns),
    pillStyle(part, kind),
    part.rect,
  );
  if (kind === "model") {
    const polarity = resolveTerminalPolarity();
    const inputs = createT3ElevatedSurfaceInputs(polarity);
    const focusedBg = inputs.popoverSelected.bg ?? palette.bg;
    const selected = part.api.selectedOption?.() ?? {
      provider: part.props.provider ?? "",
      providerLabel: part.props.provider ?? "",
      model: part.props.model ?? "",
      label: part.props.model ?? "",
    };
    // Only the web trigger reserves icon cells (`[` + 2 icon cells + 1 gap); other triggers never
    // draw outside their own rect.
    if (part.props.webComposer === true && part.rect.columns >= 5) {
      drawProviderIcon(
        part.frame,
        { x: part.rect.x + 1, y: part.rect.y, columns: 2, rows: 1 },
        selected,
        { polarity, surfaceBg: part.focused ? focusedBg : palette.bg },
      );
    }
  }
}

function activationKey(key: Key): boolean {
  return (
    key.event !== "release" &&
    key.alone &&
    !key.ctrl &&
    !key.alt &&
    (key.name === "enter" || ((key.name === "char" || key.base === "space") && key.text === " "))
  );
}

function beforeCluster(value: string, index: number): number {
  let at = 0;
  let previous = 0;
  while (at < index && at < value.length) {
    previous = at;
    at = clusterEnd(clusterAt(value, at));
  }
  return previous;
}

function pickerSurfaceStyle(frame: Frame): number {
  return frame.styles.style(createT3ElevatedSurfaceInputs(resolveTerminalPolarity()).popoverSurface);
}

function pickerSelectedStyle(frame: Frame): StyleInput {
  return createT3ElevatedSurfaceInputs(resolveTerminalPolarity()).popoverSelected;
}

function railItemValue(selection: ComposerModelPickerProviderSelection): string {
  return `provider:${selection}`;
}

function footerItemValue(kind: "effort" | "permissions" | "plan", value: string): string {
  return `footer:${kind}:${value}`;
}

/**
 * The compact composer controls ecosystem primitive: clickable/focusable model, effort, mode,
 * runtime, stash, stop, and send pills plus a floating provider/model picker. Colors deliberately
 * use the terminal's ANSI palette rather than fixed canvas colors, so they adapt to light and dark terminals.
 */
export const ComposerControlsBar = definePrimitive({
  name: "t3-composer-controls-bar",
  state: (context: PrimitiveContext<ComposerControlsBarProps>): ComposerControlsBarState => ({
    pickerOpen: controllable(
      context,
      "modelPickerOpen",
      (props) => props.modelPickerOpen,
      context.props().defaultModelPickerOpen ?? false,
      (props, value, details) => props.onModelPickerOpenChange?.(value, details),
    ),
    pickerQuery: "",
    pickerHighlighted: "",
    pickerOffset: 0,
    pickerManualScroll: false,
    pickerProviderManualScroll: false,
    pickerProviderSelection: "favorites",
    pickerProviderOffset: 0,
    pickerFocusArea: "models",
    pickerFavoriteOverrides: {},
  }),
  api: (context, state) => {
    const navigation = createListNavigation({ loop: true });

    function props(): ComposerControlsBarProps {
      return context.props();
    }

    function providerOptions(): readonly ComposerModelPickerOption[] {
      return (props().providerModels ?? []) as readonly ComposerModelPickerOption[];
    }

    function selectedOption(): ProviderModelOption | undefined {
      const options = providerOptions();
      const model = props().model;
      const provider = props().provider;
      return (
        options.find((option) => option.model === model && option.provider === provider) ??
        options.find((option) => option.model === model)
      );
    }

    function displayModel(): string {
      return selectedOption()?.label ?? props().model ?? "choose model";
    }

    function displayEffort(): string {
      return props().effort ?? "medium";
    }

    function defaultRuntimeMode(): ComposerRuntimeMode {
      return normalizeComposerRuntimeMode(props().defaultRuntimeMode);
    }

    function composerRunning(): boolean {
      return props().composerRunning === true || props().canStopRun === true;
    }

    function pill(kind: ComposerControlPillKind): ComposerControlPill | undefined {
      return pills().find((candidate) => candidate.kind === kind);
    }

    function pills(): ComposerControlPill[] {
      const runtimeMode = normalizeComposerRuntimeMode(props().runtimeMode);
      const interactionMode = props().interactionMode ?? "default";
      const unified = props().unifiedModelPicker === true;
      const web = props().webComposer === true;
      const modelText = web && unified ? `${displayModel()} · ${displayEffort()}` : displayModel();
      const modelLabel = web
        ? `[   ${modelText} ▾]`
        : unified
          ? `[${displayModel()} ▾] · ${displayEffort()}`
          : `[${displayModel()} ▾]`;
      const out: ComposerControlPill[] = [
        {
          kind: "model",
          label: modelLabel,
          priority: 90,
        },
        ...(unified ? [] : [{ kind: "effort" as const, label: `[effort: ${displayEffort()}]`, priority: 50 }]),
      ];
      if (web) {
        if (interactionMode === "plan") out.push({ kind: "interaction-mode", label: "[Plan]", priority: 80 });
        if (runtimeMode !== defaultRuntimeMode()) {
          out.push({ kind: "runtime-mode", label: `[${composerRuntimeModeLabel(runtimeMode)}]`, priority: 70 });
        }
      } else {
        out.push({ kind: "interaction-mode", label: `[${interactionMode}]`, priority: 80 });
        out.push({ kind: "runtime-mode", label: `[${composerRuntimeModeLegacyLabel(runtimeMode)}]`, priority: 70 });
      }
      const stashCount = props().stashCount ?? 0;
      if (stashCount > 0) out.push({ kind: "stash", label: `[stash: ${stashCount}]`, priority: 60 });
      if (props().canStopRun === true) out.push({ kind: "stop", label: web ? "[■ Stop]" : "[■ stop]", priority: 100 });
      else if (props().composerRunning === true) out.push({ kind: "stop", label: web ? "[Stopping…]" : "[stopping…]", priority: 100 });
      else if (web) out.push({ kind: "send", label: "[↑ Send]", priority: 100 });
      return out;
    }

    function favoriteKeys(): ReadonlySet<string> {
      const keys = new Set(composerFavoriteKeySet(props().favoriteModels, providerOptions()));
      for (const [key, favorite] of Object.entries(state.pickerFavoriteOverrides)) {
        if (favorite) keys.add(key);
        else keys.delete(key);
      }
      return keys;
    }

    function effectivePickerOptions(): ComposerModelPickerOption[] {
      const keys = favoriteKeys();
      return providerOptions().map((option) => {
        const favorite = keys.has(composerProviderModelKey(option.provider, option.model));
        if ((option.isFavorite === true) === favorite) return option;
        return { ...option, isFavorite: favorite };
      });
    }

    function pickerRailEntries(): ComposerProviderRailEntry[] {
      return deriveComposerProviderRailEntries(providerOptions());
    }

    function pickerOptions(): ProviderModelOption[] {
      if (props().webComposer !== true) {
        return rankComposerModelPickerOptions(effectivePickerOptions(), state.pickerQuery);
      }
      return filterComposerModelPickerOptions({
        options: effectivePickerOptions(),
        selectedProvider: state.pickerProviderSelection,
        query: state.pickerQuery,
        favoriteKeys: favoriteKeys(),
      });
    }

    function pickerGroups(): ProviderModelOptionGroup[] {
      const options = pickerOptions() as readonly ComposerModelPickerOption[];
      const searching = state.pickerQuery.trim().length > 0;
      if (!searching && state.pickerProviderSelection === "favorites") {
        return options.length === 0 ? [] : [{ provider: "favorites", providerLabel: "Favorites", options }];
      }
      if (!searching && options.some((option) => option.subProvider !== undefined)) {
        const groups = new Map<string, ComposerModelPickerOption[]>();
        for (const option of options) {
          const key = option.subProvider ?? "Models";
          const list = groups.get(key) ?? [];
          list.push(option);
          groups.set(key, list);
        }
        return [...groups.entries()].map(([key, values]) => ({
          provider: key,
          providerLabel: key,
          options: values,
        }));
      }
      return groupComposerModelPickerOptions(options, state.pickerQuery).map((group) => ({
        provider: group.provider ?? group.key,
        providerLabel: group.label,
        options: group.options,
      }));
    }

    function pickerRows(): PickerRow[] {
      const rows: PickerRow[] = [];
      for (const group of pickerGroups()) {
        rows.push({ kind: "header", key: `header:${group.provider}`, label: group.providerLabel });
        for (const option of group.options) {
          const value = encodePickerValue(option.provider, option.model);
          rows.push({ kind: "option", key: `option:${value}`, value, option });
        }
      }
      return rows;
    }

    function initialPickerHighlight(preferSelected = true): string {
      const options = pickerOptions();
      const provider = props().provider;
      const model = props().model;
      const exact = options.find((option) => option.provider === provider && option.model === model);
      const sameModel = options.find((option) => option.model === model);
      const selected = preferSelected ? (exact ?? sameModel ?? options[0]) : options[0];
      return selected ? encodePickerValue(selected.provider, selected.model) : "";
    }

    function currentPickerValue(): string {
      const values = pickerOptions().map((option) => encodePickerValue(option.provider, option.model));
      if (values.includes(state.pickerHighlighted)) return state.pickerHighlighted;
      return initialPickerHighlight();
    }

    function highlightedPickerOption(): ComposerModelPickerOption | undefined {
      const current = currentPickerValue();
      return (pickerOptions() as readonly ComposerModelPickerOption[]).find(
        (option) => encodePickerValue(option.provider, option.model) === current,
      );
    }

    function resetPickerState(): void {
      const selected = selectedOption();
      const entries = pickerRailEntries();
      const selectedRail = selected?.instanceId ?? selected?.provider;
      state.pickerQuery = "";
      state.pickerOffset = 0;
      state.pickerProviderOffset = 0;
      state.pickerManualScroll = false;
      state.pickerProviderManualScroll = false;
      state.pickerFocusArea = "models";
      state.pickerProviderSelection =
        selectedRail !== undefined && entries.some((entry) => entry.id === selectedRail)
          ? selectedRail
          : (entries[0]?.id ?? "favorites");
      state.pickerHighlighted = initialPickerHighlight();
    }

    function setPickerOpen(open: boolean, key: Key | null, frame?: Frame, coreId?: string): boolean {
      if (open) resetPickerState();
      const changed = state.pickerOpen.set(open, open ? "picker-open" : "picker-close", key);
      if (frame && coreId) {
        const composerField = frame.focusables
          .map((focusable) => focusable.id)
          .find((id) => id.endsWith("/field") && id.includes("composer") && !id.startsWith(`${coreId}/`));
        frame.focused = open ? `${coreId}/picker` : (composerField ?? `${coreId}/model-pill`);
      }
      return changed;
    }

    function isPickerOpen(): boolean {
      return state.pickerOpen.get();
    }

    function notifyProviderModel(provider: string, model: string): void {
      const selectProviderModel = props().onSelectProviderModel ?? props().onProviderModelSelect;
      if (selectProviderModel) {
        selectProviderModel(provider, model);
        return;
      }
      (props().onSelectModel ?? props().onModelChange)?.(model);
    }

    function selectPickerValue(value: string, key: Key | null, frame: Frame, coreId: string): boolean {
      const selected = decodePickerValue(value);
      if (!selected) return false;
      const option = providerOptions().find((candidate) => candidate.provider === selected.provider && candidate.model === selected.model);
      const railEntry = pickerRailEntries().find((entry) => entry.options.some((candidate) => candidate.provider === selected.provider && candidate.model === selected.model));
      const unavailable = option?.isUnavailable === true || option?.unavailableReason !== undefined || isUnavailableAuthStatus(option?.authStatus) || railEntry?.status === "setup" || railEntry?.status === "disabled";
      if (unavailable) {
        state.pickerFocusArea = "models";
        return true;
      }
      const alreadySelected = props().provider === selected.provider && props().model === selected.model;
      notifyProviderModel(selected.provider, selected.model);
      const supportsEffort = composerModelEffortOptions(option).length > 0;
      if (!alreadySelected && props().webComposer === true && supportsEffort) {
        state.pickerFocusArea = "effort";
        return true;
      }
      setPickerOpen(false, key, frame, coreId);
      return true;
    }

    function setEffort(effort: string): void {
      (props().onSetEffort ?? props().onEffortChange)?.(effort);
    }

    function setRuntimeMode(mode: ComposerRuntimeMode): void {
      (props().onSetRuntimeMode ?? props().onRuntimeModeChange)?.(mode);
    }

    function setInteractionMode(mode: ComposerInteractionMode): void {
      (props().onSetInteractionMode ?? props().onInteractionModeChange)?.(mode);
    }

    function restoreComposerFocus(frame: Frame, coreId: string): void {
      const composerField = frame.focusables
        .map((focusable) => focusable.id)
        .find((id) => id.endsWith("/field") && id.includes("composer") && !id.startsWith(`${coreId}/`));
      if (composerField) frame.focused = composerField;
    }

    function activatePill(kind: ComposerControlPillKind, key: Key | null, coreId: string, frame: Frame): void {
      switch (kind) {
        case "model":
          setPickerOpen(!isPickerOpen(), key, frame, coreId);
          return;
        case "effort":
          setEffort(cycleComposerEffort(displayEffort()));
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
        case "interaction-mode":
          setInteractionMode(toggleComposerInteractionMode(props().interactionMode ?? "default"));
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
        case "runtime-mode":
          setRuntimeMode(cycleComposerRuntimeMode(normalizeComposerRuntimeMode(props().runtimeMode)));
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
        case "stash":
          (props().onPopStash ?? props().onRestoreStash)?.();
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
        case "stop":
          if (props().composerRunning === true && props().canStopRun !== true) {
            if (key?.mouse) restoreComposerFocus(frame, coreId);
            return;
          }
          (props().onStopRun ?? props().onStopActiveRun)?.();
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
        case "send":
          if (props().canSend === false) {
            if (key?.mouse) restoreComposerFocus(frame, coreId);
            return;
          }
          props().onSend?.();
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
      }
    }

    function selectPickerProvider(selection: ComposerModelPickerProviderSelection): void {
      state.pickerProviderSelection = selection;
      state.pickerFocusArea = "models";
      state.pickerOffset = 0;
      state.pickerManualScroll = false;
      state.pickerHighlighted = initialPickerHighlight(false);
    }

    function movePickerProvider(direction: 1 | -1): void {
      const next = adjacentComposerModelPickerProvider({
        entries: pickerRailEntries(),
        selected: state.pickerProviderSelection,
        direction,
        includeFavorites: true,
      });
      state.pickerProviderSelection = next;
      state.pickerOffset = 0;
      state.pickerManualScroll = false;
      state.pickerProviderManualScroll = false;
      state.pickerHighlighted = initialPickerHighlight(false);
    }

    function movePickerFocus(direction: 1 | -1): void {
      const index = PICKER_FOCUS_ORDER.indexOf(state.pickerFocusArea);
      const next = (index + direction + PICKER_FOCUS_ORDER.length) % PICKER_FOCUS_ORDER.length;
      state.pickerFocusArea = PICKER_FOCUS_ORDER[next] ?? "models";
    }

    function adjustFooterControl(area: ComposerPickerFocusArea, direction: 1 | -1): boolean {
      if (area === "effort") {
        setEffort(cycleModelEffort(highlightedPickerOption() ?? selectedOption(), displayEffort(), direction));
        return true;
      }
      if (area === "permissions") {
        setRuntimeMode(cycleComposerRuntimeMode(normalizeComposerRuntimeMode(props().runtimeMode), direction));
        return true;
      }
      if (area === "plan") {
        setInteractionMode(toggleComposerInteractionMode(props().interactionMode ?? "default"));
        return true;
      }
      return false;
    }

    function activatePickerFocus(frame: Frame, coreId: string, key: Key): boolean {
      if (state.pickerFocusArea === "providers") {
        state.pickerFocusArea = "models";
        return true;
      }
      if (state.pickerFocusArea === "models") {
        const current = currentPickerValue();
        return current.length > 0 && selectPickerValue(current, key, frame, coreId);
      }
      return adjustFooterControl(state.pickerFocusArea, 1);
    }

    function moveFooterFocus(direction: 1 | -1): boolean {
      const order: readonly ComposerPickerFocusArea[] = ["effort", "permissions", "plan"];
      const index = order.indexOf(state.pickerFocusArea);
      if (index < 0) return false;
      const next = index + direction;
      if (next < 0) {
        state.pickerFocusArea = "models";
        return true;
      }
      if (next >= order.length) return true;
      state.pickerFocusArea = order[next] ?? "plan";
      return true;
    }

    function togglePickerFavorite(value: string): boolean {
      const selected = decodePickerValue(value);
      if (!selected) return false;
      const key = composerProviderModelKey(selected.provider, selected.model);
      const favorited = !favoriteKeys().has(key);
      state.pickerFavoriteOverrides[key] = favorited;
      props().onToggleModelFavorite?.(selected.provider, selected.model);
      return true;
    }

    function activateFooterItem(value: string): boolean {
      const [, kind, ...rest] = value.split(":");
      const itemValue = rest.join(":");
      if (kind === "effort") {
        setEffort(itemValue);
        state.pickerFocusArea = "effort";
        return true;
      }
      if (kind === "permissions" && (COMPOSER_RUNTIME_MODE_ORDER as readonly string[]).includes(itemValue)) {
        setRuntimeMode(itemValue as ComposerRuntimeMode);
        state.pickerFocusArea = "permissions";
        return true;
      }
      if (kind === "plan") {
        setInteractionMode(itemValue === "on" ? "plan" : "default");
        state.pickerFocusArea = "plan";
        return true;
      }
      return false;
    }

    /** Replaces the search query and snaps the model list back to its first match. */
    function setPickerQuery(query: string): void {
      state.pickerQuery = query;
      state.pickerFocusArea = "models";
      state.pickerHighlighted = initialPickerHighlight(false);
      state.pickerOffset = 0;
      state.pickerManualScroll = false;
    }

    function editPickerQuery(key: Key): boolean {
      if (key.name === "paste") {
        setPickerQuery(state.pickerQuery + key.text.replace(/[\r\n]+/g, " "));
        return true;
      }
      if (key.name === "backspace") {
        if (state.pickerQuery.length === 0) return false;
        setPickerQuery(state.pickerQuery.slice(0, beforeCluster(state.pickerQuery, state.pickerQuery.length)));
        return true;
      }
      if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "u") {
        setPickerQuery("");
        return true;
      }
      if (key.name === "char" && !key.ctrl && !key.alt) {
        setPickerQuery(state.pickerQuery + key.text);
        return true;
      }
      return false;
    }

    function handlePickerKey(key: Key, frame: Frame, coreId: string): boolean {
      if (key.event === "release") return false;
      if (key.name === "escape") {
        setPickerOpen(false, key, frame, coreId);
        return true;
      }
      if (
        props().webComposer !== true &&
        (key.name === "left" || key.name === "right" || key.name === "tab") &&
        !key.ctrl &&
        !key.alt
      ) {
        const direction = key.name === "left" || (key.name === "tab" && key.shift) ? -1 : 1;
        setEffort(cycleModelEffort(highlightedPickerOption() ?? selectedOption(), displayEffort(), direction));
        return true;
      }
      if (key.name === "tab" && !key.ctrl && !key.alt) {
        if (state.pickerFocusArea === "providers") state.pickerFocusArea = "models";
        else if (state.pickerFocusArea === "models") state.pickerFocusArea = "providers";
        else movePickerFocus(key.shift ? -1 : 1);
        return true;
      }
      if ((key.name === "left" || key.name === "right") && !key.ctrl && !key.alt) {
        const direction = key.name === "left" ? -1 : 1;
        if (state.pickerFocusArea === "providers") {
          if (direction === 1) state.pickerFocusArea = "models";
          return true;
        }
        if (state.pickerFocusArea === "models") {
          state.pickerFocusArea = direction === -1 ? "providers" : "effort";
          return true;
        }
        return adjustFooterControl(state.pickerFocusArea, direction);
      }
      if ((key.name === "up" || key.name === "down") && !key.ctrl && !key.alt) {
        const direction = key.name === "up" ? -1 : 1;
        if (state.pickerFocusArea === "providers") {
          movePickerProvider(direction);
          return true;
        }
        if (state.pickerFocusArea !== "models") return moveFooterFocus(direction);
      }
      if (state.pickerFocusArea === "models") {
        const options = pickerOptions();
        const values = options.map((option) => encodePickerValue(option.provider, option.model));
        const current = currentPickerValue();
        const moved = navigation.moveIndex(values.length, values.indexOf(current), key);
        if (moved !== null) {
          state.pickerHighlighted = values[moved] ?? "";
          state.pickerManualScroll = false;
          return true;
        }
      }
      if (key.name === "enter" && key.alone) return activatePickerFocus(frame, coreId, key);
      return editPickerQuery(key);
    }

    return {
      pills,
      pill,
      selectedOption,
      providerOptions,
      pickerGroups,
      pickerOptions,
      pickerRows,
      pickerRailEntries,
      favoriteKeys,
      currentPickerValue,
      highlightedPickerOption,
      isPickerOpen,
      setPickerOpen,
      activatePill,
      selectPickerValue,
      selectPickerProvider,
      togglePickerFavorite,
      activateFooterItem,
      setPickerQuery,
      handlePickerKey,
    };
  },
  agent: (root) => ({
    state: {
      model: root.props.model ?? "",
      provider: root.props.provider ?? "",
      effort: root.props.effort ?? "medium",
      interactionMode: root.props.interactionMode ?? "default",
      runtimeMode: normalizeComposerRuntimeMode(root.props.runtimeMode),
      stashCount: root.props.stashCount ?? 0,
      modelPickerOpen: root.api.isPickerOpen(),
    },
    items: root.api.providerOptions().map((option) => ({
      value: encodePickerValue(option.provider, option.model),
      label: `${option.providerLabel} ${option.label}`,
    })),
    actions: {
      openModelPicker: () => (root.api.setPickerOpen(true, null) ? "" : "already open"),
      closeModelPicker: () => (root.api.setPickerOpen(false, null) ? "" : "already closed"),
      cycleEffort: () => {
        root.api.activatePill("effort", null, root.core.id, root.frame);
        return "";
      },
      toggleInteractionMode: () => {
        root.api.activatePill("interaction-mode", null, root.core.id, root.frame);
        return "";
      },
      cycleRuntimeMode: () => {
        root.api.activatePill("runtime-mode", null, root.core.id, root.frame);
        return "";
      },
      stopRun: () => {
        root.api.activatePill("stop", null, root.core.id, root.frame);
        return "";
      },
      send: () => {
        root.api.activatePill("send", null, root.core.id, root.frame);
        return "";
      },
    },
  }),
  slots: (slot, Root) => {
    const makePill = (kind: ComposerControlPillKind) => ({
      focusable: true,
      keys: (key: Key, part: PillPartLike) => {
        if (!activationKey(key)) return false;
        part.api.activatePill(kind, key, part.core.id, part.frame);
        return true;
      },
      press: (part: PillPartLike, key: Key | null) => {
        part.api.activatePill(kind, key, part.core.id, part.frame);
      },
      draw: (part: PillPartLike) => drawPill(part, kind),
    });

    const ModelPill = slot("model-pill", makePill("model"));
    const EffortPill = slot("effort-pill", makePill("effort"));
    const InteractionModePill = slot("interaction-mode-pill", makePill("interaction-mode"));
    const RuntimeModePill = slot("runtime-mode-pill", makePill("runtime-mode"));
    const StashPill = slot("stash-pill", makePill("stash"));
    const StopPill = slot("stop-pill", makePill("stop"));
    const SendPill = slot("send-pill", makePill("send"));

    const PickerBackdrop = slot("picker-backdrop", {
      trap: true,
      keys: (key, part) => {
        if (key.name !== "escape") return false;
        part.api.setPickerOpen(false, key, part.frame, part.core.id);
        return true;
      },
      mouse: (key, part) => {
        if (key.mouse?.action === "press" && key.mouse.button === "left") {
          part.api.setPickerOpen(false, key, part.frame, part.core.id);
          return true;
        }
        return false;
      },
    });

    const Picker = slot("picker", {
      focusable: true,
      trap: true,
      keys: (key, picker) => picker.api.handlePickerKey(key, picker.frame, picker.core.id),
      mouse: (key, picker) => {
        const mouse = key.mouse;
        if (mouse?.action !== "scroll-up" && mouse?.action !== "scroll-down") return false;
        const innerX = picker.rect.x + 1;
        const innerY = picker.rect.y + 1;
        const innerColumns = Math.max(1, picker.rect.columns - 2);
        const innerRows = Math.max(1, picker.rect.rows - 2);
        const footerRows = innerRows >= 11 ? 4 : 0;
        const listY = innerY + 2;
        const visibleRows = Math.max(1, innerRows - 2 - footerRows);
        if (mouse.y < listY || mouse.y >= listY + visibleRows) return true;
        const direction = mouse.action === "scroll-down" ? 1 : -1;
        const railColumns = Math.min(22, Math.max(16, Math.floor(innerColumns * 0.28)));
        if (mouse.x < innerX + railColumns) {
          const count = picker.api.pickerRailEntries().length + 1;
          picker.state.pickerProviderOffset = Math.max(0, Math.min(Math.max(0, count - visibleRows), picker.state.pickerProviderOffset + direction));
          picker.state.pickerProviderManualScroll = true;
        } else {
          const count = picker.api.pickerRows().length;
          picker.state.pickerOffset = Math.max(0, Math.min(Math.max(0, count - visibleRows), picker.state.pickerOffset + direction));
          picker.state.pickerManualScroll = true;
        }
        return true;
      },
      draw: (picker) => {
        const { frame, rect } = picker;
        if (rect.columns < 24 || rect.rows < 7) return;
        const popover = surfacePalette(frame, false);
        const selectedSurface = surfacePalette(frame, true);
        paintModelPickerSurface(frame, rect, popover.base);
        const inner = drawBox(frame.cells, rect, {
          border: "rounded",
          style: popover.border,
          title: " Provider / Model ",
          titleStyle: popover.bold,
        });
        if (inner.columns < 20 || inner.rows < 5) return;
        PickerCloseButton(picker, { x: rect.x + rect.columns - 4, y: rect.y, columns: 3, rows: 1 }, (item) => {
          text(item.frame, item.rect.x + 1, item.rect.y, "×", popover.muted, item.rect);
        }, { value: "close", label: "Close model picker" });

        const railColumns = Math.min(22, Math.max(16, Math.floor(inner.columns * 0.28)));
        const rightX = inner.x + railColumns + 1;
        const rightColumns = Math.max(1, inner.columns - railColumns - 1);
        // Docked controls need room for a usable list above them; short pickers drop them instead of the list.
        const footerRows = inner.rows >= 11 ? 3 : 0;
        const contentRows = Math.max(2, inner.rows - footerRows - 1);
        const separatorY = inner.y + contentRows;
        const footerY = separatorY + 1;
        const listY = inner.y + 2;
        const listRows = Math.max(1, contentRows - 2);
        const favoriteKeys = picker.api.favoriteKeys();

        text(frame, inner.x, inner.y, "Providers", popover.bold, {
          x: inner.x,
          y: inner.y,
          columns: railColumns,
          rows: 1,
        });
        for (let row = 0; row < contentRows; row += 1) {
          text(frame, inner.x + railColumns, inner.y + row, "│", popover.rule, inner);
        }

        const query = picker.state.pickerQuery;
        text(frame, rightX, inner.y, "/", popover.accent, {
          x: rightX,
          y: inner.y,
          columns: rightColumns,
          rows: 1,
        });
        // Reserve the match count first so the query and its [×] button can never run under it.
        const matchCount = `${picker.api.pickerOptions().length} / ${picker.api.providerOptions().length} models`;
        const countWidth = widthOf(matchCount);
        const searchColumns = Math.max(0, rightColumns - 2);
        const countReserved = searchColumns > countWidth + 8 ? countWidth + 1 : 0;
        const queryRect: Rect = { x: rightX + 2, y: inner.y, columns: Math.max(0, searchColumns - countReserved), rows: 1 };
        const clearColumns = query ? 4 : 0;
        const queryColumns = Math.max(0, queryRect.columns - clearColumns);
        if (query) {
          text(frame, queryRect.x, queryRect.y, truncate(query, queryColumns), popover.text, queryRect);
        } else {
          text(frame, queryRect.x, queryRect.y, picker.props.webComposer === true ? "Search models..." : "filter provider or model…", popover.muted, queryRect);
        }
        PickerSearch(picker, { x: rightX, y: inner.y, columns: Math.max(0, rightColumns - countReserved), rows: 1 }, null, { value: "search", label: "Search models" });
        if (query && queryColumns > 0) {
          const clearX = queryRect.x + Math.min(widthOf(query), queryColumns) + 1;
          if (clearX + 3 <= queryRect.x + queryRect.columns) {
            PickerSearchClear(picker, { x: clearX, y: queryRect.y, columns: 3, rows: 1 }, (item) => {
              text(item.frame, item.rect.x, item.rect.y, "[×]", popover.accent, item.rect);
            }, { value: "clear", label: "Clear model search" });
          }
        }
        if (countReserved > 0) {
          text(frame, rightX + rightColumns - countWidth, inner.y, matchCount, popover.muted, {
            x: rightX,
            y: inner.y,
            columns: rightColumns,
            rows: 1,
          });
        }
        if (picker.focused && picker.state.pickerFocusArea === "models" && queryRect.columns > 0) {
          frame.cursor = {
            x: queryRect.x + Math.min(widthOf(query), Math.max(0, queryColumns - 1)),
            y: queryRect.y,
          };
        }
        text(frame, rightX, inner.y + 1, "─".repeat(rightColumns), popover.rule, {
          x: rightX,
          y: inner.y + 1,
          columns: rightColumns,
          rows: 1,
        });

        const railRows = [
          { selection: "favorites" as const, label: "Favorites", entry: null },
          ...picker.api.pickerRailEntries().map((entry) => ({
            selection: entry.id as ComposerModelPickerProviderSelection,
            label: entry.label,
            entry,
          })),
        ];
        const selectedRailIndex = railRows.findIndex((row) => row.selection === picker.state.pickerProviderSelection);
        const railOffset = picker.state.pickerProviderManualScroll
          ? Math.max(0, Math.min(Math.max(0, railRows.length - listRows), picker.state.pickerProviderOffset))
          : scrollIntoView(
              picker.state.pickerProviderOffset,
              Math.max(0, selectedRailIndex),
              listRows,
              railRows.length,
            );
        picker.state.pickerProviderOffset = railOffset;
        for (let rowIndex = 0; rowIndex < listRows; rowIndex += 1) {
          const railRow = railRows[railOffset + rowIndex];
          if (!railRow) break;
          const y = listY + rowIndex;
          const rowRect: Rect = { x: inner.x, y, columns: railColumns - 1, rows: 1 };
          const value = railItemValue(railRow.selection);
          PickerRailItem(
            picker,
            rowRect,
            (item) => {
              const selected = railRow.selection === picker.state.pickerProviderSelection;
              const focused = selected && picker.state.pickerFocusArea === "providers";
              // Every glyph on a focused row uses the selected surface's palette: no popover-bg cutouts.
              const rowSurface = focused ? selectedSurface : popover;
              if (focused || selected) paint(item.frame, rowRect, rowSurface.base);
              const labelStyle = focused
                ? selectedSurface.bold
                : selected
                  ? popover.accent
                  : railRow.entry?.status === "ready"
                    ? popover.text
                    : popover.muted;
              if (railRow.entry === null) {
                text(item.frame, rowRect.x, y, "★", selected ? rowSurface.warning : rowSurface.muted, rowRect);
                text(item.frame, rowRect.x + 2, y, truncate(railRow.label, Math.max(0, rowRect.columns - 2)), labelStyle, rowRect);
              } else {
                const iconWidth = drawProviderIcon(
                  item.frame,
                  { x: rowRect.x, y, columns: 2, rows: 1 },
                  {
                    driver: railRow.entry.driver,
                    acpRegistryAgentId: railRow.entry.acpRegistryAgentId,
                    iconUrl: railRow.entry.iconUrl,
                    accentColor: railRow.entry.accentColor,
                    provider: railRow.entry.provider,
                    instanceId: railRow.entry.id,
                    label: railRow.entry.label,
                  },
                  {
                    polarity: resolveTerminalPolarity(),
                    surfaceBg: focused ? selectedSurface.bg : popover.bg,
                  },
                );
                text(
                  item.frame,
                  rowRect.x + iconWidth + 1,
                  y,
                  truncate(railRow.label, Math.max(0, rowRect.columns - iconWidth - 3)),
                  labelStyle,
                  rowRect,
                );
                const statusStyle = railRow.entry.status === "ready" ? rowSurface.success : railRow.entry.status === "setup" ? rowSurface.warning : rowSurface.muted;
                text(item.frame, rowRect.x + rowRect.columns - 1, y, "●", statusStyle, rowRect);
              }
            },
            { value, label: railRow.label },
          );
        }

        const rows = picker.api.pickerRows();
        // A scrollable list reserves its rightmost column for ▲/▼, so they never cover ★/☆ or a selected row.
        const listScrollable = rows.length > listRows;
        const listRect: Rect = { x: rightX, y: listY, columns: Math.max(1, rightColumns - (listScrollable ? 1 : 0)), rows: listRows };
        if (rows.length === 0) {
          text(
            frame,
            listRect.x + 1,
            listRect.y,
            picker.state.pickerProviderSelection === "favorites" && !query ? "No favorites yet" : "No models found",
            popover.muted,
            listRect,
          );
        } else {
          const current = picker.api.currentPickerValue();
          const highlightedRow = rows.findIndex((row) => row.kind === "option" && row.value === current);
          const offset = picker.state.pickerManualScroll
            ? Math.max(0, Math.min(Math.max(0, rows.length - listRect.rows), picker.state.pickerOffset))
            : scrollIntoView(
                picker.state.pickerOffset,
                Math.max(0, highlightedRow),
                listRect.rows,
                rows.length,
              );
          picker.state.pickerOffset = offset;
          for (let rowIndex = 0; rowIndex < listRect.rows; rowIndex += 1) {
            const row = rows[offset + rowIndex];
            if (!row) break;
            const y = listRect.y + rowIndex;
            const rowRect: Rect = { x: listRect.x, y, columns: listRect.columns, rows: 1 };
            if (row.kind === "header") {
              text(frame, rowRect.x, y, truncate(row.label, rowRect.columns), popover.bold, rowRect);
              continue;
            }
            PickerItem(
              picker,
              rowRect,
              (item) => {
                const active = item.value === current;
                const selected =
                  item.props.model === row.option.model &&
                  (item.props.provider === undefined || item.props.provider === row.option.provider);
                const favorite = favoriteKeys.has(composerProviderModelKey(row.option.provider, row.option.model));
                const unavailable = row.option.isUnavailable === true || row.option.unavailableReason !== undefined || isUnavailableAuthStatus(row.option.authStatus);
                const style = active || selected
                  ? selectedSurface.text
                  : unavailable
                    ? popover.muted
                    : popover.text;
                if (active || selected) paint(item.frame, rowRect, selectedSurface.base);
                const markerStyle = active || selected ? selectedSurface.accent : popover.muted;
                text(item.frame, rowRect.x, y, selected ? "✓" : " ", markerStyle, rowRect);
                const badges = composerModelPickerBadges(row.option as ComposerModelPickerOption);
                const detail = badges.join(" ");
                const starX = rowRect.x + rowRect.columns - 1;
                const detailWidth = Math.min(widthOf(detail), Math.max(0, rowRect.columns - 12));
                const iconLayout = drawIconWithGap(
                  item.frame,
                  { x: rowRect.x + 1, y, columns: Math.min(4, rowRect.columns - 1), rows: 1 },
                  (iconRect, polarity, surfaceBg) => drawProviderIcon(item.frame, iconRect, row.option, {
                    polarity,
                    ...(surfaceBg === undefined ? {} : { surfaceBg }),
                  }),
                  {
                    polarity: resolveTerminalPolarity(),
                    surfaceBg: active || selected ? selectedSurface.bg : popover.bg,
                  },
                );
                const labelX = iconLayout.textX;
                const labelColumns = Math.max(0, rowRect.x + rowRect.columns - labelX - detailWidth - 2);
                drawMatches(
                  item.frame,
                  labelX,
                  y,
                  truncate(row.option.label, labelColumns),
                  query,
                  style,
                  rowRect,
                  active || selected ? selectedSurface.match : popover.match,
                );
                if (detailWidth > 0) {
                  const shown = truncate(detail, detailWidth);
                  text(
                    item.frame,
                    starX - widthOf(shown) - 1,
                    y,
                    shown,
                    active || selected ? selectedSurface.muted : popover.muted,
                    rowRect,
                  );
                }
                text(
                  item.frame,
                  starX,
                  y,
                  favorite ? "★" : "☆",
                  favorite ? (active || selected ? selectedSurface.warning : popover.warning) : (active || selected ? selectedSurface.muted : popover.muted),
                  rowRect,
                );
              },
              { value: row.value, label: `${row.option.providerLabel} ${row.option.label}` },
            );
          }
        }

        if (picker.state.pickerProviderOffset > 0) {
          text(frame, inner.x + railColumns - 1, listY, "▲", popover.accent, inner);
        }
        if (picker.state.pickerProviderOffset + listRows < railRows.length) {
          text(frame, inner.x + railColumns - 1, listY + listRows - 1, "▼", popover.accent, inner);
        }
        if (listScrollable) {
          const scrollX = rightX + rightColumns - 1;
          if (picker.state.pickerOffset > 0) text(frame, scrollX, listY, "▲", popover.accent, inner);
          if (picker.state.pickerOffset + listRows < rows.length) {
            text(frame, scrollX, listY + listRows - 1, "▼", popover.accent, inner);
          }
        }
        text(frame, inner.x, separatorY, "─".repeat(inner.columns), popover.rule, inner);
        const highlighted = picker.api.highlightedPickerOption() ?? (picker.api.providerOptions().find((option) => option.model === picker.props.model) as ComposerModelPickerOption | undefined);
        const effortLevels = composerModelEffortOptions(highlighted).length > 0
          ? composerModelEffortOptions(highlighted)
          : COMPOSER_EFFORT_LEVELS;
        const footerDefinitions = [
          {
            area: "effort" as const,
            label: "Effort",
            values: effortLevels.map((level) => ({ value: level, label: level, active: level === (picker.props.effort ?? "medium") })),
          },
          {
            area: "permissions" as const,
            label: "Permissions",
            values: COMPOSER_RUNTIME_MODE_ORDER.map((mode) => ({
              value: mode,
              label: composerRuntimeModeSegmentLabel(mode),
              active: mode === normalizeComposerRuntimeMode(picker.props.runtimeMode),
            })),
          },
          {
            area: "plan" as const,
            label: "Plan mode",
            values: [
              { value: "off", label: "off", active: (picker.props.interactionMode ?? "default") !== "plan" },
              { value: "on", label: "on", active: (picker.props.interactionMode ?? "default") === "plan" },
            ],
          },
        ];
        const visibleFooter = footerDefinitions.slice(Math.max(0, footerDefinitions.length - footerRows));
        for (let footerIndex = 0; footerIndex < visibleFooter.length; footerIndex += 1) {
          const definition = visibleFooter[footerIndex];
          if (!definition) continue;
          const y = footerY + footerIndex;
          if (y >= inner.y + inner.rows) break;
          const rowRect: Rect = { x: inner.x, y, columns: inner.columns, rows: 1 };
          const focused = picker.state.pickerFocusArea === definition.area;
          // A focused row is one solid selected band (label gutter and segment gaps included).
          if (focused) paint(frame, rowRect, selectedSurface.base);
          text(frame, rowRect.x, y, definition.label, focused ? selectedSurface.bold : popover.muted, rowRect);
          const segmentsX = rowRect.x + 12;
          const segmentsColumns = Math.max(0, rowRect.columns - 12);
          const segmentWidth = Math.max(1, Math.floor(segmentsColumns / definition.values.length));
          for (let index = 0; index < definition.values.length; index += 1) {
            const segment = definition.values[index];
            if (!segment) continue;
            const x = segmentsX + index * segmentWidth;
            const columns = index === definition.values.length - 1
              ? Math.max(0, rowRect.x + rowRect.columns - x)
              : segmentWidth - 1;
            if (columns <= 0) continue;
            const segmentRect: Rect = { x, y, columns, rows: 1 };
            PickerFooterButton(
              picker,
              segmentRect,
              (item) => {
                const surface = focused ? selectedSurface : popover;
                // The active option is always bracketed and bold/colored; inactive ones stay muted but readable.
                const label = truncate(segment.label, Math.max(0, segmentRect.columns - 2));
                const value = segment.active ? `[${label}]` : label;
                const padding = Math.max(0, Math.floor((segmentRect.columns - widthOf(value)) / 2));
                const style = segment.active
                  ? focused
                    ? selectedSurface.bold
                    : definition.area === "permissions" && segment.value === "full-access"
                      ? popover.danger
                      : popover.accent
                  : surface.muted;
                text(item.frame, segmentRect.x + padding, y, value, style, segmentRect);
              },
              { value: footerItemValue(definition.area, segment.value), label: segment.label },
            );
          }
        }
      },
    });

    const PickerRailItem = slot("picker-rail-item", {
      mouse: (key, item) => {
        const mouse = key.mouse;
        if (mouse?.action !== "scroll-up" && mouse?.action !== "scroll-down") return false;
        const direction = mouse.action === "scroll-down" ? 1 : -1;
        const count = item.api.pickerRailEntries().length + 1;
        item.state.pickerProviderOffset = Math.max(0, Math.min(Math.max(0, count - 1), item.state.pickerProviderOffset + direction));
        item.state.pickerProviderManualScroll = true;
        return true;
      },
      press: (item) => {
        item.api.selectPickerProvider(item.value.slice("provider:".length) as ComposerModelPickerProviderSelection);
      },
    });

    const PickerItem = slot("picker-item", {
      mouse: (key, item) => {
        const mouse = key.mouse;
        if (mouse?.action === "scroll-up" || mouse?.action === "scroll-down") {
          const direction = mouse.action === "scroll-down" ? 1 : -1;
          const count = item.api.pickerRows().length;
          item.state.pickerOffset = Math.max(0, Math.min(Math.max(0, count - 1), item.state.pickerOffset + direction));
          item.state.pickerManualScroll = true;
          return true;
        }
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        if (mouse.x < item.rect.x + item.rect.columns - 2) return false;
        return item.api.togglePickerFavorite(item.value);
      },
      press: (item, key) => {
        item.api.selectPickerValue(item.value, key, item.frame, item.core.id);
      },
    });

    // The wheel over a header/footer control must not fall through to the picker's synthesized arrow keys.
    const swallowWheel = (key: Key): boolean => {
      const action = key.mouse?.action;
      return action === "scroll-up" || action === "scroll-down" || action === "scroll-left" || action === "scroll-right";
    };

    const PickerFooterButton = slot("picker-footer-button", {
      mouse: (key) => swallowWheel(key),
      press: (item) => {
        item.api.activateFooterItem(item.value);
      },
    });

    const PickerSearch = slot("picker-search", {
      mouse: (key) => swallowWheel(key),
      press: (item) => {
        item.state.pickerFocusArea = "models";
      },
    });

    const PickerSearchClear = slot("picker-search-clear", {
      mouse: (key) => swallowWheel(key),
      press: (item) => {
        item.api.setPickerQuery("");
      },
    });

    const PickerCloseButton = slot("picker-close-button", {
      mouse: (key) => swallowWheel(key),
      press: (item, key) => {
        item.api.setPickerOpen(false, key, item.frame, item.core.id);
      },
    });

    return {
      Root,
      ModelPill,
      EffortPill,
      InteractionModePill,
      RuntimeModePill,
      StashPill,
      StopPill,
      SendPill,
      PickerBackdrop,
      Picker,
      PickerRailItem,
      PickerItem,
      PickerFooterButton,
      PickerSearch,
      PickerSearchClear,
      PickerCloseButton,
    };
  },
});

function fallbackProviderModels(state: TuiAppState): readonly ProviderModelOption[] {
  if (state.settings.providerModels && state.settings.providerModels.length > 0) {
    return state.settings.providerModels;
  }
  const provider = state.settings.defaultProvider ?? "default";
  return state.settings.availableModels.map((model) => ({
    provider,
    providerLabel: provider === "default" ? "Default" : provider,
    model,
    label: model,
  }));
}

export interface RenderComposerControlsBarOptions {
  readonly id?: string;
  readonly providerModels?: readonly ProviderModelOption[];
  readonly maxPickerRows?: number;
  readonly modelPickerOpen?: boolean;
  readonly defaultModelPickerOpen?: boolean;
  readonly onModelPickerOpenChange?: (open: boolean, details: ChangeDetails) => void;
  readonly stashCount?: number;
  readonly stashStore?: ComposerStashStore;
  readonly stashThreadId?: string;
  /** Called with the popped entry. Defaults to putting its text back into the composer draft. */
  readonly onRestoreStash?: (entry: ComposerStashEntry) => void;
  /** Escape hatch for hosts that manage stash popping themselves. */
  readonly onPopStash?: () => void;
  readonly onSend?: () => void;
  readonly webComposer?: boolean;
  readonly favoriteModels?: readonly ComposerModelFavoriteRef[];
  readonly onToggleModelFavorite?: (provider: string, model: string) => void;
  readonly popoverAnchorRect?: Rect;
  readonly deferPopover?: boolean;
}

interface PendingComposerPopover {
  readonly id: string;
  readonly render: () => void;
}

interface PendingComposerPopovers {
  readonly generation: number;
  readonly byId: Map<string, PendingComposerPopover>;
}

const pendingComposerPopovers = new WeakMap<Frame, PendingComposerPopovers>();

/**
 * Queues a popover to draw after sidebars and detail panes. A repeated `id` replaces its earlier
 * entry, and entries from an earlier frame generation are dropped, so an undrained queue never leaks closures.
 */
export function deferComposerPopover(frame: Frame, popover: PendingComposerPopover): void {
  let pending = pendingComposerPopovers.get(frame);
  if (!pending || pending.generation !== frame.generation) {
    pending = { generation: frame.generation, byId: new Map() };
    pendingComposerPopovers.set(frame, pending);
  }
  pending.byId.set(popover.id, popover);
}

/** Renders floating composer popovers captured earlier in the frame, after sidebars and detail panes. */
export function renderPendingComposerPopover(frame: Frame): void {
  const pending = pendingComposerPopovers.get(frame);
  if (!pending) return;
  pendingComposerPopovers.delete(frame);
  if (pending.generation !== frame.generation) return;
  for (const popover of pending.byId.values()) popover.render();
}

function composerFavoriteModels(state: TuiAppState): readonly ComposerModelFavoriteRef[] {
  const serverFavorites = serverSettingsOf(state).favorites;
  const clientFavorites = clientSettingsOf(state).favorites;
  const favorites = serverFavorites ?? clientFavorites ?? [];
  return favorites.map((favorite) => ({ provider: String(favorite.provider), model: favorite.model }));
}

function toggleComposerFavorite(
  state: TuiAppState,
  actions: TuiAppActions,
  provider: string,
  model: string,
): void {
  const favorites = composerFavoriteModels(state);
  const key = composerProviderModelKey(provider, model);
  const favorited = favorites.some((favorite) => composerProviderModelKey(favorite.provider, favorite.model) === key);
  if (state.serverConfig != null) {
    updateServerSettings(actions, {
      setModelFavorites: [{ provider, model, favorite: !favorited }],
    }, settingsEnvironmentId(state));
    return;
  }
  updateClientSettings(actions, {
    favorites: toggleComposerModelFavorite(favorites, provider, model),
  });
}

/**
 * One-line integration helper for `app.ts`: render the controls bar for the current app state and
 * wire every pill to the corresponding optional `TuiAppActions` method.
 */
export function renderComposerControlsBar(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  extra: RenderComposerControlsBarOptions = {},
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  const controls = state.composerControls;
  const providerModels = extra.providerModels ?? fallbackProviderModels(state);
  const model = controls?.model ?? state.settings.defaultModel ?? providerModels[0]?.model;
  const provider =
    controls?.provider ??
    state.settings.defaultProvider ??
    providerModels.find((option) => option.model === model)?.provider;

  const stashThreadId = extra.stashThreadId ?? state.activeThreadId ?? "__default__";
  const stashStore = extra.stashStore;
  const storeCount = stashStore?.count(stashThreadId);
  const stashCount = extra.stashCount ?? storeCount ?? 0;
  const popStash =
    extra.onPopStash ??
    (stashStore
      ? () => {
          const entry = stashStore.pop(stashThreadId);
          if (!entry) return;
          if (extra.onRestoreStash) extra.onRestoreStash(entry);
          else actions.updateComposerDraft(entry.text);
        }
      : undefined);

  ComposerControlsBar.Root(
    frame,
    {
      id: extra.id ?? "t3-composer-controls",
      label: "Composer controls",
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      ...(controls?.effort === undefined ? {} : { effort: controls.effort }),
      runtimeMode: normalizeComposerRuntimeMode(controls?.runtimeMode),
      interactionMode: controls?.interactionMode ?? "default",
      providerModels,
      unifiedModelPicker: extra.webComposer === true
        ? true
        : (state.settings.providerModels?.length ?? 0) > 0,
      ...(extra.webComposer === undefined ? {} : { webComposer: extra.webComposer }),
      stashCount,
      canStopRun: state.canStopRun === true,
      composerRunning: state.composerRunning ?? state.canStopRun === true,
      canSend: state.composerDraft.trim().length > 0 && (state.activeThreadId !== null || state.activeDraft != null),
      anchorRect: rect,
      ...(extra.popoverAnchorRect === undefined ? {} : { popoverAnchorRect: extra.popoverAnchorRect }),
      ...(extra.deferPopover === undefined ? {} : { deferPopover: extra.deferPopover }),
      ...(extra.maxPickerRows === undefined ? {} : { maxPickerRows: extra.maxPickerRows }),
      ...(extra.modelPickerOpen === undefined ? {} : { modelPickerOpen: extra.modelPickerOpen }),
      ...(extra.defaultModelPickerOpen === undefined
        ? {}
        : { defaultModelPickerOpen: extra.defaultModelPickerOpen }),
      ...(extra.onModelPickerOpenChange === undefined
        ? {}
        : { onModelPickerOpenChange: extra.onModelPickerOpenChange }),
      ...(actions.selectProviderModel === undefined
        ? {}
        : { onSelectProviderModel: actions.selectProviderModel }),
      onSelectModel: (model) => actions.selectModel(model),
      ...(actions.setEffort === undefined ? {} : { onSetEffort: actions.setEffort }),
      ...(actions.setInteractionMode === undefined
        ? {}
        : { onSetInteractionMode: actions.setInteractionMode }),
      ...(actions.setRuntimeMode === undefined ? {} : { onSetRuntimeMode: actions.setRuntimeMode }),
      ...(popStash === undefined ? {} : { onPopStash: popStash }),
      favoriteModels: extra.favoriteModels ?? composerFavoriteModels(state),
      onToggleModelFavorite:
        extra.onToggleModelFavorite ?? ((provider, model) => toggleComposerFavorite(state, actions, provider, model)),
      ...(actions.stopActiveRun === undefined ? {} : { onStopRun: actions.stopActiveRun }),
      onSend:
        extra.onSend ??
        (() => {
          if (state.composerDraft.trim().length > 0) actions.submitComposer(state.composerDraft);
        }),
    },
    (bar) => {
      const row: Rect = { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 };
      const allPills = bar.api.pills();
      const actionPill = allPills.find((pill) => pill.kind === "stop" || pill.kind === "send");
      const leftPills = allPills.filter((pill) => pill !== actionPill);
      const actionColumns = actionPill ? widthOf(actionPill.label) : 0;
      const leftColumns = Math.max(1, row.columns - actionColumns - (actionPill ? 1 : 0));
      const laidOut = layoutComposerControlPills(leftPills, leftColumns);
      for (const pill of laidOut) {
        const pillRect: Rect = {
          x: row.x + pill.x,
          y: row.y,
          columns: pill.columns,
          rows: 1,
        };
        const item = { value: pill.kind, label: pill.label };
        if (pill.kind === "model") ComposerControlsBar.ModelPill(bar, pillRect, null, item);
        else if (pill.kind === "effort") ComposerControlsBar.EffortPill(bar, pillRect, null, item);
        else if (pill.kind === "interaction-mode") {
          ComposerControlsBar.InteractionModePill(bar, pillRect, null, item);
        } else if (pill.kind === "runtime-mode") ComposerControlsBar.RuntimeModePill(bar, pillRect, null, item);
        else if (pill.kind === "stash") ComposerControlsBar.StashPill(bar, pillRect, null, item);
        else if (pill.kind === "stop") ComposerControlsBar.StopPill(bar, pillRect, null, item);
        else if (pill.kind === "send") ComposerControlsBar.SendPill(bar, pillRect, null, item);
      }
      if (actionPill) {
        const columns = Math.min(actionColumns, row.columns);
        const actionRect: Rect = {
          x: row.x + Math.max(0, row.columns - columns),
          y: row.y,
          columns,
          rows: 1,
        };
        const item = { value: actionPill.kind, label: actionPill.label };
        if (actionPill.kind === "stop") ComposerControlsBar.StopPill(bar, actionRect, null, item);
        else ComposerControlsBar.SendPill(bar, actionRect, null, item);
      }

      if (bar.api.isPickerOpen()) {
        const popoverAnchor = extra.popoverAnchorRect ?? rect;
        const pickerRect = resolveComposerModelPickerRect(
          frame.rect,
          popoverAnchor,
          extra.maxPickerRows ?? Math.max(6, Math.min(8, rect.y - 4)),
        );
        const renderPicker = () => {
          ComposerControlsBar.PickerBackdrop(bar, frame.rect);
          ComposerControlsBar.Picker(bar, pickerRect);
        };
        if (extra.deferPopover === true) {
          deferComposerPopover(frame, { id: `${bar.core.id}/picker`, render: renderPicker });
        } else {
          renderPicker();
        }
      }
    },
  );
}
