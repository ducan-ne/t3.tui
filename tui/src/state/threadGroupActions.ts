/**
 * The group and bulk operations of the sidebar, as web's `Sidebar.tsx` runs them over the thread operations of
 * `threadActions.ts` (`pinThreadGroup`, the group heading's `onSettle` / `onWake` / `onSnooze`, `snoozeThreads`,
 * `handleMultiSelectContextMenu`) and `ThreadGroupDialog.tsx` (`useSetThreadGroups`, the dialog's `apply`). Each
 * thread is written on its own environment with the same command and payload web sends; nothing here is a second
 * implementation of a thread operation.
 */
import * as Cause from "effect/Cause";

import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  T3State,
  type AuthSessionState,
  type EnvironmentId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type { AsyncResult } from "effect/reactivity";
import type { ConfirmRequest } from "./archivedThreads.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { sessionHasScope } from "./settingsWrites.ts";
import { commandFailureMessage, type ThreadActionsController } from "./threadActions.ts";
import {
  groupChanges,
  shellThreadKey,
  type ThreadGroup,
  type ThreadGroupChange,
} from "./threadGroups.ts";
import type { TuiAppActions, TuiAppState } from "../ui/types.ts";

type Shell = T3State.ModelsState.EnvironmentThreadShell;
type Result<T = unknown> = ProviderCommandResult<T>;
type Ref = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

export type ThreadGroupDialogRequest =
  | { readonly kind: "add"; readonly threadIds: readonly string[] }
  | { readonly kind: "rename"; readonly group: ThreadGroup };

/** The open group dialog. The threads of an Add are read once, as web's `request.threads`. */
export interface ThreadGroupDialogSession {
  readonly id: number;
  readonly kind: "add" | "rename";
  /** Add: the threads and the groups they had when the dialog opened. */
  readonly threads: readonly { readonly threadId: string; readonly group: ThreadGroup | null }[];
  /** Rename: the group being renamed. */
  readonly group: ThreadGroup | null;
  name: string;
  busy: boolean;
}

export type ThreadGroupActionNames =
  | "threadGroupsEnabled"
  | "canOperateThreads"
  | "checkThreadOperations"
  | "setThreadGroups"
  | "openThreadGroupDialog"
  | "submitThreadGroupDialog"
  | "dissolveThreadGroup"
  | "pinThreadGroup"
  | "settleThreadGroup"
  | "wakeThreads"
  | "settleThreads"
  | "snoozeThreads"
  | "unpinThreads"
  | "regenerateThreadTitles"
  | "markThreadsUnread"
  | "deleteThreads"
  | "startThreadInGroup";

export interface ThreadGroupActionsDependencies {
  readonly state: () => TuiAppState;
  readonly session: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  /** Whether the environment's Labs > Thread groups setting is on. */
  readonly groupsEnabled: (environmentId: EnvironmentId) => boolean;
  /** `commands.setGroup`. */
  readonly setGroup: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId; readonly group: ThreadGroup | null; readonly expectedGroup: ThreadGroup | null };
  }) => Promise<Result>;
  /** `commands.regenerateTitle`. */
  readonly regenerateTitle: (request: { readonly environmentId: EnvironmentId; readonly input: { readonly threadId: ThreadId } }) => Promise<Result>;
  readonly threadActions: ThreadActionsController;
  readonly confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Web's toast: shown in the status line as `title: description`. */
  readonly notify: (title: string, description?: string) => void;
  readonly delegatedUnderParent: () => ReadonlySet<string>;
  /** Web's `handleNewThread(projectRef, { group })`: a new draft that joins `group` when sent. */
  readonly openGroupDraft: (projectRef: { readonly environmentId: EnvironmentId; readonly projectId: string }, group: ThreadGroup) => void;
  readonly openDialog: (session: ThreadGroupDialogSession) => void;
  readonly closeDialog: () => void;
}

/** `thrownErrorMessage(squashAtomCommandFailure(result)) ?? fallback`. */
function failureMessage(result: Result<unknown>, fallback: string): string {
  if (result._tag !== "Failure") return fallback;
  const error = T3State.RuntimeState.squashAtomCommandFailure(result as never);
  return T3State.ClientErrors.thrownErrorMessage(error) ?? fallback;
}

const failure = (error: unknown): Result<never> => ({ _tag: "Failure", cause: Cause.fail(error) });
const interrupted = (result: Result<unknown>) =>
  result._tag === "Failure" && (result.interrupted === true || Cause.hasInterruptsOnly(result.cause));

/** Web's `deleteSelectedThreadEntries` (`Sidebar.logic.ts`): only successful deletions count for shared-worktree checks. */
export async function deleteSelectedThreadEntries<TEntry extends { readonly threadKey: string }>(input: {
  readonly entries: readonly TEntry[];
  readonly delete: (entry: TEntry, deletedThreadKeys: ReadonlySet<string>) => Promise<Result | null>;
}): Promise<{ readonly deletedThreadKeys: Set<string>; readonly firstFailure: Result | null }> {
  const deletedThreadKeys = new Set<string>();
  let firstFailure: Result | null = null;
  for (const entry of input.entries) {
    const result = await input.delete(entry, deletedThreadKeys);
    if (result === null) continue;
    if (result._tag === "Failure") {
      if (interrupted(result)) break;
      firstFailure ??= result;
      continue;
    }
    deletedThreadKeys.add(entry.threadKey);
  }
  return { deletedThreadKeys, firstFailure };
}

/** Web's `titleRegenerationToast` (`components/threadTitleRegenerationToast.ts`): null when there is nothing to say. */
export function titleRegenerationNotice(
  results: ReadonlyArray<Result<{ readonly status?: string; readonly message?: string | null } | null | undefined>>,
): { readonly title: string; readonly description: string } | null {
  const failures = results.flatMap((result) => {
    if (result._tag === "Failure") return interrupted(result) ? [] : [commandFailureMessage(result)];
    return result.value?.status === "failed" ? [result.value.message ?? "Title generation failed."] : [];
  });
  if (failures.length > 0) {
    return {
      title:
        results.length === 1
          ? "Failed to regenerate thread title"
          : `Failed to regenerate ${failures.length} of ${results.length} thread titles`,
      description: failures[0]!,
    };
  }
  const kept = results.filter((result) => result._tag === "Success" && result.value?.status === "unchanged").length;
  if (kept === 0) return null;
  if (results.length === 1) return { title: "Title kept", description: "The current title already fits this thread." };
  return {
    title: kept === results.length ? "Titles kept" : `Kept ${kept} of ${results.length} titles`,
    description:
      kept === results.length ? "The current titles already fit these threads." : "Those titles already fit their threads.",
  };
}

export function createThreadGroupActions(deps: ThreadGroupActionsDependencies): Pick<TuiAppActions, ThreadGroupActionNames> {
  let dialogId = 0;
  const shells = (): readonly Shell[] => deps.state().rawThreadShells ?? [];
  const shellById = (threadId: string): Shell | undefined => shells().find((shell) => String(shell.id) === threadId);
  const shellsById = (threadIds: readonly string[]): Shell[] =>
    threadIds.flatMap((threadId) => {
      const shell = shellById(threadId);
      return shell === undefined ? [] : [shell];
    });
  const refOf = (shell: Pick<Shell, "environmentId" | "id">): Ref => ({
    environmentId: shell.environmentId as EnvironmentId,
    threadId: shell.id as ThreadId,
  });

  const operateGranted = (environmentId: EnvironmentId) =>
    sessionHasScope(deps.session(environmentId), AuthOrchestrationOperateScope);
  const triagePermitted = (environmentId: EnvironmentId) =>
    !T3State.SessionState.sessionDeniesScope(deps.session(environmentId), AuthOrchestrationOperateScope);
  /** Web's `canOperateThreads`. */
  const canOperateThreads = (threads: readonly Shell[], triage = false) =>
    threads.every((thread) => (triage ? triagePermitted(thread.environmentId as EnvironmentId) : operateGranted(thread.environmentId as EnvironmentId)));
  /** Web's `checkThreadOperations`: a notice when the connection cannot change one of them. */
  const checkThreads = (threads: readonly Shell[], triage = false): boolean => {
    if (canOperateThreads(threads, triage)) return true;
    deps.notify("Thread action unavailable", "This connection cannot change one or more selected threads.");
    return false;
  };

  /** Web's `useSetThreadGroups`: each thread on its own environment; a thread that moved keeps its newer group. */
  const setThreadGroups = async (changes: readonly ThreadGroupChange[]): Promise<void> => {
    const results = await Promise.all(
      changes.map(async (change): Promise<Result> => {
        const shell = shellById(change.threadId);
        if (shell === undefined) return { _tag: "Success", value: undefined };
        const environmentId = shell.environmentId as EnvironmentId;
        if (!operateGranted(environmentId)) {
          return failure(
            new EnvironmentAuthorizationError({
              requiredScope: AuthOrchestrationOperateScope,
              message: "This connection cannot change threads or projects.",
            }),
          );
        }
        return deps.setGroup({
          environmentId,
          input: { threadId: shell.id as ThreadId, group: change.group, expectedGroup: change.expectedGroup },
        });
      }),
    );
    const failed = results.find((result) => result._tag === "Failure");
    if (failed !== undefined) {
      deps.notify("Some threads could not be updated", failureMessage(failed, "Check the connection and try again."));
    }
  };

  const unpinConfirmation = async (request: ConfirmRequest): Promise<boolean> =>
    deps.state().clientSettings?.confirmThreadUnpin === true ? deps.confirm(request) : true;

  const settleThreads = (threadIds: readonly string[]) => {
    const targets = shellsById(threadIds);
    const coSettlingKeys = new Set(targets.map(shellThreadKey));
    for (const thread of targets) {
      if (thread.settledOverride === "settled") continue;
      void deps.threadActions.attemptSettle(refOf(thread), { coSettlingKeys });
    }
  };

  return {
    threadGroupsEnabled: (environmentId) => deps.groupsEnabled(environmentId as EnvironmentId),
    canOperateThreads: (threadIds, triage = false) => canOperateThreads(shellsById(threadIds), triage),
    checkThreadOperations: (threadIds, triage = false) => checkThreads(shellsById(threadIds), triage),
    setThreadGroups,

    openThreadGroupDialog(request) {
      if (request.kind === "add") {
        const threads = shellsById(request.threadIds);
        if (threads.length === 0) return;
        deps.openDialog({
          id: (dialogId += 1),
          kind: "add",
          threads: threads.map((thread) => ({ threadId: String(thread.id), group: thread.group ?? null })),
          group: null,
          name: "",
          busy: false,
        });
        return;
      }
      // Web's `onEdit`: the members the sidebar lists, checked before the dialog opens.
      const members = shells().filter((thread) => thread.group?.id === request.group.id && thread.archivedAt === null);
      if (!checkThreads(members)) return;
      deps.openDialog({ id: (dialogId += 1), kind: "rename", threads: [], group: request.group, name: request.group.name, busy: false });
    },

    async submitThreadGroupDialog(session, target) {
      if (session.busy) return;
      session.busy = true;
      // A rename covers every member, including threads a filter or the archive hides.
      const changes =
        session.kind === "add"
          ? session.threads.map(({ threadId, group }) => ({ threadId, group: target, expectedGroup: group }))
          : groupChanges(shells().filter((thread) => thread.group?.id === session.group?.id), target);
      await setThreadGroups(changes);
      deps.closeDialog();
    },

    async dissolveThreadGroup(group) {
      const members = shells().filter((thread) => thread.group?.id === group.id && thread.archivedAt === null);
      if (!checkThreads(members)) return;
      const confirmed = await deps.confirm({
        title: "Ungroup threads",
        message: "Threads stay in their current lists.",
        confirmLabel: "Ungroup threads",
        destructive: false,
      });
      if (!confirmed) return;
      await setThreadGroups(groupChanges(shells().filter((thread) => thread.group?.id === group.id), null));
    },

    async pinThreadGroup(threadIds, pinned, groupName) {
      const targets = shellsById(threadIds);
      if (!checkThreads(targets)) return;
      if (!pinned) {
        const confirmed = await unpinConfirmation({
          title: "Unpin group",
          message: [`Unpin group "${groupName}"?`, "This will move the group's threads out of your pinned section."].join("\n"),
          confirmLabel: "Unpin",
          destructive: false,
        });
        if (!confirmed) return;
        for (const thread of targets) deps.threadActions.actions.pinThread?.(String(thread.id), false);
        return;
      }
      // Each pin goes to the top of Pinned, so pin the last thread first.
      for (const thread of targets.toReversed()) deps.threadActions.actions.pinThread?.(String(thread.id), true);
    },

    settleThreadGroup(threadIds, reopen) {
      const targets = shellsById(threadIds);
      if (!checkThreads(targets, true)) return;
      if (reopen) {
        for (const thread of targets) deps.threadActions.actions.settleThread?.(String(thread.id), false);
      } else {
        settleThreads(threadIds);
      }
    },

    wakeThreads(threadIds) {
      const targets = shellsById(threadIds);
      if (!checkThreads(targets, true)) return;
      for (const thread of targets) deps.threadActions.actions.unsnoozeThread?.(String(thread.id));
    },

    settleThreads(threadIds) {
      const targets = shellsById(threadIds).filter((thread) => thread.settledOverride !== "settled");
      if (targets.length === 0 || !checkThreads(targets, true)) return;
      settleThreads(targets.map((thread) => String(thread.id)));
    },

    async snoozeThreads(threadIds, snoozedUntil) {
      const targets = shellsById(threadIds);
      if (!checkThreads(targets, true)) return;
      const coSnoozingKeys = new Set(targets.map(shellThreadKey));
      const outcomes = await Promise.all(
        targets.map((thread) => deps.threadActions.performSnooze(refOf(thread), snoozedUntil, { coSnoozingKeys })),
      );
      const snoozed = outcomes.filter((outcome) => outcome.status === "success").length;
      const failures = outcomes.flatMap((outcome) => (outcome.status === "failure" ? [outcome.result] : []));
      if (failures.length === 0) return;
      deps.notify(
        snoozed > 0
          ? failures.length === 1
            ? `Failed to snooze ${failures.length} thread`
            : `Failed to snooze ${failures.length} threads`
          : "Failed to snooze threads",
        commandFailureMessage(failures[0]!),
      );
    },

    async unpinThreads(threadIds) {
      const targets = shellsById(threadIds).filter((thread) => thread.pinnedAt != null);
      if (!checkThreads(targets)) return;
      const [only] = targets;
      if (only === undefined) return;
      // Web asks once for the whole selection (`requestThreadsUnpinConfirmation`), and by title for one thread.
      const confirmed = await unpinConfirmation({
        title: targets.length === 1 ? "Unpin thread" : "Unpin threads",
        message:
          targets.length === 1
            ? [`Unpin thread "${only.title}"?`, "This will move the thread out of your pinned section."].join("\n")
            : [`Unpin ${targets.length} threads?`, "This will move these threads out of your pinned section."].join("\n"),
        confirmLabel: "Unpin",
        destructive: false,
      });
      if (!confirmed) return;
      for (const thread of targets) deps.threadActions.actions.pinThread?.(String(thread.id), false);
    },

    async regenerateThreadTitles(threadIds) {
      const targets = shellsById(threadIds).filter((thread) => thread.titleRegeneration == null);
      if (!checkThreads(targets)) return;
      const results = await Promise.all(
        targets.map(
          async (thread): Promise<Result<any>> =>
            operateGranted(thread.environmentId as EnvironmentId)
              ? deps.regenerateTitle({ environmentId: thread.environmentId as EnvironmentId, input: { threadId: thread.id as ThreadId } })
              : failure(
                  new EnvironmentAuthorizationError({
                    requiredScope: AuthOrchestrationOperateScope,
                    message: "This connection cannot change threads or projects.",
                  }),
                ),
        ),
      );
      const notice = titleRegenerationNotice(results);
      if (notice !== null) deps.notify(notice.title, notice.description);
    },

    markThreadsUnread(threadIds) {
      for (const thread of shellsById(threadIds)) deps.threadActions.actions.markThreadUnread?.(String(thread.id));
    },

    async deleteThreads(threadIds) {
      const targets = shellsById(threadIds);
      if (!checkThreads(targets)) return new Set<string>();
      const count = threadIds.length;
      if (deps.state().clientSettings?.confirmThreadDelete === true) {
        const confirmed = await deps.confirm({
          title: count === 1 ? `Delete ${count} thread?` : `Delete ${count} threads?`,
          message: "This permanently clears conversation history for these threads.",
          confirmLabel: "Delete",
          destructive: true,
        });
        if (!confirmed) return new Set<string>();
      }
      if (!checkThreads(shellsById(threadIds))) return new Set<string>();
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadIds.flatMap((threadId) => {
          const shell = shellById(threadId);
          return shell === undefined ? [] : [{ threadKey: shellThreadKey(shell), shell }];
        }),
        delete: ({ shell }, deleted) => deps.threadActions.deleteThread(refOf(shell), { deletedThreadKeys: deleted }),
      });
      if (firstFailure !== null) deps.notify("Failed to delete threads", commandFailureMessage(firstFailure));
      return deletedThreadKeys;
    },

    startThreadInGroup(projectRef, group) {
      deps.openGroupDraft(projectRef as { environmentId: EnvironmentId; projectId: string }, group);
    },
  };
}
