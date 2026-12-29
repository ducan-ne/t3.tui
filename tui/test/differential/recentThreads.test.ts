/** The recent-thread switcher's rules, compared with the web modules they are ported from. */
import { describe, expect, test } from "bun:test";

import type { KeybindingCommand } from "../../src/t3-bridge/index.ts";
import * as tui from "../../src/state/recentThreads.ts";
import { importWebLogic } from "./webLogic.ts";

const webSwitcher = await importWebLogic<any>("components/recentThreads/recentThreadSwitcher.logic.ts");
const webVisits = await importWebLogic<any>("components/recentThreads/recentThreadVisits.logic.ts");

const orders = [[], ["a"], ["a", "b"], ["a", "b", "c", "d"]];
const options = [false, true].flatMap((backwards) =>
  [false, true].flatMap((covered) => [0, 1, 2, 4].map((ownCount) => ({ backwards, covered, ownCount }))),
);
/** Web also tracks whether its delayed popup shows; the terminal draws the list at once. */
const comparable = (result: { state: { order: readonly string[]; highlight: number; covered: boolean } | null; switchTo: string | null }) => ({
  state: result.state === null ? null : { order: result.state.order, highlight: result.state.highlight, covered: result.state.covered },
  switchTo: result.switchTo,
});

describe("recentThreadSwitcher.logic", () => {
  test("opens and steps like web for every list length, direction and coverage", () => {
    for (const order of orders) {
      for (const option of options) {
        const ours = tui.openSwitcher(order, option);
        const theirs = webSwitcher.openSwitcher(order, option);
        expect([order, option, comparable(ours)]).toEqual([order, option, comparable(theirs)]);
        if (ours.state === null) continue;
        const events: tui.SwitcherEvent[] = [
          { type: "tab", backwards: false },
          { type: "tab", backwards: true },
          { type: "commit" },
          { type: "cancel" },
          ...order.map((_, index): tui.SwitcherEvent => ({ type: "choose", index })),
          { type: "choose", index: 99 },
        ];
        for (const event of events) {
          expect([order, option, event, comparable(tui.updateSwitcher(ours.state, event))]).toEqual([
            order,
            option,
            event,
            comparable(webSwitcher.updateSwitcher(theirs.state, event)),
          ]);
        }
      }
    }
  });

  test("reads a key-down like web", () => {
    const commands: (KeybindingCommand | null)[] = [null, "thread.recent.next", "thread.recent.previous", "chat.new"];
    for (const key of ["Escape", "Tab", "Enter", "k"]) {
      for (const ctrlKey of [false, true]) {
        for (const shiftKey of [false, true]) {
          for (const command of commands) {
            const press = { key, ctrlKey, shiftKey };
            expect([press, command, tui.switcherKeyEvent(press, command)]).toEqual([press, command, webSwitcher.switcherKeyEvent(press, command)]);
          }
        }
      }
    }
  });
});

describe("recentThreadVisits.logic", () => {
  test("lists visits first and tops the list up by recent use like web", () => {
    const fill = Array.from({ length: 14 }, (_, index) => ({ key: `t${index}`, recentUse: (index * 7) % 14 }));
    const visible = new Set(fill.map((candidate) => candidate.key).filter((key) => key !== "t3"));
    for (const visits of [[], ["t5", "gone", "t3", "t1"], fill.map((candidate) => candidate.key)]) {
      expect(tui.recentThreadList(visits, visible, fill)).toEqual(webVisits.recentThreadList(visits, visible, fill));
    }
    expect(tui.RECENT_THREAD_LIMIT).toBe(webVisits.RECENT_THREAD_LIMIT);
  });

  test("a visit moves its thread to the front", () => {
    expect(tui.recordThreadVisit(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]);
    expect(tui.recordThreadVisit([], "a")).toEqual(["a"]);
  });
});
