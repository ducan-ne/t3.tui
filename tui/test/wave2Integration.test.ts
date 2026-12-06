import { describe, expect, test } from "bun:test";
import { widthOf } from "tui";
import {
  clickDiffViewport,
  clickText,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./parity/harness.ts";

function installWave2Actions(harness: ReturnType<typeof createParityHarness>): void {
  harness.actions.toggleTerminalDrawer = () => {
    harness.setState((state) => ({ ...state, terminalDrawerVisible: !state.terminalDrawerVisible }));
  };
  harness.actions.setActiveView = (view) => {
    harness.setState((state) => ({ ...state, activeView: view }));
  };
  harness.actions.resizeSidebar = (columns) => {
    harness.setState((state) => ({ ...state, sidebarWidth: columns }));
  };
  harness.actions.resizeDiffDrawer = (columns) => {
    harness.setState((state) => ({ ...state, diffDrawerWidth: columns }));
  };
}

describe("Wave 2 integrated app shell", () => {
  test("renders native Rust markdown GFM tables and highlighted fenced code in the transcript", () => {
    const harness = createParityHarness();
    harness.setState((state) => ({
      ...state,
      messages: [{
        id: "markdown-wave2",
        role: "assistant",
        text: "| Feature | State |\n| --- | --- |\n| Native markdown | ✅ |\n\n```ts\nexport const wave2: boolean = true;\n```",
        createdAt: new Date("2025-01-01T12:00:00Z"),
      }],
    }));
    const app = mountParityApp(harness, { columns: 130, rows: 28 });
    const screen = screenText(app);
    expect(screen).toContain("Feature");
    expect(screen).toContain("Native markdown");
    expect(screen).toContain("export const wave2");
  });

  test("resizes the sidebar with Alt+arrow keys and exposes the interactive mouse splitter", () => {
    const harness = createParityHarness();
    installWave2Actions(harness);
    const initialWidth = harness.state.sidebarWidth ?? 28;
    const app = mountParityApp(harness, { columns: 130, rows: 28 });

    app.press("alt+right");
    expect(harness.state.sidebarWidth).toBe(initialWidth + 3);
    app.press("alt+left");
    expect(harness.state.sidebarWidth).toBe(initialWidth);

    app.click(28, 8);
    expect(screenText(app)).toContain("Projects & Threads");
  });

  test("renders composer controls, records prompt history, and supports /stash and /pop", () => {
    const harness = createParityHarness();
    installWave2Actions(harness);
    const app = mountParityApp(harness, { columns: 130, rows: 28 });

    expect(screenText(app)).toContain("gpt-5.3 ▾");
    expect(screenText(app)).not.toContain("medium");
    expect(screenText(app)).toContain("[↑ Send]");
    expect(screenText(app)).not.toContain("[effort:");
    expect(screenText(app)).not.toContain("[sandbox]");
    clickText(app, "Ask anything. @ files");
    app.type("remember this draft");
    app.press("enter");
    expect(harness.promptHistory.entries("thread-working").map((entry) => entry.prompt)).toContain("remember this draft");

    app.type("/stash stash me");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("");
    expect(harness.stashStore.list("thread-working").at(0)?.text).toBe("stash me");

    app.type("/pop");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("stash me");
    expect(screenText(app)).toContain("stash me");
  });

  test("opens the offline terminal drawer with Ctrl+J, shows the no-server state without echo, and adds tabs", () => {
    const harness = createParityHarness();
    installWave2Actions(harness);
    const app = mountParityApp(harness, { columns: 130, rows: 30 });

    app.press("ctrl+j");
    expect(harness.state.terminalDrawerVisible).toBe(true);
    expect(screenText(app)).toContain("ghostty-vt");
    expect(app.focused()).toBe("t3-terminal-drawer/viewport");

    expect(screenText(app)).toContain("offline (no server)");
    app.type("echo-wave2");
    expect(screenText(app)).not.toContain("echo-wave2");

    const rows = app.screen();
    const plusRow = rows.findLastIndex((line) => line.includes("[+]"));
    expect(plusRow).toBeGreaterThanOrEqual(0);
    const plusLine = rows[plusRow] ?? "";
    const plusIndex = plusLine.indexOf("[+]");
    expect(plusIndex).toBeGreaterThanOrEqual(0);
    app.click(widthOf(plusLine.slice(0, plusIndex)), plusRow);
    expect(screenText(app)).toContain("Terminal 2 offlin");

    app.press("ctrl+j");
    expect(harness.state.terminalDrawerVisible).toBe(false);
  });

  test("switches PRs, Issues, Usage, and Workflows workspace views and returns to Threads", () => {
    const harness = createParityHarness();
    installWave2Actions(harness);
    const app = mountParityApp(harness, { columns: 130, rows: 28 });

    clickText(app, "Ask anything. @ files");
    app.type("/prs");
    app.press("enter");
    expect(screenText(app)).toContain("Pull Requests");

    for (const [view, expected] of [
      ["issues", "Issues"],
      ["usage", "Usage"],
      ["workflows", "Workflows"],
    ] as const) {
      harness.actions.setActiveView?.(view);
      expect(screenText(app)).toContain(expected);
    }

    clickText(app, "[Back to Threads]");
    expect(harness.state.activeView).toBe("threads");
    expect(screenText(app)).toContain("Ask anything");
    expect(screenText(app)).not.toMatch(/[╭┌] Thread/);
  });

  test("shows Diff, Files, and Turns tabs in the integrated right panel", () => {
    const harness = createParityHarness({ diffDrawerVisible: true });
    installWave2Actions(harness);
    const app = mountParityApp(harness, { columns: 150, rows: 28 });

    // Tabs carry icons and [×] close buttons: only the active tab keeps its full "Label (count)" text.
    expect(screenText(app)).toContain("Diff (2)");
    expect(screenText(app)).toContain("File…");
    expect(screenText(app)).toContain("Turn…");
    expect(screenText(app)).toMatch(/Diff \(2\)×/);
    clickText(app, "File…");
    expect(screenText(app)).toContain("Files (2)");
    expect(screenText(app)).toContain("Changed (2)");
    clickText(app, "Turn…");
    expect(screenText(app)).toContain("Turns (0)");
    expect(screenText(app)).toContain("No checkpoints");
    clickText(app, "Diff…");
    clickDiffViewport(app);
    app.press("]");
    expect(screenText(app)).toContain("[2/2] lib/answer.py");
  });

  test("supports Ctrl+F transcript find and multi-select user input in the full shell", () => {
    const harness = createParityHarness();
    installWave2Actions(harness);
    const app = mountParityApp(harness, { columns: 130, rows: 30 });

    clickText(app, "I wired");
    app.press("ctrl+f");
    app.type("terminal");
    expect(screenText(app)).toContain("terminal");
    app.press("escape");

    harness.setState((state) => ({
      ...state,
      pendingUserInput: {
        id: "input-wave2",
        prompt: "Choose release steps",
        multiSelect: true,
        choices: [
          { id: "test", label: "Run tests" },
          { id: "deploy", label: "Deploy" },
        ],
      },
    }));

    const first = app.find("Run tests");
    expect(first).not.toBeNull();
    app.click(first!.x, first!.y);
    const second = app.find("Deploy");
    expect(second).not.toBeNull();
    app.click(second!.x, second!.y);
    app.press("enter");
    expect(harness.calls.some((call) => call[0] === "respondUserInput")).toBe(true);
  });
});
