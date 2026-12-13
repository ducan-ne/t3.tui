/**
 * Web's `WorktreeRepositoriesControl.tsx` rules and `worktreeRepositoryChoiceStore.ts`, on client-runtime's
 * `worktreeRepositoryChoices` / `resolveWorktreeRepositorySelection` (reused, not copied). The control is a React
 * component and cannot load under `importWebLogic`, so its inline rules are pinned here.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  readWorktreeRepositoryChoices,
  writeWorktreeRepositoryChoices,
} from "../../src/platform/worktreeRepositoryChoices.ts";
import {
  chooseWorktreeRepositories,
  deriveWorktreeRepositoriesView,
  filterRepositories,
  initialWorktreeRepositoryChoices,
  selectAllRepositories,
  setWorktreeBaseBranch,
  toggleRepository,
} from "../../src/state/worktreeRepositories.ts";

const folder = (name: string, overrides: Record<string, unknown> = {}) => ({ name, path: `/work/${name}`, state: "git", hasCommits: true, ...overrides });
const project = { environmentId: "env-a", id: "p-a" };
const empty = initialWorktreeRepositoryChoices({ chosenByProject: {}, baseBranchByProject: {} });
const derive = (folders: ReturnType<typeof folder>[] | null, store = empty, offersBaseBranch = false) =>
  deriveWorktreeRepositoriesView({ folders, projectRoot: "/work", project, draftId: "draft-1", store, offersBaseBranch });

describe("the repositories view", () => {
  test("is hidden while the folders load and when no repository has a commit to check out", () => {
    expect(derive(null)).toBeNull();
    expect(derive([folder("empty", { hasCommits: false }), folder("docs", { state: "plain" })])).toBeNull();
  });

  test("takes every repository by default up to the server's limit and sends no choice until the user makes one", () => {
    const view = derive([folder("api"), folder("web")])!;
    expect(view.selected).toEqual(["/work/api", "/work/web"]);
    expect(view.label).toBe("All repositories");
    expect(view.strategyRepositories).toBeUndefined();
    expect(view.needsChoice).toBe(false);
    expect(view.chosen).toBe(false);
  });

  test("a project tracking more than the default maximum needs a choice", () => {
    const many = Array.from({ length: 12 }, (_, index) => folder(`repo-${index}`));
    const view = derive(many)!;
    expect(view.selected).toEqual([]);
    expect(view.needsChoice).toBe(true);
    expect(view.label).toBe("Choose repositories");
  });

  test("Select none sends repositories: [] and Select all / a toggle send the chosen paths (stored in the draft, remembered for the project)", () => {
    const folders = [folder("api"), folder("web"), folder("docs")];
    const base = derive(folders)!;
    const none = chooseWorktreeRepositories(empty, project, "draft-1", []);
    const noneView = derive(folders, none)!;
    expect(noneView.strategyRepositories).toEqual([]);
    expect(noneView.label).toBe("No repositories");
    expect(noneView.chosen).toBe(true);
    const toggled = toggleRepository(base, "/work/web", false);
    expect(toggled).toEqual(["/work/api", "/work/docs"]);
    const afterToggle = chooseWorktreeRepositories(empty, project, "draft-1", toggled);
    expect(derive(folders, afterToggle)!.strategyRepositories).toEqual([{ path: "/work/api" }, { path: "/work/docs" }]);
    expect(derive(folders, afterToggle)!.label).toBe("2 repositories");
    expect(selectAllRepositories(base)).toEqual(["/work/api", "/work/web", "/work/docs"]);
    // A new draft of the same project starts from the project's last choice.
    const other = deriveWorktreeRepositoriesView({ folders: folders as never, projectRoot: "/work", project, draftId: "draft-2", store: afterToggle, offersBaseBranch: false })!;
    expect(other.selected).toEqual(["/work/api", "/work/docs"]);
  });

  test("the base branch is remembered per project and offered only for a plain project folder", () => {
    const store = setWorktreeBaseBranch(empty, project, "release");
    expect(derive([folder("api")], store, true)).toMatchObject({ offersBaseBranch: true, baseBranch: "release" });
    expect(derive([folder("api")], store, false)).toMatchObject({ offersBaseBranch: false });
    expect(derive([folder("api")], empty, true)!.baseBranch).toBe("");
  });
});

describe("the filter", () => {
  const choices = derive([folder("API-Server"), folder("web"), folder("tools", { path: "/work/infra/tools" })])!.choices;
  test("narrows by name or relative path, ignoring case", () => {
    expect(filterRepositories(choices, "api").map((choice) => choice.name)).toEqual(["API-Server"]);
    expect(filterRepositories(choices, " infra ").map((choice) => choice.name)).toEqual(["tools"]);
    expect(filterRepositories(choices, "").length).toBe(3);
    expect(filterRepositories(choices, "nothing")).toEqual([]);
  });
});

describe("persistence in the config directory", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  test("choices and base branches round-trip and a damaged file reads as empty", () => {
    dir = mkdtempSync(join(tmpdir(), "t3-worktree-repos-"));
    const env = { T3_TUI_CONFIG_DIR: dir } as NodeJS.ProcessEnv;
    expect(readWorktreeRepositoryChoices(env)).toEqual({ chosenByProject: {}, baseBranchByProject: {} });
    const document = { chosenByProject: { "env-a\u0000p-a": ["/work/api"] }, baseBranchByProject: { "env-a\u0000p-a": "release" } };
    writeWorktreeRepositoryChoices(document, env);
    expect(readWorktreeRepositoryChoices(env)).toEqual(document);
    writeFileSync(join(dir, "worktree-repository-choices.json"), "{ not json");
    expect(readWorktreeRepositoryChoices(env)).toEqual({ chosenByProject: {}, baseBranchByProject: {} });
  });
});
