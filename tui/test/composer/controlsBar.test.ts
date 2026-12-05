import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { T3Composer } from "../../src/composer/index.ts";
import {
  cycleComposerEffort,
  cycleComposerRuntimeMode,
  filterProviderModelOptions,
  layoutComposerControlPills,
  renderComposerControlsBar,
  type RenderComposerControlsBarOptions,
} from "../../src/composer/controlsBar.ts";
import { ComposerStashStore } from "../../src/composer/stashStore.ts";
import { createHarness, type UiHarness } from "../ui/testUtils.ts";
import type { ComposerInteractionMode, ComposerRuntimeMode, ProviderModelOption } from "../../src/ui/types.ts";

const MODELS: readonly ProviderModelOption[] = [
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-sonnet-4",
    label: "claude-sonnet-4",
  },
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-opus-4",
    label: "claude-opus-4",
  },
  {
    provider: "codex",
    providerLabel: "Codex",
    model: "gpt-5",
    label: "gpt-5",
  },
];

function updateControls(
  harness: UiHarness,
  patch: Partial<NonNullable<UiHarness["state"]["composerControls"]>>,
): void {
  harness.state = {
    ...harness.state,
    composerControls: {
      runtimeMode: "sandbox",
      interactionMode: "default",
      ...harness.state.composerControls,
      ...patch,
    },
  };
}

function installWave2Actions(harness: UiHarness): void {
  harness.actions.selectProviderModel = (provider, model) => {
    harness.calls.push(["selectProviderModel", provider, model]);
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, defaultProvider: provider, defaultModel: model },
    };
    updateControls(harness, { provider, model });
  };
  harness.actions.selectModel = (model) => {
    harness.calls.push(["selectModel", model]);
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, defaultModel: model },
    };
    updateControls(harness, { model });
  };
  harness.actions.setEffort = (effort) => {
    harness.calls.push(["setEffort", effort]);
    updateControls(harness, { effort });
  };
  harness.actions.setInteractionMode = (mode: ComposerInteractionMode) => {
    harness.calls.push(["setInteractionMode", mode]);
    updateControls(harness, { interactionMode: mode });
  };
  harness.actions.setRuntimeMode = (mode: ComposerRuntimeMode) => {
    harness.calls.push(["setRuntimeMode", mode]);
    updateControls(harness, { runtimeMode: mode });
  };
  harness.actions.stopActiveRun = () => {
    harness.calls.push(["stopActiveRun"]);
    harness.state = { ...harness.state, canStopRun: false, activeRunActive: false };
  };
}

function createControlsHarness(): UiHarness {
  const harness = createHarness();
  harness.state = {
    ...harness.state,
    canStopRun: true,
    activeRunActive: true,
    settings: {
      ...harness.state.settings,
      defaultProvider: "claude",
      defaultModel: "claude-sonnet-4",
      availableModels: MODELS.map((option) => option.model),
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
  installWave2Actions(harness);
  return harness;
}

function createControlsApp(
  harness: UiHarness,
  options: {
    readonly columns?: number;
    readonly rows?: number;
    readonly withComposer?: boolean;
    readonly extra?: RenderComposerControlsBarOptions;
  } = {},
): ReturnType<typeof createTestApp> {
  const columns = options.columns ?? 100;
  const rows = options.rows ?? 22;
  return createTestApp({
    columns,
    rows,
    mouse: true,
    view(frame) {
      if (options.withComposer) {
        T3Composer.Root(
          frame,
          {
            id: "test-composer",
            value: harness.state.composerDraft,
            onValueChange: (value) => harness.actions.updateComposerDraft(value),
          },
          (composer) => {
            T3Composer.Field(composer, { x: 0, y: 9, columns, rows: 1 });
          },
        );
      }
      renderComposerControlsBar(
        frame,
        { x: 0, y: 10, columns, rows: 1 },
        harness.state,
        harness.actions,
        options.extra,
      );
    },
  });
}

function clickText(app: ReturnType<typeof createTestApp>, value: string): void {
  const point = app.find(value);
  expect(point).not.toBeNull();
  app.click(point!.x, point!.y);
}

describe("provider/model fuzzy filtering", () => {
  test("matches contiguous and abbreviated fuzzy queries", () => {
    expect(filterProviderModelOptions(MODELS, "sonnet").map((option) => option.model)).toEqual([
      "claude-sonnet-4",
    ]);
    expect(filterProviderModelOptions(MODELS, "cdx5").map((option) => option.model)).toEqual([
      "gpt-5",
    ]);
  });

  test("cycles effort and runtime modes in desktop order", () => {
    expect(cycleComposerEffort("low")).toBe("medium");
    expect(cycleComposerEffort("medium")).toBe("high");
    expect(cycleComposerEffort("high")).toBe("max");
    expect(cycleComposerEffort("max")).toBe("low");
    expect(cycleComposerRuntimeMode("sandbox")).toBe("approval-required");
    expect(cycleComposerRuntimeMode("approval-required")).toBe("full-access");
    expect(cycleComposerRuntimeMode("full-access")).toBe("sandbox");
  });
});


  test("narrow layouts truncate the elastic model pill before dropping controls", () => {
    const pills = [
      { kind: "model" as const, label: "[claude-sonnet-4 ▾]", priority: 90 },
      { kind: "effort" as const, label: "[effort: medium]", priority: 50 },
      { kind: "interaction-mode" as const, label: "[default]", priority: 80 },
      { kind: "runtime-mode" as const, label: "[sandbox]", priority: 70 },
      { kind: "stop" as const, label: "[■ stop]", priority: 100 },
    ];
    const laidOut = layoutComposerControlPills(pills, 32);
    expect(laidOut.at(-1)?.kind).toBe("stop");
    expect(laidOut.some((pill) => pill.kind === "model")).toBe(true);
    expect(Math.max(...laidOut.map((pill) => pill.x + pill.columns))).toBeLessThanOrEqual(32);
  });

describe("ComposerControlsBar", () => {
  test("renders all pills on one adaptive ANSI row", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);
    const row = app.screen()[10] ?? "";

    expect(row).toContain("[claude-sonnet-4 ▾]");
    expect(row).toContain("[effort: medium]");
    expect(row).toContain("[default]");
    expect(row).toContain("[sandbox]");
    expect(row).toContain("[■ stop]");

    const effort = app.find("[effort: medium]");
    expect(effort).not.toBeNull();
    expect(app.cell(effort!.x, effort!.y).fg).toBe(6);
    expect(app.cell(effort!.x, effort!.y).bg).toBe("default");
    const stop = app.find("[■ stop]");
    expect(stop).not.toBeNull();
    expect(app.cell(stop!.x, stop!.y).fg).toBe(1);
  });

  test("clicking the model pill opens a searchable grouped picker and Escape closes it", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[claude-sonnet-4 ▾]");
    expect(app.focused()).toBe("t3-composer-controls/picker");
    const opened = app.screen().join("\n");
    expect(opened).toContain("Provider / Model");
    expect(opened).toContain("filter provider or model…");
    expect(opened).toContain("Claude");
    expect(opened).toContain("Codex");
    expect(opened).toContain("claude-opus-4");
    expect(opened).toContain("gpt-5");

    app.press("escape");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");
    expect(app.screen().join("\n")).not.toContain("Provider / Model");
  });

  test("fuzzy filtering and Enter select a provider/model pair", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[claude-sonnet-4 ▾]");
    app.type("cdx5");
    expect(app.screen().join("\n")).toContain("gpt-5");
    expect(app.screen().join("\n")).not.toContain("claude-opus-4");
    app.press("enter");

    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5"]);
    expect(harness.state.composerControls).toMatchObject({ provider: "codex", model: "gpt-5" });
    expect(app.screen().join("\n")).not.toContain("Provider / Model");
    expect(app.screen()[10]).toContain("[gpt-5 ▾]");
  });

  test("arrow navigation and clicking picker rows select models", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[claude-sonnet-4 ▾]");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["selectProviderModel", "claude", "claude-opus-4"]);

    clickText(app, "[claude-opus-4 ▾]");
    clickText(app, "gpt-5");
    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5"]);
  });


  test("falls back to selectModel when selectProviderModel is unavailable", () => {
    const harness = createControlsHarness();
    delete harness.actions.selectProviderModel;
    const app = createControlsApp(harness);

    clickText(app, "[claude-sonnet-4 ▾]");
    clickText(app, "gpt-5");
    expect(harness.calls).toContainEqual(["selectModel", "gpt-5"]);
    expect(harness.calls.some(([name]) => name === "selectProviderModel")).toBe(false);
  });

  test("clicking effort, interaction mode, and runtime pills cycles their values", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[effort: medium]");
    clickText(app, "[effort: high]");
    clickText(app, "[effort: max]");
    expect(harness.calls).toContainEqual(["setEffort", "high"]);
    expect(harness.calls).toContainEqual(["setEffort", "max"]);
    expect(harness.calls).toContainEqual(["setEffort", "low"]);
    expect(app.screen()[10]).toContain("[effort: low]");

    clickText(app, "[default]");
    expect(harness.calls).toContainEqual(["setInteractionMode", "plan"]);
    expect(app.screen()[10]).toContain("[plan]");

    clickText(app, "[sandbox]");
    clickText(app, "[approval]");
    expect(harness.calls).toContainEqual(["setRuntimeMode", "approval-required"]);
    expect(harness.calls).toContainEqual(["setRuntimeMode", "full-access"]);
    expect(app.screen()[10]).toContain("[full-access]");
  });

  test("Tab moves from the composer into the pills and Enter activates them", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness, { withComposer: true });

    expect(app.focused()).toBe("test-composer/field");
    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");
    app.press("enter");
    expect(app.focused()).toBe("t3-composer-controls/picker");
    app.press("escape");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");

    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/effort-pill");
    app.press("enter");
    expect(harness.calls).toContainEqual(["setEffort", "high"]);

    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/interaction-mode-pill");
    app.press("enter");
    expect(harness.calls).toContainEqual(["setInteractionMode", "plan"]);

    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/runtime-mode-pill");
    app.press("enter");
    expect(harness.calls).toContainEqual(["setRuntimeMode", "approval-required"]);
  });

  test("clicking the stash badge pops the latest entry back into the composer draft", () => {
    const harness = createControlsHarness();
    const stashStore = new ComposerStashStore({ now: () => "2026-12-05T00:00:00.000Z" });
    stashStore.stash("t1", "older prompt");
    stashStore.stash("t1", "newer prompt");
    const app = createControlsApp(harness, { extra: { stashStore } });

    expect(app.screen()[10]).toContain("[stash: 2]");
    clickText(app, "[stash: 2]");

    expect(harness.state.composerDraft).toBe("newer prompt");
    expect(stashStore.list("t1").map((entry) => entry.text)).toEqual(["older prompt"]);
    expect(app.screen()[10]).toContain("[stash: 1]");
  });

  test("clicking the stop pill triggers stopActiveRun and the pill disappears", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[■ stop]");
    expect(harness.calls).toContainEqual(["stopActiveRun"]);
    expect(harness.state.canStopRun).toBe(false);
    expect(app.screen()[10]).not.toContain("[■ stop]");
  });
});
