/**
 * Web's custom model editor (CustomModelEditor.tsx, opened from a custom model's row in
 * ProviderModelsSection.tsx) as a modal: the display name, the options the composer shows for the model
 * (each an id from the driver's presets or a custom id, a label, Choices or Toggle, and for Choices their
 * value, label and exclusive Default), "Copy from…" a built-in model, preset and custom option buttons,
 * Save and Cancel. The rules live in state/customModelEditor.ts. Clicks become keys: ↑/↓ move between
 * rows, Tab/Shift+Tab move between controls, ←/→ change a select, Enter presses (in a text field it saves),
 * Space presses, Esc cancels. The body scrolls to keep the focused control in view.
 *
 * Like web, the dialog closes after a save only when the save succeeded and the draft did not change
 * since Save was pressed.
 */
import {
  center,
  definePrimitive,
  drawBox,
  type Frame,
  Input,
  paint,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
  wrap,
} from "tui";

import {
  DESCRIPTOR_PRESETS_BY_KIND,
  choiceFromPreset,
  definitionFromDraft,
  descriptorFromPreset,
  descriptorsFromCapabilities,
  draftFromDefinition,
  emptyEditorChoice,
  emptyEditorDescriptor,
  resolveDescriptorPreset,
  validateDraft,
  type CustomModelDraft,
  type DescriptorPreset,
  type EditorChoice,
  type EditorDescriptor,
} from "../state/customModelEditor.ts";
import type { CustomModelDefinition } from "../state/customModelSaves.ts";
import type { ProviderDriverKind, ProviderInstanceConfig, ServerProvider, ServerProviderModel } from "../t3-bridge/index.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

const CUSTOM_ID = "__custom__";

type Tone = "text" | "muted" | "danger";

type Cell =
  | { readonly kind: "label"; readonly text: string; readonly tone?: Tone }
  | {
      readonly kind: "field";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly placeholder: string;
      readonly onChange: (value: string) => void;
      /** Columns including the "❯ " marker; fields without one share what the row has left. */
      readonly width?: number;
    }
  | {
      readonly kind: "button";
      readonly id: string;
      readonly label: string;
      /** What is drawn when it is not `[label]`. */
      readonly display?: string;
      readonly run: () => void;
      readonly disabled?: boolean;
      readonly tone?: "accent" | "danger" | "muted";
    }
  | {
      readonly kind: "select";
      readonly id: string;
      readonly label: string;
      readonly value: string;
      readonly cycle: (delta: 1 | -1) => void;
    };

type Item =
  | { readonly kind: "text"; readonly text: string; readonly tone: Tone; readonly bold?: boolean }
  | { readonly kind: "gap" }
  | { readonly kind: "row"; readonly indent: number; readonly cells: readonly Cell[] };

interface Control {
  readonly id: string;
  readonly kind: "button" | "select" | "field";
  readonly zone: "body" | "footer";
  readonly row: number;
  readonly col: number;
  /** The column its cell starts at; ↑/↓ land on the control nearest to it. */
  readonly x: number;
  readonly disabled: boolean;
  readonly top: number;
  readonly press: () => void;
  readonly cycle?: (delta: 1 | -1) => void;
}

interface DialogView {
  modal: unknown;
  /** The latest state and actions, read when a button runs after the render that drew it. */
  live: { state: TuiAppState; actions: TuiAppActions };
  /** Null until the entry has been found, which is when web mounts its editor. */
  draft: CustomModelDraft | null;
  error: string | null;
  /** Web's `editAttemptRef`: a draft change or a cancel after Save was pressed keeps the editor open. */
  attempt: number;
  /** The built-in model "Copy from…" has selected; -1 for none. */
  copyIndex: number;
  focus: string;
  scroll: number;
  inputs: Map<string, { readonly edit: (key: Key) => boolean }>;
}

const views = new WeakMap<Frame, DialogView>();

function viewFor(frame: Frame, state: TuiAppState, actions: TuiAppActions): DialogView {
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    view = {
      modal: state.modal,
      live: { state, actions },
      draft: null,
      error: null,
      attempt: 0,
      copyIndex: -1,
      focus: "",
      scroll: 0,
      inputs: new Map(),
    };
    views.set(frame, view);
  }
  view.live = { state, actions };
  return view;
}

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

const Hit = definePrimitive({
  name: "t3-custom-model-editor-hit",
  state: (_context: PrimitiveContext<HitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", { focusable: false, press: (part) => part.props.onPress() });
    return { Root, Area };
  },
});

interface KeysProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
}

const Keys = definePrimitive({
  name: "t3-custom-model-editor-keys",
  state: (_context: PrimitiveContext<KeysProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      focusable: true,
      trap: true,
      // Tab moves between the dialog's controls, not between the tui focus targets inside it.
      acceptsTab: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (key.ctrl && key.name === "char" && key.text.toLowerCase() === "c" ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

export function customModelEditorDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(88, boundary.columns - 4)), Math.max(12, Math.min(34, boundary.rows - 2)));
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

type ModalOf = Extract<TuiAppState["modal"], { readonly kind: "custom-model-editor" }>;

interface EditorSource {
  readonly instance: ProviderInstanceConfig;
  readonly driverKind: ProviderDriverKind;
  readonly builtInModels: readonly ServerProviderModel[];
  readonly entry: CustomModelDefinition | undefined;
}

/** Web's ProviderModelsSection inputs: the stored instance (a default slot may be absent), the live provider's built-in models, the entry. */
function readSource(state: TuiAppState, actions: TuiAppActions, modal: ModalOf): EditorSource | null {
  const config = (state.environments ?? []).find((environment) => environment.environmentId === modal.environmentId)?.serverConfig;
  const provider = (config?.providers ?? []).find((candidate: ServerProvider) => candidate.instanceId === modal.instanceId);
  const stored = (config?.settings?.providerInstances as Record<string, ProviderInstanceConfig> | undefined)?.[modal.instanceId];
  const instance = stored ?? (provider === undefined ? undefined : ({ driver: provider.driver } as ProviderInstanceConfig));
  if (instance === undefined) return null;
  return {
    instance,
    driverKind: instance.driver,
    builtInModels: (provider?.models ?? []).filter((model) => !model.isCustom),
    entry: actions.providerInstances
      ?.customModels(modal.environmentId as never, modal.instanceId as never, instance)
      .find((candidate) => candidate.slug === modal.slug),
  };
}

export function renderCustomModelEditorDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "custom-model-editor") return;
  const modal = state.modal;
  const dialog = viewFor(frame, state, actions);
  const palette = styles.surfaces.modal;
  const tones: Record<Tone, number> = { text: palette.text, muted: palette.muted, danger: palette.danger };
  const redraw = () => frame.redraw();
  const close = () => dialog.live.actions.setModal(modal.returnTo === undefined ? { kind: "none" } : { kind: modal.returnTo });
  const cancel = () => {
    dialog.attempt += 1;
    close();
  };

  const rect = customModelEditorDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);
  const source = readSource(state, actions, modal);
  if (dialog.draft === null && source?.entry !== undefined) dialog.draft = draftFromDefinition(source.entry);
  const draft = source?.entry === undefined ? null : dialog.draft;

  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: palette.border,
    title: `Custom model · ${modal.slug}`,
    titleStyle: palette.bold,
  });
  if (body.rows < 5 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-custom-model-editor-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) cancel();
    },
    {
      label: "Dismiss custom model editor",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        cancel();
        return true;
      },
    },
  );

  // ---- Draft edits (web's updateDraft / updateDescriptor / updateChoice, which clear the error) ------------

  const changeDraft = (next: (current: CustomModelDraft) => CustomModelDraft, options: { readonly clearError?: boolean } = {}) => {
    const current = dialog.draft;
    if (current === null) return;
    dialog.attempt += 1;
    if (options.clearError !== false) dialog.error = null;
    dialog.draft = next(current);
  };
  const updateDescriptor = (key: string, patch: Partial<EditorDescriptor>) =>
    changeDraft((current) => ({
      ...current,
      descriptors: current.descriptors.map((descriptor) => (descriptor.key === key ? { ...descriptor, ...patch } : descriptor)),
    }));
  const updateChoice = (descriptorKey: string, choiceKey: string, patch: Partial<EditorChoice>) =>
    changeDraft((current) => ({
      ...current,
      descriptors: current.descriptors.map((descriptor) =>
        descriptor.key !== descriptorKey
          ? descriptor
          : {
              ...descriptor,
              choices: descriptor.choices.map((choice) =>
                choice.key === choiceKey ? { ...choice, ...patch } : patch.isDefault ? { ...choice, isDefault: false } : choice,
              ),
            },
      ),
    }));
  const addDescriptor = (descriptor: EditorDescriptor) => {
    changeDraft((current) => ({ ...current, descriptors: [...current.descriptors, descriptor] }));
    dialog.focus = descriptor.id === "" ? `d:${descriptor.key}:id` : `d:${descriptor.key}:label`;
  };

  const presets: readonly DescriptorPreset[] = (DESCRIPTOR_PRESETS_BY_KIND[source?.driverKind ?? ""] ?? []).map(resolveDescriptorPreset);
  const copyCandidates = (source?.builtInModels ?? []).filter((model) => (model.capabilities?.optionDescriptors?.length ?? 0) > 0);

  const applyPresetId = (descriptor: EditorDescriptor, value: string) => {
    if (value === CUSTOM_ID) {
      updateDescriptor(descriptor.key, { id: "" });
      dialog.focus = `d:${descriptor.key}:id`;
      return;
    }
    const preset = presets.find((candidate) => candidate.id === value);
    if (preset === undefined) return;
    updateDescriptor(descriptor.key, {
      id: preset.id,
      label: preset.label,
      type: preset.type,
      choices: (preset.choices ?? []).map(choiceFromPreset),
      currentBooleanValue: undefined,
      description: undefined,
    });
  };

  const copyFrom = (model: ServerProviderModel) => {
    changeDraft((current) => ({ ...current, descriptors: descriptorsFromCapabilities(model.capabilities, source?.driverKind ?? null) }));
    dialog.copyIndex = -1;
  };

  // Web's handleSave plus ProviderModelsSection's handleSaveEdit.
  const save = () => {
    const current = dialog.draft;
    if (current === null || source === null) return;
    const problem = validateDraft(current);
    if (problem !== null) {
      dialog.error = problem;
      return;
    }
    void saveDefinition(definitionFromDraft(current));
  };
  const saveDefinition = async (next: CustomModelDefinition) => {
    const { actions: live } = dialog.live;
    const writes = live.providerInstances;
    const latest = readSource(dialog.live.state, live, modal);
    if (writes === undefined || latest === null) return;
    const attempt = ++dialog.attempt;
    const customModels = writes.customModels(modal.environmentId as never, modal.instanceId as never, latest.instance);
    const saved = await writes.saveCustomModels(
      modal.environmentId as never,
      modal.instanceId as never,
      latest.instance,
      customModels.map((entry) => (entry.slug === next.slug ? next : entry)),
    );
    if (saved && attempt === dialog.attempt) close();
    else redraw();
  };

  const cellWidth = (cell: Cell): number | null => {
    if (cell.kind === "label") return widthOf(cell.text);
    if (cell.kind === "button") return widthOf(cell.display ?? `[${cell.label}]`);
    if (cell.kind === "select") return widthOf(`‹ ${cell.value} ›`);
    return cell.width ?? null;
  };

  // ---- Items -------------------------------------------------------------------------------------------------

  const innerColumns = body.columns - 2;
  const items: Item[] = [];
  const row = (indent: number, ...cells: Cell[]) => items.push({ kind: "row", indent, cells });
  const bodyItems = (draftValue: CustomModelDraft) => {
    row(0, { kind: "label", text: "Display name" }, {
      kind: "field",
      id: "name",
      label: "Display name",
      value: draftValue.name,
      placeholder: draftValue.slug,
      onChange: (value) => changeDraft((current) => ({ ...current, name: value }), { clearError: false }),
    });
    items.push({ kind: "gap" });
    row(0, { kind: "label", text: "Options shown in the composer", tone: "muted" });
    if (copyCandidates.length > 0) {
      const chosen = copyCandidates[dialog.copyIndex];
      row(
        1,
        { kind: "label", text: "Copy from…" },
        {
          kind: "select",
          id: "copy",
          label: "Copy options from a built-in model",
          value: chosen?.name ?? "choose a model",
          cycle: (delta) => {
            const count = copyCandidates.length + 1;
            dialog.copyIndex = ((dialog.copyIndex + 1 + delta + count) % count) - 1;
          },
        },
        {
          kind: "button",
          id: "copy-apply",
          label: "Copy options",
          disabled: chosen === undefined,
          run: () => {
            if (chosen !== undefined) copyFrom(chosen);
          },
        },
      );
    }
    if (draftValue.descriptors.length === 0) {
      items.push({ kind: "text", text: "No custom options. The composer uses the provider's default options.", tone: "muted" });
    }
    draftValue.descriptors.forEach((descriptor, index) => descriptorItems(descriptor, index));
    const unused = presets.filter((preset) => !draftValue.descriptors.some((descriptor) => descriptor.id === preset.id));
    const adds: Cell[] = [
      ...unused.map(
        (preset): Cell => ({
          kind: "button",
          id: `add:${preset.id}`,
          label: `+ ${preset.label}`,
          run: () => addDescriptor(descriptorFromPreset(preset)),
        }),
      ),
      { kind: "button", id: "add-custom", label: "+ Custom option", run: () => addDescriptor(emptyEditorDescriptor()) },
    ];
    let line: Cell[] = [];
    let used = 0;
    for (const cell of adds) {
      const width = (cellWidth(cell) ?? 0) + 1;
      if (line.length > 0 && used + width > innerColumns) {
        row(0, ...line);
        line = [];
        used = 0;
      }
      line.push(cell);
      used += width;
    }
    row(0, ...line);
  };

  const descriptorItems = (descriptor: EditorDescriptor, index: number) => {
    const id = (suffix: string) => `d:${descriptor.key}:${suffix}`;
    const isPreset = presets.some((preset) => preset.id === descriptor.id);
    const customId = !isPreset;
    items.push({ kind: "gap" });
    row(
      0,
      { kind: "label", text: `Option ${index + 1}`, tone: "muted" },
      {
        kind: "button",
        id: id("remove"),
        label: `Remove`,
        tone: "danger",
        run: () => {
          changeDraft((current) => ({ ...current, descriptors: current.descriptors.filter((candidate) => candidate.key !== descriptor.key) }));
          dialog.focus = "add-custom";
        },
      },
    );
    const idCells: Cell[] = [{ kind: "label", text: "Id" }];
    if (presets.length > 0) {
      const ids = [...presets.map((preset) => preset.id), CUSTOM_ID];
      idCells.push({
        kind: "select",
        id: id("preset"),
        label: "Option id",
        value: customId ? "Custom…" : descriptor.id,
        cycle: (delta) => {
          const at = ids.indexOf(customId ? CUSTOM_ID : descriptor.id);
          applyPresetId(descriptor, ids[(at + delta + ids.length) % ids.length]!);
        },
      });
    }
    if (customId) {
      idCells.push({
        kind: "field",
        id: id("id"),
        label: "Option id",
        value: descriptor.id,
        placeholder: "optionId",
        onChange: (value) => updateDescriptor(descriptor.key, { id: value }),
      });
    }
    row(1, ...idCells);
    row(
      1,
      { kind: "label", text: "Label" },
      {
        kind: "field",
        id: id("label"),
        label: "Option label",
        value: descriptor.label,
        placeholder: "Label",
        onChange: (value) => updateDescriptor(descriptor.key, { label: value }),
      },
      { kind: "label", text: "Type" },
      {
        kind: "select",
        id: id("type"),
        label: "Option type",
        value: descriptor.type === "boolean" ? "Toggle" : "Choices",
        cycle: () => updateDescriptor(descriptor.key, { type: descriptor.type === "boolean" ? "select" : "boolean" }),
      },
    );
    if (descriptor.type !== "select") return;
    descriptor.choices.forEach((choice, choiceIndex) => {
      const choiceId = (suffix: string) => `c:${descriptor.key}:${choice.key}:${suffix}`;
      row(
        2,
        { kind: "label", text: `${choiceIndex + 1}.` },
        {
          kind: "field",
          id: choiceId("id"),
          label: "Choice value",
          value: choice.id,
          placeholder: "value",
          width: 16,
          onChange: (value) => updateChoice(descriptor.key, choice.key, { id: value }),
        },
        {
          kind: "field",
          id: choiceId("label"),
          label: "Choice label",
          value: choice.label,
          placeholder: "Label",
          onChange: (value) => updateChoice(descriptor.key, choice.key, { label: value }),
        },
        {
          kind: "button",
          id: choiceId("default"),
          label: "Default choice",
          display: `[${choice.isDefault ? "x" : " "}] Default`,
          run: () => updateChoice(descriptor.key, choice.key, { isDefault: !choice.isDefault }),
        },
        {
          kind: "button",
          id: choiceId("remove"),
          label: "×",
          tone: "danger",
          run: () => {
            updateDescriptor(descriptor.key, { choices: descriptor.choices.filter((candidate) => candidate.key !== choice.key) });
            dialog.focus = id("add-choice");
          },
        },
      );
    });
    row(2, {
      kind: "button",
      id: id("add-choice"),
      label: "+ Add choice",
      run: () => {
        const added = emptyEditorChoice();
        updateDescriptor(descriptor.key, { choices: [...descriptor.choices, added] });
        dialog.focus = `c:${descriptor.key}:${added.key}:id`;
      },
    });
  };

  if (draft !== null && source !== null) bodyItems(draft);
  else {
    items.push({
      kind: "text",
      text: source === null ? "This provider instance is no longer available." : "This custom model no longer exists.",
      tone: "muted",
    });
  }

  // ---- Layout ------------------------------------------------------------------------------------------------

  const right = body.x + body.columns - 1;
  const hintY = body.y + body.rows - 1;
  const footerY = hintY - 1;
  const errorY = footerY - 1;
  const viewport: Rect = { x: body.x, y: body.y, columns: body.columns, rows: Math.max(1, errorY - body.y) };
  const wrapped = (value: string, columns = innerColumns) => wrap(value, Math.max(1, columns));

  const controls: Control[] = [];
  const hits: Array<{ id: string; area: Rect; label: string; onPress: () => void }> = [];
  const draws: Array<() => void> = [];
  let rowCounter = 0;

  // Items in a virtual column, drawn through the viewport at the scroll offset.
  let virtualY = 0;
  const placed = items.map((item) => {
    const top = virtualY;
    virtualY += item.kind === "text" ? wrapped(item.text).length : 1;
    return { item, top };
  });
  const totalRows = virtualY;
  const focusedTop = (() => {
    for (const { item, top } of placed) {
      if (item.kind === "row" && item.cells.some((cell) => cell.kind !== "label" && cell.id === dialog.focus)) return top;
    }
    return null;
  })();
  const maxScroll = Math.max(0, totalRows - viewport.rows);
  if (focusedTop !== null) {
    if (focusedTop < dialog.scroll) dialog.scroll = focusedTop;
    else if (focusedTop >= dialog.scroll + viewport.rows) dialog.scroll = focusedTop - viewport.rows + 1;
  }
  dialog.scroll = Math.max(0, Math.min(maxScroll, dialog.scroll));
  const scroll = dialog.scroll;
  const rowVisible = (top: number) => top - scroll >= 0 && top - scroll < viewport.rows;

  const layoutRow = (cells: readonly Cell[], indent: number, zone: Control["zone"], top: number, y: number, visible: boolean) => {
    const rowIndex = rowCounter++;
    const available = innerColumns - indent;
    const fixed = cells.reduce((sum, cell) => sum + (cellWidth(cell) ?? 0), 0);
    const flexCount = cells.filter((cell) => cellWidth(cell) === null).length;
    const flexWidth = flexCount === 0 ? 0 : Math.max(8, Math.floor((available - fixed - (cells.length - 1)) / flexCount));
    const clip = zone === "body" ? viewport : body;
    let x = body.x + 1 + indent;
    cells.forEach((cell, col) => {
      const width = Math.max(1, Math.min(cellWidth(cell) ?? flexWidth, right - x + 1));
      const area: Rect = { x, y, columns: width, rows: 1 };
      const cellX = x;
      x += width + 1;
      if (cell.kind === "label") {
        if (visible) draws.push(() => text(frame, cellX, y, truncate(cell.text, width), tones[cell.tone ?? "text"], clip));
        return;
      }
      const focusId = (id: string) => {
        dialog.focus = id;
      };
      if (cell.kind === "field") {
        const press = () => {
          focusId(cell.id);
          redraw();
        };
        controls.push({ id: cell.id, kind: "field", zone, row: rowIndex, col, x: cellX, disabled: false, top, press });
        if (!visible) return;
        const inputRect: Rect = { x: cellX + 2, y, columns: Math.max(1, width - 2), rows: 1 };
        draws.push(() => {
          const focused = dialog.focus === cell.id;
          text(frame, cellX, y, "❯", focused ? palette.accent : palette.muted, clip);
          Input.Root(
            frame,
            {
              id: `t3-custom-model-editor-input-${cell.id}`,
              label: cell.label,
              placeholder: cell.placeholder,
              value: cell.value,
              onValueChange: (next) => {
                cell.onChange(next);
                redraw();
              },
              onSubmit: () => undefined,
            },
            (input) => {
              dialog.inputs.set(cell.id, { edit: (key) => input.api.edit(key) });
              Input.Field(input, inputRect);
              if (focused) frame.cursor = { x: inputRect.x + Math.min(widthOf(cell.value), inputRect.columns - 1), y };
            },
          );
        });
        hits.push({ id: `t3-custom-model-editor-${cell.id}`, area, label: cell.label, onPress: press });
        return;
      }
      const label = cell.kind === "button" ? (cell.display ?? `[${cell.label}]`) : `‹ ${cell.value} ›`;
      const disabled = cell.kind === "button" && cell.disabled === true;
      const press = () => {
        if (disabled) return;
        focusId(cell.id);
        if (cell.kind === "button") cell.run();
        else cell.cycle(1);
        redraw();
      };
      controls.push({
        id: cell.id,
        kind: cell.kind,
        zone,
        row: rowIndex,
        col,
        x: cellX,
        disabled,
        top,
        press,
        ...(cell.kind === "select" ? { cycle: cell.cycle } : {}),
      });
      if (!visible) return;
      draws.push(() => {
        const focused = dialog.focus === cell.id;
        const tone = disabled
          ? palette.subtle
          : focused
            ? styles.popoverSelected
            : cell.kind === "button" && cell.tone === "danger"
              ? palette.danger
              : cell.kind === "button" && cell.tone === "muted"
                ? palette.muted
                : palette.accent;
        text(frame, cellX, y, truncate(label, width), tone, clip);
      });
      hits.push({ id: `t3-custom-model-editor-${cell.id}`, area, label: cell.label, onPress: press });
    });
  };

  for (const { item, top } of placed) {
    if (item.kind === "gap") continue;
    if (item.kind === "text") {
      wrapped(item.text).forEach((line, offset) => {
        if (!rowVisible(top + offset)) return;
        const lineY = viewport.y + top + offset - scroll;
        draws.push(() => text(frame, body.x + 1, lineY, truncate(line, innerColumns), item.bold ? palette.bold : tones[item.tone], viewport));
      });
      continue;
    }
    layoutRow(item.cells, item.indent, "body", top, viewport.y + top - scroll, rowVisible(top));
  }

  // Footer: the error, then Save and Cancel.
  if (dialog.error !== null) {
    const message = dialog.error;
    draws.push(() => text(frame, body.x + 1, errorY, truncate(message, innerColumns), palette.danger, body));
  }
  layoutRow(
    [
      { kind: "button", id: "save", label: "Save", run: save },
      { kind: "button", id: "cancel", label: "Cancel", tone: "muted", run: cancel },
    ],
    0,
    "footer",
    0,
    footerY,
    true,
  );

  // ---- Focus and keys ----------------------------------------------------------------------------------------

  const enabledControls = () => controls.filter((control) => !control.disabled);
  if (!controls.some((control) => control.id === dialog.focus && !control.disabled)) {
    dialog.focus = enabledControls().find((control) => control.zone === "body")?.id ?? enabledControls()[0]?.id ?? "";
  }

  const moveRow = (direction: 1 | -1) => {
    const enabled = enabledControls();
    const at = enabled.find((control) => control.id === dialog.focus);
    if (at === undefined) return;
    const rows = [...new Set(enabled.map((control) => control.row))].sort((a, b) => a - b);
    const targetRow = rows[(rows.indexOf(at.row) + direction + rows.length) % rows.length];
    const nearest = enabled
      .filter((control) => control.row === targetRow)
      .reduce<Control | undefined>((best, control) => (best === undefined || Math.abs(control.x - at.x) < Math.abs(best.x - at.x) ? control : best), undefined);
    dialog.focus = nearest?.id ?? dialog.focus;
  };
  const moveControl = (direction: 1 | -1) => {
    const enabled = enabledControls();
    const at = enabled.findIndex((control) => control.id === dialog.focus);
    if (at < 0) return;
    dialog.focus = enabled[(at + direction + enabled.length) % enabled.length]!.id;
  };

  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    const focused = controls.find((control) => control.id === dialog.focus);
    if (key.name === "escape" && key.alone) {
      cancel();
      return true;
    }
    if (key.ctrl || key.alt) return false;
    if (key.name === "tab") {
      moveControl(key.shift ? -1 : 1);
      redraw();
      return true;
    }
    if (key.name === "up" || key.name === "down") {
      moveRow(key.name === "down" ? 1 : -1);
      redraw();
      return true;
    }
    if (key.name === "pageup" || key.name === "pagedown") {
      dialog.scroll = Math.max(0, Math.min(maxScroll, dialog.scroll + (key.name === "pagedown" ? 1 : -1) * Math.max(1, viewport.rows - 1)));
      redraw();
      return true;
    }
    if ((key.name === "left" || key.name === "right") && focused?.kind !== "field") {
      if (focused?.kind === "select" && focused.cycle !== undefined) focused.cycle(key.name === "right" ? 1 : -1);
      else {
        const sameRow = enabledControls()
          .filter((control) => control.row === focused?.row)
          .sort((a, b) => a.col - b.col);
        const next = sameRow[sameRow.findIndex((control) => control.id === focused?.id) + (key.name === "right" ? 1 : -1)];
        if (next !== undefined) dialog.focus = next.id;
      }
      redraw();
      return true;
    }
    if (key.name === "enter" && key.alone) {
      if (focused === undefined || focused.disabled) return false;
      // Web saves on Enter in any text input.
      if (focused.kind === "field") save();
      else focused.press();
      redraw();
      return true;
    }
    if (focused?.kind === "field") {
      const handled = dialog.inputs.get(focused.id)?.edit(key) ?? false;
      if (handled) redraw();
      return handled;
    }
    if (key.name === "char" && key.text === " " && focused !== undefined && !focused.disabled) {
      focused.press();
      redraw();
      return true;
    }
    return false;
  };

  Keys.Root(frame, { id: "t3-custom-model-editor-keys", onKey: handleKey }, (keys) =>
    Keys.Trap(keys, rect, () => {
      frame.focused = "t3-custom-model-editor-keys/trap";
      for (const draw of draws) draw();
      for (const hit of hits) {
        if (hit.area.columns <= 0 || hit.area.rows <= 0) continue;
        Hit.Root(frame, { id: hit.id, onPress: hit.onPress }, (node) => Hit.Area(node, hit.area, null, { value: hit.id, label: hit.label }));
      }
      if (scroll > 0) text(frame, right, viewport.y, "▲", palette.muted, body);
      if (scroll < maxScroll) text(frame, right, viewport.y + viewport.rows - 1, "▼", palette.muted, body);
      const focused = controls.find((control) => control.id === dialog.focus);
      const hint =
        focused?.kind === "field"
          ? "Type · Enter save · Tab next · ↑↓ move · Esc cancel"
          : focused?.kind === "select"
            ? "←/→ change · Tab next · ↑↓ move · Esc cancel"
            : "Enter/Space press · Tab next · ↑↓ move · Esc cancel";
      text(frame, body.x + 1, hintY, truncate(hint, innerColumns), palette.muted, body);
      const closeRect: Rect = { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
      Hit.Root(frame, { id: "t3-custom-model-editor-close", onPress: cancel }, (node) =>
        Hit.Area(node, closeRect, null, { value: "close", label: "Close custom model editor" }),
      );
      text(frame, closeRect.x, closeRect.y, "[×]", palette.muted, closeRect);
    }),
  );
}
