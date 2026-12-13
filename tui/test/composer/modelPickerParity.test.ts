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
      runtimeMode: "auto",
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

function controlsApp(harness: UiHarness, barY = 16, webComposer = false) {
  return createTestApp({
    columns: 104,
    rows: 24,
    mouse: true,
    view(frame) {
      textUnderneath(frame, 0, 3);
      renderComposerControlsBar(frame, { x: 0, y: barY, columns: 104, rows: 1 }, harness.state, harness.actions, {
        ...(webComposer ? { webComposer: true } : {}),
      });
    },
  });
}

function textUnderneath(frame: Frame, x: number, y: number): void {
  for (let row = y; row < frame.rect.rows; row += 1) {
    text(frame, x, row, "x".repeat(Math.max(0, frame.rect.columns - x)));
  }
}

function openPicker(app: ReturnType<typeof controlsApp>): void {
  const point = app.find("Sonnet 4");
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
    // Web has no title row, and the picker opens on Favorites when any favorite is pickable.
    expect(screen).not.toContain("Provider / Model");
    expect(screen).not.toMatch(/\d+ \/ \d+ models/);
    expect(screen).toContain("Favorites");
    expect(screen).toContain("Claude");
    expect(screen).toContain("Codex / OpenAI");
    expect(screen).toContain("Gemini");
    // Web's row order is icon, model name, selected check, then compact inline badges.
    expect(screen).toMatch(/\S\s+Sonnet 4 ✓/);
    expect(screen).not.toContain("200k reasoning");
    expect(screen).toContain("Unavailable");
    const rowInsidePicker = app.screen()[5] ?? "";
    expect(rowInsidePicker.slice(1, 55)).not.toContain("xxx");
  });

  test("setup-provider snapshots keep their rail entry but never offer model rows", () => {
    const harness = controlsHarness();
    harness.state = {
      ...harness.state,
      settings: {
        ...harness.state.settings,
        providerModels: [
          ...MODELS,
          {
            provider: "fx",
            providerLabel: "fx",
            model: "fx-alpha",
            label: "fx Alpha",
            pickerReady: false,
            isUnavailable: true,
            unavailableReason: "authentication required",
          },
        ],
      },
    };
    const app = controlsApp(harness, 16, true);
    openPicker(app);
    expect(app.screen().join("\n")).toContain("fx");
    app.press("left");
    app.press("down");
    app.press("down");
    app.press("down");
    app.press("down");
    const setupScreen = app.screen().join("\n");
    expect(setupScreen).toContain("Setup required");
    expect(setupScreen).toContain("authentication required");
    app.press("escape");
    openPicker(app);
    app.type("fx alpha");
    const screen = app.screen().join("\n");
    expect(screen).not.toContain("fx Alpha");
  });

  test("live fuzzy search narrows across providers, hides the rail, and shows no match counter", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    app.type("gpt");
    const screen = app.screen().join("\n");
    expect(screen).not.toMatch(/\d+ \/ \d+ models/);
    expect(screen).not.toContain("Providers");
    expect(screen).toContain("GPT-5.4");
    expect(screen).not.toContain("Opus 4");
  });

  test("a subProvider is the row's only muted suffix, inline after the model name", () => {
    const harness = controlsHarness();
    harness.state = {
      ...harness.state,
      settings: {
        ...harness.state.settings,
        providerModels: MODELS.map((option) => option.model === "gpt-5.4" ? { ...option, subProvider: "azure" } : option),
      },
    };
    const app = controlsApp(harness);
    openPicker(app);
    app.type("gpt");
    const row = app.screen().find((line) => line.includes("GPT-5.4")) ?? "";
    expect(row).toContain("GPT-5.4 azure");
    expect(row).not.toContain("200k");
    expect(row).not.toContain("Effort");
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

  test("short pickers stay above the bar and keep every provider and model row", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness, 12);
    openPicker(app);
    const lines = app.screen();
    const bottom = lines.findIndex((line) => line.includes("╰"));
    expect(bottom).toBeLessThan(12);
    expect(lines[12]).toContain("[Sonnet 4 ▾]");
    expect(lines.join("\n")).toContain("Codex / OpenAI");
  });

  test("the wheel over the search box never synthesizes arrow keys", () => {
    const harness = controlsHarness();
    const app = controlsApp(harness);
    openPicker(app);
    const search = app.find("filter provider or model…");
    expect(search).not.toBeNull();
    app.wheel(search!.x, search!.y, "down");
    app.wheel(search!.x, search!.y, "down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "claude", "claude-sonnet-4"]);
    expect(harness.calls).not.toContainEqual(["selectProviderModel", "claude", "claude-opus-4"]);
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
