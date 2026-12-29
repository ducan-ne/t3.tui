/** `client.sharedPanelWidth` (web ChatView): the right panel's width is each thread's own unless the setting is on. */
import { afterEach, describe, expect, test } from "bun:test";

import { isolatedLiveStore, type IsolatedLiveStore } from "./liveStoreHarness.ts";

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

describe("the right panel's width", () => {
  test("follows the thread, and one width serves every thread once shared", async () => {
    live = isolatedLiveStore("t3-panel-width");
    const { store } = live;
    const width = () => store.getState().diffDrawerWidth;
    store.actions.selectThread("a");
    store.actions.resizeDiffDrawer?.(60);
    expect(width()).toBe(60);
    store.actions.selectThread("b");
    expect(width()).toBeUndefined();
    store.actions.resizeDiffDrawer?.(90);
    store.actions.selectThread("a");
    expect(width()).toBe(60);
    store.actions.updateClientSettings?.({ sharedPanelWidth: true });
    expect(width()).toBeUndefined();
    store.actions.resizeDiffDrawer?.(72);
    store.actions.selectThread("b");
    expect(width()).toBe(72);
  });
});
