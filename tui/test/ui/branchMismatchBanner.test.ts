/**
 * Web's `branchMismatchBannerItem`: "Branch changed from <branch>" with Restore branch and a dismiss, shown once
 * the composer has content.
 */
import { describe, expect, test } from "bun:test";

import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function mount(overrides: Record<string, unknown> = {}, mismatch: Record<string, unknown> = {}) {
  const harness = createHarness({
    sidebarVisible: false,
    activeThreadId: "thread-banner",
    composerDraft: "continue the work",
    branchMismatch: {
      threadId: "thread-banner",
      mismatch: { threadBranch: "feature/thread", currentBranch: "main" },
      hasWorkingTreeChanges: false,
      canWriteSourceControl: true,
      restoring: false,
      ...mismatch,
    },
    ...overrides,
  } as never);
  let restores = 0;
  harness.actions.restoreThreadBranch = async () => void (restores += 1);
  const app = createUiTestApp(harness, { columns: 110, rows: 30 });
  app.frame.redraw();
  app.settle();
  return { app, restores: () => restores };
}

describe("branch mismatch banner", () => {
  test("names the thread's branch and offers Restore branch and a dismiss", () => {
    const text = screenText(mount().app);
    expect(text).toContain("Branch changed from feature/thread");
    expect(text).toContain("[Restore branch]");
    expect(text).toContain("[×]");
  });

  test("Restore branch presses the restore action", () => {
    const { app, restores } = mount();
    const button = app.find("[Restore branch]")!;
    app.click(button.x + 2, button.y);
    expect(restores()).toBe(1);
  });

  test("stays hidden until the composer has content", () => {
    const { app } = mount({ activeThreadId: "thread-empty", composerDraft: "" }, { threadId: "thread-empty" });
    expect(screenText(app)).not.toContain("Branch changed from");
  });

  test("the dismiss hides the notice for this mismatch", () => {
    const { app } = mount({ activeThreadId: "thread-dismiss" }, { threadId: "thread-dismiss" });
    const dismiss = app.find("[×]")!;
    app.click(dismiss.x + 1, dismiss.y);
    app.settle();
    expect(screenText(app)).not.toContain("Branch changed from");
  });

  test("without the write scope Restore branch is drawn off and does nothing; while restoring it says so", () => {
    const off = mount({ activeThreadId: "thread-off" }, { threadId: "thread-off", canWriteSourceControl: false });
    const button = off.app.find("[Restore branch]")!;
    off.app.click(button.x + 2, button.y);
    expect(off.restores()).toBe(0);
    const busy = mount({ activeThreadId: "thread-busy" }, { threadId: "thread-busy", restoring: true });
    expect(screenText(busy.app)).toContain("[Restoring…]");
    expect(screenText(busy.app)).not.toContain("[Restore branch]");
  });
});
