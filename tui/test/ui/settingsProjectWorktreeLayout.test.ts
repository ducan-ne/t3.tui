/**
 * Settings › Projects › Worktree layout (web `ProjectWorktreeLayoutSettings.tsx`): each command with its state, and
 * Approve / Revoke sending the text on screen through the controller.
 */
import { describe, expect, test } from "bun:test";

import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS, type ServerConfig } from "../../src/t3-bridge/index.ts";
import type { WorktreeLayoutEntry } from "../../src/state/projectWorktreeLayout.ts";
import { settingsScopeContextOf } from "../../src/state/settingsScopeContext.ts";
import type { TuiEnvironmentSummary } from "../../src/ui/index.ts";
import { debugSettingsUiState } from "../../src/ui/settings/twoPane.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const config = {
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: { projectOrganization: true }, platform: { os: "linux", arch: "x64", machine: "l" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers: [],
} as unknown as ServerConfig;
const environment: TuiEnvironmentSummary = {
  environmentId: "env-a", label: "Laptop", phase: "connected", serverConfig: config, settingsWriteAllowed: true,
  providerOperateAccess: "granted", orchestrationReadAllowed: true, orchestrationOperateAllowed: true,
};
const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", defaultModelSelection: null, scripts: [],
  repositoryIdentity: { canonicalKey: "github.com/acme/repo", locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/repo.git" }, displayName: "acme/repo", name: "repo" },
  createdAt: "2026-07-01T00:00:00.000Z", updatedAt: "2026-07-01T00:00:00.000Z",
};
const create = { kind: "create", command: "./scripts/new-workspace.sh", approved: false } as const;
const remove = { kind: "remove", command: "./scripts/rm-workspace.sh", approved: true } as const;

function mount(entry: WorktreeLayoutEntry | undefined, access: { canApprove?: boolean; policyDenial?: string } = {}) {
  const calls: unknown[][] = [];
  const harness = createHarness({
    modal: { kind: "settings" }, settingsCategory: "projects", clientSettings: DEFAULT_CLIENT_SETTINGS,
    environments: [environment], rawProjects: [project] as never,
    ...(entry === undefined ? {} : { projectWorktreeLayout: { "env-a:p-a": entry } }),
  });
  const key = settingsScopeContextOf(harness.state, "scoped").groups[0]!.projectKey;
  harness.state = { ...harness.state, settingsScope: { project: key } };
  Object.assign(harness.actions, {
    projectWorktreeLayout: {
      access: () => ({ canRead: true, canApprove: access.canApprove ?? true, policyDenial: access.policyDenial }),
      ensureLoaded: (member: { id: string }) => void calls.push(["ensureLoaded", member.id]),
      reload: async (member: { id: string }) => void calls.push(["reload", member.id]),
      setApproved: async (member: { id: string }, command: { kind: string; command: string }, approved: boolean) =>
        void calls.push(["setApproved", member.id, command.kind, command.command, approved]),
    },
  });
  const app = createUiTestApp(harness, { columns: 120, rows: 50 });
  return { app, harness, calls };
}
const idle = { loading: false, saving: null, error: null } as const;
const click = (app: ReturnType<typeof createUiTestApp>, label: string) => {
  const at = app.find(label);
  if (!at) throw new Error(`not visible: ${label}\n${screenText(app)}`);
  app.click(at.x, at.y);
};

describe("Settings › Projects › Worktree layout", () => {
  test("reads the checkout's commands once the page shows", () => {
    const { calls } = mount(undefined);
    expect(calls).toContainEqual(["ensureLoaded", "p-a"]);
  });

  test("shows each command with its text and whether it is approved", () => {
    const { app } = mount({ ...idle, commands: [create, remove] });
    const text = screenText(app);
    expect(text).toContain("Worktree layout");
    expect(text).toContain("Create command · Needs approval");
    expect(text).toContain("Remove command · Approved");
    expect(text).toContain("./scripts/new-workspace.sh");
    expect(text).toContain("Runs when a worktree thread starts, and when its folder is restored");
  });

  test("Approve sends the command text shown; Revoke withdraws it", () => {
    const { app, calls } = mount({ ...idle, commands: [create, remove] });
    click(app, "Create command");
    click(app, "Remove command");
    const writes = calls.filter((call) => call[0] === "setApproved");
    expect(writes).toEqual([
      ["setApproved", "p-a", "create", "./scripts/new-workspace.sh", true],
      ["setApproved", "p-a", "remove", "./scripts/rm-workspace.sh", false],
    ]);
  });

  test("a project without commands shows no section; a failed first read shows the failure with Retry", () => {
    expect(screenText(mount({ ...idle, commands: [] }).app)).not.toContain("Worktree layout");
    const failed = mount({ commands: null, loading: false, saving: null, error: "unavailable" });
    expect(screenText(failed.app)).toContain("Could not load the worktree layout commands");
    click(failed.app, "Could not load the worktree layout commands");
    expect(failed.calls).toContainEqual(["reload", "p-a"]);
  });

  test("a connection that cannot approve says so and the buttons do nothing", () => {
    const { app, calls } = mount({ ...idle, commands: [create] }, { canApprove: false });
    expect(screenText(app)).toContain("This connection cannot approve commands.");
    click(app, "Create command");
    expect(calls.filter((call) => call[0] === "setApproved")).toEqual([]);
  });

  test("a managed policy turns the commands off and shows its message", () => {
    const { app, calls } = mount({ ...idle, commands: [create] }, { policyDenial: "Acme's policy does not allow worktree layout commands." });
    const text = screenText(app);
    expect(text).toContain("Acme's policy does not allow worktree layout");
    expect(text).toContain("Create command · Off");
    click(app, "Create command");
    expect(calls.filter((call) => call[0] === "setApproved")).toEqual([]);
  });
});
