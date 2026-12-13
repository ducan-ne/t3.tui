/**
 * Project action helpers, compared with web's `projectScripts.ts`, `lib/projectScriptKeybindings.ts` and
 * `lib/projectScriptTerminal.ts` on the same inputs.
 */
import { describe, expect, test } from "bun:test";

import {
  buildProjectScript,
  commandForProjectScript,
  decodeProjectScriptKeybindingRule,
  findReusableProjectScriptTerminal,
  keybindingValueForCommand,
  nextProjectScriptId,
  primaryProjectScript,
  projectScriptIdFromCommand,
  projectScriptIdsInEnvironment,
  releaseClaimedRoles,
} from "../../src/state/projectScripts.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<{
  buildProjectScript(id: string, input: any): unknown;
  releaseClaimedRoles(script: any, saved: any): unknown;
  commandForProjectScript(id: string): unknown;
  projectScriptIdFromCommand(command: string): unknown;
  projectScriptIdsInEnvironment(settings: any, projects: any): unknown;
  nextProjectScriptId(name: string, ids: Iterable<string>): unknown;
  primaryProjectScript(scripts: readonly any[]): unknown;
}>("projectScripts.ts");
const webKeybindings = await importWebLogic<{
  decodeProjectScriptKeybindingRule(input: any): unknown;
  keybindingValueForCommand(keybindings: any, command: any): unknown;
}>("lib/projectScriptKeybindings.ts");
const webTerminal = await importWebLogic<{ findReusableProjectScriptTerminal(input: any): unknown }>("lib/projectScriptTerminal.ts");

/** What a call returns, or the message it throws, so both sides can be compared. */
function outcome(run: () => unknown): unknown {
  try {
    return { value: run() };
  } catch (error) {
    return { thrown: error instanceof Error ? error.message : String(error) };
  }
}

const baseInput = {
  name: "Test",
  command: "bun test",
  icon: "test",
  runOnWorktreeCreate: false,
  waitForSetup: false,
  runOnSettle: false,
  stopOnSettle: false,
  previewUrl: null,
  autoOpenPreview: false,
};

describe("buildProjectScript and releaseClaimedRoles (projectScripts.ts)", () => {
  const inputs = [
    baseInput,
    { ...baseInput, runOnWorktreeCreate: true },
    { ...baseInput, runOnWorktreeCreate: true, waitForSetup: true },
    { ...baseInput, runOnWorktreeCreate: false, waitForSetup: true },
    { ...baseInput, runOnSettle: true, stopOnSettle: true },
    { ...baseInput, previewUrl: "http://localhost:5173", autoOpenPreview: true },
    { ...baseInput, previewUrl: "http://localhost:5173", autoOpenPreview: false },
  ];
  test("builds the same script for every combination of switches", () => {
    for (const input of inputs) expect(buildProjectScript("test", input as never)).toEqual(web.buildProjectScript("test", input) as never);
  });

  test("releases a setup or settle role another action held", () => {
    const holder = { id: "setup", name: "Setup", command: "bun i", icon: "configure", runOnWorktreeCreate: true, runOnSettle: true };
    for (const saved of inputs) expect(releaseClaimedRoles(holder as never, saved as never)).toEqual(web.releaseClaimedRoles(holder, saved) as never);
  });
});

describe("ids (projectScripts.ts)", () => {
  test("nextProjectScriptId slugifies, suffixes taken ids and keeps within the id limit", () => {
    const cases: Array<[string, string[]]> = [
      ["Test", []],
      ["Test", ["test"]],
      ["Test", ["test", "test-2", "test-3"]],
      ["  Build & Deploy!  ", []],
      ["!!!", []],
      ["a very long action name that overflows the limit", []],
      ["a very long action name that overflows the limit", ["a-very-long-action-name-t"]],
      ["Ünïcode", []],
    ];
    for (const [name, taken] of cases) expect(nextProjectScriptId(name, taken)).toEqual(web.nextProjectScriptId(name, taken) as never);
  });

  test("commandForProjectScript and projectScriptIdFromCommand agree on valid and invalid ids", () => {
    for (const id of ["test", "a-b", "x".repeat(24), "x".repeat(25), "", "with space", "ok.dot"]) {
      expect(commandForProjectScript(id)).toEqual(web.commandForProjectScript(id) as never);
    }
    for (const command of ["script.test.run", " script.test.run ", "script..run", "script.test", "chat.new", "script.x.run.run", `script.${"x".repeat(25)}.run`]) {
      expect(projectScriptIdFromCommand(command)).toEqual(web.projectScriptIdFromCommand(command) as never);
    }
  });

  test("projectScriptIdsInEnvironment lists defaults, every override and every project's resolved actions", () => {
    const script = (id: string) => ({ id, name: id, command: id, icon: "play", runOnWorktreeCreate: false });
    const settings = {
      ...DEFAULT_SERVER_SETTINGS,
      defaultProjectScripts: [script("default")],
      projectSettingsOverrides: { p1: { defaultProjectScripts: [script("override")] }, p2: {} },
    };
    const projects = [{ id: "p1", scripts: [script("own-1")] }, { id: "p2", scripts: [script("own-2")] }];
    expect(projectScriptIdsInEnvironment(settings as never, projects as never)).toEqual(web.projectScriptIdsInEnvironment(settings, projects) as never);
  });

  test("primaryProjectScript prefers an action with no setup or settle role", () => {
    const script = (id: string, extra: object = {}) => ({ id, name: id, command: id, icon: "play", runOnWorktreeCreate: false, ...extra });
    for (const scripts of [
      [],
      [script("a")],
      [script("a", { runOnWorktreeCreate: true }), script("b")],
      [script("a", { runOnSettle: true }), script("b", { runOnWorktreeCreate: true })],
      [script("a", { runOnSettle: true })],
    ]) {
      expect(primaryProjectScript(scripts as never)).toEqual(web.primaryProjectScript(scripts) as never);
    }
  });
});

describe("shortcut rules (lib/projectScriptKeybindings.ts)", () => {
  test("decodeProjectScriptKeybindingRule accepts what web accepts and throws what web throws", () => {
    const command = commandForProjectScript("test");
    for (const keybinding of ["mod+shift+t", " mod+k ", "", "   ", null, undefined, "not a key!!", "mod+", "ctrl+alt+f5"]) {
      expect(outcome(() => decodeProjectScriptKeybindingRule({ keybinding, command }))).toEqual(
        outcome(() => webKeybindings.decodeProjectScriptKeybindingRule({ keybinding, command })) as never,
      );
    }
    expect(outcome(() => decodeProjectScriptKeybindingRule({ keybinding: "mod+k", command: null }))).toEqual(
      outcome(() => webKeybindings.decodeProjectScriptKeybindingRule({ keybinding: "mod+k", command: null })) as never,
    );
  });

  test("keybindingValueForCommand reads the last rule without a when clause as a key string", () => {
    const shortcut = (key: string, flags: object = {}) => ({ key, modKey: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...flags });
    const command = "script.test.run";
    const keybindings = [
      { command, shortcut: shortcut("t", { modKey: true, shiftKey: true }) },
      { command: "chat.new", shortcut: shortcut("n", { modKey: true }) },
      { command, shortcut: shortcut(" ", { ctrlKey: true, altKey: true }), whenAst: { type: "identifier", name: "x" } },
      { command, shortcut: shortcut("escape", { metaKey: true }) },
    ];
    for (const list of [keybindings, keybindings.slice(0, 3), keybindings.slice(0, 1), []]) {
      expect(keybindingValueForCommand(list as never, command)).toEqual(webKeybindings.keybindingValueForCommand(list, command) as never);
    }
    expect(keybindingValueForCommand(keybindings as never, null)).toEqual(webKeybindings.keybindingValueForCommand(keybindings, null) as never);
  });
});

describe("findReusableProjectScriptTerminal (lib/projectScriptTerminal.ts)", () => {
  test("picks the active idle drawer terminal, else the first, and skips panel, running, closing and script shells", () => {
    const base = { drawerTerminalIds: ["term-1", "term-2", "term-3", "setup-abc"], activeTerminalId: "term-2", panelTerminalIds: new Set<string>(), runningTerminalIds: [], closingTerminalIds: [] };
    const variants = [
      base,
      { ...base, activeTerminalId: "term-9" },
      { ...base, runningTerminalIds: ["term-2"] },
      { ...base, runningTerminalIds: ["term-2"], closingTerminalIds: ["term-1"] },
      { ...base, panelTerminalIds: new Set(["term-2", "term-1"]) },
      { ...base, drawerTerminalIds: ["setup-abc"] },
      { ...base, drawerTerminalIds: [] },
      { ...base, drawerTerminalIds: ["term-3-8d9d9b6e-1111-4222-8333-444455556666"], activeTerminalId: "term-3-8d9d9b6e-1111-4222-8333-444455556666" },
    ];
    for (const input of variants) expect(findReusableProjectScriptTerminal(input)).toEqual(webTerminal.findReusableProjectScriptTerminal(input) as never);
  });
});
