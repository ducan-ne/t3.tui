/**
 * Web's branch-mismatch rules, pinned against their definitions (`BranchToolbar.logic.ts`, `ChatView.logic.ts`;
 * neither loads under `importWebLogic`) and `BranchToolbar.logic.test.ts` "detects when a local thread is
 * associated with a different branch than the checkout".
 */
import { describe, expect, test } from "bun:test";

import {
  branchMismatchBannerFor,
  branchMismatchKey,
  createBranchRestore,
  dismissBranchMismatchForSession,
  resolveLocalCheckoutBranchMismatch,
  shouldShowBranchMismatchBanner,
} from "../../src/state/branchMismatch.ts";

describe("resolveLocalCheckoutBranchMismatch", () => {
  const base = { effectiveEnvMode: "local", activeWorktreePath: null, activeThreadBranch: "feature/thread", currentGitBranch: "feature/current" } as const;
  test("detects when a local thread is associated with a different branch than the checkout", () => {
    expect(resolveLocalCheckoutBranchMismatch(base)).toEqual({ threadBranch: "feature/thread", currentBranch: "feature/current" });
  });
  test("a worktree thread, an unknown branch or the same branch is no mismatch", () => {
    expect(resolveLocalCheckoutBranchMismatch({ ...base, effectiveEnvMode: "worktree" })).toBeNull();
    expect(resolveLocalCheckoutBranchMismatch({ ...base, activeWorktreePath: "/wt" })).toBeNull();
    expect(resolveLocalCheckoutBranchMismatch({ ...base, activeThreadBranch: null })).toBeNull();
    expect(resolveLocalCheckoutBranchMismatch({ ...base, currentGitBranch: null })).toBeNull();
    expect(resolveLocalCheckoutBranchMismatch({ ...base, currentGitBranch: "feature/thread" })).toBeNull();
  });
});

describe("banner visibility", () => {
  const mismatch = { threadBranch: "a", currentBranch: "b" };
  test("the key names the thread and both branches", () => {
    expect(branchMismatchKey("t1", mismatch)).toBe("t1:a:b");
    expect(branchMismatchKey(null, mismatch)).toBeNull();
    expect(branchMismatchKey("t1", null)).toBeNull();
  });
  test("shows with composer content or once shown for this mismatch, never when dismissed", () => {
    const input = { hasMismatch: true, isDismissed: false, composerHasContent: false, wasShownForCurrentMismatch: false };
    expect(shouldShowBranchMismatchBanner(input)).toBe(false);
    expect(shouldShowBranchMismatchBanner({ ...input, composerHasContent: true })).toBe(true);
    expect(shouldShowBranchMismatchBanner({ ...input, wasShownForCurrentMismatch: true })).toBe(true);
    expect(shouldShowBranchMismatchBanner({ ...input, composerHasContent: true, isDismissed: true })).toBe(false);
    expect(shouldShowBranchMismatchBanner({ ...input, composerHasContent: true, hasMismatch: false })).toBe(false);
  });
  test("once revealed the banner stays while the composer empties, until dismissed", () => {
    const at = { threadId: "reveal", mismatch };
    expect(branchMismatchBannerFor({ ...at, composerHasContent: false })).toBeNull();
    expect(branchMismatchBannerFor({ ...at, composerHasContent: true })?.key).toBe("reveal:a:b");
    expect(branchMismatchBannerFor({ ...at, composerHasContent: false })?.key).toBe("reveal:a:b");
    dismissBranchMismatchForSession("reveal:a:b");
    expect(branchMismatchBannerFor({ ...at, composerHasContent: true })).toBeNull();
  });
});

describe("restore", () => {
  function restorer(options: { write?: boolean; switchRefName?: string | null; switchFails?: boolean; switchError?: unknown; confirmAnswer?: boolean } = {}) {
    const log: unknown[] = [];
    const restore = createBranchRestore({
      canWriteSourceControl: () => options.write ?? true,
      switchRef: async (request) => {
        log.push(["switchRef", request]);
        return options.switchFails === true
          ? { _tag: "Failure", cause: (await import("effect/Cause")).fail(options.switchError ?? new Error("conflict")) }
          : { _tag: "Success", value: { refName: options.switchRefName === undefined ? "a" : options.switchRefName } };
      },
      updateMetadata: async (request) => {
        log.push(["updateMetadata", request]);
        return { _tag: "Success", value: undefined };
      },
      refreshStatus: (environmentId, cwd) => void log.push(["refresh", environmentId, cwd]),
      confirm: async (request) => {
        log.push(["confirm", request.title]);
        return options.confirmAnswer ?? true;
      },
      notify: (title, description) => void log.push(["notify", title, description]),
      publishRestoring: (keys) => void log.push(["restoring", keys]),
    });
    const target = (overrides: Record<string, unknown> = {}) => ({
      environmentId: "env" as never, threadId: "t1" as never, branch: "a", projectCwd: "/repo",
      mismatch: { threadBranch: "a", currentBranch: "b" }, hasWorkingTreeChanges: false, ...overrides,
    });
    return { restore, log, target };
  }

  test("switches the checkout to the thread's branch and refreshes", async () => {
    const { restore, log, target } = restorer();
    await restore.restore(target());
    expect(log).toEqual([
      ["restoring", ["env:t1"]],
      ["switchRef", { environmentId: "env", input: { cwd: "/repo", refName: "a" } }],
      ["refresh", "env", "/repo"],
      ["restoring", []],
    ]);
  });

  test("a thread recorded on another branch than the switch landed on is updated to it, worktreePath null", async () => {
    const { restore, log, target } = restorer({ switchRefName: "a-renamed" });
    await restore.restore(target());
    expect(log).toContainEqual(["updateMetadata", { environmentId: "env", input: { threadId: "t1", branch: "a-renamed", worktreePath: null } }]);
  });

  test("a dirty checkout asks first; Cancel switches nothing", async () => {
    const { restore, log, target } = restorer({ confirmAnswer: false });
    await restore.restore(target({ hasWorkingTreeChanges: true }));
    expect(log).toEqual([["confirm", "Switch to a?"]]);
  });

  test("without the source control write scope nothing happens", async () => {
    const { restore, log, target } = restorer({ write: false });
    await restore.restore(target({ hasWorkingTreeChanges: true }));
    expect(log).toEqual([]);
  });

  test("a failed switch reports 'Failed to switch checkout' and stops restoring", async () => {
    const { restore, log, target } = restorer({ switchFails: true });
    await restore.restore(target());
    expect(log).toContainEqual(["notify", "Failed to switch checkout", "conflict"]);
    expect(log).toContainEqual(["restoring", []]);
  });

  test("a failed git command reports what git said", async () => {
    const { GitCommandError } = await import("@t3tools/contracts/git");
    const error = new GitCommandError({ operation: "switchRef", command: "git switch a", cwd: "/repo", detail: "Your changes would be overwritten." });
    const { restore, log, target } = restorer({ switchFails: true, switchError: error });
    await restore.restore(target());
    expect(log).toContainEqual(["notify", "Failed to switch checkout", "Your changes would be overwritten."]);
  });
});
