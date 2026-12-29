import { describe, expect, test } from "bun:test";
import { T3State } from "../../src/t3-bridge/index.ts";
import { resolveComposerSubmission } from "../../src/state/composerProjection.ts";

const key = (ctrl = false, shift = false) => ({ ctrl, shift, alt: false });
const upstream = (running: boolean, alternateModifier = false, activeTurnDefault: "steer" | "queue" = "steer", canSteer = true) =>
  T3State.ComposerDispatchState.resolveComposerDispatchMode({ running, alternateModifier, activeTurnDefault, canSteer });

describe("composer dispatch Desktop parity", () => {
  test("enter submits with plain Enter", () => {
    const resolved = resolveComposerSubmission({ fork: false, prompt: "one", sendShortcut: "enter", key: key() });
    expect(resolved.action).toBe("submit");
    expect(resolved.dispatchMode).toBe(upstream(false));
  });
  test("mod-enter requires the modifier and plain Enter inserts a newline", () => {
    expect(resolveComposerSubmission({ fork: false, prompt: "one", sendShortcut: "mod-enter", key: key() }).action).toBe("newline");
    expect(resolveComposerSubmission({ fork: false, prompt: "one", sendShortcut: "mod-enter", key: key(true) }).action).toBe("submit");
  });
  test("mod-enter-multiline requires the modifier only after a newline exists", () => {
    expect(resolveComposerSubmission({ fork: false, prompt: "one", sendShortcut: "mod-enter-multiline", key: key() }).action).toBe("submit");
    expect(resolveComposerSubmission({ fork: false, prompt: "one\ntwo", sendShortcut: "mod-enter-multiline", key: key() }).action).toBe("newline");
    expect(resolveComposerSubmission({ fork: false, prompt: "one\ntwo", sendShortcut: "mod-enter-multiline", key: key(true) }).action).toBe("submit");
  });
  test("steer and queue follow-up behavior match upstream while running", () => {
    expect(resolveComposerSubmission({ fork: false, prompt: "x", running: true, activeTurnDefault: "steer" }).dispatchMode).toBe(upstream(true, false, "steer"));
    expect(resolveComposerSubmission({ fork: false, prompt: "x", running: true, activeTurnDefault: "queue" }).dispatchMode).toBe(upstream(true, false, "queue"));
  });
  test("alternate modifier inverts queue and steer exactly like upstream", () => {
    expect(resolveComposerSubmission({ fork: false, prompt: "x", running: true, alternateModifier: true, activeTurnDefault: "steer" }).dispatchMode).toBe(upstream(true, true, "steer"));
    expect(resolveComposerSubmission({ fork: false, prompt: "x", running: true, alternateModifier: true, activeTurnDefault: "queue" }).dispatchMode).toBe(upstream(true, true, "queue"));
  });
  test("compaction blocks steering through the upstream predicate", () => {
    const compaction = { compactCommandIsActive: true };
    const resolved = resolveComposerSubmission({ fork: false, prompt: "x", running: true, activeTurnDefault: "steer", compaction });
    expect(resolved.blockedByCompaction).toBe(T3State.ComposerDispatchState.compactionBlocksSteering({ compactCommandIsActive: true, compactionRunning: false, steersDuringCompaction: false, run: undefined as never, messages: [] as never }));
    expect(resolved.dispatchMode).toBe(upstream(true, false, "steer", !resolved.blockedByCompaction));
  });
});
