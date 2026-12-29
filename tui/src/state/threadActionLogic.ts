/**
 * The pure rules behind web's thread actions, ported where they live only in `apps/web/src`:
 * - `components/threadActionMenu.logic.ts`: `threadActionRequiresOperate`, `isThreadTriageAction`,
 *   `canMarkLatestRunUnread`;
 * - `worktreeCleanup.ts`: `getOrphanedWorktreePathForThread`, `formatWorktreePathForDisplay`;
 * - `components/Sidebar.logic.ts`: `getFallbackThreadIdAfterDelete`, `shouldNavigateAfterThreadPark`;
 * - `hooks/useThreadActions.ts`: `topOfPinnedRunOrderKey`.
 * `tui/test/differential/threadActionLogic.test.ts` runs each against web's own module.
 */
import { T3Shared, T3State } from "../t3-bridge/index.ts";
import type { TuiAppActions } from "../ui/types.ts";

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: string): boolean {
  return ![
    "find",
    "organize",
    "hand-off",
    "popout",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "share-guest",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

export function isThreadTriageAction(action: string): boolean {
  return (
    action === "settle" ||
    action === "unsettle" ||
    action === "snooze" ||
    action === "unsnooze" ||
    action.startsWith("snooze:")
  );
}

/**
 * A stopped run and a scheduled check that said nothing have no result of their own to mark
 * unread, so the menus leave the action out after one.
 */
export function canMarkLatestRunUnread(
  run: { readonly status: string; readonly completedAt?: string | null } | null | undefined,
  source?: { readonly latestRunQuiet?: boolean | undefined } | null,
): boolean {
  return run?.completedAt != null && run.status !== "interrupted" && run.status !== "cancelled" && source?.latestRunQuiet !== true;
}

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<{ readonly id: string; readonly worktreePath: string | null }>,
  threadId: string,
  projects: ReadonlyArray<{ readonly workspaceRoot: string }> = [],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) return null;
  const targetWorktreePath = targetThread.worktreePath?.trim();
  if (!targetWorktreePath) return null;
  // Confirming deletion force-removes the folder, including any project or other thread's checkout inside it.
  const isShared =
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath !== null &&
        T3Shared.PathShared.isSameOrInsideProjectPath(targetWorktreePath, thread.worktreePath),
    ) ||
    projects.some((project) => T3Shared.PathShared.isSameOrInsideProjectPath(targetWorktreePath, project.workspaceRoot));
  return isShared ? null : targetWorktreePath;
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) return worktreePath;
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}

type FallbackThread = {
  readonly id: string;
  readonly environmentId: string;
  readonly projectId: string;
  readonly settledOverride?: string | null;
  readonly lineage: Parameters<typeof T3State.ThreadsState.isShownUnderParent>[1];
} & T3State.ThreadSortState.ThreadSortInput &
  T3State.ThreadSettledState.ThreadSnoozeShell;

/** The thread to open after deleting one: the first listed, unsettled, awake thread of the same project. */
export function getFallbackThreadIdAfterDelete<T extends FallbackThread>(input: {
  readonly threads: readonly T[];
  readonly deletedThreadId: string;
  readonly deletedThreadIds?: ReadonlySet<string>;
  readonly sortOrder: "updated_at" | "created_at";
  readonly now: string;
  readonly delegatedUnderParent: ReadonlySet<string>;
}): string | null {
  const { deletedThreadId, deletedThreadIds, sortOrder, now, threads, delegatedUnderParent } = input;
  const deletedThread = threads.find((thread) => thread.id === deletedThreadId);
  if (!deletedThread) return null;
  return (
    T3State.ThreadSortState.sortThreads(
      threads.filter(
        (thread) =>
          thread.projectId === deletedThread.projectId &&
          thread.id !== deletedThreadId &&
          !deletedThreadIds?.has(thread.id) &&
          thread.settledOverride !== "settled" &&
          !T3State.ThreadSettledState.effectiveSnoozed(thread, { now }) &&
          !T3State.ThreadsState.isShownUnderParent(
            { environmentId: thread.environmentId as never, threadId: thread.id as never },
            thread.lineage,
            delegatedUnderParent,
          ),
      ) as never,
      sortOrder,
    )[0]?.id ?? null
  );
}

/** Whether a settle or snooze that just succeeded should move the route off the thread (web `shouldNavigateAfterThreadPark`). */
export function shouldNavigateAfterThreadPark(input: {
  readonly threadKey: string;
  readonly currentThreadKey: string | null;
  readonly action: "settle" | "snooze";
  readonly now: string;
  readonly thread: (T3State.ThreadSettledState.ThreadSnoozeShell & { readonly settledOverride?: string | null }) | null;
}): boolean {
  return (
    input.threadKey === input.currentThreadKey &&
    input.thread !== null &&
    (input.action === "settle"
      ? input.thread.settledOverride === "settled"
      : T3State.ThreadSettledState.effectiveSnoozed(input.thread, { now: input.now }))
  );
}

/** The order key that puts a new pin at the top of the pinned run (web `topOfPinnedRunOrderKey`). */
export function topOfPinnedRunOrderKey(
  threads: ReadonlyArray<{ readonly pinnedAt?: string | null; readonly pinOrderKey?: string | null }>,
): string | undefined {
  return (
    T3Shared.PinOrderKey.topOfPinnedRunOrderKey(
      threads.flatMap((shell) => (shell.pinnedAt == null ? [] : [shell.pinOrderKey])),
    ) ?? undefined
  );
}

/**
 * Pin, or unpin (asking first when `confirmThreadUnpin` is on): web's `confirmAndUnpinThread` for the menu, the
 * `thread.pin` chord and the row key.
 */
export function togglePinWithConfirm(
  settings: { readonly confirmThreadUnpin?: boolean } | undefined,
  actions: Pick<TuiAppActions, "pinThread" | "confirmThreadOperation">,
  thread: { readonly id: string; readonly pinned?: boolean },
): void {
  const pinned = thread.pinned === true;
  if (pinned && settings?.confirmThreadUnpin === true && actions.confirmThreadOperation) actions.confirmThreadOperation(thread.id, "unpin");
  else actions.pinThread?.(thread.id, !pinned);
}
