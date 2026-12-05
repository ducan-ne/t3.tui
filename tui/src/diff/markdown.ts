import {
  clusterAt,
  clusterEnd,
  clusterWidth,
  createMarkdown,
  type Line,
  type Styles,
  type Theme,
} from "tui";
import type { SyntaxHighlighter } from "../ui/types.ts";

export interface HighlightedMarkdown {
  lines(source: string, columns: number): Line[];
}

interface MarkdownSegment {
  readonly kind: "markdown" | "code";
  readonly source: string;
  readonly lang?: string;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function fenceLanguage(info: string): string | undefined {
  let first = info.trim().split(/\s+/)[0] ?? "";
  if (first.startsWith("{") && first.endsWith("}")) first = first.slice(1, -1);
  if (first.startsWith(".")) first = first.slice(1);
  first = first.replace(/\{.*$/, "");
  return first || undefined;
}

function segmentsOf(source: string): MarkdownSegment[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const segments: MarkdownSegment[] = [];
  let markdown: string[] = [];
  let index = 0;
  const flushMarkdown = () => {
    if (markdown.length > 0) {
      segments.push({ kind: "markdown", source: markdown.join("\n") });
      markdown = [];
    }
  };
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = FENCE.exec(line);
    if (!fence) {
      markdown.push(line);
      index += 1;
      continue;
    }
    flushMarkdown();
    const marker = fence[1] ?? "";
    const lang = fenceLanguage(fence[2] ?? "");
    const body: string[] = [];
    index += 1;
    while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
      body.push(lines[index] ?? "");
      index += 1;
    }
    if (index < lines.length) index += 1;
    segments.push({ kind: "code", source: body.join("\n"), lang });
  }
  flushMarkdown();
  return segments;
}

function blank(line: Line | undefined): boolean {
  return line === undefined || line.every((span) => span.text.trim() === "");
}

function appendSegment(out: Line[], rows: readonly Line[]): void {
  if (rows.length === 0) return;
  if (out.length > 0 && !blank(out[out.length - 1])) out.push([]);
  out.push(...rows);
}

function appendSpan(line: Line, text: string, style: number): void {
  if (!text) return;
  const last = line[line.length - 1];
  if (last && last.style === style) last.text += text;
  else line.push({ text, style });
}

function wrapCodeLine(line: Line, columns: number): Line[] {
  const width = Math.max(1, columns);
  if (line.length === 0) return [[]];
  const out: Line[] = [];
  let current: Line = [];
  let used = 0;
  const flush = () => {
    out.push(current);
    current = [];
    used = 0;
  };
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > width && used > 0) flush();
      appendSpan(current, span.text.slice(at, end), span.style);
      used += cellWidth;
      at = end;
    }
  }
  if (current.length > 0 || out.length === 0) out.push(current);
  return out;
}

function highlightedCodeLines(
  highlighter: SyntaxHighlighter,
  source: string,
  lang: string | undefined,
  styles: Styles,
  columns: number,
): Line[] {
  const bodyWidth = Math.max(1, columns - 2);
  const rows: Line[] = [];
  for (const line of highlighter.highlightCodeToLines(source, lang, styles)) {
    for (const wrapped of wrapCodeLine(line, bodyWidth)) {
      rows.push([{ text: "  ", style: 0 }, ...wrapped]);
    }
  }
  return rows;
}

function versionOf(highlighter: SyntaxHighlighter): number {
  const version = (highlighter as Partial<{ readonly version: number }>).version;
  return typeof version === "number" ? version : 0;
}

export function createHighlightedMarkdown(
  styles: Styles,
  theme: Theme,
  highlighter: SyntaxHighlighter,
): HighlightedMarkdown {
  const markdown = createMarkdown(styles, theme);
  const cache = new Map<string, Line[]>();
  return {
    lines(source: string, columns: number): Line[] {
      const key = `${versionOf(highlighter)}\0${Math.max(4, columns)}\0${source}`;
      const known = cache.get(key);
      if (known) return known;
      const segments = segmentsOf(source);
      let rows: Line[];
      if (!segments.some((segment) => segment.kind === "code")) {
        rows = markdown.lines(source, columns);
      } else {
        rows = [];
        for (const segment of segments) {
          appendSegment(
            rows,
            segment.kind === "code"
              ? highlightedCodeLines(highlighter, segment.source, segment.lang, styles, Math.max(4, columns))
              : markdown.lines(segment.source, Math.max(4, columns)),
          );
        }
      }
      if (cache.size >= 1000) cache.clear();
      cache.set(key, rows);
      return rows;
    },
  };
}
