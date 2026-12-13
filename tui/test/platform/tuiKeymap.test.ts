import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Key } from "tui";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import {
  createKeybindingAwareGlobalHandler,
  effectiveTuiKeybindings,
  invokeTuiKeybindingCommand,
  resolveTuiKeybindingCommand,
  tuiCommandAvailability,
  tuiKeybindingContext,
} from "../../src/platform/keybindings.ts";
import {
  TUI_DEFAULT_KEYBINDING_RULES,
  reloadTuiKeymap,
  resetTuiKeybinding,
  setTuiKeybinding,
  tuiKeybindingsPath,
  tuiKeymapLayer,
} from "../../src/platform/tuiKeymap.ts";
import { shortcutTypeableInTerminal } from "../../src/platform/keybindingCommands.ts";
import { buildCommandPaletteActions } from "../../src/ui/modals.ts";
import { createParityHarness, mountParityApp } from "../parity/harness.ts";
import { createHarness } from "../ui/testUtils.ts";

function key(text: string, overrides: Partial<Key> = {}): Key {
  return { name: "char", text, base: text, event: "press", ctrl: true, alt: false, shift: false, alone: true, ...overrides };
}

let configDir = "";
let previousConfigDir: string | undefined;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "t3-tui-keymap-"));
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

describe("TUI keymap layer", () => {
  test("gives every command it covers a chord every terminal can type, and every non-typeable upstream chord a replacement", () => {
    const upstream = T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS;
    const compiled = tuiKeymapLayer();
    expect(compiled).toHaveLength(TUI_DEFAULT_KEYBINDING_RULES.length);
    const commands = new Set(compiled.map((rule) => String(rule.command)));
    for (const command of commands) {
      const typeable = (rules: readonly { readonly shortcut: Parameters<typeof shortcutTypeableInTerminal>[0] }[]) =>
        rules.some((rule) => shortcutTypeableInTerminal(rule.shortcut));
      const layerRules = compiled.filter((rule) => rule.command === command);
      const upstreamRules = upstream.filter((rule) => rule.command === command);
      expect([command, typeable(layerRules) || typeable(upstreamRules)]).toEqual([command, true]);
      if (!typeable(upstreamRules)) expect([command, typeable(layerRules)]).toEqual([command, true]);
    }
  });

  test("the TUI layer is written under the TUI config dir and never under userdata", () => {
    setTuiKeybinding({ key: "alt+x", command: "commandPalette.toggle", when: "!terminalFocus" });
    expect(tuiKeybindingsPath()).toBe(join(configDir, "keybindings.json"));
    expect(tuiKeybindingsPath()).not.toContain("userdata");
    expect(JSON.parse(readFileSync(tuiKeybindingsPath(), "utf8"))).toEqual([
      { key: "alt+x", command: "commandPalette.toggle", when: "!terminalFocus" },
    ]);
  });

  test("a user rule overrides the TUI default chord of its command, leaves upstream's rules and wins conflicts", () => {
    writeFileSync(
      join(configDir, "keybindings.json"),
      JSON.stringify([
        { key: "alt+q", command: "chat.newLocal", when: "!terminalFocus" },
        { key: "alt+9", command: "tui.settings.toggle" },
        { key: "ctrl+k", command: "sidebar.toggle" },
        { key: "alt+z", command: "not.a.command" },
        { key: "not a key", command: "thread.pin" },
      ]),
    );
    reloadTuiKeymap();
    const effective = effectiveTuiKeybindings(undefined);
    const chordsOf = (command: string) => effective.filter((binding) => binding.command === command).map((binding) => binding.shortcut.key);
    // The user's alt+q replaces the shipped alt+n; upstream's mod+shift+n stays.
    expect(chordsOf("chat.newLocal")).toEqual(["n", "q"]);
    expect(chordsOf("tui.settings.toggle")).toEqual(["9"]);
    expect(chordsOf("thread.pin")).toEqual(["p", "p"]);
    const altQ = key("q", { ctrl: false, alt: true });
    expect(resolveTuiKeybindingCommand(altQ, undefined, { platform: "Linux" })).toBe("chat.newLocal");
    expect(resolveTuiKeybindingCommand(key("n", { ctrl: false, alt: true }), undefined, { platform: "Linux" })).toBeNull();
    // Ctrl+K now belongs to sidebar.toggle: the later (TUI) rule wins over upstream's commandPalette.toggle.
    expect(resolveTuiKeybindingCommand(key("k"), undefined, { platform: "Linux" })).toBe("sidebar.toggle");
  });

  test("reset restores the shipped default; set replaces every rule of the command", () => {
    setTuiKeybinding({ key: "alt+q", command: "chat.newLocal" });
    setTuiKeybinding({ key: "alt+w", command: "chat.newLocal" });
    expect(JSON.parse(readFileSync(tuiKeybindingsPath(), "utf8"))).toEqual([{ key: "alt+w", command: "chat.newLocal" }]);
    resetTuiKeybinding("chat.newLocal");
    expect(JSON.parse(readFileSync(tuiKeybindingsPath(), "utf8"))).toEqual([]);
    expect(resolveTuiKeybindingCommand(key("n", { ctrl: false, alt: true }), undefined, { platform: "Linux" })).toBe("chat.newLocal");
  });

  test("server rules override the upstream default for their command only", () => {
    const server = T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ key: "ctrl+x", command: "commandPalette.toggle" }]);
    expect(resolveTuiKeybindingCommand(key("x"), server, { platform: "Linux" })).toBe("commandPalette.toggle");
    expect(resolveTuiKeybindingCommand(key("k"), server, { platform: "Linux" })).toBeNull();
    expect(resolveTuiKeybindingCommand(key("b"), server, { platform: "Linux" })).toBe("sidebar.toggle");
  });
});

describe("when-clause context", () => {
  const live = { focused: "", modelPickerOpen: false };

  test("is built from real TUI state", () => {
    const harness = createHarness({ composerDraft: "", diffDrawerVisible: false, terminalDrawerVisible: false, activeView: "usage" });
    expect(tuiKeybindingContext(harness.state, live)).toMatchObject({
      composerEmpty: true,
      composerFocus: true,
      editableFocus: true,
      rightPanelOpen: false,
      terminalFocus: false,
      terminalOpen: false,
      turnRunning: false,
      usagePageOpen: true,
      modelPickerOpen: false,
    });
    const busy = { ...harness.state, composerDraft: "hi", diffDrawerVisible: true, terminalDrawerVisible: true, activeRunActive: true, activeView: "threads" as const };
    expect(tuiKeybindingContext(busy, { focused: "t3-terminal-drawer/viewport", modelPickerOpen: true })).toMatchObject({
      composerEmpty: false,
      composerFocus: false,
      rightPanelOpen: true,
      terminalFocus: true,
      terminalOpen: true,
      turnRunning: true,
      usagePageOpen: false,
      modelPickerOpen: true,
    });
    const draft = { ...harness.state, activeThreadId: null, activeDraft: {} as never };
    expect(tuiKeybindingContext(draft, live).draftThreadRoute).toBe(true);
  });

  test("gates the upstream bindings that read it", () => {
    const harness = createParityHarness({ activeView: "usage" });
    const app = mountParityApp(harness);
    const calls: string[] = [];
    harness.actions.setUsageRange = (range) => {
      calls.push(range);
    };
    // `usage.period.week` is mod+shift+2, live only while the usage page draws.
    app.press("ctrl+shift+2");
    expect(calls).toEqual(["7d"]);
    harness.setState((state) => ({ ...state, activeView: "threads" }));
    app.press("ctrl+shift+2");
    expect(calls).toEqual(["7d"]);
  });

  test("plain c, t and l pick the usage metric on the usage page only", () => {
    const harness = createParityHarness({ activeView: "usage" });
    const app = mountParityApp(harness);
    const ranges: string[] = [];
    harness.actions.setUsageRange = (range) => {
      ranges.push(range);
    };
    // Limits has no window; `t` and `c` bring the window selectors back.
    app.press("l");
    expect(invokeTuiKeybindingCommand("usage.period.day", harness.state, harness.actions)).toBe(false);
    app.press("t");
    expect(invokeTuiKeybindingCommand("usage.period.day", harness.state, harness.actions)).toBe(true);
    app.press("l");
    app.press("c");
    expect(invokeTuiKeybindingCommand("usage.period.week", harness.state, harness.actions)).toBe(true);
    expect(ranges).toEqual(["1d", "7d"]);
    harness.setState((state) => ({ ...state, activeView: "threads" }));
    app.press("l");
    // Off the usage page `l` is not bound, so the metric is still cost and the windows still work.
    expect(invokeTuiKeybindingCommand("usage.period.day", harness.state, harness.actions)).toBe(true);
  });

  test("tells the palette when a command's when-clause fails or no handler exists", () => {
    const harness = createHarness({ diffDrawerVisible: false });
    expect(tuiCommandAvailability("rightPanel.new", { ...harness.state, diffDrawerVisible: true })).toBe("unsupported");
    expect(tuiCommandAvailability("usage.cost", { ...harness.state, activeView: "threads" })).toBe("when-clause");
    expect(tuiCommandAvailability("usage.cost", { ...harness.state, activeView: "usage" })).toBe("runnable");
    expect(tuiCommandAvailability("composer.sendAlternate", harness.state)).toBe("key-only");
    expect(tuiCommandAvailability("sidebar.toggle", harness.state)).toBe("runnable");
  });
});

describe("palette entries", () => {
  test("show the current terminal chord and run through the same handler as the key", () => {
    const harness = createHarness({ activeView: "usage" });
    const calls: string[] = [];
    harness.actions.setUsageRange = (range) => {
      calls.push(range);
    };
    const entries = buildCommandPaletteActions(harness.state, harness.actions);
    const week = entries.find((entry) => entry.command === "usage.period.week");
    expect(week?.label).toBe("Usage: Period: 7 days");
    expect(week?.detail).toContain("palette only");
    week?.run();
    expect(calls).toEqual(["7d"]);
    expect(entries.find((entry) => entry.command === "thread.pin")?.detail).toContain("Alt+P");
    setTuiKeybinding({ key: "alt+9", command: "thread.pin" });
    expect(buildCommandPaletteActions(harness.state, harness.actions).find((entry) => entry.command === "thread.pin")?.detail).toContain("Alt+9");
  });

  test("an unavailable command is listed but inert", () => {
    const harness = createHarness({ activeView: "threads" });
    const calls: string[] = [];
    harness.actions.setUsageRange = (range) => {
      calls.push(range);
    };
    const week = buildCommandPaletteActions(harness.state, harness.actions).find((entry) => entry.command === "usage.period.week");
    expect(week?.detail).toContain("unavailable here");
    week?.run();
    expect(calls).toEqual([]);
  });
});
