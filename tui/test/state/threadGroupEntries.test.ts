/**
 * Where the sidebar draws thread group headings (`flattenSidebarModelEntries`): in web's order and sections
 * (`placePinnedGroups`, `adjacentGroupMembers` shape the inbox model; `sidebarListItemsFresh` in `components/Sidebar.tsx`
 * adds a heading before each group's first row, and a folded group keeps only the open thread's row).
 */
import { describe, expect, test } from "bun:test";

import { DEFAULT_CLIENT_SETTINGS } from "../../src/t3-bridge/index.ts";
import { deriveSidebarModel, type SidebarRawProject, type SidebarRawThread } from "../../src/state/sidebarProjection.ts";
import { flattenSidebarModelEntries } from "../../src/ui/sidebar.ts";
import { createBaseState } from "../ui/testUtils.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const AUTH = { id: "ga", name: "Auth" };
const BILLING = { id: "gb", name: "Billing" };

function rawThread(id: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env", id, projectId: "p1", title: id, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null, activeProviderThreadId: null,
    latestRun: null, runtime: null, latestUserMessageAt: null, latestUserAuthoredMessageAt: null, hasPendingApprovals: false,
    hasPendingUserInput: false, hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [],
    goal: null, itemCount: 0, visibleItemCount: 0, createdAt: BASE, updatedAt: BASE, archivedAt: null, settledOverride: "active",
    settledAt: null, unsettledAt: BASE, snoozedUntil: null, snoozedAt: null, pinnedAt: null, pinOrderKey: null, activeOrderKey: null,
    pullRequests: [], deletedAt: null, source: null, ...overrides,
  } as unknown as SidebarRawThread;
}

const rawProject = {
  id: "p1", environmentId: "env", title: "Repo", workspaceRoot: "/work/Repo", repositoryIdentity: null, defaultModelSelection: null,
  scripts: [], pinnedAt: null, archivedAt: null, createdAt: BASE, updatedAt: BASE,
} as unknown as SidebarRawProject;

function entriesFor(
  threads: readonly SidebarRawThread[],
  options: Parameters<typeof flattenSidebarModelEntries>[1] = {},
  model: { snoozedShelfExpanded?: boolean; settledShelfExpanded?: boolean; inboxMode?: boolean } = {},
) {
  const state = { ...createBaseState(), rawProjects: [rawProject], rawThreadShells: threads, clientSettings: { ...DEFAULT_CLIENT_SETTINGS } };
  const sidebarModel = deriveSidebarModel(state, { inboxMode: model.inboxMode ?? true, snoozedShelfExpanded: model.snoozedShelfExpanded ?? true, settledShelfExpanded: model.settledShelfExpanded ?? true });
  return flattenSidebarModelEntries(sidebarModel, options);
}
const shape = (entries: ReturnType<typeof entriesFor>) =>
  entries.map((entry) => (entry.kind === "group" ? `group:${entry.label}:${entry.outline.members.length}${entry.outline.partial ? "+" : ""}` : entry.kind === "thread" ? entry.thread.id : entry.kind === "section" ? `section:${entry.section}` : entry.kind));

describe("group headings in the thread list", () => {
  test("a heading precedes each group's first row, and the Active groups list before ungrouped threads", () => {
    const entries = entriesFor([
      rawThread("t1", { group: AUTH, updatedAt: "2026-01-05T00:00:00.000Z" }),
      rawThread("t2", { updatedAt: "2026-01-04T00:00:00.000Z" }),
      rawThread("t3", { group: AUTH, updatedAt: "2026-01-03T00:00:00.000Z" }),
      rawThread("t4", { group: BILLING, updatedAt: "2026-01-02T00:00:00.000Z" }),
    ]);
    expect(shape(entries).filter((value) => !value.startsWith("section") && value !== "empty")).toEqual([
      "group:Auth:2", "t1", "t3", "group:Billing:1", "t4", "t2",
    ]);
  });

  test("an ungrouped list has no headings", () => {
    expect(entriesFor([rawThread("t1"), rawThread("t2")]).some((entry) => entry.kind === "group")).toBe(false);
  });

  test("a pinned member keeps the whole group in Pinned (placePinnedGroups)", () => {
    const entries = shape(entriesFor([
      rawThread("t1", { group: AUTH, pinnedAt: BASE, pinOrderKey: "a" }),
      rawThread("t2", { group: AUTH }),
      rawThread("t3"),
    ]));
    expect(entries.slice(0, 4)).toEqual(["group:Auth:2", "t1", "t2", "t3"]);
  });

  test("the heading's id names its section, so a group in two sections folds apart", () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const entries = entriesFor([
      rawThread("t1", { group: AUTH }),
      rawThread("t2", { group: AUTH, snoozedUntil: until, snoozedAt: BASE }),
    ]);
    const headings = entries.flatMap((entry) => (entry.kind === "group" ? [entry.value] : []));
    expect(headings).toEqual(["group:active:ga", "group:snoozed:ga"]);
  });

  test("a folded group lists only the open thread, and the heading says it is folded", () => {
    const threads = [rawThread("t1", { group: AUTH }), rawThread("t2", { group: AUTH }), rawThread("t3")];
    const folded = entriesFor(threads, { toggledGroupKeys: new Set(["ga"]) });
    expect(shape(folded).filter((value) => value.startsWith("t") || value.startsWith("group"))).toEqual(["group:Auth:2", "t3"]);
    const open = entriesFor(threads, { toggledGroupKeys: new Set(["ga"]), activeThreadId: "t2" });
    expect(shape(open).filter((value) => value.startsWith("t") || value.startsWith("group"))).toEqual(["group:Auth:2", "t2", "t3"]);
    const heading = folded.find((entry) => entry.kind === "group");
    expect(heading?.kind === "group" && heading.outline.collapsed).toBe(true);
  });

  test("a folded heading carries the most urgent member status in place of its count", () => {
    const threads = [rawThread("t1", { group: AUTH, hasPendingApprovals: true }), rawThread("t2", { group: AUTH })];
    const heading = entriesFor(threads, { toggledGroupKeys: new Set(["ga"]) }).find((entry) => entry.kind === "group");
    expect(heading?.kind === "group" && heading.outline.status?.status).toBe("approval");
    const open = entriesFor(threads).find((entry) => entry.kind === "group");
    expect(open?.kind === "group" && open.outline.status).toBeNull();
  });

  test("Snoozed and Settled groups start folded, and a toggle unfolds them", () => {
    const until = new Date(Date.now() + 3_600_000).toISOString();
    const threads = [
      rawThread("t1", { group: AUTH, snoozedUntil: until, snoozedAt: BASE }),
      rawThread("t2", { group: BILLING, settledOverride: "settled", settledAt: BASE }),
    ];
    const rows = (options: Parameters<typeof entriesFor>[1]) => shape(entriesFor(threads, options)).filter((value) => value.startsWith("t") || value.startsWith("group"));
    expect(rows({})).toEqual(["group:Auth:1", "group:Billing:1"]);
    expect(rows({ toggledGroupKeys: new Set(["snoozed:ga", "settled:gb"]) })).toEqual(["group:Auth:1", "t1", "group:Billing:1", "t2"]);
  });

  test("Snoozed members that wake together show the shared wake label on the heading", () => {
    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const entries = entriesFor([
      rawThread("t1", { group: AUTH, snoozedUntil: until, snoozedAt: BASE }),
      rawThread("t2", { group: AUTH, snoozedUntil: until, snoozedAt: BASE }),
    ]);
    const heading = entries.find((entry) => entry.kind === "group");
    expect(heading?.kind === "group" && heading.wakeLabel).toMatch(/\S/);
  });

  test("the Settled page marks a group it lists in part: 3+", () => {
    const settled = (id: string) => rawThread(id, { group: AUTH, settledOverride: "settled", settledAt: BASE, updatedAt: BASE });
    const state = { ...createBaseState(), rawProjects: [rawProject], rawThreadShells: [settled("t1"), settled("t2"), settled("t3")], clientSettings: { ...DEFAULT_CLIENT_SETTINGS } };
    const model = deriveSidebarModel(state, { inboxMode: true, settledShelfExpanded: true, settledLimit: 0, isListedSettled: (thread) => thread.id !== "t3" });
    const heading = flattenSidebarModelEntries(model).find((entry) => entry.kind === "group");
    expect(heading?.kind === "group" && heading.outline.partial).toBe(true);
    expect(heading?.kind === "group" && heading.outline.members).toHaveLength(2);
  });

  test("a search lists every thread and draws no headings, folded or not", () => {
    const threads = [rawThread("t1", { group: AUTH }), rawThread("t2", { group: AUTH })];
    const entries = entriesFor(threads, { toggledGroupKeys: new Set(["ga"]), expandAll: true });
    expect(entries.some((entry) => entry.kind === "group")).toBe(false);
    expect(shape(entries).filter((value) => value.startsWith("t"))).toEqual(["t1", "t2"]);
  });

  test("project folders list their threads plain: groups appear in Pinned and the shelves only", () => {
    const entries = entriesFor([rawThread("t1", { group: AUTH }), rawThread("t2", { group: AUTH })], {}, { inboxMode: false });
    expect(entries.some((entry) => entry.kind === "group")).toBe(false);
  });
});
