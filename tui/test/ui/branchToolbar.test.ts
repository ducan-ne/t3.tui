/**
 * The branch toolbar as the user sees it: web's strip under the composer (`BranchToolbar.tsx`: Run on,
 * Workspace, Branch) and its pickers (`BranchPicker.tsx` search, Enter, load more, Start from remote;
 * `BranchToolbarEnvironmentSelector.tsx` pin). Actions are stubbed on the harness and the exact calls asserted.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import type { BranchToolbarPickerView, ToolbarPickerItem } from "../../src/state/branchToolbarController.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const rawProject = (environmentId: string, id: string, workspaceRoot: string) => ({
  environmentId, id, title: "repo", workspaceRoot, defaultModelSelection: null, scripts: [],
  repositoryIdentity: { canonicalKey: "github.com/acme/repo", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" }, displayName: "acme/repo", name: "repo" },
});

const draftState = (overrides: Partial<TuiAppState> = {}): Partial<TuiAppState> => ({
  sidebarVisible: false,
  threadDetailsInlineOpen: false,
  threadDetailsOpen: false,
  activeThreadId: null,
  activeDraft: { draftId: "d1", projectId: "p1", environmentId: "env-a", projectTitle: "t3code", workspaceRoot: "/work/t3code", envMode: "local", branch: "main", worktreePath: null, startFromOrigin: false },
  rawProjects: [rawProject("env-a", "p1", "/work/t3code"), rawProject("env-b", "p1", "/srv/t3code")] as never,
  environments: [
    { environmentId: "env-a", label: "Laptop", phase: "connected" },
    { environmentId: "env-b", label: "Studio", phase: "connected" },
  ],
  activeVcsStatus: { isRepo: true, refName: "main" },
  ...overrides,
});

const item = (value: string, extra: Partial<ToolbarPickerItem> = {}): ToolbarPickerItem => ({
  value, label: value, detail: null, selected: false, disabled: false, pinned: false, separatorBefore: false, kind: "ref", ...extra,
});

const view = (extra: Partial<BranchToolbarPickerView> = {}): BranchToolbarPickerView => ({
  picker: "branch", title: "Branch", searchable: true, query: "", items: [], status: null, notice: null, emptyText: "No refs found.",
  startFromOrigin: null, hasNextPage: false, loading: false, ...extra,
});

function mount(initial: Partial<TuiAppState>) {
  const harness = createHarness(initial);
  const record = (name: string) => (...args: unknown[]) => void harness.calls.push([name, ...args]);
  Object.assign(harness.actions, { branchToolbar: {
    open: (picker: string) => (harness.calls.push(["open", picker]), true),
    close: record("close"),
    setQuery: (query: string) => {
      harness.calls.push(["setQuery", query]);
      if (harness.state.branchToolbarPicker) harness.state = { ...harness.state, branchToolbarPicker: { ...harness.state.branchToolbarPicker, query } };
    },
    select: record("select"),
    loadMore: record("loadMore"),
    toggleStartFromOrigin: record("toggleStartFromOrigin"),
    togglePin: record("togglePin"),
    copyBranchName: record("copyBranchName"),
    usePreviousWorktree: () => true,
    cycleHost: () => true,
    checkDraftSendReady: () => true,
  } });
  return { harness, app: createUiTestApp(harness, { columns: 120, rows: 32, shortcuts: true }) };
}

function click(app: ReturnType<typeof createUiTestApp>, label: string) {
  const y = app.screen().findIndex((row) => row.includes(label));
  expect(y).toBeGreaterThanOrEqual(0);
  app.click(app.screen()[y]!.indexOf(label) + 1, y);
}

describe("the toolbar line under the composer", () => {
  test("a draft shows its machine, workspace and branch, each opening its picker on a click", () => {
    const { harness, app } = mount(draftState());
    const screen = screenText(app);
    expect(screen).toContain("Laptop");
    expect(screen).toContain("Current checkout");
    expect(screen).toContain("main");
    click(app, "Laptop");
    click(app, "Current checkout");
    click(app, "main ▾");
    expect(harness.calls).toEqual([["open", "host"], ["open", "workspace"], ["open", "branch"]]);
  });

  test("a New worktree draft reads the way web labels it", () => {
    const { app } = mount(draftState({ activeDraft: { ...draftState().activeDraft!, envMode: "worktree", startFromOrigin: true } }));
    expect(screenText(app)).toContain("New worktree");
    expect(screenText(app)).toContain("From main");
  });

  test("a started thread shows no strip unless Settings keeps it (persistComposerContextStrip)", () => {
    const { app } = mount({ activeDraft: null, rawProjects: draftState().rawProjects!, activeVcsStatus: { isRepo: true, refName: "main" } });
    expect(screenText(app)).not.toContain("Current checkout ▾");
    expect(screenText(app)).not.toContain("Laptop");
  });

  test("a project that is not a Git repository offers no workspace or branch", () => {
    const { app } = mount(draftState({ activeVcsStatus: { isRepo: false, refName: null }, environments: [{ environmentId: "env-a", label: "Laptop", phase: "connected" }] }));
    expect(screenText(app)).not.toContain("Current checkout");
  });
});

describe("the picker dialog", () => {
  const open = (picker: BranchToolbarPickerView) => mount(draftState({ modal: { kind: "branch-toolbar" }, branchToolbarPicker: picker }));

  test("lists refs with their badges, the status line and web's search placeholder", () => {
    const { app } = open(view({
      items: [item("main", { detail: "current", selected: true }), item("feature/x"), item("origin/feature/y", { detail: "remote" })],
      status: "Showing 3 of 240 refs",
    }));
    const screen = screenText(app);
    expect(screen).toContain("Search refs...");
    expect(screen).toContain("✓ main  current");
    expect(screen).toContain("feature/x");
    expect(screen).toContain("origin/feature/y  remote");
    expect(screen).toContain("Showing 3 of 240 refs");
  });

  test("typing searches (the query goes to the server); Down then Enter picks the second ref", () => {
    const { harness, app } = open(view({ items: [item("main"), item("feature/x")] }));
    app.type("fea");
    expect(harness.calls.at(-1)).toEqual(["setQuery", "fea"]);
    app.press("down");
    app.press("enter");
    expect(harness.calls.at(-1)).toEqual(["select", "feature/x"]);
  });

  test("a disabled ref cannot be picked", () => {
    const { harness, app } = open(view({ items: [item("wt", { disabled: true })], notice: "Stop the current turn to switch worktrees." }));
    expect(screenText(app)).toContain("Stop the current turn to switch worktrees.");
    app.press("enter");
    expect(harness.calls).toEqual([]);
  });

  test("Esc closes", () => {
    const { harness, app } = open(view({ items: [item("main")] }));
    app.press("escape");
    expect(harness.calls).toContainEqual(["close"]);
  });

  test("the end of a list with more pages asks for the next page (onEndReached)", async () => {
    const { harness } = open(view({ items: [item("main")], hasNextPage: true }));
    await Promise.resolve();
    expect(harness.calls).toContainEqual(["loadMore"]);
  });

  test("the worktree base picker shows Start from remote; Alt+O and a click flip it", () => {
    const { harness, app } = open(view({ title: "Base branch", items: [item("main")], startFromOrigin: true }));
    expect(screenText(app)).toContain("[x] Start from remote");
    app.press("alt+o");
    click(app, "Start from remote");
    expect(harness.calls.filter((call) => call[0] === "toggleStartFromOrigin")).toHaveLength(2);
  });

  test("Alt+Y copies the highlighted ref's name (web's Copy branch name)", () => {
    const { harness, app } = open(view({ items: [item("main"), item("feature/x")] }));
    app.press("down");
    app.press("alt+y");
    expect(harness.calls).toContainEqual(["copyBranchName", "feature/x"]);
  });

  test("a click on a row picks it", () => {
    const { harness, app } = open(view({ items: [item("main"), item("feature/x")] }));
    click(app, "feature/x");
    expect(harness.calls.at(-1)).toEqual(["select", "feature/x"]);
  });
});

describe("the Run on picker", () => {
  const host = (extra: Partial<BranchToolbarPickerView> = {}) =>
    mount(draftState({
      modal: { kind: "branch-toolbar" },
      branchToolbarPicker: view({
        picker: "host", title: "Run on", searchable: false, emptyText: "",
        items: [
          item("env-b", { label: "Studio", kind: "host", pinned: true }),
          item("env-a", { label: "Laptop", kind: "host", selected: true, separatorBefore: true }),
        ],
        ...extra,
      }),
    }));

  test("marks the chosen machine and the pinned ones, with a rule between pinned and the rest", () => {
    const { app } = host();
    const screen = screenText(app);
    expect(screen).toContain("○ ★ Studio");
    expect(screen).toContain("● ☆ Laptop");
    const studio = app.screen().findIndex((row) => row.includes("★ Studio"));
    const laptop = app.screen().findIndex((row) => row.includes("☆ Laptop"));
    expect(laptop - studio).toBe(2);
  });

  test("the pin chord (thread.pin) toggles the highlighted machine", () => {
    const { harness, app } = host();
    app.press("alt+p");
    expect(harness.calls).toContainEqual(["togglePin", "env-a"]);
  });

  test("the star is the pin button: a click pins that machine and does not pick it", () => {
    const { harness, app } = host();
    const y = app.screen().findIndex((row) => row.includes("☆ Laptop"));
    app.click(app.screen()[y]!.indexOf("☆ Laptop"), y);
    expect(harness.calls).toEqual([["togglePin", "env-a"]]);
  });

  test("Enter picks the highlighted machine (the current one opens highlighted)", () => {
    const { harness, app } = host();
    app.press("up");
    app.press("enter");
    expect(harness.calls.at(-1)).toEqual(["select", "env-b"]);
  });
});

describe("the new-thread dialog's worktree draft (D6:route:/_chat/new)", () => {
  test("a New worktree draft with a typed branch carries the base and no worktreePath, so the send still runs prepareWorktree", async () => {
    const { AtomRegistry } = await import("effect/reactivity");
    const { createNewThreadDialogController } = await import("../../src/ui/newThreadDialog.ts");
    const { createDraftThreadStore } = await import("../../src/state/draftThreads.ts");
    const registry = AtomRegistry.make();
    const store = createDraftThreadStore(registry);
    const controller = createNewThreadDialogController({
      registry,
      store,
      projects: [{ projectId: "p1", environmentId: "env-a", title: "alpha", workspaceRoot: "/work/alpha" }] as never,
      models: [],
    });
    controller.open();
    controller.highlightField("workspace");
    controller.adjust(1);
    controller.setBranch("main");
    const draft = controller.draft();
    expect(draft).toMatchObject({ envMode: "worktree", branch: "main", worktreePath: null });
  });
});

describe("the chords (composer.branch, composer.workspace, composer.host, composer.previousWorktree)", () => {
  test("each terminal chord of the TUI keymap reaches its action through the shortcut dispatcher", async () => {
    const { effectiveKeymap } = await import("../../src/platform/tuiKeymap.ts");
    const configDir = mkdtempSync(join(tmpdir(), "t3-branch-toolbar-keymap-"));
    const { harness, app } = mount(draftState({ resolvedKeybindings: effectiveKeymap([], { T3_TUI_CONFIG_DIR: configDir }) as never }));
    for (const chord of ["alt+v", "alt+'", "alt+;", "alt+="]) app.press(chord);
    rmSync(configDir, { recursive: true, force: true });
    expect(harness.calls).toEqual([["open", "branch"], ["open", "workspace"], ["open", "host"]]);
  });
});
