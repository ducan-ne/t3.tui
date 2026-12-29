/** An agent's default row layout against this device's own edits (`useDefaultTheme.ts` `adoptAgentSidebarRowLayout`). */
import { describe, expect, test } from "bun:test";

import { effectiveSidebarRowLayout, sidebarRowLayoutSetAt } from "../../src/state/sidebarRowLayoutDefault.ts";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";

const agent = { top: ["title"] };
const own = { bottom: ["branch"] };
const config = (setAt: string) =>
  ({ settings: { ...DEFAULT_SERVER_SETTINGS, defaultSidebarRowLayout: agent, defaultSidebarRowLayoutSetAt: setAt } }) as never;
const client = (setAt: string) => ({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: own, sidebarRowLayoutSetAt: setAt });

describe("the sidebar row layout in force", () => {
  test("a set newer than the last edit here applies; an older one, or none, keeps this device's", () => {
    expect(effectiveSidebarRowLayout(client("2026-01-01T00:00:00.000Z"), config("2026-02-01T00:00:00.000Z"))).toEqual(agent);
    expect(effectiveSidebarRowLayout(client("2026-03-01T00:00:00.000Z"), config("2026-02-01T00:00:00.000Z"))).toEqual(own);
    expect(effectiveSidebarRowLayout(client(""), config(""))).toEqual(own);
    expect(effectiveSidebarRowLayout(client(""), null)).toEqual(own);
  });

  test("an edit is stamped no older than the set it replaces, so the set does not come back over it", () => {
    const ahead = "2999-01-01T00:00:00.000Z";
    const stamped = sidebarRowLayoutSetAt(client(""), config(ahead));
    expect(stamped).toBe(ahead);
    expect(effectiveSidebarRowLayout(client(stamped), config(ahead))).toEqual(own);
  });
});
