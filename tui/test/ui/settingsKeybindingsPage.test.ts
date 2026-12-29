/**
 * Settings › Keybindings against web's KeybindingsSettings.tsx: one row per rule, search, the row editor with an
 * explicit Save, the when-clause editor, the row menu's payloads, Add keybinding, the read-only notice, and the
 * keybindings file.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { reloadTuiKeymap } from "../../src/platform/tuiKeymap.ts";
import { screenText } from "./testUtils.ts";
import { clickText, highlight, keybindingsHarness, openKeybindings, pageRows, ruleRowId, savedInputs, type TestApp } from "./keybindingsPageHarness.ts";

// The terminal chord rules live in the TUI's own config dir: point it at a temp dir for this file only.
let configDir = "";
let previousConfigDir: string | undefined;

beforeAll(() => {
  configDir = mkdtempSync(join(tmpdir(), "t3-tui-keybindings-page-"));
  previousConfigDir = process.env.T3_TUI_CONFIG_DIR;
  process.env.T3_TUI_CONFIG_DIR = configDir;
  reloadTuiKeymap();
});

afterAll(() => {
  if (previousConfigDir === undefined) delete process.env.T3_TUI_CONFIG_DIR;
  else process.env.T3_TUI_CONFIG_DIR = previousConfigDir;
  rmSync(configDir, { recursive: true, force: true });
  reloadTuiKeymap();
});

const PALETTE = ruleRowId("commandPalette.toggle", "mod+k", "!terminalFocus");
const CUSTOM_PALETTE = ruleRowId("commandPalette.toggle", "ctrl+x", "!terminalFocus");

function eraseField(app: TestApp, text: string): void {
  for (let index = 0; index < text.length; index++) app.press("backspace");
}

describe("rows (web buildKeybindingRows, groupKeybindingRows)", () => {
  test("lists one row per rule with Custom and Project badges, and an unassigned default", () => {
    const harness = keybindingsHarness({
      rules: [
        { command: "chat.new", key: "mod+shift+o", when: "!terminalFocus" },
        { command: "chat.new", key: "mod+9", when: "!terminalFocus" },
        { command: "script.build.run", key: "mod+shift+u" },
        { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
      ],
    });
    const app = openKeybindings(harness);
    app.press("tab");
    const labels = pageRows(harness).filter((row) => row.kind === "keybinding").map((row) => row.label);
    expect(labels.filter((label) => label.startsWith("Chat: New") && !label.startsWith("Chat: New L") && !label.startsWith("Chat: New W"))).toHaveLength(2);
    expect(labels).toContain("Run Script: Build [Project]");
    expect(labels).toContain("Chat: New [Custom]");
    const unassigned = pageRows(harness).find((row) => row.id === ruleRowId("composer.sendBackground", "mod+alt+enter", "false"));
    expect(unassigned?.keybinding?.serverLabel).toBe("Unassigned");
    expect(unassigned?.description).toContain("no shortcut assigned");
    const sections = pageRows(harness).filter((row) => row.kind === "section").map((row) => row.label);
    expect(sections).toEqual(expect.arrayContaining(["Navigation", "Threads", "Composer", "Terminal", "Project scripts"]));
  });

  test("shows each command's terminal chord on its rows and lists commands with no server rule", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    expect(screenText(app)).toContain("Command Palette: Toggle");
    app.press("tab");
    const palette = pageRows(harness).find((row) => row.id === PALETTE);
    expect(palette?.keybinding?.terminalRow.terminal?.label).toBe("Ctrl+K");
    expect(pageRows(harness).some((row) => row.id === "keybinding.tui.settings.toggle")).toBe(true);
  });
});

describe("search (web KeybindingsSearchInput, filterKeybindingRows)", () => {
  test("typing in the search row filters the rows as web does, and Esc clears the query first", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    app.press("tab");
    highlight(app, harness, "keybindings:filter");
    app.press("enter");
    app.type("sidebar");
    const shown = pageRows(harness).filter((row) => row.kind === "keybinding").map((row) => row.keybinding?.command);
    expect(shown).toEqual(["sidebar.toggle"]);
    expect(screenText(app)).toContain("Sidebar: Toggle");
    expect(screenText(app)).not.toContain("Terminal: Toggle");

    app.press("escape");
    expect(pageRows(harness).filter((row) => row.kind === "keybinding").length).toBeGreaterThan(10);
    expect(screenText(app)).toContain("Settings / Keybindings");
  });

  test("a query that matches nothing says so", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    app.press("tab");
    highlight(app, harness, "keybindings:filter");
    app.press("enter");
    app.type("zzzzzz");
    expect(screenText(app)).toContain("No keybindings match your search.");
  });

  test("finds a rule by the key and the when clause it shows", () => {
    const harness = keybindingsHarness({ rules: [{ command: "thread.stop", key: "ctrl+alt+9", when: "someFutureVariable" }] });
    const app = openKeybindings(harness);
    app.press("tab");
    highlight(app, harness, "keybindings:filter");
    app.press("enter");
    app.type("alt+9");
    expect(pageRows(harness).filter((row) => row.kind === "keybinding").map((row) => row.keybinding?.command)).toEqual(["thread.stop"]);
    for (let index = 0; index < 5; index++) app.press("backspace");
    app.type("FutureVar");
    expect(pageRows(harness).filter((row) => row.kind === "keybinding").map((row) => row.keybinding?.command)).toEqual(["thread.stop"]);
  });
});

describe("row editor (web useKeybindingRowEditor)", () => {
  test("Enter opens a draft; nothing is written until Save, and Save replaces the rule with the typed key", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, PALETTE);
    app.press("enter");
    expect(screenText(app)).toContain("Edit keybinding · Command Palette: Toggle");
    eraseField(app, "mod+k");
    app.type(" mod+shift+k ");
    expect(savedInputs(harness)).toEqual([]);
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([
      {
        command: "commandPalette.toggle",
        key: " mod+shift+k ",
        when: "!terminalFocus",
        replace: { command: "commandPalette.toggle", key: "mod+k", when: "!terminalFocus" },
      },
    ]);
  });

  test("a pressed chord is recorded; Esc while recording puts the row's own key back and the dialog stays", () => {
    const harness = keybindingsHarness({ rules: [{ command: "commandPalette.toggle", key: "ctrl+x", when: "!terminalFocus" }] });
    const app = openKeybindings(harness);
    highlight(app, harness, CUSTOM_PALETTE);
    app.press("enter");
    clickText(app, "[Press shortcut]");
    expect(screenText(app)).toContain("Press the shortcut");
    app.press("ctrl+alt+j");
    expect(screenText(app)).toContain("mod+alt+j");
    clickText(app, "[Press shortcut]");
    app.press("escape");
    expect(screenText(app)).toContain("Edit keybinding");
    expect(screenText(app)).not.toContain("mod+alt+j");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([]);
    clickText(app, "[Press shortcut]");
    app.press("ctrl+alt+j");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([
      {
        command: "commandPalette.toggle",
        key: "mod+alt+j",
        when: "!terminalFocus",
        replace: { command: "commandPalette.toggle", key: "ctrl+x", when: "!terminalFocus" },
      },
    ]);
  });

  test("Escape in the editor cancels without writing, and an unchanged draft cannot be saved", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, PALETTE);
    app.press("enter");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([]);
    app.press("enter");
    app.press("escape");
    expect(screenText(app)).toContain("Settings / Keybindings");
    expect(screenText(app)).not.toContain("Edit keybinding");
    expect(savedInputs(harness)).toEqual([]);
  });

  test("an empty key cannot be saved", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, PALETTE);
    app.press("enter");
    eraseField(app, "mod+k");
    app.press("enter");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([]);
  });

  test("a key that conflicts shows web's warning with the command labels", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, PALETTE);
    app.press("enter");
    eraseField(app, "mod+k");
    app.type("mod+b");
    expect(screenText(app)).toContain("Conflicts with Sidebar: Toggle.");
    expect(screenText(app)).toContain("The most recent matching binding wins");
  });

  test("a failed save keeps the editor open and shows the notice", () => {
    const harness = keybindingsHarness({ saveResult: false });
    const app = openKeybindings(harness);
    highlight(app, harness, PALETTE);
    app.press("enter");
    app.type("1");
    harness.state = { ...harness.state, settingsNotice: { level: "error", title: "Unable to save keybinding", description: "rpc failed" } };
    clickText(app, "[Save]");
    expect(screenText(app)).toContain("Unable to save keybinding: rpc failed");
    expect(screenText(app)).toContain("Edit keybinding");
  });

  test("giving an unassigned row a shortcut restores its default condition (web browser test)", () => {
    const harness = keybindingsHarness({ rules: [{ command: "composer.sendBackground", key: "mod+alt+enter", when: "false" }] });
    const app = openKeybindings(harness);
    highlight(app, harness, ruleRowId("composer.sendBackground", "mod+alt+enter", "false"));
    app.press("enter");
    clickText(app, "[Press shortcut]");
    app.press("ctrl+alt+j");
    expect(screenText(app)).toContain("[composerFocus && draftThreadRoute]");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([
      {
        command: "composer.sendBackground",
        key: "mod+alt+j",
        when: "composerFocus && draftThreadRoute",
        replace: { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
      },
    ]);
  });
});

describe("when clause editor (web WhenExpressionBuilder)", () => {
  function openWhen(rules: Parameters<typeof keybindingsHarness>[0] = {}, rowId = PALETTE, when = "!terminalFocus") {
    const harness = keybindingsHarness(rules);
    const app = openKeybindings(harness);
    highlight(app, harness, rowId);
    app.press("enter");
    clickText(app, `[${when}]`);
    return { harness, app };
  }

  test("opens from the row's When button and shows the clause as text and as a tree", () => {
    const { app } = openWhen();
    const screen = screenText(app);
    expect(screen).toContain("When");
    expect(screen).toContain("!terminalFocus");
    expect(screen).toContain("[✓ Not]");
    expect(screen).toContain("[− Clear all conditions]");
  });

  test("a typed expression updates the draft; an invalid one shows web's error and freezes the tree", () => {
    const { harness, app } = openWhen();
    for (let index = 0; index < 14; index++) app.press("backspace");
    app.type("composerFocus &&");
    expect(screenText(app)).toContain("Use variables with !, &&, ||, and parentheses.");
    expect(screenText(app)).toContain("Fix the expression above to continue editing visually.");
    app.type(" turnRunning");
    expect(screenText(app)).not.toContain("Use variables with");
    app.press("escape");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([
      {
        command: "commandPalette.toggle",
        key: "mod+k",
        when: "composerFocus && turnRunning",
        replace: { command: "commandPalette.toggle", key: "mod+k", when: "!terminalFocus" },
      },
    ]);
  });

  test("closing on an expression it could not parse keeps the last valid clause", () => {
    const { harness, app } = openWhen();
    for (let index = 0; index < 14; index++) app.press("backspace");
    app.type("terminalFocus");
    app.type(" &&");
    app.press("escape");
    expect(screenText(app)).toContain("[terminalFocus]");
    clickText(app, "[Save]");
    expect(savedInputs(harness)[0]).toMatchObject({ when: "terminalFocus" });
  });

  test("Not, the variable select, Condition, Group, the operator select and remove edit the tree", () => {
    const { harness, app } = openWhen(
      { rules: [{ command: "commandPalette.toggle", key: "mod+k", when: "terminalFocus && composerEmpty" }] },
      ruleRowId("commandPalette.toggle", "mod+k", "terminalFocus && composerEmpty"),
      "terminalFocus && composerEmpty",
    );
    // The group: operator, + Condition, + Group, then its two conditions.
    expect(screenText(app)).toContain("‹ and ›");
    clickText(app, "‹ and ›");
    expect(screenText(app)).toContain("‹ or ›");
    expect(screenText(app)).toContain("terminalFocus || composerEmpty");
    // A new condition has no variable until one is picked, and leaves the expression as it was.
    clickText(app, "[+ Condition]", "‹ or ›");
    expect(screenText(app)).toContain("‹ — ›");
    expect(screenText(app)).not.toContain("(terminalFocus || composerEmpty)");
    clickText(app, "‹ — ›");
    expect(screenText(app)).toContain("(terminalFocus || composerEmpty) || terminalFocus");
    clickText(app, "[+ Group]", "‹ or ›");
    expect(screenText(app)).toContain("‹ and ›");
    const notButtons = app.screen().filter((line) => line.includes("[  Not]"));
    expect(notButtons.length).toBeGreaterThan(0);
    clickText(app, "[  Not]");
    expect(screenText(app)).toContain("!terminalFocus");
    app.press("escape");
    clickText(app, "[Save]");
    expect((savedInputs(harness)[0] as { when: string }).when).toBe(
      "((!terminalFocus || composerEmpty) || terminalFocus) || (terminalFocus && !terminalFocus)",
    );
  });

  test("a condition's variable can be chosen from the known variables and removed", () => {
    const { app } = openWhen();
    clickText(app, "‹ terminalFocus ›");
    expect(screenText(app)).toContain("‹ terminalOpen ›");
    expect(screenText(app)).toContain("!terminalOpen");
    clickText(app, "[− Clear all conditions]");
    expect(screenText(app)).toContain("Always: no conditions.");
  });

  test("an unknown variable is warned about", () => {
    const { app } = openWhen(
      { rules: [{ command: "commandPalette.toggle", key: "mod+k", when: "someFutureVariable" }] },
      ruleRowId("commandPalette.toggle", "mod+k", "someFutureVariable"),
      "someFutureVariable",
    );
    expect(screenText(app)).toContain("Unknown condition: someFutureVariable");
    expect(screenText(app)).toContain("T3 Code does not recognize this condition yet");
  });

  test("Condition and Group start a clause from Always", () => {
    const { app } = openWhen();
    clickText(app, "[− Clear all conditions]");
    clickText(app, "[+ Condition]");
    expect(screenText(app)).toContain("‹ — ›");
    expect(screenText(app)).toContain("Always");
    clickText(app, "‹ — ›");
    expect(screenText(app)).toContain("‹ terminalFocus ›");
    clickText(app, "[− Clear all conditions]");
    clickText(app, "[+ Group]");
    expect(screenText(app)).toContain("terminalFocus || !terminalFocus");
  });
});

describe("row menu (web KeybindingRowMenu)", () => {
  test("Reset to default upserts the default key and when over the custom rule", () => {
    const harness = keybindingsHarness({ rules: [{ command: "commandPalette.toggle", key: "ctrl+x", when: "!terminalFocus" }] });
    const app = openKeybindings(harness);
    highlight(app, harness, CUSTOM_PALETTE);
    expect(screenText(app)).toContain("[Reset]");
    clickText(app, "[Reset]");
    expect(savedInputs(harness)).toEqual([
      {
        command: "commandPalette.toggle",
        key: "mod+k",
        when: "!terminalFocus",
        replace: { command: "commandPalette.toggle", key: "ctrl+x", when: "!terminalFocus" },
      },
    ]);
    expect(harness.calls.some((call) => call[0] === "keybindings.remove")).toBe(false);
  });

  test("Unassign upserts when false over the default; Remove deletes a custom rule", () => {
    const harness = keybindingsHarness({ rules: [{ command: "thread.stop", key: "mod+." }] });
    const app = openKeybindings(harness);
    highlight(app, harness, ruleRowId("sidebar.toggle", "mod+b"));
    app.press("u");
    expect(savedInputs(harness)).toEqual([
      { command: "sidebar.toggle", key: "mod+b", when: "false", replace: { command: "sidebar.toggle", key: "mod+b" } },
    ]);
    highlight(app, harness, ruleRowId("thread.stop", "mod+."));
    expect(screenText(app)).toContain("[Remove]");
    clickText(app, "[Remove]");
    expect(harness.calls.filter((call) => call[0] === "keybindings.remove")).toEqual([
      ["keybindings.remove", { command: "thread.stop", key: "mod+.", when: "" }],
    ]);
  });

  test("a command whose save is in flight has no row menu", () => {
    const harness = keybindingsHarness({ rules: [{ command: "commandPalette.toggle", key: "ctrl+x", when: "!terminalFocus" }], state: { keybindingsSaving: "commandPalette.toggle" } });
    const app = openKeybindings(harness);
    app.press("tab");
    const view = pageRows(harness).find((row) => row.id === CUSTOM_PALETTE)?.keybinding;
    expect(view?.reset).toBeUndefined();
    expect(view?.remove).toBeUndefined();
    expect(view?.edit).toBeDefined();
    const other = pageRows(harness).find((row) => row.id === ruleRowId("sidebar.toggle", "mod+b"))?.keybinding;
    expect(other?.unassign).toBeDefined();
  });

  test("a default row offers Unassign but neither Reset nor Remove", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, ruleRowId("sidebar.toggle", "mod+b"));
    const menu = pageRows(harness).find((row) => row.id === ruleRowId("sidebar.toggle", "mod+b"))?.keybinding;
    expect(menu?.reset).toBeUndefined();
    expect(menu?.remove).toBeUndefined();
    expect(menu?.unassign).toBeDefined();
  });
});

describe("Add keybinding (web NewKeybindingSettingsRow)", () => {
  test("picks a command from a searchable list, takes a key and when, and saves without replace", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, "keybindings:action:add");
    app.press("enter");
    expect(screenText(app)).toContain("New keybinding · Choose a command");
    app.type("regenerate");
    expect(screenText(app)).toContain("Thread: Regenerate Title");
    expect(screenText(app)).not.toContain("Sidebar: Toggle");
    app.press("enter");
    expect(screenText(app)).toContain("New keybinding");
    expect(screenText(app)).toContain("[Thread: Regenerate Title]");
    app.type(" mod+shift+r ");
    clickText(app, "[Always]");
    clickText(app, "[+ Condition]");
    clickText(app, "‹ — ›");
    app.press("escape");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([{ command: "thread.regenerateTitle", key: " mod+shift+r ", when: "terminalFocus" }]);
  });

  test("the command list shows each command's current chords with their condition", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, "keybindings:action:add");
    app.press("enter");
    app.type("palette");
    expect(screenText(app)).toContain("Command Palette: Toggle  Ctrl+K (!terminalFocus)");
  });

  test("Save needs a command and a key; Cancel and Esc write nothing", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    highlight(app, harness, "keybindings:action:add");
    app.press("enter");
    app.press("escape");
    expect(screenText(app)).toContain("Settings / Keybindings");
    app.press("enter");
    app.type("thread.stop");
    app.press("enter");
    clickText(app, "[Save]");
    expect(savedInputs(harness)).toEqual([]);
    app.type("mod+shift+x");
    clickText(app, "[Cancel]");
    expect(savedInputs(harness)).toEqual([]);
    expect(screenText(app)).toContain("Settings / Keybindings");
  });

  test("a saved new binding closes the editor; a failed one keeps it open with the draft", async () => {
    const ok = keybindingsHarness();
    const app = openKeybindings(ok);
    highlight(app, ok, "keybindings:action:add");
    app.press("enter");
    app.type("thread.stop");
    app.press("enter");
    app.type("mod+shift+x");
    clickText(app, "[Save]");
    await new Promise((resolve) => setTimeout(resolve, 0));
    app.settle();
    expect(savedInputs(ok)).toEqual([{ command: "thread.stop", key: "mod+shift+x" }]);
    expect(screenText(app)).toContain("Settings / Keybindings");
    expect(screenText(app)).not.toContain("New keybinding");

    const failing = keybindingsHarness({ saveResult: false });
    const failingApp = openKeybindings(failing);
    highlight(failingApp, failing, "keybindings:action:add");
    failingApp.press("enter");
    failingApp.type("thread.stop");
    failingApp.press("enter");
    failingApp.type("mod+shift+x");
    clickText(failingApp, "[Save]");
    await new Promise((resolve) => setTimeout(resolve, 0));
    failingApp.settle();
    expect(screenText(failingApp)).toContain("New keybinding");
    expect(screenText(failingApp)).toContain("mod+shift+x");
  });
});

describe("read-only page (web canWriteSettings)", () => {
  test("without settings:write the page says so and nothing opens an editor", () => {
    const harness = keybindingsHarness({ environment: { settingsWriteAllowed: false } });
    const app = openKeybindings(harness);
    expect(screenText(app)).toContain("This connection can view keybindings but cannot change them.");
    app.press("tab");
    highlight(app, harness, PALETTE);
    app.press("enter");
    expect(screenText(app)).not.toContain("Edit keybinding");
    const add = pageRows(harness).find((row) => row.id === "keybindings:action:add");
    expect(add?.readOnly).toBe(true);
    const palette = pageRows(harness).find((row) => row.id === PALETTE)?.keybinding;
    expect(palette?.unassign).toBeUndefined();
  });

  test("with no connected environment it asks to connect", () => {
    const harness = keybindingsHarness({ state: { environments: [] } });
    const app = openKeybindings(harness);
    expect(screenText(app)).toContain("Connect an environment to change keybindings.");
  });
});

describe("keybindings file (web openKeybindingsFile, KeybindingsConfigWarning)", () => {
  test("Open keybindings.json runs the open-file command", () => {
    const harness = keybindingsHarness();
    const app = openKeybindings(harness);
    app.press("tab");
    highlight(app, harness, "keybindings:action:open-file");
    app.press("enter");
    expect(harness.calls.filter((call) => call[0] === "keybindings.openFile")).toHaveLength(1);
  });

  test("it is disabled without orchestration:operate", () => {
    const harness = keybindingsHarness({ environment: { orchestrationOperateAllowed: false } });
    openKeybindings(harness);
    const open = pageRows(harness).find((row) => row.id === "keybindings:action:open-file");
    expect(open?.readOnly).toBe(true);
  });

  test("an invalid keybindings file is reported on the page with the server's message", () => {
    const harness = keybindingsHarness({
      issues: [{ kind: "keybindings.invalid-entry", message: "Unexpected token in keybindings.json at line 3" }],
    });
    const app = openKeybindings(harness);
    expect(screenText(app)).toContain("Invalid keybindings configuration");
    expect(screenText(app)).toContain("Unexpected token in keybindings.json at line 3");
  });

  test("other config issues are not reported as keybinding problems", () => {
    const harness = keybindingsHarness({ issues: [{ kind: "settings.invalid", message: "bad settings" }] });
    const app = openKeybindings(harness);
    expect(screenText(app)).not.toContain("Invalid keybindings configuration");
  });
});
