import { afterEach, describe, expect, test } from "bun:test";
import { setActiveTerminalPolarity } from "../../src/platform/terminalTheme.ts";
import {
  clickText,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

function openSettingsCategory(category: "Appearance" | "Diffs" | "Environments", columns = 120, rows = 30) {
  const harness = createParityHarness({ modal: { kind: "settings" }, sidebarWidth: 30 });
  const app = mountParityApp(harness, { columns, rows });
  clickText(app, category);
  return { harness, app };
}

afterEach(() => setActiveTerminalPolarity(null));

describe("settings and connection parity", () => {
  test("navigates to Appearance and Diffs showing polarity and diff layout without legacy resize controls", () => {
    const { app } = openSettingsCategory("Appearance");
    const appearanceScreen = screenText(app);
    for (const expected of ["Settings / Appearance", "Theme Polarity", "‹ System ›", "Chat Width"]) {
      expect(appearanceScreen).toContain(expected);
    }
    for (const legacy of ["Sidebar width", "Show terminal drawer", "Unified diff"]) {
      expect(appearanceScreen).not.toContain(legacy);
    }

    clickText(app, "Diffs");
    const diffsScreen = screenText(app);
    for (const expected of ["Settings / Diffs", "Diff Layout", "‹ Stacked ›"]) {
      expect(diffsScreen).toContain(expected);
    }
  });

  test("keeps unified-to-split diff keyboard navigation intact in the Diffs category", () => {
    const { harness, app } = openSettingsCategory("Diffs");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-diff-layout/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.state.settings.diffLayout).toBe("split");
  });

  test("changes Appearance preferences through clickable choice controls and cycles theme polarity", () => {
    const { harness, app } = openSettingsCategory("Appearance");
    harness.actions.setTuiThemePolarity = (polarity) => {
      harness.calls.push(["setTuiThemePolarity", polarity]);
    };
    harness.actions.updateClientSettings = (patch) => {
      harness.calls.push(["updateClientSettings", patch]);
    };
    const polarity = app.find("‹ System ›");
    expect(polarity).not.toBeNull();
    app.click(polarity!.x + 3, polarity!.y);
    expect(harness.calls).toContainEqual(["setTuiThemePolarity", "light"]);

    const width = app.find("‹ Comfortable ›");
    expect(width).not.toBeNull();
    app.click(width!.x + 3, width!.y);
    expect(harness.calls.some(([name, patch]) => name === "updateClientSettings" && (patch as { chatWidth?: string }).chatWidth === "wide")).toBe(true);
    expect(harness.calls.some(([name]) => name === "resizeSidebar" || name === "toggleTerminalDrawer")).toBe(false);
  });

  test("invokes reconnect from Settings Environments actions and from the connect dialog", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    clickText(app, "Environments");
    clickText(app, "Reconnect now");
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
