/** Which providers and models the composer's picker offers. The Providers page's model list is client-runtime's. */
import { describe, expect, test } from "bun:test";

import type { ServerProvider, ServerProviderModel, ServerSettings } from "../../src/t3-bridge/index.ts";
import { composerProviderPickerEntries } from "../../src/state/providerPickerVisibility.ts";

const model = (slug: string, overrides: Partial<ServerProviderModel> = {}): ServerProviderModel =>
  ({ slug, name: slug.toUpperCase(), isCustom: false, capabilities: null, ...overrides }) as ServerProviderModel;
const slugs = (list: readonly { readonly slug: string }[]) => list.map((entry) => entry.slug);

describe("composer picker visibility", () => {
  const provider = (instanceId: string, driver: string, overrides: Record<string, unknown> = {}): ServerProvider =>
    ({
      instanceId,
      driver,
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [model("a"), model("b"), model("mine", { isCustom: true })],
      ...overrides,
    }) as unknown as ServerProvider;

  const settings = (overrides: Record<string, unknown> = {}) =>
    ({
      providerInstances: {},
      projectSettingsOverrides: {},
      providerModelPreferences: {},
      ...overrides,
    }) as unknown as ServerSettings;

  test("a disabled provider is absent unless the active project overrides it on", () => {
    const fx = provider("fx", "fx");
    const entries = composerProviderPickerEntries({
      providers: [fx],
      settings: settings({
        providerInstances: { fx: { driver: "fx", enabled: false, config: {} } },
      }),
      projectId: null,
    });
    expect(entries).toEqual([]);

    const overridden = composerProviderPickerEntries({
      providers: [fx],
      settings: settings({
        providerInstances: { fx: { driver: "fx", enabled: false, config: {} } },
        projectSettingsOverrides: {
          "project-a": { providerInstances: { fx: { enabled: true } } },
        },
      }),
      projectId: "project-a",
    });
    expect(overridden.map((entry) => String(entry.snapshot.instanceId))).toEqual(["fx"]);
  });

  test("default-disabled drivers do not appear from an unconfigured snapshot", () => {
    expect(composerProviderPickerEntries({
      providers: [provider("fx", "fx"), provider("codex", "codex")],
      settings: settings(),
      projectId: null,
    }).map((entry) => String(entry.snapshot.instanceId))).toEqual(["codex"]);
  });

  test("hidden built-in models are removed, custom models stay, and saved order wins", () => {
    const [entry] = composerProviderPickerEntries({
      providers: [provider("codex", "codex")],
      settings: settings({
        providerInstances: {
          codex: {
            driver: "codex",
            enabled: true,
            config: { customModels: [{ slug: "mine", name: "Mine" }] },
          },
        },
        providerModelPreferences: {
          codex: { hiddenModels: ["b", "mine"], modelOrder: ["mine", "b", "a"] },
        },
      }),
      projectId: null,
    });
    expect(entry?.models.map((entryModel) => entryModel.slug)).toEqual(["mine", "a"]);
  });

  test("custom models come from instance settings, not a stale provider snapshot", () => {
    const snapshot = provider("codex", "codex", {
      models: [model("a"), model("stale", { isCustom: true })],
    });
    const [entry] = composerProviderPickerEntries({
      providers: [snapshot],
      settings: settings({
        providerInstances: {
          codex: {
            driver: "codex",
            enabled: true,
            config: { customModels: [{ slug: "fresh", name: "Fresh" }] },
          },
        },
      }),
      projectId: null,
    });
    expect(entry?.models.map((entryModel) => entryModel.slug)).toEqual(["a", "fresh"]);
  });

  test("web's sub-provider health rule decides warning-state picker readiness", () => {
    const usable = composerProviderPickerEntries({
      providers: [provider("codex", "codex", {
        status: "warning",
        models: [model("a", { subProvider: "fast" })],
        subProviders: [{ name: "fast" }, { name: "slow", unavailableReason: "down" }],
      })],
      settings: settings(),
      projectId: null,
    });
    expect(usable[0]?.pickerReady).toBe(true);

    const unavailable = composerProviderPickerEntries({
      providers: [provider("codex", "codex", {
        status: "warning",
        models: [model("a", { subProvider: "slow" })],
        subProviders: [{ name: "slow", unavailableReason: "down" }],
      })],
      settings: settings(),
      projectId: null,
    });
    expect(unavailable[0]?.pickerReady).toBe(false);
  });

  test("an unauthenticated enabled provider stays in the rail but is not picker-ready", () => {
    const [entry] = composerProviderPickerEntries({
      providers: [provider("codex", "codex", {
        status: "warning",
        auth: { status: "unauthenticated" },
      })],
      settings: settings(),
      projectId: null,
    });
    expect(entry).toMatchObject({ enabled: true, pickerReady: false });
  });

  describe("a live legacy Grok snapshot", () => {
    test("stays selectable where settings would switch a Grok instance off, as web's picker keeps it", () => {
      const grok = provider("grok", "grok", { availability: "available" });
      const entries = composerProviderPickerEntries({ providers: [grok], settings: settings(), projectId: null });
      expect(entries.map((entry) => String(entry.snapshot.instanceId))).toEqual(["grok"]);
    });
  });
});
