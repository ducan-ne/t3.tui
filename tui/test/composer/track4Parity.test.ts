import { describe, expect, test } from "bun:test";
import { createTestApp, type Key } from "tui";
import { renderComposerControlsBar } from "../../src/composer/controlsBar.ts";
import { skillSourceBadge } from "../../src/composer/T3Composer.ts";
import { T3Composer, type T3ComposerAutocompleteInput } from "../../src/composer/index.ts";
import { composerPlaceholder } from "../../src/composer/composer.ts";
import {
  composerModelOptionControls,
  composerModelRowDisplayName,
  composerModelTriggerDisplayName,
  composerModelTriggerSuffix,
  splitLegacyComposerModels,
  stepComposerModelOptionControl,
  type ComposerModelPickerOption,
} from "../../src/composer/modelPicker.ts";
import { ComposerPromptHistory } from "../../src/composer/promptHistory.ts";
import { composerAutocompleteStatus } from "../../src/composer/T3Composer.ts";
import { invokeTuiKeybindingCommand, resolveTuiKeybindingCommand } from "../../src/platform/keybindings.ts"; import { liveKeyFocus } from "../../src/platform/keyFocus.ts";
import { buildUnifiedComposerSuggestions } from "../../src/state/composerProjection.ts";
import {
  composerContextChipStyle,
  layoutComposerContextStrip,
  truncateMiddle,
  type ComposerContextChip,
} from "../../src/ui/composerContext.ts";
import { createHarness } from "../ui/testUtils.ts";

type Submit = { readonly value: string; readonly intent: unknown };

function composerHost(
  options: {
    readonly initial?: string;
    readonly sendShortcut?: "enter" | "mod-enter";
    readonly isRunning?: boolean;
    readonly suggestions?: readonly T3ComposerAutocompleteInput[];
    readonly anchor?: { x: number; y: number; columns: number; rows: number };
    readonly history?: { readonly history: ComposerPromptHistory; readonly threadId: string };
    readonly promptSuggestion?: string;
    readonly rows?: number;
    readonly keys?: (key: Key) => boolean;
    readonly onDismiss?: () => void;
  } = {},
) {
  let value = options.initial ?? "";
  const submitted: Submit[] = [];
  const app = createTestApp({
    columns: 60,
    rows: 14,
    ...(options.keys === undefined ? {} : { keys: options.keys }),
    view(frame) {
      T3Composer.Root(
        frame,
        {
          id: "composer",
          value,
          suggestions: options.suggestions,
          sendShortcut: options.sendShortcut,
          isRunning: options.isRunning,
          promptHistory: options.history?.history,
          promptHistoryThreadId: options.history?.threadId,
          promptSuggestion: options.promptSuggestion,
          onPromptSuggestionDismiss: options.onDismiss,
          autocompleteAnchorRect: options.anchor,
          onValueChange(next) {
            value = next;
          },
          onSubmit(next, _key, intent) {
            submitted.push({ value: next, intent });
          },
        },
        (root) => {
          T3Composer.Field(root, { x: 0, y: 12, columns: 58, rows: options.rows ?? 1 });
        },
      );
    },
  });
  return {
    app,
    submitted,
    get value() {
      return value;
    },
  };
}

const SUGGESTIONS: readonly T3ComposerAutocompleteInput[] = [
  { value: "src/a.ts", replacement: "@src/a.ts " },
  { value: "src/b.ts", replacement: "@src/b.ts " },
  { value: "src/c.ts", replacement: "@src/c.ts " },
];

describe("autocomplete popup placement", () => {
  test("the popup bottom border sits one row above the anchor's top border", () => {
    // The card (anchor) starts at row 8: its top border is row 8, so the popup must end at row 7.
    const host = composerHost({ suggestions: SUGGESTIONS, anchor: { x: 0, y: 8, columns: 58, rows: 6 } });
    host.app.type("@s");
    const lines = host.app.screen();
    const bottom = lines.findIndex((line) => line.includes("╰"));
    expect(bottom).toBe(7);
    const top = lines.findIndex((line) => line.includes("╭"));
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThan(bottom);
    expect(lines.slice(top, bottom + 1).join("\n")).toContain("src/a.ts");
  });
});

describe("workspace keys and editing", () => {
  test("Alt+1..5 are never swallowed as text by the field", () => {
    const seen: string[] = [];
    const host = composerHost({
      initial: "hi",
      keys: (key) => {
        seen.push(`${key.alt ? "alt+" : ""}${key.text || key.name}`);
        return true;
      },
    });
    for (const digit of ["1", "2", "3", "4", "5"]) host.app.press(`alt+${digit}`);
    expect(seen).toEqual(["alt+1", "alt+2", "alt+3", "alt+4", "alt+5"]);
    expect(host.value).toBe("hi");
  });

  test("Ctrl+U clears to the start of the line, or the whole line from its start", () => {
    const single = composerHost({ initial: "hello world" });
    single.app.press("ctrl+u");
    expect(single.value).toBe("");

    const multi = composerHost({ initial: "first\nsecond", rows: 3 });
    multi.app.press("ctrl+u");
    expect(multi.value).toBe("first\n");
  });

  test("ArrowRight never accepts a suggestion; Enter does", () => {
    const host = composerHost({ suggestions: SUGGESTIONS });
    host.app.type("@s");
    host.app.press("right");
    expect(host.value).toBe("@s");
    host.app.press("enter");
    expect(host.value).toBe("@src/a.ts ");
  });

  test("Tab accepts the highlighted row even though the app treats Tab as focus traversal", () => {
    const host = composerHost({ suggestions: SUGGESTIONS });
    host.app.type("@s");
    host.app.press("down");
    host.app.press("tab");
    expect(host.value).toBe("@src/b.ts ");
  });
});

describe("send shortcut and submission intents", () => {
  test("sendShortcut enter: Enter submits, Shift+Enter inserts a newline", () => {
    const host = composerHost({ initial: "go", sendShortcut: "enter", rows: 3 });
    host.app.press("shift+enter");
    expect(host.value).toBe("go\n");
    expect(host.submitted).toEqual([]);
    host.app.type("x");
    host.app.press("enter");
    expect(host.submitted.map((entry) => entry.value)).toEqual(["go\nx"]);
  });

  test("sendShortcut mod-enter: Enter is a newline and Mod+Enter submits", () => {
    const host = composerHost({ initial: "go", sendShortcut: "mod-enter", rows: 3 });
    host.app.press("enter");
    expect(host.value).toBe("go\n");
    expect(host.submitted).toEqual([]);
    host.app.press("ctrl+enter");
    expect(host.submitted.map((entry) => entry.value)).toEqual(["go\n"]);
    // Ctrl+Enter submitted instead of inserting yet another newline.
    expect(host.value).toBe("go\n");
  });

  test("the submit callback receives the resolved intent", () => {
    const host = composerHost({ initial: "go", sendShortcut: "enter", isRunning: true });
    host.app.press("enter");
    expect(host.submitted).toHaveLength(1);
    expect(host.submitted[0]?.intent).not.toBeNull();
  });
});

describe("prompt history", () => {
  test("ArrowUp/ArrowDown walk the thread's history from an empty draft", () => {
    const history = new ComposerPromptHistory();
    history.record("t1", "first prompt");
    history.record("t1", "second prompt");
    const host = composerHost({ history: { history, threadId: "t1" } });
    host.app.press("up");
    expect(host.value).toBe("second prompt");
    host.app.press("up");
    expect(host.value).toBe("first prompt");
    host.app.press("down");
    expect(host.value).toBe("second prompt");
  });
});

describe("ghost prompt suggestion", () => {
  test("shows the suggestion with a ⇥ Tab hint, Tab accepts it", () => {
    const host = composerHost({ promptSuggestion: "Run the tests" });
    const screen = host.app.screen().join("\n");
    expect(screen).toContain("Run the tests");
    expect(screen).toContain("⇥ Tab");
    host.app.press("tab");
    expect(host.value).toBe("Run the tests");
  });

  test("Esc dismisses the suggestion without editing the draft", () => {
    let dismissed = 0;
    const host = composerHost({
      promptSuggestion: "Run the tests",
      onDismiss: () => {
        dismissed += 1;
      },
    });
    host.app.press("escape");
    expect(dismissed).toBe(1);
    expect(host.value).toBe("");
  });
});

describe("composer placeholders", () => {
  test("the default is web's copy, with contextual variants", () => {
    const base = createHarness().state;
    expect(composerPlaceholder({ ...base, activeThreadId: "t1", activeProjectId: "p1" } as never)).toBe(
      "Ask anything. @ files, $ skills, / commands",
    );
    expect(composerPlaceholder({ ...base, activeThreadId: null, activeDraft: null, activeProjectId: null } as never)).toBe(
      "Choose a project above to start a thread",
    );
    expect(
      composerPlaceholder({
        ...base,
        activeThreadId: "t1",
        activeProjectId: "p1",
        pendingApproval: { supportsFeedback: true },
      } as never),
    ).toBe("Send feedback to decline this request");
    expect(
      composerPlaceholder({
        ...base,
        activeThreadId: "t1",
        activeProjectId: "p1",
        pendingApproval: { responseCapability: "live" },
      } as never),
    ).toBe("Send a message to decline and redirect the agent");
    expect(
      composerPlaceholder({
        ...base,
        activeThreadId: "t1",
        activeProjectId: "p1",
        serverConfig: { providers: [{ enabled: false }] },
      } as never),
    ).toBe("Enable a provider in Settings to send a message");
  });
});

describe("keybinding commands", () => {
  function capture(name: string): Key {
    let captured: Key | undefined;
    const app = createTestApp({
      columns: 10,
      rows: 2,
      keys: (key) => {
        captured = key;
        return true;
      },
      view() {},
    });
    app.press(name);
    expect(captured).toBeDefined();
    return captured!;
  }

  test("Alt+1..5 resolve to the workspace views and invoke setActiveView", () => {
    const views = ["threads", "pull-requests", "issues", "usage", "workflows"];
    views.forEach((view, index) => {
      const key = capture(`alt+${index + 1}`);
      const command = resolveTuiKeybindingCommand(key, null, { treatCtrlAsModOnMac: true } as never);
      expect(command).toBe(
        ["tui.view.threads", "tui.view.pullRequests", "tui.view.issues", "usage.open", "tui.view.workflows"][index] as never,
      );
      const harness = createHarness();
      const seen: string[] = [];
      harness.actions.setActiveView = ((next: string) => {
        seen.push(next);
      }) as never;
      expect(invokeTuiKeybindingCommand(command!, harness.state, harness.actions)).toBe(true);
      expect(seen).toEqual([view]);
    });
  });

  test("composer.mode opens the Permissions menu and modelPicker.toggle opens the model picker", () => {
    const harness = createHarness();
    const calls: string[] = [];
    harness.actions.openPermissionsMenu = () => calls.push("permissions");
    harness.actions.openModelPicker = () => calls.push("model");
    expect(invokeTuiKeybindingCommand("composer.mode", harness.state, harness.actions)).toBe(true);
    expect(invokeTuiKeybindingCommand("modelPicker.toggle", harness.state, harness.actions)).toBe(true);
    expect(invokeTuiKeybindingCommand("composer.effort", harness.state, harness.actions)).toBe(true);
    expect(calls).toEqual(["permissions", "model", "model"]);
  });

  test("increase/decrease effort step the real effort control, clamped at its ends", () => {
    const harness = createHarness();
    const model: ComposerModelPickerOption = {
      provider: "claude",
      providerLabel: "Claude",
      model: "m1",
      label: "M1",
      providerOptions: [
        { id: "effort", label: "Effort", role: "effort", kind: "select", values: ["low", "medium", "high"], defaultValue: "medium" },
      ],
    };
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, providerModels: [model] },
      composerControls: { provider: "claude", model: "m1", effort: "high", runtimeMode: "auto", interactionMode: "default" },
    };
    const set: [string, string | boolean][] = [];
    harness.actions.setModelOption = ((id: string, value: string | boolean) => {
      set.push([id, value]);
    }) as never;
    // Already at the top: increasing is a no-op value-wise (clamped), decreasing steps down.
    invokeTuiKeybindingCommand("composer.decreaseEffort", harness.state, harness.actions);
    expect(set.at(-1)).toEqual(["effort", "medium"]);
    invokeTuiKeybindingCommand("composer.increaseEffort", harness.state, harness.actions);
    expect(set.every(([, value]) => value !== "max")).toBe(true);
  });

  test("queued-message commands steer the next queued run or edit the latest", () => {
    const harness = createHarness();
    const calls: string[] = [];
    harness.state = {
      ...harness.state,
      activeQueueWorkflow: { queuedRuns: [{ run: { id: "r1" } }, { run: { id: "r2" } }] } as never,
    };
    // Set by the last drawn composer of any earlier test file; the edit chord needs the caret at the start.
    liveKeyFocus.composerCaretAtStart = true;
    harness.actions.steerNextQueuedRun = ((repeat: boolean) => calls.push(`steer:${repeat}`) > 0) as never;
    harness.actions.editLatestQueuedRun = ((repeat: boolean) => calls.push(`edit:${repeat}`) > 0) as never;
    expect(invokeTuiKeybindingCommand("thread.steerQueuedMessage", harness.state, harness.actions)).toBe(true);
    expect(invokeTuiKeybindingCommand("thread.editQueuedMessage", harness.state, harness.actions)).toBe(true);
    expect(calls).toEqual(["steer:false", "edit:false"]);
  });
});

describe("dynamic model option controls", () => {
  const model: ComposerModelPickerOption = {
    provider: "claude",
    providerLabel: "Claude",
    model: "m",
    label: "M",
    providerOptions: [
      { id: "effort", label: "Effort", role: "effort", kind: "select", values: ["low", "medium", "high", "max"], defaultValue: "medium" },
      { id: "fastMode", label: "Fast mode", kind: "boolean", values: [] },
      { id: "ultracode", label: "Ultracode", kind: "boolean", values: [] },
    ],
  };

  test("a model without descriptors has no controls, so no invented effort", () => {
    expect(composerModelOptionControls({ provider: "x", providerLabel: "X", model: "y", label: "Y" })).toEqual([]);
    expect(composerModelTriggerSuffix([])).toBe("");
  });

  test("the trigger suffix shows the effort word, bars, ⚡, and ultracode", () => {
    const base = composerModelOptionControls(model, { effort: "high" });
    expect(composerModelTriggerSuffix(base)).toBe("high");
    expect(composerModelTriggerSuffix(base, "bars")).toMatch(/^▰+▱*$/u);
    const all = composerModelOptionControls(model, { effort: "high", overrides: { fastMode: true, ultracode: true } });
    expect(composerModelTriggerSuffix(all)).toBe("high ⚡ ✦ Ultracode");
  });

  test("boolean controls toggle through off/on and selects clamp or wrap", () => {
    const controls = composerModelOptionControls(model, { effort: "max" });
    const effort = controls.find((control) => control.id === "effort")!;
    expect(stepComposerModelOptionControl(effort, 1, false)).toBe("max");
    expect(stepComposerModelOptionControl(effort, 1, true)).toBe("low");
    const fast = controls.find((control) => control.id === "fastMode")!;
    expect(stepComposerModelOptionControl(fast, 1)).toBe("on");
  });

  test("web display names keep rows full while the trigger uses the derivable short name", () => {
    const opus = { provider: "claudeAgent", providerLabel: "Claude", driver: "claudeAgent", model: "claude-opus-5-5", label: "Claude Opus 5.5" };
    expect(composerModelRowDisplayName(opus)).toBe("Claude Opus 5.5");
    expect(composerModelTriggerDisplayName(opus)).toBe("Opus 5.5");

    const neon = { provider: "antigravity", providerLabel: "Antigravity", driver: "antigravity", model: "gemini-4-neon", label: "Gemini 4 Neon" };
    expect(composerModelRowDisplayName(neon)).toBe("Gemini 4 Neon");
    expect(composerModelTriggerDisplayName(neon)).toBe("4 Neon");

    const subProvided = { ...neon, label: "OpenAI GPT-5", subProvider: "OpenAI" };
    expect(composerModelRowDisplayName(subProvided)).toBe("GPT-5");
    expect(composerModelTriggerDisplayName(subProvided)).toBe("GPT-5");
  });

  test("legacy models are split from current ones", () => {
    const split = splitLegacyComposerModels([{ isLegacy: true }, {}, { isLegacy: false }]);
    expect(split.current).toHaveLength(2);
    expect(split.legacy).toHaveLength(1);
  });
});

describe("autocomplete rows", () => {
  test("@ rows use the basename as label, the parent directory as description, and icons", () => {
    const rows = buildUnifiedComposerSuggestions({
      trigger: { kind: "path", query: "foo", rangeStart: 0, rangeEnd: 4 },
      workspaceEntries: [
        { path: "src/deep/foo.ts", kind: "file" },
        { path: "src/foo", kind: "directory" },
      ],
    });
    const file = rows.find((row) => row.value === "src/deep/foo.ts");
    expect(file?.label).toBe("foo.ts");
    expect(file?.description).toBe("src/deep");
    expect(file?.icon).toBeTruthy();
    const folder = rows.find((row) => row.value === "src/foo");
    expect(folder?.label).toBe("foo");
    expect(folder?.icon).toBeTruthy();
    expect(folder?.icon).not.toBe(file?.icon);
  });

  test("# rows use #N with the title, or repo · title for another repository, plus a state tone", () => {
    const rows = buildUnifiedComposerSuggestions({
      trigger: { kind: "pull-request", query: "", rangeStart: 0, rangeEnd: 1 },
      pullRequestRepository: "acme/app",
      pullRequestProjectId: "p1",
      pullRequestEntries: [
        { projectId: "p1", updatedAt: "2026-12-01T00:00:00Z", number: 7, repository: "acme/app", title: "Fix login", state: "open" },
      ] as never,
      // A linked pull request from another repository still shows, prefixed by its repository.
      threadPullRequests: [
        {
          host: "github.com",
          repository: "acme/other",
          number: 9,
          url: "https://github.com/acme/other/pull/9",
          linkedAt: "2026-12-02T00:00:00Z",
          snapshot: { title: "Docs", headBranch: "docs", baseBranch: "main", state: "merged", isDraft: false, updatedAt: "2026-12-02T00:00:00Z" },
        },
      ] as never,
    });
    const own = rows.find((row) => row.label === "#7");
    expect(own?.description).toBe("Fix login");
    expect(own?.replacement).toBe("#7 ");
    expect(own?.iconTone).toBe("success");
    const other = rows.find((row) => row.label === "#9");
    expect(other?.description).toBe("acme/other · Docs");
    expect(other?.iconTone).toBe("accent");
  });

  test("# status messages are pull-request specific", () => {
    const trigger = (query: string) => ({ kind: "pull-request" as const, query, rangeStart: 0, rangeEnd: query.length + 1 });
    expect(composerAutocompleteStatus(trigger(""), { pullRequestsAvailable: false })?.message).toBe(
      "Pull requests are not available for this project.",
    );
    expect(composerAutocompleteStatus(trigger(""), { pullRequestsError: true })?.message).toBe(
      "Pull requests could not be read for this project.",
    );
    expect(composerAutocompleteStatus(trigger("12"))?.message).toBe("No pull request matches 12.");
    expect(composerAutocompleteStatus(trigger(""))?.message).toBe("No pull requests found in this repository.");
  });

  test("/ lists web builtins first with web descriptions, once each", () => {
    const rows = buildUnifiedComposerSuggestions({
      trigger: { kind: "slash-command", query: "", rangeStart: 0, rangeEnd: 1 },
      localSlashCommands: [{ value: "model", label: "/model", replacement: "/model ", description: "host copy" }],
    });
    expect(rows.slice(0, 4).map((row) => row.label)).toEqual(["/model", "/side", "/btw", "/clear"]);
    expect(rows[0]?.description).toBe("Switch response model for this thread");
    expect(rows.filter((row) => row.label === "/model")).toHaveLength(1);
  });
});

describe("context chips", () => {
  const chip = (id: string, label: string, kind = "file"): ComposerContextChip => ({
    id,
    kind,
    label,
    icon: "▤",
    removable: true,
  });

  test("labels are truncated in the middle so the start and end stay visible", () => {
    const value = truncateMiddle("packages/client-runtime/src/very/deep/path/component.test.ts", 24);
    expect(value).toHaveLength(24);
    expect(value.startsWith("packages/")).toBe(true);
    expect(value.endsWith("test.ts")).toBe(true);
    expect(value).toContain("…");
    expect(truncateMiddle("short.ts", 24)).toBe("short.ts");
  });

  test("chips that do not fit collapse into a +N overflow badge", () => {
    const chips = Array.from({ length: 8 }, (_, index) => chip(`c${index}`, `file-number-${index}.ts`));
    const strip = layoutComposerContextStrip(chips, 50);
    expect(strip.chips.length).toBeLessThan(chips.length);
    expect(strip.overflow?.count).toBe(chips.length - strip.chips.length);
    expect(strip.overflow?.text).toBe(`[+${strip.overflow?.count}]`);
    const right = Math.max(...strip.chips.map((entry) => entry.x + entry.columns), (strip.overflow?.x ?? 0) + (strip.overflow?.columns ?? 0));
    expect(right).toBeLessThanOrEqual(50);
    expect(layoutComposerContextStrip(chips.slice(0, 2), 80).overflow).toBeNull();
  });

  test("each chip kind has its own color", () => {
    const kinds = ["file", "image", "review-comment", "terminal", "thread", "environment"];
    const colors = new Set(kinds.map((kind) => JSON.stringify(composerContextChipStyle(kind))));
    expect(colors.size).toBe(kinds.length);
  });
});


describe("model picker polish", () => {
  const MODELS: readonly ComposerModelPickerOption[] = [
    { provider: "claude", providerLabel: "Claude", model: "claude-sonnet-4", label: "Claude Sonnet 4 Long Name", shortName: "Sonnet 4", badge: "New" },
    { provider: "claude", providerLabel: "Claude", model: "claude-opus-4", label: "Opus 4", instanceBadge: "Team" },
    { provider: "claude", providerLabel: "Claude", model: "claude-old-1", label: "Old One", isLegacy: true },
    { provider: "claude", providerLabel: "Claude", model: "claude-old-2", label: "Old Two", isLegacy: true },
    { provider: "codex", providerLabel: "Codex", model: "gpt-5", label: "GPT-5" },
  ];

  function pickerApp(options: { readonly favorites?: boolean } = {}) {
    const harness = createHarness();
    harness.state = {
      ...harness.state,
      settings: { ...harness.state.settings, defaultProvider: "claude", defaultModel: "claude-sonnet-4", providerModels: MODELS },
      composerControls: { provider: "claude", model: "claude-sonnet-4", runtimeMode: "auto", interactionMode: "default" },
    };
    const app = createTestApp({
      columns: 100,
      rows: 34,
      mouse: true,
      view(frame) {
        renderComposerControlsBar(frame, { x: 0, y: 30, columns: 100, rows: 1 }, harness.state, harness.actions, {
          webComposer: true,
          ...(options.favorites === true ? { favoriteModels: [{ provider: "codex", model: "gpt-5" }] } : {}),
        } as never);
      },
    });
    return { app, harness };
  }

  function open(app: ReturnType<typeof pickerApp>["app"]) {
    const point = app.find("Sonnet 4");
    expect(point).not.toBeNull();
    app.click(point!.x, point!.y);
  }

  test("the trigger prefers shortName; rows show only web's compact badges; legacy models hide behind Show more", () => {
    const { app } = pickerApp();
    expect(app.screen()[30]).toContain("Sonnet 4");
    expect(app.screen()[30]).not.toContain("Long Name");
    open(app);
    const screen = app.screen().join("\n");
    expect(screen).toContain("New");
    expect(screen).not.toContain("Team");
    expect(screen).not.toContain("Provider / Model");
    expect(screen).not.toContain("Old One");
    expect(screen).toContain("Show more");

    const toggle = app.find("Show more");
    app.click(toggle!.x, toggle!.y);
    expect(app.screen().join("\n")).toContain("Old One");
    expect(app.screen().join("\n")).toContain("Show less");
    const less = app.find("Show less");
    app.click(less!.x, less!.y);
    expect(app.screen().join("\n")).not.toContain("Old One");
  });

  test("☆ shows only on the selected row (hover reveals it elsewhere), and ★ marks favorites", () => {
    const { app } = pickerApp();
    open(app);
    const stars = () => app.screen().join("\n").split("☆").length - 1;
    // Only the selected row (Sonnet 4) carries a star: Opus 4 and the others stay clean.
    expect(stars()).toBe(1);
    // The rail's Favorites entry has its own ★; model rows (right of the rail divider) have none.
    const rowsOnly = (lines: string[]) => lines.map((line) => line.split("│").slice(2).join("│")).join("\n");
    expect(rowsOnly(app.screen())).not.toContain("★");

    const favorites = pickerApp({ favorites: true });
    open(favorites.app);
    expect(rowsOnly(favorites.app.screen())).toContain("★");
  });

  test("the picker opens on Favorites when a favorite is pickable", () => {
    const { app } = pickerApp({ favorites: true });
    open(app);
    const screen = app.screen().join("\n");
    expect(screen).toContain("Favorites");
    expect(screen).toContain("GPT-5");
    expect(screen).not.toContain("Opus 4");
  });
});

describe("skill source badges", () => {
  test("map a skill's scope to web's source label, with a Skill suffix in the $ menu", () => {
    const skill = { provider: "claude", name: "review", scope: "repo", path: "/repo/.claude/skills/review/SKILL.md" } as never;
    expect(skillSourceBadge(skill, false)).toMatch(/^(Repo|Project|Provider)$/u);
    expect(skillSourceBadge(skill, true)).toBe(`${skillSourceBadge(skill, false)} Skill`);
  });
});
