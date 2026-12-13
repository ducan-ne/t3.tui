/**
 * The patches web's usage source dialog (AddUsageLimitSourceDialog.tsx), Remove (UsageProviderSettings.tsx)
 * and the health check interval (ProviderSettingsPanel.tsx) send to `server.updateSettings`.
 */
import { describe, expect, test } from "bun:test";
import * as Duration from "effect/Duration";

import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "../../src/t3-bridge/index.ts";
import { providerHealthInterval, providerHealthIntervalPatch, providerHealthIntervalResetPatch } from "../../src/state/providerHealthInterval.ts";
import {
  addUsageSourcePatch,
  canSaveUsageSource,
  describeUsageSource,
  removeUsageSourcePatch,
  type UsageSourceDraft,
} from "../../src/state/usageSources.ts";

const draft = (overrides: Partial<UsageSourceDraft> = {}): UsageSourceDraft => ({
  kind: "cliproxy",
  url: "https://hub.example.ts.net:8318",
  key: "management-key",
  label: "",
  ...overrides,
});

describe("add usage source", () => {
  test("a hub is saved under an id from its host, enabled, with the trimmed key", () => {
    expect(addUsageSourcePatch(draft({ url: "  https://Hub.example.ts.net:8318  ", key: " k ", label: "  Home  " }), {})).toEqual<unknown>({
      usageLimitSources: {
        "cliproxy-hub.example.ts.net-8318": {
          kind: "cliproxy",
          label: "Home",
          url: "https://Hub.example.ts.net:8318",
          managementKey: "k",
          enabled: true,
        },
      },
    });
  });

  test("a blank label is left out, and an HTTP source may have no token", () => {
    expect(addUsageSourcePatch(draft({ kind: "http", url: "https://quota.example.com/limits", key: "" }), {})).toEqual<unknown>({
      usageLimitSources: {
        "http-quota.example.com": { kind: "http", url: "https://quota.example.com/limits", managementKey: "", enabled: true },
      },
    });
  });

  test("a different hub on a taken id does not replace the saved one", () => {
    const saved = {
      "cliproxy-hub.example.com": { kind: "cliproxy", url: "https://hub.example.com", managementKey: "", enabled: true },
    } as unknown as ServerSettings["usageLimitSources"];
    expect(Object.keys(addUsageSourcePatch(draft({ url: "https://hub.example.com/other" }), saved).usageLimitSources!)).toEqual([
      "cliproxy-hub.example.com-2",
    ]);
  });

  test("a hub needs a URL and a key; an HTTP source an http(s) URL without credentials", () => {
    expect(canSaveUsageSource(draft())).toBe(true);
    expect(canSaveUsageSource(draft({ url: "  " }))).toBe(false);
    expect(canSaveUsageSource(draft({ key: "  " }))).toBe(false);
    const http = (url: string, key = "") => canSaveUsageSource(draft({ kind: "http", url, key }));
    expect(http("https://quota.example.com")).toBe(true);
    expect(http("http://localhost:9000/limits")).toBe(true);
    expect(http("")).toBe(false);
    expect(http("quota.example.com")).toBe(false);
    expect(http("ftp://quota.example.com")).toBe(false);
    expect(http("https://user:pass@quota.example.com")).toBe(false);
  });
});

describe("remove usage source", () => {
  test("sends null under the id", () => {
    expect(removeUsageSourcePatch("cliproxy-hub.example.com")).toEqual<unknown>({ usageLimitSources: { "cliproxy-hub.example.com": null } });
  });
});

describe("listed sources", () => {
  test("show the label, or the URL, with the kind and state beneath", () => {
    const source = (overrides: Record<string, unknown>) =>
      ({ kind: "cliproxy", url: "https://hub.example.com", managementKey: "", enabled: true, ...overrides }) as never;
    expect(describeUsageSource(source({}))).toEqual({ title: "https://hub.example.com", description: "CLI Proxy" });
    expect(describeUsageSource(source({ label: "Home", enabled: false }))).toEqual({
      title: "Home",
      description: "CLI Proxy · Disabled · https://hub.example.com",
    });
    expect(describeUsageSource(source({ kind: "http" }))).toEqual({ title: "https://hub.example.com", description: "HTTP quota source" });
  });
});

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
