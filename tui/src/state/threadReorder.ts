/**
 * Moving a thread in the sidebar.
 *
 * - **A mouse drop** is web's: `dropThread` plans it with web's own functions (`sidebarDrop.ts`: `resolveSidebarDropTarget`,
 *   `planSidebarThreadDrop`, ported from `Sidebar.logic.ts`) and writes it as `Sidebar.tsx` `handleThreadDragEnd` does:
 *   the plan's unpin / unsettle / unsnooze, `pinThread` with the planned key, `settleThread`, then one key per assignment
 *   (`reorderActiveThread`, `pinThread` for an unpinned member of a pinned group, `reorderPinnedThread`), then the group.
 *   The drop stays on screen while the writes run as web's `optimisticDrop` (`partitionThreadList`'s `overrideThread`).
 * - **alt+up / alt+down** (`moveThread`) has no web counterpart: it is the terminal's keyboard form, planned like the mobile
 *   clients' move buttons with client-runtime's `createThreadMovePlanner`, and holds the moved row with the pending order hold.
 */
import { T3State, type EnvironmentId, type ThreadId } from "../t3-bridge/index.ts";
import type { ThreadDropRequest, TuiAppState } from "../ui/types.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import {
  isOptimisticDropReleased,
  planSidebarThreadDrop,
  resolveSidebarDropTarget,
  resolveSidebarReorderableThreadKeys,
  type SidebarOptimisticDrop,
} from "./sidebarDrop.ts";
import { deriveSidebarModel } from "./sidebarProjection.ts";

const { scopedThreadKey, scopeThreadRef } = T3State.EnvironmentScope;
const ThreadOrder = T3State.ThreadOrderState;

type Shell = T3State.ModelsState.EnvironmentThreadShell;
type Ref = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type Result = ProviderCommandResult<unknown>;
type Section = "pinned" | "active";

export interface ThreadReorderDependencies {
  readonly state: () => TuiAppState;
  /** The environment's server config has loaded: the server can write order keys. */
  readonly configLoaded: (environmentId: EnvironmentId) => boolean;
  readonly connected: (environmentId: EnvironmentId) => boolean;
  /** The session grants `orchestration:operate` (web's `checkThreadOperations`). */
  readonly operateGranted: (environmentId: EnvironmentId) => boolean;
  /** Labs > Thread groups is on for the environment (`readEnvironmentThreadGroupsEnabled`). */
  readonly groupsEnabled: (environmentId: EnvironmentId) => boolean;
  /** `useThreadActions` `pinThread`: `thread.pin`, with the key when planned. */
  readonly pin: (ref: Ref, orderKey: string | undefined) => Promise<Result>;
  readonly unpin: (ref: Ref) => Promise<Result>;
  readonly unsettle: (ref: Ref) => Promise<Result>;
  readonly unsnooze: (ref: Ref) => Promise<Result>;
  /** `Sidebar.tsx` `attemptSettle`: settle, then leave the open thread. Reports its own failure; null when it is already settling. */
  readonly settle: (ref: Ref) => Promise<Result | null>;
  /** `Sidebar.tsx` `settlingThreadKeysRef.has`. */
  readonly settling: (ref: Ref) => boolean;
  readonly reorderPinned: (ref: Ref, orderKey: string) => Promise<Result>;
  readonly reorderActive: (ref: Ref, orderKey: string) => Promise<Result>;
  /** `useSetThreadGroup`: `thread.group.set`. */
  readonly setGroup: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId; readonly group: Shell["group"] | null; readonly expectedGroup: Shell["group"] | null };
  }) => Promise<Result>;
  /** Web's toast: the status line. */
  readonly notify: (title: string, description?: string) => void;
  readonly failureMessage: (result: Result) => string;
  readonly isInterrupted: (result: Result) => boolean;
  /** The pending order hold of the keyboard move: a moved row stays put while its key writes run. */
  readonly hold: {
    readonly current: () => T3State.ThreadOrderState.PendingThreadOrder | null;
    readonly begin: (pending: T3State.ThreadOrderState.PendingThreadOrder) => T3State.ThreadOrderHoldState.PendingThreadOrderHold;
  };
  /** Web's `optimisticDrop` state. */
  readonly optimistic: {
    readonly current: () => SidebarOptimisticDrop | null;
    readonly set: (drop: SidebarOptimisticDrop | null) => void;
  };
  /** Runs `listener` after each change of the app state; returns the stop function. */
  readonly watch: (listener: () => void) => () => void;
  readonly now?: () => Date;
}

export interface ThreadReorder {
  /** `resolveSidebarReorderableThreadKeys` and no drop pending: web's `sortableDisabled` without the rename check. */
  readonly isThreadDraggable: (threadId: string) => boolean;
  /** A mouse drop (`handleThreadDragEnd`). Resolves true when it wrote. */
  readonly dropThread: (drop: ThreadDropRequest) => Promise<boolean>;
  /** One place up or down in Pinned or Active, from the keyboard. Resolves true when the thread moved. */
  readonly moveThread: (threadId: string, direction: "up" | "down") => Promise<boolean>;
  /** Ends the order hold and the optimistic drop: their subscriptions must not outlive the store. */
  readonly dispose: () => void;
}

export function createThreadReorder(deps: ThreadReorderDependencies): ThreadReorder {
  let busy = false;
  let live: T3State.ThreadOrderHoldState.PendingThreadOrderHold | null = null;
  let stopWatching: (() => void) | null = null;
  const nowIso = () => (deps.now?.() ?? new Date()).toISOString();

  const refOf = (shell: Pick<Shell, "environmentId" | "id">): Ref => ({
    environmentId: shell.environmentId as EnvironmentId,
    threadId: shell.id as ThreadId,
  });
  const keyOf = (shell: Pick<Shell, "environmentId" | "id">) => scopedThreadKey(scopeThreadRef(shell.environmentId, shell.id));
  const shells = (): readonly Shell[] => deps.state().rawThreadShells ?? [];
  const shellById = (threadId: string): Shell | null => shells().find((shell) => String(shell.id) === threadId) ?? null;
  const inbox = () => deriveSidebarModel(deps.state(), { inboxMode: true, now: nowIso() }).inbox;
  const denied = () => deps.notify("Thread action unavailable", "This connection cannot change one or more selected threads.");

  const fail = (title: string, result: Result): false => {
    if (!deps.isInterrupted(result)) deps.notify(title, deps.failureMessage(result));
    return false;
  };

  // -- A mouse drop ----------------------------------------------------------------------------------------------
  const isThreadDraggable = (threadId: string): boolean => {
    const shell = shellById(threadId);
    if (shell === null || deps.optimistic.current() !== null) return false;
    return resolveSidebarReorderableThreadKeys({
      threads: [shell],
      serverConfigs: new Map(deps.configLoaded(shell.environmentId as EnvironmentId) ? [[shell.environmentId as EnvironmentId, true]] : []),
      connectedEnvironmentIds: deps.connected(shell.environmentId as EnvironmentId) ? [shell.environmentId as EnvironmentId] : [],
    }).has(keyOf(shell));
  };

  /** Releases the optimistic drop once the server's rows show it (web: during render). */
  const watchDrop = (drop: SidebarOptimisticDrop) => {
    stopWatching?.();
    const release = () => {
      if (deps.optimistic.current() !== drop) {
        stop();
        return;
      }
      const state = deps.state();
      const canonical = deriveSidebarModel({ ...state, optimisticThreadDrop: null, pendingThreadOrder: null }, { inboxMode: true, now: nowIso() }).inbox;
      const released = isOptimisticDropReleased({
        optimisticDrop: drop,
        threads: state.rawThreadShells ?? [],
        pinnedKeys: canonical.pinnedThreads.map(keyOf),
        activeKeys: canonical.activeThreads.map(keyOf),
        now: nowIso(),
        groupsEnabled: (environmentId) => deps.groupsEnabled(environmentId),
      });
      if (released) {
        deps.optimistic.set(null);
        stop();
      }
    };
    const unwatch = deps.watch(release);
    const stop = () => {
      unwatch();
      if (stopWatching === stop) stopWatching = null;
    };
    stopWatching = stop;
  };

  /** What dropping the dragged row on `overId` does (`Sidebar.tsx` `planDrop`). Null when the drop changes nothing. */
  const planDrop = (request: ThreadDropRequest) => {
    const { items, activeKey, overId } = request;
    const target = resolveSidebarDropTarget(items, activeKey, overId);
    if (target === null) return null;
    const model = inbox();
    const pinnedKeys = model.pinnedThreads.map(keyOf);
    const activeKeys = model.activeThreads.map(keyOf);
    const threadByKey = new Map(shells().map((shell) => [keyOf(shell), shell] as const));
    const sectionByThreadKey = new Map(items.flatMap((item) => (item.kind === "thread" ? [[item.key, item.section] as const] : [])));
    const reorderableKeys = new Set(
      [
        ...resolveSidebarReorderableThreadKeys({
          threads: model.visibleThreads,
          serverConfigs: new Map(shells().flatMap((shell) => (deps.configLoaded(shell.environmentId as EnvironmentId) ? [[shell.environmentId as EnvironmentId, true] as const] : []))),
          connectedEnvironmentIds: [...new Set(shells().map((shell) => shell.environmentId as EnvironmentId))].filter((environmentId) => deps.connected(environmentId)),
        }),
      ].filter((key) => {
        const thread = threadByKey.get(key);
        return thread !== undefined && deps.operateGranted(thread.environmentId as EnvironmentId);
      }),
    );
    const thread = threadByKey.get(activeKey);
    const listed = sectionByThreadKey.get(activeKey);
    if (thread === undefined || listed === undefined) return null;
    // An unpinned member of a pinned group lists under Pinned. A drop there pins it.
    const source = listed === "pinned" && thread.pinnedAt == null ? "active" : listed;
    const pinnedKeysById = model.pinnedKeysById();
    const activeKeysById = model.activeKeysById();
    const plan = planSidebarThreadDrop({
      activeKey,
      activeSection: source,
      activePinned: thread.pinnedAt != null,
      activeSettled: thread.settledOverride === "settled",
      supportsSettlement: deps.configLoaded(thread.environmentId as EnvironmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
    });
    // A pin with no key goes to the top of Pinned, and the thread's group would go with it.
    if ((listed === "pinned" || target.group !== null) && plan.kind === "pin" && plan.orderKey === undefined) return null;
    const from = thread.group?.id ?? null;
    const to = target.group === null ? null : request.groups.get(target.group);
    // A thread that comes back from Snoozed or Settled keeps its group wherever it lands.
    const group =
      to === undefined || target.group === from || (listed !== "pinned" && listed !== "active") || !reorderableKeys.has(activeKey) || !deps.groupsEnabled(thread.environmentId as EnvironmentId)
        ? undefined
        : { from, to };
    if (plan.kind === "none") {
      // No plan also means the order could not be written. Only a drop that keeps the order and
      // leaves the group's first place alone can change the group with no key write.
      const order = target.section === "pinned" ? target.pinnedOrder : target.activeOrder;
      const current = target.section === "pinned" ? pinnedKeys : activeKeys;
      if (
        group === undefined ||
        target.section !== source ||
        target.heir !== undefined ||
        order.length !== current.length ||
        order.some((key, index) => key !== current[index])
      )
        return null;
    }
    return { target, thread, source, group, plan, threadByKey, pinnedKeysById };
  };

  async function dropThread(request: ThreadDropRequest): Promise<boolean> {
    if (busy || deps.optimistic.current() !== null) return false;
    const planned = planDrop(request);
    if (planned === null) return false;
    const { plan, target, thread: activeThread, group, threadByKey } = planned;
    const activeKey = keyOf(activeThread);
    const threadRef = refOf(activeThread);
    if (plan.kind === "settle" && deps.settling(threadRef)) return false;
    const assignments =
      plan.kind === "pin"
        ? [...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]), ...plan.extraAssignments]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    const involved = [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
      const shell = threadByKey.get(key);
      return shell === undefined ? [] : [shell];
    });
    if (!involved.every((shell) => deps.operateGranted(shell.environmentId as EnvironmentId))) {
      denied();
      return false;
    }
    const drop: SidebarOptimisticDrop = {
      key: activeKey,
      sourceSection: planned.source,
      section: target.section,
      occurredAt: nowIso(),
      clearsSnooze: plan.kind === "pin" || plan.kind === "settle" || (plan.kind === "move-active" && plan.unsnooze),
      order: plan.kind === "settle" ? null : plan.kind !== "none" ? plan.order : target.section === "pinned" ? target.pinnedOrder : target.activeOrder,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop: target.section === "active" ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null])) : planned.pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
      ...(group ? { group } : {}),
    };
    deps.optimistic.set(drop);
    watchDrop(drop);
    busy = true;
    try {
      const run = async (operation: Promise<Result>, title: string): Promise<boolean> => {
        const result = await operation;
        if (result._tag === "Success") return true;
        if (deps.optimistic.current() === drop) deps.optimistic.set(null);
        fail(title, result);
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          const result = await deps.settle(threadRef);
          // `attemptSettle` has reported a failure.
          if (result !== null && result._tag === "Failure" && deps.optimistic.current() === drop) deps.optimistic.set(null);
          return result !== null && result._tag === "Success";
        }
        case "move-active":
          if (plan.unpin && !(await run(deps.unpin(threadRef), "Failed to unpin thread"))) return false;
          if (plan.unsettle && !(await run(deps.unsettle(threadRef), "Failed to un-settle thread"))) return false;
          if (plan.unsnooze && !(await run(deps.unsnooze(threadRef), "Failed to wake thread"))) return false;
          break;
        case "pin":
          if (!(await run(deps.pin(threadRef, plan.orderKey), "Failed to pin thread"))) return false;
          break;
        case "reorder-pinned":
        case "none":
          break;
      }
      const keyWrites = plan.kind === "pin" ? plan.extraAssignments : plan.kind === "none" ? [] : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        const ref = refOf(thread);
        const written = await run(
          plan.kind === "move-active"
            ? deps.reorderActive(ref, assignment.orderKey)
            : // An unpinned member of a pinned group has no key to reorder. The key pins it.
              thread.pinnedAt == null
              ? deps.pin(ref, assignment.orderKey)
              : deps.reorderPinned(ref, assignment.orderKey),
          plan.kind === "move-active" ? "Failed to reorder active threads" : "Failed to reorder pinned threads",
        );
        if (!written) return false;
      }
      if (group) {
        await run(
          deps.setGroup({ environmentId: activeThread.environmentId as EnvironmentId, input: { threadId: activeThread.id as ThreadId, group: group.to, expectedGroup: activeThread.group ?? null } }),
          "Failed to update the thread group",
        );
      }
      return true;
    } finally {
      busy = false;
    }
  }

  // -- alt+up / alt+down -----------------------------------------------------------------------------------------
  const sectionOf = (shell: Shell): Section => (shell.pinnedAt != null ? "pinned" : "active");
  const orderedSection = (section: Section): readonly Shell[] => (section === "pinned" ? inbox().pinnedThreads : inbox().activeThreads);
  const reorderableEnvironmentIds = (): ReadonlySet<EnvironmentId> => {
    const ids = new Set<EnvironmentId>();
    for (const shell of shells()) {
      const environmentId = shell.environmentId as EnvironmentId;
      if (deps.connected(environmentId) && deps.configLoaded(environmentId)) ids.add(environmentId);
    }
    return ids;
  };

  async function moveThread(threadId: string, direction: "up" | "down"): Promise<boolean> {
    if (busy || deps.hold.current() !== null || deps.optimistic.current() !== null) return false;
    const thread = shellById(threadId);
    if (thread === null || thread.archivedAt != null) return false;
    const environmentId = thread.environmentId as EnvironmentId;
    if (!deps.operateGranted(environmentId)) {
      deps.notify("Could not move thread", "This connection cannot change threads.");
      return false;
    }
    if (!deps.connected(environmentId) || !deps.configLoaded(environmentId)) return false;
    const section = sectionOf(thread);
    const ordered = orderedSection(section);
    const movedKey = keyOf(thread);
    const assignments = ThreadOrder.createThreadMovePlanner({
      allThreads: shells(),
      ordered,
      section,
      reorderableEnvironmentIds: reorderableEnvironmentIds(),
    })(movedKey, direction);
    if (assignments === null) return false;
    const shellByKey = new Map(shells().map((shell) => [keyOf(shell), shell] as const));
    if (!assignments.every(({ id }) => {
      const target = shellByKey.get(id);
      return target === undefined || deps.operateGranted(target.environmentId as EnvironmentId);
    })) {
      deps.notify("Could not move thread", "This connection cannot change threads.");
      return false;
    }
    busy = true;
    const pending = deps.hold.begin(ThreadOrder.createPendingThreadOrder({ section, ordered, movedId: movedKey, direction, assignments }));
    live = pending;
    try {
      const moved = await (async () => {
        for (const assignment of assignments) {
          if (!pending.isPending()) return false;
          const target = shellByKey.get(assignment.id);
          if (target === undefined) continue;
          const targetRef = refOf(target);
          const result =
            section === "active"
              ? await deps.reorderActive(targetRef, assignment.orderKey)
              : // An unpinned member of a pinned group has no key to reorder. The key pins it.
                target.pinnedAt == null
                ? await deps.pin(targetRef, assignment.orderKey)
                : await deps.reorderPinned(targetRef, assignment.orderKey);
          if (result._tag === "Failure") {
            return fail(section === "active" ? "Failed to reorder active threads" : "Failed to reorder pinned threads", result);
          }
        }
        pending.complete();
        return true;
      })();
      if (!moved) pending.cancel();
      return moved;
    } finally {
      busy = false;
    }
  }

  return {
    isThreadDraggable,
    dropThread,
    moveThread,
    dispose: () => {
      live?.cancel();
      stopWatching?.();
      if (deps.optimistic.current() !== null) deps.optimistic.set(null);
    },
  };
}
