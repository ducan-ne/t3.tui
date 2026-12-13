import { describe, expect, test } from "bun:test";

import type { CustomModelDefinition } from "../../src/state/customModelSaves.ts";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { createHarness, createUiTestApp, screenText, type ActionCall, type UiHarness } from "./testUtils.ts";

type Saves = ReadonlyArray<readonly CustomModelDefinition[]>;

const EFFORT = {
  id: "reasoningEffort",
  label: "Reasoning",
  type: "select" as const,
  options: [
    { id: "low", label: "Low" },
    { id: "high", label: "High", isDefault: true },
  ],
  currentValue: "high",
};

function serverConfig(): ServerConfig {
  return {
    environment: { label: "test-env", serverVersion: "3.0.0", capabilities: { worktreesDirectory: true } },
    settings: { ...DEFAULT_SERVER_SETTINGS, providerInstances: { codex: { driver: "codex", enabled: true } } },
    keybindings: [],
    issues: [],
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        status: "ready",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        models: [
          { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: { optionDescriptors: [EFFORT, { id: "fastMode", label: "Fast Mode", type: "boolean" }] } },
          { slug: "gpt-plain", name: "GPT Plain", isCustom: false, capabilities: null },
          { slug: "my-model", name: "my-model", isCustom: true, capabilities: null },
        ],
      },
    ],
  } as unknown as ServerConfig;
}

interface MountOptions {
  readonly custom?: readonly CustomModelDefinition[];
  readonly returnTo?: "settings";
  readonly slug?: string;
  /** Resolves each save; `true` by default. */
  readonly saved?: () => Promise<boolean>;
  readonly columns?: number;
  readonly rows?: number;
}

function mount(options: MountOptions = {}) {
  const stored: readonly CustomModelDefinition[] = options.custom ?? [
    { slug: "other", name: "Other", capabilities: null },
    { slug: "my-model", name: "my-model", capabilities: null },
  ];
  const harness: UiHarness = createHarness({
    serverConfig: serverConfig(),
    modal: {
      kind: "custom-model-editor",
      environmentId: "env",
      instanceId: "codex",
      slug: options.slug ?? "my-model",
      ...(options.returnTo === undefined ? {} : { returnTo: options.returnTo }),
    },
  });
  const saves: Array<readonly CustomModelDefinition[]> = [];
  const providerInstances = {
    customModels: (...args: unknown[]) => {
      harness.calls.push(["providerInstances.customModels", ...args]);
      return stored;
    },
    saveCustomModels: async (...args: unknown[]) => {
      harness.calls.push(["providerInstances.saveCustomModels", ...args]);
      saves.push(args[3] as readonly CustomModelDefinition[]);
      return (options.saved ?? (() => Promise.resolve(true)))();
    },
  };
  (harness.actions as { providerInstances: unknown }).providerInstances = providerInstances;
  const app = createUiTestApp(harness, { columns: options.columns ?? 100, rows: options.rows ?? 36 });
  const redraw = () => {
    app.frame.redraw();
    app.settle();
  };
  redraw();
  const flush = async () => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    redraw();
  };
  const clickText = (label: string) => {
    const at = app.find(label);
    if (at === null) throw new Error(`"${label}" is not on screen:\n${screenText(app)}`);
    app.click(at.x + 1, at.y);
  };
  const saveCalls = () => harness.calls.filter(([name]) => name === "providerInstances.saveCustomModels");
  const modalCalls = (): ActionCall[] => harness.calls.filter(([name]) => name === "setModal");
  return { app, harness, saves: saves as Saves, flush, clickText, saveCalls, modalCalls, redraw };
}

describe("custom model editor dialog", () => {
  test("shows the display name with the slug as placeholder and the empty options text", () => {
    const { app } = mount();
    const text = screenText(app);
    expect(text).toContain("Custom model · my-model");
    expect(text).toContain("Display name");
    expect(text).toContain("my-model");
    expect(text).toContain("Options shown in the composer");
    expect(text).toContain("No custom options. The composer uses the provider's default options.");
    expect(text).toContain("Copy from…");
    expect(text).toContain("[+ Reasoning]");
    expect(text).toContain("[+ Speed]");
    expect(text).toContain("[+ Custom option]");
    expect(text).toContain("[Save]");
    expect(text).toContain("[Cancel]");
  });

  test("renaming saves the whole list with the entry replaced, then returns to settings", async () => {
    const { app, harness, saves, flush, modalCalls } = mount({ returnTo: "settings" });
    app.type("  My Model ");
    expect(screenText(app)).toContain("My Model");
    app.press("enter");
    await flush();
    expect(harness.calls.find(([name]) => name === "providerInstances.saveCustomModels")?.slice(1, 4)).toEqual([
      "env",
      "codex",
      { driver: "codex", enabled: true },
    ]);
    expect(saves).toEqual([
      [
        { slug: "other", name: "Other", capabilities: null },
        { slug: "my-model", name: "My Model", capabilities: null },
      ],
    ]);
    expect(modalCalls()).toEqual([["setModal", { kind: "settings" }]]);
  });

  test("the Save button saves too, and without returnTo the modal closes", async () => {
    const { clickText, saves, flush, modalCalls } = mount();
    clickText("[Save]");
    await flush();
    expect(saves).toEqual([
      [
        { slug: "other", name: "Other", capabilities: null },
        { slug: "my-model", name: "my-model", capabilities: null },
      ],
    ]);
    expect(modalCalls()).toEqual([["setModal", { kind: "none" }]]);
  });

  test("adding a preset option saves its choices with the default", async () => {
    const { clickText, app, saves, flush } = mount();
    clickText("[+ Reasoning]");
    const text = screenText(app);
    expect(text).toContain("Option 1");
    expect(text).toContain("‹ reasoningEffort ›");
    expect(text).not.toContain("[+ Reasoning]");
    expect(text).toContain("[x] Default");
    clickText("[Save]");
    await flush();
    expect(saves.at(-1)?.[1]).toEqual({
      slug: "my-model",
      name: "my-model",
      capabilities: {
        optionDescriptors: [
          {
            id: "reasoningEffort",
            label: "Reasoning",
            type: "select",
            options: [
              { id: "low", label: "Low" },
              { id: "medium", label: "Medium", isDefault: true },
              { id: "high", label: "High" },
              { id: "xhigh", label: "Extra High" },
            ],
            currentValue: "medium",
          },
        ],
      },
    });
  });

  test("a custom select option takes its choices and an exclusive default from the keyboard", async () => {
    const { app, saves, flush, clickText } = mount();
    clickText("[+ Custom option]");
    app.type("mode");
    app.press("down");
    app.type("Mode");
    app.press("down");
    app.press("enter");
    app.type("fast");
    app.press("tab");
    app.type("Fast");
    app.press("down");
    app.press("enter");
    app.type("slow");
    app.press("tab");
    app.type("Slow");
    app.press("tab");
    app.press("enter");
    // Making the second choice the default clears the first.
    expect(screenText(app).match(/\[x\] Default/g)).toHaveLength(1);
    // Enter in a text field saves.
    app.press("shift+tab");
    app.press("enter");
    await flush();
    expect(saves.at(-1)?.[1]).toEqual({
      slug: "my-model",
      name: "my-model",
      capabilities: {
        optionDescriptors: [
          {
            id: "mode",
            label: "Mode",
            type: "select",
            options: [{ id: "fast", label: "Fast" }, { id: "slow", label: "Slow", isDefault: true }],
            currentValue: "slow",
          },
        ],
      },
    });
  });

  test("Copy from… replaces the options with the chosen built-in model's", async () => {
    const { app, saves, flush, clickText } = mount();
    // Only models that have option descriptors are offered.
    app.press("down");
    app.press("right");
    expect(screenText(app)).toContain("‹ GPT-5.4 ›");
    app.press("right");
    expect(screenText(app)).toContain("‹ choose a model ›");
    app.press("right");
    app.press("tab");
    app.press("enter");
    const text = screenText(app);
    expect(text).toContain("Option 1");
    expect(text).toContain("Option 2");
    expect(text).toContain("‹ reasoningEffort ›");
    expect(text).toContain("Fast Mode");
    expect(text).not.toContain("No custom options");
    clickText("[Save]");
    await flush();
    expect(saves.at(-1)?.[1]).toEqual({
      slug: "my-model",
      name: "my-model",
      capabilities: {
        optionDescriptors: [EFFORT, { id: "fastMode", label: "Fast Mode", type: "boolean" }],
      },
    });
  });

  test("Copy from… offers only built-in models that have options", () => {
    const { app } = mount();
    app.press("down");
    app.press("right");
    app.press("right");
    expect(screenText(app)).not.toContain("GPT Plain");
    app.press("right");
    expect(screenText(app)).toContain("‹ GPT-5.4 ›");
  });

  test("an invalid draft shows the problem and is not saved", async () => {
    const { app, saveCalls, flush, clickText, modalCalls } = mount({ returnTo: "settings" });
    clickText("[+ Custom option]");
    clickText("[Save]");
    await flush();
    expect(screenText(app)).toContain("Option 1 needs an id.");
    expect(saveCalls()).toEqual([]);
    expect(modalCalls()).toEqual([]);
    // Any edit to an option clears the problem.
    clickText("optionId");
    app.type("mode");
    expect(screenText(app)).not.toContain("Option 1 needs an id.");
    clickText("[Save]");
    await flush();
    expect(screenText(app)).toContain("Option 1 needs a label.");
    expect(saveCalls()).toEqual([]);
  });

  test("a select without choices is rejected", async () => {
    const { app, saveCalls, flush, clickText } = mount();
    clickText("[+ Custom option]");
    app.type("mode");
    app.press("down");
    app.type("Mode");
    clickText("[Save]");
    await flush();
    expect(screenText(app)).toContain("Option 1 needs at least one choice.");
    expect(saveCalls()).toEqual([]);
  });

  test("Escape returns to settings without saving", async () => {
    const { app, saveCalls, modalCalls } = mount({ returnTo: "settings" });
    app.type("Renamed");
    app.press("escape");
    expect(modalCalls()).toEqual([["setModal", { kind: "settings" }]]);
    expect(saveCalls()).toEqual([]);
  });

  test("Cancel and the close button leave like Escape", () => {
    const first = mount({ returnTo: "settings" });
    first.clickText("[Cancel]");
    expect(first.modalCalls()).toEqual([["setModal", { kind: "settings" }]]);
    const second = mount();
    second.clickText("[×]");
    expect(second.modalCalls()).toEqual([["setModal", { kind: "none" }]]);
  });

  test("the toggle type has no choices, and Remove drops an option", async () => {
    const { app, saves, flush, clickText } = mount({ saved: () => Promise.resolve(false) });
    clickText("[+ Custom option]");
    app.type("fastMode");
    app.press("down");
    app.type("Fast Mode");
    app.press("tab");
    app.press("right");
    const text = screenText(app);
    expect(text).toContain("‹ Toggle ›");
    expect(text).not.toContain("[+ Add choice]");
    clickText("[Save]");
    await flush();
    expect(saves.at(-1)?.[1]?.capabilities).toEqual({
      optionDescriptors: [{ id: "fastMode", label: "Fast Mode", type: "boolean" }],
    });
    clickText("[Remove]");
    expect(screenText(app)).toContain("No custom options.");
    clickText("[Save]");
    await flush();
    expect(saves.at(-1)?.[1]?.capabilities).toBeNull();
  });

  test("removing a choice drops it and keeps the rest", async () => {
    const { app, saves, flush, clickText } = mount({
      saved: () => Promise.resolve(false),
      custom: [{ slug: "my-model", name: "my-model", capabilities: { optionDescriptors: [EFFORT] } as never }],
    });
    expect(screenText(app)).toContain("1. ");
    expect(screenText(app)).toContain("2. ");
    // The first choice, `low`, is the row's first "[ ] Default [×]".
    const remove = app.find("[ ] Default [×]")!;
    app.click(remove.x + "[ ] Default ".length + 1, remove.y);
    expect(screenText(app)).not.toContain("2. ");
    clickText("[Save]");
    await flush();
    // The remaining choice is `high`, which was the default.
    expect(saves.at(-1)?.[0]).toEqual({
      slug: "my-model",
      name: "my-model",
      capabilities: {
        optionDescriptors: [
          { id: "reasoningEffort", label: "Reasoning", type: "select", options: [{ id: "high", label: "High", isDefault: true }], currentValue: "high" },
        ],
      },
    });
  });

  test("the option id select picks a preset, which replaces the label, type and choices", async () => {
    const { app, saves, flush, clickText } = mount({ saved: () => Promise.resolve(false) });
    clickText("[+ Custom option]");
    expect(screenText(app)).toContain("‹ Custom… ›");
    expect(screenText(app)).toContain("optionId");
    // The id field has the focus; Shift+Tab goes to the id select.
    app.press("shift+tab");
    app.press("right");
    let text = screenText(app);
    expect(text).toContain("‹ reasoningEffort ›");
    expect(text).not.toContain("optionId");
    expect(text).toContain("Reasoning");
    expect(text).toContain("[x] Default");
    app.press("right");
    text = screenText(app);
    expect(text).toContain("‹ serviceTier ›");
    expect(text).toContain("Speed");
    app.press("right");
    expect(screenText(app)).toContain("‹ Custom… ›");
    expect(screenText(app)).toContain("optionId");
    clickText("[Save]");
    await flush();
    expect(screenText(app)).toContain("Option 1 needs an id.");
    expect(saves).toEqual([]);
  });

  test("an existing option opens as a draft and keeps its default", async () => {
    const { app, saves, flush, clickText } = mount({
      custom: [{ slug: "my-model", name: "My Model", capabilities: { optionDescriptors: [EFFORT] } as never }],
    });
    const text = screenText(app);
    expect(text).toContain("My Model");
    expect(text).toContain("‹ reasoningEffort ›");
    expect(text).toContain("[x] Default");
    clickText("[Save]");
    await flush();
    expect(saves.at(-1)).toEqual([{ slug: "my-model", name: "My Model", capabilities: { optionDescriptors: [EFFORT] } }]);
  });

  test("the dialog stays open after a failed save and says nothing is saved", async () => {
    const { app, flush, clickText, modalCalls, saveCalls } = mount({ saved: () => Promise.resolve(false) });
    clickText("[Save]");
    await flush();
    expect(saveCalls()).toHaveLength(1);
    expect(modalCalls()).toEqual([]);
    expect(screenText(app)).toContain("Custom model · my-model");
  });

  test("an edit after Save was pressed keeps the dialog open when the save lands", async () => {
    let finish: (saved: boolean) => void = () => undefined;
    const { app, flush, clickText, modalCalls, saveCalls } = mount({
      saved: () => new Promise<boolean>((resolve) => (finish = resolve)),
    });
    clickText("[Save]");
    expect(saveCalls()).toHaveLength(1);
    // From Save, ↓ wraps to the name field, whose edit is a draft change.
    app.press("down");
    app.type("x");
    finish(true);
    await flush();
    expect(modalCalls()).toEqual([]);
  });

  test("a save that lands with no edits since closes the dialog", async () => {
    let finish: (saved: boolean) => void = () => undefined;
    const { flush, clickText, modalCalls } = mount({
      returnTo: "settings",
      saved: () => new Promise<boolean>((resolve) => (finish = resolve)),
    });
    clickText("[Save]");
    expect(modalCalls()).toEqual([]);
    finish(true);
    await flush();
    expect(modalCalls()).toEqual([["setModal", { kind: "settings" }]]);
  });

  test("Cancel while a save is in flight does not close the dialog a second time", async () => {
    let finish: (saved: boolean) => void = () => undefined;
    const { flush, clickText, modalCalls } = mount({
      saved: () => new Promise<boolean>((resolve) => (finish = resolve)),
    });
    clickText("[Save]");
    clickText("[Cancel]");
    expect(modalCalls()).toHaveLength(1);
    finish(true);
    await flush();
    expect(modalCalls()).toHaveLength(1);
  });

  test("a model that no longer exists says so", () => {
    const { app } = mount({ slug: "gone" });
    expect(screenText(app)).toContain("This custom model no longer exists.");
    expect(screenText(app)).not.toContain("Display name");
  });

  test("a long editor scrolls to keep the focused control visible", () => {
    const toggles = Array.from({ length: 6 }, (_, index) => ({ id: `opt${index + 1}`, label: `Opt ${index + 1}`, type: "boolean" }));
    const { app } = mount({
      rows: 18,
      custom: [{ slug: "my-model", name: "my-model", capabilities: { optionDescriptors: toggles } as never }],
    });
    expect(screenText(app)).toContain("Display name");
    expect(screenText(app)).toContain("▼");
    expect(screenText(app)).not.toContain("Option 6");
    for (let turn = 0; turn < 30; turn += 1) app.press("down");
    for (let turn = 0; turn < 30; turn += 1) app.press("up");
    expect(screenText(app)).toContain("Display name");
    app.press("up");
    expect(screenText(app)).toContain("[Save]");
    // Focus is on Save; one more ↑ climbs to the last option.
    app.press("up");
    app.press("up");
    app.press("up");
    expect(screenText(app)).toContain("Option 6");
    expect(screenText(app)).toContain("▲");
  });
});
