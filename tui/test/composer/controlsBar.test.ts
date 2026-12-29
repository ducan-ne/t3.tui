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
import type { ComposerRuntimeMode, ProviderModelOption } from "../../src/ui/types.ts";

const MODELS: readonly ProviderModelOption[] = [
  {
    provider: "claude",
    providerLabel: "Claude",
    model: "claude-sonnet-4",
    label: "claude-sonnet-4",
    providerOptions: [
      { id: "effort", label: "Effort", role: "effort", kind: "select", values: ["low", "medium", "high", "max"], defaultValue: "medium" },
      { id: "fastMode", label: "Fast mode", kind: "boolean", values: [] },
    ],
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
      runtimeMode: "auto",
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
      runtimeMode: "auto",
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
    /** Row of the controls bar; overlays open upward from it. */
    readonly barY?: number;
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
        { x: 0, y: options.barY ?? 10, columns, rows: 1 },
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
    expect(cycleComposerRuntimeMode("approval-required")).toBe("auto-accept-edits");
    expect(cycleComposerRuntimeMode("auto-accept-edits")).toBe("auto");
    expect(cycleComposerRuntimeMode("auto")).toBe("full-access");
    expect(cycleComposerRuntimeMode("full-access")).toBe("approval-required");
  });
});

describe("narrow control layout", () => {
  const pills = [
    { kind: "model" as const, label: "[claude-sonnet-4 ▾]", priority: 90 },
    { kind: "effort" as const, label: "[effort: medium]", priority: 50 },
    { kind: "runtime-mode" as const, label: "[⚿ Supervised]", compactLabel: "[⚿]", essential: true, priority: 70 },
    { kind: "stash" as const, label: "[stash: 2]", compactLabel: "[⎘2]", priority: 60 },
    { kind: "stop" as const, label: "[■ stop]", priority: 100 },
  ];

  test("truncates the elastic model pill before dropping controls", () => {
    const laidOut = layoutComposerControlPills(pills, 40);
    expect(laidOut.at(-1)?.kind).toBe("stop");
    expect(laidOut.some((pill) => pill.kind === "model")).toBe(true);
    expect(Math.max(...laidOut.map((pill) => pill.x + pill.columns))).toBeLessThanOrEqual(40);
  });

  test("compacts the permissions chip to its icon and never drops it while other pills remain", () => {
    for (let columns = 14; columns <= 90; columns += 1) {
      const laidOut = layoutComposerControlPills(pills, columns);
      expect(laidOut.some((pill) => pill.kind === "runtime-mode")).toBe(true);
      expect(Math.max(...laidOut.map((pill) => pill.x + pill.columns))).toBeLessThanOrEqual(columns);
    }
    const tight = layoutComposerControlPills(pills, 30);
    expect(tight.find((pill) => pill.kind === "runtime-mode")?.label).toBe("[⚿]");
    // Roomy rows keep the full name.
    expect(layoutComposerControlPills(pills, 120).find((pill) => pill.kind === "runtime-mode")?.label).toBe("[⚿ Supervised]");
  });

  test("drops non-essential pills (stash, effort) before compacting nothing else is left", () => {
    const tight = layoutComposerControlPills(pills, 36);
    expect(tight.some((pill) => pill.kind === "effort")).toBe(false);
    expect(tight.some((pill) => pill.kind === "runtime-mode")).toBe(true);
  });
});

describe("ComposerControlsBar", () => {
  test("renders the model trigger with its real effort, the permissions chip, and the stop pill", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);
    const row = app.screen()[10] ?? "";

    expect(row).toContain("[claude-sonnet-4 ▾] · medium");
    expect(row).toContain("[◈ Auto]");
    expect(row).toContain("[■ stop]");
    expect(row).not.toContain("[Plan]");
    expect(row).not.toContain("[default]");

    const stop = app.find("[■ stop]");
    expect(stop).not.toBeNull();
    expect(app.cell(stop!.x, stop!.y).fg).toBe(1);
  });

  test("a model without an effort control never shows a made-up medium", () => {
    const harness = createControlsHarness();
    updateControls(harness, { provider: "codex", model: "gpt-5", effort: undefined });
    const app = createControlsApp(harness);
    const row = app.screen()[10] ?? "";
    expect(row).toContain("[gpt-5 ▾]");
    expect(row).not.toContain("medium");
    expect(row).not.toContain("effort:");
  });

  test("fast mode shows a bolt and the effortDisplay setting switches the word to bars", () => {
    const harness = createControlsHarness();
    const fast: ProviderModelOption = {
      ...MODELS[0]!,
      providerOptionValues: { fastMode: true },
    };
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, providerModels: [fast, ...MODELS.slice(1)] },
    };
    expect(createControlsApp(harness).screen()[10]).toContain("[claude-sonnet-4 ▾] · medium ⚡");
    harness.state = { ...harness.state, clientSettings: { ...harness.state.clientSettings, effortDisplay: "bars" } as never };
    const row = createControlsApp(harness).screen()[10] ?? "";
    expect(row).toContain("▰");
    expect(row).toContain("⚡");
    expect(row).not.toContain("medium");
  });

  test("with no models and no selection the trigger is a muted `No model` without a fake effort", () => {
    const harness = createHarness();
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, defaultProvider: undefined, defaultModel: "", availableModels: [], providerModels: [] },
      composerControls: undefined,
    } as never;
    const app = createControlsApp(harness);
    const row = app.screen()[10] ?? "";
    expect(row).toContain("No model");
    expect(row).not.toContain("medium");
    expect(row).not.toContain("▾");
    const point = app.find("No model");
    expect(app.cell(point!.x, point!.y).fg).not.toBe(4);
  });

  test("clicking the model pill opens a searchable grouped picker with no TUI-only title or counter and Escape closes it", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[claude-sonnet-4 ▾]");
    expect(app.focused()).toBe("t3-composer-controls/picker");
    const opened = app.screen().join("\n");
    expect(opened).not.toContain("Provider / Model");
    expect(opened).not.toMatch(/\d+ \/ \d+ models/);
    expect(opened).toContain("filter provider or model…");
    expect(opened).toContain("Claude");
    expect(opened).toContain("Codex");
    expect(opened).toContain("claude-opus-4");
    expect(opened).toContain("gpt-5");

    app.press("escape");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");
    expect(app.screen().join("\n")).not.toContain("Providers");
  });

  test("fuzzy filtering and Enter select a provider/model pair", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);

    clickText(app, "[claude-sonnet-4 ▾]");
    app.type("cdx5");
    expect(app.screen().join("\n")).toContain("gpt-5");
    expect(app.screen().join("\n")).not.toContain("claude-opus-4");
    // The provider rail steps aside while searching.
    expect(app.screen().join("\n")).not.toContain("Providers");
    app.press("enter");

    expect(harness.calls).toContainEqual(["selectProviderModel", "codex", "gpt-5"]);
    expect(harness.state.composerControls).toMatchObject({ provider: "codex", model: "gpt-5" });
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

  test("non-web pickers step effort with Left/Right through setEffort", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness, { rows: 34, barY: 30 });
    clickText(app, "[claude-sonnet-4 ▾]");
    app.press("right");
    app.press("right");
    expect(harness.calls).toContainEqual(["setEffort", "high"]);
    expect(harness.calls).toContainEqual(["setEffort", "max"]);
  });

  test("web footer rows list every model option control and call setModelOption", () => {
    const modern = createControlsHarness();
    modern.actions.setModelOption = (id, value) => {
      modern.calls.push(["setModelOption", id, value]);
    };
    const app = createControlsApp(modern, { rows: 34, barY: 30, extra: { webComposer: true } });
    clickText(app, "claude-sonnet-4 · medium");
    const screen = app.screen().join("\n");
    expect(screen).toContain("Effort");
    expect(screen).toContain("Fast mode");
    app.press("right"); // models -> first footer row (Effort)
    app.press("right"); // step effort
    expect(modern.calls).toContainEqual(["setModelOption", "effort", "high"]);
    app.press("down"); // Fast mode
    app.press("enter");
    expect(modern.calls).toContainEqual(["setModelOption", "fastMode", true]);
    expect(modern.calls.some(([name]) => name === "setEffort")).toBe(false);
  });

  test("the picker has no Plan mode row", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness);
    clickText(app, "[claude-sonnet-4 ▾]");
    expect(app.screen().join("\n")).not.toContain("Plan mode");
  });

  test("Tab moves from the composer into the pills and Enter opens the picker and the Permissions menu", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness, { withComposer: true });

    expect(app.focused()).toBe("test-composer/field");
    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");
    app.press("enter");
    expect(app.focused()).toBe("t3-composer-controls/picker");
    app.press("escape");
    expect(app.focused()).toBe("test-composer/field");

    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/model-pill");
    app.press("tab");
    expect(app.focused()).toBe("t3-composer-controls/runtime-mode-pill");
    app.press("enter");
    expect(app.focused()).toBe("t3-composer-controls/menu");
    // Opening the menu never cycles the mode.
    expect(harness.calls.some(([name]) => name === "setRuntimeMode")).toBe(false);
  });

  test("the permissions chip opens a menu listing all four modes with name and description; picking one sets it", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness, { rows: 24 });

    clickText(app, "[◈ Auto]");
    expect(harness.calls.some(([name]) => name === "setRuntimeMode")).toBe(false);
    const screen = app.screen().join("\n");
    expect(screen).toContain("Permissions");
    for (const label of ["Supervised", "Auto-accept edits", "Auto", "Full access"]) expect(screen).toContain(label);
    expect(screen).toContain("Ask before commands and file changes.");
    expect(screen).toContain("Allow commands and edits without prompts.");

    clickText(app, "Full access");
    expect(harness.calls).toContainEqual(["setRuntimeMode", "full-access"]);
    expect(app.screen().join("\n")).not.toContain("Ask before commands and file changes.");
  });

  test("Escape closes the Permissions menu and Down plus Enter picks a mode", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness, { rows: 24, withComposer: true });
    clickText(app, "[◈ Auto]");
    app.press("escape");
    expect(app.screen().join("\n")).not.toContain("Allow commands and edits without prompts.");
    expect(app.focused()).toBe("test-composer/field");

    clickText(app, "[◈ Auto]");
    app.press("down");
    app.press("enter");
    expect(harness.calls).toContainEqual(["setRuntimeMode", "full-access"]);
  });

  test("the chip hides while the thread matches the user's default mode, which is configurable", () => {
    const harness = createControlsHarness();
    updateControls(harness, { runtimeMode: "approval-required" });
    expect(createControlsApp(harness, { extra: { defaultRuntimeMode: "approval-required" } }).screen()[10]).not.toContain("Supervised");
    expect(createControlsApp(harness, { extra: { defaultRuntimeMode: "full-access" } }).screen()[10]).toContain("[⚿ Supervised]");
    updateControls(harness, { runtimeMode: "full-access" });
    expect(createControlsApp(harness).screen()[10]).not.toContain("Full access");
  });

  test("controlled permissionsMenuOpen opens the menu without a click (composer.mode)", () => {
    const harness = createControlsHarness();
    const app = createControlsApp(harness, { rows: 24, extra: { permissionsMenuOpen: true } });
    expect(app.screen().join("\n")).toContain("Allow commands and edits without prompts.");
  });

  test("clicking the stash badge lists entries; restore and delete act per entry", () => {
    const harness = createControlsHarness();
    const stashStore = new ComposerStashStore({ now: () => "2026-12-05T00:00:00.000Z" });
    stashStore.stash("t1", "older prompt");
    stashStore.stash("t1", "newer prompt");
    stashStore.stash("t1", "newest prompt");
    const app = createControlsApp(harness, { rows: 24, extra: { stashStore } });

    expect(app.screen()[10]).toContain("[stash: 3]");
    clickText(app, "[stash: 3]");
    const screen = app.screen().join("\n");
    expect(screen).toContain("Stashed prompts");
    expect(screen).toContain("newest prompt");
    expect(screen).toContain("newer prompt");
    expect(screen).toContain("older prompt");
    // Opening the popover restores nothing.
    expect(harness.state.composerDraft).toBe("");
    expect(stashStore.count("t1")).toBe(3);

    // Delete the middle entry via its ×.
    const row = app.find("newer prompt");
    expect(row).not.toBeNull();
    const line = app.screen()[row!.y] ?? "";
    const deleteColumn = line.lastIndexOf("×");
    expect(deleteColumn).toBeGreaterThan(row!.x);
    app.click(deleteColumn, row!.y);
    expect(stashStore.list("t1").map((entry) => entry.text)).toEqual(["newest prompt", "older prompt"]);

    // The highlight moves to the deleted row's neighbor (web `handleDelete`), so Enter restores it.
    app.press("enter");
    expect(harness.state.composerDraft).toBe("older prompt");
    expect(stashStore.list("t1").map((entry) => entry.text)).toEqual(["newest prompt"]);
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

describe("primary action pill", () => {
  function webApp(harness: UiHarness, extra: RenderComposerControlsBarOptions = {}) {
    return createControlsApp(harness, { extra: { webComposer: true, ...extra } });
  }

  test("an idle composer shows Send, muted until there is something to send", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, canStopRun: false, composerRunning: false, activeRunActive: false, activeThreadId: "t1" };
    expect(webApp(harness).screen()[10]).toContain("[↑ Send]");
  });

  test("a running turn with text shows Steer by default, and Queue when followUpBehavior is queue", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "next", composerRunning: true, canStopRun: true, activeThreadId: "t1" };
    const steer = webApp(harness).screen()[10] ?? "";
    expect(steer).toContain("[↗ Steer]");
    expect(steer).not.toContain("[■ Stop]");

    harness.state = { ...harness.state, clientSettings: { ...harness.state.clientSettings, followUpBehavior: "queue" } as never };
    const queue = webApp(harness).screen()[10] ?? "";
    expect(queue).toContain("[⏎ Queue]");
    expect(queue).not.toContain("[■ Stop]");
  });

  test("steering falls back to Queue while compaction blocks it", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "next", composerRunning: true, canStopRun: true, composerCanSteer: false, activeThreadId: "t1" };
    expect(webApp(harness).screen()[10]).toContain("[⏎ Queue]");
  });

  test("attachment-only content counts as sendable: Queue/Steer instead of Stop", () => {
    const harness = createControlsHarness();
    harness.state = {
      ...harness.state,
      composerDraft: "",
      composerRunning: true,
      canStopRun: true,
      activeThreadId: "t1",
      composerAttachments: [{ type: "image", id: "a1", name: "shot.png", mimeType: "image/png", sizeBytes: 1 }] as never,
    };
    const row = webApp(harness).screen()[10] ?? "";
    expect(row).toContain("[↗ Steer]");
    expect(row).not.toContain("[■ Stop]");
  });

  test("a running turn with nothing to send shows Stop", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "", composerRunning: true, canStopRun: true, activeThreadId: "t1" };
    const row = webApp(harness).screen()[10] ?? "";
    expect(row).toContain("[■ Stop]");
    expect(row).not.toContain("[↗ Steer]");
  });

  test("clicking Steer sends the draft", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "next", composerRunning: true, canStopRun: true, activeThreadId: "t1" };
    const app = webApp(harness);
    clickText(app, "[↗ Steer]");
    expect(harness.calls).toContainEqual(["submitComposer", "next"]);
  });

  // Web `ComposerPrimaryActions`: while a queued message is edited the button is the check `Update queued message`,
  // never Steer, Queue or Stop.
  const editing = { runId: "run-1", originalText: "" } as never;

  test("while a queued message is edited the pill is Update, not Steer, Queue or Stop", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "fixed", composerRunning: true, canStopRun: true, activeThreadId: "t1", queuedRunEdit: editing };
    const row = webApp(harness).screen()[10] ?? "";
    expect(row).toContain("[✓ Update]");
    expect(row).not.toContain("[↗ Steer]");
    expect(row).not.toContain("[■ Stop]");

    harness.state = { ...harness.state, clientSettings: { ...harness.state.clientSettings, followUpBehavior: "queue" } as never };
    expect(webApp(harness).screen()[10]).not.toContain("[⏎ Queue]");
  });

  test("an emptied edit keeps Update (muted, inert) instead of turning into Stop", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "", composerRunning: true, canStopRun: true, activeThreadId: "t1", queuedRunEdit: editing };
    const app = webApp(harness);
    const row = app.screen()[10] ?? "";
    expect(row).toContain("[✓ Update]");
    expect(row).not.toContain("[■ Stop]");
    clickText(app, "[✓ Update]");
    expect(harness.calls.some((call) => call[0] === "submitComposer" || call[0] === "stopActiveRun")).toBe(false);
  });

  test("clicking Update submits the edited text, which the app saves to the queued run", () => {
    const harness = createControlsHarness();
    harness.state = { ...harness.state, composerDraft: "fixed", composerRunning: false, canStopRun: false, activeThreadId: "t1", queuedRunEdit: editing };
    const app = webApp(harness);
    clickText(app, "[✓ Update]");
    expect(harness.calls).toContainEqual(["submitComposer", "fixed"]);
  });
});
