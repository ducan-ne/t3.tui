/**
 * Settings › Archive (web `ArchivedThreadsPanel`): what the page shows for the archived threads the runtime
 * publishes, the keys that reach Unarchive and Delete, settings search, and the category routing that opens
 * Settings on a page.
 */
import { describe, expect, test } from "bun:test";
import * as DateTime from "effect/DateTime";

import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { archivedThreadsEnvironmentKey, type ArchivedThreadsActions, type ArchivedThreadsView } from "../../src/state/archivedThreads.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../../src/ui/index.ts";
import { buildSettingsRows, searchSettingsRows } from "../../src/ui/settings/catalog.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function config(label: string): ServerConfig {
  return {
    environment: { label, serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: label } },
    settings: DEFAULT_SERVER_SETTINGS,
    keybindings: [],
    issues: [],
    providers: [],
  } as unknown as ServerConfig;
}

function environment(environmentId: string, label: string): TuiEnvironmentSummary {
  return {
    environmentId,
    label,
    phase: "connected",
    serverConfig: config(label),
    settingsWriteAllowed: true,
    providerOperateAccess: "granted",
    orchestrationReadAllowed: true,
  };
}

const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();
const MINUTE = 60_000;

function wireThread(id: string, projectId: string, title: string, createdAt: string, archivedAt: string | null) {
  const created = DateTime.makeUnsafe(createdAt);
  return {
    id, projectId, title, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null,
    activeProviderThreadId: null, latestRunId: null, status: "idle", pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null,
    itemCount: 0, visibleItemCount: 0, pullRequests: [], issues: [], latestUserMessageAt: null,
    createdAt: created, updatedAt: created, archivedAt: archivedAt === null ? null : DateTime.makeUnsafe(archivedAt),
    settledOverride: null, settledAt: null, unsettledAt: null, snoozedUntil: null, snoozedAt: null, pinnedAt: null, deletedAt: null,
  };
}

const SNAPSHOTS = [
  {
    environmentId: "env-a",
    snapshot: {
      projects: [{ id: "p1", title: "Alpha project", workspaceRoot: "/work/alpha" }],
      threads: [
        wireThread("t-new", "p1", "Fix flaky test", isoAgo(3 * 86_400_000), isoAgo(5 * MINUTE)),
        wireThread("t-old", "p1", "Old spike", isoAgo(20 * 86_400_000), isoAgo(2 * 3_600_000)),
      ],
    },
  },
];

/** A harness with Settings open on Archive and the runtime's view of the scope's archived threads. */
function archivedHarness(
  options: {
    environments?: readonly TuiEnvironmentSummary[];
    view?: (key: string) => Partial<ArchivedThreadsView>;
    snapshots?: unknown;
  } = {},
): UiHarness {
  const environments = options.environments ?? [environment("env-a", "Laptop")];
  const harness = createHarness({ modal: { kind: "settings" }, settingsCategory: "archived", environments });
  const key = archivedThreadsEnvironmentKey(settingsScopeContextOf(harness.state, "scoped").scope.environmentIds);
  harness.state = {
    ...harness.state,
    archivedThreads: {
      environmentKey: key,
      snapshots: (options.snapshots ?? SNAPSHOTS) as never,
      error: null,
      isLoading: false,
      pending: [],
      ...options.view?.(key),
    },
  };
  const archivedThreads: ArchivedThreadsActions = {
    unarchive: async (environmentId, threadId) => {
      harness.calls.push(["archivedThreads.unarchive", environmentId, threadId]);
    },
    delete: async (environmentId, threadId, title) => {
      harness.calls.push(["archivedThreads.delete", environmentId, threadId, title]);
    },
  };
  Object.assign(harness.actions, { archivedThreads });
  return harness;
}

function openArchive(harness: UiHarness) {
  return createUiTestApp(harness, { columns: 120, rows: 36 });
}

/** Focuses the rows and moves past the scope picker's Project and Environment rows to the first thread. */
function focusFirstThread(app: ReturnType<typeof openArchive>) {
  app.press("tab");
  app.press("down");
  app.press("down");
  app.press("down");
}

describe("Settings › Archive page", () => {
  test("lists the archived threads under their project, newest first, with web's description and both actions", () => {
    const app = openArchive(archivedHarness());
    const screen = screenText(app);
    expect(screen).toContain("Settings / Archive");
    expect(screen).toContain("Alpha project");
    expect(screen.indexOf("Fix flaky test")).toBeGreaterThan(-1);
    expect(screen.indexOf("Fix flaky test")).toBeLessThan(screen.indexOf("Old spike"));
    expect(screen).toContain("Archived 5m ago · Created 3d ago");
    expect(screen).toContain("Archived 2h ago · Created 20d ago");
    expect(screen).toContain("[Unarchive]");
    expect(screen).toContain("[Delete]");
    // One environment: no environment prefix.
    expect(screen).not.toContain("Laptop ·");
  });

  test("the page is scoped: the scope picker and its sentence open it", () => {
    const screen = screenText(openArchive(archivedHarness()));
    expect(screen).toContain("Applying settings for All projects across All environments");
    expect(screen).toMatch(/Project\s+‹ All projects ›/);
    expect(screen).toMatch(/Environment\s+‹ All environments ›/);
  });

  test("with threads in several environments each row names its environment, as web does", () => {
    const harness = archivedHarness({
      environments: [environment("env-a", "Laptop"), environment("env-b", "Server")],
      snapshots: [
        SNAPSHOTS[0],
        {
          environmentId: "env-b",
          snapshot: { projects: [{ id: "q1", title: "Beta project", workspaceRoot: "/work/beta" }], threads: [wireThread("b1", "q1", "Remote chore", isoAgo(86_400_000), isoAgo(MINUTE))] },
        },
      ],
    });
    const screen = screenText(openArchive(harness));
    expect(screen).toContain("Laptop · Archived 5m ago · Created 3d ago");
    expect(screen).toContain("Server · Archived 1m ago · Created 1d ago");
  });

  test("Enter on a thread unarchives it", () => {
    const harness = archivedHarness();
    const app = openArchive(harness);
    focusFirstThread(app);
    app.press("enter");
    expect(harness.calls).toEqual([["archivedThreads.unarchive", "env-a", "t-new"]]);
  });

  test("d on a thread deletes it, naming the title the confirmation shows", () => {
    const harness = archivedHarness();
    const app = openArchive(harness);
    focusFirstThread(app);
    app.press("down");
    app.press("d");
    expect(harness.calls).toEqual([["archivedThreads.delete", "env-a", "t-old", "Old spike"]]);
  });

  test("clicking [Unarchive] and [Delete] runs the same actions", () => {
    const harness = archivedHarness();
    const app = openArchive(harness);
    const lines = app.screen();
    const y = lines.findIndex((line) => line.includes("Fix flaky test"));
    const unarchive = lines[y]!.indexOf("[Unarchive]");
    const deleteAt = lines[y]!.indexOf("[Delete]");
    app.click(deleteAt + 1, y);
    app.click(unarchive + 1, y);
    expect(harness.calls).toEqual([
      ["archivedThreads.delete", "env-a", "t-new", "Fix flaky test"],
      ["archivedThreads.unarchive", "env-a", "t-new"],
    ]);
  });

  test("a thread whose action runs is read-only: no actions, and its keys do nothing", () => {
    const harness = archivedHarness({ view: () => ({ pending: ["env-a:t-new"] }) });
    const app = openArchive(harness);
    const screen = screenText(app);
    expect(screen).toContain("Working…");
    expect(screen.match(/\[Unarchive\]/g)).toHaveLength(1);
    focusFirstThread(app);
    app.press("enter");
    app.press("d");
    expect(harness.calls.filter(([name]) => String(name).startsWith("archivedThreads."))).toEqual([]);
  });

  test("the loading, error and empty states use web's words", () => {
    const loading = screenText(openArchive(archivedHarness({ view: () => ({ isLoading: true, snapshots: [] }) })));
    expect(loading).toContain("Archived threads");
    expect(loading).toContain("Loading archived threads");
    expect(loading).toContain("Checking connected environments.");
    const failed = screenText(openArchive(archivedHarness({ view: () => ({ error: "Failed to load archived threads.", snapshots: [] }) })));
    expect(failed).toContain("Could not load archived threads");
    expect(failed).toContain("Failed to load archived threads.");
    const empty = screenText(openArchive(archivedHarness({ snapshots: [] })));
    expect(empty).toContain("No archived threads");
    expect(empty).toContain("Threads you archive stay here and can be restored at any time.");
  });

  test("typing in the search keeps the matching threads, and Esc clears it", () => {
    const app = openArchive(archivedHarness());
    app.press("tab");
    app.press("down");
    app.press("down");
    app.press("enter");
    app.type("spike");
    expect(screenText(app)).toContain("Old spike");
    expect(screenText(app)).not.toContain("Fix flaky test");
    app.press("escape");
    expect(screenText(app)).toContain("Fix flaky test");
  });

  test("a view of another scope is not shown: the page loads until the runtime follows the scope", () => {
    const harness = archivedHarness({ view: () => ({ environmentKey: "some-other-scope" }) });
    expect(screenText(openArchive(harness))).toContain("Loading archived threads");
  });

  test("settings search finds the page by web's terms and never lists a thread", () => {
    const harness = archivedHarness();
    const rows = buildSettingsRows(harness.state, harness.actions);
    const byTerm = searchSettingsRows("restore", rows);
    expect(byTerm.map((result) => [result.title, result.category])).toEqual([["Archived threads", "archived"]]);
    expect(searchSettingsRows("deleted history", rows).map((result) => result.title)).toEqual(["Archived threads"]);
    expect(searchSettingsRows("Fix flaky", rows)).toEqual([]);
    expect(searchSettingsRows("Alpha project", rows)).toEqual([]);
    const archive = searchSettingsRows("archive", rows);
    expect(archive.some((result) => result.category === "archived")).toBe(true);
  });
});

describe("Settings category routing", () => {
  function routedHarness(): UiHarness {
    const harness = createHarness({ modal: { kind: "none" } });
    harness.actions.openSettingsCategory = (category) => {
      harness.calls.push(["openSettingsCategory", category]);
      harness.state = { ...harness.state, settingsCategory: category, modal: { kind: "settings" } };
    };
    return harness;
  }

  test("the palette's theme entry, which calls openSettingsCategory('tui'), opens Settings on TUI", () => {
    const harness = routedHarness();
    const app = createUiTestApp(harness, { columns: 120, rows: 36 });
    harness.actions.setModal({ kind: "command-palette" });
    app.type("Change theme");
    app.press("enter");
    expect(harness.calls).toContainEqual(["openSettingsCategory", "tui"]);
    expect(harness.state.modal.kind).toBe("settings");
    expect(screenText(app)).toContain("Settings / TUI");
  });

  test("an external request selects its page once, and the pane's own navigation is then never reverted", () => {
    const harness = createHarness({ modal: { kind: "settings" }, settingsCategory: "threads" });
    const app = createUiTestApp(harness, { columns: 120, rows: 36 });
    expect(screenText(app)).toContain("Settings / Threads");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Projects");
    app.press("down");
    expect(screenText(app)).toContain("Settings / Source control & issues");
    // The state still says "threads" (this harness does not route), and that is not a new request.
    expect(harness.state.settingsCategory).toBe("threads");
  });

  test("moving between pages reports each one through openSettingsCategory", () => {
    const harness = routedHarness();
    harness.state = { ...harness.state, modal: { kind: "settings" }, settingsCategory: "general" };
    const app = createUiTestApp(harness, { columns: 120, rows: 36 });
    app.press("down");
    app.press("down");
    expect(harness.calls.filter(([name]) => name === "openSettingsCategory")).toEqual([
      ["openSettingsCategory", "appearance"],
      ["openSettingsCategory", "chat"],
    ]);
    expect(screenText(app)).toContain("Settings / Chat");
  });

  test("a second external request selects its page even after the pane moved on", () => {
    const harness = routedHarness();
    harness.state = { ...harness.state, modal: { kind: "settings" }, settingsCategory: "general" };
    const app = createUiTestApp(harness, { columns: 120, rows: 36 });
    app.press("down");
    expect(screenText(app)).toContain("Settings / Appearance");
    harness.actions.openSettingsCategory?.("archived");
    app.frame.redraw();
    expect(screenText(app)).toContain("Settings / Archive");
  });
});
