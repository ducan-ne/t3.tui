import { describe, expect, test } from "bun:test";
import type { Key } from "tui";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import {
  createKeybindingAwareGlobalHandler,
  effectiveTuiKeybindings,
  formatTuiKeybindingTable,
  resolveTuiKeybindingCommand,
} from "../../src/platform/keybindings.ts";
import { createHarness } from "../ui/testUtils.ts";

function key(text: string, overrides: Partial<Key> = {}): Key {
  return {
    name: "char",
    text,
    base: text,
    event: "press",
    ctrl: true,
    alt: false,
    shift: false,
    alone: true,
    ...overrides,
  };
}

function resolvedCustom(...rules: readonly { key: string; command: string; when?: string }[]) {
  return T3Shared.Keybindings.compileResolvedKeybindingsConfig(
    rules.map((rule) => ({
      key: rule.key,
      command: rule.command as never,
      ...(rule.when === undefined ? {} : { when: rule.when }),
    })),
  );
}

describe("TUI keybinding resolution", () => {
  test("falls back to the standard terminal Ctrl chords when resolved keybindings are absent", () => {
    const expectations = [
      ["k", "commandPalette.toggle"],
      ["b", "sidebar.toggle"],
      ["d", "diff.toggle"],
      ["j", "terminal.toggle"],
      [",", "settings.toggle"],
      ["n", "chat.new"],
      [".", "thread.stop"],
      ["r", "connection.reconnect"],
    ] as const;
    for (const [text, command] of expectations) {
      expect(resolveTuiKeybindingCommand(key(text), undefined, { platform: "MacIntel" })).toBe(command);
    }
  });

  test("server overrides remap palette, sidebar, diff, terminal, new-thread, and stop commands", () => {
    const custom = resolvedCustom(
      { key: "ctrl+x", command: "commandPalette.toggle" },
      { key: "ctrl+g", command: "sidebar.toggle" },
      { key: "ctrl+a", command: "diff.toggle" },
      { key: "ctrl+u", command: "terminal.toggle" },
      { key: "ctrl+e", command: "chat.new" },
      { key: "ctrl+m", command: "thread.stop" },
    );
    const expectations = [
      ["x", "commandPalette.toggle"],
      ["g", "sidebar.toggle"],
      ["a", "diff.toggle"],
      ["u", "terminal.toggle"],
      ["e", "chat.new"],
      ["m", "thread.stop"],
    ] as const;
    for (const [text, command] of expectations) {
      expect(resolveTuiKeybindingCommand(key(text), custom, { platform: "Linux" })).toBe(command);
    }
    expect(resolveTuiKeybindingCommand(key("k"), custom, { platform: "Linux" })).toBeNull();
    expect(resolveTuiKeybindingCommand(key("b"), custom, { platform: "Linux" })).toBeNull();
  });

  test("literal Ctrl server rules still match on macOS while Mod rules use terminal Ctrl", () => {
    const custom = resolvedCustom({ key: "ctrl+x", command: "commandPalette.toggle" });
    expect(resolveTuiKeybindingCommand(key("x"), custom, { platform: "MacIntel" })).toBe("commandPalette.toggle");
    expect(resolveTuiKeybindingCommand(key("b"), custom, { platform: "MacIntel" })).toBe("sidebar.toggle");
  });

  test("when clauses are honored and release events do not fire commands", () => {
    expect(
      resolveTuiKeybindingCommand(key("k"), undefined, {
        platform: "MacIntel",
        terminalFocus: true,
      }),
    ).toBeNull();
    expect(
      resolveTuiKeybindingCommand(key("k", { event: "release" }), undefined, { platform: "MacIntel" }),
    ).toBeNull();
  });

  test("effective config keeps server bindings authoritative and fills only missing commands", () => {
    const custom = resolvedCustom({ key: "ctrl+x", command: "commandPalette.toggle" });
    const effective = effectiveTuiKeybindings(custom);
    expect(effective.at(-1)).toMatchObject({ command: "commandPalette.toggle" });
    expect(effective.filter((binding) => binding.command === "commandPalette.toggle")).toHaveLength(1);
    expect(effective.some((binding) => binding.command === "thread.jump.1")).toBe(true);
    expect(effective.some((binding) => String(binding.command) === "settings.toggle")).toBe(true);
  });

  test("formats the live keybinding table with terminal Ctrl labels and custom markers", () => {
    const custom = resolvedCustom({ key: "ctrl+x", command: "commandPalette.toggle", when: "!terminalFocus" });
    const table = formatTuiKeybindingTable(custom);
    expect(table).toContain("Ctrl+X");
    expect(table).toContain("Command palette");
    expect(table).toContain("commandPalette.toggle [Custom]");
    expect(table).toContain("Ctrl+J");
    expect(table).toContain("thread.stop [TUI]");
    expect(formatTuiKeybindingTable(undefined)).toContain("Ctrl+K");
  });
});

describe("keybinding-aware global handler", () => {
  test("routes server-remapped commands and ignores their replaced defaults", () => {
    const harness = createHarness({
      resolvedKeybindings: resolvedCustom({ key: "ctrl+x", command: "commandPalette.toggle" }),
    });
    const handler = createKeybindingAwareGlobalHandler(
      () => harness.state,
      () => harness.actions,
      { platform: "Linux" },
    );
    expect(handler(key("x"))).toBe(true);
    expect(harness.state.modal).toEqual({ kind: "command-palette" });
    expect(handler(key("x"))).toBe(true);
    expect(harness.state.modal).toEqual({ kind: "none" });
    expect(handler(key("k"))).toBe(false);
  });

  test("routes fallback terminal, diff, reconnect, settings, stop, and new-thread commands", () => {
    const harness = createHarness({ terminalDrawerVisible: false });
    harness.actions.toggleTerminalDrawer = () => {
      harness.state = { ...harness.state, terminalDrawerVisible: harness.state.terminalDrawerVisible !== true };
    };
    harness.actions.stopActiveRun = () => {
      harness.calls.push(["stopActiveRun"]);
    };
    const handler = createKeybindingAwareGlobalHandler(
      () => harness.state,
      () => harness.actions,
      { platform: "MacIntel" },
    );
    expect(handler(key("j"))).toBe(true);
    expect(harness.state.terminalDrawerVisible).toBe(true);
    expect(handler(key("d"))).toBe(true);
    expect(harness.state.diffDrawerVisible).toBe(true);
    expect(handler(key(","))).toBe(true);
    expect(harness.state.modal).toEqual({ kind: "settings" });
    expect(handler(key("r"))).toBe(true);
    expect(harness.calls).toContainEqual(["reconnect"]);
    expect(handler(key("."))).toBe(true);
    expect(harness.calls).toContainEqual(["stopActiveRun"]);
    expect(handler(key("n"))).toBe(true);
    expect(harness.calls).toContainEqual(["createThread", "p1"]);
  });

  test("routes thread jumps and model picker jumps through live server defaults", () => {
    const harness = createHarness();
    const handler = createKeybindingAwareGlobalHandler(
      () => harness.state,
      () => harness.actions,
      { platform: "MacIntel" },
    );
    expect(handler(key("2"))).toBe(true);
    expect(harness.state.activeThreadId).toBe("t2");

    const baseHarness = createHarness();
    const modelHarness = createHarness({
      settings: {
        ...baseHarness.state.settings,
        providerModels: [
          { provider: "openai", providerLabel: "OpenAI", model: "gpt-5", label: "GPT-5" },
          { provider: "anthropic", providerLabel: "Anthropic", model: "claude", label: "Claude" },
        ],
      },
    });
    modelHarness.actions.selectProviderModel = (provider, model) => {
      modelHarness.calls.push(["selectProviderModel", provider, model]);
    };
    const modelHandler = createKeybindingAwareGlobalHandler(
      () => modelHarness.state,
      () => modelHarness.actions,
      {
        platform: "MacIntel",
        context: { modelPickerOpen: true },
      },
    );
    expect(modelHandler(key("2"))).toBe(true);
    expect(modelHarness.calls).toContainEqual(["selectProviderModel", "anthropic", "claude"]);
  });
});
