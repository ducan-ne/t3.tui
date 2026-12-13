/**
 * A terminal delivers a drag-and-drop as a bracketed paste of the path(s). A paste that is nothing but existing
 * paths attaches them (the terminal form of web's drop, `ChatComposer.tsx`); web's paste-as-text shortcut
 * (`consumePasteAsTextShortcut`) keeps the paste as text.
 */
import { describe, expect, test } from "bun:test";

import { armPasteAsTextShortcut, consumePasteAsTextShortcut, parsePastedPaths } from "../../src/state/pastedPaths.ts";

const existing = new Set(["/Users/me/a.png", "/Users/me/My Pictures/b c.png", "/Users/me/src", "/Users/me/it's.txt", "/tmp/x.txt", "/Users/me/notes.md"]);
const parse = (text: string) => parsePastedPaths(text, { exists: (path) => existing.has(path), home: "/Users/me" });

describe("pasted paths", () => {
  test("a plain absolute path, with the trailing space or newline a terminal adds", () => {
    expect(parse("/Users/me/a.png")).toEqual(["/Users/me/a.png"]);
    expect(parse("/Users/me/a.png ")).toEqual(["/Users/me/a.png"]);
    expect(parse("/Users/me/a.png\n")).toEqual(["/Users/me/a.png"]);
  });

  test("escaped spaces, single quotes and double quotes", () => {
    expect(parse("/Users/me/My\\ Pictures/b\\ c.png")).toEqual(["/Users/me/My Pictures/b c.png"]);
    expect(parse("'/Users/me/My Pictures/b c.png'")).toEqual(["/Users/me/My Pictures/b c.png"]);
    expect(parse('"/Users/me/My Pictures/b c.png"')).toEqual(["/Users/me/My Pictures/b c.png"]);
    expect(parse("/Users/me/it\\'s.txt")).toEqual(["/Users/me/it's.txt"]);
  });

  test("file:// URLs, percent-encoded, one per line (a text/uri-list drop)", () => {
    expect(parse("file:///Users/me/My%20Pictures/b%20c.png\r\nfile:///Users/me/a.png\r\n")).toEqual(["/Users/me/My Pictures/b c.png", "/Users/me/a.png"]);
    expect(parse("# a comment\nfile:///tmp/x.txt")).toEqual(["/tmp/x.txt"]);
  });

  test("several paths, files and folders together, in order; ~ is the home folder", () => {
    expect(parse("/Users/me/a.png /Users/me/src ~/notes.md")).toEqual(["/Users/me/a.png", "/Users/me/src", "/Users/me/notes.md"]);
  });

  test("anything else is text: prose, a relative path, a missing path, an unbalanced quote, a mix", () => {
    expect(parse("fix the bug in /Users/me/a.png")).toBeNull();
    expect(parse("README.md")).toBeNull();
    expect(parse("./a.png")).toBeNull();
    expect(parse("/Users/me/missing.png")).toBeNull();
    expect(parse("'/Users/me/a.png")).toBeNull();
    expect(parse("/Users/me/a.png and more")).toBeNull();
    expect(parse("")).toBeNull();
    expect(parse("   \n ")).toBeNull();
  });
});

describe("paste as text (web's one-second arm)", () => {
  test("armed, the next paste inside a second bypasses attachment, once", () => {
    armPasteAsTextShortcut(1_000);
    expect(consumePasteAsTextShortcut(1_500)).toBe(true);
    expect(consumePasteAsTextShortcut(1_600)).toBe(false);
  });

  test("an arm that lapsed does not bypass, and an unarmed paste does not either", () => {
    armPasteAsTextShortcut(1_000);
    expect(consumePasteAsTextShortcut(2_001)).toBe(false);
    expect(consumePasteAsTextShortcut(2_002)).toBe(false);
  });
});
