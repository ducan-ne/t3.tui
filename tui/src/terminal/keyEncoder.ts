import type { Key } from "tui";

const ESC = "\x1b";

function modifier(key: Key): number {
  return 1 + (key.shift ? 1 : 0) + (key.alt ? 2 : 0) + (key.ctrl ? 4 : 0);
}

function modifiedCursor(sequence: string, key: Key): string {
  const mod = modifier(key);
  return mod === 1 ? `${ESC}[${sequence}` : `${ESC}[1;${mod}${sequence}`;
}

function modifiedTilde(code: number, key: Key): string {
  const mod = modifier(key);
  return mod === 1 ? `${ESC}[${code}~` : `${ESC}[${code};${mod}~`;
}

function controlByte(text: string, base: string): string | null {
  const char = (text || base).toLowerCase();
  if (char === " " || char === "space" || char === "@" || char === "2") return "\x00";
  if (char === "[") return "\x1b";
  if (char === "\\") return "\x1c";
  if (char === "]") return "\x1d";
  if (char === "^" || char === "6") return "\x1e";
  if (char === "_" || char === "-" || char === "/") return "\x1f";
  if (char.length !== 1) return null;
  const code = char.charCodeAt(0);
  if (code >= 97 && code <= 122) return String.fromCharCode(code - 96);
  return null;
}

function alt(data: string, key: Key): string {
  return key.alt ? ESC + data : data;
}

function functionKey(number: number, key: Key): string | null {
  const mod = modifier(key);
  if (number >= 1 && number <= 4) {
    const final = "PQRS"[number - 1]!;
    return mod === 1 ? `${ESC}O${final}` : `${ESC}[1;${mod}${final}`;
  }
  const codes: Record<number, number> = { 5: 15, 6: 17, 7: 18, 8: 19, 9: 20, 10: 21, 11: 23, 12: 24 };
  const code = codes[number];
  return code === undefined ? null : modifiedTilde(code, key);
}

export function encodePasteToVt(text: string, bracketed = true): string {
  return bracketed ? `${ESC}[200~${text}${ESC}[201~` : text;
}

/**
 * Encodes one vercel-labs/tui key as the bytes an xterm-compatible PTY expects.
 * Returns null for keys that have no terminal input representation (mouse,
 * focus/reply events, releases, and lone modifiers).
 */
export function encodeKeyToVt(key: Key): string | null {
  if (key.event === "release") return null;

  if (key.name === "paste") return encodePasteToVt(key.text, true);
  if (key.name === "mouse" || key.name === "reply" || key.name === "focus" || key.name === "blur") return null;
  if (key.name === "shift" || key.name === "ctrl" || key.name === "alt") return null;

  if (key.name === "char") {
    if (key.ctrl) {
      const encoded = controlByte(key.text, key.base);
      return encoded === null ? null : alt(encoded, key);
    }
    const text = key.text;
    if (text.length === 0) return null;
    return alt(text, key);
  }

  if (key.name === "enter") return alt("\r", key);
  if (key.name === "newline") return key.ctrl && !key.alt ? "\n" : alt("\n", key);
  if (key.name === "backspace") {
    if (key.ctrl && !key.alt) return "\x08";
    return alt("\x7f", key);
  }
  if (key.name === "escape") return alt(ESC, key);
  if (key.name === "tab") {
    if (key.shift) {
      const mod = modifier(key);
      return mod === 2 ? `${ESC}[Z` : `${ESC}[1;${mod}Z`;
    }
    return key.ctrl || key.alt ? modifiedCursor("Z", key) : "\t";
  }

  if (key.name === "up" || key.name === "down" || key.name === "right" || key.name === "left") {
    const final = { up: "A", down: "B", right: "C", left: "D" }[key.name]!;
    return modifiedCursor(final, key);
  }
  if (key.name === "home") return modifiedCursor("H", key);
  if (key.name === "end") return modifiedCursor("F", key);
  if (key.name === "insert") return modifiedTilde(2, key);
  if (key.name === "delete") return modifiedTilde(3, key);
  if (key.name === "pageup") return modifiedTilde(5, key);
  if (key.name === "pagedown") return modifiedTilde(6, key);

  if (/^f(?:[1-9]|1[0-2])$/u.test(key.name)) {
    return functionKey(Number(key.name.slice(1)), key);
  }

  return null;
}
