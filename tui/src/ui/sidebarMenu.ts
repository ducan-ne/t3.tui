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
} from "tui";
import type { T3Styles } from "./theme.ts";
import type { ThreadSummary, TuiAppActions } from "./types.ts";

export type SidebarThreadMenuActionId =
  | "pin"
  | "settle"
  | "regenerate-title"
  | "archive"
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

/**
 * The terminal sidebar's compact thread action menu. Labels and ordering follow the
 * upstream desktop `threadActionMenu.logic.ts` subset supported by `TuiAppActions`.
 */
export function buildSidebarThreadMenuItems(
  thread: ThreadSummary,
  actions: TuiAppActions,
): SidebarThreadMenuItem[] {
  const items: SidebarThreadMenuItem[] = [];
  if (actions.pinThread) {
    const pinned = thread.pinned === true;
    items.push({
      id: "pin",
      label: pinned ? "Unpin thread" : "Pin thread",
      hotkey: "p",
      run: () => actions.pinThread?.(thread.id, !pinned),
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
      run: () => actions.archiveThread?.(thread.id, !archived),
    });
  }
  if (actions.deleteThread) {
    items.push({
      id: "delete",
      label: "Delete thread",
      hotkey: "d",
      destructive: true,
      run: () => actions.deleteThread?.(thread.id),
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
  move(key: Key): boolean;
  execute(id: string, frame?: Frame): boolean;
}

interface SidebarThreadMenuState {
  openThreadId: string | null;
  highlighted: string;
  anchor: Rect | null;
}

interface SidebarThreadMenuProps extends RootProps {
  readonly threads: readonly ThreadSummary[];
  readonly actions: TuiAppActions;
  readonly styles: T3Styles;
  readonly listFocusId: string;
}

export const SidebarThreadMenu = definePrimitive({
  name: "t3-sidebar-thread-menu",
  state: (_context: PrimitiveContext<SidebarThreadMenuProps>): SidebarThreadMenuState => ({
    openThreadId: null,
    highlighted: "",
    anchor: null,
  }),
  api: (context, state): SidebarThreadMenuApi => {
    function thread() {
      const openThreadId = state.openThreadId;
      if (openThreadId === null) return undefined;
      return context.props().threads.find((candidate) => candidate.id === openThreadId);
    }
    function items() {
      const currentThread = thread();
      return currentThread ? buildSidebarThreadMenuItems(currentThread, context.props().actions) : [];
    }
    function current() {
      const all = items();
      if (all.some((item) => item.id === state.highlighted)) return state.highlighted;
      return all[0]?.id ?? "";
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
        focusMenu(frame);
        context.redraw();
      },
      close(frame) {
        if (state.openThreadId === null) return;
        state.openThreadId = null;
        state.highlighted = "";
        state.anchor = null;
        restoreListFocus(frame);
        context.redraw();
      },
      isOpen: () => state.openThreadId !== null,
      anchor: () => (state.anchor === null ? null : { ...state.anchor }),
      thread,
      items,
      current,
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
        item.run();
        state.openThreadId = null;
        state.highlighted = "";
        state.anchor = null;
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
        if (highlighted) paint(item.frame, item.rect, styles.sidebarSelected);
        const style = highlighted
          ? styles.sidebarSelected
          : menuItem.destructive === true
            ? styles.status.error
            : styles.text;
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

    const Content = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, content) => {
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
        paint(content.frame, content.rect, styles.modalFrame);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: styles.paneBorderFocused,
          title: truncate(thread.title, Math.max(0, content.rect.columns - 4)),
          titleStyle: styles.paneTitle,
        });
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
      },
    });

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
