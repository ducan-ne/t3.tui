import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATIC_KEYBINDING_COMMANDS } from "../../src/t3-bridge/index.ts";
import {
  TUI_ONLY_KEYBINDING_COMMANDS,
  allKeybindingCommands,
  isTuiKeybindingCommand,
  keybindingCommandLabel,
  shortcutTypeableInTerminal,
} from "../../src/platform/keybindingCommands.ts";
import {
  TUI_UNHANDLED_KEYBINDING_COMMANDS,
  isKeybindingCommandHandled,
} from "../../src/platform/keybindingHandlers.ts";
import { buildTuiKeybindingRows } from "../../src/platform/keybindings.ts";
import { reloadTuiKeymap } from "../../src/platform/tuiKeymap.ts";
import { buildCommandPaletteActions } from "../../src/ui/modals.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import { createHarness } from "../ui/testUtils.ts";

const UPSTREAM_ROOT = join(import.meta.dir, "../../../t3/apps/web/src");

describe("every upstream keybinding command", () => {
  const upstream = [...STATIC_KEYBINDING_COMMANDS, "script.build.run"] as const;
  const harness = createHarness({
    resolvedKeybindings: T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ key: "ctrl+shift+b", command: "script.build.run" }]),
  });
  const palette = buildCommandPaletteActions(harness.state, harness.actions);

  test("has a TUI handler or is an explicitly unhandled command", () => {
    const missing = upstream.filter(
      (command) => !isKeybindingCommandHandled(command) && !TUI_UNHANDLED_KEYBINDING_COMMANDS.has(command),
    );
    expect(missing).toEqual([]);
    // An unhandled entry that gained a handler must leave the list.
    const stale = [...TUI_UNHANDLED_KEYBINDING_COMMANDS].filter((command) => isKeybindingCommandHandled(command));
    expect(stale).toEqual([]);
  });

  test("has a palette entry that carries its label (as the label or a search keyword)", () => {
    const entries = new Map(palette.flatMap((action) => (action.command === undefined ? [] : [[action.command, action] as const])));
    const missing = upstream.filter((command) => !entries.has(command));
    expect(missing).toEqual([]);
    for (const command of upstream) {
      const entry = entries.get(command);
      const names = [entry?.label, ...(entry?.keywords ?? [])];
      expect([command, names.some((name) => name?.includes(keybindingCommandLabel(command)))]).toEqual([command, true]);
    }
  });

  test("has an explicit TUI label, not a title-cased fallback", () => {
    for (const command of STATIC_KEYBINDING_COMMANDS) {
      expect(keybindingCommandLabel(command)).not.toBe("");
    }
    expect(keybindingCommandLabel("script.build.run")).toBe("Run Script: Build");
  });

  test("every TUI-only command is in the tui namespace and reachable from the palette", () => {
    for (const command of TUI_ONLY_KEYBINDING_COMMANDS) {
      expect(command.startsWith("tui.")).toBe(true);
      expect(isTuiKeybindingCommand(command)).toBe(true);
      expect(isKeybindingCommandHandled(command)).toBe(true);
      expect(palette.some((action) => action.command === command)).toBe(true);
    }
    expect(allKeybindingCommands()).toEqual([...STATIC_KEYBINDING_COMMANDS, ...TUI_ONLY_KEYBINDING_COMMANDS]);
  });
});

describe("TUI labels mirror the upstream label table", () => {
  const source = readFileSync(join(UPSTREAM_ROOT, "components/settings/KeybindingsSettings.logic.ts"), "utf8");
  // `"command.id": msg("Label"),` rows of COMMAND_LABELS, USAGE_COMMAND_LABELS and LATE_COMMAND_LABELS.
  const upstreamLabels = [...source.matchAll(/^\s+"([A-Za-z.]+)": msg\("([^"]+)"\),$/gm)].map(
    (match) => [match[1]!, match[2]!] as const,
  );

  test("finds the upstream label table", () => {
    expect(upstreamLabels.length).toBeGreaterThan(60);
  });

  test("uses the upstream label for every command upstream labels", () => {
    for (const [command, label] of upstreamLabels) {
      expect([command, keybindingCommandLabel(command as never)]).toEqual([command, label]);
    }
  });

  test("labels the jump commands like upstream", () => {
    expect(keybindingCommandLabel("thread.jump.3")).toBe("Thread: Jump: 3");
    expect(keybindingCommandLabel("modelPicker.jump.7")).toBe("Model Picker: Jump: 7");
  });
});

describe("terminal deliverability", () => {
  const typeable = (key: string) => {
    const shortcut = T3Shared.Keybindings.parseKeybindingShortcut(key);
    if (!shortcut) throw new Error(key);
    return shortcutTypeableInTerminal(shortcut);
  };

  test("accepts chords every terminal can deliver", () => {
    for (const key of ["mod+b", "ctrl+k", "alt+1", "alt+n", "f6", "shift+f6", "alt+arrowup", "c", "ctrl+alt+b", "mod+alt+e", "ctrl+shift+arrowup"]) {
      expect([key, typeable(key)]).toEqual([key, true]);
    }
  });

  test("rejects cmd, ctrl+shift+letter, ctrl+enter, ctrl+digit and keys a terminal merges with others", () => {
    for (const key of ["cmd+k", "meta+shift+t", "mod+shift+n", "ctrl+enter", "mod+shift+enter", "mod+1", "ctrl+i", "ctrl+m", "mod+[", "mod+.", "mod+alt+enter"]) {
      expect([key, typeable(key)]).toEqual([key, false]);
    }
  });
});

describe("the parity manifest", () => {
  let configDir = "";
  let previousConfigDir: string | undefined;
  beforeAll(() => {
    configDir = mkdtempSync(join(tmpdir(), "t3-tui-manifest-keymap-"));
    previousConfigDir = process.env.T3_TUI_CONFIG_DIR;
    process.env.T3_TUI_CONFIG_DIR = configDir;
    reloadTuiKeymap();
  });
  afterAll(() => {
    if (previousConfigDir === undefined) delete process.env.T3_TUI_CONFIG_DIR;
    else process.env.T3_TUI_CONFIG_DIR = previousConfigDir;
    reloadTuiKeymap();
    rmSync(configDir, { recursive: true, force: true });
  });

  // A command row's `keymap.terminalChord` is the chord a terminal user presses to run the command
  // with the shipped keymap (mod reads as ctrl), or null when no terminal chord runs it.
  test("records, for every command row, the terminal chord the shipped keymap runs it with", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../../../parity/manifest.json"), "utf8")) as {
      rows: { id: string; kind: string; keymap: { command: string; terminalChord: string | null } }[];
    };
    const terminalChords = new Map(
      buildTuiKeybindingRows(null).map((row) => [row.command as string, row.terminal?.key.replace(/^mod\+/, "ctrl+") ?? null]),
    );
    const disagreeing = manifest.rows
      .filter((row) => row.kind === "command")
      .flatMap((row) => {
        const { command, terminalChord } = row.keymap;
        const expected = TUI_UNHANDLED_KEYBINDING_COMMANDS.has(command) ? null : terminalChords.get(command) ?? null;
        return terminalChord === expected ? [] : [`${row.id}: manifest ${JSON.stringify(terminalChord)}, keymap ${JSON.stringify(expected)}`];
      });
    expect(disagreeing).toEqual([]);
  });
});
