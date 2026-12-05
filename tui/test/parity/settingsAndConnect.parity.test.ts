import { describe, expect, test } from "bun:test";
import {
  clickText,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

function openDisplay(columns = 120, rows = 30) {
  const harness = createParityHarness({ modal: { kind: "settings" }, sidebarWidth: 30 });
  const app = mountParityApp(harness, { columns, rows });
  app.press("right");
  app.press("right");
  return { harness, app };
}

describe("settings and connection parity", () => {
  test("navigates to Display and shows polarity, diff layout, resize, and terminal controls", () => {
    const { app } = openDisplay();
    const screen = screenText(app);
    for (const expected of [
      "Diff layout: unified",
      "Theme Polarity: system",
      "Unified diff",
      "Split diff",
      "- Sidebar width (now 30)",
      "+ Sidebar width (now 30)",
      "Show terminal drawer",
    ]) {
      expect(screen).toContain(expected);
    }
  });

  test("keeps unified-to-split diff keyboard navigation intact with Theme Polarity present", () => {
    const { harness, app } = openDisplay();
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-diff-layout/content");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.state.settings.diffLayout).toBe("split");
  });

  test("keeps sidebar resize and terminal drawer controls reachable after the diff rows", () => {
    const { harness, app } = openDisplay();
    harness.actions.resizeSidebar = (columns) => {
      harness.calls.push(["resizeSidebar", columns]);
      harness.setState((current) => ({ ...current, sidebarWidth: columns }));
    };
    harness.actions.toggleTerminalDrawer = () => {
      harness.calls.push(["toggleTerminalDrawer"]);
      harness.setState((current) => ({ ...current, terminalDrawerVisible: current.terminalDrawerVisible !== true }));
    };

    app.press("tab");
    app.press("down");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["resizeSidebar", 27]);
    expect(harness.state.sidebarWidth).toBe(27);

    clickText(app, "Show terminal drawer");
    expect(harness.calls).toContainEqual(["toggleTerminalDrawer"]);
    expect(harness.state.terminalDrawerVisible).toBe(true);
  });

  test("invokes reconnect from Settings connection actions and from the connect dialog", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-connection-actions/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["reconnect"]);

    const connectHarness = createParityHarness({
      modal: { kind: "connect" },
      connection: {
        phase: "error",
        serverOrigin: "http://broken-t3:3773",
        errorMessage: "websocket socket failed",
      },
    });
    const connectApp = mountParityApp(connectHarness, { columns: 120, rows: 30 });
    expect(screenText(connectApp)).toContain("Phase: error");
    expect(screenText(connectApp)).toContain("websocket socket failed");
    expect(connectApp.focused()).toBe("t3-connect-actions/content");
    connectApp.press("enter");
    expect(connectHarness.calls).toContainEqual(["reconnect"]);
    expect(connectHarness.state.connection.phase).toBe("connecting");
  });
});
