/**
 * `chat.newWithoutProject` and the palette entries for projects (web `chatRouteCommands.ts`, `CommandPalette.tsx`:
 * `action:new-thread-without-project`, the add-project clone sources, `ProjectCloneToastCoordinator`'s buttons).
 */
import { describe, expect, test } from "bun:test";

import { invokeTuiKeybindingCommand } from "../../src/platform/keybindingHandlers.ts";
import { buildCommandPaletteActions } from "../../src/ui/modals.ts";
import type { TuiProjectCloneRow } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function palette(initial: Parameters<typeof createHarness>[0] = {}): UiHarness {
  const harness = createHarness({ modal: { kind: "command-palette" }, ...initial });
  harness.actions.startScratchThread = async (environmentId) => void harness.calls.push(["startScratchThread", environmentId ?? null]);
  harness.actions.scratchEnvironmentId = (fallback) => (harness.calls.push(["scratchEnvironmentId", fallback ?? null]), "env");
  harness.actions.openCloneProjectModal = (options) => void harness.calls.push(["openCloneProjectModal", options ?? null]);
  return harness;
}

describe("chat.newWithoutProject (chatRouteCommands.ts)", () => {
  test("starts a scratch thread on the environment that offers one, the active environment being the fallback", () => {
    const harness = palette({ modal: { kind: "none" }, activeEnvironmentId: "env" });
    expect(invokeTuiKeybindingCommand("chat.newWithoutProject", harness.state, harness.actions)).toBe(true);
    expect(harness.calls).toEqual([["scratchEnvironmentId", "env"], ["startScratchThread", "env"]]);
  });

  test("does nothing, and leaves the key to the terminal, when no environment offers a scratch folder", () => {
    const harness = palette({ modal: { kind: "none" } });
    harness.actions.scratchEnvironmentId = () => null;
    expect(invokeTuiKeybindingCommand("chat.newWithoutProject", harness.state, harness.actions)).toBe(false);
    expect(harness.calls.filter(([name]) => name === "startScratchThread")).toEqual([]);
  });
});

describe("the chat.newWithoutProject chord (mod+alt+n)", () => {
  test("Ctrl+Alt+N starts a scratch thread through the shortcut dispatcher", () => {
    const harness = palette({ modal: { kind: "none" }, activeEnvironmentId: "env" });
    const app = createUiTestApp(harness, { columns: 110, rows: 30, shortcuts: true });
    app.press("ctrl+alt+n");
    expect(harness.calls).toContainEqual(["startScratchThread", "env"]);
  });

  test("while the palette covers the chat route the chord is left alone, as web's chat route scope is", () => {
    const harness = palette();
    const app = createUiTestApp(harness, { columns: 110, rows: 30, shortcuts: true });
    app.press("ctrl+alt+n");
    expect(harness.calls.filter(([name]) => name === "startScratchThread")).toEqual([]);
  });
});

describe("palette entries for projects", () => {
  function run(harness: UiHarness, query: string): string {
    const app = createUiTestApp(harness, { columns: 110, rows: 30 });
    app.type(query);
    const screen = screenText(app);
    app.press("enter");
    return screen;
  }

  test("'New thread without a project' appears where a scratch folder exists, and starts one", () => {
    const harness = palette();
    expect(run(harness, "without a project")).toContain("New thread without a project");
    expect(harness.calls).toContainEqual(["startScratchThread", "env"]);
  });

  test("it is not offered when no environment has a scratch folder", () => {
    const harness = palette();
    harness.actions.scratchEnvironmentId = () => null;
    expect(run(harness, "without a project")).not.toContain("New thread without a project");
  });

  test("'Clone repository' opens the clone dialog", () => {
    const harness = palette();
    expect(run(harness, "clone repo")).toContain("Clone repository");
    expect(harness.calls).toContainEqual(["openCloneProjectModal", null]);
  });

  const failed: TuiProjectCloneRow = {
    environmentId: "env", projectId: "clone-1", phase: "failed", startedAt: "2026-12-12T10:00:00.000Z",
    title: "Failed to clone acme/repo", description: "fatal: not found", destinationPath: "/work/acme/repo",
  };

  test("each unfinished clone has Retry and Remove commands, a running one has Cancel: the keyboard's way to the line's buttons", () => {
    const harness = palette({ projectClones: [failed, { ...failed, projectId: "clone-2", phase: "running", title: "Cloning acme/other" }] });
    harness.actions.retryProjectClone = (row) => void harness.calls.push(["retryProjectClone", row.environmentId, row.projectId]);
    harness.actions.cancelProjectClone = (row) => void harness.calls.push(["cancelProjectClone", row.environmentId, row.projectId]);
    harness.actions.removeClonedProject = async (row) => (harness.calls.push(["removeClonedProject", row.environmentId, row.projectId]), true);
    expect(run(harness, "retry cloning acme/repo")).toContain("Retry cloning acme/repo");
    expect(harness.calls).toContainEqual(["retryProjectClone", "env", "clone-1"]);

    const again = palette({ projectClones: [failed, { ...failed, projectId: "clone-2", phase: "running", title: "Cloning acme/other" }] });
    again.actions.cancelProjectClone = (row) => void again.calls.push(["cancelProjectClone", row.environmentId, row.projectId]);
    again.actions.removeClonedProject = async (row) => (again.calls.push(["removeClonedProject", row.environmentId, row.projectId]), true);
    expect(run(again, "cancel cloning acme/other")).toContain("Cancel cloning acme/other");
    expect(again.calls).toContainEqual(["cancelProjectClone", "env", "clone-2"]);

    const removing = palette({ projectClones: [failed] });
    removing.actions.removeClonedProject = async (row) => (removing.calls.push(["removeClonedProject", row.environmentId, row.projectId]), true);
    expect(run(removing, "remove project acme/repo")).toContain("Remove project acme/repo");
    expect(removing.calls).toContainEqual(["removeClonedProject", "env", "clone-1"]);
  });
});

describe("palette: boring sidebar (web CommandPalette action:toggle-boring-sidebar)", () => {
  test("turns grouping by project on and off, named for what it would do", () => {
    const harness = createHarness();
    const patches: unknown[] = [];
    harness.actions.updateClientSettings = (patch) => patches.push(patch);
    const entry = () => buildCommandPaletteActions(harness.state, harness.actions).find((action) => action.value === "command:toggle-boring-sidebar")!;
    expect(entry().label).toBe("Turn on boring sidebar");
    entry().run();
    harness.state = { ...harness.state, clientSettings: { ...harness.state.clientSettings, boringSidebarEnabled: true } as never };
    expect(entry().label).toBe("Turn off boring sidebar");
    entry().run();
    expect(patches).toEqual([{ boringSidebarEnabled: true }, { boringSidebarEnabled: false }]);
  });
});
