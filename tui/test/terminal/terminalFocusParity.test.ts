import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { T3Composer } from "../../src/composer/index.ts";
import { createAnsiFallbackTerminalEmulator } from "../../src/terminal/ansiFallback.ts";
import {
  COMPOSER_FALLBACK_FOCUS_ID,
  TERMINAL_SURFACE_FOCUS_ID,
  TerminalDrawer,
  type TerminalDrawerProps,
} from "../../src/terminal/drawer.ts";
import type { TerminalDrawerState } from "../../src/terminal/types.ts";

function focusHarness() {
  let composerValue = "";
  const state: TerminalDrawerState = {
    tabs: [{ id: "one", title: "one", emulator: createAnsiFallbackTerminalEmulator({ cols: 40, rows: 5 }) }],
    activeTabId: "one",
    open: false,
    heightRows: 7,
  };
  const inputs: string[] = [];
  const props: TerminalDrawerProps = {
    id: "t3-terminal-drawer",
    state,
    actions: {
      onInput: (_tabId, data) => inputs.push(data),
      onResize: () => {},
      onCreateTab: () => {},
      onCloseTab: () => {},
      onSelectTab: () => {},
      onClear: () => {},
      onToggleDrawer: () => {
        state.open = !state.open;
      },
      onRestart: () => {},
    },
  };
  const app = createTestApp({
    columns: 72,
    rows: 16,
    mouse: true,
    view(frame) {
      T3Composer.Root(
        frame,
        {
          id: COMPOSER_FALLBACK_FOCUS_ID.replace(/\/field$/u, ""),
          value: composerValue,
          onValueChange(next) { composerValue = next; },
        },
        (composer) => T3Composer.Field(composer, { x: 0, y: 14, columns: 70, rows: 1 }),
      );
      TerminalDrawer.Root(frame, props);
    },
  });
  return { app, state, inputs, get composerValue() { return composerValue; } };
}

describe("terminal drawer focus transfer parity", () => {
  test("opening the drawer immediately focuses the terminal surface on the next render frame", () => {
    const host = focusHarness();
    expect(host.app.focused()).toBe(COMPOSER_FALLBACK_FOCUS_ID);
    host.state.open = true;
    host.app.resize(72, 16);
    expect(host.app.focused()).toBe(TERMINAL_SURFACE_FOCUS_ID);
  });

  test("typing while open dispatches PTY input rather than composer input", () => {
    const host = focusHarness();
    host.state.open = true;
    host.app.resize(72, 16);
    host.app.type("echo hi");
    expect(host.inputs.join("")).toBe("echo hi");
    expect(host.composerValue).toBe("");
  });

  test("Ctrl+J closes while the terminal has focus, is not encoded as LF input, and restores composer focus", () => {
    const host = focusHarness();
    host.state.open = true;
    host.app.resize(72, 16);
    expect(host.app.focused()).toBe(TERMINAL_SURFACE_FOCUS_ID);
    host.app.press("ctrl+j");
    expect(host.state.open).toBe(false);
    expect(host.inputs.join("")).not.toContain("\n");
    expect(host.app.focused()).toBe(COMPOSER_FALLBACK_FOCUS_ID);
  });

  test("Escape closes the drawer and restores the previous composer focus", () => {
    const host = focusHarness();
    host.state.open = true;
    host.app.resize(72, 16);
    host.app.press("escape");
    expect(host.state.open).toBe(false);
    expect(host.app.focused()).toBe(COMPOSER_FALLBACK_FOCUS_ID);
  });
});
