/**
 * Inline thread rename (web `SidebarThreadRow`'s title editor and `Sidebar.tsx` `commitRename`): F2, a double-click on
 * the title, or the menu's Rename puts a text field over the row's first line. Enter commits, Escape cancels, and
 * leaving the field commits, as web's blur does. What a commit does with the title (trim, empty warning, unchanged
 * check, the write) is `actions.renameThread`.
 */
import { Input, paint, text, type Frame, type Key, type Rect } from "tui";

import type { T3Styles } from "./theme.ts";
import type { ThreadSummary } from "./types.ts";

export const THREAD_RENAME_FIELD_ID = "t3-sidebar-rename";
const FIELD_FOCUS = `${THREAD_RENAME_FIELD_ID}/field`;
/** Two presses on one title closer than this are a double-click. */
export const DOUBLE_CLICK_MS = 500;

export interface ThreadRenameState {
  threadId: string | null;
  draft: string;
  /** The field had focus once, so losing it is a blur. */
  focused: boolean;
  /** Where the last press on a thread title landed, for double-click detection. */
  lastPress: { readonly threadId: string; readonly at: number } | null;
}

export function createThreadRenameState(): ThreadRenameState {
  return { threadId: null, draft: "", focused: false, lastPress: null };
}

export interface ThreadRenameHandle {
  isRenaming(threadId: string): boolean;
  start(thread: Pick<ThreadSummary, "id" | "title">, frame: Frame): void;
  /** Records a press on a thread's title; true when it is the second of a double-click, which starts the rename. */
  pressTitle(thread: Pick<ThreadSummary, "id" | "title">, frame: Frame, now?: number): boolean;
  /** Any key between two presses means they were not a double-click. */
  forgetPress(): void;
}

export function threadRenameHandle(
  state: ThreadRenameState,
  deps: { readonly rename: (threadId: string, title: string) => void; readonly listFocusId: string },
): ThreadRenameHandle & {
  commit(frame: Frame): void;
  cancel(frame: Frame): void;
  setDraft(value: string): void;
  draft(): string;
} {
  const finish = (frame: Frame) => {
    state.threadId = null;
    state.draft = "";
    state.focused = false;
    frame.focused = deps.listFocusId;
    frame.redraw();
  };
  const start = (thread: Pick<ThreadSummary, "id" | "title">, frame: Frame) => {
    state.threadId = thread.id;
    state.draft = thread.title;
    state.focused = false;
    frame.focused = FIELD_FOCUS;
    frame.redraw();
  };
  return {
    isRenaming: (threadId) => state.threadId === threadId,
    forgetPress: () => {
      state.lastPress = null;
    },
    start,
    pressTitle(thread, frame, now = Date.now()) {
      const previous = state.lastPress;
      state.lastPress = { threadId: thread.id, at: now };
      if (previous === null || previous.threadId !== thread.id || now - previous.at > DOUBLE_CLICK_MS) return false;
      state.lastPress = null;
      start(thread, frame);
      return true;
    },
    commit(frame) {
      const threadId = state.threadId;
      if (threadId === null) return;
      const draft = state.draft;
      finish(frame);
      deps.rename(threadId, draft);
    },
    cancel: finish,
    setDraft: (value) => {
      state.draft = value;
    },
    draft: () => state.draft,
  };
}

type Handle = ReturnType<typeof threadRenameHandle>;

const escapeCancels = new WeakSet<object>();

/** Draws the field over the thread row's first line. */
export function drawThreadRenameEditor(frame: Frame, rect: Rect, handle: Handle, styles: T3Styles, clip: Rect): void {
  const row = { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 };
  paint(frame, row, styles.popoverSurface);
  const mark = "✎ ";
  text(frame, rect.x + 1, rect.y, mark, styles.surfaces.popover.accent, clip);
  const fieldX = rect.x + 1 + mark.length;
  const columns = Math.max(1, rect.columns - (fieldX - rect.x) - 1);
  Input.Root(
    frame,
    {
      id: THREAD_RENAME_FIELD_ID,
      label: "Rename thread",
      value: handle.draft(),
      onValueChange: (value) => handle.setDraft(value),
      onSubmit: () => handle.commit(frame),
    },
    (input) => {
      if (!escapeCancels.has(input.api)) {
        escapeCancels.add(input.api);
        const edit = input.api.edit;
        input.api.edit = (key: Key) => {
          if (key.name === "escape" && key.alone) {
            handle.cancel(frame);
            return true;
          }
          return edit(key);
        };
      }
      Input.Field(input, { x: fieldX, y: rect.y, columns, rows: 1 });
    },
  );
}

/** Web's blur: a field that held focus and lost it commits. Called once per draw while a rename is open. */
export function commitRenameOnBlur(frame: Frame, state: ThreadRenameState, handle: Handle): void {
  if (state.threadId === null) return;
  if (frame.focused === FIELD_FOCUS) {
    state.focused = true;
    return;
  }
  if (state.focused) handle.commit(frame);
}
