import { describe, expect, test } from "bun:test";

import { createLiveTuiStore } from "../../src/state/runtime.ts";
import { makeTempDir } from "./testUtils.ts";

describe("createLiveTuiStore projection", () => {
  test("boots to a clean discovering state when no server or token exists", () => {
    const root = makeTempDir("t3-live-store-empty");
    const store = createLiveTuiStore({
      argv: [],
      env: { T3_HOME: joinMissing(root), T3_TUI_CONFIG_DIR: root },
      isProcessAlive: () => false,
      discoveryPollMs: 60_000,
    });
    const state = store.getState();
    expect(state.projects).toEqual([]);
    expect(state.threads).toEqual([]);
    expect(state.messages).toEqual([]);
    expect(state.pendingApproval).toBeNull();
    expect(state.pendingUserInput).toBeNull();
    expect(["discovering", "disconnected", "connecting"]).toContain(state.connection.phase);
    store.actions.updateComposerDraft("hello");
    expect(store.getState().composerDraft).toBe("hello");
    store.dispose();
  });
});

function joinMissing(root: string): string {
  return `${root}/missing-t3-home`;
}
