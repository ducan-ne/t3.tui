/** The runtime's side of the recent-thread switcher and of `thread.popout`. */
import { afterEach, describe, expect, test } from "bun:test";

import { isolatedLiveStore, type IsolatedLiveStore } from "./liveStoreHarness.ts";

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("thread visits and pop-out", () => {
  test("every thread the view shows is a visit, most recent first", async () => {
    live = isolatedLiveStore("t3-recent-visits");
    const { store } = live;
    for (const threadId of ["a", "b", "a"]) {
      store.actions.selectThread(threadId);
      await settle();
    }
    expect(store.getState().threadVisits).toEqual(["a", "b"]);
  });

  test("popping out with no command set says where to set one", () => {
    live = isolatedLiveStore("t3-popout-unset");
    live.store.actions.popOutThread?.("a");
    expect(live.store.getState().statusMessage).toContain("Set Pop-out command in Settings");
  });
});
