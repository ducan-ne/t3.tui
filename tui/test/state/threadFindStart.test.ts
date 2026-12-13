/**
 * Where thread find starts for a message search result: the hit of the start message that reads most like the
 * snippet's surroundings (`ThreadFindStart.near`), as the server's find does for web.
 */
import { describe, expect, test } from "bun:test";

import { findStartMatchIndex } from "../../src/state/threadFindStart.ts";

const lines = [
  "first message about caching, then cache again",
  "second message: décafé, then café please",
  "second message continues with café again",
];
const messageOf = (line: number) => (line === 0 ? "m1" : "m2");
const matches = [
  { lineIndex: 0, start: 20, end: 25 },
  { lineIndex: 1, start: 18, end: 22 },
  { lineIndex: 1, start: 29, end: 33 },
  { lineIndex: 2, start: 30, end: 34 },
];
const startAt = (start: Parameters<typeof findStartMatchIndex>[0]["start"]) =>
  findStartMatchIndex({ matches, lineText: (line) => lines[line] ?? "", messageIdOfLine: messageOf, start });

describe("findStartMatchIndex", () => {
  test("the first hit of the start message when the message holds one", () => {
    expect(startAt({ entryId: "m1", occurrence: 0 })).toBe(0);
    expect(startAt({ entryId: "m2", occurrence: 0 })).toBe(1);
  });

  test("the hit whose surroundings read like the snippet's, not just the first of the message", () => {
    expect(startAt({ entryId: "m2", occurrence: 0, near: { before: "décafé, then ", after: " please" } })).toBe(2);
    expect(startAt({ entryId: "m2", occurrence: 0, near: { before: "continues with ", after: " again" } })).toBe(3);
  });

  test("a message with no hit, or none known, starts on the first hit of the thread", () => {
    expect(startAt({ entryId: "gone", occurrence: 0 })).toBe(0);
    expect(findStartMatchIndex({ matches: [], lineText: () => "", messageIdOfLine: () => undefined, start: { entryId: "m", occurrence: 0 } })).toBe(0);
  });
});
