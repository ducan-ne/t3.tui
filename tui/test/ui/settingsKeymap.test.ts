import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { reloadTuiKeymap, tuiKeybindingsPath } from "../../src/platform/tuiKeymap.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

let configDir = "";
let previousConfigDir: string | undefined;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "t3-tui-keymap-settings-"));
  previousConfigDir = process.env.T3_TUI_CONFIG_DIR;
  process.env.T3_TUI_CONFIG_DIR = configDir;
  reloadTuiKeymap();
});

afterEach(() => {
  if (previousConfigDir === undefined) delete process.env.T3_TUI_CONFIG_DIR;
  else process.env.T3_TUI_CONFIG_DIR = previousConfigDir;
  rmSync(configDir, { recursive: true, force: true });
  reloadTuiKeymap();
});

function keybindingsPage() {
  const harness = createHarness({
    modal: { kind: "settings" },
    sidebarWidth: 30,
    terminalDrawerVisible: false,
    clientSettings: DEFAULT_CLIENT_SETTINGS,
    serverConfig: {
      environment: { label: "test-env", serverVersion: "3.0.0", capabilities: {} },
      settings: DEFAULT_SERVER_SETTINGS,
      keybindings: [],
      keybindingsConfigPath: "/home/test/.t3/keybindings.json",
      availableEditors: [],
      issues: [],
      providers: [],
    } as unknown as ServerConfig,
  });
  (harness.actions as { keybindings: unknown }).keybindings = {
    save: async (input: unknown) => {
      harness.calls.push(["keybindings.save", input]);
      return true;
    },
    remove: async (row: unknown) => {
      harness.calls.push(["keybindings.remove", row]);
    },
    openFile: async () => undefined,
    canWrite: () => true,
  };
  const app = createUiTestApp(harness, { columns: 120, rows: 40 });
  for (let count = 0; count < 4; count++) app.press("down");
  return { harness, app };
}

/** Jumps to a command's row through settings search, which leaves the rows pane focused on it. */
function focusRow(app: ReturnType<typeof createUiTestApp>, label: string): void {
  app.press("/");
  app.type(label);
  app.press("enter");
}

const writtenRules = () => JSON.parse(readFileSync(tuiKeybindingsPath(), "utf8")) as unknown;

describe("Keybindings settings page: server chord and terminal chord", () => {
  test("lists each rule with both chords and marks a server chord no terminal can type", () => {
    const { harness, app } = keybindingsPage();
    const screen = screenText(app);
    expect(screen).toContain("Server");
    expect(screen).toContain("Terminal");
    // Terminal: Toggle's upstream chord is Mod+J (Ctrl+J merges with Enter in a terminal); the TUI ships Alt+J.
    const rows = debugSettingsUiState(harness.actions).categoryRows;
    expect(rows.some((row) => row.keybinding?.command === "commandPalette.toggle" && row.label === "Command Palette: Toggle")).toBe(true);
    const terminalToggle = rows.find((row) => row.keybinding?.command === "terminal.toggle")?.keybinding;
    expect(terminalToggle?.serverLabel).toBe("Ctrl+J ✗");
    expect(terminalToggle?.terminalRow.terminal?.label).toBe("Alt+J");
    expect(rows.some((row) => row.keybinding?.command === "tui.settings.toggle" && row.keybinding.label === "TUI: Settings")).toBe(true);
  });

  test("Enter edits the server chord in the editor and Save sends it through the server's keybinding write, not the TUI file", () => {
    const { harness, app } = keybindingsPage();
    focusRow(app, "commandPalette.toggle");
    app.press("enter");
    expect(screenText(app)).toContain("Edit keybinding · Command Palette: Toggle");
    const record = app.screen().findIndex((line) => line.includes("[Press shortcut]"));
    app.click(app.screen()[record]!.indexOf("[Press shortcut]"), record);
    app.press("ctrl+alt+j");
    expect(harness.calls.some(([name]) => name === "keybindings.save")).toBe(false);
    const save = app.screen().findIndex((line) => line.includes("[Save]"));
    app.click(app.screen()[save]!.indexOf("[Save]"), save);
    expect(harness.calls).toContainEqual([
      "keybindings.save",
      {
        key: "mod+alt+j",
        command: "commandPalette.toggle",
        when: "!terminalFocus",
        replace: { key: "mod+k", command: "commandPalette.toggle", when: "!terminalFocus" },
      },
    ]);
    expect(() => readFileSync(tuiKeybindingsPath(), "utf8")).toThrow();
  });

  test("t rebinds the terminal chord into the TUI file without calling the server; r resets it", () => {
    const { harness, app } = keybindingsPage();
    focusRow(app, "commandPalette.toggle");
    app.press("t");
    expect(screenText(app)).toContain("Press new shortcut for Command Palette: Toggle (terminal chord)");
    app.press("alt+x");
    expect(writtenRules()).toEqual([{ key: "alt+x", command: "commandPalette.toggle", when: "!terminalFocus" }]);
    expect(harness.calls.some(([name]) => name === "keybindings.save" || name === "keybindings.remove")).toBe(false);
    expect(screenText(app)).toContain("Alt+X");
    expect(screenText(app)).toContain("[Reset]");

    app.press("r");
    expect(writtenRules()).toEqual([]);
    expect(harness.calls.some(([name]) => name === "keybindings.remove" || name === "keybindings.save")).toBe(false);
  });

  test("a TUI-only command has no server chord: Enter edits its terminal chord", () => {
    const { harness, app } = keybindingsPage();
    focusRow(app, "tui.settings.toggle");
    app.press("enter");
    expect(screenText(app)).toContain("Press new shortcut for TUI: Settings (terminal chord)");
    app.press("alt+9");
    expect(writtenRules()).toEqual([{ key: "alt+9", command: "tui.settings.toggle" }]);
    expect(harness.calls.some(([name]) => name === "keybindings.save")).toBe(false);
  });

  test("a terminal chord conflict asks before overwriting", () => {
    const { app } = keybindingsPage();
    focusRow(app, "commandPalette.toggle");
    app.press("t");
    app.press("ctrl+b");
    expect(screenText(app)).toContain("Conflicts with sidebar.toggle");
    expect(() => readFileSync(tuiKeybindingsPath(), "utf8")).toThrow();
    app.press("enter");
    expect(writtenRules()).toEqual([{ key: "mod+b", command: "commandPalette.toggle", when: "!terminalFocus" }]);
  });
});
