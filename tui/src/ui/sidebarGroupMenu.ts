/**
 * The sidebar's group heading menu and its bulk menu over the selected threads, as web builds them: the heading's
 * menu in `components/sidebar/SidebarThreadGroup.tsx`, the bulk menu in `handleMultiSelectContextMenu`
 * (`components/Sidebar.tsx`, with `buildBulkTitleRegenerationContextMenuItem` and `buildBulkUnpinContextMenuItem` from
 * `Sidebar.logic.ts`). Items are flat, as the rest of the terminal's menus; each runs a `TuiAppActions` entry.
 */
import { T3State } from "../t3-bridge/index.ts";
import {
  groupChanges,
  groupMenuItemSpecs,
  ungroupedChanges,
  type ThreadGroup,
  type ThreadGroupOutline,
} from "../state/threadGroups.ts";
import { uiIcons } from "./icons.ts";
import type { SidebarMenuItem } from "./sidebarMenu.ts";
import type { TuiAppActions } from "./types.ts";

type Shell = T3State.ModelsState.EnvironmentThreadShell;
type ThreadGroupDestination = T3State.ThreadGroupsState.ThreadGroupDestination;

export type SidebarGroupMenuActionId =
  | "new-thread-in-group"
  | `new-thread-in-group:${string}`
  | "pin-group"
  | "settle-group"
  | "wake-group"
  | "snooze-group"
  | "rename-group"
  | "ungroup-threads";

export type SidebarBulkMenuActionId =
  | "group"
  | `group:${string}`
  | "ungroup"
  | "unpin"
  | "settle"
  | "snooze"
  | "regenerate-title"
  | "mark-unread"
  | "delete";

export type SidebarGroupMenuItem = SidebarMenuItem<SidebarGroupMenuActionId>;
export type SidebarBulkMenuItem = SidebarMenuItem<SidebarBulkMenuActionId>;

export interface SidebarGroupMenuInput {
  readonly outline: ThreadGroupOutline;
  /** The threads under the heading, in order. */
  readonly memberIds: readonly string[];
  /** Pinned: every pinned member of the group, including those the outline hides (any of them keeps the group pinned). */
  readonly pinTargetIds: readonly string[];
  readonly destinations: readonly ThreadGroupDestination[];
  readonly now: string;
}

/** The menu of a group heading: New thread in group, Pin, Settle, Snooze or Wake, Edit, Ungroup threads. */
export function buildSidebarGroupMenuItems(input: SidebarGroupMenuInput, actions: TuiAppActions): SidebarGroupMenuItem[] {
  const icons = uiIcons();
  const { outline } = input;
  const { group, section } = outline;
  const settled = section === "settled";
  const snoozed = section === "snoozed";
  const operate = (threadIds: readonly string[], triage = false) => actions.canOperateThreads?.(threadIds, triage) ?? true;
  const canEdit = operate(input.memberIds);
  const canSettle = operate(input.memberIds, true);
  const canPin =
    input.pinTargetIds.length > 0 &&
    operate(input.pinTargetIds) &&
    // A thread whose server has not loaded cannot be pinned.
    input.pinTargetIds.every((threadId) => actions.threadMenuContext?.(threadId)?.supports.pinning !== false);
  const items: SidebarGroupMenuItem[] = [];

  const start = actions.startThreadInGroup;
  if (start !== undefined) {
    const destinations = input.destinations;
    if (destinations.length > 1) {
      destinations.forEach((destination) => {
        items.push({
          id: `new-thread-in-group:${destination.projectRef.environmentId}:${destination.projectRef.projectId}`,
          // The menu is 32 columns wide: the project and machine name the destination, the heading names the group.
          label: `New: ${destination.projectLabel}${destination.environmentLabel === null ? "" : ` (${destination.environmentLabel})`}`,
          icon: "+",
          run: () => start(destination.projectRef, group),
        });
      });
    } else {
      const [destination] = destinations;
      items.push({
        id: "new-thread-in-group",
        label: "New thread in group",
        icon: "+",
        ...(destination === undefined ? { disabled: true } : {}),
        run: () => {
          if (destination !== undefined) start(destination.projectRef, group);
        },
      });
    }
  }
  let separatorPending = items.length > 0;
  const push = (item: SidebarGroupMenuItem) => {
    items.push(separatorPending ? { ...item, separatorBefore: true } : item);
    separatorPending = false;
  };
  if (T3State.ThreadGroupsState.threadGroupPinnable(section) && actions.pinThreadGroup) {
    const pinned = section === "pinned";
    push({
      id: "pin-group",
      label: pinned ? "Unpin group" : "Pin group",
      icon: icons.pin,
      ...(canPin ? {} : { disabled: true }),
      run: () => void actions.pinThreadGroup?.(input.pinTargetIds, !pinned, group.name),
    });
  }
  if (actions.settleThreadGroup) {
    push({
      id: "settle-group",
      label: settled ? "Reopen group" : "Settle group",
      icon: icons.check,
      ...(canSettle ? {} : { disabled: true }),
      run: () => actions.settleThreadGroup?.(input.memberIds, settled),
    });
  }
  if (snoozed) {
    if (actions.wakeThreads) {
      push({
        id: "wake-group",
        label: "Wake group",
        icon: icons.snooze,
        ...(canSettle ? {} : { disabled: true }),
        run: () => actions.wakeThreads?.(input.memberIds),
      });
    }
  } else if (actions.openSnoozeThreadsMenu) {
    const canSnoozeAll = outline.members.every((thread) => T3State.ThreadSettledState.canSnooze(thread as never, { now: input.now }));
    push({
      id: "snooze-group",
      label: "Snooze group…",
      icon: icons.snooze,
      ...(canSettle && canSnoozeAll ? {} : { disabled: true }),
      run: () => actions.openSnoozeThreadsMenu?.(input.memberIds),
    });
  }
  separatorPending = true;
  if (actions.openThreadGroupDialog) {
    push({
      id: "rename-group",
      label: "Edit group",
      icon: icons.edit,
      ...(canEdit ? {} : { disabled: true }),
      run: () => actions.openThreadGroupDialog?.({ kind: "rename", group }),
    });
  }
  if (actions.dissolveThreadGroup) {
    push({
      id: "ungroup-threads",
      label: "Ungroup threads",
      icon: "⊟",
      ...(canEdit ? {} : { disabled: true }),
      run: () => void actions.dissolveThreadGroup?.(group),
    });
  }
  return items;
}

export interface SidebarBulkMenuInput {
  /** The selected threads that are still listed. */
  readonly selected: readonly Shell[];
  /** The groups the selection can join; null while a thread's machine has Thread groups off. */
  readonly groups: readonly ThreadGroup[] | null;
  readonly now: string;
  readonly clearSelection: () => void;
  /** Drops the deleted and the vanished threads from the selection (web's `getThreadKeysToDeselectAfterDelete`). */
  readonly afterDelete: (deletedThreadKeys: ReadonlySet<string>) => void;
}

/** Web's `buildBulkTitleRegenerationContextMenuItem`. */
export function bulkTitleRegenerationItem(input: { readonly supportedCount: number; readonly actionableCount: number }) {
  if (input.supportedCount === 0) return null;
  if (input.actionableCount === 0) return { label: `Regenerating… (${input.supportedCount})`, disabled: true };
  return { label: `Regenerate titles (${input.actionableCount})`, disabled: false };
}

/** Web's `buildBulkUnpinContextMenuItem`. */
export function bulkUnpinLabel(input: { readonly pinnedCount: number }): string | null {
  return input.pinnedCount === 0 ? null : `Unpin (${input.pinnedCount})`;
}

/** The menu over the selection: Unpin, Snooze, Settle, Mark unread | Regenerate titles, groups | Delete. */
export function buildSidebarBulkMenuItems(input: SidebarBulkMenuInput, actions: TuiAppActions): SidebarBulkMenuItem[] {
  const icons = uiIcons();
  const { selected } = input;
  const count = selected.length;
  const ids = (threads: readonly Shell[]) => threads.map((thread) => String(thread.id));
  const operate = (threads: readonly Shell[], triage = false) => actions.canOperateThreads?.(ids(threads), triage) ?? true;
  const loaded = (thread: Shell) => actions.threadMenuContext?.(String(thread.id))?.supports.settlement === true;
  const settling = selected.filter((thread) => thread.settledOverride !== "settled");
  const canSnoozeSelection = selected.every(
    (thread) => loaded(thread) && T3State.ThreadSettledState.canSnooze(thread as never, { now: input.now }),
  );
  const supportedTitles = selected.filter(loaded);
  const regeneratable = supportedTitles.filter((thread) => thread.titleRegeneration == null);
  const pinnedSelected = selected.filter((thread) => loaded(thread) && thread.pinnedAt != null);
  // Same rule as the single-thread menu: only a completed run that is not running can be marked unread.
  const markUnread = selected.filter((thread) => {
    const context = actions.threadMenuContext?.(String(thread.id));
    return context !== null && context !== undefined && context.hasCompletedRun && !context.isRunning;
  });
  // Web's groups, as in the single-thread menu: status, edit and organize, remove.
  const status: SidebarBulkMenuItem[] = [];
  const organize: SidebarBulkMenuItem[] = [];
  const remove: SidebarBulkMenuItem[] = [];

  const unpinLabel = bulkUnpinLabel({ pinnedCount: pinnedSelected.length });
  if (unpinLabel !== null && actions.unpinThreads) {
    status.push({
      id: "unpin",
      label: unpinLabel,
      icon: icons.pin,
      ...(operate(pinnedSelected) ? {} : { disabled: true }),
      run: () => {
        void actions.unpinThreads?.(ids(pinnedSelected));
        input.clearSelection();
      },
    });
  }
  if (canSnoozeSelection && actions.openSnoozeThreadsMenu) {
    status.push({
      id: "snooze",
      label: `Snooze (${count})…`,
      icon: icons.snooze,
      ...(operate(selected, true) ? {} : { disabled: true }),
      // Web clears the selection as the snooze starts, so cancelling the picker keeps it.
      run: () => actions.openSnoozeThreadsMenu?.(ids(selected), input.clearSelection),
    });
  }
  if (actions.settleThreads) {
    status.push({
      id: "settle",
      label: `Settle (${settling.length})`,
      icon: icons.check,
      ...(settling.length === 0 || !operate(settling, true) ? { disabled: true } : {}),
      run: () => {
        actions.settleThreads?.(ids(settling));
        input.clearSelection();
      },
    });
  }
  if (markUnread.length > 0 && actions.markThreadsUnread) {
    status.push({
      id: "mark-unread",
      label: `Mark unread (${markUnread.length})`,
      icon: "✉",
      run: () => {
        actions.markThreadsUnread?.(ids(markUnread));
        input.clearSelection();
      },
    });
  }
  const regenerate = bulkTitleRegenerationItem({ supportedCount: supportedTitles.length, actionableCount: regeneratable.length });
  if (regenerate !== null && actions.regenerateThreadTitles) {
    organize.push({
      id: "regenerate-title",
      label: regenerate.label,
      icon: "↻",
      ...(regenerate.disabled || !operate(regeneratable) ? { disabled: true } : {}),
      run: () => {
        input.clearSelection();
        void actions.regenerateThreadTitles?.(ids(regeneratable));
      },
    });
  }
  if (input.groups !== null && actions.setThreadGroups) {
    const locked = !operate(selected);
    const grouped = selected.some((thread) => thread.group);
    for (const spec of groupMenuItemSpecs({ grouped, groups: input.groups })) {
      const id = spec.id;
      organize.push({
        id,
        label: spec.label,
        icon: id === "ungroup" ? "⊟" : "≡",
        ...(spec.separatorBefore === true ? { separatorBefore: true } : {}),
        ...(locked ? { disabled: true } : {}),
        run: () => {
          const joined = id.startsWith("group:") ? input.groups?.find((group) => `group:${group.id}` === id) : undefined;
          input.clearSelection();
          if (joined !== undefined) void actions.setThreadGroups?.(groupChanges(selected, joined));
          else if (id === "group") actions.openThreadGroupDialog?.({ kind: "add", threadIds: ids(selected) });
          else if (id === "ungroup") void actions.setThreadGroups?.(ungroupedChanges(selected));
        },
      });
    }
  }
  if (actions.deleteThreads) {
    remove.push({
      id: "delete",
      label: `Delete (${count})`,
      icon: "⌫",
      destructive: true,
      ...(operate(selected) ? {} : { disabled: true }),
      run: () => void actions.deleteThreads?.(ids(selected)).then(input.afterDelete),
    });
  }
  return [status, organize, remove]
    .filter((group) => group.length > 0)
    .flatMap((group, index) => group.map((item, at) => (index > 0 && at === 0 ? { ...item, separatorBefore: true as const } : item)));
}
