/**
 * Proofs for manifest rows marked "ported" that cite no other TUI test. One `describe` per row id.
 * Every test drives the real TUI code path and asserts the rendered result, dispatched action or
 * RPC payload, or state change the row's behavior describes.
 */
import { describe, expect, test } from "bun:test";
import * as Schema from "effect/Schema";
import {
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  ServerConfig as ServerConfigSchema,
  ServerConfigStreamEvent,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { createThreadSearchController } from "../../src/ui/threadSearch.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import {
  v2Now,
  v2Projection,
  v2ShellSnapshot,
  v2ThreadId,
} from "../../../t3/packages/client-runtime/src/state/orchestrationV2TestFixtures.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp, type Key } from "tui";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  T3Shared,
  type ClientSettings,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import { renderT3ComposerCard } from "../../src/composer/composer.ts";
import { renderComposerControlsBar, type RenderComposerControlsBarOptions } from "../../src/composer/controlsBar.ts";
import { ComposerStashStore } from "../../src/composer/stashStore.ts";
import type { ComposerModelPickerOption } from "../../src/composer/modelPicker.ts";
import { createKeybindingAwareGlobalHandler, invokeTuiKeybindingCommand } from "../../src/platform/keybindings.ts";
import type { ComposerRuntimeMode, TuiAppState } from "../../src/ui/types.ts";
import { renderWorkspaceView } from "../../src/ui/workspaceViews.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import { renderRightPanel, type RightPanelRenderOptions } from "../../src/diff/rightPanel.ts";
import { createPlainHighlighter } from "../../src/diff/highlighter.ts";
import { createRightPanelStore, rightPanelThreadKeyFor } from "../../src/state/rightPanelStore.ts";
import {
  createHarness,
  createUiTestApp,
  recordSettingsWrites,
  scopedSettingsPatches,
  screenText,
  type UiHarness,
} from "../ui/testUtils.ts";
import { routeShortcuts } from "../../src/ui/shortcutRouting.ts";
import { createParityHarness, createParityState } from "./harness.ts";

type TestApp = ReturnType<typeof createTestApp>;

function clickText(app: TestApp, label: string): void {
  const position = app.find(label);
  if (!position) throw new Error(`label not visible: ${label}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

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

function serverConfigWith(settingsPatch: Record<string, unknown> = {}): ServerConfig {
  return {
    environment: { label: "test-env", serverVersion: "3.0.0", capabilities: {} },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
    keybindings: [],
    issues: [],
    providers: [],
  } as unknown as ServerConfig;
}

function settingsHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = createHarness({
    modal: { kind: "settings" },
    clientSettings: DEFAULT_CLIENT_SETTINGS,
    ...initial,
  });
  harness.actions.updateClientSettings = (patch) => {
    harness.calls.push(["updateClientSettings", patch]);
    harness.state = {
      ...harness.state,
      clientSettings: { ...(harness.state.clientSettings ?? DEFAULT_CLIENT_SETTINGS), ...patch } as ClientSettings,
    };
  };
  recordSettingsWrites(harness);
  return harness;
}

/** Finds the setting through the settings search and flips it: `/`, type, Enter jumps, Enter toggles. */
function toggleSetting(app: TestApp, label: string): void {
  app.press("/");
  app.type(label);
  app.press("enter");
  app.press("enter");
}

const serverPatches = scopedSettingsPatches;

function clientPatches(harness: UiHarness): Record<string, unknown>[] {
  return harness.calls.flatMap((call) => (call[0] === "updateClientSettings" ? [call[1] as Record<string, unknown>] : []));
}

describe("D2a:setting:server.ghqCloneLayout", () => {
  test("toggling Clone into host folders patches ghqCloneLayout and flips the shown state", () => {
    const harness = settingsHarness({ serverConfig: serverConfigWith({ ghqCloneLayout: false }) });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    toggleSetting(app, "Clone into host folders");
    expect(serverPatches(harness)).toContainEqual({ ghqCloneLayout: true });
    expect(harness.state.serverConfig?.settings.ghqCloneLayout).toBe(true);
    toggleSetting(app, "Clone into host folders");
    expect(serverPatches(harness).at(-1)).toEqual({ ghqCloneLayout: false });
  });
});

describe("D2a:setting:server.reviewGuidesEnabled", () => {
  test("toggling Review guides patches reviewGuidesEnabled and reveals the guide instructions row", () => {
    const harness = settingsHarness({ serverConfig: serverConfigWith({ reviewGuidesEnabled: false }) });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    toggleSetting(app, "Review guides");
    expect(serverPatches(harness)).toContainEqual({ reviewGuidesEnabled: true });
    app.press("/");
    app.type("Review guide instructions");
    expect(screenText(app)).toContain("Review guide instructions");
    app.press("escape");

    const enabled = settingsHarness({ serverConfig: serverConfigWith({ reviewGuidesEnabled: true }) });
    toggleSetting(createUiTestApp(enabled, { columns: 110, rows: 34 }), "Review guides");
    expect(serverPatches(enabled)).toContainEqual({ reviewGuidesEnabled: false });
  });
});

describe("D2c:setting:client.boringSidebarMultilineRows", () => {
  test("the nested toggle appears under the boring sidebar, patches the client setting, and the sidebar folder rows take two lines", () => {
    const harness = settingsHarness({
      projects: [{ id: "p1", title: "t3code", workspaceRoot: "/work/t3code", environmentId: "env", threadIds: ["a", "b"] }],
      threads: [
        { id: "a", projectId: "p1", environmentId: "env", title: "Folder one", status: "idle", updatedAt: "2026-01-01T12:00:00.000Z", unreadCount: 0 },
        { id: "b", projectId: "p1", environmentId: "env", title: "Folder two", status: "idle", updatedAt: "2026-01-01T11:00:00.000Z", unreadCount: 0 },
      ],
      activeProjectId: null,
      activeThreadId: null,
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: true, boringSidebarMultilineRows: false } as ClientSettings,
    });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    for (let count = 0; count < SETTINGS_CATEGORY_INDEX.labs; count += 1) app.press("down");
    expect(screenText(app)).toContain("Two-line folder rows");
    toggleSetting(app, "Two-line folder rows");
    expect(clientPatches(harness)).toContainEqual({ boringSidebarMultilineRows: true });

    harness.state = { ...harness.state, modal: { kind: "none" } };
    const sidebar = createUiTestApp(harness, { columns: 100, rows: 24 });
    const rows = sidebar.screen();
    const lineOf = (needle: string) => rows.findIndex((line) => line.slice(0, 44).includes(needle));
    expect(lineOf("Folder one")).toBeGreaterThan(0);
    expect(lineOf("Folder two") - lineOf("Folder one")).toBe(2);
  });
});

describe("D2c:layout:settings-search-clear", () => {
  test("Escape empties the settings search query, restores the placeholder and keeps settings open", () => {
    const harness = settingsHarness({ serverConfig: serverConfigWith() });
    const app = createUiTestApp(harness, { columns: 110, rows: 34 });
    app.press("/");
    app.type("branch prefix");
    expect(screenText(app)).toContain("/ branch prefix");
    app.press("escape");
    expect(screenText(app)).not.toContain("branch prefix");
    expect(screenText(app)).toContain("/ Search");
    expect(harness.state.modal.kind).toBe("settings");
    // The cleared search accepts a fresh query straight away.
    app.press("/");
    app.type("word wrap");
    expect(screenText(app)).toContain("Word wrap");
  });
});

describe("D3:action:keybindings-search", () => {
  const custom = T3Shared.Keybindings.compileResolvedKeybindingsConfig([
    { key: "ctrl+alt+9", command: "commandPalette.toggle", when: "!terminalFocus" },
  ]);
  /** Settings UI state is keyed by the actions object, so each search starts from a fresh harness. */
  function searchKeybindings(query: string): string {
    const serverConfig = {
      environment: { label: "test-env", serverVersion: "3.0.0", capabilities: {} },
      settings: DEFAULT_SERVER_SETTINGS,
      keybindings: custom,
      keybindingsConfigPath: "/home/test/.t3/keybindings.json",
      availableEditors: [],
      issues: [],
      providers: [],
    } as unknown as ServerConfig;
    const app = createUiTestApp(settingsHarness({ serverConfig }), { columns: 110, rows: 34 });
    app.press("/");
    app.type(query);
    return screenText(app);
  }

  test("search finds a keybinding row by command label, by key and by when clause", () => {
    for (const query of ["command palette", "alt+9", "!terminalFocus"]) {
      const screen = searchKeybindings(query);
      expect(screen).toContain("[Keybindings]");
      expect(screen).not.toContain("No settings found");
    }
    expect(searchKeybindings("command palette")).toContain("Command Palette");
    expect(searchKeybindings("alt+9")).toContain("Command Palette");
    expect(searchKeybindings("zzzqqq")).toContain("No settings found");
  });
});

// ---------------------------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------------------------

function paletteHarness(initial: Partial<TuiAppState> = {}): UiHarness {
  const harness = createHarness({ activeView: "threads", modal: { kind: "command-palette" }, ...initial });
  harness.actions.setActiveView = (view) => {
    harness.calls.push(["setActiveView", view]);
    harness.state = { ...harness.state, activeView: view, modal: { kind: "none" } };
  };
  return harness;
}

function runPaletteRow(query: string, expected: string): UiHarness {
  const harness = paletteHarness();
  const app = createUiTestApp(harness, { columns: 110, rows: 30 });
  app.type(query);
  expect(screenText(app)).toContain(expected);
  app.press("enter");
  return harness;
}

describe("D3:action:action:pull-requests", () => {
  test("the Switch view: Pull Requests row opens the pull requests page", () => {
    const harness = runPaletteRow("switch view pull", "Switch view: Pull Requests");
    expect(harness.calls).toContainEqual(["setActiveView", "pull-requests"]);
    expect(harness.state.activeView).toBe("pull-requests");
  });
});

describe("D3:action:action:workflows", () => {
  test("the Switch view: Workflows row opens the workflows page", () => {
    const harness = runPaletteRow("switch view workflows", "Switch view: Workflows");
    expect(harness.calls).toContainEqual(["setActiveView", "workflows"]);
    expect(harness.state.activeView).toBe("workflows");
  });
});

// ---------------------------------------------------------------------------------------------
// Composer commands and model picker
// ---------------------------------------------------------------------------------------------

function ctrlKey(text: string, overrides: Partial<Key> = {}): Key {
  return { name: "char", text, base: text, event: "press", ctrl: true, alt: false, shift: false, alone: true, ...overrides };
}

const PICKER_MODELS: readonly ComposerModelPickerOption[] = [
  { provider: "claude", providerLabel: "Claude", model: "claude-sonnet-4", label: "Sonnet 4", supportsReasoningEffort: true, isFavorite: true },
  { provider: "claude", providerLabel: "Claude", model: "claude-opus-4", label: "Opus 4" },
  { provider: "codex", providerLabel: "Codex / OpenAI", model: "gpt-5.4", label: "GPT-5.4", supportsReasoningEffort: true, isFavorite: true },
  { provider: "codex", providerLabel: "Codex / OpenAI", model: "gpt-5.5", label: "GPT-5.5" },
];

function pickerHarness(): UiHarness {
  const harness = createHarness();
  harness.state = {
    ...harness.state,
    settings: { ...harness.state.settings, defaultProvider: "claude", defaultModel: "claude-sonnet-4", providerModels: PICKER_MODELS },
    composerControls: { provider: "claude", model: "claude-sonnet-4", effort: "medium", runtimeMode: "auto", interactionMode: "default" },
  };
  harness.actions.selectProviderModel = (provider, model) => harness.calls.push(["selectProviderModel", provider, model]);
  harness.actions.setEffort = (effort) => harness.calls.push(["setEffort", effort]);
  harness.actions.setRuntimeMode = (mode: ComposerRuntimeMode) => harness.calls.push(["setRuntimeMode", mode]);
  return harness;
}

function pickerApp(harness: UiHarness): TestApp {
  const app = createTestApp({
    columns: 104,
    rows: 26,
    mouse: true,
    view(frame) {
      renderT3ComposerCard(frame, { x: 2, y: 17, columns: 100, rows: 7 }, { state: harness.state, actions: harness.actions });
      routeShortcuts(frame, harness.state);
    },
  });
  clickText(app, "Sonnet 4");
  expect(app.focused()).toBe("t3-composer-card-controls/picker");
  return app;
}

describe("D3:command:composer.increaseEffort", () => {
  test("steps the selected model's effort up one level and stops at the top", () => {
    const harness = pickerHarness();
    const model: ComposerModelPickerOption = {
      provider: "claude",
      providerLabel: "Claude",
      model: "m1",
      label: "M1",
      providerOptions: [
        { id: "effort", label: "Effort", role: "effort", kind: "select", values: ["low", "medium", "high"], defaultValue: "medium" },
      ],
    };
    const set: Array<readonly [string, string | boolean]> = [];
    harness.actions.setModelOption = ((id: string, value: string | boolean) => {
      set.push([id, value]);
    }) as never;
    const withEffort = (effort: string) => ({
      ...harness.state,
      settings: { ...harness.state.settings, providerModels: [model] },
      composerControls: { provider: "claude", model: "m1", effort, runtimeMode: "auto", interactionMode: "default" } as never,
    });
    expect(invokeTuiKeybindingCommand("composer.increaseEffort", withEffort("low"), harness.actions)).toBe(true);
    expect(set).toEqual([["effort", "medium"]]);
    expect(invokeTuiKeybindingCommand("composer.increaseEffort", withEffort("medium"), harness.actions)).toBe(true);
    expect(set.at(-1)).toEqual(["effort", "high"]);
    expect(invokeTuiKeybindingCommand("composer.increaseEffort", withEffort("high"), harness.actions)).toBe(false);
    expect(set).toHaveLength(2);
  });
});

describe("D3:command:composer.stash", () => {
  function stashApp(harness: UiHarness, stashStore: ComposerStashStore): TestApp {
    const options: RenderComposerControlsBarOptions = { stashStore };
    return createTestApp({
      columns: 100,
      rows: 22,
      mouse: true,
      view(frame) {
        renderComposerControlsBar(frame, { x: 0, y: 10, columns: 100, rows: 1 }, harness.state, harness.actions, options);
      },
    });
  }

  test("Ctrl+S stashes a non-empty draft, then restores the newest stash into the empty composer", () => {
    const harness = createHarness({ composerDraft: "half-written prompt" });
    harness.actions.updateComposerDraft = (text) => {
      harness.calls.push(["updateComposerDraft", text]);
      harness.state = { ...harness.state, composerDraft: text };
    };
    const stashStore = new ComposerStashStore({ now: () => "2026-12-05T00:00:00.000Z" });
    const app = stashApp(harness, stashStore);
    const handler = createKeybindingAwareGlobalHandler(() => harness.state, () => harness.actions, { platform: "Linux" });

    // The composer registers the stash as it draws, so the key is dispatched against the frame it drew.
    expect(handler(ctrlKey("s"), app.frame)).toBe(true);
    expect(stashStore.list("t1").map((entry) => entry.text)).toEqual(["half-written prompt"]);
    expect(harness.state.composerDraft).toBe("");
    app.frame.redraw();
    app.settle();
    expect(app.screen()[10]).toContain("[stash: 1]");

    expect(handler(ctrlKey("s"), app.frame)).toBe(true);
    expect(harness.state.composerDraft).toBe("half-written prompt");
    expect(stashStore.count("t1")).toBe(0);
  });
});

describe("D3:command:modelPicker.nextProvider", () => {
  test("Ctrl+Shift+Down selects the next provider in the open picker", () => {
    const harness = pickerHarness();
    const app = pickerApp(harness);
    // The picker opens on Favorites, which lists favourites only.
    expect(screenText(app)).toContain("GPT-5.4");
    expect(screenText(app)).not.toContain("Opus 4");
    app.press("ctrl+shift+down");
    expect(screenText(app)).toContain("Opus 4");
    expect(screenText(app)).not.toContain("GPT-5.4");
    app.press("ctrl+shift+down");
    expect(screenText(app)).toContain("GPT-5.5");
    expect(screenText(app)).not.toContain("Opus 4");
  });
});

describe("D3:command:modelPicker.previousProvider", () => {
  test("Ctrl+Shift+Up selects the previous provider in the open picker", () => {
    const harness = pickerHarness();
    const app = pickerApp(harness);
    app.press("ctrl+shift+down");
    app.press("ctrl+shift+down");
    expect(screenText(app)).toContain("GPT-5.5");
    app.press("ctrl+shift+up");
    expect(screenText(app)).toContain("Opus 4");
    expect(screenText(app)).not.toContain("GPT-5.5");
  });
});

/** The open picker sits above the composer card, whose trigger also names the current model. */
function pickerRows(app: TestApp): string {
  return app.screen().slice(0, 16).join("\n");
}

describe("D6:action:model-picker-favorites-tab", () => {
  test("clicking the Favorites entry on the provider rail lists favourites from every provider", () => {
    const harness = pickerHarness();
    const app = pickerApp(harness);
    clickText(app, "Codex / OpenAI");
    expect(pickerRows(app)).toContain("GPT-5.5");
    expect(pickerRows(app)).not.toContain("Sonnet 4");
    clickText(app, "Favorites");
    const rows = pickerRows(app);
    expect(rows).toContain("GPT-5.4");
    expect(rows).toContain("Sonnet 4");
    expect(rows).not.toContain("GPT-5.5");
    expect(rows).not.toContain("Opus 4");
  });
});

describe("partial coverage (header-row close is not ported): D6:action:stash-menu-navigate-close", () => {
  function openStashMenu() {
    const harness = createHarness();
    const stashStore = new ComposerStashStore({ now: () => "2026-12-05T00:00:00.000Z" });
    stashStore.stash("t1", "oldest prompt");
    stashStore.stash("t1", "middle prompt");
    stashStore.stash("t1", "newest prompt");
    const options: RenderComposerControlsBarOptions = { stashStore };
    const app = createTestApp({
      columns: 100,
      rows: 24,
      mouse: true,
      view(frame) {
        renderComposerControlsBar(frame, { x: 0, y: 10, columns: 100, rows: 1 }, harness.state, harness.actions, options);
      },
    });
    clickText(app, "[stash: 3]");
    expect(screenText(app)).toContain("Stashed prompts");
    return { harness, app, stashStore };
  }

  test("Down moves the highlight to the next entry and Enter restores it", () => {
    const { harness, app, stashStore } = openStashMenu();
    app.press("down");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("middle prompt");
    expect(stashStore.list("t1").map((entry) => entry.text)).toEqual(["newest prompt", "oldest prompt"]);
  });

  test("Up from the first entry wraps to the last and Down from the last wraps to the first", () => {
    const wrapUp = openStashMenu();
    wrapUp.app.press("up");
    wrapUp.app.press("enter");
    expect(wrapUp.harness.state.composerDraft).toBe("oldest prompt");

    const wrapDown = openStashMenu();
    wrapDown.app.press("down");
    wrapDown.app.press("down");
    wrapDown.app.press("down");
    wrapDown.app.press("enter");
    expect(wrapDown.harness.state.composerDraft).toBe("newest prompt");
  });

  test("Escape closes the drawer without restoring anything", () => {
    const { harness, app, stashStore } = openStashMenu();
    app.press("escape");
    expect(screenText(app)).not.toContain("Stashed prompts");
    expect(harness.state.composerDraft).toBe("");
    expect(stashStore.count("t1")).toBe(3);
  });

  test("clicking outside the drawer closes it without restoring", () => {
    const { harness, app, stashStore } = openStashMenu();
    app.click(2, 1);
    expect(screenText(app)).not.toContain("Stashed prompts");
    expect(harness.state.composerDraft).toBe("");
    expect(stashStore.count("t1")).toBe(3);
  });
});

// ---------------------------------------------------------------------------------------------
// Global keybinding commands
// ---------------------------------------------------------------------------------------------

describe("D3:command:usage.open", () => {
  test("Ctrl+U (Mod+U) switches to the usage page", () => {
    const harness = createHarness();
    harness.actions.setActiveView = (view) => {
      harness.calls.push(["setActiveView", view]);
      harness.state = { ...harness.state, activeView: view };
    };
    const handler = createKeybindingAwareGlobalHandler(() => harness.state, () => harness.actions, { platform: "Linux" });
    expect(handler(ctrlKey("u"))).toBe(true);
    expect(harness.calls).toContainEqual(["setActiveView", "usage"]);
    expect(harness.state.activeView).toBe("usage");
  });
});

describe("D7a:command:rightPanel.toggle", () => {
  test("a server rule bound to rightPanel.toggle opens and closes the right panel", () => {
    const harness = createHarness({
      diffDrawerVisible: false,
      resolvedKeybindings: T3Shared.Keybindings.compileResolvedKeybindingsConfig([
        { key: "ctrl+x", command: "rightPanel.toggle" as never },
      ]),
    });
    const handler = createKeybindingAwareGlobalHandler(() => harness.state, () => harness.actions, { platform: "Linux" });
    expect(handler(ctrlKey("x"))).toBe(true);
    expect(harness.state.diffDrawerVisible).toBe(true);
    expect(handler(ctrlKey("x"))).toBe(true);
    expect(harness.state.diffDrawerVisible).toBe(false);
    expect(harness.calls.filter(([name]) => name === "toggleDiffDrawer")).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------------------------

function sidebarLocate(app: TestApp, value: string): { x: number; y: number } {
  const rows = app.screen();
  for (let y = 1; y < rows.length; y += 1) {
    const line = rows[y] ?? "";
    if (line.includes("Projects & Threads")) continue;
    const x = line.indexOf(value);
    if (x >= 0 && x < 44) return { x, y };
  }
  throw new Error(`sidebar text not visible: ${value}\n${screenText(app)}`);
}

describe("D4:action:thread-filter-by-project", () => {
  test("the thread menu's Filter by <project> narrows the sidebar and Show all projects removes it", () => {
    const harness = createHarness({ activeView: "threads", sidebarWidth: 44 });
    const app = createUiTestApp(harness, { columns: 110, rows: 28 });
    const sidebarRows = () => app.screen().map((row) => row.slice(0, 44)).join("\n");
    expect(sidebarRows()).toContain("Landing page");
    expect(sidebarRows()).toContain("Implement TUI");

    const openMenu = (title: string) => {
      const row = sidebarLocate(app, title);
      app.click(row.x, row.y);
      app.press("m");
    };
    openMenu("Implement TUI");
    expect(screenText(app)).toContain("Filter by t3code");
    clickText(app, "Filter by t3code");
    expect(sidebarRows()).toContain("Implement TUI");
    expect(sidebarRows()).toContain("Fix diff");
    expect(sidebarRows()).not.toContain("Landing page");

    openMenu("Implement TUI");
    expect(screenText(app)).toContain("Show all projects");
    expect(screenText(app)).not.toContain("Filter by t3code");
    clickText(app, "Show all projects");
    expect(sidebarRows()).toContain("Landing page");
    expect(sidebarRows()).toContain("Implement TUI");
  });
});

// ---------------------------------------------------------------------------------------------
// Thread details and right panel
// ---------------------------------------------------------------------------------------------

describe("D5b:action:thread-details-issue-row", () => {
  test("clicking an issue row in the inline thread details opens that issue's right-panel surface", () => {
    const harness = createHarness({
      sidebarVisible: false,
      issueEntries: [
        { key: "T3-1", displayKey: "T3-1", title: "Linked issue", projectId: "p1", state: "open" },
      ],
    } as Partial<TuiAppState>);
    harness.actions.openRightPanelSurface = (kind, key) => {
      harness.calls.push(["openRightPanelSurface", kind, key]);
    };
    const app = createUiTestApp(harness, { columns: 128, rows: 34 });
    expect(screenText(app)).toContain("T3-1: Linked issue");
    clickText(app, "T3-1: Linked issue");
    expect(harness.calls).toContainEqual(["openRightPanelSurface", "issue", "T3-1"]);
  });
});

function mountRightPanel(
  overrides: Parameters<typeof createParityHarness>[0] = {},
  options: RightPanelRenderOptions = {},
) {
  const harness = createParityHarness(overrides);
  const app = createTestApp({
    columns: 110,
    rows: 28,
    mouse: true,
    view: (frame) =>
      renderRightPanel(frame, frame.rect, harness.state, harness.actions, {
        highlighter: createPlainHighlighter(),
        colorMode: "ansi-adaptive",
        ...options,
      }),
  });
  const dispose = harness.subscribe(() => app.frame.redraw());
  return { app, harness, dispose };
}

/** Mounts the right panel on a real temp workspace holding `files`, with `open` already open as a file tab. */
function mountWorkspaceFile(files: Readonly<Record<string, string>>, open: string) {
  const root = mkdtempSync(join(tmpdir(), "t3-ported-row-proofs-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  const base = createParityState();
  const store = createRightPanelStore();
  const mounted = mountRightPanel(
    {
      projects: base.projects.map((project) => (project.id === "project-t3" ? { ...project, workspaceRoot: root } : project)),
      threads: base.threads.map((thread) => {
        const { worktreePath: _worktreePath, ...withoutWorktree } = thread;
        return thread.id === "thread-working" ? withoutWorktree : thread;
      }),
    },
    { rightPanelStore: store },
  );
  store.openFile(rightPanelThreadKeyFor(mounted.harness.state), open, null);
  mounted.app.frame.redraw();
  return {
    ...mounted,
    store,
    threadKey: rightPanelThreadKeyFor(mounted.harness.state),
    cleanup: () => {
      mounted.dispose();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("D7a:action:file-copy-contents", () => {
  test("c in the open file viewer copies the file's full contents", () => {
    const text = "export const alpha = 1;\nexport const beta = 2;\n";
    const { app, cleanup } = mountWorkspaceFile({ "notes.ts": text }, "notes.ts");
    expect(screenText(app)).toContain("export const alpha = 1;");
    app.press("c");
    expect(app.copied()).toEqual([text]);
    cleanup();
  });
});

describe("D7a:action:table-preview-copy-all", () => {
  test("copying a CSV file that scrolls past the viewport copies the whole file text, not just the visible rows", () => {
    const text = ["id,name,score", ...Array.from({ length: 120 }, (_, index) => `${index},row-${index},${index * 3}`)].join("\n") + "\n";
    const { app, cleanup } = mountWorkspaceFile({ "scores.csv": text }, "scores.csv");
    expect(screenText(app)).toContain("id,name,score");
    expect(screenText(app)).not.toContain("row-119");
    app.press("c");
    expect(app.copied()).toHaveLength(1);
    expect(app.copied()[0]).toBe(text);
    expect(app.copied()[0]).toContain("row-119");
    cleanup();
  });
});

describe("D7a:action:tab-context-menu-copy-path", () => {
  test("Copy path in a file tab's context menu copies the file's relative path", () => {
    const { app, cleanup } = mountWorkspaceFile({ "notes.ts": "export const alpha = 1;\n" }, "notes.ts");
    app.frame.focused = "t3-right-panel/tab-bar";
    app.press("m");
    expect(screenText(app)).toContain("Copy path");
    clickText(app, "Copy path");
    expect(app.copied()).toEqual(["notes.ts"]);
    cleanup();
  });
});

const PR_ENTRY = {
  key: "project-a:acme/api:7",
  projectId: "project-a",
  repository: "acme/api",
  number: 7,
  title: "Add right panel parity",
  state: "open",
  headBranch: "feat/rp",
  baseBranch: "main",
  author: "alice",
  url: "https://github.com/acme/api/pull/7",
};

const ISSUE_ENTRY = {
  key: "T3-99",
  displayKey: "T3-99",
  projectId: "project-a",
  title: "Parity issue",
  state: "open",
  url: "https://linear.app/acme/issue/T3-99",
};

describe("D7b:action:pr-copy-link-number", () => {
  test("the pull request surface copies the PR link and the PR number", () => {
    const store = createRightPanelStore();
    const { app, harness } = mountRightPanel({ pullRequestEntries: [PR_ENTRY] } as never, { rightPanelStore: store });
    store.openPullRequest(rightPanelThreadKeyFor(harness.state), { key: PR_ENTRY.key, number: 7, repository: "acme/api" });
    app.frame.redraw();
    clickText(app, "[Copy URL]");
    expect(app.copied().at(-1)).toBe("https://github.com/acme/api/pull/7");
    clickText(app, "[Copy ref]");
    expect(app.copied().at(-1)).toBe("#7");
  });
});

describe("D7c:action:issue-detail-open-external", () => {
  test("[Open URL] in the issue surface opens the issue's tracker URL in the system browser", () => {
    const store = createRightPanelStore();
    const opened: string[] = [];
    const { app, harness } = mountRightPanel(
      { issueEntries: [ISSUE_ENTRY] } as never,
      { rightPanelStore: store, onOpenExternalUrl: (url) => opened.push(url) },
    );
    store.openIssue(rightPanelThreadKeyFor(harness.state), { key: "T3-99" });
    app.frame.redraw();
    expect(screenText(app)).toContain("Parity issue");
    clickText(app, "[Open URL]");
    expect(opened).toEqual(["https://linear.app/acme/issue/T3-99"]);
  });

  test("o in the issues list opens the highlighted issue's URL", () => {
    const opened: string[] = [];
    const harness = createHarness({
      activeView: "issues",
      issueEntries: [{ ...ISSUE_ENTRY, projectId: "p1", tracker: "linear" }],
    } as Partial<TuiAppState>);
    const app = createUiTestApp(harness, {
      columns: 140,
      rows: 30,
      renderOptions: {
        renderWorkspaceView: (frame, rect, state, actions) =>
          renderWorkspaceView(frame, rect, state, actions, createT3Styles(frame), { onOpenExternalUrl: (url) => opened.push(url) }),
      },
    });
    app.press("tab");
    app.press("o");
    expect(opened).toEqual(["https://linear.app/acme/issue/T3-99"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Wire-level proofs: the real live store connects to an in-process fake T3 server (fake HTTP
// endpoints and a fake WebSocket speaking the Effect RPC JSON framing), and each test asserts the
// RPC requests the TUI really sends and what it does with the replies.
// ---------------------------------------------------------------------------------------------

type WireRequest = { readonly id: string | number; readonly tag: string; readonly payload: Record<string, unknown> };
type WireReply = { readonly stream: readonly unknown[] } | { readonly exit: unknown } | undefined;

const WIRE_PROJECT_ROOT = "/workspace/project";

const encodeConfig = Schema.encodeSync(ServerConfigSchema);
const encodeShellItem = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellStreamItem));
const encodeThreadItem = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));
const encodeProjection = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ThreadProjection));
const encodeConfigEvent = Schema.encodeSync(ServerConfigStreamEvent);

function wireConfig(settingsPatch: Record<string, unknown> = {}, capabilities: Record<string, unknown> = {}) {
  return {
    environment: {
      environmentId: "env-wire",
      label: "Wire env",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "3.0.0",
      capabilities: { repositoryIdentity: true, ...capabilities },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie", "bearer-access-token"],
      sessionCookieName: "t3_session",
    },
    cwd: "/tmp/workspace",
    keybindingsConfigPath: "/tmp/workspace/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/tmp/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
      otlpLogsEnabled: false,
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settingsPatch },
  } as never;
}

function runningRun() {
  return {
    id: "run-wire",
    threadId: v2ThreadId,
    ordinal: 1,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: "message-wire",
    rootNodeId: null,
    activeAttemptId: null,
    status: "running",
    requestedAt: v2Now,
    startedAt: v2Now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

interface WireHarness {
  readonly store: ReturnType<typeof createLiveTuiStore>;
  readonly requests: WireRequest[];
  /** Replaces the default reply for a method. */
  reply(tag: string, handler: (request: WireRequest) => WireReply): void;
  /** Pushes stream values to the newest open request of `tag`. */
  push(tag: string, values: readonly unknown[]): void;
  waitForRequest(tag: string, match?: (request: WireRequest) => boolean, count?: number): Promise<WireRequest>;
  requestsOf(tag: string): WireRequest[];
  waitFor(condition: () => boolean, label: string): Promise<void>;
}

async function pollUntil(condition: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function withWireStore(
  options: { readonly config?: unknown; readonly replies?: Readonly<Record<string, (request: WireRequest) => WireReply>> },
  body: (wire: WireHarness) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "t3-wire-proof-"));
  const requests: WireRequest[] = [];
  const handlers = new Map<string, (request: WireRequest) => WireReply>();
  const sockets: FakeSocket[] = [];
  const savedWebSocket = (globalThis as { WebSocket?: unknown }).WebSocket;
  const savedConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info };

  class FakeSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    private readonly listeners = new Map<string, Set<(event: unknown) => void>>();
    readonly streamIds = new Map<string, Array<string | number>>();
    constructor(readonly url: string) {
      sockets.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.emit("open", { type: "open" });
      }, 0);
    }
    addEventListener(type: string, listener: (event: unknown) => void) {
      (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(listener);
    }
    removeEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.get(type)?.delete(listener);
    }
    emit(type: string, event: unknown) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
    deliver(frame: unknown) {
      setTimeout(() => this.emit("message", { data: JSON.stringify(frame), type: "message" }), 0);
    }
    close() {
      this.readyState = 3;
      this.emit("close", { code: 1000, reason: "", type: "close" });
    }
    send(data: string) {
      const message = JSON.parse(data) as { _tag: string; id?: string | number; tag?: string; payload?: Record<string, unknown> };
      if (message._tag !== "Request" || message.tag === undefined || message.id === undefined) return;
      const request: WireRequest = { id: message.id, tag: message.tag, payload: message.payload ?? {} };
      requests.push(request);
      (this.streamIds.get(request.tag) ?? this.streamIds.set(request.tag, []).get(request.tag)!).push(request.id);
      const reply = handlers.get(request.tag)?.(request);
      if (reply === undefined) return;
      if ("stream" in reply) this.deliver({ _tag: "Chunk", requestId: request.id, values: reply.stream });
      else this.deliver({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: reply.exit } });
    }
  }

  const json = (value: unknown) =>
    new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/.well-known/t3/environment")) {
      return json({
        environmentId: "env-wire",
        label: "Wire env",
        platform: { os: "darwin", arch: "arm64" },
        serverVersion: "3.0.0",
        orchestrationProtocolVersion: 2,
        capabilities: { repositoryIdentity: false },
      });
    }
    if (url.endsWith("/api/auth/session")) return json({ authenticated: true });
    if (url.includes("/api/auth/websocket-ticket")) {
      return json({ ticket: "ticket", expiresAt: new Date(Date.now() + 60_000).toISOString() });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  handlers.set("subscribeServerConfig", () => ({
    stream: [{ version: 1, type: "snapshot", config: encodeConfig(options.config as never ?? wireConfig()) }],
  }));
  handlers.set("orchestration.subscribeShell", () => ({
    stream: [encodeShellItem({ kind: "snapshot", snapshot: v2ShellSnapshot } as never)],
  }));
  handlers.set("orchestration.subscribeThread", () => ({
    stream: [
      encodeThreadItem({ kind: "snapshot", snapshotSequence: 1, projection: v2Projection } as never),
      encodeThreadItem({ kind: "synchronized" } as never),
    ],
  }));
  handlers.set("orchestration.dispatchCommand", () => ({ exit: { sequence: 1 } }));
  for (const [tag, handler] of Object.entries(options.replies ?? {})) handlers.set(tag, handler);

  (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  const quiet = () => undefined;
  console.log = quiet;
  console.warn = quiet;
  console.error = quiet;
  console.info = quiet;
  const previousHome = process.env.T3_HOME;
  const previousConfig = process.env.T3_TUI_CONFIG_DIR;
  process.env.T3_HOME = join(root, "home");
  process.env.T3_TUI_CONFIG_DIR = join(root, "tui-config");
  const store = createLiveTuiStore({
    argv: ["--url", "http://t3.test:1", "--token", "token"],
    env: { T3_HOME: join(root, "home"), T3_TUI_CONFIG_DIR: join(root, "tui-config") },
    configDir: join(root, "tui-config"),
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
    fetchImpl,
  });
  const wire: WireHarness = {
    store,
    requests,
    reply: (tag, handler) => void handlers.set(tag, handler),
    push: (tag, values) => {
      for (const socket of sockets) {
        const ids = socket.streamIds.get(tag);
        const id = ids?.at(-1);
        if (id !== undefined) socket.deliver({ _tag: "Chunk", requestId: id, values });
      }
    },
    requestsOf: (tag) => requests.filter((request) => request.tag === tag),
    waitForRequest: async (tag, match = () => true, count = 1) => {
      await pollUntil(() => requests.filter((request) => request.tag === tag && match(request)).length >= count, `a ${tag} request`);
      return requests.filter((request) => request.tag === tag && match(request))[count - 1]!;
    },
    waitFor: pollUntil,
  };
  try {
    await pollUntil(() => store.getState().connection.phase === "connected" && store.getState().threads.length > 0, "the connection and shell snapshot");
    await body(wire);
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 50));
    store.dispose();
    await new Promise((resolve) => setTimeout(resolve, 50));
    (globalThis as { WebSocket?: unknown }).WebSocket = savedWebSocket;
    Object.assign(console, savedConsole);
    if (previousHome === undefined) delete process.env.T3_HOME;
    else process.env.T3_HOME = previousHome;
    if (previousConfig === undefined) delete process.env.T3_TUI_CONFIG_DIR;
    else process.env.T3_TUI_CONFIG_DIR = previousConfig;
    rmSync(root, { recursive: true, force: true });
  }
}

describe("D5b:rpc:subscribeServerConfig", () => {
  test("a connected session subscribes to the server config stream and applies its snapshot and settings updates", async () => {
    await withWireStore({ config: wireConfig({ addProjectBaseDirectory: "/base/one" }) }, async (wire) => {
      const request = await wire.waitForRequest("subscribeServerConfig");
      expect(request.payload).toMatchObject({ providerCatalogsOnDemand: true });
      await wire.waitFor(() => wire.store.getState().serverConfig?.settings.addProjectBaseDirectory === "/base/one", "the config snapshot");
      expect(wire.store.getState().connection.environmentName).toBe("Wire env");

      wire.push("subscribeServerConfig", [
        encodeConfigEvent({
          version: 1,
          type: "settingsUpdated",
          payload: { settings: { ...DEFAULT_SERVER_SETTINGS, addProjectBaseDirectory: "/base/two" } },
        } as never),
      ]);
      await wire.waitFor(() => wire.store.getState().serverConfig?.settings.addProjectBaseDirectory === "/base/two", "the settings update");
    });
  });
});

function backgroundCommandItem(runId: string) {
  return {
    id: "background-command",
    threadId: v2ThreadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: null,
    startedAt: v2Now,
    completedAt: null,
    updatedAt: v2Now,
    type: "command_execution",
    input: "bun run dev",
  };
}

describe("D4:rpc:orchestration.subscribeThread", () => {
  test("opening a thread subscribes to that thread's stream and projects its snapshot", async () => {
    await withWireStore({}, async (wire) => {
      wire.store.actions.selectThread(String(v2ThreadId));
      const request = await wire.waitForRequest("orchestration.subscribeThread");
      expect(request.payload).toMatchObject({ threadId: String(v2ThreadId) });
      await wire.waitFor(
        () => wire.store.getState().activeThreadProjection?.thread.id === v2ThreadId,
        "the thread snapshot to reach the projection",
      );
      expect(wire.store.getState().activeThreadId).toBe(String(v2ThreadId));
    });
  });
});

describe("D5b:rpc:cmd.run.interrupt", () => {
  test("Stop on a server without thread.stop reads the runs and interrupts the running run with holdQueue", async () => {
    await withWireStore({}, async (wire) => {
      wire.reply("orchestration.getThreadProjection", () => ({
        exit: encodeProjection({ ...v2Projection, runs: [runningRun()] } as never),
      }));
      wire.store.actions.selectThread(String(v2ThreadId));
      await wire.waitForRequest("orchestration.subscribeThread");
      wire.store.actions.stopActiveRun?.();
      const read = await wire.waitForRequest("orchestration.getThreadProjection");
      expect(read.payload).toMatchObject({ threadId: String(v2ThreadId), fields: expect.arrayContaining(["runs"]) });
      const interrupt = await wire.waitForRequest(
        "orchestration.dispatchCommand",
        (request) => request.payload.type === "run.interrupt",
      );
      expect(interrupt.payload).toMatchObject({ type: "run.interrupt", threadId: String(v2ThreadId), runId: "run-wire", holdQueue: true });
      expect(wire.requestsOf("orchestration.dispatchCommand").some((request) => request.payload.type === "thread.stop")).toBe(false);
    });
  });

  test("Stop on a server that advertises thread.stop dispatches thread.stop instead", async () => {
    await withWireStore({ config: wireConfig({}, { threadStop: true }) }, async (wire) => {
      wire.store.actions.selectThread(String(v2ThreadId));
      await wire.waitForRequest("orchestration.subscribeThread");
      wire.store.actions.stopActiveRun?.();
      const stop = await wire.waitForRequest(
        "orchestration.dispatchCommand",
        (request) => request.payload.type === "thread.stop",
      );
      expect(stop.payload).toMatchObject({ type: "thread.stop", threadId: String(v2ThreadId) });
      expect(wire.requestsOf("orchestration.dispatchCommand").some((request) => request.payload.type === "run.interrupt")).toBe(false);
    });
  });
});

describe("D4:rpc:orchestration.getTurnItem", () => {
  test("Stop asks the server for each still-running background turn item of the open thread", async () => {
    const replies = {
      "orchestration.subscribeThread": () => ({
        stream: [
          encodeThreadItem({
            kind: "snapshot",
            snapshotSequence: 1,
            projection: { ...v2Projection, turnItems: [backgroundCommandItem("run-wire")] },
          } as never),
          encodeThreadItem({ kind: "synchronized" } as never),
        ],
      }),
      "orchestration.getThreadProjection": () => ({ exit: encodeProjection(v2Projection as never) }),
    };
    await withWireStore({ replies }, async (wire) => {
      await wire.waitForRequest("orchestration.subscribeThread");
      await wire.waitFor(
        () => (wire.store.getState().activeThreadProjection?.turnItems.length ?? 0) > 0,
        "the background item in the thread projection",
      );
      wire.store.actions.stopActiveRun?.();
      const lookup = await wire.waitForRequest("orchestration.getTurnItem");
      expect(lookup.payload).toEqual({ threadId: String(v2ThreadId), itemId: "background-command" });
    });
  });
});

describe("D5a:rpc:orchestration.getThreadProjection", () => {
  test("rewind reads the thread's checkpoints and scopes first, and dispatches no rollback without a ready checkpoint", async () => {
    await withWireStore({}, async (wire) => {
      wire.reply("orchestration.getThreadProjection", () => ({ exit: encodeProjection(v2Projection as never) }));
      await wire.store.actions.revertCheckpoint?.({ threadId: String(v2ThreadId), turnCount: 1, restoreFiles: true });
      const read = await wire.waitForRequest("orchestration.getThreadProjection");
      expect(read.payload).toMatchObject({
        threadId: String(v2ThreadId),
        fields: expect.arrayContaining(["checkpoints", "checkpointScopes"]),
      });
      expect(wire.requestsOf("orchestration.dispatchCommand").some((request) => request.payload.type === "checkpoint.rollback")).toBe(false);
      expect(wire.store.getState().statusMessage).toContain("Rewind failed");
    });
  });
});

describe("D3:rpc:filesystem.browse", () => {
  test("browsing a folder sends filesystem.browse with the partial path and returns the listed entries", async () => {
    await withWireStore({}, async (wire) => {
      wire.reply("filesystem.browse", (request) =>
        request.payload.partialPath === "/work/"
          ? { exit: { parentPath: "/work/", entries: [{ name: "alpha", fullPath: "/work/alpha" }, { name: "beta", fullPath: "/work/beta" }] } }
          : undefined,
      );
      const result = await wire.store.actions.browseFilesystem?.({ environmentId: "env-wire", partialPath: "/work/", cwd: "/work" });
      const request = await wire.waitForRequest("filesystem.browse", (candidate) => candidate.payload.partialPath === "/work/");
      expect(request.payload).toEqual({ partialPath: "/work/", cwd: "/work" });
      expect(result).toEqual({
        parentPath: "/work/",
        entries: [{ name: "alpha", fullPath: "/work/alpha" }, { name: "beta", fullPath: "/work/beta" }],
      });
    });
  });
});

describe("D7c:action:issues-refresh", () => {
  test("refreshing the issues view re-reads issues.list with the open filter and limit 100", async () => {
    await withWireStore({}, async (wire) => {
      const emptyList = { viewers: {}, trackers: [], entries: [], errors: [], nextCursors: {} };
      wire.reply("issues.list", () => ({ exit: emptyList }));
      wire.store.actions.setActiveView?.("issues");
      await wire.waitForRequest("issues.list");
      await new Promise((resolve) => setTimeout(resolve, 100));
      const before = wire.requestsOf("issues.list").length;
      wire.store.actions.refreshWorkspaceView?.("issues");
      await wire.waitFor(() => wire.requestsOf("issues.list").length > before, "a second issues.list request");
      expect(wire.requestsOf("issues.list").at(-1)?.payload).toEqual({ state: "open", limit: 100 });
    });
  });
});

describe("D7a:rpc:orchestration.searchThreads", () => {
  test("a message search sends orchestration.searchThreads with the query and the project scope", async () => {
    await withWireStore({}, async (wire) => {
      wire.reply("orchestration.searchThreads", () => ({
        exit: {
          matches: [
            {
              threadId: String(v2ThreadId),
              projectId: "project-v2",
              source: "user",
              snippet: "needle in a message body",
              messageCreatedAt: "2026-06-20T00:00:00.000Z",
            },
          ],
        },
      }));
      const orchestration = wire.store.liveServices!.orchestration;
      const controller = createThreadSearchController<unknown>({
        registry: wire.store.registry,
        environmentIds: ["env-wire" as never],
        initialThreads: [],
        scopeAtom: Atom.make({ projectIdsByEnvironment: { "env-wire": ["project-v2" as never] } }),
        debounceMs: 0,
        getSearchAtom: (environmentId, input) => (orchestration.threadSearch as never as (target: unknown) => never)({ environmentId, input }),
      });
      controller.open();
      controller.setQuery("needle");
      controller.results();
      const request = await wire.waitForRequest("orchestration.searchThreads");
      expect(request.payload).toMatchObject({ query: "needle", projectIds: ["project-v2"] });
      controller.dispose();
    });
  });
});
