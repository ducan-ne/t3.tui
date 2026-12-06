import {
  definePrimitive,
  paint,
  text,
  truncate,
  widthOf,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";
import type { TuiKeybindingTableRow } from "../../platform/keybindings.ts";
import { drawProviderIcon } from "../graphics/providerIcons.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import {
  PROVIDERS_FILTER_ROW_ID,
  PROVIDERS_SECTION_ID,
  SETTINGS_CATEGORIES,
  SETTINGS_CATEGORY_GROUPS,
  buildSettingsRows,
  searchSettingsRows,
  settingsCategoryIcon,
  settingsCategoryLabel,
  settingsRowsVolatileKey,
  type SettingsCategoryValue,
  type SettingRow,
  type SettingsSearchResult,
} from "./catalog.ts";
import { serverSettingsFailure, settingsEnvironmentId } from "./shared.ts";

export const SETTINGS_NAV_FOCUS_ID = "t3-settings-tabs/list";

const CATEGORY_VALUES = SETTINGS_CATEGORIES.map((category) => category.value);

interface EditingState {
  readonly rowId: string;
  readonly original: string;
  value: string;
  cursor: number;
  error?: string;
}

interface CaptureState {
  readonly row: TuiKeybindingTableRow;
  readonly shortcut?: string;
  readonly conflictCommand?: string;
}

type NavHit =
  | { readonly kind: "search"; readonly y: number; readonly x0: number; readonly x1: number }
  | { readonly kind: "clear"; readonly y: number; readonly x0: number; readonly x1: number }
  | { readonly kind: "category"; readonly y: number; readonly x0: number; readonly x1: number; readonly category: SettingsCategoryValue };

type RowHitAction =
  | "select"
  | "activate"
  | "toggle"
  | "cycle-back"
  | "cycle-forward"
  | "edit"
  | "save"
  | "cancel"
  | "favorite"
  | "hidden"
  | "expand"
  | "clear-filter"
  | "rebind"
  | "reset";

interface RowHit {
  readonly rowIndex: number;
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
  readonly action: RowHitAction;
}

interface InlineHit {
  readonly y: number;
  readonly x0: number;
  readonly x1: number;
  readonly action: "overwrite" | "cancel-capture" | "search-result" | "toggle-all-providers";
  readonly resultIndex?: number;
}

/** Rows of one `buildSettingsRows` run, partitioned once per build instead of once per frame. */
interface RowsMemo {
  readonly state: TuiAppState;
  readonly key: string;
  readonly allRows: readonly SettingRow[];
  /** Displayed rows only: model rows of collapsed providers are left out. */
  readonly rowsByCategory: ReadonlyMap<SettingsCategoryValue, readonly SettingRow[]>;
  readonly counts: ReadonlyMap<SettingsCategoryValue, number>;
}

interface SettingsUiState {
  lastGeneration: number;
  category: SettingsCategoryValue;
  rowsFocusId: string;
  allRows: readonly SettingRow[];
  categoryRows: readonly SettingRow[];
  rowsMemo?: RowsMemo;
  searchMemo?: { readonly rows: readonly SettingRow[]; readonly query: string; readonly results: readonly SettingsSearchResult[] };
  unfilteredSearchRowsMemo?: { readonly state: TuiAppState; readonly key: string; readonly rows: readonly SettingRow[] };
  providerExpansion: Map<string, boolean>;
  pendingRowFocus?: { readonly category: SettingsCategoryValue; readonly rowId: string };
  searchResults: readonly SettingsSearchResult[];
  searchMode: boolean;
  searchQuery: string;
  searchIndex: number;
  searchOffset: number;
  searchManual: boolean;
  rowViewportRows: number;
  navOffset: number;
  navManual: boolean;
  navHits: NavHit[];
  rowHighlights: Partial<Record<SettingsCategoryValue, number>>;
  rowOffsets: Partial<Record<SettingsCategoryValue, number>>;
  rowManual: Partial<Record<SettingsCategoryValue, boolean>>;
  rowHits: RowHit[];
  inlineHits: InlineHit[];
  modelFilter: string;
  environmentId?: string;
  editing?: EditingState;
  capture?: CaptureState;
}

function freshSettingsUiState(): SettingsUiState {
  return {
    lastGeneration: -1,
    category: "general",
    rowsFocusId: "t3-settings-connection-actions/content",
    allRows: [],
    categoryRows: [],
    providerExpansion: new Map(),
    searchResults: [],
    searchMode: false,
    searchQuery: "",
    searchIndex: 0,
    searchOffset: 0,
    searchManual: false,
    rowViewportRows: 1,
    navOffset: 0,
    navManual: false,
    navHits: [],
    rowHighlights: {},
    rowOffsets: {},
    rowManual: {},
    rowHits: [],
    inlineHits: [],
    modelFilter: "",
  };
}

const settingsUiStates = new WeakMap<TuiAppActions, SettingsUiState>();

function settingsUiState(actions: TuiAppActions, frame?: Frame): SettingsUiState {
  let ui = settingsUiStates.get(actions);
  if (!ui) {
    ui = freshSettingsUiState();
    settingsUiStates.set(actions, ui);
  }
  if (frame) {
    if (ui.lastGeneration >= 0 && frame.generation > ui.lastGeneration + 1) {
      const { category, modelFilter, providerExpansion } = ui;
      Object.assign(ui, freshSettingsUiState());
      ui.category = category;
      ui.modelFilter = modelFilter;
      ui.providerExpansion = providerExpansion;
    }
    ui.lastGeneration = frame.generation;
  }
  return ui;
}

interface KeyHandlerProps extends RootProps {
  onKey(key: Key): boolean;
  onMouse?(key: Key, rect: Rect): boolean;
}

const SettingsNav = definePrimitive({
  name: "t3-settings-nav",
  state: (_context: PrimitiveContext<KeyHandlerProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const List = slot("list", {
      focusable: true,
      keys: (key, part) => part.props.onKey(key),
      mouse: (key, part) => part.props.onMouse?.(key, part.rect) ?? false,
    });
    return { Root, List };
  },
});

const SettingsRows = definePrimitive({
  name: "t3-settings-rows",
  state: (_context: PrimitiveContext<KeyHandlerProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      keys: (key, part) => part.props.onKey(key),
      mouse: (key, part) => part.props.onMouse?.(key, part.rect) ?? false,
    });
    return { Root, Content };
  },
});

const SettingsNavCapture = definePrimitive({
  name: "t3-settings-nav-capture",
  state: (_context: PrimitiveContext<KeyHandlerProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const List = slot("list", {
      keys: (key, part) => part.props.onKey(key),
      mouse: (key, part) => part.props.onMouse?.(key, part.rect) ?? false,
    });
    return { Root, List };
  },
});

const SettingsRowsCapture = definePrimitive({
  name: "t3-settings-rows-capture",
  state: (_context: PrimitiveContext<KeyHandlerProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Content = slot("content", {
      keys: (key, part) => part.props.onKey(key),
      mouse: (key, part) => part.props.onMouse?.(key, part.rect) ?? false,
    });
    return { Root, Content };
  },
});

const SettingsClick = definePrimitive({
  name: "t3-settings-click",
  state: (_context: PrimitiveContext<KeyHandlerProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Region = slot("region", {
      mouse: (key, part) => part.props.onMouse?.(key, part.rect) ?? false,
    });
    return { Root, Region };
  },
});

function closeSettings(actions: TuiAppActions): void {
  actions.setModal({ kind: "none" });
}

function printable(key: Key): boolean {
  return key.name === "char" && key.text.length > 0 && !key.ctrl && !key.alt;
}

function shortcutFromKey(key: Key): string | null {
  const modifiers = [key.ctrl ? "ctrl" : "", key.alt ? "alt" : "", key.shift ? "shift" : ""].filter(Boolean);
  const finish = (base: string) => [...modifiers, base].filter(Boolean).join("+");
  if (key.name === "char") {
    if (key.text === " " || key.base === "space") return finish("space");
    if (!key.text) return null;
    return finish(key.text.toLowerCase());
  }
  if ((key.name as string) === "space") return finish("space");
  if (/^f(?:[1-9]|1[0-2])$/.test(key.name)) return finish(key.name);
  if (["escape", "tab", "backspace", "delete", "enter", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"].includes(key.name)) {
    return finish(key.name === "escape" ? "esc" : key.name);
  }
  return null;
}

function isActionable(row: SettingRow | undefined): boolean {
  return row !== undefined && row.kind !== "section" && row.kind !== "info";
}

function firstActionableRowIndex(rows: readonly SettingRow[]): number {
  return rows.findIndex((row) => isActionable(row));
}

function highlightedRowIndex(ui: SettingsUiState, category: SettingsCategoryValue, rows: readonly SettingRow[]): number {
  if (rows.length === 0) return -1;
  const stored = ui.rowHighlights[category];
  if (stored !== undefined && stored >= 0 && stored < rows.length && isActionable(rows[stored])) return stored;
  // Opening a pane lands on its first setting (the first provider in Providers & Models, so Enter folds it
  // instead of changing the default model); the providers filter stays one Up (or click, or `/`) away.
  const provider = rows.findIndex((row) => row.kind === "provider");
  const preferred = provider >= 0 ? provider : rows.findIndex((row) => isActionable(row) && row.id !== PROVIDERS_FILTER_ROW_ID);
  const initial = preferred >= 0 ? preferred : firstActionableRowIndex(rows);
  ui.rowHighlights[category] = initial;
  return initial;
}

function rootIdForCategory(category: SettingsCategoryValue): string {
  if (category === "providers") return "t3-settings-model-list";
  if (category === "keybindings") return "t3-settings-keybindings-list";
  if (category === "appearance" || category === "diffs") return "t3-settings-diff-layout";
  if (category === "general" || category === "environments") return "t3-settings-connection-actions";
  return `t3-settings-${category}-rows`;
}

function rowIsEditableText(row: SettingRow | undefined): row is SettingRow {
  return row?.kind === "text" && row.saveText !== undefined;
}

function canResetKeybinding(row: SettingRow | undefined): boolean {
  return row?.kind === "keybinding" && row.keybinding?.source === "Custom";
}

function keybindingTarget(row: TuiKeybindingTableRow): { readonly key: string; readonly command: string; readonly when?: string } {
  return {
    key: row.key,
    command: String(row.command),
    ...(row.when.length > 0 ? { when: row.when } : {}),
  };
}

type NavEntry =
  | { readonly kind: "heading"; readonly label: string }
  | { readonly kind: "category"; readonly label: string; readonly category: SettingsCategoryValue };

const NAV_ENTRIES: readonly NavEntry[] = SETTINGS_CATEGORY_GROUPS.flatMap((group) => [
  { kind: "heading" as const, label: group.heading },
  ...group.categories.map((category) => ({
    kind: "category" as const,
    label: category.label,
    category: category.value,
  })),
]);

function categoryIndex(category: SettingsCategoryValue): number {
  return Math.max(0, CATEGORY_VALUES.indexOf(category));
}

function selectCategory(ui: SettingsUiState, category: SettingsCategoryValue): void {
  if (ui.category !== category) {
    ui.category = category;
    cancelEditing(ui);
    ui.capture = undefined;
  }
  ui.rowsFocusId = `${rootIdForCategory(category)}/content`;
}

function moveCategory(ui: SettingsUiState, direction: 1 | -1): void {
  const count = CATEGORY_VALUES.length;
  const next = CATEGORY_VALUES[(categoryIndex(ui.category) + direction + count) % count] ?? ui.category;
  selectCategory(ui, next);
  ui.navManual = false;
}

function startEditing(ui: SettingsUiState, row: SettingRow | undefined): void {
  if (!rowIsEditableText(row) || ui.editing?.rowId === row.id) return;
  ui.capture = undefined;
  const initial = row.textValue ?? "";
  ui.editing = { rowId: row.id, original: initial, value: initial, cursor: initial.length };
}

function cancelEditing(ui: SettingsUiState): void {
  const editing = ui.editing;
  if (editing?.rowId === PROVIDERS_FILTER_ROW_ID) ui.modelFilter = editing.original;
  ui.editing = undefined;
}

function startCapture(ui: SettingsUiState, row: SettingRow | undefined): void {
  if (row?.kind !== "keybinding" || !row.keybinding) return;
  ui.editing = undefined;
  ui.capture = { row: row.keybinding };
}

function activateRow(ui: SettingsUiState, row: SettingRow | undefined, direction: 1 | -1 = 1): void {
  if (row === undefined || !isActionable(row)) return;
  if (row.kind === "keybinding") {
    startCapture(ui, row);
    return;
  }
  if (rowIsEditableText(row) && direction === 1) {
    startEditing(ui, row);
    return;
  }
  row.run?.(direction);
}

function validateEditing(ui: SettingsUiState): boolean {
  const editing = ui.editing;
  if (!editing) return false;
  const row = ui.allRows.find((candidate) => candidate.id === editing.rowId);
  const error = row?.validateText?.(editing.value) ?? null;
  if (error !== null) {
    editing.error = error;
    return false;
  }
  row?.saveText?.(editing.value);
  ui.editing = undefined;
  return true;
}

function editKey(ui: SettingsUiState, key: Key): boolean {
  const editing = ui.editing;
  if (!editing) return false;
  const insert = (textValue: string) => {
    editing.value = editing.value.slice(0, editing.cursor) + textValue + editing.value.slice(editing.cursor);
    editing.cursor += textValue.length;
    editing.error = undefined;
    if (editing.rowId === PROVIDERS_FILTER_ROW_ID) ui.modelFilter = editing.value;
  };
  if (key.name === "escape") {
    cancelEditing(ui);
    return true;
  }
  if (key.name === "enter" && !key.ctrl && !key.alt) {
    validateEditing(ui);
    return true;
  }
  if (key.name === "left") {
    editing.cursor = Math.max(0, editing.cursor - 1);
    return true;
  }
  if (key.name === "right") {
    editing.cursor = Math.min(editing.value.length, editing.cursor + 1);
    return true;
  }
  if (key.name === "home" || (key.ctrl && key.name === "char" && key.text.toLowerCase() === "a")) {
    editing.cursor = 0;
    return true;
  }
  if (key.name === "end" || (key.ctrl && key.name === "char" && key.text.toLowerCase() === "e")) {
    editing.cursor = editing.value.length;
    return true;
  }
  if (key.name === "backspace") {
    if (editing.cursor > 0) {
      editing.value = editing.value.slice(0, editing.cursor - 1) + editing.value.slice(editing.cursor);
      editing.cursor -= 1;
      editing.error = undefined;
      if (editing.rowId === PROVIDERS_FILTER_ROW_ID) ui.modelFilter = editing.value;
    }
    return true;
  }
  if (key.name === "delete") {
    editing.value = editing.value.slice(0, editing.cursor) + editing.value.slice(editing.cursor + 1);
    editing.error = undefined;
    if (editing.rowId === PROVIDERS_FILTER_ROW_ID) ui.modelFilter = editing.value;
    return true;
  }
  if (key.ctrl && key.name === "char" && key.text.toLowerCase() === "u") {
    editing.value = editing.value.slice(editing.cursor);
    editing.cursor = 0;
    editing.error = undefined;
    if (editing.rowId === PROVIDERS_FILTER_ROW_ID) ui.modelFilter = editing.value;
    return true;
  }
  if (key.name === "paste") {
    insert(key.text);
    return true;
  }
  if (printable(key)) {
    insert(key.text);
    return true;
  }
  return key.name !== "tab";
}

function shortcutConflicts(ui: SettingsUiState, row: TuiKeybindingTableRow, shortcut: string): string | null {
  for (const candidate of ui.allRows) {
    const binding = candidate.keybinding;
    if (!binding || binding.id === row.id) continue;
    if (binding.key !== shortcut) continue;
    const sameWhen = binding.when === row.when;
    const overlappingWhen = binding.when.length === 0 || row.when.length === 0;
    if (sameWhen || overlappingWhen) return String(binding.command);
  }
  return null;
}

function commitCapture(ui: SettingsUiState, actions: TuiAppActions, capture: CaptureState, shortcut: string): void {
  const row = capture.row;
  ui.capture = undefined;
  actions.upsertKeybinding?.({
    key: shortcut,
    command: row.command,
    ...(row.when.length > 0 ? { when: row.when } : {}),
    replace: keybindingTarget(row),
  }, ui.environmentId);
}

function captureKey(ui: SettingsUiState, actions: TuiAppActions, key: Key): boolean {
  const capture = ui.capture;
  if (!capture) return false;
  if (key.name === "escape") {
    ui.capture = undefined;
    return true;
  }
  if (capture.shortcut && capture.conflictCommand) {
    if (key.name === "enter") commitCapture(ui, actions, capture, capture.shortcut);
    return true;
  }
  const shortcut = shortcutFromKey(key);
  if (shortcut !== null) {
    const conflict = shortcutConflicts(ui, capture.row, shortcut);
    if (conflict !== null) {
      ui.capture = { row: capture.row, shortcut, conflictCommand: conflict };
    } else {
      commitCapture(ui, actions, capture, shortcut);
    }
  }
  return true;
}

function providerExpanded(ui: SettingsUiState, row: SettingRow): boolean {
  const provider = row.provider;
  if (!provider) return false;
  return ui.providerExpansion.get(provider.instanceId) ?? provider.expanded;
}

function toggleProviderExpanded(ui: SettingsUiState, row: SettingRow | undefined): void {
  if (row?.provider === undefined) return;
  ui.providerExpansion.set(row.provider.instanceId, !providerExpanded(ui, row));
}

function providerRows(ui: SettingsUiState): readonly SettingRow[] {
  return ui.allRows.filter((row) => row.kind === "provider" && row.provider !== undefined);
}

function allProvidersExpanded(ui: SettingsUiState): boolean {
  const providers = providerRows(ui);
  return providers.length > 0 && providers.every((row) => providerExpanded(ui, row));
}

function setAllProvidersExpanded(ui: SettingsUiState, expanded: boolean): void {
  for (const row of providerRows(ui)) {
    if (row.provider) ui.providerExpansion.set(row.provider.instanceId, expanded);
  }
}

function jumpToSearchResult(frame: Frame, ui: SettingsUiState, result: SettingsSearchResult | undefined): void {
  if (!result) return;
  selectCategory(ui, result.category);
  if (result.rowId) {
    if (result.category === "providers" && ui.modelFilter.trim().length > 0) {
      ui.modelFilter = "";
    }
    const lookupRows = ui.unfilteredSearchRowsMemo?.rows ?? ui.allRows;
    const target = ui.allRows.find((row) => row.id === result.rowId) ?? lookupRows.find((row) => row.id === result.rowId);
    if (target?.collapsed && target.model) {
      // The model lives under a collapsed provider: expand it, then focus the row once it has been rebuilt.
      ui.providerExpansion.set(target.model.provider, true);
      ui.pendingRowFocus = { category: result.category, rowId: result.rowId };
    } else {
      const rows = ui.rowsMemo?.rowsByCategory.get(result.category) ?? [];
      const index = rows.findIndex((row) => row.id === result.rowId);
      if (index >= 0) ui.rowHighlights[result.category] = index;
      else ui.pendingRowFocus = { category: result.category, rowId: result.rowId };
    }
    ui.rowManual[result.category] = false;
  }
  ui.searchQuery = "";
  ui.searchMode = false;
  ui.searchIndex = 0;
  ui.searchOffset = 0;
  ui.searchManual = false;
  frame.focused = ui.rowsFocusId;
}

function currentRow(ui: SettingsUiState): SettingRow | undefined {
  return ui.categoryRows[highlightedRowIndex(ui, ui.category, ui.categoryRows)];
}

function moveRowHighlight(ui: SettingsUiState, direction: 1 | -1, page = 1): void {
  const rows = ui.categoryRows;
  if (rows.length === 0) return;
  let next = highlightedRowIndex(ui, ui.category, rows);
  if (next < 0) return;
  for (let step = 0; step < page; step += 1) {
    let guard = rows.length;
    do {
      next = (next + direction + rows.length) % rows.length;
      guard -= 1;
    } while (!isActionable(rows[next]) && guard > 0);
  }
  ui.rowHighlights[ui.category] = next;
  ui.rowManual[ui.category] = false;
}

function resetKeybinding(ui: SettingsUiState, actions: TuiAppActions, row: SettingRow | undefined): void {
  if (row === undefined || !canResetKeybinding(row) || !row.keybinding) return;
  actions.removeKeybinding?.(keybindingTarget(row.keybinding), ui.environmentId);
}

function handleRowKey(frame: Frame, actions: TuiAppActions, key: Key): boolean {
  const ui = settingsUiState(actions);
  if (captureKey(ui, actions, key)) return true;
  if (editKey(ui, key)) return true;
  const rows = ui.categoryRows;
  if (rows.length === 0) return false;
  const row = currentRow(ui);
  if (key.name === "up") {
    moveRowHighlight(ui, -1);
    return true;
  }
  if (key.name === "down") {
    moveRowHighlight(ui, 1);
    return true;
  }
  if (key.name === "pageup") {
    moveRowHighlight(ui, -1, 6);
    return true;
  }
  if (key.name === "pagedown") {
    moveRowHighlight(ui, 1, 6);
    return true;
  }
  if (key.name === "home") {
    const first = firstActionableRowIndex(rows);
    if (first >= 0) ui.rowHighlights[ui.category] = first;
    ui.rowManual[ui.category] = false;
    return true;
  }
  if (key.name === "end") {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (isActionable(rows[index])) {
        ui.rowHighlights[ui.category] = index;
        break;
      }
    }
    ui.rowManual[ui.category] = false;
    return true;
  }
  const isSpace = key.name === "char" && key.text === " " && !key.ctrl && !key.alt;
  if (key.name === "enter" || isSpace) {
    // Providers: Enter folds/unfolds the model list, Space flips On/Off.
    if (row?.kind === "provider") {
      if (isSpace) row.run?.(1);
      else toggleProviderExpanded(ui, row);
    } else {
      activateRow(ui, row, 1);
    }
    return true;
  }
  if (key.name === "left" || key.name === "right") {
    const direction = key.name === "right" ? 1 : -1;
    if (row?.kind === "choice") {
      activateRow(ui, row, direction);
    } else if (row?.kind === "provider") {
      if (key.name === "right" && !providerExpanded(ui, row)) toggleProviderExpanded(ui, row);
      else if (key.name === "left" && providerExpanded(ui, row)) toggleProviderExpanded(ui, row);
      else if (key.name === "left") frame.focused = SETTINGS_NAV_FOCUS_ID;
    } else if (key.name === "left" && row?.kind === "model" && row.model) {
      const parentIndex = rows.findIndex((candidate) => candidate.provider?.instanceId === row.model?.provider);
      const parent = rows[parentIndex];
      if (parent && providerExpanded(ui, parent)) {
        toggleProviderExpanded(ui, parent);
        ui.rowHighlights[ui.category] = parentIndex;
        ui.rowManual[ui.category] = false;
      } else {
        frame.focused = SETTINGS_NAV_FOCUS_ID;
      }
    } else if (key.name === "left") {
      frame.focused = SETTINGS_NAV_FOCUS_ID;
    }
    return true;
  }
  if (printable(key) && key.text.toLowerCase() === "t" && row?.kind === "provider") {
    row.run?.(1);
    return true;
  }
  if (printable(key) && key.text.toLowerCase() === "f" && row?.model?.toggleFavorite) {
    row.model.toggleFavorite();
    return true;
  }
  if (printable(key) && key.text.toLowerCase() === "h" && row?.model?.toggleHidden) {
    row.model.toggleHidden();
    return true;
  }
  if (key.name === "backspace" || (printable(key) && key.text.toLowerCase() === "r")) {
    resetKeybinding(ui, actions, row);
    return true;
  }
  return false;
}

function handleNavKey(frame: Frame, actions: TuiAppActions, key: Key): boolean {
  const ui = settingsUiState(actions);
  if (captureKey(ui, actions, key)) return true;
  if (editKey(ui, key)) return true;
  if (key.name === "right" && ui.searchQuery.length === 0) {
    frame.focused = ui.rowsFocusId;
    return true;
  }
  if (key.name === "left") return true;
  if (key.name === "up" || key.name === "down") {
    const direction = key.name === "down" ? 1 : -1;
    if (ui.searchQuery.length > 0) {
      if (ui.searchResults.length > 0) ui.searchIndex = (ui.searchIndex + direction + ui.searchResults.length) % ui.searchResults.length;
      ui.searchManual = false;
    } else {
      moveCategory(ui, direction);
    }
    return true;
  }
  if (key.name === "enter") {
    if (ui.searchQuery.length > 0) jumpToSearchResult(frame, ui, ui.searchResults[ui.searchIndex]);
    else frame.focused = ui.rowsFocusId;
    return true;
  }
  if (key.name === "backspace" && (ui.searchMode || ui.searchQuery.length > 0)) {
    ui.searchQuery = ui.searchQuery.slice(0, -1);
    ui.searchIndex = 0;
    ui.searchOffset = 0;
    ui.searchManual = false;
    return true;
  }
  if (key.name === "char" && key.text === "/" && !key.ctrl && !key.alt && !ui.searchMode && ui.searchQuery.length === 0) {
    ui.searchMode = true;
    return true;
  }
  if (printable(key)) {
    ui.searchMode = true;
    ui.searchQuery += key.text;
    ui.searchIndex = 0;
    ui.searchOffset = 0;
    ui.searchManual = false;
    return true;
  }
  return false;
}

export function debugSettingsUiState(actions: TuiAppActions): SettingsUiState {
  return settingsUiState(actions);
}

export function handleSettingsEscape(actions: TuiAppActions): boolean {
  const ui = settingsUiState(actions);
  if (ui.capture) {
    ui.capture = undefined;
    return true;
  }
  if (ui.editing) {
    cancelEditing(ui);
    return true;
  }
  if (ui.searchQuery.length > 0) {
    ui.searchQuery = "";
    ui.searchMode = false;
    ui.searchIndex = 0;
    ui.searchOffset = 0;
    ui.searchManual = false;
    return true;
  }
  if (ui.searchMode) {
    ui.searchMode = false;
    return true;
  }
  return false;
}

export function handleSettingsPaneKey(frame: Frame, actions: TuiAppActions, key: Key): boolean {
  const ui = settingsUiState(actions);
  if (captureKey(ui, actions, key)) return true;
  if (editKey(ui, key)) return true;
  if (key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === "f") {
    ui.searchMode = true;
    frame.focused = SETTINGS_NAV_FOCUS_ID;
    return true;
  }
  if (key.name === "char" && key.text === "/" && !key.ctrl && !key.alt) {
    ui.searchMode = true;
    frame.focused = SETTINGS_NAV_FOCUS_ID;
    return true;
  }
  return false;
}

function fitWidth(value: string, columns: number): string {
  if (columns <= 0) return "";
  const clipped = truncate(value, columns);
  return clipped + " ".repeat(Math.max(0, columns - widthOf(clipped)));
}

function hit(x0: number, x1: number, y: number, rowIndex: number, action: RowHitAction): RowHit {
  return { x0, x1, y, rowIndex, action };
}

function rowHeight(row: SettingRow): number {
  if (row.kind === "section") return row.description ? (row.category === "keybindings" ? 4 : 3) : 2;
  if (row.dense) return 1;
  return row.kind === "info" && row.description === undefined ? 1 : 2;
}

interface VisualEntry {
  readonly row: SettingRow;
  readonly index: number;
  readonly start: number;
  readonly height: number;
}

function visualEntries(rows: readonly SettingRow[]): readonly VisualEntry[] {
  const entries: VisualEntry[] = [];
  let start = 0;
  for (const [index, row] of rows.entries()) {
    const height = rowHeight(row);
    entries.push({ row, index, start, height });
    start += height;
  }
  return entries;
}

function maxEntryOffset(entries: readonly VisualEntry[], viewportRows: number): number {
  if (entries.length === 0) return 0;
  let used = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry) continue;
    if (used + entry.height > viewportRows && index !== entries.length - 1) return Math.min(entries.length - 1, index + 1);
    used += entry.height;
  }
  return 0;
}

function ensureEntryVisible(entries: readonly VisualEntry[], selected: number, offset: number, viewportRows: number): number {
  const entry = entries[selected];
  if (!entry) return 0;
  let next = Math.max(0, Math.min(offset, entries.length - 1));
  if (entry.start < (entries[next]?.start ?? 0)) return Math.min(selected, maxEntryOffset(entries, viewportRows));
  const end = () => {
    const startEntry = entries[next];
    if (!startEntry) return 0;
    return startEntry.start + viewportRows;
  };
  while (entry.start + entry.height > end() && next < selected) next += 1;
  return Math.min(next, maxEntryOffset(entries, viewportRows));
}

function drawScrollbar(
  frame: Frame,
  rect: Rect,
  totalEntries: number,
  visibleEntries: number,
  offset: number,
  styles: T3Styles,
): void {
  if (totalEntries <= visibleEntries || rect.rows <= 2 || rect.columns < 1) return;
  const x = rect.x + rect.columns - 1;
  for (let line = 0; line < rect.rows; line += 1) {
    text(frame, x, rect.y + line, "│", styles.surfaces.modal.rule, rect);
  }
  const thumbRows = Math.max(1, Math.floor(rect.rows * visibleEntries / totalEntries));
  const travel = Math.max(1, rect.rows - thumbRows);
  const start = Math.round(travel * offset / Math.max(1, totalEntries - visibleEntries));
  for (let line = start; line < start + thumbRows && line < rect.rows; line += 1) {
    text(frame, x, rect.y + line, "┃", styles.surfaces.modal.accent, rect);
  }
}

function controlTextFor(row: SettingRow, editing: boolean): string {
  if (editing) return "[Save] [Cancel]";
  if (row.kind === "boolean") return row.valueText === "On" ? "● On" : "○ Off";
  if (row.kind === "provider") return row.provider?.enabled ? "[● On]" : "[○ Off]";
  if (row.id === PROVIDERS_FILTER_ROW_ID) return (row.textValue ?? "").length > 0 ? "[×]" : "";
  if (row.kind === "choice") return `‹ ${row.valueText ?? ""} ›`;
  if (row.kind === "text") return `${row.valueText ?? "empty"} [Edit]`;
  if (row.keybinding) return row.kind === "keybinding" ? (row.keybinding.source === "Custom" ? "[Rebind] [Reset]" : "[Rebind]") : "[Fixed]";
  if (row.kind === "project") return `[${row.valueText ?? "Open"}]`;
  if (row.kind === "environment") return `[${row.valueText ?? "select"}]`;
  if (row.kind === "action") {
    const label = row.valueText ?? row.label.replace(/^Reorder /, "");
    return `[${label}]`;
  }
  return row.valueText ?? "";
}

function keybindingColumnWidths(columns: number): { readonly command: number; readonly shortcut: number; readonly source: number } {
  const available = Math.max(30, columns - 22);
  const command = Math.max(18, Math.min(32, Math.floor(available * 0.52)));
  const shortcut = Math.max(11, Math.min(17, Math.floor(available * 0.3)));
  const source = Math.max(6, available - command - shortcut - 2);
  return { command, shortcut, source };
}

type RowPalette = T3Styles["surfaces"]["modal"];

function renderProviderRow(
  frame: Frame,
  rect: Rect,
  row: SettingRow,
  provider: NonNullable<SettingRow["provider"]>,
  rowIndex: number,
  palette: RowPalette,
  styles: T3Styles,
  hits: RowHit[],
): void {
  const y = rect.y;
  const control = provider.enabled ? "[● On]" : "[○ Off]";
  const controlX = rect.x + rect.columns - widthOf(control) - 1;
  const chevronX = rect.x + 1;
  const dotX = rect.x + 6;
  // Body first, dot and switch last: the last matching hit wins, so each control keeps its exact rect.
  hits.push(hit(chevronX, controlX - 2, y, rowIndex, "expand"));
  text(frame, chevronX, y, provider.expanded ? "▾" : "▸", palette.accent, rect);
  drawProviderIcon(frame, { x: rect.x + 3, y, columns: 2, rows: 1 }, {
    provider: provider.instanceId,
    driver: provider.driver,
    instanceId: provider.instanceId,
    ...(provider.accentColor === undefined ? {} : { accentColor: provider.accentColor }),
  }, {
    polarity: styles.polarity,
    surfaceBg: palette.bg,
  });
  const dotEnd = text(frame, dotX, y, provider.enabled ? "●" : "○", provider.enabled ? palette.success : palette.muted, rect);
  hits.push(hit(dotX, dotX + 1, y, rowIndex, "toggle"));
  const nameX = dotEnd + 1;
  const nameEnd = text(frame, nameX, y, truncate(row.label, Math.max(1, controlX - nameX - 2)), provider.enabled ? palette.bold : palette.muted, rect);
  const summaryX = nameEnd + 3;
  const summaryRoom = controlX - 2 - summaryX;
  if (summaryRoom >= 8) text(frame, summaryX, y, truncate(provider.summary, summaryRoom), palette.muted, rect);
  text(frame, controlX, y, control, provider.enabled ? palette.success : palette.muted, rect);
  hits.push(hit(controlX, controlX + widthOf(control) - 1, y, rowIndex, "toggle"));
}

function renderModelRow(
  frame: Frame,
  rect: Rect,
  row: SettingRow,
  model: NonNullable<SettingRow["model"]>,
  rowIndex: number,
  palette: RowPalette,
  hits: RowHit[],
): void {
  const y = rect.y;
  const compact = rect.columns < 64;
  const pills: Array<{ readonly label: string; readonly action: RowHitAction | null; readonly style: number }> = [
    model.isDefault
      ? { label: compact ? "✓" : "✓ Default", action: null, style: palette.success }
      : { label: compact ? "[Set]" : "[Set default]", action: "activate", style: palette.accent },
  ];
  if (model.toggleFavorite) pills.push({ label: model.favorite ? "[★]" : "[☆]", action: "favorite", style: palette.accent });
  if (model.toggleHidden) pills.push({ label: model.hidden ? "[Show]" : "[Hide]", action: "hidden", style: palette.accent });
  // Every pill keeps its own exact hit rect, laid out right to left.
  const pillHits: RowHit[] = [];
  let x = rect.x + rect.columns - 1;
  for (let index = pills.length - 1; index >= 0; index -= 1) {
    const pill = pills[index];
    if (!pill) continue;
    const width = widthOf(pill.label);
    x -= width;
    text(frame, x, y, pill.label, pill.style, rect);
    if (pill.action !== null) pillHits.push(hit(x, x + width - 1, y, rowIndex, pill.action));
    x -= 1;
  }
  const controlsX = x + 1;
  const limit = controlsX - 2;
  let cursor = row.dense ? rect.x + 4 : rect.x + 1;
  hits.push(hit(rect.x + 1, controlsX - 1, y, rowIndex, "select"), ...pillHits);
  cursor = text(frame, cursor, y, truncate(row.label, Math.max(1, limit - cursor)), model.hidden ? palette.muted : palette.bold, rect);
  if (model.favorite && cursor + 2 <= limit) cursor = text(frame, cursor + 1, y, "★", palette.accent, rect);
  if (model.isDefault && cursor + 10 <= limit) cursor = text(frame, cursor + 1, y, "[Default]", palette.accent, rect);
  const detail = model.showProvider ? `${row.valueText ?? model.model} · ${model.providerLabel}` : (row.valueText ?? model.model);
  const room = limit - (cursor + 2);
  if (row.dense) {
    if (room >= 6) text(frame, cursor + 2, y, truncate(detail, room), palette.muted, rect);
  } else if (rect.rows > 1 && row.description) {
    text(frame, rect.x + 2, y + 1, truncate(row.description, Math.max(1, rect.columns - 4)), palette.muted, rect);
  }
}

function renderStandardRow(
  frame: Frame,
  rect: Rect,
  row: SettingRow,
  rowIndex: number,
  selected: boolean,
  editing: EditingState | undefined,
  styles: T3Styles,
  hits: RowHit[],
): void {
  const y = rect.y;
  const isEditing = editing?.rowId === row.id;
  const control = controlTextFor(row, isEditing);
  const controlWidth = Math.min(Math.max(6, widthOf(control)), Math.max(8, Math.floor(rect.columns * 0.42)));
  const labelX = rect.x + 1;
  const controlX = rect.x + rect.columns - controlWidth - 1;
  const titleColumns = Math.max(4, controlX - labelX - 2);
  const actionable = isActionable(row);
  // Every control on a row derives from one palette so selected rows never carry mismatched pill backgrounds.
  const rowPalette = selected ? styles.surfaces.popoverSelected : styles.surfaces.modal;
  paint(frame, { x: rect.x, y, columns: rect.columns, rows: Math.min(2, rect.rows) }, rowPalette.base);

  if (row.kind === "provider" && row.provider) {
    renderProviderRow(frame, rect, row, row.provider, rowIndex, rowPalette, styles, hits);
    return;
  }
  if (row.kind === "model" && row.model) {
    renderModelRow(frame, rect, row, row.model, rowIndex, rowPalette, hits);
    return;
  }

  if (row.id === PROVIDERS_FILTER_ROW_ID) {
    const value = row.textValue ?? "";
    text(
      frame,
      labelX,
      y,
      truncate(`/ ${value.length > 0 ? value : "Filter models…"}`, Math.max(1, controlX - labelX - 1)),
      value.length > 0 ? rowPalette.bold : rowPalette.muted,
      rect,
    );
    hits.push(hit(labelX, controlX - 1, y, rowIndex, "edit"));
  } else if (row.keybinding) {
    const columns = keybindingColumnWidths(rect.columns);
    text(frame, labelX, y, fitWidth(row.label, columns.command), rowPalette.bold, rect);
    text(frame, labelX + columns.command + 1, y, fitWidth(row.keybinding.shortcutLabel, columns.shortcut), rowPalette.accent, rect);
    text(frame, labelX + columns.command + columns.shortcut + 2, y, fitWidth(row.keybinding.source, columns.source), rowPalette.muted, rect);
    if (actionable) hits.push(hit(labelX, controlX - 1, y, rowIndex, "select"));
  } else {
    text(frame, labelX, y, truncate(row.label, titleColumns), rowPalette.bold, rect);
    // The whole row is the click target: booleans toggle, choices cycle forward, text rows start editing.
    if (row.kind === "project" || row.kind === "environment" || row.kind === "action") {
      hits.push(hit(labelX, controlX - 1, y, rowIndex, "activate"));
    } else if (row.kind === "boolean") {
      hits.push(hit(labelX, controlX - 1, y, rowIndex, "toggle"));
    } else if (row.kind === "choice") {
      hits.push(hit(labelX, controlX - 1, y, rowIndex, "cycle-forward"));
    } else if (row.kind === "text") {
      hits.push(hit(labelX, controlX - 1, y, rowIndex, "edit"));
    } else if (actionable) {
      hits.push(hit(labelX, controlX - 1, y, rowIndex, "select"));
    }
  }

  if (isEditing && editing) {
    const before = editing.value.slice(0, editing.cursor).replace(/\r?\n/g, "⏎");
    const after = editing.value.slice(editing.cursor).replace(/\r?\n/g, "⏎");
    const saveX = controlX;
    const cancelX = controlX + 7;
    text(frame, controlX, y, fitWidth(control, controlWidth), rowPalette.accent, rect);
    hits.push(hit(saveX, saveX + 5, y, rowIndex, "save"));
    hits.push(hit(cancelX, cancelX + 7, y, rowIndex, "cancel"));
    const inputMax = Math.max(1, rect.columns - 4);
    const inputX = labelX + 1;
    let x = text(frame, inputX, y + 1, "› ", rowPalette.accent, rect);
    x = text(frame, x, y + 1, truncate(`${before}▏${after}`, Math.max(1, inputMax - 2)), rowPalette.bold, rect);
    const note = editing.error ?? "Enter saves · Esc cancels";
    const room = rect.x + rect.columns - 1 - (x + 2);
    if (room > 3) text(frame, x + 2, y + 1, truncate(note, room), editing.error ? rowPalette.danger : rowPalette.muted, rect);
    return;
  }

  if (row.id === PROVIDERS_FILTER_ROW_ID) {
    if (control.length > 0) {
      const x = rect.x + rect.columns - widthOf(control) - 1;
      text(frame, x, y, control, rowPalette.accent, rect);
      hits.push(hit(x, x + widthOf(control) - 1, y, rowIndex, "clear-filter"));
    }
  } else if ((row.kind !== "info" || row.keybinding) && control.length > 0) {
    const x = rect.x + rect.columns - widthOf(control) - 1;
    const style = row.kind === "boolean"
      ? row.valueText === "On" ? rowPalette.success : rowPalette.muted
      : row.kind === "info" ? rowPalette.muted : rowPalette.accent;
    if (row.kind === "text") {
      const edit = "[Edit]";
      const value = control.slice(0, control.length - edit.length);
      text(frame, x, y, value, rowPalette.text, rect);
      text(frame, x + widthOf(value), y, edit, rowPalette.accent, rect);
    } else {
      text(frame, x, y, control, style, rect);
    }
    if (row.kind === "boolean") hits.push(hit(x, x + widthOf(control) - 1, y, rowIndex, "toggle"));
    else if (row.kind === "choice") {
      hits.push(hit(x, x, y, rowIndex, "cycle-back"));
      hits.push(hit(x + 1, x + widthOf(control) - 2, y, rowIndex, "activate"));
      hits.push(hit(x + widthOf(control) - 1, x + widthOf(control) - 1, y, rowIndex, "cycle-forward"));
    } else if (row.kind === "text") {
      const editX = x + Math.max(0, widthOf(control) - 6);
      hits.push(hit(editX, x + widthOf(control) - 1, y, rowIndex, "edit"));
    } else if (row.kind === "keybinding" && row.keybinding) {
      const resetX = x + widthOf("[Rebind] ");
      hits.push(hit(x, x + 7, y, rowIndex, "rebind"));
      if (row.keybinding.source === "Custom") hits.push(hit(resetX, resetX + 6, y, rowIndex, "reset"));
    } else if (row.kind === "action" || row.kind === "project" || row.kind === "environment") {
      hits.push(hit(x, x + widthOf(control) - 1, y, rowIndex, "activate"));
    }
  } else if (row.kind === "info" && row.valueText) {
    const value = truncate(row.valueText, Math.max(8, Math.floor(rect.columns * 0.4)));
    text(frame, rect.x + rect.columns - widthOf(value) - 1, y, value, rowPalette.muted, rect);
  }

  if (rect.rows > 1) {
    const description = row.description ?? "";
    const prefix = row.kind === "keybinding" && row.keybinding ? `${String(row.keybinding.command)}${row.keybinding.when ? ` when ${row.keybinding.when}` : ""}` : description;
    if (prefix.length > 0) text(frame, labelX + 1, y + 1, truncate(prefix, Math.max(1, rect.columns - 4)), rowPalette.muted, rect);
  }
}

function renderSection(
  frame: Frame,
  rect: Rect,
  row: SettingRow,
  styles: T3Styles,
  expandAllLabel: string | null,
  inlineHits: InlineHit[],
): void {
  paint(frame, rect, styles.surfaces.modal.base);
  // Accent + rule + count make every section start unmistakable while scrolling a long list.
  let labelColumns = Math.max(1, rect.columns - 2);
  if (expandAllLabel !== null && row.id === PROVIDERS_SECTION_ID) {
    const pillX = rect.x + rect.columns - widthOf(expandAllLabel) - 1;
    text(frame, pillX, rect.y, expandAllLabel, styles.surfaces.modal.accent, rect);
    inlineHits.push({ y: rect.y, x0: pillX, x1: pillX + widthOf(expandAllLabel) - 1, action: "toggle-all-providers" });
    labelColumns = Math.max(1, pillX - rect.x - 2);
  }
  text(frame, rect.x + 1, rect.y, truncate(row.label, labelColumns), styles.surfaces.modal.accent, rect);
  if (rect.rows <= 1) return;
  const description = row.description ?? "";
  const ruleY = rect.y + (description ? 2 : 1);
  if (description) {
    text(frame, rect.x + 2, rect.y + 1, truncate(description, Math.max(1, rect.columns - 4)), styles.surfaces.modal.muted, rect);
  }
  if (ruleY < rect.y + rect.rows) {
    const keybindingHeader = row.category === "keybindings" && row.id === "keybindings:section:commands";
    if (keybindingHeader) {
      const columns = keybindingColumnWidths(rect.columns);
      const action = "Action";
      const actionX = rect.x + rect.columns - widthOf(action) - 1;
      const left = `${fitWidth("Command", columns.command)} ${fitWidth("Shortcut", columns.shortcut)} ${fitWidth("Source", columns.source)}`;
      text(frame, rect.x + 1, ruleY, truncate(left, Math.max(1, actionX - rect.x - 2)), styles.surfaces.modal.rule, rect);
      text(frame, actionX, ruleY, action, styles.surfaces.modal.rule, rect);
    } else {
      text(frame, rect.x + 1, ruleY, "─".repeat(Math.max(0, rect.columns - 2)), styles.surfaces.modal.rule, rect);
    }
  }
}

function applyRowHit(ui: SettingsUiState, frame: Frame, actions: TuiAppActions, hit: RowHit): void {
  const row = ui.categoryRows[hit.rowIndex];
  if (!row || !isActionable(row)) return;
  ui.rowHighlights[ui.category] = hit.rowIndex;
  frame.focused = ui.rowsFocusId;
  if (hit.action === "select") return;
  if (hit.action === "save") {
    validateEditing(ui);
    return;
  }
  if (hit.action === "cancel") {
    cancelEditing(ui);
    return;
  }
  if (hit.action === "favorite") {
    row.model?.toggleFavorite?.();
    return;
  }
  if (hit.action === "hidden") {
    row.model?.toggleHidden?.();
    return;
  }
  if (hit.action === "expand") {
    toggleProviderExpanded(ui, row);
    return;
  }
  if (hit.action === "clear-filter") {
    ui.modelFilter = "";
    return;
  }
  if (hit.action === "rebind") {
    startCapture(ui, row);
    return;
  }
  if (hit.action === "reset") {
    resetKeybinding(ui, actions, row);
    return;
  }
  if (hit.action === "edit") {
    startEditing(ui, row);
    return;
  }
  if (hit.action === "cycle-back") {
    activateRow(ui, row, -1);
    return;
  }
  if (hit.action === "cycle-forward" || hit.action === "toggle" || hit.action === "activate") {
    activateRow(ui, row, 1);
  }
}

function wheelDelta(key: Key): number {
  return key.mouse?.action === "scroll-up" ? -1 : key.mouse?.action === "scroll-down" ? 1 : 0;
}

function passiveMouse(key: Key): boolean {
  const action = key.mouse?.action;
  return action === "move" || action === "drag" || action === "release";
}

function expansionKey(expansion: ReadonlyMap<string, boolean>): string {
  let key = "";
  for (const [instanceId, expanded] of expansion) key += `${instanceId}${expanded ? "+" : "-"},`;
  return key;
}

/** One O(N) pass: displayed rows grouped by category plus the nav counts, built once per memoized row build. */
function partitionRows(allRows: readonly SettingRow[]): Pick<RowsMemo, "rowsByCategory" | "counts"> {
  const rowsByCategory = new Map<SettingsCategoryValue, SettingRow[]>();
  const counts = new Map<SettingsCategoryValue, number>();
  for (const row of allRows) {
    if (row.collapsed) continue;
    let bucket = rowsByCategory.get(row.category);
    if (!bucket) {
      bucket = [];
      rowsByCategory.set(row.category, bucket);
    }
    bucket.push(row);
    if (row.kind !== "section") counts.set(row.category, (counts.get(row.category) ?? 0) + 1);
  }
  return { rowsByCategory, counts };
}

/** Rebuilds the 200+ settings rows only when state, filter, provider folds, or icon style actually change. */
function settingsRowsMemo(ui: SettingsUiState, state: TuiAppState, actions: TuiAppActions): RowsMemo {
  const key = `${ui.modelFilter}\u0000${expansionKey(ui.providerExpansion)}\u0000${settingsRowsVolatileKey(actions)}`;
  const memo = ui.rowsMemo;
  if (memo && memo.state === state && memo.key === key) return memo;
  const allRows = buildSettingsRows(state, actions, { modelFilter: ui.modelFilter, providerExpansion: ui.providerExpansion });
  const next: RowsMemo = { state, key, allRows, ...partitionRows(allRows) };
  ui.rowsMemo = next;
  return next;
}

function settingsSearchResults(
  ui: SettingsUiState,
  state: TuiAppState,
  actions: TuiAppActions,
  allRows: readonly SettingRow[],
): readonly SettingsSearchResult[] {
  if (ui.searchQuery.length === 0) return [];
  const searchSource = ui.modelFilter.trim().length === 0
    ? allRows
    : (() => {
        const key = `\u0000${expansionKey(ui.providerExpansion)}\u0000${settingsRowsVolatileKey(actions)}`;
        const cached = ui.unfilteredSearchRowsMemo;
        if (cached && cached.state === state && cached.key === key) return cached.rows;
        const rows = buildSettingsRows(state, actions, { modelFilter: "", providerExpansion: ui.providerExpansion });
        ui.unfilteredSearchRowsMemo = { state, key, rows };
        return rows;
      })();
  const memo = ui.searchMemo;
  if (memo && memo.rows === searchSource && memo.query === ui.searchQuery) return memo.results;
  const results = searchSettingsRows(ui.searchQuery, searchSource);
  ui.searchMemo = { rows: searchSource, query: ui.searchQuery, results };
  return results;
}

export function renderSettingsTwoPane(
  frame: Frame,
  content: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const ui = settingsUiState(actions, frame);
  const { allRows, rowsByCategory, counts: rowCounts } = settingsRowsMemo(ui, state, actions);
  const searching = ui.searchQuery.length > 0;
  const searchResults = settingsSearchResults(ui, state, actions, allRows);
  ui.allRows = allRows;
  const pending = ui.pendingRowFocus;
  if (pending && rowsByCategory.get(pending.category)?.some((candidate) => candidate.id === pending.rowId)) {
    ui.pendingRowFocus = undefined;
    ui.rowHighlights[pending.category] = (rowsByCategory.get(pending.category) ?? []).findIndex((candidate) => candidate.id === pending.rowId);
  }
  const categoryRows = rowsByCategory.get(ui.category) ?? [];
  ui.categoryRows = categoryRows;
  ui.searchResults = searchResults;
  ui.rowsFocusId = `${rootIdForCategory(ui.category)}/content`;
  ui.environmentId = settingsEnvironmentId(state);
  if (ui.searchIndex >= searchResults.length) ui.searchIndex = Math.max(0, searchResults.length - 1);
  ui.rowHits = [];
  ui.inlineHits = [];

  paint(frame, content, styles.surfaces.modal.base);
  const footerY = content.y + content.rows - 1;
  const bodyRows = Math.max(1, content.rows - 1);
  const navColumns = Math.max(28, Math.min(34, Math.floor(content.columns * 0.3)));
  const navRect: Rect = { x: content.x, y: content.y, columns: navColumns, rows: bodyRows };
  const dividerX = content.x + navColumns;
  const rightRect: Rect = {
    x: dividerX + 1,
    y: content.y,
    columns: Math.max(0, content.columns - navColumns - 1),
    rows: bodyRows,
  };
  for (let line = 0; line < content.rows; line += 1) {
    text(frame, dividerX, content.y + line, "│", styles.surfaces.modal.border, content);
  }
  text(frame, dividerX, content.y + 1, "┼", styles.surfaces.modal.border, content);
  text(frame, dividerX, content.y + 3, "├", styles.surfaces.modal.border, content);
  let scrollPosition = "";

  const highlightIndex = highlightedRowIndex(ui, ui.category, categoryRows);
  const navKeyHandler = (key: Key) => handleNavKey(frame, actions, key);
  const rowsKeyHandler = (key: Key) => handleRowKey(frame, actions, key);

  const NavPrimitive = ui.capture ? SettingsNavCapture : SettingsNav;
  NavPrimitive.Root(frame, { id: "t3-settings-tabs", label: "Settings tabs", onKey: navKeyHandler, onMouse: (key, rect) => {
    const mouse = key.mouse;
    if (!mouse || passiveMouse(key)) return false;
    const delta = wheelDelta(key);
    if (delta !== 0) {
      const listRows = Math.max(1, rect.rows - 2);
      const max = Math.max(0, NAV_ENTRIES.length - listRows);
      const next = Math.max(0, Math.min(max, ui.navOffset + delta));
      // Always consume the wheel: an unhandled wheel tick becomes an arrow key and would change the category.
      ui.navOffset = next;
      ui.navManual = true;
      return true;
    }
    if (mouse.action !== "press" || mouse.button !== "left") return false;
    const hit = [...ui.navHits].reverse().find((candidate) =>
      candidate.y === mouse.y && mouse.x >= candidate.x0 && mouse.x <= candidate.x1,
    );
    frame.focused = SETTINGS_NAV_FOCUS_ID;
    if (hit?.kind === "category") {
      selectCategory(ui, hit.category);
      ui.searchQuery = "";
      ui.searchMode = false;
    } else if (hit?.kind === "clear") {
      ui.searchQuery = "";
      ui.searchIndex = 0;
      ui.searchOffset = 0;
    } else if (hit?.kind === "search") {
      ui.searchMode = true;
    }
    return true;
  } }, (nav) => {
    NavPrimitive.List(nav, navRect, () => {
      ui.navHits = [{ kind: "search", y: navRect.y, x0: navRect.x, x1: navRect.x + navRect.columns - 1 }];
      const query = ui.searchQuery || "Search settings...";
      const suffix = ui.searchMode ? "▏" : "";
      const clear = ui.searchQuery.length > 0 ? " [×]" : "";
      text(frame, navRect.x + 1, navRect.y, truncate(`/ ${query}${suffix}`, Math.max(1, navRect.columns - 2 - widthOf(clear))), ui.searchMode || ui.searchQuery ? styles.surfaces.modal.text : styles.surfaces.modal.muted, navRect);
      if (clear) {
        const x = navRect.x + navRect.columns - 3;
        text(frame, x, navRect.y, "[×]", styles.surfaces.modal.muted, navRect);
        ui.navHits.push({ kind: "clear", y: navRect.y, x0: x, x1: x + 2 });
      }
      text(frame, navRect.x, navRect.y + 1, "─".repeat(Math.max(0, navRect.columns)), styles.surfaces.modal.rule, navRect);
      const listY = navRect.y + 2;
      const listRows = Math.max(0, navRect.y + navRect.rows - listY);
      const entries = NAV_ENTRIES;
      const activeIndex = entries.findIndex((entry) => entry.kind === "category" && entry.category === ui.category);
      const maximum = Math.max(0, entries.length - listRows);
      let offset = Math.max(0, Math.min(ui.navOffset, maximum));
      if (!ui.navManual) {
        if (activeIndex < offset) offset = activeIndex;
        if (activeIndex >= offset + listRows) offset = activeIndex - listRows + 1;
      }
      ui.navOffset = Math.max(0, Math.min(offset, maximum));
      for (let line = 0; line < listRows && ui.navOffset + line < entries.length; line += 1) {
        const entry = entries[ui.navOffset + line];
        if (!entry) continue;
        const y = listY + line;
        const itemRect = { x: navRect.x, y, columns: navRect.columns, rows: 1 };
        if (entry.kind === "heading") {
          text(frame, navRect.x + 1, y, truncate(entry.label, navRect.columns - 2), styles.surfaces.modal.subtle, itemRect);
          continue;
        }
        const active = entry.category === ui.category;
        const count = rowCounts.get(entry.category) ?? 0;
        ui.navHits.push({ kind: "category", y, x0: navRect.x, x1: navRect.x + navRect.columns - 1, category: entry.category });
        paint(frame, itemRect, active ? styles.surfaces.modal.selected : styles.surfaces.modal.base);
        const countText = String(count);
        const labelColumns = Math.max(4, navRect.columns - widthOf(countText) - 5);
        text(frame, navRect.x + 1, y, truncate(`${active ? "▎" : " "}${settingsCategoryIcon(entry.category)} ${entry.label}`, labelColumns), active ? styles.surfaces.modal.selected : styles.surfaces.modal.text, itemRect);
        text(frame, navRect.x + navRect.columns - widthOf(countText) - 1, y, countText, active ? styles.surfaces.modal.selected : styles.surfaces.modal.muted, itemRect);
      }
    });
  });

  const closeLabel = "[× Close]";
  const closeRect: Rect = {
    x: rightRect.x + Math.max(0, rightRect.columns - closeLabel.length - 1),
    y: rightRect.y,
    columns: Math.min(closeLabel.length, rightRect.columns),
    rows: 1,
  };
  SettingsClick.Root(frame, { id: "t3-settings-close", label: "Close settings", onKey: () => false, onMouse: (key) => {
    const mouse = key.mouse;
    if (!mouse || passiveMouse(key)) return false;
    if (mouse.action === "press" && mouse.button === "left") {
      closeSettings(actions);
      return true;
    }
    return false;
  } }, (click) => {
    SettingsClick.Region(click, closeRect, () => {
      text(frame, closeRect.x, closeRect.y, closeLabel, styles.surfaces.modal.muted, closeRect);
    });
  });

  const breadcrumb = searching ? `Settings / Search` : `Settings / ${settingsCategoryLabel(ui.category)}`;
  text(frame, rightRect.x + 1, rightRect.y, truncate(breadcrumb, Math.max(1, rightRect.columns - closeLabel.length - 3)), styles.surfaces.modal.bold, rightRect);
  text(frame, rightRect.x, rightRect.y + 1, "─".repeat(Math.max(0, rightRect.columns)), styles.surfaces.modal.rule, rightRect);

  const failure = serverSettingsFailure(actions);
  const status = ui.capture?.conflictCommand
    ? "Shortcut conflict — review the overwrite warning below"
    : ui.capture
      ? `Press new shortcut for ${ui.capture.row.description}… (Esc cancels)`
      : ui.editing?.error
        ? `Editing inline — ${ui.editing.error}`
        : ui.editing
          ? "Editing inline — Enter saves · Esc cancels"
          : failure
            ? `Server settings update failed: ${failure}`
            : searching
              ? `${searchResults.length} result${searchResults.length === 1 ? "" : "s"} · Enter opens · Esc clears`
              : `Scope: device + env (${ui.environmentId ?? "local"})`;
  text(frame, rightRect.x + 1, rightRect.y + 2, truncate(status, Math.max(1, rightRect.columns - 2)), ui.capture || ui.editing ? styles.surfaces.modal.accent : failure ? styles.surfaces.modal.danger : styles.surfaces.modal.muted, rightRect);
  text(frame, rightRect.x, rightRect.y + 3, "─".repeat(Math.max(0, rightRect.columns)), styles.surfaces.modal.rule, rightRect);

  const rowsRect: Rect = {
    x: rightRect.x + 1,
    y: rightRect.y + 4,
    columns: Math.max(1, rightRect.columns - 2),
    rows: Math.max(0, rightRect.rows - 4),
  };

  const RowsPrimitive = ui.capture ? SettingsRowsCapture : SettingsRows;
  RowsPrimitive.Root(frame, { id: rootIdForCategory(ui.category), label: `${settingsCategoryLabel(ui.category)} settings`, onKey: rowsKeyHandler, onMouse: (key, rect) => {
    const mouse = key.mouse;
    if (!mouse || passiveMouse(key)) return false;
    const delta = wheelDelta(key);
    if (delta !== 0) {
      if (searching) {
        const visible = Math.max(1, Math.floor(rect.rows / 2));
        const next = Math.max(0, Math.min(Math.max(0, searchResults.length - visible), ui.searchOffset + delta));
        ui.searchOffset = next;
        ui.searchManual = true;
      } else {
        const entries = visualEntries(categoryRows);
        const max = maxEntryOffset(entries, ui.rowViewportRows);
        const current = ui.rowOffsets[ui.category] ?? 0;
        const next = Math.max(0, Math.min(max, current + delta));
        ui.rowOffsets[ui.category] = next;
        if (next !== current) ui.rowManual[ui.category] = true;
      }
      return true;
    }
    if (mouse.action !== "press" || mouse.button !== "left") return false;
    frame.focused = ui.rowsFocusId;
    const inline = [...ui.inlineHits].reverse().find((candidate) => candidate.y === mouse.y && mouse.x >= candidate.x0 && mouse.x <= candidate.x1);
    if (inline) {
      if (inline.action === "overwrite" && ui.capture?.shortcut) commitCapture(ui, actions, ui.capture, ui.capture.shortcut);
      else if (inline.action === "cancel-capture") ui.capture = undefined;
      else if (inline.action === "search-result") jumpToSearchResult(frame, ui, searchResults[inline.resultIndex ?? -1]);
      else if (inline.action === "toggle-all-providers") setAllProvidersExpanded(ui, !allProvidersExpanded(ui));
      return true;
    }
    const rowHit = [...ui.rowHits].reverse().find((candidate) => candidate.y === mouse.y && mouse.x >= candidate.x0 && mouse.x <= candidate.x1);
    if (rowHit) applyRowHit(ui, frame, actions, rowHit);
    return true;
  } }, (rows) => {
    RowsPrimitive.Content(rows, rowsRect, () => {
      paint(frame, rowsRect, styles.surfaces.modal.base);
      if (searching) {
        if (searchResults.length === 0) {
          text(frame, rowsRect.x + 1, rowsRect.y + 1, "No settings found", styles.surfaces.modal.muted, rowsRect);
          return;
        }
        const perResult = 2;
        const visible = Math.max(1, Math.floor(rowsRect.rows / perResult));
        const maxOffset = Math.max(0, searchResults.length - visible);
        ui.searchOffset = Math.max(0, Math.min(ui.searchOffset, maxOffset));
        if (!ui.searchManual) {
          if (ui.searchIndex < ui.searchOffset) ui.searchOffset = ui.searchIndex;
          if (ui.searchIndex >= ui.searchOffset + visible) ui.searchOffset = ui.searchIndex - visible + 1;
        }
        for (let line = 0; line < visible && ui.searchOffset + line < searchResults.length; line += 1) {
          const resultIndex = ui.searchOffset + line;
          const result = searchResults[resultIndex];
          if (!result) continue;
          const y = rowsRect.y + line * perResult;
          const itemRect = { x: rowsRect.x, y, columns: rowsRect.columns, rows: perResult };
          const active = resultIndex === ui.searchIndex;
          const palette = active ? styles.surfaces.popoverSelected : styles.surfaces.modal;
          paint(frame, itemRect, palette.base);
          const title = `${result.categoryIcon} ${result.title}`;
          const category = `[${result.categoryLabel}]`;
          text(frame, rowsRect.x + 1, y, truncate(title, Math.max(4, rowsRect.columns - widthOf(category) - 4)), palette.bold, itemRect);
          text(frame, rowsRect.x + rowsRect.columns - widthOf(category) - 1, y, category, palette.muted, itemRect);
          text(frame, rowsRect.x + 2, y + 1, truncate(result.description ?? "Open this setting", Math.max(1, rowsRect.columns - 4)), palette.muted, itemRect);
          ui.inlineHits.push({ y, x0: rowsRect.x, x1: rowsRect.x + rowsRect.columns - 1, action: "search-result", resultIndex });
          ui.inlineHits.push({ y: y + 1, x0: rowsRect.x, x1: rowsRect.x + rowsRect.columns - 1, action: "search-result", resultIndex });
        }
        drawScrollbar(frame, rowsRect, searchResults.length, visible, ui.searchOffset, styles);
        if (searchResults.length > visible) scrollPosition = `${Math.min(searchResults.length, ui.searchOffset + visible)}/${searchResults.length}`;
        return;
      }

      if (categoryRows.length === 0) {
        text(frame, rowsRect.x, rowsRect.y + 1, "No settings in this category yet.", styles.surfaces.modal.muted, rowsRect);
        return;
      }
      const entries = visualEntries(categoryRows);
      const expandAllLabel = ui.category === "providers" && providerRows(ui).length > 0
        ? (allProvidersExpanded(ui) ? "[Collapse all]" : "[Expand all]")
        : null;
      let contentY = rowsRect.y;
      let availableRows = rowsRect.rows;
      if (ui.capture?.conflictCommand) {
        const warning = `Conflicts with ${ui.capture.conflictCommand} — `;
        text(frame, rowsRect.x + 1, contentY, truncate(warning, Math.max(1, rowsRect.columns - 22)), styles.surfaces.modal.warning, rowsRect);
        const overwrite = "[Overwrite]";
        const cancel = "[Cancel]";
        const overwriteX = rowsRect.x + Math.min(widthOf(warning) + 1, Math.max(1, rowsRect.columns - widthOf(overwrite) - widthOf(cancel) - 3));
        const cancelX = overwriteX + widthOf(overwrite) + 1;
        text(frame, overwriteX, contentY, overwrite, styles.surfaces.modal.accent, rowsRect);
        text(frame, cancelX, contentY, cancel, styles.surfaces.modal.muted, rowsRect);
        ui.inlineHits.push({ y: contentY, x0: overwriteX, x1: overwriteX + widthOf(overwrite) - 1, action: "overwrite" });
        ui.inlineHits.push({ y: contentY, x0: cancelX, x1: cancelX + widthOf(cancel) - 1, action: "cancel-capture" });
        contentY += 2;
        availableRows = Math.max(0, availableRows - 2);
      }
      const viewport: Rect = { x: rowsRect.x, y: contentY, columns: rowsRect.columns, rows: availableRows };
      const maxOffset = maxEntryOffset(entries, viewport.rows);
      ui.rowViewportRows = viewport.rows;
      let offset = Math.max(0, Math.min(ui.rowOffsets[ui.category] ?? 0, maxOffset));
      if (highlightIndex >= 0 && ui.rowManual[ui.category] !== true) offset = ensureEntryVisible(entries, highlightIndex, offset, viewport.rows);
      ui.rowOffsets[ui.category] = offset;
      const firstVisibleStart = entries[offset]?.start ?? 0;
      let visibleCount = 0;
      for (let index = offset; index < entries.length; index += 1) {
        const entry = entries[index];
        if (!entry) continue;
        const y = viewport.y + entry.start - firstVisibleStart;
        if (y + entry.height > viewport.y + viewport.rows) break;
        visibleCount += 1;
        const itemRect = { x: viewport.x, y, columns: viewport.columns - 1, rows: entry.height };
        if (entry.row.kind === "section") {
          renderSection(frame, itemRect, entry.row, styles, expandAllLabel, ui.inlineHits);
        } else {
          renderStandardRow(frame, itemRect, entry.row, entry.index, entry.index === highlightIndex, ui.editing, styles, ui.rowHits);
        }
      }
      drawScrollbar(frame, viewport, entries.length, Math.max(1, visibleCount), offset, styles);
      if (entries.length > visibleCount) scrollPosition = `${Math.min(entries.length, offset + visibleCount)}/${entries.length}`;
    });
  });

  text(frame, content.x, footerY, "─".repeat(Math.max(0, content.columns)), styles.surfaces.modal.rule, content);
  const footer = ui.capture
    ? "Enter confirms overwrite · Esc cancels"
    : ui.editing
      ? "←/→ move · Ctrl+U clears"
      : searching
        ? "↑↓ result · Enter open · Esc clear"
        : ui.category === "providers"
          ? "Enter fold · Space on/off · ←/→ fold · f ★ · h hide · / search"
          : ui.category === "keybindings"
            ? "Enter rebind · r reset custom · / search"
            : "↑↓ navigate · Enter edit · ←/→ cycle · / search · Esc close";
  const positionLabel = scrollPosition.length > 0 ? ` ${scrollPosition} ` : "";
  const footerColumns = Math.max(1, rightRect.columns - 2 - widthOf(positionLabel));
  text(frame, rightRect.x + 1, footerY, truncate(footer, footerColumns), styles.surfaces.modal.muted, content);
  if (positionLabel) text(frame, rightRect.x + rightRect.columns - widthOf(positionLabel) - 1, footerY, positionLabel, styles.surfaces.modal.muted, content);
  const navFooter = "↑↓ categories";
  text(frame, navRect.x + 1, footerY, truncate(navFooter, Math.max(1, navRect.columns - 2)), styles.surfaces.modal.muted, content);
  text(frame, dividerX, footerY, "┴", styles.surfaces.modal.border, content);
}
