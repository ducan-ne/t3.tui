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
import { formatTuiShortcutLabel, shortcutInputFromKey as shortcutFromKey, type TuiKeybindingTableRow } from "../../platform/keybindings.ts";
import { resetTuiKeybinding, setTuiKeybinding } from "../../platform/tuiKeymap.ts";
import { T3Shared } from "../../t3-bridge/index.ts";
import { drawProviderIcon } from "../graphics/providerIcons.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import {
  MIXED_VALUE,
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
import {
  FRESH_PROVIDERS_PAGE_STATE,
  PROVIDERS_FILTER_ROW_ID,
  providersPageKey,
  type ProvidersPageState,
  type ProvidersPageView,
} from "./providers.ts";
import { archivedClockDelayMs } from "./archived.ts";
import { KEYBINDINGS_FILTER_ROW_ID } from "./keybindings.ts";
import { settingsNoticeLines } from "./shared.ts";

export const SETTINGS_NAV_FOCUS_ID = "t3-settings-tabs/list";

const CATEGORY_VALUES = SETTINGS_CATEGORIES.map((category) => category.value);

interface EditingState {
  readonly rowId: string;
  readonly original: string;
  value: string;
  cursor: number;
  error?: string;
  /** A save that resolves later is in flight; the draft stays until it settles. */
  saving?: boolean;
}

/** A terminal chord being recorded into the TUI's `keybindings.json` (the server chord is edited in the keybinding editor dialog). */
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
  | "open"
  | "move-up"
  | "move-down"
  | "edit-model"
  | "remove-model"
  | "secondary"
  | "reset-row"
  | "clear-filter"
  | "rebind"
  | "rebind-terminal"
  | "reset"
  | "unassign"
  | "remove";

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
  readonly action: "overwrite" | "cancel-capture" | "search-result";
  readonly resultIndex?: number;
}

/** Rows of one `buildSettingsRows` run, partitioned once per build instead of once per frame. */
interface RowsMemo {
  readonly state: TuiAppState;
  readonly key: string;
  readonly allRows: readonly SettingRow[];
  readonly rowsByCategory: ReadonlyMap<SettingsCategoryValue, readonly SettingRow[]>;
}

interface SettingsUiState {
  lastGeneration: number;
  category: SettingsCategoryValue;
  /** The `state.settingsCategory` the pane last saw: a different one is a request from outside to select that page. */
  seenCategory?: string;
  /** Bumped when the Archive page's relative times change, so its rows rebuild. */
  archivedTick?: number;
  archivedTimer?: ReturnType<typeof setTimeout>;
  /** The `state.archivedThreads` the timer was scheduled for. */
  archivedTimerFor?: unknown;
  rowsFocusId: string;
  allRows: readonly SettingRow[];
  categoryRows: readonly SettingRow[];
  rowsMemo?: RowsMemo;
  searchMemo?: { readonly rows: readonly SettingRow[]; readonly query: string; readonly results: readonly SettingsSearchResult[] };
  /** The Keybindings page's search text; kept across a reopened pane. */
  keybindingsQuery: string;
  /** The Providers page's selection, filter, confirm and held placements; kept across a reopened pane. */
  providersPage: ProvidersPageState;
  providersView?: ProvidersPageView;
  /** The pending rebuild of the Providers page for its "Checked …" label. */
  providersRefreshTimer?: ReturnType<typeof setTimeout>;
  /** Redraws the frame the pane last rendered into, for work that finishes between frames. */
  redraw?: () => void;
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
  /** The row each pane's highlight is on: a rebuilt list (a saved row, a provider probe) moves rows under an index. */
  rowHighlightIds: Partial<Record<SettingsCategoryValue, string>>;
  rowOffsets: Partial<Record<SettingsCategoryValue, number>>;
  rowManual: Partial<Record<SettingsCategoryValue, boolean>>;
  rowHits: RowHit[];
  inlineHits: InlineHit[];
  editing?: EditingState;
  capture?: CaptureState;
}

function freshSettingsUiState(): SettingsUiState {
  return {
    lastGeneration: -1,
    category: "general",
    rowsFocusId: `${rootIdForCategory("general")}/content`,
    allRows: [],
    categoryRows: [],
    keybindingsQuery: "",
    providersPage: FRESH_PROVIDERS_PAGE_STATE,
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
    rowHighlightIds: {},
    rowOffsets: {},
    rowManual: {},
    rowHits: [],
    inlineHits: [],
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
    // Settings opened again starts afresh, on the page it showed; a dialog opened from it holds it (holdSettingsPane).
    if (ui.lastGeneration >= 0 && frame.generation > ui.lastGeneration + 1) {
      const { category, providersPage, seenCategory, keybindingsQuery } = ui;
      Object.assign(ui, freshSettingsUiState());
      ui.category = category;
      ui.providersPage = providersPage;
      ui.keybindingsQuery = keybindingsQuery;
      if (seenCategory !== undefined) ui.seenCategory = seenCategory;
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

function printable(key: Key): boolean {
  return key.name === "char" && key.text.length > 0 && !key.ctrl && !key.alt;
}

function isActionable(row: SettingRow | undefined): boolean {
  return row !== undefined && row.kind !== "section" && row.kind !== "info";
}

function firstActionableRowIndex(rows: readonly SettingRow[]): number {
  return rows.findIndex((row) => isActionable(row));
}

/**
 * A dialog opened from Settings (its modal's `returnTo`) shows instead of the pane, as web's dialogs show over
 * the settings route: the pane keeps its page, highlight, scroll and drafts for the dialog's return.
 */
export function holdSettingsPane(actions: TuiAppActions, frame: Frame): void {
  const ui = settingsUiStates.get(actions);
  if (ui !== undefined && ui.lastGeneration >= 0) ui.lastGeneration = frame.generation;
}

function highlightedRowIndex(ui: SettingsUiState, category: SettingsCategoryValue, rows: readonly SettingRow[]): number {
  if (rows.length === 0) return -1;
  const stored = ui.rowHighlights[category];
  const storedId = ui.rowHighlightIds[category];
  if (stored !== undefined && storedId !== undefined && rows[stored]?.id !== storedId) {
    // The list was rebuilt under the highlight: it stays on its row, or takes the row now in its place.
    const moved = rows.findIndex((row) => row.id === storedId);
    const next = moved >= 0 ? moved : actionableIndexFrom(rows, Math.max(0, Math.min(stored, rows.length - 1)));
    if (isActionable(rows[next])) {
      setRowHighlight(ui, category, rows, next);
      return next;
    }
  }
  if (stored !== undefined && stored >= 0 && stored < rows.length && isActionable(rows[stored])) return stored;
  // Opening a pane lands on its first setting; in Providers, on the instance the editor shows.
  const provider = rows.findIndex((row) => row.provider?.selected === true);
  const preferred = provider >= 0 ? provider : firstActionableRowIndex(rows);
  const initial = preferred >= 0 ? preferred : firstActionableRowIndex(rows);
  setRowHighlight(ui, category, rows, initial);
  return initial;
}

/** Puts a pane's highlight on `rows[index]`, remembering the row so a rebuilt list keeps it there. */
function setRowHighlight(ui: SettingsUiState, category: SettingsCategoryValue, rows: readonly SettingRow[], index: number): void {
  ui.rowHighlights[category] = index;
  const id = rows[index]?.id;
  if (id === undefined) delete ui.rowHighlightIds[category];
  else ui.rowHighlightIds[category] = id;
}

function rootIdForCategory(category: SettingsCategoryValue): string {
  if (category === "providers") return "t3-settings-model-list";
  if (category === "keybindings") return "t3-settings-keybindings-list";
  return `t3-settings-${category}-rows`;
}

function rowIsEditableText(row: SettingRow | undefined): row is SettingRow {
  return row?.kind === "text" && row.saveText !== undefined && row.readOnly !== true;
}

/** Reset covers web's Reset to default (a custom server rule with a default) and a custom terminal chord. */
function canResetKeybinding(row: SettingRow | undefined): boolean {
  const view = row?.keybinding;
  return row?.kind === "keybinding" && view !== undefined && (view.reset !== undefined || view.terminalRow.terminalSource === "Custom");
}

type NavEntry =
  | { readonly kind: "heading"; readonly label: string }
  | { readonly kind: "category"; readonly label: string; readonly category: SettingsCategoryValue };

const NAV_ENTRIES: readonly NavEntry[] = SETTINGS_CATEGORY_GROUPS.flatMap((group) => [
  ...("headingHidden" in group && group.headingHidden ? [] : [{ kind: "heading" as const, label: group.heading }]),
  ...group.categories.map((category) => ({
    kind: "category" as const,
    label: category.label,
    category: category.value,
  })),
]);

function categoryIndex(category: SettingsCategoryValue): number {
  return Math.max(0, CATEGORY_VALUES.indexOf(category));
}

/** The one place the pane's category changes by its own navigation; the app state follows through `openSettingsCategory`. */
function selectCategory(ui: SettingsUiState, category: SettingsCategoryValue, actions: TuiAppActions): void {
  if (ui.category !== category) {
    ui.category = category;
    cancelEditing(ui);
    ui.capture = undefined;
    actions.openSettingsCategory?.(category);
  }
  ui.rowsFocusId = `${rootIdForCategory(category)}/content`;
}

/** A page requested from outside (the palette's "Settings: TUI") selects once; the pane's own navigation is never reverted. */
function adoptRequestedCategory(ui: SettingsUiState, requested: string | undefined): void {
  if (requested === undefined || requested === ui.seenCategory) return;
  ui.seenCategory = requested;
  if (!CATEGORY_VALUES.includes(requested as SettingsCategoryValue) || requested === ui.category) return;
  ui.category = requested as SettingsCategoryValue;
  cancelEditing(ui);
  ui.capture = undefined;
}

function moveCategory(ui: SettingsUiState, direction: 1 | -1, actions: TuiAppActions): void {
  const count = CATEGORY_VALUES.length;
  const next = CATEGORY_VALUES[(categoryIndex(ui.category) + direction + count) % count] ?? ui.category;
  selectCategory(ui, next, actions);
  ui.navManual = false;
}

function startEditing(ui: SettingsUiState, row: SettingRow | undefined): void {
  if (!rowIsEditableText(row) || ui.editing?.rowId === row.id) return;
  ui.capture = undefined;
  const initial = row.textValue ?? "";
  ui.editing = { rowId: row.id, original: initial, value: initial, cursor: initial.length };
}

function setModelFilter(ui: SettingsUiState, modelFilter: string): void {
  ui.providersPage = { ...ui.providersPage, modelFilter };
}

/** A filter row filters as it is typed: its draft is the page's query. */
function syncFilterDraft(ui: SettingsUiState, rowId: string, value: string): void {
  if (rowId === PROVIDERS_FILTER_ROW_ID) setModelFilter(ui, value);
  else if (rowId === KEYBINDINGS_FILTER_ROW_ID) ui.keybindingsQuery = value;
}

/** Esc in a filter clears it, as web's does; elsewhere it drops the draft. */
function cancelEditing(ui: SettingsUiState): void {
  if (ui.editing !== undefined) syncFilterDraft(ui, ui.editing.rowId, "");
  ui.editing = undefined;
}

function startCapture(ui: SettingsUiState, row: SettingRow | undefined): void {
  if (row?.kind !== "keybinding" || !row.keybinding) return;
  ui.editing = undefined;
  ui.capture = { row: row.keybinding.terminalRow };
}

function activateRow(ui: SettingsUiState, row: SettingRow | undefined, direction: 1 | -1 = 1): void {
  if (row === undefined || !isActionable(row) || row.readOnly === true) return;
  if (row.kind === "keybinding") {
    // A rule or a bindable command opens the row editor; a TUI-only command has just its terminal chord.
    if (row.keybinding?.edit !== undefined) row.keybinding.edit();
    else startCapture(ui, row);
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
  if (!editing || editing.saving === true) return false;
  const row = ui.allRows.find((candidate) => candidate.id === editing.rowId);
  const error = row?.validateText?.(editing.value) ?? null;
  if (error !== null) {
    editing.error = error;
    return false;
  }
  // As web's draft inputs, an unchanged value is not written again.
  const saved = editing.value === editing.original ? undefined : row?.saveText?.(editing.value);
  if (saved instanceof Promise) {
    editing.saving = true;
    void saved.then((ok) => {
      editing.saving = false;
      // A cancelled or replaced draft is not closed by a late save.
      if (ok && ui.editing === editing) ui.editing = undefined;
    });
    return true;
  }
  if (saved === false) return false;
  ui.editing = undefined;
  return true;
}

function editKey(ui: SettingsUiState, key: Key): boolean {
  const editing = ui.editing;
  if (!editing) return false;
  const insert = (textValue: string) => {
    const next = editing.value.slice(0, editing.cursor) + textValue + editing.value.slice(editing.cursor);
    const normalizeDraft = ui.allRows.find((row) => row.id === editing.rowId)?.normalizeDraft;
    const value = normalizeDraft ? normalizeDraft(editing.value, next) : next;
    editing.cursor = value === next ? editing.cursor + textValue.length : value.length;
    editing.value = value;
    editing.error = undefined;
    syncFilterDraft(ui, editing.rowId, editing.value);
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
      syncFilterDraft(ui, editing.rowId, editing.value);
    }
    return true;
  }
  if (key.name === "delete") {
    editing.value = editing.value.slice(0, editing.cursor) + editing.value.slice(editing.cursor + 1);
    editing.error = undefined;
    syncFilterDraft(ui, editing.rowId, editing.value);
    return true;
  }
  if (key.ctrl && key.name === "char" && key.text.toLowerCase() === "u") {
    editing.value = editing.value.slice(editing.cursor);
    editing.cursor = 0;
    editing.error = undefined;
    syncFilterDraft(ui, editing.rowId, editing.value);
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
  return true;
}

function shortcutConflicts(ui: SettingsUiState, row: TuiKeybindingTableRow, shortcut: string): string | null {
  // A terminal has no Cmd, so `mod+b` and `ctrl+b` are one terminal chord.
  const parsed = T3Shared.Keybindings.parseKeybindingShortcut(shortcut);
  const wanted = parsed === null ? shortcut : formatTuiShortcutLabel(parsed);
  const ownWhen = row.terminal?.when ?? "";
  for (const candidate of ui.allRows) {
    const binding = candidate.keybinding?.terminalRow;
    if (!binding || binding.id === row.id) continue;
    if (binding.terminal?.label !== wanted) continue;
    const otherWhen = binding.terminal.when;
    if (otherWhen === ownWhen || otherWhen.length === 0 || ownWhen.length === 0) return String(binding.command);
  }
  return null;
}

function commitCapture(ui: SettingsUiState, capture: CaptureState, shortcut: string): void {
  const row = capture.row;
  ui.capture = undefined;
  const when = row.terminal?.when ?? row.when;
  setTuiKeybinding({ key: shortcut, command: row.command, ...(when.length > 0 ? { when } : {}) });
}

function captureKey(ui: SettingsUiState, key: Key): boolean {
  const capture = ui.capture;
  if (!capture) return false;
  if (key.name === "escape") {
    ui.capture = undefined;
    return true;
  }
  if (capture.shortcut && capture.conflictCommand) {
    if (key.name === "enter") commitCapture(ui, capture, capture.shortcut);
    return true;
  }
  const shortcut = shortcutFromKey(key);
  if (shortcut !== null) {
    const conflict = shortcutConflicts(ui, capture.row, shortcut);
    if (conflict !== null) {
      ui.capture = { row: capture.row, shortcut, conflictCommand: conflict };
    } else {
      commitCapture(ui, capture, shortcut);
    }
  }
  return true;
}

function jumpToSearchResult(frame: Frame, actions: TuiAppActions, ui: SettingsUiState, result: SettingsSearchResult | undefined): void {
  if (!result) return;
  selectCategory(ui, result.category, actions);
  if (result.rowId) {
    const rows = ui.rowsMemo?.rowsByCategory.get(result.category) ?? [];
    const index = rows.findIndex((row) => row.id === result.rowId);
    if (index >= 0) setRowHighlight(ui, result.category, rows, actionableIndexFrom(rows, index));
    else ui.pendingRowFocus = { category: result.category, rowId: result.rowId };
    ui.rowManual[result.category] = false;
  }
  ui.searchQuery = "";
  ui.searchMode = false;
  ui.searchIndex = 0;
  ui.searchOffset = 0;
  ui.searchManual = false;
  frame.focused = ui.rowsFocusId;
}

/** Section and info rows cannot hold the highlight; land on the next setting (or the previous one at the end). */
function actionableIndexFrom(rows: readonly SettingRow[], index: number): number {
  for (let candidate = index; candidate < rows.length; candidate += 1) {
    if (isActionable(rows[candidate])) return candidate;
  }
  for (let candidate = index - 1; candidate >= 0; candidate -= 1) {
    if (isActionable(rows[candidate])) return candidate;
  }
  return index;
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
  setRowHighlight(ui, ui.category, rows, next);
  ui.rowManual[ui.category] = false;
}

/** Reset to default: web's re-upsert of the default over the custom server rule, and the `keybindings.json` rules of the command. */
function resetKeybinding(row: SettingRow | undefined): void {
  const view = row?.keybinding;
  if (row === undefined || view === undefined || !canResetKeybinding(row)) return;
  view.reset?.();
  if (view.terminalRow.terminalSource === "Custom") resetTuiKeybinding(view.command);
}

function handleRowKey(frame: Frame, actions: TuiAppActions, key: Key): boolean {
  const ui = settingsUiState(actions);
  if (captureKey(ui, key)) return true;
  if (editKey(ui, key)) return true;
  if (key.name === "tab") {
    frame.focused = SETTINGS_NAV_FOCUS_ID;
    return true;
  }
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
    if (first >= 0) setRowHighlight(ui, ui.category, rows, first);
    ui.rowManual[ui.category] = false;
    return true;
  }
  if (key.name === "end") {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (isActionable(rows[index])) {
        setRowHighlight(ui, ui.category, rows, index);
        break;
      }
    }
    ui.rowManual[ui.category] = false;
    return true;
  }
  const isSpace = key.name === "char" && key.text === " " && !key.ctrl && !key.alt;
  if (key.name === "enter" || isSpace) {
    if (row?.kind === "provider") {
      // Enter shows the instance in the editor, Space flips its switch.
      if (isSpace) row.run?.(1);
      else row.open?.();
    } else if (row?.kind === "model") {
      // Enter or Space shows or hides a built-in model; a custom model, always shown, opens its editor.
      if (row.model?.toggleHidden) row.model.toggleHidden();
      else if (key.name === "enter") row.model?.edit?.();
    } else {
      activateRow(ui, row, 1);
    }
    return true;
  }
  if (key.name === "left" || key.name === "right") {
    const direction = key.name === "right" ? 1 : -1;
    if (row?.kind === "choice") activateRow(ui, row, direction);
    else if (row?.kind === "provider" && key.name === "right") row.open?.();
    else if (key.name === "left") frame.focused = SETTINGS_NAV_FOCUS_ID;
    return true;
  }
  const letter = printable(key) ? key.text.toLowerCase() : null;
  if (letter === "t" && row?.kind === "provider") {
    row.run?.(1);
    return true;
  }
  if (letter === "t" && row?.kind === "keybinding") {
    startCapture(ui, row);
    return true;
  }
  const model = row?.model;
  if (model !== undefined) {
    const command =
      letter === "f" ? model.toggleFavorite
      : letter === "h" ? model.toggleHidden
      : letter === "[" ? model.moveUp
      : letter === "]" ? model.moveDown
      : letter === "e" ? model.edit
      : letter === "x" || key.name === "delete" ? model.remove
      : undefined;
    if (command !== undefined) {
      command();
      return true;
    }
  }
  if (letter !== null && row?.secondary !== undefined && row.readOnly !== true && letter === row.secondary.key) {
    row.secondary.run();
    return true;
  }
  if (key.name === "backspace" && row?.kind === "keybinding") {
    resetKeybinding(row);
    return true;
  }
  if (row?.kind === "keybinding" && (letter === "u" || letter === "x" || key.name === "delete" || letter === "e")) {
    if (letter === "u") row.keybinding?.unassign?.();
    else if (letter === "e") activateRow(ui, row);
    else row.keybinding?.remove?.();
    return true;
  }
  if (printable(key) && key.text.toLowerCase() === "r") {
    if (row?.kind === "keybinding") resetKeybinding(row);
    else if (row?.readOnly !== true) row?.reset?.();
    return true;
  }
  return false;
}

function handleNavKey(frame: Frame, actions: TuiAppActions, key: Key): boolean {
  const ui = settingsUiState(actions);
  if (captureKey(ui, key)) return true;
  if (editKey(ui, key)) return true;
  if (key.name === "tab") {
    frame.focused = ui.rowsFocusId;
    return true;
  }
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
      moveCategory(ui, direction, actions);
    }
    return true;
  }
  if (key.name === "enter") {
    if (ui.searchQuery.length > 0) jumpToSearchResult(frame, actions, ui, ui.searchResults[ui.searchIndex]);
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

/** Shows `category` when the settings pane draws next (the sidebar's provider update pill opens Providers). */
export function selectSettingsCategory(actions: TuiAppActions, category: SettingsCategoryValue): void {
  settingsUiState(actions).category = category;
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
  if (captureKey(ui, key)) {
    if (!ui.capture) frame.focused = ui.rowsFocusId;
    return true;
  }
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

function isFilterRow(row: SettingRow): boolean {
  return row.id === PROVIDERS_FILTER_ROW_ID || row.id === KEYBINDINGS_FILTER_ROW_ID;
}

/** A text row's value, or its placeholder while the value is empty. */
function shownTextValue(row: SettingRow): string | undefined {
  return (row.valueText ?? "").length === 0 && row.placeholder !== undefined ? row.placeholder : row.valueText;
}

function controlTextFor(row: SettingRow, editing: EditingState | undefined): string {
  if (editing?.saving === true) return "Saving…";
  if (editing) return "[Save] [Cancel]";
  if (row.kind === "boolean") return row.valueText === "On" ? "● On" : row.valueText === MIXED_VALUE ? "◐ Mixed" : "○ Off";
  if (row.kind === "provider") return row.provider?.enabled ? "[● On]" : "[○ Off]";
  if (isFilterRow(row)) return (row.textValue ?? "").length > 0 ? "[×]" : "";
  if (row.kind === "choice") return `‹ ${row.valueText ?? ""} ›`;
  if (row.kind === "text") return `${shownTextValue(row) ?? "empty"} [Edit]`;
  if (row.keybinding) {
    return row.keybinding.editsServer ? "[Rebind] [TUI]" : "[Rebind]";
  }
  if (row.kind === "environment") return `[${row.valueText ?? "select"}]`;
  if (row.kind === "action") {
    const label = row.valueText ?? row.label.replace(/^Reorder /, "");
    return `[${label}]`;
  }
  return row.valueText ?? "";
}

function keybindingColumnWidths(columns: number): { readonly command: number; readonly server: number; readonly terminal: number } {
  const available = Math.max(30, columns - 26);
  const command = Math.max(16, Math.min(40, Math.floor(available * 0.45)));
  const server = Math.max(9, Math.floor((available - command - 2) / 2));
  const terminal = Math.max(9, available - command - server - 2);
  return { command, server, terminal };
}

/** A chord column: the label, `✗` after a server chord no terminal can type, `—` when there is none. */
function keybindingChordText(chord: TuiKeybindingTableRow["terminal"], marker: boolean): string {
  if (chord === null) return "—";
  return marker && !chord.typeable ? `${chord.label} ✗` : chord.label;
}

type RowPalette = T3Styles["surfaces"]["modal"];

function statusStyle(statusKey: string, palette: RowPalette): number {
  if (statusKey === "error") return palette.danger;
  if (statusKey === "warning") return palette.warning;
  return statusKey === "disabled" ? palette.muted : palette.success;
}

/** An instance in the Providers list: icon, status, name and version, summary, then its switch. */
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
  const resetLabel = provider.projectOverride !== undefined && row.reset !== undefined ? "[↺]" : "";
  const resetX = controlX - (resetLabel.length > 0 ? widthOf(resetLabel) + 1 : 0);
  // Body first, controls last: the last matching hit wins, so each control keeps its exact rect.
  hits.push(hit(rect.x + 1, resetX - 2, y, rowIndex, "open"));
  text(frame, rect.x + 1, y, provider.selected ? "▸" : " ", palette.accent, rect);
  drawProviderIcon(frame, { x: rect.x + 3, y, columns: 2, rows: 1 }, {
    provider: provider.instanceId,
    driver: provider.driver,
    instanceId: provider.instanceId,
    ...(provider.accentColor === undefined ? {} : { accentColor: provider.accentColor }),
  }, {
    polarity: styles.polarity,
    surfaceBg: palette.bg,
  });
  const dotEnd = text(frame, rect.x + 6, y, provider.enabled ? "●" : "○", statusStyle(provider.statusKey, palette), rect);
  const limit = resetX - 2;
  let cursor = text(frame, dotEnd + 1, y, truncate(row.label, Math.max(1, limit - dotEnd - 1)), provider.enabled ? palette.bold : palette.muted, rect);
  if (provider.versionLabel !== undefined && cursor + 2 + widthOf(provider.versionLabel) <= limit) {
    cursor = text(frame, cursor + 1, y, provider.versionLabel, palette.muted, rect);
  }
  const summaryRoom = limit - (cursor + 3);
  if (summaryRoom >= 8) text(frame, cursor + 3, y, truncate(provider.summary, summaryRoom), statusStyle(provider.statusKey === "ready" ? "disabled" : provider.statusKey, palette), rect);
  if (resetLabel.length > 0) {
    text(frame, resetX, y, resetLabel, palette.accent, rect);
    hits.push(hit(resetX, resetX + widthOf(resetLabel) - 1, y, rowIndex, "reset-row"));
  }
  const switchable = row.run !== undefined;
  text(frame, controlX, y, control, switchable ? (provider.enabled ? palette.success : palette.muted) : palette.subtle, rect);
  if (switchable) hits.push(hit(controlX, controlX + widthOf(control) - 1, y, rowIndex, "toggle"));
}

/** A model in the selected instance's Models section, with its picker controls as pills. */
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
  const pills: Array<{ readonly label: string; readonly action: RowHitAction }> = [];
  if (model.moveUp) pills.push({ label: "[↑]", action: "move-up" });
  if (model.moveDown) pills.push({ label: "[↓]", action: "move-down" });
  if (model.toggleFavorite) pills.push({ label: model.favorite ? "[★]" : "[☆]", action: "favorite" });
  if (model.toggleHidden) pills.push({ label: model.hidden ? "[Show]" : "[Hide]", action: "hidden" });
  if (model.edit) pills.push({ label: "[Edit]", action: "edit-model" });
  if (model.remove) pills.push({ label: "[×]", action: "remove-model" });
  // Every pill keeps its own exact hit rect, laid out right to left.
  const pillHits: RowHit[] = [];
  let x = rect.x + rect.columns - 1;
  for (let index = pills.length - 1; index >= 0; index -= 1) {
    const pill = pills[index];
    if (!pill) continue;
    const width = widthOf(pill.label);
    x -= width;
    text(frame, x, y, pill.label, pill.action === "remove-model" ? palette.danger : palette.accent, rect);
    pillHits.push(hit(x, x + width - 1, y, rowIndex, pill.action));
    x -= 1;
  }
  const controlsX = x + 1;
  const limit = controlsX - 2;
  hits.push(hit(rect.x + 1, controlsX - 1, y, rowIndex, "select"), ...pillHits);
  let cursor = text(frame, rect.x + 4, y, truncate(row.label, Math.max(1, limit - rect.x - 4)), model.hidden ? palette.muted : palette.bold, rect);
  if (model.favorite && cursor + 2 <= limit) cursor = text(frame, cursor + 1, y, "★", palette.accent, rect);
  const detail = [model.slug === model.name ? undefined : model.slug, model.isCustom ? "custom" : undefined, ...model.capabilities]
    .filter(Boolean)
    .join(" · ");
  const room = limit - (cursor + 2);
  if (detail.length > 0 && room >= 6) text(frame, cursor + 2, y, truncate(detail, room), palette.muted, rect);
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
  const control = controlTextFor(row, isEditing ? editing : undefined);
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

  if (row.readOnly === true) {
    // Offline server settings: show the cached value, no switch, arrows, or [Edit].
    text(frame, labelX, y, truncate(row.label, titleColumns), rowPalette.muted, rect);
    const value = truncate(row.valueText ?? "", Math.max(8, Math.floor(rect.columns * 0.4)));
    text(frame, rect.x + rect.columns - widthOf(value) - 1, y, value, rowPalette.muted, rect);
    hits.push(hit(labelX, rect.x + rect.columns - 2, y, rowIndex, "select"));
    if (rect.rows > 1 && (row.description ?? "").length > 0) {
      text(frame, labelX + 1, y + 1, truncate(row.description ?? "", Math.max(1, rect.columns - 4)), rowPalette.muted, rect);
    }
    return;
  }

  if (isFilterRow(row)) {
    const value = row.textValue ?? "";
    text(
      frame,
      labelX,
      y,
      truncate(`/ ${value.length > 0 ? value : row.id === PROVIDERS_FILTER_ROW_ID ? "Filter models…" : "Search keybindings…"}`, Math.max(1, controlX - labelX - 1)),
      value.length > 0 ? rowPalette.bold : rowPalette.muted,
      rect,
    );
    hits.push(hit(labelX, controlX - 1, y, rowIndex, "edit"));
  } else if (row.keybinding) {
    const columns = keybindingColumnWidths(rect.columns);
    text(frame, labelX, y, fitWidth(row.label, columns.command), rowPalette.bold, rect);
    const view = row.keybinding;
    text(frame, labelX + columns.command + 1, y, fitWidth(view.serverLabel, columns.server), view.serverTypeable && view.rule?.isUnassigned !== true ? rowPalette.accent : rowPalette.muted, rect);
    text(frame, labelX + columns.command + columns.server + 2, y, fitWidth(keybindingChordText(view.terminalRow.terminal, false), columns.terminal), rowPalette.accent, rect);
    if (actionable) hits.push(hit(labelX, controlX - 1, y, rowIndex, "select"));
  } else {
    text(frame, labelX, y, truncate(row.label, titleColumns), rowPalette.bold, rect);
    // The whole row is the click target: booleans toggle, choices cycle forward, text rows start editing.
    if (row.kind === "environment" || row.kind === "action") {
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
    // A secret's draft shows one dot per character, as a password input does.
    const shown = (value: string) => (row.secretInput === true ? "•".repeat([...value].length) : value.replace(/\r?\n/g, "⏎"));
    const before = shown(editing.value.slice(0, editing.cursor));
    const after = shown(editing.value.slice(editing.cursor));
    const saveX = controlX;
    const cancelX = controlX + 7;
    text(frame, controlX, y, fitWidth(control, controlWidth), rowPalette.accent, rect);
    hits.push(hit(saveX, saveX + 5, y, rowIndex, "save"));
    hits.push(hit(cancelX, cancelX + 7, y, rowIndex, "cancel"));
    const inputMax = Math.max(1, rect.columns - 4);
    const inputX = labelX + 1;
    let x = text(frame, inputX, y + 1, "› ", rowPalette.accent, rect);
    x = text(frame, x, y + 1, truncate(`${before}▏${after}`, Math.max(1, inputMax - 2)), rowPalette.bold, rect);
    if (editing.value.length === 0 && row.placeholder !== undefined) {
      x = text(frame, x, y + 1, truncate(row.placeholder, Math.max(1, rect.x + rect.columns - 1 - x)), rowPalette.muted, rect);
    }
    const note = editing.error ?? (editing.saving === true ? "Saving…" : isFilterRow(row) ? "Esc clears" : "Enter saves · Esc cancels");
    const room = rect.x + rect.columns - 1 - (x + 2);
    if (room > 3) text(frame, x + 2, y + 1, truncate(note, room), editing.error ? rowPalette.danger : rowPalette.muted, rect);
    return;
  }

  if (isFilterRow(row)) {
    if (control.length > 0) {
      const x = rect.x + rect.columns - widthOf(control) - 1;
      text(frame, x, y, control, rowPalette.accent, rect);
      hits.push(hit(x, x + widthOf(control) - 1, y, rowIndex, "clear-filter"));
    }
  } else if ((row.kind !== "info" || row.keybinding) && control.length > 0) {
    const x = rect.x + rect.columns - widthOf(control) - 1;
    if (row.secondary !== undefined) {
      const pill = `[${row.secondary.label}]`;
      const pillX = x - widthOf(pill) - 1;
      if (pillX > labelX + 8) {
        text(frame, pillX, y, pill, rowPalette.accent, rect);
        hits.push(hit(pillX, pillX + widthOf(pill) - 1, y, rowIndex, "secondary"));
      }
    }
    const style = row.kind === "boolean"
      ? row.valueText === "On" ? rowPalette.success : rowPalette.muted
      : row.kind === "info" ? rowPalette.muted : rowPalette.accent;
    if (row.kind === "text") {
      const edit = "[Edit]";
      const value = control.slice(0, control.length - edit.length);
      text(frame, x, y, value, (row.valueText ?? "").length === 0 ? rowPalette.muted : rowPalette.text, rect);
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
      hits.push(hit(x, x + 7, y, rowIndex, "rebind"));
      if (row.keybinding.editsServer) hits.push(hit(x + widthOf("[Rebind] "), x + widthOf("[Rebind] ") + 4, y, rowIndex, "rebind-terminal"));
    } else if (row.kind === "action" || row.kind === "environment") {
      hits.push(hit(x, x + widthOf(control) - 1, y, rowIndex, "activate"));
    }
  } else if (row.kind === "info" && row.valueText) {
    const value = truncate(row.valueText, Math.max(8, Math.floor(rect.columns * 0.4)));
    text(frame, rect.x + rect.columns - widthOf(value) - 1, y, value, rowPalette.muted, rect);
  }

  if (rect.rows > 1) {
    const description = row.description ?? "";
    let room = Math.max(1, rect.columns - 4);
    if (row.kind === "keybinding" && row.keybinding) {
      // Web's row menu as keyed pills on the second line: Reset (`r`), Unassign (`u`), Remove (`x`).
      const pills: Array<{ readonly label: string; readonly action: RowHitAction }> = [];
      if (canResetKeybinding(row)) pills.push({ label: "[Reset]", action: "reset" });
      if (row.keybinding.unassign !== undefined) pills.push({ label: "[Unassign]", action: "unassign" });
      if (row.keybinding.remove !== undefined) pills.push({ label: "[Remove]", action: "remove" });
      let pillX = rect.x + rect.columns - 1;
      for (let index = pills.length - 1; index >= 0; index -= 1) {
        const pill = pills[index];
        if (!pill) continue;
        pillX -= widthOf(pill.label);
        text(frame, pillX, y + 1, pill.label, pill.action === "reset" ? rowPalette.accent : rowPalette.danger, rect);
        hits.push(hit(pillX, pillX + widthOf(pill.label) - 1, y + 1, rowIndex, pill.action));
        pillX -= 1;
      }
      if (pills.length > 0) room = Math.max(1, pillX - labelX - 2);
    }
    if (description.length > 0) text(frame, labelX + 1, y + 1, truncate(description, room), rowPalette.muted, rect);
  }
}

function renderSection(frame: Frame, rect: Rect, row: SettingRow, styles: T3Styles): void {
  paint(frame, rect, styles.surfaces.modal.base);
  // Accent + rule make every section start unmistakable while scrolling a long list.
  text(frame, rect.x + 1, rect.y, truncate(row.label, Math.max(1, rect.columns - 2)), styles.surfaces.modal.accent, rect);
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
      const left = `${fitWidth("Command", columns.command)} ${fitWidth("Server", columns.server)} ${fitWidth("Terminal", columns.terminal)}`;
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
  if (ui.editing && ui.editing.rowId !== row.id) cancelEditing(ui);
  setRowHighlight(ui, ui.category, ui.categoryRows, hit.rowIndex);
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
  if (hit.action === "move-up" || hit.action === "move-down") {
    (hit.action === "move-up" ? row.model?.moveUp : row.model?.moveDown)?.();
    return;
  }
  if (hit.action === "edit-model") {
    row.model?.edit?.();
    return;
  }
  if (hit.action === "remove-model") {
    row.model?.remove?.();
    return;
  }
  if (hit.action === "open") {
    row.open?.();
    return;
  }
  if (hit.action === "secondary") {
    row.secondary?.run();
    return;
  }
  if (hit.action === "reset-row") {
    row.reset?.();
    return;
  }
  if (hit.action === "clear-filter") {
    syncFilterDraft(ui, row.id, "");
    return;
  }
  if (hit.action === "rebind") {
    activateRow(ui, row);
    return;
  }
  if (hit.action === "rebind-terminal") {
    startCapture(ui, row);
    return;
  }
  if (hit.action === "reset") {
    resetKeybinding(row);
    return;
  }
  if (hit.action === "unassign") {
    row.keybinding?.unassign?.();
    return;
  }
  if (hit.action === "remove") {
    row.keybinding?.remove?.();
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

/** One O(N) pass: rows grouped by category, built once per memoized row build. */
function partitionRows(allRows: readonly SettingRow[]): Pick<RowsMemo, "rowsByCategory"> {
  const rowsByCategory = new Map<SettingsCategoryValue, SettingRow[]>();
  for (const row of allRows) {
    let bucket = rowsByCategory.get(row.category);
    if (!bucket) {
      bucket = [];
      rowsByCategory.set(row.category, bucket);
    }
    bucket.push(row);
  }
  return { rowsByCategory };
}

/** The Providers page's view of the pane state: always the current page state, focus applied after a rebuild. */
function providersView(ui: SettingsUiState): ProvidersPageView {
  ui.providersView ??= {
    get state() {
      return ui.providersPage;
    },
    update: (patch) => {
      ui.providersPage = { ...ui.providersPage, ...patch };
    },
    focusRow: (rowId) => {
      ui.pendingRowFocus = { category: "providers", rowId };
    },
    refreshIn: (delayMs) => {
      clearTimeout(ui.providersRefreshTimer);
      ui.providersRefreshTimer = setTimeout(() => {
        ui.providersRefreshTimer = undefined;
        ui.providersPage = { ...ui.providersPage, tick: ui.providersPage.tick + 1 };
        ui.redraw?.();
      }, delayMs);
      ui.providersRefreshTimer.unref?.();
    },
  };
  return ui.providersView;
}

/** Rebuilds the 200+ settings rows only when state, the Providers page, or icon style actually change. */
function settingsRowsMemo(ui: SettingsUiState, state: TuiAppState, actions: TuiAppActions): RowsMemo {
  const key = `${providersPageKey(ui.providersPage, actions)}\u0000${settingsRowsVolatileKey(actions)}\u0000${ui.archivedTick ?? 0}\u0000${ui.keybindingsQuery}`;
  const memo = ui.rowsMemo;
  if (memo && memo.state === state && memo.key === key) return memo;
  const allRows = buildSettingsRows(state, actions, { providers: providersView(ui), keybindingsQuery: ui.keybindingsQuery });
  const next: RowsMemo = { state, key, allRows, ...partitionRows(allRows) };
  ui.rowsMemo = next;
  return next;
}

function settingsSearchResults(ui: SettingsUiState, allRows: readonly SettingRow[]): readonly SettingsSearchResult[] {
  if (ui.searchQuery.length === 0) return [];
  const memo = ui.searchMemo;
  if (memo && memo.rows === allRows && memo.query === ui.searchQuery) return memo.results;
  const results = searchSettingsRows(ui.searchQuery, allRows);
  ui.searchMemo = { rows: allRows, query: ui.searchQuery, results };
  return results;
}

/** Redraws the Archive page when one of its relative times changes, as web's `RelativeTime` does. */
function scheduleArchivedClock(ui: SettingsUiState, state: TuiAppState): void {
  if (ui.category !== "archived") {
    clearTimeout(ui.archivedTimer);
    ui.archivedTimer = undefined;
    ui.archivedTimerFor = undefined;
    return;
  }
  if (ui.archivedTimer !== undefined && ui.archivedTimerFor === state.archivedThreads) return;
  clearTimeout(ui.archivedTimer);
  ui.archivedTimer = undefined;
  ui.archivedTimerFor = state.archivedThreads;
  const delay = archivedClockDelayMs(state);
  if (delay === null) return;
  ui.archivedTimer = setTimeout(() => {
    ui.archivedTimer = undefined;
    ui.archivedTick = (ui.archivedTick ?? 0) + 1;
    ui.redraw?.();
  }, delay);
  ui.archivedTimer.unref?.();
}

export function renderSettingsTwoPane(
  frame: Frame,
  content: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const ui = settingsUiState(actions, frame);
  ui.redraw = () => frame.redraw();
  adoptRequestedCategory(ui, state.settingsCategory);
  scheduleArchivedClock(ui, state);
  const { allRows, rowsByCategory } = settingsRowsMemo(ui, state, actions);
  const searching = ui.searchQuery.length > 0;
  const searchResults = settingsSearchResults(ui, allRows);
  ui.allRows = allRows;
  const pending = ui.pendingRowFocus;
  if (pending && rowsByCategory.get(pending.category)?.some((candidate) => candidate.id === pending.rowId)) {
    ui.pendingRowFocus = undefined;
    const pendingRows = rowsByCategory.get(pending.category) ?? [];
    setRowHighlight(ui, pending.category, pendingRows, actionableIndexFrom(pendingRows, pendingRows.findIndex((candidate) => candidate.id === pending.rowId)));
    ui.rowManual[pending.category] = false;
  }
  const categoryRows = rowsByCategory.get(ui.category) ?? [];
  ui.categoryRows = categoryRows;
  ui.searchResults = searchResults;
  ui.rowsFocusId = `${rootIdForCategory(ui.category)}/content`;
  if (ui.searchIndex >= searchResults.length) ui.searchIndex = Math.max(0, searchResults.length - 1);
  ui.rowHits = [];
  ui.inlineHits = [];

  paint(frame, content, styles.surfaces.modal.base);
  const bodyRows = Math.max(1, content.rows);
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
      selectCategory(ui, hit.category, actions);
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
      const query = ui.searchQuery || "Search";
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
        ui.navHits.push({ kind: "category", y, x0: navRect.x, x1: navRect.x + navRect.columns - 1, category: entry.category });
        paint(frame, itemRect, active ? styles.surfaces.modal.selected : styles.surfaces.modal.base);
        text(frame, navRect.x + 1, y, truncate(`${active ? "▎" : " "}${settingsCategoryIcon(entry.category)} ${entry.label}`, Math.max(4, navRect.columns - 2)), active ? styles.surfaces.modal.selected : styles.surfaces.modal.text, itemRect);
      }
    });
  });

  const breadcrumb = searching ? `Settings / Search` : `Settings / ${settingsCategoryLabel(ui.category)}`;
  // The dialog frame owns the single [×] close button; the pane header only names the page.
  text(frame, rightRect.x + 1, rightRect.y, truncate(breadcrumb, Math.max(1, rightRect.columns - 6)), styles.surfaces.modal.bold, rightRect);
  text(frame, rightRect.x, rightRect.y + 1, "─".repeat(Math.max(0, rightRect.columns)), styles.surfaces.modal.rule, rightRect);

  const statusLines: Array<{ readonly text: string; readonly style: number }> = [];
  if (ui.capture?.conflictCommand) {
    statusLines.push({ text: "Shortcut conflict — review the overwrite warning below", style: styles.surfaces.modal.accent });
  } else if (ui.capture) {
    statusLines.push({ text: `Press new shortcut for ${ui.capture.row.label} (terminal chord)… (Esc cancels)`, style: styles.surfaces.modal.accent });
  } else if (ui.editing?.error) {
    statusLines.push({ text: `Editing inline — ${ui.editing.error}`, style: styles.surfaces.modal.accent });
  } else if (ui.editing) {
    statusLines.push({ text: "Editing inline — Enter saves · Esc cancels", style: styles.surfaces.modal.accent });
  } else {
    for (const line of settingsNoticeLines(state)) {
      statusLines.push({ text: line.text, style: line.success ? styles.surfaces.modal.accent : styles.surfaces.modal.danger });
    }
    if (searching) {
      statusLines.push({
        text: `${searchResults.length} result${searchResults.length === 1 ? "" : "s"} · Enter opens · Esc clears`,
        style: styles.surfaces.modal.muted,
      });
    }
  }
  statusLines.forEach((line, index) => {
    text(frame, rightRect.x + 1, rightRect.y + 2 + index, truncate(line.text, Math.max(1, rightRect.columns - 2)), line.style, rightRect);
  });
  const rowsTop = 2 + statusLines.length;

  const rowsRect: Rect = {
    x: rightRect.x + 1,
    y: rightRect.y + rowsTop,
    columns: Math.max(1, rightRect.columns - 2),
    rows: Math.max(0, rightRect.rows - rowsTop),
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
      if (inline.action === "overwrite" && ui.capture?.shortcut) commitCapture(ui, ui.capture, ui.capture.shortcut);
      else if (inline.action === "cancel-capture") ui.capture = undefined;
      else if (inline.action === "search-result") jumpToSearchResult(frame, actions, ui, searchResults[inline.resultIndex ?? -1]);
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
        return;
      }

      if (categoryRows.length === 0) {
        text(frame, rowsRect.x, rowsRect.y + 1, "No settings in this category yet.", styles.surfaces.modal.muted, rowsRect);
        return;
      }
      const entries = visualEntries(categoryRows);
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
          renderSection(frame, itemRect, entry.row, styles);
        } else {
          renderStandardRow(frame, itemRect, entry.row, entry.index, entry.index === highlightIndex, ui.editing, styles, ui.rowHits);
        }
      }
      drawScrollbar(frame, viewport, entries.length, Math.max(1, visibleCount), offset, styles);
    });
  });

}
