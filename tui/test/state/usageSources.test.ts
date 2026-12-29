/** The health check interval web's Providers page sends to `server.updateSettings`. */
import { describe, expect, test } from "bun:test";
import * as Duration from "effect/Duration";

import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "../../src/t3-bridge/index.ts";
import { providerHealthInterval, providerHealthIntervalPatch, providerHealthIntervalResetPatch } from "../../src/state/providerHealthInterval.ts";

describe("health check interval", () => {
  const settings = (backgroundActivity: Record<string, unknown>) => ({ ...DEFAULT_SERVER_SETTINGS, backgroundActivity }) as ServerSettings;
  const custom = settings({
    schemaVersion: 1,
    profile: "custom",
    baseProfile: "balanced",
    overrides: { providerHealthRefreshInterval: Duration.seconds(300) },
  });

  test("shows the resolved seconds and the profile's own default", () => {
    expect(providerHealthInterval(custom)).toMatchObject({ seconds: 300 });
    expect(providerHealthInterval(DEFAULT_SERVER_SETTINGS).seconds).toBe(providerHealthInterval(DEFAULT_SERVER_SETTINGS).defaultSeconds);
  });

  test("a new value rewrites the override as a custom profile on the same base", () => {
    const patch = providerHealthIntervalPatch(custom, 90);
    expect(patch.backgroundActivity.profile).toBe("custom");
    expect(patch.backgroundActivity.baseProfile).toBe("balanced");
    expect(patch.backgroundActivity.overrides.providerHealthRefreshInterval).toEqual(Duration.seconds(90));
  });

  test("0 turns it off", () => {
    expect(providerHealthIntervalPatch(custom, 0).backgroundActivity.overrides.providerHealthRefreshInterval).toEqual(Duration.seconds(0));
  });

  test("Reset drops the custom interval and keeps the rest", () => {
    const patch = providerHealthIntervalResetPatch(custom);
    expect("providerHealthRefreshInterval" in patch.backgroundActivity.overrides).toBe(false);
    expect(patch.backgroundActivity.overrides.automaticGitFetchInterval).toBeDefined();
  });
});
