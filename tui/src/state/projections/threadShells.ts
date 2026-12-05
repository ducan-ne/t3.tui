import { T3State } from "../../t3-bridge/index.ts";
import type { ThreadActivityStatus, ThreadSummary } from "../../ui/types.ts";

export function statusFromThreadListStatus(
  listStatus: T3State.ThreadStatusState.ThreadListStatus,
  settledAt: unknown,
): ThreadActivityStatus {
  switch (listStatus) {
    case "approval":
      return "waiting_approval";
    case "input":
    case "request":
      return "waiting_input";
    case "failed":
    case "limited":
      return "error";
    case "working":
    case "preparing":
    case "waiting":
      return "working";
    default:
      return settledAt != null ? "settled" : "idle";
  }
}

export function projectThreadShellSummary(
  thread: T3State.ModelsState.EnvironmentThreadShell,
): { readonly summary: ThreadSummary; readonly raw: T3State.ModelsState.EnvironmentThreadShell } {
  const listStatus = T3State.ThreadStatusState.resolveThreadListRowStatus(thread);
  const unseenCompletion = T3State.ThreadStatusState.hasUnseenCompletion(thread);
  const provider = (thread.modelSelection as { readonly provider?: string } | null | undefined)?.provider;
  return {
    raw: thread,
    summary: {
      id: thread.id,
      projectId: thread.projectId,
      environmentId: thread.environmentId,
      title: thread.title,
      ...(thread.branch == null ? {} : { branch: thread.branch }),
      ...(thread.worktreePath == null ? {} : { worktreePath: thread.worktreePath }),
      ...(provider === undefined ? {} : { provider: String(provider) }),
      ...(thread.modelSelection?.model === undefined
        ? {}
        : { modelLabel: String(thread.modelSelection.model) }),
      status: statusFromThreadListStatus(listStatus, thread.settledAt),
      listStatus,
      ...(thread.pinnedAt != null ? { pinned: true } : {}),
      ...(thread.archivedAt != null ? { archived: true } : {}),
      ...(thread.snoozedUntil !== undefined ? { snoozedUntil: thread.snoozedUntil } : {}),
      ...(unseenCompletion ? { unseenCompletion: true } : {}),
      updatedAt: typeof thread.updatedAt === "string" ? thread.updatedAt : new Date().toISOString(),
      unreadCount: unseenCompletion ? 1 : 0,
    },
  };
}
