import { describe, expect, test } from "bun:test";
import { text as drawText } from "tui";
import { createIntegratedRenderOptions } from "../../src/app.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

describe("T3 shell responsive layout", () => {
  test("lays out sidebar, thread, and diff panes at wide sizes and adapts on resize", () => {
    const harness = createHarness({ diffDrawerVisible: true });
    const app = createUiTestApp(harness, { columns: 140, rows: 35 });

    const screen = screenText(app);
    expect(screen).toContain("Projects & Threads");
    expect(screen).toContain("Ask");
    expect(screen).toContain("Diff");
    const sidebar = app.find("Projects & Threads");
    const thread = app.find("Ask");
    const diff = app.find("Diff");
    expect(sidebar).not.toBeNull();
    expect(thread).not.toBeNull();
    expect(diff).not.toBeNull();
    expect(sidebar!.x).toBeLessThan(thread!.x);
    expect(thread!.x).toBeLessThan(diff!.x);
    expect(screen).toContain("src/ui/index.ts");
    expect(screen).toContain("+new line");

    app.resize(100, 30);
    expect(screenText(app)).toContain("Diff");

    app.resize(55, 20);
    expect(screenText(app)).toContain("Projects & Threads");

    app.resize(140, 35);
    expect(screenText(app)).toContain("Projects & Threads");
    expect(screenText(app)).toContain("╭ Diff");
  });

  test("lays out the standard two-pane sidebar and thread shell", () => {
    const harness = createHarness({ diffDrawerVisible: false });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    expect(screenText(app)).toContain("Projects & Threads");
    expect(screenText(app)).toContain("Ask");
    expect(screenText(app)).not.toContain("╭ Diff");
    const sidebar = app.find("Projects & Threads");
    const thread = app.find("Ask");
    expect(sidebar).not.toBeNull();
    expect(thread).not.toBeNull();
    expect(sidebar!.x).toBeLessThan(thread!.x);
  });

  test("can hide the sidebar completely at narrow widths", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 55, rows: 20 });
    expect(screenText(app)).not.toContain("Projects & Threads");
    expect(screenText(app)).toContain("Ask");
  });

  test("the main thread view is an untitled borderless canvas with no header row", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 100, rows: 30 });
    const screen = screenText(app);
    expect(screen).not.toMatch(/[╭┌] Thread/);
    expect(screen).not.toContain("settled");
    const rows = app.screen();
    // Row 0 is the top bar; the first thread row is already transcript content, not a header.
    expect(rows[1] ?? "").toContain("Please implement the shell.");
    expect(rows[2] ?? "").not.toContain("─────");
  });
});

describe("projects and threads sidebar", () => {
  test("selects threads by mouse, creates threads with n, and filters with /", () => {
    const harness = createHarness();
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });

    const target = app.find("Fix diff renderer");
    expect(target).not.toBeNull();
    app.click(target!.x, target!.y);
    expect(harness.state.activeProjectId).toBe("p1");
    expect(harness.state.activeThreadId).toBe("t2");
    expect(app.focused()).toBe("t3-sidebar-list/content");

    app.press("n");
    expect(harness.calls).toContainEqual(["createThread", "p1"]);

    app.press("/");
    expect(app.focused()).toBe("t3-sidebar-filter/field");
    app.type("landing");
    const sidebarRows = app.screen().slice(3, 9).map((row) => row.slice(0, 25)).join("\n");
    expect(sidebarRows).toContain("Landing page copy");
    expect(sidebarRows).not.toContain("Implement TUI shell");
    expect(sidebarRows).not.toContain("Fix diff renderer");

    const landing = app.find("Landing page copy");
    expect(landing).not.toBeNull();
    app.click(landing!.x, landing!.y);
    expect(harness.state.activeProjectId).toBe("p2");
    expect(harness.state.activeThreadId).toBe("t3");
  });

  test("selects the first filtered thread with Enter from the filter input", () => {
    const harness = createHarness();
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    app.click(3, 4);
    app.press("/");
    app.type("landing");
    app.press("enter");
    expect(harness.state.activeProjectId).toBe("p2");
    expect(harness.state.activeThreadId).toBe("t3");
    expect(app.focused()).toBe("t3-sidebar-list/content");
  });

  test("supports keyboard navigation and Enter selection", () => {
    const harness = createHarness({ activeThreadId: "t1" });
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    app.click(3, 5);
    expect(app.focused()).toBe("t3-sidebar-list/content");
    app.press("down");
    app.press("enter");
    expect(harness.state.activeThreadId).toBe("t2");
  });
});

describe("thread transcript and tool cards", () => {
  test("renders markdown and expands a collapsed tool card on click", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    const before = screenText(app);
    expect(before).toContain("Result");
    expect(before).toContain("renderT3App");
    expect(before).toContain("Read file");
    expect(before).not.toContain("first detail line");

    const card = app.find("Read file");
    expect(card).not.toBeNull();
    app.click(card!.x, card!.y);
    expect(harness.calls).toContainEqual(["toggleToolCard", "tool-1"]);
    const after = screenText(app);
    expect(after).toContain("first detail line");
    expect(after).toContain("second detail line");
  });

  test("toggles the selected tool card with keyboard focus and Enter", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(app.focused()).toBe("composer/field");
    app.press("tab");
    expect(app.focused()).toBe("transcript/viewport");
    app.press("tab");
    expect(app.focused()).toBe("t3-tool-cards/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["toggleToolCard", "tool-1"]);
  });

  test("copies the selected tool block with c", () => {
    const harness = createHarness({ sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    app.press("tab");
    app.press("tab");
    expect(app.focused()).toBe("t3-tool-cards/content");
    app.press("c");
    expect(app.copied()).toContain("first detail line\nsecond detail line");
  });

  test("uses an injected syntax highlighter for fenced markdown code", () => {
    const harness = createHarness({
      sidebarVisible: false,
      messages: [
        { id: "code-message", role: "assistant", text: "```ts\nconst answer = 42;\n```" },
      ],
    });
    const calls: string[] = [];
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 26,
      renderOptions: {
        highlighter: {
          highlightCodeToLines(code, lang) {
            calls.push(`${lang}:${code}`);
            return code.split("\n").map((line) => [{ text: `H:${line}`, style: 0 }]);
          },
        },
      },
    });
    expect(calls).toContain("ts:const answer = 42;");
    expect(screenText(app)).toContain("H:const answer = 42;");
  });

  test("copies a fenced code block from the transcript copy action", () => {
    const harness = createHarness({
      sidebarVisible: false,
      messages: [{ id: "code", role: "assistant", text: "```ts\nconst answer = 42;\n```" }],
    });
    const integrated = createIntegratedRenderOptions();
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 26,
      renderOptions: {
        highlighter: integrated.highlighter,
        renderMarkdownLines: integrated.renderMarkdownLines,
      },
    });
    const copy = app.find("[copy]");
    expect(copy).not.toBeNull();
    app.click(copy!.x, copy!.y);
    expect(app.copied()).toContain("const answer = 42;");
  });

  test("accepts injected markdown and composer renderers", () => {
    const harness = createHarness({ sidebarVisible: false });
    let markdownCalls = 0;
    const app = createUiTestApp(harness, {
      columns: 100,
      rows: 26,
      renderOptions: {
        renderMarkdownLines: () => {
          markdownCalls++;
          return [[{ text: "CUSTOM MARKDOWN HOOK", style: 0 }]];
        },
        renderComposer: (frame, rect) => {
          drawText(frame, rect.x, rect.y, "CUSTOM COMPOSER HOOK", 0, rect);
        },
        composerRows: 1,
      },
    });
    const screen = screenText(app);
    expect(markdownCalls).toBeGreaterThan(0);
    expect(screen).toContain("CUSTOM MARKDOWN HOOK");
    expect(screen).toContain("CUSTOM COMPOSER HOOK");
  });
});

describe("pending approval and user input prompts", () => {
  test("submits approval options through number hotkeys", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingApproval: {
        id: "approval-1",
        title: "Run command",
        description: "Allow the test command?",
        command: "bun test",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(screenText(app)).toContain("Approval required");
    expect(screenText(app)).toContain("bun test");
    expect(app.focused()).toBe("t3-approval/content");
    app.press("2");
    expect(harness.calls).toContainEqual(["respondApproval", "approval-1", "deny"]);
    expect(harness.state.pendingApproval).toBeNull();
  });

  test("moves approval options with arrows and submits with Enter", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingApproval: {
        id: "approval-2",
        title: "Run command",
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    app.press("right");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondApproval", "approval-2", "deny"]);
  });

  test("submits a pending user-input choice", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "input-1",
        prompt: "Choose a direction",
        questions: [{ id: "q", question: "Choose a direction", options: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
        ] }],
      },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(app.focused()).toBe("t3-user-input/content");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-1", { q: "Beta" }]);
  });

  test("submits a pending user-input choice through its number hotkey", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: {
        id: "input-hotkey",
        prompt: "Choose a direction",
        questions: [{ id: "q", question: "Choose a direction", options: [
          { id: "alpha", label: "Alpha" },
          { id: "beta", label: "Beta" },
        ] }],
      },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    app.press("2");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-hotkey", { q: "Beta" }]);
  });

  test("submits freeform pending user input typed in the composer", () => {
    const harness = createHarness({
      sidebarVisible: false,
      pendingUserInput: { id: "input-2", prompt: "What should happen next?", questions: [{ id: "q", question: "What should happen next?" }] },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    // The answer is typed in the composer, whose own submit is the question's Submit.
    const composer = app.find("Ask anything...");
    app.click(composer!.x, composer!.y);
    app.type("ship it");
    app.click(app.find("[Submit]")!.x, app.find("[Submit]")!.y);
    expect(harness.calls).toContainEqual(["respondUserInput", "input-2", { q: "ship it" }]);
  });
});

describe("command palette, settings, connect, and diff overlays", () => {
  test("filters and executes command palette actions, then closes settings with Esc", () => {
    const harness = createHarness({ modal: { kind: "command-palette" } });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(screenText(app)).toContain("Command Palette");
    expect(app.focused()).toBe("t3-command-palette-input/field");
    app.type("settings");
    app.press("enter");
    expect(harness.state.modal.kind).toBe("settings");
    expect(screenText(app)).toContain("Settings");
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
  });

  test("changes settings tabs, and Providers never selects a model", () => {
    const harness = createHarness({ modal: { kind: "settings" } });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(app.focused()).toBe("t3-settings-tabs/list");
    // Wave 9 parity: 15 categories in 5 groups; Providers is the 6th category (after General, Appearance, Chat, Diffs, Keybindings).
    const initial = screenText(app);
    for (const group of ["Agents", "Code", "Connections"]) expect(initial).toContain(group);
    for (const label of ["General", "Appearance", "Chat", "Diffs & pull requests", "Keybindings", "Providers", "Threads", "Projects", "Source control & issues", "Worktrees", "Environments", "Maintenance", "Labs", "About"]) {
      expect(initial).toContain(label);
    }
    expect(initial).toContain("/ Search");
    expect(initial).not.toContain("Scope: device + env");
    for (let index = 0; index < 5; index += 1) app.press("down");
    expect(screenText(app)).toContain("Settings / Providers");
    // As web's page, Providers edits a connected environment's instances; with none it says so.
    expect(screenText(app)).toContain("Connect an environment to set up its providers.");
    app.press("right");
    expect(app.focused()).toBe("t3-settings-model-list/content");
    expect(screenText(app)).not.toContain("Set default");
    app.press("down");
    app.press("enter");
    expect(harness.calls).not.toContainEqual(["selectModel", "claude-sonnet"]);
    expect(harness.state.settings.defaultModel).toBe("gpt-5");
  });

  test("toggles diff layout from the Diffs settings category", () => {
    const harness = createHarness({ modal: { kind: "settings" } });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    for (let index = 0; index < 3; index += 1) app.press("down");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    expect(screenText(app)).toContain("Diff layout");
    const layout = app.find("‹ Stacked ›");
    expect(layout).not.toBeNull();
    app.click(layout!.x + 3, layout!.y);
    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
  });

  test("shows connection details and invokes reconnect", () => {
    const harness = createHarness({
      modal: { kind: "connect" },
      connection: { phase: "error", serverOrigin: "http://broken", errorMessage: "socket failed" },
    });
    const app = createUiTestApp(harness, { columns: 100, rows: 26 });
    expect(screenText(app)).toContain("socket failed");
    app.press("enter");
    expect(harness.calls).toContainEqual(["reconnect"]);
  });

  test("renders the built-in diff fallback and honors an injected diff renderer", () => {
    const harness = createHarness({ diffDrawerVisible: true, sidebarVisible: false });
    const app = createUiTestApp(harness, { columns: 130, rows: 30 });
    expect(screenText(app)).toContain("src/ui/index.ts");
    expect(screenText(app)).toContain("+new line");

    let diffCalls = 0;
    const custom = createUiTestApp(harness, {
      columns: 130,
      rows: 30,
      renderOptions: {
        renderDiff: (frame, rect) => {
          diffCalls++;
          drawText(frame, rect.x, rect.y, "CUSTOM DIFF HOOK", 0, rect);
        },
      },
    });
    expect(diffCalls).toBeGreaterThan(0);
    expect(screenText(custom)).toContain("CUSTOM DIFF HOOK");
  });

  test("thread-operation cancellation uses the dedicated action once and falls back only when absent", () => {
    const modal = {
      kind: "confirm-thread-operation" as const,
      operation: "unpin" as const,
      threadId: "t1",
      title: "Unpin thread",
      message: "Unpin thread?",
    };
    const withCancel = createHarness({ modal });
    withCancel.actions.cancelThreadOperation = () => {
      withCancel.calls.push(["cancelThreadOperation"]);
    };
    const appWithCancel = createUiTestApp(withCancel, { columns: 90, rows: 24 });
    appWithCancel.press("escape");
    expect(withCancel.calls).toEqual([["cancelThreadOperation"]]);

    const withoutCancel = createHarness({ modal });
    const appWithoutCancel = createUiTestApp(withoutCancel, { columns: 90, rows: 24 });
    appWithoutCancel.press("escape");
    expect(withoutCancel.calls).toContainEqual(["setModal", { kind: "none" }]);
  });

  test("renders diff modal for a requested file and Escape closes it", () => {
    const harness = createHarness({ modal: { kind: "diff", filePath: "src/ui/index.ts" } });
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    expect(screenText(app)).toContain("Diff — src/ui/index.ts");
    expect(screenText(app)).toContain("+new line");
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
  });
});
