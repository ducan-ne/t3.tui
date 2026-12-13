/** The Providers page's own derivations, compared with the web functions they mirror. */
import { describe, expect, test } from "bun:test";

import type { ServerProvider } from "../../src/t3-bridge/index.ts";
import { getProviderRestartNotice } from "../../src/state/providerStatus.ts";
import { msUntilCheckedLabelChange, providerCheckedLabel } from "../../src/ui/settings/providers.ts";
import { importWebLogic } from "./webLogic.ts";

const launch = await importWebLogic<{ getProviderRestartNotice: typeof getProviderRestartNotice }>(
  "components/ProviderUpdateLaunchNotification.logic.ts",
);
const timestamps = await importWebLogic<{
  formatRelativeTime(isoDate: string, nowMs: number): { readonly value: string; readonly suffix: string | null } | null;
  msUntilRelativeTimeChange(isoDate: string, nowMs: number): number | null;
}>("timestampFormat.ts");

/** ProviderLastChecked's text for a check time. */
function webCheckedLabel(isoDate: string, nowMs: number): string {
  const relative = timestamps.formatRelativeTime(isoDate, nowMs);
  if (relative === null) return "Checked unavailable";
  return relative.suffix ? `Checked ${relative.value} ${relative.suffix}` : `Checked ${relative.value}`;
}

describe("Checked label", () => {
  test("matches web's relative time at every unit boundary", () => {
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    const offsets = [-5_000, 0, 1_000, 59_999, 60_000, 61_000, 59 * 60_000, 60 * 60_000, 23 * 3_600_000, 24 * 3_600_000, 9 * 86_400_000];
    for (const offset of offsets) {
      const iso = new Date(now - offset).toISOString();
      expect([offset, providerCheckedLabel(iso, now)]).toEqual([offset, webCheckedLabel(iso, now)]);
    }
    expect(providerCheckedLabel("not a date", now)).toBe(webCheckedLabel("not a date", now));
  });

  test("is due to change when web's relative time is", () => {
    const now = Date.parse("2026-12-11T12:00:00.000Z");
    const offsets = [-5_000, 0, 59_999, 60_000, 90_000, 59 * 60_000 + 1, 60 * 60_000, 23 * 3_600_000 + 5, 24 * 3_600_000, 400 * 86_400_000];
    for (const offset of offsets) {
      const iso = new Date(now - offset).toISOString();
      expect([offset, msUntilCheckedLabelChange(iso, now)]).toEqual([offset, timestamps.msUntilRelativeTimeChange(iso, now)]);
    }
    expect(msUntilCheckedLabelChange("not a date", now)).toBe(timestamps.msUntilRelativeTimeChange("not a date", now));
  });
});

describe("restart notice", () => {
  test("only a succeeded update whose installed CLI differs from the running one asks for a restart", () => {
    const cases = [
      {},
      { version: "1.0.0", installedVersion: "1.1.0", updateState: { status: "succeeded", message: "Restart to use 1.1.0" } },
      { version: "1.1.0", installedVersion: "1.1.0", updateState: { status: "succeeded", message: "Up to date" } },
      { version: "1.0.0", installedVersion: "1.1.0", updateState: { status: "running", message: "Updating" } },
      { version: null, installedVersion: "1.1.0", updateState: { status: "succeeded", message: "x" } },
      { version: "1.0.0", installedVersion: null, updateState: { status: "succeeded", message: "x" } },
    ] as unknown as ServerProvider[];
    for (const provider of cases) expect(getProviderRestartNotice(provider)).toBe(launch.getProviderRestartNotice(provider));
  });
});
