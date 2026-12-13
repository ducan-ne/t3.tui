/**
 * Project actions through the real runtime (`createLiveTuiStore`) with recorded commands. Web's call sites:
 * `useChatTerminalActions.runProjectScript` (running: `terminal.open`, then `terminal.write` of ` <command>\r`),
 * `useProjectScriptEditing` (`saveProjectScript`, `updateProjectScript`, `deleteProjectScript`, `persistProjectScripts`:
 * `server.updateSettings`, then `server.upsertKeybinding` / `server.removeKeybinding`), `projectScriptEditor.tsx` (the form's
 * validation and scope checks) and `ProjectScriptsControl.tsx` (`importFileScript`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { createLiveTerminalController, type LiveTerminalController, type RunScriptOptions } from "../../src/state/terminalProjection.ts";
import { invokeTuiKeybindingCommand } from "../../src/platform/keybindingHandlers.ts";
import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const identity = {
  canonicalKey: "github.com/acme/repo",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" },
  displayName: "acme/repo",
  name: "repo",
};
const TEST_SCRIPT = { id: "test", name: "Test", command: "bun test", icon: "test", runOnWorktreeCreate: false };
const BUILD_SCRIPT = { id: "build", name: "Build", command: "bun run build", icon: "build", runOnWorktreeCreate: false, stopOnSettle: true };

const project = (scripts: readonly unknown[]) => ({
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: identity, defaultModelSelection: null, scripts,
  createdAt: BASE, updatedAt: BASE,
});

const shell = (overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id: "t1", projectId: "p-a", title: "Thread", createdAt: BASE, updatedAt: BASE,
  branch: "main", worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "default",
  runtime: null, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});

const shortcut = (key: string, flags: object = {}) => ({ key, modKey: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...flags });

const ALL_SCOPES = ["orchestration:operate", "settings:write", "terminal:operate", "terminal:read"];

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

interface Options {
  readonly permissions?: readonly string[];
  readonly scripts?: readonly unknown[];
  readonly projectSettingsOverrides?: boolean;
  readonly keybindings?: readonly unknown[];
  readonly settings?: Record<string, unknown>;
  readonly worktreePath?: string | null;
  readonly sessions?: readonly { readonly terminalId: string; readonly hasRunningSubprocess: boolean }[] | null;
  readonly tabs?: readonly { readonly id: string; readonly hasRunningSubprocess?: boolean }[];
  readonly activeTabId?: string;
  readonly fileContents?: string | null;
}

function mounted(options: Options = {}) {
  live = isolatedLiveStore("t3-project-scripts");
  const { store, services } = live;
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    ...(options.projectSettingsOverrides === false ? {} : {}),
    ...options.settings,
  };
  const config = {
    environment: {
      label: "Laptop",
      serverVersion: "3.0.0",
      capabilities: options.projectSettingsOverrides === false ? {} : { projectSettingsOverrides: true },
      platform: { os: "linux", arch: "x64", machine: "laptop" },
    },
    settings,
    keybindings: options.keybindings ?? [],
    issues: [],
    providers: [],
  };
  connectEnvironments(services, { "env-a": config }, options.permissions ?? ALL_SCOPES);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project(options.scripts ?? [TEST_SCRIPT, BUILD_SCRIPT])] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell({ worktreePath: options.worktreePath ?? null })] as never));
  Reflect.set(services.terminal, "metadata", () =>
    Atom.make(
      options.sessions === null
        ? AsyncResult.initial(true)
        : AsyncResult.success((options.sessions ?? []).map((session) => ({ threadId: "t1", ...session }))),
    ) as never,
  );
  Reflect.set(services.projectCommands, "readFile", () =>
    Atom.make(
      AsyncResult.success(
        options.fileContents === undefined || options.fileContents === null
          ? { relativePath: "t3.json", contents: "", byteLength: 0, truncated: false, exists: false }
          : { relativePath: "t3.json", contents: options.fileContents, byteLength: options.fileContents.length, truncated: false },
      ),
    ) as never,
  );
  const runs: any[] = [];
  const terminalController = {
    state: { tabs: options.tabs ?? [], activeTabId: options.activeTabId ?? "" },
    runScript: async (run: RunScriptOptions) => {
      runs.push(run);
      return { ok: true as const };
    },
  } as unknown as LiveTerminalController;
  services.setTerminalController(terminalController);

  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  const log = (command: string, reply?: (request: any) => Effect.Effect<unknown, unknown>) =>
    recordCommand(services.server, command, (request) => {
      calls.push({ command, request });
      return reply?.(request) ?? Effect.succeed(undefined);
    });
  refreshProjection(store);
  store.actions.selectThread("t1");
  return { store, services, runs, calls, log, settings, config };
}

const settle = async () => {
  for (let tick = 0; tick < 6; tick += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** The saved settings an `updateSettings` reply carries: the settings with the patch's project override applied. */
const reply = (settings: Record<string, unknown>) => (request: any) =>
  Effect.succeed({ ...settings, projectSettingsOverrides: { ...(settings.projectSettingsOverrides as object), ...request.input.patch.projectSettingsOverrides } });

describe("running an action (useChatTerminalActions.runProjectScript)", () => {
  test("opens a 120x30 terminal in the thread's workspace and types a space, the command and a carriage return", async () => {
    const { store, runs } = mounted();
    store.actions.runProjectScript!("test");
    await settle();
    expect(runs).toEqual([
      {
        target: {
          environmentId: "env-a",
          threadId: "t1",
          cwd: "/work/repo",
          env: { T3CODE_PROJECT_ROOT: "/work/repo" },
          stopOnSettle: false,
        },
        terminalId: null,
        cols: 120,
        rows: 30,
        data: " bun test\r",
      },
    ]);
    expect(store.getState().terminalDrawerVisible).toBe(true);
  });

  test("a worktree thread runs in its worktree with T3CODE_WORKTREE_PATH, and stopOnSettle follows the action", async () => {
    // An idle terminal is there to reuse, as the test action would.
    const { store, runs } = mounted({
      worktreePath: "/work/wt",
      tabs: [{ id: "term-1" }],
      activeTabId: "term-1",
      sessions: [{ terminalId: "term-1", hasRunningSubprocess: false }],
    });
    store.actions.runProjectScript!("build");
    await settle();
    expect(runs[0]).toMatchObject({
      target: {
        cwd: "/work/wt",
        worktreePath: "/work/wt",
        env: { T3CODE_PROJECT_ROOT: "/work/repo", T3CODE_WORKTREE_PATH: "/work/wt" },
        stopOnSettle: true,
      },
      // An action that stops on settle never reuses a terminal.
      terminalId: null,
      data: " bun run build\r",
    });
  });

  test("a bound script.<id>.run chord runs it through the keymap", async () => {
    const { store, runs } = mounted();
    expect(invokeTuiKeybindingCommand("script.test.run" as never, store.getState(), store.actions)).toBe(true);
    await settle();
    expect(runs.map((run) => run.data)).toEqual([" bun test\r"]);
  });

  test("reuses the active idle drawer terminal, but not one with a running subprocess", async () => {
    const idle = mounted({ tabs: [{ id: "term-1" }, { id: "term-2" }], activeTabId: "term-2", sessions: [{ terminalId: "term-1", hasRunningSubprocess: false }, { terminalId: "term-2", hasRunningSubprocess: false }] });
    idle.store.actions.runProjectScript!("test");
    await settle();
    expect(idle.runs[0]?.terminalId).toBe("term-2");
    live?.cleanup();

    const busy = mounted({ tabs: [{ id: "term-1" }, { id: "term-2" }], activeTabId: "term-2", sessions: [{ terminalId: "term-1", hasRunningSubprocess: false }, { terminalId: "term-2", hasRunningSubprocess: true }] });
    busy.store.actions.runProjectScript!("test");
    await settle();
    expect(busy.runs[0]?.terminalId).toBe("term-1");
  });

  test("a terminal another window started is reused too, and none is reused while the server's sessions are unknown", async () => {
    const other = mounted({ sessions: [{ terminalId: "term-3", hasRunningSubprocess: false }] });
    other.store.actions.runProjectScript!("test");
    await settle();
    expect(other.runs[0]?.terminalId).toBe("term-3");
    live?.cleanup();

    const unknown = mounted({ tabs: [{ id: "term-1" }], activeTabId: "term-1", sessions: null });
    unknown.store.actions.runProjectScript!("test");
    await settle();
    expect(unknown.runs[0]?.terminalId).toBeNull();
  });

  test("without terminal:operate nothing runs and the status says to pair again", async () => {
    const { store, runs } = mounted({ permissions: ["orchestration:operate"] });
    store.actions.runProjectScript!("test");
    await settle();
    expect(runs).toEqual([]);
    expect(store.getState().statusMessage).toBe("Pair this client again with permission to run terminal commands.");
  });

  test("a failed open or write becomes the status message", async () => {
    const { store, services } = mounted();
    services.setTerminalController({
      state: { tabs: [], activeTabId: "" },
      runScript: async () => ({ ok: false as const, message: "open failed: no shell" }),
    } as unknown as LiveTerminalController);
    store.actions.runProjectScript!("test");
    await settle();
    expect(store.getState().statusMessage).toBe("open failed: no shell");
  });

  test("end to end through the drawer's controller: terminal.open, then terminal.write", async () => {
    const { store, services } = mounted();
    const sent: Array<{ readonly name: string; readonly request: unknown }> = [];
    for (const name of ["open", "write"]) {
      recordCommand(services.terminal, name, (request) => {
        sent.push({ name, request });
        return Effect.succeed(undefined);
      });
    }
    const controller = createLiveTerminalController({
      registry: services.registry,
      terminalAtoms: services.terminal,
      allocateTerminalId: () => "term-1",
    });
    services.setTerminalController(controller);
    store.actions.runProjectScript!("test");
    await settle();
    expect(sent).toEqual([
      {
        name: "open",
        request: {
          environmentId: "env-a",
          input: { threadId: "t1", terminalId: "term-1", cwd: "/work/repo", env: { T3CODE_PROJECT_ROOT: "/work/repo" }, stopOnSettle: false, cols: 120, rows: 30 },
        },
      },
      { name: "write", request: { environmentId: "env-a", input: { threadId: "t1", terminalId: "term-1", data: " bun test\r" } } },
    ]);
    controller.dispose();
  });
});

describe("saving an action (useProjectScriptEditing.saveProjectScript, persistProjectScripts)", () => {
  function openAdd(context: ReturnType<typeof mounted>, draft: Record<string, unknown>) {
    context.store.actions.projectScripts!.add();
    const modal = context.store.getState().modal;
    if (modal.kind !== "project-script-editor") throw new Error("the editor did not open");
    Object.assign(modal.session.draft, draft);
    return modal.session;
  }

  test("a new action is one server.updateSettings patch of projectSettingsOverrides, then the shortcut's upsertKeybinding", async () => {
    const context = mounted({ scripts: [TEST_SCRIPT] });
    const settings = context.log("updateSettings", reply(context.settings));
    void settings;
    context.log("upsertKeybinding");
    const session = openAdd(context, { name: "Lint it", command: " bun lint ", icon: "lint", keybinding: "mod+shift+l", previewUrl: "http://localhost:3000", autoOpenPreview: true });
    await context.store.actions.projectScripts!.submit(session);
    expect(context.calls).toEqual([
      {
        command: "updateSettings",
        request: {
          environmentId: "env-a",
          input: {
            patch: {
              projectSettingsOverrides: {
                "p-a": {
                  defaultProjectScripts: [
                    TEST_SCRIPT,
                    { id: "lint-it", name: "Lint it", command: "bun lint", icon: "lint", runOnWorktreeCreate: false, previewUrl: "http://localhost:3000", autoOpenPreview: true },
                  ],
                },
              },
            },
          },
        },
      },
      { command: "upsertKeybinding", request: { environmentId: "env-a", input: { key: "mod+shift+l", command: "script.lint-it.run" } } },
    ]);
    expect(session.error).toBeNull();
    expect(context.store.getState().modal.kind).toBe("none");
  });

  test("an older server without projectSettingsOverrides gets projectScriptOverrides instead", async () => {
    const context = mounted({ scripts: [TEST_SCRIPT], projectSettingsOverrides: false });
    context.log("updateSettings", () => Effect.succeed(context.settings));
    const session = openAdd(context, { name: "Docs", command: "bun docs" });
    await context.store.actions.projectScripts!.submit(session);
    expect(context.calls).toEqual([
      {
        command: "updateSettings",
        request: {
          environmentId: "env-a",
          input: { patch: { projectScriptOverrides: { "p-a": [TEST_SCRIPT, { id: "docs", name: "Docs", command: "bun docs", icon: "play", runOnWorktreeCreate: false }] } } },
        },
      },
    ]);
  });

  test("the setup and settle switches save async:false and the roles, and release the roles another action held", async () => {
    const context = mounted({ scripts: [{ ...TEST_SCRIPT, runOnWorktreeCreate: true, runOnSettle: true }] });
    context.log("updateSettings", reply(context.settings));
    const session = openAdd(context, { name: "Setup", command: "bun i", runOnWorktreeCreate: true, waitForSetup: true, runOnSettle: true, stopOnSettle: true });
    await context.store.actions.projectScripts!.submit(session);
    const scripts = context.calls[0]!.request.input.patch.projectSettingsOverrides["p-a"].defaultProjectScripts;
    expect(scripts).toEqual([
      { ...TEST_SCRIPT, runOnWorktreeCreate: false, runOnSettle: false },
      { id: "setup", name: "Setup", command: "bun i", icon: "play", runOnWorktreeCreate: true, async: false, runOnSettle: true, stopOnSettle: true },
    ]);
  });

  test("the wait switch is dropped when the action does not run on worktree creation, and a preview switch needs a URL", async () => {
    const context = mounted({ scripts: [] });
    context.log("updateSettings", reply(context.settings));
    const session = openAdd(context, { name: "Dev", command: "bun dev", waitForSetup: true, autoOpenPreview: true, previewUrl: "   " });
    await context.store.actions.projectScripts!.submit(session);
    expect(context.calls[0]!.request.input.patch.projectSettingsOverrides["p-a"].defaultProjectScripts).toEqual([
      { id: "dev", name: "Dev", command: "bun dev", icon: "play", runOnWorktreeCreate: false },
    ]);
  });

  test("a new id avoids the ids of every project in the environment", async () => {
    const context = mounted({ scripts: [], settings: { projectSettingsOverrides: { "p-other": { defaultProjectScripts: [TEST_SCRIPT] } } } });
    context.log("updateSettings", reply(context.settings));
    const session = openAdd(context, { name: "Test", command: "bun test:e2e" });
    await context.store.actions.projectScripts!.submit(session);
    const scripts = context.calls[0]!.request.input.patch.projectSettingsOverrides["p-a"].defaultProjectScripts;
    expect(scripts.map((script: { id: string }) => script.id)).toEqual(["test-2"]);
  });

  test("an empty name or command is refused inline and nothing is written", async () => {
    const context = mounted({ scripts: [] });
    context.log("updateSettings", reply(context.settings));
    const session = openAdd(context, { name: "  ", command: "bun dev" });
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("Name is required.");
    session.draft.name = "Dev";
    session.draft.command = "  ";
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("Command is required.");
    expect(context.calls).toEqual([]);
  });

  test("an invalid shortcut is refused inline", async () => {
    const context = mounted({ scripts: [] });
    context.log("updateSettings", reply(context.settings));
    const session = openAdd(context, { name: "Dev", command: "bun dev", keybinding: "a".repeat(65) });
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("Invalid keybinding.");
    expect(context.calls).toEqual([]);
  });

  test("without orchestration:operate the save is refused with web's message", async () => {
    const context = mounted({ scripts: [], permissions: ["settings:write"] });
    context.log("updateSettings", reply(context.settings));
    const session = openAdd(context, { name: "Dev", command: "bun dev" });
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("This connection cannot change project actions.");
    expect(context.calls).toEqual([]);
  });

  test("changing the shortcut without settings:write is refused, and an action with no shortcut still saves", async () => {
    const context = mounted({ scripts: [], permissions: ["orchestration:operate"] });
    context.log("updateSettings", reply(context.settings));
    const refused = openAdd(context, { name: "Dev", command: "bun dev", keybinding: "mod+d" });
    await context.store.actions.projectScripts!.submit(refused);
    expect(refused.error).toBe("This connection cannot change keyboard shortcuts.");
    expect(context.calls).toEqual([]);
    refused.draft.keybinding = "";
    await context.store.actions.projectScripts!.submit(refused);
    expect(context.calls.map((call) => call.command)).toEqual(["updateSettings"]);
  });

  test("a failed settings write shows its message inline and keeps the editor open", async () => {
    const context = mounted({ scripts: [] });
    context.log("updateSettings", () => Effect.fail(new Error("settings are locked")));
    const session = openAdd(context, { name: "Dev", command: "bun dev" });
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("settings are locked");
    expect(context.store.getState().modal.kind).toBe("project-script-editor");
  });

  test("when the shortcut write fails after the settings saved, a retry updates that action instead of creating another", async () => {
    const context = mounted({ scripts: [] });
    context.log("updateSettings", reply(context.settings));
    let failShortcut = true;
    context.log("upsertKeybinding", () => (failShortcut ? Effect.fail(new Error("keybindings are locked")) : Effect.succeed(undefined)));
    const session = openAdd(context, { name: "Dev", command: "bun dev", keybinding: "mod+d" });
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("keybindings are locked");
    expect(session.createdScriptId).toBe("dev");
    failShortcut = false;
    await context.store.actions.projectScripts!.submit(session);
    const writes = context.calls.filter((call) => call.command === "updateSettings");
    expect(writes).toHaveLength(2);
    // The retry writes the same single action, not a second one.
    expect(writes[1]!.request.input.patch.projectSettingsOverrides["p-a"].defaultProjectScripts.map((script: { id: string }) => script.id)).toEqual(["dev"]);
    expect(context.calls.filter((call) => call.command === "upsertKeybinding")).toHaveLength(2);
    expect(session.error).toBeNull();
  });
});

describe("editing an action (updateProjectScript)", () => {
  function openEdit(context: ReturnType<typeof mounted>, scriptId: string) {
    context.store.actions.projectScripts!.edit(scriptId);
    const modal = context.store.getState().modal;
    if (modal.kind !== "project-script-editor") throw new Error("the editor did not open");
    return modal.session;
  }

  test("the editor starts from the action and its current shortcut", () => {
    const context = mounted({ keybindings: [{ command: "script.test.run", shortcut: shortcut("t", { modKey: true, shiftKey: true }) }] });
    const session = openEdit(context, "test");
    expect(session.scriptId).toBe("test");
    expect(session.draft).toEqual({
      name: "Test",
      command: "bun test",
      icon: "test",
      runOnWorktreeCreate: false,
      waitForSetup: false,
      runOnSettle: false,
      stopOnSettle: false,
      keybinding: "mod+shift+t",
      previewUrl: "",
      autoOpenPreview: false,
    });
  });

  test("saving keeps the id, rewrites the action in place, and replaces a changed shortcut", async () => {
    const previous = { command: "script.test.run", shortcut: shortcut("t", { modKey: true, shiftKey: true }) };
    const context = mounted({ keybindings: [previous] });
    context.log("updateSettings", reply(context.settings));
    context.log("upsertKeybinding");
    context.log("removeKeybinding");
    const session = openEdit(context, "test");
    Object.assign(session.draft, { name: "Test all", command: "bun test --all", keybinding: "mod+alt+t" });
    await context.store.actions.projectScripts!.submit(session);
    expect(context.calls).toEqual([
      {
        command: "updateSettings",
        request: {
          environmentId: "env-a",
          input: {
            patch: {
              projectSettingsOverrides: {
                "p-a": { defaultProjectScripts: [{ ...TEST_SCRIPT, name: "Test all", command: "bun test --all" }, BUILD_SCRIPT] },
              },
            },
          },
        },
      },
      {
        command: "upsertKeybinding",
        request: { environmentId: "env-a", input: { key: "mod+alt+t", command: "script.test.run", replace: { key: "mod+shift+t", command: "script.test.run" } } },
      },
    ]);
  });

  test("clearing the shortcut removes its rule; an unchanged shortcut writes no keybinding", async () => {
    const context = mounted({ keybindings: [{ command: "script.test.run", shortcut: shortcut("t", { modKey: true }) }] });
    context.log("updateSettings", reply(context.settings));
    context.log("upsertKeybinding");
    context.log("removeKeybinding");
    const session = openEdit(context, "test");
    session.draft.keybinding = "";
    await context.store.actions.projectScripts!.submit(session);
    expect(context.calls.map((call) => call.command)).toEqual(["updateSettings", "removeKeybinding"]);
    expect(context.calls[1]!.request).toEqual({ environmentId: "env-a", input: { key: "mod+t", command: "script.test.run" } });

    context.calls.length = 0;
    const again = openEdit(context, "test");
    again.draft.name = "Renamed";
    await context.store.actions.projectScripts!.submit(again);
    expect(context.calls.map((call) => call.command)).toEqual(["updateSettings"]);
  });

  test("an action deleted elsewhere while the editor is open stays gone: Script not found", async () => {
    const context = mounted();
    context.log("updateSettings", reply(context.settings));
    const session = openEdit(context, "test");
    session.draft.name = "Test 2";
    Reflect.set(context.services.projects, "projectsAtom", Atom.make([project([BUILD_SCRIPT])] as unknown[]));
    Reflect.set(context.services.server, "configValueAtom", () => Atom.make({ ...context.config, settings: { ...context.settings, projectSettingsOverrides: { "p-a": { defaultProjectScripts: [BUILD_SCRIPT] } } } }));
    await context.store.actions.projectScripts!.submit(session);
    expect(session.error).toBe("Script not found.");
    expect(context.calls).toEqual([]);
  });
});

describe("deleting an action (deleteProjectScript)", () => {
  test("writes the list without it and removes its shortcut, then reports it", async () => {
    const context = mounted({ keybindings: [{ command: "script.test.run", shortcut: shortcut("t", { modKey: true, shiftKey: true }) }] });
    context.log("updateSettings", reply(context.settings));
    context.log("removeKeybinding");
    context.store.actions.projectScripts!.edit("test");
    const modal = context.store.getState().modal;
    if (modal.kind !== "project-script-editor") throw new Error("the editor did not open");
    await context.store.actions.projectScripts!.remove(modal.session);
    expect(context.calls).toEqual([
      {
        command: "updateSettings",
        request: { environmentId: "env-a", input: { patch: { projectSettingsOverrides: { "p-a": { defaultProjectScripts: [BUILD_SCRIPT] } } } } },
      },
      { command: "removeKeybinding", request: { environmentId: "env-a", input: { key: "mod+shift+t", command: "script.test.run" } } },
    ]);
    expect(context.store.getState().modal.kind).toBe("none");
    expect(context.store.getState().statusMessage).toBe('Deleted action "Test"');
  });

  test("a failed delete is reported", async () => {
    const context = mounted();
    context.log("updateSettings", () => Effect.fail(new Error("settings are locked")));
    context.store.actions.projectScripts!.edit("test");
    const modal = context.store.getState().modal;
    if (modal.kind !== "project-script-editor") throw new Error("the editor did not open");
    await context.store.actions.projectScripts!.remove(modal.session);
    expect(context.store.getState().statusMessage).toBe("Could not delete action: settings are locked");
  });

  test("without orchestration:operate nothing is deleted", async () => {
    const context = mounted({ permissions: ["settings:write"] });
    context.log("updateSettings", reply(context.settings));
    context.store.actions.projectScripts!.edit("test");
    const modal = context.store.getState().modal;
    if (modal.kind !== "project-script-editor") throw new Error("the editor did not open");
    await context.store.actions.projectScripts!.remove(modal.session);
    expect(modal.session.error).toBe("This connection cannot change project actions.");
    expect(context.calls).toEqual([]);
  });
});

describe("importing from t3.json (ProjectScriptsControl.importFileScript)", () => {
  const FILE = JSON.stringify({
    scripts: [
      { name: "Dev", command: "bun dev", icon: "debug", previewUrl: "http://localhost:5173", autoOpenPreview: true },
      { name: "Setup", command: "bun i", runOnWorktreeCreate: true, async: false },
      { name: "test", command: "bun run other-test" },
      { name: "Same command", command: "bun test" },
    ],
  });

  test("the file's actions the project lacks are importable, by command and by name ignoring case", () => {
    const { store } = mounted({ fileContents: FILE });
    expect(store.getState().projectFileScripts?.map((script) => script.name)).toEqual(["Dev", "Setup", "test", "Same command"]);
  });

  test("an import adds the action as a new one, with a null shortcut when settings can be written", async () => {
    const context = mounted({ fileContents: FILE });
    context.log("updateSettings", reply(context.settings));
    context.log("upsertKeybinding");
    context.log("removeKeybinding");
    const fileScript = context.store.getState().projectFileScripts!.find((script) => script.name === "Setup")!;
    await context.store.actions.projectScripts!.importScript(fileScript);
    expect(context.calls.map((call) => call.command)).toEqual(["updateSettings"]);
    expect(context.calls[0]!.request.input.patch.projectSettingsOverrides["p-a"].defaultProjectScripts.at(-1)).toEqual({
      id: "setup",
      name: "Setup",
      command: "bun i",
      icon: "play",
      runOnWorktreeCreate: true,
      async: false,
    });
  });

  test("a failed import opens the editor with the action and the error", async () => {
    const context = mounted({ fileContents: FILE });
    context.log("updateSettings", () => Effect.fail(new Error("settings are locked")));
    const fileScript = context.store.getState().projectFileScripts!.find((script) => script.name === "Dev")!;
    await context.store.actions.projectScripts!.importScript(fileScript);
    const modal = context.store.getState().modal;
    if (modal.kind !== "project-script-editor") throw new Error("the editor did not open");
    expect(modal.session.scriptId).toBeNull();
    expect(modal.session.error).toBe("settings are locked");
    expect(modal.session.draft).toMatchObject({ name: "Dev", command: "bun dev", icon: "debug", previewUrl: "http://localhost:5173", autoOpenPreview: true });
  });

  test("an invalid or truncated file has no actions", () => {
    expect(mounted({ fileContents: "{ nope" }).store.getState().projectFileScripts).toEqual([]);
  });
});
