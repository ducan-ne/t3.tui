/**
 * Shortcut routing through the real app shell (`mountParityApp`: the tui library's key routing, the
 * app's `keys` handler, the dialogs' traps), for web's dispatcher semantics: capture ahead of widgets,
 * global shortcuts under a page or a dialog, confirmations that block chords, the recorder that takes
 * every key. Dispatcher semantics alone are in `test/platform/shortcutDispatcher.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { createOfflineTerminalController, type LiveTerminalController } from "../../src/state/index.ts";
import { createKeybindingEditSession } from "../../src/state/keybindingsSettings.ts";
import { T3Shared } from "../../src/t3-bridge/index.ts";
import { clickText, createParityHarness, mountParityApp, type ParityHarness } from "./harness.ts";

function installDrawerActions(harness: ParityHarness): void {
  harness.actions.toggleTerminalDrawer = () => {
    harness.setState((state) => ({ ...state, terminalDrawerVisible: !state.terminalDrawerVisible }));
  };
  harness.actions.setModal = (modal) => {
    harness.calls.push(["setModal", modal]);
    harness.setState((state) => ({ ...state, modal }));
  };
}

/** A terminal that records what the focused viewport sends to the shell. */
function recordingTerminal(): { terminal: LiveTerminalController; inputs: string[] } {
  const base = createOfflineTerminalController();
  const inputs: string[] = [];
  const terminal = Object.create(base) as LiveTerminalController;
  Object.assign(terminal, { inputTab: (tabId: string, data: string) => (inputs.push(data), base.inputTab(tabId, data)) });
  return { terminal, inputs };
}

describe("capture phase", () => {
  test("with the terminal focused, a capture command runs before the terminal takes the key", () => {
    const harness = createParityHarness();
    installDrawerActions(harness);
    harness.actions.openEditor = () => {
      harness.calls.push(["openEditor"]);
    };
    const { terminal, inputs } = recordingTerminal();
    const app = mountParityApp(harness, { columns: 120, rows: 32, integrated: { terminalController: terminal } });
    clickText(app, "Ask anything. @ files");
    app.press("ctrl+j");
    expect(app.frame.focused).toContain("t3-terminal-drawer");
    terminal.createTab(100, 8);
    app.frame.redraw();

    // The terminal does take plain keys...
    app.press("x");
    expect(inputs).toEqual(["x"]);
    // ...but `editor.openFavorite` (Mod+O) is a capture command: it runs, and the terminal never sees it.
    inputs.length = 0;
    app.press("ctrl+o");
    expect(harness.calls).toContainEqual(["openEditor"]);
    expect(inputs).toEqual([]);
  });
});

describe("modals", () => {
  test("with Settings open, the palette chord opens the palette, as on web's settings route", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    installDrawerActions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+k");

    expect(harness.state.modal.kind).toBe("command-palette");
  });

  test("Settings is a page: the chat route's commands are not live over it, the app's commands are", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    installDrawerActions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+shift+o");
    expect(harness.calls.some(([name]) => name === "createThread" || name === "openNewThreadDialog")).toBe(false);

    app.press("ctrl+b");
    expect(harness.calls.some(([name]) => name === "toggleSidebar")).toBe(true);
  });

  test("a confirm dialog consumes a command chord without running it, and Enter still presses its button", () => {
    const harness = createParityHarness({
      modal: { kind: "confirm-thread-operation", operation: "archive", threadId: "thread-1", title: "Archive?", message: "Archive this thread?" },
    });
    installDrawerActions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+k");
    expect(harness.state.modal.kind).toBe("confirm-thread-operation");
    app.press("ctrl+shift+o");
    expect(harness.calls.some(([name]) => name === "createThread" || name === "openNewThreadDialog")).toBe(false);
    app.press("ctrl+b");
    expect(harness.calls.some(([name]) => name === "toggleSidebar")).toBe(false);

    // The first button is Cancel: Enter presses it, whatever the keymap binds Enter to.
    app.press("enter");
    expect(harness.state.modal.kind).toBe("none");
  });

  test("recording in the keybinding editor records Ctrl+K instead of opening the palette", () => {
    const session = createKeybindingEditSession({ command: "chat.new" });
    session.draft = { ...session.draft, isRecording: true };
    const harness = createParityHarness({ modal: { kind: "keybinding-editor", session } });
    installDrawerActions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+k");

    expect(harness.state.modal.kind).toBe("keybinding-editor");
    expect(session.draft).toMatchObject({ keyDraft: "mod+k", isRecording: false });

    // Once it stops recording the chord is a shortcut again, under the dialog as on web.
    app.press("ctrl+k");
    expect(harness.state.modal.kind).toBe("command-palette");
  });

  test("recording also keeps the capture scopes off the key: Ctrl+O records instead of opening the editor", () => {
    const session = createKeybindingEditSession({ command: "chat.new" });
    session.draft = { ...session.draft, isRecording: true };
    const harness = createParityHarness({ modal: { kind: "keybinding-editor", session } });
    installDrawerActions(harness);
    harness.actions.openEditor = () => {
      harness.calls.push(["openEditor"]);
    };
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+o");

    expect(harness.calls.some(([name]) => name === "openEditor")).toBe(false);
    expect(session.draft).toMatchObject({ keyDraft: "mod+o", isRecording: false });
  });

  test("a dialog's own keys still win over the shortcut they share", () => {
    const harness = createParityHarness({ modal: { kind: "command-palette" } });
    installDrawerActions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.type("settings");
    app.press("ctrl+k");

    // Ctrl+K is `commandPalette.toggle`: it closes the palette it opened from.
    expect(harness.state.modal.kind).toBe("none");
  });
});

describe("scopes", () => {
  test("a newer scope that does not handle the key's winning command is skipped", () => {
    // The usage page draws after the app-wide scopes, so its scope is the newest. It has no handler for
    // `sidebar.toggle`, so the key goes on to the app's scope instead of dying in the usage scope.
    const harness = createParityHarness({ activeView: "usage" });
    installDrawerActions(harness);
    const ranges: string[] = [];
    harness.actions.setUsageRange = (range) => ranges.push(range);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+b");
    expect(harness.calls.some(([name]) => name === "toggleSidebar")).toBe(true);

    // And the newest scope still wins for its own commands.
    app.press("ctrl+shift+2");
    expect(ranges).toEqual(["7d"]);
  });
});

describe("keymap", () => {
  test("a rebound command follows the keymap into the palette scope", () => {
    const harness = createParityHarness({
      resolvedKeybindings: T3Shared.Keybindings.compileResolvedKeybindingsConfig([{ key: "mod+x", command: "commandPalette.toggle" }] as never),
    });
    installDrawerActions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });

    app.press("ctrl+x");

    expect(harness.state.modal.kind).toBe("command-palette");
  });
});
