/**
 * What the TUI still mirrors of provider updates and the health check interval, compared with web: the sidebar
 * pill (ProviderUpdateLaunchNotification.logic.ts) and the interval's rounding (SettingsPanels.logic.ts).
 */
import { describe, expect, test } from "bun:test";
import * as Duration from "effect/Duration";

import type { ServerProvider } from "../../src/t3-bridge/index.ts";
import * as tuiHealth from "../../src/state/providerHealthInterval.ts";
import * as tuiUpdates from "../../src/state/providerUpdates.ts";
import { importWebLogic } from "./webLogic.ts";

const webUpdates = await importWebLogic<typeof tuiUpdates>("components/ProviderUpdateLaunchNotification.logic.ts");
const webHealth = await importWebLogic<typeof tuiHealth>("components/settings/SettingsPanels.logic.ts");

const advisory = (overrides: Record<string, unknown> = {}) => ({
  status: "behind_latest",
  currentVersion: "1.0.0",
  latestVersion: "1.2.0",
  updateCommand: "npm i -g tool",
  canUpdate: true,
  checkedAt: "2026-12-01T10:00:00.000Z",
  message: null,
  ...overrides,
});

const provider = (overrides: Record<string, unknown> = {}): ServerProvider =>
  ({
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    status: "ready",
    availability: "available",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T10:00:00.000Z",
    models: [],
    version: "1.0.0",
    versionAdvisory: advisory(),
    ...overrides,
  }) as unknown as ServerProvider;

const updateState = (status: string, overrides: Record<string, unknown> = {}) => ({
  status,
  startedAt: "2026-12-01T10:00:00.000Z",
  finishedAt: status === "queued" || status === "running" ? null : "2026-12-01T10:05:00.000Z",
  message: null,
  output: null,
  ...overrides,
});

describe("sidebar pill", () => {
  const finished = (status: string, overrides: Record<string, unknown> = {}, state: Record<string, unknown> = {}) =>
    provider({ updateState: updateState(status, state), ...overrides });
  const cases: [string, ServerProvider[], { visibleAfterIso?: string; dismissedKeys?: ReadonlySet<string> }][] = [
    ["quiet", [provider()], {}],
    ["running", [provider({ updateState: updateState("running") })], {}],
    ["queued and running", [provider({ updateState: updateState("queued") }), provider({ instanceId: "claudeAgent", driver: "claudeAgent", updateState: updateState("running") })], {}],
    ["three running", ["codex", "claudeAgent", "grok"].map((driver) => provider({ instanceId: driver, driver, updateState: updateState("running") })), {}],
    ["succeeded", [finished("succeeded")], {}],
    ["succeeded without a version", [finished("succeeded", { version: undefined })], {}],
    ["succeeded with installed version", [finished("succeeded", { installedVersion: "v1.3.0" })], {}],
    ["succeeded with restart notice", [finished("succeeded", { version: "1.2", installedVersion: "1.3" }, { message: "Restart to use 1.3" })], {}],
    ["two succeeded", [finished("succeeded"), finished("succeeded", { instanceId: "claudeAgent", driver: "claudeAgent" })], {}],
    ["failed with message", [finished("failed", {}, { message: "exit 1" })], {}],
    ["failed without message", [finished("failed")], {}],
    ["failed with latest version", [finished("failed", {}, { message: null })], {}],
    ["two failed", [finished("failed", {}, { message: "a" }), finished("failed", { instanceId: "claudeAgent", driver: "claudeAgent" }, { message: "b" })], {}],
    ["three failed", ["codex", "claudeAgent", "grok"].map((driver) => finished("failed", { instanceId: driver, driver })), {}],
    ["unchanged", [finished("unchanged", {}, { message: "still old" })], {}],
    ["two unchanged", [finished("unchanged"), finished("unchanged", { instanceId: "claudeAgent", driver: "claudeAgent" })], {}],
    [
      "failed finished after succeeded",
      [finished("succeeded"), finished("failed", { instanceId: "claudeAgent", driver: "claudeAgent" }, { finishedAt: "2026-12-01T10:09:00.000Z" })],
      {},
    ],
    [
      "succeeded finished after failed",
      [finished("failed", {}, { finishedAt: "2026-12-01T10:01:00.000Z" }), finished("succeeded", { instanceId: "claudeAgent", driver: "claudeAgent" })],
      {},
    ],
    ["finished before the pill was visible", [finished("succeeded")], { visibleAfterIso: "2026-12-01T10:06:00.000Z" }],
    ["finished after the pill was visible", [finished("succeeded")], { visibleAfterIso: "2026-12-01T10:00:00.000Z" }],
    ["running ignores visibleAfter", [provider({ updateState: updateState("running") })], { visibleAfterIso: "2030-01-01T00:00:00.000Z" }],
    [
      "dismissed",
      [finished("failed", {}, { message: "exit 1" })],
      { dismissedKeys: new Set([`failed:codex:2026-12-01T10:05:00.000Z:exit 1`]) },
    ],
    [
      "default instance wins over a later custom one",
      [finished("failed", {}, { message: "x" }), finished("succeeded", { instanceId: "codex_work" }, { finishedAt: "2026-12-01T10:30:00.000Z" })],
      {},
    ],
  ];
  for (const [name, providers, options] of cases) {
    test(name, () => {
      expect(tuiUpdates.getProviderUpdateSidebarPillView(providers, options)).toEqual(webUpdates.getProviderUpdateSidebarPillView(providers, options));
    });
  }
});

describe("the health check interval", () => {
  test("seconds and normalization", () => {
    for (const ms of [0, 1_499, 1_500, 30_000, 90_400]) {
      expect(tuiHealth.durationToSeconds(Duration.millis(ms))).toBe(webHealth.durationToSeconds(Duration.millis(ms)));
    }
    for (const value of [null, Number.NaN, Number.POSITIVE_INFINITY, -5, 0, 29.5, 30, 45.4]) {
      expect(tuiHealth.normalizeIntervalSeconds(value)).toBe(webHealth.normalizeIntervalSeconds(value));
      expect(tuiHealth.normalizeIntervalSeconds(value, 10)).toBe(webHealth.normalizeIntervalSeconds(value, 10));
    }
    expect(tuiHealth.PROVIDER_HEALTH_INTERVAL_STEP_SECONDS).toBe(webHealth.PROVIDER_HEALTH_INTERVAL_STEP_SECONDS);
  });
});
