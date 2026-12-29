/**
 * Find over a terminal's screen and scrollback: web's `findMatches`/`revealMatch` (packages/terminal-ghostty
 * surface.ts) and the find state of `TerminalViewport` (ThreadTerminalDrawer.tsx), on the emulator's rows.
 * As on web, a match does not span a soft wrap, and the newest match, nearest the prompt, is first.
 */
import { clusterAt, clusterEnd, clusterWidth, type Key } from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import type { TerminalEmulator, TerminalScreenLine } from "./types.ts";

export interface TerminalFindMatch {
  readonly row: number;
  /** Which occurrence within the row. */
  readonly index: number;
}

export interface TerminalFind {
  /** The terminal being searched; null while the bar is closed. */
  emulator: TerminalEmulator | null;
  query: string;
  matches: readonly TerminalFindMatch[];
  active: number;
  /** The active match's row as it read when revealed: once it changes, there is nothing to highlight. */
  activeLine: string;
  /** The user has stepped since the query last changed, so `n`/`N` step too, as in thread find. */
  stepped: boolean;
  /** Rows of the terminal on screen, which may be fewer than the emulator's. */
  rows: number;
}

export function createTerminalFind(): TerminalFind {
  return { emulator: null, query: "", matches: [], active: -1, activeLine: "", stepped: false, rows: 0 };
}

/** Cmd never reaches a terminal program, so web's chord for other platforms is the chord everywhere. */
export function isTerminalFindKey(key: Key): boolean {
  return key.name === "char" && key.ctrl && key.shift && !key.alt && key.base === "f";
}

export function terminalLineText(line: TerminalScreenLine): string {
  return line.map((span) => span.text).join("");
}

export function findTerminalMatches(rows: readonly string[], query: string): TerminalFindMatch[] {
  const matches: TerminalFindMatch[] = [];
  rows.forEach((text, row) => {
    const count = T3Shared.ThreadSearchShared.findThreadSearchOccurrences(text, query).length;
    for (let index = 0; index < count; index += 1) matches.push({ row, index });
  });
  return matches;
}

/** The match a step goes to, searching from where `current` is, or was, in the new list. */
export function stepTerminalMatch(
  current: TerminalFindMatch | undefined,
  matches: readonly TerminalFindMatch[],
  forward: boolean,
): number {
  if (matches.length === 0) return -1;
  const at = current
    ? matches.findIndex((match) => match.row > current.row || (match.row === current.row && match.index >= current.index))
    : -1;
  const after = at === -1 ? matches.length : at;
  const exact = at !== -1 && matches[at]!.row === current?.row && matches[at]!.index === current.index;
  const next = forward ? (exact ? after + 1 : after) : after - 1;
  return (next + matches.length) % matches.length;
}

/** The cells of the row's `index`th occurrence: whole characters, so a wide one takes both of its columns. */
export function terminalMatchSpan(line: string, query: string, index: number): { column: number; text: string } | null {
  const lengths: number[] = [];
  const offset = T3Shared.ThreadSearchShared.findThreadSearchOccurrences(line, query, lengths)[index];
  if (offset === undefined) return null;
  const end = offset + lengths[index]!;
  let column = 0;
  let start = 0;
  let at = 0;
  while (at < line.length) {
    const cluster = clusterAt(line, at);
    const next = clusterEnd(cluster);
    if (next <= offset) {
      column += clusterWidth(cluster);
      start = next;
    }
    at = next;
    if (at >= end) break;
  }
  return { column, text: line.slice(start, at) };
}

/** Makes `active` the current match, scrolling it to the middle when it is off screen. */
function reveal(find: TerminalFind, rows: readonly string[], active: number): void {
  find.active = active;
  const emulator = find.emulator;
  const match = find.matches[active];
  find.activeLine = match ? (rows[match.row] ?? "") : "";
  if (!emulator || !match) return;
  const top = rows.length - emulator.rows - emulator.viewportOffset;
  const visible = Math.max(1, Math.min(emulator.rows, find.rows));
  if (match.row >= top && match.row < top + visible) return;
  emulator.scrollViewport(top - (match.row - Math.floor(visible / 2)));
}

export function setTerminalFindQuery(find: TerminalFind, query: string): void {
  if (!find.emulator) return;
  find.query = query.slice(0, 200);
  find.stepped = false;
  const rows = find.query ? find.emulator.history() : [];
  find.matches = findTerminalMatches(rows, find.query);
  reveal(find, rows, find.matches.length - 1);
}

/** Output since the last step can add or move matches, so this searches again. */
export function stepTerminalFind(find: TerminalFind, forward: boolean): void {
  if (!find.emulator || !find.query) return;
  const current = find.matches[find.active];
  const rows = find.emulator.history();
  find.matches = findTerminalMatches(rows, find.query);
  find.stepped = true;
  reveal(find, rows, stepTerminalMatch(current, find.matches, forward));
}

export function openTerminalFind(find: TerminalFind, emulator: TerminalEmulator): void {
  if (find.emulator === emulator) return;
  closeTerminalFind(find);
  find.emulator = emulator;
}

export function closeTerminalFind(find: TerminalFind): void {
  Object.assign(find, createTerminalFind(), { rows: find.rows });
}
