/** The Keybindings page's pure rules, compared with the web module they are ported from. */
import { describe, expect, test } from "bun:test";
import type { Key } from "tui";

import { STATIC_KEYBINDING_COMMANDS, T3Shared, type ClientSettings, type KeybindingCommand, type ResolvedKeybindingsConfig } from "../../src/t3-bridge/index.ts";
import * as tui from "../../src/state/keybindingsSettings.ts";
import { shortcutEventFromTuiKey } from "../../src/composer/keybindings.ts";
import { shortcutInputFromKey, whenAstToExpression } from "../../src/platform/keybindings.ts";
import { importWebLogic, registerWebUiStubs } from "./webLogic.ts";

// Web's shortcut modules import `lib/ownerWindow`, which creates a React context; this workspace has no react.
registerWebUiStubs();

const web = await importWebLogic<any>("components/settings/KeybindingsSettings.logic.ts");
const { compileResolvedKeybindingsConfig, mergeWithDefaultKeybindings, DEFAULT_RESOLVED_KEYBINDINGS } = T3Shared.Keybindings;

const PLATFORMS = ["MacIntel", "Linux x86_64", "Win32"];
const SEND_SHORTCUTS: ClientSettings["sendShortcut"][] = ["enter", "mod-enter", "mod-enter-multiline"];

const customRules = [
  { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
  { command: "chat.new", key: "mod+shift+o" },
  { command: "chat.new", key: "ctrl+k", when: "!terminalFocus" },
  { command: "commandPalette.toggle", key: "mod+k", when: "terminalFocus || !isMac" },
  { command: "sidebar.toggle", key: "mod+b", when: "false" },
  { command: "sidebar.toggle", key: "ctrl+alt+b" },
  { command: "script.build.run", key: "mod+shift+u", when: "someFutureVariable && !terminalFocus" },
  { command: "thread.stop", key: "mod+." },
  { command: "terminal.toggle", key: "mod+j", when: "true" },
];

const configs: ReadonlyArray<[string, ResolvedKeybindingsConfig]> = [
  ["defaults only", mergeWithDefaultKeybindings([])],
  ["custom rules", mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(customRules as never))],
  ["only the unassigned default", compileResolvedKeybindingsConfig([{ command: "composer.sendBackground", key: "mod+alt+enter", when: "false" }] as never)],
  ["a rule alone", compileResolvedKeybindingsConfig([{ command: "chat.new", key: "mod+shift+o" }, { command: "commandPalette.toggle", key: "mod+k" }] as never)],
];

const pair = (platform: string, sendShortcut: ClientSettings["sendShortcut"], keybindings: ResolvedKeybindingsConfig) => ({
  tui: tui.buildKeybindingRows(keybindings, platform, sendShortcut),
  web: web.buildKeybindingRows(keybindings, platform, sendShortcut) as readonly tui.KeybindingRow[],
});

describe("buildKeybindingRows (web KeybindingsSettings.logic.ts)", () => {
  test("builds the same rows as web for every config, platform and send shortcut", () => {
    for (const [name, keybindings] of configs) {
      for (const platform of PLATFORMS) {
        for (const sendShortcut of SEND_SHORTCUTS) {
          const { tui: ours, web: theirs } = pair(platform, sendShortcut, keybindings);
          expect([name, platform, sendShortcut, ours]).toEqual([name, platform, sendShortcut, theirs]);
        }
      }
    }
  });

  test("keeps a row per rule, with Default, Custom and Project sources and unassigned defaults", () => {
    const rows = tui.buildKeybindingRows(configs[1]![1], "Linux x86_64");
    expect(rows.filter((row) => row.command === "chat.new").map((row) => [row.key, row.source])).toEqual(
      web.buildKeybindingRows(configs[1]![1], "Linux x86_64").filter((row: tui.KeybindingRow) => row.command === "chat.new").map((row: tui.KeybindingRow) => [row.key, row.source]),
    );
    expect(rows.find((row) => row.command === "script.build.run")?.source).toBe("Project");
    expect(rows.find((row) => row.command === "sidebar.toggle" && row.when === "false")?.isUnassigned).toBe(true);
  });
});

describe("grouping, search, labels and conflicts (web KeybindingsSettings.logic.ts)", () => {
  const platform = "Linux x86_64";
  const rows = tui.buildKeybindingRows(configs[1]![1], platform);

  test("groups rows as web does", () => {
    const ours = tui.groupKeybindingRows(rows).map((group) => [group.id, group.title, group.rows.map((row) => row.id)]);
    const theirs = web.groupKeybindingRows(rows).map((group: { id: string; title: string; rows: tui.KeybindingRow[] }) => [group.id, group.title, group.rows.map((row) => row.id)]);
    expect(ours).toEqual(theirs);
  });

  test("filters rows by command, label, key, platform label, when and source as web does", () => {
    const queries = ["", "  ", "sidebar", "Sidebar: Toggle", "ctrl+k", "Ctrl+K", "mod+shift+o", "terminalFocus", "false", "Custom", "project", "default", "zzz", "run script", "creer", "ALT+B"];
    for (const query of queries) {
      expect([query, tui.filterKeybindingRows(rows, query, platform).map((row) => row.id)]).toEqual([
        query,
        web.filterKeybindingRows(rows, query, undefined, platform).map((row: tui.KeybindingRow) => row.id),
      ]);
    }
  });

  test("labels every command as web does", () => {
    const commands = [
      ...STATIC_KEYBINDING_COMMANDS,
      ...rows.map((row) => row.command),
      "script.my-build_tool.run",
      "script.docs.run",
      "custom.someNewCommand",
      "plain",
    ] as KeybindingCommand[];
    for (const command of commands) expect([command, tui.commandLabel(command)]).toEqual([command, web.commandLabel(command)]);
  });

  test("matches command queries and lists command options as web does", () => {
    for (const query of ["", "toggle", "Thread: Jump", "sidebar.toggle", "nothing"]) {
      for (const command of STATIC_KEYBINDING_COMMANDS) {
        expect([query, command, tui.commandMatchesQuery(command, query)]).toEqual([query, command, web.commandMatchesQuery(command, query)]);
      }
    }
    for (const [, keybindings] of configs) {
      expect(tui.buildKeybindingCommandOptions(keybindings)).toEqual(web.buildKeybindingCommandOptions(keybindings));
    }
  });

  test("lists conflicts as web does for drafted keys and conditions", () => {
    const drafts = [
      { key: "mod+k", when: "" },
      { key: "ctrl+k", when: "!terminalFocus" },
      { key: "mod+b", when: "terminalFocus" },
      { key: "mod+b", when: "false" },
      { key: "  ", when: "" },
      { key: "not a chord ++", when: "" },
      { key: "mod+shift+o", when: "true" },
      { key: "mod+d", when: "terminalFocus" },
    ];
    for (const platformName of PLATFORMS) {
      const platformRows = tui.buildKeybindingRows(configs[0]![1], platformName);
      for (const draft of drafts) {
        for (const rowId of [platformRows[0]!.id, "new"]) {
          const input = { rowId, ...draft };
          expect([platformName, input, tui.keybindingConflictLabels(platformRows, input, platformName)]).toEqual([
            platformName,
            input,
            web.keybindingConflictLabels(platformRows, input, platformName),
          ]);
        }
      }
    }
  });
});

describe("when clause rules (web KeybindingsSettings.logic.ts)", () => {
  test("parses and prints expressions as web does", () => {
    const expressions = ["", "   ", "terminalFocus", "!terminalFocus && composerFocus", "a || (b && !c)", "(a", "a &&", "&& a", "a b", "!(a || b) && c", "true", "false"];
    for (const expression of expressions) {
      const ours = tui.parseWhenExpressionDraft(expression);
      const theirs = web.parseWhenExpressionDraft(expression);
      expect([expression, ours]).toEqual([expression, theirs]);
      if (ours.ok) expect(whenAstToExpression(ours.value)).toBe(web.whenAstToExpression(theirs.value));
    }
  });

  test("reports unknown variables, variable options and the default variable as web does", () => {
    for (const expression of ["terminalFocus && mystery", "!a || !b", "composerFocus", ""]) {
      const node = tui.parseWhenExpressionDraft(expression);
      const theirs = web.parseWhenExpressionDraft(expression);
      expect(tui.unknownWhenVariables(node.ok ? node.value : undefined)).toEqual(web.unknownWhenVariables(theirs.ok ? theirs.value : undefined));
    }
    expect(tui.buildWhenVariableOptions()).toEqual(web.buildWhenVariableOptions());
    expect(tui.DEFAULT_WHEN_VARIABLE).toBe(web.DEFAULT_WHEN_VARIABLE);
    for (const variable of ["terminalFocus", "composerFocus", "mystery", "true"]) expect(tui.isKnownWhenVariable(variable)).toBe(web.isKnownWhenVariable(variable));
  });

  test("labels node removal as web does", () => {
    const nodes = ["a", "!a", "a && b", "!(a && b)", "!!a"].map((expression) => (web.parseWhenExpressionDraft(expression) as { value: never }).value);
    for (const node of nodes) {
      for (const depth of [0, 1, 2]) expect([depth, tui.whenNodeRemoveLabel(node, depth)]).toEqual([depth, web.whenNodeRemoveLabel(node, depth)]);
    }
  });

  test("web's default-binding set is the one the rows are built from", () => {
    expect(tui.buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS, "Linux x86_64").length).toBe(web.buildKeybindingRows(DEFAULT_RESOLVED_KEYBINDINGS, "Linux x86_64").length);
  });
});

describe("keybindingFromKeyboardEvent (web KeybindingsSettings.logic.ts)", () => {
  const press = (name: Key["name"], text: string, mods: Partial<Pick<Key, "ctrl" | "alt" | "shift">> = {}): Key => ({
    name,
    text,
    base: name === "char" ? (text === " " ? "space" : text.toLowerCase()) : name,
    event: "press",
    ctrl: mods.ctrl ?? false,
    alt: mods.alt ?? false,
    shift: mods.shift ?? false,
    alone: true,
  });
  const keys: Key[] = [
    press("char", "j", { ctrl: true, alt: true }),
    press("char", "k", { ctrl: true }),
    press("char", "J", { ctrl: true, shift: true }),
    press("char", "o", { alt: true }),
    press("char", "1", { ctrl: true }),
    press("char", "!", { ctrl: true, shift: true }),
    press("char", ".", { ctrl: true }),
    press("char", " ", { ctrl: true }),
    press("char", "∆", { alt: true }),
    press("char", "x"),
    press("enter", "", { ctrl: true }),
    press("newline", "", { shift: true }),
    press("tab", "", { shift: true }),
    press("escape", "", { ctrl: true }),
    press("backspace", "", { alt: true }),
    press("delete", ""),
    press("insert", "", { ctrl: true }),
    press("up", "", { ctrl: true, shift: true }),
    press("down", "", { alt: true }),
    press("left", ""),
    press("right", "", { ctrl: true }),
    press("home", ""),
    press("end", "", { shift: true }),
    press("pageup", "", { ctrl: true }),
    press("pagedown", ""),
    press("f5", "", { ctrl: true }),
    press("f12", ""),
    press("ctrl", "", { ctrl: true }),
    press("shift", "", { shift: true }),
    press("char", ""),
  ];

  test("records each pressed key as web records the shortcut event it matches as", () => {
    for (const platform of PLATFORMS) {
      for (const key of keys) {
        // The settings page records with the layout character, as KeybindingsSettings.tsx does.
        const event = shortcutEventFromTuiKey(key, { platform, treatCtrlAsModOnMac: true });
        expect([platform, key.name, key.text, shortcutInputFromKey(key, platform)]).toEqual([
          platform,
          key.name,
          key.text,
          web.keybindingFromKeyboardEvent(event, platform, { layoutCharacter: true }),
        ]);
      }
    }
    // Ctrl is the TUI's mod on every platform, so a pressed Ctrl chord is web's `mod` chord.
    expect(shortcutInputFromKey(press("char", "j", { ctrl: true, alt: true }), "MacIntel")).toBe("mod+alt+j");
    expect(shortcutInputFromKey(press("up", "", { ctrl: true }), "Linux x86_64")).toBe("mod+arrowup");
  });
});
