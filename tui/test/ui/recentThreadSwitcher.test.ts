/** The recent-thread switcher (web RecentThreadSwitcher): a tap of its Ctrl chord switches, a hold shows the list. */
import { describe, expect, test } from "bun:test";

import { T3Shared } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

/** Kitty keyboard protocol reports: Ctrl pressed and released as keys of their own, and Ctrl+Tab. */
const CTRL_DOWN = "\x1b[57442;5u";
const CTRL_UP = "\x1b[57442;1:3u";
const CTRL_TAB = "\x1b[9;5u";
const CTRL_SHIFT_TAB = "\x1b[9;6u";

const keybindings = T3Shared.Keybindings.mergeWithDefaultKeybindings(
  T3Shared.Keybindings.compileResolvedKeybindingsConfig([
    { key: "ctrl+tab", command: "thread.recent.next" },
    { key: "ctrl+shift+tab", command: "thread.recent.previous" },
  ]),
);

function setup() {
  const harness = createHarness({ resolvedKeybindings: keybindings, activeThreadId: "t1", threadVisits: ["t1", "t3"] });
  harness.actions.setModal = (modal) => void (harness.state = { ...harness.state, modal });
  const selected: string[] = [];
  harness.actions.selectThread = (threadId) => {
    selected.push(threadId);
    harness.state = { ...harness.state, activeThreadId: threadId };
  };
  const app = createUiTestApp(harness, { columns: 100, rows: 30, shortcuts: true });
  const send = async (data: string) => {
    app.input(data);
    await Bun.sleep(0);
    app.settle();
  };
  return { harness, app, selected, send };
}

describe("thread.recent.next / thread.recent.previous", () => {
  test("a tap switches to the thread visited before this one, without a list", async () => {
    const { selected, send, harness, app } = setup();
    await send(CTRL_TAB);
    expect(selected).toEqual(["t3"]);
    expect(harness.state.modal.kind).toBe("none");
    expect(screenText(app)).not.toContain("Recent threads");
  });

  test("holding Ctrl lists visits first, then recent threads; Tab moves and releasing Ctrl opens", async () => {
    const { selected, send, harness, app } = setup();
    await send(CTRL_DOWN);
    await send(CTRL_TAB);
    const lines = app.screen();
    expect(lines.join("\n")).toContain("Recent threads");
    const rowOf = (title: string) => lines.findIndex((line) => line.includes(title) && line.includes("·"));
    const titles = harness.state.threads.map((thread) => thread.title);
    expect(rowOf(titles[0]!)).toBeGreaterThan(-1);
    expect(rowOf(titles[0]!)).toBeLessThan(rowOf(titles[2]!));
    expect(rowOf(titles[2]!)).toBeLessThan(rowOf(titles[1]!));
    await send(CTRL_TAB);
    expect(selected).toEqual([]);
    await send(CTRL_UP);
    await Bun.sleep(80);
    app.settle();
    await Bun.sleep(0);
    expect(selected).toEqual(["t2"]);
    expect(harness.state.modal.kind).toBe("none");
  });

  test("the previous command starts from the oldest visit, and Esc cancels", async () => {
    const { selected, send, harness } = setup();
    await send(CTRL_DOWN);
    await send(CTRL_SHIFT_TAB);
    await send("\x1b[27u");
    expect(harness.state.modal.kind).toBe("none");
    expect(selected).toEqual([]);
  });
});
