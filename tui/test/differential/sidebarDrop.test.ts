/**
 * `state/sidebarDrop.ts` against web's own `components/Sidebar.logic.ts`, fed the same inputs: `resolveSidebarDropTarget`,
 * `planSidebarThreadDrop`, `planSidebarGroupMove`, `resolveSidebarDropVerb`, `resolveSidebarReorderableThreadKeys`,
 * `applySidebarThreadDrop` and `orderItemsByPreferredIds`. Seeded random lists (every dragged row over every place), the
 * group fixtures of `Sidebar.logic.test.ts` ("dragging"), and the pinned group with unpinned members.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import {
  applySidebarThreadDrop,
  orderItemsByPreferredIds,
  planSidebarGroupMove,
  planSidebarThreadDrop,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarReorderableThreadKeys,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "../../src/state/sidebarDrop.ts";
import { importWebLogic } from "./webLogic.ts";
import { registerWebUiStubs } from "./webUiStubs.ts";

type WebFn = (...args: any[]) => any;
registerWebUiStubs();
const web = await importWebLogic<
  Record<
    | "resolveSidebarDropTarget"
    | "planSidebarThreadDrop"
    | "planSidebarGroupMove"
    | "resolveSidebarDropVerb"
    | "resolveSidebarReorderableThreadKeys"
    | "applySidebarThreadDrop"
    | "orderItemsByPreferredIds"
    | "sidebarListItemId",
    WebFn
  >
>("components/Sidebar.logic.ts");

// The plans read the clock for the key above the first Active row.
const realNow = Date.now;
beforeAll(() => {
  Date.now = () => Date.parse("2026-03-10T12:00:00.000Z");
});
afterAll(() => {
  Date.now = realNow;
});

/** Deterministic, so a failure names the same case every run. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  return {
    next,
    int: (limit: number) => Math.floor(next() * limit),
    chance: (probability: number) => next() < probability,
  };
}

const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
const row = (key: string, section: SidebarSection, extra: { group?: string; hidden?: true } = {}): SidebarListItem => ({
  kind: "thread", key, section, ...extra,
});
const heading = (group: string, section: SidebarSection): SidebarListItem => ({ kind: "group", key: `heading:${section}:${group}`, section, group });

/** The list web's `sidebarListItemsFresh` builds, from per-section runs of rows (and groups). */
function listOf(sections: Partial<Record<SidebarSection, SidebarListItem[]>>): SidebarListItem[] {
  return [
    marker("pinned-header"),
    ...(sections.pinned ?? []),
    marker("pinned-divider"),
    marker("active-placeholder"),
    ...(sections.active ?? []),
    ...(sections.working ? [marker("working-header"), ...sections.working] : []),
    ...(sections.snoozed ? [marker("snoozed-header"), ...sections.snoozed] : []),
    marker("settled-header"),
    marker("settled-placeholder"),
    ...(sections.settled ?? []),
  ];
}

function randomList(rng: ReturnType<typeof random>): SidebarListItem[] {
  let counter = 0;
  const run = (section: SidebarSection, grouping: boolean): SidebarListItem[] => {
    const items: SidebarListItem[] = [];
    const count = rng.int(5);
    for (let at = 0; at < count; at += 1) {
      if (grouping && rng.chance(0.4)) {
        const group = `G${counter++}`;
        items.push(heading(group, section));
        const collapsed = rng.chance(0.3);
        const size = 1 + rng.int(3);
        for (let member = 0; member < size; member += 1) {
          items.push(row(`${section[0]}${counter++}`, section, { group, ...(collapsed && member > 0 ? { hidden: true as const } : {}) }));
        }
      } else {
        items.push(row(`${section[0]}${counter++}`, section));
      }
    }
    return items;
  };
  return listOf({
    pinned: run("pinned", true),
    active: run("active", true),
    ...(rng.chance(0.5) ? { working: run("working", false) } : {}),
    ...(rng.chance(0.5) ? { snoozed: run("snoozed", false) } : {}),
    settled: run("settled", false),
  });
}

const sameJson = (left: unknown, right: unknown) => expect(JSON.parse(JSON.stringify(left ?? null))).toEqual(JSON.parse(JSON.stringify(right ?? null)));

describe("resolveSidebarDropTarget (Sidebar.logic.ts)", () => {
  test("every dragged row over every place of seeded random lists", () => {
    const rng = random(7);
    let compared = 0;
    for (let round = 0; round < 40; round += 1) {
      const items = randomList(rng);
      const ids = items.map((item) => web.sidebarListItemId(item));
      expect(items.map(sidebarListItemId)).toEqual(ids);
      for (const dragged of items.filter((item) => item.kind !== "marker")) {
        const activeKey = sidebarListItemId(dragged);
        for (const overId of ids) {
          sameJson(resolveSidebarDropTarget(items, activeKey, overId), web.resolveSidebarDropTarget(items, activeKey, overId));
          compared += 1;
        }
      }
    }
    expect(compared).toBeGreaterThan(5000);
  });

  test("the group fixtures of Sidebar.logic.test.ts, every dragged row over every place", () => {
    const member = (key: string, group: string, hidden = false) => row(key, "active", { group, ...(hidden ? { hidden: true as const } : {}) });
    const grouped = [
      marker("pinned-header"), marker("pinned-divider"),
      row("a", "active"), heading("G", "active"), member("g1", "G"), member("g2", "G"), row("b", "active"),
      heading("H", "active"), member("h1", "H", true), row("c", "active"),
      marker("settled-header"), row("s1", "settled"),
    ];
    const collapsed = (open: string): SidebarListItem[] => [
      marker("pinned-divider"), row("above", "active"), heading("A", "active"),
      ...["one", "two", "three"].map((key) => member(key, "A", key !== open)), row("below", "active"),
    ];
    const withPlaceholder = [...grouped.slice(0, 2), marker("active-placeholder"), ...grouped.slice(2)];
    for (const items of [grouped, collapsed("two"), collapsed("three"), withPlaceholder]) {
      for (const dragged of items.filter((item) => item.kind !== "marker")) {
        for (const over of items) {
          const args = [items, sidebarListItemId(dragged), sidebarListItemId(over)] as const;
          sameJson(resolveSidebarDropTarget(...args), web.resolveSidebarDropTarget(...args));
        }
      }
    }
    const working = [marker("pinned-header"), row("p1", "pinned"), marker("pinned-divider"), row("a1", "active"), row("a2", "active"),
      marker("working-header"), row("w1", "working"), marker("settled-header"), row("s1", "settled")];
    sameJson(resolveSidebarDropTarget(working, "a1", "w1"), null);
    sameJson(resolveSidebarDropTarget(working, "p1", "a2"), web.resolveSidebarDropTarget(working, "p1", "a2"));
  });
});

describe("planSidebarThreadDrop and planSidebarGroupMove (Sidebar.logic.ts)", () => {
  /** The inputs `Sidebar.tsx planDrop` builds from a list and stored keys. */
  function planInputs(rng: ReturnType<typeof random>, items: SidebarListItem[], dragged: SidebarListItem, target: any) {
    const rows = items.flatMap((item) => (item.kind === "thread" ? [item] : []));
    const orderOf = (section: SidebarSection) => rows.filter((item) => item.section === section).map((item) => item.key);
    const keys = (section: SidebarSection) =>
      new Map(rows.filter((item) => item.section === section || section === "active").map((item) => [item.key, rng.chance(0.15) ? null : String.fromCharCode(98 + rng.int(20)) + String.fromCharCode(97 + rng.int(26))] as const));
    const writable = new Set(rows.filter(() => rng.chance(0.9)).map((item) => item.key));
    return {
      activeKey: sidebarListItemId(dragged),
      activeSection: dragged.kind === "marker" ? "active" : dragged.section,
      activePinned: dragged.kind === "thread" && dragged.section === "pinned" ? true : rng.chance(0.2),
      activeSettled: dragged.kind === "thread" && dragged.section === "settled",
      supportsSettlement: rng.chance(0.9),
      target,
      pinnedOrder: orderOf("pinned"),
      pinnedKeysById: keys("pinned"),
      reorderableKeys: writable,
      activeOrder: orderOf("active"),
      activeKeysById: keys("active"),
    };
  }

  test("every dragged thread over every place of seeded random lists, with random keys and writable sets", () => {
    const rng = random(11);
    let planned = 0;
    for (let round = 0; round < 40; round += 1) {
      const items = randomList(rng);
      for (const dragged of items.filter((item) => item.kind === "thread")) {
        for (const over of items) {
          const args = [items, sidebarListItemId(dragged), sidebarListItemId(over)] as const;
          const target = web.resolveSidebarDropTarget(...args);
          if (target === null) continue;
          const input = planInputs(rng, items, dragged, target);
          sameJson(planSidebarThreadDrop(input), web.planSidebarThreadDrop(input));
          const members = items.flatMap((item) => (item.kind === "thread" && item.group !== undefined && dragged.kind === "thread" && item.group === dragged.group ? [item.key] : []));
          const groupInput = { members, target, keysById: input.activeKeysById, reorderableKeys: input.reorderableKeys };
          sameJson(planSidebarGroupMove(groupInput), web.planSidebarGroupMove(groupInput));
          planned += 1;
        }
      }
    }
    expect(planned).toBeGreaterThan(2000);
  });

  test("dragged group headings plan as web does", () => {
    const rng = random(23);
    for (let round = 0; round < 40; round += 1) {
      const items = randomList(rng);
      for (const dragged of items.filter((item) => item.kind === "group")) {
        for (const over of items) {
          const args = [items, sidebarListItemId(dragged), sidebarListItemId(over)] as const;
          const target = web.resolveSidebarDropTarget(...args);
          if (target === null) continue;
          const input = planInputs(rng, items, dragged, target);
          const members = items.flatMap((item) => (item.kind === "thread" && item.group === dragged.group ? [item.key] : []));
          const groupInput = { members, target, keysById: input.activeKeysById, reorderableKeys: input.reorderableKeys };
          sameJson(planSidebarGroupMove(groupInput), web.planSidebarGroupMove(groupInput));
        }
      }
    }
  });

  test("a pinned group with unpinned members (the regression fixture of Sidebar.logic.test.ts)", () => {
    const threads = [
      { id: "p1", pinOrderKey: "f", pinned: true }, { id: "g1", pinOrderKey: "h", pinned: true, group: "G" },
      { id: "g2", pinOrderKey: "p", pinned: true, group: "G" }, { id: "u1", pinOrderKey: null, pinned: false, group: "G" },
      { id: "u2", pinOrderKey: null, pinned: false, group: "G" }, { id: "g1b", pinOrderKey: "h", pinned: true },
    ];
    const listed = ["p1", "g1", "g2", "u1", "u2", "g1b"];
    const member = (key: string) => row(key, "pinned", { group: "G" });
    const items: SidebarListItem[] = [
      marker("pinned-header"), row("p1", "pinned"), { kind: "group", key: "heading", section: "pinned", group: "G" },
      ...listed.slice(1, -1).map(member), row("g1b", "pinned"), marker("pinned-divider"),
    ];
    for (const dragged of listed) {
      for (const over of listed) {
        const args = [items, dragged, over] as const;
        const target = web.resolveSidebarDropTarget(...args);
        sameJson(resolveSidebarDropTarget(...args), target);
        if (target === null) continue;
        const input = {
          activeKey: dragged, activeSection: dragged.startsWith("u") ? "active" : "pinned", target,
          pinnedOrder: listed, activeOrder: [], reorderableKeys: new Set(listed), activeKeysById: new Map(),
          pinnedKeysById: new Map(threads.map((entry) => [entry.id, entry.pinOrderKey])),
        };
        sameJson(planSidebarThreadDrop(input as never), web.planSidebarThreadDrop(input));
      }
    }
  });
});

describe("the small functions (Sidebar.logic.ts)", () => {
  const SECTIONS: (SidebarSection | null)[] = ["pinned", "active", "working", "snoozed", "settled", null];

  test("resolveSidebarDropVerb for every pair of sections", () => {
    for (const from of SECTIONS.filter((section) => section !== null)) {
      for (const to of SECTIONS) expect(resolveSidebarDropVerb(from, to)).toBe(web.resolveSidebarDropVerb(from, to));
    }
  });

  test("resolveSidebarReorderableThreadKeys: connected and config loaded", () => {
    const input = {
      threads: [{ environmentId: "a", id: "t1" }, { environmentId: "b", id: "t2" }, { environmentId: "c", id: "t3" }],
      serverConfigs: new Map([["a", {}], ["b", {}]]),
      connectedEnvironmentIds: ["a", "c"],
    };
    expect([...resolveSidebarReorderableThreadKeys(input as never)]).toEqual([...web.resolveSidebarReorderableThreadKeys(input)]);
    expect([...resolveSidebarReorderableThreadKeys(input as never)]).toEqual(["a:t1"]);
  });

  test("applySidebarThreadDrop for every section, settled or not, snoozed or not, with and without a key", () => {
    const now = "2026-03-10T12:00:00.000Z";
    for (const settledOverride of ["active", "settled"]) {
      for (const snoozedUntil of [null, "2999-01-01T00:00:00.000Z"]) {
        for (const pinnedAt of [null, "2026-01-01T00:00:00.000Z"]) {
          const thread = { pinnedAt, pinOrderKey: pinnedAt === null ? null : "k", activeOrderKey: "m", snoozedAt: snoozedUntil === null ? null : now, snoozedUntil, settledAt: settledOverride === "settled" ? "2026-02-01T00:00:00.000Z" : null, settledOverride, unsettledAt: null };
          for (const section of ["pinned", "active", "settled"] as const) {
            for (const orderKey of [undefined, "zz"]) {
              sameJson(applySidebarThreadDrop(thread as never, section, now, orderKey), web.applySidebarThreadDrop(thread, section, now, orderKey));
            }
          }
        }
      }
    }
  });

  test("orderItemsByPreferredIds keeps the preferred order and the rest after it", () => {
    const rng = random(5);
    for (let round = 0; round < 200; round += 1) {
      const items = Array.from({ length: rng.int(8) }, (_, index) => ({ id: `i${index}` }));
      const preferredIds = Array.from({ length: rng.int(10) }, () => `i${rng.int(10)}`);
      const input = { items, preferredIds, getId: (item: { id: string }) => item.id };
      expect(orderItemsByPreferredIds(input)).toEqual(web.orderItemsByPreferredIds(input));
    }
  });

  test("a marker's id is web's", () => {
    expect(sidebarMarkerId("pinned-divider")).toBe(web.sidebarListItemId(marker("pinned-divider")));
  });
});
