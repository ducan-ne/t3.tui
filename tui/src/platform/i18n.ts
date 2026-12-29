import "../t3-bridge/i18n.ts";
import { mSource } from "gt-i18n";

export type TerminalMarked = string | Parameters<typeof mSource>[0];
export type TerminalMarkedText = ReadonlyArray<TerminalMarked>;

/** Renders gt-i18n marked text as compact plain terminal text. */
export function formatMarkedText(marked: TerminalMarkedText | TerminalMarked | null | undefined): string {
  if (marked == null) return "";
  const parts = Array.isArray(marked) ? marked : [marked];
  return parts
    .map((part) => (typeof part === "string" ? part : mSource(part)))
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join(" ")
    .replace(/\s+/g, " ");
}
