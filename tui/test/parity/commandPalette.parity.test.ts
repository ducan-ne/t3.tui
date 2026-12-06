import { describe, expect, test } from "bun:test";
import {
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

function openPalette(app: ReturnType<typeof mountParityApp>): void {
  app.press("ctrl+k");
  expect(app.focused()).toBe("t3-command-palette-input/field");
}

describe("command palette behavior parity", () => {
  test("opens with Ctrl+K, lists commands/projects/threads, and Esc returns focus to the composer", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    openPalette(app);
    expect(harness.state.modal.kind).toBe("command-palette");
    const screen = screenText(app);
    expect(screen).toContain("Command Palette");
    expect(screen).toContain("Open settings");
    expect(screen).toContain("Hide sidebar");
    expect(screen).toContain("Show diff drawer");
    expect(screen).toContain("Recent threads");
    expect(screen).toContain("Switch to thread: Landing page copy");

    // Projects are grouped after Recent threads, below the visible window; a query surfaces them.
    app.type("project: website");
    expect(screenText(app)).toContain("Switch to project: website");

    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    expect(app.focused()).toBe("t3-composer/field");
  });

  test("filters and executes the sidebar toggle action", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    openPalette(app);
    app.type("sidebar");
    expect(screenText(app)).toContain("Hide sidebar");
    expect(screenText(app)).not.toContain("Open settings");
    app.press("enter");

    expect(harness.state.sidebarVisible).toBe(false);
    expect(harness.state.modal.kind).toBe("none");
    expect(harness.calls).toContainEqual(["toggleSidebar"]);
    expect(screenText(app)).not.toContain("Projects & Threads");
  });

  test("filters and executes the diff drawer toggle action", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 140, rows: 28 });

    openPalette(app);
    app.type("diff drawer");
    app.press("enter");

    expect(harness.state.diffDrawerVisible).toBe(true);
    expect(harness.state.modal.kind).toBe("none");
    expect(harness.calls).toContainEqual(["toggleDiffDrawer"]);
    expect(screenText(app)).toContain("src/example.ts");
  });

  test("executes Open settings without closing into the none modal first", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    openPalette(app);
    app.type("open settings");
    app.press("enter");

    expect(harness.state.modal.kind).toBe("settings");
    expect(screenText(app)).toContain("Settings");
    expect(screenText(app)).toContain("Search");
  });

  test("executes project and thread switch actions", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    openPalette(app);
    app.type("project: website");
    app.press("enter");
    expect(harness.state.activeProjectId).toBe("project-web");
    expect(harness.state.activeThreadId).toBeNull();

    app.press("ctrl+k");
    app.type("landing page copy");
    app.press("enter");
    expect(harness.state.activeProjectId).toBe("project-web");
    expect(harness.state.activeThreadId).toBe("thread-settled");
    expect(harness.calls).toContainEqual(["selectProject", "project-web"]);
    expect(harness.calls).toContainEqual(["selectThread", "thread-settled"]);
  });

  test("executes the reconnect action", () => {
    const harness = createParityHarness({
      connection: { phase: "error", errorMessage: "socket failed" },
    });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    openPalette(app);
    app.type("reconnect");
    app.press("enter");

    expect(harness.calls).toContainEqual(["reconnect"]);
    expect(harness.state.connection.phase).toBe("connecting");
    expect(harness.state.modal.kind).toBe("none");
  });

  // Bug repro for the coordinator: the dialog trap swallows the second Ctrl+K, so the global
  // toggle in createGlobalKeyHandler never runs while the palette is open.
  test("Ctrl+K toggles the palette closed while it has focus", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    openPalette(app);
    app.press("ctrl+k");
    expect(harness.state.modal.kind).toBe("none");
  });

  // Bug repro for the coordinator: buildCommandPaletteActions has no dedicated Open connect action.
  // Typing "connect" currently ranks "Open settings" first because its detail contains "connection".
  test("executes a dedicated Open connection action", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    openPalette(app);
    app.type("open connect");
    app.press("enter");
    expect(harness.state.modal.kind).toBe("connect");
  });

  test("renders command palette as a floating overlay keeping underlying header and sidebar visible", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    openPalette(app);
    const rendered = app.screen().join("\n");
    expect(rendered).toContain("Command Palette");
    expect(rendered).toContain("Projects & Threads");
    expect(rendered).toContain("t3.tui");
  });
});
