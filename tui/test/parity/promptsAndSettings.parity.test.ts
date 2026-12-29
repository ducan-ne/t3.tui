import { describe, expect, test } from "bun:test";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import {
  clickComposer,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

function approvalHarness(id = "approval-1") {
  return createParityHarness({
    pendingApproval: {
      id,
      title: "Run command",
      description: "Allow the parity test command?",
      command: "bun test tui/test/parity",
      options: [
        { id: "approve", label: "Approve" },
        { id: "deny", label: "Deny" },
      ],
    },
  });
}

function choiceInputHarness(id = "input-1") {
  return createParityHarness({
    pendingUserInput: {
      id,
      prompt: "Choose a deployment direction",
      questions: [{ id: "q", question: "Choose a deployment direction", options: [
        { id: "alpha", label: "Alpha", description: "ship the small patch" },
        { id: "beta", label: "Beta", description: "run the full migration" },
      ] }],
    },
  });
}

describe("pending approval and user-input prompt parity", () => {
  test("submits approval options through number hotkeys", () => {
    const harness = approvalHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(app.focused()).toBe("t3-approval/content");
    expect(screenText(app)).toContain("Approval required");
    expect(screenText(app)).toContain("bun test tui/test/parity");
    app.press("2");

    expect(harness.calls).toContainEqual(["respondApproval", "approval-1", "deny"]);
    expect(harness.state.pendingApproval).toBeNull();
  });

  test("moves approval options with arrow keys and submits with Enter", () => {
    const harness = approvalHarness("approval-2");
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("right");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondApproval", "approval-2", "deny"]);

    const approveHarness = approvalHarness("approval-3");
    const approveApp = mountParityApp(approveHarness, { columns: 120, rows: 30 });
    approveApp.press("enter");
    expect(approveHarness.calls).toContainEqual(["respondApproval", "approval-3", "approve"]);
  });

  test("submits a pending user-input choice through its number hotkey", () => {
    const harness = choiceInputHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(app.focused()).toBe("t3-user-input/content");
    expect(screenText(app)).toContain("Choose a deployment direction");
    app.press("2");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-1", { q: "Beta" }]);
    expect(harness.state.pendingUserInput).toBeNull();
  });

  test("moves pending user-input choices with arrows and submits with Enter", () => {
    const harness = choiceInputHarness("input-2");
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-2", { q: "Beta" }]);
  });

  test("submits freeform pending user input typed in the composer", () => {
    const harness = createParityHarness({
      pendingUserInput: { id: "input-free", prompt: "What should happen next?", questions: [{ id: "q", question: "What should happen next?" }] },
    });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    // The composer is the answer field, and Enter in it submits the last question.
    clickComposer(app);
    app.type("ship it after green tests");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-free", { q: "ship it after green tests" }]);
    expect(harness.state.pendingUserInput).toBeNull();
  });
});

const SETTINGS_CATEGORY_INDEX = {
  general: 0,
  appearance: 1,
  chat: 2,
  diffs: 3,
  keybindings: 4,
  providers: 5,
  threads: 6,
  projects: 7,
  "source-control": 8,
  worktrees: 9,
  environments: 10,
  maintenance: 11,
  labs: 12,
  about: 13,
  archived: 14,
  tui: 15,
} as const;

function navigateSettingsCategories(
  app: ReturnType<typeof mountParityApp>,
  category: keyof typeof SETTINGS_CATEGORY_INDEX,
): void {
  for (let count = 0; count < SETTINGS_CATEGORY_INDEX[category]; count++) app.press("down");
}

describe("settings and connection dialog parity", () => {
  test("opens Settings with Ctrl+, and navigates the grouped settings sidebar", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("ctrl+,");
    expect(harness.state.modal.kind).toBe("settings");
    expect(app.focused()).toBe("t3-settings-tabs/list");
    expect(screenText(app)).toContain("Settings / General");
    expect(screenText(app)).toContain("In-app notifications");
    expect(screenText(app)).toContain("Thread notifications");

    app.press("down");
    expect(screenText(app)).toContain("Settings / Appearance");
    expect(screenText(app)).toContain("Chat width");
    expect(screenText(app)).not.toContain("Theme Polarity");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Chat");
    expect(screenText(app)).toContain("Send shortcut");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Diffs & pull requests");
    expect(screenText(app)).toContain("Diff layout");
    expect(screenText(app)).toContain("‹ Stacked ›");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Keybindings");
    expect(screenText(app)).toContain("Command Palette");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Providers");
    expect(screenText(app)).not.toContain("Default model");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Threads");
    // No environment has sent its settings yet, so server rows are read-only and say why, as on web.
    expect(screenText(app)).toMatch(/Model\s+gpt-5\.3/);
    expect(screenText(app)).toContain("Reconnect the selected environment to change this setting.");
  });

  test("switches the default model from Threads → Default model, not from Providers model rows", () => {
    const serverConfig = {
      environment: { label: "Local", serverVersion: "3.0.0", capabilities: {}, platform: { os: "darwin", arch: "arm64", machine: "laptop" } },
      settings: DEFAULT_SERVER_SETTINGS,
      keybindings: [],
      issues: [],
      providers: [],
    } as unknown as ServerConfig;
    const harness = createParityHarness({
      modal: { kind: "settings" },
      serverConfig,
      environments: [{ environmentId: "env", label: "Local", phase: "connected", serverConfig, settingsWriteAllowed: true }],
      settings: {
        providerModels: [
          { provider: "openai", providerLabel: "OpenAI", instanceId: "openai", model: "gpt-5.3", label: "gpt-5.3" },
          { provider: "anthropic", providerLabel: "Anthropic", instanceId: "anthropic", model: "claude-sonnet-4.5", label: "claude-sonnet-4.5" },
        ],
      },
    });
    harness.actions.updateScopedSettings = (patch) => {
      harness.calls.push(["updateScopedSettings", patch]);
      return Promise.resolve();
    };
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    navigateSettingsCategories(app, "providers");
    expect(screenText(app)).not.toContain("[Set default]");
    expect(screenText(app)).not.toContain("Default model");

    app.press("down");
    expect(screenText(app)).toContain("Settings / Threads");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-threads-rows/content");
    // The scope picker's Project and Environment rows open the page, then New projects' two rows.
    for (let row = 0; row < 4; row++) app.press("down");
    app.press("enter");

    expect(harness.calls).toContainEqual([
      "updateScopedSettings",
      { defaultModelSelection: { instanceId: "anthropic", model: "claude-sonnet-4.5" } },
    ]);
    expect(harness.calls.some((call) => call[0] === "selectModel")).toBe(false);
  });

  test("toggles diff layout unified to split from the Diffs & pull requests category", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    navigateSettingsCategories(app, "diffs");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-diffs-rows/content");
    app.press("enter");

    expect(harness.calls).toContainEqual(["updateDiffLayout", "split"]);
    expect(harness.state.settings.diffLayout).toBe("split");
  });

  test("invokes the reconnect action from the Environments settings category", () => {
    const harness = createParityHarness({ modal: { kind: "settings" } });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    navigateSettingsCategories(app, "environments");
    expect(screenText(app)).toContain("Status");
    expect(screenText(app)).toContain("http://127.0.0.1:3773");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-environments-rows/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["reconnect"]);
    expect(harness.state.connection.phase).toBe("connecting");
  });

  test("opens Settings with the exact /settings slash command and closes it with Esc", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("/settings");
    app.press("enter");
    expect(harness.state.modal.kind).toBe("settings");
    app.press("escape");
    expect(harness.state.modal.kind).toBe("none");
    expect(app.focused()).toBe("t3-composer/field");
  });

  test("shows connect dialog status and triggers reconnect", () => {
    const harness = createParityHarness({
      modal: { kind: "connect" },
      connection: {
        phase: "error",
        serverOrigin: "http://broken-t3:3773",
        errorMessage: "websocket socket failed",
      },
    });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(screenText(app)).toContain("Phase: error");
    expect(screenText(app)).toContain("websocket socket failed");
    expect(app.focused()).toBe("t3-connect-actions/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["reconnect"]);
    expect(harness.state.connection.phase).toBe("connecting");
  });
});
