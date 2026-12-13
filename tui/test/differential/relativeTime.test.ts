/** The archived page's relative times against web's `timestampFormat.ts`, which its `RelativeTime` renders. */
import { describe, expect, test } from "bun:test";

import { msUntilRelativeTimeChange, relativeTimeElapsedMs, relativeTimeLabel } from "../../src/state/relativeTime.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<{
  formatRelativeTimeLabel(isoDate: string, nowMs: number): string;
  relativeTimeElapsedMs(isoDate: string, nowMs: number): number | null;
  msUntilRelativeTimeChange(isoDate: string, nowMs: number): number | null;
}>("timestampFormat.ts");

const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const OFFSETS = [
  -5_000, 0, 1_000, 59_999, 60_000, 61_000, 59 * 60_000, 60 * 60_000, 60 * 60_000 + 59_999, 23 * 3_600_000,
  24 * 3_600_000, 9 * 86_400_000, 400 * 86_400_000,
];

describe("relative time", () => {
  test("the label matches web's RelativeTime at every unit boundary and for an invalid timestamp", () => {
    for (const offset of OFFSETS) {
      const iso = new Date(NOW - offset).toISOString();
      expect([offset, relativeTimeLabel(iso, NOW)]).toEqual([offset, web.formatRelativeTimeLabel(iso, NOW)]);
    }
    expect(relativeTimeLabel("not a date", NOW)).toBe(web.formatRelativeTimeLabel("not a date", NOW));
    expect(relativeTimeLabel("not a date", NOW)).toBe("");
  });

  test("the floored elapsed time and the next change match web's", () => {
    for (const offset of OFFSETS) {
      const iso = new Date(NOW - offset).toISOString();
      expect([offset, relativeTimeElapsedMs(iso, NOW)]).toEqual([offset, web.relativeTimeElapsedMs(iso, NOW)]);
      expect([offset, msUntilRelativeTimeChange(iso, NOW)]).toEqual([offset, web.msUntilRelativeTimeChange(iso, NOW)]);
    }
    expect(msUntilRelativeTimeChange("not a date", NOW)).toBeNull();
  });
});
