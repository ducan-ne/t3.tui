/**
 * The keyboard move (alt+up / alt+down) and the action sweep through the real runtime (`createLiveTuiStore`) with recorded
 * commands. Web has no keyboard reorder: the keys come from client-runtime's `createThreadMovePlanner`, as the mobile clients'
 * move buttons plan them, and the writes are `hooks/useThreadActions.ts` `reorderPinnedThread` / `reorderActiveThread`
 * (`thread.pin.reorder`, `thread.active.reorder`). The mouse drop is in `threadDropRuntime.test.ts`.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { deriveSidebarModel } from "../../src/state/sidebarProjection.ts";
import { DEFAULT_SERVER_SETTINGS, T3Shared } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";
const KEYS = T3Shared.PinOrderKey.generateSpreadPinOrderKeys(4);

const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});
// The inbox lists an arranged Active key only once the server stamped it (`activeOrderAt`, set when it saved the key).
const active = (id: string, index: number, overrides: Record<string, unknown> = {}) =>
  shell(id, { activeOrderKey: KEYS[index], activeOrderAt: "2026-01-02T00:00:00.000Z", ...overrides });
const pinned = (id: string, index: number, overrides: Record<string, unknown> = {}) =>
  shell(id, { pinnedAt: BASE, pinOrderKey: KEYS[index], ...overrides });

const project = () => ({
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
});
const config = () => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
});

const COMMANDS = ["pin", "unpin", "settle", "unsettle", "unsnooze", "reorderPin", "reorderActive"] as const;

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const flush = async () => {
  for (let tick = 0; tick < 8; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

function mounted(options: {
  readonly threads: readonly Record<string, unknown>[];
  readonly permissions?: readonly string[];
  readonly configLoaded?: boolean;
  readonly replies?: Partial<Record<(typeof COMMANDS)[number], (request: any) => Effect.Effect<unknown, unknown>>>;
}) {
  live = isolatedLiveStore("t3-thread-reorder");
  const { store, services } = live;
  connectEnvironments(
    services,
    { "env-a": config() },
    options.permissions ?? ["orchestration:operate"],
  );
  if (options.configLoaded === false) Reflect.set(services.server, "configValueAtom", () => Atom.make(null));
  Reflect.set(services.projects, "projectsAtom", Atom.make([project()] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make(options.threads as never));
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  for (const command of COMMANDS) {
    recordCommand(services.commands, command, (request) => {
      calls.push({ command, request });
      return options.replies?.[command]?.(request) ?? Effect.succeed(undefined);
    });
  }
  refreshProjection(store);
  const sent = (command: string) => calls.filter((call) => call.command === command);
  const listed = (section: "pinned" | "active") => {
    const inbox = deriveSidebarModel(store.getState(), { inboxMode: true }).inbox;
    return (section === "pinned" ? inbox.pinnedThreads : inbox.activeThreads).map((thread) => String(thread.id));
  };
  return { store, services, calls, sent, listed };
}

const orderKeyOf = (call: { readonly request: any } | undefined) => call?.request.input.orderKey as string;

describe("moving a thread in the Active list by key (useThreadActions reorderActiveThread)", () => {
  // Listed by key, not by id: c, b, a.
  const abc = () => [active("c", 0), active("b", 1), active("a", 2)];

  test("moving a thread down sends thread.active.reorder with a key between its new neighbours", async () => {
    const { store, sent, listed } = mounted({ threads: abc() });
    expect(listed("active")).toEqual(["c", "b", "a"]);
    store.actions.moveThread?.("c", "down");
    await flush();
    expect(sent("reorderActive")).toHaveLength(1);
    const call = sent("reorderActive")[0]!;
    expect(call.request).toEqual({ environmentId: "env-a", input: { threadId: "c", orderKey: expect.any(String) } });
    expect(orderKeyOf(call) > KEYS[1]! && orderKeyOf(call) < KEYS[2]!).toBe(true);
    expect(sent("reorderPin")).toHaveLength(0);
  });

  test("a thread at the edge of the list does not move: nothing is written", async () => {
    const { store, calls } = mounted({ threads: abc() });
    store.actions.moveThread?.("c", "up");
    store.actions.moveThread?.("a", "down");
    await flush();
    expect(calls).toEqual([]);
  });

  test("a read-only connection writes nothing and says so", async () => {
    const { store, calls } = mounted({ threads: abc(), permissions: ["orchestration:read"] });
    store.actions.moveThread?.("c", "down");
    await flush();
    expect(calls).toEqual([]);
    expect(store.getState().statusMessage).toBe("Could not move thread: This connection cannot change threads.");
  });

  test("an environment whose server config has not loaded writes nothing", async () => {
    const { store, calls } = mounted({ threads: abc(), configLoaded: false });
    store.actions.moveThread?.("c", "down");
    await flush();
    expect(calls).toEqual([]);
  });

  test("a failed key write reports 'Failed to reorder active threads' with the server's message", async () => {
    const { store } = mounted({
      threads: abc(),
      replies: { reorderActive: () => Effect.fail(new Error("boom")) },
    });
    store.actions.moveThread?.("c", "down");
    await flush();
    expect(store.getState().statusMessage).toContain("Failed to reorder active threads");
  });

  test("the moved row holds its new place while the write runs (the pending order hold)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { store, listed, sent } = mounted({
      threads: abc(),
      replies: { reorderActive: () => Effect.promise(() => gate) },
    });
    store.actions.moveThread?.("c", "down");
    await flush();
    expect(sent("reorderActive")).toHaveLength(1);
    expect(listed("active")).toEqual(["b", "c", "a"]);
    release();
    await flush();
  });
});

describe("moving a thread in the Pinned list by key (useThreadActions reorderPinnedThread)", () => {
  test("moving a pinned thread up sends thread.pin.reorder with a key above its neighbour", async () => {
    const { store, sent, listed } = mounted({ threads: [pinned("p3", 0), pinned("p2", 1), pinned("p1", 2)] });
    expect(listed("pinned")).toEqual(["p3", "p2", "p1"]);
    store.actions.moveThread?.("p1", "up");
    await flush();
    expect(sent("reorderPin")).toHaveLength(1);
    const call = sent("reorderPin")[0]!;
    expect(call.request).toEqual({ environmentId: "env-a", input: { threadId: "p1", orderKey: expect.any(String) } });
    expect(orderKeyOf(call) > KEYS[0]! && orderKeyOf(call) < KEYS[1]!).toBe(true);
    expect(sent("reorderActive")).toHaveLength(0);
  });
});

describe("sweeping a row's quick action over other rows (Sidebar startActionSweep onEnd)", () => {
  test("Settle settles every swept thread", async () => {
    const { store, sent } = mounted({ threads: [active("a", 0), active("b", 1), active("c", 2)] });
    store.actions.sweepThreads?.("settle", ["a", "b"], "active");
    await flush();
    expect(sent("settle").map((call) => call.request)).toEqual([
      { environmentId: "env-a", input: { threadId: "a" } },
      { environmentId: "env-a", input: { threadId: "b" } },
    ]);
  });

  test("Un-settle and Wake apply one command per swept thread", async () => {
    const settled = (id: string) => shell(id, { settledOverride: "settled", settledAt: BASE });
    const unsettled = mounted({ threads: [settled("s1"), settled("s2")] });
    unsettled.store.actions.sweepThreads?.("unsettle", ["s1", "s2"], "settled");
    await flush();
    expect(unsettled.sent("unsettle").map((call) => call.request.input)).toEqual([
      { threadId: "s1", reason: "user" },
      { threadId: "s2", reason: "user" },
    ]);
    live?.cleanup();
    const woken = mounted({ threads: [shell("z1", { snoozedUntil: FUTURE, snoozedAt: BASE }), shell("z2", { snoozedUntil: FUTURE, snoozedAt: BASE })] });
    woken.store.actions.sweepThreads?.("unsnooze", ["z1", "z2"], "snoozed");
    await flush();
    expect(woken.sent("unsnooze").map((call) => call.request.input)).toEqual([
      { threadId: "z1", reason: "user" },
      { threadId: "z2", reason: "user" },
    ]);
  });

  test("a thread that left the pressed row's section by the release is not swept (canApply, run again at the release)", async () => {
    const { store, sent } = mounted({ threads: [active("a", 0), pinned("b", 1), active("c", 2)] });
    store.actions.sweepThreads?.("settle", ["a", "b", "c"], "active");
    await flush();
    expect(sent("settle").map((call) => call.request.input.threadId)).toEqual(["a", "c"]);
  });

  test("a sweep over a read-only connection writes nothing", async () => {
    const { store, calls } = mounted({ threads: [active("a", 0), active("b", 1)], permissions: ["orchestration:read"] });
    store.actions.sweepThreads?.("settle", ["a", "b"], "active");
    await flush();
    expect(calls).toEqual([]);
  });
});
