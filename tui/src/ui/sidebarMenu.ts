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
import { T3State } from "../t3-bridge/index.ts";
import { renderOverlayBackdrop, renderOverlayCloseButton } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { ThreadSummary, TuiAppActions } from "./types.ts";


function pointInside(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

function renderMenuBackdrop(
  frame: Frame,
  rect: Rect,
  id: string,
  close: () => void,
  forwardKey?: (key: Key) => boolean,
): void {
  renderOverlayBackdrop(frame, id, () => {
    if (!pointInside(frame, rect)) close();
  }, {
    label: "Dismiss menu",
    onKey: (key) => {
      if (forwardKey?.(key) === true) return true;
      if (key.name !== "escape" || !key.alone) return false;
      close();
      return true;
    },
  });
}

export type SidebarThreadMenuActionId =
  | "pin"
  | "settle"
  | "regenerate-title"
  | "archive"
  | "snooze"
  | "mark-unread"
  | "rename"
  | "delete";

export interface SidebarThreadMenuItem {
  readonly id: SidebarThreadMenuActionId;
  readonly label: string;
  readonly hotkey?: string;
  readonly destructive?: boolean;
  run(): void;
}

export function isThreadSettled(thread: ThreadSummary): boolean {
  return thread.status === "settled";
}

function snoozeWakeTime(snoozedUntil: string | null | undefined): number | null {
  if (snoozedUntil == null) return null;
  const wakeAt = Date.parse(snoozedUntil);
  return Number.isNaN(wakeAt) ? null : wakeAt;
}

/**
 * The terminal sidebar's compact thread action menu. Labels and ordering follow the
 * upstream desktop `threadActionMenu.logic.ts` subset supported by `TuiAppActions`.
 */
export function buildSidebarThreadMenuItems(
  thread: ThreadSummary,
  actions: TuiAppActions,
  settings: { readonly confirmThreadDelete?: boolean; readonly confirmThreadArchive?: boolean; readonly confirmThreadUnpin?: boolean } = {},
): SidebarThreadMenuItem[] {
  const items: SidebarThreadMenuItem[] = [];
  if (actions.pinThread) {
    const pinned = thread.pinned === true;
    items.push({
      id: "pin",
      label: pinned ? "Unpin thread" : "Pin thread",
      hotkey: "p",
      run: () => {
        if (pinned && settings.confirmThreadUnpin === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(thread.id, "unpin");
        } else {
          actions.pinThread?.(thread.id, !pinned);
        }
      },
    });
  }
  if (actions.settleThread) {
    const settled = isThreadSettled(thread);
    items.push({
      id: "settle",
      label: settled ? "Un-settle thread" : "Settle thread",
      hotkey: "e",
      run: () => actions.settleThread?.(thread.id, !settled),
    });
  }
  if (actions.regenerateThreadTitle) {
    items.push({
      id: "regenerate-title",
      label: "Regenerate title",
      hotkey: "r",
      run: () => actions.regenerateThreadTitle?.(thread.id),
    });
  }
  if (actions.archiveThread) {
    const archived = thread.archived === true;
    items.push({
      id: "archive",
      label: archived ? "Unarchive thread" : "Archive thread",
      hotkey: "x",
      run: () => {
        if (!archived && settings.confirmThreadArchive === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(thread.id, "archive");
        } else {
          actions.archiveThread?.(thread.id, !archived);
        }
      },
    });
  }
  const wakeAt = snoozeWakeTime(thread.snoozedUntil);
  const snoozed = wakeAt !== null && wakeAt > Date.now();
  if (snoozed ? actions.unsnoozeThread : actions.snoozeThread) {
    items.push({
      id: "snooze",
      label: snoozed ? "Unsnooze thread" : "Snooze thread",
      hotkey: "z",
      run: () => {
        if (snoozed) actions.unsnoozeThread?.(thread.id);
        else if (actions.openSnoozeMenu) actions.openSnoozeMenu(thread.id);
        else actions.snoozeThread?.(thread.id, T3State.ThreadSettledState.INDEFINITE_SNOOZE_UNTIL);
      },
    });
  }
  if (actions.markThreadUnread) {
    items.push({
      id: "mark-unread",
      label: "Mark unread",
      hotkey: "u",
      run: () => actions.markThreadUnread?.(thread.id),
    });
  }
  if (actions.renameThread) {
    items.push({
      id: "rename",
      label: "Rename thread",
      hotkey: "n",
      run: () => actions.renameThread?.(thread.id, thread.title),
    });
  }
  if (actions.deleteThread) {
    items.push({
      id: "delete",
      label: "Delete thread",
      hotkey: "d",
      destructive: true,
      run: () => {
        if (settings.confirmThreadDelete === true && actions.confirmThreadOperation) {
          actions.confirmThreadOperation(thread.id, "delete");
        } else {
          actions.deleteThread?.(thread.id);
        }
      },
    });
  }
  return items;
}

export interface SidebarThreadMenuApi {
  open(threadId: string, anchor: Rect, frame?: Frame): void;
  close(frame?: Frame): void;
  isOpen(): boolean;
  anchor(): Rect | null;
  thread(): ThreadSummary | undefined;
  items(): readonly SidebarThreadMenuItem[];
  current(): string;
  isRenaming(): boolean;
  renameDraft(): string | null;
  submitRename(frame?: Frame): boolean;
  move(key: Key): boolean;
  execute(id: string, frame?: Frame): boolean;
}

interface SidebarThreadMenuState {
  openThreadId: string | null;
  highlighted: string;
  anchor: Rect | null;
  renameDraft: string | null;
}

interface SidebarThreadMenuProps extends RootProps {
  readonly threads: readonly ThreadSummary[];
  readonly actions: TuiAppActions;
  readonly clientSettings?: { readonly confirmThreadDelete?: boolean; readonly confirmThreadArchive?: boolean; readonly confirmThreadUnpin?: boolean };
  readonly styles: T3Styles;
  readonly listFocusId: string;
}

export const SidebarThreadMenu = definePrimitive({
  name: "t3-sidebar-thread-menu",
  state: (_context: PrimitiveContext<SidebarThreadMenuProps>): SidebarThreadMenuState => ({
    openThreadId: null,
    highlighted: "",
    anchor: null,
    renameDraft: null,
  }),
  api: (context, state): SidebarThreadMenuApi => {
    function thread() {
      const openThreadId = state.openThreadId;
      if (openThreadId === null) return undefined;
      return context.props().threads.find((candidate) => candidate.id === openThreadId);
    }
    function items() {
      const currentThread = thread();
      return currentThread ? buildSidebarThreadMenuItems(currentThread, context.props().actions, context.props().clientSettings ?? {}) : [];
    }
    function current() {
      const all = items();
      if (all.some((item) => item.id === state.highlighted)) return state.highlighted;
      return all[0]?.id ?? "";
    }
    function submitRename(frame?: Frame): boolean {
      const currentThread = thread();
      const draft = state.renameDraft?.trim() ?? "";
      if (!currentThread || draft.length === 0) return false;
      context.props().actions.renameThread?.(currentThread.id, draft);
      state.openThreadId = null;
      state.highlighted = "";
      state.anchor = null;
      state.renameDraft = null;
      restoreListFocus(frame);
      context.redraw();
      return true;
    }
    function focusMenu(frame?: Frame) {
      if (frame) frame.focused = `${context.id}/content`;
    }
    function restoreListFocus(frame?: Frame) {
      if (frame) frame.focused = context.props().listFocusId;
    }
    return {
      open(threadId, anchor, frame) {
        state.openThreadId = threadId;
        state.anchor = { ...anchor };
        state.highlighted = items()[0]?.id ?? "";
        state.renameDraft = null;
        focusMenu(frame);
        context.redraw();
      },
      close(frame) {
        if (state.openThreadId === null) return;
        state.openThreadId = null;
        state.highlighted = "";
        state.anchor = null;
        state.renameDraft = null;
        restoreListFocus(frame);
        context.redraw();
      },
      isOpen: () => state.openThreadId !== null,
      anchor: () => (state.anchor === null ? null : { ...state.anchor }),
      thread,
      items,
      current,
      isRenaming: () => state.renameDraft !== null,
      renameDraft: () => state.renameDraft,
      submitRename,
      move(key) {
        const all = items();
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
        if (!item) return false;
        if (id === "rename") {
          state.renameDraft = thread()?.title ?? "";
          context.redraw();
          return true;
        }
        item.run();
        state.openThreadId = null;
        state.highlighted = "";
        state.anchor = null;
        state.renameDraft = null;
        restoreListFocus(frame);
        context.redraw();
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
          : menuItem.destructive === true
            ? styles.surfaces.popover.danger
            : styles.surfaces.popover.text;
        const hotkey = menuItem.hotkey ? `${menuItem.hotkey} ` : "";
        text(
          item.frame,
          item.rect.x + 1,
          item.rect.y,
          truncate(`${hotkey}${menuItem.label}`, Math.max(0, item.rect.columns - 2)),
          style,
          item.rect,
        );
      },
    });

    const ContentSlot = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, content) => {
        if (content.api.isRenaming()) {
          if (key.name === "escape" && key.alone) {
            content.api.close(content.frame);
            return true;
          }
          if (key.name === "enter" && key.alone) {
            return content.api.submitRename(content.frame);
          }
          if (key.name === "backspace" && key.alone) {
            const draft = content.api.renameDraft() ?? "";
            content.state.renameDraft = draft.slice(0, -1);
            content.frame.redraw();
            return true;
          }
          if ((key.name === "char" || key.base === "space") && key.alone && !key.ctrl && !key.alt) {
            content.state.renameDraft = `${content.api.renameDraft() ?? ""}${key.text}`;
            content.frame.redraw();
            return true;
          }
          return true;
        }
        if (key.name === "escape" && key.alone) {
          content.api.close(content.frame);
          return true;
        }
        if (content.api.move(key)) return true;
        const pressed =
          key.name === "enter" ||
          ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
        if (pressed && key.alone) {
          return content.api.execute(content.api.current(), content.frame);
        }
        if (key.name === "char" && key.alone && !key.ctrl && !key.alt) {
          const item = content.api
            .items()
            .find((candidate) => candidate.hotkey === key.text.toLowerCase());
          if (item) return content.api.execute(item.id, content.frame);
        }
        return false;
      },
      draw: (content) => {
        const styles = content.props.styles;
        const thread = content.api.thread();
        if (!thread) return;
        paint(content.frame, content.rect, styles.popoverSurface);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.surfaces.popover.border,
          title: truncate(thread.title, Math.max(0, content.rect.columns - 6)),
          titleStyle: styles.surfaces.popover.bold,
        });
        const closeRect = { x: content.rect.x + Math.max(0, content.rect.columns - 4), y: content.rect.y, columns: Math.min(3, content.rect.columns), rows: 1 };
        if (content.api.isRenaming()) {
          const draft = content.api.renameDraft() ?? "";
          const saveLabel = "[Save]";
          text(content.frame, body.x, body.y, truncate("Rename thread", body.columns), styles.surfaces.popover.accent, body);
          text(content.frame, body.x, body.y + 1, truncate(draft, body.columns), styles.surfaces.popover.text, body);
          renderOverlayCloseButton(
            content.frame,
            { x: body.x, y: body.y + Math.min(2, Math.max(0, body.rows - 1)), columns: Math.min(widthOf(saveLabel), body.columns), rows: 1 },
            "t3-sidebar-thread-menu-save",
            () => {
              content.api.submitRename(content.frame);
            },
            { text: saveLabel, style: styles.surfaces.popover.accent, label: "Save thread title" },
          );
          renderOverlayCloseButton(
            content.frame,
            closeRect,
            "t3-sidebar-thread-menu-close",
            () => content.api.close(content.frame),
            { style: styles.surfaces.popover.muted, label: "Close thread menu" },
          );
          return;
        }
        const items = content.api.items();
        for (let row = 0; row < body.rows && row < items.length; row += 1) {
          const item = items[row];
          if (!item) continue;
          Item(
            content,
            { x: body.x, y: body.y + row, columns: body.columns, rows: 1 },
            null,
            { value: item.id, label: item.label },
          );
        }
        renderOverlayCloseButton(
          content.frame,
          closeRect,
          "t3-sidebar-thread-menu-close",
          () => content.api.close(content.frame),
          { style: styles.surfaces.popover.muted, label: "Close thread menu" },
        );
      },
    });

    // The backdrop is registered before the content so the content (and its wheel handling) sits on top.
    const Content = (...args: Parameters<typeof ContentSlot>): ReturnType<typeof ContentSlot> => {
      const [menu, rect] = args;
      if (menu.api.thread() !== undefined) {
        renderMenuBackdrop(
          menu.frame,
          rect,
          "t3-sidebar-thread-menu-backdrop",
          () => menu.api.close(menu.frame),
          (key) => {
            if (menu.api.isRenaming()) {
              if (key.name === "escape" && key.alone) {
                menu.api.close(menu.frame);
                return true;
              }
              if (key.name === "enter" && key.alone) return menu.api.submitRename(menu.frame);
              if (key.name === "backspace" && key.alone) {
                const draft = menu.api.renameDraft() ?? "";
                menu.state.renameDraft = draft.slice(0, -1);
                menu.frame.redraw();
                return true;
              }
              if ((key.name === "char" || key.base === "space") && key.alone && !key.ctrl && !key.alt) {
                menu.state.renameDraft = `${menu.api.renameDraft() ?? ""}${key.text}`;
                menu.frame.redraw();
                return true;
              }
              return true;
            }
            if (menu.api.move(key)) return true;
            const pressed =
              key.name === "enter" ||
              ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
            if (pressed && key.alone) return menu.api.execute(menu.api.current(), menu.frame);
            if (key.name === "char" && key.alone && !key.ctrl && !key.alt) {
              const item = menu.api.items().find((candidate) => candidate.hotkey === key.text.toLowerCase());
              if (item) return menu.api.execute(item.id, menu.frame);
            }
            return false;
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
  itemCount: number,
): Rect {
  const columns = Math.max(3, Math.min(28, boundary.columns));
  const rows = Math.min(Math.max(3, itemCount + 2), Math.max(3, boundary.rows));
  const x = boundary.x + Math.max(0, Math.floor((boundary.columns - columns) / 2));
  const bottom = boundary.y + boundary.rows;
  let y = anchor.y + 1;
  if (y + rows > bottom) y = anchor.y - rows;
  y = Math.max(boundary.y, Math.min(y, bottom - rows));
  return { x, y, columns, rows };
}
