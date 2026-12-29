/**
 * `state/threadActionLogic.ts` against web's own modules, fed the same inputs:
 * - `components/threadActionMenu.logic.ts`: `threadActionRequiresOperate`, `isThreadTriageAction`,
 *   `canMarkLatestRunUnread`, and the disabled flags of `buildThreadActionMenuItems`;
 * - `worktreeCleanup.ts`: `getOrphanedWorktreePathForThread`, `formatWorktreePathForDisplay`;
 * - `components/Sidebar.logic.ts`: `getFallbackThreadIdAfterDelete`, `shouldNavigateAfterThreadPark`.
 */
import { describe, expect, test } from "bun:test";

import {
  canMarkLatestRunUnread,
  formatWorktreePathForDisplay,
  getFallbackThreadIdAfterDelete,
  getOrphanedWorktreePathForThread,
  isThreadTriageAction,
  shouldNavigateAfterThreadPark,
  threadActionRequiresOperate,
} from "../../src/state/threadActionLogic.ts";
import { importWebLogic, registerWebUiStubs } from "./webLogic.ts";

/** The web functions under test, typed loosely: tsc must not pull the web app's sources into this workspace. */
type WebFn = (...args: any[]) => any;
type MenuLogic = Record<"threadActionRequiresOperate" | "isThreadTriageAction" | "canMarkLatestRunUnread" | "buildThreadActionMenuItems", WebFn>;
type WorktreeCleanup = Record<"getOrphanedWorktreePathForThread" | "formatWorktreePathForDisplay", WebFn>;
type SidebarLogic = Record<"getFallbackThreadIdAfterDelete" | "shouldNavigateAfterThreadPark", WebFn>;

const menu = await importWebLogic<MenuLogic>("components/threadActionMenu.logic.ts");
const cleanup = await importWebLogic<WorktreeCleanup>("worktreeCleanup.ts");
registerWebUiStubs();
const sidebar = await importWebLogic<SidebarLogic>("components/Sidebar.logic.ts");

const ACTION_IDS = [
  "find", "organize", "hand-off", "popout", "new-thread-on-branch", "turn-into-project", "project-settings", "pin", "unpin",
  "settle", "unsettle", "auto-settle", "auto-settle:enabled", "auto-settle:disabled", "snooze", "snooze:tonight", "snooze:custom",
  "unsnooze", "groups", "group", "group:abc", "ungroup", "rename", "regenerate-title", "mark-unread", "share-guest",
  "move-workspace", "continue-elsewhere", "copy", "copy-path", "copy-branch", "copy-thread", "copy-thread-id", "archive", "delete",
];

describe("menu rules (threadActionMenu.logic.ts)", () => {
  test("threadActionRequiresOperate agrees for every menu id", () => {
    for (const id of ACTION_IDS) expect([id, threadActionRequiresOperate(id)]).toEqual([id, menu.threadActionRequiresOperate(id as never)]);
  });

  test("isThreadTriageAction agrees for every menu id", () => {
    for (const id of ACTION_IDS) expect([id, isThreadTriageAction(id)]).toEqual([id, menu.isThreadTriageAction(id)]);
  });

  test("canMarkLatestRunUnread agrees", () => {
    const runs = [
      null, undefined, { status: "completed", completedAt: "2026-01-01T00:00:00.000Z" }, { status: "completed", completedAt: null },
      { status: "interrupted", completedAt: "2026-01-01T00:00:00.000Z" }, { status: "cancelled", completedAt: "2026-01-01T00:00:00.000Z" },
      { status: "failed", completedAt: "2026-01-01T00:00:00.000Z" }, { status: "running" },
    ];
    for (const run of runs) {
      for (const source of [undefined, {}, { latestRunQuiet: false }, { latestRunQuiet: true }]) {
        expect(canMarkLatestRunUnread(run, source)).toBe(menu.canMarkLatestRunUnread(run, source));
      }
    }
  });

  test("web's built menu disables exactly the items threadActionRequiresOperate names when the connection cannot operate", () => {
    const state = {
      canFind: true, canPopout: true, canRename: true, grouped: false, groups: [], branch: "main",
      isPinned: false, isSettled: false, autoSettleEnabled: true, isSnoozed: false, canSnoozeNow: true, isRegeneratingTitle: false,
      isRunning: false, hasCompletedRun: true, snoozePresets: [], canShareWithGuest: true, canMoveWorkspace: true, canContinueElsewhere: true,
      canTurnIntoProject: true,
      supports: { settlement: true, autoSettleOptOut: true, snooze: true, pinning: true, titleRegeneration: true },
    } as const;
    for (const canTriage of [false, true]) {
      const operator = menu.buildThreadActionMenuItems({ ...state, canOperate: true, canTriage });
      const readOnly = menu.buildThreadActionMenuItems({ ...state, canOperate: false, canTriage });
      expect(readOnly.map((item: { id: string }) => item.id)).toEqual(operator.map((item: { id: string }) => item.id));
      for (const [index, item] of (readOnly as Array<{ id: string; disabled?: boolean }>).entries()) {
        const expectedDisabled = threadActionRequiresOperate(item.id) && !(canTriage && isThreadTriageAction(item.id));
        // A disabled-by-state item (running, no completed run) is disabled either way; compare the operate gate only.
        expect([item.id, item.disabled === true || (operator as Array<{ disabled?: boolean }>)[index]!.disabled === true]).toEqual([item.id, expectedDisabled || (operator as Array<{ disabled?: boolean }>)[index]!.disabled === true]);
      }
    }
  });
});

describe("worktree cleanup rules (worktreeCleanup.ts)", () => {
  const thread = (id: string, worktreePath: string | null) => ({ id, worktreePath });

  test("getOrphanedWorktreePathForThread agrees across shared, nested and project-root paths", () => {
    const cases: Array<[ReadonlyArray<{ id: string; worktreePath: string | null }>, string, ReadonlyArray<{ workspaceRoot: string }>]> = [
      [[thread("a", "/wt/a")], "a", []],
      [[thread("a", "/wt/a"), thread("b", "/wt/a")], "a", []],
      [[thread("a", "/wt/a"), thread("b", "/wt/a/nested")], "a", []],
      [[thread("a", "/wt/a/nested"), thread("b", "/wt/a")], "a", []],
      [[thread("a", "/wt/a"), thread("b", null)], "a", []],
      [[thread("a", "/wt/a")], "a", [{ workspaceRoot: "/wt/a" }]],
      [[thread("a", "/wt/a")], "a", [{ workspaceRoot: "/wt" }]],
      [[thread("a", "/wt/a")], "a", [{ workspaceRoot: "/other" }]],
      [[thread("a", "  /wt/a  ")], "a", []],
      [[thread("a", "  ")], "a", []],
      [[thread("a", null)], "a", []],
      [[thread("a", "/wt/a")], "missing", []],
    ];
    for (const [threads, id, projects] of cases) {
      expect(getOrphanedWorktreePathForThread(threads, id, projects)).toBe(cleanup.getOrphanedWorktreePathForThread(threads as never, id as never, projects as never));
    }
  });

  test("formatWorktreePathForDisplay agrees", () => {
    for (const path of ["/work/wt/feature", "/work/wt/feature/", "C:\\work\\feature", "feature", "  /a/b  ", "", "   ", "/"]) {
      expect(formatWorktreePathForDisplay(path)).toBe(cleanup.formatWorktreePathForDisplay(path));
    }
  });
});

describe("delete and park navigation (Sidebar.logic.ts)", () => {
  const NOW = "2026-03-09T12:00:00.000Z";
  const thread = (id: string, overrides: Record<string, unknown> = {}) => ({
    id, environmentId: "env", projectId: "p1", createdAt: "2026-03-09T10:00:00.000Z", updatedAt: "2026-03-09T10:00:00.000Z",
    settledOverride: "active", snoozedUntil: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    hasPendingApprovals: false, hasPendingUserInput: false, latestRun: null, runtime: null, ...overrides,
  });

  test("getFallbackThreadIdAfterDelete agrees: same project, unsettled, awake, listed, newest first", () => {
    const threads = [
      thread("deleted"),
      thread("newest", { updatedAt: "2026-03-09T11:00:00.000Z", createdAt: "2026-03-09T09:00:00.000Z" }),
      thread("older", { updatedAt: "2026-03-09T10:30:00.000Z", createdAt: "2026-03-09T11:30:00.000Z" }),
      thread("settled", { settledOverride: "settled", updatedAt: "2026-03-09T11:50:00.000Z" }),
      thread("snoozed", { snoozedUntil: "2999-01-01T00:00:00.000Z", updatedAt: "2026-03-09T11:55:00.000Z" }),
      thread("subagent", { updatedAt: "2026-03-09T11:56:00.000Z", lineage: { rootThreadId: "deleted", parentThreadId: "deleted", relationshipToParent: "subagent" } }),
      thread("delegated", { updatedAt: "2026-03-09T11:57:00.000Z" }),
      thread("elsewhere", { projectId: "p2", updatedAt: "2026-03-09T11:58:00.000Z" }),
    ];
    const delegatedUnderParent = new Set(["env:delegated"]);
    for (const sortOrder of ["updated_at", "created_at"] as const) {
      for (const deletedThreadIds of [undefined, new Set(["newest"]), new Set(["newest", "older"])]) {
        const input = { threads, deletedThreadId: "deleted", ...(deletedThreadIds === undefined ? {} : { deletedThreadIds }), sortOrder, now: NOW, delegatedUnderParent };
        expect(getFallbackThreadIdAfterDelete(input as never)).toBe(sidebar.getFallbackThreadIdAfterDelete(input as never));
      }
    }
    expect(getFallbackThreadIdAfterDelete({ threads, deletedThreadId: "missing", sortOrder: "updated_at", now: NOW, delegatedUnderParent: new Set() } as never)).toBeNull();
  });

  test("shouldNavigateAfterThreadPark agrees", () => {
    const settled = { settledOverride: "settled", snoozedUntil: null } as never;
    const active = { settledOverride: "active", snoozedUntil: null } as never;
    const snoozed = { settledOverride: "active", snoozedUntil: "2999-01-01T00:00:00.000Z" } as never;
    for (const action of ["settle", "snooze"] as const) {
      for (const thread of [settled, active, snoozed, null]) {
        for (const currentThreadKey of ["env:t1", "env:other", null]) {
          const input = { threadKey: "env:t1", currentThreadKey, action, now: "2026-03-09T12:00:00.000Z", thread };
          expect(shouldNavigateAfterThreadPark(input)).toBe(sidebar.shouldNavigateAfterThreadPark(input as never));
        }
      }
    }
  });
});
