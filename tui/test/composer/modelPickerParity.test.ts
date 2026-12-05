import { describe, expect, test } from "bun:test";
import { createTestApp, text, type Frame } from "tui";
import { renderComposerControlsBar } from "../../src/composer/controlsBar.ts";
import type { ComposerModelPickerOption } from "../../src/composer/modelPicker.ts";
import { createHarness, type UiHarness } from "../ui/testUtils.ts";

const MODELS: readonly ComposerModelPickerOption[] = [
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-sonnet-4",
    label: "Sonnet 4",
    contextWindow: 200000,
    capabilityBadges: ["reasoning"],
    supportsReasoningEffort: true,
  },
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-opus-4",
    label: "Opus 4",
    contextWindow: 1000000,
    capabilityBadges: ["reasoning"],
    isPinned: true,
  },
  {
    provider: "codex",
    providerLabel: "Codex / OpenAI",
    model: "gpt-5.4",
    label: "GPT-5.4",
    capabilityBadges: ["reasoning"],
  },
  {
    provider: "gemini",
    providerLabel: "Gemini",
    model: "gemini-3-pro",
    label: "Gemini 3 Pro",
    unavailableReason: "authentication required",
  },
];

function controlsHarness(): UiHarness {
  const harness = createHarness();
  harness.state = {
    ...harness.state,
    settings: {
      ...harness.state.settings,
      defaultProvider: "claude",
      defaultModel: "claude-sonnet-4",
      providerModels: MODELS,
    },
    composerControls: {
      provider: "claude",
      model: "claude-sonnet-4",
      effort: "medium",
      runtimeMode: "sandbox",
      interactionMode: "default",
    },
  };
  harness.actions.selectProviderModel = (provider, model) => {
    harness.calls.push(["selectProviderModel", provider, model]);
    harness.state = {
      ...harness.state,
      composerControls: { ...harness.state.composerControls!, provider, model },
    };
  };
  harness.actions.setEffort = (effort) => {
    harness.calls.push(["setEffort", effort]);
    harness.state = {
      ...harness.state,
      composerControls: { ...harness.state.composerControls!, effort },
    };
  };
  return harness;
}

function controlsApp(harness: UiHarness) {
  return createTestApp({
    columns: 104,
    rows: 24,
    mouse: true,
    view(frame) {
      textUnderneath(frame, 0, 3);
      renderComposerControlsBar(frame, { x: 0, y: 12, columns: 104, rows: 1 }, harness.state, harness.actions);
    },
  });
}

function textUnderneath(frame: Frame, x: number, y: number): void {
  for (let row = y; row < frame.rect.rows; row += 1) {
    text(frame, x, row, "x".repeat(Math.max(0, frame.rect.columns - x)));
  }
}

function openPicker(app: ReturnType<typeof controlsApp>): void {
  const point = app.find("[Sonnet 4 ▾]");
  expect(point).not.toBeNull();
  app.click(point!.x, point!.y);
}

describe("grouped searchable model picker parity", () => {
  test("opens as an opaque grouped surface with provider headers, active checkmark, badges, and search focus", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    expect(app.focused()).toBe("t3-composer-controls/picker");
    const screen = app.screen().join("\n");
    expect(screen).toContain("Provider / Model");
    expect(screen).toContain("Pinned");
    expect(screen).toContain("Claude");
    expect(screen).toContain("Codex / OpenAI");
    expect(screen).toContain("Gemini");
    expect(screen).toContain("✓ Sonnet 4");
    expect(screen).toContain("200k reasoning");
    expect(screen).toContain("unavailable");
    const rowInsidePicker = app.screen()[5] ?? "";
    expect(rowInsidePicker.slice(1, 55)).not.toContain("xxx");
  });

  test("live fuzzy search shows a match count and narrows across providers", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    app.type("gpt");
    const screen = app.screen().join("\n");
    expect(screen).toContain("1 / 4 models");
    expect(screen).toContain("GPT-5.4");
    expect(screen).not.toContain("Opus 4");
  });

  test("arrows skip group headers and Enter selects the highlighted model", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    app.press("up");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "claude", "claude-opus-4"]);
    expect(app.screen().join("\n")).not.toContain("Provider / Model");
  });

  test("left and right adjust effort inline for a reasoning-capable highlighted model", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    app.press("right");
    expect(harness.calls).toContainEqual(["setEffort", "high"]);
    app.press("left");
    expect(harness.calls).toContainEqual(["setEffort", "medium"]);
  });

  test("Escape restores focus toward the composer/pill and mouse click selects a row", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    expect(app.focused()).toBe("t3-composer-controls/picker");
    app.press("escape");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");
    openPicker(app);
    const row = app.find("GPT-5.4");
    expect(row).not.toBeNull();
    app.click(row!.x, row!.y);
    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5.4"]);
  });
});
