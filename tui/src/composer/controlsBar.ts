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
  ComposerRuntimeMode,
  ProviderModelOption,
  TuiAppActions,
  TuiAppState,
} from "../ui/types.ts";
import { effectiveKeymap } from "../platform/tuiKeymap.ts";
import { DEFAULT_SERVER_SETTINGS, T3Shared, T3State, type ResolvedKeybindingsConfig } from "../t3-bridge/index.ts";
import { pendingQuestionPill } from "../state/composerRequests.ts";
import { modelPickerJumpIndexFromCommand } from "./keybindings.ts";
import { shortcuts, type CommandLookup } from "../platform/shortcutDispatcher.ts";
import type { ComposerStashEntry, ComposerStashStore } from "./stashStore.ts";
import { clientSettingsOf } from "../ui/settings/shared.ts";
import {
  adjacentComposerModelPickerProvider,
  composerFavoriteKeySet,
  composerModelRowDisplayName,
  composerModelTriggerDisplayName,
  composerModelOptionControls,
  composerModelOptionControlValue,
  composerModelPickerBadges,
  composerModelTriggerSuffix,
  composerPickableFavorites,
  composerPickerRowOptions,
  composerProviderModelKey,
  decodeComposerModelPickerValue,
  deriveComposerProviderRailEntries,
  encodeComposerModelPickerValue,
  filterComposerModelPickerOptions,
  groupComposerModelPickerOptions,
  isUnavailableAuthStatus,
  paintModelPickerSurface,
  rankComposerModelPickerOptions,
  splitLegacyComposerModels,
  stepComposerModelOptionControl,
  type ComposerEffortDisplay,
  type ComposerModelFavoriteRef,
  type ComposerModelOptionControl,
  type ComposerModelPickerOption,
  type ComposerModelPickerProviderSelection,
  type ComposerProviderRailEntry,
} from "./modelPicker.ts";

export const COMPOSER_EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;

/** Steps through the desktop effort order, wrapping. Models with their own effort list step it via `stepComposerModelOptionControl`. */
export function cycleComposerEffort(current: string, direction: 1 | -1 = 1): string {
  const index = COMPOSER_EFFORT_LEVELS.indexOf(current as (typeof COMPOSER_EFFORT_LEVELS)[number]);
  if (index < 0) return direction === 1 ? "low" : "max";
  const next = (index + direction + COMPOSER_EFFORT_LEVELS.length) % COMPOSER_EFFORT_LEVELS.length;
  return COMPOSER_EFFORT_LEVELS[next] ?? "medium";
}

/** Upstream 4-way `RuntimeMode` order. */
export const COMPOSER_RUNTIME_MODE_ORDER = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
export type UpstreamComposerRuntimeMode = (typeof COMPOSER_RUNTIME_MODE_ORDER)[number];
/** Web's fallback when the user has no `defaultRuntimeMode` setting. */
export const DEFAULT_COMPOSER_RUNTIME_MODE: UpstreamComposerRuntimeMode = "full-access";

export function normalizeComposerRuntimeMode(mode: ComposerRuntimeMode | undefined, fallback: ComposerRuntimeMode = DEFAULT_COMPOSER_RUNTIME_MODE): UpstreamComposerRuntimeMode {
  return mode ?? fallback;
}

export type ComposerControlPillKind =
  | "model"
  | "effort"
  | "runtime-mode"
  | "stash"
  | "stop"
  | "send";

export interface ComposerControlPill {
  readonly kind: ComposerControlPillKind;
  readonly label: string;
  readonly priority: number;
  /** A shorter label used before the pill is dropped (e.g. the permissions chip as icon-only). */
  readonly compactLabel?: string;
  /** The pill is compacted before it is ever dropped from a narrow row. */
  readonly essential?: boolean;
  /** The label is muted placeholder copy (e.g. `No model`), not a control. */
  readonly muted?: boolean;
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
  /** The modes the selected provider supports; empty or unset means all four. */
  readonly supportedRuntimeModes?: readonly ComposerRuntimeMode[];
  readonly providerModels?: readonly ProviderModelOption[];
  readonly effortDisplay?: ComposerEffortDisplay;
  /** Keybindings used for `modelPicker.*` commands while the picker is open; defaults to T3's defaults. */
  readonly keybindings?: ResolvedKeybindingsConfig;
  readonly unifiedModelPicker?: boolean;
  readonly webComposer?: boolean;
  readonly stashCount?: number;
  /** Stashed prompts, newest first, listed by the stash popover with restore and delete per entry. */
  readonly stashEntries?: readonly ComposerStashEntry[];
  readonly canStopRun?: boolean;
  readonly composerRunning?: boolean;
  /** The draft has text or attachments to send. */
  readonly canSend?: boolean;
  /** A question is open in the composer: the send pill advances or submits it, with web's label (`ComposerPrimaryActions`). */
  readonly pendingQuestion?: { readonly label: string; readonly enabled: boolean };
  /** A queued message is open in the composer: the send pill saves it (web's check `Update queued message`). */
  readonly editingQueuedMessage?: boolean;
  /** How a send behaves while a turn runs: web's `Queue` or `Steer` (from `followUpBehavior`). */
  readonly followUpBehavior?: "steer" | "queue";
  /** False while steering is blocked (compaction): a running send queues. */
  readonly canSteer?: boolean;
  readonly favoriteModels?: readonly ComposerModelFavoriteRef[];
  /** The one-row bar's rect. The model picker floats above it without changing layout height. */
  readonly anchorRect?: Rect;
  readonly popoverAnchorRect?: Rect;
  readonly deferPopover?: boolean;
  readonly maxPickerRows?: number;
  readonly modelPickerOpen?: boolean;
  readonly defaultModelPickerOpen?: boolean;
  readonly onModelPickerOpenChange?: (open: boolean, details: ChangeDetails) => void;
  readonly permissionsMenuOpen?: boolean;
  readonly defaultPermissionsMenuOpen?: boolean;
  readonly onPermissionsMenuOpenChange?: (open: boolean, details: ChangeDetails) => void;
  readonly onSelectProviderModel?: (provider: string, model: string) => void;
  readonly onProviderModelSelect?: (provider: string, model: string) => void;
  readonly onSelectModel?: (model: string) => void;
  readonly onModelChange?: (model: string) => void;
  readonly onSetEffort?: (effort: string) => void;
  readonly onEffortChange?: (effort: string) => void;
  /** Dynamic model options (effort, fast mode, service tier, ultracode, ...). Preferred over `onSetEffort`. */
  readonly onSetModelOption?: (optionId: string, value: string | boolean) => void;
  readonly onSetRuntimeMode?: (mode: ComposerRuntimeMode) => void;
  readonly onRuntimeModeChange?: (mode: ComposerRuntimeMode) => void;
  readonly onToggleModelFavorite?: (provider: string, model: string) => void;
  /** Host-managed stash handling for when `stashEntries` is not supplied: pops the newest entry. */
  readonly onPopStash?: () => void;
  readonly onRestoreStash?: () => void;
  readonly onRestoreStashEntry?: (entry: ComposerStashEntry) => void;
  readonly onDeleteStashEntry?: (entry: ComposerStashEntry) => void;
  readonly onStopRun?: () => void;
  readonly onStopActiveRun?: () => void;
  /** `alternate`: a Ctrl-click on the pill, web's modifier-click that sends the other of steer and queue. */
  readonly onSend?: (options?: { readonly alternate?: boolean }) => void;
}

/** `providers` and `models` are the two picker columns; any other value is a footer control id. */
type ComposerPickerFocusArea = string;

type ComposerMenuKind = "permissions" | "stash";

interface ComposerControlsBarState {
  readonly pickerOpen: Controllable<boolean>;
  readonly permissionsOpen: Controllable<boolean>;
  stashOpen: boolean;
  menuHighlighted: number;
  pickerQuery: string;
  pickerHighlighted: string;
  pickerHover: string;
  pickerOffset: number;
  pickerProviderSelection: ComposerModelPickerProviderSelection;
  pickerProviderOffset: number;
  pickerManualScroll: boolean;
  pickerProviderManualScroll: boolean;
  pickerFocusArea: ComposerPickerFocusArea;
  pickerFavoriteOverrides: Record<string, boolean>;
  pickerOptionOverrides: Record<string, string | boolean>;
  pickerExpandedLegacy: Record<string, boolean>;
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
    }
  | {
      readonly kind: "legacy-toggle";
      readonly key: string;
      readonly value: string;
      readonly groupKey: string;
      readonly expanded: boolean;
      readonly count: number;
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

const PICKER_COLUMN_AREAS: readonly ComposerPickerFocusArea[] = ["providers", "models"];

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function encodePickerValue(provider: string, model: string): string {
  return encodeComposerModelPickerValue(provider, model);
}

function decodePickerValue(value: string): { provider: string; model: string } | null {
  return decodeComposerModelPickerValue(value);
}

export function cycleComposerRuntimeMode(
  current: ComposerRuntimeMode,
  direction: 1 | -1 = 1,
): ComposerRuntimeMode {
  const index = COMPOSER_RUNTIME_MODE_ORDER.indexOf(normalizeComposerRuntimeMode(current));
  const next = (index + direction + COMPOSER_RUNTIME_MODE_ORDER.length) % COMPOSER_RUNTIME_MODE_ORDER.length;
  return COMPOSER_RUNTIME_MODE_ORDER[next] ?? DEFAULT_COMPOSER_RUNTIME_MODE;
}

const COMPOSER_RUNTIME_MODE_LABELS: Readonly<Record<UpstreamComposerRuntimeMode, string>> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

const COMPOSER_RUNTIME_MODE_DESCRIPTIONS: Readonly<Record<UpstreamComposerRuntimeMode, string>> = {
  "approval-required": "Ask before commands and file changes.",
  "auto-accept-edits": "Auto-approve edits, ask before other actions.",
  auto: "Supported providers approve routine actions; others still ask.",
  "full-access": "Allow commands and edits without prompts.",
};

const COMPOSER_RUNTIME_MODE_ICONS: Readonly<Record<UpstreamComposerRuntimeMode, string>> = {
  "approval-required": "⚿",
  "auto-accept-edits": "✎",
  auto: "◈",
  "full-access": "⊘",
};

export function composerRuntimeModeLabel(mode: ComposerRuntimeMode): string {
  return COMPOSER_RUNTIME_MODE_LABELS[normalizeComposerRuntimeMode(mode)];
}

export function composerRuntimeModeDescription(mode: ComposerRuntimeMode): string {
  return COMPOSER_RUNTIME_MODE_DESCRIPTIONS[normalizeComposerRuntimeMode(mode)];
}

export function composerRuntimeModeIcon(mode: ComposerRuntimeMode): string {
  return COMPOSER_RUNTIME_MODE_ICONS[normalizeComposerRuntimeMode(mode)];
}

function composerRuntimeModeSegmentLabel(mode: ComposerRuntimeMode): string {
  return composerRuntimeModeLabel(mode);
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

/**
 * Lays out as many pills as fit in one row. A narrow row first truncates the elastic model pill, then
 * compacts pills that have a `compactLabel` (the permissions chip becomes icon-only), then drops the lowest-priority
 * pills that are not `essential`; essential pills are dropped only when nothing else is left to give.
 */
export function layoutComposerControlPills(
  pills: readonly ComposerControlPill[],
  columns: number,
): ComposerControlPillLayout[] {
  if (columns <= 0 || pills.length === 0) return [];
  type Mutable = ComposerControlPill & { columns: number; label: string; compacted: boolean };
  const visible: Mutable[] = pills.map((pill) => ({
    ...pill,
    label: pill.label,
    columns: widthOf(pill.label),
    compacted: false,
  }));
  const total = (items: readonly Mutable[]) =>
    items.reduce((sum, pill) => sum + pill.columns, 0) + Math.max(0, items.length - 1);

  const shrinkModel = (floor: number): boolean => {
    const modelIndex = visible.findIndex((pill) => pill.kind === "model");
    if (modelIndex < 0) return false;
    const others = visible.filter((_, index) => index !== modelIndex);
    const available = columns - (others.reduce((sum, pill) => sum + pill.columns, 0) + Math.max(0, visible.length - 1));
    const model = visible[modelIndex];
    if (!model || available < floor || available >= model.columns) return false;
    model.label = truncate(model.label, available);
    model.columns = widthOf(model.label);
    return true;
  };
  const dropLowest = (allowEssential: boolean): boolean => {
    let removeAt = -1;
    for (let index = 0; index < visible.length; index += 1) {
      const candidate = visible[index];
      if (!candidate || candidate.kind === "model" || (!allowEssential && candidate.essential === true)) continue;
      const current = removeAt < 0 ? undefined : visible[removeAt];
      if (!current || candidate.priority < current.priority || (candidate.priority === current.priority && index > removeAt)) {
        removeAt = index;
      }
    }
    if (removeAt < 0) return false;
    visible.splice(removeAt, 1);
    return true;
  };

  while (total(visible) > columns && visible.length > 1) {
    if (shrinkModel(8)) continue;
    const compactable = visible.find((pill) => !pill.compacted && pill.compactLabel !== undefined && pill.compactLabel !== pill.label);
    if (compactable) {
      compactable.label = compactable.compactLabel ?? compactable.label;
      compactable.columns = widthOf(compactable.label);
      compactable.compacted = true;
      continue;
    }
    if (dropLowest(false)) continue;
    if (shrinkModel(4)) continue;
    if (dropLowest(true)) continue;
    break;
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
    const { compacted: _compacted, ...rest } = pill;
    out.push({ ...rest, label: truncate(pill.label, width), columns: width, x });
    x += width + 1;
  }
  return out;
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
      case "model": return part.api.pill("model")?.muted === true ? { dim: true } : { fg: 4, bold: true };
      case "effort": return { fg: 6 };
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
  if (kind === "send" && part.props.pendingQuestion !== undefined) {
    if (!part.props.pendingQuestion.enabled) return palette.muted;
  } else if (kind === "send" && part.props.canSend === false && (part.props.composerRunning !== true || part.props.editingQueuedMessage === true)) {
    return palette.muted;
  }
  if (kind === "stop" && part.props.composerRunning === true && part.props.canStopRun !== true) return palette.muted;
  const colored = (fg: Color, bold = false) => part.frame.styles.style({ bg: palette.bg, fg, bold });
  switch (kind) {
    case "model":
      return part.api.pill("model")?.muted === true
        ? palette.muted
        : colored(resolveTerminalPolarity() === "light" ? "#0969da" : "#58a6ff", true);
    case "effort": return colored(resolveTerminalPolarity() === "light" ? "#8250df" : "#d2a8ff");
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
    if (part.props.webComposer === true && part.rect.columns >= 5 && pill.muted !== true) {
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

const PERMISSIONS_AREA = "permissions";

function footerItemValue(area: string, value: string): string {
  return `footer:${area}:${value}`;
}

/** Everything the picker's layout needs, shared by drawing and wheel hit-testing. */
function pickerGeometry(rect: Rect, searching: boolean, footerCount: number) {
  const inner: Rect = {
    x: rect.x + 1,
    y: rect.y + 1,
    columns: Math.max(0, rect.columns - 2),
    rows: Math.max(0, rect.rows - 2),
  };
  // The provider rail steps aside while a search is active: results span every provider.
  const railColumns = searching ? 0 : Math.min(22, Math.max(16, Math.floor(inner.columns * 0.28)));
  const rightX = inner.x + (railColumns > 0 ? railColumns + 1 : 0);
  const rightColumns = Math.max(1, inner.columns - (railColumns > 0 ? railColumns + 1 : 0));
  // Docked controls need room for a usable list above them; short pickers drop them instead of the list.
  const footerRows = inner.rows >= 11 ? Math.min(footerCount, Math.max(1, inner.rows - 8)) : 0;
  const contentRows = Math.max(2, inner.rows - footerRows - (footerRows > 0 ? 1 : 0));
  const separatorY = inner.y + contentRows;
  const footerY = separatorY + 1;
  const listY = inner.y + 2;
  const listRows = Math.max(1, contentRows - 2);
  return { inner, railColumns, rightX, rightColumns, footerRows, contentRows, separatorY, footerY, listY, listRows };
}

export interface ComposerMenuRect extends Rect {
  readonly itemRows: number;
}

/** A floating menu that opens upward from `anchor`, one header row plus `items` rows inside a border. */
export function resolveComposerMenuRect(frameRect: Rect, anchor: Rect, items: number, wantColumns: number): ComposerMenuRect {
  const columns = Math.max(20, Math.min(wantColumns, frameRect.columns - 2));
  const roomAbove = Math.max(0, anchor.y - frameRect.y);
  const itemRows = Math.max(1, Math.min(items, Math.max(1, roomAbove - 3), 9));
  const rows = itemRows + 3;
  const x = clamp(anchor.x, frameRect.x, frameRect.x + Math.max(0, frameRect.columns - columns));
  const y = Math.max(frameRect.y, anchor.y - rows);
  return { x, y, columns, rows, itemRows };
}

interface ComposerMenuItem {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly icon: string;
  readonly active: boolean;
  readonly entry?: ComposerStashEntry;
}

function stashPreview(entry: ComposerStashEntry): string {
  const line = (entry.label ?? entry.text).replace(/\s+/gu, " ").trim();
  return line.length > 0 ? line : "(empty)";
}

/**
 * The compact composer controls ecosystem primitive: clickable/focusable model, permissions, stash,
 * stop, and send pills plus a floating provider/model picker, a Permissions menu, and a Stash menu.
 * Colors deliberately use the terminal's ANSI palette rather than fixed canvas colors, so they adapt to light and dark terminals.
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
    permissionsOpen: controllable(
      context,
      "permissionsMenuOpen",
      (props) => props.permissionsMenuOpen,
      context.props().defaultPermissionsMenuOpen ?? false,
      (props, value, details) => props.onPermissionsMenuOpenChange?.(value, details),
    ),
    stashOpen: false,
    menuHighlighted: 0,
    pickerQuery: "",
    pickerHighlighted: "",
    pickerHover: "",
    pickerOffset: 0,
    pickerManualScroll: false,
    pickerProviderManualScroll: false,
    pickerProviderSelection: "favorites",
    pickerProviderOffset: 0,
    pickerFocusArea: "models",
    pickerFavoriteOverrides: {},
    pickerOptionOverrides: {},
    pickerExpandedLegacy: {},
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

    /** The selected model's real option controls: no descriptor and no effort list means no controls (and no `medium`). */
    function modelControls(): ComposerModelOptionControl[] {
      return composerModelOptionControls(
        (selectedOption() ?? undefined) as ComposerModelPickerOption | undefined,
        { effort: props().effort, overrides: state.pickerOptionOverrides },
      );
    }

    function effortControl(): ComposerModelOptionControl | undefined {
      return modelControls().find((control) => control.role === "effort");
    }

    function defaultRuntimeMode(): ComposerRuntimeMode {
      return normalizeComposerRuntimeMode(props().defaultRuntimeMode);
    }

    function composerRunning(): boolean {
      return props().composerRunning === true || props().canStopRun === true;
    }

    function dispatchMode(): "steer" | "queue" {
      const mode = T3State.ComposerDispatchState.resolveComposerDispatchMode({
        running: true,
        alternateModifier: false,
        activeTurnDefault: props().followUpBehavior ?? "steer",
        ...(props().canSteer === undefined ? {} : { canSteer: props().canSteer }),
      });
      return mode === "queue" ? "queue" : "steer";
    }

    function supportedModes(): readonly UpstreamComposerRuntimeMode[] {
      const supported = props().supportedRuntimeModes;
      if (supported === undefined || supported.length === 0) return COMPOSER_RUNTIME_MODE_ORDER;
      return COMPOSER_RUNTIME_MODE_ORDER.filter((mode) => supported.includes(mode));
    }

    function pill(kind: ComposerControlPillKind): ComposerControlPill | undefined {
      return pills().find((candidate) => candidate.kind === kind);
    }

    function modelPillLabel(): { readonly label: string; readonly muted: boolean } {
      const web = props().webComposer === true;
      const unified = props().unifiedModelPicker === true;
      const option = selectedOption();
      const model = props().model;
      if (option === undefined && (model === undefined || model.length === 0)) {
        // No selection: say so plainly. Never invent a model or an effort.
        return providerOptions().length === 0
          ? { label: "No model", muted: true }
          : { label: web ? "[   Choose model ▾]" : "[Choose model ▾]", muted: false };
      }
      const name = option === undefined ? (model ?? "") : composerModelTriggerDisplayName(option);
      const suffix = composerModelTriggerSuffix(modelControls(), props().effortDisplay ?? "label");
      if (web) return { label: `[   ${suffix.length > 0 ? `${name} · ${suffix}` : name} ▾]`, muted: false };
      if (unified) return { label: `[${name} ▾]${suffix.length > 0 ? ` · ${suffix}` : ""}`, muted: false };
      return { label: `[${name} ▾]`, muted: false };
    }

    function pills(): ComposerControlPill[] {
      const runtimeMode = normalizeComposerRuntimeMode(props().runtimeMode, defaultRuntimeMode());
      const unified = props().unifiedModelPicker === true;
      const web = props().webComposer === true;
      const modelLabel = modelPillLabel();
      const out: ComposerControlPill[] = [
        {
          kind: "model",
          label: modelLabel.label,
          priority: 90,
          ...(modelLabel.muted ? { muted: true } : {}),
        },
      ];
      const effort = effortControl();
      if (!unified && effort !== undefined && effort.current !== null) {
        const shown = effort.values.find((value) => value.value === effort.current)?.label ?? effort.current;
        out.push({ kind: "effort", label: `[effort: ${shown}]`, priority: 50 });
      }
      // The chip appears only while the thread differs from the user's default mode.
      if (runtimeMode !== defaultRuntimeMode()) {
        const icon = composerRuntimeModeIcon(runtimeMode);
        out.push({
          kind: "runtime-mode",
          label: `[${icon} ${composerRuntimeModeLabel(runtimeMode)}]`,
          compactLabel: `[${icon}]`,
          essential: true,
          priority: 70,
        });
      }
      const stashCount = props().stashCount ?? 0;
      if (stashCount > 0) {
        out.push({ kind: "stash", label: `[stash: ${stashCount}]`, compactLabel: `[⎘${stashCount}]`, priority: 60 });
      }
      const sendable = props().canSend === true;
      const question = props().pendingQuestion;
      if (question !== undefined) {
        // Web's pending-action button replaces Send, Steer and Queue while a question is open.
        out.push({ kind: "send", label: `[${question.label}]`, priority: 100 });
      } else if (props().editingQueuedMessage === true) {
        // Web shows the update button, never Steer, Queue or Stop, while a queued message is edited.
        out.push({ kind: "send", label: "[✓ Update]", priority: 100 });
      } else if (composerRunning() && sendable) {
        // A running turn with something to send: queue or steer it. Stop is only for an empty composer.
        out.push({ kind: "send", label: dispatchMode() === "queue" ? "[⏎ Queue]" : "[↗ Steer]", priority: 100 });
      } else if (props().canStopRun === true) {
        out.push({ kind: "stop", label: web ? "[■ Stop]" : "[■ stop]", priority: 100 });
      } else if (props().composerRunning === true) {
        out.push({ kind: "stop", label: web ? "[Stopping…]" : "[stopping…]", priority: 100 });
      } else if (web) {
        out.push({ kind: "send", label: "[↑ Send]", priority: 100 });
      }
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

    function pickerSearching(): boolean {
      return state.pickerQuery.trim().length > 0;
    }

    function pickerOptions(): ProviderModelOption[] {
      if (props().webComposer !== true) {
        return composerPickerRowOptions(rankComposerModelPickerOptions(effectivePickerOptions(), state.pickerQuery));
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
      const searching = pickerSearching();
      if (!searching && props().webComposer === true && state.pickerProviderSelection === "favorites") {
        return options.length === 0 ? [] : [{ provider: "favorites", providerLabel: "Favorites", options }];
      }
      if (!searching && options.some((option) => option.subProvider !== undefined)) {
        const groups = new Map<string, { label: string; options: ComposerModelPickerOption[] }>();
        for (const option of options) {
          const key = option.subProvider ?? "Models";
          const group = groups.get(key) ?? { label: option.subProviderLabel ?? key, options: [] };
          group.options.push(option);
          groups.set(key, group);
        }
        return [...groups.entries()].map(([key, group]) => ({
          provider: key,
          providerLabel: group.label,
          options: group.options,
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
      const searching = pickerSearching();
      const selected = selectedOption();
      for (const group of pickerGroups()) {
        rows.push({ kind: "header", key: `header:${group.provider}`, label: group.providerLabel });
        const { current, legacy } = splitLegacyComposerModels(group.options);
        const pushOption = (option: ProviderModelOption) => {
          const value = encodePickerValue(option.provider, option.model);
          rows.push({ kind: "option", key: `option:${value}`, value, option });
        };
        // Favorites and search results always list every model; `Show more` only folds a provider's legacy ones.
        if (searching || group.provider === "favorites" || legacy.length === 0) {
          for (const option of group.options) pushOption(option);
          continue;
        }
        for (const option of current) pushOption(option);
        const expanded =
          state.pickerExpandedLegacy[group.provider] === true ||
          (selected !== undefined && legacy.some((option) => option.provider === selected.provider && option.model === selected.model));
        rows.push({
          kind: "legacy-toggle",
          key: `toggle:${group.provider}`,
          value: `toggle:${group.provider}`,
          groupKey: group.provider,
          expanded,
          count: legacy.length,
        });
        if (expanded) for (const option of legacy) pushOption(option);
      }
      return rows;
    }

    function navigableValues(): string[] {
      return pickerRows().flatMap((row) => (row.kind === "header" ? [] : [row.value]));
    }

    function visibleOptions(): ProviderModelOption[] {
      return pickerRows().flatMap((row) => (row.kind === "option" ? [row.option] : []));
    }

    function initialPickerHighlight(preferSelected = true): string {
      const options = visibleOptions();
      const provider = props().provider;
      const model = props().model;
      const exact = options.find((option) => option.provider === provider && option.model === model);
      const sameModel = options.find((option) => option.model === model);
      const selected = preferSelected ? (exact ?? sameModel ?? options[0]) : options[0];
      return selected ? encodePickerValue(selected.provider, selected.model) : "";
    }

    function currentPickerValue(): string {
      if (navigableValues().includes(state.pickerHighlighted)) return state.pickerHighlighted;
      return initialPickerHighlight();
    }

    function highlightedPickerOption(): ComposerModelPickerOption | undefined {
      const current = currentPickerValue();
      return (visibleOptions() as readonly ComposerModelPickerOption[]).find(
        (option) => encodePickerValue(option.provider, option.model) === current,
      );
    }

    function pickerOptionControls(): ComposerModelOptionControl[] {
      return modelControls();
    }

    /** The picker footer: one row per model option control, then Permissions. */
    function footerAreas(): string[] {
      return [...pickerOptionControls().map((control) => control.id), PERMISSIONS_AREA];
    }

    function resetPickerState(): void {
      const selected = selectedOption();
      const entries = pickerRailEntries();
      const selectedRail = selected?.instanceId ?? selected?.provider;
      const favorites = composerPickableFavorites(effectivePickerOptions(), favoriteKeys());
      state.pickerQuery = "";
      state.pickerOffset = 0;
      state.pickerProviderOffset = 0;
      state.pickerManualScroll = false;
      state.pickerProviderManualScroll = false;
      state.pickerFocusArea = "models";
      state.pickerHover = "";
      state.pickerOptionOverrides = {};
      state.pickerExpandedLegacy = {};
      // Web opens on Favorites whenever there is something pickable there; otherwise on the current provider.
      state.pickerProviderSelection =
        favorites.length > 0
          ? "favorites"
          : selectedRail !== undefined && entries.some((entry) => entry.id === selectedRail)
            ? selectedRail
            : (entries[0]?.id ?? "favorites");
      state.pickerHighlighted = initialPickerHighlight();
    }

    function restoreComposerFocus(frame: Frame, coreId: string): void {
      const composerField = frame.focusables
        .map((focusable) => focusable.id)
        .find((id) => id.endsWith("/field") && id.includes("composer") && !id.startsWith(`${coreId}/`));
      if (composerField) frame.focused = composerField;
    }

    function isPickerOpen(): boolean {
      return state.pickerOpen.get();
    }

    function openMenuKind(): ComposerMenuKind | null {
      if (state.permissionsOpen.get()) return "permissions";
      if (state.stashOpen) return "stash";
      return null;
    }

    function setMenuOpen(kind: ComposerMenuKind, open: boolean, key: Key | null, frame?: Frame, coreId?: string): boolean {
      let changed = false;
      if (open) {
        if (state.pickerOpen.get()) state.pickerOpen.set(false, "menu-open", key);
        if (kind === "permissions") {
          state.stashOpen = false;
          const modes = supportedModes();
          const index = modes.indexOf(normalizeComposerRuntimeMode(props().runtimeMode, defaultRuntimeMode()));
          state.menuHighlighted = Math.max(0, index);
        } else {
          if (state.permissionsOpen.get()) state.permissionsOpen.set(false, "menu-open", key);
          state.menuHighlighted = 0;
        }
      }
      if (kind === "permissions") changed = state.permissionsOpen.set(open, open ? "menu-open" : "menu-close", key);
      else {
        changed = state.stashOpen !== open;
        state.stashOpen = open;
        context.redraw();
      }
      if (frame && coreId) {
        if (open) frame.focused = `${coreId}/menu`;
        else restoreComposerFocus(frame, coreId);
      }
      return changed;
    }

    function menuItems(kind: ComposerMenuKind): ComposerMenuItem[] {
      if (kind === "permissions") {
        const current = normalizeComposerRuntimeMode(props().runtimeMode, defaultRuntimeMode());
        return supportedModes().map((mode) => ({
          value: mode,
          label: composerRuntimeModeLabel(mode),
          description: composerRuntimeModeDescription(mode),
          icon: composerRuntimeModeIcon(mode),
          active: mode === current,
        }));
      }
      return (props().stashEntries ?? []).map((entry) => ({
        value: entry.id,
        label: stashPreview(entry),
        description: "",
        icon: "⎘",
        active: false,
        entry,
      }));
    }

    function setPickerOpen(open: boolean, key: Key | null, frame?: Frame, coreId?: string): boolean {
      if (open) {
        resetPickerState();
        if (state.permissionsOpen.get()) state.permissionsOpen.set(false, "picker-open", key);
        state.stashOpen = false;
      }
      const changed = state.pickerOpen.set(open, open ? "picker-open" : "picker-close", key);
      if (frame && coreId) {
        const composerField = frame.focusables
          .map((focusable) => focusable.id)
          .find((id) => id.endsWith("/field") && id.includes("composer") && !id.startsWith(`${coreId}/`));
        frame.focused = open ? `${coreId}/picker` : (composerField ?? `${coreId}/model-pill`);
      }
      return changed;
    }

    function notifyProviderModel(provider: string, model: string): void {
      const selectProviderModel = props().onSelectProviderModel ?? props().onProviderModelSelect;
      if (selectProviderModel) {
        selectProviderModel(provider, model);
        return;
      }
      (props().onSelectModel ?? props().onModelChange)?.(model);
    }

    function toggleLegacyGroup(groupKey: string): boolean {
      state.pickerExpandedLegacy[groupKey] = state.pickerExpandedLegacy[groupKey] !== true;
      context.redraw();
      return true;
    }

    function selectPickerValue(value: string, key: Key | null, frame: Frame, coreId: string): boolean {
      if (value.startsWith("toggle:")) return toggleLegacyGroup(value.slice("toggle:".length));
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
      if (!alreadySelected) state.pickerOptionOverrides = {};
      notifyProviderModel(selected.provider, selected.model);
      const picked = composerModelOptionControls(option, {});
      const firstControl = picked.find((control) => control.role === "effort") ?? picked[0];
      if (!alreadySelected && props().webComposer === true && firstControl !== undefined) {
        state.pickerFocusArea = firstControl.id;
        return true;
      }
      setPickerOpen(false, key, frame, coreId);
      return true;
    }

    function setRuntimeMode(mode: ComposerRuntimeMode): void {
      (props().onSetRuntimeMode ?? props().onRuntimeModeChange)?.(mode);
    }

    /** Applies a model option: `setModelOption` when the host has it, else the legacy effort setter for effort. */
    function setModelOption(control: ComposerModelOptionControl, value: string): void {
      const typed = composerModelOptionControlValue(control, value);
      state.pickerOptionOverrides[control.id] = typed;
      const setter = props().onSetModelOption;
      if (setter) {
        setter(control.id, typed);
      } else if (control.role === "effort" && typeof typed === "string") {
        (props().onSetEffort ?? props().onEffortChange)?.(typed);
      }
      context.redraw();
    }

    /** Steps the selected model's effort by one level (clamped); used by `composer.increaseEffort` and friends. */
    function stepEffort(direction: 1 | -1, wrap = true): boolean {
      const control = effortControl();
      if (!control) return false;
      const next = stepComposerModelOptionControl(control, direction, wrap);
      if (next === null || next === control.current) return false;
      setModelOption(control, next);
      return true;
    }

    function activatePill(kind: ComposerControlPillKind, key: Key | null, coreId: string, frame: Frame): void {
      switch (kind) {
        case "model":
          setPickerOpen(!isPickerOpen(), key, frame, coreId);
          return;
        case "effort":
          stepEffort(1);
          if (key?.mouse) restoreComposerFocus(frame, coreId);
          return;
        case "runtime-mode":
          // The chip opens the Permissions menu; it never cycles blindly to the next (possibly Full access) mode.
          setMenuOpen("permissions", !state.permissionsOpen.get(), key, frame, coreId);
          return;
        case "stash":
          if ((props().stashEntries?.length ?? 0) > 0) {
            setMenuOpen("stash", !state.stashOpen, key, frame, coreId);
            return;
          }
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
          if (props().pendingQuestion !== undefined ? !props().pendingQuestion!.enabled : props().canSend === false) {
            if (key?.mouse) restoreComposerFocus(frame, coreId);
            return;
          }
          props().onSend?.(key?.mouse !== undefined && key.ctrl ? { alternate: true } : undefined);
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
      const order = [...PICKER_COLUMN_AREAS, ...footerAreas()];
      const index = Math.max(0, order.indexOf(state.pickerFocusArea));
      state.pickerFocusArea = order[(index + direction + order.length) % order.length] ?? "models";
    }

    function adjustFooterControl(area: ComposerPickerFocusArea, direction: 1 | -1): boolean {
      if (area === PERMISSIONS_AREA) {
        const modes = supportedModes();
        const current = modes.indexOf(normalizeComposerRuntimeMode(props().runtimeMode, defaultRuntimeMode()));
        const next = modes[(Math.max(0, current) + direction + modes.length) % modes.length];
        if (next === undefined) return false;
        setRuntimeMode(next);
        return true;
      }
      const control = pickerOptionControls().find((candidate) => candidate.id === area);
      if (!control) return false;
      const next = stepComposerModelOptionControl(control, direction);
      if (next === null) return false;
      setModelOption(control, next);
      return true;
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
      const order = footerAreas();
      const index = order.indexOf(state.pickerFocusArea);
      if (index < 0) return false;
      const next = index + direction;
      if (next < 0) {
        state.pickerFocusArea = "models";
        return true;
      }
      if (next >= order.length) return true;
      state.pickerFocusArea = order[next] ?? "models";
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
      const [, area, ...rest] = value.split(":");
      const itemValue = rest.join(":");
      if (area === undefined) return false;
      if (area === PERMISSIONS_AREA) {
        if (!(COMPOSER_RUNTIME_MODE_ORDER as readonly string[]).includes(itemValue)) return false;
        setRuntimeMode(itemValue as ComposerRuntimeMode);
        state.pickerFocusArea = area;
        return true;
      }
      const control = pickerOptionControls().find((candidate) => candidate.id === area);
      if (!control) return false;
      setModelOption(control, itemValue);
      state.pickerFocusArea = area;
      return true;
    }

    function activateMenuItem(kind: ComposerMenuKind, index: number, key: Key | null, frame: Frame, coreId: string): boolean {
      const item = menuItems(kind)[index];
      if (!item) return false;
      if (kind === "permissions") {
        setRuntimeMode(item.value as ComposerRuntimeMode);
      } else if (item.entry) {
        props().onRestoreStashEntry?.(item.entry);
      }
      setMenuOpen(kind, false, key, frame, coreId);
      return true;
    }

    function deleteStashEntryAt(index: number): boolean {
      const entry = menuItems("stash")[index]?.entry;
      if (!entry) return false;
      props().onDeleteStashEntry?.(entry);
      // Web's `handleDelete`: the highlight goes to the deleted entry's neighbor, the next one or else the previous.
      state.menuHighlighted = Math.max(0, Math.min(index, (props().stashEntries?.length ?? 1) - 2));
      context.redraw();
      return true;
    }

    function handleMenuKey(key: Key, frame: Frame, coreId: string): boolean {
      if (key.event === "release") return false;
      const kind = openMenuKind();
      if (kind === null) return false;
      if (key.name === "escape") {
        setMenuOpen(kind, false, key, frame, coreId);
        return true;
      }
      const items = menuItems(kind);
      if ((key.name === "up" || key.name === "down") && !key.ctrl && !key.alt && items.length > 0) {
        state.menuHighlighted = (state.menuHighlighted + (key.name === "down" ? 1 : items.length - 1)) % items.length;
        return true;
      }
      if (key.name === "enter" && key.alone) return activateMenuItem(kind, state.menuHighlighted, key, frame, coreId);
      if (kind === "stash" && (key.name === "delete" || key.name === "backspace" || (key.name === "char" && key.text.toLowerCase() === "x"))) {
        return deleteStashEntryAt(state.menuHighlighted);
      }
      if (kind === "permissions" && key.name === "char" && /^[1-4]$/.test(key.text)) {
        return activateMenuItem(kind, Number(key.text) - 1, key, frame, coreId);
      }
      // The menu is modal: swallow everything else instead of leaking it to the draft.
      return key.name === "char" || key.name === "paste" || key.name === "tab";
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

    /** The picker's scope while it is open: `modelPicker.previousProvider`, `nextProvider` and `jump.N`. */
    function pickerCommands(frame: Frame, coreId: string): CommandLookup {
      return (command) => {
        if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
          return () => {
            if (!pickerSearching()) movePickerProvider(command === "modelPicker.previousProvider" ? -1 : 1);
          };
        }
        const jump = modelPickerJumpIndexFromCommand(command);
        if (jump === null) return undefined;
        return (key) => {
          const option = visibleOptions()[jump];
          if (!option) return;
          const value = encodePickerValue(option.provider, option.model);
          state.pickerHighlighted = value;
          selectPickerValue(value, key, frame, coreId);
        };
      };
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
        const effort = effortControl();
        if (effort) setModelOption(effort, stepComposerModelOptionControl(effort, direction) ?? effort.current ?? "");
        return true;
      }
      if (key.name === "tab" && !key.ctrl && !key.alt) {
        if (state.pickerFocusArea === "providers") state.pickerFocusArea = "models";
        else if (state.pickerFocusArea === "models") state.pickerFocusArea = pickerSearching() ? (footerAreas()[0] ?? "models") : "providers";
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
          if (direction === -1) {
            if (!pickerSearching()) state.pickerFocusArea = "providers";
          } else {
            state.pickerFocusArea = footerAreas()[0] ?? "models";
          }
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
        const values = navigableValues();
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
      modelControls,
      pickerGroups,
      pickerOptions,
      pickerRows,
      pickerRailEntries,
      pickerSearching,
      pickerOptionControls,
      footerAreas,
      favoriteKeys,
      currentPickerValue,
      highlightedPickerOption,
      isPickerOpen,
      setPickerOpen,
      openMenuKind,
      setMenuOpen,
      menuItems,
      activateMenuItem,
      deleteStashEntryAt,
      handleMenuKey,
      stepEffort,
      activatePill,
      selectPickerValue,
      selectPickerProvider,
      togglePickerFavorite,
      activateFooterItem,
      setPickerQuery,
      handlePickerKey,
      pickerCommands,
    };
  },
  agent: (root) => ({
    state: {
      model: root.props.model ?? "",
      provider: root.props.provider ?? "",
      effort: root.api.modelControls().find((control) => control.role === "effort")?.current ?? "",
      runtimeMode: normalizeComposerRuntimeMode(root.props.runtimeMode, root.props.defaultRuntimeMode),
      stashCount: root.props.stashCount ?? 0,
      modelPickerOpen: root.api.isPickerOpen(),
      permissionsMenuOpen: root.api.openMenuKind() === "permissions",
    },
    items: root.api.providerOptions().map((option) => ({
      value: encodePickerValue(option.provider, option.model),
      label: `${option.providerLabel} ${option.label}`,
    })),
    actions: {
      openModelPicker: () => (root.api.setPickerOpen(true, null) ? "" : "already open"),
      closeModelPicker: () => (root.api.setPickerOpen(false, null) ? "" : "already closed"),
      openPermissionsMenu: () => (root.api.setMenuOpen("permissions", true, null) ? "" : "already open"),
      cycleEffort: () => {
        root.api.activatePill("effort", null, root.core.id, root.frame);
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
        const geometry = pickerGeometry(picker.rect, picker.api.pickerSearching(), picker.api.footerAreas().length);
        if (mouse.y < geometry.listY || mouse.y >= geometry.listY + geometry.listRows) return true;
        const direction = mouse.action === "scroll-down" ? 1 : -1;
        if (geometry.railColumns > 0 && mouse.x < geometry.inner.x + geometry.railColumns) {
          const count = picker.api.pickerRailEntries().length + 1;
          picker.state.pickerProviderOffset = Math.max(0, Math.min(Math.max(0, count - geometry.listRows), picker.state.pickerProviderOffset + direction));
          picker.state.pickerProviderManualScroll = true;
        } else {
          const count = picker.api.pickerRows().length;
          picker.state.pickerOffset = Math.max(0, Math.min(Math.max(0, count - geometry.listRows), picker.state.pickerOffset + direction));
          picker.state.pickerManualScroll = true;
        }
        return true;
      },
      draw: (picker) => {
        const { frame, rect } = picker;
        if (rect.columns < 24 || rect.rows < 7) return;
        // Capture phase: the provider steps are the picker's own chords, ahead of its search and list keys.
        shortcuts.registerDrawn(frame, picker.api.pickerCommands(frame, picker.core.id), {
          capture: true,
          keybindings: () => picker.props.keybindings ?? effectiveKeymap(),
          context: () => ({ modelPickerOpen: true, composerFocus: false }),
        });
        const popover = surfacePalette(frame, false);
        const selectedSurface = surfacePalette(frame, true);
        paintModelPickerSurface(frame, rect, popover.base);
        // Web's picker has no border title or match counter: the search field is the header.
        drawBox(frame.cells, rect, { border: "rounded", style: popover.border });
        const query = picker.state.pickerQuery;
        const searching = picker.api.pickerSearching();
        const footerDefinitions = [
          ...picker.api.pickerOptionControls().map((control) => ({
            area: control.id,
            label: control.label,
            danger: undefined as string | undefined,
            values: control.values.map((value) => ({ value: value.value, label: value.label, active: value.value === control.current })),
          })),
          {
            area: PERMISSIONS_AREA,
            label: "Permissions",
            danger: "full-access" as string | undefined,
            values: COMPOSER_RUNTIME_MODE_ORDER.map((mode) => ({
              value: mode,
              label: composerRuntimeModeSegmentLabel(mode),
              active: mode === normalizeComposerRuntimeMode(picker.props.runtimeMode, picker.props.defaultRuntimeMode),
            })),
          },
        ];
        const geometry = pickerGeometry(rect, searching, footerDefinitions.length);
        const { inner, railColumns, rightX, rightColumns, footerRows, contentRows, separatorY, footerY, listY, listRows } = geometry;
        if (inner.columns < 20 || inner.rows < 5) return;
        PickerCloseButton(picker, { x: rect.x + rect.columns - 4, y: rect.y, columns: 3, rows: 1 }, (item) => {
          text(item.frame, item.rect.x + 1, item.rect.y, "×", popover.muted, item.rect);
        }, { value: "close", label: "Close model picker" });

        const favoriteKeys = picker.api.favoriteKeys();

        if (railColumns > 0) {
          text(frame, inner.x, inner.y, "Providers", popover.bold, {
            x: inner.x,
            y: inner.y,
            columns: railColumns,
            rows: 1,
          });
          for (let row = 0; row < contentRows; row += 1) {
            text(frame, inner.x + railColumns, inner.y + row, "│", popover.rule, inner);
          }
        }

        text(frame, rightX, inner.y, "/", popover.accent, {
          x: rightX,
          y: inner.y,
          columns: rightColumns,
          rows: 1,
        });
        const searchColumns = Math.max(0, rightColumns - 2);
        const queryRect: Rect = { x: rightX + 2, y: inner.y, columns: searchColumns, rows: 1 };
        const clearColumns = query ? 4 : 0;
        const queryColumns = Math.max(0, queryRect.columns - clearColumns);
        if (query) {
          text(frame, queryRect.x, queryRect.y, truncate(query, queryColumns), popover.text, queryRect);
        } else {
          text(frame, queryRect.x, queryRect.y, picker.props.webComposer === true ? "Search models..." : "filter provider or model…", popover.muted, queryRect);
        }
        PickerSearch(picker, { x: rightX, y: inner.y, columns: rightColumns, rows: 1 }, null, { value: "search", label: "Search models" });
        if (query && queryColumns > 0) {
          const clearX = queryRect.x + Math.min(widthOf(query), queryColumns) + 1;
          if (clearX + 3 <= queryRect.x + queryRect.columns) {
            PickerSearchClear(picker, { x: clearX, y: queryRect.y, columns: 3, rows: 1 }, (item) => {
              text(item.frame, item.rect.x, item.rect.y, "[×]", popover.accent, item.rect);
            }, { value: "clear", label: "Clear model search" });
          }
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
        for (let rowIndex = 0; railColumns > 0 && rowIndex < listRows; rowIndex += 1) {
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
          const selectedRailEntry = railRows[selectedRailIndex]?.entry ?? null;
          const setupReason = selectedRailEntry?.options.find((option) => option.unavailableReason !== undefined)?.unavailableReason;
          if (!query && selectedRailEntry?.status === "setup") {
            text(frame, listRect.x + 1, listRect.y, "Setup required", popover.warning, listRect);
            if (setupReason !== undefined && listRect.rows > 1) {
              text(frame, listRect.x + 1, listRect.y + 1, truncate(setupReason, Math.max(0, listRect.columns - 1)), popover.muted, listRect);
            }
          } else {
            text(
              frame,
              listRect.x + 1,
              listRect.y,
              picker.state.pickerProviderSelection === "favorites" && !query ? "No favorites yet" : "No models found",
              popover.muted,
              listRect,
            );
          }
        } else {
          const current = picker.api.currentPickerValue();
          const highlightedRow = rows.findIndex((row) => row.kind !== "header" && row.value === current);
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
            if (row.kind === "legacy-toggle") {
              PickerItem(
                picker,
                rowRect,
                (item) => {
                  const active = item.value === current;
                  if (active) paint(item.frame, rowRect, selectedSurface.base);
                  const surface = active ? selectedSurface : popover;
                  text(item.frame, rowRect.x + 2, y, `${row.expanded ? "▾" : "▸"} ${row.expanded ? "Show less" : "Show more"}`, surface.accent, rowRect);
                },
                { value: row.value, label: row.expanded ? "Show less" : "Show more" },
              );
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
                const hovered = item.state.pickerHover === item.value;
                const favorite = favoriteKeys.has(composerProviderModelKey(row.option.provider, row.option.model));
                const unavailable = row.option.isUnavailable === true || row.option.unavailableReason !== undefined || isUnavailableAuthStatus(row.option.authStatus);
                const style = active || selected
                  ? selectedSurface.text
                  : unavailable
                    ? popover.muted
                    : popover.text;
                if (active || selected) paint(item.frame, rowRect, selectedSurface.base);
                const markerStyle = active || selected ? selectedSurface.accent : popover.muted;
                const badges = composerModelPickerBadges(row.option as ComposerModelPickerOption);
                const starX = rowRect.x + rowRect.columns - 1;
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
                // Web's row order is name, selected check, muted subProvider, compact badges, then ★.
                const availableColumns = Math.max(0, starX - labelX - 1);
                const subProvider = row.option.subProviderLabel ?? row.option.subProvider;
                const subProviderWidth = subProvider === undefined || subProvider.length === 0
                  ? 0
                  : Math.min(widthOf(subProvider), 14, Math.max(0, Math.floor(availableColumns / 3)));
                const badgeWidths = badges.map((badge) => widthOf(badge) + 1);
                const badgesWidth = badgeWidths.reduce((sum, width) => sum + width, 0);
                const selectedWidth = selected ? 2 : 0;
                const suffixWidth = selectedWidth + (subProviderWidth > 0 ? subProviderWidth + 1 : 0) + badgesWidth;
                const displayName = composerModelRowDisplayName(row.option);
                const minimumLabelColumns = Math.min(widthOf(displayName), Math.min(8, availableColumns));
                const labelColumns = Math.max(minimumLabelColumns, availableColumns - suffixWidth);
                const shownLabel = truncate(displayName, labelColumns);
                drawMatches(
                  item.frame,
                  labelX,
                  y,
                  shownLabel,
                  query,
                  style,
                  rowRect,
                  active || selected ? selectedSurface.match : popover.match,
                );
                let suffixX = labelX + widthOf(shownLabel);
                const suffixEndX = starX - 1;
                if (selected && suffixX + 2 <= suffixEndX) {
                  text(item.frame, suffixX + 1, y, "✓", markerStyle, rowRect);
                  suffixX += 2;
                }
                if (subProviderWidth > 0 && suffixX + subProviderWidth + 1 <= suffixEndX) {
                  text(
                    item.frame,
                    suffixX + 1,
                    y,
                    truncate(subProvider ?? "", subProviderWidth),
                    active || selected ? selectedSurface.muted : popover.muted,
                    rowRect,
                  );
                  suffixX += subProviderWidth + 1;
                }
                for (const badge of badges) {
                  const badgeWidth = widthOf(badge);
                  if (suffixX + badgeWidth + 1 > suffixEndX) break;
                  const badgeStyle = badge.toLowerCase() === "unavailable"
                    ? (active || selected ? selectedSurface.warning : popover.warning)
                    : (active || selected ? selectedSurface.accent : popover.accent);
                  text(item.frame, suffixX + 1, y, badge, badgeStyle, rowRect);
                  suffixX += badgeWidth + 1;
                }
                // `★` is always shown for a favorite; the empty `☆` appears only on the hovered or highlighted row.
                if (favorite || active || hovered) {
                  text(
                    item.frame,
                    starX,
                    y,
                    favorite ? "★" : "☆",
                    favorite ? (active || selected ? selectedSurface.warning : popover.warning) : (active || selected ? selectedSurface.muted : popover.muted),
                    rowRect,
                  );
                }
              },
              { value: row.value, label: `${row.option.providerLabel} ${composerModelRowDisplayName(row.option)}` },
            );
          }
        }

        if (railColumns > 0 && picker.state.pickerProviderOffset > 0) {
          text(frame, inner.x + railColumns - 1, listY, "▲", popover.accent, inner);
        }
        if (railColumns > 0 && picker.state.pickerProviderOffset + listRows < railRows.length) {
          text(frame, inner.x + railColumns - 1, listY + listRows - 1, "▼", popover.accent, inner);
        }
        if (listScrollable) {
          const scrollX = rightX + rightColumns - 1;
          if (picker.state.pickerOffset > 0) text(frame, scrollX, listY, "▲", popover.accent, inner);
          if (picker.state.pickerOffset + listRows < rows.length) {
            text(frame, scrollX, listY + listRows - 1, "▼", popover.accent, inner);
          }
        }
        if (footerRows > 0) text(frame, inner.x, separatorY, "─".repeat(inner.columns), popover.rule, inner);
        // When the footer is cut short it keeps the first controls and always ends with Permissions.
        const visibleFooter = footerDefinitions.length <= footerRows
          ? footerDefinitions
          : [...footerDefinitions.slice(0, Math.max(0, footerRows - 1)), footerDefinitions[footerDefinitions.length - 1]!];
        for (let footerIndex = 0; footerIndex < visibleFooter.length && footerIndex < footerRows; footerIndex += 1) {
          const definition = visibleFooter[footerIndex];
          if (!definition) continue;
          const y = footerY + footerIndex;
          if (y >= inner.y + inner.rows) break;
          const rowRect: Rect = { x: inner.x, y, columns: inner.columns, rows: 1 };
          const focused = picker.state.pickerFocusArea === definition.area;
          // A focused row is one solid selected band (label gutter and segment gaps included).
          if (focused) paint(frame, rowRect, selectedSurface.base);
          text(frame, rowRect.x, y, truncate(definition.label, 11), focused ? selectedSurface.bold : popover.muted, rowRect);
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
                    : definition.danger !== undefined && segment.value === definition.danger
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
        if (mouse?.action === "move") {
          // Hover reveals the `☆` affordance on the row under the pointer.
          if (item.state.pickerHover !== item.value) {
            item.state.pickerHover = item.value;
            item.frame.redraw();
          }
          return false;
        }
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        if (item.value.startsWith("toggle:")) return false;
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

    // ----- Permissions and Stash menus -----
    const MenuBackdrop = slot("menu-backdrop", {
      trap: true,
      keys: (key, part) => {
        if (key.name !== "escape") return false;
        const kind = part.api.openMenuKind();
        if (kind === null) return false;
        part.api.setMenuOpen(kind, false, key, part.frame, part.core.id);
        return true;
      },
      mouse: (key, part) => {
        if (key.mouse?.action === "press" && key.mouse.button === "left") {
          const kind = part.api.openMenuKind();
          if (kind !== null) part.api.setMenuOpen(kind, false, key, part.frame, part.core.id);
          return true;
        }
        return false;
      },
    });

    const MenuItemRow = slot("menu-item", {
      mouse: (key) => swallowWheel(key),
      press: (item, key) => {
        const kind = item.api.openMenuKind();
        if (kind === null) return;
        item.api.activateMenuItem(kind, Number.parseInt(item.value, 10), key, item.frame, item.core.id);
      },
    });

    const MenuItemDelete = slot("menu-item-delete", {
      mouse: (key) => swallowWheel(key),
      press: (item) => {
        item.api.deleteStashEntryAt(Number.parseInt(item.value, 10));
      },
    });

    const Menu = slot("menu", {
      focusable: true,
      trap: true,
      keys: (key, menu) => menu.api.handleMenuKey(key, menu.frame, menu.core.id),
      mouse: (key) => swallowWheel(key),
      draw: (menu) => {
        const kind = menu.api.openMenuKind();
        if (kind === null) return;
        const { frame, rect } = menu;
        const popover = surfacePalette(frame, false);
        const selectedSurface = surfacePalette(frame, true);
        paintModelPickerSurface(frame, rect, popover.base);
        const inner = drawBox(frame.cells, rect, { border: "rounded", style: popover.border });
        if (inner.columns < 10 || inner.rows < 2) return;
        const items = menu.api.menuItems(kind);
        text(frame, inner.x + 1, inner.y, kind === "permissions" ? "Permissions" : "Stashed prompts", popover.muted, inner);
        const listRows = Math.max(1, inner.rows - 1);
        const highlighted = Math.max(0, Math.min(items.length - 1, menu.state.menuHighlighted));
        const offset = scrollIntoView(0, highlighted, listRows, items.length);
        if (items.length === 0) {
          text(frame, inner.x + 1, inner.y + 1, "Nothing stashed", popover.muted, inner);
        }
        for (let rowIndex = 0; rowIndex < listRows; rowIndex += 1) {
          const index = offset + rowIndex;
          const item = items[index];
          if (!item) break;
          const y = inner.y + 1 + rowIndex;
          const rowRect: Rect = { x: inner.x, y, columns: inner.columns, rows: 1 };
          const active = index === highlighted;
          const surface = active ? selectedSurface : popover;
          if (active) paint(frame, rowRect, selectedSurface.base);
          const rowInner: Rect = { ...rowRect, columns: Math.max(1, rowRect.columns - (kind === "stash" ? 4 : 0)) };
          MenuItemRow(menu, rowInner, (part) => {
            text(part.frame, part.rect.x, y, item.active ? "✓" : " ", surface.accent, part.rect);
            const danger = kind === "permissions" && item.value === "full-access";
            text(part.frame, part.rect.x + 2, y, item.icon, danger ? surface.danger : surface.text, part.rect);
            if (kind === "permissions") {
              const nameColumns = 18;
              text(part.frame, part.rect.x + 4, y, truncate(item.label, nameColumns), item.active ? surface.bold : surface.text, part.rect);
              const descriptionX = part.rect.x + 4 + nameColumns + 1;
              text(part.frame, descriptionX, y, truncate(item.description, Math.max(0, part.rect.x + part.rect.columns - descriptionX)), surface.muted, part.rect);
            } else {
              text(part.frame, part.rect.x + 4, y, truncate(item.label, Math.max(0, part.rect.columns - 4)), surface.text, part.rect);
            }
          }, { value: String(index), label: item.label });
          if (kind === "stash") {
            MenuItemDelete(menu, { x: rowRect.x + rowRect.columns - 3, y, columns: 3, rows: 1 }, (part) => {
              text(part.frame, part.rect.x + 1, y, "×", surface.danger, part.rect);
            }, { value: String(index), label: "Delete stashed prompt" });
          }
        }
      },
    });

    return {
      Root,
      ModelPill,
      EffortPill,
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
      MenuBackdrop,
      Menu,
      MenuItemRow,
      MenuItemDelete,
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
  /** Controlled open state of the Permissions menu (`composer.mode`). */
  readonly permissionsMenuOpen?: boolean;
  readonly defaultPermissionsMenuOpen?: boolean;
  readonly onPermissionsMenuOpenChange?: (open: boolean, details: ChangeDetails) => void;
  /** The user's default permission mode; the chip shows only while the thread differs. Defaults to the server setting. */
  readonly defaultRuntimeMode?: ComposerRuntimeMode;
  readonly stashCount?: number;
  readonly stashStore?: ComposerStashStore;
  readonly stashThreadId?: string;
  /** Called with the restored entry (popped or picked). Defaults to putting its text back into the composer draft. */
  readonly onRestoreStash?: (entry: ComposerStashEntry) => void;
  /** Escape hatch for hosts that manage stash popping themselves (no `stashStore`). */
  readonly onPopStash?: () => void;
  readonly onSend?: (options?: { readonly alternate?: boolean }) => void;
  readonly webComposer?: boolean;
  readonly favoriteModels?: readonly ComposerModelFavoriteRef[];
  readonly onToggleModelFavorite?: (provider: string, model: string) => void;
  readonly popoverAnchorRect?: Rect;
  readonly deferPopover?: boolean;
}

/**
 * Commands the controls bar can run on behalf of global keybindings. The bar registers them every frame
 * because it alone knows the stash store and thread; `platform/keybindings.ts` invokes them by name.
 */
export interface ComposerCommandHandlers {
  /** `composer.stash`: stashes a non-empty draft, or restores the newest stashed prompt into an empty one. */
  readonly stash?: () => boolean;
}

let composerCommandHandlers: ComposerCommandHandlers = {};

export function setComposerCommandHandlers(handlers: ComposerCommandHandlers): void {
  composerCommandHandlers = handlers;
}

export function invokeComposerCommand(name: keyof ComposerCommandHandlers): boolean {
  return composerCommandHandlers[name]?.() ?? false;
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

/** The environment the composer sends to: the open draft's or the active thread's. */
function composerEnvironmentId(state: TuiAppState): string | undefined {
  return state.activeDraft?.environmentId ??
    state.threads.find((thread) => thread.id === state.activeThreadId)?.environmentId ??
    state.activeEnvironmentId ??
    undefined;
}

/** Web `useEnvironmentModelPreferences`: the environment's favourites, or this device's legacy ones. */
function composerFavoriteModels(state: TuiAppState): readonly ComposerModelFavoriteRef[] {
  const { favorites } = T3Shared.ServerSettingsShared.resolveModelPreferences(
    state.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    clientSettingsOf(state),
  );
  return favorites.map((favorite) => ({ provider: String(favorite.provider), model: favorite.model }));
}

function toggleComposerFavorite(
  state: TuiAppState,
  actions: TuiAppActions,
  provider: string,
  model: string,
): void {
  void actions.toggleModelFavorite?.(provider, model, composerEnvironmentId(state));
}

/**
 * One-line integration helper for `app.ts`: render the controls bar for the current app state and
 * wire every pill to the corresponding optional `TuiAppActions` method.
 */
/** The send pill's question state, or nothing. Compact labels where the bar is narrow, as web's `compact`. */
function pendingQuestionProps(state: TuiAppState, columns: number): { readonly pendingQuestion?: { readonly label: string; readonly enabled: boolean } } {
  const pill = pendingQuestionPill(state, columns < 48);
  return pill === null ? {} : { pendingQuestion: pill };
}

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
  // With nothing selected, the first available model: what a send uses (`resolveComposerModel`).
  const model =
    controls?.model ??
    state.settings.defaultModel ??
    (providerModels.find((option) => option.isUnavailable !== true) ?? providerModels[0])?.model;
  const provider =
    controls?.provider ??
    state.settings.defaultProvider ??
    providerModels.find((option) => option.model === model)?.provider;

  const stashThreadId = extra.stashThreadId ?? state.activeThreadId ?? "__default__";
  const stashStore = extra.stashStore;
  const storeCount = stashStore?.count(stashThreadId);
  const stashCount = extra.stashCount ?? storeCount ?? 0;
  const restoreEntry = (entry: ComposerStashEntry) => {
    if (extra.onRestoreStash) extra.onRestoreStash(entry);
    else actions.updateComposerDraft(entry.text);
  };
  const popStash =
    extra.onPopStash ??
    (stashStore
      ? () => {
          const entry = stashStore.pop(stashThreadId);
          if (entry) restoreEntry(entry);
        }
      : undefined);
  const stashEntries = stashStore?.list(stashThreadId);

  const hasContent =
    state.composerDraft.trim().length > 0 ||
    (state.composerAttachments?.length ?? 0) > 0 ||
    (state.pendingContextReferences?.length ?? 0) > 0;
  const canSend = hasContent && (state.activeThreadId !== null || state.activeDraft != null);
  const serverDefaultMode = state.serverConfig?.settings.defaultRuntimeMode as ComposerRuntimeMode | undefined;
  const defaultRuntimeMode = extra.defaultRuntimeMode ?? serverDefaultMode ?? DEFAULT_COMPOSER_RUNTIME_MODE;
  const supportedRuntimeModes = state.serverConfig?.providers.find(
    (candidate) => candidate.instanceId === provider,
  )?.supportedRuntimeModes as readonly ComposerRuntimeMode[] | undefined;
  const clientSettings = clientSettingsOf(state);

  const stash = () => {
    if (!stashStore) return false;
    if (state.composerDraft.length > 0) {
      if (stashStore.stash(stashThreadId, state.composerDraft) === null) return false;
      actions.updateComposerDraft("");
      return true;
    }
    const entry = stashStore.pop(stashThreadId);
    if (!entry) return false;
    restoreEntry(entry);
    return true;
  };
  // The palette runs the stash through the composer's registered action; the key reaches it in the capture
  // phase while the composer draws, so no focused widget (the terminal, the picker's search) swallows it.
  setComposerCommandHandlers({ stash });
  shortcuts.registerDrawn(frame, { "composer.stash": stash }, { capture: true });

  ComposerControlsBar.Root(
    frame,
    {
      id: extra.id ?? "t3-composer-controls",
      label: "Composer controls",
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      ...(controls?.effort === undefined ? {} : { effort: controls.effort }),
      runtimeMode: controls?.runtimeMode ?? defaultRuntimeMode,
      defaultRuntimeMode,
      ...(supportedRuntimeModes === undefined ? {} : { supportedRuntimeModes }),
      ...(clientSettings.effortDisplay === undefined ? {} : { effortDisplay: clientSettings.effortDisplay }),
      keybindings: effectiveKeymap(state.resolvedKeybindings),
      providerModels,
      unifiedModelPicker: extra.webComposer === true
        ? true
        : (state.settings.providerModels?.length ?? 0) > 0,
      ...(extra.webComposer === undefined ? {} : { webComposer: extra.webComposer }),
      stashCount,
      ...(stashEntries === undefined ? {} : { stashEntries }),
      canStopRun: state.canStopRun === true,
      composerRunning: state.composerRunning ?? state.canStopRun === true,
      canSend,
      ...(state.queuedRunEdit == null ? {} : { editingQueuedMessage: true }),
      ...pendingQuestionProps(state, rect.columns),
      ...(clientSettings.followUpBehavior === undefined ? {} : { followUpBehavior: clientSettings.followUpBehavior }),
      ...(state.composerCanSteer === undefined ? {} : { canSteer: state.composerCanSteer }),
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
      ...(extra.permissionsMenuOpen === undefined ? {} : { permissionsMenuOpen: extra.permissionsMenuOpen }),
      ...(extra.defaultPermissionsMenuOpen === undefined
        ? {}
        : { defaultPermissionsMenuOpen: extra.defaultPermissionsMenuOpen }),
      ...(extra.onPermissionsMenuOpenChange === undefined
        ? {}
        : { onPermissionsMenuOpenChange: extra.onPermissionsMenuOpenChange }),
      ...(actions.selectProviderModel === undefined
        ? {}
        : { onSelectProviderModel: actions.selectProviderModel }),
      onSelectModel: (model) => actions.selectModel(model),
      ...(actions.setEffort === undefined ? {} : { onSetEffort: actions.setEffort }),
      ...(actions.setModelOption === undefined ? {} : { onSetModelOption: actions.setModelOption }),
      ...(actions.setRuntimeMode === undefined ? {} : { onSetRuntimeMode: actions.setRuntimeMode }),
      ...(popStash === undefined ? {} : { onPopStash: popStash }),
      ...(stashStore === undefined
        ? {}
        : {
            onRestoreStashEntry: (entry: ComposerStashEntry) => {
              const restored = stashStore.restore(stashThreadId, entry.id);
              if (restored) restoreEntry(restored);
            },
            onDeleteStashEntry: (entry: ComposerStashEntry) => {
              stashStore.remove(stashThreadId, entry.id);
            },
          }),
      favoriteModels: extra.favoriteModels ?? composerFavoriteModels(state),
      onToggleModelFavorite:
        extra.onToggleModelFavorite ?? ((provider, model) => toggleComposerFavorite(state, actions, provider, model)),
      ...(actions.stopActiveRun === undefined ? {} : { onStopRun: actions.stopActiveRun }),
      onSend:
        extra.onSend ??
        (() => {
          if (hasContent) actions.submitComposer(state.composerDraft);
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
        else if (pill.kind === "runtime-mode") ComposerControlsBar.RuntimeModePill(bar, pillRect, null, item);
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

      const popoverAnchor = extra.popoverAnchorRect ?? rect;
      const defer = (id: string, render: () => void) => {
        if (extra.deferPopover === true) deferComposerPopover(frame, { id: `${bar.core.id}/${id}`, render });
        else render();
      };
      if (bar.api.isPickerOpen()) {
        const pickerRect = resolveComposerModelPickerRect(
          frame.rect,
          popoverAnchor,
          extra.maxPickerRows ?? Math.max(6, Math.min(8, rect.y - 4)),
        );
        defer("picker", () => {
          ComposerControlsBar.PickerBackdrop(bar, frame.rect);
          ComposerControlsBar.Picker(bar, pickerRect);
        });
      }
      const menuKind = bar.api.openMenuKind();
      if (menuKind !== null) {
        // The menu opens above the card, aligned with the chip that owns it (or the bar's left edge).
        const owner = laidOut.find((pill) => pill.kind === (menuKind === "permissions" ? "runtime-mode" : "stash"));
        const anchor: Rect = { ...popoverAnchor, x: Math.max(popoverAnchor.x, owner === undefined ? popoverAnchor.x : rect.x + owner.x - 1) };
        const menuRect = resolveComposerMenuRect(
          frame.rect,
          anchor,
          Math.max(1, bar.api.menuItems(menuKind).length),
          menuKind === "permissions" ? 78 : 60,
        );
        defer("menu", () => {
          ComposerControlsBar.MenuBackdrop(bar, frame.rect);
          ComposerControlsBar.Menu(bar, menuRect);
        });
      }
    },
  );
}
