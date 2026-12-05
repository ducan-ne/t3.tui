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
  type Controllable,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
} from "tui";
import { drawProviderIcon } from "../ui/graphics/providerIcons.ts";
import type {
  ComposerInteractionMode,
  ComposerRuntimeMode,
  ProviderModelOption,
  TuiAppActions,
  TuiAppState,
} from "../ui/types.ts";
import type { ComposerStashEntry, ComposerStashStore } from "./stashStore.ts";
import {
  composerModelEffortOptions,
  composerModelPickerBadges,
  composerModelSupportsEffort,
  decodeComposerModelPickerValue,
  encodeComposerModelPickerValue,
  groupComposerModelPickerOptions,
  paintModelPickerSurface,
  rankComposerModelPickerOptions,
  type ComposerModelPickerOption,
} from "./modelPicker.ts";

export const COMPOSER_EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;
export const COMPOSER_RUNTIME_MODE_ORDER = ["sandbox", "approval-required", "full-access"] as const;

export type ComposerControlPillKind =
  | "model"
  | "effort"
  | "interaction-mode"
  | "runtime-mode"
  | "stash"
  | "stop";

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
  readonly interactionMode?: ComposerInteractionMode;
  readonly providerModels?: readonly ProviderModelOption[];
  readonly unifiedModelPicker?: boolean;
  readonly stashCount?: number;
  readonly canStopRun?: boolean;
  /** The one-row bar's rect. The model picker floats above it without changing layout height. */
  readonly anchorRect?: Rect;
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
  readonly onPopStash?: () => void;
  readonly onRestoreStash?: () => void;
  readonly onStopRun?: () => void;
  readonly onStopActiveRun?: () => void;
}

interface ComposerControlsBarState {
  readonly pickerOpen: Controllable<boolean>;
  pickerQuery: string;
  pickerHighlighted: string;
  pickerOffset: number;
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
    activatePill(
      kind: ComposerControlPillKind,
      key: Key | null,
      coreId: string,
      frame: Frame,
    ): void;
  };
}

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
  const index = COMPOSER_RUNTIME_MODE_ORDER.indexOf(current);
  if (index < 0) return direction === 1 ? "sandbox" : "full-access";
  const next = (index + direction + COMPOSER_RUNTIME_MODE_ORDER.length) % COMPOSER_RUNTIME_MODE_ORDER.length;
  return COMPOSER_RUNTIME_MODE_ORDER[next] ?? "sandbox";
}

export function toggleComposerInteractionMode(current: ComposerInteractionMode): ComposerInteractionMode {
  return current === "plan" ? "default" : "plan";
}

export function composerRuntimeModeLabel(mode: ComposerRuntimeMode): string {
  return mode === "approval-required" ? "approval" : mode;
}

/** Fuzzy-filters provider/model choices with the same ranking implementation as the web picker. */
export function filterProviderModelOptions(
  options: readonly ProviderModelOption[],
  query: string,
): ProviderModelOption[] {
  return rankComposerModelPickerOptions(options as readonly ComposerModelPickerOption[], query);
}

function scoredProviderModelOptions(
  options: readonly ProviderModelOption[],
  query: string,
): readonly { option: ProviderModelOption; index: number; score: number }[] {
  const ranked = rankComposerModelPickerOptions(options as readonly ComposerModelPickerOption[], query);
  return ranked.map((option) => ({ option, index: options.indexOf(option), score: 0 }));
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
  let visible: Mutable[] = pills.map((pill) => ({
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
  const columns = Math.max(18, Math.min(58, frameRect.columns - 2));
  const listRows = Math.max(3, maxPickerRows);
  const rows = Math.max(5, Math.min(listRows + 4, Math.max(5, frameRect.rows - 1)));
  const maxX = frameRect.x + Math.max(0, frameRect.columns - columns);
  const x = clamp(anchorRect.x, frameRect.x, maxX);
  const maxY = frameRect.y + Math.max(0, frameRect.rows - rows);
  let y = anchorRect.y - rows;
  if (y < frameRect.y) y = anchorRect.y + anchorRect.rows;
  y = clamp(y, frameRect.y, maxY);
  return { x, y, columns: Math.min(columns, frameRect.columns), rows: Math.min(rows, frameRect.rows) };
}

function pillStyle(part: PillPartLike, kind: ComposerControlPillKind): StyleInput | number {
  if (part.focused) return part.frame.theme.highlight;
  switch (kind) {
    case "model":
      return { fg: 4, bold: true };
    case "effort":
      return { fg: 6 };
    case "interaction-mode":
      return (part.props.interactionMode ?? "default") === "plan" ? { fg: 3, bold: true } : { dim: true };
    case "runtime-mode": {
      const mode = part.props.runtimeMode ?? "sandbox";
      if (mode === "full-access") return { fg: 1, bold: true };
      if (mode === "approval-required") return { fg: 3 };
      return { dim: true };
    }
    case "stash":
      return { fg: 5 };
    case "stop":
      return { fg: 1, bold: true };
  }
}

function drawPill(part: PillPartLike, kind: ComposerControlPillKind): void {
  const pill = part.api.pill(kind);
  if (!pill) return;
  text(
    part.frame,
    part.rect.x,
    part.rect.y,
    truncate(pill.label, part.rect.columns),
    pillStyle(part, kind),
    part.rect,
  );
  if (kind === "model" && part.props.unifiedModelPicker === true && part.rect.x >= 2) {
    drawProviderIcon(
      part.frame,
      { x: Math.max(0, part.rect.x - 2), y: part.rect.y, columns: 2, rows: 1 },
      part.props.provider ?? part.props.model ?? "",
    );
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

/**
 * The compact composer controls ecosystem primitive: clickable/focusable model, effort, mode,
 * runtime, stash, and stop pills plus a floating fuzzy provider/model picker. Colors deliberately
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

    function pill(kind: ComposerControlPillKind): ComposerControlPill | undefined {
      return pills().find((candidate) => candidate.kind === kind);
    }

    function pills(): ComposerControlPill[] {
      const runtimeMode = props().runtimeMode ?? "sandbox";
      const interactionMode = props().interactionMode ?? "default";
      const unified = props().unifiedModelPicker === true && providerOptions().length > 0;
      const out: ComposerControlPill[] = [
        {
          kind: "model",
          label: unified ? `[${displayModel()} ▾] · ${displayEffort()}` : `[${displayModel()} ▾]`,
          priority: 90,
        },
        ...(unified ? [] : [{ kind: "effort" as const, label: `[effort: ${displayEffort()}]`, priority: 50 }]),
        { kind: "interaction-mode", label: `[${interactionMode}]`, priority: 80 },
        { kind: "runtime-mode", label: `[${composerRuntimeModeLabel(runtimeMode)}]`, priority: 70 },
      ];
      const stashCount = props().stashCount ?? 0;
      if (stashCount > 0) out.push({ kind: "stash", label: `[stash: ${stashCount}]`, priority: 60 });
      if (props().canStopRun === true) out.push({ kind: "stop", label: "[■ stop]", priority: 100 });
      return out;
    }

    function pickerGroups(): ProviderModelOptionGroup[] {
      return groupComposerModelPickerOptions(providerOptions(), state.pickerQuery).map((group) => ({
        provider: group.provider ?? group.key,
        providerLabel: group.label,
        options: group.options,
      }));
    }

    function pickerOptions(): ProviderModelOption[] {
      return pickerGroups().flatMap((group) => group.options);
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

    function resetPickerState(): void {
      state.pickerQuery = "";
      state.pickerOffset = 0;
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
      notifyProviderModel(selected.provider, selected.model);
      setPickerOpen(false, key, frame, coreId);
      return true;
    }

    function activatePill(kind: ComposerControlPillKind, key: Key | null, coreId: string, frame: Frame): void {
      switch (kind) {
        case "model":
          setPickerOpen(!isPickerOpen(), key, frame, coreId);
          return;
        case "effort":
          (props().onSetEffort ?? props().onEffortChange)?.(cycleComposerEffort(displayEffort()));
          return;
        case "interaction-mode":
          (props().onSetInteractionMode ?? props().onInteractionModeChange)?.(
            toggleComposerInteractionMode(props().interactionMode ?? "default"),
          );
          return;
        case "runtime-mode":
          (props().onSetRuntimeMode ?? props().onRuntimeModeChange)?.(
            cycleComposerRuntimeMode(props().runtimeMode ?? "sandbox"),
          );
          return;
        case "stash":
          (props().onPopStash ?? props().onRestoreStash)?.();
          return;
        case "stop":
          (props().onStopRun ?? props().onStopActiveRun)?.();
          return;
      }
    }

    function editPickerQuery(key: Key): boolean {
      if (key.name === "paste") {
        state.pickerQuery += key.text.replace(/[\r\n]+/g, " ");
        state.pickerHighlighted = initialPickerHighlight(false);
        state.pickerOffset = 0;
        return true;
      }
      if (key.name === "backspace") {
        if (state.pickerQuery.length === 0) return false;
        state.pickerQuery = state.pickerQuery.slice(0, beforeCluster(state.pickerQuery, state.pickerQuery.length));
        state.pickerHighlighted = initialPickerHighlight(false);
        state.pickerOffset = 0;
        return true;
      }
      if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "u") {
        state.pickerQuery = "";
        state.pickerHighlighted = initialPickerHighlight(false);
        state.pickerOffset = 0;
        return true;
      }
      if (key.name === "char" && !key.ctrl && !key.alt) {
        state.pickerQuery += key.text;
        state.pickerHighlighted = initialPickerHighlight(false);
        state.pickerOffset = 0;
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

      const options = pickerOptions();
      const values = options.map((option) => encodePickerValue(option.provider, option.model));
      const current = currentPickerValue();
      const highlighted = options.find((option) => encodePickerValue(option.provider, option.model) === current);
      const canAdjustEffort =
        composerModelSupportsEffort(highlighted) ||
        (props().unifiedModelPicker === true &&
          (props().onSetEffort ?? props().onEffortChange) !== undefined &&
          highlighted?.supportsReasoningEffort !== false);
      if (
        (key.name === "left" || key.name === "right" || key.name === "tab") &&
        !key.ctrl &&
        !key.alt &&
        canAdjustEffort
      ) {
        const direction = key.name === "left" || (key.name === "tab" && key.shift) ? -1 : 1;
        (props().onSetEffort ?? props().onEffortChange)?.(
          cycleModelEffort(highlighted, displayEffort(), direction),
        );
        return true;
      }
      const moved = navigation.moveIndex(values.length, values.indexOf(current), key);
      if (moved !== null) {
        state.pickerHighlighted = values[moved] ?? "";
        return true;
      }
      if (key.name === "enter" && key.alone && current) {
        return selectPickerValue(current, key, frame, coreId);
      }
      return editPickerQuery(key);
    }

    return {
      pills,
      pill,
      providerOptions,
      pickerGroups,
      pickerOptions,
      pickerRows,
      currentPickerValue,
      isPickerOpen,
      setPickerOpen,
      activatePill,
      selectPickerValue,
      handlePickerKey,
    };
  },
  agent: (root) => ({
    state: {
      model: root.props.model ?? "",
      provider: root.props.provider ?? "",
      effort: root.props.effort ?? "medium",
      interactionMode: root.props.interactionMode ?? "default",
      runtimeMode: root.props.runtimeMode ?? "sandbox",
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
        }
        return true;
      },
    });

    const Picker = slot("picker", {
      focusable: true,
      trap: true,
      keys: (key, picker) => picker.api.handlePickerKey(key, picker.frame, picker.core.id),
      draw: (picker) => {
        const { frame, rect } = picker;
        if (rect.columns < 8 || rect.rows < 4) return;
        paintModelPickerSurface(frame, rect, frame.styles.style({}));
        const borderStyle = frame.styles.style({ dim: true });
        const titleStyle = frame.styles.style({ bold: true });
        const inner = drawBox(frame.cells, rect, {
          border: "rounded",
          style: borderStyle,
          title: " Provider / Model ",
          titleStyle,
        });
        if (inner.columns <= 0 || inner.rows <= 0) return;

        const query = picker.state.pickerQuery;
        text(frame, inner.x, inner.y, "❯", { fg: 4, bold: true }, inner);
        const queryRect: Rect = {
          x: inner.x + 2,
          y: inner.y,
          columns: Math.max(0, inner.columns - 2),
          rows: 1,
        };
        if (query) {
          text(frame, queryRect.x, queryRect.y, truncate(query, queryRect.columns), {}, queryRect);
        } else {
          text(frame, queryRect.x, queryRect.y, "filter provider or model…", frame.theme.muted, queryRect);
        }
        const matchCount = `${picker.api.pickerOptions().length} / ${picker.api.providerOptions().length} models`;
        const countWidth = widthOf(matchCount);
        if (queryRect.columns > countWidth + 2) {
          text(
            frame,
            queryRect.x + queryRect.columns - countWidth,
            queryRect.y,
            matchCount,
            frame.theme.muted,
            queryRect,
          );
        }
        if (picker.focused && queryRect.columns > 0) {
          frame.cursor = {
            x: queryRect.x + Math.min(widthOf(query), Math.max(0, queryRect.columns - 1)),
            y: queryRect.y,
          };
        }
        if (inner.rows < 3) return;
        text(frame, inner.x, inner.y + 1, "─".repeat(inner.columns), frame.theme.border, inner);

        const listRect: Rect = {
          x: inner.x,
          y: inner.y + 2,
          columns: inner.columns,
          rows: Math.max(0, inner.rows - 2),
        };
        if (listRect.rows <= 0) return;
        const rows = picker.api.pickerRows();
        if (rows.length === 0) {
          text(frame, listRect.x + 1, listRect.y, "No matching models", frame.theme.muted, listRect);
          return;
        }

        const current = picker.api.currentPickerValue();
        const highlightedRow = rows.findIndex((row) => row.kind === "option" && row.value === current);
        const offset = scrollIntoView(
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
            const iconWidth = drawProviderIcon(frame, { x: rowRect.x, y, columns: 2, rows: 1 }, row.label);
            text(frame, rowRect.x + iconWidth + (iconWidth > 0 ? 1 : 0), y, truncate(row.label, Math.max(0, rowRect.columns - iconWidth - 1)), { dim: true, bold: true }, rowRect);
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
              const marker = selected ? "✓" : " ";
              const label = `${marker} ${row.option.label}`;
              const style = active ? item.frame.theme.highlight : selected ? item.frame.theme.selected : {};
              const iconWidth = drawProviderIcon(item.frame, { x: rowRect.x, y, columns: 2, rows: 1 }, row.option.provider || row.option.model);
              const labelX = rowRect.x + iconWidth + (iconWidth > 0 ? 1 : 0);
              drawMatches(
                item.frame,
                labelX,
                y,
                truncate(label, Math.max(0, rowRect.columns - iconWidth - 1)),
                query,
                style,
                rowRect,
                item.frame.theme.match,
              );
              const modelDetail = row.option.model === row.option.label ? row.option.provider : row.option.model;
              const badges = composerModelPickerBadges(row.option);
              const detail = badges.length > 0 ? `${modelDetail}  ${badges.join(" ")}` : modelDetail;
              const detailWidth = Math.min(widthOf(detail), Math.max(0, rowRect.columns - widthOf(label) - 2));
              if (detailWidth > 3) {
                const shown = truncate(detail, detailWidth);
                text(
                  item.frame,
                  rowRect.x + rowRect.columns - widthOf(shown),
                  y,
                  shown,
                  active ? item.frame.theme.highlight : item.frame.theme.muted,
                  rowRect,
                );
              }
            },
            { value: row.value, label: `${row.option.providerLabel} ${row.option.label}` },
          );
        }
      },
    });

    const PickerItem = slot("picker-item", {
      press: (item, key) => {
        item.api.selectPickerValue(item.value, key, item.frame, item.core.id);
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
      PickerBackdrop,
      Picker,
      PickerItem,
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
      runtimeMode: controls?.runtimeMode ?? "sandbox",
      interactionMode: controls?.interactionMode ?? "default",
      providerModels,
      unifiedModelPicker: (state.settings.providerModels?.length ?? 0) > 0,
      stashCount,
      canStopRun: state.canStopRun === true,
      anchorRect: rect,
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
      ...(actions.stopActiveRun === undefined ? {} : { onStopRun: actions.stopActiveRun }),
    },
    (bar) => {
      const row: Rect = { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 };
      const laidOut = layoutComposerControlPills(bar.api.pills(), row.columns);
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
        else ComposerControlsBar.StopPill(bar, pillRect, null, item);
      }

      if (bar.api.isPickerOpen()) {
        ComposerControlsBar.PickerBackdrop(bar, frame.rect);
        ComposerControlsBar.Picker(
          bar,
          resolveComposerModelPickerRect(frame.rect, rect, extra.maxPickerRows ?? Math.max(6, Math.min(8, rect.y - 4))),
        );
      }
    },
  );
}
