import { describe, expect, test } from "bun:test";
import {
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
      choices: [
        { id: "alpha", label: "Alpha", description: "ship the small patch" },
        { id: "beta", label: "Beta", description: "run the full migration" },
      ],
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

    expect(app.focused()).toBe("t3-user-input-choices/content");
    expect(screenText(app)).toContain("Choose a deployment direction");
    app.press("2");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-1", "Beta"]);
    expect(harness.state.pendingUserInput).toBeNull();
  });

  test("moves pending user-input choices with arrows and submits with Enter", () => {
    const harness = choiceInputHarness("input-2");
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["respondUserInput", "input-2", "Beta"]);
  });

  test("submits freeform pending user input", () => {
    const harness = createParityHarness({
      pendingUserInput: { id: "input-free", prompt: "What should happen next?" },
    });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(app.focused()).toBe("t3-user-input-field/field");
    app.type("ship it after green tests");
    app.press("enter");
    expect(harness.calls).toContainEqual([
      "respondUserInput",
      "input-free",
      "ship it after green tests",
    ]);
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
  tui: 14,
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
    expect(screenText(app)).toContain("Command palette");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Providers");
    expect(screenText(app)).not.toContain("Default model");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Threads");
    expect(screenText(app)).toMatch(/Default model\s+‹ gpt-5\.3 ›/);
  });

  test("switches the default model from Threads → Default model, not from Providers model rows", () => {
    const harness = createParityHarness({
      modal: { kind: "settings" },
      settings: {
        providerModels: [
          { provider: "openai", providerLabel: "OpenAI", instanceId: "openai", model: "gpt-5.3", label: "gpt-5.3" },
          { provider: "anthropic", providerLabel: "Anthropic", instanceId: "anthropic", model: "claude-sonnet-4.5", label: "claude-sonnet-4.5" },
        ],
      },
    });
    harness.actions.updateServerSettings = (patch) => {
      harness.calls.push(["updateServerSettings", patch]);
    };
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    navigateSettingsCategories(app, "providers");
    expect(screenText(app)).not.toContain("[Set default]");
    expect(screenText(app)).not.toContain("Default model");

    app.press("down");
    expect(screenText(app)).toContain("Settings / Threads");
    app.press("tab");
    expect(app.focused()).toBe("t3-settings-threads-rows/content");
    app.press("enter");

    expect(harness.calls).toContainEqual([
      "updateServerSettings",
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
