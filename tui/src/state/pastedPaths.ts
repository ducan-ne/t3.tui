/**
 * Terminal alternative to web's file drop (`ChatComposer.tsx` drop handlers, `splitTransferredFiles`): a
 * terminal delivers a drag-and-drop as a bracketed paste of the path or paths, sometimes as `file://`
 * URLs, quoted or with escaped spaces. A paste that is nothing but existing absolute paths attaches them.
 *
 * Web's paste-as-text shortcut (`isPasteAsTextShortcut`, `consumePasteAsTextShortcut` in ChatComposer.tsx)
 * arms a one-second bypass; the same bypass keeps a pasted path as text here.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

/** Splits a pasted line list the way a shell would: whitespace separates, quotes and backslashes protect it. */
function splitPastedTokens(text: string): string[] | null {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && index + 1 < text.length) current += text[++index]!;
      else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "\\" && index + 1 < text.length) {
      current += text[++index]!;
      started = true;
    } else if (/\s/.test(char)) {
      if (started || current.length > 0) tokens.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote !== null) return null;
  if (started || current.length > 0) tokens.push(current);
  return tokens;
}

function pathOfToken(token: string, home: string): string | null {
  if (token.startsWith("file://")) {
    try {
      return fileURLToPath(token);
    } catch {
      return null;
    }
  }
  if (token === "~" || token.startsWith("~/")) return `${home}${token.slice(1)}`;
  return token.startsWith("/") ? token : null;
}

/**
 * The paths a paste names, or null when the paste is anything else: text, a relative path, a path that
 * does not exist. Every token must be an absolute (or `~`) path or `file://` URL that exists.
 */
export function parsePastedPaths(
  text: string,
  options: { readonly exists?: (path: string) => boolean; readonly home?: string } = {},
): string[] | null {
  const exists = options.exists ?? existsSync;
  const home = options.home ?? homedir();
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0 && !line.trimStart().startsWith("#"));
  if (lines.length === 0) return null;
  const tokens = splitPastedTokens(lines.join("\n"));
  if (tokens === null || tokens.length === 0) return null;
  const paths: string[] = [];
  for (const token of tokens) {
    const path = pathOfToken(token, home);
    if (path === null || !exists(path)) return null;
    paths.push(path);
  }
  return paths;
}

const PASTE_AS_TEXT_ARM_MS = 1_000;
let pasteAsTextUntil = 0;

/** Web `armPasteAsTextShortcut`: the next paste, within a second, stays text. */
export function armPasteAsTextShortcut(now: number = Date.now()): void {
  pasteAsTextUntil = now + PASTE_AS_TEXT_ARM_MS;
}

/** Whether the next paste is literal, without spending the arm. */
export function isPasteAsTextArmed(now: number = Date.now()): boolean {
  return now <= pasteAsTextUntil;
}

/** Web `consumePasteAsTextShortcut`: whether the paste in hand follows the shortcut; either way the arm is spent. */
export function consumePasteAsTextShortcut(now: number = Date.now()): boolean {
  const armed = now <= pasteAsTextUntil;
  pasteAsTextUntil = 0;
  return armed;
}
