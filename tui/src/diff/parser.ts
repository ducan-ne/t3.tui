import { parseDiffFromFile } from "@pierre/diffs";
import { getFiletypeFromFileName } from "@pierre/diffs/utils/getFiletypeFromFileName";
import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import type {
  ChangeTypes,
  FileDiffMetadata,
  Hunk,
  ParsePatchOptions,
} from "@pierre/diffs/types";
import { T3Shared } from "../t3-bridge/index.ts";
import type { DiffFileEntry } from "../ui/types.ts";

export interface TextChangeRange {
  readonly start: number;
  readonly end: number;
}

export type ParsedDiffLineKind = "context" | "addition" | "deletion";

export interface ParsedDiffLine {
  readonly kind: ParsedDiffLineKind;
  readonly text: string;
  readonly oldLineNo?: number;
  readonly newLineNo?: number;
  readonly deletionIndex?: number;
  readonly additionIndex?: number;
  readonly changeId?: string;
  readonly changeIndex?: number;
  readonly paired: boolean;
  readonly intralineRanges: readonly TextChangeRange[];
  readonly cutNoteStart?: number;
}

export interface ParsedDiffHunk {
  readonly index: number;
  readonly header: string;
  readonly context?: string;
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly collapsedBefore: number;
  readonly lines: ParsedDiffLine[];
}

export interface ParsedDiffFile {
  readonly path: string;
  readonly oldPath?: string;
  readonly filetype: string;
  readonly language: string;
  readonly changeType: ChangeTypes;
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: ParsedDiffHunk[];
  readonly isPartial: boolean;
  readonly patch?: string;
  readonly metadata?: FileDiffMetadata;
}

export interface ParseDiffTextOptions extends ParsePatchOptions {
  readonly lineDiffMaxLength?: number;
}

interface WordToken {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

const WORD_PART = /(\s+|[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$])/gu;

function wordTokens(line: string): WordToken[] {
  const tokens: WordToken[] = [];
  for (const match of line.matchAll(WORD_PART)) {
    const text = match[0];
    const start = match.index ?? 0;
    tokens.push({ text, start, end: start + text.length });
  }
  return tokens;
}

function simpleRanges(oldLine: string, newLine: string): {
  deletion: readonly TextChangeRange[];
  addition: readonly TextChangeRange[];
} {
  let prefix = 0;
  const shortest = Math.min(oldLine.length, newLine.length);
  while (prefix < shortest && oldLine[prefix] === newLine[prefix]) prefix += 1;
  let oldSuffix = oldLine.length;
  let newSuffix = newLine.length;
  while (
    oldSuffix > prefix &&
    newSuffix > prefix &&
    oldLine[oldSuffix - 1] === newLine[newSuffix - 1]
  ) {
    oldSuffix -= 1;
    newSuffix -= 1;
  }
  return {
    deletion: oldSuffix > prefix ? [{ start: prefix, end: oldSuffix }] : [],
    addition: newSuffix > prefix ? [{ start: prefix, end: newSuffix }] : [],
  };
}

export function computeIntralineDiffRanges(
  deletionLine: string,
  additionLine: string,
  maxLineLength = 2000,
): { deletion: readonly TextChangeRange[]; addition: readonly TextChangeRange[] } {
  if (deletionLine === additionLine) return { deletion: [], addition: [] };
  const oldTokens = wordTokens(deletionLine);
  const newTokens = wordTokens(additionLine);
  if (
    deletionLine.length > maxLineLength ||
    additionLine.length > maxLineLength ||
    oldTokens.length * newTokens.length > 120_000
  ) {
    return simpleRanges(deletionLine, additionLine);
  }

  const rows = oldTokens.length + 1;
  const columns = newTokens.length + 1;
  const table = new Uint32Array(rows * columns);
  for (let oldAt = oldTokens.length - 1; oldAt >= 0; oldAt -= 1) {
    for (let newAt = newTokens.length - 1; newAt >= 0; newAt -= 1) {
      const at = oldAt * columns + newAt;
      if (oldTokens[oldAt]?.text === newTokens[newAt]?.text) {
        table[at] = (table[(oldAt + 1) * columns + newAt + 1] ?? 0) + 1;
      } else {
        table[at] = Math.max(
          table[(oldAt + 1) * columns + newAt] ?? 0,
          table[oldAt * columns + newAt + 1] ?? 0,
        );
      }
    }
  }

  const oldMatched = new Array<boolean>(oldTokens.length).fill(false);
  const newMatched = new Array<boolean>(newTokens.length).fill(false);
  let oldAt = 0;
  let newAt = 0;
  while (oldAt < oldTokens.length && newAt < newTokens.length) {
    if (oldTokens[oldAt]?.text === newTokens[newAt]?.text) {
      oldMatched[oldAt] = true;
      newMatched[newAt] = true;
      oldAt += 1;
      newAt += 1;
    } else if ((table[(oldAt + 1) * columns + newAt] ?? 0) >= (table[oldAt * columns + newAt + 1] ?? 0)) {
      oldAt += 1;
    } else {
      newAt += 1;
    }
  }

  return {
    deletion: oldTokens.flatMap((token, index) => {
      if (oldMatched[index]) return [];
      const lastMerged = token;
      return [{ start: lastMerged.start, end: lastMerged.end }];
    }),
    addition: newTokens.flatMap((token, index) =>
      newMatched[index] ? [] : [{ start: token.start, end: token.end }],
    ),
  };
}

function coalesceRanges(ranges: readonly TextChangeRange[]): TextChangeRange[] {
  const out: TextChangeRange[] = [];
  for (const range of ranges) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    } else {
      out.push({ start: range.start, end: range.end });
    }
  }
  return out;
}

function stripLineEnding(line: string): string {
  return line.replace(/\r?\n$/, "");
}

export function normalizePatchPath(path: string): string {
  return T3Shared.GitPatchPath.unquoteGitPatchPath(path);
}

export function stripGitTransportPrefix(path: string): string {
  if (path.startsWith("a/") || path.startsWith("b/")) return path.slice(2);
  return path;
}

function cutNoteStart(text: string): number | undefined {
  return T3Shared.DiffCutLines.cutLineNoteStart(text) ?? undefined;
}

function lineBase(
  kind: ParsedDiffLineKind,
  text: string,
  paired: boolean,
): ParsedDiffLine {
  return {
    kind,
    text,
    paired,
    intralineRanges: [],
    cutNoteStart: cutNoteStart(text),
  };
}

function convertHunk(
  file: FileDiffMetadata,
  hunk: Hunk,
  index: number,
  lineDiffMaxLength: number,
): ParsedDiffHunk {
  const lines: ParsedDiffLine[] = [];
  let oldLineNo = hunk.deletionStart;
  let newLineNo = hunk.additionStart;
  let changeGroup = 0;

  for (const content of hunk.hunkContent) {
    if (content.type === "context") {
      for (let at = 0; at < content.lines; at += 1) {
        const deletionIndex = content.deletionLineIndex + at;
        const additionIndex = content.additionLineIndex + at;
        const text = stripLineEnding(
          file.deletionLines[deletionIndex] ?? file.additionLines[additionIndex] ?? "",
        );
        lines.push({
          ...lineBase("context", text, false),
          oldLineNo,
          newLineNo,
          deletionIndex,
          additionIndex,
        });
        oldLineNo += 1;
        newLineNo += 1;
      }
      continue;
    }

    changeGroup += 1;
    const changeId = `${index}:${changeGroup}`;
    const deletions: ParsedDiffLine[] = [];
    const additions: ParsedDiffLine[] = [];

    for (let at = 0; at < content.deletions; at += 1) {
      const deletionIndex = content.deletionLineIndex + at;
      const text = stripLineEnding(file.deletionLines[deletionIndex] ?? "");
      deletions.push({
        ...lineBase("deletion", text, at < content.additions),
        oldLineNo,
        deletionIndex,
        changeId,
        changeIndex: at,
      });
      oldLineNo += 1;
    }
    for (let at = 0; at < content.additions; at += 1) {
      const additionIndex = content.additionLineIndex + at;
      const text = stripLineEnding(file.additionLines[additionIndex] ?? "");
      additions.push({
        ...lineBase("addition", text, at < content.deletions),
        newLineNo,
        additionIndex,
        changeId,
        changeIndex: at,
      });
      newLineNo += 1;
    }

    const pairs = Math.min(deletions.length, additions.length);
    for (let at = 0; at < pairs; at += 1) {
      const deletion = deletions[at];
      const addition = additions[at];
      if (!deletion || !addition) continue;
      const ranges = computeIntralineDiffRanges(deletion.text, addition.text, lineDiffMaxLength);
      deletions[at] = { ...deletion, intralineRanges: coalesceRanges(ranges.deletion) };
      additions[at] = { ...addition, intralineRanges: coalesceRanges(ranges.addition) };
    }
    lines.push(...deletions, ...additions);
  }

  return {
    index,
    header: stripLineEnding(hunk.hunkSpecs ?? ""),
    context: hunk.hunkContext,
    oldStart: hunk.deletionStart,
    oldCount: hunk.deletionCount,
    newStart: hunk.additionStart,
    newCount: hunk.additionCount,
    collapsedBefore: hunk.collapsedBefore,
    lines,
  };
}

function convertFile(
  metadata: FileDiffMetadata,
  lineDiffMaxLength: number,
  patch?: string,
): ParsedDiffFile {
  const path = normalizePatchPath(metadata.name);
  const oldPath = metadata.prevName ? normalizePatchPath(metadata.prevName) : undefined;
  const hunks = metadata.hunks.map((hunk, index) => convertHunk(metadata, hunk, index, lineDiffMaxLength));
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "addition") additions += 1;
      else if (line.kind === "deletion") deletions += 1;
    }
  }
  const filetype = metadata.lang ?? getFiletypeFromFileName(path);
  return {
    path,
    oldPath,
    filetype,
    language: filetype,
    changeType: metadata.type,
    additions,
    deletions,
    hunks,
    isPartial: metadata.isPartial,
    patch,
    metadata,
  };
}

function stripTruncatedPatchMarkers(patch: string): string {
  if (!patch.includes("[truncated]")) return patch;
  return patch
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "[truncated]")
    .join("\n");
}

function withSilencedConsole<T>(run: () => T): T {
  const prevLog = console.log;
  const prevWarn = console.warn;
  const prevError = console.error;
  const noop = () => {};
  console.log = noop;
  console.warn = noop;
  console.error = noop;
  try {
    return run();
  } finally {
    console.log = prevLog;
    console.warn = prevWarn;
    console.error = prevError;
  }
}

export function parsePatch(patch: string, options: ParseDiffTextOptions = {}): ParsedDiffFile[] {
  const cleaned = stripTruncatedPatchMarkers(patch);
  const parsed = withSilencedConsole(() =>
    parsePatchFiles(cleaned, {
      disableLineMatching: options.disableLineMatching,
      cacheKeyPrefix: options.cacheKeyPrefix,
      throwOnError: options.throwOnError,
    }),
  );
  return parsed.flatMap((commit) =>
    commit.files.map((file) => convertFile(file, options.lineDiffMaxLength ?? 2000, patch)),
  );
}

export const parseUnifiedDiff = parsePatch;
export const parseGitPatch = parsePatch;

function fingerprintPatch(patch: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < patch.length; at += 1) {
    hash ^= patch.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

export function parseDiffFileEntries(
  entries: readonly DiffFileEntry[],
  options: ParseDiffTextOptions = {},
): ParsedDiffFile[] {
  const files: ParsedDiffFile[] = [];
  for (const entry of entries) {
    let parsed: ParsedDiffFile[] = [];
    try {
      parsed = parsePatch(entry.patch, options);
    } catch {
      parsed = [];
    }
    if (parsed.length === 0) {
      const filetype = getFiletypeFromFileName(entry.path);
      files.push({
        path: normalizePatchPath(entry.path),
        oldPath: entry.oldPath ? normalizePatchPath(entry.oldPath) : undefined,
        filetype,
        language: filetype,
        changeType: entry.oldPath && entry.oldPath !== entry.path ? "rename-changed" : "change",
        additions: entry.additions,
        deletions: entry.deletions,
        hunks: [],
        isPartial: true,
        patch: entry.patch,
      });
    } else {
      files.push(...parsed);
    }
  }
  return files;
}

export function patchFingerprint(patch: string): string {
  return fingerprintPatch(patch);
}

export function createDiffFromContents(
  oldContent: string,
  newContent: string,
  filePath: string,
  options: ParseDiffTextOptions & { readonly oldPath?: string } = {},
): ParsedDiffFile {
  if (oldContent === newContent) {
    const filetype = getFiletypeFromFileName(filePath);
    return {
      path: normalizePatchPath(filePath),
      oldPath: options.oldPath ? normalizePatchPath(options.oldPath) : undefined,
      filetype,
      language: filetype,
      changeType: options.oldPath && options.oldPath !== filePath ? "rename-pure" : "change",
      additions: 0,
      deletions: 0,
      hunks: [],
      isPartial: false,
    };
  }
  const metadata = parseDiffFromFile(
    { name: options.oldPath ?? filePath, contents: oldContent },
    { name: filePath, contents: newContent },
    { disableLineMatching: options.disableLineMatching },
    options.throwOnError ?? false,
  );
  return convertFile(metadata, options.lineDiffMaxLength ?? 2000);
}

export const createDiffFromFileStrings = createDiffFromContents;
