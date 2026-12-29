/**
 * Thread groups as the web sidebar lays them out and edits them. Grouping, pinning, collapse state, the group list,
 * the name rules and the new-thread destinations are client-runtime's (`state/thread-groups`); this module holds what
 * web keeps in components:
 * - `sidebarOutlines` and the heading status (`components/sidebar/SidebarThreadGroup.tsx`);
 * - `joinableGroups` and `ungrouped` (`components/ThreadGroupDialog.tsx`);
 * - the group items of the thread menus (`buildGroupMenuItems`, `components/threadActionMenu.logic.ts`).
 * `tui/test/differential/threadGroups.test.ts` checks the exported web functions against these.
 */
import {
  T3State,
  type EnvironmentId,
  type ThreadGroup,
} from "../t3-bridge/index.ts";

type Shell = T3State.ModelsState.EnvironmentThreadShell;
const {
  createListedThreadGroupsCache,
  currentThreadGroup,
  searchableThreadGroups,
  threadGroupCollapsed,
  threadGroupIcons,
  threadGroupPullRequestCount,
  threadGroups,
  threadGroupSearch,
} = T3State.ThreadGroupsState;
const { resolveThreadListRowStatus, hasUnseenCompletion } = T3State.ThreadStatusState;
const { scopedThreadKey, scopeThreadRef } = T3State.EnvironmentScope;

export type GroupSection = T3State.ThreadListState.ThreadListSection;
export type { ThreadGroup };

export const shellThreadKey = (thread: Pick<Shell, "environmentId" | "id">): string =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The row id of a group heading: `group:<section>:<group id>`. */
export const groupHeadingId = (section: GroupSection, groupId: string): string => `group:${section}:${groupId}`;
/** The group of a heading's row id. Undefined for a thread row. */
export const outlineGroupId = (rowId: string): string | undefined => /^group:[a-z]+:(.+)$/.exec(rowId)?.[1];
/** The section a heading's row id lists in. */
export const outlineSection = (rowId: string): string | undefined => /^group:([a-z]+):/.exec(rowId)?.[1];

// Lower is more urgent. A status left out, like offline, leaves the heading its count.
const HEADING_STATUS_RANK: Partial<Record<T3State.ThreadStatusState.ThreadListStatus, number>> = {
  input: 0,
  approval: 1,
  action: 2,
  request: 2,
  limited: 2,
  failed: 3,
  preparing: 4,
  working: 4,
  waiting: 5,
};
const UNREAD_DONE_RANK = 6;

export interface GroupHeadingStatus {
  readonly status: T3State.ThreadStatusState.ThreadListStatus;
  readonly unread: boolean;
  readonly goal: boolean;
}

/** The status of the member whose row status is most urgent, or null when none has one (web `resolveHeadingStatus`). */
export function resolveHeadingStatus(members: readonly Shell[]): GroupHeadingStatus | null {
  let best: (GroupHeadingStatus & { readonly rank: number }) | null = null;
  for (const thread of members) {
    const status = resolveThreadListRowStatus(thread);
    const unread = status === "ready" && hasUnseenCompletion(thread);
    const rank = status === "ready" ? (unread ? UNREAD_DONE_RANK : undefined) : HEADING_STATUS_RANK[status];
    if (rank !== undefined && (best === null || rank < best.rank)) {
      best = { status, unread, goal: thread.goal?.status === "active", rank };
    }
  }
  return best === null ? null : { status: best.status, unread: best.unread, goal: best.goal };
}

export interface ThreadGroupOutline {
  /** `group:<section>:<group id>`. */
  readonly id: string;
  /** The group with its icon, which may live on a member another section lists. */
  readonly group: ThreadGroup;
  readonly members: readonly Shell[];
  /** The Settled page lists only some of the group's loaded settled threads. */
  readonly partial: boolean;
  readonly section: GroupSection;
  /** The open thread is one of the members. */
  readonly active: boolean;
  readonly collapsed: boolean;
  /** Every member of a Snoozed group wakes at the same time. */
  readonly sharedWakeAt: string | null;
  /** A folded heading shows this in place of the member count. */
  readonly status: GroupHeadingStatus | null;
  /** The distinct pull requests of the members. */
  readonly pullRequestCount: number;
}

/** One outline for each group in each section, by the scoped key of each member thread. */
export function threadGroupOutlines(input: {
  readonly sections: ReadonlyArray<readonly [GroupSection, readonly Shell[]]>;
  /** The saved toggles (`toggleThreadGroupCollapse`). */
  readonly toggled: ReadonlySet<string>;
  /** The open thread's scoped key. */
  readonly activeKey: string | null;
  /** Every loaded settled thread, to tell a group the Settled page shows in part. */
  readonly settledThreads: readonly Shell[];
  /** Every loaded thread, so a heading finds its group's icon in a closed section. */
  readonly loadedThreads: readonly Shell[];
}): Map<string, ThreadGroupOutline> {
  const result = new Map<string, ThreadGroupOutline>();
  const settledGroups = threadGroups(input.settledThreads);
  const icons = threadGroupIcons(input.loadedThreads);
  for (const [section, threads] of input.sections) {
    for (const [groupId, members] of threadGroups(threads)) {
      const keys = members.map(shellThreadKey);
      const group = members[0]!.group!;
      const icon = icons.get(groupId);
      const collapsed = threadGroupCollapsed(section, groupId, input.toggled);
      const outline: ThreadGroupOutline = {
        id: groupHeadingId(section, groupId),
        group: icon ? { ...group, icon } : group,
        section,
        members,
        partial: section === "settled" && (settledGroups.get(groupId)?.length ?? 0) > members.length,
        active: input.activeKey !== null && keys.includes(input.activeKey),
        collapsed,
        sharedWakeAt:
          section === "snoozed" && members.every((thread) => thread.snoozedUntil === members[0]!.snoozedUntil)
            ? (members[0]!.snoozedUntil ?? null)
            : null,
        status: collapsed ? resolveHeadingStatus(members) : null,
        pullRequestCount: threadGroupPullRequestCount(members),
      };
      for (const key of keys) result.set(key, outline);
    }
  }
  return result;
}

/**
 * The group a group draft's first send starts its thread in, under the group's current name and icon (web's
 * `draftSendGroup`, `lib/draftThreadGroup.ts`). Undefined when the draft has no group or its machine has Thread
 * groups off.
 */
export function draftSendGroup(
  group: ThreadGroup | undefined,
  groupsEnabled: boolean,
  threads: readonly Shell[],
): ThreadGroup | undefined {
  if (group === undefined || !groupsEnabled) return undefined;
  return currentThreadGroup(group, threads);
}

// -- ThreadGroupDialog.tsx ---------------------------------------------------------------------------------------

/** A thread's group as the caller read it: the server refuses the write when the thread's group moved since. */
export interface ThreadGroupChange {
  readonly threadId: string;
  readonly group: ThreadGroup | null;
  readonly expectedGroup: ThreadGroup | null;
}

/** The changes that put each thread into `group` (or out of every group, with null). */
export function groupChanges(threads: readonly Shell[], group: ThreadGroup | null): ThreadGroupChange[] {
  return threads.map((thread) => ({ threadId: thread.id, group, expectedGroup: thread.group ?? null }));
}

/** The changes that take each grouped thread out of its group (web's `ungrouped`). */
export function ungroupedChanges(threads: readonly Shell[]): ThreadGroupChange[] {
  return groupChanges(threads.filter((thread) => thread.group), null);
}

/** The groups the dialog and the menus offer, by name (web's `listedThreadGroupsAtom`). */
export function listedThreadGroups(allThreads: readonly Shell[]): ThreadGroup[] {
  return createListedThreadGroupsCache()(allThreads);
}

/**
 * The groups a menu offers for `threads`: each listed group that does not hold all of them. Null when a thread's
 * machine has Thread groups off, so the menu has no group items (web's `joinableGroups`).
 */
export function joinableGroups(
  threads: readonly Shell[],
  allThreads: readonly Shell[],
  groupsEnabled: (environmentId: string) => boolean,
): ThreadGroup[] | null {
  if (!threads.every((thread) => groupsEnabled(thread.environmentId))) return null;
  return listedThreadGroups(allThreads).filter((group) => threads.some((thread) => thread.group?.id !== group.id));
}

/** Typing an existing name joins that group: two groups with one name are hard to tell apart. */
export function namedGroup(groups: readonly ThreadGroup[], name: string): ThreadGroup | undefined {
  return groups.find((group) => group.name.toLowerCase() === name.toLowerCase());
}

/**
 * The groups the Add dialog lists: those that do not hold every thread and whose name contains what was typed,
 * with or without Latin accents.
 */
export function dialogJoinList(
  groups: readonly ThreadGroup[],
  threads: readonly { readonly group: ThreadGroup | null }[],
  name: string,
): ThreadGroup[] {
  const matches = threadGroupSearch(name);
  return searchableThreadGroups(groups)
    .filter((entry) => threads.some((thread) => thread.group?.id !== entry.group.id) && matches(entry))
    .map((entry) => entry.group);
}

// -- threadActionMenu.logic.ts: the group item ids ---------------------------------------------------------------

/** `group` opens the dialog, `group:<id>` joins that group, `ungroup` clears the group. */
export type GroupMenuItemId = "group" | `group:${string}` | "ungroup";

export interface GroupMenuItemSpec {
  readonly id: GroupMenuItemId;
  readonly label: string;
  readonly separatorBefore?: true;
}

/**
 * `buildGroupMenuItems`: lists the groups to join, and with none to join the entry opens the dialog for a new group.
 * The terminal menu has no submenus, so web's "Add to group" submenu is its children listed in place.
 */
export function groupMenuItemSpecs(state: {
  readonly grouped: boolean;
  readonly groups: ReadonlyArray<ThreadGroup>;
}): GroupMenuItemSpec[] {
  const { grouped, groups } = state;
  const verb = grouped ? "Move to group" : "Add to group";
  return [
    ...(groups.length === 0
      ? [{ id: "group" as const, label: `${verb}…` }]
      : [
          ...groups.map((group) => ({ id: `group:${group.id}` as const, label: `${verb}: ${group.name}` })),
          { id: "group" as const, label: "New group…", separatorBefore: true as const },
        ]),
    ...(grouped ? [{ id: "ungroup" as const, label: "Remove from group" }] : []),
  ];
}

/** A thread's scoped key from the ids a `ThreadSummary` carries. */
export const scopedThreadKeyOf = (environmentId: string, threadId: string): string =>
  scopedThreadKey(scopeThreadRef(environmentId as EnvironmentId, threadId as never));
