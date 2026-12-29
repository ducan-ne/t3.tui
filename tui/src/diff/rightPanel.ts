import {
  controllable,
  definePrimitive,
  drawBox,
  drawLines,
  paint,
  scrollIntoView,
  text,
  truncate,
  wheelOffset,
  widthOf,
  type ChangeDetails,
  type Controllable,
  type Frame,
  type Key,
  type Line,
  type Part,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";
import { T3WorkLog } from "../t3-bridge/index.ts";
import type {
  DiffFileEntry,
  RenderMarkdownLines,
  SyntaxHighlighter,
  T3ThreadCheckpointSummary,
  TuiAppActions,
  TuiAppState,
} from "../ui/types.ts";
import {
  createAdaptiveDiffStyles,
  inferAdaptiveDiffColorMode,
  resolveAdaptiveDiffPalette,
  type AdaptiveDiffColorMode,
  type AdaptiveDiffFileBadge,
  type AdaptiveDiffStyles,
  type DiffColorScheme,
} from "./adaptiveDiffColors.ts";
import { resolveT3ThemeMode } from "../platform/terminalTheme.ts";
import { createT3Styles } from "../ui/theme.ts";
import { renderOverlayBackdrop } from "../ui/overlayBackdrop.ts";
import { DiffView, filterWhitespaceFromParsedDiff } from "./diffView.ts";
import {
  contentFromMap,
  createFileViewerState,
  drawFileViewer,
  fileViewerLineCount,
  handleFileViewerKey,
  mediaKindForPath,
  readWorkspaceFile,
  type FileContentMap,
  type FileViewerContent,
  type FileViewerState,
} from "./fileViewer.ts";
import { uiIcons } from "../ui/icons.ts";
import { drawFileIcon, fileIconGlyph } from "../ui/graphics/fileIcons.ts";
import { parseDiffFileEntries, type ParsedDiffFile, type ParsedDiffHunk } from "./parser.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelSurfaceTitle,
  rightPanelThreadKeyFor,
  type RightPanelDockMode,
  type DiffScope,
  type RightPanelStore,
  type RightPanelSurface,
} from "../state/rightPanelStore.ts";
import {
  issueEntriesOfState,
  pullRequestEntriesOfState,
  workflowEntriesOfState,
  type WorkspaceIssueEntry,
  type WorkspacePullRequestEntry,
  type WorkspaceWorkflowEntry,
} from "../state/workspaceProjection.ts";

export type RightPanelTab = "diff" | "files" | "checkpoints" | (string & {});

export interface RightPanelRenderOptions {
  readonly highlighter?: SyntaxHighlighter;
  readonly preferredFilePath?: string;
  readonly colorMode?: AdaptiveDiffColorMode;
  readonly id?: string;
  readonly activeTab?: RightPanelTab;
  readonly defaultActiveTab?: RightPanelTab;
  readonly onActiveTabChange?: (tab: RightPanelTab, details: ChangeDetails) => void;
  readonly rightPanelStore?: RightPanelStore;
  readonly fileContents?: FileContentMap;
  readonly readFile?: (relativePath: string, state: TuiAppState) => string | FileViewerContent | null | undefined;
  readonly renderTerminal?: (frame: Frame, rect: Rect, terminalId: string, state: TuiAppState) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onOpenFile?: (path: string, line?: number, endLine?: number) => void;
  readonly renderMarkdownLines?: RenderMarkdownLines;
}

export interface RightPanelProps extends RootProps {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly highlighter?: SyntaxHighlighter;
  readonly preferredFilePath?: string;
  readonly colorMode?: AdaptiveDiffColorMode;
  readonly activeTab?: RightPanelTab;
  readonly defaultActiveTab?: RightPanelTab;
  readonly onActiveTabChange?: (tab: RightPanelTab, details: ChangeDetails) => void;
  readonly rightPanelStore?: RightPanelStore;
  readonly fileContents?: FileContentMap;
  readonly readFile?: (relativePath: string, state: TuiAppState) => string | FileViewerContent | null | undefined;
  readonly renderTerminal?: (frame: Frame, rect: Rect, terminalId: string, state: TuiAppState) => void;
  readonly onOpenExternalUrl?: (url: string) => void;
  readonly onOpenFile?: (path: string, line?: number, endLine?: number) => void;
  readonly renderMarkdownLines?: RenderMarkdownLines;
}

export interface RightPanelState {
  readonly activeTab: Controllable<RightPanelTab>;
  selectedFilePath: string | null;
  lastPreferredFilePath?: string;
  selectorOpen: boolean;
  selectorOffset: number;
  fileFilterActive: boolean;
  fileFilterQuery: string;
  fileCursor: number;
  fileOffset: number;
  fileRowsVisible: number;
  diffOffset: number;
  diffRowsVisible: number;
  diffMaxOffset: number;
  diffHunkHeaders: readonly { readonly row: number; readonly hunkIndex: number }[];
  lastFocusId?: string;
  focusGeneration: number;
  suppressedFocusId?: string;
  diffKeysActive: boolean;
  checkpointCursor: number;
  checkpointOffset: number;
  checkpointRowsVisible: number;
  expandedCheckpointRunId: string | null;
  consumedCheckpointFocusKey: string;
  readonly panelStore: RightPanelStore;
  panelThreadKey: string;
  fileViewerState: FileViewerState;
  addMenuOpen: boolean;
  addMenuCursor: number;
  addMenuOffset: number;
  addMenuRowsVisible: number;
  tabContextMenuSurfaceId: string | null;
  tabContextMenuCursor: number;
  tabContextMenuOffset: number;
  tabContextMenuRowsVisible: number;
  diffWordWrap: boolean;
  diffIgnoreWhitespace: boolean;
  diffHideTests: boolean;
  diffCollapsed: boolean;
  collapsedDirs: Set<string>;
  prSubTab: "summary" | "checks" | "timeline" | "files";
  prScrollOffset: number;
  issueScrollOffset: number;
  threadScrollOffset: number;
}

export type RightPanelFileRow =
  | { readonly kind: "header"; readonly label: string }
  | { readonly kind: "changed"; readonly file: DiffFileEntry }
  | { readonly kind: "workspace"; readonly path: string }
  | {
      readonly kind: "folder";
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly expanded: boolean;
      readonly childCount: number;
    }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly diffFile?: DiffFileEntry;
    };

export type RightPanelCheckpointFile = T3ThreadCheckpointSummary["files"][number];

export type RightPanelCheckpointRow =
  | { readonly kind: "checkpoint"; readonly summary: T3ThreadCheckpointSummary }
  | { readonly kind: "checkpoint-actions"; readonly summary: T3ThreadCheckpointSummary }
  | {
      readonly kind: "checkpoint-file";
      readonly summary: T3ThreadCheckpointSummary;
      readonly file: RightPanelCheckpointFile;
    }
  | { readonly kind: "info"; readonly label: string };

export type RightPanelPart = Part<RightPanelState, RightPanelApi, RightPanelProps>;

export interface RightPanelApi {
  readonly tabs: () => readonly RightPanelTab[];
  readonly activeTab: () => RightPanelTab;
  readonly selectTab: (tab: RightPanelTab, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly cycleTab: (delta: number, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly diffFiles: () => readonly DiffFileEntry[];
  readonly orderedFiles: () => readonly DiffFileEntry[];
  readonly orderedCheckpoints: () => readonly T3ThreadCheckpointSummary[];
  readonly diffTotals: () => { readonly additions: number; readonly deletions: number };
  readonly selectedFile: () => DiffFileEntry | null;
  readonly selectedFileIndex: () => number;
  readonly selectDiffFile: (path: string, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly openFileInDiff: (path: string, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly toggleDiffLayout: () => void;
  readonly openDiffModal: () => void;
  readonly fileRows: () => readonly RightPanelFileRow[];
  readonly checkpointRows: () => readonly RightPanelCheckpointRow[];
  readonly activateFileRowValue: (value: string, key: Key | null, part: RightPanelPart) => boolean;
  readonly activateCheckpointRowValue: (value: string, key: Key | null, part: RightPanelPart) => boolean;
  readonly surfaces: () => readonly RightPanelSurface[];
  readonly activeSurface: () => RightPanelSurface | null;
  readonly threadKey: () => string;
  readonly openWorkspaceFile: (path: string, line?: number | null, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly openSurfaceKind: (kind: RightPanelSurface["kind"], key?: Key | null, part?: RightPanelPart) => boolean;
  readonly closeSurface: (surfaceId: string, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly closeActiveSurface: (key?: Key | null, part?: RightPanelPart) => boolean;
  readonly moveTab: (surfaceId: string, direction: "left" | "right", key?: Key | null, part?: RightPanelPart) => boolean;
  readonly reopenLastClosedTab: (key?: Key | null, part?: RightPanelPart) => boolean;
  readonly cycleDockMode: () => RightPanelDockMode;
  readonly toggleAddMenu: (open?: boolean, part?: RightPanelPart) => void;
  readonly activateAddMenuItem: (value: string, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly openTabContextMenu: (surfaceId: string, part?: RightPanelPart) => void;
  readonly handleGlobalKey: (key: Key, part: RightPanelPart) => boolean;
  readonly handleTabBarKey: (key: Key, part: RightPanelPart) => boolean;
  readonly handleBodyKey: (key: Key, part: RightPanelPart) => boolean;
}

const ADD_MENU_ITEMS: readonly { readonly kind: RightPanelSurface["kind"]; readonly label: string; readonly shortcut: string }[] = [
  { kind: "diff", label: "Diff", shortcut: "D" },
  { kind: "files", label: "Files", shortcut: "F" },
  { kind: "checkpoints", label: "Turns", shortcut: "L" },
  { kind: "terminal", label: "Terminal", shortcut: "T" },
  { kind: "pull-request", label: "Pull Requests", shortcut: "P" },
  { kind: "issue", label: "Issues", shortcut: "I" },
  { kind: "thread", label: "Side Chat", shortcut: "S" },
  { kind: "workflow-run", label: "Workflows", shortcut: "W" },
];
const orderedFileCache = new WeakMap<readonly DiffFileEntry[], readonly DiffFileEntry[]>();

function patchChangeLines(patch: string, prefix: "+" | "-"): string[] {
  const lines: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    if (prefix === "+" && line.startsWith("+++")) continue;
    if (prefix === "-" && line.startsWith("---")) continue;
    lines.push(line.slice(1));
  }
  return lines;
}

export function orderRightPanelDiffFiles(files: readonly DiffFileEntry[]): readonly DiffFileEntry[] {
  if (files.length < 2) return files;
  const cached = orderedFileCache.get(files);
  if (cached) return cached;
  const orderable = files.map((file) => ({
    ...file,
    additionLines: patchChangeLines(file.patch, "+"),
    deletionLines: patchChangeLines(file.patch, "-"),
  }));
  const ordered = T3WorkLog.DiffFileOrder.orderDiffFilesForReview(orderable, (file) => file.path);
  orderedFileCache.set(files, ordered);
  return ordered;
}

export function diffFileBadge(file: Pick<DiffFileEntry, "path" | "oldPath" | "patch">): AdaptiveDiffFileBadge {
  if ((file.oldPath !== undefined && file.oldPath !== file.path) || /^rename (?:from|to):/m.test(file.patch)) return "R";
  if (/^new file mode:/m.test(file.patch) || /^--- \/dev\/null$/m.test(file.patch)) return "A";
  if (/^deleted file mode:/m.test(file.patch) || /^\+\+\+ \/dev\/null$/m.test(file.patch)) return "D";
  return "M";
}

function checkpointFileBadge(kind: string): AdaptiveDiffFileBadge {
  const normalized = kind.trim().toLowerCase();
  if (normalized.startsWith("add") || normalized.startsWith("new") || normalized === "a") return "A";
  if (normalized.startsWith("del") || normalized === "d") return "D";
  if (normalized.startsWith("ren") || normalized === "r") return "R";
  return "M";
}

function encodeValue(value: string): string {
  return encodeURIComponent(value);
}

function decodeValue(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function diffSelectorValue(path: string): string {
  return `diff-selector:${encodeValue(path)}`;
}

function changedFileValue(path: string): string {
  return `changed-file:${encodeValue(path)}`;
}

function workspaceFileValue(path: string): string {
  return `workspace-file:${encodeValue(path)}`;
}

function checkpointValue(runId: string): string {
  return `checkpoint:${encodeValue(runId)}`;
}

function checkpointFileValue(runId: string, path: string): string {
  return `checkpoint-file:${encodeValue(runId)}:${encodeValue(path)}`;
}

function encodedPayload(value: string, prefix: string): string {
  return decodeValue(value.slice(prefix.length));
}

function characterOf(key: Key): string {
  return (key.text || key.base).toLowerCase();
}

function checkpointTotals(summary: T3ThreadCheckpointSummary): {
  readonly count: number;
  readonly additions: number;
  readonly deletions: number;
} {
  if (summary.filesTotal) return summary.filesTotal;
  return summary.files.reduce(
    (total, file) => ({
      count: total.count + 1,
      additions: total.additions + file.additions,
      deletions: total.deletions + file.deletions,
    }),
    { count: 0, additions: 0, deletions: 0 },
  );
}

function selectableFileRow(row: RightPanelFileRow | undefined): boolean {
  return row?.kind === "changed" || row?.kind === "workspace" || row?.kind === "folder" || row?.kind === "file";
}

function selectableCheckpointRow(row: RightPanelCheckpointRow | undefined): boolean {
  return row?.kind === "checkpoint" || row?.kind === "checkpoint-file";
}

function moveCursor(
  rows: readonly unknown[],
  current: number,
  delta: number,
  selectable: (row: never) => boolean,
): number {
  const indexes: number[] = [];
  rows.forEach((row, index) => {
    if (selectable(row as never)) indexes.push(index);
  });
  if (indexes.length === 0) return 0;
  const position = indexes.indexOf(current);
  const nextPosition = Math.max(0, Math.min(indexes.length - 1, (position < 0 ? 0 : position) + delta));
  return indexes[nextPosition] ?? indexes[0] ?? 0;
}

function boundaryCursor(
  rows: readonly unknown[],
  end: boolean,
  selectable: (row: never) => boolean,
): number {
  if (end) {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (selectable(rows[index] as never)) return index;
    }
    return 0;
  }
  for (let index = 0; index < rows.length; index += 1) {
    if (selectable(rows[index] as never)) return index;
  }
  return 0;
}

function normalizeCursor(
  rows: readonly unknown[],
  current: number,
  selectable: (row: never) => boolean,
): number {
  if (rows.length === 0) return 0;
  const clamped = Math.max(0, Math.min(rows.length - 1, current));
  if (selectable(rows[clamped] as never)) return clamped;
  for (let index = clamped; index < rows.length; index += 1) {
    if (selectable(rows[index] as never)) return index;
  }
  for (let index = clamped - 1; index >= 0; index -= 1) {
    if (selectable(rows[index] as never)) return index;
  }
  return clamped;
}

function statWidth(additions: number, deletions: number): number {
  return widthOf(`+${additions}`) + 1 + widthOf(`-${deletions}`);
}

function drawStatPair(
  frame: Frame,
  rect: Rect,
  y: number,
  additions: number,
  deletions: number,
  styles: AdaptiveDiffStyles,
  selected = false,
): void {
  const addText = `+${additions}`;
  const delText = `-${deletions}`;
  const width = statWidth(additions, deletions);
  if (width + 1 >= rect.columns) return;
  const start = rect.x + rect.columns - width - 1;
  const addStyle = selected ? styles.selected : styles.addition;
  const delStyle = selected ? styles.selected : styles.deletion;
  const afterAdd = text(frame, start, y, addText, addStyle, rect);
  text(frame, afterAdd + 1, y, delText, delStyle, rect);
}

function drawChangedFileRow(
  part: RightPanelPart,
  file: DiffFileEntry,
  selected: boolean,
  styles: AdaptiveDiffStyles,
): void {
  const { frame, rect } = part;
  if (rect.columns <= 0 || rect.rows <= 0) return;
  paint(frame, rect, selected ? styles.selected : styles.background);
  const badge = diffFileBadge(file);
  const stats = statWidth(file.additions, file.deletions);
  const pathX = rect.x + 3;
  const pathWidth = Math.max(0, rect.columns - 4 - (stats + 1 >= rect.columns ? 0 : stats + 2));
  text(frame, rect.x + 1, rect.y, badge, selected ? styles.selected : styles.fileBadge[badge], rect);
  text(frame, pathX, rect.y, truncate(file.path, pathWidth), selected ? styles.selected : styles.text, rect);
  drawStatPair(frame, rect, rect.y, file.additions, file.deletions, styles, selected);
}

function isTestFilePath(path: string): boolean {
  return /(?:^|\/)(?:__tests__\/|.*\.(?:test|spec)\.[^/]+)$/i.test(path);
}

function drawFolderTreeRow(
  part: RightPanelPart,
  row: Extract<RightPanelFileRow, { kind: "folder" }>,
  selected: boolean,
  styles: AdaptiveDiffStyles,
): void {
  const { frame, rect } = part;
  if (rect.columns <= 0 || rect.rows <= 0) return;
  paint(frame, rect, selected ? styles.selected : styles.background);
  const icons = uiIcons();
  const indent = " ".repeat(Math.min(Math.max(0, rect.columns - 4), row.depth * 2));
  const chevron = row.expanded ? "▾" : "▸";
  const folderGlyph = row.expanded ? icons.folderOpen : icons.folder;
  const countText = ` (${row.childCount})`;
  const prefix = folderGlyph === chevron ? `${indent}${chevron} ` : `${indent}${chevron} ${folderGlyph} `;
  const nameCols = Math.max(0, rect.columns - widthOf(prefix) - widthOf(countText) - 1);
  let x = text(frame, rect.x + 1, rect.y, prefix, selected ? styles.selected : styles.accent, rect);
  x = text(frame, x, rect.y, truncate(row.name, nameCols), selected ? styles.selected : styles.text, rect);
  if (x + widthOf(countText) <= rect.x + rect.columns) {
    text(frame, x, rect.y, countText, selected ? styles.selected : styles.subtle, rect);
  }
}

function drawHighlightedMatch(
  frame: Frame,
  x: number,
  y: number,
  label: string,
  query: string,
  normalStyle: number,
  matchStyle: number,
  clip: Rect,
): void {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    text(frame, x, y, label, normalStyle, clip);
    return;
  }
  const lower = label.toLowerCase();
  const at = lower.indexOf(trimmed);
  if (at < 0) {
    text(frame, x, y, label, normalStyle, clip);
    return;
  }
  let cur = x;
  if (at > 0) cur = text(frame, cur, y, label.slice(0, at), normalStyle, clip);
  cur = text(frame, cur, y, label.slice(at, at + trimmed.length), matchStyle, clip);
  if (at + trimmed.length < label.length) text(frame, cur, y, label.slice(at + trimmed.length), normalStyle, clip);
}

function drawTreeFileRow(
  part: RightPanelPart,
  row: Extract<RightPanelFileRow, { kind: "file" }>,
  selected: boolean,
  query: string,
  styles: AdaptiveDiffStyles,
): void {
  const { frame, rect } = part;
  if (rect.columns <= 0 || rect.rows <= 0) return;
  paint(frame, rect, selected ? styles.selected : styles.background);
  const indent = " ".repeat(Math.min(Math.max(0, rect.columns - 4), row.depth * 2));
  const diff = row.diffFile;
  const stats = diff ? statWidth(diff.additions, diff.deletions) : 0;
  const badgeCols = diff ? 2 : 0;
  const glyphInfo = fileIconGlyph(row.path);
  const useGraphicIcon = frame.graphics && !selected && rect.columns - 1 - widthOf(indent) >= 6;
  const iconCols = useGraphicIcon ? 2 : 1;
  const prefixWidth = widthOf(indent) + iconCols + 1;
  const rightReserved = diff ? (stats + 1 >= rect.columns ? 0 : stats + 2) + badgeCols : 0;
  const nameCols = Math.max(0, rect.columns - 1 - prefixWidth - rightReserved);
  let x = text(frame, rect.x + 1, rect.y, indent, selected ? styles.selected : styles.subtle, rect);
  if (useGraphicIcon) {
    drawFileIcon(frame, { x, y: rect.y, columns: 2, rows: 1 }, row.path);
    x += 2;
  } else {
    const iconStyle = selected ? styles.selected : frame.styles.style({ fg: glyphInfo.fg });
    x = text(frame, x, rect.y, glyphInfo.glyph, iconStyle, rect);
  }
  x = text(frame, x, rect.y, " ", selected ? styles.selected : styles.subtle, rect);
  if (diff) {
    const badge = diffFileBadge(diff);
    x = text(frame, x, rect.y, `${badge} `, selected ? styles.selected : styles.fileBadge[badge], rect);
  }
  const shownName = truncate(query.trim().length > 0 ? row.path : row.name, nameCols);
  drawHighlightedMatch(
    frame,
    x,
    rect.y,
    shownName,
    query,
    selected ? styles.selected : diff ? styles.text : styles.muted,
    selected ? styles.selected : styles.accent,
    rect,
  );
  if (diff) drawStatPair(frame, rect, rect.y, diff.additions, diff.deletions, styles, selected);
}

function drawCheckpointFileRow(
  part: RightPanelPart,
  file: RightPanelCheckpointFile,
  selected: boolean,
  styles: AdaptiveDiffStyles,
): void {
  const { frame, rect } = part;
  paint(frame, rect, selected ? styles.selected : styles.background);
  const badge = checkpointFileBadge(file.kind);
  const stats = statWidth(file.additions, file.deletions);
  const pathWidth = Math.max(0, rect.columns - 6 - (stats + 1 >= rect.columns ? 0 : stats + 2));
  text(frame, rect.x + 2, rect.y, badge, selected ? styles.selected : styles.fileBadge[badge], rect);
  text(frame, rect.x + 4, rect.y, truncate(file.path, pathWidth), selected ? styles.selected : styles.text, rect);
  drawStatPair(frame, rect, rect.y, file.additions, file.deletions, styles, selected);
}

function drawPanelButton(
  part: RightPanelPart,
  rect: Rect,
  label: string,
  value: string,
  styles: AdaptiveDiffStyles,
  style: number = styles.accent,
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  RightPanel.Button(
    part,
    rect,
    (button) => {
      text(button.frame, button.rect.x, button.rect.y, truncate(label, button.rect.columns), style, button.rect);
    },
    { value, label },
  );
}

function drawButtonStrip(
  part: RightPanelPart,
  x: number,
  y: number,
  maxRight: number,
  buttons: readonly { readonly label: string; readonly value: string; readonly style?: number }[],
  styles: AdaptiveDiffStyles,
): number {
  let cursor = x;
  for (const button of buttons) {
    const width = widthOf(button.label);
    if (cursor + width > maxRight) break;
    drawPanelButton(part, { x: cursor, y, columns: width, rows: 1 }, button.label, button.value, styles, button.style ?? styles.accent);
    cursor += width + 1;
  }
  return cursor;
}

function observeTabFocusTransition(part: RightPanelPart): void {
  const generation = part.frame.generation;
  if (part.state.focusGeneration === generation) return;
  const previous = part.state.lastFocusId;
  const current = part.frame.focused;
  part.state.lastFocusId = current;
  part.state.focusGeneration = generation;
  if (part.state.suppressedFocusId !== undefined) {
    const suppress = part.state.suppressedFocusId === current;
    part.state.suppressedFocusId = undefined;
    if (suppress) return;
  }
  if (!previous || previous === current || !part.frame.held("tab")) return;
  const rootId = part.core.id;
  const belongs = (id: string): boolean => id.startsWith(`${rootId}/`) || id.startsWith(`${rootId}-diff-view`);
  if (!belongs(previous) || !belongs(current)) return;
  part.api.cycleTab(1, null, part);
  part.state.suppressedFocusId = part.frame.focused;
}

function parsedRightPanelDiff(file: DiffFileEntry): ParsedDiffFile | null {
  return parseDiffFileEntries([file])[0] ?? null;
}

function hunkHeaderRows(file: ParsedDiffFile): { readonly row: number; readonly hunkIndex: number }[] {
  const rows: { readonly row: number; readonly hunkIndex: number }[] = [];
  let row = 0;
  file.hunks.forEach((hunk, hunkIndex) => {
    rows.push({ row, hunkIndex });
    row += 1 + hunk.lines.length;
  });
  return rows;
}

function copyRightPanelHunk(
  frame: Frame,
  file: ParsedDiffFile,
  offset: number,
  headersOverride?: readonly { readonly row: number; readonly hunkIndex: number }[],
): boolean {
  const headers = headersOverride && headersOverride.length > 0 ? headersOverride : hunkHeaderRows(file);
  const active = headers.filter((header) => header.row <= offset).at(-1) ?? headers[0];
  const hunk: ParsedDiffHunk | undefined = file.hunks[active?.hunkIndex ?? 0];
  if (!hunk) return false;
  const rows = hunk.lines.map((line) => {
    const prefix = line.kind === "addition" ? "+" : line.kind === "deletion" ? "-" : " ";
    return `${prefix}${line.text}`;
  });
  frame.copy([hunk.header, ...rows].join("\n"));
  return true;
}

/**
 * Wheel over the diff selector previews neighbouring files while keeping the dropdown open.
 * Boundary ticks are consumed so they never fall through to the panel body's arrow handling.
 */
function moveDiffSelectionByWheel(part: RightPanelPart, delta: number): boolean {
  const files = visibleDiffFilesFor(part);
  if (files.length === 0) return false;
  previewDiffFile(part, delta);
  return true;
}

function previewDiffFile(part: RightPanelPart, delta: number, wrap = false): void {
  const files = visibleDiffFilesFor(part);
  if (files.length === 0) return;
  const current = Math.max(0, files.findIndex((file) => file.path === part.state.selectedFilePath));
  const raw = current + delta;
  const nextIndex = wrap ? (raw + files.length) % files.length : Math.max(0, Math.min(files.length - 1, raw));
  const next = files[nextIndex];
  if (next === undefined || next.path === part.state.selectedFilePath) return;
  part.state.selectedFilePath = next.path;
  part.state.diffOffset = 0;
  part.frame.redraw();
}

/** The thread's scope; a latest-turn pick falls back to the branch while there is no turn. */
function diffScopeFor(part: RightPanelPart): DiffScope {
  const scope = part.state.panelStore.diffScope(part.state.panelThreadKey);
  return scope === "turn" && part.api.orderedCheckpoints().length === 0 ? "branch" : scope;
}

function diffFilesForScope(part: RightPanelPart): readonly DiffFileEntry[] {
  const all = part.api.diffFiles();
  if (diffScopeFor(part) === "turn") {
    const latest = part.api.orderedCheckpoints()[0];
    if (latest && latest.files.length > 0) {
      const turnPaths = new Set(latest.files.map((f) => f.path));
      const matched = all.filter((file) => turnPaths.has(file.path));
      if (matched.length > 0) return matched;
    }
  }
  return all;
}

function visibleDiffFilesFor(part: RightPanelPart): readonly DiffFileEntry[] {
  const scoped = diffFilesForScope(part);
  return part.state.diffHideTests ? scoped.filter((file) => !isTestFilePath(file.path)) : scoped;
}

function drawDiffBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles): void {
  const { frame, state } = part;
  const allFiles = part.api.diffFiles();
  if (allFiles.length === 0) {
    state.diffHunkHeaders = [];
    text(frame, rect.x + 1, rect.y + 1, "No changed files", styles.muted, rect);
    return;
  }
  const files = visibleDiffFilesFor(part);
  const selected = files.find((file) => file.path === state.selectedFilePath) ?? files[0] ?? null;
  if (selected !== null && state.selectedFilePath !== selected.path) {
    state.selectedFilePath = selected.path;
  }
  const selectedIndex = selected ? Math.max(0, files.findIndex((file) => file.path === selected.path)) : 0;

  const controlY = rect.y;
  const row1Buttons = [
    ...(selected ? [
      { label: "[Copy path]", value: "button:diff-copy-path", style: styles.muted },
      { label: "[Open file]", value: "button:diff-open-file", style: styles.muted },
    ] : []),
    { label: "[open modal]", value: "button:open-modal", style: styles.accent },
  ];
  const row1ButtonsWidth = row1Buttons.reduce((sum, item) => sum + widthOf(item.label) + 1, 0);
  const showRow1Buttons = rect.columns >= row1ButtonsWidth + 16;
  const selectorWidth = showRow1Buttons ? Math.max(0, rect.columns - row1ButtonsWidth - 1) : Math.max(0, rect.columns - 1);
  const badge = selected ? diffFileBadge(selected) : "M";
  const selectorLabel = files.length > 0 && selected
    ? `[${selectedIndex + 1}/${files.length}] ${selected.path} ${badge} +${selected.additions} -${selected.deletions} ${state.selectorOpen ? "▾" : "▸"}`
    : `[0/${allFiles.length}] (tests hidden) ${state.selectorOpen ? "▾" : "▸"}`;

  if (selectorWidth >= 8) {
    drawPanelButton(
      part,
      { x: rect.x, y: controlY, columns: selectorWidth, rows: 1 },
      truncate(selectorLabel, selectorWidth),
      "button:diff-selector",
      styles,
    );
  }
  if (showRow1Buttons) {
    drawButtonStrip(part, rect.x + rect.columns - row1ButtonsWidth + 1, controlY, rect.x + rect.columns, row1Buttons, styles);
  }

  const showToolbarRow2 = rect.rows >= 4 && !state.selectorOpen;
  if (showToolbarRow2) {
    const toolbarY = controlY + 1;
    const layoutLabel = "[unified|split]";
    const toolbarButtons = [
      { label: layoutLabel, value: "button:layout", style: styles.accent },
      { label: "[wrap]", value: "button:diff-wrap", style: state.diffWordWrap ? styles.addition : styles.muted },
      { label: "[ignore-ws]", value: "button:diff-ignore-ws", style: state.diffIgnoreWhitespace ? styles.addition : styles.muted },
      { label: "[hide-tests]", value: "button:diff-hide-tests", style: state.diffHideTests ? styles.addition : styles.muted },
      { label: state.diffCollapsed ? "[expand-all]" : "[collapse-all]", value: "button:diff-collapse-all", style: state.diffCollapsed ? styles.accent : styles.muted },
      { label: "[↑ Hunk]", value: "button:diff-prev-hunk", style: styles.subtle },
      { label: "[↓ Hunk]", value: "button:diff-next-hunk", style: styles.subtle },
    ];
    drawButtonStrip(part, rect.x + 1, toolbarY, rect.x + rect.columns, toolbarButtons, styles);
  }

  const showScopeRow3 = showToolbarRow2 && rect.rows >= 5;
  if (showScopeRow3) {
    const scopeY = controlY + 2;
    const latestCheckpoint = part.api.orderedCheckpoints()[0];
    const scope = diffScopeFor(part);
    const scopeButtons = [
      { label: "[Unstaged]", value: "button:diff-scope:unstaged", style: scope === "unstaged" ? styles.accent : styles.muted },
      { label: "[Branch]", value: "button:diff-scope:branch", style: scope === "branch" ? styles.accent : styles.muted },
      ...(latestCheckpoint
        ? [{ label: `[Turn ${latestCheckpoint.checkpointTurnCount}]`, value: "button:diff-scope:turn", style: scope === "turn" ? styles.accent : styles.muted }]
        : []),
    ];
    drawButtonStrip(part, rect.x + 1, scopeY, rect.x + rect.columns, scopeButtons, styles);
  }

  const headerRows = showScopeRow3 ? 3 : showToolbarRow2 ? 2 : 1;
  const selectorRows = state.selectorOpen
    ? Math.min(files.length, Math.max(0, rect.rows - headerRows - 2))
    : 0;
  if (state.selectorOpen && selectorRows > 0) {
    const offset = scrollIntoView(state.selectorOffset, selectedIndex, selectorRows, files.length);
    state.selectorOffset = offset;
    const scrollable = files.length > selectorRows;
    const rowColumns = scrollable ? Math.max(1, rect.columns - 1) : rect.columns;
    for (let row = 0; row < selectorRows && offset + row < files.length; row += 1) {
      const file = files[offset + row];
      if (!file) continue;
      const rowRect = { x: rect.x, y: controlY + headerRows + row, columns: rowColumns, rows: 1 };
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawChangedFileRow(filePart, file, file.path === selected?.path, styles),
        { value: diffSelectorValue(file.path), label: file.path },
      );
    }
    if (scrollable) {
      const barX = rect.x + rect.columns - 1;
      const thumbRows = Math.max(1, Math.floor((selectorRows / files.length) * selectorRows));
      const maxOffset = Math.max(1, files.length - selectorRows);
      const thumbTop = controlY + headerRows + Math.min(selectorRows - thumbRows, Math.floor((offset / maxOffset) * (selectorRows - thumbRows)));
      for (let row = 0; row < selectorRows; row += 1) {
        const yy = controlY + headerRows + row;
        text(frame, barX, yy, yy >= thumbTop && yy < thumbTop + thumbRows ? "█" : "░", styles.subtle, rect);
      }
    }
  }

  const viewportRect: Rect = {
    x: rect.x,
    y: controlY + headerRows + selectorRows,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - headerRows - selectorRows),
  };
  if (viewportRect.rows <= 0 || viewportRect.columns <= 0) return;
  if (!selected) {
    text(frame, viewportRect.x + 1, viewportRect.y + 1, "All changed files are hidden by [hide-tests]", styles.muted, viewportRect);
    return;
  }
  if (state.diffCollapsed) {
    for (let idx = 0; idx < Math.min(files.length, viewportRect.rows); idx += 1) {
      const f = files[idx];
      if (!f) continue;
      const rowRect: Rect = { x: viewportRect.x, y: viewportRect.y + idx, columns: viewportRect.columns, rows: 1 };
      const b = diffFileBadge(f);
      drawPanelButton(
        part,
        rowRect,
        truncate(`▸ [${b}] ${f.path} +${f.additions} -${f.deletions}`, rowRect.columns),
        `button:diff-expand-file:${encodeValue(f.path)}`,
        styles,
        f.path === selected.path ? styles.accent : styles.text,
      );
    }
    return;
  }

  state.diffRowsVisible = viewportRect.rows;
  DiffView.Root(
    frame,
    {
      id: `${part.core.id}-diff-view`,
      label: "Diff viewer",
      files,
      fileIndex: selectedIndex,
      onFileIndexChange: (fileIndex) => {
        const file = files[fileIndex];
        if (file) {
          if (state.selectedFilePath !== file.path) state.diffOffset = 0;
          state.selectedFilePath = file.path;
        }
      },
      layout: part.props.state.settings.diffLayout,
      onLayoutChange: (layout) => part.props.actions.updateDiffLayout(layout),
      wordWrap: state.diffWordWrap,
      ignoreWhitespace: state.diffIgnoreWhitespace,
      offset: state.diffOffset,
      onOffsetChange: (offset) => {
        state.diffOffset = offset;
      },
      ...(part.props.highlighter ? { highlighter: part.props.highlighter } : {}),
      colorMode: rightPanelColorMode(part.props),
      colorScheme: rightPanelColorScheme(part.props.state),
      showFileHeader: false,
    },
    (diff) => {
      DiffView.Viewport(diff, viewportRect);
      state.diffHunkHeaders = diff.api.hunkHeaders();
      state.diffMaxOffset = Math.max(0, diff.api.total() - viewportRect.rows);
      state.diffOffset = Math.min(state.diffOffset, state.diffMaxOffset);
    },
  );
  RightPanel.MouseGuard(part, viewportRect);
}

function drawFilesBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles): void {
  const { frame, state } = part;
  const filterLabel = state.fileFilterActive
    ? `/${state.fileFilterQuery}▌`
    : state.fileFilterQuery
      ? `/${state.fileFilterQuery}`
      : "/ filter files…";
  const expandLabel = "[Expand all]";
  const collapseLabel = "[Collapse all]";
  const refreshLabel = "[Refresh]";
  const treeControlsWidth = widthOf(expandLabel) + 1 + widthOf(collapseLabel) + 1 + widthOf(refreshLabel) + 1;
  const showTreeControls = rect.columns >= treeControlsWidth + 18;
  const clearWidth = state.fileFilterQuery.length > 0 ? 4 : 0;
  const filterColumns = Math.max(1, rect.columns - clearWidth - (showTreeControls ? treeControlsWidth : 0));
  const filterRect: Rect = { x: rect.x, y: rect.y, columns: filterColumns, rows: 1 };
  RightPanel.Button(
    part,
    filterRect,
    (buttonPart) => {
      text(buttonPart.frame, filterRect.x + 1, filterRect.y, truncate(filterLabel, Math.max(0, filterRect.columns - 2)), state.fileFilterActive ? styles.accent : styles.muted, filterRect);
    },
    { value: "button:file-filter", label: "Filter files" },
  );
  if (clearWidth > 0) {
    const clearX = rect.x + filterColumns;
    const clearRect: Rect = { x: clearX, y: rect.y, columns: 4, rows: 1 };
    RightPanel.Button(
      part,
      clearRect,
      (buttonPart) => {
        text(buttonPart.frame, clearRect.x, clearRect.y, "[×]", styles.muted, clearRect);
      },
      { value: "button:file-filter-clear", label: "Clear file filter" },
    );
  }
  if (showTreeControls) {
    const startX = rect.x + rect.columns - treeControlsWidth + 1;
    drawButtonStrip(part, startX, rect.y, rect.x + rect.columns, [
      { label: expandLabel, value: "button:files-expand-all", style: styles.subtle },
      { label: collapseLabel, value: "button:files-collapse-all", style: styles.subtle },
      { label: refreshLabel, value: "button:files-refresh", style: styles.accent },
    ], styles);
  }

  const rows = part.api.fileRows();
  const focusedRow = rows[state.fileCursor];
  const focusedPath = focusedRow?.kind === "changed"
    ? focusedRow.file.path
    : focusedRow?.kind === "workspace" || focusedRow?.kind === "file"
      ? focusedRow.path
      : focusedRow?.kind === "folder"
        ? `${focusedRow.path}/file`
        : undefined;
  const folder = focusedPath?.includes("/") === true ? focusedPath.slice(0, focusedPath.lastIndexOf("/")) : "";
  if (rect.rows > 1) {
    const breadcrumbRow: Rect = { x: rect.x + 1, y: rect.y + 1, columns: Math.max(0, rect.columns - 2), rows: 1 };
    const parts = folder ? folder.split("/").filter(Boolean) : [];
    const segments: Array<{ readonly label: string; readonly prefix: string }> = [
      { label: "workspace", prefix: "" },
    ];
    let running = "";
    for (const segment of parts) {
      running = running ? `${running}/${segment}` : segment;
      segments.push({ label: segment, prefix: `${running}/` });
    }
    let bx = breadcrumbRow.x;
    const rightEdge = breadcrumbRow.x + breadcrumbRow.columns;
    segments.forEach((segment, index) => {
      if (index > 0 && bx < rightEdge) {
        bx = text(frame, bx, breadcrumbRow.y, " / ", styles.muted, breadcrumbRow);
      }
      if (bx >= rightEdge) return;
      const available = rightEdge - bx;
      const shown = truncate(segment.label, available);
      const cols = widthOf(shown);
      if (cols <= 0) return;
      const segRect: Rect = { x: bx, y: breadcrumbRow.y, columns: cols, rows: 1 };
      RightPanel.Button(
        part,
        segRect,
        (buttonPart) => {
          text(buttonPart.frame, segRect.x, segRect.y, shown, styles.subtle, segRect);
        },
        { value: `button:breadcrumb:${encodeValue(segment.prefix)}`, label: `Filter ${segment.label}` },
      );
      bx += cols;
    });
  }

  let listStartOffset = 2;
  if (!showTreeControls && rect.rows >= 4) {
    drawButtonStrip(part, rect.x + 1, rect.y + 2, rect.x + rect.columns, [
      { label: expandLabel, value: "button:files-expand-all", style: styles.subtle },
      { label: collapseLabel, value: "button:files-collapse-all", style: styles.subtle },
      { label: refreshLabel, value: "button:files-refresh", style: styles.accent },
    ], styles);
    listStartOffset = 3;
  }

  const listRect: Rect = {
    x: rect.x,
    y: rect.y + listStartOffset,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - listStartOffset),
  };
  state.fileRowsVisible = listRect.rows;
  if (rows.length === 0) {
    const empty = part.props.state.diffFiles.length === 0
      && (part.props.state.workspaceFiles?.length ?? 0) === 0
      && (part.props.state.workspaceEntries?.length ?? 0) === 0
      ? "No files available"
      : `No files matching "${state.fileFilterQuery}"`;
    text(frame, listRect.x + 1, listRect.y + 1, empty, styles.muted, listRect);
    return;
  }

  const offset = scrollIntoView(state.fileOffset, state.fileCursor, listRect.rows, rows.length);
  state.fileOffset = offset;
  for (let row = 0; row < listRect.rows && offset + row < rows.length; row += 1) {
    const rowIndex = offset + row;
    const item = rows[rowIndex];
    if (!item) continue;
    const rowRect = { x: listRect.x, y: listRect.y + row, columns: listRect.columns, rows: 1 };
    const isSelected = rowIndex === state.fileCursor;
    if (item.kind === "header") {
      text(frame, rowRect.x + 1, rowRect.y, item.label, styles.subtle, rowRect);
    } else if (item.kind === "folder") {
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawFolderTreeRow(filePart, item, isSelected, styles),
        { value: `tree-folder:${encodeValue(item.path)}`, label: item.name },
      );
    } else if (item.kind === "file") {
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawTreeFileRow(filePart, item, isSelected, state.fileFilterQuery, styles),
        { value: `tree-file:${encodeValue(item.path)}`, label: item.path },
      );
    } else if (item.kind === "changed") {
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawChangedFileRow(filePart, item.file, isSelected, styles),
        { value: changedFileValue(item.file.path), label: item.file.path },
      );
    } else {
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawTreeFileRow(
          filePart,
          { kind: "file", path: item.path, name: item.path, depth: 0 },
          isSelected,
          state.fileFilterQuery,
          styles,
        ),
        { value: workspaceFileValue(item.path), label: item.path },
      );
    }
  }
}

function drawCheckpointsBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles): void {
  const { frame, state } = part;
  state.checkpointRowsVisible = rect.rows;
  const rows = part.api.checkpointRows();
  if (rows.length === 0) {
    text(frame, rect.x + 1, rect.y + 1, "No checkpoints yet", styles.muted, rect);
    return;
  }
  const offset = scrollIntoView(state.checkpointOffset, state.checkpointCursor, rect.rows, rows.length);
  state.checkpointOffset = offset;
  for (let row = 0; row < rect.rows && offset + row < rows.length; row += 1) {
    const rowIndex = offset + row;
    const item = rows[rowIndex];
    if (!item) continue;
    const rowRect = { x: rect.x, y: rect.y + row, columns: rect.columns, rows: 1 };
    if (item.kind === "info") {
      text(frame, rowRect.x + 3, rowRect.y, item.label, styles.subtle, rowRect);
      continue;
    }
    if (item.kind === "checkpoint-actions") {
      const runId = encodeValue(String(item.summary.runId));
      drawButtonStrip(part, rowRect.x + 2, rowRect.y, rowRect.x + rowRect.columns, [
        { label: "[Copy summary]", value: `button:checkpoint-copy:${runId}`, style: styles.muted },
        { label: "[Inspect diff]", value: `button:checkpoint-diff:${runId}`, style: styles.accent },
      ], styles);
      continue;
    }
    RightPanel.CheckpointRow(
      part,
      rowRect,
      (checkpointPart) => {
        const selected = rowIndex === state.checkpointCursor;
        if (item.kind === "checkpoint-file") {
          drawCheckpointFileRow(checkpointPart, item.file, selected, styles);
          return;
        }
        paint(checkpointPart.frame, rowRect, selected ? styles.selected : styles.background);
        const totals = checkpointTotals(item.summary);
        const fileWord = totals.count === 1 ? "file" : "files";
        let at = text(
          checkpointPart.frame,
          rowRect.x + 1,
          rowRect.y,
          `Turn ${item.summary.checkpointTurnCount}`,
          selected ? styles.selected : styles.text,
          rowRect,
        );
        at = text(checkpointPart.frame, at + 1, rowRect.y, item.summary.status, selected ? styles.selected : styles.checkpointStatus[item.summary.status], rowRect);
        text(checkpointPart.frame, at + 1, rowRect.y, `${totals.count} ${fileWord}`, selected ? styles.selected : styles.muted, rowRect);
        drawStatPair(checkpointPart.frame, rowRect, rowRect.y, totals.additions, totals.deletions, styles, selected);
      },
      item.kind === "checkpoint-file"
        ? {
            value: checkpointFileValue(String(item.summary.runId), item.file.path),
            label: item.file.path,
          }
        : {
            value: checkpointValue(String(item.summary.runId)),
            label: `Turn ${item.summary.checkpointTurnCount}`,
          },
    );
  }
}

function workspaceRootForPanel(state: TuiAppState): string | undefined {
  const thread = activeThreadOf(state);
  if (thread?.worktreePath) return thread.worktreePath;
  const project = state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId));
  return project?.workspaceRoot;
}

function fileViewerContentFor(part: RightPanelPart, surface: Extract<RightPanelSurface, { kind: "file" }>): FileViewerContent {
  const path = surface.relativePath;
  const custom = part.props.readFile?.(path, part.props.state);
  if (typeof custom === "string") return { path, text: custom };
  if (custom !== null && custom !== undefined) return custom;
  const mapped = contentFromMap(path, part.props.fileContents);
  if (mapped !== null) return mapped;
  const disk = readWorkspaceFile(workspaceRootForPanel(part.props.state), path);
  if (disk !== null) return disk;
  return { path, text: "", error: "File content unavailable" };
}

function workspaceFileUrl(root: string | undefined, path: string): string {
  const normalizedRoot = root?.replace(/[\/]+$/u, "");
  const absolute = normalizedRoot === undefined || path.startsWith("/") ? path : `${normalizedRoot}/${path}`;
  return `file://${absolute.split("/").map((segment) => encodeURIComponent(segment)).join("/")}`;
}

function openMediaFile(part: RightPanelPart, path: string): void {
  const root = workspaceRootForPanel(part.props.state)?.replace(/[\/]+$/u, "");
  const absolute = root === undefined || path.startsWith("/") ? path : `${root}/${path}`;
  if (part.props.onOpenFile !== undefined) {
    part.props.onOpenFile(absolute);
    return;
  }
  part.props.onOpenExternalUrl?.(workspaceFileUrl(undefined, absolute));
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function drawMediaFileCard(
  part: RightPanelPart,
  rect: Rect,
  styles: AdaptiveDiffStyles,
  path: string,
  kind: string,
  sizeBytes?: number,
): void {
  paint(part.frame, rect, styles.background);
  const title = kind === "image" ? "Image" : kind === "video" ? "Video" : kind === "audio" ? "Audio" : kind === "document" ? "Document" : "Binary";
  const extension = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1]?.toUpperCase() ?? "media";
  const kindLabel = kind === "binary" ? "Binary file" : `Binary ${kind} file`;
  drawWrappedRows(part.frame, rect, [
    [`${title} · ${path}`, styles.accent],
    [`${kindLabel} · ${extension}${sizeBytes === undefined ? "" : ` · ${formatByteSize(sizeBytes)}`}`, styles.text],
    ["Binary content is not rendered as UTF-8 text in the terminal panel.", styles.muted],
  ]);
  const buttonY = Math.min(rect.y + rect.rows - 1, rect.y + 4);
  if (buttonY >= rect.y) {
    const label = "[Open externally]";
    RightPanel.Button(
      part,
      { x: rect.x + 1, y: buttonY, columns: Math.min(widthOf(label), Math.max(0, rect.columns - 2)), rows: 1 },
      (buttonPart) => text(buttonPart.frame, buttonPart.rect.x, buttonPart.rect.y, label, styles.accent, buttonPart.rect),
      { value: `button:open-media:${encodeValue(path)}`, label: "Open media externally" },
    );
  }
}

function drawFileSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "file" }>): void {
  const mediaKind = mediaKindForPath(surface.relativePath);
  const content = mediaKind === undefined ? fileViewerContentFor(part, surface) : null;
  const inDiff = part.api.diffFiles().some((file) => file.path === surface.relativePath);
  const toolbarRows = rect.rows >= 3 ? 1 : 0;
  if (toolbarRows === 1) {
    paint(part.frame, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }, styles.background);
    const buttons = [
      { label: "[← Tree]", value: "button:file-back-tree", style: styles.muted },
      { label: "[Copy path]", value: `button:file-copy-path:${encodeValue(surface.relativePath)}`, style: styles.muted },
      ...(part.props.onOpenFile ? [{ label: "[Open]", value: `button:file-open-external:${encodeValue(surface.relativePath)}`, style: styles.muted }] : []),
      ...(inDiff ? [{ label: "[View diff]", value: `button:file-view-diff:${encodeValue(surface.relativePath)}`, style: styles.accent }] : []),
      ...(part.props.actions.insertComposerText ? [{ label: "[+ Chat]", value: `button:file-add-chat:${encodeValue(surface.relativePath)}`, style: styles.accent }] : []),
    ];
    const meta = mediaKind !== undefined || content?.binary !== undefined
      ? "binary"
      : content?.error !== undefined
        ? "error"
        : `${fileViewerLineCount(content!)}L${content?.truncated ? " · truncated" : ""}`;
    const metaWidth = widthOf(meta) + 1;
    drawButtonStrip(part, rect.x + 1, rect.y, Math.max(rect.x + 1, rect.x + rect.columns - metaWidth), buttons, styles);
    if (rect.columns > metaWidth + 4) {
      text(part.frame, rect.x + rect.columns - metaWidth, rect.y, meta, styles.subtle, rect);
    }
  }
  const bodyRect: Rect = {
    x: rect.x,
    y: rect.y + toolbarRows,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - toolbarRows),
  };
  if (bodyRect.rows <= 0) return;
  if (mediaKind !== undefined) {
    drawMediaFileCard(part, bodyRect, styles, surface.relativePath, mediaKind);
    return;
  }
  if (content !== null && content.binary !== undefined) {
    drawMediaFileCard(part, bodyRect, styles, surface.relativePath, "binary", content.binary.sizeBytes);
    return;
  }
  if (content === null) return;
  drawFileViewer(part.frame, bodyRect, {
    content,
    highlighter: part.props.highlighter,
    styles: {
      background: styles.background,
      text: styles.text,
      muted: styles.muted,
      subtle: styles.subtle,
      accent: styles.accent,
      selected: styles.selected,
    },
    state: part.state.fileViewerState,
    revealLine: surface.revealLine,
    revealRequestId: surface.revealRequestId,
  });
}

function drawWrappedRows(frame: Frame, rect: Rect, rows: readonly (readonly [string, number])[], startY = rect.y): number {
  let y = startY;
  for (const [value, style] of rows) {
    if (y >= rect.y + rect.rows) break;
    text(frame, rect.x + 1, y, truncate(value, Math.max(0, rect.columns - 2)), style, rect);
    y += 1;
  }
  return y;
}

function drawTerminalSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "terminal" }>): void {
  paint(part.frame, rect, styles.background);
  if (part.props.renderTerminal) {
    part.props.renderTerminal(part.frame, rect, surface.terminalId, part.props.state);
    return;
  }
  drawWrappedRows(part.frame, rect, [
    [`Terminal · ${surface.terminalId}`, styles.accent],
    ["No terminal renderer is attached to this panel.", styles.muted],
    ["Pass renderTerminal to renderRightPanel to embed a live terminal.", styles.subtle],
  ]);
}

interface PullRequestIdentity {
  readonly host?: string;
  readonly repository?: string;
  readonly number?: number;
  readonly numberOnly: boolean;
}

function normalizePrRepository(repository: string | undefined): string | undefined {
  const normalized = repository?.trim().replace(/^\/+|\/+$/g, "").replace(/\.git$/iu, "").toLowerCase();
  return normalized === undefined || normalized.length === 0 ? undefined : normalized;
}

function parsePullRequestIdentity(value: string | undefined): PullRequestIdentity {
  const source = value?.trim() ?? "";
  if (source.length === 0) return { numberOnly: false };
  const urlMatch = /(?:^https?:\/\/|^git@)([^/:]+)[:/](.+?)\/pull\/(\d+)(?:[/?#]|$)/iu.exec(source);
  if (urlMatch) {
    return {
      host: urlMatch[1]?.toLowerCase(),
      repository: normalizePrRepository(urlMatch[2]),
      number: Number(urlMatch[3]),
      numberOnly: false,
    };
  }
  const bare = /^#?(\d+)$/u.exec(source);
  if (bare) return { number: Number(bare[1]), numberOnly: true };
  const hashMatch = /^(.+?)#(\d+)$/u.exec(source);
  if (hashMatch) return { repository: normalizePrRepository(hashMatch[1]), number: Number(hashMatch[2]), numberOnly: false };
  // `projectId:repository:number` — the leading segment is a project id, never a host.
  const segments = source.split(":").filter((segment) => segment.length > 0);
  const last = segments.at(-1) ?? "";
  if (/^\d+$/u.test(last) && segments.length >= 2) {
    return {
      repository: normalizePrRepository(segments[segments.length - 2]),
      number: Number(last),
      numberOnly: false,
    };
  }
  return { numberOnly: false };
}

function pullRequestIdentityOf(input: {
  readonly key?: string;
  readonly repository?: string;
  readonly number?: number;
  readonly url?: string;
}): PullRequestIdentity {
  const fromKey = parsePullRequestIdentity(input.key);
  const fromUrl = parsePullRequestIdentity(input.url);
  const number = input.number ?? fromKey.number ?? fromUrl.number;
  const repository = normalizePrRepository(input.repository) ?? fromKey.repository ?? fromUrl.repository;
  const host = fromUrl.host ?? fromKey.host;
  return {
    ...(host === undefined ? {} : { host }),
    ...(repository === undefined ? {} : { repository }),
    ...(number === undefined ? {} : { number }),
    numberOnly: fromKey.numberOnly,
  };
}

function pullRequestIdentityMatches(
  surface: Extract<RightPanelSurface, { kind: "pull-request" }>,
  entry: WorkspacePullRequestEntry,
): boolean {
  if (entry.key === surface.key) return true;
  const wanted = pullRequestIdentityOf(surface);
  const actual = pullRequestIdentityOf(entry);
  if (wanted.number === undefined || actual.number === undefined || wanted.number !== actual.number) return false;
  if (
    wanted.repository !== undefined &&
    actual.repository !== undefined &&
    wanted.repository !== actual.repository
  ) return false;
  if (wanted.host !== undefined && actual.host !== undefined && wanted.host !== actual.host) return false;
  return wanted.numberOnly || actual.numberOnly || (wanted.repository !== undefined && actual.repository !== undefined);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function readString(record: Record<string, unknown> | null, ...keys: readonly string[]): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.length > 0) return val;
  }
  return undefined;
}

function readNumber(record: Record<string, unknown> | null, ...keys: readonly string[]): number | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return undefined;
}

function readArray(record: Record<string, unknown> | null, ...keys: readonly string[]): readonly unknown[] {
  if (!record) return [];
  for (const key of keys) {
    const val = record[key];
    if (Array.isArray(val)) return val;
  }
  return [];
}

function wrapTextLines(input: string, maxCols: number): string[] {
  const width = Math.max(8, maxCols);
  const out: string[] = [];
  for (const rawLine of input.replace(/\r\n?/g, "\n").split("\n")) {
    if (rawLine.length === 0) {
      out.push("");
      continue;
    }
    let remaining = rawLine;
    while (remaining.length > width) {
      let cut = remaining.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      out.push(remaining.slice(0, cut));
      remaining = remaining.slice(cut).trimStart();
    }
    if (remaining.length > 0) out.push(remaining);
  }
  return out;
}

type SurfaceScrollRow =
  | { readonly kind: "text"; readonly text: string; readonly style: number }
  | { readonly kind: "line"; readonly line: Line }
  | { readonly kind: "button"; readonly label: string; readonly value: string; readonly style: number; readonly rightText?: string };

function appendMarkdownOrWrappedRows(
  rows: SurfaceScrollRow[],
  part: RightPanelPart,
  source: string,
  wrapCols: number,
  fallbackStyle: number,
  indentPrefix = "",
): void {
  const renderMd = part.props.renderMarkdownLines;
  if (renderMd) {
    const mdCols = Math.max(8, wrapCols - widthOf(indentPrefix));
    const lines = renderMd(source, mdCols, part.frame, part.props.highlighter);
    for (const line of lines) {
      if (indentPrefix.length > 0) {
        rows.push({ kind: "line", line: [{ text: indentPrefix, style: fallbackStyle }, ...line] });
      } else {
        rows.push({ kind: "line", line });
      }
    }
    return;
  }
  for (const line of wrapTextLines(source, wrapCols)) {
    rows.push({ kind: "text", text: `${indentPrefix}${line}`, style: fallbackStyle });
  }
}

function drawScrollableSurfaceRows(
  part: RightPanelPart,
  rect: Rect,
  rows: readonly SurfaceScrollRow[],
  scrollOffset: number,
  styles: AdaptiveDiffStyles,
): number {
  const clamped = Math.max(0, Math.min(Math.max(0, rows.length - rect.rows), scrollOffset));
  for (let i = 0; i < rect.rows && clamped + i < rows.length; i += 1) {
    const row = rows[clamped + i];
    if (!row) continue;
    const y = rect.y + i;
    if (row.kind === "text") {
      text(part.frame, rect.x + 1, y, truncate(row.text, Math.max(0, rect.columns - 2)), row.style, rect);
    } else if (row.kind === "line") {
      drawLines(part.frame, { x: rect.x + 1, y, columns: Math.max(0, rect.columns - 2), rows: 1 }, [row.line]);
    } else {
      const rightWidth = row.rightText ? widthOf(row.rightText) + 2 : 0;
      const labelCols = Math.max(4, rect.columns - 2 - rightWidth);
      drawPanelButton(part, { x: rect.x + 1, y, columns: labelCols, rows: 1 }, truncate(row.label, labelCols), row.value, styles, row.style);
      if (row.rightText && rect.columns > rightWidth + 4) {
        text(part.frame, rect.x + rect.columns - widthOf(row.rightText) - 1, y, row.rightText, styles.muted, rect);
      }
    }
  }
  return clamped;
}

function findPullRequest(part: RightPanelPart, surface: Extract<RightPanelSurface, { kind: "pull-request" }>): WorkspacePullRequestEntry | undefined {
  return pullRequestEntriesOfState(part.props.state).find((entry) => pullRequestIdentityMatches(surface, entry));
}

function drawPullRequestSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "pull-request" }>): void {
  paint(part.frame, rect, styles.background);
  const entry = findPullRequest(part, surface);
  if (!entry) {
    drawWrappedRows(part.frame, rect, [
      [`Pull Request · ${surface.key}`, styles.accent],
      ["Pull request details are not loaded in the current projection.", styles.muted],
    ]);
    return;
  }
  const icons = uiIcons();
  const raw = asRecord(entry.raw);
  const nested = asRecord(raw?.raw) ?? asRecord(raw?.pullRequest) ?? raw;
  const subTab = part.state.prSubTab;
  const subTabRowY = rect.y;
  const checksList = readArray(nested, "checks", "statusCheckRollup", "checkRuns");
  const reviewsList = readArray(nested, "reviews");
  const commentsList = readArray(nested, "comments", "timeline");
  const filesList = readArray(nested, "files");
  const subTabButtons = [
    { label: subTab === "summary" ? "[Summary]" : "Summary", value: "button:pr-tab:summary", style: subTab === "summary" ? styles.accent : styles.muted },
    { label: subTab === "checks" ? `[Checks${checksList.length > 0 ? ` (${checksList.length})` : ""}]` : `Checks${checksList.length > 0 ? ` (${checksList.length})` : ""}`, value: "button:pr-tab:checks", style: subTab === "checks" ? styles.accent : styles.muted },
    { label: subTab === "timeline" ? "[Timeline]" : "Timeline", value: "button:pr-tab:timeline", style: subTab === "timeline" ? styles.accent : styles.muted },
    { label: subTab === "files" ? `[Files${filesList.length > 0 ? ` (${filesList.length})` : ""}]` : `Files${filesList.length > 0 ? ` (${filesList.length})` : ""}`, value: "button:pr-tab:files", style: subTab === "files" ? styles.accent : styles.muted },
  ];
  drawButtonStrip(part, rect.x + 1, subTabRowY, rect.x + rect.columns, subTabButtons, styles);

  const actionRowY = rect.y + 1;
  const showActions = rect.rows >= 4;
  if (showActions) {
    const prRef = entry.number !== undefined ? `#${entry.number}` : surface.key;
    const actions = [
      ...(entry.url ? [
        { label: "[Open URL]", value: `button:pr-open-url:${encodeValue(entry.url)}`, style: styles.accent },
        { label: "[Copy URL]", value: `button:pr-copy-url:${encodeValue(entry.url)}`, style: styles.muted },
      ] : []),
      { label: "[Copy ref]", value: `button:pr-copy-ref:${encodeValue(prRef)}`, style: styles.muted },
      { label: "[Start thread]", value: `button:pr-start-thread:${encodeValue(surface.key)}`, style: styles.accent },
      { label: "[View Diff]", value: "button:pr-view-diff", style: styles.accent },
    ];
    drawButtonStrip(part, rect.x + 1, actionRowY, rect.x + rect.columns, actions, styles);
  }

  const bodyRect: Rect = {
    x: rect.x,
    y: rect.y + (showActions ? 2 : 1),
    columns: rect.columns,
    rows: Math.max(0, rect.rows - (showActions ? 2 : 1)),
  };
  if (bodyRect.rows <= 0) return;

  const rows: SurfaceScrollRow[] = [];
  const wrapCols = Math.max(12, bodyRect.columns - 3);
  if (subTab === "summary") {
    rows.push({ kind: "text", text: `${entry.number === undefined ? "PR" : `#${entry.number}`} · ${entry.title}`, style: styles.accent });
    const checksStyle = entry.checksState === "failure" || entry.checksState === "failing"
      ? styles.deletion
      : entry.checksState === "success" || entry.checksState === "passing"
        ? styles.addition
        : styles.muted;
    rows.push({ kind: "text", text: `${entry.state}${entry.isDraft === true ? " · draft" : ""} · checks ${entry.checksState ?? "unknown"}`, style: checksStyle });
    const branches = entry.headBranch && entry.baseBranch
      ? `${entry.headBranch} → ${entry.baseBranch}`
      : entry.headBranch ?? entry.baseBranch ?? "";
    if (entry.repository || branches) {
      rows.push({ kind: "text", text: [entry.repository, branches].filter(Boolean).join(" · "), style: styles.text });
    }
    const changedFilesCount = readNumber(nested, "changedFiles", "filesCount") ?? (filesList.length > 0 ? filesList.length : undefined);
    const statsParts: string[] = [];
    if (entry.author) statsParts.push(`author ${entry.author}`);
    if (entry.additions !== undefined || entry.deletions !== undefined) statsParts.push(`+${entry.additions ?? 0} -${entry.deletions ?? 0}`);
    if (changedFilesCount !== undefined) statsParts.push(`${changedFilesCount} files`);
    if (statsParts.length > 0) rows.push({ kind: "text", text: statsParts.join(" · "), style: styles.muted });

    const reviewDecision = readString(nested, "reviewDecision");
    if (reviewDecision || reviewsList.length > 0) {
      const verdictSummary = reviewDecision ?? reviewsList.map((item) => {
        const rec = asRecord(item);
        const author = readString(rec, "author", "login") ?? "reviewer";
        const state = readString(rec, "state") ?? "COMMENTED";
        return `${author}: ${state}`;
      }).slice(0, 3).join(", ");
      rows.push({ kind: "text", text: `Reviews: ${verdictSummary}`, style: styles.text });
    }
    const bodyText = readString(nested, "body", "description");
    if (bodyText) {
      rows.push({ kind: "text", text: "─".repeat(Math.min(24, wrapCols)), style: styles.border });
      appendMarkdownOrWrappedRows(rows, part, bodyText, wrapCols, styles.text);
    }
  } else if (subTab === "checks") {
    if (checksList.length === 0) {
      rows.push({ kind: "text", text: `Overall checks state: ${entry.checksState ?? "unknown"}`, style: styles.muted });
      rows.push({ kind: "text", text: "No individual check runs loaded.", style: styles.subtle });
    } else {
      for (const item of checksList) {
        const rec = asRecord(item);
        const name = readString(rec, "name", "context", "title") ?? "check";
        const conclusion = (readString(rec, "conclusion", "state", "status") ?? "pending").toLowerCase();
        const isPass = conclusion === "success" || conclusion === "passing" || conclusion === "neutral";
        const isFail = conclusion === "failure" || conclusion === "failing" || conclusion === "error" || conclusion === "cancelled";
        const glyph = isPass ? icons.check : isFail ? icons.close : icons.snooze;
        const style = isPass ? styles.addition : isFail ? styles.deletion : styles.muted;
        const duration = readString(rec, "duration", "elapsed");
        rows.push({ kind: "text", text: `${glyph} ${name} · ${conclusion}${duration ? ` (${duration})` : ""}`, style });
      }
    }
  } else if (subTab === "timeline") {
    const timelineItems = [...reviewsList, ...commentsList];
    if (timelineItems.length === 0) {
      rows.push({ kind: "text", text: "No reviews or comments loaded.", style: styles.muted });
    } else {
      for (const item of timelineItems) {
        const rec = asRecord(item);
        const authorRec = asRecord(rec?.author);
        const author = readString(rec, "authorLogin") ?? readString(authorRec, "login", "name") ?? readString(rec, "author") ?? "user";
        const state = readString(rec, "state");
        const createdAt = readString(rec, "createdAt", "submittedAt", "updatedAt");
        const header = `${author}${state ? ` (${state})` : ""}${createdAt ? ` · ${createdAt}` : ""}`;
        rows.push({ kind: "text", text: header, style: styles.accent });
        const body = readString(rec, "body", "text", "message") ?? "";
        appendMarkdownOrWrappedRows(rows, part, body || "(no body)", wrapCols, styles.text, "  ");
      }
    }
  } else {
    const prFiles = filesList.length > 0
      ? filesList.map((item) => {
          const rec = asRecord(item);
          return {
            path: readString(rec, "path", "filename") ?? "unknown",
            additions: readNumber(rec, "additions") ?? 0,
            deletions: readNumber(rec, "deletions") ?? 0,
          };
        })
      : part.api.diffFiles().map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }));
    if (prFiles.length === 0) {
      rows.push({ kind: "text", text: "No changed files loaded.", style: styles.muted });
    } else {
      for (const f of prFiles) {
        rows.push({
          kind: "button",
          label: `${icons.file} ${f.path}`,
          value: `button:pr-file:${encodeValue(f.path)}`,
          style: styles.text,
          rightText: `+${f.additions} -${f.deletions}`,
        });
      }
    }
  }
  part.state.prScrollOffset = drawScrollableSurfaceRows(part, bodyRect, rows, part.state.prScrollOffset, styles);
}

function findIssue(part: RightPanelPart, surface: Extract<RightPanelSurface, { kind: "issue" }>): WorkspaceIssueEntry | undefined {
  return issueEntriesOfState(part.props.state).find((entry) => entry.key === surface.key || entry.displayKey === surface.key);
}

function drawIssueSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "issue" }>): void {
  paint(part.frame, rect, styles.background);
  const entry = findIssue(part, surface);
  if (!entry) {
    drawWrappedRows(part.frame, rect, [
      [`Issue · ${surface.key}`, styles.accent],
      ["Issue details are not loaded in the current projection.", styles.muted],
    ]);
    return;
  }
  const ref = entry.displayKey ?? entry.key;
  const actionY = rect.y;
  const showActions = rect.rows >= 3;
  if (showActions) {
    const actions = [
      ...(entry.url ? [{ label: "[Open URL]", value: `button:issue-open-url:${encodeValue(entry.url)}`, style: styles.accent }] : []),
      { label: "[Copy ref]", value: `button:issue-copy-ref:${encodeValue(ref)}`, style: styles.muted },
      { label: "[Start thread]", value: `button:issue-start-thread:${encodeValue(ref)}`, style: styles.accent },
      ...(part.props.actions.insertComposerText ? [{ label: "[Insert in chat]", value: `button:issue-insert-chat:${encodeValue(`${ref} ${entry.title}`)}`, style: styles.accent }] : []),
    ];
    drawButtonStrip(part, rect.x + 1, actionY, rect.x + rect.columns, actions, styles);
  }
  const bodyRect: Rect = {
    x: rect.x,
    y: rect.y + (showActions ? 1 : 0),
    columns: rect.columns,
    rows: Math.max(0, rect.rows - (showActions ? 1 : 0)),
  };
  if (bodyRect.rows <= 0) return;

  const raw = asRecord(entry.raw);
  const nested = asRecord(raw?.raw) ?? asRecord(raw?.issue) ?? raw;
  const wrapCols = Math.max(12, bodyRect.columns - 3);
  const rows: SurfaceScrollRow[] = [];
  rows.push({ kind: "text", text: `${ref} · ${entry.title}`, style: styles.accent });
  const metaParts = [entry.state];
  if (entry.author) metaParts.push(`author ${entry.author}`);
  const rawAssignees = readArray(nested, "assignees").map((a) => {
    if (typeof a === "string") return a;
    const rec = asRecord(a);
    return readString(rec, "login", "name") ?? "";
  }).filter(Boolean);
  const assigneesText = rawAssignees.length > 0 ? rawAssignees.join(", ") : entry.assignee;
  if (assigneesText) metaParts.push(`assignee ${assigneesText}`);
  rows.push({ kind: "text", text: metaParts.join(" · "), style: styles.muted });

  const labels = readArray(nested, "labels").map((l) => {
    if (typeof l === "string") return l;
    const rec = asRecord(l);
    return readString(rec, "name", "title") ?? "";
  }).filter(Boolean);
  if (labels.length > 0) {
    rows.push({ kind: "text", text: labels.map((label) => `[${label}]`).join(" "), style: styles.subtle });
  }

  const linkedPrs = readArray(nested, "linkedPullRequests", "pullRequests");
  for (const pr of linkedPrs) {
    const rec = asRecord(pr);
    const prNum = readNumber(rec, "number");
    const prKey = readString(rec, "key") ?? (prNum !== undefined ? String(prNum) : undefined);
    const prTitle = readString(rec, "title") ?? "Pull Request";
    if (prKey) {
      rows.push({
        kind: "button",
        label: `Linked PR ${prNum !== undefined ? `#${prNum}` : prKey}: ${prTitle}`,
        value: `button:issue-open-pr:${encodeValue(prKey)}`,
        style: styles.accent,
      });
    }
  }
  const linkedThreadId = readString(nested, "threadId");
  if (linkedThreadId) {
    rows.push({
      kind: "button",
      label: `Linked thread: ${linkedThreadId}`,
      value: `button:issue-open-thread:${encodeValue(linkedThreadId)}`,
      style: styles.accent,
    });
  }

  const bodyText = readString(nested, "body", "description");
  if (bodyText) {
    rows.push({ kind: "text", text: "─".repeat(Math.min(24, wrapCols)), style: styles.border });
    appendMarkdownOrWrappedRows(rows, part, bodyText, wrapCols, styles.text);
  }

  rows.push({ kind: "text", text: `Comments (${entry.comments.length})`, style: styles.accent });
  if (entry.comments.length === 0) {
    rows.push({ kind: "text", text: "No comments loaded", style: styles.subtle });
  } else {
    for (const comment of entry.comments) {
      const authorLabel = comment.author ?? "comment";
      if (!part.props.renderMarkdownLines && !comment.createdAt && !comment.body.includes("\n") && widthOf(`${authorLabel}: ${comment.body}`) <= wrapCols) {
        rows.push({ kind: "text", text: `${authorLabel}: ${comment.body}`, style: styles.text });
      } else {
        const header = `${authorLabel}${comment.createdAt ? ` · ${comment.createdAt}` : ""}`;
        rows.push({ kind: "text", text: header, style: styles.muted });
        appendMarkdownOrWrappedRows(rows, part, comment.body, wrapCols, styles.text, "  ");
      }
    }
  }
  if (entry.url) rows.push({ kind: "text", text: entry.url, style: styles.subtle });
  part.state.issueScrollOffset = drawScrollableSurfaceRows(part, bodyRect, rows, part.state.issueScrollOffset, styles);
}

function drawThreadSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "thread" }>): void {
  paint(part.frame, rect, styles.background);
  const thread = part.props.state.threads.find((candidate) => candidate.id === surface.threadId);
  const headerY = rect.y;
  const openBtnLabel = "[Open in main view]";
  const showOpenBtn = rect.columns >= widthOf(openBtnLabel) + 12;
  const titleCols = showOpenBtn ? Math.max(4, rect.columns - widthOf(openBtnLabel) - 3) : Math.max(0, rect.columns - 2);
  text(part.frame, rect.x + 1, headerY, truncate(`Thread · ${thread?.title ?? surface.title ?? surface.threadId}`, titleCols), styles.accent, rect);
  if (showOpenBtn) {
    drawPanelButton(
      part,
      { x: rect.x + rect.columns - widthOf(openBtnLabel) - 1, y: headerY, columns: widthOf(openBtnLabel), rows: 1 },
      openBtnLabel,
      `button:thread-open-main:${encodeValue(surface.threadId)}`,
      styles,
      styles.accent,
    );
  }
  if (rect.rows <= 1) return;

  const bodyRect: Rect = { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: rect.rows - 1 };
  const wrapCols = Math.max(12, bodyRect.columns - 3);
  const threadRec = asRecord(thread);
  const metaParts = [
    thread?.status ?? "not loaded",
    thread?.branch,
    readString(threadRec, "model"),
    thread?.provider,
  ].filter(Boolean);
  const rows: SurfaceScrollRow[] = [
    { kind: "text", text: metaParts.join(" · "), style: styles.muted },
  ];
  const isActive = part.props.state.activeThreadId === surface.threadId;
  const messages = isActive ? part.props.state.messages : [];
  if (messages.length > 0) {
    rows.push({ kind: "text", text: "─".repeat(Math.min(24, wrapCols)), style: styles.border });
    for (const msg of messages) {
      const roleLabel = msg.role === "user" ? "You" : msg.role === "assistant" ? "Assistant" : "System";
      const roleStyle = msg.role === "user" ? styles.accent : msg.role === "assistant" ? styles.addition : styles.subtle;
      rows.push({ kind: "text", text: `${roleLabel}:`, style: roleStyle });
      for (const line of wrapTextLines(msg.text || "(empty)", wrapCols)) {
        rows.push({ kind: "text", text: `  ${line}`, style: styles.text });
      }
    }
  } else {
    rows.push({ kind: "text", text: "Open in main view to inspect full message history.", style: styles.subtle });
  }
  part.state.threadScrollOffset = drawScrollableSurfaceRows(part, bodyRect, rows, part.state.threadScrollOffset, styles);
}

function findWorkflow(part: RightPanelPart, surface: Extract<RightPanelSurface, { kind: "workflow-run" }>): WorkspaceWorkflowEntry | undefined {
  return workflowEntriesOfState(part.props.state).find((entry) => entry.runId === surface.runId);
}

function drawWorkflowSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "workflow-run" }>): void {
  paint(part.frame, rect, styles.background);
  const entry = findWorkflow(part, surface);
  if (!entry) {
    drawWrappedRows(part.frame, rect, [
      [`Workflow · ${surface.title}`, styles.accent],
      ["Workflow details are not loaded in the current projection.", styles.muted],
    ]);
    return;
  }
  const rows: (readonly [string, number])[] = [
    [`${entry.title}`, styles.accent],
    [`${entry.status}${entry.stoppable ? " · stoppable" : ""}`, entry.stoppable ? styles.addition : styles.muted],
  ];
  if (entry.scriptPath !== undefined) rows.push([`script ${entry.scriptPath}`, styles.subtle]);
  if (entry.phases.length > 0) rows.push([`phases ${entry.phases.join(" → ")}`, styles.text]);
  for (const agent of entry.agents.slice(0, Math.max(0, rect.rows - rows.length - 1))) {
    rows.push([`${agent.label}: ${agent.state}${agent.phaseTitle === undefined ? "" : ` · ${agent.phaseTitle}`}`, styles.text]);
  }
  drawWrappedRows(part.frame, rect, rows);
}

function drawActiveSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles): void {
  const surface = part.api.activeSurface();
  if (surface === null) {
    paint(part.frame, rect, styles.background);
    drawWrappedRows(part.frame, rect, [
      ["No right-panel tabs are open", styles.muted],
      ["Press + to add a surface", styles.subtle],
    ]);
    return;
  }
  switch (surface.kind) {
    case "files": drawFilesBody(part, rect, styles); return;
    case "checkpoints": drawCheckpointsBody(part, rect, styles); return;
    case "diff": drawDiffBody(part, rect, styles); return;
    case "file": drawFileSurfaceBody(part, rect, styles, surface); return;
    case "terminal": drawTerminalSurfaceBody(part, rect, styles, surface); return;
    case "pull-request": drawPullRequestSurfaceBody(part, rect, styles, surface); return;
    case "issue": drawIssueSurfaceBody(part, rect, styles, surface); return;
    case "thread": drawThreadSurfaceBody(part, rect, styles, surface); return;
    case "workflow-run": drawWorkflowSurfaceBody(part, rect, styles, surface); return;
  }
}

function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function allFolderPathsForState(state: TuiAppState, orderedDiffFiles: readonly DiffFileEntry[]): string[] {
  const dirs = new Set<string>();
  const addParents = (p: string): void => {
    const parts = p.split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      cur = cur ? `${cur}/${parts[i]}` : (parts[i] ?? "");
      if (cur) dirs.add(cur);
    }
  };
  for (const f of orderedDiffFiles) addParents(f.path);
  for (const p of state.workspaceFiles ?? []) addParents(p);
  for (const e of state.workspaceEntries ?? []) {
    if (e.kind === "directory") dirs.add(e.path.replace(/\/+$/u, ""));
    else addParents(e.path);
  }
  return [...dirs];
}

function addMenuAvailabilityHint(part: RightPanelPart, kind: RightPanelSurface["kind"]): string {
  const state = part.props.state;
  const disconnected = state.connection.phase === "disconnected" || state.connection.phase === "error";
  switch (kind) {
    case "diff":
      return `${state.diffFiles.length} changed`;
    case "files": {
      const count = new Set([
        ...state.diffFiles.map((f) => f.path),
        ...(state.workspaceFiles ?? []),
        ...(state.workspaceEntries ?? []).filter((e) => e.kind !== "directory").map((e) => e.path),
      ]).size;
      return `${count} files`;
    }
    case "checkpoints":
      return `${state.checkpoints?.length ?? 0} turns`;
    case "terminal":
      return part.props.renderTerminal ? "ready" : "local";
    case "pull-request": {
      const count = pullRequestEntriesOfState(state).length;
      if (count > 0) return `${count} open`;
      return disconnected ? "disconnected" : "no PRs";
    }
    case "issue": {
      const count = issueEntriesOfState(state).length;
      if (count > 0) return `${count} open`;
      return disconnected ? "disconnected" : "no issues";
    }
    case "thread":
      return state.threads.length === 0 ? "no thread" : `${state.threads.length} threads`;
    case "workflow-run": {
      const count = workflowEntriesOfState(state).length;
      if (count > 0) return `${count} runs`;
      return disconnected ? "disconnected" : "no runs";
    }
    default:
      return "";
  }
}

function isAddMenuItemAvailable(state: TuiAppState, kind: RightPanelSurface["kind"]): boolean {
  switch (kind) {
    case "pull-request":
      return pullRequestEntriesOfState(state).length > 0;
    case "issue":
      return issueEntriesOfState(state).length > 0;
    case "thread":
      return state.threads.length > 0 || state.activeThreadId !== null;
    case "workflow-run":
      return workflowEntriesOfState(state).length > 0;
    default:
      return true;
  }
}

function drawAddSurfaceMenu(part: RightPanelPart): void {
  if (!part.state.addMenuOpen) return;
  if (part.rect.rows < 3) {
    part.state.addMenuOpen = false;
    return;
  }
  const { frame } = part;
  const state = part.props.state;
  const surfaces = createT3Styles(frame, resolveT3ThemeMode({ theme: (state.clientSettings as { readonly theme?: unknown } | undefined)?.theme })).surfaces;
  const popover = surfaces.popover;
  const selectedPalette = surfaces.popoverSelected;
  const width = Math.min(34, Math.max(20, part.rect.columns - 2));
  const x = part.rect.x + 1;
  const y = part.rect.y;
  const height = Math.min(ADD_MENU_ITEMS.length + 2, part.rect.rows);
  const visibleRows = Math.max(1, height - 2);
  part.state.addMenuRowsVisible = visibleRows;
  part.state.addMenuOffset = scrollIntoView(part.state.addMenuOffset, part.state.addMenuCursor, visibleRows, ADD_MENU_ITEMS.length);
  const menuRect: Rect = { x, y, columns: width, rows: height };
  const inner = Math.max(0, width - 2);
  // Trapped backdrop first, so clicks anywhere outside the menu dismiss it instead of reaching other panes.
  renderOverlayBackdrop(frame, `${part.core.id}-add-menu-backdrop`, () => {
    part.state.addMenuOpen = false;
    frame.redraw();
  }, {
    label: "Dismiss add surface menu",
    // The scrim traps keys while the menu is open, so route them to the menu here.
    onKey: (key) => part.api.handleBodyKey(key, part),
  });
  paint(frame, menuRect, popover.base);
  text(frame, x, y, `╭${"─".repeat(inner)}╮`, popover.border, menuRect);
  text(frame, x + 2, y, " Add Surface ", popover.accent, menuRect);
  for (let row = 1; row < height - 1; row += 1) {
    text(frame, x, y + row, "│", popover.border, menuRect);
    text(frame, x + width - 1, y + row, "│", popover.border, menuRect);
  }
  if (height >= 2) text(frame, x, y + height - 1, `╰${"─".repeat(inner)}╯`, popover.border, menuRect);
  for (let rowIdx = 0; rowIdx < visibleRows; rowIdx += 1) {
    const index = part.state.addMenuOffset + rowIdx;
    const item = ADD_MENU_ITEMS[index];
    if (!item) continue;
    const rowRect: Rect = { x: x + 1, y: y + 1 + rowIdx, columns: inner, rows: 1 };
    const selected = index === part.state.addMenuCursor;
    const available = isAddMenuItemAvailable(state, item.kind);
    const hint = addMenuAvailabilityHint(part, item.kind);
    RightPanel.MenuItem(
      part,
      rowRect,
      (menuPart) => {
        const rowStyle = !available ? popover.muted : selected ? selectedPalette.selected : popover.text;
        const hintStyle = !available ? popover.muted : selected ? selectedPalette.selected : popover.muted;
        paint(menuPart.frame, rowRect, selected ? selectedPalette.selected : popover.base);
        const rightLabel = hint.length > 0 ? `${hint} [${item.shortcut}]` : `[${item.shortcut}]`;
        const hintWidth = widthOf(rightLabel) + 1;
        const labelCols = Math.max(4, rowRect.columns - (inner >= 24 ? hintWidth : 0));
        text(menuPart.frame, rowRect.x, rowRect.y, truncate(` ${selected ? "›" : " "} ${item.label}`, labelCols), rowStyle, rowRect);
        if (inner >= 24 && rightLabel.length > 0) {
          text(menuPart.frame, rowRect.x + rowRect.columns - widthOf(rightLabel) - 1, rowRect.y, rightLabel, hintStyle, rowRect);
        }
      },
      { value: `add-surface:${item.kind}`, label: item.label },
    );
  }
  const closeRect: Rect = { x: x + Math.max(0, width - 4), y, columns: Math.min(3, width), rows: 1 };
  RightPanel.Button(
    part,
    closeRect,
    (buttonPart) => text(buttonPart.frame, closeRect.x, closeRect.y, "[×]", popover.muted, closeRect),
    { value: "button:add-menu-close", label: "Close add surface menu" },
  );
}

interface TabContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly disabled?: boolean;
}

function buildTabContextMenuItems(part: RightPanelPart, surface: RightPanelSurface): readonly TabContextMenuItem[] {
  const all = part.api.surfaces();
  const index = all.findIndex((s) => s.id === surface.id);
  const items: TabContextMenuItem[] = [
    { id: "close", label: "Close tab" },
    { id: "close-others", label: "Close other tabs", disabled: all.length <= 1 },
    { id: "close-to-right", label: "Close tabs to right", disabled: index < 0 || index >= all.length - 1 },
    { id: "close-all", label: "Close all tabs", disabled: all.length === 0 },
  ];
  if (surface.kind === "file") {
    items.push({ id: "copy-path", label: "Copy path" });
  }
  items.push(
    { id: "move-left", label: "Move tab left", disabled: index <= 0 },
    { id: "move-right", label: "Move tab right", disabled: index < 0 || index >= all.length - 1 },
  );
  return items;
}

function drawTabContextMenu(part: RightPanelPart): void {
  const targetId = part.state.tabContextMenuSurfaceId;
  if (targetId === null) return;
  if (part.rect.rows < 3) {
    part.state.tabContextMenuSurfaceId = null;
    return;
  }
  const surface = part.api.surfaces().find((s) => s.id === targetId);
  if (!surface) {
    part.state.tabContextMenuSurfaceId = null;
    return;
  }
  const items = buildTabContextMenuItems(part, surface);
  const { frame } = part;
  const state = part.props.state;
  const surfaces = createT3Styles(frame, resolveT3ThemeMode({ theme: (state.clientSettings as { readonly theme?: unknown } | undefined)?.theme })).surfaces;
  const popover = surfaces.popover;
  const selectedPalette = surfaces.popoverSelected;
  const width = Math.min(28, Math.max(20, part.rect.columns - 2));
  const x = part.rect.x + 1;
  const y = part.rect.y;
  const height = Math.min(items.length + 2, part.rect.rows);
  const visibleRows = Math.max(1, height - 2);
  part.state.tabContextMenuRowsVisible = visibleRows;
  part.state.tabContextMenuCursor = Math.max(0, Math.min(items.length - 1, part.state.tabContextMenuCursor));
  part.state.tabContextMenuOffset = scrollIntoView(part.state.tabContextMenuOffset, part.state.tabContextMenuCursor, visibleRows, items.length);
  const menuRect: Rect = { x, y, columns: width, rows: height };
  const inner = Math.max(0, width - 2);
  renderOverlayBackdrop(frame, `${part.core.id}-tab-context-backdrop`, () => {
    part.state.tabContextMenuSurfaceId = null;
    frame.redraw();
  }, {
    label: "Dismiss tab context menu",
    onKey: (key) => part.api.handleBodyKey(key, part),
  });
  paint(frame, menuRect, popover.base);
  text(frame, x, y, `╭${"─".repeat(inner)}╮`, popover.border, menuRect);
  text(frame, x + 2, y, truncate(` ${rightPanelSurfaceTitle(surface)} `, Math.max(0, inner - 5)), popover.accent, menuRect);
  for (let row = 1; row < height - 1; row += 1) {
    text(frame, x, y + row, "│", popover.border, menuRect);
    text(frame, x + width - 1, y + row, "│", popover.border, menuRect);
  }
  if (height >= 2) text(frame, x, y + height - 1, `╰${"─".repeat(inner)}╯`, popover.border, menuRect);
  for (let rowIdx = 0; rowIdx < visibleRows; rowIdx += 1) {
    const index = part.state.tabContextMenuOffset + rowIdx;
    const item = items[index];
    if (!item) continue;
    const rowRect: Rect = { x: x + 1, y: y + 1 + rowIdx, columns: inner, rows: 1 };
    const selected = index === part.state.tabContextMenuCursor;
    RightPanel.MenuItem(
      part,
      rowRect,
      (menuPart) => {
        const rowStyle = item.disabled ? popover.muted : selected ? selectedPalette.selected : popover.text;
        paint(menuPart.frame, rowRect, rowStyle);
        text(menuPart.frame, rowRect.x, rowRect.y, truncate(` ${selected ? "›" : " "} ${item.label}`, rowRect.columns), rowStyle, rowRect);
      },
      { value: `tab-ctx:${item.id}:${encodeValue(surface.id)}`, label: item.label },
    );
  }
  const closeRect: Rect = { x: x + Math.max(0, width - 4), y, columns: Math.min(3, width), rows: 1 };
  RightPanel.Button(
    part,
    closeRect,
    (buttonPart) => text(buttonPart.frame, closeRect.x, closeRect.y, "[×]", popover.muted, closeRect),
    { value: "button:tab-ctx-close", label: "Close tab context menu" },
  );
}

function surfaceTabIcon(surface: RightPanelSurface): string {
  const icons = uiIcons();
  switch (surface.kind) {
    case "diff": return icons.categoryDiffs;
    case "files": return icons.folder;
    case "checkpoints": return icons.snooze;
    case "file": return fileIconGlyph(surface.relativePath).glyph;
    case "terminal": return icons.terminal;
    case "pull-request": return icons.pullRequest;
    case "issue": return icons.issue;
    case "thread": return icons.thread;
    case "workflow-run": return icons.tip;
  }
}

function drawTabBar(part: RightPanelPart, styles: AdaptiveDiffStyles): void {
  const { frame, rect } = part;
  paint(frame, rect, styles.background);
  const mode = part.state.panelStore.thread(part.api.threadKey()).mode;
  const controlsLabel = mode === "maximized" ? "[max]" : mode === "sheet" ? "[sheet]" : "[dock]";
  const panelCloseLabel = "[×]";
  const controlsWidth = 3 + 1 + widthOf(controlsLabel) + 1 + widthOf(panelCloseLabel) + 1;
  const tabEnd = rect.x + Math.max(0, rect.columns - controlsWidth);
  const counts = {
    diff: part.props.state.diffFiles.length,
    files: part.props.state.diffFiles.length > 0
      ? part.props.state.diffFiles.length
      : (part.props.state.workspaceFiles?.length ?? part.props.state.workspaceEntries?.length ?? 0),
    checkpoints: part.props.state.checkpoints?.length ?? 0,
  };
  const allSurfaces = part.api.surfaces();
  const activeSurfaceId = part.api.activeSurface()?.id;
  const activeIdx = Math.max(0, allSurfaces.findIndex((candidate) => candidate.id === activeSurfaceId));
  const availableTabWidth = Math.max(0, tabEnd - rect.x - 1);

  const meta = allSurfaces.map((surface) => {
    const count = surface.kind === "diff" ? counts.diff : surface.kind === "files" ? counts.files : surface.kind === "checkpoints" ? counts.checkpoints : null;
    const title = `${surfaceTabIcon(surface)} ${rightPanelSurfaceTitle(surface)}${count === null ? "" : ` (${count})`}`;
    const closeWidth = 2;
    const active = activeSurfaceId === surface.id;
    // 1-space left padding + title + " ×" (2 cols).
    return { surface, title, closeWidth, active, fullWidth: widthOf(title) + 1 + closeWidth };
  });

  // Compute a horizontal window that ALWAYS includes the active tab so it never clips off-screen.
  const activeItem = meta[activeIdx];
  const activeReserved = activeItem === undefined ? 0 : Math.min(activeItem.fullWidth, Math.max(6, availableTabWidth));
  const surfaceCount = Math.max(1, meta.length);
  const inactiveBudget = surfaceCount <= 1
    ? availableTabWidth
    : Math.max(7, Math.floor((availableTabWidth - activeReserved - (surfaceCount - 1)) / (surfaceCount - 1)));
  const desiredWidths = meta.map((item) =>
    Math.min(item.fullWidth, item.active ? Math.max(inactiveBudget, activeReserved) : inactiveBudget),
  );

  let windowStart = 0;
  let windowEnd = meta.length;
  const totalWidthOf = (from: number, to: number): number => {
    let sum = 0;
    for (let i = from; i < to; i += 1) {
      sum += (desiredWidths[i] ?? 0) + (i > from ? 1 : 0);
    }
    return sum;
  };
  if (meta.length > 0 && totalWidthOf(0, meta.length) > availableTabWidth) {
    // Anchor on the active tab and expand left/right inside availableTabWidth (reserving room for ‹ / › markers).
    windowStart = activeIdx;
    windowEnd = activeIdx + 1;
    const fitsWindow = (from: number, to: number): boolean => {
      const markerCols = (from > 0 ? 2 : 0) + (to < meta.length ? 2 : 0);
      return totalWidthOf(from, to) + markerCols <= availableTabWidth;
    };
    let expanded = true;
    while (expanded) {
      expanded = false;
      if (windowStart > 0 && fitsWindow(windowStart - 1, windowEnd)) {
        windowStart -= 1;
        expanded = true;
      }
      if (windowEnd < meta.length && fitsWindow(windowStart, windowEnd + 1)) {
        windowEnd += 1;
        expanded = true;
      }
    }
  }

  let x = rect.x + 1;
  if (windowStart > 0 && x + 2 <= tabEnd) {
    RightPanel.Button(
      part,
      { x, y: rect.y, columns: 1, rows: 1 },
      (btn) => text(btn.frame, btn.rect.x, btn.rect.y, "‹", styles.muted, btn.rect),
      { value: "button:tabs-prev", label: "Previous tab" },
    );
    x += 2;
  }
  const hasRightOverflow = windowEnd < meta.length;
  const effectiveTabEnd = hasRightOverflow ? Math.max(x, tabEnd - 2) : tabEnd;

  for (let i = windowStart; i < windowEnd; i += 1) {
    const item = meta[i]!;
    const remaining = effectiveTabEnd - x;
    if (remaining <= 0) break;
    if (remaining <= 3 && !item.active) break;
    const width = Math.min(desiredWidths[i] ?? item.fullWidth, remaining);
    const closeCols = width >= 5 ? Math.min(item.closeWidth, width - 3) : width >= 3 ? 1 : 0;
    const labelWidth = Math.max(1, width - closeCols);
    const tabStyle = item.active ? styles.tabActive : styles.tabInactive;
    RightPanel.Tab(
      part,
      { x, y: rect.y, columns: labelWidth, rows: 1 },
      (tabPart) => {
        paint(tabPart.frame, tabPart.rect, tabStyle);
        const padLeft = tabPart.rect.columns >= 4 ? 1 : 0;
        const innerCols = Math.max(1, tabPart.rect.columns - padLeft);
        text(
          tabPart.frame,
          tabPart.rect.x + padLeft,
          tabPart.rect.y,
          truncate(item.title, innerCols),
          tabStyle,
          tabPart.rect,
        );
      },
      { value: item.surface.id, label: item.title },
    );
    if (closeCols > 0 && width > labelWidth) {
      RightPanel.CloseButton(
        part,
        { x: x + labelWidth, y: rect.y, columns: closeCols, rows: 1 },
        (closePart) => {
          paint(closePart.frame, closePart.rect, tabStyle);
          text(closePart.frame, closePart.rect.x, closePart.rect.y, closeCols >= 2 ? " ×" : "×", tabStyle, closePart.rect);
        },
        { value: item.surface.id, label: `Close ${item.title}` },
      );
    }
    x += width + 1;
  }
  if (hasRightOverflow && effectiveTabEnd + 1 <= tabEnd) {
    RightPanel.Button(
      part,
      { x: effectiveTabEnd, y: rect.y, columns: 1, rows: 1 },
      (btn) => text(btn.frame, btn.rect.x, btn.rect.y, "›", styles.muted, btn.rect),
      { value: "button:tabs-next", label: "Next tab" },
    );
  }
  const addX = rect.x + Math.max(0, rect.columns - controlsWidth + 1);
  RightPanel.Button(
    part,
    { x: addX, y: rect.y, columns: 3, rows: 1 },
    (button) => text(button.frame, button.rect.x, button.rect.y, "[+]", styles.accent, button.rect),
    { value: "button:add-surface", label: "Add surface" },
  );
  RightPanel.Button(
    part,
    { x: addX + 4, y: rect.y, columns: widthOf(controlsLabel), rows: 1 },
    (button) => text(button.frame, button.rect.x, button.rect.y, controlsLabel, styles.muted, button.rect),
    { value: "button:dock-mode", label: "Cycle dock mode" },
  );
  const closePanelX = addX + 4 + widthOf(controlsLabel) + 1;
  RightPanel.Button(
    part,
    { x: closePanelX, y: rect.y, columns: 3, rows: 1 },
    (button) => text(button.frame, button.rect.x, button.rect.y, "[×]", styles.muted, button.rect),
    { value: "button:panel-close", label: "Close right panel" },
  );
}

function rightPanelColorMode(props: { readonly colorMode?: AdaptiveDiffColorMode; readonly state: TuiAppState }): AdaptiveDiffColorMode {
  if (props.colorMode !== undefined) return props.colorMode;
  const clientTheme = (props.state.clientSettings as { readonly theme?: unknown } | undefined)?.theme;
  if (clientTheme === "light" || clientTheme === "dark") return clientTheme;
  return inferAdaptiveDiffColorMode(props.state.settings.themeName);
}

function rightPanelColorScheme(state: TuiAppState): DiffColorScheme {
  return state.clientSettings?.diffColorScheme === "blue-orange" ? "blue-orange" : "red-green";
}

function paletteStyles(
  frame: Frame,
  mode: AdaptiveDiffColorMode,
  colorScheme: DiffColorScheme = "red-green",
): AdaptiveDiffStyles {
  return createAdaptiveDiffStyles(frame.styles, resolveAdaptiveDiffPalette({ mode, colorScheme }));
}

const rightPanelStoreSubscriptions = new WeakMap<RightPanelStore, WeakSet<Frame>>();

/**
 * Subscribes a frame to panel-store changes once. The listener only holds a WeakRef to the frame, so a
 * closed frame (and the app state reachable from it) is never pinned by the store's atom registry; the
 * subscription drops itself on the first notification after the frame is collected.
 */
function ensureRightPanelStoreSubscription(panelStore: RightPanelStore, frame: Frame): void {
  let subscribed = rightPanelStoreSubscriptions.get(panelStore);
  if (subscribed === undefined) {
    subscribed = new WeakSet<Frame>();
    rightPanelStoreSubscriptions.set(panelStore, subscribed);
  }
  if (subscribed.has(frame)) return;
  subscribed.add(frame);
  if (typeof WeakRef === "function") {
    const frameRef = new WeakRef(frame);
    const unsubscribe = panelStore.subscribe(() => {
      const live = frameRef.deref();
      if (live === undefined) unsubscribe();
      else live.redraw();
    });
    return;
  }
  panelStore.subscribe(() => {
    frame.redraw();
  });
}

export const RightPanel = definePrimitive({
  name: "t3-right-panel",
  state: (context: PrimitiveContext<RightPanelProps>): RightPanelState => {
    const preferred = context.props().preferredFilePath;
    const panelStore = context.props().rightPanelStore ?? getRightPanelStoreForIntegrationKey(context.props().actions);
    const panelThreadKey = rightPanelThreadKeyFor(context.props().state);
    panelStore.ensureThread(panelThreadKey);
    const initialTab = context.props().defaultActiveTab;
    if (initialTab !== undefined) {
      panelStore.activateSurface(panelThreadKey, initialTab);
    }
    return {
      activeTab: controllable(
        context,
        "activeTab",
        (props) => props.activeTab,
        context.props().defaultActiveTab ?? "diff",
        (props, value, details) => props.onActiveTabChange?.(value, details),
      ),
      selectedFilePath: preferred ?? null,
      ...(preferred === undefined ? {} : { lastPreferredFilePath: preferred }),
      selectorOpen: false,
      selectorOffset: 0,
      fileFilterActive: false,
      fileFilterQuery: "",
      fileCursor: 0,
      fileOffset: 0,
      fileRowsVisible: 1,
      diffOffset: 0,
      diffRowsVisible: 1,
      diffMaxOffset: 0,
      diffHunkHeaders: [],
      focusGeneration: 0,
      diffKeysActive: false,
      checkpointCursor: 0,
      checkpointOffset: 0,
      checkpointRowsVisible: 1,
      expandedCheckpointRunId: null,
      consumedCheckpointFocusKey: "",
      panelStore,
      panelThreadKey,
      fileViewerState: createFileViewerState(),
      addMenuOpen: false,
      addMenuCursor: 0,
      addMenuOffset: 0,
      addMenuRowsVisible: ADD_MENU_ITEMS.length,
      tabContextMenuSurfaceId: null,
      tabContextMenuCursor: 0,
      tabContextMenuOffset: 0,
      tabContextMenuRowsVisible: 8,
      diffWordWrap: false,
      diffIgnoreWhitespace: false,
      diffHideTests: false,
      diffCollapsed: context.props().state.clientSettings?.diffFilesCollapsed ?? false,
      collapsedDirs: new Set<string>(),
      prSubTab: "summary",
      prScrollOffset: 0,
      issueScrollOffset: 0,
      threadScrollOffset: 0,
    };
  },
  api: (context, state): RightPanelApi => {
    function props(): RightPanelProps {
      return context.props();
    }

    function diffFiles(): readonly DiffFileEntry[] {
      const files = props().state.diffFiles;
      const preferred = props().preferredFilePath;
      if (preferred !== state.lastPreferredFilePath) {
        state.lastPreferredFilePath = preferred;
        if (preferred !== undefined && files.some((file) => file.path === preferred)) {
          state.selectedFilePath = preferred;
        }
      }
      if (files.length === 0) {
        state.selectedFilePath = null;
      } else if (!files.some((file) => file.path === state.selectedFilePath)) {
        state.selectedFilePath = files[0]?.path ?? null;
      }
      return files;
    }

    function orderedFiles(): readonly DiffFileEntry[] {
      return orderRightPanelDiffFiles(diffFiles());
    }

    function orderedCheckpoints(): readonly T3ThreadCheckpointSummary[] {
      return [...(props().state.checkpoints ?? [])].sort((left, right) => {
        if (left.checkpointTurnCount !== right.checkpointTurnCount) {
          return right.checkpointTurnCount - left.checkpointTurnCount;
        }
        return String(right.runId).localeCompare(String(left.runId));
      });
    }

    function visibleDiffFiles(): readonly DiffFileEntry[] {
      const all = diffFiles();
      return state.diffHideTests ? all.filter((file) => !isTestFilePath(file.path)) : all;
    }

    function threadKey(): string {
      const next = rightPanelThreadKeyFor(props().state);
      if (next !== state.panelThreadKey) {
        state.panelThreadKey = next;
        // Reset transient per-thread UI state so menus, filters, scroll offsets and reveals never leak across threads.
        state.selectorOpen = false;
        state.selectorOffset = 0;
        state.diffOffset = 0;
        state.diffMaxOffset = 0;
        state.diffHunkHeaders = [];
        state.diffCollapsed = props().state.clientSettings?.diffFilesCollapsed ?? false;
        state.fileFilterActive = false;
        state.fileFilterQuery = "";
        state.fileCursor = 0;
        state.fileOffset = 0;
        state.collapsedDirs.clear();
        state.prSubTab = "summary";
        state.prScrollOffset = 0;
        state.issueScrollOffset = 0;
        state.threadScrollOffset = 0;
        state.fileViewerState = createFileViewerState();
        state.checkpointCursor = 0;
        state.checkpointOffset = 0;
        state.addMenuOpen = false;
        state.addMenuCursor = 0;
        state.addMenuOffset = 0;
        state.tabContextMenuSurfaceId = null;
        state.tabContextMenuCursor = 0;
        state.tabContextMenuOffset = 0;
      }
      state.panelStore.ensureThread(next);
      return next;
    }

    function surfaces(): readonly RightPanelSurface[] {
      return state.panelStore.surfaces(threadKey());
    }

    function activeSurface(): RightPanelSurface | null {
      return state.panelStore.activeSurface(threadKey());
    }

    function syncControlled(): void {
      const controlled = props().activeTab;
      if (controlled !== undefined && controlled !== activeSurface()?.id) {
        selectTab(controlled, null);
      }
    }

    function activeTab(): RightPanelTab {
      syncControlled();
      return activeSurface()?.id ?? state.activeTab.get();
    }

    function selectedFileIndex(): number {
      const files = visibleDiffFiles();
      const index = files.findIndex((file) => file.path === state.selectedFilePath);
      return index < 0 ? 0 : index;
    }

    function selectedFile(): DiffFileEntry | null {
      const files = visibleDiffFiles();
      return files[selectedFileIndex()] ?? null;
    }

    function bodyId(part: RightPanelPart): string {
      return `${part.core.id}/body`;
    }

    function focusForTab(part: RightPanelPart | undefined, tab: RightPanelTab): void {
      if (!part) return;
      part.frame.focused = bodyId(part);
    }

    function selectTab(tab: RightPanelTab, key: Key | null = null, part?: RightPanelPart): boolean {
      const keyForThread = threadKey();
      let surface = surfaces().find((candidate) => candidate.id === tab) ?? surfaces().find((candidate) => candidate.kind === tab);
      if (surface === undefined && (tab === "diff" || tab === "files" || tab === "checkpoints")) {
        surface = state.panelStore.open(keyForThread, tab as "diff" | "files" | "checkpoints", false);
      }
      if (surface === undefined && tab.startsWith("file:")) {
        surface = state.panelStore.openFile(keyForThread, tab.slice("file:".length), null);
      }
      if (surface === undefined) return false;
      const changed = activeSurface()?.id !== surface.id;
      state.panelStore.activateSurface(keyForThread, surface.id);
      const handled = changed
        ? state.activeTab.set(surface.id, key?.mouse ? "item-press" : key ? "list-navigation" : "imperative", key)
        : true;
      if (surface.kind !== "diff") state.diffKeysActive = false;
      if (surface.kind === "file") state.fileViewerState = createFileViewerState();
      focusForTab(part, surface.id);
      context.redraw();
      return handled;
    }

    function cycleTab(delta: number, key: Key | null = null, part?: RightPanelPart): boolean {
      const tabs = surfaces();
      if (tabs.length === 0) return false;
      const activeId = activeSurface()?.id ?? tabs[0]?.id ?? "diff";
      const index = Math.max(0, tabs.findIndex((surface) => surface.id === activeId));
      const next = tabs[(index + delta + tabs.length) % tabs.length];
      return next === undefined ? false : selectTab(next.id, key, part);
    }

    function openWorkspaceFile(path: string, line?: number | null, key: Key | null = null, part?: RightPanelPart): boolean {
      const keyForThread = threadKey();
      const had = surfaces().some((surface) => surface.kind === "file" && surface.relativePath === path);
      const surface = state.panelStore.openFile(keyForThread, path, line);
      if (!had || line !== null) state.fileViewerState = createFileViewerState();
      state.activeTab.set(surface.id, key?.mouse ? "item-press" : key ? "list-navigation" : "imperative", key);
      state.diffKeysActive = false;
      focusForTab(part, surface.id);
      context.redraw();
      return true;
    }

    function openSurfaceKind(kind: RightPanelSurface["kind"], key: Key | null = null, part?: RightPanelPart): boolean {
      const keyForThread = threadKey();
      const appState = props().state;
      if (!isAddMenuItemAvailable(appState, kind)) return false;
      switch (kind) {
        case "diff": case "files": case "checkpoints":
          state.panelStore.open(keyForThread, kind, true);
          break;
        case "terminal":
          state.panelStore.openTerminal(keyForThread);
          break;
        case "pull-request": {
          const entry = pullRequestEntriesOfState(appState)[0];
          state.panelStore.openPullRequest(keyForThread, {
            key: entry?.key ?? "unassigned",
            ...(entry?.environmentId === undefined ? {} : { environmentId: entry.environmentId }),
            ...(entry?.projectId === undefined ? {} : { projectId: entry.projectId }),
            ...(entry?.repository === undefined ? {} : { repository: entry.repository }),
            ...(entry?.number === undefined ? {} : { number: entry.number }),
            title: entry?.title,
            ...(entry?.url === undefined ? {} : { url: entry.url }),
          });
          break;
        }
        case "issue": {
          const entry = issueEntriesOfState(appState)[0];
          state.panelStore.openIssue(keyForThread, {
            key: entry?.key ?? "unassigned",
            ...(entry?.environmentId === undefined ? {} : { environmentId: entry.environmentId }),
            ...(entry?.projectId === undefined ? {} : { projectId: entry.projectId }),
            ...(entry?.tracker === undefined ? {} : { tracker: entry.tracker }),
            ...(entry?.scope === undefined ? {} : { scope: entry.scope }),
            title: entry?.title,
            ...(entry?.url === undefined ? {} : { url: entry.url }),
          });
          break;
        }
        case "thread":
          state.panelStore.openThread(keyForThread, appState.activeThreadId ?? "active", activeThreadOf(appState)?.title ?? undefined);
          break;
        case "workflow-run": {
          const entry = workflowEntriesOfState(appState)[0];
          state.panelStore.openWorkflowRun(keyForThread, {
            runId: entry?.runId ?? "unassigned",
            title: entry?.title,
            ...(entry?.environmentId === undefined ? {} : { environmentId: entry.environmentId }),
            ...(entry?.threadId === undefined ? {} : { threadId: entry.threadId }),
          });
          break;
        }
        default:
          return false;
      }
      state.addMenuOpen = false;
      const active = activeSurface();
      if (active) state.activeTab.set(active.id, key?.mouse ? "item-press" : key ? "list-navigation" : "imperative", key);
      focusForTab(part, kind);
      context.redraw();
      return true;
    }

    function closeSurface(surfaceId: string, _key: Key | null = null, part?: RightPanelPart): boolean {
      const closed = state.panelStore.closeSurface(threadKey(), surfaceId);
      if (closed) {
        const active = activeSurface();
        if (active) state.activeTab.set(active.id, "imperative", null);
        focusForTab(part, active?.id ?? "diff");
        context.redraw();
      }
      return closed;
    }

    function closeActiveSurface(key: Key | null = null, part?: RightPanelPart): boolean {
      const active = activeSurface();
      return active === null ? false : closeSurface(active.id, key, part);
    }

    function moveTab(surfaceId: string, direction: "left" | "right", _key: Key | null = null, part?: RightPanelPart): boolean {
      const moved = state.panelStore.moveTab(threadKey(), surfaceId, direction);
      if (moved) {
        if (part) part.frame.redraw();
        context.redraw();
      }
      return moved;
    }

    function openTabContextMenu(surfaceId: string, part?: RightPanelPart): void {
      state.addMenuOpen = false;
      state.tabContextMenuSurfaceId = surfaceId;
      state.tabContextMenuCursor = 0;
      state.tabContextMenuOffset = 0;
      if (part) part.frame.focused = bodyId(part);
      context.redraw();
    }

    function activateTabContextMenuAction(actionId: string, surfaceId: string, key: Key | null = null, part?: RightPanelPart): boolean {
      const keyForThread = threadKey();
      const target = surfaces().find((s) => s.id === surfaceId);
      state.tabContextMenuSurfaceId = null;
      if (!target) return false;
      switch (actionId) {
        case "close":
          return closeSurface(surfaceId, key, part);
        case "close-others": {
          const ok = state.panelStore.closeOtherTabs(keyForThread, surfaceId);
          if (ok) {
            const active = activeSurface();
            if (active) state.activeTab.set(active.id, "imperative", null);
            context.redraw();
          }
          return ok;
        }
        case "close-to-right": {
          const ok = state.panelStore.closeTabsToRight(keyForThread, surfaceId);
          if (ok) {
            const active = activeSurface();
            if (active) state.activeTab.set(active.id, "imperative", null);
            context.redraw();
          }
          return ok;
        }
        case "close-all": {
          const ok = state.panelStore.closeAllTabs(keyForThread);
          if (ok) context.redraw();
          return ok;
        }
        case "copy-path":
          if (target.kind === "file" && part) {
            part.frame.copy(target.relativePath);
            return true;
          }
          return false;
        case "move-left":
          return moveTab(surfaceId, "left", key, part);
        case "move-right":
          return moveTab(surfaceId, "right", key, part);
        default:
          return false;
      }
    }

    function handleTabContextMenuKey(key: Key, part: RightPanelPart): boolean {
      const targetId = state.tabContextMenuSurfaceId;
      if (targetId === null) return false;
      const target = surfaces().find((s) => s.id === targetId);
      if (!target) {
        state.tabContextMenuSurfaceId = null;
        return true;
      }
      const items = buildTabContextMenuItems(part, target);
      if (key.name === "escape") {
        state.tabContextMenuSurfaceId = null;
        context.redraw();
        return true;
      }
      if (key.name === "up" || (key.name === "char" && characterOf(key) === "k")) {
        state.tabContextMenuCursor = Math.max(0, state.tabContextMenuCursor - 1);
        state.tabContextMenuOffset = scrollIntoView(state.tabContextMenuOffset, state.tabContextMenuCursor, Math.max(1, state.tabContextMenuRowsVisible), items.length);
        context.redraw();
        return true;
      }
      if (key.name === "down" || (key.name === "char" && characterOf(key) === "j")) {
        state.tabContextMenuCursor = Math.min(items.length - 1, state.tabContextMenuCursor + 1);
        state.tabContextMenuOffset = scrollIntoView(state.tabContextMenuOffset, state.tabContextMenuCursor, Math.max(1, state.tabContextMenuRowsVisible), items.length);
        context.redraw();
        return true;
      }
      if (key.name === "enter") {
        const item = items[state.tabContextMenuCursor];
        if (!item || item.disabled) return true;
        return activateTabContextMenuAction(item.id, target.id, key, part);
      }
      return true;
    }

    function reopenLastClosedTab(_key: Key | null = null, part?: RightPanelPart): boolean {
      const restored = state.panelStore.reopenLastClosedTab(threadKey());
      if (restored === null) return false;
      state.activeTab.set(restored.id, "imperative", null);
      focusForTab(part, restored.id);
      context.redraw();
      return true;
    }

    function cycleDockMode(): RightPanelDockMode {
      return state.panelStore.cycleMode(threadKey());
    }

    function toggleAddMenu(open = !state.addMenuOpen, part?: RightPanelPart): void {
      state.addMenuOpen = open;
      state.addMenuCursor = 0;
      state.addMenuOffset = 0;
      // Opened from the tab bar's [+]: the body owns the menu, so arrows/Enter/Esc must reach it.
      if (open && part) part.frame.focused = bodyId(part);
      context.redraw();
    }

    function handleAddMenuKey(key: Key, part: RightPanelPart): boolean {
      if (key.name === "escape") {
        toggleAddMenu(false);
        return true;
      }
      if (key.name === "up" || (key.name === "char" && characterOf(key) === "k")) {
        state.addMenuCursor = Math.max(0, state.addMenuCursor - 1);
        state.addMenuOffset = scrollIntoView(state.addMenuOffset, state.addMenuCursor, Math.max(1, state.addMenuRowsVisible), ADD_MENU_ITEMS.length);
        context.redraw();
        return true;
      }
      if (key.name === "down" || (key.name === "char" && characterOf(key) === "j")) {
        state.addMenuCursor = Math.min(ADD_MENU_ITEMS.length - 1, state.addMenuCursor + 1);
        state.addMenuOffset = scrollIntoView(state.addMenuOffset, state.addMenuCursor, Math.max(1, state.addMenuRowsVisible), ADD_MENU_ITEMS.length);
        context.redraw();
        return true;
      }
      if (key.name === "enter") {
        const item = ADD_MENU_ITEMS[state.addMenuCursor] ?? ADD_MENU_ITEMS[0];
        if (item === undefined || !isAddMenuItemAvailable(props().state, item.kind)) return true;
        return openSurfaceKind(item.kind, key, part);
      }
      if (!key.ctrl && !key.alt && key.name === "char") {
        const ch = characterOf(key).toUpperCase();
        const item = ADD_MENU_ITEMS.find((candidate) => candidate.shortcut === ch);
        if (item !== undefined && isAddMenuItemAvailable(props().state, item.kind)) {
          return openSurfaceKind(item.kind, key, part);
        }
      }
      return true;
    }

    function activateAddMenuItem(value: string, key: Key | null = null, part?: RightPanelPart): boolean {
      if (value.startsWith("tab-ctx:")) {
        const payload = value.slice("tab-ctx:".length);
        const sep = payload.indexOf(":");
        if (sep < 0) return false;
        const actionId = payload.slice(0, sep);
        const surfaceId = decodeValue(payload.slice(sep + 1));
        return activateTabContextMenuAction(actionId, surfaceId, key, part);
      }
      if (!value.startsWith("add-surface:")) return false;
      return openSurfaceKind(value.slice("add-surface:".length) as RightPanelSurface["kind"], key, part);
    }

    function selectDiffFile(path: string, key: Key | null = null, part?: RightPanelPart): boolean {
      if (!diffFiles().some((file) => file.path === path)) return false;
      if (state.selectedFilePath !== path) state.diffOffset = 0;
      state.selectedFilePath = path;
      state.selectorOpen = false;
      if (part) part.frame.focused = bodyId(part);
      context.redraw();
      return true;
    }

    function openFileInDiff(path: string, key: Key | null = null, part?: RightPanelPart): boolean {
      if (!selectDiffFile(path, key, part)) return false;
      return selectTab("diff", key, part);
    }

    function toggleDiffLayout(): void {
      const current = props().state.settings.diffLayout;
      props().actions.updateDiffLayout(current === "split" ? "unified" : "split");
    }

    function openDiffModal(): void {
      const file = selectedFile();
      props().actions.setModal({
        kind: "diff",
        ...(file ? { filePath: file.path } : {}),
      });
    }

    interface FileTreeDirNode {
      readonly path: string;
      readonly name: string;
      readonly dirs: Map<string, FileTreeDirNode>;
      readonly files: { readonly path: string; readonly name: string; readonly diffFile?: DiffFileEntry }[];
    }

    function allFolderPaths(): string[] {
      const dirs = new Set<string>();
      const addParents = (p: string): void => {
        const parts = p.split("/").filter(Boolean);
        let cur = "";
        for (let i = 0; i < parts.length - 1; i += 1) {
          cur = cur ? `${cur}/${parts[i]}` : (parts[i] ?? "");
          if (cur) dirs.add(cur);
        }
      };
      for (const f of orderedFiles()) addParents(f.path);
      for (const p of props().state.workspaceFiles ?? []) addParents(p);
      for (const e of props().state.workspaceEntries ?? []) {
        if (e.kind === "directory") dirs.add(e.path.replace(/\/+$/u, ""));
        else addParents(e.path);
      }
      return [...dirs];
    }

    function fileRows(): readonly RightPanelFileRow[] {
      const query = state.fileFilterQuery.trim().toLowerCase();
      const matches = (path: string) => query.length === 0 || path.toLowerCase().includes(query);
      const changedList = orderedFiles().filter((file) => matches(file.path));
      const changedPathsSet = new Set(orderedFiles().map((file) => file.path));
      const allPaths = new Set<string>();
      const dirPaths = new Set<string>();
      const addPathEntry = (rawPath: string, isDir: boolean): void => {
        const cleaned = rawPath.replace(/\/+$/u, "");
        if (!cleaned || cleaned === ".") return;
        if (!matches(cleaned)) return;
        if (isDir) dirPaths.add(cleaned);
        else if (!changedPathsSet.has(cleaned)) allPaths.add(cleaned);
      };
      for (const path of props().state.workspaceFiles ?? []) {
        addPathEntry(path, path.endsWith("/"));
      }
      for (const entry of props().state.workspaceEntries ?? []) {
        addPathEntry(entry.path, entry.kind === "directory" || entry.path.endsWith("/"));
      }

      const root: FileTreeDirNode = { path: "", name: "", dirs: new Map(), files: [] };
      const ensureDir = (dirPath: string): FileTreeDirNode => {
        const parts = dirPath.split("/").filter(Boolean);
        let node = root;
        let running = "";
        for (const seg of parts) {
          running = running ? `${running}/${seg}` : seg;
          let child = node.dirs.get(seg);
          if (!child) {
            child = { path: running, name: seg, dirs: new Map(), files: [] };
            node.dirs.set(seg, child);
          }
          node = child;
        }
        return node;
      };
      for (const dirPath of [...dirPaths].sort((a, b) => a.localeCompare(b))) {
        ensureDir(dirPath);
      }
      const sortedPaths = [...allPaths].sort((a, b) => a.localeCompare(b));
      for (const fullPath of sortedPaths) {
        const parts = fullPath.split("/").filter(Boolean);
        if (parts.length === 0) continue;
        const parentNode = parts.length > 1 ? ensureDir(parts.slice(0, -1).join("/")) : root;
        const fileName = parts[parts.length - 1] ?? fullPath;
        parentNode.files.push({
          path: fullPath,
          name: fileName,
        });
      }

      const rows: RightPanelFileRow[] = [];
      if (changedList.length > 0) {
        rows.push({ kind: "header", label: `Changed (${changedList.length})` });
        for (const file of changedList) rows.push({ kind: "changed", file });
      }
      const workspaceTotalCount = allPaths.size > 0 ? allPaths.size : dirPaths.size;
      if (workspaceTotalCount > 0) {
        rows.push({ kind: "header", label: `Workspace (${workspaceTotalCount})` });
        const countDescendants = (dir: FileTreeDirNode): number => {
          let count = dir.files.length;
          for (const sub of dir.dirs.values()) count += countDescendants(sub);
          return count;
        };
        const visit = (dir: FileTreeDirNode, depth: number): void => {
          const subDirs = [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
          for (const sub of subDirs) {
            const expanded = query.length > 0 || !state.collapsedDirs.has(sub.path);
            rows.push({
              kind: "folder",
              path: sub.path,
              name: sub.name,
              depth,
              expanded,
              childCount: countDescendants(sub),
            });
            if (expanded) visit(sub, depth + 1);
          }
          const files = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
          for (const f of files) {
            rows.push({
              kind: "file",
              path: f.path,
              name: f.name,
              depth,
              ...(f.diffFile === undefined ? {} : { diffFile: f.diffFile }),
            });
          }
        };
        visit(root, 0);
      }
      state.fileCursor = normalizeCursor(rows, state.fileCursor, selectableFileRow as (row: never) => boolean);
      return rows;
    }

    function moveFileCursor(delta: number): boolean {
      const rows = fileRows();
      const next = moveCursor(rows, state.fileCursor, delta, selectableFileRow as (row: never) => boolean);
      if (next === state.fileCursor) return false;
      state.fileCursor = next;
      return true;
    }

    function toggleFolderDir(dirPath: string): boolean {
      if (state.collapsedDirs.has(dirPath)) state.collapsedDirs.delete(dirPath);
      else state.collapsedDirs.add(dirPath);
      context.redraw();
      return true;
    }

    function activateFileRow(row: RightPanelFileRow | undefined, key: Key | null, part: RightPanelPart): boolean {
      if (!row) return false;
      if (row.kind === "folder") return toggleFolderDir(row.path);
      if (row.kind === "file") {
        if (row.diffFile) return openFileInDiff(row.path, key, part);
        return openWorkspaceFile(row.path, undefined, key, part);
      }
      if (row.kind === "changed") return openFileInDiff(row.file.path, key, part);
      if (row.kind === "workspace") return openWorkspaceFile(row.path, undefined, key, part);
      return false;
    }

    function activateFileRowValue(value: string, key: Key | null, part: RightPanelPart): boolean {
      if (value.startsWith("diff-selector:")) {
        return selectDiffFile(encodedPayload(value, "diff-selector:"), key, part);
      }
      if (value.startsWith("tree-folder:")) {
        const dirPath = encodedPayload(value, "tree-folder:");
        const index = fileRows().findIndex((row) => row.kind === "folder" && row.path === dirPath);
        if (index >= 0) state.fileCursor = index;
        return toggleFolderDir(dirPath);
      }
      if (value.startsWith("tree-file:")) {
        const path = encodedPayload(value, "tree-file:");
        const rows = fileRows();
        const index = rows.findIndex((row) => row.kind === "file" && row.path === path);
        if (index >= 0) state.fileCursor = index;
        const row = rows[index];
        return activateFileRow(row, key, part);
      }
      if (value.startsWith("changed-file:")) {
        return openFileInDiff(encodedPayload(value, "changed-file:"), key, part);
      }
      if (value.startsWith("workspace-file:")) {
        const path = encodedPayload(value, "workspace-file:");
        const index = fileRows().findIndex((row) => (row.kind === "workspace" || row.kind === "file") && row.path === path);
        if (index >= 0) state.fileCursor = index;
        return openWorkspaceFile(path, undefined, key, part);
      }
      return false;
    }

    function handleFilesKey(key: Key, part: RightPanelPart): boolean {
      const char = characterOf(key);
      const navigation = (delta: number): boolean => moveFileCursor(delta);
      if (state.fileFilterActive) {
        if (key.name === "escape") {
          state.fileFilterActive = false;
          state.fileFilterQuery = "";
          state.fileCursor = 0;
          state.fileOffset = 0;
          return true;
        }
        if (key.name === "backspace") {
          state.fileFilterQuery = state.fileFilterQuery.slice(0, -1);
          state.fileCursor = 0;
          state.fileOffset = 0;
          return true;
        }
        if (key.name === "enter") {
          const row = fileRows()[state.fileCursor];
          state.fileFilterActive = false;
          return activateFileRow(row, key, part) || true;
        }
        if (key.name === "up") return navigation(-1);
        if (key.name === "down") return navigation(1);
        if (key.name === "pageup") return navigation(-Math.max(1, state.fileRowsVisible));
        if (key.name === "pagedown") return navigation(Math.max(1, state.fileRowsVisible));
        if (key.name === "home" || key.name === "end") {
          const rows = fileRows();
          state.fileCursor = boundaryCursor(rows, key.name === "end", selectableFileRow as (row: never) => boolean);
          return true;
        }
        if (key.name === "char" && key.text && !key.ctrl && !key.alt) {
          state.fileFilterQuery += key.text;
          state.fileCursor = 0;
          state.fileOffset = 0;
          return true;
        }
        return true;
      }

      if (key.name === "char" && key.text === "E" && !key.ctrl && !key.alt) {
        state.collapsedDirs.clear();
        context.redraw();
        return true;
      }
      if (key.name === "char" && key.text === "Z" && !key.ctrl && !key.alt) {
        for (const dir of allFolderPathsForState(props().state, orderedFiles())) state.collapsedDirs.add(dir);
        context.redraw();
        return true;
      }
      if (key.name === "char" && char === "/" && !key.ctrl && !key.alt) {
        state.fileFilterActive = true;
        state.fileFilterQuery = "";
        state.fileCursor = 0;
        state.fileOffset = 0;
        return true;
      }
      if (key.name === "left") {
        const rows = fileRows();
        const cur = rows[state.fileCursor];
        if (cur?.kind === "folder" && cur.expanded) {
          state.collapsedDirs.add(cur.path);
          context.redraw();
          return true;
        }
        const curPath = cur?.kind === "folder" || cur?.kind === "file" ? cur.path : "";
        const parentSlash = curPath.lastIndexOf("/");
        if (parentSlash > 0) {
          const parentPath = curPath.slice(0, parentSlash);
          const parentIdx = rows.findIndex((r) => r.kind === "folder" && r.path === parentPath);
          if (parentIdx >= 0) {
            state.fileCursor = parentIdx;
            return true;
          }
        }
        return false;
      }
      if (key.name === "right") {
        const rows = fileRows();
        const cur = rows[state.fileCursor];
        if (cur?.kind === "folder" && !cur.expanded) {
          state.collapsedDirs.delete(cur.path);
          context.redraw();
          return true;
        }
        return false;
      }
      if (key.name === "up") return navigation(-1);
      if (key.name === "down") return navigation(1);
      if (key.name === "pageup") return navigation(-Math.max(1, state.fileRowsVisible));
      if (key.name === "pagedown") return navigation(Math.max(1, state.fileRowsVisible));
      if (key.name === "home" || key.name === "end") {
        const rows = fileRows();
        state.fileCursor = boundaryCursor(rows, key.name === "end", selectableFileRow as (row: never) => boolean);
        return true;
      }
      if (key.name === "enter") return activateFileRow(fileRows()[state.fileCursor], key, part);
      return false;
    }

    function checkpointRows(): readonly RightPanelCheckpointRow[] {
      const checkpoints = orderedCheckpoints();
      const keyForThread = threadKey();
      const panelThread = state.panelStore.thread(keyForThread);
      const requestKey = `${keyForThread}#${panelThread.focusCheckpointRequestId ?? 0}`;
      const focusRunId = panelThread.focusCheckpointRunId !== undefined &&
        requestKey !== state.consumedCheckpointFocusKey &&
        checkpoints.some((summary) => String(summary.runId) === panelThread.focusCheckpointRunId)
        ? panelThread.focusCheckpointRunId
        : undefined;
      if (focusRunId !== undefined) state.expandedCheckpointRunId = focusRunId;
      if (state.expandedCheckpointRunId !== null && !checkpoints.some((summary) => String(summary.runId) === state.expandedCheckpointRunId)) {
        state.expandedCheckpointRunId = null;
      }
      const rows: RightPanelCheckpointRow[] = [];
      for (const summary of checkpoints) {
        rows.push({ kind: "checkpoint", summary });
        if (state.expandedCheckpointRunId !== String(summary.runId)) continue;
        rows.push({ kind: "checkpoint-actions", summary });
        for (const file of summary.files) rows.push({ kind: "checkpoint-file", summary, file });
        const totals = checkpointTotals(summary);
        if (summary.files.length === 0) {
          rows.push({ kind: "info", label: "(no files recorded)" });
        } else if (totals.count > summary.files.length) {
          rows.push({ kind: "info", label: `… ${totals.count - summary.files.length} more files` });
        }
      }
      if (focusRunId !== undefined) {
        // Consume the focus request locally (never write back to the store while drawing) and scroll
        // so the header and its expanded files are visible together when they fit.
        state.consumedCheckpointFocusKey = requestKey;
        const headerIndex = rows.findIndex((row) => row.kind === "checkpoint" && String(row.summary.runId) === focusRunId);
        if (headerIndex >= 0) {
          let endIndex = headerIndex;
          while (rows[endIndex + 1] !== undefined && rows[endIndex + 1]?.kind !== "checkpoint") endIndex += 1;
          const visible = Math.max(1, state.checkpointRowsVisible);
          state.checkpointCursor = headerIndex;
          state.checkpointOffset = Math.max(0, Math.min(headerIndex, rows.length - visible));
          if (endIndex - headerIndex + 1 > visible) state.checkpointOffset = headerIndex;
        }
      }
      state.checkpointCursor = normalizeCursor(rows, state.checkpointCursor, selectableCheckpointRow as (row: never) => boolean);
      return rows;
    }

    function moveCheckpointCursor(delta: number): boolean {
      const rows = checkpointRows();
      const next = moveCursor(rows, state.checkpointCursor, delta, selectableCheckpointRow as (row: never) => boolean);
      if (next === state.checkpointCursor) return false;
      state.checkpointCursor = next;
      return true;
    }

    function activateCheckpointRow(row: RightPanelCheckpointRow | undefined, key: Key | null, part: RightPanelPart): boolean {
      if (!row) return false;
      if (row.kind === "checkpoint") {
        const runId = String(row.summary.runId);
        state.expandedCheckpointRunId = state.expandedCheckpointRunId === runId ? null : runId;
        context.redraw();
        return true;
      }
      if (row.kind === "checkpoint-file") {
        const matching = diffFiles().some((file) => file.path === row.file.path);
        return matching ? openFileInDiff(row.file.path, key, part) : true;
      }
      return false;
    }

    function activateCheckpointRowValue(value: string, key: Key | null, part: RightPanelPart): boolean {
      if (value.startsWith("checkpoint-file:")) {
        const payload = value.slice("checkpoint-file:".length);
        const separator = payload.indexOf(":");
        const path = decodeValue(payload.slice(separator + 1));
        const row = checkpointRows().find((candidate) => candidate.kind === "checkpoint-file" && candidate.file.path === path);
        return activateCheckpointRow(row, key, part);
      }
      if (value.startsWith("checkpoint:")) {
        const runId = encodedPayload(value, "checkpoint:");
        const row = checkpointRows().find((candidate) => candidate.kind === "checkpoint" && String(candidate.summary.runId) === runId);
        return activateCheckpointRow(row, key, part);
      }
      return false;
    }

    function handleCheckpointsKey(key: Key, part: RightPanelPart): boolean {
      if (key.name === "up") return moveCheckpointCursor(-1);
      if (key.name === "down") return moveCheckpointCursor(1);
      if (key.name === "pageup") return moveCheckpointCursor(-Math.max(1, state.checkpointRowsVisible));
      if (key.name === "pagedown") return moveCheckpointCursor(Math.max(1, state.checkpointRowsVisible));
      if (key.name === "home" || key.name === "end") {
        const rows = checkpointRows();
        state.checkpointCursor = boundaryCursor(rows, key.name === "end", selectableCheckpointRow as (row: never) => boolean);
        return true;
      }
      if (key.name === "enter") return activateCheckpointRow(checkpointRows()[state.checkpointCursor], key, part);
      return false;
    }

    function handleDiffKey(key: Key, part: RightPanelPart): boolean {
      const char = characterOf(key);
      const ctrlPrevious = key.ctrl && char === "p";
      const ctrlNext = key.ctrl && char === "n";
      if (key.ctrl && !ctrlPrevious && !ctrlNext) return false;
      if (key.alt) return false;
      const scrollBy = (delta: number): boolean => {
        state.diffOffset = Math.max(0, Math.min(state.diffMaxOffset, state.diffOffset + delta));
        context.redraw();
        return true;
      };
      const moveFile = (delta: number): boolean => {
        const files = visibleDiffFiles();
        if (files.length === 0) return false;
        const current = selectedFileIndex();
        const next = files[(current + delta + files.length) % files.length];
        if (!next) return false;
        return selectDiffFile(next.path, key, part);
      };
      if (state.selectorOpen) {
        if (key.name === "escape" || key.name === "enter") {
          state.selectorOpen = false;
          return true;
        }
        if (key.name === "up" || ctrlPrevious || char === "k") {
          previewDiffFile(part, -1, true);
          return true;
        }
        if (key.name === "down" || ctrlNext || char === "j") {
          previewDiffFile(part, 1, true);
          return true;
        }
      }
      const jumpHunk = (delta: number): boolean => {
        const selected = selectedFile();
        const rawParsed = selected ? parsedRightPanelDiff(selected) : null;
        const parsed = rawParsed && state.diffIgnoreWhitespace ? filterWhitespaceFromParsedDiff(rawParsed) : rawParsed;
        const headers = state.diffHunkHeaders.length > 0 ? state.diffHunkHeaders : parsed ? hunkHeaderRows(parsed) : [];
        if (headers.length === 0) return false;
        if (delta > 0) {
          const next = headers.find((header) => header.row > state.diffOffset);
          if (!next) return false;
          state.diffOffset = Math.max(0, Math.min(state.diffMaxOffset, next.row));
          return true;
        }
        const atCurrent = headers.some((header) => header.row === state.diffOffset);
        const candidates = headers.filter((header) => (atCurrent ? header.row < state.diffOffset : header.row <= state.diffOffset));
        const previous = candidates.at(-1);
        if (!previous) return false;
        state.diffOffset = Math.max(0, Math.min(state.diffMaxOffset, previous.row));
        return true;
      };
      const draftCommentForSelectedLine = (): boolean => {
        const selected = selectedFile();
        if (!selected || !props().actions.insertComposerText) return false;
        const rawParsed = parsedRightPanelDiff(selected);
        const parsed = rawParsed && state.diffIgnoreWhitespace ? filterWhitespaceFromParsedDiff(rawParsed) : rawParsed;
        if (!parsed) return false;
        const flatLines: { readonly line: ParsedDiffFile["hunks"][number]["lines"][number] | undefined }[] = [];
        for (const hunk of parsed.hunks) {
          flatLines.push({ line: hunk.lines[0] });
          for (const l of hunk.lines) flatLines.push({ line: l });
        }
        const entry = flatLines[Math.min(Math.max(0, state.diffOffset), Math.max(0, flatLines.length - 1))];
        const lineNo = entry?.line?.newLineNo ?? entry?.line?.oldLineNo ?? 1;
        const excerpt = entry?.line?.text ? `\n> ${entry.line.text}` : "";
        props().actions.insertComposerText?.(`In ${selected.path}:${lineNo}:${excerpt}\n`);
        return true;
      };
      if (state.diffKeysActive) {
        const selected = selectedFile();
        const rawParsed = selected ? parsedRightPanelDiff(selected) : null;
        const parsed = rawParsed && state.diffIgnoreWhitespace ? filterWhitespaceFromParsedDiff(rawParsed) : rawParsed;
        if (char === "[") return moveFile(-1);
        if (char === "]") return moveFile(1);
        if (char === "n") return jumpHunk(1);
        if (char === "p") return jumpHunk(-1);
        if (char === "y") return parsed ? copyRightPanelHunk(part.frame, parsed, state.diffOffset, state.diffHunkHeaders) : false;
        if (char === "c" && draftCommentForSelectedLine()) return true;
      }
      if (key.name === "up") return scrollBy(-1);
      if (key.name === "down") return scrollBy(1);
      if (key.name === "pageup") return scrollBy(-Math.max(1, state.diffRowsVisible));
      if (key.name === "pagedown") return scrollBy(Math.max(1, state.diffRowsVisible));
      if (key.name === "home") {
        state.diffOffset = 0;
        return true;
      }
      if (key.name === "end") {
        state.diffOffset = state.diffMaxOffset;
        return true;
      }
      if (ctrlPrevious) return moveFile(-1);
      if (ctrlNext) return moveFile(1);
      if (char === "j") return scrollBy(1);
      if (char === "k") return scrollBy(-1);
      if (char === "n") return jumpHunk(1);
      if (char === "p") return jumpHunk(-1);
      if (char === "w") {
        state.diffWordWrap = !state.diffWordWrap;
        context.redraw();
        return true;
      }
      if (char === "i") {
        state.diffIgnoreWhitespace = !state.diffIgnoreWhitespace;
        context.redraw();
        return true;
      }
      if (char === "t") {
        state.diffHideTests = !state.diffHideTests;
        const visible = visibleDiffFiles();
        if (!visible.some((file) => file.path === state.selectedFilePath)) {
          state.selectedFilePath = visible[0]?.path ?? null;
        }
        state.diffOffset = 0;
        state.diffHunkHeaders = [];
        context.redraw();
        return true;
      }
      if (char === "c") {
        if (draftCommentForSelectedLine()) return true;
        state.diffCollapsed = !state.diffCollapsed;
        context.redraw();
        return true;
      }
      if (char === "f") {
        state.selectorOpen = !state.selectorOpen;
        return true;
      }
      if (char === "m") {
        openDiffModal();
        return true;
      }
      if (char === "v") {
        toggleDiffLayout();
        return true;
      }
      return false;
    }

    function handleBodyKey(key: Key, part: RightPanelPart): boolean {
      const surface = activeSurface();
      if (state.tabContextMenuSurfaceId !== null) return handleTabContextMenuKey(key, part);
      if (state.addMenuOpen) return handleAddMenuKey(key, part);
      if (surface?.kind === "file") {
        // Media files render as a card; never read their bytes as UTF-8 text for key handling.
        if (mediaKindForPath(surface.relativePath) !== undefined) return false;
        const content = fileViewerContentFor(part, surface);
        if (content.binary !== undefined) return false;
        return handleFileViewerKey(key, part.frame, content, state.fileViewerState, part.props.highlighter);
      }
      if (surface?.kind === "pull-request" || surface?.kind === "issue" || surface?.kind === "thread") {
        const char = characterOf(key);
        if (key.name === "char" && char === "x") return closeActiveSurface(key, part);
        const scrollDelta = key.name === "up" || char === "k" ? -1
          : key.name === "down" || char === "j" ? 1
            : key.name === "pageup" ? -8
              : key.name === "pagedown" ? 8
                : 0;
        if (scrollDelta !== 0) {
          if (surface.kind === "pull-request") state.prScrollOffset = Math.max(0, state.prScrollOffset + scrollDelta);
          else if (surface.kind === "issue") state.issueScrollOffset = Math.max(0, state.issueScrollOffset + scrollDelta);
          else state.threadScrollOffset = Math.max(0, state.threadScrollOffset + scrollDelta);
          context.redraw();
          return true;
        }
        return false;
      }
      if (surface?.kind === "terminal" || surface?.kind === "workflow-run") {
        if (key.name === "char" && characterOf(key) === "x") return closeActiveSurface(key, part);
        return false;
      }
      if (surface === null) return false;
      if (surface.kind === "files") return handleFilesKey(key, part);
      if (surface.kind === "checkpoints") return handleCheckpointsKey(key, part);
      return handleDiffKey(key, part);
    }

    function handleGlobalKey(key: Key, part: RightPanelPart): boolean {
      const char = characterOf(key);
      if (key.ctrl && key.shift && char === "t") return reopenLastClosedTab(key, part);
      if (key.ctrl || key.alt) return false;
      if (state.tabContextMenuSurfaceId !== null) return handleTabContextMenuKey(key, part);
      if (state.addMenuOpen) return handleAddMenuKey(key, part);
      if (char === "+") {
        toggleAddMenu(undefined, part);
        return true;
      }
      if (/^[1-9]$/.test(char)) {
        const wanted = Number(char);
        const legacy = wanted === 1 ? "diff" : wanted === 2 ? "files" : wanted === 3 ? "checkpoints" : undefined;
        const target = legacy !== undefined
          ? surfaces().find((surface) => surface.kind === legacy)
          : surfaces()[wanted - 1];
        return target === undefined ? false : selectTab(target.id, key, part);
      }
      if (char === "[") return cycleTab(-1, key, part);
      if (char === "]") return cycleTab(1, key, part);
      return false;
    }

    function handleTabBarKey(key: Key, part: RightPanelPart): boolean {
      if (key.ctrl || key.alt) return false;
      if (state.tabContextMenuSurfaceId !== null) return handleTabContextMenuKey(key, part);
      if (state.addMenuOpen) return handleAddMenuKey(key, part);
      if (key.name === "left") return cycleTab(-1, key, part);
      if (key.name === "right") return cycleTab(1, key, part);
      if (key.name === "home") {
        const first = surfaces()[0];
        return first === undefined ? false : selectTab(first.id, key, part);
      }
      if (key.name === "end") {
        const last = surfaces().at(-1);
        return last === undefined ? false : selectTab(last.id, key, part);
      }
      const char = characterOf(key);
      if (key.name === "char" && char === "+") {
        toggleAddMenu(undefined, part);
        return true;
      }
      if (key.name === "char" && char === "m") {
        const active = activeSurface();
        if (active) openTabContextMenu(active.id, part);
        return active !== null;
      }
      if (key.name === "char" && (char === "{" || char === "}")) {
        const active = activeSurface();
        return active === null ? false : moveTab(active.id, char === "{" ? "left" : "right", key, part);
      }
      return false;
    }

    return {
      tabs: () => surfaces().map((surface) => surface.id),
      activeTab,
      selectTab,
      cycleTab,
      orderedFiles,
      orderedCheckpoints,
      diffFiles,
      diffTotals: () =>
        diffFiles().reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        ),
      selectedFile,
      selectedFileIndex,
      selectDiffFile,
      openFileInDiff,
      toggleDiffLayout,
      openDiffModal,
      fileRows,
      checkpointRows,
      activateFileRowValue,
      activateCheckpointRowValue,
      surfaces,
      activeSurface,
      threadKey,
      openWorkspaceFile,
      openSurfaceKind,
      closeSurface,
      closeActiveSurface,
      moveTab,
      reopenLastClosedTab,
      cycleDockMode,
      toggleAddMenu,
      activateAddMenuItem,
      openTabContextMenu,
      handleGlobalKey,
      handleTabBarKey,
      handleBodyKey,
    };
  },
  keys: (key, part) => part.api.handleGlobalKey(key, part),
  agent: (root) => ({
    state: {
      activeTab: root.api.activeTab(),
      files: root.props.state.diffFiles.length,
      checkpoints: root.props.state.checkpoints?.length ?? 0,
    },
    items: root.api.tabs().map((tab) => ({ value: tab, label: tab })),
    actions: {
      openTab: (args) => {
        const tab = args[0] as RightPanelTab | undefined;
        if (!tab) return `"${args[0] ?? ""}" isn't a right-panel tab`;
        root.api.selectTab(tab);
        return "";
      },
      openFile: (args) => {
        const path = args[0] ?? "";
        if (!root.api.openFileInDiff(path)) return `no changed file "${path}"`;
        return "";
      },
    },
  }),
  slots: (slot, Root) => {
    const Tab = slot("tab", {
      press: (part, key) => {
        part.api.selectTab(part.value as RightPanelTab, key, part);
      },
      mouse: (key, part) => {
        if (key.mouse?.action === "press" && key.mouse.button === "right") {
          part.api.openTabContextMenu(String(part.value), part);
          return true;
        }
        return false;
      },
    });

    const TabBar = slot("tab-bar", {
      focusable: true,
      keys: (key, part) => part.api.handleTabBarKey(key, part),
      draw: (part) => {
        const mode = rightPanelColorMode(part.props);
        const scheme = rightPanelColorScheme(part.props.state);
        drawTabBar(part, paletteStyles(part.frame, mode, scheme));
      },
    });

    const Body = slot("body", {
      focusable: true,
      keys: (key, part) => part.api.handleBodyKey(key, part),
      wheel: (key, part) => {
        const action = key.mouse?.action;
        if (action !== "scroll-up" && action !== "scroll-down") return false;
        const ticks = action === "scroll-down" ? 1 : -1;
        const surface = part.api.activeSurface();
        const kind = surface?.kind ?? "diff";
        const { state } = part;
        if (kind === "diff") {
          const next = wheelOffset(state.diffOffset, ticks, state.diffRowsVisible, state.diffMaxOffset + state.diffRowsVisible, 3);
          if (next === state.diffOffset) return false;
          state.diffOffset = next;
          part.frame.redraw();
          return true;
        }
        if (kind === "files") {
          const total = part.api.fileRows().length;
          const next = wheelOffset(state.fileOffset, ticks, state.fileRowsVisible, total, 3);
          if (next === state.fileOffset) return false;
          state.fileOffset = next;
          state.fileCursor = Math.max(next, Math.min(state.fileCursor, next + Math.max(0, state.fileRowsVisible - 1)));
          part.frame.redraw();
          return true;
        }
        if (kind === "checkpoints") {
          const total = part.api.checkpointRows().length;
          const next = wheelOffset(state.checkpointOffset, ticks, state.checkpointRowsVisible, total, 3);
          if (next === state.checkpointOffset) return false;
          state.checkpointOffset = next;
          state.checkpointCursor = Math.max(next, Math.min(state.checkpointCursor, next + Math.max(0, state.checkpointRowsVisible - 1)));
          part.frame.redraw();
          return true;
        }
        if (kind === "file") {
          const next = Math.max(0, state.fileViewerState.offset + ticks * 3);
          if (next === state.fileViewerState.offset) return false;
          state.fileViewerState.offset = next;
          part.frame.redraw();
          return true;
        }
        if (kind === "pull-request") {
          const next = Math.max(0, state.prScrollOffset + ticks * 3);
          if (next === state.prScrollOffset) return false;
          state.prScrollOffset = next;
          part.frame.redraw();
          return true;
        }
        if (kind === "issue") {
          const next = Math.max(0, state.issueScrollOffset + ticks * 3);
          if (next === state.issueScrollOffset) return false;
          state.issueScrollOffset = next;
          part.frame.redraw();
          return true;
        }
        if (kind === "thread") {
          const next = Math.max(0, state.threadScrollOffset + ticks * 3);
          if (next === state.threadScrollOffset) return false;
          state.threadScrollOffset = next;
          part.frame.redraw();
          return true;
        }
        return false;
      },
      draw: (part) => {
        observeTabFocusTransition(part);
        const mode = rightPanelColorMode(part.props);
        const scheme = rightPanelColorScheme(part.props.state);
        const styles = paletteStyles(part.frame, mode, scheme);
        ensureRightPanelStoreSubscription(part.state.panelStore, part.frame);
        drawActiveSurfaceBody(part, part.rect, styles);
        drawAddSurfaceMenu(part);
        drawTabContextMenu(part);
      },
    });

    const FileRow = slot("file-row", {
      press: (part, key) => {
        part.api.activateFileRowValue(part.value, key, part);
      },
      mouse: (key, part) => {
        const action = key.mouse?.action;
        if ((action !== "scroll-up" && action !== "scroll-down") || !String(part.value).startsWith("diff-selector:")) return false;
        return moveDiffSelectionByWheel(part, action === "scroll-up" ? -1 : 1);
      },
    });

    const CheckpointRow = slot("checkpoint-row", {
      press: (part, key) => {
        part.api.activateCheckpointRowValue(part.value, key, part);
      },
    });

    const Button = slot("button", {
      mouse: (key, part) => {
        const action = key.mouse?.action;
        if ((action !== "scroll-up" && action !== "scroll-down") || part.value !== "button:diff-selector") return false;
        return moveDiffSelectionByWheel(part, action === "scroll-up" ? -1 : 1);
      },
      press: (part, key) => {
        const val = String(part.value);
        if (val === "button:layout") part.api.toggleDiffLayout();
        else if (val === "button:open-modal") part.api.openDiffModal();
        else if (val === "button:diff-selector") part.state.selectorOpen = !part.state.selectorOpen;
        else if (val === "button:add-surface") part.api.toggleAddMenu(undefined, part);
        else if (val === "button:add-menu-close") part.api.toggleAddMenu(false);
        else if (val === "button:tab-ctx-close") {
          part.state.tabContextMenuSurfaceId = null;
          part.frame.redraw();
        }
        else if (val === "button:panel-close") {
          part.props.actions.toggleDiffDrawer();
        }
        else if (val === "button:diff-wrap") {
          part.state.diffWordWrap = !part.state.diffWordWrap;
          part.frame.redraw();
        }
        else if (val === "button:diff-ignore-ws") {
          part.state.diffIgnoreWhitespace = !part.state.diffIgnoreWhitespace;
          part.state.diffOffset = 0;
          part.frame.redraw();
        }
        else if (val === "button:tabs-prev") {
          part.api.cycleTab(-1, key, part);
        }
        else if (val === "button:tabs-next") {
          part.api.cycleTab(1, key, part);
        }
        else if (val === "button:diff-hide-tests") {
          part.state.diffHideTests = !part.state.diffHideTests;
          const visible = visibleDiffFilesFor(part);
          if (!visible.some((file) => file.path === part.state.selectedFilePath)) {
            part.state.selectedFilePath = visible[0]?.path ?? null;
          }
          part.state.diffOffset = 0;
          part.state.diffHunkHeaders = [];
          part.frame.redraw();
        }
        else if (val.startsWith("button:diff-scope:")) {
          const scope = val.slice("button:diff-scope:".length);
          if (scope === "unstaged" || scope === "branch" || scope === "turn") {
            part.state.panelStore.selectDiffScope(part.state.panelThreadKey, scope);
            part.state.diffOffset = 0;
            part.state.diffHunkHeaders = [];
            part.frame.redraw();
          }
        }
        else if (val === "button:diff-collapse-all") {
          part.state.diffCollapsed = !part.state.diffCollapsed;
          part.frame.redraw();
        }
        else if (val.startsWith("button:diff-expand-file:")) {
          const path = encodedPayload(val, "button:diff-expand-file:");
          part.state.diffCollapsed = false;
          part.api.selectDiffFile(path, key, part);
        }
        else if (val === "button:diff-prev-hunk" || val === "button:diff-next-hunk") {
          const selected = part.api.selectedFile();
          const rawParsed = selected ? parsedRightPanelDiff(selected) : null;
          const parsed = rawParsed && part.state.diffIgnoreWhitespace ? filterWhitespaceFromParsedDiff(rawParsed) : rawParsed;
          const headers = part.state.diffHunkHeaders.length > 0 ? part.state.diffHunkHeaders : parsed ? hunkHeaderRows(parsed) : [];
          if (val === "button:diff-next-hunk") {
            const next = headers.find((header) => header.row > part.state.diffOffset);
            if (next) part.state.diffOffset = Math.max(0, Math.min(part.state.diffMaxOffset, next.row));
          } else {
            const atCurrent = headers.some((header) => header.row === part.state.diffOffset);
            const candidates = headers.filter((header) => (atCurrent ? header.row < part.state.diffOffset : header.row <= part.state.diffOffset));
            const previous = candidates.at(-1);
            if (previous) part.state.diffOffset = Math.max(0, Math.min(part.state.diffMaxOffset, previous.row));
          }
          part.frame.redraw();
        }
        else if (val === "button:diff-copy-path") {
          const selected = part.api.selectedFile();
          if (selected) part.frame.copy(selected.path);
        }
        else if (val === "button:diff-open-file") {
          const selected = part.api.selectedFile();
          if (selected) part.api.openWorkspaceFile(selected.path, undefined, key, part);
        }
        else if (val === "button:files-expand-all") {
          part.state.collapsedDirs.clear();
          part.frame.redraw();
        }
        else if (val === "button:files-collapse-all") {
          for (const dir of allFolderPathsForState(part.props.state, part.api.orderedFiles())) part.state.collapsedDirs.add(dir);
          part.frame.redraw();
        }
        else if (val === "button:files-refresh") {
          part.props.actions.searchWorkspaceFiles?.(part.state.fileFilterQuery);
          part.frame.redraw();
        }
        else if (val === "button:file-back-tree") {
          part.api.selectTab("files", key, part);
        }
        else if (val.startsWith("button:file-copy-path:")) {
          part.frame.copy(encodedPayload(val, "button:file-copy-path:"));
        }
        else if (val.startsWith("button:file-open-external:")) {
          const rel = encodedPayload(val, "button:file-open-external:");
          const root = workspaceRootForPanel(part.props.state)?.replace(/[\/]+$/u, "");
          const abs = root === undefined || rel.startsWith("/") ? rel : `${root}/${rel}`;
          part.props.onOpenFile?.(abs);
        }
        else if (val.startsWith("button:file-view-diff:")) {
          part.api.openFileInDiff(encodedPayload(val, "button:file-view-diff:"), key, part);
        }
        else if (val.startsWith("button:file-add-chat:")) {
          const rel = encodedPayload(val, "button:file-add-chat:");
          part.props.actions.insertComposerText?.(`@${rel} `);
        }
        else if (val.startsWith("button:pr-tab:")) {
          const tab = val.slice("button:pr-tab:".length);
          if (tab === "summary" || tab === "checks" || tab === "timeline" || tab === "files") {
            part.state.prSubTab = tab;
            part.state.prScrollOffset = 0;
            part.frame.redraw();
          }
        }
        else if (val.startsWith("button:pr-open-url:") || val.startsWith("button:issue-open-url:")) {
          const prefix = val.startsWith("button:pr-open-url:") ? "button:pr-open-url:" : "button:issue-open-url:";
          part.props.onOpenExternalUrl?.(encodedPayload(val, prefix));
        }
        else if (val.startsWith("button:pr-copy-url:") || val.startsWith("button:pr-copy-ref:") || val.startsWith("button:issue-copy-ref:")) {
          const prefix = val.startsWith("button:pr-copy-url:")
            ? "button:pr-copy-url:"
            : val.startsWith("button:pr-copy-ref:")
              ? "button:pr-copy-ref:"
              : "button:issue-copy-ref:";
          part.frame.copy(encodedPayload(val, prefix));
        }
        else if (val.startsWith("button:pr-start-thread:")) {
          const prKey = encodedPayload(val, "button:pr-start-thread:");
          const entry = pullRequestEntriesOfState(part.props.state).find((item) => item.key === prKey || String(item.number) === prKey);
          const projectId = entry?.projectId ?? part.props.state.activeProjectId ?? undefined;
          if (entry?.number !== undefined && part.props.actions.createThreadFromPr) {
            part.props.actions.createThreadFromPr(entry.number, entry.title, projectId);
          } else if (projectId) {
            part.props.actions.createThread(projectId);
          }
        }
        else if (val.startsWith("button:issue-start-thread:")) {
          const issueRef = encodedPayload(val, "button:issue-start-thread:");
          const entry = issueEntriesOfState(part.props.state).find((item) => (item.displayKey ?? item.key) === issueRef || item.key === issueRef);
          const projectId = entry?.projectId ?? part.props.state.activeProjectId ?? undefined;
          if (entry && part.props.actions.createThreadFromIssue) {
            part.props.actions.createThreadFromIssue(entry.displayKey ?? entry.key, entry.title, projectId);
          } else if (projectId) {
            part.props.actions.createThread(projectId);
          }
        }
        else if (val === "button:pr-view-diff") {
          part.api.selectTab("diff", key, part);
        }
        else if (val.startsWith("button:pr-file:")) {
          const path = encodedPayload(val, "button:pr-file:");
          if (!part.api.openFileInDiff(path, key, part)) {
            part.api.openWorkspaceFile(path, undefined, key, part);
          }
        }
        else if (val.startsWith("button:issue-insert-chat:")) {
          part.props.actions.insertComposerText?.(`${encodedPayload(val, "button:issue-insert-chat:")} `);
        }
        else if (val.startsWith("button:issue-open-pr:")) {
          part.state.panelStore.openPullRequest(part.api.threadKey(), { key: encodedPayload(val, "button:issue-open-pr:") });
          part.frame.redraw();
        }
        else if (val.startsWith("button:issue-open-thread:")) {
          part.props.actions.selectThread(encodedPayload(val, "button:issue-open-thread:"));
        }
        else if (val.startsWith("button:thread-open-main:")) {
          part.props.actions.selectThread(encodedPayload(val, "button:thread-open-main:"));
        }
        else if (val.startsWith("button:checkpoint-copy:")) {
          const runId = encodedPayload(val, "button:checkpoint-copy:");
          const summary = part.api.orderedCheckpoints().find((c) => String(c.runId) === runId);
          if (summary) {
            const totals = checkpointTotals(summary);
            const lines = [
              `Turn ${summary.checkpointTurnCount} (${summary.status}) +${totals.additions} -${totals.deletions}`,
              ...summary.files.map((f) => `  ${checkpointFileBadge(f.kind)} ${f.path} (+${f.additions} -${f.deletions})`),
            ];
            part.frame.copy(lines.join("\n"));
          }
        }
        else if (val.startsWith("button:checkpoint-diff:")) {
          const runId = encodedPayload(val, "button:checkpoint-diff:");
          const summary = part.api.orderedCheckpoints().find((c) => String(c.runId) === runId);
          const firstMatch = summary?.files.find((f) => part.api.diffFiles().some((d) => d.path === f.path));
          if (firstMatch) part.api.openFileInDiff(firstMatch.path, key, part);
          else part.api.selectTab("diff", key, part);
        }
        else if (val === "button:file-filter") {
          part.state.fileFilterActive = true;
          part.frame.focused = `${part.core.id}/body`;
        }
        else if (val === "button:file-filter-clear") {
          part.state.fileFilterQuery = "";
          part.state.fileFilterActive = false;
          part.state.fileCursor = 0;
          part.state.fileOffset = 0;
          part.frame.focused = `${part.core.id}/body`;
        }
        else if (val === "button:dock-mode") part.api.cycleDockMode();
        else if (val.startsWith("button:open-media:")) {
          openMediaFile(part, encodedPayload(val, "button:open-media:"));
        }
        else if (val.startsWith("button:breadcrumb:")) {
          const nextPrefix = encodedPayload(val, "button:breadcrumb:");
          part.state.fileFilterQuery = nextPrefix;
          part.state.fileFilterActive = false;
          part.state.fileCursor = 0;
          part.state.fileOffset = 0;
        }
      },
    });

    const CloseButton = slot("close-button", {
      press: (part, key) => {
        part.api.closeSurface(String(part.value), key, part);
      },
    });

    const MenuItem = slot("menu-item", {
      press: (part, key) => {
        part.api.activateAddMenuItem(String(part.value), key, part);
      },
    });

    const SheetTrap = slot("sheet-trap", {
      trap: true,
    });

    const MouseGuard = slot("mouse-guard", {
      mouse: (key, part) => {
        if (key.mouse?.action === "press" && key.mouse.button === "left") {
          part.state.diffKeysActive = true;
          return true;
        }
        return false;
      },
    });

    return { Root, Tab, TabBar, Body, FileRow, CheckpointRow, Button, CloseButton, MenuItem, SheetTrap, MouseGuard };
  },
});

export type RightPanelComponent = typeof RightPanel;

function activeThreadOf(state: TuiAppState) {
  return state.threads.find((thread) => thread.id === state.activeThreadId) ?? null;
}

function drawGitHeader(
  frame: Frame,
  rect: Rect,
  root: RightPanelPart,
  styles: AdaptiveDiffStyles,
): void {
  paint(frame, rect, styles.background);
  const thread = activeThreadOf(root.props.state);
  const branch = thread?.branch?.trim() ? thread.branch : "detached";
  const worktree = thread?.worktreePath ? " · worktree" : "";
  const totals = root.api.diffTotals();
  const stats = statWidth(totals.additions, totals.deletions);
  const label = `${uiIcons().branch} ${branch}${worktree}`;
  const available = Math.max(0, rect.columns - stats - 4);
  text(frame, rect.x + 1, rect.y, truncate(label, available), styles.muted, rect);
  drawStatPair(frame, rect, rect.y, totals.additions, totals.deletions, styles);
}

function rightPanelPresentationRect(frame: Frame, rect: Rect, mode: RightPanelDockMode): Rect {
  const sameAsFrame = frame.rect.x === rect.x && frame.rect.y === rect.y && frame.rect.columns === rect.columns && frame.rect.rows === rect.rows;
  if (mode === "inline" || sameAsFrame) return rect;
  if (mode === "maximized") return { ...frame.rect };
  const columns = Math.min(Math.max(44, Math.floor(frame.rect.columns * 0.48)), Math.max(1, frame.rect.columns - 4));
  const rows = Math.min(frame.rect.rows, Math.max(8, frame.rect.rows - 1));
  return {
    x: frame.rect.x + frame.rect.columns - columns,
    y: frame.rect.y + 1,
    columns,
    rows,
  };
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function resolveRightPanelDockMode(
  state: TuiAppState,
  actions: TuiAppActions,
  rightPanelStore?: RightPanelStore,
): RightPanelDockMode {
  const integrationStore = rightPanelStore ?? getRightPanelStoreForIntegrationKey(actions);
  return integrationStore.thread(rightPanelThreadKeyFor(state)).mode;
}

export function renderRightPanel(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  options: RightPanelRenderOptions = {},
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  const dockMode = resolveRightPanelDockMode(state, actions, options.rightPanelStore ?? state.rightPanelStore);
  const panelRect = rightPanelPresentationRect(frame, rect, dockMode);
  const isSheetOverlay =
    dockMode === "sheet" &&
    !(frame.rect.x === rect.x && frame.rect.y === rect.y && frame.rect.columns === rect.columns && frame.rect.rows === rect.rows);
  if (isSheetOverlay) {
    renderOverlayBackdrop(
      frame,
      "t3-right-panel-sheet-backdrop",
      () => {
        if (!pointInsideRect(frame, panelRect)) actions.toggleDiffDrawer();
      },
      {
        label: "Dismiss right panel",
        onKey: (key) => {
          if (key.event === "release") return false;
          const lower = key.text.toLowerCase();
          if (key.ctrl && key.alt && !key.shift && lower === "e") {
            if (actions.toggleRightPanelDockMode) actions.toggleRightPanelDockMode();
            else {
              const store = options.rightPanelStore ?? state.rightPanelStore ?? getRightPanelStoreForIntegrationKey(actions);
              store.cycleMode(rightPanelThreadKeyFor(state));
              frame.redraw();
            }
            return true;
          }
          if (key.ctrl && !key.alt && !key.shift && (lower === "w" || lower === "d")) {
            actions.toggleDiffDrawer();
            return true;
          }
          return false;
        },
      },
    );
  }
  RightPanel.Root(
    frame,
    {
      id: options.id ?? "t3-right-panel",
      label: "Right panel",
      state,
      actions,
      ...(options.highlighter ? { highlighter: options.highlighter } : {}),
      ...(options.preferredFilePath === undefined ? {} : { preferredFilePath: options.preferredFilePath }),
      ...(options.colorMode === undefined ? {} : { colorMode: options.colorMode }),
      ...(options.activeTab === undefined ? {} : { activeTab: options.activeTab }),
      ...(options.defaultActiveTab === undefined ? {} : { defaultActiveTab: options.defaultActiveTab }),
      ...(options.onActiveTabChange === undefined ? {} : { onActiveTabChange: options.onActiveTabChange }),
      ...(options.rightPanelStore === undefined ? {} : { rightPanelStore: options.rightPanelStore }),
      ...(options.fileContents === undefined ? {} : { fileContents: options.fileContents }),
      ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
      ...(options.renderTerminal === undefined ? {} : { renderTerminal: options.renderTerminal }),
      ...(options.onOpenExternalUrl === undefined ? {} : { onOpenExternalUrl: options.onOpenExternalUrl }),
      ...(options.onOpenFile === undefined ? {} : { onOpenFile: options.onOpenFile }),
      ...(options.renderMarkdownLines === undefined ? {} : { renderMarkdownLines: options.renderMarkdownLines }),
    },
    (root) => {
      const mode = rightPanelColorMode({ ...(options.colorMode === undefined ? {} : { colorMode: options.colorMode }), state });
      const styles = paletteStyles(frame, mode, rightPanelColorScheme(state));
      let contentRect = panelRect;
      if (isSheetOverlay) {
        const t3Styles = createT3Styles(frame, resolveT3ThemeMode({ theme: (state.clientSettings as { readonly theme?: unknown } | undefined)?.theme }));
        paint(frame, panelRect, t3Styles.modalFrame);
        contentRect = drawBox(frame.cells, panelRect, {
          border: "rounded",
          style: t3Styles.surfaces.modal.border,
        });
      } else {
        paint(frame, panelRect, styles.background);
      }
      const renderContent = (parent: RightPanelPart) => {
        if (contentRect.columns <= 0 || contentRect.rows <= 0) return;
        RightPanel.TabBar(parent, { x: contentRect.x, y: contentRect.y, columns: contentRect.columns, rows: 1 });
        if (contentRect.rows === 1) return;
        drawGitHeader(frame, { x: contentRect.x, y: contentRect.y + 1, columns: contentRect.columns, rows: 1 }, parent, styles);
        if (contentRect.rows === 2) return;
        const separatorY = contentRect.y + 2;
        text(frame, contentRect.x, separatorY, "─".repeat(contentRect.columns), styles.border, contentRect);
        const body: Rect = {
          x: contentRect.x,
          y: contentRect.y + 3,
          columns: contentRect.columns,
          rows: Math.max(0, contentRect.rows - 3),
        };
        if (body.rows > 0) RightPanel.Body(parent, body);
      };
      if (isSheetOverlay || root.state.addMenuOpen || root.state.tabContextMenuSurfaceId !== null) {
        RightPanel.SheetTrap(root, panelRect, (trap) => renderContent(trap));
      } else {
        renderContent(root);
      }
      if (!frame.focused || ((dockMode === "sheet" || dockMode === "maximized") && !frame.focused.startsWith(`${root.core.id}/`))) {
        frame.focused = `${root.core.id}/body`;
        root.state.lastFocusId = frame.focused;
      }
    },
  );
}
