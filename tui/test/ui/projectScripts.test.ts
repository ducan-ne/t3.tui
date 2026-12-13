/**
 * Project actions in the thread details panel (web's `ProjectScriptsControl`) and the editor dialog (web's
 * `ProjectScriptEditorDialog`): each action is a row with its shortcut and an [Edit] button, `Add project script` opens
 * an empty editor, a `t3.json` action imports, and the editor's fields, shortcut capture, switches, Delete confirmation and
 * Save reach the actions the runtime implements (`state/projectScriptsActions.ts`, tested against the RPCs in
 * `test/state/projectScriptsRuntime.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";

import type { ProjectScriptsActions } from "../../src/state/projectScriptsActions.ts";
import { createProjectScriptEditorSession, type ProjectScriptEditorSession, type NewProjectScriptInput } from "../../src/state/projectScripts.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { renderT3App } from "../../src/ui/index.ts";
import { buildThreadDetailsPanelRows } from "../../src/ui/threadDetails/index.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const shortcut = (key: string, flags: object = {}) => ({ key, modKey: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...flags });
const TEST = { id: "test", name: "Test", command: "bun test", icon: "test", runOnWorktreeCreate: false };
const SETUP = { id: "setup", name: "Setup", command: "bun i", icon: "configure", runOnWorktreeCreate: true };
const FILE_DEV = { name: "Dev", command: "bun dev", icon: "debug" };

function environment(extra: object = {}) {
  return {
    environmentId: "env",
    label: "Local",
    phase: "connected",
    orchestrationOperateAllowed: true,
    settingsWriteAllowed: true,
    serverConfig: { settings: DEFAULT_SERVER_SETTINGS, providers: [], keybindings: [{ command: "script.test.run", shortcut: shortcut("u", { modKey: true, altKey: true }) }] },
    ...extra,
  };
}

function panelState(overrides: Partial<TuiAppState> = {}): Partial<TuiAppState> {
  return {
    sidebarVisible: false,
    environments: [environment()] as never,
    rawProjects: [{ id: "p1", environmentId: "env", title: "alpha", workspaceRoot: "/work/alpha", scripts: [TEST, SETUP] }] as never,
    projectFileScripts: [FILE_DEV] as never,
    ...overrides,
  };
}

interface Calls {
  readonly edit: string[];
  readonly add: number[];
  readonly imported: unknown[];
  readonly submitted: ProjectScriptEditorSession[];
  readonly removed: ProjectScriptEditorSession[];
}

function install(harness: UiHarness): Calls {
  const calls: Calls = { edit: [], add: [], imported: [], submitted: [], removed: [] };
  harness.actions.runProjectScript = (scriptId) => void harness.calls.push(["runProjectScript", scriptId]);
  const projectScripts: ProjectScriptsActions = {
    run: () => undefined,
    add: () => void calls.add.push(1),
    edit: (scriptId) => void calls.edit.push(scriptId),
    importScript: async (fileScript) => void calls.imported.push(fileScript),
    submit: async (session) => void calls.submitted.push(session),
    remove: async (session) => void calls.removed.push(session),
  };
  Reflect.set(harness.actions, "projectScripts", projectScripts);
  return calls;
}

describe("the Project scripts block (ProjectScriptsControl, panel mode)", () => {
  test("lists each action with its shortcut and an [Edit] button, the t3.json actions to import, and Add project script", () => {
    const harness = createHarness(panelState());
    install(harness);
    const screen = screenText(createUiTestApp(harness, { columns: 120, rows: 32 }));
    expect(screen).toMatch(/Test\s+Ctrl\+Alt\+U \[Edit\]/u);
    // An action with a setup role says so, as web's menu label does; with no shortcut the row offers to run it.
    expect(screen).toMatch(/Setup \(setup\)\s+Run \[Edit\]/u);
    expect(screen).toMatch(/Dev \(from t3\.json\)\s+Import/u);
    expect(screen).toContain("+ Add project script");
  });

  test("a project with no actions offers only Add project script", () => {
    const harness = createHarness(panelState({ rawProjects: [{ id: "p1", environmentId: "env", title: "alpha", workspaceRoot: "/work/alpha", scripts: [] }] as never, projectFileScripts: [] }));
    install(harness);
    const rows = buildThreadDetailsPanelRows(harness.state).filter((row) => row.block === "scripts");
    expect(rows.map((row) => row.id)).toEqual(["scripts:add"]);
  });

  test("clicking an action runs it; its [Edit] button, or e on the row, opens its editor", () => {
    const harness = createHarness(panelState());
    const calls = install(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    const row = app.find("Test")!;
    app.click(row.x, row.y);
    expect(harness.calls).toContainEqual(["runProjectScript", "test"]);

    const edit = app.find("[Edit]")!;
    app.click(edit.x, edit.y);
    expect(calls.edit).toEqual(["test"]);

    app.press("e");
    expect(calls.edit).toEqual(["test", "test"]);
  });

  test("Add project script opens an empty editor and a t3.json row imports that action", () => {
    const harness = createHarness(panelState());
    const calls = install(harness);
    const app = createUiTestApp(harness, { columns: 120, rows: 32 });
    const add = app.find("+ Add project script")!;
    app.click(add.x, add.y);
    expect(calls.add).toEqual([1]);

    const dev = app.find("Dev (from t3.json)")!;
    app.click(dev.x, dev.y);
    expect(calls.imported).toEqual([FILE_DEV]);
  });

  test("an action already in the project is not offered from t3.json, by command or by name ignoring case", () => {
    const harness = createHarness(
      panelState({ projectFileScripts: [{ name: "TEST", command: "other" }, { name: "Other", command: "bun i" }, FILE_DEV] as never }),
    );
    const rows = buildThreadDetailsPanelRows(harness.state).filter((row) => row.id.startsWith("scripts:import:"));
    expect(rows.map((row) => row.label)).toEqual(["Dev (from t3.json)"]);
  });
});

// ── The editor ───────────────────────────────────────────────────────────────

function openEditor(initial: Partial<NewProjectScriptInput> = {}, options: { scriptId?: string | null; environment?: object; error?: string } = {}) {
  const base: NewProjectScriptInput = {
    name: "",
    command: "",
    icon: "play",
    runOnWorktreeCreate: false,
    waitForSetup: false,
    runOnSettle: false,
    stopOnSettle: false,
    keybinding: null,
    previewUrl: null,
    autoOpenPreview: false,
    ...initial,
  };
  const session = createProjectScriptEditorSession({
    environmentId: "env",
    projectId: "p1",
    scriptId: options.scriptId ?? null,
    initial: base,
    ...(options.error === undefined ? {} : { error: options.error }),
  });
  const harness = createHarness({ sidebarVisible: false, environments: [environment(options.environment)] as never, modal: { kind: "project-script-editor", session } });
  const calls = install(harness);
  const app = createUiTestApp(harness, { columns: 120, rows: 44, shortcuts: true });
  return { harness, app, session, calls };
}

describe("the editor (ProjectScriptEditorDialog)", () => {
  test("shows web's Add Action form: name, icon, keybinding, command, preview URL and the switches", () => {
    const { app } = openEditor();
    const screen = screenText(app);
    for (const text of [
      "Add Action",
      "Actions are project-scoped commands you can run from the top bar or keybindings.",
      "Name",
      "Keybinding",
      "Press shortcut",
      "Command",
      "Preview URL (optional)",
      "[ ] Run automatically on worktree creation",
      "[ ] Wait for it to finish before the agent starts",
      "[ ] Run in the thread's worktree when the thread settles",
      "[ ] Stop this action when the thread settles",
      "[ ] Open preview automatically when this action runs",
      "[Cancel]",
      "[Save action]",
    ]) {
      expect(screen).toContain(text);
    }
    // Delete only exists for an existing action.
    expect(screen).not.toContain("[Delete]");
  });

  test("an existing action opens as Edit Action with its values, a Delete button and Save changes", () => {
    const { app } = openEditor({ name: "Test", command: "bun test\nbun lint", keybinding: "mod+shift+u", previewUrl: "http://localhost:3000" }, { scriptId: "test" });
    const screen = screenText(app);
    expect(screen).toContain("Edit Action");
    expect(screen).toContain("Test");
    expect(screen).toContain("bun test");
    expect(screen).toContain("bun lint");
    expect(screen).toContain("[mod+shift+u]");
    expect(screen).toContain("http://localhost:3000");
    expect(screen).toContain("[Delete]");
    expect(screen).toContain("[Save changes]");
  });

  test("typing fills the name, and Enter in a field saves (web's form submit)", () => {
    const { app, session, calls } = openEditor();
    app.type("Run tests");
    expect(session.draft.name).toBe("Run tests");
    app.press("enter");
    expect(calls.submitted).toEqual([session]);
  });

  test("the command field is multi-line: Enter starts a new line instead of saving", () => {
    const { app, session, calls } = openEditor();
    // name → keybinding → command
    app.press("tab");
    app.press("tab");
    app.type("bun i");
    app.press("enter");
    app.type("bun test");
    expect(session.draft.command).toBe("bun i\nbun test");
    expect(calls.submitted).toEqual([]);
    expect(screenText(app)).toContain("bun test");
  });

  test("the keybinding field takes the next chord pressed; Backspace clears it; Tab and a bare Esc leave it", () => {
    const { app, session, harness } = openEditor({ keybinding: "mod+k" });
    // name → icon button? the icon button comes before the name field; Tab until the shortcut field has focus.
    for (let index = 0; index < 5 && !screenText(app).includes("Press the shortcut"); index += 1) app.press("tab");
    expect(screenText(app)).toContain("Press the shortcut");
    app.press("ctrl+shift+j");
    expect(session.draft.keybinding).toBe("mod+shift+j");
    app.press("backspace");
    expect(session.draft.keybinding).toBe("");
    app.press("alt+x");
    expect(session.draft.keybinding).toBe("alt+x");
    app.press("delete");
    expect(session.draft.keybinding).toBe("");
    // Tab leaves the field without recording anything.
    app.press("tab");
    expect(session.draft.keybinding).toBe("");
    expect(screenText(app)).not.toContain("Press the shortcut");
    // A bare Esc is not a chord: it cancels the dialog.
    for (let index = 0; index < 8 && !screenText(app).includes("Press the shortcut"); index += 1) app.press("shift+tab");
    app.press("escape");
    expect(session.draft.keybinding).toBe("");
    expect(harness.state.modal.kind).toBe("none");
  });

  test("without settings:write the shortcut cannot be changed", () => {
    const { app, session } = openEditor({ keybinding: "mod+k" }, { environment: { settingsWriteAllowed: false } });
    for (let index = 0; index < 8; index += 1) app.press("tab");
    app.press("ctrl+shift+j");
    expect(session.draft.keybinding).toBe("mod+k");
  });

  test("without orchestration:operate the form is read-only and cannot be saved", () => {
    const { app, session, calls } = openEditor({ name: "Test", command: "bun test" }, { scriptId: "test", environment: { orchestrationOperateAllowed: false } });
    app.type("x");
    app.press("enter");
    expect(session.draft.name).toBe("Test");
    expect(calls.submitted).toEqual([]);
  });

  test("the icon button opens a list of web's icons, each with a glyph; choosing one sets the icon", () => {
    const { app, session } = openEditor();
    const icon = app.find("[▶]")!;
    app.click(icon.x, icon.y);
    const screen = screenText(app);
    expect(screen).toContain("Choose icon");
    for (const label of ["Play", "Test", "Lint", "Configure", "Build", "Debug"]) expect(screen).toContain(label);
    expect(screen).toContain("● ▶ Play");
    const build = app.find("○ ⚒ Build")!;
    app.click(build.x, build.y);
    expect(session.draft.icon).toBe("build");
    expect(screenText(app)).toContain("[⚒]");
    expect(screenText(app)).not.toContain("Choose icon");
  });

  test("the switches toggle; Wait needs the worktree switch and the preview switch needs a URL", () => {
    const { app, session } = openEditor();
    const click = (label: string) => {
      const cell = app.find(label)!;
      app.click(cell.x, cell.y);
    };
    click("Wait for it to finish before the agent starts");
    expect(session.draft.waitForSetup).toBe(false);
    click("Open preview automatically when this action runs");
    expect(session.draft.autoOpenPreview).toBe(false);

    click("Run automatically on worktree creation");
    expect(session.draft.runOnWorktreeCreate).toBe(true);
    click("Wait for it to finish before the agent starts");
    expect(session.draft.waitForSetup).toBe(true);

    click("Run in the thread's worktree when the thread settles");
    click("Stop this action when the thread settles");
    expect(session.draft.runOnSettle).toBe(true);
    expect(session.draft.stopOnSettle).toBe(true);

    session.draft.previewUrl = "http://localhost:5173";
    app.press("shift+tab");
    click("Open preview automatically when this action runs");
    expect(session.draft.autoOpenPreview).toBe(true);
  });

  test("a save error shows inline", () => {
    const { app } = openEditor({}, { error: "Name is required." });
    expect(screenText(app)).toContain("Name is required.");
  });

  test("Save changes calls submit; Cancel and Esc close without saving", () => {
    const { app, session, calls, harness } = openEditor({ name: "Test", command: "bun test" }, { scriptId: "test" });
    const save = app.find("[Save changes]")!;
    app.click(save.x, save.y);
    expect(calls.submitted).toEqual([session]);

    const cancel = app.find("[Cancel]")!;
    app.click(cancel.x, cancel.y);
    expect(harness.state.modal.kind).toBe("none");
  });

  test("Esc closes the editor", () => {
    const { app, harness, calls } = openEditor({ name: "Test", command: "bun test" }, { scriptId: "test" });
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    expect(calls.submitted).toEqual([]);
  });

  test("a click outside the editor leaves it open with its draft (web's disablePointerDismissal)", () => {
    const { app, harness } = openEditor({ name: "Half-written", command: "bun run" });
    app.click(0, 0);
    expect(harness.state.modal.kind).toBe("project-script-editor");
    expect(screenText(app)).toContain("Half-written");
  });

  test("Delete asks web's question first; Cancel goes back to the form and Delete action removes the action", () => {
    const { app, session, calls } = openEditor({ name: "Test", command: "bun test" }, { scriptId: "test" });
    const del = app.find("[Delete]")!;
    app.click(del.x, del.y);
    let screen = screenText(app);
    expect(screen).toContain('Delete action "Test"?');
    expect(screen).toContain("This action cannot be undone.");
    expect(screen).toContain("[Delete action]");
    expect(calls.removed).toEqual([]);

    const cancel = app.find("[Cancel]")!;
    app.click(cancel.x, cancel.y);
    screen = screenText(app);
    expect(screen).toContain("Edit Action");
    expect(screen).not.toContain("This action cannot be undone.");

    app.click(app.find("[Delete]")!.x, app.find("[Delete]")!.y);
    const confirm = app.find("[Delete action]")!;
    app.click(confirm.x, confirm.y);
    expect(calls.removed).toEqual([session]);
  });
});

describe("the command field's cursor", () => {
  test("sits where the text ends, on the line being typed, as the single-line fields' does", () => {
    const session = createProjectScriptEditorSession({
      environmentId: "env",
      projectId: "p1",
      scriptId: null,
      initial: { name: "", command: "", icon: "play", runOnWorktreeCreate: false, waitForSetup: false, runOnSettle: false, keybinding: null, previewUrl: null, autoOpenPreview: false },
    });
    const harness = createHarness({ sidebarVisible: false, environments: [environment()] as never, modal: { kind: "project-script-editor", session } });
    install(harness);
    let cursor: { readonly x: number; readonly y: number } | null | undefined;
    const app = createTestApp({
      columns: 120,
      rows: 44,
      mouse: true,
      view: (frame) => {
        renderT3App(frame, harness.state, harness.actions);
        cursor = frame.cursor;
      },
    });
    app.press("tab");
    app.press("tab");
    app.type("bun i");
    app.press("enter");
    app.type("bun test");
    const second = app.find("bun test")!;
    expect(cursor).toEqual({ x: second.x + "bun test".length, y: second.y });
    const first = app.find("bun i")!;
    expect(second.y).toBe(first.y + 1);
  });
});
