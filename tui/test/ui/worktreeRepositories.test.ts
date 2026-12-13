/**
 * Web's `WorktreeRepositoriesControl.tsx`: the chip and its checklist menu, with a filter above 8 repositories,
 * the base branch for a plain folder, Select all and Select none.
 */
import { describe, expect, test } from "bun:test";

import type { WorktreeRepositoriesView } from "../../src/state/worktreeRepositories.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const choice = (name: string, relativePath?: string) => ({ repositoryPath: `/work/${name}`, name, ...(relativePath === undefined ? {} : { relativePath }) });

function view(overrides: Partial<WorktreeRepositoriesView> = {}): WorktreeRepositoriesView {
  const choices = [choice("api"), choice("web"), choice("tools", "infra/tools")];
  return {
    choices, selected: choices.map((entry) => entry.repositoryPath), label: "All repositories", needsChoice: false,
    strategyRepositories: undefined, offersBaseBranch: false, baseBranch: "", chosen: false, ...overrides,
  };
}

function mount(worktreeRepositories: WorktreeRepositoriesView, modalOpen = false) {
  const harness = createHarness({
    sidebarVisible: false,
    worktreeRepositories,
    ...(modalOpen ? { modal: { kind: "worktree-repositories" as const } } : {}),
  });
  const calls: [string, ...unknown[]][] = [];
  Object.assign(harness.actions, { worktreeRepositories: {
    open: () => {
      calls.push(["open"]);
      harness.state = { ...harness.state, modal: { kind: "worktree-repositories" } };
    },
    choose: (paths: readonly string[]) => void calls.push(["choose", paths]),
    setBaseBranch: (branch: string) => void calls.push(["setBaseBranch", branch]),
  } });
  const app = createUiTestApp(harness, { columns: 110, rows: 34, shortcuts: true });
  app.frame.redraw();
  app.settle();
  return { app, calls, harness };
}

describe("repositories chip", () => {
  test("names the choice, and opens the menu when pressed", () => {
    const { app, calls } = mount(view());
    expect(screenText(app)).toContain("All repositories ▾");
    const chip = app.find("All repositories ▾")!;
    app.click(chip.x + 2, chip.y);
    expect(calls).toEqual([["open"]]);
  });

  test("is drawn as a warning when the project needs a choice", () => {
    const { app } = mount(view({ label: "Choose repositories", needsChoice: true, selected: [] }));
    expect(screenText(app)).toContain("Choose repositories ▾");
  });
});

describe("repositories menu", () => {
  test("lists each repository checked or not, with its relative path", () => {
    const { app } = mount(view({ selected: ["/work/api"] }), true);
    const text = screenText(app);
    expect(text).toContain("Each gets its own worktree on the thread's branch");
    expect(text).toContain("[x] api");
    expect(text).toContain("[ ] web");
    expect(text).toContain("[ ] tools  infra/tools");
    expect(text).toContain("Select all");
    expect(text).toContain("Select none");
  });

  test("toggling a repository chooses the others as they were, in order", () => {
    const { app, calls } = mount(view({ selected: ["/work/api", "/work/tools"] }), true);
    app.press("down");
    app.press("space");
    expect(calls).toEqual([["choose", ["/work/api", "/work/web", "/work/tools"]]]);
    app.press("up");
    app.press("enter");
    expect(calls.at(-1)).toEqual(["choose", ["/work/tools"]]);
  });

  test("Select all chooses every repository and is off when all are chosen; Select none chooses []", () => {
    const some = mount(view({ selected: ["/work/api"] }), true);
    const all = some.app.find("Select all")!;
    some.app.click(all.x + 1, all.y);
    expect(some.calls).toEqual([["choose", ["/work/api", "/work/web", "/work/tools"]]]);
    const none = some.app.find("Select none")!;
    some.app.click(none.x + 1, none.y);
    expect(some.calls.at(-1)).toEqual(["choose", []]);
    const full = mount(view(), true);
    const disabled = full.app.find("Select all")!;
    full.app.click(disabled.x + 1, disabled.y);
    expect(full.calls).toEqual([]);
  });

  test("Select none is off once the user chose nothing", () => {
    const { app, calls } = mount(view({ selected: [], chosen: true, strategyRepositories: [] }), true);
    const none = app.find("Select none")!;
    app.click(none.x + 1, none.y);
    expect(calls).toEqual([]);
  });

  test("a project with more than 8 repositories gets a filter that narrows by name", () => {
    const choices = Array.from({ length: 10 }, (_, index) => choice(index === 4 ? "needle" : `repo-${index}`));
    const { app } = mount(view({ choices, selected: [] , needsChoice: true, label: "Choose repositories" }), true);
    expect(screenText(app)).toContain("Filter repositories");
    expect(screenText(app)).toContain("Choose the repositories this thread works on");
    app.type("need");
    app.settle();
    const text = screenText(app);
    expect(text).toContain("needle");
    expect(text).not.toContain("repo-1");
    app.type("zzz");
    app.settle();
    expect(screenText(app)).toContain("No repositories match");
  });

  test("a plain project folder names its base branch in the menu, each keystroke stored trimmed by the action", () => {
    const { app, calls } = mount(view({ offersBaseBranch: true, baseBranch: "rel" }), true);
    expect(screenText(app)).toContain("Start from this branch where a repository has it: rel");
    for (let index = 0; index < 3; index += 1) app.press("down");
    app.type("e");
    expect(calls).toEqual([["setBaseBranch", "rele"]]);
    app.press("backspace");
    expect(calls.at(-1)).toEqual(["setBaseBranch", "re"]);
  });

  test("Escape closes the menu", () => {
    const { app, calls, harness } = mount(view(), true);
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    expect(calls).toEqual([]);
  });

  test("closing the menu resets the filter: reopened, every repository is listed again", () => {
    const choices = Array.from({ length: 10 }, (_, index) => choice(index === 4 ? "needle" : `repo-${index}`));
    const { app, harness } = mount(view({ choices, selected: [], needsChoice: true, label: "Choose repositories" }), true);
    app.type("need");
    app.settle();
    expect(screenText(app)).not.toContain("repo-1");
    app.press("escape");
    harness.actions.setModal({ kind: "worktree-repositories" });
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("repo-1");
    expect(screenText(app)).toContain("needle");
  });
});
