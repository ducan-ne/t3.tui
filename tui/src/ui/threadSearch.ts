import {
  center,
  definePrimitive,
  drawBox,
  drawMatches,
  type Frame,
  Input,
  type Key,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import {
  T3Shared,
  T3State,
  type EnvironmentId,
  type OrchestrationV2SearchThreadsInput,
  type OrchestrationV2SearchThreadsResult,
  type ProjectId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";

export type ThreadSearchRow = T3State.ThreadSearchState.ThreadSearchShell & {
  readonly projectId?: ProjectId | string;
  readonly projectTitle?: string | null;
  readonly environmentLabel?: string | null;
};
export type EnvironmentThreadSearchMatch = T3State.ThreadSearchState.EnvironmentThreadSearchMatch;
export type ShownOrder = T3State.ThreadSearchState.ShownOrder;

export interface ThreadSearchResultEntry {
  readonly key: string;
  readonly thread: ThreadSearchRow;
  readonly kind: "title" | "message";
  readonly score: number;
  readonly ranges: Array<T3Shared.PaletteSearch.SearchRange>;
  readonly message?: EnvironmentThreadSearchMatch;
}

export interface ThreadSearchView {
  readonly query: string;
  readonly entries: readonly ThreadSearchResultEntry[];
  readonly highlightedIndex: number;
  readonly isPending: boolean;
  readonly failed: boolean;
  readonly serverQuery: string;
}

export interface ThreadSearchController {
  readonly inputAtom: Atom.Atom<{
    readonly open: boolean;
    readonly query: string;
    readonly debouncedQuery: string;
    readonly threads: readonly ThreadSearchRow[];
  }>;
  open(frame?: Frame): void;
  close(frame?: Frame): void;
  setQuery(query: string): void;
  flushQuery(): void;
  setThreads(threads: readonly ThreadSearchRow[]): void;
  move(delta: number): boolean;
  setHighlightedIndex(index: number): void;
  results(): ThreadSearchView;
  selectHighlighted(): boolean;
  select(index: number): boolean;
  dispose(): void;
}

const EMPTY_SERVER_RESULTS: T3State.ThreadSearchState.ThreadSearchResultsState = {
  matches: [],
  isLoading: false,
  failed: false,
  rows: [],
};
const EMPTY_VISIBLE: T3State.ThreadSearchState.SettledThreadSearch = { query: "", matches: [] };

function rowKey(thread: ThreadSearchRow): string {
  return T3State.ThreadSearchState.threadSearchMatchKey({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
}

function rowSubject(thread: ThreadSearchRow) {
  return T3State.ThreadSearchState.threadSearchSubject(
    thread,
    thread.projectTitle ?? null,
    thread.environmentLabel ?? null,
  );
}

interface ThreadSearchInputState {
  readonly open: boolean;
  readonly query: string;
  readonly debouncedQuery: string;
  readonly threads: readonly ThreadSearchRow[];
}

export interface CreateThreadSearchControllerOptions<E> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly environmentIds: readonly EnvironmentId[];
  readonly getSearchAtom: (
    environmentId: EnvironmentId,
    input: OrchestrationV2SearchThreadsInput,
  ) => Atom.Atom<AsyncResult.AsyncResult<OrchestrationV2SearchThreadsResult, E>>;
  readonly initialThreads?: readonly ThreadSearchRow[];
  readonly scopeAtom?: Atom.Atom<T3State.ThreadSearchState.ThreadSearchScope>;
  readonly debounceMs?: number;
  readonly limit?: number;
  readonly now?: () => number;
  /** The open thread's key: a message match in it never leads the list. */
  readonly openThreadKey?: () => string | null;
  readonly onOpenThread?: (target: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly projectId?: ProjectId | string;
  }, entry: ThreadSearchResultEntry) => void;
  readonly onChange?: () => void;
}

export function createThreadSearchController<E>(
  options: CreateThreadSearchControllerOptions<E>,
): ThreadSearchController {
  const registry = options.registry;
  const limit = options.limit ?? 20;
  const now = options.now ?? Date.now;
  const inputAtom = Atom.make<ThreadSearchInputState>({
    open: false,
    query: "",
    debouncedQuery: "",
    threads: options.initialThreads ?? [],
  }).pipe(Atom.keepAlive, Atom.withLabel("tui:thread-search:input"));
  const highlightAtom = Atom.make(0).pipe(Atom.withLabel("tui:thread-search:highlight"));
  const search = T3State.ThreadSearchState.createThreadSearchResultsAtomFamily({
    getSearchAtom: options.getSearchAtom,
    labelPrefix: "tui:thread-search",
  });
  const serverResultsAtom = Atom.make((get): T3State.ThreadSearchState.ThreadSearchResultsState => {
    const query = T3Shared.StringShared.normalizeThreadSearchQuery(get(inputAtom).debouncedQuery);
    if (
      options.environmentIds.length === 0 ||
      query.length < 2 ||
      T3Shared.PaletteSearch.messageSearchTokens(query).long.length === 0
    ) {
      return EMPTY_SERVER_RESULTS;
    }
    const scope = options.scopeAtom === undefined ? {} : get(options.scopeAtom);
    return get(
      search.results(
        T3State.ThreadSearchState.makeThreadSearchKey(options.environmentIds, query, scope),
      ),
    );
  }).pipe(Atom.withLabel("tui:thread-search:server-results"));

  const cache: {
    visible: T3State.ThreadSearchState.SettledThreadSearch;
    shownOrder: ShownOrder | null;
  } = { visible: EMPTY_VISIBLE, shownOrder: null };

  function visibleServerSearch(): T3State.ThreadSearchState.SettledThreadSearch {
    const query = T3Shared.StringShared.normalizeThreadSearchQuery(registry.get(inputAtom).debouncedQuery);
    const eligible =
      options.environmentIds.length > 0 &&
      query.length >= 2 &&
      T3Shared.PaletteSearch.messageSearchTokens(query).long.length > 0;
    if (!eligible) {
      cache.visible = EMPTY_VISIBLE;
      cache.shownOrder = null;
      return EMPTY_VISIBLE;
    }
    const result = registry.get(serverResultsAtom);
    const ready =
      !result.isLoading || result.matches.length > 0 ? { query, matches: result.matches } : null;
    const visible = T3State.ThreadSearchState.visibleThreadSearch(query, ready, cache.visible);
    cache.visible = visible;
    return visible;
  }

  function results(): ThreadSearchView {
    const input = registry.get(inputAtom);
    const query = T3Shared.StringShared.normalizeThreadSearchQuery(input.query);
    const normalized = T3Shared.PaletteSearch.foldSearchQuery(query);
    const visible = visibleServerSearch();
    const threads = input.threads;
    const serverResult = registry.get(serverResultsAtom);
    const subjectByKey = new Map(threads.map((thread) => [rowKey(thread), rowSubject(thread)] as const));
    const rankedMessages = T3Shared.PaletteSearch.rankMessageMatches(
      visible.matches,
      (match) => subjectByKey.get(T3State.ThreadSearchState.threadSearchMatchKey(match)),
      T3Shared.PaletteSearch.foldSearchQuery(visible.query),
      now(),
      { picks: false },
    );
    const orderedKeys = rankedMessages.map((match) =>
      T3State.ThreadSearchState.threadSearchMatchKey(match),
    );
    const messageByKey = new Map(
      rankedMessages.map((match) => [T3State.ThreadSearchState.threadSearchMatchKey(match), match] as const),
    );
    const order = T3State.ThreadSearchState.nextShownOrder(
      cache.shownOrder,
      visible.query,
      orderedKeys,
      Number.POSITIVE_INFINITY,
      {
        canLead: (key) =>
          T3State.ThreadListState.canLeadThreadList({
            match: messageByKey.get(key),
            subject: subjectByKey.get(key),
            openThreadKey: options.openThreadKey?.() ?? null,
            query: visible.query,
            now: now(),
          }),
      },
    );
    cache.shownOrder = order;

    const titleRanked = normalized.length === 0
      ? []
      : T3Shared.PaletteSearch.rankSearchItems(threads, (thread, scoreOptions) =>
          T3Shared.PaletteSearch.scoreThreadSearch(normalized, rowSubject(thread), now(), {
            ...scoreOptions,
            picks: false,
          }),
        );
    const entries: ThreadSearchResultEntry[] = [];
    const listed = new Set<string>();
    for (const { item, match } of titleRanked) {
      const key = rowKey(item);
      listed.add(key);
      entries.push({ key, thread: item, kind: "title", score: match.score, ranges: [...match.ranges] });
    }
    const threadByKey = new Map(threads.map((thread) => [rowKey(thread), thread] as const));
    for (const key of order.keys) {
      if (listed.has(key)) continue;
      const thread = threadByKey.get(key);
      const message = messageByKey.get(key);
      if (thread === undefined || message === undefined) continue;
      entries.push({ key, thread, kind: "message", score: message.quality ?? 1, ranges: [], message });
    }
    // Web's `searchThreadList`: the leading message match goes above the threads matched only by project or machine name.
    const leadKey = T3State.ThreadSearchState.leadFor(order, input.query);
    const leadThread = leadKey === null ? undefined : threadByKey.get(leadKey);
    const leadMessage = leadKey === null ? undefined : messageByKey.get(leadKey);
    let ordered: ReadonlyArray<ThreadSearchResultEntry> = entries;
    if (leadKey !== null && leadThread !== undefined && leadMessage !== undefined) {
      const lead: ThreadSearchResultEntry = { key: leadKey, thread: leadThread, kind: "message", score: leadMessage.quality ?? 1, ranges: [], message: leadMessage };
      const byName = new Set(titleRanked.flatMap(({ item, match }) => (match.contextOnly ? [rowKey(item)] : [])));
      const rows = entries.map((entry) => (entry.key === leadKey ? lead : entry));
      const moved = T3State.ThreadSearchState.insertLead(
        rows,
        rows.find((entry) => entry.key === leadKey) ?? lead,
        (entry) => byName.has(entry.key),
      );
      if (moved !== rows) ordered = moved;
    }
    const limited = ordered.slice(0, limit);
    const highlight = Math.max(0, Math.min(registry.get(highlightAtom), Math.max(0, limited.length - 1)));
    if (highlight !== registry.get(highlightAtom)) registry.set(highlightAtom, highlight);
    return {
      query,
      entries: limited,
      highlightedIndex: highlight,
      isPending:
        input.query !== input.debouncedQuery ||
        (visible.query !== "" && serverResult.isLoading),
      failed: serverResult.failed,
      serverQuery: visible.query,
    };
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const publishQuery = (query: string) => {
    registry.update(inputAtom, (state) => ({ ...state, debouncedQuery: T3Shared.StringShared.normalizeThreadSearchQuery(query) }));
  };
  const unsubscribe = registry.subscribe(serverResultsAtom, () => {
    options.onChange?.();
  });

  return {
    inputAtom,
    open(frame) {
      registry.update(inputAtom, (state) => ({ ...state, open: true }));
      if (frame) frame.focused = "t3-thread-search/field";
    },
    close(frame) {
      registry.update(inputAtom, (state) => ({ ...state, open: false }));
      if (frame) frame.focused = "t3-composer/field";
    },
    setQuery(query) {
      registry.update(inputAtom, (state) => ({ ...state, query }));
      registry.set(highlightAtom, 0);
      cache.shownOrder = null;
      if (timer !== null) clearTimeout(timer);
      const debounceMs = options.debounceMs ?? 0;
      if (debounceMs <= 0) publishQuery(query);
      else timer = setTimeout(() => publishQuery(registry.get(inputAtom).query), debounceMs);
    },
    flushQuery() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      publishQuery(registry.get(inputAtom).query);
    },
    setThreads(threads) {
      registry.update(inputAtom, (state) => ({ ...state, threads }));
    },
    move(delta) {
      const view = results();
      if (view.entries.length === 0) return false;
      const next = (view.highlightedIndex + delta + view.entries.length) % view.entries.length;
      registry.set(highlightAtom, next);
      return true;
    },
    setHighlightedIndex(index) {
      registry.set(highlightAtom, Math.max(0, Math.trunc(index)));
    },
    results,
    selectHighlighted() {
      const view = results();
      const entry = view.entries[view.highlightedIndex];
      if (entry === undefined) return false;
      options.onOpenThread?.(
        {
          environmentId: entry.thread.environmentId,
          threadId: entry.thread.id,
          ...(entry.thread.projectId === undefined ? {} : { projectId: entry.thread.projectId }),
        },
        entry,
      );
      return true;
    },
    select(index) {
      const view = results();
      if (index < 0 || index >= view.entries.length) return false;
      registry.set(highlightAtom, index);
      return this.selectHighlighted();
    },
    dispose() {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    },
  };
}

interface SearchTrapProps extends RootProps {
  readonly controller: ThreadSearchController;
  readonly close: () => void;
}

const ThreadSearchKeys = definePrimitive({
  name: "t3-thread-search-keys",
  state: (_context: PrimitiveContext<SearchTrapProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      trap: true,
      mouse: (key, part) => {
        const action = key.mouse?.action;
        if (action !== "scroll-up" && action !== "scroll-down") return false;
        return part.props.controller.move(action === "scroll-up" ? -1 : 1);
      },
      keys: (key: Key, part) => {
        const controller = part.props.controller;
        if (key.name === "escape" && key.alone) {
          part.props.close();
          return true;
        }
        if (key.name === "up" && key.alone) return controller.move(-1);
        if (key.name === "down" && key.alone) return controller.move(1);
        if (key.name === "enter" && key.alone) return controller.selectHighlighted();
        return false;
      },
    });
    return { Root, Trap };
  },
});

interface SearchHitProps extends RootProps {
  readonly onPress: () => void;
}

const ThreadSearchHit = definePrimitive({
  name: "t3-thread-search-hit",
  state: (_context: PrimitiveContext<SearchHitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", {
      focusable: true,
      press: (part) => {
        part.props.onPress();
      },
    });
    return { Root, Area };
  },
});

const threadSearchOffsets = new WeakMap<Frame, number>();

function pointInside(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function searchEntryRows(entry: ThreadSearchResultEntry): number {
  return entry.kind === "message" ? 2 : 1;
}

function searchWindowStart(
  entries: readonly ThreadSearchResultEntry[],
  highlightedIndex: number,
  rowsAvailable: number,
  previousOffset: number,
): number {
  const maxOffset = Math.max(0, entries.length - 1);
  let offset = Math.max(0, Math.min(maxOffset, previousOffset));
  const highlighted = Math.max(0, Math.min(Math.max(0, entries.length - 1), highlightedIndex));
  if (highlighted < offset) offset = highlighted;
  while (offset < highlighted) {
    let rows = 0;
    for (let index = offset; index <= highlighted; index += 1) {
      rows += searchEntryRows(entries[index] ?? entries[0] as never);
    }
    if (rows <= rowsAvailable) break;
    offset += 1;
  }
  return offset;
}

export function threadSearchOverlayRect(frameRect: Rect): Rect {
  const columns = Math.max(28, Math.min(78, frameRect.columns - 4));
  const rows = Math.max(9, Math.min(20, frameRect.rows - 4));
  return center(frameRect, columns, rows);
}

export function renderThreadSearch(
  frame: Frame,
  rect: Rect,
  controller: ThreadSearchController,
  styles: T3Styles,
  options: { readonly close?: () => void } = {},
): void {
  const state = controller.results();
  if (rect.columns < 12 || rect.rows < 5) return;
  const close = options.close ?? (() => controller.close(frame));
  renderOverlayBackdrop(frame, "t3-thread-search-backdrop", () => {
    if (!pointInside(frame, rect)) close();
  }, {
    label: "Dismiss thread search",
    onKey: (key) => {
      if (key.name !== "escape" || !key.alone) return false;
      close();
      return true;
    },
  });
  paint(frame, rect, styles.modalFrame);
  const body = drawBox(frame.cells, rect, {
    border: "rounded",
    style: styles.surfaces.modal.border,
    title: "Search threads",
    titleStyle: styles.surfaces.modal.bold,
  });
  if (body.rows <= 0) return;
  ThreadSearchKeys.Root(frame, { id: "t3-thread-search-key-trap", controller, close }, (trap) =>
    ThreadSearchKeys.Trap(trap, rect, () => {
      text(frame, body.x, body.y, "❯", styles.surfaces.modal.accent, body);
      Input.Root(
        frame,
        {
          id: "t3-thread-search",
          label: "Search threads",
          value: state.query,
          placeholder: "Search titles and messages…",
          onValueChange: (value) => controller.setQuery(value),
          onSubmit: () => controller.selectHighlighted(),
        },
        (input) =>
          Input.Field(input, {
            x: body.x + 2,
            y: body.y,
            columns: Math.max(1, body.columns - 2),
            rows: 1,
          }),
      );
      if (body.rows < 3) return;
      text(frame, body.x, body.y + 1, "─".repeat(body.columns), styles.surfaces.modal.rule, body);
      const list = { x: body.x, y: body.y + 2, columns: body.columns, rows: body.rows - 2 };
      if (state.entries.length === 0) {
        const empty = state.isPending
          ? "Searching thread messages…"
          : state.query.length === 0
            ? "Type to search every thread."
            : state.failed
              ? "Couldn't search thread messages"
              : "No threads found";
        text(frame, list.x + 1, list.y, empty, styles.surfaces.modal.muted, list);
      } else {
        const totalRows = state.entries.reduce((sum, entry) => sum + searchEntryRows(entry), 0);
        const scrollable = totalRows > list.rows;
        const listColumns = scrollable ? Math.max(1, list.columns - 1) : list.columns;
        const offset = searchWindowStart(state.entries, state.highlightedIndex, list.rows, threadSearchOffsets.get(frame) ?? 0);
        threadSearchOffsets.set(frame, offset);
        let y = list.y;
        const bottom = list.y + list.rows;
        for (let index = offset; index < state.entries.length && y < bottom; index += 1) {
          const entry = state.entries[index];
          if (!entry) continue;
          const selected = index === state.highlightedIndex;
          const rowRows = searchEntryRows(entry);
          const rowRect = { x: list.x, y, columns: listColumns, rows: Math.min(rowRows, bottom - y) };
          ThreadSearchHit.Root(
            frame,
            { id: `t3-thread-search-hit-${index}`, onPress: () => controller.select(index) },
            (hit) =>
              ThreadSearchHit.Area(hit, rowRect, null, { value: String(index), label: entry.thread.title }),
          );
          if (selected) paint(frame, rowRect, styles.popoverSelected);
          const rowStyle = selected ? styles.popoverSelected : styles.surfaces.modal.text;
          const title = truncate(entry.thread.title, Math.max(0, listColumns - 3));
          drawMatches(frame, list.x + 1, y, title, state.query, rowStyle, list, selected ? styles.surfaces.popoverSelected.match : styles.surfaces.modal.match);
          const meta = [entry.thread.projectTitle, entry.thread.branch]
            .filter((value): value is string => typeof value === "string" && value.length > 0)
            .join(" · ");
          const metaWidth = Math.max(0, listColumns - widthOf(title) - 4);
          if (meta && metaWidth > 4) {
            text(frame, list.x + widthOf(title) + 2, y, truncate(meta, metaWidth), selected ? rowStyle : styles.surfaces.modal.muted, list);
          }
          if (entry.kind === "message" && y + 1 < bottom) {
            const snippet = `  ${entry.message?.snippet ?? ""}`;
            drawMatches(
              frame,
              list.x + 3,
              y + 1,
              truncate(snippet, Math.max(0, listColumns - 5)),
              state.query,
              selected ? rowStyle : styles.surfaces.modal.muted,
              list,
              selected ? styles.surfaces.popoverSelected.match : styles.surfaces.modal.match,
            );
          }
          y += rowRows;
        }
        if (scrollable) {
          const barX = list.x + list.columns - 1;
          const thumbRows = Math.max(1, Math.floor((list.rows / totalRows) * list.rows));
          const maxOffset = Math.max(1, totalRows - list.rows);
          const usedRows = state.entries.slice(0, offset).reduce((sum, entry) => sum + searchEntryRows(entry), 0);
          const thumbTop = list.y + Math.min(list.rows - thumbRows, Math.floor((usedRows / maxOffset) * (list.rows - thumbRows)));
          for (let row = 0; row < list.rows; row += 1) {
            const yy = list.y + row;
            text(frame, barX, yy, yy >= thumbTop && yy < thumbTop + thumbRows ? "█" : "░", styles.surfaces.modal.subtle, list);
          }
        }
        if (state.isPending && bottom - 1 >= list.y) {
          text(frame, list.x + 1, bottom - 1, "…", styles.surfaces.modal.muted, list);
        }
      }
      renderOverlayCloseButton(
        frame,
        { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 },
        "t3-thread-search-close",
        close,
        { textStyle: styles.surfaces.modal.muted, label: "Close thread search" },
      );
    }),
  );
}

export function renderThreadSearchIfOpen(
  frame: Frame,
  rect: Rect,
  controller: ThreadSearchController,
  registry: AtomRegistry.AtomRegistry,
  styles: T3Styles,
  options: { readonly close?: () => void } = {},
): void {
  if (!registry.get(controller.inputAtom).open) return;
  renderThreadSearch(frame, rect, controller, styles, options);
}
