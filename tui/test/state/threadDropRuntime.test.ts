/**
 * A mouse drop through the real runtime (`createLiveTuiStore`) with recorded commands: `components/Sidebar.tsx`
 * `handleThreadDragEnd` plans the drop with `planSidebarThreadDrop` and writes its steps in order (`unpinThread`,
 * `unsettleThread`, `unsnoozeThread`, `pinThread` with the planned key, `settleThread`, one `reorderActiveThread` /
 * `reorderPinnedThread` per assignment, then `setThreadGroup`), holding the drop on screen with `optimisticDrop`.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { sidebarMarkerId, type SidebarListItem, type SidebarListMarker, type SidebarSection } from "../../src/state/sidebarDrop.ts";
import { deriveSidebarModel } from "../../src/state/sidebarProjection.ts";
import { DEFAULT_SERVER_SETTINGS, T3Shared, T3State } from "../../src/t3-bridge/index.ts";
import type { ThreadDropRequest } from "../../src/ui/types.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const STAMPED = "2026-01-02T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";
const KEYS = T3Shared.PinOrderKey.generateSpreadPinOrderKeys(4);
const GROUP = { id: "grp", name: "Group" };

const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});
// The inbox lists an arranged Active key only once the server stamped it (`activeOrderAt`).
const active = (id: string, index: number, overrides: Record<string, unknown> = {}) =>
  shell(id, { activeOrderKey: KEYS[index], activeOrderAt: STAMPED, ...overrides });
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

const COMMANDS = ["pin", "unpin", "settle", "unsettle", "unsnooze", "reorderPin", "reorderActive", "setGroup"] as const;
type CommandName = (typeof COMMANDS)[number];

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
  readonly groups?: boolean;
  readonly replies?: Partial<Record<CommandName, (request: any) => Effect.Effect<unknown, unknown>>>;
}) {
  live = isolatedLiveStore("t3-thread-drop");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config() }, options.permissions ?? ["orchestration:operate"]);
  if (options.configLoaded === false) Reflect.set(services.server, "configValueAtom", () => Atom.make(null));
  Reflect.set(services.server, "threadGroupsEnabledAtom", () => Atom.make(options.groups === true));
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
  const sent = (command: CommandName) => calls.filter((call) => call.command === command);
  const model = () => deriveSidebarModel(store.getState(), { inboxMode: true }).inbox;
  const listed = (section: "pinned" | "active") => (section === "pinned" ? model().pinnedThreads : model().activeThreads).map((thread) => String(thread.id));
  return { store, services, calls, sent, listed };
}

const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
const key = (id: string) => `env-a:${id}`;
const row = (id: string, section: SidebarSection, extra: { group?: string; hidden?: true } = {}): SidebarListItem => ({
  kind: "thread", key: key(id), section, ...extra,
});

/** The list web builds (`sidebarListItems`) from the rows of each section. */
function list(sections: { pinned?: SidebarListItem[]; active?: SidebarListItem[]; snoozed?: SidebarListItem[]; working?: SidebarListItem[]; settled?: SidebarListItem[] }): SidebarListItem[] {
  return [
    marker("pinned-header"), ...(sections.pinned ?? []), marker("pinned-divider"), marker("active-placeholder"), ...(sections.active ?? []),
    ...(sections.working ? [marker("working-header"), ...sections.working] : []),
    ...(sections.snoozed ? [marker("snoozed-header"), ...sections.snoozed] : []),
    marker("settled-header"), marker("settled-placeholder"), ...(sections.settled ?? []),
  ];
}
const drop = (items: SidebarListItem[], activeId: string, overId: string, groups: ThreadDropRequest["groups"] = new Map()): ThreadDropRequest => ({
  items, groups, activeKey: key(activeId), overId: overId.startsWith("sidebar-marker-") ? overId : key(overId),
});
const markerId = sidebarMarkerId;
const orderKeyOf = (call: { readonly request: any } | undefined) => call?.request.input.orderKey as string;

// Listed by key, not by id: c, b, a.
const abc = () => [active("c", 0), active("b", 1), active("a", 2)];
const abcItems = () => list({ active: [row("c", "active"), row("b", "active"), row("a", "active")] });

describe("dropping within a section", () => {
  test("a row dropped above the first Active row takes a key between the Active top key and that row (planSidebarThreadDrop, activeOrderKeyAt)", async () => {
    const { store, sent, listed } = mounted({ threads: abc() });
    expect(listed("active")).toEqual(["c", "b", "a"]);
    store.actions.dropThread?.(drop(abcItems(), "a", "c"));
    await flush();
    expect(sent("reorderActive")).toHaveLength(1);
    const call = sent("reorderActive")[0]!;
    expect(call.request).toEqual({ environmentId: "env-a", input: { threadId: "a", orderKey: expect.any(String) } });
    // Room is left above the first row for threads that return: the key sits above `activeOrderKeyAt(now)`, below the first key.
    expect(orderKeyOf(call) > T3State.ThreadSortState.activeOrderKeyAt(Date.now())).toBe(true);
    expect(orderKeyOf(call) < KEYS[0]!).toBe(true);
    expect(sent("reorderPin")).toHaveLength(0);
  });

  test("a row dropped between two rows takes one key between them, and writes nothing else", async () => {
    const { store, calls } = mounted({ threads: abc() });
    store.actions.dropThread?.(drop(abcItems(), "c", "b"));
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["reorderActive"]);
    expect(calls[0]!.request.input.threadId).toBe("c");
    expect(orderKeyOf(calls[0])).toBe(T3Shared.PinOrderKey.pinOrderKeyBetween(KEYS[1]!, KEYS[2]!) as string);
  });

  test("a drop that keeps the order writes nothing", async () => {
    const { store, calls } = mounted({ threads: abc() });
    store.actions.dropThread?.(drop(abcItems(), "b", "b"));
    store.actions.dropThread?.(drop(abcItems(), "c", "c"));
    await flush();
    expect(calls).toEqual([]);
  });

  test("a pinned row dropped within Pinned sends thread.pin.reorder", async () => {
    const { store, sent } = mounted({ threads: [pinned("p3", 0), pinned("p2", 1), pinned("p1", 2)] });
    store.actions.dropThread?.(drop(list({ pinned: [row("p3", "pinned"), row("p2", "pinned"), row("p1", "pinned")] }), "p1", "p2"));
    await flush();
    expect(sent("reorderPin")).toHaveLength(1);
    const call = sent("reorderPin")[0]!;
    expect(call.request).toEqual({ environmentId: "env-a", input: { threadId: "p1", orderKey: expect.any(String) } });
    expect(orderKeyOf(call)).toBe(T3Shared.PinOrderKey.pinOrderKeyBetween(KEYS[0]!, KEYS[1]!) as string);
  });
});

describe("dropping onto another section", () => {
  test("an Active row dropped on a pinned row is pinned with the planned key (thread.pin with orderKey)", async () => {
    const threads = [pinned("p1", 0), pinned("p2", 1), active("a", 0)];
    const { store, sent } = mounted({ threads });
    store.actions.dropThread?.(drop(list({ pinned: [row("p1", "pinned"), row("p2", "pinned")], active: [row("a", "active")] }), "a", "p2"));
    await flush();
    expect(sent("pin")).toHaveLength(1);
    const call = sent("pin")[0]!;
    expect(call.request).toEqual({ environmentId: "env-a", input: { threadId: "a", orderKey: expect.any(String) } });
    expect(orderKeyOf(call) > KEYS[0]! && orderKeyOf(call) < KEYS[1]!).toBe(true);
    expect(sent("reorderPin")).toHaveLength(0);
  });

  test("a pinned row dropped on an Active row is unpinned, then keyed (thread.unpin, thread.active.reorder)", async () => {
    const { store, calls } = mounted({ threads: [pinned("p1", 0), active("b", 1), active("a", 2)] });
    store.actions.dropThread?.(drop(list({ pinned: [row("p1", "pinned")], active: [row("b", "active"), row("a", "active")] }), "p1", "a"));
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["unpin", "reorderActive"]);
    expect(calls[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "p1" } });
    expect(calls[1]!.request.input.threadId).toBe("p1");
  });

  test("a settled row dropped on an Active row is un-settled, a snoozed one woken, each then keyed", async () => {
    const settled = mounted({ threads: [active("a", 0), shell("s", { settledOverride: "settled", settledAt: BASE })] });
    settled.store.actions.dropThread?.(drop(list({ active: [row("a", "active")], settled: [row("s", "settled")] }), "s", "a"));
    await flush();
    expect(settled.calls.map((call) => call.command)).toEqual(["unsettle", "reorderActive"]);
    expect(settled.calls[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "s", reason: "user" } });
    live?.cleanup();
    const snoozed = mounted({ threads: [active("a", 0), shell("z", { snoozedUntil: FUTURE, snoozedAt: BASE })] });
    snoozed.store.actions.dropThread?.(drop(list({ active: [row("a", "active")], snoozed: [row("z", "snoozed")] }), "z", "a"));
    await flush();
    expect(snoozed.calls.map((call) => call.command)).toEqual(["unsnooze", "reorderActive"]);
    expect(snoozed.calls[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "z", reason: "user" } });
  });

  test("a row dropped on the Settled heading is settled (thread.settle); the Working and Snoozed headings take no drop", async () => {
    const { store, sent, calls } = mounted({ threads: [active("a", 0), shell("z", { snoozedUntil: FUTURE, snoozedAt: BASE })] });
    const items = list({ active: [row("a", "active")], snoozed: [row("z", "snoozed")] });
    store.actions.dropThread?.(drop(items, "a", markerId("snoozed-header")));
    await flush();
    expect(calls).toEqual([]);
    store.actions.dropThread?.(drop(items, "a", markerId("settled-header")));
    await flush();
    expect(sent("settle")).toHaveLength(1);
    expect(sent("settle")[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "a" } });
  });

  test("a drop on the Active boundary above the list moves a pinned row to the top of Active", async () => {
    const { store, calls } = mounted({ threads: [pinned("p1", 0), ...abc()] });
    store.actions.dropThread?.(drop(list({ pinned: [row("p1", "pinned")], active: [row("c", "active"), row("b", "active"), row("a", "active")] }), "p1", markerId("pinned-divider")));
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["unpin", "reorderActive"]);
    expect(orderKeyOf(calls[1]) < KEYS[0]!).toBe(true);
  });
});

describe("the gates of a drop (checkThreadOperations, resolveSidebarReorderableThreadKeys)", () => {
  test("a read-only connection writes nothing: a reorder has no plan, a settle says so", async () => {
    const { store, calls } = mounted({ threads: abc(), permissions: ["orchestration:read"] });
    store.actions.dropThread?.(drop(abcItems(), "a", "c"));
    await flush();
    expect(calls).toEqual([]);
    expect(store.getState().statusMessage).toBeUndefined();
    store.actions.dropThread?.(drop(abcItems(), "a", markerId("settled-header")));
    await flush();
    expect(calls).toEqual([]);
    expect(store.getState().statusMessage).toBe("Thread action unavailable: This connection cannot change one or more selected threads.");
  });

  test("an environment whose server config has not loaded writes nothing and its rows do not drag", async () => {
    const { store, calls } = mounted({ threads: abc(), configLoaded: false });
    expect(store.actions.isThreadDraggable?.("a")).toBe(false);
    store.actions.dropThread?.(drop(abcItems(), "a", "c"));
    await flush();
    expect(calls).toEqual([]);
  });

  test("a connected row with its config drags, until a drop is pending", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { store } = mounted({ threads: abc(), replies: { reorderActive: () => Effect.promise(() => gate) } });
    expect(store.actions.isThreadDraggable?.("a")).toBe(true);
    store.actions.dropThread?.(drop(abcItems(), "a", "c"));
    await flush();
    expect(store.actions.isThreadDraggable?.("a")).toBe(false);
    release();
    await flush();
  });
});

describe("the drop stays on screen while its writes run (optimisticDrop)", () => {
  test("the dropped row is listed at its place at once, and released when the server's key lands", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { store, services, listed, sent } = mounted({ threads: abc(), replies: { reorderActive: () => Effect.promise(() => gate) } });
    store.actions.dropThread?.(drop(abcItems(), "a", "c"));
    await flush();
    expect(sent("reorderActive")).toHaveLength(1);
    expect(store.getState().optimisticThreadDrop).not.toBeNull();
    expect(listed("active")).toEqual(["a", "c", "b"]);
    // The server's rows catch up: the thread holds the written key.
    const orderKey = orderKeyOf(sent("reorderActive")[0]);
    Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([active("c", 0), active("b", 1), active("a", 2, { activeOrderKey: orderKey })] as never));
    refreshProjection(store);
    release();
    await flush();
    expect(store.getState().optimisticThreadDrop).toBeNull();
    expect(listed("active")).toEqual(["a", "c", "b"]);
  });

  test("a failed write ends the hold and reports 'Failed to reorder active threads'", async () => {
    const { store, listed } = mounted({ threads: abc(), replies: { reorderActive: () => Effect.fail(new Error("boom")) } });
    store.actions.dropThread?.(drop(abcItems(), "a", "c"));
    await flush();
    expect(store.getState().statusMessage).toContain("Failed to reorder active threads");
    expect(store.getState().optimisticThreadDrop).toBeNull();
    expect(listed("active")).toEqual(["c", "b", "a"]);
  });

  test("a settle shows the thread under Settled at once", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { store } = mounted({ threads: abc(), replies: { settle: () => Effect.promise(() => gate) } });
    store.actions.dropThread?.(drop(abcItems(), "a", markerId("settled-header")));
    await flush();
    const inbox = deriveSidebarModel(store.getState(), { inboxMode: true }).inbox;
    expect(inbox.settledThreads.map((thread) => String(thread.id))).toEqual(["a"]);
    expect(inbox.activeThreads.map((thread) => String(thread.id))).toEqual(["c", "b"]);
    release();
    await flush();
  });
});

describe("a drop that changes a thread's group (handleThreadDragEnd's group write)", () => {
  const threads = () => [active("c", 0), active("g1", 1, { group: GROUP }), active("g2", 2, { group: GROUP }), active("x", 3)];
  const items = () =>
    list({
      active: [
        row("c", "active"),
        { kind: "group", key: "group:active:grp", section: "active", group: "grp" },
        row("g1", "active", { group: "grp" }),
        row("g2", "active", { group: "grp" }),
        row("x", "active"),
      ],
    });

  test("a thread dropped between a group's members joins it: its key, then thread.group.set with the expected group", async () => {
    const { store, calls } = mounted({ threads: threads(), groups: true });
    store.actions.dropThread?.(drop(items(), "x", "g2", new Map([["grp", GROUP]])));
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["reorderActive", "setGroup"]);
    expect(calls[1]!.request).toEqual({ environmentId: "env-a", input: { threadId: "x", group: GROUP, expectedGroup: null } });
  });

  test("an Active row dropped on a pinned group's second unpinned member lands above it: the unpinned member above the drop is pinned with a key of its own, so the thread lists below it (pin's extraAssignments)", async () => {
    const threads = [
      pinned("g1", 0, { group: GROUP }), pinned("g2", 1, { group: GROUP }),
      shell("u1", { group: GROUP }), shell("u2", { group: GROUP, createdAt: STAMPED }), active("a", 2),
    ];
    const items = list({
      pinned: [
        { kind: "group", key: "group:pinned:grp", section: "pinned", group: "grp" },
        row("g1", "pinned", { group: "grp" }), row("g2", "pinned", { group: "grp" }),
        row("u1", "pinned", { group: "grp" }), row("u2", "pinned", { group: "grp" }),
      ],
      active: [row("a", "active")],
    });
    const { store, calls } = mounted({ threads, groups: true });
    store.actions.dropThread?.(drop(items, "a", "u2", new Map([["grp", GROUP]])));
    await flush();
    expect(calls.map((call) => [call.command, call.request.input.threadId])).toEqual([["pin", "a"], ["pin", "u1"], ["setGroup", "a"]]);
    const [a, u1] = calls.slice(0, 2).map(orderKeyOf);
    // u1 keeps its place below g2, and the dropped thread lands between u1 and u2 (which stays unpinned).
    expect(KEYS[1]! < u1! && u1! < a!).toBe(true);
  });

  test("with Thread groups off the group is left alone: only the key is written", async () => {
    const { store, calls } = mounted({ threads: threads(), groups: false });
    store.actions.dropThread?.(drop(items(), "x", "g2", new Map([["grp", GROUP]])));
    await flush();
    expect(calls.map((call) => call.command)).toEqual(["reorderActive"]);
  });
});
