/**
 * Thread group layout and editing helpers: `sidebarOutlines` and `collapseKey` (`components/sidebar/SidebarThreadGroup.tsx`),
 * `joinableGroups` and the dialog's lists (`components/ThreadGroupDialog.tsx`), `draftSendGroup` (`lib/draftThreadGroup.ts`),
 * `titleRegenerationToast` (`components/threadTitleRegenerationToast.ts`).
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";

import { titleRegenerationNotice } from "../../src/state/threadGroupActions.ts";
import {
  MAX_COLLAPSED_GROUPS,
  collapseKey,
  dialogGroups,
  dialogJoinList,
  draftSendGroup,
  groupHeadingDot,
  groupHeadingId,
  groupMenuItemSpecs,
  joinableGroups,
  namedGroup,
  outlineGroupId,
  outlineSection,
  shellThreadKey,
  threadGroupOutlines,
  toggleCollapsedGroup,
  ungroupedChanges,
} from "../../src/state/threadGroups.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const A = { id: "ga", name: "Auth" };
const B = { id: "gb", name: "Billing" };

const shell = (id: string, overrides: Record<string, unknown> = {}) =>
  ({
    environmentId: "env", id, projectId: "p", title: id, createdAt: BASE, updatedAt: BASE, archivedAt: null,
    lineage: { parentThreadId: null }, modelSelection: { instanceId: "codex", model: "gpt-5" }, snoozedUntil: null,
    settledOverride: "active", latestRun: null, runtime: null, pendingBackgroundTasks: [], ...overrides,
  }) as never;

describe("heading ids", () => {
  test("a heading id names its section and group, and a thread row's id names neither", () => {
    const id = groupHeadingId("snoozed", "ga");
    expect(id).toBe("group:snoozed:ga");
    expect(outlineGroupId(id)).toBe("ga");
    expect(outlineSection(id)).toBe("snoozed");
    expect(outlineGroupId("env:thread")).toBeUndefined();
  });
});

describe("folding (collapseKey, toggleGroup)", () => {
  test("Pinned and Active share the bare group id; Snoozed and Settled keep section-scoped keys", () => {
    expect(collapseKey("pinned", "ga")).toBe("ga");
    expect(collapseKey("active", "ga")).toBe("ga");
    expect(collapseKey("snoozed", "ga")).toBe("group:snoozed:ga");
    expect(collapseKey("settled", "ga")).toBe("group:settled:ga");
  });

  test("toggling folds, then unfolds", () => {
    const folded = toggleCollapsedGroup([], "active", "ga");
    expect(folded).toEqual(["ga"]);
    expect(toggleCollapsedGroup(folded, "pinned", "ga")).toEqual([]);
  });

  test("the list is capped at MAX_COLLAPSED_GROUPS, newest kept", () => {
    const many = Array.from({ length: MAX_COLLAPSED_GROUPS }, (_, index) => `g${index}`);
    const next = toggleCollapsedGroup(many, "active", "fresh");
    expect(next).toHaveLength(MAX_COLLAPSED_GROUPS);
    expect(next.at(-1)).toBe("fresh");
    expect(next[0]).toBe("g1");
  });
});

describe("outlines (sidebarOutlines)", () => {
  const sections = [
    ["pinned", [shell("p1", { group: A }), shell("p2", { group: A })]],
    ["snoozed", [shell("s1", { group: B, snoozedUntil: "2026-02-01T00:00:00.000Z" }), shell("s2", { group: B, snoozedUntil: "2026-02-01T00:00:00.000Z" })]],
    ["settled", [shell("d1", { group: B })]],
  ] as const;
  const input = (overrides: Partial<Parameters<typeof threadGroupOutlines>[0]> = {}) => ({
    sections: sections as never,
    collapsed: new Set<string>(),
    activeKey: null,
    settledThreads: [shell("d1", { group: B }), shell("d2", { group: B })],
    ...overrides,
  });

  test("one outline for each group in each section, shared by its members' keys", () => {
    const outlines = threadGroupOutlines(input());
    const first = outlines.get("env:p1")!;
    expect(first.id).toBe("group:pinned:ga");
    expect(outlines.get("env:p2")).toBe(first);
    expect(first.members).toHaveLength(2);
    expect(outlines.get("env:s1")!.id).toBe("group:snoozed:gb");
    expect(outlines.get("env:d1")!.id).toBe("group:settled:gb");
  });

  test("the Settled page marks a group it lists in part, to count it as 3+", () => {
    expect(threadGroupOutlines(input()).get("env:d1")!.partial).toBe(true);
    expect(threadGroupOutlines(input({ settledThreads: [shell("d1", { group: B })] })).get("env:d1")!.partial).toBe(false);
    expect(threadGroupOutlines(input()).get("env:s1")!.partial).toBe(false);
  });

  test("the open thread's group is active; a folded group is collapsed under its section's key", () => {
    const outlines = threadGroupOutlines(input({ activeKey: "env:p2", collapsed: new Set(["ga", "group:settled:gb"]) }));
    expect(outlines.get("env:p1")).toMatchObject({ active: true, collapsed: true });
    expect(outlines.get("env:s1")).toMatchObject({ active: false, collapsed: false });
    expect(outlines.get("env:d1")!.collapsed).toBe(true);
  });

  test("Snoozed members that wake together share the wake time; different times share none", () => {
    expect(threadGroupOutlines(input()).get("env:s1")!.sharedWakeAt).toBe("2026-02-01T00:00:00.000Z");
    const mixed = threadGroupOutlines(input({
      sections: [["snoozed", [shell("s1", { group: B, snoozedUntil: "2026-02-01T00:00:00.000Z" }), shell("s2", { group: B, snoozedUntil: "2026-03-01T00:00:00.000Z" })]]] as never,
    }));
    expect(mixed.get("env:s1")!.sharedWakeAt).toBeNull();
    expect(threadGroupOutlines(input()).get("env:p1")!.sharedWakeAt).toBeNull();
  });

  test("a folded heading's dot is the worst state under it; an open heading has none", () => {
    const failing = shell("f1", { group: A, runtime: { status: "failed", lastError: "x", activeRunId: null, providerInstanceId: "codex", providerName: null, updatedAt: BASE } });
    const folded = threadGroupOutlines({ sections: [["pinned", [failing]]] as never, collapsed: new Set(["ga"]), activeKey: null, settledThreads: [] }).get("env:f1")!;
    const open = threadGroupOutlines({ sections: [["pinned", [failing]]] as never, collapsed: new Set(), activeKey: null, settledThreads: [] }).get("env:f1")!;
    expect(groupHeadingDot(open)).toBeNull();
    expect(groupHeadingDot(folded)).toBe("failed");
    const waiting = threadGroupOutlines({ sections: [["pinned", [failing, shell("w1", { group: A, hasPendingApprovals: true })]]] as never, collapsed: new Set(["ga"]), activeKey: null, settledThreads: [] }).get("env:w1")!;
    expect(groupHeadingDot(waiting)).toBe("attention");
  });

  test("shellThreadKey is the scoped key actions parse", () => {
    expect(shellThreadKey({ environmentId: "env", id: "t" } as never)).toBe("env:t");
  });
});

describe("joining and leaving (ThreadGroupDialog.tsx)", () => {
  const all = [shell("t1", { group: A }), shell("t2", { group: B }), shell("t3"), shell("gone", { group: { id: "gc", name: "Archived only" }, archivedAt: BASE })];
  const enabled = () => true;

  test("a menu offers each visible group the threads do not all belong to, by name", () => {
    expect(joinableGroups([all[2]!], all, enabled)).toEqual([A, B]);
    expect(joinableGroups([all[0]!], all, enabled)).toEqual([B]);
    expect(joinableGroups([all[0]!, all[1]!], all, enabled)).toEqual([A, B]);
  });

  test("an archived thread's group is not offered", () => {
    expect(joinableGroups([all[2]!], all, enabled)!.map((group) => group.id)).not.toContain("gc");
  });

  test("groups are sorted by name", () => {
    const reversed = [shell("t1", { group: B }), shell("t2", { group: A }), shell("t3")];
    expect(joinableGroups([reversed[2]!], reversed, enabled)).toEqual([A, B]);
  });

  test("no group items while a thread's machine has Thread groups off", () => {
    expect(joinableGroups([all[2]!], all, (environmentId) => environmentId !== "env")).toBeNull();
  });

  test("Remove from group covers only the grouped threads, each with its own expectedGroup", () => {
    expect(ungroupedChanges(all.slice(0, 3))).toEqual([
      { threadId: "t1", group: null, expectedGroup: A },
      { threadId: "t2", group: null, expectedGroup: B },
    ]);
  });

  test("the dialog lists the visible groups in thread order and joins a typed name, ignoring case", () => {
    const groups = dialogGroups(all, new Set());
    expect(groups).toEqual([A, B]);
    expect(namedGroup(groups, "  auth ")).toEqual(A);
    expect(namedGroup(groups, "billing!")).toBeUndefined();
  });

  test("the Add dialog lists groups that do not hold every thread and contain the typed text", () => {
    const groups = [A, B];
    expect(dialogJoinList(groups, [{ group: A }], "")).toEqual([B]);
    expect(dialogJoinList(groups, [{ group: null }], "bil")).toEqual([B]);
    expect(dialogJoinList(groups, [{ group: A }, { group: null }], " AUTH")).toEqual([A]);
  });

  test("the menu's entries: one to open the dialog with no groups to join, else each group and New group…", () => {
    expect(groupMenuItemSpecs({ grouped: false, groups: [] }).map((item) => [item.id, item.label])).toEqual([["group", "Add to group…"]]);
    expect(groupMenuItemSpecs({ grouped: true, groups: [A] }).map((item) => [item.id, item.label])).toEqual([
      ["group:ga", "Move to group: Auth"],
      ["group", "New group…"],
      ["ungroup", "Remove from group"],
    ]);
  });
});

describe("a group draft's send (draftSendGroup)", () => {
  test("the thread starts in the group under its current name", () => {
    const renamed = { id: "ga", name: "Auth v2" };
    expect(draftSendGroup(A, true, [shell("t1", { group: renamed })])).toEqual(renamed);
    expect(draftSendGroup(A, true, [])).toEqual(A);
  });

  test("no group when the draft has none or the machine has Thread groups off", () => {
    expect(draftSendGroup(undefined, true, [])).toBeUndefined();
    expect(draftSendGroup(A, false, [])).toBeUndefined();
  });
});

describe("the bulk title regeneration notice (titleRegenerationToast)", () => {
  const ok = (status: string, message?: string) => ({ _tag: "Success" as const, value: { status, message } });
  const failed = (message: string) => ({ _tag: "Failure" as const, cause: Cause.fail(new Error(message)) });

  test("nothing to say when every title changed", () => {
    expect(titleRegenerationNotice([ok("updated"), ok("updated")])).toBeNull();
  });
  test("a single failure names the thread title; several name how many of how many", () => {
    expect(titleRegenerationNotice([failed("boom")])).toEqual({ title: "Failed to regenerate thread title", description: "boom" });
    expect(titleRegenerationNotice([failed("boom"), ok("updated")])).toEqual({ title: "Failed to regenerate 1 of 2 thread titles", description: "boom" });
    expect(titleRegenerationNotice([ok("failed", "model off"), ok("failed")])).toEqual({ title: "Failed to regenerate 2 of 2 thread titles", description: "model off" });
  });
  test("kept titles: one, all, or some", () => {
    expect(titleRegenerationNotice([ok("unchanged")])).toEqual({ title: "Title kept", description: "The current title already fits this thread." });
    expect(titleRegenerationNotice([ok("unchanged"), ok("unchanged")])).toEqual({ title: "Titles kept", description: "The current titles already fit these threads." });
    expect(titleRegenerationNotice([ok("unchanged"), ok("updated")])).toEqual({ title: "Kept 1 of 2 titles", description: "Those titles already fit their threads." });
  });
});
