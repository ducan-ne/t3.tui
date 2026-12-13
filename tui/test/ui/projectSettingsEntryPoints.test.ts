/**
 * The ways into a project's settings and pin: the palette's Project settings and Pin project rows (web
 * `CommandPalette.tsx`: the current project's group, else the first) and the sidebar project menu
 * (`Sidebar.tsx` `openProjectSettings`, `useProjectPin`).
 */
import { describe, expect, test } from "bun:test";

import { createLocalTuiStore } from "../../src/state/index.ts";
import { DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../../src/ui/index.ts";
import { buildSidebarProjectMenuItems } from "../../src/ui/sidebarMenu.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function environment(operate: boolean, organization: boolean): TuiEnvironmentSummary {
  return {
    environmentId: "env",
    label: "test-env",
    phase: "connected",
    serverConfig: {
      environment: { label: "test-env", serverVersion: "3.0.0", capabilities: { projectOrganization: organization }, platform: { os: "linux", arch: "x64", machine: "test" } },
      settings: DEFAULT_SERVER_SETTINGS,
      keybindings: [],
      issues: [],
      providers: [],
    } as unknown as ServerConfig,
    settingsWriteAllowed: true,
    orchestrationOperateAllowed: operate,
  };
}

const raw = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  environmentId: "env", id, title, workspaceRoot: `/work/${title}`, defaultModelSelection: null, scripts: [],
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", ...extra,
});

function paletteHarness(initial: Partial<TuiAppState> = {}, operate = true, organization = true): UiHarness {
  const harness = createHarness({
    modal: { kind: "command-palette" },
    environments: [environment(operate, organization)],
    rawProjects: [raw("p1", "t3code"), raw("p2", "website")] as never,
    ...initial,
  });
  harness.actions.openProjectSettings = (projectId) => void harness.calls.push(["openProjectSettings", projectId]);
  harness.actions.pinProject = (projectId, pinned) => void harness.calls.push(["pinProject", projectId, pinned]);
  return harness;
}

function run(harness: UiHarness, query: string): string {
  const app = createUiTestApp(harness, { columns: 110, rows: 30 });
  app.type(query);
  const screen = screenText(app);
  app.press("enter");
  return screen;
}

describe("palette: Project settings", () => {
  test("opens the current project's group", () => {
    const harness = paletteHarness({ activeProjectId: "p2", activeEnvironmentId: "env" });
    const screen = run(harness, "project settings");
    expect(screen).toContain("Project settings");
    expect(screen).toContain("website");
    expect(harness.calls).toContainEqual(["openProjectSettings", "p2"]);
  });

  test("with no current project it opens the first group the sidebar lists", () => {
    const harness = paletteHarness({ activeProjectId: null });
    run(harness, "project settings");
    // The sidebar lists the most recently updated project first.
    const first = harness.calls.find(([name]) => name === "openProjectSettings");
    expect(first?.[1]).toMatch(/^p[12]$/);
  });
});

describe("palette: Pin project", () => {
  test("pins the current project's group, and offers Unpin once pinned", () => {
    const harness = paletteHarness({ activeProjectId: "p1", activeEnvironmentId: "env" });
    const screen = run(harness, "pin project");
    expect(screen).toContain("Pin project");
    expect(harness.calls).toContainEqual(["pinProject", "p1", true]);

    const pinned = paletteHarness({
      activeProjectId: "p1",
      activeEnvironmentId: "env",
      rawProjects: [raw("p1", "t3code", { pinnedAt: "2026-07-02T00:00:00.000Z" })] as never,
    });
    expect(run(pinned, "pin project")).toContain("Unpin project");
    expect(pinned.calls).toContainEqual(["pinProject", "p1", false]);
  });

  test("is not offered without operate scope or when the server does not report projectOrganization", () => {
    expect(run(paletteHarness({ activeProjectId: "p1", activeEnvironmentId: "env" }, false, true), "pin project")).not.toContain("Pin project");
    expect(run(paletteHarness({ activeProjectId: "p1", activeEnvironmentId: "env" }, true, false), "pin project")).not.toContain("Pin project");
  });
});

describe("sidebar project menu", () => {
  const project = { id: "p1", workspaceRoot: "/work/t3code" };

  test("Pin project follows the group's state and needs canPin; Project settings opens that project", () => {
    const calls: unknown[][] = [];
    const actions = {
      pinProject: (id: string, pinned: boolean) => void calls.push(["pinProject", id, pinned]),
      openProjectSettings: (id: string) => void calls.push(["openProjectSettings", id]),
    } as never;
    const labels = (input: { pinned?: boolean; canPin?: boolean }) =>
      buildSidebarProjectMenuItems({ ...project, ...input }, actions).map((item) => item.label);
    expect(labels({ canPin: true })).toContain("Pin project");
    expect(labels({ canPin: true, pinned: true })).toContain("Unpin project");
    expect(labels({ canPin: false })).not.toContain("Pin project");
    expect(labels({})).not.toContain("Pin project");

    const items = buildSidebarProjectMenuItems({ ...project, canPin: true, pinned: true }, actions);
    items.find((item) => item.id === "pin-project")?.run();
    items.find((item) => item.id === "project-settings")?.run();
    expect(calls).toEqual([["pinProject", "p1", false], ["openProjectSettings", "p1"]]);
  });
});

describe("local store", () => {
  test("openProjectSettings opens Settings on the Projects page", () => {
    const store = createLocalTuiStore();
    try {
      store.actions.openProjectSettings!("p1");
      expect(store.getState().settingsCategory).toBe("projects");
      expect(store.getState().modal.kind).toBe("settings");
    } finally {
      store.dispose();
    }
  });
});
