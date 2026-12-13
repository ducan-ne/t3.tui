/**
 * Provider updates, usage sources and the health check interval, compared with the web functions they
 * mirror: ProviderUpdateLaunchNotification.logic.ts, AddUsageLimitSourceDialog.logic.ts and
 * SettingsPanels.logic.ts.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";

import { DEFAULT_SERVER_SETTINGS, type ServerProvider, type ServerSettings } from "../../src/t3-bridge/index.ts";
import * as tuiHealth from "../../src/state/providerHealthInterval.ts";
import * as tuiUpdates from "../../src/state/providerUpdates.ts";
import * as tuiSources from "../../src/state/usageSources.ts";
import { importWebLogic } from "./webLogic.ts";

const webUpdates = await importWebLogic<typeof tuiUpdates>("components/ProviderUpdateLaunchNotification.logic.ts");
const webSources = await importWebLogic<typeof tuiSources>("components/settings/AddUsageLimitSourceDialog.logic.ts");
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

const sets: [string, ServerProvider[]][] = [
  ["nothing", []],
  ["one behind", [provider()]],
  ["current", [provider({ versionAdvisory: advisory({ status: "current" }) })]],
  ["disabled", [provider({ enabled: false })]],
  ["no latest version", [provider({ versionAdvisory: advisory({ latestVersion: null }) })]],
  ["manual command only", [provider({ versionAdvisory: advisory({ canUpdate: false }) })]],
  ["latest is broken", [provider({ compatibilityAdvisory: { status: "supported", latestVersionStatus: "broken", message: null, recommendedVersion: null, recommendedRange: null } })]],
  ["latest is unsupported", [provider({ compatibilityAdvisory: { status: "supported", latestVersionStatus: "unsupported", message: null, recommendedVersion: null, recommendedRange: null } })]],
  ["running", [provider({ updateState: updateState("running", { message: "Installing" }) })]],
  [
    "two instances of one driver, one command",
    [provider(), provider({ instanceId: "codex_work" })],
  ],
  [
    "two instances of one driver, two commands",
    [provider(), provider({ instanceId: "codex_work", versionAdvisory: advisory({ updateCommand: "brew upgrade tool" }) })],
  ],
  [
    "two instances, one cannot update itself",
    [provider(), provider({ instanceId: "codex_work", versionAdvisory: advisory({ canUpdate: false }) })],
  ],
  ["managed installer without a command", [provider({ versionAdvisory: advisory({ updateCommand: null }) })]],
  [
    "two drivers",
    [provider(), provider({ instanceId: "claudeAgent", driver: "claudeAgent" })],
  ],
  [
    "a custom instance before the default",
    [provider({ instanceId: "codex_work", checkedAt: "2026-12-02T10:00:00.000Z" }), provider()],
  ],
];

describe("update candidates", () => {
  for (const [name, providers] of sets) {
    test(name, () => {
      expect(tuiUpdates.collectProviderUpdateCandidates(providers)).toEqual(webUpdates.collectProviderUpdateCandidates(providers));
      for (const candidate of providers) {
        expect(tuiUpdates.isProviderUpdateCandidate(candidate)).toBe(webUpdates.isProviderUpdateCandidate(candidate));
        expect(tuiUpdates.isProviderSettingsUpdateCandidate(candidate)).toBe(webUpdates.isProviderSettingsUpdateCandidate(candidate));
        expect(tuiUpdates.isProviderUpdateActive(candidate)).toBe(webUpdates.isProviderUpdateActive(candidate));
      }
      for (const candidate of webUpdates.collectProviderUpdateCandidates(providers)) {
        expect(tuiUpdates.canOneClickUpdateProviderCandidate(candidate, providers)).toBe(
          webUpdates.canOneClickUpdateProviderCandidate(candidate, providers),
        );
      }
    });
  }
});

const run = (result: unknown, overrides: Record<string, unknown> = {}) =>
  ({ environmentId: "env-1", machineLabel: "Laptop", driver: "codex", instanceId: "codex", result, ...overrides }) as never;
const succeeded = (state: Record<string, unknown> | undefined, overrides: Record<string, unknown> = {}) => ({
  _tag: "Success",
  value: { providers: [provider({ updateState: state, ...overrides })] },
});
const failed = (cause: Cause.Cause<unknown>) => ({ _tag: "Failure", cause });

describe("update run toast", () => {
  const cases: [string, unknown[]][] = [
    ["no runs", []],
    ["one succeeded", [run(succeeded(updateState("succeeded")))]],
    ["two succeeded", [run(succeeded(updateState("succeeded"))), run(succeeded(updateState("succeeded")), { machineLabel: "Server", driver: "claudeAgent", instanceId: "claudeAgent" })]],
    [
      "succeeded with a restart notice",
      [run(succeeded(updateState("succeeded", { message: "Restart OpenCode to use 1.3" }), { version: "1.2", installedVersion: "1.3" }))],
    ],
    ["unchanged", [run(succeeded(updateState("unchanged", { message: "Still 1.0.0" })))]],
    ["failed without a message", [run(succeeded(updateState("failed")))]],
    ["no updateState", [run(succeeded(undefined))]],
    ["command error", [run(failed(Cause.fail(new Error("spawn failed"))))]],
    ["command error without an Error", [run(failed(Cause.fail("nope")))]],
    ["interrupted", [run(failed(Cause.interrupt()))]],
    ["interrupted and succeeded", [run(failed(Cause.interrupt())), run(succeeded(updateState("succeeded")))]],
    [
      "some failed",
      [run(succeeded(updateState("succeeded"))), run(failed(Cause.fail(new Error("boom"))), { driver: "claudeAgent", instanceId: "claudeAgent" })],
    ],
    [
      "all failed",
      [run(failed(Cause.fail(new Error("boom")))), run(succeeded(updateState("failed", { message: "exit 1" })), { driver: "claudeAgent", instanceId: "claudeAgent" })],
    ],
  ];
  for (const [name, runs] of cases) {
    test(name, () => {
      expect(tuiUpdates.getProviderUpdateRunToastView(runs as never)).toEqual(webUpdates.getProviderUpdateRunToastView(runs as never));
      for (const entry of runs) {
        expect(tuiUpdates.getProviderUpdateRunOutcome(entry as never)).toEqual(webUpdates.getProviderUpdateRunOutcome(entry as never));
      }
    });
  }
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

describe("usage source ids", () => {
  const source = (kind: string, url: string) => ({ kind, url, managementKey: "", enabled: true });
  const sources = {
    "cliproxy-hub.example.com": source("cliproxy", "https://hub.example.com"),
    "http-quota.example.com": source("http", "https://quota.example.com/limits"),
  } as unknown as tuiSources.UsageSources;
  const urls = [
    "https://hub.example.com",
    "https://HUB.example.com:8318/path",
    "https://quota.example.com/limits",
    "https://other.example.com",
    "not a url",
    "",
    "!!!",
    "http://[::1]:9000",
    "https://hub.example.com/other",
  ];
  for (const kind of ["cliproxy", "http"] as const) {
    for (const url of urls) {
      test(`${kind} ${JSON.stringify(url)}`, () => {
        expect(tuiSources.sourceIdFromUrl(url, sources, kind)).toBe(webSources.sourceIdFromUrl(url, sources, kind));
        expect(tuiSources.sourceIdFromUrl(url, {} as never, kind)).toBe(webSources.sourceIdFromUrl(url, {} as never, kind));
      });
    }
  }
  test("a taken id gets a numeric suffix", () => {
    const taken = { "cliproxy-hub.example.com": source("cliproxy", "https://hub.example.com:1") } as never;
    expect(tuiSources.sourceIdFromUrl("https://hub.example.com:2", taken)).toBe(webSources.sourceIdFromUrl("https://hub.example.com:2", taken));
  });
});

describe("background activity overrides", () => {
  const settings = (backgroundActivity: unknown): ServerSettings => ({ ...DEFAULT_SERVER_SETTINGS, backgroundActivity }) as ServerSettings;
  const profiles = ["balanced", "performance", "battery-saver"] as const;
  const resolve = (value: ServerSettings) => tuiHealth.providerHealthInterval(value).resolved;

  test("a new interval rewrites the whole override like web", () => {
    for (const profile of profiles) {
      const current = settings({ schemaVersion: 1, profile, baseProfile: profile, overrides: {} });
      for (const seconds of [0, 30, 90, 600]) {
        expect(tuiHealth.backgroundActivityOverrideSettings(current.backgroundActivity, resolve(current), { providerHealthRefreshInterval: Duration.seconds(seconds) })).toEqual(
          webHealth.backgroundActivityOverrideSettings(current.backgroundActivity, resolve(current), { providerHealthRefreshInterval: Duration.seconds(seconds) }),
        );
      }
      expect(tuiHealth.providerHealthIntervalResetPatch(current)).toEqual(
        webHealth.backgroundActivityOverrideSettings(current.backgroundActivity, resolve(current), { providerHealthRefreshInterval: undefined }),
      );
    }
  });

  test("a custom profile keeps its other overrides", () => {
    const current = settings({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "battery-saver",
      overrides: { providerHealthRefreshInterval: Duration.seconds(300), automaticGitFetchInterval: Duration.seconds(45), pauseWhenOnBattery: false },
    });
    expect(tuiHealth.providerHealthIntervalPatch(current, 120)).toEqual(
      webHealth.backgroundActivityOverrideSettings(current.backgroundActivity, resolve(current), { providerHealthRefreshInterval: Duration.seconds(120) }),
    );
    expect(tuiHealth.providerHealthIntervalResetPatch(current)).toEqual(
      webHealth.backgroundActivityOverrideSettings(current.backgroundActivity, resolve(current), { providerHealthRefreshInterval: undefined }),
    );
  });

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
