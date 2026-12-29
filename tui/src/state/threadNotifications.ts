/**
 * Web `components/ThreadNotificationCoordinator.tsx`: turns thread status changes in every connected environment into
 * the bell, a desktop notification and an in-app toast. The terminal has one toast line, so a newer alert replaces it,
 * and it cannot withdraw or badge a notification it has sent.
 */
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/reactivity";

import {
  T3Shared,
  T3State,
  type ClientSettings,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "../t3-bridge/index.ts";
import {
  desktopNotificationSequence,
  sanitizeNotificationText,
  TERMINAL_BELL,
  type TerminalAlerts,
} from "../platform/terminalNotifications.ts";
import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./threadNotificationGate.ts";

const { threadKey } = T3State.EntitiesState;
const { presentThreadShell } = T3State.ModelsState;
const { resolveThreadAlertKinds } = T3State.ThreadAlertKindsState;
const { hasUnseenPermissionDenial } = T3State.ThreadSettledState;
const { resolveThreadListStatus } = T3State.ThreadStatusState;
const { isShownUnderParent } = T3State.ThreadsState;
const { monitorHoldsWakeCompletion } = T3Shared.OrchestrationPendingBackgroundWork;

type EnvironmentThreadShell = T3State.ModelsState.EnvironmentThreadShell;
type PendingSubagentRequest = T3State.ModelsState.PendingSubagentRequest;
type ThreadListStatus = T3State.ThreadStatusState.ThreadListStatus;

/** Web's toast lifetime. */
export const THREAD_TOAST_MS = 5_000;

export interface ThreadToast {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly threadTitle: string;
  /** A side chat opens as a tab of this thread's right panel (web `resolveThreadOpenRoute`). */
  readonly parentThreadId: ThreadId | null;
}

export interface ThreadNotificationSettings {
  readonly notificationMode: ClientSettings["notificationMode"];
  readonly notificationsOnlyWhenNeeded: boolean;
  readonly inAppNotificationsEnabled: boolean;
}

export interface ThreadNotificationDependencies {
  readonly registry: AtomRegistry.AtomRegistry;
  environmentIds(): ReadonlyArray<EnvironmentId>;
  readonly shellStateAtom: ReturnType<typeof T3State.ShellState.createEnvironmentShellAtoms>["stateValueAtom"];
  readonly threads: Pick<
    ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadShellAtoms>,
    "pendingSubagentRequestsAtom" | "delegatedUnderParentAtom" | "hiddenThreadKeysAtom"
  >;
  settings(): ThreadNotificationSettings;
  inProjectScope(environmentId: EnvironmentId, projectId: string): boolean;
  /** Whether the thread is the one being shown: its own route, or a side chat in the right panel. */
  isOnScreen(environmentId: EnvironmentId, thread: EnvironmentThreadShell): boolean;
  /** Calls back when the environments, the settings, the scope or the shown thread may have changed. */
  subscribe(listener: () => void): () => void;
  /** Absent without a terminal to write to. */
  readonly alerts?: TerminalAlerts | undefined;
  publish(toast: ThreadToast | null): void;
  readonly setTimer?: (run: () => void, ms: number) => () => void;
}

export interface ThreadNotifications {
  dismissToast(): void;
  dispose(): void;
}

interface NotificationState extends ThreadNotificationObservation {
  readonly raw: OrchestrationV2ThreadShell;
  readonly subagentRequest: PendingSubagentRequest | null;
  readonly thread: EnvironmentThreadShell;
  readonly status: ThreadListStatus;
}

const RESTING_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);

/** No run is working or queued, and no background work holds the last run's completion. */
const isAtRest = (thread: OrchestrationV2ThreadShell) =>
  RESTING_STATUSES.has(thread.status) && (thread.pendingBackgroundTasks ?? []).length === 0;

/** Whether the row shows a run that ended after the one in the older row. A rollback shows an earlier one. */
const hasNewerResult = (older: OrchestrationV2ThreadShell, row: OrchestrationV2ThreadShell) =>
  row.latestRunId !== older.latestRunId &&
  (row.latestRunCompletedAt?.epochMilliseconds ?? -Infinity) >
    (older.latestRunCompletedAt?.epochMilliseconds ?? -Infinity);

/** Stands in for a resting side chat's prior state once a newer result lands. */
const NOTHING_ANNOUNCED: ThreadNotificationObservation = {
  attention: null,
  requestId: null,
  settled: false,
  completedAt: null,
  backgroundWake: false,
};

/** Web's `resolveBackgroundThreadRequest`, the id alone: a subagent's request never takes the parent's id. */
function requestIdOf(thread: EnvironmentThreadShell): string | null {
  const own = thread.source.pendingRuntimeRequest?.id ?? null;
  if (thread.hasPendingApprovals) return own;
  if (thread.pendingSubagentRequest === "approval") return null;
  return thread.hasPendingUserInput ? own : null;
}

function alertTitle(kind: ThreadNotificationKind, status: ThreadListStatus): string {
  if (kind === "completion") return "Thread completed";
  if (status === "approval") return "Approval needed";
  if (status === "limited") return "Usage limit reached";
  if (status === "failed") return "Thread failed";
  if (status === "request") return "Guest request";
  return "Input needed";
}

interface WatchedEnvironment {
  unsubscribe: () => void;
  previous: Map<ThreadId, NotificationState>;
  /** Side chats at rest since first seen. Their rows stay underived until a new run shows. */
  readonly restingSideChats: Map<ThreadId, OrchestrationV2ThreadShell>;
  reconnecting: boolean;
  readonly gate: ReturnType<typeof createThreadNotificationGate<ThreadId>>;
}

export function createThreadNotifications(deps: ThreadNotificationDependencies): ThreadNotifications {
  const { registry, alerts } = deps;
  const setTimer =
    deps.setTimer ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);
      (timer as { unref?: () => void }).unref?.();
      return () => clearTimeout(timer);
    });
  const watched = new Map<EnvironmentId, WatchedEnvironment>();

  let toast: ThreadToast | null = null;
  let stopToastTimer = () => {};
  const showToast = (next: ThreadToast | null) => {
    if (toast === next) return;
    stopToastTimer();
    toast = next;
    stopToastTimer = next === null ? () => {} : setTimer(() => showToast(null), THREAD_TOAST_MS);
    deps.publish(next);
  };

  const isHidden = (environmentId: EnvironmentId, threadId: ThreadId) =>
    registry.get(deps.threads.hiddenThreadKeysAtom).has(threadKey({ environmentId, threadId }));

  const present = (environmentId: EnvironmentId, state: NotificationState, kind: ThreadNotificationKind) => {
    const { thread, status } = state;
    if (!deps.inProjectScope(environmentId, thread.projectId) || isHidden(environmentId, thread.id)) return;
    const settings = deps.settings();
    // Only when needed quiets the bell and desktop notifications for finished turns; toasts are their own setting.
    const mode =
      kind === "completion" && !resolveThreadAlertKinds(settings.notificationsOnlyWhenNeeded).notifyOnCompletion
        ? "off"
        : settings.notificationMode;
    // Unknown focus (null) counts as looking at the app for the toast, and as away for the desktop notification.
    const focused = alerts?.focused() ?? null;
    if (mode === "sound" || mode === "notifications-and-sound") alerts?.write(TERMINAL_BELL);
    // A thread being watched needs no toast or desktop notification.
    if (focused !== false && deps.isOnScreen(environmentId, thread)) return;
    const title = alertTitle(kind, status);
    if (settings.inAppNotificationsEnabled && focused !== false) {
      showToast({
        environmentId,
        threadId: thread.id,
        title,
        threadTitle: sanitizeNotificationText(thread.title),
        parentThreadId: thread.lineage.sideChat === true ? thread.lineage.parentThreadId : null,
      });
    }
    if (
      (mode === "notifications" || mode === "notifications-and-sound") &&
      focused !== true &&
      alerts !== undefined &&
      alerts.protocol !== null
    ) {
      alerts.write(desktopNotificationSequence(alerts.protocol, title, thread.title, `${environmentId}-${thread.id}`));
    }
  };

  const observeThreads = (
    environmentId: EnvironmentId,
    entry: WatchedEnvironment,
    threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) => {
    const previous = entry.previous;
    const next = new Map<ThreadId, NotificationState>();
    // A parent here also hears of what its tasks on linked environments ask.
    const subagentRequests = registry.get(deps.threads.pendingSubagentRequestsAtom(environmentId));
    const delegatedUnderParent = registry.get(deps.threads.delegatedUnderParentAtom);
    const changed: Array<[ThreadNotificationObservation | undefined, NotificationState]> = [];
    let restingCount = 0;
    for (const rawThread of threads) {
      const sideChat = rawThread.lineage.sideChat === true;
      if (
        !sideChat &&
        isShownUnderParent({ environmentId, threadId: rawThread.id }, rawThread.lineage, delegatedUnderParent)
      ) {
        continue;
      }
      const prior = previous.get(rawThread.id);
      let newResult = false;
      if (sideChat && prior === undefined) {
        const resting = entry.restingSideChats.get(rawThread.id);
        newResult = resting !== undefined && hasNewerResult(resting, rawThread);
        if (!newResult && isAtRest(rawThread)) {
          entry.restingSideChats.set(rawThread.id, rawThread);
          restingCount += 1;
          continue;
        }
        entry.restingSideChats.delete(rawThread.id);
      }
      const subagentRequest = subagentRequests.get(rawThread.id) ?? null;
      if (!entry.reconnecting && prior?.raw === rawThread && prior.subagentRequest === subagentRequest) {
        next.set(rawThread.id, prior);
        continue;
      }
      const thread = presentThreadShell(environmentId, rawThread, subagentRequest);
      // A waiting guest must not hide a side chat's result, or answering them announces it again.
      let status = resolveThreadListStatus(sideChat ? { ...thread, pendingGuestMessageCount: 0 } : thread);
      if (status === "ready" && thread.latestRun?.status === "failed") status = "failed";
      // A side chat's requests notify through its parent.
      const needsAttention =
        status === "failed" ||
        status === "limited" ||
        (!sideChat && (status === "input" || status === "action" || status === "request" || status === "approval"));
      const requestId = needsAttention ? requestIdOf(thread) : null;
      // Queued messages become the latest run while a request stays pending, so a request
      // with an id is keyed by that id alone and announces once.
      const attention = !needsAttention
        ? null
        : requestId !== null
          ? `${status}:${requestId}`
          : `${thread.latestRun?.runId ?? ""}:${status}`;
      const completed = status === "ready" && thread.latestRun?.status === "completed";
      const settled = completed && (hasUnseenPermissionDenial(thread) || !monitorHoldsWakeCompletion(rawThread));
      const parsedCompletedAt = Date.parse(thread.latestRun?.completedAt ?? "");
      const completedAt = Number.isFinite(parsedCompletedAt) ? parsedCompletedAt : null;
      const state: NotificationState = {
        raw: rawThread,
        subagentRequest,
        thread,
        status,
        attention,
        requestId,
        settled,
        completedAt: settled ? completedAt : null,
        backgroundWake: rawThread.latestRunBackgroundWake === true,
      };
      next.set(thread.id, state);
      changed.push([newResult ? NOTHING_ANNOUNCED : prior, state]);
    }
    if (entry.restingSideChats.size > restingCount) {
      const listed = new Set(threads.map((thread) => thread.id));
      for (const threadId of entry.restingSideChats.keys()) {
        if (!listed.has(threadId)) entry.restingSideChats.delete(threadId);
      }
    }
    entry.reconnecting = false;
    entry.previous = next;
    entry.gate.retain(new Set(next.keys()));
    const now = Date.now();
    for (const [prior, state] of changed) {
      entry.gate.observe(state.thread.id, prior, state, {
        archived: state.thread.archivedAt !== null,
        quiet:
          state.raw.latestRunStopRequested === true ||
          state.raw.latestRunQuiet === true ||
          !deps.inProjectScope(environmentId, state.thread.projectId),
        snoozed: isSnoozedForNotification(state.thread, state.completedAt, now),
      });
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const entry: WatchedEnvironment = {
      previous: new Map(),
      restingSideChats: new Map(),
      reconnecting: false,
      unsubscribe: () => {},
      gate: createThreadNotificationGate<ThreadId>((threadId, gateKind) => {
        const state = entry.previous.get(threadId);
        if (!state) return;
        // A run that ended on blocked tool calls alerts like a finished one, but asks for the user.
        present(environmentId, state, hasUnseenPermissionDenial(state.thread) ? "input" : gateKind);
      }),
    };
    let threads: ReadonlyArray<OrchestrationV2ThreadShell> | null = null;
    const unsubscribeShell = registry.subscribe(
      deps.shellStateAtom(environmentId),
      (shell) => {
        const nextThreads =
          shell.status === "live" && Option.isSome(shell.snapshot) ? shell.snapshot.value.threads : null;
        if (nextThreads !== null) {
          // Cursor and project events keep the thread snapshot. Requests and delegated
          // visibility are subscribed separately, so changes there still get observed.
          if (threads === nextThreads) return;
          threads = nextThreads;
          observeThreads(environmentId, entry, threads);
          return;
        }
        // Clear the comparison on disconnect so a reconnect observes even the same rows.
        threads = null;
        entry.reconnecting = true;
        entry.gate.pause();
      },
      { immediate: true },
    );
    const reobserve = () => {
      if (threads !== null) observeThreads(environmentId, entry, threads);
    };
    const unsubscribeRequests = registry.subscribe(deps.threads.pendingSubagentRequestsAtom(environmentId), reobserve);
    const unsubscribeDelegated = registry.subscribe(deps.threads.delegatedUnderParentAtom, reobserve);
    entry.unsubscribe = () => {
      unsubscribeShell();
      unsubscribeRequests();
      unsubscribeDelegated();
      entry.gate.clear();
    };
    return entry;
  };

  /** Watches only while something can alert, so turning alerts on starts from a silent baseline. */
  const sync = () => {
    const { notificationMode, inAppNotificationsEnabled } = deps.settings();
    const enabled = notificationMode !== "off" || inAppNotificationsEnabled;
    const environmentIds = enabled ? deps.environmentIds() : [];
    for (const [environmentId, entry] of watched) {
      if (environmentIds.includes(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) watched.set(environmentId, watchEnvironment(environmentId));
    }
    if (toast === null) return;
    const shown = watched.get(toast.environmentId)?.previous.get(toast.threadId);
    // Gone with its environment or thread, opened, or hidden since: web closes the toast.
    if (
      shown === undefined ||
      isHidden(toast.environmentId, toast.threadId) ||
      !deps.inProjectScope(toast.environmentId, shown.thread.projectId) ||
      deps.isOnScreen(toast.environmentId, shown.thread)
    ) {
      showToast(null);
    }
  };

  const unsubscribes = [
    registry.subscribe(deps.threads.hiddenThreadKeysAtom, sync),
    deps.subscribe(sync),
  ];
  sync();

  return {
    dismissToast: () => showToast(null),
    dispose() {
      for (const unsubscribe of unsubscribes) unsubscribe();
      for (const entry of watched.values()) entry.unsubscribe();
      watched.clear();
      stopToastTimer();
    },
  };
}
