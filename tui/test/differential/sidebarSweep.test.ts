/**
 * `ui/sidebarDrag.ts` `sweepThreadIds` against web's `resolveSidebarSweepKeys` (`components/Sidebar.logic.ts`), fed the
 * same rows: web passes the ordered thread keys and a `canApply` that keeps the pressed row's section.
 */
import { describe, expect, test } from "bun:test";

import { sweepThreadIds } from "../../src/ui/sidebarDrag.ts";
import type { SidebarEntry } from "../../src/ui/sidebar.ts";
import { importWebLogic } from "./webLogic.ts";
import { registerWebUiStubs } from "./webUiStubs.ts";

type WebFn = (...args: any[]) => any;

await importWebLogic("components/threadActionMenu.logic.ts");
registerWebUiStubs();
const sidebar = await importWebLogic<Record<"resolveSidebarSweepKeys", WebFn>>("components/Sidebar.logic.ts");

const SECTIONS = ["pinned", "pinned", "active", "active", "active", "snoozed", "settled", "settled"] as const;
const entries = SECTIONS.map((section, index) => ({
  kind: "thread", value: `thread:t${index}`, label: `t${index}`, depth: 1, section, thread: { id: `t${index}` },
})) as unknown as SidebarEntry[];

describe("sweeping rows (resolveSidebarSweepKeys)", () => {
  test("every pair of pressed and last-passed rows covers the same threads as web", () => {
    const keys = entries.map((entry) => entry.value);
    for (const origin of keys) {
      for (const target of keys) {
        const section = entries.find((entry) => entry.value === origin)!.kind === "thread" ? (entries.find((entry) => entry.value === origin) as any).section : null;
        const canApply = (key: string) => (entries.find((entry) => entry.value === key) as any).section === section;
        const expected = (sidebar.resolveSidebarSweepKeys(keys, origin, target, canApply) as string[]).map((key) => key.slice("thread:".length));
        expect(sweepThreadIds(entries, origin, target)).toEqual(expected);
      }
    }
  });
});
