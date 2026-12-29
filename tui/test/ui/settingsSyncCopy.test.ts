/**
 * The settings pages against web's copy and placement at the pinned upstream: which page and section a row
 * is on, the rows upstream added, and the rules that show or lock them.
 */
import { describe, expect, test } from "bun:test";

import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type ClientSettings,
  type ServerConfig,
} from "../../src/t3-bridge/index.ts";
import { buildSettingsRows, searchSettingsRows, type SettingRow, type SettingsCategoryValue } from "../../src/ui/settings/catalog.ts";
import { isSettingsScopeRow } from "../../src/ui/settings/scopeRows.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import type { TuiAppState } from "../../src/ui/index.ts";
import { createHarness, recordSettingsWrites, scopedSettingsPatches, type UiHarness } from "./testUtils.ts";

function config(settings: Record<string, unknown> = {}, capabilities: Record<string, unknown> = {}): ServerConfig {
  return {
    environment: { label: "test-env", serverVersion: "3.0.0", capabilities },
    settings: { ...DEFAULT_SERVER_SETTINGS, ...settings },
    keybindings: [],
    issues: [],
    providers: [],
  } as unknown as ServerConfig;
}

function settingsHarness(initial: Partial<TuiAppState> = {}, client: Partial<ClientSettings> = {}): UiHarness {
  const harness = createHarness({
    modal: { kind: "settings" },
    clientSettings: { ...DEFAULT_CLIENT_SETTINGS, ...client },
    serverConfig: config(),
    ...initial,
  });
  harness.actions.updateClientSettings = (patch) => void harness.calls.push(["updateClientSettings", patch]);
  recordSettingsWrites(harness);
  return harness;
}

const rowsOf = (harness: UiHarness) => buildSettingsRows(harness.state, harness.actions);
const pageRows = (harness: UiHarness, category: SettingsCategoryValue) =>
  rowsOf(harness).filter((row) => row.category === category && !isSettingsScopeRow(row));
const byId = (harness: UiHarness, id: string): SettingRow | undefined => rowsOf(harness).find((row) => row.id === id);
const labels = (rows: readonly SettingRow[]) => rows.map((row) => (row.kind === "section" ? `# ${row.label}` : row.label));

describe("General (web GeneralSettingsPanel)", () => {
  test("notifications read in web's order, and Only when a thread needs you is locked while they are off", () => {
    const off = settingsHarness();
    expect(labels(pageRows(off, "general")).slice(0, 4)).toEqual([
      "# Notifications",
      "Thread notifications",
      "Only when a thread needs you",
      "In-app notifications",
    ]);
    const locked = byId(off, "client.notificationsOnlyWhenNeeded")!;
    expect([locked.readOnly, locked.run, locked.description]).toEqual([true, undefined, "Approvals, questions and failures. Finished turns stay quiet."]);

    const on = settingsHarness({}, { notificationMode: "notifications" });
    byId(on, "client.notificationsOnlyWhenNeeded")!.run!(1);
    expect(on.calls).toContainEqual(["updateClientSettings", { notificationsOnlyWhenNeeded: true }]);
  });
});

describe("Threads (web ThreadsSettingsPanel)", () => {
  test("sections and labels follow web's order, with Suggest next prompt under Text generation", () => {
    const rows = labels(pageRows(settingsHarness(), "threads"));
    expect(rows.filter((label) => label.startsWith("# "))).toEqual([
      "# New projects",
      "# New threads",
      "# Snooze",
      "# Usage limits",
      "# Auto-settle",
      "# Text generation",
    ]);
    expect(rows.slice(1, 3)).toEqual(["Add project starts in", "Clone into host folders"]);
    expect(rows.slice(4, 7)).toEqual(["Model", "Permissions", "Workspace"]);
    expect(rows).toContain("Resume after usage limits");
    expect(rows).toContain("Snooze until limits reset");
    expect(rows.slice(rows.indexOf("# Text generation") + 1)).toEqual(["Suggest next prompt", "Thread title instructions", "Response streaming"]);
  });

  test("search still answers to web's search titles", () => {
    const harness = settingsHarness();
    const titles = searchSettingsRows("default model", rowsOf(harness)).map((result) => result.title);
    expect(titles[0]).toBe("Default model");
  });
});

describe("Labs (web LabsSettingsPanel)", () => {
  test("the experimental warning stays until it is dismissed on this device", () => {
    const harness = settingsHarness();
    const notice = byId(harness, "client.labsWarningAccepted")!;
    expect([notice.label, notice.description]).toEqual([
      "These are EXPERIMENTAL features.",
      "Things here can break, change and disappear at any point",
    ]);
    notice.run!(1);
    expect(harness.calls).toContainEqual(["updateClientSettings", { labsWarningAccepted: true }]);
    expect(byId(settingsHarness({}, { labsWarningAccepted: true }), "client.labsWarningAccepted")).toBeUndefined();
  });

  test("Delete old tool calls appears only where the server honors it, and saves deleteOldToolCalls", () => {
    expect(byId(settingsHarness(), "server.deleteOldToolCalls")).toBeUndefined();
    const harness = settingsHarness({ serverConfig: config({}, { deleteOldToolCalls: true }) });
    const row = byId(harness, "server.deleteOldToolCalls")!;
    expect([row.category, row.label, row.valueText]).toEqual(["labs", "Delete old tool calls", "Off"]);
    row.run!(1);
    expect(scopedSettingsPatches(harness)).toContainEqual({ deleteOldToolCalls: true });
  });
});

describe("Providers advanced (web CompactIdleThreadsRow)", () => {
  test("Never is offered only when the server can store the idle compaction mode", () => {
    const modern = byId(settingsHarness({ serverConfig: config({ idleCompaction: "onReturn" }) }), "server.idleCompaction")!;
    expect(modern.choiceLabels).toContain("Never");
    const { idleCompaction: _mode, ...legacy } = DEFAULT_SERVER_SETTINGS;
    const older = settingsHarness({ serverConfig: { ...config(), settings: legacy } as unknown as ServerConfig });
    expect(byId(older, "server.idleCompaction")!.choiceLabels).toEqual(["When you return", "Before the cache expires (beta)"]);
  });
});

describe("Source control (web ProjectDefaultsSettings)", () => {
  test("the merge method offers web's three methods after Last selected", () => {
    const row = byId(settingsHarness(), "server.pullRequestMergeMethod")!;
    expect(row.choiceLabels).toEqual(["Last selected", "Merge", "Squash and merge", "Rebase and merge"]);
  });
});

describe("Commit and pull request writing (web SourceControlWritingSettings)", () => {
  /** A project that overrides only the templates switch, or the writing mode as well. */
  const projectHarness = (override: Record<string, unknown>) => {
    const serverConfig = config({
      projectSettingsOverrides: { "p-a": { sourceControlWritingStyle: { ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle, ...override } } },
    });
    const harness = settingsHarness({
      serverConfig,
      rawProjects: [{ environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null, scripts: [], createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z" }] as never,
      environments: [{ environmentId: "env-a", label: "Laptop", phase: "connected", serverConfig, settingsWriteAllowed: true }] as never,
    });
    const groups = settingsScopeContextOf(harness.state, "scoped").groups;
    harness.state = { ...harness.state, settingsScope: { project: groups[0]!.projectKey } };
    harness.actions.clearScopedSettings = async (keys, field) => void harness.calls.push(["clearScopedSettings", keys, field]);
    return harness;
  };

  test("its reset covers the mode and instructions, leaving the templates switch to its own row", () => {
    expect(byId(projectHarness({ followChangeRequestTemplates: false }), "server.sourceControlWritingStyle")!.reset).toBeUndefined();
    const harness = projectHarness({ mode: "conventional_commits" });
    byId(harness, "server.sourceControlWritingStyle")!.reset!();
    expect(harness.calls).toContainEqual(["clearScopedSettings", ["sourceControlWritingStyle"], ["mode", "customInstructions"]]);
  });
});
