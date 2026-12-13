/**
 * The Settings › Keybindings page under test: a harness whose environment reports the given server keybindings
 * and records every write the page makes through `actions.keybindings`, and helpers to reach and read the page.
 */
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, T3Shared, type ServerConfig } from "../../src/t3-bridge/index.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../../src/ui/index.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, recordSettingsWrites, screenText, type UiHarness } from "./testUtils.ts";

export type TestApp = ReturnType<typeof createUiTestApp>;

export interface KeybindingsFixture {
  /** The environment's custom rules, as its config reports them (defaults are merged in by the page). */
  readonly rules?: ReadonlyArray<{ readonly command: string; readonly key: string; readonly when?: string }>;
  readonly configPath?: string;
  readonly availableEditors?: readonly string[];
  readonly issues?: ReadonlyArray<{ readonly kind: string; readonly message: string }>;
  readonly environment?: Partial<TuiEnvironmentSummary>;
  readonly state?: Partial<TuiAppState>;
  /** What `actions.keybindings.save` resolves with. */
  readonly saveResult?: boolean;
}

export function keybindingsHarness(fixture: KeybindingsFixture = {}): UiHarness {
  const serverConfig = {
    environment: { label: "test-env", serverVersion: "3.0.0", capabilities: {} },
    settings: DEFAULT_SERVER_SETTINGS,
    keybindings: T3Shared.Keybindings.compileResolvedKeybindingsConfig((fixture.rules ?? []) as never),
    keybindingsConfigPath: fixture.configPath ?? "/home/test/.t3/keybindings.json",
    availableEditors: fixture.availableEditors ?? ["vscode"],
    issues: fixture.issues ?? [],
    providers: [],
  } as unknown as ServerConfig;
  const harness = createHarness({ modal: { kind: "settings" }, clientSettings: DEFAULT_CLIENT_SETTINGS, serverConfig, ...fixture.state });
  harness.state = {
    ...harness.state,
    environments: (harness.state.environments ?? []).map((environment) => ({
      ...environment,
      orchestrationOperateAllowed: true,
      ...fixture.environment,
    })),
  };
  recordSettingsWrites(harness);
  (harness.actions as { keybindings: unknown }).keybindings = {
    save: async (input: unknown) => {
      harness.calls.push(["keybindings.save", input]);
      return fixture.saveResult ?? true;
    },
    remove: async (row: { readonly command: string; readonly key: string; readonly when: string }) => {
      harness.calls.push(["keybindings.remove", { command: row.command, key: row.key, when: row.when }]);
    },
    openFile: async () => {
      harness.calls.push(["keybindings.openFile"]);
    },
    canWrite: () => true,
  };
  return harness;
}

/** Opens Settings › Keybindings with the nav focused, as the user lands on it. */
export function openKeybindings(harness: UiHarness, size: { columns?: number; rows?: number } = {}): TestApp {
  const app = createUiTestApp(harness, { columns: size.columns ?? 150, rows: size.rows ?? 70 });
  for (let count = 0; count < 4; count++) app.press("down");
  return app;
}

export const savedInputs = (harness: UiHarness) => harness.calls.filter((call) => call[0] === "keybindings.save").map((call) => call[1]);

export const pageRows = (harness: UiHarness) => debugSettingsUiState(harness.actions).categoryRows;

export function highlighted(harness: UiHarness): string | undefined {
  const ui = debugSettingsUiState(harness.actions);
  return ui.categoryRows[ui.rowHighlights.keybindings ?? -1]?.id;
}

/** Moves the highlight to the row with `rowId`, as arrow keys would. */
export function highlight(app: TestApp, harness: UiHarness, rowId: string): void {
  if (!app.focused().startsWith("t3-settings-keybindings-list")) app.press("tab");
  for (let step = 0; step < 400 && highlighted(harness) !== rowId; step++) app.press("down");
  if (highlighted(harness) !== rowId) throw new Error(`row ${rowId} not reachable\n${screenText(app)}`);
}

/** The id the page gives a rule's row. */
export const ruleRowId = (command: string, key: string, when = "") => `keybinding.${command}|${key}|${when}`;

export function clickText(app: TestApp, label: string, lineNeedle = label): void {
  const lines = app.screen();
  const y = lines.findIndex((line) => line.includes(lineNeedle) && line.includes(label));
  if (y < 0) throw new Error(`line with ${lineNeedle} / ${label} not visible\n${screenText(app)}`);
  app.click(lines[y]!.lastIndexOf(label), y);
}
