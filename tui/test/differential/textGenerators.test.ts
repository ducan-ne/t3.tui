/** Which instances the task picker offers, compared with web's providerInstances.ts. The generator helpers are client-runtime's. */
import { describe, expect, test } from "bun:test";

import { isProviderPickerReady } from "../../src/state/textGenerators.ts";
import { importWebLogic } from "./webLogic.ts";

const webInstances = await importWebLogic<{
  deriveProviderInstanceEntries(providers: readonly unknown[]): readonly unknown[];
  isProviderInstancePickerReady(entry: unknown): boolean;
}>("providerInstances.ts");

describe("the task picker offers the instances web's picker does", () => {
  test("isProviderPickerReady equals isProviderInstancePickerReady across status, availability and retained-model cases", () => {
    const base = { instanceId: "a", driver: "codex", displayName: "A", enabled: true, installed: true, version: null, auth: { status: "authenticated" }, checkedAt: "2026-01-01T00:00:00.000Z", slashCommands: [], skills: [], models: [{ slug: "m", name: "M", isCustom: false, capabilities: null }] };
    const subProviders = [{ name: "ok" }, { name: "down", unavailableReason: "no key" }];
    const cases = [
      {},
      { status: "warning" },
      { status: "warning", availability: "unavailable" },
      { status: "ready", availability: "unavailable" },
      { status: "ready", enabled: false },
      { status: "error" },
      { status: "error", modelsRetained: true },
      { status: "error", modelsRetained: true, enabled: false },
      { status: "warning", auth: { status: "unauthenticated" } },
      { status: "warning", models: [] },
      { status: "warning", subProviders, models: [{ slug: "m", name: "M", isCustom: false, capabilities: null, subProvider: "ok" }] },
      { status: "warning", subProviders, models: [{ slug: "m", name: "M", isCustom: false, capabilities: null, subProvider: "down" }] },
      { status: "error", subProviders },
      { status: "ready", installed: false },
    ];
    for (const overrides of cases) {
      const provider = { status: "ready", ...base, ...overrides } as never;
      const [entry] = webInstances.deriveProviderInstanceEntries([provider]);
      expect([overrides, isProviderPickerReady(provider)]).toEqual([overrides, webInstances.isProviderInstancePickerReady(entry)]);
    }
  });
});
