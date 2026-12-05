import {
  controllable,
  definePrimitive,
  paint,
  text,
  truncate,
  type ChangeDetails,
  type Frame,
  type Key,
  type Line,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  type StyleInput,
  type Styles,
} from "tui";
import type { SyntaxHighlighter } from "../ui/types.ts";
import type { DiffFileEntry } from "../ui/types.ts";
import { createCachedHighlighter, type CachedHighlighter } from "./highlighter.ts";
import {
  parseDiffFileEntries,
  patchFingerprint,
  type ParsedDiffFile,
  type ParsedDiffHunk,
  type ParsedDiffLine,
  type TextChangeRange,
} from "./parser.ts";

export type DiffLayoutMode = "unified" | "split";
export type DiffViewInputFile = ParsedDiffFile | DiffFileEntry;

export interface DiffViewProps extends RootProps {
  files?: readonly DiffViewInputFile[];
  file?: DiffViewInputFile;
  highlighter?: SyntaxHighlighter;
  fileIndex?: number;
  defaultFileIndex?: number;
  onFileIndexChange?: (fileIndex: number, details: ChangeDetails) => void;
  layout?: DiffLayoutMode;
  defaultLayout?: DiffLayoutMode;
  onLayoutChange?: (layout: DiffLayoutMode, details: ChangeDetails) => void;
  offset?: number;
  defaultOffset?: number;
  onOffsetChange?: (offset: number, details: ChangeDetails) => void;
  narrowColumns?: number;
  showLineNumbers?: boolean;
  showFileHeader?: boolean;
}

interface UnifiedDiffRow {
  readonly kind: "hunk" | "line";
  readonly hunkIndex: number;
  readonly line?: ParsedDiffLine;
  readonly header?: string;
}

interface SplitDiffRow {
  readonly kind: "hunk" | "line";
  readonly hunkIndex: number;
  readonly left?: ParsedDiffLine;
  readonly right?: ParsedDiffLine;
  readonly header?: string;
}

type ViewRow = UnifiedDiffRow | SplitDiffRow;

const ADD_BG = "#123626";
const ADD_EMPHASIS_BG = "#1f6f43";
const DEL_BG = "#3a2026";
const DEL_EMPHASIS_BG = "#8e2f3c";
const HUNK_BG = "#172033";
const HEADER_BG = "#10151f";
const MUTED_FG = "#6e7681";
const ADD_FG = "#56d364";
const DEL_FG = "#f85149";
const HUNK_FG = "#7aa2ff";
const RGB = 0x1000000;
const BOLD = 1;
const DIM = 2;
const ITALIC = 4;
const UNDERLINE = 8;
const INVERSE = 16;
const STRIKETHROUGH = 32;

function isParsedDiffFile(file: DiffViewInputFile): file is ParsedDiffFile {
  return Array.isArray((file as ParsedDiffFile).hunks);
}

function inputsOf(props: DiffViewProps): readonly DiffViewInputFile[] {
  if (props.files) return props.files;
  if (props.file) return [props.file];
  return [];
}

function fingerprintInputs(inputs: readonly DiffViewInputFile[]): string {
  return inputs
    .map((file) => {
      if (isParsedDiffFile(file)) {
        return `p:${file.path}:${file.oldPath ?? ""}:${file.additions}:${file.deletions}:${file.hunks.length}`;
      }
      return `e:${file.path}:${file.oldPath ?? ""}:${file.additions}:${file.deletions}:${file.patch.length}:${patchFingerprint(file.patch)}`;
    })
    .join("\n");
}

function materialize(inputs: readonly DiffViewInputFile[]): ParsedDiffFile[] {
  return inputs.map((input) => {
    if (isParsedDiffFile(input)) return input;
    const parsed = parseDiffFileEntries([input])[0];
    if (!parsed) throw new Error(`unable to materialize diff entry for ${input.path}`);
    return parsed;
  });
}

function buildUnifiedRows(file: ParsedDiffFile): UnifiedDiffRow[] {
  const rows: UnifiedDiffRow[] = [];
  file.hunks.forEach((hunk, hunkIndex) => {
    rows.push({ kind: "hunk", hunkIndex, header: hunk.header });
    for (const line of hunk.lines) {
      rows.push({ kind: "line", hunkIndex, line });
    }
  });
  return rows;
}

function buildSplitRows(file: ParsedDiffFile): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  file.hunks.forEach((hunk, hunkIndex) => {
    rows.push({ kind: "hunk", hunkIndex, header: hunk.header });
    let index = 0;
    while (index < hunk.lines.length) {
      const line = hunk.lines[index];
      if (!line) break;
      if (line.kind === "context" || !line.changeId) {
        rows.push({ kind: "line", hunkIndex, left: line, right: line });
        index += 1;
        continue;
      }
      const group: ParsedDiffLine[] = [];
      while (index < hunk.lines.length && hunk.lines[index]?.changeId === line.changeId) {
        const grouped = hunk.lines[index];
        if (grouped) group.push(grouped);
        index += 1;
      }
      const deletions = group.filter((item) => item.kind === "deletion");
      const additions = group.filter((item) => item.kind === "addition");
      const count = Math.max(deletions.length, additions.length);
      for (let at = 0; at < count; at += 1) {
        rows.push({ kind: "line", hunkIndex, left: deletions[at], right: additions[at] });
      }
    }
  });
  return rows;
}

const rowCache = new WeakMap<ParsedDiffFile, { unified?: UnifiedDiffRow[]; split?: SplitDiffRow[] }>();

function rowsFor(file: ParsedDiffFile, layout: DiffLayoutMode): ViewRow[] {
  let cached = rowCache.get(file);
  if (!cached) {
    cached = {};
    rowCache.set(file, cached);
  }
  if (layout === "split") {
    cached.split ??= buildSplitRows(file);
    return cached.split;
  }
  cached.unified ??= buildUnifiedRows(file);
  return cached.unified;
}

function maxLineNumber(file: ParsedDiffFile): number {
  let max = 0;
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      max = Math.max(max, line.oldLineNo ?? 0, line.newLineNo ?? 0);
    }
  }
  return max;
}

function hunkCopyText(hunk: ParsedDiffHunk): string {
  const rows = hunk.lines.map((line) => {
    const prefix = line.kind === "addition" ? "+" : line.kind === "deletion" ? "-" : " ";
    return `${prefix}${line.text}`;
  });
  return [hunk.header, ...rows].join("\n");
}

function storedColor(value: number | undefined): StyleInput["fg"] {
  if (value === undefined || value < 0) return undefined;
  if ((value & RGB) !== 0) {
    return `#${(value & 0xffffff).toString(16).padStart(6, "0")}` as `#${string}`;
  }
  return value;
}

function decodeStyle(styles: Styles, id: number): StyleInput {
  const attrs = styles.attributes[id] ?? 0;
  return {
    fg: storedColor(styles.foregrounds[id]),
    bg: storedColor(styles.backgrounds[id]),
    bold: (attrs & BOLD) !== 0,
    dim: (attrs & DIM) !== 0,
    italic: (attrs & ITALIC) !== 0,
    underline: (attrs & UNDERLINE) !== 0,
    inverse: (attrs & INVERSE) !== 0,
    strikethrough: (attrs & STRIKETHROUGH) !== 0,
    link: styles.links[id] || undefined,
  };
}

function insideRanges(position: number, ranges: readonly TextChangeRange[]): boolean {
  return ranges.some((range) => position >= range.start && position < range.end);
}

function appendSpan(line: Line, textValue: string, style: number): void {
  if (!textValue) return;
  const last = line[line.length - 1];
  if (last && last.style === style) last.text += textValue;
  else line.push({ text: textValue, style });
}

function blendSpans(
  styles: Styles,
  spans: readonly Line[number][],
  normalBg: `#${string}` | undefined,
  emphasisBg: `#${string}` | undefined,
  ranges: readonly TextChangeRange[],
): Line {
  const out: Line = [];
  let cursor = 0;
  for (const span of spans) {
    const spanStart = cursor;
    cursor += span.text.length;
    let at = 0;
    while (at < span.text.length) {
      const absolute = spanStart + at;
      const emphasized = emphasisBg !== undefined && insideRanges(absolute, ranges);
      let length = span.text.length - at;
      for (const range of ranges) {
        for (const boundary of [range.start, range.end]) {
          if (boundary > absolute && boundary < spanStart + span.text.length) {
            length = Math.min(length, boundary - absolute);
          }
        }
      }
      length = Math.max(1, length);
      const input = decodeStyle(styles, span.style);
      if (emphasized || normalBg !== undefined) {
        input.bg = emphasized ? emphasisBg : normalBg;
      }
      appendSpan(out, span.text.slice(at, at + length), styles.style(input));
      at += length;
    }
  }
  return out;
}

function lineBackground(kind: ParsedDiffLine["kind"]): `#${string}` | undefined {
  if (kind === "addition") return ADD_BG;
  if (kind === "deletion") return DEL_BG;
  return undefined;
}

function lineEmphasisBackground(kind: ParsedDiffLine["kind"]): `#${string}` | undefined {
  if (kind === "addition") return ADD_EMPHASIS_BG;
  if (kind === "deletion") return DEL_EMPHASIS_BG;
  return undefined;
}

function lineForeground(kind: ParsedDiffLine["kind"]): `#${string}` {
  if (kind === "addition") return ADD_FG;
  if (kind === "deletion") return DEL_FG;
  return "#c9d1d9";
}

function highlightedLine(
  frame: Frame,
  highlighter: SyntaxHighlighter,
  file: ParsedDiffFile,
  line: ParsedDiffLine,
): Line {
  return highlighter.highlightCodeToLines(line.text, file.language, frame.styles)[0] ?? [];
}

function styledContentLine(
  frame: Frame,
  highlighter: SyntaxHighlighter,
  file: ParsedDiffFile,
  line: ParsedDiffLine,
): Line {
  return blendSpans(
    frame.styles,
    highlightedLine(frame, highlighter, file, line),
    lineBackground(line.kind),
    lineEmphasisBackground(line.kind),
    line.intralineRanges,
  );
}

function writeSpans(frame: Frame, x: number, y: number, spans: Line, clip: Rect): void {
  let at = x;
  for (const span of spans) {
    at = text(frame, at, y, span.text, span.style, clip);
  }
}

function paintRow(frame: Frame, x: number, y: number, columns: number, input: StyleInput): void {
  if (columns > 0) paint(frame, { x, y, columns, rows: 1 }, input);
}

function lineNumberWidth(file: ParsedDiffFile, enabled: boolean): number {
  return enabled ? Math.max(2, String(Math.max(1, maxLineNumber(file))).length) : 0;
}

function unifiedMetrics(file: ParsedDiffFile, enabled: boolean): {
  numberWidth: number;
  gutterWidth: number;
  contentOffset: number;
} {
  const numberWidth = lineNumberWidth(file, enabled);
  if (!enabled) return { numberWidth, gutterWidth: 2, contentOffset: 2 };
  const gutterWidth = numberWidth * 2 + 4;
  return { numberWidth, gutterWidth, contentOffset: gutterWidth };
}

function drawUnifiedLine(
  frame: Frame,
  rect: Rect,
  y: number,
  file: ParsedDiffFile,
  line: ParsedDiffLine,
  highlighter: SyntaxHighlighter,
  showLineNumbers: boolean,
): void {
  const background = lineBackground(line.kind);
  const base: StyleInput = background ? { bg: background } : {};
  paintRow(frame, rect.x, y, rect.columns, base);
  const metrics = unifiedMetrics(file, showLineNumbers);
  const gutterStyle: StyleInput = { fg: MUTED_FG, bg: background };
  if (showLineNumbers) {
    const oldText = line.oldLineNo === undefined ? " ".repeat(metrics.numberWidth) : String(line.oldLineNo).padStart(metrics.numberWidth);
    const newText = line.newLineNo === undefined ? " ".repeat(metrics.numberWidth) : String(line.newLineNo).padStart(metrics.numberWidth);
    text(frame, rect.x, y, oldText, gutterStyle, rect);
    text(frame, rect.x + metrics.numberWidth + 1, y, newText, gutterStyle, rect);
  }
  const signX = showLineNumbers ? rect.x + metrics.numberWidth * 2 + 2 : rect.x;
  const sign = line.kind === "addition" ? "+" : line.kind === "deletion" ? "-" : " ";
  text(frame, signX, y, sign, { fg: lineForeground(line.kind), bg: background, bold: line.kind !== "context" }, rect);
  const contentX = rect.x + metrics.contentOffset;
  if (contentX >= rect.x + rect.columns) return;
  writeSpans(
    frame,
    contentX,
    y,
    styledContentLine(frame, highlighter, file, line),
    { x: contentX, y, columns: Math.max(0, rect.x + rect.columns - contentX), rows: 1 },
  );
}

function drawSplitSide(
  frame: Frame,
  x: number,
  y: number,
  columns: number,
  file: ParsedDiffFile,
  line: ParsedDiffLine | undefined,
  side: "old" | "new",
  highlighter: SyntaxHighlighter,
  numberWidth: number,
  showLineNumbers: boolean,
): void {
  if (columns <= 0) return;
  if (!line) return;
  const background = lineBackground(line.kind);
  paintRow(frame, x, y, columns, background ? { bg: background } : {});
  const number = side === "old" ? line.oldLineNo : line.newLineNo;
  const sign = line.kind === "addition" ? "+" : line.kind === "deletion" ? "-" : " ";
  const gutterWidth = showLineNumbers ? numberWidth + 3 : 2;
  if (gutterWidth >= columns) return;
  const gutter = showLineNumbers
    ? `${number === undefined ? " ".repeat(numberWidth) : String(number).padStart(numberWidth)} ${sign} `
    : `${sign} `;
  text(frame, x, y, gutter, { fg: lineForeground(line.kind), bg: background, dim: line.kind === "context" }, { x, y, columns, rows: 1 });
  const contentX = x + gutterWidth;
  writeSpans(
    frame,
    contentX,
    y,
    styledContentLine(frame, highlighter, file, line),
    { x: contentX, y, columns: Math.max(0, x + columns - contentX), rows: 1 },
  );
}

function drawHunkRow(frame: Frame, rect: Rect, y: number, header: string): void {
  paintRow(frame, rect.x, y, rect.columns, { bg: HUNK_BG });
  text(frame, rect.x + 1, y, truncate(header, Math.max(1, rect.columns - 2)), { fg: HUNK_FG, bg: HUNK_BG, bold: true }, rect);
}

function scrollbar(frame: Frame, rect: Rect, total: number, offset: number): void {
  if (total <= rect.rows || rect.columns < 1 || rect.rows <= 0) return;
  const x = rect.x + rect.columns - 1;
  const track = frame.styles.style({ fg: "#30363d" });
  const thumbStyle = frame.styles.style({ fg: "#7aa2ff" });
  const thumb = Math.max(1, Math.round((rect.rows * rect.rows) / total));
  const most = Math.max(1, total - rect.rows);
  const top = Math.round(((rect.rows - thumb) * offset) / most);
  for (let row = 0; row < rect.rows; row += 1) {
    text(frame, x, rect.y + row, row >= top && row < top + thumb ? "┃" : "│", row >= top && row < top + thumb ? thumbStyle : track, rect);
  }
}

export const DiffView = definePrimitive({
  name: "diff-view",
  state: (context: PrimitiveContext<DiffViewProps>) => ({
    fileIndex: controllable(
      context,
      "fileIndex",
      (props) => props.fileIndex,
      context.props().defaultFileIndex ?? 0,
      (props, value, details) => props.onFileIndexChange?.(value, details),
    ),
    layout: controllable(
      context,
      "layout",
      (props) => props.layout,
      context.props().defaultLayout ?? "unified",
      (props, value, details) => props.onLayoutChange?.(value, details),
    ),
    offset: controllable(
      context,
      "offset",
      (props) => props.offset,
      context.props().defaultOffset ?? 0,
      (props, value, details) => props.onOffsetChange?.(value, details),
    ),
    rowsVisible: 0,
    columns: 0,
    renderedLayout: "unified" as DiffLayoutMode,
    ownedHighlighter: null as CachedHighlighter | null,
    inputFingerprint: "",
    materialized: [] as ParsedDiffFile[],
  }),
  api: (context, state) => {
    function ownedHighlighter(): SyntaxHighlighter {
      state.ownedHighlighter ??= createCachedHighlighter({
        maxCacheEntries: 768,
      });
      return state.ownedHighlighter;
    }

    function inputFiles(): readonly DiffViewInputFile[] {
      return inputsOf(context.props());
    }

    function files(): ParsedDiffFile[] {
      const inputs = inputFiles();
      const fingerprint = fingerprintInputs(inputs);
      if (fingerprint !== state.inputFingerprint) {
        state.inputFingerprint = fingerprint;
        state.materialized = materialize(inputs);
      }
      return state.materialized;
    }

    function fileIndex(): number {
      const count = files().length;
      if (count === 0) return 0;
      return Math.max(0, Math.min(count - 1, state.fileIndex.get()));
    }

    function file(): ParsedDiffFile | undefined {
      return files()[fileIndex()];
    }

    function layout(): DiffLayoutMode {
      return state.layout.get();
    }

    function effectiveLayout(columns = state.columns): DiffLayoutMode {
      const narrow = context.props().narrowColumns ?? 100;
      return layout() === "split" && columns >= narrow ? "split" : "unified";
    }

    function currentRows(): ViewRow[] {
      const current = file();
      if (!current) return [];
      return rowsFor(current, state.renderedLayout || effectiveLayout());
    }

    function total(): number {
      return currentRows().length;
    }

    function most(): number {
      return Math.max(0, total() - state.rowsVisible);
    }

    function offset(): number {
      return Math.max(0, Math.min(most(), state.offset.get()));
    }

    function scrollTo(next: number, key: Key | null = null): boolean {
      const before = offset();
      const clamped = Math.max(0, Math.min(most(), next));
      if (clamped === before) return false;
      return state.offset.set(clamped, key ? "keyboard" : "imperative", key);
    }

    function selectFile(next: number, key: Key | null = null): boolean {
      const count = files().length;
      if (count === 0) return false;
      const clamped = Math.max(0, Math.min(count - 1, next));
      if (clamped === fileIndex()) return false;
      const changed = state.fileIndex.set(clamped, key ? "keyboard" : "imperative", key);
      if (changed) state.offset.set(0, "imperative", null);
      return changed;
    }

    function moveFile(delta: number, key: Key): boolean {
      const count = files().length;
      if (count < 2) return false;
      const next = (fileIndex() + delta + count) % count;
      return selectFile(next, key);
    }

    function toggleLayout(key: Key | null = null): boolean {
      const next = layout() === "split" ? "unified" : "split";
      return state.layout.set(next, key ? "keyboard" : "imperative", key);
    }

    function hunkHeaders(): { row: number; hunkIndex: number }[] {
      const headers: { row: number; hunkIndex: number }[] = [];
      currentRows().forEach((row, rowIndex) => {
        if (row.kind === "hunk") headers.push({ row: rowIndex, hunkIndex: row.hunkIndex });
      });
      return headers;
    }

    function jumpNextHunk(key: Key | null = null): boolean {
      const current = offset();
      const found = hunkHeaders().find((header) => header.row > current);
      return found !== undefined && scrollTo(found.row, key);
    }

    function jumpPreviousHunk(key: Key | null = null): boolean {
      const current = offset();
      const headers = hunkHeaders();
      const atCurrent = headers.some((header) => header.row === current);
      const candidates = headers.filter((header) => (atCurrent ? header.row < current : header.row <= current));
      const found = candidates[candidates.length - 1];
      return found !== undefined && scrollTo(found.row, key);
    }

    function copyCurrentHunk(frame: Frame): boolean {
      const current = file();
      if (!current || current.hunks.length === 0) return false;
      const rows = currentRows();
      const row = rows[Math.max(0, Math.min(rows.length - 1, offset()))];
      const hunkIndex = row?.hunkIndex ?? 0;
      const hunk = current.hunks[hunkIndex];
      if (!hunk) return false;
      frame.copy(hunkCopyText(hunk));
      return true;
    }

    function scrollByKey(key: Key): boolean {
      if (key.name === "up") return scrollTo(offset() - 1, key);
      if (key.name === "down") return scrollTo(offset() + 1, key);
      if (key.name === "pageup") return scrollTo(offset() - Math.max(1, state.rowsVisible), key);
      if (key.name === "pagedown") return scrollTo(offset() + Math.max(1, state.rowsVisible), key);
      if (key.name === "home") return scrollTo(0, key);
      if (key.name === "end") return scrollTo(total(), key);
      return false;
    }

    function characterOf(key: Key): string {
      return (key.text || key.base).toLowerCase();
    }

    function handleKey(key: Key, frame: Frame): boolean {
      const char = characterOf(key);
      if (key.ctrl && !key.alt && char === "p") return moveFile(-1, key);
      if (key.ctrl && !key.alt && char === "n") return moveFile(1, key);
      if (!key.ctrl && !key.alt && char === "[") return moveFile(-1, key);
      if (!key.ctrl && !key.alt && char === "]") return moveFile(1, key);
      if (scrollByKey(key)) return true;
      if (key.ctrl || key.alt) return false;
      if (char === "j") return scrollTo(offset() + 1, key);
      if (char === "k") return scrollTo(offset() - 1, key);
      if (char === "n") return jumpNextHunk(key);
      if (char === "p") return jumpPreviousHunk(key);
      if (char === "v") return toggleLayout(key);
      if (char === "y") return copyCurrentHunk(frame);
      return false;
    }

    return {
      files,
      file,
      fileIndex,
      layout,
      effectiveLayout,
      rows: currentRows,
      total,
      offset,
      scrollTo,
      selectFile,
      moveFile,
      toggleLayout,
      jumpNextHunk,
      jumpPreviousHunk,
      copyCurrentHunk,
      handleKey,
      highlighter: ownedHighlighter,
    };
  },
  keys: (key, part) => part.api.handleKey(key, part.frame),
  agent: (root) => ({
    state: {
      fileIndex: root.api.fileIndex(),
      layout: root.api.layout(),
      effectiveLayout: root.api.effectiveLayout(),
      offset: root.api.offset(),
      files: root.api.files().length,
    },
    items: root.api.files().map((file, index) => ({ value: String(index), label: file.path })),
    actions: {
      openFile: (args) => {
        const index = Number(args[0]);
        if (!Number.isFinite(index)) return `"${args[0] ?? ""}" isn't a file index`;
        root.api.selectFile(index);
        return "";
      },
      toggleLayout: () => {
        root.api.toggleLayout();
        return "";
      },
      nextHunk: () => {
        root.api.jumpNextHunk();
        return "";
      },
      previousHunk: () => {
        root.api.jumpPreviousHunk();
        return "";
      },
    },
  }),
  slots: (slot, Root) => {
    const Viewport = slot("viewport", {
      focusable: true,
      keys: (key, viewport) => viewport.api.handleKey(key, viewport.frame),
      draw: (viewport) => {
        const { frame, rect } = viewport;
        const files = viewport.api.files();
        const props = viewport.props;
        const highlighter = props.highlighter ?? viewport.api.highlighter();
        const file = viewport.api.file();
        if (!file) {
          text(frame, rect.x + 1, rect.y, "(no diff files)", frame.theme.muted, rect);
          return;
        }

        const showHeader = props.showFileHeader !== false && rect.rows > 1;
        const headerRows = showHeader ? 1 : 0;
        const contentRect: Rect = {
          x: rect.x,
          y: rect.y + headerRows,
          columns: rect.columns,
          rows: Math.max(0, rect.rows - headerRows),
        };
        const layout = viewport.api.effectiveLayout(rect.columns);
        viewport.state.renderedLayout = layout;
        viewport.state.columns = rect.columns;
        viewport.state.rowsVisible = contentRect.rows;

        if (showHeader) {
          paintRow(frame, rect.x, rect.y, rect.columns, { bg: HEADER_BG });
          const index = viewport.api.fileIndex();
          const fileLabel = files.length > 1 ? `[${index + 1}/${files.length}] ${file.path}` : file.path;
          const rename = file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ` : "";
          const stats = `+${file.additions} -${file.deletions}`;
          const mode = layout === "split" ? "split" : "unified";
          const label = ` ${rename}${fileLabel}  ${stats}  ${mode}${files.length > 1 ? "  [ ] files" : ""}`;
          text(frame, rect.x, rect.y, truncate(label, Math.max(1, rect.columns - 1)), { fg: "#c9d1d9", bg: HEADER_BG, bold: true }, rect);
        }

        const rows = rowsFor(file, layout);
        const total = rows.length;
        const offset = viewport.api.offset();
        const bar = total > contentRect.rows && contentRect.columns > 8 ? 1 : 0;
        const bodyRect: Rect = {
          x: contentRect.x,
          y: contentRect.y,
          columns: Math.max(0, contentRect.columns - bar),
          rows: contentRect.rows,
        };
        const showLineNumbers = props.showLineNumbers !== false;
        const numberWidth = lineNumberWidth(file, showLineNumbers);

        for (let row = 0; row < bodyRect.rows; row += 1) {
          const item = rows[offset + row];
          if (!item) break;
          const y = bodyRect.y + row;
          if (item.kind === "hunk") {
            drawHunkRow(frame, bodyRect, y, item.header ?? "");
            continue;
          }
          if (layout === "unified") {
            const line = (item as UnifiedDiffRow).line;
            if (line) drawUnifiedLine(frame, bodyRect, y, file, line, highlighter, showLineNumbers);
          } else {
            const splitRow = item as SplitDiffRow;
            const available = bodyRect.columns;
            if (available < 8) {
              const line = splitRow.left ?? splitRow.right;
              if (line) drawUnifiedLine(frame, bodyRect, y, file, line, highlighter, showLineNumbers);
              continue;
            }
            const separator = 1;
            const leftWidth = Math.floor((available - separator) / 2);
            const rightWidth = Math.max(0, available - separator - leftWidth);
            drawSplitSide(frame, bodyRect.x, y, leftWidth, file, splitRow.left, "old", highlighter, numberWidth, showLineNumbers);
            text(frame, bodyRect.x + leftWidth, y, "│", { fg: "#30363d" }, { x: bodyRect.x + leftWidth, y, columns: 1, rows: 1 });
            drawSplitSide(frame, bodyRect.x + leftWidth + separator, y, rightWidth, file, splitRow.right, "new", highlighter, numberWidth, showLineNumbers);
          }
        }
        if (bar) scrollbar(frame, { x: bodyRect.x + bodyRect.columns, y: bodyRect.y, columns: 1, rows: bodyRect.rows }, total, offset);
      },
    });
    return { Root, Viewport };
  },
});


export type DiffViewComponent = typeof DiffView;
