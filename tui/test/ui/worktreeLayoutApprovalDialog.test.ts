/** Web's `WorktreeLayoutApprovalDialogHost.tsx`: the commands as they will run, Approve and continue or Cancel. */
import { describe, expect, test } from "bun:test";

import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function mount() {
  const harness = createHarness({
    modal: {
      kind: "worktree-layout-approval",
      requestId: 7,
      projectTitle: "Layout",
      commands: [
        { kind: "create", command: "./scripts/new-workspace.sh --fast", approved: false },
        { kind: "remove", command: "./scripts/rm-workspace.sh", approved: false },
      ],
    },
  });
  const answers: [number, boolean][] = [];
  harness.actions.resolveWorktreeLayoutApproval = (id, approved) => void answers.push([id, approved]);
  const app = createUiTestApp(harness, { columns: 100, rows: 30, shortcuts: true });
  app.frame.redraw();
  app.settle();
  return { app, answers };
}

describe("worktree layout approval dialog", () => {
  test("shows the project, each command's text and when it runs, with Cancel and Approve and continue", () => {
    const text = screenText(mount().app);
    expect(text).toContain("Let this project run its worktree commands?");
    expect(text).toContain("Layout sets up worktree threads with its own commands from t3.json");
    expect(text).toContain("Runs when a worktree thread starts, and when its folder is restored");
    expect(text).toContain("./scripts/new-workspace.sh --fast");
    expect(text).toContain("Runs when a thread's worktree is removed");
    expect(text).toContain("./scripts/rm-workspace.sh");
    expect(text).toContain("[Cancel]");
    expect(text).toContain("[Approve and continue]");
  });

  test("starts on Cancel: Enter declines, Tab then Enter approves, y approves, n and Esc decline, each for this request", () => {
    const enter = mount();
    enter.app.press("enter");
    expect(enter.answers).toEqual([[7, false]]);
    const tab = mount();
    tab.app.press("tab");
    tab.app.press("enter");
    expect(tab.answers).toEqual([[7, true]]);
    const yes = mount();
    yes.app.type("y");
    expect(yes.answers).toEqual([[7, true]]);
    const no = mount();
    no.app.type("n");
    expect(no.answers).toEqual([[7, false]]);
    const escape = mount();
    escape.app.press("escape");
    expect(escape.answers).toEqual([[7, false]]);
  });
});
