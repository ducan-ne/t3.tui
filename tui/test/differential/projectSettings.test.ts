/** Settings › Projects logic, compared with `components/settings/ProjectSettingsPanel.logic.ts` and `sidebarProjectGrouping.ts` on the same inputs. */
import { describe, expect, test } from "bun:test";

import {
  defaultProjectIcon,
  hasDefaultProjectIcon,
  projectGroupTitleNeedsUpdate,
  scopeProjectSettingsGroup,
  withProjectGroupingOverride,
} from "../../src/state/projectSettings.ts";
import { buildSettingsScopeGroups } from "../../src/state/scopedSettings.ts";
import type { EnvironmentId, ProjectId } from "../../src/t3-bridge/index.ts";
import { importWebLogic } from "./webLogic.ts";

const panel = await importWebLogic<{
  scopeProjectSettingsGroup(group: any, members: readonly any[]): any;
  projectGroupTitleNeedsUpdate(members: readonly any[], nextTitle: string, wasEdited: boolean): boolean;
  defaultProjectIcon(project: any): unknown;
  hasDefaultProjectIcon(project: any): boolean;
}>("components/settings/ProjectSettingsPanel.logic.ts");
const grouping = await importWebLogic<{
  buildSidebarProjectSnapshots(input: any, resolve?: any): any[];
  withProjectGroupingOverride(overrides: any, key: string, selection: string): unknown;
}>("sidebarProjectGrouping.ts");

const LOCAL = "local" as EnvironmentId;
const REMOTE = "remote" as EnvironmentId;
const repositoryIdentity = {
  canonicalKey: "github.com/owner/repo",
  locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/owner/repo.git" },
  provider: "github",
  owner: "owner",
  name: "repo",
  displayName: "owner/repo",
};
const customIcon = { kind: "lucide", name: "cloud", color: "red" } as const;

function project(environmentId: EnvironmentId, id: string, extra: Record<string, unknown> = {}) {
  return {
    environmentId,
    id: id as ProjectId,
    title: "repo",
    workspaceRoot: `/${environmentId}/${id}`,
    repositoryIdentity,
    defaultModelSelection: null,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...extra,
  };
}

const settings = { sidebarProjectGroupingMode: "repository" as const, sidebarProjectGroupingOverrides: {} };
const labels = (id: string) => (id === LOCAL ? "Laptop" : "Server");

function groupsOf(projects: ReturnType<typeof project>[]) {
  const input = { projects, settings, primaryEnvironmentId: LOCAL, resolveEnvironmentLabel: labels };
  return {
    web: grouping.buildSidebarProjectSnapshots(input)[0],
    tui: buildSettingsScopeGroups(input as never)[0]!,
  };
}

/** The fields the panel reads from a scoped group. */
const read = (group: any) => ({
  projectKey: group.projectKey,
  displayName: group.displayName,
  title: group.title,
  faviconPath: group.faviconPath ?? null,
  projectIcon: group.projectIcon ?? null,
  pinned: group.pinned,
  archived: group.archived,
  members: group.memberProjects.map((member: any) => [member.environmentId, member.id]),
});

describe("scopeProjectSettingsGroup", () => {
  const cases: Array<[string, ReturnType<typeof project>[], (members: any[]) => any[]]> = [
    ["the whole group", [project(LOCAL, "a", { projectIcon: customIcon }), project(REMOTE, "b", { faviconPath: "b.svg" })], (members) => members],
    ["one machine", [project(LOCAL, "a", { projectIcon: customIcon }), project(REMOTE, "b", { faviconPath: "b.svg", title: "Remote App", hasCustomTitle: true })], (members) => members.filter((member) => member.environmentId === REMOTE)],
    [
      "two renamed checkouts on one machine",
      [
        project(LOCAL, "a", { title: "My App", hasCustomTitle: true }),
        project(REMOTE, "b", { title: "Remote App", hasCustomTitle: true }),
        project(REMOTE, "c", { title: "Remote App", hasCustomTitle: true, workspaceRoot: "/remote/other" }),
      ],
      (members) => members.filter((member) => member.environmentId === REMOTE),
    ],
    ["a pinned, archived group", [project(LOCAL, "a", { pinnedAt: "2026-07-02T00:00:00.000Z", archivedAt: "2026-07-03T00:00:00.000Z" }), project(REMOTE, "b", { pinnedAt: "2026-07-02T00:00:00.000Z" })], (members) => members.slice(0, 1)],
  ];
  test.each(cases)("%s", (_name, projects, pick) => {
    const { web, tui } = groupsOf(projects);
    const webScoped = panel.scopeProjectSettingsGroup(web, pick(web.memberProjects));
    const tuiScoped = scopeProjectSettingsGroup(tui, pick([...tui.memberProjects]));
    expect(read(tuiScoped)).toEqual(read(webScoped));
  });
});

describe("rename and icon rules", () => {
  test("projectGroupTitleNeedsUpdate agrees on every combination", () => {
    for (const title of ["a", "b"]) {
      for (const hasCustomTitle of [undefined, false, true]) {
        for (const wasEdited of [false, true]) {
          const members = [{ title: "a", hasCustomTitle }, { title: "a", hasCustomTitle: true }];
          expect([title, hasCustomTitle, wasEdited, projectGroupTitleNeedsUpdate(members, title, wasEdited)]).toEqual([
            title, hasCustomTitle, wasEdited, panel.projectGroupTitleNeedsUpdate(members, title, wasEdited),
          ]);
        }
      }
    }
  });

  test("the default icon and 'is default' agree for plain and scratch projects", () => {
    const icons = [null, undefined, customIcon, { kind: "lucide", name: "message-square-dashed", color: "gray" }, { kind: "lucide", name: "message-square-dashed", color: "red" }];
    for (const isScratch of [undefined, true]) {
      expect(defaultProjectIcon({ isScratch } as never)).toEqual(panel.defaultProjectIcon({ isScratch }) as never);
      for (const projectIcon of icons) {
        for (const faviconPath of [null, undefined, "icon.svg"]) {
          const subject = { isScratch, faviconPath, projectIcon };
          expect([subject, hasDefaultProjectIcon(subject as never)]).toEqual([subject, panel.hasDefaultProjectIcon(subject)]);
        }
      }
    }
  });
});

describe("withProjectGroupingOverride", () => {
  test("sets, replaces and removes an override like web", () => {
    const existing = { a: "separate", b: "repository" } as const;
    for (const selection of ["inherit", "repository", "repository_path", "separate"] as const) {
      for (const key of ["a", "c"]) {
        expect(withProjectGroupingOverride(existing, key, selection)).toEqual(grouping.withProjectGroupingOverride(existing, key, selection) as never);
      }
    }
    expect(withProjectGroupingOverride(undefined, "a", "separate")).toEqual(grouping.withProjectGroupingOverride(undefined, "a", "separate") as never);
  });
});
