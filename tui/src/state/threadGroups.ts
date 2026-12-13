/**
 * Thread groups as the web sidebar lays them out and edits them. Grouping itself (`threadGroups`,
 * `adjacentGroupMembers`, `placePinnedGroups`) is client-runtime's and already shapes the inbox model; this module
 * holds what web keeps in components:
 * - `sidebarOutlines`, `collapseKey` and the collapsed-groups list (`components/sidebar/SidebarThreadGroup.tsx`);
 * - `joinableGroups`, `ungrouped` and the dialog's group list (`components/ThreadGroupDialog.tsx`);
 * - `threadGroupDestinations` (`components/Sidebar.logic.ts`);
 * - the group items of the thread menu (`buildGroupMenuItems`, `components/threadActionMenu.logic.ts`).
 * `tui/test/differential/threadGroups.test.ts` checks the exported web functions against these.
 */
import {
  T3State,
  type EnvironmentId,
  type ProjectId,
  type ThreadGroup,
} from "../t3-bridge/index.ts";

type Shell = T3State.ModelsState.EnvironmentThreadShell;
const { threadGroups, groupDifferences } = T3State.ThreadGroupsState;
export type GroupDifferences = T3State.ThreadGroupsState.GroupDifferences;
const { scopedThreadKey, scopeThreadRef } = T3State.EnvironmentScope;

export type GroupSection = T3State.ThreadListState.ThreadListSection;
export type { ThreadGroup };

/** Web's `MAX_COLLAPSED_GROUPS`: the cap on remembered folded groups. */
export const MAX_COLLAPSED_GROUPS = 200;

export const shellThreadKey = (thread: Pick<Shell, "environmentId" | "id">): string =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The row id of a group heading: `group:<section>:<group id>`. */
export const groupHeadingId = (section: GroupSection, groupId: string): string => `group:${section}:${groupId}`;
/** The group of a heading's row id. Undefined for a thread row. */
export const outlineGroupId = (rowId: string): string | undefined => /^group:[a-z]+:(.+)$/.exec(rowId)?.[1];
/** The section a heading's row id lists in. */
export const outlineSection = (rowId: string): string | undefined => /^group:([a-z]+):/.exec(rowId)?.[1];

// Pinned and Active cannot list the same group together, so sharing the bare group id keeps collapse state across
// pin/unpin. Parked shelves (Snoozed, Settled) keep section-scoped keys, so folding there never folds the group above.
export function collapseKey(section: GroupSection, groupId: string): string {
  return section === "pinned" || section === "active" ? groupId : `group:${section}:${groupId}`;
}

/** Folds the group, or unfolds it when folded. The list can hide a group's threads, so unseen ids stay; the cap bounds it. */
export function toggleCollapsedGroup(ids: readonly string[], section: GroupSection, groupId: string): string[] {
  const key = collapseKey(section, groupId);
  return ids.includes(key) ? ids.filter((id) => id !== key) : [...ids, key].slice(-MAX_COLLAPSED_GROUPS);
}

export interface ThreadGroupOutline {
  /** `group:<section>:<group id>`. */
  readonly id: string;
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
  /** The traits that differ between the members: a member's row shows only these (`differences.layout`). */
  readonly differences: GroupDifferences;
}

/** One outline for each group in each section, by the scoped key of each member thread. */
export function threadGroupOutlines(input: {
  readonly sections: ReadonlyArray<readonly [GroupSection, readonly Shell[]]>;
  /** Collapse keys (`collapseKey`). */
  readonly collapsed: ReadonlySet<string>;
  /** The open thread's scoped key. */
  readonly activeKey: string | null;
  /** Every loaded settled thread, to tell a group the Settled page shows in part. */
  readonly settledThreads: readonly Shell[];
  /** The logical project of each `environmentId:projectId`; two machines' copies of one project do not differ. */
  readonly projects?: ReadonlyMap<string, string>;
}): Map<string, ThreadGroupOutline> {
  const result = new Map<string, ThreadGroupOutline>();
  const projectKey = (thread: Shell) => {
    const key = `${thread.environmentId}:${thread.projectId}`;
    return input.projects?.get(key) ?? key;
  };
  const settledGroups = threadGroups(input.settledThreads);
  for (const [section, threads] of input.sections) {
    for (const [groupId, members] of threadGroups(threads)) {
      const keys = members.map(shellThreadKey);
      const outline: ThreadGroupOutline = {
        id: groupHeadingId(section, groupId),
        group: members[0]!.group!,
        section,
        members,
        partial: section === "settled" && (settledGroups.get(groupId)?.length ?? 0) > members.length,
        active: input.activeKey !== null && keys.includes(input.activeKey),
        collapsed: input.collapsed.has(collapseKey(section, groupId)),
        sharedWakeAt:
          section === "snoozed" && members.every((thread) => thread.snoozedUntil === members[0]!.snoozedUntil)
            ? (members[0]!.snoozedUntil ?? null)
            : null,
        differences: groupDifferences(members, projectKey),
      };
      for (const key of keys) result.set(key, outline);
    }
  }
  return result;
}

export type GroupDot = "attention" | "failed" | "unread" | "working";

/** A folded heading's dot: the worst state hidden under it (web's `resolveSidebarFolderDot`). */
export function groupHeadingDot(outline: ThreadGroupOutline): GroupDot | null {
  return outline.collapsed ? T3State.ThreadListState.resolveProjectFolderDot(outline.members) : null;
}

/**
 * The group a group draft's first send starts its thread in, under the group's current name (web's `draftSendGroup`,
 * `lib/draftThreadGroup.ts`). Undefined when the draft has no group or its machine has Thread groups off.
 */
export function draftSendGroup(
  group: ThreadGroup | undefined,
  groupsEnabled: boolean,
  threads: readonly Shell[],
): ThreadGroup | undefined {
  if (group === undefined || !groupsEnabled) return undefined;
  return threads.find((thread) => thread.group?.id === group.id)?.group ?? group;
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

/**
 * The groups a menu offers for `threads`, by name: each group that does not hold all of them. Null when a thread's
 * machine has Thread groups off, so the menu has no group items (web's `joinableGroups`).
 */
export function joinableGroups(
  threads: readonly Shell[],
  allThreads: readonly Shell[],
  groupsEnabled: (environmentId: string) => boolean,
): ThreadGroup[] | null {
  if (!threads.every((thread) => groupsEnabled(thread.environmentId))) return null;
  return [...threadGroups(T3State.ThreadListState.filterVisibleThreadListThreads(allThreads)).values()]
    .map((members) => members[0]!.group!)
    .filter((group) => threads.some((thread) => thread.group?.id !== group.id))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

/** The groups the dialog lists, in thread order (web's `ThreadGroupDialog` `groups`). */
export function dialogGroups(allThreads: readonly Shell[], delegatedUnderParent: ReadonlySet<string>): ThreadGroup[] {
  const visible = T3State.ThreadListState.filterVisibleThreadListThreads(allThreads, { delegatedUnderParent });
  return [...threadGroups(visible).values()].map((members) => members[0]!.group!);
}

/** Typing an existing name joins that group: two groups with one name are hard to tell apart. */
export function namedGroup(groups: readonly ThreadGroup[], name: string): ThreadGroup | undefined {
  return groups.find((group) => group.name.toLowerCase() === name.trim().toLowerCase());
}

/** The groups the Add dialog lists: those that do not hold every thread and whose name contains what was typed. */
export function dialogJoinList(
  groups: readonly ThreadGroup[],
  threads: readonly { readonly group: ThreadGroup | null }[],
  name: string,
): ThreadGroup[] {
  return groups.filter(
    (group) =>
      threads.some((thread) => thread.group?.id !== group.id) &&
      group.name.toLowerCase().includes(name.trim().toLowerCase()),
  );
}

// -- Sidebar.logic.ts --------------------------------------------------------------------------------------------

export interface ThreadGroupDestination {
  readonly projectRef: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };
  readonly projectLabel: string;
  /** The machine's name, when the destinations are on more than one machine. */
  readonly environmentLabel: string | null;
}

/**
 * Where "New thread in group" can start a thread: each project and machine that holds a member of the group, in
 * member order. `projectLabel` returns null where a thread cannot start (web's `threadGroupDestinations`).
 */
export function threadGroupDestinations(input: {
  readonly members: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly projectId: ProjectId }>;
  readonly projectLabel: (projectRef: ThreadGroupDestination["projectRef"]) => string | null;
  readonly environmentLabel: (environmentId: EnvironmentId) => string | null;
}): ThreadGroupDestination[] {
  const seen = new Set<string>();
  const destinations: Array<Omit<ThreadGroupDestination, "environmentLabel">> = [];
  for (const { environmentId, projectId } of input.members) {
    const key = `${environmentId}:${projectId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const projectRef = { environmentId, projectId };
    const projectLabel = input.projectLabel(projectRef);
    if (projectLabel !== null) destinations.push({ projectRef, projectLabel });
  }
  const machines = new Set(destinations.map(({ projectRef }) => projectRef.environmentId));
  return destinations.map((destination) => ({
    ...destination,
    environmentLabel: machines.size > 1 ? input.environmentLabel(destination.projectRef.environmentId) : null,
  }));
}

// -- useThreadActionMenu.ts / Sidebar.tsx: the group item ids ---------------------------------------------------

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
