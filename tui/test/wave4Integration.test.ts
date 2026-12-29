import { describe, expect, test } from "bun:test";
import { widthOf } from "tui";
import { Atom } from "effect/reactivity";
import * as DateTime from "effect/DateTime";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "../src/t3-bridge/index.ts";
import { clickText, createParityHarness, mountParityApp, screenText } from "./parity/harness.ts";
import { createLiveTtyOutput } from "../src/platform/liveTtyOutput.ts";
import { createNativeMarkdownBackend } from "../src/diff/nativeMarkdown.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../src/state/rightPanelStore.ts";

function installWave4Actions(harness: ReturnType<typeof createParityHarness>): void {
  harness.actions.toggleTerminalDrawer = () => {
    harness.setState((state) => ({ ...state, terminalDrawerVisible: !state.terminalDrawerVisible }));
  };
  harness.actions.toggleDiffDrawer = () => {
    harness.setState((state) => ({ ...state, diffDrawerVisible: !state.diffDrawerVisible }));
  };
  harness.actions.openSettings = () => {
    harness.setState((state) => ({ ...state, modal: { kind: "settings" } }));
  };
  harness.actions.selectEnvironment = (environmentId) => {
    harness.setState((state) => ({ ...state, activeEnvironmentId: environmentId }));
  };
}

function wave4ShelfThread(id: string, settledDay: number) {
  const environmentId = EnvironmentId.make("env-local");
  const projectId = ProjectId.make("project-t3");
  const createdAt = DateTime.makeUnsafe(0);
  const source = {
    id: ThreadId.make(id), projectId, title: id, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null,
    activeProviderThreadId: null, latestRunId: null, status: "idle", pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null,
    itemCount: 0, visibleItemCount: 0, pullRequests: [], issues: [], latestUserMessageAt: null,
    createdAt, updatedAt: createdAt, archivedAt: null, settledOverride: "settled",
    settledAt: DateTime.makeUnsafe(settledDay * 86_400_000), unsettledAt: null,
    snoozedUntil: null, snoozedAt: null, pinnedAt: null, deletedAt: null,
  };
  return {
    environmentId, id: ThreadId.make(id), projectId, title: id, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null,
    activeProviderThreadId: null, latestRun: null, runtime: null, latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null, hasPendingApprovals: false, hasPendingUserInput: false,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null,
    itemCount: 0, visibleItemCount: 0, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null, settledOverride: "settled", settledAt: DateTime.formatIso(DateTime.makeUnsafe(settledDay * 86_400_000)),
    unsettledAt: null, snoozedUntil: null, snoozedAt: null, pinnedAt: null, pinOrderKey: null, activeOrderKey: null,
    pullRequests: [], deletedAt: null, source,
  } as never;
}

describe("Wave 4 integrated app shell", () => {
  test("TopBar renders sidebar/panel controls without Settings or Env duplicates; Panel dispatches", () => {
    const harness = createParityHarness();
    installWave4Actions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    const topBar = app.screen()[0] ?? "";
    expect(topBar).toContain("≡");
    expect(topBar).toContain("Panel");
    // Wave 9 parity: no duplicate [⚙] and no invented [Env: name ▾] switcher in the TopBar.
    expect(topBar).not.toContain("⚙");
    expect(topBar).not.toContain("Env:");
    expect(screenText(app)).not.toContain("Env:");
    clickText(app, "Panel");
    expect(harness.state.diffDrawerVisible).toBe(true);
    expect(harness.state.modal?.kind).not.toBe("settings");
  });

  test("Settings opens from the sidebar footer [⚙] and Ctrl+, instead of a TopBar button", () => {
    const harness = createParityHarness();
    installWave4Actions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    const rows = app.screen();
    const footerRow = rows.findIndex((line, y) => y >= 1 && line.slice(0, 40).includes("⚙"));
    expect(footerRow).toBeGreaterThan(0);
    app.click(widthOf(rows[footerRow]!.slice(0, rows[footerRow]!.indexOf("⚙"))), footerRow);
    expect(harness.state.modal?.kind).toBe("settings");

    const second = createParityHarness();
    installWave4Actions(second);
    const secondApp = mountParityApp(second, { columns: 120, rows: 32 });
    secondApp.press("ctrl+,");
    expect(second.state.modal?.kind).toBe("settings");
  });

  test("command palette ArrowDown/ArrowUp + Enter executes the highlighted item on an opaque surface", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    app.press("ctrl+k");
    expect(screenText(app)).toContain("Command Palette");
    expect(app.frame.focused).toBe("t3-command-palette-input/field");
    app.press("down");
    app.press("down");
    app.press("up");
    app.press("enter");
    expect(harness.state.modal.kind).toBe("connect");
  });

  test("provider skills and slash commands render in composer autocomplete", () => {
    const harness = createParityHarness();
    harness.setState((state) => ({
      ...state,
      serverConfig: {
        ...(state.serverConfig ?? {}),
        settings: { ...((state.serverConfig as { settings?: Record<string, unknown> } | null)?.settings ?? {}) },
        providers: [{
          instanceId: "claude",
          enabled: true,
          installed: true,
          status: "ready",
          models: [],
          skills: [{ name: "review", displayName: "Review Changes", description: "Review the diff", path: "/skills/review/SKILL.md", enabled: true }],
          slashCommands: [{ name: "inspect", description: "Inspect the workspace" }],
          workspaceSnapshots: [],
        }],
      } as never,
    }));
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    clickText(app, "Ask anything. @ files");
    app.type("$rev");
    expect(screenText(app)).toContain("Review");
    app.press("escape");
    for (let index = 0; index < 4; index += 1) app.press("backspace");
    app.type("/insp");
    expect(screenText(app)).toContain("inspect");
  });

  test("unified model picker opens from the single model pill and supports search/enter", () => {
    const harness = createParityHarness();
    harness.setState((state) => ({
      ...state,
      settings: {
        ...state.settings,
        providerModels: [
          { provider: "codex", providerLabel: "Codex / OpenAI", model: "gpt-5.3", label: "GPT-5.3", contextWindow: "272k", capabilities: ["reasoning"], reasoningEffortOptions: ["low", "medium", "high"] },
          { provider: "claude", providerLabel: "Claude", model: "claude-sonnet-4.5", label: "Sonnet 4.5", contextWindow: "200k", capabilities: ["reasoning"], reasoningEffortOptions: ["low", "medium", "high"] },
        ],
      },
    }));
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    expect(screenText(app)).not.toContain("[effort:");
    clickText(app, "GPT-5.3 ▾");
    expect(screenText(app)).toContain("Providers");
    expect(screenText(app)).toContain("Search models...");
    expect(screenText(app)).toContain("Favorites");
    expect(screenText(app)).not.toContain("Provider / Model");
    app.type("sonnet");
    expect(screenText(app)).toContain("Sonnet 4.5");
    expect(screenText(app)).not.toContain("GPT-5.3  ");
    app.press("enter");
    expect(harness.state.settings.defaultModel).toBe("claude-sonnet-4.5");
  });

  test("ctrl+j enters the terminal viewport and restores composer focus on close", () => {
    const harness = createParityHarness();
    installWave4Actions(harness);
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    clickText(app, "Ask anything. @ files");
    app.press("ctrl+j");
    expect(harness.state.terminalDrawerVisible).toBe(true);
    expect(app.frame.focused).toContain("t3-terminal-drawer");
    app.press("ctrl+j");
    expect(harness.state.terminalDrawerVisible).toBe(false);
    expect(app.frame.focused).toContain("composer");
  });

  test("native markdown AST backend loads and integrated transcript renders rich markdown with copy affordance", () => {
    expect(createNativeMarkdownBackend()?.renderAst?.("# Wave 4", 80)?.blocks[0]?.kind).toBe("heading");
    const harness = createParityHarness();
    harness.setState((state) => ({
      ...state,
      messages: [{
        id: "wave4-markdown",
        role: "assistant",
        text: "> [!NOTE]\n> Ship it\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n\n```ts\nconst wave4 = true;\n```\n\n[src/app.ts](src/app.ts#L10), [child thread](t3-thread://v1/thread-settled), and https://t3.codes",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      }],
    }));
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    const screen = screenText(app);
    expect(screen).toContain("Ship it");
    expect(screen).toContain("done");
    expect(screen).toContain("const wave4");
    expect(screen).toContain("[copy]");
    expect(screen).toContain("https://t3.codes");
  });

  test("markdown copy, workspace file, thread, and external link hit targets dispatch their actions", () => {
    const harness = createParityHarness();
    const opened: string[] = [];
    harness.setState((state) => ({
      ...state,
      diffDrawerVisible: false,
      clientSettings: { ...state.clientSettings, fileLinkOpenTarget: "panel" } as never,
      messages: [{
        id: "wave4-links",
        role: "assistant",
        text: "```ts\nconst copied = true;\n```\n\nOpen [src/app.ts](src/app.ts#L10), jump to [child thread](t3-thread://v1/thread-settled), then visit https://t3.codes/docs.",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      }],
    }));
    const app = mountParityApp(harness, {
      columns: 120,
      rows: 32,
      integrated: { onOpenExternalUrl: (url) => opened.push(url) },
    });

    const screenLines = screenText(app).split("\n");
    const copyRow = screenLines.findIndex((line) => line.includes("╭─ ts"));
    expect(copyRow).toBeGreaterThanOrEqual(0);
    const copyColumn = screenLines[copyRow]?.indexOf("[copy]") ?? -1;
    expect(copyColumn).toBeGreaterThanOrEqual(0);
    app.click(widthOf(screenLines[copyRow]?.slice(0, copyColumn) ?? ""), copyRow);
    expect(app.copied().at(-1)).toBe("const copied = true;");

    const filePoint = app.find("app.ts · L10");
    expect(filePoint).not.toBeNull();
    app.click(filePoint!.x, filePoint!.y);
    const panelStore = getRightPanelStoreForIntegrationKey(harness.actions);
    const fileSurface = panelStore.activeSurface(rightPanelThreadKeyFor(harness.state));
    expect(fileSurface?.kind).toBe("file");
    expect(harness.state.diffDrawerVisible).toBe(true);

    const threadPoint = app.find("child thread");
    expect(threadPoint).not.toBeNull();
    app.click(threadPoint!.x, threadPoint!.y);
    expect(harness.state.activeThreadId).toBe("thread-settled");

    const externalPoint = app.find("https://t3.codes/docs");
    expect(externalPoint).not.toBeNull();
    app.click(externalPoint!.x, externalPoint!.y);
    expect(opened).toContain("https://t3.codes/docs");
  });

  test("older settled shelf reports 870 collapsed and grows pages from the integrated sidebar", () => {
    const harness = createParityHarness();
    const initialRows = Array.from({ length: 10 }, (_, index) => wave4ShelfThread(`recent-${index}`, 60 + index));
    const olderRows = Array.from({ length: 25 }, (_, index) => wave4ShelfThread(`older-${index}`, 50 - index));
    let visibleCount = 10;
    let expanded = false;
    const allRows = [...initialRows, ...olderRows];
    const stateAtom = Atom.make({});
    const navigationAtom = Atom.make(initialRows.map((row) => (row as { source: unknown }).source));
    const shelf = {
      stateAtom,
      navigationThreadShellsAtom: navigationAtom,
      get threads() { return allRows.slice(0, visibleCount); },
      scopes: [], pages: new Map(), environments: new Map(), frontier: null,
      get listedCount() { return visibleCount; }, loading: false, failed: false,
      isListed: () => true,
      unloadedCount: () => 870 - visibleCount,
      retry: () => undefined,
      setScope: () => undefined,
      setExpanded: (value: boolean) => { expanded = value; },
      setVisibleCount: (value: number) => {
        visibleCount = Math.min(allRows.length, value);
        if (expanded && value >= 35) {
          const registry = harness.actions as never;
          void registry;
        }
      },
      dispose: () => undefined,
    } as never;
    harness.setState((state) => ({
      ...state,
      clientSettings: { ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false },
      rawProjects: [{
        id: ProjectId.make("project-t3"), environmentId: EnvironmentId.make("env-local"), title: "t3code",
        workspaceRoot: "/workspace/t3code", repositoryIdentity: null, defaultModelSelection: null, scripts: [],
        pinnedAt: null, archivedAt: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      } as never],
      rawThreadShells: initialRows,
    }));
    const app = mountParityApp(harness, { columns: 120, rows: 32, integrated: { olderSettledShelf: shelf } });
    expect(screenText(app)).toMatch(/Settled {2}870/);
    clickText(app, "Settled  870");
    expect(expanded).toBe(true);
    expect(screenText(app)).toContain("Show 25 more");
    clickText(app, "Show 25 more");
    expect(visibleCount).toBe(35);
  });

  test("integrated shell reflows from 120x32 to 72x26 without row overflow", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 32 });
    app.resize(72, 26);
    const lines = screenText(app).split("\n");
    expect(lines.length).toBe(26);
    for (const line of lines) expect(widthOf(line)).toBeLessThanOrEqual(72);
    expect(screenText(app)).toContain("t3code");
    expect(screenText(app)).toContain("Ask anything");
    expect(screenText(app)).toContain("[↑ Send]");
  });

  test("live tty output reads native winsize and emits a resize without writing extra rows", () => {
    let columns = 120;
    let rows = 32;
    const listeners = new Set<() => void>();
    const base = {
      isTTY: true,
      get columns() { return columns; },
      get rows() { return rows; },
      write() { return true; },
      on(_event: "resize", listener: () => void) { listeners.add(listener); },
      off(_event: "resize", listener: () => void) { listeners.delete(listener); },
      removeListener(_event: "resize", listener: () => void) { listeners.delete(listener); },
    };
    const output = createLiveTtyOutput({ baseOutput: base, readWinsize: () => ({ columns, rows }), pollIntervalMs: 10_000 });
    let resized = false;
    output.on("resize", () => { resized = true; });
    expect(output.columns).toBe(120);
    expect(output.rows).toBe(32);
    columns = 72;
    rows = 26;
    expect(output.checkResizeNow()).toBe(true);
    expect(resized).toBe(true);
    expect(output.columns).toBe(72);
    expect(output.rows).toBe(26);
    output.dispose();
  });
});
