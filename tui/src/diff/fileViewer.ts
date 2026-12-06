import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, resolve } from "node:path";
import { drawLines, paint, scrollIntoView, text, truncate, widthOf, type Frame, type Key, type Line, type Rect } from "tui";
import type { SyntaxHighlighter } from "../ui/types.ts";

export interface FileViewerContent {
  readonly path: string;
  readonly text: string;
  readonly language?: string;
  readonly truncated?: boolean;
  readonly error?: string;
  /** Set when the file is binary; `text` is empty and callers must render a summary card instead. */
  readonly binary?: { readonly sizeBytes: number };
}

export interface FileViewerStyles {
  readonly background: number;
  readonly text: number;
  readonly muted: number;
  readonly subtle: number;
  readonly accent: number;
  readonly selected: number;
}

export interface FileViewerState {
  offset: number;
  rowsVisible: number;
  maxOffset: number;
  cursorLine: number;
  lastRevealRequestId: number;
  highlightKey?: string;
  highlighted?: readonly Line[];
}

export interface FileViewerRenderInput {
  readonly content: FileViewerContent;
  readonly highlighter?: SyntaxHighlighter;
  readonly styles: FileViewerStyles;
  readonly state: FileViewerState;
  readonly revealLine?: number | null;
  readonly revealRequestId?: number;
}

export type FileContentMap = Readonly<Record<string, string>> | ReadonlyMap<string, string>;

const MAX_FILE_BYTES = 512 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const BOUNDED_READ_CACHE_CAPACITY = 64;

const MEDIA_FILE_KINDS: Readonly<Record<string, string>> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  heic: "image",
  tif: "image",
  tiff: "image",
  mp4: "video",
  mov: "video",
  webm: "video",
  mkv: "video",
  avi: "video",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  ogg: "audio",
  flac: "audio",
  aac: "audio",
  pdf: "document",
};

export function mediaKindForPath(path: string): string | undefined {
  const extension = path.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return extension === undefined ? undefined : MEDIA_FILE_KINDS[extension];
}

export type BoundedTextFile =
  | { readonly kind: "text"; readonly text: string; readonly truncated: boolean; readonly sizeBytes: number }
  | { readonly kind: "binary"; readonly sizeBytes: number; readonly reason: "nul" | "media" }
  | { readonly kind: "not-file" };

const boundedReadCache = new Map<string, BoundedTextFile>();

function cacheBoundedRead(key: string, value: BoundedTextFile): void {
  boundedReadCache.delete(key);
  boundedReadCache.set(key, value);
  if (boundedReadCache.size > BOUNDED_READ_CACHE_CAPACITY) {
    const oldest = boundedReadCache.keys().next();
    if (!oldest.done) boundedReadCache.delete(oldest.value);
  }
}

/**
 * Reads at most `maxBytes` of a file. Never loads more than the prefix, sniffs
 * the first 8 KiB for NUL bytes (or a media extension) to classify binaries, and
 * caches results by path + mtime + size in a bounded LRU.
 */
export function readBoundedTextFile(path: string, maxBytes = MAX_FILE_BYTES): BoundedTextFile {
  const stats = statSync(path);
  if (!stats.isFile()) return { kind: "not-file" };
  const key = `${path}@${stats.mtimeMs}:${stats.size}:${maxBytes}`;
  const cached = boundedReadCache.get(key);
  if (cached !== undefined) {
    cacheBoundedRead(key, cached);
    return cached;
  }
  let result: BoundedTextFile;
  if (mediaKindForPath(path) !== undefined) {
    result = { kind: "binary", sizeBytes: stats.size, reason: "media" };
  } else {
    const length = Math.min(stats.size, maxBytes);
    const bytes = new Uint8Array(length);
    const fd = openSync(path, "r");
    let read = 0;
    try {
      while (read < length) {
        const count = readSync(fd, bytes, read, length - read, read);
        if (count === 0) break;
        read += count;
      }
    } finally {
      closeSync(fd);
    }
    const content = bytes.subarray(0, read);
    if (content.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      result = { kind: "binary", sizeBytes: stats.size, reason: "nul" };
    } else {
      const truncated = stats.size > maxBytes;
      // stream mode drops a multibyte sequence cut by the byte limit instead of emitting U+FFFD
      const decoded = new TextDecoder("utf-8").decode(content, { stream: truncated });
      result = { kind: "text", text: decoded, truncated, sizeBytes: stats.size };
    }
  }
  cacheBoundedRead(key, result);
  return result;
}

export function fileViewerLineCount(content: FileViewerContent): number {
  if (content.error !== undefined || content.binary !== undefined || content.text.length === 0) return 0;
  return content.text.replace(/\r\n?/g, "\n").split("\n").length;
}

export function createFileViewerState(): FileViewerState {
  return {
    offset: 0,
    rowsVisible: 1,
    maxOffset: 0,
    cursorLine: 1,
    lastRevealRequestId: 0,
  };
}

export function languageForPath(path: string): string | undefined {
  const extension = path.toLowerCase().match(/\.([a-z0-9_+-]+)$/)?.[1];
  switch (extension) {
    case "ts": case "tsx": case "mts": case "cts": return "typescript";
    case "js": case "jsx": case "mjs": case "cjs": return "javascript";
    case "json": return "json";
    case "md": case "markdown": return "markdown";
    case "py": return "python";
    case "rs": return "rust";
    case "go": return "go";
    case "rb": return "ruby";
    case "java": return "java";
    case "c": case "h": return "c";
    case "cc": case "cpp": case "cxx": case "hpp": return "cpp";
    case "css": return "css";
    case "html": case "htm": return "html";
    case "sh": case "bash": case "zsh": return "shell";
    case "yml": case "yaml": return "yaml";
    case "toml": return "toml";
    case "xml": return "xml";
    case "sql": return "sql";
    case "diff": case "patch": return "diff";
    default: return extension;
  }
}

function plainHighlightedLines(source: string, frame: Frame): Line[] {
  const style = frame.styles.style({});
  return source.replace(/\r\n?/g, "\n").split("\n").map((row) => (row.length > 0 ? [{ text: row, style }] : []));
}

export function highlightedFileLines(
  frame: Frame,
  content: FileViewerContent,
  highlighter: SyntaxHighlighter | undefined,
  state: FileViewerState,
): readonly Line[] {
  const key = `${content.path}\0${content.text.length}\0${content.language ?? ""}\0${content.text}`;
  if (state.highlightKey === key && state.highlighted !== undefined) return state.highlighted;
  const language = content.language ?? languageForPath(content.path);
  const lines = highlighter?.highlightCodeToLines(content.text, language, frame.styles) ?? plainHighlightedLines(content.text, frame);
  state.highlightKey = key;
  state.highlighted = lines;
  return lines;
}

export function contentFromMap(path: string, contents: FileContentMap | undefined): FileViewerContent | null {
  if (contents === undefined) return null;
  const value = contents instanceof Map ? contents.get(path) : (contents as Readonly<Record<string, string>>)[path];
  return typeof value === "string"
    ? { path, text: value, language: languageForPath(path) }
    : null;
}

function safeWorkspacePath(workspaceRoot: string, relativePath: string): string | null {
  const root = resolve(workspaceRoot);
  const candidate = isAbsolute(relativePath) ? normalize(relativePath) : resolve(join(root, relativePath));
  return candidate === root || candidate.startsWith(`${root}/`) ? candidate : null;
}

export function readWorkspaceFile(workspaceRoot: string | undefined, relativePath: string): FileViewerContent | null {
  if (workspaceRoot === undefined) return null;
  const filename = safeWorkspacePath(workspaceRoot, relativePath);
  if (filename === null || !existsSync(filename)) return null;
  try {
    const file = readBoundedTextFile(filename);
    if (file.kind === "not-file") return { path: relativePath, text: "", error: "Not a regular file" };
    if (file.kind === "binary") return { path: relativePath, text: "", binary: { sizeBytes: file.sizeBytes } };
    return {
      path: relativePath,
      text: file.text,
      language: languageForPath(relativePath),
      ...(file.truncated ? { truncated: true } : {}),
    };
  } catch (error) {
    return {
      path: relativePath,
      text: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function plainLineText(line: Line | undefined): string {
  return (line ?? []).map((span) => span.text).join("");
}

function reveal(state: FileViewerState, lineCount: number): void {
  const line = Math.max(1, Math.min(Math.max(1, lineCount), state.cursorLine));
  state.cursorLine = line;
  const middle = Math.max(0, Math.floor(state.rowsVisible / 2));
  state.offset = Math.max(0, Math.min(state.maxOffset, line - 1 - middle));
}

export function drawFileViewer(frame: Frame, rect: Rect, input: FileViewerRenderInput): void {
  const { content, styles, state } = input;
  paint(frame, rect, styles.background);
  if (rect.columns <= 0 || rect.rows <= 0) return;
  const title = content.error !== undefined
    ? `⚠ ${content.path}`
    : `${content.path}${content.truncated === true ? " (truncated)" : ""}`;
  const hint = "y copy line · c copy file";
  const hintWidth = widthOf(hint);
  text(frame, rect.x + 1, rect.y, truncate(title, Math.max(0, rect.columns - hintWidth - 3)), styles.accent, rect);
  if (rect.columns > hintWidth + 8) {
    text(frame, rect.x + rect.columns - hintWidth - 1, rect.y, hint, styles.subtle, rect);
  }
  if (rect.rows === 1) return;
  text(frame, rect.x, rect.y + 1, "─".repeat(rect.columns), styles.subtle, rect);
  const body: Rect = { x: rect.x, y: rect.y + 2, columns: rect.columns, rows: Math.max(0, rect.rows - 2) };
  if (body.rows <= 0) return;
  state.rowsVisible = body.rows;

  if (content.error !== undefined) {
    text(frame, body.x + 1, body.y + 1, truncate(content.error, Math.max(0, body.columns - 2)), styles.muted, body);
    return;
  }
  if (content.binary !== undefined) {
    text(
      frame,
      body.x + 1,
      body.y + 1,
      truncate(`Binary file (${content.binary.sizeBytes} bytes)`, Math.max(0, body.columns - 2)),
      styles.muted,
      body,
    );
    return;
  }
  const lines = highlightedFileLines(frame, content, input.highlighter, state);
  const lineCount = Math.max(1, lines.length);
  state.maxOffset = Math.max(0, lineCount - body.rows);
  const revealRequestId = input.revealRequestId ?? 0;
  if ((input.revealLine ?? null) !== null && revealRequestId !== state.lastRevealRequestId) {
    state.lastRevealRequestId = revealRequestId;
    state.cursorLine = input.revealLine ?? 1;
    reveal(state, lineCount);
  }
  state.cursorLine = Math.max(1, Math.min(lineCount, state.cursorLine));
  state.offset = scrollIntoView(Math.max(0, Math.min(state.maxOffset, state.offset)), state.cursorLine - 1, body.rows, lineCount);

  const gutterWidth = Math.max(3, String(lineCount).length + 2);
  for (let row = 0; row < body.rows && state.offset + row < lineCount; row += 1) {
    const lineIndex = state.offset + row;
    const lineNumber = lineIndex + 1;
    const y = body.y + row;
    const selected = lineNumber === state.cursorLine;
    const rowRect: Rect = { x: body.x, y, columns: body.columns, rows: 1 };
    if (selected) paint(frame, rowRect, styles.selected);
    const gutter = `${String(lineNumber).padStart(gutterWidth - 1, " ")} `;
    text(frame, body.x, y, gutter, selected ? styles.selected : styles.subtle, rowRect);
    const codeRect: Rect = {
      x: body.x + gutterWidth,
      y,
      columns: Math.max(0, body.columns - gutterWidth),
      rows: 1,
    };
    drawLines(frame, codeRect, [lines[lineIndex] ?? []]);
  }
  if (lines.length === 0) {
    text(frame, body.x + 1, body.y + 1, "(empty file)", styles.muted, body);
  }
}

function lineCountOf(state: FileViewerState, frame: Frame, content: FileViewerContent, highlighter?: SyntaxHighlighter): number {
  return Math.max(1, highlightedFileLines(frame, content, highlighter, state).length);
}

export function handleFileViewerKey(
  key: Key,
  frame: Frame,
  content: FileViewerContent,
  state: FileViewerState,
  highlighter?: SyntaxHighlighter,
): boolean {
  if (key.ctrl || key.alt) return false;
  const count = lineCountOf(state, frame, content, highlighter);
  const move = (delta: number): boolean => {
    state.cursorLine = Math.max(1, Math.min(count, state.cursorLine + delta));
    state.offset = scrollIntoView(state.offset, state.cursorLine - 1, Math.max(1, state.rowsVisible), count);
    return true;
  };
  if (key.name === "up" || (key.name === "char" && key.text === "k")) return move(-1);
  if (key.name === "down" || (key.name === "char" && key.text === "j")) return move(1);
  if (key.name === "pageup") return move(-Math.max(1, state.rowsVisible));
  if (key.name === "pagedown") return move(Math.max(1, state.rowsVisible));
  if (key.name === "home" || (key.name === "char" && key.text === "g")) {
    state.cursorLine = 1;
    state.offset = 0;
    return true;
  }
  if (key.name === "end" || (key.name === "char" && key.text === "G")) {
    state.cursorLine = count;
    state.offset = state.maxOffset;
    return true;
  }
  if (key.name === "char" && key.text === "y") {
    const lines = highlightedFileLines(frame, content, highlighter, state);
    frame.copy(plainLineText(lines[state.cursorLine - 1] as Line | undefined));
    return true;
  }
  if (key.name === "char" && key.text === "c") {
    frame.copy(content.text);
    return true;
  }
  return false;
}
