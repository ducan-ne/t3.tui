/**
 * The Models section's list, as web's ProviderModelsSection.tsx and ProviderInstanceCard.tsx build it.
 * Those helpers are private to web's components, so the expectations restate web's behaviour.
 */
import { describe, expect, test } from "bun:test";

import type { ServerProvider, ServerProviderModel, ServerSettings } from "../../src/t3-bridge/index.ts";
import {
  describeModelCapabilities,
  filterModels,
  groupModelsForDisplay,
  listedModels,
  modelCountsLabel,
  movedModelOrder,
  nextHiddenModelsForBulkToggle,
  placedHiddenModels,
  providerModelsForDisplay,
  validateCustomModelSlug,
} from "../../src/state/providerModels.ts";
import { composerProviderPickerEntries } from "../../src/state/providerPickerVisibility.ts";

const model = (slug: string, overrides: Partial<ServerProviderModel> = {}): ServerProviderModel =>
  ({ slug, name: slug.toUpperCase(), isCustom: false, capabilities: null, ...overrides }) as ServerProviderModel;
const slugs = (list: readonly { readonly slug: string }[]) => list.map((entry) => entry.slug);

describe("which models the editor lists", () => {
  test("built-in models, then saved custom models the server does not report", () => {
    const capabilities = { optionDescriptors: [] } as unknown as ServerProviderModel["capabilities"];
    const live = [model("gpt"), model("mine", { isCustom: true, capabilities }), model("shared")];
    const custom = [
      { slug: "mine", name: "Mine", capabilities: null },
      { slug: "shared", name: "Shared", capabilities: null },
      { slug: "new", name: "new", capabilities: null },
    ];
    const display = providerModelsForDisplay(live, custom);
    expect(display.map((entry) => [entry.slug, entry.name, entry.isCustom])).toEqual([
      ["gpt", "GPT", false],
      ["shared", "SHARED", false],
      ["mine", "Mine", true],
      ["new", "new", true],
    ]);
    // A saved entry without capabilities borrows the live custom model's.
    expect(display[2]?.capabilities).toBe(capabilities);
    expect(providerModelsForDisplay(undefined, [])).toEqual([]);
  });

  test("a favourite the provider no longer reports keeps a row so its star can be cleared", () => {
    expect(listedModels([model("a")], ["gone", "a"]).map((entry) => [entry.slug, entry.name, entry.isCustom])).toEqual([
      ["a", "A", false],
      ["gone", "gone", false],
    ]);
  });
});

describe("grouping and order", () => {
  const list = [model("a"), model("b"), model("c"), model("d"), model("mine", { isCustom: true })];

  test("Favorites, then shown, then hidden, each in the saved order", () => {
    const grouped = groupModelsForDisplay(list, {
      favoriteModels: new Set(["d", "b"]),
      hiddenModels: new Set(["a", "mine", "b"]),
      modelOrder: ["mine", "c", "b", "d"],
    });
    // A favourite is never placed among the hidden; a custom model always shows in the picker.
    expect(slugs(grouped)).toEqual(["b", "d", "mine", "c", "a"]);
  });

  test("a model toggled on its own keeps its place until the list regroups", () => {
    const listed = listedModels(list, []);
    // "a" was just hidden and "c" just shown: both stay where they were.
    const held = new Map([
      ["a", false],
      ["c", true],
    ]);
    expect([...placedHiddenModels(listed, ["a", "b"], held)].sort()).toEqual(["b", "c"]);
    expect([...placedHiddenModels(listed, ["a", "b"], new Map())].sort()).toEqual(["a", "b"]);
  });

  test("moving swaps neighbours within a group only", () => {
    const favorites = new Set(["a"]);
    const hidden = new Set(["d"]);
    const display = groupModelsForDisplay(list, { favoriteModels: favorites, hiddenModels: hidden, modelOrder: [] });
    expect(slugs(display)).toEqual(["a", "b", "c", "mine", "d"]);
    expect(movedModelOrder(display, favorites, hidden, "c", -1)).toEqual(["a", "c", "b", "mine", "d"]);
    expect(movedModelOrder(display, favorites, hidden, "mine", 1)).toBeNull();
    expect(movedModelOrder(display, favorites, hidden, "b", -1)).toBeNull();
    expect(movedModelOrder(display, favorites, hidden, "a", -1)).toBeNull();
    expect(movedModelOrder(display, favorites, hidden, "d", 1)).toBeNull();
    expect(movedModelOrder(display, favorites, hidden, "missing", 1)).toBeNull();
  });
});

describe("bulk toggle, filter and counts", () => {
  test("Disable all hides every built-in model; Enable all shows them, keeping other hidden slugs", () => {
    const list = [model("a"), model("b"), model("mine", { isCustom: true })];
    expect(nextHiddenModelsForBulkToggle(list, ["old"])).toEqual(["old", "a", "b"]);
    expect(nextHiddenModelsForBulkToggle(list, ["a"])).toEqual(["a", "b"]);
    expect(nextHiddenModelsForBulkToggle(list, ["b", "old", "a"])).toEqual(["old"]);
  });

  test("the filter matches name or slug in NFC lower case", () => {
    const list = [model("gpt-5", { name: "GPT Five" }), model("café", { name: "Café Model" }), model("other")];
    expect(slugs(filterModels(list, "  five "))).toEqual(["gpt-5"]);
    expect(slugs(filterModels(list, "CAFÉ"))).toEqual(["café"]);
    expect(slugs(filterModels(list, "   "))).toEqual(["gpt-5", "café", "other"]);
  });

  test("the count line pluralises and leaves out zero counts", () => {
    expect(modelCountsLabel(1, 0, 0)).toBe("1 model");
    expect(modelCountsLabel(12, 1, 3)).toBe("12 models · 1 favorite · 3 hidden");
    expect(modelCountsLabel(2, 2, 0)).toBe("2 models · 2 favorites");
  });
});

describe("adding a custom model", () => {
  const list = [model("gpt-5"), model("mine", { isCustom: true })];
  const custom = [{ slug: "mine" }];

  test("each message web shows, in web's order", () => {
    expect(validateCustomModelSlug("   ", list, custom)).toEqual({ error: "Enter a model slug." });
    expect(validateCustomModelSlug("gpt-5", list, custom)).toEqual({ error: "That model is already built in." });
    expect(validateCustomModelSlug("x".repeat(257), list, custom)).toEqual({ error: "Model slugs must be 256 characters or less." });
    expect(validateCustomModelSlug("mine", list, custom)).toEqual({ error: "That custom model is already saved." });
    expect(validateCustomModelSlug("  new-model ", list, custom)).toEqual({ slug: "new-model" });
  });
});

describe("capability labels", () => {
  const reasoning = { id: "reasoningEffort", label: "Effort", type: "select", options: [] };
  const fast = { id: "fastMode", label: "Fast", type: "boolean" };
  const tier = { id: "serviceTier", label: "Tier", type: "select", options: [{ id: "fast", label: "Fast" }] };
  const caps = (...descriptors: unknown[]) => ({ optionDescriptors: descriptors }) as unknown as ServerProviderModel["capabilities"];

  test("Fast mode from either descriptor, and No reasoning only where it tells something", () => {
    expect(describeModelCapabilities(model("a", { capabilities: caps(fast, reasoning) }), true)).toEqual(["Fast mode"]);
    expect(describeModelCapabilities(model("a", { capabilities: caps(tier) }), true)).toEqual(["Fast mode", "No reasoning"]);
    expect(describeModelCapabilities(model("a", { capabilities: caps() }), false)).toEqual([]);
    expect(describeModelCapabilities(model("default", { capabilities: caps() }), true)).toEqual([]);
    expect(describeModelCapabilities(model("a", { isCustom: true, capabilities: caps() }), true)).toEqual([]);
    expect(describeModelCapabilities(model("a"), true)).toEqual([]);
  });
});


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
});
