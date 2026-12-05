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
import { DiffView } from "./diffView.ts";
import { parseDiffFileEntries, type ParsedDiffFile, type ParsedDiffHunk } from "./parser.ts";

export type RightPanelTab = "diff" | "files" | "checkpoints";

export interface RightPanelRenderOptions {
  readonly highlighter?: SyntaxHighlighter;
  readonly preferredFilePath?: string;
  readonly colorMode?: AdaptiveDiffColorMode;
  readonly id?: string;
  readonly activeTab?: RightPanelTab;
  readonly defaultActiveTab?: RightPanelTab;
  readonly onActiveTabChange?: (tab: RightPanelTab, details: ChangeDetails) => void;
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
}

export interface RightPanelState {
  readonly activeTab: Controllable<RightPanelTab>;
  selectedFilePath: string | null;
  lastPreferredFilePath?: string;
  selectorOpen: boolean;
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
  readonly handleGlobalKey: (key: Key, part: RightPanelPart) => boolean;
  readonly handleTabBarKey: (key: Key, part: RightPanelPart) => boolean;
  readonly handleBodyKey: (key: Key, part: RightPanelPart) => boolean;
}

const TABS: readonly RightPanelTab[] = ["diff", "files", "checkpoints"];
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
  try {
    const orderable = files.map((file) => ({
      ...file,
      additionLines: patchChangeLines(file.patch, "+"),
      deletionLines: patchChangeLines(file.patch, "-"),
    }));
    const ordered = T3WorkLog.DiffFileOrder.orderDiffFilesForReview(orderable, (file) => file.path);
    orderedFileCache.set(files, ordered);
    return ordered;
  } catch {
    return files;
  }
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
    ? Math.min(files.length, 5, Math.max(0, rect.rows - 4))
    : 0;
  for (let row = 0; row < selectorRows; row += 1) {
    const file = files[row];
    if (!file) continue;
    const rowRect = { x: rect.x, y: controlY + 1 + row, columns: rect.columns, rows: 1 };
    RightPanel.FileRow(
      part,
      rowRect,
      (filePart) => drawChangedFileRow(filePart, file, file.path === selected?.path, styles),
      { value: diffSelectorValue(file.path), label: file.path },
    );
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
      ? `/${state.fileFilterQuery}  (esc clears)`
      : "/ filter files…";
  text(frame, rect.x + 1, rect.y, truncate(filterLabel, Math.max(0, rect.columns - 2)), state.fileFilterActive ? styles.accent : styles.muted, rect);

  const listRect: Rect = {
    x: rect.x,
    y: rect.y + 1,
    columns: rect.columns,
    rows: Math.max(0, rect.rows - 1),
  };
  state.fileRowsVisible = listRect.rows;
  const rows = part.api.fileRows();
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

function drawTabBar(part: RightPanelPart, styles: AdaptiveDiffStyles): void {
  const { frame, rect } = part;
  paint(frame, rect, styles.background);
  const counts = {
    diff: part.props.state.diffFiles.length,
    files: part.props.state.diffFiles.length,
    checkpoints: part.props.state.checkpoints?.length ?? 0,
  } satisfies Record<RightPanelTab, number>;
  const labels: Record<RightPanelTab, string> = {
    diff: `Diff (${counts.diff})`,
    files: `Files (${counts.files})`,
    checkpoints: `Turns (${counts.checkpoints})`,
  };
  let x = rect.x + 1;
  for (const tab of part.api.tabs()) {
    const label = ` ${labels[tab]} `;
    const remaining = rect.x + rect.columns - x;
    if (remaining <= 1) break;
    const width = Math.min(widthOf(label), remaining);
    RightPanel.Tab(
      part,
      { x, y: rect.y, columns: width, rows: 1 },
      (tabPart) => {
        const active = part.api.activeTab() === tab;
        text(
          tabPart.frame,
          tabPart.rect.x,
          tabPart.rect.y,
          truncate(label, tabPart.rect.columns),
          active ? styles.tabActive : styles.tabInactive,
          tabPart.rect,
        );
      },
      { value: tab, label: labels[tab] },
    );
    x += width + 1;
  }
}

function paletteStyles(frame: Frame, mode: AdaptiveDiffColorMode): AdaptiveDiffStyles {
  return createAdaptiveDiffStyles(frame.styles, resolveAdaptiveDiffPalette(mode));
}

export const RightPanel = definePrimitive({
  name: "t3-right-panel",
  state: (context: PrimitiveContext<RightPanelProps>): RightPanelState => {
    const preferred = context.props().preferredFilePath;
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

    function activeTab(): RightPanelTab {
      const current = state.activeTab.get();
      return TABS.includes(current) ? current : "diff";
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
      if (!TABS.includes(tab)) return false;
      const changed = activeTab() !== tab;
      const handled = changed
        ? state.activeTab.set(tab, key?.mouse ? "item-press" : key ? "list-navigation" : "imperative", key)
        : true;
      if (tab !== "diff") state.diffKeysActive = false;
      focusForTab(part, tab);
      return handled;
    }

    function cycleTab(delta: number, key: Key | null = null, part?: RightPanelPart): boolean {
      const index = TABS.indexOf(activeTab());
      const next = TABS[(index + delta + TABS.length) % TABS.length] ?? "diff";
      return selectTab(next, key, part);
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
      if (row.kind === "workspace") return true;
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
        return true;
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
        if (key.name === "up" || ctrlPrevious || char === "k") return moveFile(-1);
        if (key.name === "down" || ctrlNext || char === "j") return moveFile(1);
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
      const tab = activeTab();
      if (tab === "files") return handleFilesKey(key, part);
      if (tab === "checkpoints") return handleCheckpointsKey(key, part);
      return handleDiffKey(key, part);
    }

    function handleGlobalKey(key: Key, part: RightPanelPart): boolean {
      if (key.ctrl || key.alt) return false;
      const char = characterOf(key);
      if (char === "1") return selectTab("diff", key, part);
      if (char === "2") return selectTab("files", key, part);
      if (char === "3") return selectTab("checkpoints", key, part);
      if (char === "[") return cycleTab(-1, key, part);
      if (char === "]") return cycleTab(1, key, part);
      return false;
    }

    function handleTabBarKey(key: Key, part: RightPanelPart): boolean {
      if (key.ctrl || key.alt) return false;
      if (key.name === "left") return cycleTab(-1, key, part);
      if (key.name === "right") return cycleTab(1, key, part);
      if (key.name === "home") return selectTab("diff", key, part);
      if (key.name === "end") return selectTab("checkpoints", key, part);
      return false;
    }

    return {
      tabs: () => TABS,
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
        if (!tab || !TABS.includes(tab)) return `"${args[0] ?? ""}" isn't a right-panel tab`;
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
        const tab = part.api.activeTab();
        if (tab === "files") drawFilesBody(part, part.rect, styles);
        else if (tab === "checkpoints") drawCheckpointsBody(part, part.rect, styles);
        else drawDiffBody(part, part.rect, styles);
      },
    });

    const FileRow = slot("file-row", {
      press: (part, key) => {
        part.api.activateFileRowValue(part.value, key, part);
      },
    });

    const CheckpointRow = slot("checkpoint-row", {
      press: (part, key) => {
        part.api.activateCheckpointRowValue(part.value, key, part);
      },
    });

    const Button = slot("button", {
      press: (part) => {
        if (part.value === "button:layout") part.api.toggleDiffLayout();
        else if (part.value === "button:open-modal") part.api.openDiffModal();
        else if (part.value === "button:diff-selector") part.state.selectorOpen = !part.state.selectorOpen;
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

    return { Root, Tab, TabBar, Body, FileRow, CheckpointRow, Button, MouseGuard };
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

export function renderRightPanel(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  options: RightPanelRenderOptions = {},
): void {
  if (rect.columns <= 0 || rect.rows <= 0) return;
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
    },
    (root) => {
      const mode = options.colorMode ?? inferAdaptiveDiffColorMode(state.settings.themeName);
      const styles = paletteStyles(frame, mode);
      paint(frame, rect, styles.background);
      RightPanel.TabBar(root, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 });
      if (rect.rows === 1) return;
      drawGitHeader(frame, { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: 1 }, root, styles);
      if (rect.rows === 2) return;
      const separatorY = rect.y + 2;
      text(frame, rect.x, separatorY, "─".repeat(rect.columns), styles.border, rect);
      const body: Rect = {
        x: rect.x,
        y: rect.y + 3,
        columns: rect.columns,
        rows: Math.max(0, rect.rows - 3),
      };
      if (body.rows > 0) RightPanel.Body(root, body);
      if (!frame.focused) {
        frame.focused = `${root.core.id}/body`;
        root.state.lastFocusId = frame.focused;
      }
    },
  );
}
