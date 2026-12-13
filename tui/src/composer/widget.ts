import {
  clusterAt,
  clusterEnd,
  clusterWidth,
  definePrimitive,
  paint,
  scrollIntoView,
  text as drawText,
  truncate,
  widthOf,
  controllable,
  type ChangeDetails,
  type Color,
  type Frame,
  type Key,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
} from "tui";
import {
  composerSubmissionIntentForKey,
  detectComposerTrigger,
  extendReplacementRangeForTrailingSpace,
  replaceTextRange,
  type ComposerSubmissionIntent,
  type ComposerTrigger,
} from "./logic.ts";
import { defaultShortcutPlatform, shortcutEventFromTuiKey } from "./keybindings.ts";
import type { ComposerPromptHistory } from "./promptHistory.ts";
import { effectiveKeymap } from "../platform/tuiKeymap.ts";
import { T3Shared, type ClientSettings, type ResolvedKeybindingsConfig } from "../t3-bridge/index.ts";
import { collectComposerPromptInlineTokens } from "./mentions.ts";
import { ComposerUndoHistory, type ComposerEditCause } from "./undo.ts";
import { createSurfacePalette, createT3ElevatedSurfaceInputs } from "../ui/theme.ts";
import { resolveTerminalPolarity } from "../platform/terminalTheme.ts";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { drawProviderIcon, type ProviderIconIdentity } from "../ui/graphics/providerIcons.ts";
import { drawIconWithGap } from "../ui/graphics/iconSlot.ts";
import { deferComposerPopover } from "./controlsBar.ts";

export interface T3ComposerAutocompleteSuggestion {
  readonly value: string;
  readonly label?: string;
  readonly replacement?: string;
  readonly description?: string;
  readonly iconProvider?: ProviderIconIdentity;
  /** A one-cell glyph drawn before the label (file / folder / pull-request state) when there is no provider icon. */
  readonly icon?: string;
  /** Semantic tone for `icon`. */
  readonly iconTone?: "default" | "accent" | "success" | "warning" | "danger" | "muted";
  /** Drawn muted before the rest of `label` when `label` starts with it, e.g. `/skill:`. */
  readonly labelPrefix?: string;
  /** Right-aligned muted source badge, e.g. `Repo` or `Personal`. */
  readonly badge?: string;
}

export type T3ComposerAutocompleteInput = string | T3ComposerAutocompleteSuggestion;

/**
 * A muted, non-selectable row shown when `trigger` (`/`, `$`, `@`, `#`) is active but there are no suggestions,
 * e.g. "Loading…" while skills are scanning or "No matching command.".
 */
export interface T3ComposerAutocompleteStatus {
  readonly trigger: string;
  readonly message: string;
}

/**
 * The one cursor-aware trigger detector: composer, app, and projection all use it so a trigger is never
 * assumed to sit at the end of the text. A missing or non-finite cursor means end-of-text.
 */
export function activeTriggerAtCursor(value: string, cursor?: number | null): ComposerTrigger | null {
  return detectComposerTrigger(value, cursor === undefined || cursor === null ? value.length : clampIndex(value, cursor));
}

export interface T3ComposerProps extends RootProps {
  /** The text, controlled. Lines are separated by `\n`. */
  value?: string;
  defaultValue?: string;
  /** Reasons include `typing`, `paste`, `deletion`, `autocomplete`, `undo`, `redo`, `imperative`. */
  onValueChange?: (value: string, details: ChangeDetails) => void;
  placeholder?: string;
  /**
   * Fires for a send chord resolved by `composerSubmissionIntentForKey`; `key` and `intent` are null for
   * programmatic submission.
   */
  onSubmit?: (value: string, key: Key | null, intent?: ComposerSubmissionIntent | null) => void;
  /**
   * Sees a bracketed paste before it is inserted (the raw text). True when the host took it, as a terminal's
   * drag-and-drop of a file path becomes an attachment, and nothing is inserted.
   */
  onPasteIntercept?: (pasted: string) => boolean;
  /** The client `sendShortcut` setting. `"enter"` (default) sends on Enter; the `mod-enter` forms need Ctrl/Cmd+Enter. */
  sendShortcut?: ClientSettings["sendShortcut"];
  /**
   * Transitional alias for hosts (`app.ts`) that still pass the pre-Wave-10 value; `"mod+enter"` means
   * `sendShortcut: "mod-enter"`. Remove once every host passes `sendShortcut`.
   */
  submitShortcut?: "enter" | "mod+enter";
  /** Keybindings consulted for the send chord (`composer.sendAlternate` etc.); defaults to T3's defaults. */
  keybindings?: ResolvedKeybindingsConfig;
  /** True on a draft thread route: Mod+Enter sends in the background. */
  isDraftThread?: boolean;
  /** True while a turn runs: Mod+Enter becomes the alternate (queue/steer) send. */
  isRunning?: boolean;
  /** Shortcut platform override (tests); defaults to the host platform. */
  platform?: string;
  /** Prompt history recalled with ArrowUp/ArrowDown from the first/last visual line of an empty or recalled draft. */
  promptHistory?: ComposerPromptHistory;
  promptHistoryThreadId?: string;
  /** Ghost next-prompt suggestion shown on an empty draft with a `⇥ Tab` hint; Tab accepts, Esc dismisses. */
  promptSuggestion?: string | null;
  onPromptSuggestionDismiss?: () => void;
  /**
   * The rectangle of the box that frames the field (the composer card). The popup's bottom border is
   * pinned one row above the top of this rectangle so it never overlaps the card border. Defaults to the field.
   */
  autocompleteAnchorRect?: Rect;
  /** Suggestions shown while an `@`, `/`, `$`, or `#` trigger is active. */
  suggestions?: readonly T3ComposerAutocompleteInput[];
  /** Alias for `suggestions`, explicit at call sites that also use composer suggestions elsewhere. */
  autocompleteSuggestions?: readonly T3ComposerAutocompleteInput[];
  /** Shown as a muted status row (popup stays open) when the active trigger has no suggestions. */
  autocompleteStatus?: T3ComposerAutocompleteStatus | null;
  maxAutocompleteRows?: number;
  onAutocompleteAccept?: (
    suggestion: T3ComposerAutocompleteSuggestion,
    details: { trigger: ComposerTrigger; replacement: string },
  ) => void;
  mentionStyle?: StyleInput;
  skillStyle?: StyleInput;
  pullRequestStyle?: StyleInput;
  slashCommandStyle?: StyleInput;
  modelStyle?: StyleInput;
  citationStyle?: StyleInput;
  contextReferenceStyle?: StyleInput;
  selectionStyle?: StyleInput;
  autocompleteStyle?: StyleInput;
  autocompleteHighlightStyle?: StyleInput;
  /** Called whenever the grapheme cursor moves, including pointer placement. */
  onCursorChange?: (cursor: number) => void;
  /** Opaque surface under the field: its text, placeholder, and tokens all draw on it, never on the terminal default. */
  surfaceBg?: Color;
  /** Draws the autocomplete popup after the rest of the frame (see `renderPendingComposerPopover`) so panes never cover it. */
  deferPopover?: boolean;
}

interface Row {
  start: number;
  end: number;
}

interface HighlightRange {
  start: number;
  end: number;
  type:
    | "mention"
    | "skill"
    | "pull-request"
    | "slash-command"
    | "model"
    | "citation"
    | "context-reference";
}

const DEFAULT_MENTION_STYLE: StyleInput = { fg: "#7aa2ff" };
const DEFAULT_SKILL_STYLE: StyleInput = { fg: "#c678dd" };
const DEFAULT_PULL_REQUEST_STYLE: StyleInput = { fg: "#98c379" };
const DEFAULT_SLASH_COMMAND_STYLE: StyleInput = { fg: "#e5c07b" };
const DEFAULT_MODEL_STYLE: StyleInput = { fg: "#56b6c2" };
const DEFAULT_CITATION_STYLE: StyleInput = { fg: "#61afef", italic: true };
const DEFAULT_CONTEXT_REFERENCE_STYLE: StyleInput = { fg: "#4ec9b0" };
const DEFAULT_SELECTION_STYLE: StyleInput = { inverse: true };
/** Visible suggestion rows before the popup scrolls (T3 Code web shows about nine). */
export const DEFAULT_MAX_AUTOCOMPLETE_ROWS = 9;
const DEFAULT_AUTOCOMPLETE_STYLE: StyleInput = { fg: "default" };
const DEFAULT_AUTOCOMPLETE_HIGHLIGHT_STYLE: StyleInput = { bold: true };

/**
 * The rows `value` takes `columns` wide: a row for each line, and lines longer than that wrapped
 * after their last space that fits, or anywhere in a word longer than a row.
 */
function layout(value: string, columns: number): Row[] {
  const room = Math.max(1, columns);
  const rows: Row[] = [];
  let start = 0;
  while (true) {
    const newline = value.indexOf("\n", start);
    const stop = newline < 0 ? value.length : newline;
    let rowStart = start;
    let used = 0;
    let breakAt = -1;
    let at = start;
    while (at < stop) {
      const packed = clusterAt(value, at);
      const end = clusterEnd(packed);
      const width = clusterWidth(packed);
      const space = value.charCodeAt(at) === 0x20;
      if (used + width > room && !space && at > rowStart) {
        const cut = breakAt > rowStart ? breakAt : at;
        rows.push({ start: rowStart, end: cut });
        used = widthOf(value.slice(cut, at));
        rowStart = cut;
        breakAt = -1;
      }
      used += width;
      at = end;
      if (space) breakAt = at;
    }
    rows.push({ start: rowStart, end: stop });
    if (newline < 0) return rows;
    start = newline + 1;
  }
}

function rowOf(rows: Row[], cursor: number): number {
  let found = 0;
  for (let index = 0; index < rows.length; index++) {
    if ((rows[index]?.start ?? 0) <= cursor) found = index;
  }
  return found;
}

function indexAt(value: string, row: Row, column: number): number {
  let used = 0;
  let at = row.start;
  while (at < row.end) {
    const packed = clusterAt(value, at);
    const width = clusterWidth(packed);
    if (used + width > column) break;
    used += width;
    at = clusterEnd(packed);
  }
  return at;
}

function after(text: string, index: number): number {
  return index >= text.length ? text.length : clusterEnd(clusterAt(text, index));
}

function before(text: string, index: number): number {
  let at = 0;
  let previous = 0;
  while (at < index && at < text.length) {
    previous = at;
    at = clusterEnd(clusterAt(text, at));
  }
  return previous;
}

function isWordChar(char: string): boolean {
  return char !== "" && !/\s/.test(char) && !/[.,;:!?'"()[\]{}<>/\\|`~@#$%^&*+=-]/.test(char);
}

function wordAfter(text: string, index: number): number {
  let at = index;
  while (at < text.length && !isWordChar(text[at] ?? "")) at = after(text, at);
  while (at < text.length && isWordChar(text[at] ?? "")) at = after(text, at);
  return at;
}

function wordBefore(text: string, index: number): number {
  let at = index;
  while (at > 0 && !isWordChar(text[before(text, at)] ?? "")) at = before(text, at);
  while (at > 0 && isWordChar(text[before(text, at)] ?? "")) at = before(text, at);
  return at;
}

function clampIndex(text: string, index: number): number {
  if (!Number.isFinite(index)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(index)));
}

function overlaps(start: number, end: number, range: { start: number; end: number }): boolean {
  return start < range.end && end > range.start;
}

function scanTokenHighlights(value: string): HighlightRange[] {
  const completed = collectComposerPromptInlineTokens(value).map((token) => ({
    start: token.start,
    end: token.end,
    type:
      token.type === "mention"
        ? ("mention" as const)
        : token.type === "skill"
          ? ("skill" as const)
          : token.type === "model"
            ? ("model" as const)
            : token.type === "citation"
              ? ("citation" as const)
              : ("context-reference" as const),
  }));
  const ranges: HighlightRange[] = [...completed];
  const add = (range: HighlightRange) => {
    if (range.end > range.start && !ranges.some((existing) => overlaps(range.start, range.end, existing))) {
      ranges.push(range);
    }
  };

  for (const match of value.matchAll(/\S+/gu)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (token.startsWith("@")) {
      add({ start, end: start + token.length, type: "mention" });
      continue;
    }
    if (token.startsWith("#")) {
      const end = /^#(?:[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*)?/u.exec(token)?.[0].length ?? 1;
      add({ start, end: start + end, type: "pull-request" });
      continue;
    }
    if (/^\p{Sc}/u.test(token)) {
      const query = token.slice(1);
      if (!/^\.?[0-9][0-9,._]*(?:[kKmMbBtT]|[eE][0-9]+)?[.,;:!?)]*$/.test(query)) {
        add({ start, end: start + token.length, type: "skill" });
      }
      continue;
    }
    if (token.startsWith("/") && !/[/\\]/.test(token.slice(1))) {
      add({ start, end: start + token.length, type: "slash-command" });
    }
  }
  return ranges.sort((left, right) => left.start - right.start || left.end - right.end);
}

function normalizeSuggestion(
  input: T3ComposerAutocompleteInput,
): T3ComposerAutocompleteSuggestion {
  return typeof input === "string" ? { value: input, label: input } : input;
}

function labelOf(suggestion: T3ComposerAutocompleteSuggestion): string {
  return suggestion.label ?? suggestion.value;
}

function autocompletePrefix(trigger: ComposerTrigger): string {
  switch (trigger.kind) {
    case "path":
      return "@";
    case "skill":
      return "$";
    case "pull-request":
      return "#";
    case "slash-command":
      return "/";
  }
}

function styleForRange(
  type: HighlightRange["type"],
  props: T3ComposerProps,
): StyleInput {
  switch (type) {
    case "mention":
      return props.mentionStyle ?? DEFAULT_MENTION_STYLE;
    case "skill":
      return props.skillStyle ?? DEFAULT_SKILL_STYLE;
    case "pull-request":
      return props.pullRequestStyle ?? DEFAULT_PULL_REQUEST_STYLE;
    case "slash-command":
      return props.slashCommandStyle ?? DEFAULT_SLASH_COMMAND_STYLE;
    case "model":
      return props.modelStyle ?? DEFAULT_MODEL_STYLE;
    case "citation":
      return props.citationStyle ?? DEFAULT_CITATION_STYLE;
    case "context-reference":
      return props.contextReferenceStyle ?? DEFAULT_CONTEXT_REFERENCE_STYLE;
  }
}

function selectionBounds(
  value: string,
  cursorInput: number,
  anchorInput: number | null,
): { start: number; end: number } | null {
  if (anchorInput === null) return null;
  const cursor = clampIndex(value, cursorInput);
  const anchor = clampIndex(value, anchorInput);
  if (cursor === anchor) return null;
  return { start: Math.min(cursor, anchor), end: Math.max(cursor, anchor) };
}

function suggestionReplacement(
  trigger: ComposerTrigger,
  suggestion: T3ComposerAutocompleteSuggestion,
): string {
  if (suggestion.replacement !== undefined) return suggestion.replacement;
  const prefix = autocompletePrefix(trigger);
  return suggestion.value.startsWith(prefix) ? suggestion.value : `${prefix}${suggestion.value}`;
}

/**
 * T3 Code's terminal composer: multiline grapheme-aware editing, inline token coloring,
 * undo/redo, selection/copy, bracketed paste, and trigger-anchored autocomplete.
 */
const T3Composer = definePrimitive({
  name: "t3-composer",
  state: (context: PrimitiveContext<T3ComposerProps>) => {
    const initial = context.props().value ?? context.props().defaultValue ?? "";
    return {
      value: controllable(
        context,
        "value",
        (props) => props.value,
        context.props().defaultValue ?? "",
        (props, value, details) => props.onValueChange?.(value, details),
      ),
      cursor: initial.length,
      /** The text the field last saw, so a text set from outside (a thread switch, a queued message) is told from typing. */
      knownValue: initial,
      selectionAnchor: null as number | null,
      offset: 0,
      columns: 80,
      goal: -1,
      history: new ComposerUndoHistory(),
      autocompleteIndex: 0,
      autocompleteOffset: 0,
      autocompleteTriggerKey: null as string | null,
      dismissedAutocompleteTriggerKey: null as string | null,
      /** Where the field and its popup were last drawn, for the outside-click dismiss region. */
      fieldRect: null as Rect | null,
      popupRect: null as Rect | null,
      /** True when the last draw found no room for the popup: an invisible popup must never take keys. */
      popupHidden: false,
      tabGeneration: -1,
      tabWasFocused: false,
      tabHeld: false,
    };
  },
  api: (context, state) => {
    function currentValue(): string {
      return state.value.get();
    }

    function snapshot() {
      const value = currentValue();
      return {
        text: value,
        cursor: clampIndex(value, state.cursor),
        selectionAnchor: state.selectionAnchor,
      };
    }

    function commit(
      nextValue: string,
      nextCursor: number,
      nextSelectionAnchor: number | null,
      reason: string,
      key: Key | null,
      cause?: ComposerEditCause,
    ): boolean {
      const before = snapshot();
      const after = {
        text: nextValue,
        cursor: clampIndex(nextValue, nextCursor),
        selectionAnchor:
          nextSelectionAnchor === null ? null : clampIndex(nextValue, nextSelectionAnchor),
      };
      if (before.text !== after.text) {
        if (!state.value.set(after.text, reason, key)) return false;
        state.knownValue = after.text;
        state.history.recordEdit(before, after, { cause });
      }
      state.cursor = after.cursor;
      state.selectionAnchor = after.selectionAnchor;
      state.goal = -1;
      context.props().onCursorChange?.(after.cursor);
      context.redraw();
      return true;
    }

    function moveTo(index: number, key: Key, extendSelection: boolean): boolean {
      const value = currentValue();
      const cursor = clampIndex(value, state.cursor);
      const anchor = extendSelection ? (state.selectionAnchor ?? cursor) : null;
      return commit(value, index, anchor, "cursor", key);
    }

    function selectedRange() {
      return selectionBounds(currentValue(), state.cursor, state.selectionAnchor);
    }

    function replaceRange(
      start: number,
      end: number,
      replacement: string,
      reason: string,
      key: Key | null,
      cause: ComposerEditCause,
    ): boolean {
      const value = currentValue();
      const result = replaceTextRange(value, start, end, replacement);
      return commit(result.text, result.cursor, null, reason, key, cause);
    }

    function replaceSelectionOrInsert(
      inserted: string,
      reason: string,
      key: Key,
      cause: ComposerEditCause,
    ): boolean {
      const value = currentValue();
      const selection = selectedRange();
      if (selection) {
        return replaceRange(selection.start, selection.end, inserted, reason, key, cause);
      }
      const cursor = clampIndex(value, state.cursor);
      return replaceRange(cursor, cursor, inserted, reason, key, cause);
    }

    function deleteRange(start: number, end: number, key: Key, cause: ComposerEditCause = "delete") {
      if (start >= end) return false;
      return replaceRange(start, end, "", "deletion", key, cause);
    }

    function suggestions(): T3ComposerAutocompleteSuggestion[] {
      const given = context.props().autocompleteSuggestions ?? context.props().suggestions ?? [];
      return given.map(normalizeSuggestion);
    }

    function autocompleteState() {
      const value = currentValue();
      const cursor = clampIndex(value, state.cursor);
      const trigger = activeTriggerAtCursor(value, cursor);
      const items = suggestions();
      const given = context.props().autocompleteStatus;
      const status =
        trigger && items.length === 0 && given && given.trigger === autocompletePrefix(trigger) && given.message
          ? given.message
          : null;
      if (!trigger || (items.length === 0 && status === null)) {
        state.autocompleteTriggerKey = null;
        state.dismissedAutocompleteTriggerKey = null;
        state.autocompleteIndex = 0;
        return { open: false, trigger: null, items, index: 0, status: null as string | null };
      }
      const key = `${trigger.kind}:${trigger.rangeStart}`;
      if (state.autocompleteTriggerKey !== key) {
        state.autocompleteTriggerKey = key;
        state.autocompleteIndex = 0;
      }
      const open = state.dismissedAutocompleteTriggerKey !== key;
      const index = Math.min(state.autocompleteIndex, items.length - 1);
      state.autocompleteIndex = Math.max(0, index);
      return { open, trigger, items, index: state.autocompleteIndex, status };
    }

    function acceptAutocomplete(key: Key | null, itemIndex?: number): boolean {
      const active = autocompleteState();
      if (!active.open || !active.trigger || active.items.length === 0) return false;
      const chosen = itemIndex === undefined ? active.index : Math.max(0, Math.min(active.items.length - 1, itemIndex));
      const suggestion = active.items[chosen] ?? active.items[0];
      if (!suggestion) return false;
      const replacement = suggestionReplacement(active.trigger, suggestion);
      const rangeEnd = extendReplacementRangeForTrailingSpace(
        currentValue(),
        active.trigger.rangeEnd,
        replacement,
      );
      const accepted = replaceRange(
        active.trigger.rangeStart,
        rangeEnd,
        replacement,
        "autocomplete",
        key,
        "autocomplete",
      );
      if (accepted) {
        context.props().onAutocompleteAccept?.(suggestion, {
          trigger: active.trigger,
          replacement,
        });
        state.autocompleteIndex = 0;
        state.autocompleteOffset = 0;
        state.dismissedAutocompleteTriggerKey = null;
      }
      return accepted;
    }

    function copySelection(key: Key, cut = false): boolean {
      const selection = selectedRange();
      if (!selection) return false;
      const value = currentValue();
      // The part object is not needed here: every frame carries the clipboard sink.
      // `edit` receives keys only while the field is drawn and focused.
      // eslint-disable-next-line no-use-before-define
      latestFrameCopy?.(value.slice(selection.start, selection.end));
      if (cut) deleteRange(selection.start, selection.end, key, "cut");
      return true;
    }

    /** ArrowUp/ArrowDown past the first/last visual row walks prompt history while the draft is empty or recalled. */
    function navigateHistory(key: Key): boolean {
      const props = context.props();
      const history = props.promptHistory;
      const threadId = props.promptHistoryThreadId;
      if (!history || threadId === undefined || key.shift) return false;
      const value = currentValue();
      const recalled = history.position(threadId)?.recalled;
      const next =
        key.name === "up"
          ? value === "" || recalled === value
            ? history.navigateUp(threadId, value)
            : null
          : recalled === value
            ? history.navigateDown(threadId, { currentDraft: value })
            : null;
      if (next === null) return false;
      return commit(next, next.length, null, "history", key, "rewrite");
    }

    function vertical(key: Key): boolean {
      const value = currentValue();
      const cursor = clampIndex(value, state.cursor);
      const rows = layout(value, state.columns);
      const at = rowOf(rows, cursor);
      const target = key.name === "up" ? at - 1 : at + 1;
      if (target < 0 || target >= rows.length) return navigateHistory(key);
      if (state.goal < 0) state.goal = widthOf(value.slice(rows[at]?.start ?? 0, cursor));
      const next = indexAt(value, rows[target] ?? { start: 0, end: 0 }, state.goal);
      const extend = key.shift;
      const anchor = extend ? (state.selectionAnchor ?? cursor) : null;
      const changed = commit(value, next, anchor, "cursor", key);
      if (!extend) state.goal = -1;
      return changed;
    }

    function restoreSnapshot(restored: { text: string; cursor: number; selectionAnchor: number | null }, reason: "undo" | "redo") {
      if (!state.value.set(restored.text, reason, null)) return false;
      state.knownValue = restored.text;
      state.cursor = clampIndex(restored.text, restored.cursor);
      state.selectionAnchor =
        restored.selectionAnchor === null ? null : clampIndex(restored.text, restored.selectionAnchor);
      state.goal = -1;
      context.props().onCursorChange?.(state.cursor);
      context.redraw();
      return true;
    }

    function undo(): boolean {
      const restored = state.history.undo(snapshot());
      return restored ? restoreSnapshot(restored, "undo") : false;
    }

    function redo(): boolean {
      const restored = state.history.redo(snapshot());
      return restored ? restoreSnapshot(restored, "redo") : false;
    }

    let latestFrameCopy: ((text: string) => void) | null = null;
    function setFrameCopy(copy: (text: string) => void): void {
      latestFrameCopy = copy;
    }

    function submissionIntent(key: Key, prompt: string): ComposerSubmissionIntent | null {
      const props = context.props();
      const platform = props.platform ?? defaultShortcutPlatform();
      return composerSubmissionIntentForKey({
        event: shortcutEventFromTuiKey(key, { platform, treatCtrlAsModOnMac: true }),
        keybindings: props.keybindings ?? effectiveKeymap(),
        context: {},
        platform,
        isSoftwareKeyboardOpen: false,
        isDraftThread: props.isDraftThread === true,
        isRunning: props.isRunning === true,
        sendShortcut: props.sendShortcut ?? (props.submitShortcut === "mod+enter" ? "mod-enter" : "enter"),
        prompt,
      });
    }

    /**
     * The app routes Tab to focus traversal before any field sees it, so a Tab that should accept the open
     * popup row or the ghost suggestion is visible only as Tab becoming held while the field had focus. Detect
     * that on the next draw, put the focus back where traversal moved it from, and accept (a row-less status
     * popup just swallows the Tab).
     */
    function observeTabTraversal(frame: Frame, focusId: string, focused: boolean): boolean {
      if (state.tabGeneration === frame.generation) return false;
      state.tabGeneration = frame.generation;
      const wasFocused = state.tabWasFocused;
      const wasHeld = state.tabHeld;
      state.tabWasFocused = focused;
      state.tabHeld = frame.held("tab");
      if (!wasFocused || !state.tabHeld || (wasHeld && focused)) return false;
      const active = autocompleteState();
      const popup = active.open && !state.popupHidden;
      const ghost = (context.props().promptSuggestion ?? "") !== "" && currentValue() === "";
      if (!popup && !ghost) return false;
      frame.focused = focusId;
      state.tabWasFocused = true;
      if (popup && active.items.length > 0) acceptAutocomplete(null);
      else if (!popup) acceptPromptSuggestion(null);
      context.redraw();
      return true;
    }

    function acceptPromptSuggestion(key: Key | null): boolean {
      const suggestion = context.props().promptSuggestion;
      if (!suggestion || currentValue() !== "") return false;
      return commit(suggestion, suggestion.length, null, "suggestion", key, "autocomplete");
    }

    /** Sends the draft when `key` resolves to a send chord (or plain Enter that sends); false when it does not. */
    function sendFromKey(key: Key): boolean {
      const submit = context.props().onSubmit;
      if (!submit) return false;
      const value = currentValue();
      const intent = submissionIntent(key, value);
      if (intent === null) return false;
      submit(value, key, intent);
      return true;
    }

    let latestFrame: Frame | null = null;
    /**
     * The send chords as this composer's own scope, live while it draws: a chord pressed with focus on
     * another part of the composer (its controls) still sends, and `hasCommandForKey` sees what the field
     * must leave to the app.
     */
    function registerShortcuts(frame: Frame): void {
      latestFrame = frame;
      const send = (key: Key) => sendFromKey(key);
      shortcuts.registerDrawn(frame, {
        "composer.sendAlternate": send,
        "composer.sendBackground": send,
        "composer.sendAndNewThread": send,
        "composer.sendAndNextThread": send,
      });
    }

    function edit(key: Key): boolean {
      if (key.event === "release") return false;
      // An Alt chord a global command is bound to (Alt+1..5 switch workspace views) is the app's, never the field's.
      if (key.alt && !key.ctrl && latestFrame !== null && shortcuts.hasCommandForKey(key, latestFrame)) return false;
      const ghost = context.props().promptSuggestion;
      if (ghost && currentValue() === "" && !key.ctrl && !key.alt) {
        if (key.name === "tab" && !key.shift) return acceptPromptSuggestion(key);
        if (key.name === "escape") {
          context.props().onPromptSuggestionDismiss?.();
          context.redraw();
          return true;
        }
      }
      const active = autocompleteState();
      if (active.open && !state.popupHidden) {
        if (key.name === "escape") {
          state.dismissedAutocompleteTriggerKey = state.autocompleteTriggerKey;
          context.redraw();
          return true;
        }
        const plainEnter =
          key.name === "enter" && !key.shift && !key.alt && !key.ctrl && key.alone;
        const plainTab = key.name === "tab" && !key.shift && !key.alt && !key.ctrl;
        // A status row ("Loading…", "No matching command.") has no items: plain Enter falls through to submit (matching web).
        if (active.items.length > 0) {
          if (key.name === "up" || key.name === "down") {
            const count = active.items.length;
            state.autocompleteIndex =
              (active.index + (key.name === "down" ? 1 : count - 1)) % count;
            context.redraw();
            return true;
          }
          // ArrowRight keeps moving the caret: plain Enter or Tab accepts a suggestion.
          if (plainEnter || plainTab) return acceptAutocomplete(key);
        } else if (plainTab) {
          return true;
        }
      }

      const ctrlLetter = (letter: string) =>
        key.ctrl && !key.alt && key.name === "char" && key.text.toLowerCase() === letter;

      if (ctrlLetter("z") && !key.shift) return undo();
      if ((ctrlLetter("z") && key.shift) || ctrlLetter("y")) return redo();
      if (ctrlLetter("a")) {
        const value = currentValue();
        state.selectionAnchor = 0;
        state.cursor = value.length;
        context.props().onCursorChange?.(state.cursor);
        context.redraw();
        return true;
      }
      if (ctrlLetter("c")) return copySelection(key, false);
      if (ctrlLetter("x")) return copySelection(key, true);

      const value = currentValue();
      const cursor = clampIndex(value, state.cursor);
      if (key.name === "enter" && key.alone && sendFromKey(key)) return true;

      if (key.name === "paste") {
        if (context.props().onPasteIntercept?.(key.text) === true) return true;
        const pasted = key.text.replace(/\r\n|\r/g, "\n").replace(/\t/g, "  ");
        return replaceSelectionOrInsert(pasted, "paste", key, "paste");
      }

      if (key.name === "enter" || key.name === "newline") {
        // Mod+Enter is a send chord (resolved above), never a newline.
        if (key.name === "enter" && key.ctrl && !key.alt && !key.shift) return false;
        return replaceSelectionOrInsert("\n", "typing", key, "newline");
      }

      if (key.name === "char" && !key.ctrl && !key.alt) {
        return replaceSelectionOrInsert(key.text, "typing", key, "typing");
      }

      const selection = selectedRange();
      if (key.name === "backspace" || key.name === "delete" || ctrlLetter("d")) {
        if (selection) return deleteRange(selection.start, selection.end, key, "delete");
        if (key.name === "backspace") {
          const start = key.alt || key.ctrl ? wordBefore(value, cursor) : before(value, cursor);
          return start === cursor ? false : deleteRange(start, cursor, key, "delete");
        }
        const end = after(value, cursor);
        return end === cursor ? false : deleteRange(cursor, end, key, "delete");
      }
      if (ctrlLetter("w")) {
        if (selection) return deleteRange(selection.start, selection.end, key, "delete");
        const start = wordBefore(value, cursor);
        return start === cursor ? false : deleteRange(start, cursor, key, "delete");
      }

      const lineStart = value.lastIndexOf("\n", cursor - 1) + 1;
      const found = value.indexOf("\n", cursor);
      const lineEnd = found < 0 ? value.length : found;
      if (ctrlLetter("u")) {
        // Clears the line: the text before the caret, or the whole line when the caret already sits at its start.
        if (selection) return deleteRange(selection.start, selection.end, key, "delete");
        if (cursor > lineStart) return deleteRange(lineStart, cursor, key, "delete");
        if (cursor < lineEnd) return deleteRange(lineStart, lineEnd, key, "delete");
        return cursor > 0 ? deleteRange(cursor - 1, cursor, key, "delete") : false;
      }
      if (ctrlLetter("k")) {
        if (selection) return deleteRange(selection.start, selection.end, key, "delete");
        if (cursor < lineEnd) return deleteRange(cursor, lineEnd, key, "delete");
        return lineEnd < value.length ? deleteRange(lineEnd, lineEnd + 1, key, "delete") : false;
      }

      if ((key.name === "up" || key.name === "down") && !key.ctrl && !key.alt) {
        return vertical(key);
      }

      if ((key.name === "left" || key.name === "right") && key.alt && !key.ctrl) return false;
      if (key.name === "left" || key.name === "right") {
        const direction = key.name === "left" ? -1 : 1;
        if (selection && !key.shift && !key.ctrl && !key.alt) {
          return moveTo(direction < 0 ? selection.start : selection.end, key, false);
        }
        const next =
          key.alt || key.ctrl
            ? direction < 0
              ? wordBefore(value, cursor)
              : wordAfter(value, cursor)
            : direction < 0
              ? before(value, cursor)
              : after(value, cursor);
        return moveTo(next, key, key.shift);
      }
      if (key.name === "home") return moveTo(lineStart, key, key.shift);
      if (key.name === "end" || ctrlLetter("e")) return moveTo(lineEnd, key, key.shift);
      if (key.alt && key.name === "char" && key.text.toLowerCase() === "b") {
        return moveTo(wordBefore(value, cursor), key, key.shift);
      }
      if (key.alt && key.name === "char" && key.text.toLowerCase() === "f") {
        return moveTo(wordAfter(value, cursor), key, key.shift);
      }
      return false;
    }

    // `Field` updates this every draw because Frame owns the clipboard sink.
    function bindFrameCopy(copy: (text: string) => void): void {
      setFrameCopy(copy);
    }

    return {
      setValue: (value: string) => {
        commit(value, value.length, null, "imperative", null, "rewrite");
      },
      clear: () => {
        if (currentValue() === "") return false;
        return commit("", 0, null, "clear-press", null, "rewrite");
      },
      submit: () => {
        const submit = context.props().onSubmit;
        if (!submit) return false;
        submit(currentValue(), null);
        return true;
      },
      edit,
      undo,
      redo,
      rows: (columns: number) => layout(currentValue(), columns).length,
      selection: () => selectedRange(),
      cursor: () => clampIndex(currentValue(), state.cursor),
      autocomplete: autocompleteState,
      acceptAutocomplete,
      dismissAutocomplete: () => {
        if (state.autocompleteTriggerKey !== null) {
          state.dismissedAutocompleteTriggerKey = state.autocompleteTriggerKey;
          context.redraw();
        }
      },
      serializeHistory: () => state.history.serialize(),
      restoreHistory: (serialized: Parameters<ComposerUndoHistory["restore"]>[0]) => {
        state.history.restore(serialized);
      },
      bindFrameCopy,
      registerShortcuts,
      observeTabTraversal,
    };
  },
  agent: (root) => ({
    state: {
      value: root.state.value.get(),
      placeholder: root.props.placeholder ?? "",
      cursor: root.api.cursor(),
    },
    items: root.api.autocomplete().items.map((item) => ({ value: item.value, label: labelOf(item) })),
    actions: {
      setValue: (args) => {
        root.api.setValue(args[0] ?? "");
        return "";
      },
      submit: () => (root.api.submit() ? "" : "it has no onSubmit"),
      undo: () => (root.api.undo() ? "" : "nothing to undo"),
      redo: () => (root.api.redo() ? "" : "nothing to redo"),
    },
  }),
  slots: (slot, Root) => {
    function scrollAutocomplete(
      part: {
        readonly api: { autocomplete(): { readonly items: readonly unknown[]; readonly index: number } };
        readonly state: { autocompleteOffset: number; autocompleteIndex: number };
        readonly frame: Frame;
      },
      direction: 1 | -1,
    ): void {
      const active = part.api.autocomplete();
      part.state.autocompleteOffset = Math.max(
        0,
        Math.min(Math.max(0, active.items.length - 1), part.state.autocompleteOffset + direction),
      );
      part.state.autocompleteIndex = Math.max(
        part.state.autocompleteOffset,
        Math.min(active.index + direction, active.items.length - 1),
      );
      part.frame.redraw();
    }

    // The popup never traps the app: it lives beside the focused Field, handles its keys through
    // `Field.keys`, and only an unobstructed left press outside both the field and the popup dismisses it.
    // The backdrop is deliberately ownerless and returns false for everything else, so wheel, move,
    // release, clicks inside the field, and clicks on other widgets all reach the parts underneath.
    const AutocompleteBackdrop = slot("autocomplete-backdrop", {
      mouse: (key, part) => {
        const mouse = key.mouse;
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        const inRect = (rect: Rect | null) =>
          rect !== null &&
          mouse.x >= rect.x &&
          mouse.x < rect.x + rect.columns &&
          mouse.y >= rect.y &&
          mouse.y < rect.y + rect.rows;
        if (inRect(part.state.fieldRect) || inRect(part.state.popupRect)) return false;
        part.api.dismissAutocomplete();
        return false;
      },
    });
    const AutocompletePopup = slot("autocomplete-popup", {
      mouse: (key, popup) => {
        const mouse = key.mouse;
        if (mouse?.action === "press" && mouse.button === "left") return true;
        if (mouse?.action === "scroll-up" || mouse?.action === "scroll-down") {
          scrollAutocomplete(popup, mouse.action === "scroll-down" ? 1 : -1);
          return true;
        }
        return false;
      },
    });
    const AutocompleteItem = slot("autocomplete-item", {
      press: (item, key) => {
        const index = Number.parseInt(item.value, 10);
        if (Number.isFinite(index)) item.api.acceptAutocomplete(key, index);
      },
      mouse: (key, item) => {
        const mouse = key.mouse;
        if (mouse?.action !== "scroll-up" && mouse?.action !== "scroll-down") return false;
        scrollAutocomplete(item, mouse.action === "scroll-down" ? 1 : -1);
        return true;
      },
      draw: (item) => {
        const active = item.api.autocomplete();
        const index = Number.parseInt(item.value, 10);
        const suggestion = active.items[index];
        if (!suggestion || item.rect.columns <= 0) return;
        const polarity = resolveTerminalPolarity();
        const surfaces = createT3ElevatedSurfaceInputs(polarity);
        const bg = (item.props.autocompleteStyle?.bg ?? surfaces.popoverSurface.bg ?? "#1c1f26") as Color;
        const selectedBg = (item.props.autocompleteHighlightStyle?.bg ?? surfaces.popoverSelected.bg ?? "#2d4a7a") as Color;
        const popover = createSurfacePalette(item.frame, bg, polarity, selectedBg);
        const selected = createSurfacePalette(item.frame, selectedBg, polarity, selectedBg);
        const highlighted = index === active.index;
        const palette = highlighted ? selected : popover;
        paint(item.frame, item.rect, palette.base);
        let cursorX = item.rect.x;
        drawText(item.frame, cursorX, item.rect.y, highlighted ? "›" : " ", palette.accent, item.rect);
        cursorX += 1;
        if (suggestion.iconProvider) {
          const layout = drawIconWithGap(
            item.frame,
            { x: cursorX, y: item.rect.y, columns: Math.min(3, item.rect.columns - 1), rows: 1 },
            (iconRect, iconPolarity, surfaceBg) => drawProviderIcon(item.frame, iconRect, suggestion.iconProvider ?? {}, {
              polarity: iconPolarity,
              surfaceBg,
              preferPixelImage: true,
            }),
            { polarity, surfaceBg: highlighted ? selectedBg : bg },
          );
          cursorX = layout.textX;
        } else if (suggestion.icon) {
          const tone = suggestion.iconTone ?? "default";
          const toneStyle =
            tone === "accent" ? palette.accent
            : tone === "success" ? palette.success
            : tone === "warning" ? palette.warning
            : tone === "danger" ? palette.danger
            : tone === "muted" ? palette.muted
            : palette.text;
          drawText(item.frame, cursorX, item.rect.y, suggestion.icon, toneStyle, item.rect);
          cursorX += Math.max(1, widthOf(suggestion.icon)) + 1;
        } else {
          cursorX += 1;
        }
        const badge = suggestion.badge ?? "";
        const badgeColumns = badge && item.rect.columns > 24 ? widthOf(badge) + 1 : 0;
        const rightEdge = item.rect.x + item.rect.columns - 1;
        if (badgeColumns > 0) {
          drawText(item.frame, rightEdge - badgeColumns + 1, item.rect.y, badge, palette.muted, item.rect);
        }
        const width = Math.max(0, item.rect.x + item.rect.columns - cursorX - badgeColumns - (badgeColumns > 0 ? 1 : 0));
        const fullLabel = labelOf(suggestion);
        const prefix =
          suggestion.labelPrefix !== undefined && suggestion.labelPrefix.length > 0 && fullLabel.startsWith(suggestion.labelPrefix)
            ? suggestion.labelPrefix
            : "";
        const label = truncate(fullLabel, width);
        const mutedPrefix = truncate(prefix, widthOf(label));
        if (mutedPrefix.length > 0) {
          drawText(item.frame, cursorX, item.rect.y, mutedPrefix, palette.muted, item.rect);
          drawText(
            item.frame,
            cursorX + widthOf(mutedPrefix),
            item.rect.y,
            label.slice(mutedPrefix.length),
            highlighted ? palette.bold : palette.text,
            item.rect,
          );
        } else {
          drawText(item.frame, cursorX, item.rect.y, label, highlighted ? palette.bold : palette.text, item.rect);
        }
        const used = widthOf(label);
        const description = suggestion.description ?? "";
        if (description && used + 2 < width) {
          drawText(
            item.frame,
            cursorX + used + 1,
            item.rect.y,
            truncate(description, width - used - 2),
            palette.muted,
            item.rect,
          );
        }
      },
    });

    /**
     * Places the popup against `anchor` (the composer card, or the field itself): its bottom border sits on
     * `anchor.y - 1` when opening upward, so it never touches the card's top border.
     */
    function autocompleteLayout(frame: Frame, anchor: Rect, count: number, maxRows: number, wantColumns = 0) {
      const frameRect = frame.rect;
      if (count <= 0 || maxRows <= 0) return null;
      const widthGuess = Math.max(42, wantColumns);
      const columns = Math.max(18, Math.min(widthGuess, frameRect.columns - 2, Math.max(18, anchor.columns + 10)));
      const x = Math.max(frameRect.x, Math.min(anchor.x, frameRect.x + frameRect.columns - columns));
      const borderRows = 2;
      const aboveRoom = Math.max(0, anchor.y - frameRect.y - borderRows);
      const belowRoom = Math.max(0, frameRect.y + frameRect.rows - (anchor.y + anchor.rows) - borderRows);
      const desired = Math.min(count, maxRows);
      const useAbove = aboveRoom >= Math.min(3, desired) || aboveRoom >= belowRoom;
      const rows = Math.max(0, Math.min(desired, useAbove ? aboveRoom : belowRoom));
      if (rows <= 0) return null;
      const y = useAbove ? anchor.y - rows - borderRows : anchor.y + anchor.rows;
      return { x, y, columns, rows: rows + borderRows, itemRows: rows };
    }

    const Field = slot("field", {
      focusable: true,
      keys: (key, field) => field.api.edit(key),
      mouse: (key, field) => {
        const mouse = key.mouse;
        if (mouse?.action !== "press" || mouse.button !== "left") return false;
        const value = field.state.value.get();
        const rows = layout(value, Math.max(1, field.rect.columns));
        const row = rows[Math.min(rows.length - 1, field.state.offset + mouse.y - field.rect.y)];
        if (!row) return false;
        field.state.cursor = indexAt(value, row, mouse.x - field.rect.x);
        field.state.selectionAnchor = null;
        field.state.goal = -1;
        field.props.onCursorChange?.(field.state.cursor);
        field.frame.redraw();
        return true;
      },
      draw: (field) => {
        field.api.bindFrameCopy(field.frame.copy);
        field.api.registerShortcuts(field.frame);
        const tabAccepted = field.api.observeTabTraversal(field.frame, `${field.core.id}/field`, field.focused);
        const { x, y, columns } = field.rect;
        const value = field.state.value.get();
        if (value !== field.state.knownValue) {
          // The host set the text: the caret follows it to the end, as in a textarea whose value is set.
          field.state.knownValue = value;
          field.state.cursor = value.length;
          field.state.selectionAnchor = null;
          field.props.onCursorChange?.(value.length);
        }
        const cursor = clampIndex(value, field.state.cursor);
        if (!tabAccepted) {
          if (cursor !== field.state.cursor) {
            // The text shrank under the caret (external edit): keep listeners on the real position.
            field.state.cursor = cursor;
            field.props.onCursorChange?.(cursor);
          } else {
            field.state.cursor = cursor;
          }
        }
        field.state.columns = Math.max(1, columns);
        const placeholder = field.props.placeholder ?? "";
        const surfaceBg = field.props.surfaceBg;
        const surface = surfaceBg === undefined ? null : createSurfacePalette(field.frame, surfaceBg, resolveTerminalPolarity());
        if (surface) paint(field.frame, field.rect, surface.base);
        const textStyle = surface?.text ?? field.style;
        const ghost = field.props.promptSuggestion ?? "";
        if (!value && ghost) {
          // Web shows the suggestion as the placeholder with a `⇥ Tab` hint; Tab accepts, Esc dismisses.
          const hint = "⇥ Tab";
          const room = Math.max(0, columns - widthOf(hint) - 2);
          const shown = truncate(ghost, room);
          drawText(field.frame, x, y, shown, surface?.muted ?? field.frame.theme.muted, field.rect);
          const hintX = x + widthOf(shown) + 2;
          if (hintX + widthOf(hint) <= x + columns) {
            drawText(field.frame, hintX, y, hint, surface?.accent ?? field.frame.theme.muted, field.rect);
          }
        } else if (!value && placeholder) {
          drawText(field.frame, x, y, placeholder, surface?.muted ?? field.frame.theme.muted, field.rect);
        }

        const rows = layout(value, columns);
        const at = rowOf(rows, cursor);
        const offset = scrollIntoView(field.state.offset, at, field.rect.rows, rows.length);
        field.state.offset = offset;
        const selection = selectionBounds(value, cursor, field.state.selectionAnchor);
        const highlights = scanTokenHighlights(value);
        const selectionInput = field.props.selectionStyle ?? DEFAULT_SELECTION_STYLE;

        for (let row = 0; row < field.rect.rows && offset + row < rows.length; row++) {
          const line = rows[offset + row];
          if (!line) continue;
          let column = x;
          let index = line.start;
          let pending = "";
          let pendingStyle = -1;
          const flush = () => {
            if (!pending) return;
            drawText(
              field.frame,
              column,
              y + row,
              pending,
              pendingStyle,
              { ...field.rect, x: column, columns: Math.max(0, field.rect.x + field.rect.columns - column) },
            );
            column += widthOf(pending);
            pending = "";
          };
          while (index < line.end) {
            const packed = clusterAt(value, index);
            const end = clusterEnd(packed);
            const cluster = value.slice(index, end);
            const selected = selection !== null && index >= selection.start && index < selection.end;
            const token = highlights.find((range) => index >= range.start && index < range.end);
            let style = textStyle;
            if (token || selected) {
              const input: StyleInput = {
                ...(surfaceBg === undefined ? {} : { bg: surfaceBg }),
                ...(token ? styleForRange(token.type, field.props) : {}),
                ...(selected ? selectionInput : {}),
              };
              style = field.frame.styles.style(input);
            }
            if (style !== pendingStyle) {
              flush();
              pendingStyle = style;
            }
            pending += cluster;
            index = end;
          }
          flush();
        }

        if (field.focused && at >= offset && at < offset + field.rect.rows) {
          const row = rows[at];
          const column = Math.min(
            Math.max(0, columns - 1),
            widthOf(value.slice(row?.start ?? 0, cursor)),
          );
          field.frame.cursor = { x: x + column, y: y + at - offset };
        }

        const autocomplete = field.api.autocomplete();
        field.state.fieldRect = { ...field.rect };
        field.state.popupRect = null;
        field.state.popupHidden = false;
        // Only a focused field shows its popup: an unfocused `/…` draft must not draw or hijack anything.
        if (!field.focused || !autocomplete.open) return;
        const popup = autocompleteLayout(
          field.frame,
          field.props.autocompleteAnchorRect ?? field.rect,
          Math.max(1, autocomplete.items.length),
          Math.max(1, field.props.maxAutocompleteRows ?? DEFAULT_MAX_AUTOCOMPLETE_ROWS),
          autocomplete.items.length === 0 ? widthOf(autocomplete.status ?? "") + 4 : 0,
        );
        if (!popup) {
          field.state.popupHidden = true;
          return;
        }
        field.state.popupRect = popup;

        const renderPopup = () => {
          // Ownerless parts: clicking the popup or the backdrop must not retarget focus or turn into arrow keys.
          const owner = field.frame.owner;
          field.frame.owner = "";
          try {
            AutocompleteBackdrop(field, field.frame.rect);
            AutocompletePopup(field, popup, (surfacePart) => {
              const polarity = resolveTerminalPolarity();
              const surfaces = createT3ElevatedSurfaceInputs(polarity);
              const bg = (field.props.autocompleteStyle?.bg ?? surfaces.popoverSurface.bg ?? "#1c1f26") as Color;
              const selectedBg = (field.props.autocompleteHighlightStyle?.bg ?? surfaces.popoverSelected.bg ?? "#2d4a7a") as Color;
              const popover = createSurfacePalette(field.frame, bg, polarity, selectedBg);
              paint(field.frame, popup, popover.base);
              // Solid single-cell border using the same surface background; no transparent/checkerboard holes.
              drawText(field.frame, popup.x, popup.y, "╭" + "─".repeat(Math.max(0, popup.columns - 2)) + "╮", popover.border, popup);
              drawText(field.frame, popup.x, popup.y + popup.rows - 1, "╰" + "─".repeat(Math.max(0, popup.columns - 2)) + "╯", popover.border, popup);
              for (let row = 1; row < popup.rows - 1; row += 1) {
                drawText(field.frame, popup.x, popup.y + row, "│", popover.border, popup);
                drawText(field.frame, popup.x + popup.columns - 1, popup.y + row, "│", popover.border, popup);
              }
              const visible = popup.itemRows;
              if (autocomplete.items.length === 0) {
                const message = autocomplete.status ?? "";
                const inner = Math.max(0, popup.columns - 4);
                drawText(field.frame, popup.x + 2, popup.y + 1, truncate(message, inner), popover.muted, popup);
                return;
              }
              if (autocomplete.index < field.state.autocompleteOffset) field.state.autocompleteOffset = autocomplete.index;
              if (autocomplete.index >= field.state.autocompleteOffset + visible) {
                field.state.autocompleteOffset = autocomplete.index - visible + 1;
              }
              field.state.autocompleteOffset = Math.max(0, Math.min(Math.max(0, autocomplete.items.length - visible), field.state.autocompleteOffset));
              for (let row = 0; row < visible; row += 1) {
                const itemIndex = field.state.autocompleteOffset + row;
                if (itemIndex >= autocomplete.items.length) break;
                AutocompleteItem(surfacePart, {
                  x: popup.x + 1,
                  y: popup.y + 1 + row,
                  columns: Math.max(0, popup.columns - 2),
                  rows: 1,
                }, null, {
                  value: `${itemIndex}`,
                  label: labelOf(autocomplete.items[itemIndex] ?? { value: `${itemIndex}` }),
                });
              }
              if (field.state.autocompleteOffset > 0) {
                drawText(field.frame, popup.x + popup.columns - 2, popup.y, "▲", popover.accent, popup);
              }
              if (field.state.autocompleteOffset + visible < autocomplete.items.length) {
                drawText(field.frame, popup.x + popup.columns - 2, popup.y + popup.rows - 1, "▼", popover.accent, popup);
              }
            });
          } finally {
            field.frame.owner = owner;
          }
        };
        if (field.props.deferPopover === true) {
          deferComposerPopover(field.frame, { id: `${field.core.id}/autocomplete`, render: renderPopup });
        } else {
          renderPopup();
        }
      },
    });
    return { Root, Field };
  },
});

export { T3Composer };
