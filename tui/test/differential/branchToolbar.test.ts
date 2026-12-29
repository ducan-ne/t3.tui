/**
 * `state/branchToolbar.ts` against web's own modules: `components/BranchToolbar.logic.ts`,
 * `state/paginatedBranches.ts` and `hooks/useOrderWhileOpen.ts`. Each case feeds both the same input.
 */
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { AsyncResult } from "effect/reactivity";

// `session-logic.ts` (imported by the web module) pulls zustand's `shallow`, and `useOrderWhileOpen.ts` react: neither is installed.
redirectWebImports((specifier) =>
  specifier === "zustand/vanilla/shallow" ? path.join(import.meta.dir, "stubs/zustandShallow.ts") : undefined,
);
redirectWebImports((specifier, importer) =>
  specifier === "react" && importer.includes("/t3/apps/web/") ? path.join(import.meta.dir, "stubs/reactStub.ts") : undefined,
);

import { mSource } from "gt-i18n";

import * as tui from "../../src/state/branchToolbar.ts";
import { GitCommandError, T3State } from "../../src/t3-bridge/index.ts";
import { importWebLogic, redirectWebImports } from "./webLogic.ts";

const web = await importWebLogic<any>("components/BranchToolbar.logic.ts");
const webPaginated = await importWebLogic<any>("state/paginatedBranches.ts");

const ref = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  current: false,
  isDefault: false,
  isRemote: false,
  worktreePath: null,
  ...extra,
});

describe("branch toolbar rules match web", () => {
  test("resolvePreviousWorktreeSeed picks the latest unarchived other worktree", () => {
    const threads = [
      { branch: "a", worktreePath: "/wt/a", updatedAt: "2026-01-01T00:00:00.000Z" },
      { branch: "b", worktreePath: "/wt/b", updatedAt: "2026-03-01T00:00:00.000Z" },
      { branch: "c", worktreePath: "/wt/c", updatedAt: "2026-04-01T00:00:00.000Z", archivedAt: "2026-04-02T00:00:00.000Z" },
      { branch: "d", worktreePath: null, updatedAt: "2026-05-01T00:00:00.000Z" },
      { branch: "e", worktreePath: "/wt/e", updatedAt: "not a date" },
    ];
    for (const currentWorktreePath of [null, "/wt/b", "/wt/a"]) {
      expect(tui.resolvePreviousWorktreeSeed({ threads, currentWorktreePath })).toEqual(
        web.resolvePreviousWorktreeSeed({ threads, currentWorktreePath }),
      );
    }
    expect(tui.resolvePreviousWorktreeSeed({ threads: [], currentWorktreePath: null })).toEqual(
      web.resolvePreviousWorktreeSeed({ threads: [], currentWorktreePath: null }),
    );
  });

  test("labels", () => {
    for (const seed of [{ branch: "feat/x", worktreePath: "/wt" }, { branch: null, worktreePath: "/wt" }]) {
      expect(tui.resolvePreviousWorktreeLabel(seed)).toBe(web.resolvePreviousWorktreeLabel(seed));
    }
    for (const mode of ["local", "worktree"] as const) {
      expect(tui.resolveEnvModeLabel(mode)).toBe(web.resolveEnvModeLabel(mode));
      for (const path of [null, "/repo/.t3/worktrees/feat", "C:\\wt\\feat\\"]) {
        expect(tui.resolveLockedWorkspaceLabel(path, mode)).toBe(web.resolveLockedWorkspaceLabel(path, mode));
        expect(tui.resolveCurrentWorkspaceLabel(path)).toBe(web.resolveCurrentWorkspaceLabel(path));
      }
    }
  });

  test("resolveBranchTriggerLabel", () => {
    for (const activeWorktreePath of [null, "/wt"])
      for (const effectiveEnvMode of ["local", "worktree"] as const)
        for (const resolvedActiveBranch of [null, "main"])
          for (const resolvedActiveBranchIsRemote of [null, true, false])
            for (const startFromOrigin of [true, false]) {
              const input = { activeWorktreePath, effectiveEnvMode, resolvedActiveBranch, resolvedActiveBranchIsRemote, startFromOrigin };
              expect(tui.resolveBranchTriggerLabel(input)).toBe(web.resolveBranchTriggerLabel(input));
            }
  });

  test("env mode resolution", () => {
    for (const activeWorktreePath of [null, "/wt"])
      for (const hasServerThread of [true, false])
        for (const draftThreadEnvMode of [undefined, "local", "worktree"] as const)
          for (const preparingWorktree of [undefined, true, false]) {
            const input = { activeWorktreePath, hasServerThread, draftThreadEnvMode, preparingWorktree };
            expect(tui.resolveEffectiveEnvMode(input)).toBe(web.resolveEffectiveEnvMode(input));
          }
    for (const nextWorktreePath of [null, "/wt"])
      for (const currentWorktreePath of [null, "/old"])
        for (const effectiveEnvMode of ["local", "worktree"] as const) {
          const input = { nextWorktreePath, currentWorktreePath, effectiveEnvMode };
          expect(tui.resolveDraftEnvModeAfterBranchChange(input)).toBe(web.resolveDraftEnvModeAfterBranchChange(input));
        }
    for (const isScratchProject of [true, false])
      for (const isGitRepo of [true, false])
        for (const tracksGitRepositories of [true, false]) {
          const input = { isScratchProject, isGitRepo, tracksGitRepositories };
          expect(tui.offersWorkspaceModes(input)).toBe(web.offersWorkspaceModes(input));
        }
  });

  test("resolveBranchToolbarValue", () => {
    for (const envMode of ["local", "worktree"] as const)
      for (const activeWorktreePath of [null, "/wt"])
        for (const activeThreadBranch of [null, "feat"])
          for (const currentGitBranch of [null, "main"]) {
            const input = { envMode, activeWorktreePath, activeThreadBranch, currentGitBranch };
            expect(tui.resolveBranchToolbarValue(input)).toBe(web.resolveBranchToolbarValue(input));
          }
  });

  test("resolveDefaultWorktreeBaseBranch is client-runtime's, as web imports it", () => {
    const cases: Array<[unknown[], string | null]> = [
      [[], null],
      [[ref("a"), ref("b", { current: true })], "b"],
      [[ref("a", { current: true }), ref("main", { isDefault: true })], "main"],
      [[ref("a")], null],
    ];
    expect(tui.resolveDefaultWorktreeBaseBranch).toBe(T3State.VcsState.resolveDefaultWorktreeBaseBranch);
    for (const [refs, base] of cases) expect(tui.resolveDefaultWorktreeBaseBranch(refs as never)).toBe(base);
  });

  test("resolveConfirmedSelectedRef", () => {
    const listed = ref("feat", { worktreePath: "/wt/feat" });
    for (const read of [null, { refs: [] }, { refs: [ref("feat", { current: true })] }, { refs: [ref("feat", { current: true, isRemote: true })] }, { refs: [ref("feat")] }, { refs: [ref("feat", { worktreePath: "/wt/feat" })] }, { refs: [ref("feat", { worktreePath: "/wt/other" })] }, { refs: [ref("feat", { worktreePath: "/wt/feat", isRemote: true })] }]) {
      expect(tui.resolveConfirmedSelectedRef(listed as never, read as never)).toEqual(web.resolveConfirmedSelectedRef(listed, read));
    }
  });

  test("resolveBranchSelectionTarget", () => {
    for (const activeProjectCheckoutRoot of [undefined, "/repo"])
      for (const activeWorktreePath of [null, "/repo/.t3/wt/feat"])
        for (const refName of [
          { isDefault: false, worktreePath: null },
          { isDefault: true, worktreePath: null },
          { isDefault: false, worktreePath: "/repo" },
          { isDefault: false, worktreePath: "/repo/sub" },
          { isDefault: false, worktreePath: "/elsewhere/wt" },
        ]) {
          const input = { activeProjectCwd: "/repo", activeProjectCheckoutRoot, activeWorktreePath, refName };
          expect(tui.resolveBranchSelectionTarget(input)).toEqual(web.resolveBranchSelectionTarget(input));
        }
  });

  test("isWorktreeChangeBlocked", () => {
    const runtimes = [null, ...["idle", "queued", "preparing", "starting", "running", "waiting", "stopped"].map((status) => ({ status, activeRunId: status === "queued" ? null : "run-1" }))];
    for (const runtime of runtimes)
      for (const nextWorktreePath of [null, "/wt"]) {
        const input = { runtime, currentWorktreePath: null, nextWorktreePath };
        expect(tui.isWorktreeChangeBlocked(input as never)).toBe(web.isWorktreeChangeBlocked(input));
      }
  });

  test("shouldIncludeBranchPickerItem", () => {
    const items = ["main", "feature/login", "origin/feature/login", "__create_new_branch__:Foo bar", "__checkout_pull_request__:#12"];
    for (const normalizedQuery of ["", "login", "feat log", "foo bar", "foo-bar", "#12", "zzz"])
      for (const createBranchItemValue of [null, "__create_new_branch__:Foo bar"])
        for (const checkoutPullRequestItemValue of [null, "__checkout_pull_request__:#12"])
          for (const itemValue of items) {
            const input = { itemValue, normalizedQuery, createBranchItemValue, checkoutPullRequestItemValue };
            expect(tui.shouldIncludeBranchPickerItem(input)).toBe(web.shouldIncludeBranchPickerItem(input));
          }
  });

  test("toBranchActionErrorMessage", () => {
    const resolve = (message: unknown) => (typeof message === "string" ? message : mSource(message as never));
    const git = new GitCommandError({ operation: "switch", command: "git switch", cwd: "/repo", detail: "local changes", reason: "branch_already_exists" });
    for (const error of [new Error("boom"), "not an error", git]) {
      expect(tui.toBranchActionErrorMessage(error)).toBe(web.toBranchActionErrorMessage(error, resolve));
    }
    expect(tui.toBranchActionErrorMessage(git)).toBe("local changes (branch_already_exists)");
  });

  test("isPaginatedBranchesNextPagePending", () => {
    const page = { refs: [], isRepo: true, hasPrimaryRemote: false, nextCursor: null, totalCount: 0 };
    const cases = [
      [],
      [AsyncResult.success(page)],
      [AsyncResult.success(page), AsyncResult.waiting(AsyncResult.initial())],
      [AsyncResult.success(page), AsyncResult.waiting(AsyncResult.success(page))],
      [AsyncResult.success(page), AsyncResult.success(page)],
    ];
    for (const results of cases) expect(tui.isPaginatedBranchesNextPagePending(results as never)).toBe(webPaginated.isPaginatedBranchesNextPagePending(results));
  });
});

describe("Run on ordering matches web", () => {
  test("keepOrder", async () => {
    const webOrder = await importWebLogic<any>("hooks/useOrderWhileOpen.ts");
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    for (const order of [null, ["c", "a"], ["d", "c", "b", "a"], []]) {
      expect(tui.keepOrder(items, order, (item) => item.id)).toEqual(webOrder.keepOrder(items, order, (item: any) => item.id));
    }
  });

  test("isPinnedSectionBoundary marks the first unpinned row after a pinned run (web useEnvironmentPin.ts)", () => {
    const pinned = [true, true, false, false, true];
    expect(pinned.map((_, index) => tui.isPinnedSectionBoundary(pinned, index, (value) => value))).toEqual([false, false, true, false, false]);
    expect(tui.isPinnedSectionBoundary([false, false], 1, (value) => value)).toBe(false);
  });

  test("sortEnvironmentOptions follows useLogicalProjectEnvironments' comparator", () => {
    const options = [
      { environmentId: "e3", label: "Zed", isPrimary: false, pinned: false },
      { environmentId: "e1", label: "This device", isPrimary: true, pinned: false },
      { environmentId: "e2", label: "Alpha", isPrimary: false, pinned: true },
      { environmentId: "e4", label: "Beta", isPrimary: false, pinned: false },
    ];
    expect(tui.sortEnvironmentOptions(options).map((option) => option.environmentId)).toEqual(["e2", "e1", "e4", "e3"]);
  });
});

describe("composer strip rules match web", () => {
  test("shouldShowEnvironmentIndicator and shouldShowComposerContextStrip", () => {
    for (const activeEnvironment of [null, { isPrimary: true }, { isPrimary: false }])
      for (const canPickEnvironment of [true, false]) {
        const input = { activeEnvironment, canPickEnvironment };
        expect(tui.shouldShowEnvironmentIndicator(input)).toBe(web.shouldShowEnvironmentIndicator(input));
      }
    for (const isDraftHeroState of [true, false])
      for (const persistInActiveThreads of [true, false])
        for (const hasActiveProject of [true, false])
          for (const workspaceModesOffered of [true, false])
            for (const showEnvironmentIndicator of [true, false]) {
              const input = { isDraftHeroState, persistInActiveThreads, hasActiveProject, workspaceModesOffered, showEnvironmentIndicator };
              expect(tui.shouldShowComposerContextStrip(input)).toBe(web.shouldShowComposerContextStrip(input));
            }
  });

  test("isThreadEnvironmentLocked locks on messages, a runtime or a provider thread (web ChatView.logic.ts)", () => {
    expect(tui.isThreadEnvironmentLocked({ messageCount: 0, hasRuntime: false, activeProviderThreadId: null })).toBe(false);
    expect(tui.isThreadEnvironmentLocked({ messageCount: 1, hasRuntime: false, activeProviderThreadId: null })).toBe(true);
    expect(tui.isThreadEnvironmentLocked({ messageCount: 0, hasRuntime: true, activeProviderThreadId: null })).toBe(true);
    expect(tui.isThreadEnvironmentLocked({ messageCount: 0, hasRuntime: false, activeProviderThreadId: "p" })).toBe(true);
  });
});
