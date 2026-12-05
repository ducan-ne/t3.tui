import type { Line, Styles } from "tui";
import type { SyntaxHighlighter } from "../ui/types.ts";

/**
 * Fallback plain-code highlighter until Track 3 wires @pierre/highlights + @pierre/diffs
 * into cached Line/Span[] rendering and DiffView primitives.
 */
export function createPlainHighlighter(): SyntaxHighlighter {
  return {
    highlightCodeToLines(code: string, _lang: string | undefined, styles: Styles): Line[] {
      const codeStyle = styles.style({ fg: "#c9d1d9" });
      return code.split(/\r?\n/).map((line) => (line.length > 0 ? [{ text: line, style: codeStyle }] : []));
    },
  };
}
