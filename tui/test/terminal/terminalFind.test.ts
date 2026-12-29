import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { createAnsiFallbackTerminalEmulator } from "../../src/terminal/ansiFallback.ts";
import { TerminalDrawer, type TerminalDrawerProps } from "../../src/terminal/drawer.ts";
import { findTerminalMatches, stepTerminalMatch, terminalMatchSpan } from "../../src/terminal/find.ts";
import { createGhosttyVtTerminalEmulator, resolveGhosttyVtLibPath } from "../../src/terminal/ghosttyBackend.ts";
import type { TerminalDrawerState, TerminalEmulator, TerminalScreenSnapshot } from "../../src/terminal/types.ts";

const FIELD = "t3-terminal-find/field";

function emulatorWith(output: string, rows = 8): TerminalEmulator {
  const emulator = createAnsiFallbackTerminalEmulator({ cols: 60, rows, scrollbackLines: 10_000 });
  emulator.write(output);
  return emulator;
}

/** `needle` on rows 2 and 30 of 41, so the older one is deep in the scrollback. */
function log(): string {
  return Array.from({ length: 40 }, (_, row) => (row === 2 || row === 30 ? `needle row ${row}` : `plain row ${row}`))
    .map((line) => `${line}\r\n`)
    .join("");
}

function harness(emulators: readonly TerminalEmulator[] = [emulatorWith(log()), emulatorWith("other")]) {
  const state: TerminalDrawerState = {
    tabs: emulators.map((emulator, index) => ({ id: `tab${index}`, title: `tab${index}`, emulator })),
    activeTabId: "tab0",
    open: true,
    heightRows: 11,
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
      onSelectTab: (tabId) => {
        state.activeTabId = tabId;
      },
      onClear: () => {},
      onToggleDrawer: () => {
        state.open = !state.open;
      },
    },
  };
  let focused = "";
  let marked: { y: number; x0: number; x1: number }[] = [];
  const app = createTestApp({
    columns: 72,
    rows: 12,
    mouse: true,
    view: (frame) => {
      TerminalDrawer.Root(frame, props);
      focused = frame.focused;
      const active = frame.styles.style({ inverse: true, bold: true });
      // The cells the active-match style covers, below the header.
      marked = [];
      for (let y = 2; y < frame.rect.rows; y += 1) {
        const columns: number[] = [];
        for (let x = 0; x < frame.rect.columns; x += 1) {
          if (frame.cells.styles[y * frame.cells.columns + x] === active) columns.push(x);
        }
        if (columns.length > 0) marked.push({ y, x0: columns[0]!, x1: columns.at(-1)! + 1 });
      }
    },
  });
  const highlighted = () => marked.map(({ y, x0, x1 }) => app.screen()[y]!.slice(x0, x1));
  const screen = () => app.screen().join("\n");
  const click = (label: string) => {
    const y = app.screen().findIndex((line) => line.includes(label));
    const x = app.screen()[y]!.indexOf(label);
    app.input(`\x1b[<0;${x + 2};${y + 1}M\x1b[<0;${x + 2};${y + 1}m`);
  };
  const open = () => app.press("ctrl+shift+f");
  const type = (text: string) => app.type(text);
  const press = (key: string) => app.press(key);
  return { app, state, inputs, screen, click, open, type, press, focused: () => focused, highlighted, marked: () => marked };
}

describe("terminal find matching", () => {
  test("finds every occurrence, top to bottom, ignoring case", () => {
    expect(findTerminalMatches(["Foo foo", "bar", "FOO"], "foo")).toEqual([
      { row: 0, index: 0 },
      { row: 0, index: 1 },
      { row: 2, index: 0 },
    ]);
    expect(findTerminalMatches(["foo"], "")).toEqual([]);
  });

  test("a step continues from the current match after output moved the list", () => {
    const current = { row: 4, index: 0 };
    const matches = [{ row: 1, index: 0 }, { row: 4, index: 0 }, { row: 9, index: 0 }];
    expect(stepTerminalMatch(current, matches, true)).toBe(2);
    expect(stepTerminalMatch(current, matches, false)).toBe(0);
    // The current match is gone: forward takes the next one after its place, backward the one before.
    expect(stepTerminalMatch({ row: 3, index: 0 }, matches, true)).toBe(1);
    expect(stepTerminalMatch({ row: 3, index: 0 }, matches, false)).toBe(0);
    expect(stepTerminalMatch({ row: 9, index: 0 }, matches, true)).toBe(0);
    expect(stepTerminalMatch(current, [], true)).toBe(-1);
  });

  test("wide characters count two cells", () => {
    expect(terminalMatchSpan("漢字 ab", "ab", 0)).toEqual({ column: 5, text: "ab" });
    expect(terminalMatchSpan("👍 漢字x", "字x", 0)).toEqual({ column: 5, text: "字x" });
    expect(terminalMatchSpan("ab", "ab", 1)).toBeNull();
  });
});

describe("terminal find bar", () => {
  test("Ctrl+F goes to the shell; Ctrl+Shift+F opens the bar, whose keys never do", () => {
    const h = harness();
    h.press("ctrl+f");
    expect(h.inputs).toEqual(["\x06"]);
    h.open();
    expect(h.focused()).toBe(FIELD);
    expect(h.screen()).toContain("Find in terminal");
    h.type("needle");
    for (const key of ["enter", "shift+enter", "up", "down", "left", "tab", "ctrl+c", "ctrl+f", "ctrl+shift+f"]) h.press(key);
    h.app.input("\x1b[200~pasted\x1b[201~");
    expect(h.inputs).toEqual(["\x06"]);
  });

  test("the newest match is first, shown and highlighted; steps wrap and scroll the scrollback", () => {
    const h = harness();
    h.open();
    h.type("needle");
    expect(h.screen()).toContain("2/2");
    expect(h.screen()).toContain("needle row 30");
    expect(h.highlighted()).toEqual(["needle"]);
    h.press("shift+enter");
    expect(h.screen()).toContain("1/2");
    expect(h.screen()).toContain("needle row 2");
    expect(h.screen()).toContain("scrolled");
    expect(h.highlighted()).toEqual(["needle"]);
    h.press("enter");
    expect(h.screen()).toContain("2/2");
    expect(h.screen()).toContain("needle row 30");
    h.click("[↑]");
    expect(h.screen()).toContain("1/2");
    h.click("[↓]");
    expect(h.screen()).toContain("2/2");
  });

  test("a step searches again, so new output is counted and the current match stays put", () => {
    const h = harness();
    h.open();
    h.type("needle");
    h.state.tabs[0]!.emulator.write("needle again\r\n");
    h.press("enter");
    expect(h.screen()).toContain("3/3");
    expect(h.screen()).toContain("needle again");
    expect(h.highlighted()).toEqual(["needle"]);
  });

  test("no match shows 0/0 and highlights nothing; an empty query shows no count", () => {
    const h = harness();
    h.open();
    expect(h.screen()).not.toContain("0/0");
    h.type("absent");
    expect(h.screen()).toContain("0/0");
    expect(h.highlighted()).toEqual([]);
  });

  test("the highlight covers the cells of wide characters", () => {
    const h = harness([emulatorWith("漢字 ab 👍字x\r\n")]);
    h.open();
    h.type("字x");
    expect(h.marked().map(({ x0, x1 }) => [x0, x1])).toEqual([[10, 13]]);
  });

  test("a match does not span a soft wrap", () => {
    const h = harness([emulatorWith(`${"a".repeat(57)}needle\r\n`)]);
    h.open();
    h.type("needle");
    expect(h.screen()).toContain("0/0");
  });

  test("Escape closes, returns focus to the terminal and leaves the viewport on the match", () => {
    const h = harness();
    h.open();
    h.type("needle");
    h.press("shift+enter");
    h.press("escape");
    expect(h.screen()).not.toContain("Find:");
    expect(h.state.open).toBe(true);
    expect(h.focused()).toBe("t3-terminal-drawer/viewport");
    expect(h.screen()).toContain("needle row 2");
    expect(h.highlighted()).toEqual([]);
    h.type("x");
    expect(h.inputs).toEqual(["x"]);
    expect(h.screen()).not.toContain("scrolled");
  });

  test("the header button opens the bar and [Esc] closes it", () => {
    const h = harness();
    h.click("[find]");
    expect(h.focused()).toBe(FIELD);
    h.click("[Esc]");
    expect(h.screen()).not.toContain("Find:");
    expect(h.focused()).toBe("t3-terminal-drawer/viewport");
  });

  test("another terminal starts without the bar", () => {
    const h = harness();
    h.open();
    h.type("needle");
    h.click("tab1");
    expect(h.screen()).not.toContain("Find:");
    expect(h.focused()).toBe("t3-terminal-drawer/viewport");
  });
});

const text = (lines: TerminalScreenSnapshot["lines"]) => lines.map((line) => line.map((span) => span.text).join(""));

describe.each([
  ["fallback", () => createAnsiFallbackTerminalEmulator({ cols: 40, rows: 4, scrollbackLines: 10_000 })],
  ...(resolveGhosttyVtLibPath() === null
    ? []
    : [["libghostty-vt", () => createGhosttyVtTerminalEmulator({ cols: 40, rows: 4 })!] as const]),
] as const)("%s history", (_name, create) => {
  const filled = () => {
    const emulator = create();
    emulator.write(Array.from({ length: 50 }, (_, row) => `row${row}\r\n`).join(""));
    return emulator;
  };

  test("reads scrollback and screen in order and leaves the viewport where it was", () => {
    const emulator = filled();
    emulator.scrollViewport(10);
    const before = text(emulator.snapshot().lines);
    const history = emulator.history();
    expect(history.slice(0, 50)).toEqual(Array.from({ length: 50 }, (_, row) => `row${row}`));
    expect(history).toHaveLength(emulator.snapshot().scrollbackLines + 4);
    expect(emulator.viewportOffset).toBe(10);
    expect(text(emulator.snapshot().lines)).toEqual(before);
  });

  test("a scrolled viewport stays on its rows while output arrives", () => {
    const emulator = filled();
    emulator.scrollViewport(10);
    const before = text(emulator.snapshot().lines);
    emulator.write("x\r\ny\r\nz\r\n");
    expect(emulator.viewportOffset).toBe(13);
    emulator.history();
    expect(text(emulator.snapshot().lines)).toEqual(before);
    emulator.scrollViewport(-Number.MAX_SAFE_INTEGER);
    expect(emulator.viewportOffset).toBe(0);
    expect(text(emulator.snapshot().lines)).toContain("z");
  });
});
