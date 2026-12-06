import {
  controllable,
  definePrimitive,
  paint,
  scrollIntoView,
  text,
  truncate,
  widthOf,
  type ChangeDetails,
  type Controllable,
  type Frame,
  type Key,
  type Part,
  type PrimitiveContext,
  type Rect,
  type RootProps,
} from "tui";
import { T3WorkLog } from "../t3-bridge/index.ts";
import type {
  DiffFileEntry,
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
} from "./adaptiveDiffColors.ts";
import { resolveT3ThemeMode } from "../platform/terminalTheme.ts";
import { createT3Styles } from "../ui/theme.ts";
import { renderOverlayBackdrop } from "../ui/overlayBackdrop.ts";
import { DiffView } from "./diffView.ts";
import {
  contentFromMap,
  createFileViewerState,
  drawFileViewer,
  handleFileViewerKey,
  mediaKindForPath,
  readWorkspaceFile,
  type FileContentMap,
  type FileViewerContent,
  type FileViewerState,
} from "./fileViewer.ts";
import { parseDiffFileEntries, type ParsedDiffFile, type ParsedDiffHunk } from "./parser.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelSurfaceTitle,
  rightPanelThreadKeyFor,
  type RightPanelDockMode,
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
}

export type RightPanelFileRow =
  | { readonly kind: "header"; readonly label: string }
  | { readonly kind: "changed"; readonly file: DiffFileEntry }
  | { readonly kind: "workspace"; readonly path: string };

export type RightPanelCheckpointFile = T3ThreadCheckpointSummary["files"][number];

export type RightPanelCheckpointRow =
  | { readonly kind: "checkpoint"; readonly summary: T3ThreadCheckpointSummary }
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
  readonly reopenLastClosedTab: (key?: Key | null, part?: RightPanelPart) => boolean;
  readonly cycleDockMode: () => RightPanelDockMode;
  readonly toggleAddMenu: (open?: boolean, part?: RightPanelPart) => void;
  readonly activateAddMenuItem: (value: string, key?: Key | null, part?: RightPanelPart) => boolean;
  readonly handleGlobalKey: (key: Key, part: RightPanelPart) => boolean;
  readonly handleTabBarKey: (key: Key, part: RightPanelPart) => boolean;
  readonly handleBodyKey: (key: Key, part: RightPanelPart) => boolean;
}

const ADD_MENU_ITEMS: readonly { readonly kind: RightPanelSurface["kind"]; readonly label: string }[] = [
  { kind: "diff", label: "Diff" },
  { kind: "files", label: "Files" },
  { kind: "terminal", label: "Terminal" },
  { kind: "pull-request", label: "PR" },
  { kind: "issue", label: "Issue" },
  { kind: "thread", label: "Thread" },
  { kind: "workflow-run", label: "Workflow" },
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
  return row?.kind === "changed" || row?.kind === "workspace";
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

function drawWorkspaceFileRow(
  part: RightPanelPart,
  path: string,
  selected: boolean,
  styles: AdaptiveDiffStyles,
): void {
  const { frame, rect } = part;
  paint(frame, rect, selected ? styles.selected : styles.background);
  text(frame, rect.x + 1, rect.y, "·", selected ? styles.selected : styles.subtle, rect);
  text(frame, rect.x + 3, rect.y, truncate(path, Math.max(0, rect.columns - 4)), selected ? styles.selected : styles.muted, rect);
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
): void {
  RightPanel.Button(
    part,
    rect,
    (button) => {
      text(button.frame, button.rect.x, button.rect.y, truncate(label, button.rect.columns), styles.accent, button.rect);
    },
    { value, label },
  );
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

function copyRightPanelHunk(frame: Frame, file: ParsedDiffFile, offset: number): boolean {
  const headers = hunkHeaderRows(file);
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
  const files = part.api.diffFiles();
  if (files.length === 0) return false;
  previewDiffFile(part, delta);
  return true;
}

function previewDiffFile(part: RightPanelPart, delta: number, wrap = false): void {
  const files = part.api.diffFiles();
  if (files.length === 0) return;
  const current = part.api.selectedFileIndex();
  const raw = current + delta;
  const nextIndex = wrap ? (raw + files.length) % files.length : Math.max(0, Math.min(files.length - 1, raw));
  const next = files[nextIndex];
  if (next === undefined || next.path === part.state.selectedFilePath) return;
  part.state.selectedFilePath = next.path;
  part.state.diffOffset = 0;
  part.frame.redraw();
}

function drawDiffBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles): void {
  const { frame } = part;
  const files = part.api.diffFiles();
  if (files.length === 0) {
    text(frame, rect.x + 1, rect.y + 1, "No changed files", styles.muted, rect);
    return;
  }

  const selected = part.api.selectedFile() ?? files[0];
  const selectedIndex = Math.max(0, part.api.selectedFileIndex());
  const controlY = rect.y;
  const layoutLabel = "[unified|split]";
  const modalLabel = "[open modal]";
  const modalWidth = widthOf(modalLabel);
  const layoutWidth = widthOf(layoutLabel);
  const showButtons = rect.columns >= layoutWidth + modalWidth + 24;
  const modalX = rect.x + Math.max(0, rect.columns - modalWidth);
  const layoutX = Math.max(rect.x, modalX - layoutWidth - 1);
  const selectorWidth = showButtons
    ? Math.max(0, layoutX - rect.x - 1)
    : Math.max(0, rect.columns - 1);
  const selectorLabel = `[${selectedIndex + 1}/${files.length}] ${selected?.path ?? ""} ${part.state.selectorOpen ? "▾" : "▸"}`;

  if (selectorWidth >= 8) {
    drawPanelButton(
      part,
      { x: rect.x, y: controlY, columns: selectorWidth, rows: 1 },
      truncate(selectorLabel, selectorWidth),
      "button:diff-selector",
      styles,
    );
  }
  if (showButtons) {
    drawPanelButton(part, { x: layoutX, y: controlY, columns: layoutWidth, rows: 1 }, layoutLabel, "button:layout", styles);
    drawPanelButton(part, { x: modalX, y: controlY, columns: modalWidth, rows: 1 }, modalLabel, "button:open-modal", styles);
  }

  const selectorRows = part.state.selectorOpen
    ? Math.min(files.length, Math.max(0, rect.rows - 4))
    : 0;
  if (part.state.selectorOpen && selectorRows > 0) {
    const offset = scrollIntoView(part.state.selectorOffset, selectedIndex, selectorRows, files.length);
    part.state.selectorOffset = offset;
    const scrollable = files.length > selectorRows;
    const rowColumns = scrollable ? Math.max(1, rect.columns - 1) : rect.columns;
    for (let row = 0; row < selectorRows && offset + row < files.length; row += 1) {
      const file = files[offset + row];
      if (!file) continue;
      const rowRect = { x: rect.x, y: controlY + 1 + row, columns: rowColumns, rows: 1 };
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
      const thumbTop = controlY + 1 + Math.min(selectorRows - thumbRows, Math.floor((offset / maxOffset) * (selectorRows - thumbRows)));
      for (let row = 0; row < selectorRows; row += 1) {
        const yy = controlY + 1 + row;
        text(frame, barX, yy, yy >= thumbTop && yy < thumbTop + thumbRows ? "█" : "░", styles.subtle, rect);
      }
    }
  }

  const viewportRect: Rect = {
    x: rect.x,
    y: controlY + 1 + selectorRows,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - 1 - selectorRows),
  };
  if (viewportRect.rows <= 0 || viewportRect.columns <= 0) return;
  part.state.diffRowsVisible = viewportRect.rows;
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
          if (part.state.selectedFilePath !== file.path) part.state.diffOffset = 0;
          part.state.selectedFilePath = file.path;
        }
      },
      layout: part.props.state.settings.diffLayout,
      onLayoutChange: (layout) => part.props.actions.updateDiffLayout(layout),
      offset: part.state.diffOffset,
      onOffsetChange: (offset) => {
        part.state.diffOffset = offset;
      },
      ...(part.props.highlighter ? { highlighter: part.props.highlighter } : {}),
      showFileHeader: false,
    },
    (diff) => {
      DiffView.Viewport(diff, viewportRect);
      part.state.diffMaxOffset = Math.max(0, diff.api.total() - viewportRect.rows);
      part.state.diffOffset = Math.min(part.state.diffOffset, part.state.diffMaxOffset);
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
  const clearWidth = state.fileFilterQuery.length > 0 ? 4 : 0;
  const filterRect: Rect = { x: rect.x, y: rect.y, columns: Math.max(1, rect.columns - clearWidth), rows: 1 };
  RightPanel.Button(
    part,
    filterRect,
    (buttonPart) => {
      text(buttonPart.frame, filterRect.x + 1, filterRect.y, truncate(filterLabel, Math.max(0, filterRect.columns - 2)), state.fileFilterActive ? styles.accent : styles.muted, filterRect);
    },
    { value: "button:file-filter", label: "Filter files" },
  );
  if (clearWidth > 0) {
    const clearRect: Rect = { x: rect.x + rect.columns - 4, y: rect.y, columns: 4, rows: 1 };
    RightPanel.Button(
      part,
      clearRect,
      (buttonPart) => {
        text(buttonPart.frame, clearRect.x, clearRect.y, "[×]", styles.muted, clearRect);
      },
      { value: "button:file-filter-clear", label: "Clear file filter" },
    );
  }

  const rows = part.api.fileRows();
  const focusedRow = rows[state.fileCursor];
  const focusedPath = focusedRow?.kind === "changed" ? focusedRow.file.path : focusedRow?.kind === "workspace" ? focusedRow.path : undefined;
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

  const listRect: Rect = {
    x: rect.x,
    y: rect.y + 2,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - 2),
  };
  state.fileRowsVisible = listRect.rows;
  if (rows.length === 0) {
    const empty = part.props.state.diffFiles.length === 0 && (part.props.state.workspaceFiles?.length ?? 0) === 0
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
    if (item.kind === "header") {
      text(frame, rowRect.x + 1, rowRect.y, item.label, styles.subtle, rowRect);
    } else if (item.kind === "changed") {
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawChangedFileRow(filePart, item.file, rowIndex === state.fileCursor, styles),
        { value: changedFileValue(item.file.path), label: item.file.path },
      );
    } else {
      RightPanel.FileRow(
        part,
        rowRect,
        (filePart) => drawWorkspaceFileRow(filePart, item.path, rowIndex === state.fileCursor, styles),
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
  if (mediaKind !== undefined) {
    drawMediaFileCard(part, rect, styles, surface.relativePath, mediaKind);
    return;
  }
  const content = fileViewerContentFor(part, surface);
  if (content.binary !== undefined) {
    drawMediaFileCard(part, rect, styles, surface.relativePath, "binary", content.binary.sizeBytes);
    return;
  }
  drawFileViewer(part.frame, rect, {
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
  const rows: (readonly [string, number])[] = [
    [`${entry.number === undefined ? "PR" : `#${entry.number}`} · ${entry.title}`, styles.accent],
    [`${entry.state}${entry.isDraft === true ? " · draft" : ""} · checks ${entry.checksState ?? "unknown"}`, entry.checksState === "failure" || entry.checksState === "failing" ? styles.deletion : entry.checksState === "success" || entry.checksState === "passing" ? styles.addition : styles.muted],
    [`${entry.repository ?? "repository unknown"}${entry.headBranch === undefined ? "" : ` · ${entry.headBranch}`}${entry.baseBranch === undefined ? "" : ` → ${entry.baseBranch}`}`, styles.text],
  ];
  if (entry.author !== undefined) rows.push([`author ${entry.author}`, styles.muted]);
  if (entry.additions !== undefined || entry.deletions !== undefined) rows.push([`+${entry.additions ?? 0} -${entry.deletions ?? 0}`, styles.text]);
  if (entry.url !== undefined) rows.push([entry.url, styles.subtle]);
  drawWrappedRows(part.frame, rect, rows);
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
  const rows: (readonly [string, number])[] = [
    [`${entry.displayKey ?? entry.key} · ${entry.title}`, styles.accent],
    [`${entry.state}${entry.assignee === undefined ? "" : ` · ${entry.assignee}`}`, styles.muted],
  ];
  if (entry.comments.length === 0) rows.push(["No comments loaded", styles.subtle]);
  for (const comment of entry.comments.slice(0, Math.max(0, rect.rows - rows.length - 1))) {
    rows.push([`${comment.author ?? "comment"}: ${comment.body}`, styles.text]);
  }
  if (entry.url !== undefined) rows.push([entry.url, styles.subtle]);
  drawWrappedRows(part.frame, rect, rows);
}

function drawThreadSurfaceBody(part: RightPanelPart, rect: Rect, styles: AdaptiveDiffStyles, surface: Extract<RightPanelSurface, { kind: "thread" }>): void {
  paint(part.frame, rect, styles.background);
  const thread = part.props.state.threads.find((candidate) => candidate.id === surface.threadId);
  drawWrappedRows(part.frame, rect, [
    [`Thread · ${thread?.title ?? surface.title ?? surface.threadId}`, styles.accent],
    [`${thread?.status ?? "not loaded"}${thread?.provider === undefined ? "" : ` · ${thread.provider}`}`, styles.muted],
    ["Side-chat rendering hooks live in the workspace projection layer.", styles.subtle],
  ]);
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

function drawAddSurfaceMenu(part: RightPanelPart): void {
  if (!part.state.addMenuOpen || part.rect.rows < 3) return;
  const { frame } = part;
  const state = part.props.state;
  const surfaces = createT3Styles(frame, resolveT3ThemeMode({ theme: (state.clientSettings as { readonly theme?: unknown } | undefined)?.theme })).surfaces;
  const popover = surfaces.popover;
  const selectedPalette = surfaces.popoverSelected;
  const width = Math.min(26, Math.max(14, part.rect.columns - 4));
  const x = part.rect.x + 1;
  const y = part.rect.y;
  const height = Math.min(ADD_MENU_ITEMS.length + 2, part.rect.rows);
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
  text(frame, x + 2, y, " Add ", popover.accent, menuRect);
  for (let row = 1; row < height - 1; row += 1) {
    text(frame, x, y + row, "│", popover.border, menuRect);
    text(frame, x + width - 1, y + row, "│", popover.border, menuRect);
  }
  if (height >= 2) text(frame, x, y + height - 1, `╰${"─".repeat(inner)}╯`, popover.border, menuRect);
  for (let index = 0; index < Math.min(ADD_MENU_ITEMS.length, height - 2); index += 1) {
    const item = ADD_MENU_ITEMS[index];
    if (!item) continue;
    const rowRect: Rect = { x: x + 1, y: y + 1 + index, columns: inner, rows: 1 };
    const selected = index === part.state.addMenuCursor;
    RightPanel.MenuItem(
      part,
      rowRect,
      (menuPart) => {
        const rowStyle = selected ? selectedPalette.selected : popover.text;
        paint(menuPart.frame, rowRect, rowStyle);
        text(menuPart.frame, rowRect.x, rowRect.y, truncate(` ${selected ? "›" : " "} ${item.label}`, rowRect.columns), rowStyle, rowRect);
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

function drawTabBar(part: RightPanelPart, styles: AdaptiveDiffStyles): void {
  const { frame, rect } = part;
  paint(frame, rect, styles.background);
  const mode = part.state.panelStore.thread(part.api.threadKey()).mode;
  const controlsLabel = mode === "maximized" ? "[max]" : mode === "sheet" ? "[sheet]" : "[dock]";
  const controlsWidth = widthOf(controlsLabel) + 5;
  const tabEnd = rect.x + Math.max(0, rect.columns - controlsWidth);
  let x = rect.x + 1;
  const counts = {
    diff: part.props.state.diffFiles.length,
    files: part.props.state.diffFiles.length,
    checkpoints: part.props.state.checkpoints?.length ?? 0,
  };
  for (const surface of part.api.surfaces()) {
    const count = surface.kind === "diff" ? counts.diff : surface.kind === "files" ? counts.files : surface.kind === "checkpoints" ? counts.checkpoints : null;
    const title = `${rightPanelSurfaceTitle(surface)}${count === null ? "" : ` (${count})`}`;
    const label = title;
    const closeWidth = 1;
    const allSurfaces = part.api.surfaces();
    const surfaceCount = Math.max(1, allSurfaces.length);
    const availableTabWidth = Math.max(0, tabEnd - rect.x - 1);
    const activeSurfaceId = part.api.activeSurface()?.id;
    const activeSurface = allSurfaces.find((candidate) => candidate.id === activeSurfaceId);
    const activeTitle = activeSurface === undefined ? "" : `${rightPanelSurfaceTitle(activeSurface)} `;
    const activeReserved = widthOf(activeTitle) + closeWidth;
    const inactiveWidth = surfaceCount <= 1
      ? availableTabWidth
      : Math.max(7, Math.floor((availableTabWidth - activeReserved - (surfaceCount - 1)) / (surfaceCount - 1)));
    const active = activeSurfaceId === surface.id;
    const desiredWidth = Math.min(
      widthOf(label) + closeWidth,
      active ? Math.max(inactiveWidth, activeReserved) : inactiveWidth,
    );
    const remaining = tabEnd - x;
    if (remaining <= 3) break;
    const width = Math.min(desiredWidth, remaining);
    const labelWidth = Math.max(1, width - closeWidth);
    RightPanel.Tab(
      part,
      { x, y: rect.y, columns: labelWidth, rows: 1 },
      (tabPart) => {
        text(
          tabPart.frame,
          tabPart.rect.x,
          tabPart.rect.y,
          truncate(label, tabPart.rect.columns),
          active ? styles.tabActive : styles.tabInactive,
          tabPart.rect,
        );
      },
      { value: surface.id, label: title },
    );
    RightPanel.CloseButton(
      part,
      { x: x + labelWidth, y: rect.y, columns: Math.min(closeWidth, width - labelWidth), rows: 1 },
      (closePart) => {
        text(closePart.frame, closePart.rect.x, closePart.rect.y, "×", active ? styles.tabActive : styles.tabInactive, closePart.rect);
      },
      { value: surface.id, label: `Close ${title}` },
    );
    x += width + 1;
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
}

function paletteStyles(frame: Frame, mode: AdaptiveDiffColorMode): AdaptiveDiffStyles {
  return createAdaptiveDiffStyles(frame.styles, resolveAdaptiveDiffPalette(mode));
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

    function threadKey(): string {
      const next = rightPanelThreadKeyFor(props().state);
      if (next !== state.panelThreadKey) state.panelThreadKey = next;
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
      const files = diffFiles();
      const index = files.findIndex((file) => file.path === state.selectedFilePath);
      return index < 0 ? 0 : index;
    }

    function selectedFile(): DiffFileEntry | null {
      return diffFiles()[selectedFileIndex()] ?? null;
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
      // Opened from the tab bar's [+]: the body owns the menu, so arrows/Enter/Esc must reach it.
      if (open && part) part.frame.focused = bodyId(part);
      context.redraw();
    }

    function handleAddMenuKey(key: Key, part: RightPanelPart): boolean {
      if (key.name === "escape") {
        toggleAddMenu(false);
        return true;
      }
      if (key.name === "up") {
        state.addMenuCursor = Math.max(0, state.addMenuCursor - 1);
        return true;
      }
      if (key.name === "down") {
        state.addMenuCursor = Math.min(ADD_MENU_ITEMS.length - 1, state.addMenuCursor + 1);
        return true;
      }
      if (key.name === "enter") {
        const item = ADD_MENU_ITEMS[state.addMenuCursor] ?? ADD_MENU_ITEMS[0];
        return item === undefined ? false : openSurfaceKind(item.kind, key, part);
      }
      return true;
    }

    function activateAddMenuItem(value: string, key: Key | null = null, part?: RightPanelPart): boolean {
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

    function fileRows(): readonly RightPanelFileRow[] {
      const query = state.fileFilterQuery.trim().toLowerCase();
      const matches = (path: string) => query.length === 0 || path.toLowerCase().includes(query);
      const changed = orderedFiles().filter((file) => matches(file.path));
      const changedPaths = new Set(orderedFiles().map((file) => file.path));
      const workspace = (props().state.workspaceFiles ?? []).filter(
        (path, index, all) => !changedPaths.has(path) && all.indexOf(path) === index && matches(path),
      );
      const rows: RightPanelFileRow[] = [];
      if (changed.length > 0) {
        rows.push({ kind: "header", label: `Changed (${changed.length})` });
        for (const file of changed) rows.push({ kind: "changed", file });
      }
      if (workspace.length > 0) {
        rows.push({ kind: "header", label: `Workspace (${workspace.length})` });
        for (const path of workspace) rows.push({ kind: "workspace", path });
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

    function activateFileRow(row: RightPanelFileRow | undefined, key: Key | null, part: RightPanelPart): boolean {
      if (!row) return false;
      if (row.kind === "changed") return openFileInDiff(row.file.path, key, part);
      if (row.kind === "workspace") return openWorkspaceFile(row.path, undefined, key, part);
      return false;
    }

    function activateFileRowValue(value: string, key: Key | null, part: RightPanelPart): boolean {
      if (value.startsWith("diff-selector:")) {
        return selectDiffFile(encodedPayload(value, "diff-selector:"), key, part);
      }
      if (value.startsWith("changed-file:")) {
        return openFileInDiff(encodedPayload(value, "changed-file:"), key, part);
      }
      if (value.startsWith("workspace-file:")) {
        const path = encodedPayload(value, "workspace-file:");
        const index = fileRows().findIndex((row) => row.kind === "workspace" && row.path === path);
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

      if (key.name === "char" && char === "/" && !key.ctrl && !key.alt) {
        state.fileFilterActive = true;
        state.fileFilterQuery = "";
        state.fileCursor = 0;
        state.fileOffset = 0;
        return true;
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
        const files = diffFiles();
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
      if (state.diffKeysActive) {
        const selected = selectedFile();
        const parsed = selected ? parsedRightPanelDiff(selected) : null;
        const headers = parsed ? hunkHeaderRows(parsed) : [];
        if (char === "[") return moveFile(-1);
        if (char === "]") return moveFile(1);
        if (char === "n") {
          const next = headers.find((header) => header.row > state.diffOffset);
          if (!next) return false;
          state.diffOffset = Math.max(0, Math.min(state.diffMaxOffset, next.row));
          return true;
        }
        if (char === "p") {
          const atCurrent = headers.some((header) => header.row === state.diffOffset);
          const candidates = headers.filter((header) => (atCurrent ? header.row < state.diffOffset : header.row <= state.diffOffset));
          const previous = candidates.at(-1);
          if (!previous) return false;
          state.diffOffset = Math.max(0, Math.min(state.diffMaxOffset, previous.row));
          return true;
        }
        if (char === "y") return parsed ? copyRightPanelHunk(part.frame, parsed, state.diffOffset) : false;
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
      if (state.addMenuOpen) return handleAddMenuKey(key, part);
      if (surface?.kind === "file") {
        // Media files render as a card; never read their bytes as UTF-8 text for key handling.
        if (mediaKindForPath(surface.relativePath) !== undefined) return false;
        const content = fileViewerContentFor(part, surface);
        if (content.binary !== undefined) return false;
        return handleFileViewerKey(key, part.frame, content, state.fileViewerState, part.props.highlighter);
      }
      if (surface?.kind === "terminal" || surface?.kind === "pull-request" || surface?.kind === "issue" || surface?.kind === "thread" || surface?.kind === "workflow-run") {
        if (key.name === "char" && characterOf(key) === "x") return closeActiveSurface(key, part);
        return false;
      }
      if (surface?.kind === "files") return handleFilesKey(key, part);
      if (surface?.kind === "checkpoints") return handleCheckpointsKey(key, part);
      return handleDiffKey(key, part);
    }

    function handleGlobalKey(key: Key, part: RightPanelPart): boolean {
      const char = characterOf(key);
      if (key.ctrl && key.shift && char === "t") return reopenLastClosedTab(key, part);
      if (key.ctrl || key.alt) return false;
      if (state.addMenuOpen) {
        if (key.name === "escape") {
          toggleAddMenu(false);
          return true;
        }
        if (key.name === "enter") {
          const item = ADD_MENU_ITEMS[state.addMenuCursor] ?? ADD_MENU_ITEMS[0];
          return item === undefined ? false : openSurfaceKind(item.kind, key, part);
        }
      }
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
      if (key.name === "char" && characterOf(key) === "+") {
        toggleAddMenu(undefined, part);
        return true;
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
      reopenLastClosedTab,
      cycleDockMode,
      toggleAddMenu,
      activateAddMenuItem,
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
    });

    const TabBar = slot("tab-bar", {
      focusable: true,
      keys: (key, part) => part.api.handleTabBarKey(key, part),
      draw: (part) => {
        const mode = part.props.colorMode ?? inferAdaptiveDiffColorMode(part.props.state.settings.themeName);
        drawTabBar(part, paletteStyles(part.frame, mode));
      },
    });

    const Body = slot("body", {
      focusable: true,
      keys: (key, part) => part.api.handleBodyKey(key, part),
      draw: (part) => {
        observeTabFocusTransition(part);
        const mode = part.props.colorMode ?? inferAdaptiveDiffColorMode(part.props.state.settings.themeName);
        const styles = paletteStyles(part.frame, mode);
        ensureRightPanelStoreSubscription(part.state.panelStore, part.frame);
        drawActiveSurfaceBody(part, part.rect, styles);
        drawAddSurfaceMenu(part);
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
        if (part.value === "button:layout") part.api.toggleDiffLayout();
        else if (part.value === "button:open-modal") part.api.openDiffModal();
        else if (part.value === "button:diff-selector") part.state.selectorOpen = !part.state.selectorOpen;
        else if (part.value === "button:add-surface") part.api.toggleAddMenu(undefined, part);
        else if (part.value === "button:add-menu-close") part.api.toggleAddMenu(false);
        else if (part.value === "button:file-filter") {
          part.state.fileFilterActive = true;
          part.frame.focused = `${part.core.id}/body`;
        }
        else if (part.value === "button:file-filter-clear") {
          part.state.fileFilterQuery = "";
          part.state.fileFilterActive = false;
          part.state.fileCursor = 0;
          part.state.fileOffset = 0;
          part.frame.focused = `${part.core.id}/body`;
        }
        else if (part.value === "button:dock-mode") part.api.cycleDockMode();
        else if (typeof part.value === "string" && part.value.startsWith("button:open-media:")) {
          openMediaFile(part, encodedPayload(part.value, "button:open-media:"));
        }
        else if (typeof part.value === "string" && part.value.startsWith("button:breadcrumb:")) {
          const nextPrefix = encodedPayload(part.value, "button:breadcrumb:");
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

    const MouseGuard = slot("mouse-guard", {
      mouse: (key, part) => {
        if (key.mouse?.action === "press" && key.mouse.button === "left") {
          part.state.diffKeysActive = true;
          return true;
        }
        return false;
      },
    });

    return { Root, Tab, TabBar, Body, FileRow, CheckpointRow, Button, CloseButton, MenuItem, MouseGuard };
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
  const label = `⎇ ${branch}${worktree}`;
  const available = Math.max(0, rect.columns - stats - 4);
  text(frame, rect.x + 1, rect.y, truncate(label, available), styles.muted, rect);
  drawStatPair(frame, rect, rect.y, totals.additions, totals.deletions, styles);
}

function rightPanelPresentationRect(frame: Frame, rect: Rect, mode: RightPanelDockMode): Rect {
  const sameAsFrame = frame.rect.x === rect.x && frame.rect.y === rect.y && frame.rect.columns === rect.columns && frame.rect.rows === rect.rows;
  if (mode === "inline" || sameAsFrame) return rect;
  if (mode === "maximized") return { ...frame.rect };
  const columns = Math.min(frame.rect.columns, Math.max(rect.columns, Math.floor(frame.rect.columns * 0.82)));
  const rows = Math.min(frame.rect.rows, Math.max(rect.rows, Math.floor(frame.rect.rows * 0.82)));
  return {
    x: frame.rect.x + Math.max(0, Math.floor((frame.rect.columns - columns) / 2)),
    y: frame.rect.y + Math.max(0, Math.floor((frame.rect.rows - rows) / 2)),
    columns,
    rows,
  };
}

export function renderRightPanel(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  options: RightPanelRenderOptions = {},
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
  const integrationStore = options.rightPanelStore ?? getRightPanelStoreForIntegrationKey(actions);
  const dockMode = integrationStore.thread(rightPanelThreadKeyFor(state)).mode;
  const panelRect = rightPanelPresentationRect(frame, rect, dockMode);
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
    },
    (root) => {
      const mode = options.colorMode ?? inferAdaptiveDiffColorMode(state.settings.themeName);
      const styles = paletteStyles(frame, mode);
      paint(frame, panelRect, styles.background);
      RightPanel.TabBar(root, { x: panelRect.x, y: panelRect.y, columns: panelRect.columns, rows: 1 });
      if (panelRect.rows === 1) return;
      drawGitHeader(frame, { x: panelRect.x, y: panelRect.y + 1, columns: panelRect.columns, rows: 1 }, root, styles);
      if (panelRect.rows === 2) return;
      const separatorY = panelRect.y + 2;
      text(frame, panelRect.x, separatorY, "─".repeat(panelRect.columns), styles.border, panelRect);
      const body: Rect = {
        x: panelRect.x,
        y: panelRect.y + 3,
        columns: panelRect.columns,
        rows: Math.max(0, panelRect.rows - 3),
      };
      if (body.rows > 0) RightPanel.Body(root, body);
      if (!frame.focused) {
        frame.focused = `${root.core.id}/body`;
        root.state.lastFocusId = frame.focused;
      }
    },
  );
}
