/**
 * The guard over one composer (web's `useComposerTypingGuard`): a request seen while typing is held until the idle
 * timer fires, typing again pushes the release back, and a scope change starts over but keeps the focus.
 */
import { describe, expect, test } from "bun:test";

import { COMPOSER_TYPING_IDLE_MS, createComposerTypingGuard } from "../../src/state/composerTypingGuard.ts";

function rig() {
  let now = 10_000;
  const timers: Array<{ at: number; run: () => void; live: boolean }> = [];
  const changes: string[][] = [];
  const guard = createComposerTypingGuard({
    now: () => now,
    schedule: (run, ms) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    onHeldChange: (held) => void changes.push([...held].sort()),
  });
  const advance = (ms: number) => {
    now += ms;
    for (const timer of timers) {
      if (timer.live && timer.at <= now) {
        timer.live = false;
        timer.run();
      }
    }
  };
  return { guard, advance, changes, liveTimers: () => timers.filter((timer) => timer.live).length };
}

describe("createComposerTypingGuard", () => {
  test("holds a request that arrives while typing, and releases it when typing has been idle", () => {
    const { guard, advance, changes } = rig();
    guard.observe("thread-a", []);
    guard.focus();
    guard.type();
    expect([...guard.observe("thread-a", ["req-1"])]).toEqual(["req-1"]);
    advance(COMPOSER_TYPING_IDLE_MS - 1);
    expect([...guard.held()]).toEqual(["req-1"]);
    advance(1);
    expect([...guard.held()]).toEqual([]);
    expect(changes).toEqual([[]]);
  });

  test("typing again pushes the release back", () => {
    const { guard, advance } = rig();
    guard.observe("thread-a", []);
    guard.focus();
    guard.type();
    guard.observe("thread-a", ["req-1"]);
    advance(1000);
    guard.type();
    advance(COMPOSER_TYPING_IDLE_MS - 1);
    expect([...guard.held()]).toEqual(["req-1"]);
    advance(1);
    expect([...guard.held()]).toEqual([]);
  });

  test("observing the same scope and ids again changes nothing; blur and send release at once", () => {
    const { guard, liveTimers } = rig();
    guard.observe("thread-a", []);
    guard.focus();
    guard.type();
    guard.observe("thread-a", ["req-1"]);
    guard.observe("thread-a", ["req-1"]);
    expect(liveTimers()).toBe(1);
    guard.send();
    expect([...guard.held()]).toEqual([]);
    expect(liveTimers()).toBe(0);
    guard.type();
    guard.observe("thread-a", ["req-1", "req-2"]);
    expect([...guard.held()]).toEqual(["req-2"]);
    guard.blur();
    expect([...guard.held()]).toEqual([]);
  });

  test("a new scope starts over but keeps the focus: what arrives there while typing is held", () => {
    const { guard } = rig();
    guard.observe("thread-a", []);
    guard.focus();
    guard.type();
    guard.observe("thread-b", []);
    // Typing is forgotten with the scope; the composer is still focused.
    expect([...guard.observe("thread-b", ["req-0"])]).toEqual([]);
    guard.type();
    expect([...guard.observe("thread-b", ["req-0", "req-1"])]).toEqual(["req-1"]);
  });
});
