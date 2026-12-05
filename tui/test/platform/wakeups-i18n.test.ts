import { describe, expect, test } from "bun:test";
import { msg } from "gt-i18n";

import {
  resolveApplicationActiveWakeup,
  TUI_LONG_BACKGROUND_AFTER_MS,
} from "../../src/platform/connectivity.ts";
import { formatMarkedText } from "../../src/platform/i18n.ts";

describe("resolveApplicationActiveWakeup", () => {
  test("prefers native duration over a late fallback timestamp", () => {
    const now = 1_700_000_000_000;
    expect(
      resolveApplicationActiveWakeup({
        nativeBackgroundDurationMs: 15 * 60 * 60 * 1000,
        fallbackBackgroundedAtMs: now - 5,
        nowMs: now,
      }),
    ).toBe("application-active-long");
  });

  test("classifies probe and long fallback durations", () => {
    expect(
      resolveApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + TUI_LONG_BACKGROUND_AFTER_MS - 1,
      }),
    ).toBe("application-active-probe");
    expect(
      resolveApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: 1_000,
        nowMs: 1_000 + TUI_LONG_BACKGROUND_AFTER_MS,
      }),
    ).toBe("application-active-long");
  });

  test("returns null when the app never backgrounded", () => {
    expect(
      resolveApplicationActiveWakeup({
        nativeBackgroundDurationMs: undefined,
        fallbackBackgroundedAtMs: null,
        nowMs: 1_000,
      }),
    ).toBeNull();
  });
});

describe("formatMarkedText", () => {
  test("joins plain and marked sentences as terminal text", () => {
    expect(formatMarkedText(["Connecting", msg`to local server`])).toBe("Connecting to local server");
  });

  test("handles null, empty input, and extra whitespace", () => {
    expect(formatMarkedText(null)).toBe("");
    expect(formatMarkedText(["  hello   world  ", " "])).toBe("hello world");
  });
});
