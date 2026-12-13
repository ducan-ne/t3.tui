/**
 * The typing guard's transitions against web's own `composerTypingGuard.ts`: the same event sequences through
 * both must leave the same state.
 */
import { describe, expect, test } from "bun:test";

import {
  COMPOSER_TYPING_IDLE_MS,
  createComposerTypingGuardState,
  updateComposerTypingGuard,
  type TypingGuardEvent,
} from "../../src/state/composerTypingGuard.ts";
import { importWebLogic } from "./webLogic.ts";

const web = await importWebLogic<{
  COMPOSER_TYPING_IDLE_MS: number;
  createComposerTypingGuardState(): unknown;
  updateComposerTypingGuard(state: unknown, event: TypingGuardEvent): unknown;
}>("components/chat/composerTypingGuard.ts");

const snapshot = (state: any) => ({
  seen: [...state.seen].sort(),
  held: [...state.held].sort(),
  focused: state.focused,
  lastTypedAt: state.lastTypedAt,
});

const sequences: ReadonlyArray<readonly [string, readonly TypingGuardEvent[]]> = [
  ["a request while typing in a focused composer is held", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1500 }]],
  ["a request after the idle time is not held", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1000 + COMPOSER_TYPING_IDLE_MS }]],
  ["a request while the composer is not focused is not held", [{ type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1100 }]],
  ["a seen request is never held later", [{ type: "requests", requestIds: ["a"], now: 0 }, { type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a", "b"], now: 1100 }]],
  ["a held request that is answered elsewhere leaves the held set", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a", "b"], now: 1100 }, { type: "requests", requestIds: ["b"], now: 1200 }]],
  ["idle releases what is held", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1100 }, { type: "idle" }]],
  ["send releases what is held and forgets the typing", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1100 }, { type: "send" }, { type: "requests", requestIds: ["a", "b"], now: 1200 }]],
  ["blur releases and unfocuses", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1100 }, { type: "blur" }, { type: "requests", requestIds: ["a", "b"], now: 1200 }]],
  ["the same ids again change nothing", [{ type: "focus" }, { type: "type", now: 1000 }, { type: "requests", requestIds: ["a"], now: 1100 }, { type: "requests", requestIds: ["a"], now: 1200 }]],
];

describe("composer typing guard matches web's", () => {
  test("the idle time", () => {
    expect(COMPOSER_TYPING_IDLE_MS).toBe(web.COMPOSER_TYPING_IDLE_MS);
  });
  test("the initial state", () => {
    expect(snapshot(createComposerTypingGuardState())).toEqual(snapshot(web.createComposerTypingGuardState()));
  });
  for (const [name, events] of sequences) {
    test(name, () => {
      let ours = createComposerTypingGuardState();
      let theirs = web.createComposerTypingGuardState();
      for (const event of events) {
        ours = updateComposerTypingGuard(ours, event);
        theirs = web.updateComposerTypingGuard(theirs, event);
        expect(snapshot(ours)).toEqual(snapshot(theirs));
      }
    });
  }
});
