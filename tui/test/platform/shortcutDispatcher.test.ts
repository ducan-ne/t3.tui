/**
 * The dispatcher's scope semantics, mirroring web's `shortcuts/dispatcher.browser.test.ts` and
 * `keybindingsFocus.test.ts`. Window-per-scope and menu actions have no terminal counterpart (one
 * terminal, no native menu), and a terminal sends committed text, never composition keydowns.
 */
import { describe, expect, mock, test } from "bun:test";
import type { Key } from "tui";
import { T3Shared, type KeybindingCommand, type ResolvedKeybindingsConfig } from "../../src/t3-bridge/index.ts";
import { tuiKeybindingContext } from "../../src/platform/keybindings.ts";
import { createShortcutDispatcher } from "../../src/platform/shortcutDispatcher.ts";
import { createHarness } from "../ui/testUtils.ts";

function bindings(entries: ReadonlyArray<[string, KeybindingCommand]>): ResolvedKeybindingsConfig {
  return entries.map(([key, command]) => ({
    command,
    shortcut: { key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, modKey: false },
  }));
}

const keybindings = () =>
  bindings([
    ["k", "chat.new"],
    ["j", "chat.newLocal"],
  ]);

function key(text: string, overrides: Partial<Key> = {}): Key {
  return { name: "char", text, base: text, event: "press", ctrl: false, alt: false, shift: false, alone: true, ...overrides };
}

function dispatcher(context: () => Record<string, boolean> = () => ({})) {
  const shortcuts = createShortcutDispatcher();
  shortcuts.configure({ keybindings, context, platform: "Linux" });
  return shortcuts;
}

/** A frame: its generation moves on at every draw, as the tui library's does. */
function frameOf() {
  return { generation: 1 };
}

describe("shortcut dispatcher", () => {
  test("runs the newest scope's handler and nothing below it", () => {
    const shortcuts = dispatcher();
    const global = mock(() => {});
    const outer = mock(() => {});
    const inner = mock(() => {});
    shortcuts.registerCommands({ "chat.new": global });
    shortcuts.registerCommands({ "chat.new": outer });
    shortcuts.registerCommands({ "chat.new": inner });

    expect(shortcuts.dispatch(key("k"))).toBe(true);

    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(global).not.toHaveBeenCalled();
  });

  test("falls through scopes that return false, skip the command, or fail their guard", () => {
    const shortcuts = dispatcher();
    const global = mock(() => {});
    const declined = mock(() => false);
    const guarded = mock(() => {});
    shortcuts.registerCommands({ "chat.new": global });
    shortcuts.registerCommands({ "chat.new": declined });
    shortcuts.registerCommands({ "chat.newLocal": mock(() => {}) });
    shortcuts.registerCommands({ "chat.new": guarded }, { when: () => false });

    expect(shortcuts.dispatch(key("k"))).toBe(true);

    expect(guarded).not.toHaveBeenCalled();
    expect(declined).toHaveBeenCalledTimes(1);
    expect(global).toHaveBeenCalledTimes(1);
  });

  test("a newer scope that does not handle the key's winning command is skipped", () => {
    // `j` is bound to chat.newLocal: the newest scope has only chat.new, so it neither runs nor shadows.
    const shortcuts = dispatcher();
    const lower = mock(() => {});
    const newer = mock(() => {});
    shortcuts.registerCommands({ "chat.newLocal": lower });
    shortcuts.registerCommands({ "chat.new": newer });

    shortcuts.dispatch(key("j"));

    expect(lower).toHaveBeenCalledTimes(1);
    expect(newer).not.toHaveBeenCalled();
  });

  test("reads the when-clause context only for a key bound to a command some scope handles", () => {
    let reads = 0;
    const scopeReads: string[] = [];
    const shortcuts = dispatcher(() => (reads += 1, {}));
    shortcuts.registerCommands({ "chat.newLocal": () => {} }, { context: () => (scopeReads.push("scope"), {}) });

    // `k` is bound to chat.new, which no scope handles: nothing is read. `x` is bound to nothing.
    shortcuts.dispatch(key("k"));
    shortcuts.dispatch(key("x"));
    expect(reads).toBe(0);
    expect(scopeReads).toEqual([]);
    expect(shortcuts.hasCommandForKey(key("k"))).toBe(false);
    expect(reads).toBe(0);

    // `j` is bound to chat.newLocal, which the scope handles: now the context is read.
    shortcuts.dispatch(key("j"));
    expect(reads).toBe(1);
    expect(scopeReads).toEqual(["scope"]);
  });

  test("a scope stops existing when it is removed", () => {
    const shortcuts = dispatcher();
    const lower = mock(() => {});
    const upper = mock(() => {});
    shortcuts.registerCommands({ "chat.new": lower });
    const unregisterUpper = shortcuts.registerCommands({ "chat.new": upper });

    shortcuts.dispatch(key("k"));
    unregisterUpper();
    shortcuts.dispatch(key("k"));

    expect(upper).toHaveBeenCalledTimes(1);
    expect(lower).toHaveBeenCalledTimes(1);
  });

  test("a scope exists only while its surface is drawn: the next frame that does not register it drops it", () => {
    const shortcuts = dispatcher();
    const frame = frameOf();
    const surface = mock(() => {});
    const appWide = mock(() => {});
    shortcuts.registerCommands({ "chat.new": appWide });

    shortcuts.registerDrawn(frame, { "chat.new": surface });
    shortcuts.dispatch(key("k"), frame);
    expect(surface).toHaveBeenCalledTimes(1);
    expect(appWide).not.toHaveBeenCalled();

    // The next frame draws something else; the surface did not draw, so it registered nothing.
    frame.generation += 1;
    shortcuts.registerDrawn(frame, { "chat.newLocal": mock(() => {}) });
    shortcuts.dispatch(key("k"), frame);
    expect(surface).toHaveBeenCalledTimes(1);
    expect(appWide).toHaveBeenCalledTimes(1);

    // And a frame that registered nothing at all leaves the older frame's scopes unheard.
    frame.generation += 1;
    shortcuts.dispatch(key("k"), frame);
    expect(appWide).toHaveBeenCalledTimes(2);
  });

  test("a drawn scope registered later in the frame is newer than one registered earlier", () => {
    const shortcuts = dispatcher();
    const frame = frameOf();
    const page = mock(() => {});
    const dialog = mock(() => {});
    shortcuts.registerDrawn(frame, { "chat.new": page });
    shortcuts.registerDrawn(frame, { "chat.new": dialog });

    shortcuts.dispatch(key("k"), frame);

    expect(dialog).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveBeenCalled();
  });

  test("capture scopes run on capture(), never on dispatch(), and the newest wins there too", () => {
    const shortcuts = dispatcher();
    const bubble = mock(() => {});
    const olderCapture = mock(() => {});
    const newerCapture = mock(() => {});
    shortcuts.registerCommands({ "chat.new": bubble });
    shortcuts.registerCommands({ "chat.new": olderCapture }, { capture: true });
    shortcuts.registerCommands({ "chat.new": newerCapture }, { capture: true });

    expect(shortcuts.capture(key("k"))).toBe(true);
    expect(newerCapture).toHaveBeenCalledTimes(1);
    expect(olderCapture).not.toHaveBeenCalled();
    expect(bubble).not.toHaveBeenCalled();

    expect(shortcuts.dispatch(key("k"))).toBe(true);
    expect(bubble).toHaveBeenCalledTimes(1);
  });

  test("onKeyDown takes keys that are not commands, ahead of the scope's commands, and can decline", () => {
    const shortcuts = dispatcher();
    const command = mock(() => {});
    const escape = mock((pressed: Key) => (pressed.name === "escape" ? true : false));
    shortcuts.registerCommands({ "chat.new": command }, { onKeyDown: escape });

    expect(shortcuts.dispatch(key("", { name: "escape" }))).toBe(true);
    expect(shortcuts.dispatch(key("k"))).toBe(true);

    expect(escape).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenCalledTimes(1);
  });

  test("observers hear every key after the scopes, with whether one consumed it, and never consume", () => {
    const shortcuts = dispatcher();
    const heard: Array<[string, boolean]> = [];
    shortcuts.registerCommands({}, { observe: (pressed, consumed) => heard.push([pressed.text, consumed]) });
    shortcuts.registerCommands({ "chat.new": () => {} });

    expect(shortcuts.dispatch(key("k"))).toBe(true);
    expect(shortcuts.dispatch(key("x"))).toBe(false);

    expect(heard).toEqual([
      ["k", true],
      ["x", false],
    ]);
  });

  test("a lookup scope handles commands that are not a fixed list", () => {
    const shortcuts = dispatcher();
    const seen: string[] = [];
    shortcuts.registerCommands((command) => (command === "chat.newLocal" ? () => void seen.push(command) : undefined));

    shortcuts.dispatch(key("j"));
    shortcuts.dispatch(key("k"));

    expect(seen).toEqual(["chat.newLocal"]);
  });

  test("hasCommandForKey tells a focused widget a bound global command would run, honoring guards and when-clauses", () => {
    const shortcuts = createShortcutDispatcher();
    let open = false;
    shortcuts.configure({
      keybindings: () => T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ key: "k", command: "chat.new", when: "modelPickerOpen" }] as never),
      context: () => ({ modelPickerOpen: open }),
      platform: "Linux",
    });
    let guard = true;
    shortcuts.registerCommands({ "chat.new": () => {} }, { when: () => guard });

    expect(shortcuts.hasCommandForKey(key("k"))).toBe(false);
    open = true;
    expect(shortcuts.hasCommandForKey(key("k"))).toBe(true);
    guard = false;
    expect(shortcuts.hasCommandForKey(key("k"))).toBe(false);
    guard = true;
    expect(shortcuts.hasCommandForKey(key("x"))).toBe(false);
  });

  test("a command chord inside a confirmation is consumed without running; plain Enter and Space are left to the button", () => {
    const shortcuts = createShortcutDispatcher();
    shortcuts.configure({
      keybindings: () =>
        bindings([
          ["k", "chat.new"],
          ["enter", "chat.newLocal"],
          [" ", "thread.stop"],
        ]),
      context: () => ({}),
      platform: "Linux",
    });
    const run = mock(() => {});
    shortcuts.registerCommands({ "chat.new": run, "chat.newLocal": run, "thread.stop": run });
    shortcuts.registerCommands({ "chat.new": run }, { capture: true });

    expect(shortcuts.dispatch(key("k"), undefined, { confirmation: true })).toBe(true);
    expect(shortcuts.capture(key("k"), undefined, { confirmation: true })).toBe(true);
    // Consumed by the scopes (nothing below runs) but not swallowed: the focused button presses.
    expect(shortcuts.dispatch(key("", { name: "enter" }), undefined, { confirmation: true })).toBe(false);
    expect(shortcuts.dispatch(key(" "), undefined, { confirmation: true })).toBe(false);
    // Shift+Enter is a chord, not a button press.
    expect(shortcuts.dispatch(key("", { name: "enter", shift: true }), undefined, { confirmation: true })).toBe(false);
    expect(run).not.toHaveBeenCalled();

    // Outside a confirmation the same keys run.
    expect(shortcuts.dispatch(key("k"))).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test("no scope runs while a shortcut recorder holds the keyboard", () => {
    const shortcuts = createShortcutDispatcher();
    let recording = false;
    shortcuts.configure({ keybindings, context: () => ({}), platform: "Linux", recording: () => recording });
    const command = mock(() => {});
    const observed = mock(() => {});
    shortcuts.registerCommands({ "chat.new": command }, { capture: true });
    shortcuts.registerCommands({ "chat.new": command });
    shortcuts.registerCommands({}, { observe: observed });

    recording = true;
    expect(shortcuts.capture(key("k"))).toBe(false);
    expect(shortcuts.dispatch(key("k"))).toBe(false);
    expect(shortcuts.hasCommandForKey(key("k"))).toBe(false);
    expect(command).not.toHaveBeenCalled();
    expect(observed).not.toHaveBeenCalled();

    recording = false;
    expect(shortcuts.dispatch(key("k"))).toBe(true);
  });

  test("key releases and mouse reports are not keydowns", () => {
    const shortcuts = dispatcher();
    const command = mock(() => {});
    shortcuts.registerCommands({ "chat.new": command });

    expect(shortcuts.dispatch(key("k", { event: "release" }))).toBe(false);
    expect(command).not.toHaveBeenCalled();
  });
});

describe("editable shortcut conditions (keybindingsFocus.test.ts) through the TUI context", () => {
  const rules = (when: string) => T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ key: "mod+k", command: "commandPalette.toggle", when }] as never);
  const ctrlK = key("k", { ctrl: true });

  function shortcutsFor(focused: string, when: string) {
    const harness = createHarness();
    const shortcuts = createShortcutDispatcher();
    shortcuts.configure({
      keybindings: () => rules(when),
      context: () => tuiKeybindingContext(harness.state, { focused, modelPickerOpen: false }),
      platform: "Linux",
    });
    const run = mock(() => {});
    shortcuts.registerCommands({ "commandPalette.toggle": run });
    return { shortcuts, run };
  }

  test("honors !editableFocus: a focused text input blocks the binding, another focus does not", () => {
    const editing = shortcutsFor("t3-composer/field", "!editableFocus");
    expect(editing.shortcuts.dispatch(ctrlK)).toBe(false);
    expect(editing.run).not.toHaveBeenCalled();

    const elsewhere = shortcutsFor("t3-sidebar-row-1", "!editableFocus");
    expect(elsewhere.shortcuts.dispatch(ctrlK)).toBe(true);
    expect(elsewhere.run).toHaveBeenCalledTimes(1);
  });

  test("keeps shortcuts without an editable-focus condition active while editing", () => {
    const editing = shortcutsFor("t3-composer/field", "true");
    expect(editing.shortcuts.dispatch(ctrlK)).toBe(true);
    expect(editing.run).toHaveBeenCalledTimes(1);
  });
});
