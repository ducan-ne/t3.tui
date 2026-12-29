import { describe, expect, test } from "bun:test";
import type { Key } from "tui";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import {
  effectiveShortcutsForCommand,
  formatShortcutLabel,
  isRichTextFormattingShortcut,
  isSidebarToggleShortcut,
  resolveShortcutCommand,
  shortcutConflictKey,
  shortcutEventFromTuiKey,
  shortcutLabelForCommand,
  terminalNavigationShortcutData,
  threadJumpIndexFromCommand,
  threadJumpCommandForIndex,
} from "../../src/composer/index.ts";

const defaults = T3Shared.Keybindings.DEFAULT_RESOLVED_KEYBINDINGS;

function key(overrides: Partial<Key> & Pick<Key, "name" | "text" | "base">): Key {
  return { event: "press", ctrl: false, alt: false, shift: false, alone: true, ...overrides };
}

function dom(overrides: Partial<{key:string;metaKey:boolean;ctrlKey:boolean;altKey:boolean;shiftKey:boolean}> & {key:string}) {
  return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, type: "keydown", ...overrides };
}

describe("shortcut resolution", () => {
  test("resolves mod through platform for DOM-like events", () => {
    expect(resolveShortcutCommand(dom({ key: "b", metaKey: true }), defaults, { platform: "MacIntel" })).toBe("sidebar.toggle");
    expect(resolveShortcutCommand(dom({ key: "b", ctrlKey: true }), defaults, { platform: "Win32" })).toBe("sidebar.toggle");
    expect(resolveShortcutCommand(dom({ key: "b", metaKey: true }), defaults, { platform: "Win32" })).toBeNull();
  });

  test("adapts vercel-labs/tui Key objects, treating terminal Ctrl as mod on macOS", () => {
    const tuiKey = key({ name: "char", text: "b", base: "b", ctrl: true });
    expect(shortcutEventFromTuiKey(tuiKey, { platform: "MacIntel" })).toMatchObject({ key: "b", metaKey: true, ctrlKey: false });
    expect(resolveShortcutCommand(tuiKey, defaults, { platform: "MacIntel" })).toBe("sidebar.toggle");
  });

  test("maps terminal arrows and rejects release events", () => {
    const left = key({ name: "left", text: "", base: "left", alt: true });
    expect(shortcutEventFromTuiKey(left)).toMatchObject({ key: "ArrowLeft", altKey: true });
    const released = key({ name: "char", text: "b", base: "b", ctrl: true, event: "release" });
    expect(shortcutEventFromTuiKey(released)).toMatchObject({ type: "keyup" });
  });

  test("when clauses gate commands by context", () => {
    const event = dom({ key: "Enter", metaKey: true });
    expect(resolveShortcutCommand(event, defaults, { platform: "MacIntel", context: { composerFocus: true, turnRunning: true } })).toBe("composer.sendAlternate");
    expect(resolveShortcutCommand(event, defaults, { platform: "MacIntel", context: { composerFocus: true, turnRunning: false, draftThreadRoute: false } })).toBe("composer.sendAndNextThread");
    expect(resolveShortcutCommand(event, defaults, { platform: "MacIntel", context: { composerFocus: false, turnRunning: false, draftThreadRoute: false } })).toBeNull();
  });

  test("newer duplicate bindings shadow older ones and effective shortcuts follow context", () => {
    const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "mod+b", command: "sidebar.toggle" },
      { key: "mod+b", command: "diff.toggle" },
    ]);
    expect(resolveShortcutCommand(dom({ key: "b", metaKey: true }), custom, { platform: "MacIntel" })).toBe("diff.toggle");
    expect(effectiveShortcutsForCommand(custom, "sidebar.toggle", { platform: "MacIntel" })).toEqual([]);
  });

  test("a terminal Ctrl chord matches as the platform mod and as literal Ctrl, the last matching rule winning either way", () => {
    const ctrlShiftO = key({ name: "char", text: "o", base: "o", ctrl: true, shift: true });
    const rules = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
      { key: "mod+shift+o", command: "chat.new" },
      { key: "ctrl+shift+o", command: "commandPalette.toggle" },
    ]);
    // On macOS `mod` is Cmd, which a terminal sends as Ctrl: both rules match, and the later one wins.
    expect(resolveShortcutCommand(ctrlShiftO, rules, { platform: "MacIntel" })).toBe("commandPalette.toggle");
    expect(resolveShortcutCommand(ctrlShiftO, rules.toReversed(), { platform: "MacIntel" })).toBe("chat.new");
    // Where mod is Ctrl the two forms are one event.
    expect(resolveShortcutCommand(ctrlShiftO, rules, { platform: "Linux x86_64" })).toBe("commandPalette.toggle");
    // The literal fallback is off when the caller says Ctrl is not mod.
    expect(resolveShortcutCommand(ctrlShiftO, rules.slice(0, 1), { platform: "MacIntel", treatCtrlAsModOnMac: false })).toBeNull();
  });

  test("composer modifier preference turns Mod+Enter send alternates into Shift+Mod+Enter", () => {
    const shortcuts = effectiveShortcutsForCommand(defaults, "composer.sendAlternate", {
      platform: "MacIntel",
      context: { composerFocus: true, turnRunning: true, composerRequiresModifier: true },
    });
    expect(shortcuts[0]).toMatchObject({ key: "enter", modKey: true, shiftKey: true });
  });
});

describe("shortcut formatting and helpers", () => {
  test("formats compact macOS and plus-separated non-macOS labels", () => {
    const shortcut = { key: "enter", modKey: true, metaKey: false, ctrlKey: false, shiftKey: true, altKey: false };
    expect(formatShortcutLabel(shortcut, "MacIntel")).toBe("⇧⌘Enter");
    expect(formatShortcutLabel(shortcut, "Win32")).toBe("Ctrl+Shift+Enter");
  });

  test("labels configured commands or returns null for absent/unbound commands", () => {
    expect(shortcutLabelForCommand(defaults, "sidebar.toggle", "MacIntel")).toBe("⌘B");
    expect(shortcutLabelForCommand(defaults, null, "MacIntel")).toBeNull();
  });

  test("conflict keys normalize mod by platform", () => {
    const shortcut = { key: "b", modKey: true, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(shortcutConflictKey(shortcut, "MacIntel")).toContain("meta");
    expect(shortcutConflictKey(shortcut, "Win32")).toContain("ctrl");
  });

  test("thread jump commands round-trip indexes", () => {
    expect(threadJumpCommandForIndex(0)).toBe("thread.jump.1");
    expect(threadJumpIndexFromCommand("thread.jump.9")).toBe(8);
    expect(threadJumpIndexFromCommand("not-a-jump")).toBeNull();
  });

  test("sidebar toggle ignores terminal-owned Ctrl focus on the web modifier path", () => {
    const event = dom({ key: "b", ctrlKey: true });
    expect(isSidebarToggleShortcut(event, defaults, { platform: "Win32", context: { terminalFocus: true } })).toBe(false);
  });

  test("terminal navigation and rich-text formatting helpers match T3 semantics", () => {
    expect(terminalNavigationShortcutData(dom({ key: "ArrowLeft", altKey: true }), "MacIntel")).toBe("\u001bb");
    expect(terminalNavigationShortcutData(dom({ key: "ArrowRight", metaKey: true }), "MacIntel")).toBe("\u0005");
    expect(isRichTextFormattingShortcut(dom({ key: "b", metaKey: true }))).toBe(true);
    expect(isRichTextFormattingShortcut(dom({ key: "b", metaKey: true, shiftKey: true }))).toBe(true);
    expect(isRichTextFormattingShortcut(dom({ key: "e", metaKey: true, shiftKey: true }))).toBe(false);
  });
});
