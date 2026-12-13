/**
 * The Settings › Providers page under test: a harness whose environment reports the given providers and
 * settings and records every provider write, and helpers to reach and read the page's rows.
 */
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { storedCustomModels } from "../../src/state/providerInstanceWrites.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../../src/ui/index.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, recordSettingsWrites, screenText, type UiHarness } from "./testUtils.ts";

export type TestApp = ReturnType<typeof createUiTestApp>;

export const CHECKED_AT = "2026-12-11T10:00:00.000Z";

export function liveProvider(instanceId: string, driver: string, overrides: Record<string, unknown> = {}) {
  return {
    instanceId,
    driver,
    displayName: instanceId,
    status: "ready",
    availability: "available",
    enabled: true,
    installed: true,
    checkedAt: CHECKED_AT,
    auth: { status: "authenticated" },
    models: [],
    ...overrides,
  };
}

export const model = (slug: string, name = slug, extra: Record<string, unknown> = {}) => ({ slug, name, isCustom: false, capabilities: null, ...extra });

export const CODEX = liveProvider("codex", "codex", {
  version: "0.98.0",
  auth: { status: "authenticated", email: "someone@example.com", label: "ChatGPT Plus" },
  models: [model("gpt-5.4", "GPT-5.4"), model("gpt-5.4-mini", "GPT-5.4 Mini"), model("gpt-5.3", "GPT-5.3")],
});
export const CLAUDE = liveProvider("claudeAgent", "claudeAgent", {
  status: "warning",
  message: "Rate limited",
  models: [model("claude-opus-4-6", "Claude Opus 4.6")],
});

export interface ProvidersFixture {
  readonly providers?: readonly unknown[];
  readonly settings?: Record<string, unknown>;
  readonly environment?: Partial<TuiEnvironmentSummary>;
  readonly capabilities?: Record<string, unknown>;
  readonly state?: Partial<TuiAppState>;
}

export function providersHarness(fixture: ProvidersFixture = {}): UiHarness {
  const serverConfig = {
    environment: { label: "test-env", serverVersion: "3.0.0", capabilities: { worktreesDirectory: true, ...fixture.capabilities } },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...fixture.settings },
    keybindings: [],
    issues: [],
    providers: fixture.providers ?? [CODEX, CLAUDE],
  } as unknown as ServerConfig;
  const harness = createHarness({ modal: { kind: "settings" }, clientSettings: DEFAULT_CLIENT_SETTINGS, serverConfig, ...fixture.state });
  if (fixture.environment !== undefined) {
    harness.state = {
      ...harness.state,
      environments: (harness.state.environments ?? []).map((environment) => ({ ...environment, ...fixture.environment })),
    };
  }
  recordSettingsWrites(harness);
  const record = (name: string) => async (...args: unknown[]) => {
    harness.calls.push([`providerInstances.${name}`, ...args]);
    return true;
  };
  (harness.actions as { providerInstances: unknown }).providerInstances = {
    create: record("create"),
    update: record("update"),
    enable: record("enable"),
    remove: record("remove"),
    resetDefault: record("resetDefault"),
    writeProjectOverride: record("writeProjectOverride"),
    refresh: record("refresh"),
    saveCustomModels: record("saveCustomModels"),
    customModels: (_environmentId: unknown, _instanceId: unknown, instance: Parameters<typeof storedCustomModels>[0]) =>
      storedCustomModels(instance),
    revision: () => 0,
  } as never;
  harness.actions.openAddProvider = (environmentId, options) => void harness.calls.push(["openAddProvider", environmentId, options]);
  harness.actions.openProviderAuth = (instanceId, environmentId, options) =>
    void harness.calls.push(["openProviderAuth", instanceId, environmentId, options]);
  harness.actions.openCustomModelEditor = (environmentId, instanceId, slug, options) =>
    void harness.calls.push(["openCustomModelEditor", environmentId, instanceId, slug, options]);
  return harness;
}

/** Opens Settings › Providers with the rows pane focused. */
export function openProviders(harness: UiHarness): TestApp {
  const app = createUiTestApp(harness, { columns: 130, rows: 120 });
  for (let count = 0; count < 5; count++) app.press("down");
  app.press("tab");
  return app;
}

export function highlighted(harness: UiHarness): string | undefined {
  const ui = debugSettingsUiState(harness.actions);
  return ui.categoryRows[ui.rowHighlights.providers ?? -1]?.id;
}

/** Moves the highlight to the row with `rowId`, as arrow keys would. */
export function highlight(app: TestApp, harness: UiHarness, rowId: string): void {
  for (let step = 0; step < 200 && highlighted(harness) !== rowId; step++) app.press("down");
  if (highlighted(harness) !== rowId) throw new Error(`row ${rowId} not reachable\n${screenText(app)}`);
}

export function clickText(app: TestApp, label: string, lineNeedle = label): void {
  const lines = app.screen();
  const y = lines.findIndex((line) => line.includes(lineNeedle) && line.includes(label));
  if (y < 0) throw new Error(`line with ${lineNeedle} / ${label} not visible\n${screenText(app)}`);
  app.click(lines[y]!.lastIndexOf(label), y);
}

export const calls = (harness: UiHarness, name: string) => harness.calls.filter((call) => call[0] === name);

/** The page as built, scrolled or not: the settings dialog is shorter than the page. */
export const pageRows = (harness: UiHarness) => debugSettingsUiState(harness.actions).categoryRows;
export const rowById = (harness: UiHarness, id: string) => pageRows(harness).find((row) => row.id === id);
export const pageText = (harness: UiHarness) =>
  pageRows(harness)
    .map((row) => [row.label, row.valueText, row.description].filter(Boolean).join(" | "))
    .join("\n");
