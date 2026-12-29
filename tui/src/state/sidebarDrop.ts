/**
 * Web's drop planning for the sidebar's thread drag and drop, ported from `apps/web/src/components/Sidebar.logic.ts`
 * (`resolveSidebarDropTarget`, `planSidebarThreadDrop`, `planSidebarGroupMove`, `resolveSidebarDropVerb`,
 * `resolveSidebarReorderableThreadKeys`, `applySidebarThreadDrop`, `orderItemsByPreferredIds`) so a drop sends the order
 * keys web sends. They live only in web; `tui/test/differential/sidebarDrop.test.ts` runs each against web's own module.
 */
import { T3Shared, T3State, type EnvironmentId } from "../t3-bridge/index.ts";

const { scopedThreadKey, scopeThreadRef } = T3State.EnvironmentScope;
const { activeOrderKeyAt, planPinnedReorder } = T3State.ThreadSortState;
const { pinOrderKeyBetween } = T3Shared.PinOrderKey;

type ThreadListSection = T3State.ThreadListState.ThreadListSection;
type SidebarThreadSummary = T3State.ModelsState.EnvironmentThreadShell;

export type SidebarSection = ThreadListSection;

const SIDEBAR_MARKER_PREFIX = "sidebar-marker-";

export type SidebarListMarker =
  | "pinned-header"
  | "active-placeholder"
  | "settled-placeholder"
  | "pinned-divider"
  | "working-header"
  | "snoozed-header"
  | "settled-header";

export function sidebarMarkerId(marker: SidebarListMarker): string {
  return `${SIDEBAR_MARKER_PREFIX}${marker}`;
}

export type SidebarListItem =
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly section: SidebarSection;
      /** The thread group this row lists under. */
      readonly group?: string;
      /** A member of a collapsed group. It keeps its place in the order and draws no row. */
      readonly hidden?: true;
    }
  | {
      /** A thread group's heading. Its members follow it. */
      readonly kind: "group";
      readonly key: string;
      readonly section: SidebarSection;
      readonly group: string;
      readonly collapsed?: true;
    }
  | { readonly kind: "marker"; readonly marker: SidebarListMarker };

export function sidebarListItemId(item: SidebarListItem): string {
  return item.kind === "marker" ? sidebarMarkerId(item.marker) : item.key;
}

function sectionAtSidebarSlot(items: readonly SidebarListItem[], index: number): SidebarSection {
  let section: SidebarSection = "pinned";
  for (let i = 0; i < index && i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind !== "marker") continue;
    if (item.marker === "pinned-divider") section = "active";
    else if (item.marker === "working-header") section = "working";
    else if (item.marker === "snoozed-header") section = "snoozed";
    else if (item.marker === "settled-header") section = "settled";
  }
  return section;
}

export type SidebarDropTarget = {
  readonly section: "pinned" | "active" | "settled";
  readonly pinnedOrder: readonly string[];
  readonly activeOrder: readonly string[];
  /** The headings and threads of the target section, in the order the drop gives them. */
  readonly rows: readonly string[];
  /** The group the dropped thread ends in. */
  readonly group: string | null;
  /**
   * The threads whose order keys bound the dropped rows. Set when the target section lists a
   * group: a group takes the place of its first member, so the rows next to the drop are not
   * always the bounds.
   */
  readonly bounds?: { readonly before: string | null; readonly after: string | null };
  /** The member that becomes first in the dragged thread's group once the thread moves. */
  readonly heir?: string;
  /** The members that list above the dropped thread in the group it ends in, in order. */
  readonly above?: readonly string[];
  /** The row keeps its place and its group, so the drop changes nothing. */
  readonly stays?: true;
};

const inGroup = (item: SidebarListItem | undefined, group: string) =>
  item?.kind === "thread" && item.group === group;
const hiddenIn = (item: SidebarListItem | undefined, group: string) =>
  item?.kind === "thread" && item.group === group && item.hidden === true;

/**
 * Where a drag over `overId` puts the dragged row. A thread dropped under a group's heading or
 * between its members joins the group; dropped anywhere else in Pinned or Active, it leaves its
 * group. A heading moves with its members, within its section and never into another group.
 * In Active, groups list above ungrouped threads, so a drop across that line returns null.
 */
export function resolveSidebarDropTarget(
  items: readonly SidebarListItem[],
  activeKey: string,
  overId: string,
): SidebarDropTarget | null {
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === activeKey);
  const overIndex = items.findIndex((item) => sidebarListItemId(item) === overId);
  const active = items[activeIndex];
  const over = items[overIndex];
  if (!active || !over || active.kind === "marker") return null;
  let end = activeIndex + 1;
  if (active.kind === "group") while (inGroup(items[end], active.group)) end += 1;
  const block = items.slice(activeIndex, end);
  const rest = [...items.slice(0, activeIndex), ...items.slice(end)];
  const down = overIndex > activeIndex;
  let at = down ? Math.max(activeIndex, overIndex - block.length + 1) : overIndex;
  const prior = rest[at - 1];
  if (active.kind === "group") {
    const host = prior?.kind === "marker" ? undefined : prior?.group;
    if (host !== undefined && inGroup(rest[at], host)) {
      if (down) while (inGroup(rest[at], host)) at += 1;
      else {
        while (inGroup(rest[at - 1], host)) at -= 1;
        at -= 1;
      }
    }
  } else if (over.kind === "group" && !down) {
    // A collapsed heading takes the drop, whichever member the open thread leaves visible.
    if (over.collapsed || !inGroup(items[overIndex + 1], over.group)) at += 1;
  } else if (down && over.kind === "thread" && over.group !== undefined) {
    // Below a collapsed group's visible row, the drop lands past the rows it hides.
    while (hiddenIn(rest[at], over.group)) at += 1;
  }
  const moved = [...rest.slice(0, at), ...block, ...rest.slice(at)];
  const section = sectionAtSidebarSlot(moved, at);
  if (section === "working" || section === "snoozed") return null;
  if (active.kind === "group" && (section !== active.section || section === "settled")) return null;
  const pinnedOrder: string[] = [];
  const activeOrder: string[] = [];
  const pinnedRows: string[] = [];
  const activeRows: string[] = [];
  let listsGroup = active.kind === "group" || active.group !== undefined;
  let currentSection: SidebarSection = "pinned";
  for (const item of moved) {
    if (item.kind === "marker") {
      if (item.marker === "pinned-divider") currentSection = "active";
      else if (
        item.marker === "working-header" ||
        item.marker === "snoozed-header" ||
        item.marker === "settled-header"
      )
        break;
      continue;
    }
    (currentSection === "pinned" ? pinnedRows : activeRows).push(item.key);
    if (item.kind === "thread")
      (currentSection === "pinned" ? pinnedOrder : activeOrder).push(item.key);
    else if (currentSection === section) listsGroup = true;
  }
  const before = moved[at - 1];
  const after = moved[at + block.length];
  const own = active.kind === "group" ? active.group : (active.group ?? null);
  const group =
    active.kind === "group" || section === "settled" || overIndex === activeIndex
      ? own
      : before?.kind === "group"
        ? before.group
        : before?.kind === "thread" &&
            before.group !== undefined &&
            (inGroup(after, before.group) || before.group === own)
          ? before.group
          : null;
  const loose = (item: SidebarListItem | undefined) => item?.kind === "thread" && item.group === undefined;
  const below = moved
    .slice(at + block.length)
    .find((item, index, rest) =>
      item.kind === "marker"
        ? !item.marker.endsWith("-placeholder")
        : item.kind === "thread" || inGroup(rest[index + 1], item.group),
    );
  // Active lists groups before ungrouped threads, so a row cannot land on the other side of that line.
  const crosses =
    group === null ? below?.kind === "group" || (below?.kind === "thread" && !loose(below)) : loose(before);
  if (section === "active" && crosses) return null;
  // The first member of a row's unit: the row itself, or the first member of its group.
  const lead = (index: number, step: 1 | -1): string | null => {
    const item = moved[index];
    if (!item) return null;
    if (item.kind === "marker") {
      // The Pinned label and the placeholders sit inside a section, before its rows. A drop on
      // one still has the section's first row as its bound; without it the keys sort last.
      return item.marker === "pinned-header" || item.marker.endsWith("-placeholder")
        ? lead(index + step, step)
        : null;
    }
    // In Active, a unit is bounded only by units of its own kind.
    if (section === "active" && loose(item) === (group !== null)) return lead(index + step, step);
    if (item.kind === "thread" && item.group === undefined) return item.key;
    let first = index;
    while (inGroup(moved[first - 1], item.group!)) first -= 1;
    if (item.kind === "group") first += 1;
    const member = moved[first];
    // A heading that lost its only member to this drag has no unit.
    return inGroup(member, item.group!) ? sidebarListItemId(member!) : lead(index + step, step);
  };
  const joins = active.kind === "thread" && group !== null;
  const next = items[activeIndex + 1];
  const heir =
    active.kind === "thread" &&
    active.group !== undefined &&
    items[activeIndex - 1]?.kind === "group" &&
    inGroup(next, active.group) &&
    !(group === active.group && before?.kind === "group")
      ? sidebarListItemId(next!)
      : undefined;
  let top = at;
  if (joins) while (inGroup(moved[top - 1], group)) top -= 1;
  return {
    ...(heir === undefined ? {} : { heir }),
    ...(joins ? { above: moved.slice(top, at).map(sidebarListItemId) } : {}),
    ...(at === activeIndex && group === own ? { stays: true as const } : {}),
    section,
    pinnedOrder,
    activeOrder,
    rows: section === "pinned" ? pinnedRows : section === "active" ? activeRows : [],
    group,
    ...(listsGroup && section !== "settled"
      ? {
          bounds: {
            before:
              joins && before?.kind === "thread" ? before.key : lead(at - (joins ? 2 : 1), -1),
            after: joins
              ? inGroup(after, group)
                ? sidebarListItemId(after!)
                : null
              : lead(at + block.length, 1),
          },
        }
      : {}),
  };
}

export type SidebarThreadDropPlan =
  | { readonly kind: "none" }
  | {
      readonly kind: "reorder-pinned";
      readonly order: readonly string[];
      readonly assignments: ReadonlyArray<{ readonly id: string; readonly orderKey: string }>;
    }
  | {
      readonly kind: "pin";
      readonly order: readonly string[];
      readonly orderKey: string | undefined;
      readonly extraAssignments: ReadonlyArray<{ readonly id: string; readonly orderKey: string }>;
    }
  | {
      readonly kind: "move-active";
      readonly order: readonly string[];
      readonly assignments: ReadonlyArray<{ readonly id: string; readonly orderKey: string }>;
      readonly unpin: boolean;
      readonly unsettle: boolean;
      readonly unsnooze: boolean;
    }
  | { readonly kind: "settle" };

export type SidebarDropVerb = "pin" | "unpin" | "settle" | "unsettle" | "wake";

export function resolveSidebarDropVerb(
  from: SidebarSection,
  to: SidebarSection | null,
): SidebarDropVerb | null {
  if (to === null || to === from || to === "working" || to === "snoozed") return null;
  if (to === "pinned") return "pin";
  if (to === "settled") return "settle";
  if (from === "pinned") return "unpin";
  if (from === "settled") return "unsettle";
  return "wake";
}

export function resolveSidebarReorderableThreadKeys(input: {
  readonly threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId" | "id">>;
  readonly serverConfigs: { has(environmentId: EnvironmentId): boolean };
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
}) {
  const connectedEnvironmentIds = new Set(input.connectedEnvironmentIds);
  const draggableThreadKeys = new Set<string>();

  for (const thread of input.threads) {
    // Config is cached for offline rendering, so its presence does not make a row writable.
    if (
      !connectedEnvironmentIds.has(thread.environmentId) ||
      !input.serverConfigs.has(thread.environmentId)
    ) {
      continue;
    }

    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    draggableThreadKeys.add(threadKey);
  }

  return draggableThreadKeys;
}

/**
 * `count` new order keys, in order, for rows dropped between the `bounds` threads. Null when a
 * bounding thread has no stored key or the keys leave no room.
 */
function orderKeysWithin(
  bounds: NonNullable<SidebarDropTarget["bounds"]>,
  keysById: ReadonlyMap<string, string | null | undefined>,
  count: number,
  section: SidebarDropTarget["section"],
): string[] | null {
  const keyOf = (id: string | null) => (id === null ? null : (keysById.get(id) ?? undefined));
  const before = keyOf(bounds.before);
  const after = keyOf(bounds.after);
  if (before === undefined || after === undefined) return null;
  const taken = new Set(keysById.values());
  // Leave space above the first Active row for future returns.
  const topKey = section === "active" ? activeOrderKeyAt(Date.now()) : null;
  let lower =
    before === null && topKey !== null && (after === null || topKey < after) ? topKey : before;
  const keys: string[] = [];
  while (keys.length < count) {
    let key = pinOrderKeyBetween(lower, after);
    while (key !== null && taken.has(key)) key = pinOrderKeyBetween(key, after);
    if (key === null) return null;
    keys.push(key);
    lower = key;
  }
  return keys;
}

/**
 * The key writes that move a group to `target`. `members` are the group's threads that hold a
 * place in the section, in order. They take new keys in a row, so the group stays one block.
 */
export function planSidebarGroupMove(input: {
  readonly members: readonly string[];
  readonly target: Pick<SidebarDropTarget, "section" | "bounds">;
  readonly keysById: ReadonlyMap<string, string | null | undefined>;
  readonly reorderableKeys: ReadonlySet<string>;
}): ReadonlyArray<{ readonly id: string; readonly orderKey: string }> | null {
  const { members, target } = input;
  if (!target.bounds || members.some((key) => !input.reorderableKeys.has(key))) return null;
  const keys = orderKeysWithin(target.bounds, input.keysById, members.length, target.section);
  return keys && keys.map((orderKey, index) => ({ id: members[index]!, orderKey }));
}

export function planSidebarThreadDrop(input: {
  readonly activeKey: string;
  readonly activeSection: SidebarSection;
  readonly activePinned?: boolean;
  readonly activeSettled?: boolean;
  readonly supportsSettlement?: boolean;
  readonly target: Pick<
    SidebarDropTarget,
    "section" | "pinnedOrder" | "activeOrder" | "bounds" | "heir" | "above" | "stays"
  >;
  readonly pinnedOrder: readonly string[];
  readonly pinnedKeysById: ReadonlyMap<string, string | null | undefined>;
  readonly reorderableKeys: ReadonlySet<string>;
  readonly activeOrder: readonly string[];
  readonly activeKeysById: ReadonlyMap<string, string | null | undefined>;
}): SidebarThreadDropPlan {
  const {
    activeKey,
    activeSection,
    activePinned = activeSection === "pinned",
    activeSettled = activeSection === "settled",
    target,
    pinnedOrder,
    pinnedKeysById,
    reorderableKeys: writable,
    activeOrder,
    activeKeysById,
  } = input;
  // An unpinned member of a pinned group has a section other than its row's. Without this, a
  // drop back on its own place would pin it.
  if (activeSection === "working" || target.stays) return { kind: "none" };
  if (input.supportsSettlement === false && (target.section === "settled" || activeSettled)) {
    return { kind: "none" };
  }
  // With an heir, a drop that keeps the thread order still writes keys: see `arrange`.
  const arrange = (
    order: readonly string[],
    keysById: ReadonlyMap<string, string | null | undefined>,
  ) => {
    if (!writable.has(activeKey)) return null;
    if (target.bounds) {
      // A group sits at its first member. The next member takes that key, so the group stays put.
      // In Pinned the next member can be unpinned: the key pins it, and the group stays pinned.
      const own = keysById.get(activeKey);
      const heir =
        target.heir !== undefined &&
        activeSection === target.section &&
        own != null &&
        (target.section === "pinned" || keysById.get(target.heir) != null)
          ? { id: target.heir, orderKey: own }
          : null;
      // An heir on an offline machine cannot take the key, so the group would move with the thread.
      if (heir && !writable.has(heir.id)) return null;
      if (heir && own != null && target.section === "pinned") {
        // Machines choose pin keys alone, so a row next to the group can hold the same key. Equal
        // keys order by thread identity, and the heir's differs. It takes a key on its own side.
        const at = order.indexOf(heir.id);
        const tied = (id: string) => id !== activeKey && id !== heir.id && keysById.get(id) === own;
        const above = order.slice(0, at).some(tied);
        const below = order.slice(at + 1).some(tied);
        if (above || below) {
          let lower: string | null = null;
          let upper: string | null = null;
          for (const key of keysById.values()) {
            if (key == null) continue;
            if (key < own && (lower === null || key > lower)) lower = key;
            if (key > own && (upper === null || key < upper)) upper = key;
          }
          // Tied rows on both sides leave no key that holds the place.
          const orderKey =
            above && below
              ? null
              : above
                ? pinOrderKeyBetween(own, upper)
                : pinOrderKeyBetween(lower, own);
          if (orderKey === null) return null;
          heir.orderKey = orderKey;
        }
      }
      const placed = heir ? new Map([...keysById, [heir.id, heir.orderKey]]) : keysById;
      // A pinned group lists its members with no key last, oldest first. Each one above the
      // drop takes a key, so the thread can list below it.
      const above = target.section === "pinned" ? target.above : undefined;
      const from = above?.findIndex((id) => placed.get(id) == null) ?? -1;
      const run = above && from !== -1 ? [...above.slice(from), activeKey] : [activeKey];
      const { before, after } = target.bounds;
      const open = from > 0 || (above && after !== null && placed.get(after) == null);
      const keys =
        from === 0 || run.some((id) => !writable.has(id))
          ? null
          : orderKeysWithin(
              {
                before: above && from > 0 ? above[from - 1]! : before,
                after: open ? null : after,
              },
              placed,
              run.length,
              target.section,
            );
      if (keys) {
        const moved = run.map((id, index) => ({ id, orderKey: keys[index]! }));
        return [moved.at(-1)!, ...(heir ? [heir] : []), ...moved.slice(0, -1)];
      }
      // With no key to write, a thread that changes section takes that section's default place.
      return activeSection === target.section ? null : [];
    }
    const assignments = planPinnedReorder({
      orderedIds: order.filter((key) => writable.has(key) || keysById.get(key) != null),
      keysById,
      movedId: activeKey,
      writableIds: writable,
      // Leave space above the first Active row for future returns.
      topKey: target.section === "active" ? activeOrderKeyAt(Date.now()) : null,
    });
    if (assignments.some(({ id }) => !writable.has(id))) return null;

    // Keyless Active rows sort before keyed rows; keyless Pinned rows sort after them.
    // Materializing any row across a frozen keyless boundary cannot persist that position.
    const assignedIds = new Set(assignments.map(({ id }) => id));
    let hasFrozenKeylessBefore = false;
    let hasAssignedBefore = false;
    for (const id of order) {
      const isFrozenKeyless = !writable.has(id) && keysById.get(id) == null;
      const isAssigned = assignedIds.has(id);
      if (
        (target.section === "active" && isFrozenKeyless && hasAssignedBefore) ||
        (target.section === "pinned" && isAssigned && hasFrozenKeylessBefore)
      ) {
        return null;
      }

      hasFrozenKeylessBefore ||= isFrozenKeyless;
      hasAssignedBefore ||= isAssigned;
    }

    return assignments;
  };
  switch (target.section) {
    case "active": {
      const order = target.activeOrder;
      if (
        activeSection === "active" &&
        target.heir === undefined &&
        order.length === activeOrder.length &&
        order.every((key, index) => key === activeOrder[index])
      ) {
        return { kind: "none" };
      }
      const assignments = arrange(order, activeKeysById);
      if (assignments === null) return { kind: "none" };
      return {
        kind: "move-active",
        order,
        assignments,
        unpin: activePinned,
        unsettle: activeSettled,
        unsnooze: activeSection === "snoozed",
      };
    }
    case "settled":
      return activeSection === "settled" ? { kind: "none" } : { kind: "settle" };
    case "pinned": {
      const order = target.pinnedOrder;
      if (
        activeSection === "pinned" &&
        target.heir === undefined &&
        order.length === pinnedOrder.length &&
        order.every((key, index) => key === pinnedOrder[index])
      ) {
        return { kind: "none" };
      }
      const assignments = arrange(order, pinnedKeysById);
      if (assignments === null) return { kind: "none" };
      if (activeSection === "pinned") {
        return assignments.length === 0
          ? { kind: "none" }
          : { kind: "reorder-pinned", order, assignments };
      }
      return {
        kind: "pin",
        order,
        orderKey: assignments.find((assignment) => assignment.id === activeKey)?.orderKey,
        extraAssignments: activePinned
          ? assignments
          : assignments.filter((assignment) => assignment.id !== activeKey),
      };
    }
  }
}

export function applySidebarThreadDrop<
  T extends Pick<
    SidebarThreadSummary,
    | "pinnedAt"
    | "pinOrderKey"
    | "activeOrderKey"
    | "snoozedAt"
    | "snoozedUntil"
    | "settledAt"
    | "settledOverride"
    | "unsettledAt"
  >,
>(thread: T, section: "pinned" | "active" | "settled", now: string, orderKey?: string): T {
  const wasSettled = thread.settledOverride === "settled";
  const awake = { ...thread, snoozedAt: null, snoozedUntil: null };
  if (section === "settled") {
    return {
      ...awake,
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      settledOverride: "settled",
      settledAt: wasSettled ? (thread.settledAt ?? now) : now,
      unsettledAt: thread.activeOrderKey == null ? thread.unsettledAt : null,
    };
  }
  const resumed = wasSettled
    ? { ...awake, settledOverride: "active" as const, settledAt: null, unsettledAt: now }
    : awake;
  return {
    ...resumed,
    pinnedAt: section === "pinned" ? (thread.pinnedAt ?? now) : null,
    pinOrderKey: section === "pinned" ? (orderKey ?? thread.pinOrderKey) : null,
    ...(section === "active" && orderKey !== undefined ? { activeOrderKey: orderKey } : {}),
  };
}

export function orderItemsByPreferredIds<TItem, TId>(input: {
  items: readonly TItem[];
  preferredIds: readonly TId[];
  getId: (item: TItem) => TId;
  getPreferenceIds?: (item: TItem) => readonly TId[];
}): TItem[] {
  const { getId, getPreferenceIds, items, preferredIds } = input;
  if (preferredIds.length === 0) {
    return [...items];
  }

  const indexesByPreferenceId = new Map<TId, number[]>();
  for (const [index, item] of items.entries()) {
    const preferenceIds = getPreferenceIds?.(item) ?? [getId(item)];
    for (const preferenceId of new Set(preferenceIds)) {
      const indexes = indexesByPreferenceId.get(preferenceId);
      if (indexes) {
        indexes.push(index);
      } else {
        indexesByPreferenceId.set(preferenceId, [index]);
      }
    }
  }

  const emittedIndexes = new Set<number>();
  const ordered = preferredIds.flatMap((id) => {
    const index = indexesByPreferenceId
      .get(id)
      ?.find((candidate) => !emittedIndexes.has(candidate));
    if (index === undefined) {
      return [];
    }
    emittedIndexes.add(index);
    return [items[index]!];
  });
  const remaining = items.filter((_, index) => !emittedIndexes.has(index));
  return [...ordered, ...remaining];
}

/**
 * A drop shown at once, while its writes run (`Sidebar.tsx` `SidebarOptimisticDrop`): the dragged thread is listed in
 * the section it was dropped on, and the section keeps the order the drop gave it.
 */
export type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  /** Set when the drop moves the thread to another group (`to`), or out of its group. */
  readonly group?: { readonly from: string | null; readonly to: T3State.ModelsState.EnvironmentThreadShell["group"] | null };
};

/** `partitionThreadList`'s `overrideThread` for a drop (`Sidebar.tsx` `partitionSidebarThreads`). */
export function optimisticDropOverride(
  optimisticDrop: SidebarOptimisticDrop,
  workingShelfEnabled: boolean,
): (thread: T3State.ModelsState.EnvironmentThreadShell, threadKey: string) => { section: SidebarSection; thread: T3State.ModelsState.EnvironmentThreadShell } | null {
  return (thread, threadKey) => {
    if (optimisticDrop.key !== threadKey) {
      // A drop can pin a member of the thread's group. Hold it in Pinned until that lands.
      const orderKey = optimisticDrop.assignedKeys.get(threadKey);
      return optimisticDrop.section === "pinned" && orderKey !== undefined && thread.pinnedAt == null
        ? { section: "pinned", thread: { ...thread, pinnedAt: optimisticDrop.occurredAt, pinOrderKey: orderKey } }
        : null;
    }
    const projected = applySidebarThreadDrop(thread, optimisticDrop.section, optimisticDrop.occurredAt, optimisticDrop.assignedKeys.get(threadKey));
    const grouped = optimisticDrop.group ? { ...projected, group: optimisticDrop.group.to } : projected;
    const section: SidebarSection =
      optimisticDrop.section === "pinned"
        ? "pinned"
        : optimisticDrop.section === "settled"
          ? "settled"
          : workingShelfEnabled && !grouped.group && T3State.ThreadInboxState.isThreadWorking(projected)
            ? "working"
            : "active";
    return {
      section,
      thread: optimisticDrop.clearsSnooze ? grouped : { ...grouped, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
    } as never;
  };
}

/** `Sidebar.tsx` `isOptimisticDropReleased`: the server's rows have caught up with the drop. */
export function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly T3State.ModelsState.EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
  /** `readEnvironmentThreadGroupsEnabled`. */
  readonly groupsEnabled: (environmentId: EnvironmentId) => boolean;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(threads.map((thread) => [scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread]));
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) return true;
  const canonicalSection = T3State.ThreadSettledState.effectiveSnoozed(thread, { now })
    ? "snoozed"
    : thread.settledOverride === "settled"
      ? "settled"
      : thread.pinnedAt != null
        ? "pinned"
        : "active";
  if (canonicalSection !== optimisticDrop.sourceSection && canonicalSection !== optimisticDrop.section) return true;
  // The group write goes last, so the drop holds its place until that write lands.
  if (optimisticDrop.group && (thread.group?.id ?? null) === optimisticDrop.group.from && input.groupsEnabled(thread.environmentId)) return false;
  if (optimisticDrop.order === null) {
    // Settle emits unpin/unsnooze too; hold projected fields and sort times until the whole move completes.
    return canonicalSection === optimisticDrop.section && thread.pinnedAt == null && (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null);
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const canonicalDestination = destinationKeys.flatMap((key) => {
    const canonical = canonicalByKey.get(key);
    return canonical === undefined ? [] : [canonical];
  });
  const keyByThread = new Map(
    canonicalDestination.map((entry) => [
      scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id)),
      (optimisticDrop.section === "pinned" ? entry.pinOrderKey : entry.activeOrderKey) ?? null,
    ]),
  );
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged = destinationKeys.length !== heldOrder.length || destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = keyByThread.get(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(([threadKey, orderKey]) => keyByThread.get(threadKey) === orderKey);
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}
