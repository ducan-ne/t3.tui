import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { AtomRegistry } from "effect/reactivity";

import {
  activeProjectScopeAtom,
  canSnoozeEffect,
  clearProjectScope,
  filterProjectsByScope,
  InvalidCustomSnoozeError,
  makeScopedProjectKey,
  resolveCustomSnoozeEffect,
  resolveSnoozePresetsEffect,
  pickSnoozePresetEffect,
  runConfirmationGatedThreadOperation,
  scopedProjectKeysAtom,
  ThreadOperationConfirmationRequiredError,
  toggleProjectScope,
} from "../../src/state/threadOperations.ts";

const settings = {
  snoozePresets: [
    { kind: "after" as const, minutes: 60 },
    { kind: "at" as const, day: "tomorrow" as const, time: "09:00" },
  ],
  confirmThreadDelete: true,
  confirmThreadArchive: true,
  confirmThreadUnpin: true,
};

async function failureOf<E>(effect: Effect.Effect<unknown, E>): Promise<E> {
  const exit = await Effect.runPromiseExit(effect);
  if (!Exit.isFailure(exit)) throw new Error("expected failure");
  return Cause.squash(exit.cause) as E;
}

describe("thread operations", () => {
  test("snooze presets compute exact upstream snoozedUntil values", async () => {
    const now = new Date("2026-12-05T10:15:30");
    const presets = await Effect.runPromise(resolveSnoozePresetsEffect(settings, now));
    const first = presets.find((preset) => preset.id === "after:60");
    expect(first?.snoozedUntil).toBe(new Date(now.getTime() + 60 * 60_000).toISOString());
    expect(first?.label).toBe("In 1 hour");
    expect(presets.at(-1)?.id).toBe("indefinite");

    const picked = await Effect.runPromise(
      pickSnoozePresetEffect({ clientSettings: settings, shown: presets, id: "after:60", now: new Date(now.getTime() + 5_000) }),
    );
    expect(picked?.snoozedUntil).toBe(new Date(now.getTime() + 5_000 + 60 * 60_000).toISOString());
  });

  test("custom snooze accepts a future date/time and rejects invalid or past input with typed errors", async () => {
    const now = new Date("2026-12-05T10:00:00");
    const valid = await Effect.runPromise(
      resolveCustomSnoozeEffect({ mode: "duration", amount: "2", unit: "hours" }, now),
    );
    expect(valid).toBe(new Date(now.getTime() + 2 * 60 * 60_000).toISOString());

    const invalidDate = await failureOf(
      resolveCustomSnoozeEffect({ mode: "date", date: "2026-02-31", time: "09:00" }, now),
    );
    expect(invalidDate).toBeInstanceOf(InvalidCustomSnoozeError);
    const past = await failureOf(
      resolveCustomSnoozeEffect({ mode: "date", date: "2026-12-05", time: "09:59" }, now),
    );
    expect(past).toBeInstanceOf(InvalidCustomSnoozeError);
  });

  test("canSnooze gates queued/running and pending-approval threads through upstream logic", async () => {
    const now = "2026-12-05T12:00:00.000Z";
    const base = {
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      pendingGuestMessageCount: 0,
      latestUserMessageAt: null,
      latestTurn: null,
      latestRun: null,
      session: null,
      runtime: null,
      source: { pendingRuntimeRequest: null },
    };
    await expect(Effect.runPromise(canSnoozeEffect(base, now))).resolves.toBe(true);
    await expect(
      Effect.runPromise(canSnoozeEffect({ ...base, hasPendingApprovals: true }, now)),
    ).resolves.toBe(false);
    await expect(
      Effect.runPromise(
        canSnoozeEffect({ ...base, runtime: { status: "starting" as const, updatedAt: now } }, now),
      ),
    ).resolves.toBe(false);
  });

  test("confirmation settings gate delete/archive/unpin and cancellation does not run commands", async () => {
    let ran = 0;
    const run = () => Effect.sync(() => ++ran);
    const cancelled = await Effect.runPromise(
      runConfirmationGatedThreadOperation({
        operation: "delete",
        threadId: "t1",
        title: "Thread",
        settings,
        confirm: () => Effect.succeed(false),
        run,
      }),
    );
    expect(cancelled).toEqual({ _tag: "cancelled" });
    expect(ran).toBe(0);

    const completed = await Effect.runPromise(
      runConfirmationGatedThreadOperation({
        operation: "archive",
        threadId: "t1",
        title: "Thread",
        settings,
        confirm: (request) => {
          expect(request.message).toContain('Archive thread "Thread"?');
          return Effect.succeed(true);
        },
        run,
      }),
    );
    expect(completed).toEqual({ _tag: "completed", value: 1 });

    const missingConfirmation = await failureOf(
      runConfirmationGatedThreadOperation({
        operation: "unpin",
        threadId: "t1",
        settings,
        run,
      }),
    );
    expect(missingConfirmation).toBeInstanceOf(ThreadOperationConfirmationRequiredError);

    const unconfirmed = await Effect.runPromise(
      runConfirmationGatedThreadOperation({
        operation: "delete",
        threadId: "t1",
        settings: { ...settings, confirmThreadDelete: false },
        run,
      }),
    );
    expect(unconfirmed).toEqual({ _tag: "completed", value: 2 });
  });

  test("project scope multi-select atom toggles, filters, and clears", async () => {
    const registry = AtomRegistry.make();
    try {
      const p1 = makeScopedProjectKey({ environmentId: "env", projectId: "p1" });
      const p2 = makeScopedProjectKey({ environmentId: "env", projectId: "p2" });
      await Effect.runPromise(toggleProjectScope(registry, p1));
      await Effect.runPromise(toggleProjectScope(registry, p2));
      expect(registry.get(scopedProjectKeysAtom)).toEqual(new Set([p1, p2]));
      await Effect.runPromise(toggleProjectScope(registry, p1));
      expect(registry.get(scopedProjectKeysAtom)).toEqual(new Set([p2]));
      const rows = [
        { environmentId: "env", projectId: "p1", title: "one" },
        { environmentId: "env", projectId: "p2", title: "two" },
      ];
      expect(filterProjectsByScope(rows, registry.get(activeProjectScopeAtom))).toEqual([rows[1]!]);
      await Effect.runPromise(clearProjectScope(registry));
      expect(registry.get(activeProjectScopeAtom)).toBeNull();
      expect(filterProjectsByScope(rows, registry.get(activeProjectScopeAtom))).toHaveLength(2);
    } finally {
      registry.dispose();
    }
  });
});
