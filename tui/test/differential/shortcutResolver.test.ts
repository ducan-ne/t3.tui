/** The shortcut resolver, compared with web's `resolveShortcutCommand` (t3/apps/web/src/keybindings.ts). */
import { describe, expect, test } from "bun:test";

import { resolveShortcutCommand } from "../../src/composer/keybindings.ts";
import { T3Shared, type KeybindingCommand, type ResolvedKeybindingsConfig } from "../../src/t3-bridge/index.ts";
import { importWebLogic, registerWebUiStubs } from "./webLogic.ts";

// Web's shortcut modules import `lib/ownerWindow`, which creates a React context; this workspace has no react.
registerWebUiStubs();

const web = await importWebLogic<{
  resolveShortcutCommand: (event: unknown, keybindings: ResolvedKeybindingsConfig, options?: unknown) => KeybindingCommand | null;
}>("keybindings.ts");
const { compileResolvedKeybindingsConfig, mergeWithDefaultKeybindings } = T3Shared.Keybindings;

const PLATFORMS = ["MacIntel", "Linux x86_64", "Win32"];

const customRules = [
  { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
  { command: "chat.new", key: "mod+shift+o" },
  { command: "chat.new", key: "ctrl+k", when: "!terminalFocus" },
  { command: "commandPalette.toggle", key: "mod+k", when: "terminalFocus || !isMac" },
  { command: "sidebar.toggle", key: "mod+b", when: "!editableFocus" },
  { command: "diff.toggle", key: "mod+b", when: "editableFocus && composerFocus" },
  { command: "script.build.run", key: "mod+shift+u", when: "someFutureVariable && !terminalFocus" },
  { command: "thread.stop", key: "mod+." },
  { command: "terminal.toggle", key: "mod+j", when: "true" },
  { command: "composer.sendAndNextThread", key: "mod+enter" },
  { command: "composer.sendAlternate", key: "mod+shift+enter", when: "composerFocus && turnRunning" },
];

const configs: ReadonlyArray<[string, ResolvedKeybindingsConfig]> = [
  ["defaults only", mergeWithDefaultKeybindings([])],
  ["custom rules over defaults", mergeWithDefaultKeybindings(compileResolvedKeybindingsConfig(customRules as never))],
  ["custom rules alone", compileResolvedKeybindingsConfig(customRules as never)],
];

const KEYS = ["b", "k", "o", "j", "n", "f", "1", ".", "Enter", "Escape", "ArrowLeft", "i̇", "İ", "I", "∆"];
const MODIFIERS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const;

const events = KEYS.flatMap((key) =>
  MODIFIERS.map((bits) => ({
    key,
    metaKey: (bits & 1) !== 0,
    ctrlKey: (bits & 2) !== 0,
    shiftKey: (bits & 4) !== 0,
    altKey: (bits & 8) !== 0,
    type: "keydown",
  })),
);

const contexts = [
  { isWeb: true, isDesktop: false },
  { isWeb: true, isDesktop: false, editableFocus: true },
  { isWeb: true, isDesktop: false, editableFocus: true, composerFocus: true, turnRunning: true },
  { isWeb: true, isDesktop: false, terminalFocus: true, terminalOpen: true },
  { isWeb: true, isDesktop: false, composerFocus: true, composerRequiresModifier: true, draftThreadRoute: true },
  { isWeb: true, isDesktop: false, modelPickerOpen: true, usagePageOpen: true },
];

const matchers: ReadonlyArray<[string, ((command: KeybindingCommand) => boolean) | undefined]> = [
  ["unfiltered", undefined],
  ["only sidebar.toggle", (command) => command === "sidebar.toggle"],
  ["only the send variants", (command) => command.startsWith("composer.send")],
  ["nothing handled", () => false],
];

/** Resolves with both implementations and returns what each returned and how often it read the context. */
function resolveBoth(
  event: (typeof events)[number],
  keybindings: ResolvedKeybindingsConfig,
  platform: string,
  context: (typeof contexts)[number],
  matchCommand: ((command: KeybindingCommand) => boolean) | undefined,
  mode: "context" | "readContext",
) {
  const run = (resolve: typeof resolveShortcutCommand | typeof web.resolveShortcutCommand) => {
    let reads = 0;
    const base = { platform, keyboardLayoutMap: undefined, ...(matchCommand ? { matchCommand } : {}) };
    const options =
      mode === "context"
        ? { ...base, context }
        : {
            ...base,
            readContext: () => {
              reads += 1;
              return context;
            },
          };
    return { command: resolve({ ...event }, keybindings, options as never), reads };
  };
  return { tui: run(resolveShortcutCommand), web: run(web.resolveShortcutCommand) };
}

describe("resolveShortcutCommand (web keybindings.ts)", () => {
  test("resolves every key, config, platform, context and matchCommand filter like web", () => {
    let compared = 0;
    for (const [name, keybindings] of configs) {
      for (const platform of PLATFORMS) {
        for (const [filterName, matchCommand] of matchers) {
          for (const context of contexts) {
            for (const event of events) {
              const { tui, web: theirs } = resolveBoth(event, keybindings, platform, context, matchCommand, "context");
              const label = JSON.stringify({ name, platform, filterName, context, event });
              expect([label, tui.command]).toEqual([label, theirs.command]);
              compared += 1;
            }
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(50_000);
  });

  test("reads the lazy context the same number of times as web: never when no handled binding matches", () => {
    let matched = 0;
    for (const [name, keybindings] of configs) {
      for (const platform of PLATFORMS) {
        for (const [filterName, matchCommand] of matchers) {
          for (const event of events) {
            const { tui, web: theirs } = resolveBoth(event, keybindings, platform, contexts[2]!, matchCommand, "readContext");
            const label = JSON.stringify({ name, platform, filterName, event });
            expect([label, tui]).toEqual([label, theirs]);
            if (theirs.reads > 0) matched += 1;
            if (filterName === "nothing handled") expect(tui.reads).toBe(0);
          }
        }
      }
    }
    expect(matched).toBeGreaterThan(0);
  });

  test("a binding the caller does not handle blocks the dotted-I fallback, as on web", () => {
    const keybindings = compileResolvedKeybindingsConfig([
      { command: "chat.new", key: "mod+i" },
      { command: "sidebar.toggle", key: "mod+i", when: "false" },
    ] as never);
    const event = { key: "i̇", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, type: "keydown" };
    for (const matchCommand of [undefined, (command: KeybindingCommand) => command === "chat.new", (command: KeybindingCommand) => command === "thread.stop"]) {
      const options = { platform: "Linux x86_64", ...(matchCommand ? { matchCommand } : {}) };
      expect(resolveShortcutCommand(event, keybindings, options)).toBe(web.resolveShortcutCommand(event, keybindings, options));
    }
  });
});

describe("symbol keys (web keybindings.ts)", () => {
  test("ranks the typed symbol, then the bracket a Shift-typed brace stands for, like web", () => {
    // A later binding would win on position alone, so each order is listed both ways.
    const rules = [
      { command: "chat.new", key: "mod+shift+[" },
      { command: "sidebar.toggle", key: "mod+shift+]" },
      { command: "diff.toggle", key: "mod+[" },
      { command: "chat.newLocal", key: "mod+]" },
      { command: "thread.stop", key: "mod+shift+{" },
    ];
    const events = ["[", "]", "{", "}"].flatMap((key) =>
      [undefined, "BracketLeft", "BracketRight"].flatMap((code) =>
        [false, true].map((shiftKey) => ({ key, ...(code === undefined ? {} : { code }), metaKey: false, ctrlKey: true, shiftKey, altKey: false, type: "keydown" })),
      ),
    );
    let resolved = 0;
    for (const ordered of [rules, [...rules].reverse()]) {
      const keybindings = compileResolvedKeybindingsConfig(ordered as never);
      for (const event of events) {
        const theirs = web.resolveShortcutCommand(event, keybindings, { platform: "Linux x86_64" });
        expect([event, resolveShortcutCommand(event, keybindings, { platform: "Linux x86_64" })]).toEqual([event, theirs]);
        if (theirs !== null) resolved += 1;
      }
    }
    expect(resolved).toBeGreaterThan(0);
  });
});
