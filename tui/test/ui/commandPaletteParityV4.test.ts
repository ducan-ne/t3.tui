import { describe, expect, test } from "bun:test";
import { renderWorkspaceView } from "../../src/ui/workspaceViews.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";
import type { TuiAppState } from "../../src/ui/types.ts";

function installActions(harness: UiHarness): void {
  harness.actions.toggleTerminalDrawer = () => {
    harness.calls.push(["toggleTerminalDrawer"]);
    harness.state = { ...harness.state, terminalDrawerVisible: harness.state.terminalDrawerVisible !== true };
  };
  harness.actions.setActiveView = (view) => {
    harness.calls.push(["setActiveView", view]);
    harness.state = { ...harness.state, activeView: view };
  };
  harness.actions.openNewThreadDialog = () => {
    harness.calls.push(["openNewThreadDialog"]);
    harness.actions.createThread(harness.state.activeProjectId ?? "p1");
  };
  harness.actions.openThreadSearch = () => {
    harness.calls.push(["openThreadSearch"]);
    harness.actions.setModal({ kind: "thread-search" });
  };
}

function harness(initial: Partial<TuiAppState> = {}): UiHarness {
  const value = createHarness({
    activeView: "threads",
    terminalDrawerVisible: false,
    composerControls: { runtimeMode: "auto", interactionMode: "default" },
    ...initial,
  });
  installActions(value);
  return value;
}

function openPalette(state = harness()) {
  state.state = { ...state.state, modal: { kind: "command-palette" } };
  const app = createUiTestApp(state, {
    columns: 110,
    rows: 30,
    shortcuts: true,
    renderOptions: {
      renderWorkspaceView: (frame, rect, appState, actions) =>
        renderWorkspaceView(frame, rect, appState, actions, createT3Styles(frame)),
    },
  });
  return { harness: state, app };
}

describe("command palette v4 keyboard and surface parity", () => {
  test("focus stays in the filter while ArrowDown twice + Enter executes the third action", () => {
    const { harness: h, app } = openPalette();
    expect(app.focused()).toBe("t3-command-palette-input/field");
    app.press("down");
    app.press("down");
    expect(app.focused()).toBe("t3-command-palette-input/field");
    app.press("enter");
    expect(h.calls).toContainEqual(["toggleSidebar"]);
    expect(h.state.sidebarVisible).toBe(false);
    expect(h.state.modal).toEqual({ kind: "none" });
  });

  test("ArrowUp moves back to the second action and Enter executes that highlighted row", () => {
    const { harness: h, app } = openPalette();
    app.press("down");
    app.press("down");
    app.press("up");
    app.press("enter");
    expect(h.calls).toContainEqual(["setModal", { kind: "connect" }]);
    expect(h.state.modal).toEqual({ kind: "connect" });
  });

  test("typing filters and changing the query resets the highlight to the first match", () => {
    const { harness: h, app } = openPalette();
    app.type("switch view");
    expect(screenText(app)).toContain("Switch view: Usage");
    app.press("down");
    app.type(" usage");
    app.press("enter");
    expect(h.calls).toContainEqual(["setActiveView", "usage"]);
    expect(h.state.activeView).toBe("usage");
  });

  test("Escape and Ctrl+K close the palette", () => {
    const escaped = openPalette();
    escaped.app.press("escape");
    expect(escaped.harness.state.modal).toEqual({ kind: "none" });

    const chorded = openPalette();
    chorded.app.press("ctrl+k");
    expect(chorded.harness.state.modal).toEqual({ kind: "none" });
  });

  test("mouse click executes the clicked row rather than the highlighted row", () => {
    const { harness: h, app } = openPalette();
    app.press("down");
    const point = app.find("Open connect");
    expect(point).not.toBeNull();
    app.click(point!.x + 2, point!.y);
    expect(h.calls).toContainEqual(["setModal", { kind: "connect" }]);
    expect(h.state.modal).toEqual({ kind: "connect" });
  });

  test("the elevated dialog surface clears transcript cells inside the frame", () => {
    const h = harness({
      messages: [{
        id: "long",
        role: "assistant",
        text: "TRANSCRIPT_BLEED ".repeat(20),
      }],
    });
    const { app } = openPalette(h);
    const insideBlank = app.cell(82, 7);
    expect(insideBlank.text).toBe(" ");
    expect(screenText(app)).toContain("Command Palette");
  });
});
