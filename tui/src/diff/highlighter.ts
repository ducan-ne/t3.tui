import { clusterAt, clusterEnd, clusterWidth, mergeStyles, type Line, type StyleInput, type Styles } from "tui";
import {
  adaptSyntaxHexForPolarity,
  resolveTerminalPolarity,
  type TerminalPolarity,
} from "../platform/terminalTheme.ts";
import type { SyntaxHighlighter } from "../ui/types.ts";

/**
 * A single highlighted token emitted by a native highlighter backend (such as
 * `rune-highlights` linked via C-ABI into Porffor).
 */
export interface HighlightedTokenSpan {
  readonly text: string;
  readonly fg?: `#${string}`;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
}

/**
 * Pluggable real syntax highlighting backend.
 * Return `null` when the language is unsupported; callers render plain unstyled code
 * rather than guessing with a regex tokenizer.
 */
export interface HighlightBackend {
  readonly name: string;
  tokenizeToLines(code: string, lang: string | undefined): readonly (readonly HighlightedTokenSpan[])[] | null;
}

export interface CachedHighlighterOptions {
  readonly backend?: HighlightBackend | null;
  readonly defaultColor?: `#${string}`;
  readonly maxCacheEntries?: number;
  readonly polarity?: TerminalPolarity | "system";
  readonly baseStyle?: StyleInput;
}

export interface CompileHighlightedTokenLinesOptions {
  readonly defaultColor?: `#${string}`;
  readonly polarity?: TerminalPolarity;
  readonly baseStyle?: StyleInput;
}

export interface CachedHighlighter extends SyntaxHighlighter {
  readonly backendName: string;
  cacheStats(): { readonly size: number; readonly hits: number; readonly misses: number };
  clearCache(): void;
}

const DEFAULT_CODE_COLOR: `#${string}` = "#c9d1d9";
const stylesIds = new WeakMap<Styles, number>();
let nextStylesId = 1;

function stylesIdOf(styles: Styles): number {
  let id = stylesIds.get(styles);
  if (id === undefined) {
    id = nextStylesId++;
    stylesIds.set(styles, id);
  }
  return id;
}

function normalizeHex(color: string | undefined): `#${string}` | undefined {
  if (!color) return undefined;
  const short = /^#([0-9a-f]{3})$/i.exec(color);
  if (short?.[1]) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase() as `#${string}`;
  }
  const long = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color);
  if (long?.[1]) return `#${long[1].toLowerCase()}` as `#${string}`;
  return undefined;
}

function plainLines(code: string, styles: Styles, defaultColor?: `#${string}`, baseStyle: StyleInput = {}): Line[] {
  const style = styles.style(mergeStyles(baseStyle, defaultColor ? { fg: defaultColor } : {}));
  return code.replace(/\r\n?/g, "\n").split("\n").map((row) => (row.length > 0 ? [{ text: row, style }] : []));
}

export function compileHighlightedTokenLines(
  tokenLines: readonly (readonly HighlightedTokenSpan[])[],
  styles: Styles,
  options: CompileHighlightedTokenLinesOptions = {},
): Line[] {
  const polarity = options.polarity ?? resolveTerminalPolarity("system");
  const baseStyle = options.baseStyle ?? {};
  return tokenLines.map((tokens) => {
    const line: Line = [];
    for (const token of tokens) {
      if (token.text.length === 0) continue;
      const tokenHex = normalizeHex(token.fg);
      const adaptedHex = tokenHex ? normalizeHex(adaptSyntaxHexForPolarity(tokenHex, polarity)) : undefined;
      const fg = adaptedHex ?? options.defaultColor;
      const input: StyleInput = mergeStyles(baseStyle, fg ? { fg } : {});
      if (token.bold) input.bold = true;
      if (token.italic) input.italic = true;
      if (token.underline) input.underline = true;
      const styleId = styles.style(input);
      const last = line[line.length - 1];
      if (last && last.style === styleId) last.text += token.text;
      else line.push({ text: token.text, style: styleId });
    }
    return line;
  });
}

function appendSpan(line: Line, text: string, style: number): void {
  if (!text) return;
  const last = line[line.length - 1];
  if (last && last.style === style) last.text += text;
  else line.push({ text, style });
}

export function wrapHighlightedLine(line: Line, columns: number): Line[] {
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

/**
 * Plain code highlighter with zero regex guessing.
 * Used when no native syntax highlighter backend is installed or for unsupported languages.
 */
export function createPlainHighlighter(defaultColor?: `#${string}`): SyntaxHighlighter {
  return {
    highlightCodeToLines(code: string, _lang: string | undefined, styles: Styles): Line[] {
      return plainLines(code, styles, defaultColor);
    },
  };
}

/**
 * Bounded LRU-cached SyntaxHighlighter wrapping a real native backend (e.g. `rune-highlights`).
 * Without a backend (or when the backend returns `null`), degrades cleanly to plain code lines.
 */
export function createCachedHighlighter(options: CachedHighlighterOptions = {}): CachedHighlighter {
  const backend = options.backend ?? null;
  const defaultColor = options.defaultColor;
  const maxEntries = Math.max(1, options.maxCacheEntries ?? 512);
  const cache = new Map<string, Line[]>();
  let hits = 0;
  let misses = 0;

  return {
    backendName: backend?.name ?? "plain",
    highlightCodeToLines(code: string, lang: string | undefined, styles: Styles): Line[] {
      const normalizedLang = lang?.trim().toLowerCase() ?? "";
      const polarity = resolveTerminalPolarity(options.polarity ?? "system");
      const key = `${stylesIdOf(styles)}\0${polarity}\0${normalizedLang}\0${code}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        hits += 1;
        cache.delete(key);
        cache.set(key, cached);
        return cached;
      }

      misses += 1;
      const tokenLines = backend ? backend.tokenizeToLines(code, normalizedLang || undefined) : null;
      const result = tokenLines
        ? compileHighlightedTokenLines(tokenLines, styles, { defaultColor, polarity, baseStyle: options.baseStyle })
        : plainLines(code, styles, defaultColor, options.baseStyle);

      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, result);
      return result;
    },
    cacheStats() {
      return { size: cache.size, hits, misses };
    },
    clearCache() {
      cache.clear();
      hits = 0;
      misses = 0;
    },
  };
}
