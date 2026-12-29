import {
  definePrimitive,
  type Frame,
  Input,
  type Key,
  type Line,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  widthOf,
} from "tui";
import {
  attachMarkdownCodeCopyTargetsToLine,
  attachMarkdownLinkTargetsToLine,
  markdownCodeCopyLineTargets,
  markdownLinkLineTargets,
} from "../diff/nativeMarkdown.ts";
import type { T3Styles } from "./theme.ts";
import { effectiveTuiKeybindings } from "../platform/keybindings.ts";
import type { ThreadFindStartHint } from "../state/threadFindStart.ts";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import type { ResolvedKeybindingsConfig } from "../t3-bridge/index.ts";

export const THREAD_FIND_INPUT_ID = "t3-thread-find/field";

export interface ThreadFindMatch {
  readonly lineIndex: number;
  readonly start: number;
  readonly end: number;
  readonly index: number;
}

export function lineText(line: Line): string {
  return line.map((span) => span.text).join("");
}

export function stepThreadFindIndex(index: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  const clamped = Math.max(0, Math.min(Math.trunc(index), total - 1));
  return (((clamped + delta) % total) + total) % total;
}

export function formatThreadFindCount(index: number, total: number): string {
  if (total <= 0) return "0/0";
  return `${Math.max(0, Math.min(Math.trunc(index), total - 1)) + 1}/${total}`;
}

export interface ThreadFindEntryInput {
  readonly id?: string;
  readonly text: string;
}

export interface ThreadFindEntryMatch {
  readonly entryIndex: number;
  readonly entryId?: string;
  readonly start: number;
  readonly end: number;
  readonly index: number;
}

/** Searches across full logical entry text (normalized whitespace) so wrapped lines never miss matches. */
export function findThreadEntryMatches(
  entries: readonly ThreadFindEntryInput[],
  query: string,
): readonly ThreadFindEntryMatch[] {
  const needle = query.trim().replace(/\s+/g, " ").toLowerCase();
  if (!needle) return [];
  const matches: ThreadFindEntryMatch[] = [];
  let index = 0;
  for (let entryIndex = 0; entryIndex < entries.length; entryIndex++) {
    const entry = entries[entryIndex];
    if (!entry) continue;
    const haystack = entry.text.replace(/\s+/g, " ").toLowerCase();
    let at = 0;
    while (at <= haystack.length) {
      const found = haystack.indexOf(needle, at);
      if (found < 0) break;
      matches.push({
        entryIndex,
        ...(entry.id === undefined ? {} : { entryId: entry.id }),
        start: found,
        end: found + needle.length,
        index,
      });
      index += 1;
      at = found + Math.max(1, needle.length);
    }
  }
  return matches;
}

export function findThreadMatches(lines: readonly Line[], query: string): readonly ThreadFindMatch[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const matches: ThreadFindMatch[] = [];
  let index = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const haystack = lineText(lines[lineIndex] ?? []).toLowerCase();
    let at = 0;
    while (at <= haystack.length) {
      const found = haystack.indexOf(needle, at);
      if (found < 0) break;
      matches.push({ lineIndex, start: found, end: found + needle.length, index });
      index += 1;
      at = found + Math.max(1, needle.length);
    }
  }
  return matches;
}

export function highlightThreadFindMatches(
  lines: readonly Line[],
  matches: readonly ThreadFindMatch[],
  activeIndex: number,
  matchStyle: number,
  activeStyle: number,
): Line[] {
  if (matches.length === 0) return [...lines];
  const byLine = new Map<number, ThreadFindMatch[]>();
  for (const match of matches) {
    const row = byLine.get(match.lineIndex) ?? [];
    row.push(match);
    byLine.set(match.lineIndex, row);
  }
  return lines.map((line, lineIndex) => {
    const rowMatches = byLine.get(lineIndex);
    if (!rowMatches?.length) return line;
    const copyTargets = markdownCodeCopyLineTargets(line);
    const linkTargets = markdownLinkLineTargets(line);
    const out: Line = [];
    let lineOffset = 0;
    for (const span of line) {
      const spanStart = lineOffset;
      const spanEnd = lineOffset + span.text.length;
      lineOffset = spanEnd;
      let cursor = spanStart;
      for (const match of rowMatches) {
        if (match.end <= spanStart || match.start >= spanEnd) continue;
        const start = Math.max(spanStart, match.start);
        const end = Math.min(spanEnd, match.end);
        if (start > cursor) {
          out.push({ text: span.text.slice(cursor - spanStart, start - spanStart), style: span.style });
        }
        if (end > start) {
          out.push({
            text: span.text.slice(start - spanStart, end - spanStart),
            style: match.index === activeIndex ? activeStyle : matchStyle,
          });
        }
        cursor = Math.max(cursor, end);
      }
      if (cursor < spanEnd) {
        out.push({ text: span.text.slice(cursor - spanStart), style: span.style });
      }
    }
    attachMarkdownCodeCopyTargetsToLine(
      out,
      copyTargets.map(({ target, column }) => ({ ...target, column })),
    );
    attachMarkdownLinkTargetsToLine(
      out,
      linkTargets.map(({ target, startCol, endCol }) => ({ target, startCol, endCol })),
    );
    return out;
  });
}

export interface ThreadFindState {
  open: boolean;
  query: string;
  matches: readonly ThreadFindMatch[];
  matchIndex: number;
  queryVersion: number;
  renderedQueryVersion: number;
  navigationId: number;
  pendingScrollRow: number | null;
  /** Where the next matches start (a search result's message), until they are known. */
  start: ThreadFindStartHint | null;
  returnFocus: string;
  searching?: boolean;
  error?: string | null;
}

export interface ThreadFindApi {
  open(frame: Frame): void;
  close(frame: Frame): void;
  toggle(frame: Frame): void;
  setQuery(query: string): void;
  setMatches(matches: readonly ThreadFindMatch[]): void;
  /** Asks find to start on the hit of this message that reads like `near`, once there are matches. */
  setStart(start: ThreadFindStartHint | null): void;
  /** The start still waiting for matches; null once matches existed to start on. */
  takeStart(): ThreadFindStartHint | null;
  /** Moves to the match at `index`, as stepping to it does. */
  select(index: number): void;
  setSearching?(searching: boolean): void;
  setError?(error: string | null): void;
  step(delta: number): boolean;
  takePendingScroll(): number | null;
}

export interface ThreadFindController {
  readonly state: ThreadFindState;
  readonly api: ThreadFindApi;
}

function firstComposerFocus(frame: Frame): string {
  const integrated = frame.focusables.find((part) => part.id.startsWith("t3-composer"));
  if (integrated) return integrated.id;
  return frame.focusables.find((part) => part.id.startsWith("composer"))?.id ?? "transcript/viewport";
}

export const ThreadFind = definePrimitive({
  name: "t3-thread-find-controller",
  state: (_context: PrimitiveContext<RootProps>): ThreadFindState => ({
    open: false,
    query: "",
    matches: [],
    matchIndex: 0,
    queryVersion: 0,
    renderedQueryVersion: -1,
    navigationId: 0,
    pendingScrollRow: null,
    start: null,
    returnFocus: "",
    searching: false,
    error: null,
  }),
  api: (context, state): ThreadFindApi => {
    function open(frame: Frame) {
      if (!state.open) {
        state.returnFocus = frame.focused;
      }
      state.open = true;
      if (state.query) {
        state.queryVersion += 1;
      }
      frame.focused = THREAD_FIND_INPUT_ID;
      context.redraw();
    }
    function close(frame: Frame) {
      if (!state.open) return;
      state.open = false;
      state.pendingScrollRow = null;
      const ids = new Set(frame.focusables.map((part) => part.id));
      frame.focused = state.returnFocus && ids.has(state.returnFocus) ? state.returnFocus : firstComposerFocus(frame);
      context.redraw();
    }
    return {
      open,
      close,
      toggle(frame) {
        if (state.open) close(frame);
        else open(frame);
      },
      setQuery(query) {
        const next = query.slice(0, 200);
        if (next === state.query) return;
        state.query = next;
        state.start = null;
        state.queryVersion += 1;
        state.matchIndex = 0;
        state.navigationId = 0;
        context.redraw();
      },
      setMatches(matches) {
        state.matches = matches;
        if (state.renderedQueryVersion !== state.queryVersion) {
          state.renderedQueryVersion = state.queryVersion;
          state.matchIndex = 0;
          if (state.open && matches.length > 0) {
            state.pendingScrollRow = matches[0]?.lineIndex ?? null;
          }
          return;
        }
        state.matchIndex = matches.length === 0 ? 0 : Math.min(state.matchIndex, matches.length - 1);
      },
      setStart(start) {
        state.start = start;
      },
      takeStart() {
        if (state.matches.length === 0) return null;
        const start = state.start;
        state.start = null;
        return start;
      },
      select(index) {
        const match = state.matches[index];
        if (match === undefined) return;
        state.matchIndex = index;
        state.navigationId += 1;
        state.pendingScrollRow = match.lineIndex;
        context.redraw();
      },
      setSearching(searching) {
        state.searching = searching;
        context.redraw();
      },
      setError(error) {
        state.error = error;
        context.redraw();
      },
      step(delta) {
        if (!state.open) return false;
        const total = state.matches.length;
        if (total === 0) return false;
        state.matchIndex = stepThreadFindIndex(state.matchIndex, total, delta);
        state.navigationId += 1;
        const match = total > 0 ? state.matches[state.matchIndex] : undefined;
        state.pendingScrollRow = match?.lineIndex ?? null;
        context.redraw();
        return true;
      },
      takePendingScroll() {
        const row = state.pendingScrollRow;
        state.pendingScrollRow = null;
        return row;
      },
    };
  },
  slots: (_slot, Root) => ({ Root }),
});

interface FindHitAreaProps extends RootProps {
  onPress(): void;
}

const FindHitArea = definePrimitive({
  name: "t3-thread-find-hit",
  state: (_context: PrimitiveContext<FindHitAreaProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      mouse: (key, area) => {
        if (key.mouse?.action !== "press" || key.mouse.button !== "left") return false;
        area.props.onPress();
        return true;
      },
    });
    return { Root, Area };
  },
});

function renderHitArea(
  frame: Frame,
  rect: Rect,
  id: string,
  label: string,
  onPress: () => void,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  FindHitArea.Root(frame, { id, label, onPress }, (hit) => {
    FindHitArea.Area(hit, rect);
  });
}

/** What a find bar shows and does: web's `FindBar` props. Thread find and terminal find share it. */
export interface FindBarModel {
  /** Names the field (`<id>/field`) and the buttons. */
  readonly id: string;
  readonly label: string;
  readonly query: string;
  /** `active/total`, or a search's progress; empty while nothing has been searched. */
  readonly countLabel: string;
  readonly noResults: boolean;
  readonly navigationDisabled: boolean;
  onQueryChange(query: string): void;
  onStep(delta: 1 | -1): void;
  onClose(): void;
}

export function renderFindBar(frame: Frame, rect: Rect, bar: FindBarModel, styles: T3Styles): void {
  if (rect.rows <= 0 || rect.columns < 12) return;
  const { countLabel: count, navigationDisabled } = bar;
  const prefix = "Find: ";
  const prevLabel = "[↑]";
  const nextLabel = "[↓]";
  const escLabel = "[Esc]";
  const hint = `${prevLabel} ${nextLabel} ${escLabel}`;
  const prefixWidth = widthOf(prefix);
  const hintWidth = widthOf(hint);
  const countWidth = count ? widthOf(count) + 2 : 0;
  const inputColumns = Math.max(3, rect.columns - prefixWidth - countWidth - hintWidth - 2);
  text(frame, rect.x, rect.y, prefix, styles.accent, rect);
  Input.Root(
    frame,
    {
      id: bar.id,
      label: bar.label,
      value: bar.query,
      placeholder: bar.label,
      onValueChange: (value) => bar.onQueryChange(value),
      onSubmit: () => {
        if (!navigationDisabled) bar.onStep(1);
      },
    },
    (input) => {
      Input.Field(input, {
        x: rect.x + prefixWidth,
        y: rect.y,
        columns: inputColumns,
        rows: 1,
      });
    },
  );

  const hintX = rect.x + Math.max(prefixWidth + inputColumns + 1, rect.columns - hintWidth);
  if (count) {
    const countX = Math.max(rect.x + prefixWidth + inputColumns + 1, hintX - countWidth);
    text(frame, countX, rect.y, count, bar.noResults ? styles.status.error : styles.muted, rect);
  }
  const navStyle = navigationDisabled ? styles.subtle : styles.muted;
  const prevX = hintX;
  const nextX = hintX + 4;
  const escX = hintX + 8;
  text(frame, prevX, rect.y, prevLabel, navStyle, rect);
  text(frame, nextX, rect.y, nextLabel, navStyle, rect);
  text(frame, escX, rect.y, escLabel, styles.muted, rect);
  const hitY = rect.y;
  const hitRow = { y: hitY, rows: 1 };
  renderHitArea(frame, { x: prevX, ...hitRow, columns: 3 }, `${bar.id}-prev-hit`, "Previous match", () => {
    if (!navigationDisabled) bar.onStep(-1);
  });
  renderHitArea(frame, { x: nextX, ...hitRow, columns: 3 }, `${bar.id}-next-hit`, "Next match", () => {
    if (!navigationDisabled) bar.onStep(1);
  });
  renderHitArea(frame, { x: escX, ...hitRow, columns: 5 }, `${bar.id}-close-hit`, "Close find", () => {
    bar.onClose();
  });
}

export function renderThreadFindBar(
  frame: Frame,
  rect: Rect,
  find: ThreadFindController,
  styles: T3Styles,
): void {
  if (!find.state.open) return;
  const query = find.state.query;
  const hasError = typeof find.state.error === "string" && find.state.error.length > 0;
  const searching = find.state.searching === true;
  renderFindBar(
    frame,
    rect,
    {
      id: "t3-thread-find",
      label: "Find in thread",
      query,
      countLabel: hasError
        ? "Search failed"
        : searching
          ? "Searching…"
          : query
            ? formatThreadFindCount(find.state.matchIndex, find.state.matches.length)
            : "",
      noResults: hasError || (!searching && find.state.matches.length === 0),
      navigationDisabled: find.state.matches.length === 0,
      onQueryChange: (value) => find.api.setQuery(value),
      onStep: (delta) => find.api.step(delta),
      onClose: () => find.api.close(frame),
    },
    styles,
  );
}

export function findNavigationDelta(key: Key, inputFocused: boolean, inputNavigationMode: boolean): 1 | -1 | null {
  if (key.ctrl || key.alt) return null;
  if (key.name === "f3") return key.shift ? -1 : 1;
  if (key.name === "enter" && key.shift) return -1;
  if (!inputFocused && key.name === "enter" && !key.shift) return 1;
  if ((!inputFocused || inputNavigationMode) && key.name === "char" && key.alone) {
    if (key.text === "n") return 1;
    if (key.text === "N") return -1;
  }
  return null;
}

function threadFindScope(id: string): boolean {
  if (id.startsWith("t3-thread-details")) return false;
  return (
    id.startsWith("composer") ||
    id.startsWith("t3-composer") ||
    id.startsWith("transcript") ||
    id.startsWith("t3-tool-cards") ||
    id.startsWith("t3-thread") ||
    id.startsWith("t3-feed-action") ||
    id.startsWith("t3-load-earlier") ||
    id.startsWith("t3-approval") ||
    id.startsWith("t3-user-input")
  );
}

export function installThreadFindKeys(frame: Frame, find: ThreadFindController, keybindings?: ResolvedKeybindingsConfig): void {
  // `chat.find` (Mod+F by default; rebinding it moves find-in-thread) is a capture scope of the thread
  // surface, so it reaches find before the composer or a feed widget treats the chord as its own.
  shortcuts.registerDrawn(
    frame,
    {
      "chat.find": () => {
        find.api.toggle(frame);
        return true;
      },
    },
    {
      capture: true,
      keybindings: () => effectiveTuiKeybindings(keybindings),
      when: () => threadFindScope(frame.focused) && !frame.layers.some((layer) => layer.modal),
    },
  );
  for (const focusable of frame.focusables) {
    if (!threadFindScope(focusable.id)) continue;
    const original = focusable.keys;
    const inputFocused = focusable.id === THREAD_FIND_INPUT_ID;
    focusable.keys = (key: Key) => {
      if (find.state.open && key.name === "escape") {
        find.api.close(frame);
        return true;
      }
      if (find.state.open) {
        const delta = findNavigationDelta(key, inputFocused, inputFocused && find.state.navigationId > 0);
        if (delta !== null) {
          find.api.step(delta);
          return true;
        }
      }
      return original(key);
    };
  }
}
