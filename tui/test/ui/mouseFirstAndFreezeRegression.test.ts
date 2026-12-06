import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { createTestApp, type Frame, type Key } from "tui";
import { renderT3App } from "../../src/ui/index.ts";
import { createIntegratedRenderOptions, resolveSafeOpenPath } from "../../src/app.ts";
import { T3Composer } from "../../src/composer/index.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import type { T3State } from "../../src/t3-bridge/index.ts";
import { createRightPanelStore, rightPanelThreadKeyFor, type RightPanelStore } from "../../src/state/rightPanelStore.ts";
import { createLiveTerminalController, createOfflineTerminalController, type LiveTerminalAtoms } from "../../src/state/terminalProjection.ts";
import { EnvironmentId, ThreadId } from "../../src/t3-bridge/index.ts";
import { resolveAppLayout } from "../../src/ui/layout.ts";
import { createLiveTtyOutput } from "../../src/platform/liveTtyOutput.ts";
import { TerminalDrawer } from "../../src/terminal/drawer.ts";
import { renderRightPanel } from "../../src/diff/rightPanel.ts";
import {
  EnvironmentMenu,
  environmentMenuRect,
  type EnvironmentMenuApi,
} from "../../src/ui/environmentMenu.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import {
  SidebarThreadMenu,
  sidebarThreadMenuRect,
  type SidebarThreadMenuApi,
} from "../../src/ui/sidebarMenu.ts";
import { renderSnoozeMenu, type SnoozeMenuApi } from "../../src/ui/snoozeMenu.ts";
import {
  createThreadSearchController,
  renderThreadSearch,
  threadSearchOverlayRect,
} from "../../src/ui/threadSearch.ts";
import {
  createNewThreadDialogController,
  renderNewThreadDialog,
  type NewThreadDialogController,
} from "../../src/ui/newThreadDialog.ts";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import type { T3ThreadCheckpointSummary, TuiEnvironmentSummary } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";
import { createParityHarness, mountParityApp } from "../parity/harness.ts";

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

function clickOutside(app: ReturnType<typeof createTestApp>): void {
  app.click(0, 0);
}

describe("freeze regressions", () => {
  test("terminal drawer projection is idempotent for unchanged open state and height", async () => {
    let redraws = 0;
    const controller = createOfflineTerminalController({
      defaultCols: 80,
      defaultRows: 24,
      onRedraw: () => {
        redraws += 1;
      },
    });

    controller.setDrawerOpen(true, 80, 24);
    controller.setDrawerHeight(10);
    await flushMicrotasks();
    const baseline = redraws;
    expect(baseline).toBeGreaterThan(0);

    controller.setDrawerOpen(true, 80, 24);
    controller.setDrawerOpen(true, 80, 24);
    controller.setDrawerHeight(10);
    controller.setDrawerHeight(10);
    await flushMicrotasks();
    expect(redraws).toBe(baseline);

    controller.setDrawerHeight(11);
    await flushMicrotasks();
    expect(redraws).toBe(baseline + 1);
    controller.dispose();
  });

  test("live tty output translates any-event mouse tracking to button-motion tracking", () => {
    const chunks: string[] = [];
    const output = createLiveTtyOutput({
      baseOutput: {
        isTTY: true,
        columns: 80,
        rows: 24,
        write(chunk) {
          chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
          return true;
        },
      },
      readWinsize: () => ({ columns: 80, rows: 24 }),
      pollIntervalMs: 60_000,
    });

    output.write("\x1b[?1007l\x1b[?1003h\x1b[?1006h");
    output.write("\x1b[?1003l");
    output.write(new Uint8Array(Array.from("\x1b[?1003h", (char) => char.charCodeAt(0))));
    output.write("\x1b[?10");
    output.write("03h");
    const written = chunks.join("");
    expect(written).toContain("\x1b[?1002h");
    expect(written).toContain("\x1b[?1002l\x1b[?1003l");
    expect(written).not.toContain("\x1b[?1003h");
    output.dispose();
  });
});

describe("mouse-first overlay dismissal", () => {
  test("clicking outside the command palette dismisses it", () => {
    const harness = createHarness({
      sidebarVisible: false,
      modal: { kind: "command-palette" },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(screenText(app)).toContain("Command Palette");
    clickOutside(app);
    expect(harness.state.modal.kind).toBe("none");
    expect(harness.calls).toContainEqual(["setModal", { kind: "none" }]);
  });

  test("clicking outside the sidebar thread menu dismisses it", () => {
    const harness = createHarness({ sidebarVisible: false });
    harness.actions.pinThread = () => {};
    harness.actions.settleThread = () => {};
    harness.actions.archiveThread = () => {};
    harness.actions.deleteThread = () => {};
    let opened = false;
    const apiRef: { current: SidebarThreadMenuApi | null } = { current: null };
    const app = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        const styles = createT3Styles(frame);
        SidebarThreadMenu.Root(
          frame,
          {
            id: "test-sidebar-menu",
            threads: harness.state.threads,
            actions: harness.actions,
            styles,
            listFocusId: "test-list/content",
          },
          (menu) => {
            apiRef.current = menu.api;
            if (!opened) {
              menu.api.open("t1", { x: 4, y: 4, columns: 8, rows: 1 }, frame);
              opened = true;
            }
            if (menu.api.isOpen()) {
              const anchor = menu.api.anchor() ?? { x: 4, y: 4, columns: 8, rows: 1 };
              SidebarThreadMenu.Content(menu, sidebarThreadMenuRect(frame.rect, anchor, menu.api.items().length));
            }
          },
        );
      },
    });
    expect(opened).toBe(true);
    expect(apiRef.current?.isOpen()).toBe(true);
    const before = apiRef.current?.current();
    app.press("down");
    expect(apiRef.current?.current()).not.toBe(before);
    clickOutside(app);
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("clicking outside the environment menu dismisses it", () => {
    const environments: TuiEnvironmentSummary[] = [
      { environmentId: "env-a", label: "Local", phase: "connected" },
      { environmentId: "env-b", label: "Remote", phase: "disconnected" },
    ];
    let opened = false;
    const apiRef: { current: EnvironmentMenuApi | null } = { current: null };
    const app = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        const styles = createT3Styles(frame);
        EnvironmentMenu.Root(
          frame,
          {
            id: "test-environment-menu",
            environments,
            activeEnvironmentId: "env-a",
            styles,
          },
          (menu) => {
            apiRef.current = menu.api;
            if (!opened) {
              menu.api.open({ x: 4, y: 2, columns: 8, rows: 1 }, frame);
              opened = true;
            }
            if (menu.api.isOpen()) {
              EnvironmentMenu.Content(menu, environmentMenuRect(frame.rect, menu.api.anchor(), menu.api.items().length));
            }
          },
        );
      },
    });
    expect(apiRef.current?.isOpen()).toBe(true);
    app.press("down");
    expect(apiRef.current?.current()).toBe("env:env-b");
    clickOutside(app);
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("clicking outside the snooze menu dismisses it", () => {
    let opened = false;
    const apiRef: { current: SnoozeMenuApi | null } = { current: null };
    const app = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        renderSnoozeMenu(
          frame,
          frame.rect,
          {
            clientSettings: {},
            styles: createT3Styles(frame),
            onSnooze: () => {},
          },
          (menu) => {
            apiRef.current = menu;
            if (!opened) {
              menu.open({ id: "t1", title: "Implement TUI shell" }, null, frame);
              opened = true;
            }
          },
        );
      },
    });
    expect(apiRef.current?.isOpen()).toBe(true);
    clickOutside(app);
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("clicking outside thread search and the new-thread dialog dismisses them", () => {
    const registry = AtomRegistry.make();
    const search = createThreadSearchController<never>({
      registry,
      environmentIds: [],
      initialThreads: [],
      getSearchAtom: () => Atom.make(AsyncResult.success({ matches: [] })),
    });
    search.open();
    const searchApp = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        renderThreadSearch(frame, threadSearchOverlayRect(frame.rect), search, createT3Styles(frame));
      },
    });
    expect(screenText(searchApp)).toContain("Search threads");
    clickOutside(searchApp);
    expect(registry.get(search.inputAtom).open).toBe(false);
    search.dispose();

    const dialogRegistry = AtomRegistry.make();
    const controller: NewThreadDialogController = createNewThreadDialogController({
      registry: dialogRegistry,
      store: createDraftThreadStore(dialogRegistry),
      projects: [{ projectId: "p1", environmentId: "env", title: "t3code" }],
      models: [],
    });
    controller.open();
    const dialogApp = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        renderNewThreadDialog(
          frame,
          frame.rect,
          controller,
          dialogRegistry,
          [{ projectId: "p1", environmentId: "env", title: "t3code" }],
          [],
          createT3Styles(frame),
        );
      },
    });
    expect(screenText(dialogApp)).toContain("New thread");
    clickOutside(dialogApp);
    expect(dialogRegistry.get(controller.stateAtom).open).toBe(false);
  });
});

describe("mouse-first controls", () => {
  test("clicking Confirm and Cancel in the confirm-thread-operation modal performs the action", () => {
    const confirmHarness = createHarness({
      sidebarVisible: false,
      modal: {
        kind: "confirm-thread-operation",
        operation: "delete",
        threadId: "t1",
        title: "Delete thread",
        message: "Delete Implement TUI shell?",
      },
    });
    confirmHarness.actions.deleteThread = (threadId) => {
      confirmHarness.calls.push(["deleteThread", threadId]);
    };
    const confirmApp = createUiTestApp(confirmHarness, { columns: 100, rows: 24 });
    const confirm = confirmApp.find("[Delete]");
    expect(confirm).not.toBeNull();
    confirmApp.click(confirm!.x, confirm!.y);
    expect(confirmHarness.calls).toContainEqual(["deleteThread", "t1"]);
    expect(confirmHarness.state.modal.kind).toBe("none");

    const cancelHarness = createHarness({
      sidebarVisible: false,
      modal: {
        kind: "confirm-thread-operation",
        operation: "archive",
        threadId: "t1",
        title: "Archive thread",
        message: "Archive Implement TUI shell?",
      },
    });
    cancelHarness.actions.cancelThreadOperation = () => {
      cancelHarness.calls.push(["cancelThreadOperation"]);
      cancelHarness.actions.setModal({ kind: "none" });
    };
    const cancelApp = createUiTestApp(cancelHarness, { columns: 100, rows: 24 });
    const cancel = cancelApp.find("[Cancel]");
    expect(cancel).not.toBeNull();
    cancelApp.click(cancel!.x, cancel!.y);
    expect(cancelHarness.calls.some((call) => call[0] === "cancelThreadOperation")).toBe(true);
    expect(cancelHarness.state.modal.kind).toBe("none");
  });

  test("clicking Submit in a multi-select user-input prompt submits selected values", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "multi-submit",
        prompt: "Choose targets",
        multiSelect: true,
        choices: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
        ],
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const beta = app.find("2 Beta");
    expect(beta).not.toBeNull();
    app.click(beta!.x, beta!.y);
    const submit = app.find("[Submit]");
    expect(submit).not.toBeNull();
    app.click(submit!.x, submit!.y);
    expect(harness.calls).toContainEqual(["respondUserInput", "multi-submit", "Beta"]);
  });

  test("structured multi-question input submits a structured answer object", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "structured-input",
        prompt: "Answer deployment questions",
        questions: [
          {
            id: "target",
            question: "Where should this deploy?",
            options: [
              { id: "staging", label: "Staging" },
              { id: "production", label: "Production" },
            ],
          },
          {
            id: "checks",
            question: "Which checks apply?",
            multiSelect: true,
            options: [
              { id: "tests", label: "Tests" },
              { id: "lint", label: "Lint" },
            ],
          },
        ],
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    const production = app.find("Production");
    expect(production).not.toBeNull();
    app.click(production!.x, production!.y);
    const tests = app.find("Tests");
    expect(tests).not.toBeNull();
    app.click(tests!.x, tests!.y);
    const submit = app.find("[Submit]");
    expect(submit).not.toBeNull();
    app.click(submit!.x, submit!.y);
    expect(harness.calls).toContainEqual([
      "respondUserInput",
      "structured-input",
      { target: "Production", checks: ["Tests"] },
    ]);
  });

  test("clicking the terminal drawer close control toggles the drawer", () => {
    const controller = createOfflineTerminalController({ defaultCols: 80, defaultRows: 10 });
    controller.createTab(80, 10);
    let toggles = 0;
    controller.state.open = true;
    const app = createTestApp({
      columns: 90,
      rows: 12,
      mouse: true,
      view: (frame) => {
        TerminalDrawer.Root(frame, {
          id: "test-terminal-drawer",
          state: controller.state,
          actions: {
            onInput: () => {},
            onResize: () => {},
            onCreateTab: () => controller.createTab(),
            onCloseTab: () => {},
            onSelectTab: () => {},
            onClear: () => {},
            onToggleDrawer: () => {
              toggles += 1;
            },
          },
        });
      },
    });
    const close = app.find("[×]");
    expect(close).not.toBeNull();
    app.click(close!.x, close!.y);
    expect(toggles).toBe(1);
    controller.dispose();
  });

  test("wheel scrolling the diff selector reaches files beyond the first five", () => {
    const patch = "@@ -1 +1 @@\n-old\n+new";
    const harness = createHarness({
      sidebarVisible: false,
      diffFiles: Array.from({ length: 9 }, (_, index) => ({
        path: `src/file${index}.ts`,
        additions: 1,
        deletions: 1,
        patch,
      })),
    });
    const app = createTestApp({
      columns: 110,
      rows: 12,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions),
    });
    app.press("f");
    expect(screenText(app)).toContain("src/file0.ts");
    expect(screenText(app)).not.toContain("src/file6.ts");
    const first = app.find("src/file0.ts");
    expect(first).not.toBeNull();
    for (let index = 0; index < 6; index += 1) app.wheel(first!.x, first!.y, "down");
    expect(screenText(app)).toContain("src/file6.ts");
  });
});

describe("right panel surface regressions", () => {
  type PanelCheckpointOverrides = Omit<Partial<T3ThreadCheckpointSummary>, "runId" | "checkpointRef"> & {
    readonly runId?: string;
    readonly checkpointRef?: string;
  };

  function panelCheckpoint(overrides: PanelCheckpointOverrides): T3ThreadCheckpointSummary {
    return {
      runId: "run-1",
      checkpointTurnCount: 1,
      checkpointRef: "checkpoint/1",
      status: "ready",
      files: [],
      assistantMessageId: null,
      completedAt: "2026-12-05T12:00:00.000Z",
      ...overrides,
    } as unknown as T3ThreadCheckpointSummary;
  }

  test("pull-request surfaces match loaded entries through the #number fallback", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pullRequestEntries: [
        {
          key: "p1:github.com:acme/api:42",
          repository: "acme/api",
          number: 42,
          title: "Fix mouse-first panels",
          state: "open",
        },
      ],
    });
    const store = createRightPanelStore();
    const threadKey = rightPanelThreadKeyFor(harness.state);
    store.openPullRequest(threadKey, { key: "#42" });
    const app = createTestApp({
      columns: 100,
      rows: 20,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions, { rightPanelStore: store }),
    });
    expect(screenText(app)).toContain("Fix mouse-first panels");
    expect(screenText(app)).not.toContain("details are not loaded");
    store.dispose();
  });

  test("opening checkpoints with a focus run id expands and focuses that checkpoint", () => {
    const harness = createHarness({
      sidebarVisible: false,
      checkpoints: [
        panelCheckpoint({
          runId: "run-2",
          checkpointTurnCount: 2,
          checkpointRef: "checkpoint/2",
          files: [{ path: "src/newer.ts", kind: "modified", additions: 2, deletions: 1 }],
        }),
        panelCheckpoint({
          runId: "run-1",
          checkpointTurnCount: 1,
          checkpointRef: "checkpoint/1",
          files: [{ path: "README.md", kind: "added", additions: 5, deletions: 0 }],
        }),
      ],
    });
    const store = createRightPanelStore();
    store.openCheckpoints(rightPanelThreadKeyFor(harness.state), "run-1");
    const app = createTestApp({
      columns: 100,
      rows: 20,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions, { rightPanelStore: store }),
    });
    expect(screenText(app)).toContain("README.md");
    // Drawing must never write the focus request back into the store.
    expect(store.thread(rightPanelThreadKeyFor(harness.state)).focusCheckpointRunId).toBe("run-1");
    store.dispose();
  });

  test("media files render a summary card with a clickable Open externally action", () => {
    const harness = createHarness({ sidebarVisible: false });
    const store = createRightPanelStore();
    store.openFile(rightPanelThreadKeyFor(harness.state), "assets/preview.png");
    const opened: string[] = [];
    const app = createTestApp({
      columns: 100,
      rows: 20,
      mouse: true,
      view: (frame) =>
        renderRightPanel(frame, frame.rect, harness.state, harness.actions, {
          rightPanelStore: store,
          onOpenFile: (path) => opened.push(path),
        }),
    });
    expect(screenText(app)).toContain("Binary image file");
    expect(screenText(app)).toContain("[Open externally]");
    const open = app.find("[Open externally]");
    expect(open).not.toBeNull();
    app.click(open!.x, open!.y);
    expect(opened).toEqual(["/work/t3code/assets/preview.png"]);
    store.dispose();
  });
});

describe("right panel mouse UX regressions", () => {
  test("files filter row and its clear button are clickable", () => {
    const harness = createHarness({
      sidebarVisible: false,
      diffFiles: [
        { path: "src/example.ts", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n-old\n+new" },
        { path: "lib/other.py", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n-old\n+new" },
      ],
      workspaceFiles: ["src/example.test.ts", "docs/other.md"],
    });
    const app = createTestApp({
      columns: 100,
      rows: 20,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions),
    });
    const filesTab = app.find("Files (2)");
    expect(filesTab).not.toBeNull();
    app.click(filesTab!.x, filesTab!.y);
    const filter = app.find("/ filter files…");
    expect(filter).not.toBeNull();
    app.click(filter!.x, filter!.y);
    app.type("example");
    expect(screenText(app)).toContain("src/example.ts");
    expect(screenText(app)).not.toContain("lib/other.py");
    const filterRow = app.screen()[filter!.y] ?? "";
    const clearCol = filterRow.indexOf("[×]");
    expect(clearCol).toBeGreaterThanOrEqual(0);
    app.click(clearCol, filter!.y);
    expect(screenText(app)).toContain("lib/other.py");
  });

  test("add-surface menu dismisses on outside click and its close button", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createTestApp({
      columns: 100,
      rows: 20,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions),
    });
    const plus = app.find("[+]");
    expect(plus).not.toBeNull();
    app.click(plus!.x, plus!.y);
    expect(screenText(app)).toContain("Workflow");
    expect(screenText(app)).toContain("[×]");
    app.click(99, 19);
    expect(screenText(app)).not.toContain("Workflow");

    app.click(plus!.x, plus!.y);
    expect(screenText(app)).toContain("Workflow");
    const close = app.find("[×]");
    expect(close).not.toBeNull();
    app.click(close!.x, close!.y);
    expect(screenText(app)).not.toContain("Workflow");
  });
});

describe("right panel subscription regression", () => {
  test("close and reopen does not accumulate duplicate store subscriptions", () => {
    const harness = createHarness({ sidebarVisible: false });
    const baseStore = createRightPanelStore();
    let subscriptions = 0;
    const store: RightPanelStore = {
      ...baseStore,
      subscribe(listener) {
        subscriptions += 1;
        return baseStore.subscribe(listener);
      },
    };
    let open = true;
    const app = createTestApp({
      columns: 100,
      rows: 22,
      mouse: true,
      view: (frame: Frame) => {
        if (open) {
          renderRightPanel(frame, frame.rect, harness.state, harness.actions, { rightPanelStore: store });
        }
      },
    });
    expect(subscriptions).toBe(1);

    open = false;
    app.frame.redraw();
    app.settle();
    app.frame.redraw();
    app.settle();
    open = true;
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("Diff");
    expect(subscriptions).toBe(1);
    baseStore.dispose();
  });
});

const noopDrawerActions = {
  onInput: () => {},
  onResize: () => {},
  onCreateTab: () => {},
  onCloseTab: () => {},
  onSelectTab: () => {},
  onClear: () => {},
};

/** SGR mouse report, 0-based cell coordinates. */
function sgrMouse(app: ReturnType<typeof createTestApp>, code: number, x: number, y: number, release = false): void {
  app.input(`\x1b[<${code};${x + 1};${y + 1}${release ? "m" : "M"}`);
}

describe("wave 6B: user input answers", () => {
  test("label-only single-select choices submit the trimmed label, never the positional id", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "label-only",
        prompt: "Pick one",
        choices: [
          { id: "0", label: "  Alpha  " },
          { id: "1", label: "Beta" },
        ],
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 26 });
    const alpha = app.find("Alpha");
    expect(alpha).not.toBeNull();
    app.click(alpha!.x, alpha!.y);
    expect(harness.calls).toContainEqual(["respondUserInput", "label-only", "Alpha"]);
    expect(harness.calls).not.toContainEqual(["respondUserInput", "label-only", "0"]);
  });

  test("label-only structured options submit the trimmed label", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "structured-label-only",
        prompt: "Answer",
        questions: [
          {
            id: "target",
            question: "Where?",
            options: [
              { id: "0", label: " Staging " },
              { id: "1", label: "Production" },
            ],
          },
          {
            id: "checks",
            question: "Checks?",
            multiSelect: true,
            options: [
              { id: "0", label: "Tests " },
              { id: "1", label: "Lint" },
            ],
          },
        ],
      },
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    const staging = app.find("Staging");
    expect(staging).not.toBeNull();
    app.click(staging!.x, staging!.y);
    const tests = app.find("Tests");
    expect(tests).not.toBeNull();
    app.click(tests!.x, tests!.y);
    const submit = app.find("[Submit]");
    app.click(submit!.x, submit!.y);
    expect(harness.calls).toContainEqual([
      "respondUserInput",
      "structured-label-only",
      { target: "Staging", checks: ["Tests"] },
    ]);
  });
});

describe("wave 6B: diff selector and add menu", () => {
  function diffHarness(count = 9) {
    const patch = "@@ -1 +1 @@\n-old\n+new";
    return createHarness({
      sidebarVisible: false,
      diffFiles: Array.from({ length: count }, (_, index) => ({
        path: `src/file${index}.ts`,
        additions: 1,
        deletions: 1,
        patch,
      })),
    });
  }

  test("wheeling over an open selector row previews files and keeps the dropdown open", () => {
    const harness = diffHarness();
    const app = createTestApp({
      columns: 110,
      rows: 12,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions),
    });
    app.press("f");
    const control = app.find("src/file0.ts");
    expect(control).not.toBeNull();
    expect(screenText(app)).toContain("▾");
    for (let tick = 0; tick < 6; tick += 1) {
      app.wheel(control!.x, control!.y + 1, "down");
      expect(screenText(app)).toContain("▾");
    }
    expect(screenText(app)).toContain("[7/9] src/file6.ts");
    // Boundary ticks are consumed instead of falling through to arrow handling on the body.
    for (let tick = 0; tick < 12; tick += 1) app.wheel(control!.x, control!.y + 1, "down");
    expect(screenText(app)).toContain("[9/9] src/file8.ts");
    expect(screenText(app)).toContain("▾");
    for (let tick = 0; tick < 20; tick += 1) app.wheel(control!.x, control!.y + 1, "up");
    expect(screenText(app)).toContain("[1/9] src/file0.ts");
    expect(screenText(app)).toContain("▾");
    app.press("enter");
    expect(screenText(app)).not.toContain("▾");
  });

  test("up/down in an open selector move the cursor without collapsing it", () => {
    const harness = diffHarness();
    const app = createTestApp({
      columns: 110,
      rows: 12,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions),
    });
    app.press("f");
    app.press("down");
    app.press("down");
    expect(screenText(app)).toContain("[3/9] src/file2.ts");
    expect(screenText(app)).toContain("▾");
    app.press("up");
    expect(screenText(app)).toContain("[2/9] src/file1.ts");
    expect(screenText(app)).toContain("▾");
  });

  test("add-surface menu opened with [+] takes arrow navigation and Enter", () => {
    const harness = createHarness({ sidebarVisible: false });
    const store = createRightPanelStore();
    const app = createTestApp({
      columns: 100,
      rows: 20,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions, { rightPanelStore: store }),
    });
    const plus = app.find("[+]");
    app.click(plus!.x, plus!.y);
    expect(screenText(app)).toContain("Workflow");
    app.press("down");
    app.press("enter");
    expect(store.surfaces(rightPanelThreadKeyFor(harness.state)).map((surface) => surface.kind)).toContain("files");
    expect(screenText(app)).not.toContain("Workflow");
    store.dispose();
  });

  test("the panel store subscription holds only a weak reference to the frame", () => {
    const harness = createHarness({ sidebarVisible: false });
    const store = createRightPanelStore();
    const listeners: Array<() => void> = [];
    const spy: RightPanelStore = {
      ...store,
      subscribe(listener) {
        listeners.push(listener);
        return store.subscribe(listener);
      },
    };
    const app = createTestApp({
      columns: 80,
      rows: 16,
      mouse: true,
      view: (frame) => renderRightPanel(frame, frame.rect, harness.state, harness.actions, { rightPanelStore: spy }),
    });
    expect(listeners).toHaveLength(1);
    // The registered listener must not retain the draw part (which pins TuiAppState and the frame).
    expect(listeners[0]?.toString()).toContain("deref");
    app.frame.redraw();
    store.dispose();
  });
});

describe("wave 6B: terminal drawer and live controller", () => {
  test("narrow drawer [×] closes with zero tabs and restores focus", () => {
    const controller = createOfflineTerminalController({ defaultCols: 30, defaultRows: 8 });
    controller.state.open = true;
    let toggles = 0;
    let creates = 0;
    const focusAtDraw: string[] = [];
    const app = createTestApp({
      columns: 30,
      rows: 8,
      mouse: true,
      view: (frame) => {
        focusAtDraw.push(frame.focused);
        TerminalDrawer.Root(frame, {
          id: "narrow-terminal-drawer",
          state: controller.state,
          actions: {
            ...noopDrawerActions,
            onCreateTab: () => {
              creates += 1;
            },
            onToggleDrawer: () => {
              toggles += 1;
              controller.state.open = false;
            },
          },
        });
      },
    });
    expect(controller.state.tabs).toHaveLength(0);
    const plus = app.find("[+]");
    expect(plus).not.toBeNull();
    app.click(plus!.x, plus!.y);
    expect(creates).toBe(1);
    const close = app.find("[×]");
    expect(close).not.toBeNull();
    app.click(close!.x, close!.y);
    expect(toggles).toBe(1);
    // Closing via [×] hands focus back to the composer fallback (the redraw after the press sees it).
    expect(focusAtDraw).toContain("t3-composer/field");
    controller.dispose();
  });

  test("tabs and [clear] never paint over [×] at 30 columns", () => {
    const controller = createOfflineTerminalController({ defaultCols: 30, defaultRows: 8 });
    controller.createTab(30, 8);
    controller.createTab(30, 8);
    controller.state.open = true;
    let toggles = 0;
    const app = createTestApp({
      columns: 30,
      rows: 8,
      mouse: true,
      view: (frame) => {
        TerminalDrawer.Root(frame, {
          id: "narrow-terminal-drawer-tabs",
          state: controller.state,
          actions: {
            ...noopDrawerActions,
            onToggleDrawer: () => {
              toggles += 1;
            },
          },
        });
      },
    });
    expect(app.screen()[0]?.trimEnd().endsWith("[×]")).toBe(true);
    app.click(28, 0);
    expect(toggles).toBe(1);
    controller.dispose();
  });

  test("live setDrawerOpen opens empty without a target and creates the tab once one exists", () => {
    const registry = AtomRegistry.make();
    const source = Atom.make<AsyncResult.AsyncResult<never, unknown>>(AsyncResult.initial(true));
    const command = (name: string) => ({
      label: `terminal.${name}`,
      run: () => Effect.void,
    });
    const atoms: LiveTerminalAtoms = {
      attach: () => source as never,
      observe: () => source as never,
      metadata: () => Atom.make<AsyncResult.AsyncResult<never, unknown>>(AsyncResult.initial(true)) as never,
      open: command("open"),
      write: command("write"),
      resize: command("resize"),
      clear: command("clear"),
      close: command("close"),
    } as never;
    let target: { environmentId: ReturnType<typeof EnvironmentId.make>; threadId: ReturnType<typeof ThreadId.make>; cwd: string } | null = null;
    const controller = createLiveTerminalController({
      registry,
      terminalAtoms: atoms,
      target: () => target,
      canOperate: true,
    });
    // No active thread/project: the drawer opens empty instead of throwing, on every call.
    expect(() => controller.setDrawerOpen(true, 80, 24)).not.toThrow();
    expect(controller.state.open).toBe(true);
    expect(controller.state.tabs).toHaveLength(0);
    expect(() => controller.setDrawerOpen(true, 80, 24)).not.toThrow();
    expect(controller.state.tabs).toHaveLength(0);
    // The empty open must not be cached as "already open with tabs": a target appearing creates one.
    target = { environmentId: EnvironmentId.make("env-w6b"), threadId: ThreadId.make("thread-w6b"), cwd: "/repo" };
    controller.setDrawerOpen(true, 80, 24);
    expect(controller.state.tabs).toHaveLength(1);
    const before = controller.state.tabs[0]?.id;
    controller.setDrawerOpen(true, 80, 24);
    controller.setDrawerOpen(true, 100, 30);
    expect(controller.state.tabs).toHaveLength(1);
    expect(controller.state.tabs[0]?.id).toBe(before);
    controller.dispose();
  });
});

describe("wave 6B: splitter, snooze, new-thread, live tty", () => {
  test("releasing a splitter drag anywhere on the frame stops resizing", () => {
    const harness = createHarness({ sidebarVisible: true });
    const widths: number[] = [];
    harness.actions.resizeSidebar = (columns) => {
      widths.push(columns);
    };
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const divider = resolveAppLayout({ x: 0, y: 0, columns: 100, rows: 24 }, harness.state).sidebarDivider;
    expect(divider.columns).toBeGreaterThan(0);
    sgrMouse(app, 0, divider.x, divider.y + 2);
    sgrMouse(app, 32, divider.x + 6, divider.y + 2);
    expect(widths.at(-1)).toBeGreaterThan(0);
    const dragged = widths.length;
    sgrMouse(app, 0, 90, 20, true);
    sgrMouse(app, 32, divider.x + 12, divider.y + 2);
    expect(widths.length).toBe(dragged);
  });

  test("snooze custom [Apply] is clickable and snoozes the thread", () => {
    const snoozed: Array<readonly [string, string]> = [];
    const apiRef: { current: SnoozeMenuApi | null } = { current: null };
    let opened = false;
    const app = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        renderSnoozeMenu(
          frame,
          frame.rect,
          {
            clientSettings: {},
            styles: createT3Styles(frame),
            onSnooze: (threadId, until) => snoozed.push([threadId, until]),
          },
          (menu) => {
            apiRef.current = menu;
            if (!opened) {
              menu.open({ id: "t1", title: "A very long thread title that must not collide with the close button" }, null, frame);
              opened = true;
            }
          },
        );
      },
    });
    const custom = app.find("Custom…");
    expect(custom).not.toBeNull();
    app.click(custom!.x, custom!.y);
    expect(apiRef.current?.isEditingCustom()).toBe(true);
    app.type("2 hours");
    const apply = app.find("[Apply]");
    expect(apply).not.toBeNull();
    app.click(apply!.x, apply!.y);
    expect(snoozed).toHaveLength(1);
    expect(snoozed[0]?.[0]).toBe("t1");
    expect(apiRef.current?.isOpen()).toBe(false);
  });

  test("new-thread [Cancel], [Start draft] and branch [Done] are clickable", () => {
    const registry = AtomRegistry.make();
    const projects = [{ projectId: "p1", environmentId: "env", title: "t3code" }];
    const confirmed: string[] = [];
    const controller = createNewThreadDialogController({
      registry,
      store: createDraftThreadStore(registry),
      projects,
      models: [],
      onConfirmDraft: (draft) => {
        confirmed.push(String(draft.draftId));
      },
    });
    controller.open();
    const app = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        renderNewThreadDialog(frame, frame.rect, controller, registry, projects, [], createT3Styles(frame));
      },
    });
    const branch = app.find("Branch");
    expect(branch).not.toBeNull();
    app.click(branch!.x, branch!.y);
    expect(registry.get(controller.stateAtom).editingBranch).toBe(true);
    const done = app.find("[Done]");
    expect(done).not.toBeNull();
    app.click(done!.x, done!.y);
    expect(registry.get(controller.stateAtom).editingBranch).toBe(false);

    const cancel = app.find("[Cancel]");
    expect(cancel).not.toBeNull();
    app.click(cancel!.x, cancel!.y);
    expect(registry.get(controller.stateAtom).open).toBe(false);

    controller.open();
    app.frame.redraw();
    app.settle();
    const create = app.find("[Start draft]");
    expect(create).not.toBeNull();
    app.click(create!.x, create!.y);
    expect(confirmed).toHaveLength(1);
    expect(registry.get(controller.stateAtom).open).toBe(false);
  });

  test("a mouse-mode sequence split across byte writes (and a string write) still translates", () => {
    const chunks: string[] = [];
    const output = createLiveTtyOutput({
      baseOutput: {
        isTTY: true,
        columns: 80,
        rows: 24,
        write(chunk) {
          chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
          return true;
        },
      },
      readWinsize: () => ({ columns: 80, rows: 24 }),
      pollIntervalMs: 60_000,
    });
    const bytes = (value: string) => new Uint8Array(Array.from(value, (char) => char.charCodeAt(0)));
    output.write(bytes("hello \x1b[?10"));
    output.write(bytes("03h world"));
    output.write(bytes("\x1b[?100"));
    output.write("3l");
    const written = chunks.join("");
    expect(written).toBe("hello \x1b[?1002h world\x1b[?1002l\x1b[?1003l");
    output.dispose();
  });

  test("large escape-free frames pass through untouched and dispose flushes a held prefix", () => {
    const chunks: Array<string | Uint8Array> = [];
    const output = createLiveTtyOutput({
      baseOutput: {
        isTTY: true,
        columns: 80,
        rows: 24,
        write(chunk) {
          chunks.push(chunk);
          return true;
        },
      },
      readWinsize: () => ({ columns: 80, rows: 24 }),
      pollIntervalMs: 60_000,
    });
    const frame = new Uint8Array(1 << 20).fill(0x41);
    output.write(frame);
    expect(chunks[0]).toBe(frame);
    output.write("\x1b[?10");
    expect(chunks.at(-1)).toBe("");
    output.dispose();
    expect(chunks.at(-1)).toBe("\x1b[?10");
  });
});


describe("wave 7A: modal click-through immunity", () => {
  const overlays = [
    ["settings", { kind: "settings" }],
    ["command palette", { kind: "command-palette" }],
  ] as const;

  test.each(overlays)("%s: non-left backdrop mouse actions are consumed, no thread is selected, modal stays open", (_name, modal) => {
    const harness = createHarness({ sidebarVisible: true, modal });
    harness.actions.selectThread = (threadId) => {
      harness.calls.push(["selectThread", threadId]);
    };
    const app = createUiTestApp(harness, { columns: 150, rows: 30 });
    const row = app.find("Fix diff");
    expect(row).not.toBeNull();
    const { x, y } = row!;
    sgrMouse(app, 2, x, y); // right press
    sgrMouse(app, 2, x, y, true); // right release
    sgrMouse(app, 1, x, y); // middle press
    sgrMouse(app, 0, x, y, true); // left release
    sgrMouse(app, 32, x, y); // left drag
    sgrMouse(app, 64, x, y); // wheel up
    sgrMouse(app, 65, x, y); // wheel down
    expect(harness.calls.filter((call) => call[0] === "selectThread")).toEqual([]);
    expect(harness.state.modal.kind).toBe(modal.kind);
  });

  test.each(overlays)("%s: a left click on the backdrop dismisses it without clicking the sidebar underneath", (_name, modal) => {
    const harness = createHarness({ sidebarVisible: true, modal });
    harness.actions.selectThread = (threadId) => {
      harness.calls.push(["selectThread", threadId]);
    };
    const app = createUiTestApp(harness, { columns: 150, rows: 30 });
    const row = app.find("Fix diff");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(harness.state.modal.kind).toBe("none");
    expect(harness.calls.filter((call) => call[0] === "selectThread")).toEqual([]);
  });

  test("the same sidebar row is clickable once no modal is open", () => {
    const harness = createHarness({ sidebarVisible: true });
    const app = createUiTestApp(harness, { columns: 150, rows: 30 });
    const row = app.find("Fix diff");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(harness.calls.some((call) => call[0] === "selectThread")).toBe(true);
  });

  test("confirm dialog with undefined message renders instead of throwing", () => {
    const harness = createHarness({
      sidebarVisible: false,
      modal: { kind: "confirm-thread-operation", operation: "delete", threadId: "t1", title: "Delete thread" } as never,
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    expect(screenText(app)).toContain("Delete thread");
  });

  test.each([
    ["settings", { kind: "settings" }],
    ["command palette", { kind: "command-palette" }],
    ["confirm", { kind: "confirm-thread-operation", operation: "delete", threadId: "t1", title: "Delete", message: "Sure?" }],
  ] as const)("the %s key trap never swallows Ctrl+C", (_name, modal) => {
    const harness = createHarness({ sidebarVisible: false, modal });
    let captured: Frame | null = null;
    createTestApp({
      columns: 100,
      rows: 24,
      mouse: true,
      view: (frame) => {
        captured = frame;
        renderT3App(frame, harness.state, harness.actions);
      },
    });
    const ctrlC: Key = { name: "char", text: "c", base: "c", event: "press", ctrl: true, alt: false, shift: false, alone: true };
    const trap = (captured as Frame | null)?.traps.at(-1);
    expect(trap).toBeDefined();
    expect(trap!(ctrlC)).toBe(false);
  });
});

describe("wave 7A: terminal drawer without a target", () => {
  test("opening the drawer with no active thread or project renders on first and later frames", () => {
    const registry = AtomRegistry.make();
    const source = Atom.make<AsyncResult.AsyncResult<never, unknown>>(AsyncResult.initial(true));
    const command = (name: string) => ({ label: `terminal.${name}`, run: () => Effect.void });
    const atoms: LiveTerminalAtoms = {
      attach: () => source as never,
      observe: () => source as never,
      metadata: () => Atom.make<AsyncResult.AsyncResult<never, unknown>>(AsyncResult.initial(true)) as never,
      open: command("open"),
      write: command("write"),
      resize: command("resize"),
      clear: command("clear"),
      close: command("close"),
    } as never;
    let redraws = 0;
    const controller = createLiveTerminalController({
      registry,
      terminalAtoms: atoms,
      target: () => null,
      canOperate: true,
      onRedraw: () => {
        redraws += 1;
      },
    });
    const harness = createHarness({ sidebarVisible: false, terminalDrawerVisible: true, activeThreadId: null, activeProjectId: null });
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 30,
      renderOptions: createIntegratedRenderOptions({ terminalController: controller }),
    });
    expect(() => app.press("down")).not.toThrow();
    expect(() => app.resize(100, 28)).not.toThrow();
    expect(() => app.press("down")).not.toThrow();
    expect(controller.state.tabs).toHaveLength(0);
    expect(controller.state.open).toBe(true);
    // Repeated frames never keep re-requesting a redraw.
    const settled = redraws;
    app.press("down");
    app.press("down");
    expect(redraws).toBe(settled);
    controller.dispose();
  });
});

describe("wave 7A: invisible autocomplete never hijacks keys", () => {
  function composerHost(rows: number, fieldY: number, fieldRows: number) {
    let value = "";
    const submitted: string[] = [];
    const app = createTestApp({
      columns: 60,
      rows,
      view(frame) {
        T3Composer.Root(
          frame,
          {
            id: "composer",
            value,
            suggestions: [
              { value: "src/a.ts", replacement: "@src/a.ts " },
              { value: "src/b.ts", replacement: "@src/b.ts " },
            ],
            onValueChange(next) {
              value = next;
            },
            onSubmit(next) {
              submitted.push(next);
            },
          },
          (root) => {
            T3Composer.Field(root, { x: 0, y: fieldY, columns: 58, rows: fieldRows });
          },
        );
      },
    });
    return { app, submitted, get value() { return value; } };
  }

  test("a 5-row terminal with no room for the popup leaves Enter, Tab and Right alone", () => {
    const host = composerHost(5, 1, 4);
    host.app.type("@s");
    expect(host.app.screen().join("\n")).not.toContain("src/a.ts");
    host.app.press("right");
    expect(host.value).toBe("@s");
    host.app.press("tab");
    expect(host.value).toBe("@s");
    host.app.press("enter");
    expect(host.value).toBe("@s");
    expect(host.submitted).toEqual(["@s"]);
  });

  test("with room for the popup Enter still accepts the suggestion", () => {
    const host = composerHost(12, 10, 2);
    host.app.type("@s");
    expect(host.app.screen().join("\n")).toContain("src/a.ts");
    host.app.press("enter");
    expect(host.value).toBe("@src/a.ts ");
  });
});

describe("wave 7A: safe host file open", () => {
  test("only open-safe regular files inside the workspace resolve; links, scripts and directories do not", () => {
    const root = mkdtempSync(join(tmpdir(), "t3-w7a-open-"));
    const outside = mkdtempSync(join(tmpdir(), "t3-w7a-outside-"));
    try {
      const workspace = join(root, "ws");
      mkdirSync(join(workspace, "dir.md"), { recursive: true });
      writeFileSync(join(workspace, "notes.md"), "# hi");
      writeFileSync(join(workspace, "run.sh"), "echo hi");
      writeFileSync(join(workspace, "tool.md"), "x");
      chmodSync(join(workspace, "tool.md"), 0o755);
      writeFileSync(join(outside, "secret.txt"), "x");
      writeFileSync(join(outside, "payload.sh"), "x");
      symlinkSync(join(outside, "secret.txt"), join(workspace, "escape.txt"));
      symlinkSync(join(workspace, "run.sh"), join(workspace, "disguised.md"));
      // The OS temp dir is an allowed TUI-owned root, so test containment against a workspace elsewhere.
      const env = { T3_TUI_CONFIG_DIR: join(root, "cfg") };
      const realNotes = resolveSafeOpenPath(join(workspace, "notes.md"), workspace, env);
      expect(realNotes?.endsWith("notes.md")).toBe(true);
      expect(resolveSafeOpenPath(join(workspace, "run.sh"), workspace, env)).toBeNull();
      expect(resolveSafeOpenPath(join(workspace, "tool.md"), workspace, env)).toBeNull();
      expect(resolveSafeOpenPath(join(workspace, "dir.md"), workspace, env)).toBeNull();
      expect(resolveSafeOpenPath(join(workspace, "disguised.md"), workspace, env)).toBeNull();
      expect(resolveSafeOpenPath("relative.md", workspace, env)).toBeNull();
      expect(resolveSafeOpenPath(join(workspace, "missing.md"), workspace, env)).toBeNull();
      expect(resolveSafeOpenPath(join(workspace, "..", "ws", "notes.md"), workspace, env)).not.toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("wave 7A: subagent child navigation and environment tracking", () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "t3-w7a-live-"));
    const home = join(root, "home");
    const configDir = join(root, "tui-config");
    const store = createLiveTuiStore({
      argv: [],
      env: { T3_HOME: home, T3_TUI_CONFIG_DIR: configDir },
      configDir,
      autoIssueLocalToken: false,
      discoveryPollMs: 60_000,
      isProcessAlive: () => false,
    });
    const services = store.liveServices!;
    const shell = (id: string, environmentId: string, projectId: string) =>
      ({
        environmentId,
        id,
        projectId,
        title: `Thread ${id}`,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        branch: null,
        worktreePath: null,
        modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" },
        runtime: { mode: "sandbox", providerInstanceId: "claude-main" },
        lineage: { parentThreadId: null },
        forkedFrom: null,
        latestRun: null,
        providerInstanceHistory: [],
        pendingBackgroundTasks: [],
        issues: [],
        pullRequests: [],
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        lastVisitedAt: null,
        archivedAt: null,
        pinnedAt: null,
        tags: [],
      }) as unknown as T3State.ModelsState.EnvironmentThreadShell;
    Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([
      shell("thread-a", "env-a", "project-a"),
      shell("thread-b", "env-b", "project-b"),
    ]));
    Reflect.set(services.projects, "projectsAtom", Atom.make([
      { environmentId: "env-a", id: "project-a", title: "Project A", workspaceRoot: "/workspace/a" },
      { environmentId: "env-b", id: "project-b", title: "Project B", workspaceRoot: "/workspace/b" },
    ]));
    Reflect.set(services.catalog, "catalogValueAtom", Atom.make({
      isReady: true,
      entries: new Map([["env-a", { enabled: true }], ["env-b", { enabled: true }]]),
    }));
    const reads: Array<{ readonly environmentId: string; readonly threadId: string }> = [];
    const original = services.threadDetails.threadAtom;
    Reflect.set(services.threadDetails, "threadAtom", (ref: { readonly environmentId: string; readonly threadId: string }) => {
      reads.push({ environmentId: String(ref.environmentId), threadId: String(ref.threadId) });
      if (ref.threadId !== "child-1") return original(ref as never);
      return Atom.make({
        projection: {
          thread: {
            id: "child-1",
            projectId: "project-a",
            title: "Child agent",
            modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" },
            branch: null,
            worktreePath: null,
            lineage: { parentThreadId: "thread-a" },
            updatedAt: DateTime.makeUnsafe("2026-01-02T00:00:00.000Z"),
          },
          providerThreads: [],
          providerTurns: [],
          subagents: [],
        },
      });
    });
    return { store, reads, cleanup: () => {
      store.dispose();
      rmSync(root, { recursive: true, force: true });
    } };
  }

  test("a child thread missing from the shell list opens by id instead of falling back to the first thread", () => {
    const { store, reads, cleanup } = setup();
    try {
      store.actions.selectThread("thread-a");
      store.actions.selectThread("child-1");
      const state = store.getState();
      expect(state.activeThreadId).toBe("child-1");
      expect(state.threads.find((thread) => thread.id === "child-1")).toMatchObject({
        title: "Child agent",
        environmentId: "env-a",
        parentThreadId: "thread-a",
      });
      expect(state.threads.some((thread) => thread.id === "thread-a")).toBe(true);
      expect(reads.some((ref) => ref.threadId === "child-1" && ref.environmentId === "env-a")).toBe(true);
      expect(state.activeEnvironmentId).toBe("env-a");
    } finally {
      cleanup();
    }
  });

  test("selecting a project or a listed thread moves the active environment with it", () => {
    const { store, cleanup } = setup();
    try {
      store.actions.selectProject("project-b");
      expect(store.getState().activeEnvironmentId).toBe("env-b");
      expect(store.getState().activeProjectId).toBe("project-b");
      store.actions.selectProject("project-a");
      expect(store.getState().activeEnvironmentId).toBe("env-a");
      store.actions.selectThread("thread-b");
      expect(store.getState().activeEnvironmentId).toBe("env-b");
      expect(store.getState().activeProjectId).toBe("project-b");
      expect(store.getState().activeThreadId).toBe("thread-b");
    } finally {
      cleanup();
    }
  });

  test("clicking a subagent child thread after switching activeEnvironmentId still opens it in the parent thread's environment", () => {
    const { store, reads, cleanup } = setup();
    try {
      store.actions.selectThread("thread-a");
      store.actions.selectEnvironment?.("env-b");
      reads.length = 0;
      store.actions.selectThread("child-1");
      const state = store.getState();
      expect(state.activeThreadId).toBe("child-1");
      expect(state.activeEnvironmentId).toBe("env-a");
      expect(state.threads.find((thread) => thread.id === "child-1")?.environmentId).toBe("env-a");
      expect(reads.some((ref) => ref.threadId === "child-1" && ref.environmentId === "env-a")).toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe("wave 7A2: new thread dialog closes and picks projects", () => {
  const twoProjects = [
    { projectId: "p1", environmentId: "env", title: "alpha", workspaceRoot: "/work/alpha" },
    { projectId: "p2", environmentId: "env", title: "beta", workspaceRoot: "/work/beta" },
  ];

  function mountDialog() {
    const registry = AtomRegistry.make();
    const closed: number[] = [];
    const confirmed: string[] = [];
    const controller = createNewThreadDialogController({
      registry,
      store: createDraftThreadStore(registry),
      projects: twoProjects,
      models: [],
      onClose: () => closed.push(1),
      onConfirmDraft: (draft) => confirmed.push(String(draft.projectId)),
    });
    controller.open();
    const app = createTestApp({
      columns: 90,
      rows: 24,
      mouse: true,
      view: (frame) => {
        renderNewThreadDialog(frame, frame.rect, controller, registry, twoProjects, [], createT3Styles(frame));
      },
    });
    return { app, registry, controller, closed, confirmed };
  }

  test.each([
    ["[×]", (app: ReturnType<typeof createTestApp>) => {
      const close = app.find("[×]");
      expect(close).not.toBeNull();
      app.click(close!.x, close!.y);
    }],
    ["[Cancel]", (app: ReturnType<typeof createTestApp>) => {
      const cancel = app.find("[Cancel]");
      expect(cancel).not.toBeNull();
      app.click(cancel!.x, cancel!.y);
    }],
    ["outside click", (app: ReturnType<typeof createTestApp>) => clickOutside(app)],
    ["Escape", (app: ReturnType<typeof createTestApp>) => app.press("escape")],
  ])("%s closes the dialog once and notifies onClose", (_name, dismiss) => {
    const { app, registry, controller, closed } = mountDialog();
    dismiss(app);
    expect(registry.get(controller.stateAtom).open).toBe(false);
    expect(closed).toHaveLength(1);
  });

  test("the project picker filters while typing and a row click starts the draft in that project", () => {
    const { app, registry, controller, confirmed } = mountDialog();
    expect(screenText(app)).toContain("/work/alpha");
    expect(screenText(app)).toContain("/work/beta");
    app.type("bet");
    expect(screenText(app)).not.toContain("/work/alpha");
    expect(registry.get(controller.stateAtom).projectIndex).toBe(1);
    const row = app.find("/work/beta");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(confirmed).toEqual(["p2"]);
    expect(registry.get(controller.stateAtom).open).toBe(false);
  });

  test("workspace pills and keyboard cycling change the draft workspace", () => {
    const { app, registry, controller } = mountDialog();
    const worktree = app.find("Worktree");
    expect(worktree).not.toBeNull();
    app.click(worktree!.x, worktree!.y);
    expect(registry.get(controller.stateAtom).envMode).toBe("worktree");
    const local = app.find("Local");
    expect(local).not.toBeNull();
    app.click(local!.x, local!.y);
    expect(registry.get(controller.stateAtom).envMode).toBe("local");
  });

  test.each(["[×]", "[Cancel]", "outside", "escape"] as const)(
    "integrated app: %s closes New thread on the first action and never re-opens it",
    (how) => {
      const harness = createParityHarness();
      const app = mountParityApp(harness, { columns: 130, rows: 30 });
      harness.setState((state) => ({ ...state, modal: { kind: "new-thread" } }));
      app.frame.redraw();
      app.settle();
      expect(screenText(app)).toContain("New thread");
      if (how === "escape") app.press("escape");
      else if (how === "outside") clickOutside(app);
      else {
        const target = app.find(how);
        expect(target).not.toBeNull();
        app.click(target!.x, target!.y);
      }
      expect(harness.state.modal.kind).toBe("none");
      for (let i = 0; i < 3; i += 1) {
        app.frame.redraw();
        app.settle();
      }
      expect(harness.state.modal.kind).toBe("none");
      expect(screenText(app)).not.toContain("New thread");
      app.dispose();
    },
  );

  test("integrated app: updating providerModels while New thread is open preserves branch editing, and Esc cancels branch edit", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    harness.setState((state) => ({ ...state, modal: { kind: "new-thread" } }));
    app.frame.redraw();
    app.settle();
    const branchBtn = app.find("[Branch:");
    expect(branchBtn).not.toBeNull();
    app.click(branchBtn!.x, branchBtn!.y);
    app.type("feat");
    expect(screenText(app)).toContain("[Branch: feat▏]");

    harness.setState((state) => ({
      ...state,
      settings: {
        ...state.settings,
        providerModels: [
          ...(state.settings.providerModels ?? []),
          { provider: "extra-provider", providerLabel: "Extra", model: "extra-model", label: "Extra Model" },
        ],
      },
    }));
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("[Branch: feat▏]");

    // Escape cancels branch edit (reverts branch and stays in dialog), second Escape closes dialog.
    app.press("escape");
    expect(harness.state.modal.kind).toBe("new-thread");
    expect(screenText(app)).toContain("[Branch: default]");
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    app.dispose();
  });
});
