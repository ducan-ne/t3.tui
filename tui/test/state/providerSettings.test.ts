import { describe, expect, test } from "bun:test";

import type { ProviderInstanceConfig, ProviderInstanceId, ServerProvider, ServerSettings } from "../../src/t3-bridge/index.ts";
import {
  providerInstanceListRows,
  providerInstanceName,
  providerLastCheckedAt,
} from "../../src/state/providerSettings.ts";

const id = (value: string) => value as ProviderInstanceId;
const instances = (map: Record<string, Record<string, unknown>>) =>
  ({ providerInstances: map }) as unknown as Pick<ServerSettings, "providerInstances">;
const live = (...instanceIds: string[]) => instanceIds.map((instanceId) => ({ instanceId: id(instanceId) }));
const listed = (rows: ReturnType<typeof providerInstanceListRows>) =>
  rows.map((row) => `${row.instanceId}${row.isDefault ? (row.isDirty ? " (default, dirty)" : " (default)") : ""}`);

// Web's instance list is built inline in EnvironmentProviderSettings (ProviderSettingsPanel.tsx).
describe("the Providers page's instance list", () => {
  test("lists Codex and Claude even unconfigured, and hides other drivers' defaults until used", () => {
    expect(listed(providerInstanceListRows(instances({}), live("codex", "claudeAgent")))).toEqual([
      "codex (default)",
      "claudeAgent (default)",
    ]);
  });

  test("a configured, enabled or targeted default slot is listed in catalog order", () => {
    const settings = instances({
      opencode: { driver: "opencode", enabled: true },
      pi: { driver: "pi", enabled: false },
    });
    expect(listed(providerInstanceListRows(settings, live(), id("muse")))).toEqual([
      "codex (default)",
      "claudeAgent (default)",
      "opencode (default, dirty)",
      "muse (default)",
      "pi (default, dirty)",
    ]);
  });

  test("Grok Build appears only when the server runs its default instance", () => {
    expect(listed(providerInstanceListRows(instances({ cursor: { driver: "cursor", enabled: true } }), live("codex")))).not.toContain(
      "cursor (default, dirty)",
    );
    expect(listed(providerInstanceListRows(instances({ cursor: { driver: "cursor", enabled: true } }), live("cursor")))).toContain(
      "cursor (default, dirty)",
    );
  });

  test("extra instances follow their driver's default, and unknown drivers come last", () => {
    const settings = instances({
      legacy: { driver: "someFutureDriver" },
      codex_work: { driver: "codex", displayName: "Work" },
      gemini: { driver: "acpRegistry", config: { agentId: "gemini-cli" } },
      claude_team: { driver: "claudeAgent" },
    });
    expect(listed(providerInstanceListRows(settings, live()))).toEqual([
      "codex (default)",
      "codex_work",
      "claudeAgent (default)",
      "claude_team",
      "gemini",
      "legacy",
    ]);
  });

  test("a default id another driver owns is listed under that driver, not as a default slot", () => {
    const rows = providerInstanceListRows(instances({ claudeAgent: { driver: "codex" } }), live());
    expect(rows.map((row) => [String(row.instanceId), String(row.driver), row.isDefault])).toEqual([
      ["codex", "codex", true],
      ["claudeAgent", "codex", false],
    ]);
  });
});

describe("names and check times", () => {
  test("an instance is named by its display name, else its driver's label", () => {
    expect(providerInstanceName({ driver: "codex", displayName: "  Work  " } as ProviderInstanceConfig)).toBe("Work");
    expect(providerInstanceName({ driver: "cursor" } as ProviderInstanceConfig)).toBe("Grok Build");
    expect(providerInstanceName({ driver: "unknownDriver" } as unknown as ProviderInstanceConfig)).toBe("unknownDriver");
  });

  test("the Checked label shows the newest server check, or the manual refresh that produced it", () => {
    const providers = [{ checkedAt: "2026-12-01T09:00:00.000Z" }, { checkedAt: "2026-12-01T10:00:00.000Z" }] as Pick<ServerProvider, "checkedAt">[];
    expect(providerLastCheckedAt([], null)).toBeNull();
    expect(providerLastCheckedAt(providers, null)).toBe("2026-12-01T10:00:00.000Z");
    const stamp = { refreshedAt: "2026-12-01T10:05:00.000Z", serverCheckedAt: "2026-12-01T10:00:00.000Z" };
    expect(providerLastCheckedAt(providers, stamp)).toBe("2026-12-01T10:05:00.000Z");
    // A later server check supersedes the stamp.
    expect(providerLastCheckedAt([...providers, { checkedAt: "2026-12-01T11:00:00.000Z" }], stamp)).toBe("2026-12-01T11:00:00.000Z");
  });
});
