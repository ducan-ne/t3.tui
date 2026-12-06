import { describe, expect, test } from "bun:test";
import { AtomRegistry } from "effect/reactivity";
import { createTestApp, type Key } from "tui";
import { renderT3App } from "../../src/ui/index.ts";
import { resolveAppLayout } from "../../src/ui/layout.ts";
import { buildCommandPaletteActions } from "../../src/ui/modals.ts";
import {
  createNewThreadDialogController,
  renderNewThreadDialog,
} from "../../src/ui/newThreadDialog.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import { createRightPanelStore, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import { renderRightPanel } from "../../src/diff/rightPanel.ts";
import { createOfflineTerminalController } from "../../src/state/terminalProjection.ts";
import { TerminalDrawer } from "../../src/terminal/drawer.ts";
import {
  effectiveTuiKeybindings,
  invokeTuiKeybindingCommand,
  resolveTuiKeybindingCommand,
} from "../../src/platform/keybindings.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function makeKey(overrides: Partial<Key>): Key {
  return {
    name: "char",
    text: "",
    base: "",
    event: "press",
    ctrl: false,
    alt: false,
    shift: false,
    alone: true,
    ...overrides,
  };
}

describe("Wave 9 Track E — NewThreadPicker, RevertConfirm & Shell Parity", () => {
  test("NewThreadDialog shows clean project picker + pinned [+ Add project] row even when projects exist, and supports retargetDraftId", () => {
    const registry = AtomRegistry.make();
    const store = createDraftThreadStore(registry);
    const projects = [
      { projectId: "p1", environmentId: "env", title: "alpha", workspaceRoot: "/work/alpha" },
      { projectId: "p2", environmentId: "env", title: "beta", workspaceRoot: "/work/beta" },
    ];
    let addProjectCalls = 0;
    const confirmed: string[] = [];
    const controller = createNewThreadDialogController({
      registry,
      store,
      projects,
      models: [],
      onAddProject: () => {
        addProjectCalls += 1;
      },
      onConfirmDraft: (draft) => confirmed.push(String(draft.projectId)),
    });
    controller.open();
    const app = createTestApp({
      columns: 80,
      rows: 22,
      mouse: true,
      view: (frame) => {
        renderNewThreadDialog(frame, frame.rect, controller, registry, projects, [], createT3Styles(frame));
      },
    });

    const text = screenText(app);
    expect(text).toContain("New thread in…");
    expect(text).toContain("❯");
    expect(text).toContain("Search projects...");
    expect(text).toContain("alpha");
    expect(text).toContain("beta");
    expect(text).toContain("Add project");
    // Configurator clutter removed
    expect(text).not.toContain("Worktree");
    expect(text).not.toContain("[Start draft]");
    expect(text).not.toContain("[Branch:");
    expect(text).not.toContain("[Cancel]");

    // Pinned Add project works when projects.length > 0
    const addBtn = app.find("Add project");
    expect(addBtn).not.toBeNull();
    app.click(addBtn!.x, addBtn!.y);
    expect(addProjectCalls).toBe(1);
    expect(registry.get(controller.stateAtom).open).toBe(false);

    // Retarget mode shows "Switch project" and calls onSelectProject
    const retargeted: string[] = [];
    controller.open(undefined, {
      retargetDraftId: "draft-1",
      onSelectProject: (projectId) => retargeted.push(projectId),
    });
    app.frame.redraw();
    app.settle();
    expect(screenText(app)).toContain("Switch project");
    const betaRow = app.find("beta");
    expect(betaRow).not.toBeNull();
    app.click(betaRow!.x, betaRow!.y);
    expect(retargeted).toEqual(["p2"]);
    expect(registry.get(controller.stateAtom).open).toBe(false);
    registry.dispose();
  });

  test("keybindings separate chat.new, chat.newLocal, and chat.newWithoutProject and work with 0 projects", () => {
    const fallback = effectiveTuiKeybindings(null);
    expect(
      resolveTuiKeybindingCommand(makeKey({ name: "char", text: "n", ctrl: true, alone: false }), fallback, {
        platform: "linux",
      }),
    ).toBe("chat.new");
    expect(
      resolveTuiKeybindingCommand(makeKey({ name: "char", text: "o", ctrl: true, shift: true, alone: false }), fallback, {
        platform: "linux",
      }),
    ).toBe("chat.new");
    expect(
      resolveTuiKeybindingCommand(makeKey({ name: "char", text: "n", ctrl: true, shift: true, alone: false }), fallback, {
        platform: "linux",
      }),
    ).toBe("chat.newLocal");
    expect(
      resolveTuiKeybindingCommand(makeKey({ name: "char", text: "n", ctrl: true, alt: true, alone: false }), fallback, {
        platform: "linux",
      }),
    ).toBe("chat.newWithoutProject");

    const calls: string[] = [];
    const harness = createHarness({ projects: [], threads: [], activeProjectId: null, activeThreadId: null });
    const actions = {
      ...harness.actions,
      openNewThreadDialog: (opts?: { forcePicker?: boolean; shiftKey?: boolean }) => {
        calls.push(`dialog:${JSON.stringify(opts ?? {})}`);
      },
    };

    // chat.new works even with 0 projects (activeProjectId === null)
    expect(invokeTuiKeybindingCommand("chat.new", harness.state, actions)).toBe(true);
    expect(calls).toEqual([`dialog:${JSON.stringify({ forcePicker: false })}`]);

    // chat.newLocal requires activeProjectId
    expect(invokeTuiKeybindingCommand("chat.newLocal", harness.state, actions)).toBe(false);
    const withProject = { ...harness.state, activeProjectId: "p1" };
    expect(invokeTuiKeybindingCommand("chat.newLocal", withProject, actions)).toBe(true);
    expect(calls[1]).toBe(`dialog:${JSON.stringify({ shiftKey: true })}`);

    // chat.newWithoutProject does not alias to chat.new
    expect(invokeTuiKeybindingCommand("chat.newWithoutProject", withProject, actions)).toBe(false);
    expect(calls).toHaveLength(2);

    // Command palette always includes "New thread in…" even when activeProjectId is null
    const paletteCommands = buildCommandPaletteActions(harness.state, actions);
    expect(paletteCommands.some((cmd) => cmd.label === "New thread in…")).toBe(true);
    expect(paletteCommands.some((cmd) => cmd.label === "New thread in active project")).toBe(false);
  });

  test("RevertConfirm modal renders 'Edit from here?' and calls revertCheckpoint with exact restoreFiles flag", () => {
    const reverted: Array<{ threadId: string; turnCount: number; restoreFiles: boolean; restorePromptText?: string }> = [];
    const harness = createHarness({
      modal: {
        kind: "revert-confirm",
        threadId: "t1",
        messageId: "m1",
        turnCount: 2,
        checkpointId: "cp-1",
        promptText: "Fix the sidebar layout bug",
      },
    });
    harness.actions.revertCheckpoint = (input) => {
      reverted.push(input);
    };

    const app = createUiTestApp(harness, { columns: 90, rows: 24 });
    const text = screenText(app);
    expect(text).toContain("Edit from here?");
    expect(text).toContain("Rewind thread to this message and restore it into the composer.");
    expect(text).toContain("Fix the sidebar layout bug");
    expect(text).toContain("[Revert files too]");
    expect(text).toContain("[Revert and keep changes]");
    expect(text).toContain("[Cancel]");

    const filesBtn = app.find("[Revert files too]");
    expect(filesBtn).not.toBeNull();
    app.click(filesBtn!.x, filesBtn!.y);
    expect(reverted).toHaveLength(1);
    expect(reverted[0]).toMatchObject({
      threadId: "t1",
      turnCount: 2,
      restoreFiles: true,
      restorePromptText: "Fix the sidebar layout bug",
    });
    expect(harness.state.modal.kind).toBe("none");

    // Re-open and test [Revert and keep changes]
    harness.actions.setModal({
      kind: "revert-confirm",
      threadId: "t1",
      messageId: "m1",
      turnCount: 2,
      promptText: "Fix the sidebar layout bug",
    });
    app.frame.redraw();
    app.settle();
    const keepBtn = app.find("[Revert and keep changes]");
    expect(keepBtn).not.toBeNull();
    app.click(keepBtn!.x, keepBtn!.y);
    expect(reverted).toHaveLength(2);
    expect(reverted[1]?.restoreFiles).toBe(false);
    expect(harness.state.modal.kind).toBe("none");
  });

  test("shell removes redundant bottom footer at rest, omits TopBar Env/[⚙] clutter, and project breadcrumb opens draft", () => {
    const openedDrafts: string[] = [];
    const harness = createHarness({
      projects: [
        {
          id: "p1",
          title: "alpha-proj",
          workspaceRoot: "/work/alpha",
          environmentId: "env-local",
          threadIds: ["t1"],
        },
      ],
      activeProjectId: "p1",
      statusMessage: undefined,
    });
    harness.actions.openDraftThread = (projectId) => {
      if (projectId) openedDrafts.push(projectId);
    };

    const layoutAtRest = resolveAppLayout({ x: 0, y: 0, columns: 100, rows: 30 }, harness.state);
    expect(layoutAtRest.footer.rows).toBe(0);

    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    const text = screenText(app);
    expect(text).not.toContain("[Commands]");
    expect(text).not.toContain("[Sidebar]");
    expect(text).not.toContain("[Settings]");
    expect(text).not.toContain("[Env:");

    // Clicking project breadcrumb starts a new draft in that project
    const breadcrumb = app.find("alpha-proj");
    expect(breadcrumb).not.toBeNull();
    app.click(breadcrumb!.x, breadcrumb!.y);
    expect(openedDrafts).toEqual(["p1"]);

    // Status message allocates 1 footer row and renders concise status without pill clutter
    harness.state = { ...harness.state, statusMessage: "Disconnected from server" };
    const layoutWithStatus = resolveAppLayout({ x: 0, y: 0, columns: 100, rows: 30 }, harness.state);
    expect(layoutWithStatus.footer.rows).toBe(1);
    app.frame.redraw();
    app.settle();
    const statusText = screenText(app);
    expect(statusText).toContain("Disconnected from server");
    expect(statusText).not.toContain("[Commands]");
  });

  test("terminal drawer active tab renders with zero inverse cells", () => {
    const controller = createOfflineTerminalController({ defaultCols: 80, defaultRows: 10 });
    controller.createTab(80, 10, { title: "zsh" });
    controller.setDrawerOpen(true, 80, 10);
    const app = createTestApp({
      columns: 80,
      rows: 10,
      mouse: true,
      view: (frame) => {
        TerminalDrawer.Root(frame, {
          id: "t3-terminal-drawer",
          state: controller.state,
          actions: {
            onInput: (tabId, data) => controller.inputTab(tabId, data),
            onResize: (tabId, cols, rows) => controller.resizeTab(tabId, cols, rows),
            onCreateTab: () => controller.createTab(80, 10),
            onCloseTab: (tabId) => controller.closeTab(tabId),
            onSelectTab: (tabId) => controller.selectTab(tabId),
            onClear: (tabId) => controller.clearTab(tabId),
            onToggleDrawer: () => controller.setDrawerOpen(!controller.state.open),
            onRestart: (tabId) => controller.restartTab(tabId),
          },
        });
      },
    });
    app.frame.redraw();
    app.settle();

    const inverseBit = app.frame.styles.attributes[app.frame.styles.style({ inverse: true })] ?? 0;
    expect(inverseBit).not.toBe(0);
    let inverseCount = 0;
    const cells = app.frame.cells;
    for (let y = 0; y < app.frame.rect.rows; y += 1) {
      for (let x = 0; x < app.frame.rect.columns; x += 1) {
        const styleId = cells.styles[y * cells.columns + x] ?? 0;
        const attrs = app.frame.styles.attributes[styleId] ?? 0;
        if ((attrs & inverseBit) !== 0) inverseCount += 1;
      }
    }
    expect(inverseCount).toBe(0);
    controller.dispose();
  });

  test("right panel sheet mode anchors to the right edge without overlapping the sidebar", () => {
    const rightPanelStore = createRightPanelStore();
    const harness = createHarness({
      sidebarVisible: true,
      diffDrawerVisible: true,
      rightPanelStore,
    });
    rightPanelStore.setMode(rightPanelThreadKeyFor(harness.state), "sheet");

    const app = createTestApp({
      columns: 120,
      rows: 32,
      mouse: true,
      view: (frame) => {
        renderT3App(frame, harness.state, harness.actions, {
          renderDiff: (diffFrame, rect, state, actions) =>
            renderRightPanel(diffFrame, rect, state, actions, { rightPanelStore }),
        });
      },
    });
    app.frame.redraw();
    app.settle();

    // Web parity: the sheet anchors to the right edge (side="right"), below the top bar, and never overlaps the sidebar.
    const columns = Math.min(Math.max(44, Math.floor(120 * 0.48)), 120 - 4);
    const rows = Math.min(32, Math.max(8, 32 - 1));
    const sheetX = 120 - columns;
    const sheetY = 1;
    const lines = screenText(app).split("\n");
    expect(lines[sheetY]?.[sheetX]).toBe("╭");
    expect(lines[sheetY]?.[sheetX + columns - 1]).toBe("╮");
    expect(lines[sheetY + rows - 1]?.[sheetX]).toBe("╰");
    expect(lines[sheetY + rows - 1]?.[sheetX + columns - 1]).toBe("╯");
    // The left sidebar keeps its own rounded border untouched.
    expect(lines[sheetY]?.[0]).toBe("╭");
    expect(lines[sheetY + rows - 1]?.[0]).toBe("╰");
    expect(lines[sheetY]).toContain("Projects & Threads");
  });
});
