import {
  definePrimitive,
  drawBox,
  type Frame,
  type Key,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";
import { T3State, type EnvironmentId, type ThreadId } from "../t3-bridge/index.ts";
import { ThreadLinks } from "../t3-bridge/shared.ts";
import { isThreadTriageAction, threadActionRequiresOperate } from "../state/threadActionLogic.ts";
import { uiIcons } from "./icons.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { ProjectSummary, ThreadSummary, TuiAppActions } from "./types.ts";
import { groupMenuItemSpecs, type ThreadGroup } from "../state/threadGroups.ts";
import type { SidebarBulkMenuActionId, SidebarGroupMenuActionId } from "./sidebarGroupMenu.ts";

function pointInside(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export type SidebarThreadMenuActionId =
  | "new-thread-on-branch"
  | "pin"
  | "settle"
  | "snooze"
  | "group"
  | `group:${string}`
  | "ungroup"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "turn-into-project"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "project-settings"
  | "archive"
  | "delete";

export type SidebarProjectMenuActionId = "new-thread" | "copy-path" | "pin-project" | "project-settings";

/** The items a draft row's menu opens (`openItems`). */
export type SidebarCustomMenuActionId = "discard-draft";

export type SidebarMenuActionId =
  | SidebarThreadMenuActionId
  | SidebarProjectMenuActionId
  | SidebarGroupMenuActionId
  | SidebarBulkMenuActionId
  | SidebarCustomMenuActionId;

export interface SidebarMenuItem<Id extends string = SidebarMenuActionId> {
  readonly id: Id;
  readonly label: string;
  readonly icon?: string;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
  /** Draws a rule above the item (the web menu's `separatorBefore`). */
  readonly separatorBefore?: boolean;
  run(): void;
}

export type SidebarThreadMenuItem = SidebarMenuItem<SidebarThreadMenuActionId>;
export type SidebarProjectMenuItem = SidebarMenuItem<SidebarProjectMenuActionId>;

export function isThreadSettled(thread: ThreadSummary): boolean {
  return thread.status === "settled";
}

function snoozeWakeTime(snoozedUntil: string | null | undefined): number | null {
  if (snoozedUntil == null) return null;
  const wakeAt = Date.parse(snoozedUntil);
  return Number.isNaN(wakeAt) ? null : wakeAt;
}

function isThreadRunning(thread: ThreadSummary): boolean {
  return thread.status === "working" || thread.listStatus === "working" || thread.listStatus === "preparing";
}

/** Upstream `hasCompletedRun`: a run finished on its own, or the thread settled/finished unseen. */
function threadHasCompletedRun(thread: ThreadSummary): boolean {
  return thread.completedAt != null || thread.status === "settled" || thread.unseenCompletion === true;
}

export interface SidebarThreadMenuOptions {
  readonly confirmThreadDelete?: boolean;
  readonly confirmThreadArchive?: boolean;
  readonly confirmThreadUnpin?: boolean;
  /** The project's workspace root: `Copy path` falls back to it when the thread has no worktree. */
  readonly workspaceRoot?: string | null;
  /** The thread opted out of auto-settle (`autoSettleDisabledAt`). */
  readonly autoSettleDisabled?: boolean;
  /** The group items: absent while the thread's machine has Thread groups off. `current` is the thread's group now. */
  readonly groupMenu?: { readonly current: ThreadGroup | null; readonly groups: readonly ThreadGroup[] };
}

/** Which of web's two thread menus to build: the sidebar row's, or the thread header's. */
export type ThreadMenuSurface = "sidebar" | "header";

/**
 * The thread menu, as web builds it in `threadActionMenu.logic.ts`: `buildSidebarThreadMenuItems` for a sidebar row
 * (status, edit and organize, copy, remove) and `buildThreadActionMenuItems` for the thread header, which alone offers
 * New thread on branch, the groups to join, Auto-settle and Project settings. Only the actions `TuiAppActions` supports
 * are listed, web's submenus are listed in place, and what a connection may do, and which servers support, comes from
 * `actions.threadMenuContext` (web `readMenu`).
 */
export function buildSidebarThreadMenuItems(
  thread: ThreadSummary,
  actions: TuiAppActions,
  options: SidebarThreadMenuOptions = {},
  surface: ThreadMenuSurface = "sidebar",
): SidebarThreadMenuItem[] {
  const icons = uiIcons();
  const row = surface === "sidebar";
  const context = actions.threadMenuContext?.(thread.id) ?? null;
  const running = context === null ? isThreadRunning(thread) : context.isRunning;
  const supports = context?.supports ?? { settlement: true, autoSettleOptOut: true, snooze: true, pinning: true, titleRegeneration: true };
  const copy = actions.copyToClipboard;
  const status: SidebarThreadMenuItem[] = [];
  const organize: SidebarThreadMenuItem[] = [];
  const transfer: SidebarThreadMenuItem[] = [];
  const remove: SidebarThreadMenuItem[] = [];

  if (!row && thread.branch) {
    const branch = thread.branch;
    status.push({
      id: "new-thread-on-branch",
      label: `New thread on ${branch}`,
      icon: "+",
      run: () => {
        if (actions.openDraftThread) actions.openDraftThread(thread.projectId);
        else actions.createThread(thread.projectId);
        actions.updateActiveDraft?.({ branch });
      },
    });
  }
  if (actions.pinThread && supports.pinning) {
    const pinned = thread.pinned === true;
    status.push({
      id: "pin",
      label: `${pinned ? "Unpin" : "Pin"}${row ? "" : " thread"}`,
      icon: icons.pin,
      run: () => {
        if (pinned && options.confirmThreadUnpin === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(thread.id, "unpin");
        } else {
          actions.pinThread?.(thread.id, !pinned);
        }
      },
    });
  }
  const wakeAt = snoozeWakeTime(thread.snoozedUntil);
  const snoozed = context === null ? wakeAt !== null && wakeAt > Date.now() : context.isSnoozed;
  const snooze: SidebarThreadMenuItem | null = (snoozed ? actions.unsnoozeThread : actions.openSnoozeMenu) && supports.snooze
    ? {
        id: "snooze",
        label: snoozed ? (row ? "Wake" : "Wake thread") : "Snooze…",
        icon: icons.snooze,
        ...(!snoozed && context?.canSnoozeNow === false ? { disabled: true } : {}),
        run: () => {
          if (snoozed) actions.unsnoozeThread?.(thread.id);
          else actions.openSnoozeMenu?.(thread.id);
        },
      }
    : null;
  let settle: SidebarThreadMenuItem | null = null;
  if (actions.settleThread && supports.settlement) {
    const settled = context === null ? isThreadSettled(thread) : context.isSettled;
    settle = {
      id: "settle",
      label: `${settled ? "Un-settle" : "Settle"}${row ? "" : " thread"}`,
      icon: icons.check,
      run: () => actions.settleThread?.(thread.id, !settled),
    };
  }
  // The row menu lists Snooze above Settle; the header menu the other way round.
  for (const item of row ? [snooze, settle] : [settle, snooze]) if (item !== null) status.push(item);
  const completedRun = context === null ? threadHasCompletedRun(thread) : context.hasCompletedRun;
  const markUnread: SidebarThreadMenuItem | null = actions.markThreadUnread && completedRun && !running
    ? { id: "mark-unread", label: "Mark unread", icon: "✉", run: () => actions.markThreadUnread?.(thread.id) }
    : null;
  if (row && markUnread !== null) status.push(markUnread);

  const groupItems: SidebarThreadMenuItem[] = [];
  if (options.groupMenu !== undefined && actions.setThreadGroups) {
    const { current, groups } = options.groupMenu;
    // A row's group entry opens the dialog, which lists the groups itself.
    for (const spec of groupMenuItemSpecs({ grouped: current !== null, groups: row ? [] : groups })) {
      const id = spec.id;
      groupItems.push({
        id,
        label: spec.label,
        icon: id === "ungroup" ? "⊟" : "≡",
        ...(spec.separatorBefore === true ? { separatorBefore: true } : {}),
        run: () => {
          const joined = id.startsWith("group:") ? groups.find((group) => `group:${group.id}` === id) : undefined;
          if (joined !== undefined) void actions.setThreadGroups?.([{ threadId: thread.id, group: joined, expectedGroup: current }]);
          else if (id === "group") actions.openThreadGroupDialog?.({ kind: "add", threadIds: [thread.id] });
          else if (id === "ungroup") void actions.setThreadGroups?.([{ threadId: thread.id, group: null, expectedGroup: current }]);
        },
      });
    }
  }
  if (!row) status.push(...groupItems);

  if (actions.renameThread) {
    organize.push({ id: "rename", label: row ? "Rename…" : "Rename thread", icon: "✎", run: () => {} });
  }
  if (actions.regenerateThreadTitle && supports.titleRegeneration) {
    const regenerating = context?.isRegeneratingTitle === true;
    organize.push({
      id: "regenerate-title",
      label: regenerating ? "Regenerating…" : "Regenerate title",
      icon: "↻",
      ...(regenerating ? { disabled: true } : {}),
      run: () => actions.regenerateThreadTitle?.(thread.id),
    });
  }
  if (row) organize.push(...groupItems);
  else if (markUnread !== null) organize.push(markUnread);
  if (actions.turnThreadIntoProject && context?.canTurnIntoProject === true) {
    organize.push({
      id: "turn-into-project",
      label: "Turn into project",
      icon: icons.folder,
      disabled: running,
      run: () => actions.turnThreadIntoProject?.(thread.id),
    });
  }
  if (!row && actions.setAutoSettleBehavior && supports.autoSettleOptOut) {
    const enabled = context === null ? options.autoSettleDisabled !== true : context.autoSettleEnabled;
    organize.push(
      {
        id: "auto-settle:enabled",
        label: `${enabled ? "✓ " : "  "}Auto-settle: Follow settings`,
        icon: "⏲",
        run: () => actions.setAutoSettleBehavior?.(thread.id, "default"),
      },
      {
        id: "auto-settle:disabled",
        label: `${enabled ? "  " : "✓ "}Auto-settle: Never`,
        icon: "⏲",
        run: () => actions.setAutoSettleBehavior?.(thread.id, "never"),
      },
    );
  }

  if (copy) {
    transfer.push({
      id: "copy-thread",
      label: "Copy link",
      icon: icons.thread,
      run: () =>
        copy(
          ThreadLinks.hostedThreadLink({
            environmentId: thread.environmentId as EnvironmentId,
            threadId: thread.id as ThreadId,
          }),
          "thread link",
        ),
    });
    transfer.push({ id: "copy-thread-id", label: "Copy thread ID", icon: "#", run: () => copy(thread.id, "thread ID") });
    if (thread.branch) {
      const branch = thread.branch;
      transfer.push({ id: "copy-branch", label: "Copy branch", icon: icons.branch, run: () => copy(branch, "branch") });
    }
    const path = thread.worktreePath ?? options.workspaceRoot ?? null;
    if (path) transfer.push({ id: "copy-path", label: "Copy path", icon: icons.folder, run: () => copy(path, "path") });
  }
  if (!row && actions.openProjectSettings) {
    transfer.push({
      id: "project-settings",
      label: "Project settings",
      icon: icons.settings,
      run: () => actions.openProjectSettings?.(thread.projectId),
    });
  }
  if (actions.archiveThread) {
    remove.push({
      id: "archive",
      label: row ? "Archive" : "Archive thread",
      icon: "▣",
      disabled: running,
      run: () => {
        if (options.confirmThreadArchive === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(thread.id, "archive");
        } else {
          actions.archiveThread?.(thread.id, true);
        }
      },
    });
  }
  if (actions.deleteThread) {
    remove.push({
      id: "delete",
      // Delete asks first only while the confirm setting is on, so only then does the row menu read Delete….
      label: row && options.confirmThreadDelete === true ? "Delete…" : "Delete",
      icon: "⌫",
      destructive: true,
      run: () => {
        if (options.confirmThreadDelete === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(thread.id, "delete");
        } else {
          actions.deleteThread?.(thread.id);
        }
      },
    });
  }
  const items = [status, organize, transfer, remove]
    .filter((group) => group.length > 0)
    .flatMap((group, index) => group.map((item, at) => (index > 0 && at === 0 ? { ...item, separatorBefore: true } : item)));
  // Web's `lockForReadOnly`: a connection without the operate scope cannot run the write items (triage stays while not denied).
  if (context === null || context.canOperate) return items;
  return items.map((item) =>
    threadActionRequiresOperate(item.id.startsWith("auto-settle") ? "auto-settle" : item.id) &&
    !(context.canTriage && isThreadTriageAction(item.id))
      ? { ...item, disabled: true }
      : item,
  );
}

/** Project folder / scope-popover context menu: `New thread`, `Copy path`, `Pin project`, `Project settings`. */
export function buildSidebarProjectMenuItems(
  project: Pick<ProjectSummary, "id" | "pinned" | "canPin" | "workspaceRoot">,
  actions: TuiAppActions,
): SidebarProjectMenuItem[] {
  const icons = uiIcons();
  const items: SidebarProjectMenuItem[] = [];
  items.push({
    id: "new-thread",
    label: "New thread",
    icon: "+",
    run: () => {
      if (actions.openDraftThread) actions.openDraftThread(project.id);
      else actions.createThread(project.id);
    },
  });
  const copy = actions.copyToClipboard;
  const path = project.workspaceRoot;
  if (copy && path) {
    items.push({ id: "copy-path", label: "Copy path", icon: icons.folder, run: () => copy(path, "path") });
  }
  if (actions.pinProject && project.canPin === true) {
    const pinned = project.pinned === true;
    items.push({
      id: "pin-project",
      label: pinned ? "Unpin project" : "Pin project",
      icon: icons.pin,
      run: () => actions.pinProject?.(project.id, !pinned),
    });
  }
  if (actions.openProjectSettings) {
    items.push({
      id: "project-settings",
      label: "Project settings",
      icon: icons.settings,
      run: () => actions.openProjectSettings?.(project.id),
    });
  }
  return items;
}

/** Terminal rows a menu needs for its items, separators included. */
export function sidebarMenuRowCount(items: readonly SidebarMenuItem[]): number {
  return items.length + items.filter((item) => item.separatorBefore === true).length;
}

export type SidebarMenuTarget =
  | { readonly kind: "thread"; readonly id: string }
  | { readonly kind: "project"; readonly id: string }
  /** A group heading, by its row value (`group:<section>:<group id>`). */
  | { readonly kind: "group"; readonly id: string }
  /** The selected threads. */
  | { readonly kind: "bulk" }
  /** The caller's own items (`openItems`): a draft row's menu. */
  | { readonly kind: "items" };

export interface SidebarThreadMenuApi {
  open(threadId: string, anchor: Rect, frame?: Frame): void;
  openProject(projectId: string, anchor: Rect, frame?: Frame): void;
  openGroup(groupValue: string, anchor: Rect, frame?: Frame): void;
  openBulk(anchor: Rect, frame?: Frame): void;
  /** Opens a menu of the caller's own items; closing it returns focus to `returnFocusId` (the list by default). */
  openItems(items: readonly SidebarMenuItem[], anchor: Rect, frame?: Frame, returnFocusId?: string): void;
  close(frame?: Frame): void;
  isOpen(): boolean;
  target(): SidebarMenuTarget | null;
  anchor(): Rect | null;
  thread(): ThreadSummary | undefined;
  project(): ProjectSummary | undefined;
  items(): readonly SidebarMenuItem[];
  current(): string;
  move(key: Key): boolean;
  execute(id: string, frame?: Frame): boolean;
}

interface SidebarThreadMenuState {
  target: SidebarMenuTarget | null;
  highlighted: string;
  anchor: Rect | null;
  customItems: readonly SidebarMenuItem[];
  returnFocusId: string | null;
}

interface SidebarThreadMenuProps extends RootProps {
  readonly threads: readonly ThreadSummary[];
  readonly projects?: readonly ProjectSummary[];
  readonly actions: TuiAppActions;
  /** `header` for the thread header's menu; the sidebar row menu otherwise. */
  readonly surface?: ThreadMenuSurface;
  readonly clientSettings?: SidebarThreadMenuOptions;
  /** Per-thread context the menu cannot derive itself (groups, auto-settle opt-out, workspace root). */
  readonly threadOptions?: (thread: ThreadSummary) => SidebarThreadMenuOptions;
  readonly styles: T3Styles;
  readonly listFocusId: string;
  /** Menu > Rename thread: the row's inline editor takes over (web `onStartRename`). */
  readonly onStartRename?: (thread: ThreadSummary, frame: Frame) => void;
  /** The items of a group heading's menu. */
  readonly groupMenuItems?: (groupValue: string) => readonly SidebarMenuItem[];
  /** The items of the bulk menu over the selection. */
  readonly bulkMenuItems?: () => readonly SidebarMenuItem[];
}

function firstEnabled(items: readonly SidebarMenuItem[]): string {
  return items.find((item) => item.disabled !== true)?.id ?? "";
}

export const SidebarThreadMenu = definePrimitive({
  name: "t3-sidebar-thread-menu",
  state: (_context: PrimitiveContext<SidebarThreadMenuProps>): SidebarThreadMenuState => ({
    target: null,
    highlighted: "",
    anchor: null,
    customItems: [],
    returnFocusId: null,
  }),
  api: (context, state): SidebarThreadMenuApi => {
    function thread() {
      const target = state.target;
      if (target === null || target.kind !== "thread") return undefined;
      return context.props().threads.find((candidate) => candidate.id === target.id);
    }
    function project() {
      const target = state.target;
      if (target === null || target.kind !== "project") return undefined;
      return context.props().projects?.find((candidate) => candidate.id === target.id);
    }
    function items(): readonly SidebarMenuItem[] {
      const props = context.props();
      if (state.target?.kind === "items") return state.customItems;
      const currentThread = thread();
      if (currentThread) {
        const options = { ...(props.clientSettings ?? {}), ...(props.threadOptions?.(currentThread) ?? {}) };
        return buildSidebarThreadMenuItems(currentThread, props.actions, options, props.surface);
      }
      if (state.target?.kind === "group") return props.groupMenuItems?.(state.target.id) ?? [];
      if (state.target?.kind === "bulk") return props.bulkMenuItems?.() ?? [];
      const currentProject = project();
      return currentProject ? buildSidebarProjectMenuItems(currentProject, props.actions) : [];
    }
    function current() {
      const all = items();
      if (all.some((item) => item.id === state.highlighted && item.disabled !== true)) return state.highlighted;
      return firstEnabled(all);
    }
    function reset(frame?: Frame) {
      state.target = null;
      state.highlighted = "";
      state.anchor = null;
      state.customItems = [];
      if (frame) frame.focused = state.returnFocusId ?? context.props().listFocusId;
      state.returnFocusId = null;
      context.redraw();
    }
    function openTarget(target: SidebarMenuTarget, anchor: Rect, frame?: Frame) {
      state.target = target;
      state.anchor = { ...anchor };
      state.highlighted = firstEnabled(items());
      if (frame) frame.focused = `${context.id}/content`;
      context.redraw();
    }
    return {
      open: (threadId, anchor, frame) => openTarget({ kind: "thread", id: threadId }, anchor, frame),
      openProject: (projectId, anchor, frame) => openTarget({ kind: "project", id: projectId }, anchor, frame),
      openItems(items, anchor, frame, returnFocusId) {
        state.customItems = items;
        state.returnFocusId = returnFocusId ?? null;
        openTarget({ kind: "items" }, anchor, frame);
      },
      openGroup: (groupValue, anchor, frame) => openTarget({ kind: "group", id: groupValue }, anchor, frame),
      openBulk: (anchor, frame) => openTarget({ kind: "bulk" }, anchor, frame),
      close(frame) {
        if (state.target === null) return;
        reset(frame);
      },
      isOpen: () => state.target !== null,
      target: () => (state.target === null ? null : { ...state.target }),
      anchor: () => (state.anchor === null ? null : { ...state.anchor }),
      thread,
      project,
      items,
      current,
      move(key) {
        const all = items().filter((item) => item.disabled !== true);
        if (all.length === 0 || key.ctrl || key.alt) return false;
        const at = Math.max(0, all.findIndex((item) => item.id === current()));
        let index = -1;
        if (key.name === "up") index = at <= 0 ? all.length - 1 : at - 1;
        else if (key.name === "down") index = at >= all.length - 1 ? 0 : at + 1;
        else if (key.name === "home") index = 0;
        else if (key.name === "end") index = all.length - 1;
        else return false;
        state.highlighted = all[index]?.id ?? "";
        context.redraw();
        return true;
      },
      execute(id, frame) {
        const item = items().find((candidate) => candidate.id === id);
        if (!item || item.disabled === true) return false;
        if (id === "rename") {
          const renaming = thread();
          reset(frame);
          if (renaming !== undefined && frame !== undefined) context.props().onStartRename?.(renaming, frame);
          return true;
        }
        item.run();
        reset(frame);
        return true;
      },
    };
  },
  slots: (slot, Root) => {
    const Item = slot("item", {
      press: (item) => {
        item.api.execute(item.value, item.frame);
      },
      draw: (item) => {
        const menuItem = item.api.items().find((candidate) => candidate.id === item.value);
        if (!menuItem) return;
        const highlighted = item.api.current() === item.value;
        const styles = item.props.styles;
        if (highlighted) paint(item.frame, item.rect, styles.popoverSelected);
        const style = highlighted
          ? styles.popoverSelected
          : menuItem.disabled === true
            ? styles.surfaces.popover.muted
            : menuItem.destructive === true
              ? styles.surfaces.popover.danger
              : styles.surfaces.popover.text;
        const icon = menuItem.icon ?? "";
        const iconColumn = 3;
        if (icon) text(item.frame, item.rect.x + 1, item.rect.y, icon, style, item.rect);
        text(
          item.frame,
          item.rect.x + 1 + iconColumn,
          item.rect.y,
          truncate(menuItem.label, Math.max(0, item.rect.columns - 2 - iconColumn)),
          style,
          item.rect,
        );
      },
    });

    /** Handles a key for the open menu; shared by the focused content and the backdrop. */
    function handleKey(api: SidebarThreadMenuApi, frame: Frame, state: SidebarThreadMenuState, key: Key): boolean {
      if (key.name === "escape" && key.alone) {
        api.close(frame);
        return true;
      }
      if (api.move(key)) return true;
      const pressed =
        key.name === "enter" ||
        ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
      if (pressed && key.alone) return api.execute(api.current(), frame);
      return false;
    }

    const ContentSlot = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, content) => handleKey(content.api, content.frame, content.state, key),
      draw: (content) => {
        const styles = content.props.styles;
        if (content.api.target() === null) return;
        paint(content.frame, content.rect, styles.popoverSurface);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
        });
        const closeRect = { x: content.rect.x + Math.max(0, content.rect.columns - 4), y: content.rect.y, columns: Math.min(3, content.rect.columns), rows: 1 };
        const closeButton = () =>
          renderOverlayCloseButton(
            content.frame,
            closeRect,
            "t3-sidebar-thread-menu-close",
            () => content.api.close(content.frame),
            { textStyle: styles.surfaces.popover.muted, label: "Close menu" },
          );
        const items = content.api.items();
        // Rows scroll with the highlight when the terminal is shorter than the menu.
        const at = Math.max(0, items.findIndex((item) => item.id === content.api.current()));
        const rowsBefore = (index: number) =>
          items.slice(0, index + 1).reduce((total, item) => total + 1 + (item.separatorBefore === true ? 1 : 0), 0);
        let first = 0;
        while (first < at && rowsBefore(at) - (first === 0 ? 0 : rowsBefore(first - 1)) > body.rows) first += 1;
        let y = body.y;
        for (let index = first; index < items.length && y < body.y + body.rows; index += 1) {
          const item = items[index];
          if (!item) continue;
          if (item.separatorBefore === true && index > first) {
            text(content.frame, body.x, y, "─".repeat(body.columns), styles.surfaces.popover.rule, body);
            y += 1;
            if (y >= body.y + body.rows) break;
          }
          Item(content, { x: body.x, y, columns: body.columns, rows: 1 }, null, { value: item.id, label: item.label });
          y += 1;
        }
        closeButton();
      },
    });

    // The backdrop is registered before the content so the content (and its wheel handling) sits on top.
    const Content = (...args: Parameters<typeof ContentSlot>): ReturnType<typeof ContentSlot> => {
      const [menu, rect] = args;
      if (menu.api.target() !== null) {
        renderOverlayBackdrop(
          menu.frame,
          "t3-sidebar-thread-menu-backdrop",
          () => {
            if (!pointInside(menu.frame, rect)) menu.api.close(menu.frame);
          },
          {
            label: "Dismiss menu",
            onKey: (key) => handleKey(menu.api, menu.frame, menu.state, key),
          },
        );
      }
      return ContentSlot(...args);
    };

    return { Root, Content, Item };
  },
});

export function sidebarThreadMenuRect(
  boundary: Rect,
  anchor: Rect,
  rowCount: number,
): Rect {
  const columns = Math.max(3, Math.min(32, boundary.columns));
  const rows = Math.min(Math.max(3, rowCount + 2), Math.max(3, boundary.rows));
  const x = boundary.x + Math.max(0, Math.floor((boundary.columns - columns) / 2));
  const bottom = boundary.y + boundary.rows;
  let y = anchor.y + 1;
  if (y + rows > bottom) y = anchor.y - rows;
  y = Math.max(boundary.y, Math.min(y, bottom - rows));
  return { x, y, columns, rows };
}
