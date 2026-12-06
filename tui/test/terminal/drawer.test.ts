import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { createAnsiFallbackTerminalEmulator } from "../../src/terminal/ansiFallback.ts";
import { TerminalDrawer, type TerminalDrawerProps } from "../../src/terminal/drawer.ts";
import type { TerminalDrawerState, TerminalTabState } from "../../src/terminal/types.ts";

type Call = readonly [string, ...unknown[]];

function tab(id: string, title = id): TerminalTabState {
  return { id, title, emulator: createAnsiFallbackTerminalEmulator({ cols: 30, rows: 5 }) };
}

function harness(initialTabs: readonly TerminalTabState[] = [tab("one"), tab("two")]) {
  const state: TerminalDrawerState = {
    tabs: [...initialTabs],
    activeTabId: initialTabs[0]?.id ?? "",
    open: true,
    heightRows: 7,
  };
  const calls: Call[] = [];
  const props: TerminalDrawerProps = {
    state,
    actions: {
      onInput: (tabId, data) => calls.push(["input", tabId, data]),
      onResize: (tabId, cols, rows) => calls.push(["resize", tabId, cols, rows]),
      onCreateTab: () => {
        calls.push(["create"]);
        const created = tab(`tab${state.tabs.length + 1}`);
        state.tabs = [...state.tabs, created];
        state.activeTabId = created.id;
      },
      onCloseTab: (tabId) => {
        calls.push(["close", tabId]);
        state.tabs = state.tabs.filter((candidate) => candidate.id !== tabId);
        if (state.activeTabId === tabId) state.activeTabId = state.tabs[0]?.id ?? "";
      },
      onSelectTab: (tabId) => {
        calls.push(["select", tabId]);
        state.activeTabId = tabId;
      },
      onClear: (tabId) => {
        calls.push(["clear", tabId]);
        state.tabs.find((candidate) => candidate.id === tabId)?.emulator.write("\x1b[H\x1b[2J\x1b[3J");
      },
      onToggleDrawer: () => {
        calls.push(["toggle"]);
        state.open = !state.open;
      },
      onRestart: (tabId) => calls.push(["restart", tabId]),
    },
  };
  const app = createTestApp({
    columns: 72,
    rows: 10,
    mouse: true,
    view: (frame) => {
      TerminalDrawer.Root(frame, props);
    },
  });
  return { app, state, calls, props };
}

describe("TerminalDrawer", () => {
  test("renders the tab bar, active terminal output, backend badge, and close hint", () => {
    const { app, state } = harness();
    state.tabs[0]?.emulator.write("first output");
    state.tabs[1]?.emulator.write("second output");
    app.resize(72, 10);
    const screen = app.screen().join("\n");
    expect(screen).toContain("[+]");
    expect(screen).toContain("one");
    expect(screen).toContain("two");
    expect(screen).toContain("[clear]");
    expect(screen).toContain("vt");
    expect(screen).toContain("Esc/Ctrl+J close");
    expect(screen).toContain("first output");
    expect(screen).not.toContain("second output");
  });

  test("forwards typing, enter, arrows, paste, and Ctrl+C as exact VT bytes", () => {
    const { app, calls } = harness();
    app.type("abc");
    app.press("enter");
    app.press("up");
    app.press("ctrl+c");
    app.input("\x1b[200~pasted\x1b[201~");
    const input = calls.filter((call) => call[0] === "input").map((call) => call[2]).join("");
    expect(input).toContain("abc\r\x1b[A\x03");
    expect(input).toContain("\x1b[200~pasted\x1b[201~");
    expect(calls.filter((call) => call[0] === "input").every((call) => call[1] === "one")).toBe(true);
  });

  test("creates and selects tabs with Ctrl+Shift+T and Alt+digit", () => {
    const { app, state, calls } = harness();
    app.press("ctrl+shift+t");
    expect(calls.some((call) => call[0] === "create")).toBe(true);
    expect(state.activeTabId).toBe("tab3");
    app.press("alt+1");
    expect(calls).toContainEqual(["select", "one"]);
    expect(state.activeTabId).toBe("one");
  });

  test("supports mouse clicks for new tab, tab switching, close, and clear", () => {
    const { app, state, calls } = harness();
    // Row 0 is the top separator border; the tab header sits on row 1.
    app.click(0, 1);
    expect(calls.some((call) => call[0] === "create")).toBe(true);

    const first = app.find("one");
    expect(first).not.toBeNull();
    app.click(first!.x + 1, first!.y);
    expect(calls).toContainEqual(["select", "one"]);
    expect(state.activeTabId).toBe("one");

    const two = app.find("two");
    if (two) app.click(two.x + 4, two.y);
    expect(calls.some((call) => call[0] === "close")).toBe(true);

    const clear = app.find("[clear]");
    if (clear) app.click(clear.x, clear.y);
    expect(calls.some((call) => call[0] === "clear")).toBe(true);
  });

  test("renders observe, restart, running, and error affordances", () => {
    const { app, state, calls } = harness();
    const first = state.tabs[0]!;
    state.tabs = [
      {
        ...first,
        mode: "observe",
        status: "exited",
        error: "open failed: socket exploded",
        canRestart: true,
        hasRunningSubprocess: true,
      },
      ...state.tabs.slice(1),
    ];
    app.resize(72, 10);
    const screen = app.screen().join("\n");
    expect(screen).toContain("●");
    expect(screen).toContain("[observe]");
    expect(screen).toContain("[Restart]");
    expect(screen).toContain("terminal error: open failed: socket exploded");

    const restart = app.find("[Restart]");
    expect(restart).not.toBeNull();
    app.click(restart!.x, restart!.y);
    expect(calls).toContainEqual(["restart", "one"]);
  });

  test("fires onResize from viewport dimensions and app.resize", () => {
    const { app, calls } = harness();
    calls.length = 0;
    app.resize(50, 10);
    const resize = calls.find((call) => call[0] === "resize");
    // heightRows 7 = 1-row top separator + 1-row header + 5 viewport rows (rows - 2).
    expect(resize).toEqual(["resize", "one", 50, 5]);
  });

  test("close chords toggle the drawer and mouse wheel scrolls without being sent as input", () => {
    const { app, calls } = harness();
    app.press("escape");
    expect(calls).toContainEqual(["toggle"]);
    const inputsBefore = calls.filter((call) => call[0] === "input").length;
    app.wheel(10, 3, "up");
    expect(calls.filter((call) => call[0] === "input")).toHaveLength(inputsBefore);
  });
});
