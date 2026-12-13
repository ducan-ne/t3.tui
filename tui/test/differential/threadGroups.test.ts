/**
 * `state/threadGroups.ts` and `state/threadGroupActions.ts` against web's own modules, fed the same inputs:
 * - `components/Sidebar.logic.ts`: `threadGroupDestinations`, `deleteSelectedThreadEntries`;
 * - `components/threadActionMenu.logic.ts`: `buildGroupMenuItems` (the terminal menu lists its submenu in place).
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";

import { deleteSelectedThreadEntries } from "../../src/state/threadGroupActions.ts";
import { groupMenuItemSpecs, threadGroupDestinations } from "../../src/state/threadGroups.ts";
import { importWebLogic } from "./webLogic.ts";
import { registerWebUiStubs } from "./webUiStubs.ts";

type WebFn = (...args: any[]) => any;
const menu = await importWebLogic<Record<"buildGroupMenuItems", WebFn>>("components/threadActionMenu.logic.ts");
registerWebUiStubs();
const sidebar = await importWebLogic<Record<"threadGroupDestinations" | "deleteSelectedThreadEntries", WebFn>>("components/Sidebar.logic.ts");

const member = (environmentId: string, projectId: string) => ({ environmentId, projectId });

describe("threadGroupDestinations (Sidebar.logic.ts)", () => {
  const labelOf = (labels: Record<string, string | null | undefined>) => (ref: { environmentId: string; projectId: string }) =>
    labels[`${ref.environmentId}:${ref.projectId}`] ?? null;
  const cases = [
    { members: [], labels: {} },
    { members: [member("a", "p1")], labels: { "a:p1": "Repo" } },
    { members: [member("a", "p1"), member("a", "p1"), member("a", "p2")], labels: { "a:p1": "Repo", "a:p2": "Other" } },
    { members: [member("a", "p1"), member("b", "p1")], labels: { "a:p1": "Repo", "b:p1": "Repo" } },
    { members: [member("a", "p1"), member("b", "p2")], labels: { "a:p1": null, "b:p2": "Remote" } },
  ];
  for (const [index, { members, labels }] of cases.entries()) {
    test(`case ${index} agrees with web`, () => {
      const input = {
        members,
        projectLabel: labelOf(labels),
        environmentLabel: (environmentId: string) => (environmentId === "a" ? "Laptop" : "Server"),
      };
      expect(threadGroupDestinations(input as never)).toEqual(sidebar.threadGroupDestinations(input));
    });
  }
});

describe("the group menu items (buildGroupMenuItems)", () => {
  const groups = [{ id: "g1", name: "Auth" }, { id: "g2", name: "Search" }];
  /** Web's items with the submenu's children listed in place, ids only. */
  const flat = (items: readonly { id: string; children?: readonly { id: string }[] }[]): string[] =>
    items.flatMap((item) => (item.children === undefined ? [item.id] : item.children.map((child) => child.id)));

  for (const grouped of [false, true]) {
    for (const list of [[], groups]) {
      test(`grouped ${grouped}, ${list.length} groups: same entries in the same order`, () => {
        const web = menu.buildGroupMenuItems({ grouped, groups: list });
        const ours = groupMenuItemSpecs({ grouped, groups: list });
        expect(ours.map((item): string => item.id)).toEqual(flat(web));
      });
    }
  }

  test("the verb follows whether the thread is grouped, as web's labels", () => {
    expect(groupMenuItemSpecs({ grouped: false, groups: [] })[0]!.label).toBe(menu.buildGroupMenuItems({ grouped: false, groups: [] })[0].label);
    expect(groupMenuItemSpecs({ grouped: true, groups: [] })[0]!.label).toBe(menu.buildGroupMenuItems({ grouped: true, groups: [] })[0].label);
    const web = menu.buildGroupMenuItems({ grouped: true, groups });
    expect(groupMenuItemSpecs({ grouped: true, groups })[0]!.label.startsWith(web[0].label)).toBe(true);
    expect(groupMenuItemSpecs({ grouped: true, groups }).at(-1)!.label).toBe(web.at(-1).label);
  });
});

describe("deleteSelectedThreadEntries (Sidebar.logic.ts)", () => {
  const success = { _tag: "Success", value: undefined };
  const failure = (error: string) => ({ _tag: "Failure", cause: Cause.fail(new Error(error)) });
  const interrupted = { _tag: "Failure", cause: Cause.interrupt() };

  test("counts successes, keeps the first failure and stops at an interruption, as web", async () => {
    const replies: Record<string, unknown> = { a: success, b: failure("b"), c: failure("c"), d: interrupted, e: success };
    const run = async (fn: WebFn) => {
      const seen: string[][] = [];
      const result = await fn({
        entries: ["a", "b", "c", "d", "e"].map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }: { threadKey: string }, deleted: ReadonlySet<string>) => {
          seen.push([threadKey, ...[...deleted]]);
          return threadKey === "z" ? null : replies[threadKey];
        },
      });
      return { deleted: [...result.deletedThreadKeys], first: result.firstFailure?.cause ? String(Cause.squash(result.firstFailure.cause)) : null, seen };
    };
    expect(await run(deleteSelectedThreadEntries as WebFn)).toEqual(await run(sidebar.deleteSelectedThreadEntries));
  });
});
