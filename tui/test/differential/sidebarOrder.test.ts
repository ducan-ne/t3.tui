/**
 * `state/sidebarOrder.ts` against web's own `resolveAdjacentThreadId` (components/Sidebar.logic.ts), which
 * `Sidebar.tsx` runs for `thread.previous` / `thread.next`.
 */
import { describe, expect, test } from "bun:test";

import { resolveAdjacentRowKey } from "../../src/state/sidebarOrder.ts";
import { importWebLogic } from "./webLogic.ts";
import { registerWebUiStubs } from "./webUiStubs.ts";

type Web = {
  resolveAdjacentThreadId: (input: {
    threadIds: readonly string[];
    currentThreadId: string | null;
    direction: "previous" | "next";
  }) => string | null;
};

// Sidebar.logic.ts imports React hooks this workspace does not install.
registerWebUiStubs();
const web = await importWebLogic<Web>("components/Sidebar.logic.ts");

describe("resolveAdjacentRowKey matches web's resolveAdjacentThreadId", () => {
  test("for every list shape, current row and direction", () => {
    const lists = [[], ["a"], ["a", "b"], ["a", "b", "c", "d"]];
    for (const keys of lists) {
      for (const currentKey of [null, "a", "b", "d", "missing"]) {
        for (const direction of ["previous", "next"] as const) {
          expect(resolveAdjacentRowKey({ keys, currentKey, direction })).toBe(
            web.resolveAdjacentThreadId({ threadIds: keys, currentThreadId: currentKey, direction }),
          );
        }
      }
    }
  });
});
