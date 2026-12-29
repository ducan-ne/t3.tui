/**
 * Settings › Projects (web `ProjectsSettings` + `ProjectSettingsPanel`): the notice and project choices without
 * a project, the panel for a project or checkout scope, its read-only and unavailable states, and the calls
 * each row makes. The inner sections (Defaults, Actions, Repositories, Worktree layout) are not part of this page yet.
 */
import { describe, expect, test } from "bun:test";

import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import { IDLE_PROJECT_SETTINGS, type ProjectSettingsActions } from "../../src/state/projectSettings.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../../src/ui/index.ts";
import { buildSettingsRows } from "../../src/ui/settings/catalog.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type App = ReturnType<typeof createUiTestApp>;

function config(label: string, projectOrganization: boolean): ServerConfig {
  return {
    environment: { label, serverVersion: "3.0.0", capabilities: { projectOrganization }, platform: { os: "linux", arch: "x64", machine: label } },
    settings: DEFAULT_SERVER_SETTINGS,
    keybindings: [],
    issues: [],
    providers: [],
  } as unknown as ServerConfig;
}

function environment(environmentId: string, label: string, options: { operate?: boolean; organization?: boolean } = {}): TuiEnvironmentSummary {
  return {
    environmentId,
    label,
    phase: "connected",
    serverConfig: config(label, options.organization ?? true),
    settingsWriteAllowed: true,
    providerOperateAccess: "granted",
    orchestrationReadAllowed: true,
    orchestrationOperateAllowed: options.operate ?? true,
  };
}

const repositoryIdentity = {
  canonicalKey: "github.com/acme/repo",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" },
  displayName: "acme/repo",
  name: "repo",
};

function project(environmentId: string, id: string, workspaceRoot: string, extra: Record<string, unknown> = {}) {
  return {
    environmentId, id, title: "repo", workspaceRoot, repositoryIdentity, defaultModelSelection: null, scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z", ...extra,
  };
}

const TWO_ENVIRONMENTS = [environment("env-a", "Laptop"), environment("env-b", "Server")];
const TWO_PROJECTS = [project("env-a", "p-a", "/work/repo"), project("env-b", "p-b", "/srv/repo")];

function projectsHarness(
  options: {
    environments?: readonly TuiEnvironmentSummary[];
    projects?: readonly unknown[];
    scope?: "all" | { machine?: string; checkout?: string };
    state?: Partial<TuiAppState>;
  } = {},
): UiHarness {
  const harness = createHarness({
    modal: { kind: "settings" },
    settingsCategory: "projects",
    clientSettings: DEFAULT_CLIENT_SETTINGS,
    environments: options.environments ?? TWO_ENVIRONMENTS,
    rawProjects: (options.projects ?? TWO_PROJECTS) as never,
    ...options.state,
  });
  if (options.scope !== undefined && options.scope !== "all") {
    const key = settingsScopeContextOf(harness.state, "scoped").groups[0]!.projectKey;
    harness.state = { ...harness.state, settingsScope: { project: key, ...options.scope } };
  }
  const targetOf = (target: { group: { memberProjects: readonly { id: string }[] } }) => target.group.memberProjects.map((member) => member.id);
  const projectSettings: ProjectSettingsActions = {
    rename: async (target, title) => {
      harness.calls.push(["projectSettings.rename", targetOf(target), title]);
      return true;
    },
    resetName: async (target) => void harness.calls.push(["projectSettings.resetName", targetOf(target)]),
    resetIcon: async (target) => void harness.calls.push(["projectSettings.resetIcon", targetOf(target)]),
    setPinned: async (target, pinned) => void harness.calls.push(["projectSettings.setPinned", targetOf(target), pinned]),
    setArchived: async (target, archived) => void harness.calls.push(["projectSettings.setArchived", targetOf(target), archived]),
    setGroupPinned: async (members, pinned) => void harness.calls.push(["projectSettings.setGroupPinned", members.map((member) => member.id), pinned]),
    remove: async (target, members) => void harness.calls.push(["projectSettings.remove", targetOf(target), members.map((member) => member.id)]),
    setCheckoutGrouping: (member, selection) => void harness.calls.push(["projectSettings.setCheckoutGrouping", member.id, selection]),
  };
  Object.assign(harness.actions, { projectSettings });
  harness.actions.selectSettingsScope = (search) => {
    harness.calls.push(["selectSettingsScope", search]);
    harness.state = { ...harness.state, settingsScope: search };
  };
  return harness;
}

const open = (harness: UiHarness) => createUiTestApp(harness, { columns: 120, rows: 44 });
const rowsOf = (harness: UiHarness) => debugSettingsUiState(harness.actions).categoryRows;
const rowIds = (harness: UiHarness) => rowsOf(harness).map((row) => row.id);
/** A notice is split over several info rows to fit the pane; this joins them back. */
const noticeText = (harness: UiHarness, id: string) =>
  rowsOf(harness)
    .filter((row) => row.id.startsWith(`projects:info:${id}:`))
    .map((row) => row.label)
    .join(" ");

function click(app: App, label: string): void {
  const position = app.find(label);
  if (!position) throw new Error(`label not visible: ${label}\n${screenText(app)}`);
  app.click(position.x, position.y);
}

/** Focuses the rows and moves the highlight onto `rowId` (the first actionable row is highlighted first). */
function highlight(app: App, harness: UiHarness, rowId: string): void {
  const actionable = rowsOf(harness).filter((row) => row.kind !== "section" && row.kind !== "info");
  const index = actionable.findIndex((row) => row.id === rowId);
  if (index < 0) throw new Error(`row ${rowId} is not actionable: ${rowIds(harness).join(", ")}`);
  app.press("tab");
  for (let count = 0; count < index; count++) app.press("down");
}

describe("without a project", () => {
  test("shows web's notice and a choice per project group, and a choice selects that project", () => {
    const harness = projectsHarness();
    const app = open(harness);
    const screen = screenText(app);
    expect(screen).toContain("Settings / Projects");
    expect(noticeText(harness, "choose")).toBe("Choose a project to manage its name, icon, checkouts and actions.");
    expect(screen).toContain("Choose a project to manage its name, icon, checkouts and");
    expect(screen).toContain("acme/repo");
    expect(screen).not.toContain("Danger");
    expect(screen).not.toContain("Checkouts");

    click(app, "acme/repo");
    const key = settingsScopeContextOf(harness.state, "scoped").groups[0]!.projectKey;
    expect(harness.calls).toContainEqual(["selectSettingsScope", { project: key }]);
  });
});

describe("a project in scope", () => {
  test("each listed project can be removed from the list, and Add project opens the add-project dialog", () => {
    const harness = projectsHarness();
    let added = 0;
    harness.actions.openAddProjectModal = () => void added++;
    const rows = buildSettingsRows(harness.state, harness.actions).filter((row) => row.category === "projects");
    rows.find((row) => row.id === "projects:add")!.run!(1);
    expect(added).toBe(1);
    const choice = rows.find((row) => row.id.startsWith("projects:choice:"))!;
    expect(choice.secondary?.label).toBe("Remove");
    choice.secondary!.run();
    const [, target, members] = harness.calls.findLast(([name]) => name === "projectSettings.remove") as unknown as [string, string[], string[]];
    expect([target, members]).toEqual([["p-a", "p-b"], ["p-a", "p-b"]]);
  });

  test("lists web's overview, Checkouts and Danger in order, and none of the sections that come later", () => {
    const harness = projectsHarness({ scope: {} });
    open(harness);
    const ids = rowIds(harness).filter((id) => id.startsWith("projects:") && !id.includes(":scope:"));
    expect(ids).toEqual([
      "projects:info:keep-scope:0",
      "projects:info:keep-scope:1",
      "projects:section:project",
      "projects:name",
      "projects:icon",
      "projects:pin",
      "projects:archive",
      "projects:section:checkouts",
      "projects:info:checkouts:0",
      "projects:info:checkouts:1",
      "projects:info:checkouts:2",
      "projects:checkout:env-a:/work/repo",
      "projects:checkout:env-b:/srv/repo",
      "projects:section:danger",
      "projects:danger",
    ]);
  });

  test("renaming sends the draft to the controller with the whole group as target", () => {
    const harness = projectsHarness({ scope: {} });
    const app = open(harness);
    click(app, "Name");
    app.press("ctrl+u");
    app.type("Renamed");
    app.press("enter");
    expect(harness.calls).toContainEqual(["projectSettings.rename", ["p-a", "p-b"], "Renamed"]);
  });

  test("the name's reset appears only for scratch projects whose title was changed, and r runs it", () => {
    const plain = projectsHarness({ scope: {} });
    open(plain);
    expect(rowsOf(plain).find((row) => row.id === "projects:name")?.reset).toBeUndefined();

    const scratch = projectsHarness({
      projects: [project("env-a", "s-a", "/scratch/a", { isScratch: true, title: "Chat", repositoryIdentity: null })],
      scope: {},
    });
    scratch.state = { ...scratch.state, settingsScope: { project: settingsScopeContextOf(scratch.state, "scoped").groups[0]!.projectKey } };
    const app = open(scratch);
    expect(rowsOf(scratch).find((row) => row.id === "projects:name")?.reset).toBeFunction();
    highlight(app, scratch, "projects:name");
    app.press("r");
    expect(scratch.calls).toContainEqual(["projectSettings.resetName", ["s-a"]]);
  });

  test("Project icon shows the current icon and resets only when some member has a custom one", () => {
    const harness = projectsHarness({
      projects: [
        project("env-a", "p-a", "/work/repo", { projectIcon: { kind: "lucide", name: "cloud", color: "red" } }),
        project("env-b", "p-b", "/srv/repo"),
      ],
      scope: {},
    });
    const app = open(harness);
    const icon = rowsOf(harness).find((row) => row.id === "projects:icon");
    expect(icon?.valueText).toBe("cloud · red");
    expect(icon?.reset).toBeFunction();
    highlight(app, harness, "projects:icon");
    app.press("r");
    expect(harness.calls).toContainEqual(["projectSettings.resetIcon", ["p-a", "p-b"]]);

    const automatic = projectsHarness({ scope: {} });
    open(automatic);
    const row = rowsOf(automatic).find((candidate) => candidate.id === "projects:icon");
    expect(row?.valueText).toBe("Automatic");
    expect(row?.reset).toBeUndefined();
  });

  test("Pin and Archive act on the whole project and show the project's state", () => {
    const harness = projectsHarness({ scope: {} });
    const app = open(harness);
    expect(rowsOf(harness).find((row) => row.id === "projects:pin")?.valueText).toBe("Off");
    click(app, "Pin");
    expect(harness.calls).toContainEqual(["projectSettings.setPinned", ["p-a", "p-b"], true]);
    click(app, "Archive");
    expect(harness.calls).toContainEqual(["projectSettings.setArchived", ["p-a", "p-b"], true]);

    const archived = projectsHarness({
      projects: [project("env-a", "p-a", "/work/repo", { pinnedAt: "2026-07-02T00:00:00.000Z", archivedAt: "2026-07-03T00:00:00.000Z" })],
      scope: {},
    });
    open(archived);
    expect(rowsOf(archived).find((row) => row.id === "projects:pin")?.valueText).toBe("On");
    const archive = rowsOf(archived).find((row) => row.id === "projects:archive");
    expect(archive?.valueText).toBe("Unarchive");
    expect(archive?.description).toBe("Hidden from project pickers. Threads and files are kept.");
  });

  test("Pin and Archive are left out when a server does not report projectOrganization, and lock while a write runs", () => {
    const old = projectsHarness({ environments: [environment("env-a", "Laptop"), environment("env-b", "Server", { organization: false })], scope: {} });
    open(old);
    expect(rowIds(old)).not.toContain("projects:pin");
    expect(rowIds(old)).not.toContain("projects:archive");

    const busy = projectsHarness({ scope: {}, state: { projectSettings: { ...IDLE_PROJECT_SETTINGS, organizing: true } } });
    const app = open(busy);
    expect(rowsOf(busy).find((row) => row.id === "projects:pin")?.readOnly).toBe(true);
    click(app, "Pin");
    expect(busy.calls.filter(([name]) => name === "projectSettings.setPinned")).toEqual([]);
  });

  test("without operate scope on every member the overview says so and nothing can be changed", () => {
    const harness = projectsHarness({ environments: [environment("env-a", "Laptop"), environment("env-b", "Server", { operate: false })], scope: {} });
    const app = open(harness);
    expect(noticeText(harness, "read-only")).toBe("Shared settings require permission to change every checkout in this group.");
    expect(rowsOf(harness).find((row) => row.id === "projects:name")?.readOnly).toBe(true);
    expect(rowsOf(harness).find((row) => row.id === "projects:danger")?.readOnly).toBe(true);
    expect(rowIds(harness)).not.toContain("projects:pin");
    click(app, "Remove all entries");
    expect(harness.calls.filter(([name]) => name === "projectSettings.remove")).toEqual([]);

    const single = projectsHarness({ environments: [environment("env-a", "Laptop", { operate: false })], projects: [project("env-a", "p-a", "/work/repo")], scope: {} });
    open(single);
    expect(noticeText(single, "read-only")).toBe("This connection cannot change this project.");
  });
});

describe("Checkouts", () => {
  test("one row per checkout names its environment and path; the grouping rule cycles and stays editable without operate scope", () => {
    const harness = projectsHarness({ environments: [environment("env-a", "Laptop", { operate: false }), environment("env-b", "Server", { operate: false })], scope: {} });
    const app = open(harness);
    const screen = screenText(app);
    expect(noticeText(harness, "checkouts")).toBe(
      "Grouping rule decides how each checkout joins project groups in the sidebar. Changing it can move a checkout to a different project.",
    );
    const checkout = rowsOf(harness).find((row) => row.id === "projects:checkout:env-a:/work/repo");
    expect(checkout?.label).toBe("Laptop");
    expect(checkout?.description).toBe("/work/repo");
    expect(checkout?.valueText).toBe("Default (Group by repository)");
    expect(checkout?.readOnly).toBeUndefined();

    click(app, "Default (Group by repository)");
    expect(harness.calls).toContainEqual(["projectSettings.setCheckoutGrouping", "p-a", "repository"]);
  });

  test("each checkout has Remove when the group has several and its environment is writable", () => {
    const harness = projectsHarness({ environments: [environment("env-a", "Laptop"), environment("env-b", "Server", { operate: false })], scope: {} });
    open(harness);
    const rows = rowsOf(harness);
    expect(rows.find((row) => row.id === "projects:checkout:env-a:/work/repo")?.secondary).toMatchObject({ label: "Remove" });
    expect(rows.find((row) => row.id === "projects:checkout:env-b:/srv/repo")?.secondary).toBeUndefined();
    rows.find((row) => row.id === "projects:checkout:env-a:/work/repo")?.secondary?.run();
    expect(harness.calls).toContainEqual(["projectSettings.remove", ["p-a", "p-b"], ["p-a"]]);

    const lone = projectsHarness({ projects: [project("env-a", "p-a", "/work/repo")], scope: {} });
    open(lone);
    expect(rowsOf(lone).find((row) => row.id === "projects:checkout:env-a:/work/repo")?.secondary).toBeUndefined();
  });

  test("with several environments a checkout shows its address when two environments share a label", () => {
    const harness = projectsHarness({ environments: [environment("env-a", "Server"), environment("env-b", "Server")], scope: {} });
    open(harness);
    const description = rowsOf(harness).find((row) => row.id === "projects:checkout:env-a:/work/repo")?.description;
    expect(description).toContain("/work/repo");
    expect(description).toContain("env-a");
  });
});

describe("Danger", () => {
  test("names what is removed: the project, every entry, or one machine's checkouts", () => {
    const lone = projectsHarness({ projects: [project("env-a", "p-a", "/work/repo")], scope: {} });
    open(lone);
    expect(rowsOf(lone).find((row) => row.id === "projects:danger")).toMatchObject({
      label: "Remove project",
      valueText: "Remove project",
      description: "Deletes the project entry and its threads. Files on disk are not touched.",
    });

    const everywhere = projectsHarness({ scope: {} });
    const app = open(everywhere);
    expect(rowsOf(everywhere).find((row) => row.id === "projects:danger")).toMatchObject({
      label: "Remove this project everywhere",
      valueText: "Remove all entries",
      description: "Deletes all 2 checkout entries and their threads on every machine. Files on disk are not touched.",
    });
    click(app, "Remove all entries");
    expect(everywhere.calls).toContainEqual(["projectSettings.remove", ["p-a", "p-b"], ["p-a", "p-b"]]);

    const machine = projectsHarness({ scope: { machine: "env-b" } });
    open(machine);
    expect(rowsOf(machine).find((row) => row.id === "projects:danger")).toMatchObject({
      label: "Remove checkout",
      valueText: "Remove checkout",
      description: "Deletes the selected machine's checkout entries and their threads. Other machines and files on disk are not touched.",
    });
    rowsOf(machine).find((row) => row.id === "projects:danger")?.run?.(1);
    expect(machine.calls).toContainEqual(["projectSettings.remove", ["p-b"], ["p-b"]]);
  });
});

describe("unavailable selections", () => {
  test("a missing project says so, and Show all environments appears only while a machine or checkout is picked", () => {
    const bare = projectsHarness({ state: { settingsScope: { project: "gone" } } });
    const app = open(bare);
    expect(noticeText(bare, "unavailable")).toBe("This project is no longer available.");
    expect(screenText(app)).not.toContain("Show all environments");
    expect(screenText(app)).not.toContain("Choose a project to manage");

    const machine = projectsHarness({ state: { settingsScope: { project: "gone", machine: "env-a" } } });
    const withMachine = open(machine);
    expect(screenText(withMachine)).toContain("Show all environments");
    click(withMachine, "Show all environments");
    expect(machine.calls).toContainEqual(["selectSettingsScope", { project: "gone" }]);
  });

  test("a checkout that left its project keeps the project and offers the way back", () => {
    const harness = projectsHarness({ scope: {} });
    const key = settingsScopeContextOf(harness.state, "scoped").groups[0]!.projectKey;
    harness.state = { ...harness.state, settingsScope: { project: key, machine: "env-a", checkout: "env-a:/nowhere" } };
    const app = open(harness);
    expect(noticeText(harness, "unavailable")).toBe("This checkout is no longer available in the selected project and environment.");
    expect(screenText(app)).toContain("Show all environments");
  });
});
