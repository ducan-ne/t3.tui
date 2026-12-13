/**
 * The attach dialog: web's file picker (Add files) and folder picker (Add folder) have no terminal
 * counterpart, so this is a path prompt over this machine's filesystem with completion, shaped like the
 * add-project dialog. Tab completes, ↑/↓ highlight, Enter on a highlighted folder opens it, on a file attaches
 * it, and on the typed path attaches that. A folder is attached as a link in the prompt (and only where the
 * server runs on this machine); `Add folder` lists folders only.
 */
import { statSync } from "node:fs";

import { center, definePrimitive, drawBox, type Frame, Input, paint, type Key, type PrimitiveContext, type Rect, type RootProps, text, truncate, widthOf } from "tui";

import { completeAttachQuery, listAttachEntries, parentAttachQuery, queryForEntry, resolveAttachPath, type AttachPathEntry } from "../state/attachPath.ts";
import { T3State } from "../t3-bridge/index.ts";
import { renderConfirmDialog } from "./confirmDialog.ts";
import { renderOverlayBackdrop } from "./overlayBackdrop.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

interface AttachView {
  modal: unknown;
  query: string;
  /** -1 means no entry is highlighted, so Enter attaches the typed path. */
  highlighted: number;
  error: string | null;
  tabHeld: boolean;
  tabGeneration: number;
}

const views = new WeakMap<Frame, AttachView>();

/** Where the prompt starts: the project's folder when the server shares this machine, else the folder the TUI runs in. */
function initialAttachQuery(state: TuiAppState, actions: TuiAppActions): string {
  const draftRoot = state.activeDraft?.workspaceRoot;
  const projectRoot = state.projects.find((project) => project.id === (state.activeDraft?.projectId ?? state.activeProjectId))?.workspaceRoot;
  const root = actions.composerAttachments?.canAttachFolders() === true ? (draftRoot ?? projectRoot) : undefined;
  const base = root ?? process.cwd();
  return base.endsWith("/") ? base : `${base}/`;
}

function viewFor(frame: Frame, state: TuiAppState, actions: TuiAppActions): AttachView {
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    view = { modal: state.modal, query: initialAttachQuery(state, actions), highlighted: -1, error: null, tabHeld: false, tabGeneration: -1 };
    views.set(frame, view);
  }
  return view;
}

interface HitProps extends RootProps {
  readonly onPress: () => void;
}

/** Click target that never traps focus, so Escape and typing keep reaching the dialog. */
const AttachHit = definePrimitive({
  name: "t3-attach-hit",
  state: (_context: PrimitiveContext<HitProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Area = slot("area", { focusable: false, press: (part) => part.props.onPress() });
    return { Root, Area };
  },
});

interface KeysProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
}

const AttachKeys = definePrimitive({
  name: "t3-attach-keys",
  state: (_context: PrimitiveContext<KeysProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Trap = slot("trap", {
      focusable: true,
      trap: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (key.ctrl && key.name === "char" && key.text.toLowerCase() === "c" ? false : part.props.onKey(key)),
    });
    return { Root, Trap };
  },
});

export function attachDialogRect(boundary: Rect): Rect {
  return center(boundary, Math.max(30, Math.min(72, boundary.columns - 4)), Math.max(12, Math.min(20, boundary.rows - 4)));
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function renderAttachDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "attach") return;
  const mode = state.modal.mode;
  const view = viewFor(frame, state, actions);
  const close = () => actions.setModal({ kind: "none" });
  const entries: readonly AttachPathEntry[] = listAttachEntries(view.query, { directoriesOnly: mode === "folder" });

  const setQuery = (value: string) => {
    if (value === view.query) return;
    view.query = value;
    view.error = null;
    view.highlighted = -1;
  };
  const moveHighlight = (delta: number): boolean => {
    if (entries.length === 0) return false;
    const next = view.highlighted + delta;
    view.highlighted = next < -1 ? entries.length - 1 : next >= entries.length ? -1 : next;
    return true;
  };
  const attach = (path: string) => {
    const raw = path.trim();
    if (raw.length === 0) {
      view.error = mode === "folder" ? "Enter a folder path." : "Enter a file or folder path.";
      frame.redraw();
      return;
    }
    const absolute = resolveAttachPath(raw);
    let isDirectory: boolean;
    try {
      isDirectory = statSync(absolute).isDirectory();
    } catch {
      view.error = `Couldn't find "${raw}"`;
      frame.redraw();
      return;
    }
    if (mode === "folder" && !isDirectory) {
      view.error = "Choose a folder.";
      frame.redraw();
      return;
    }
    close();
    void actions.composerAttachments?.addPaths([absolute]);
  };
  let inputSetValue: ((value: string) => void) | null = null;
  let inputEdit: ((key: Key) => boolean) | null = null;
  const apply = (value: string) => {
    setQuery(value);
    inputSetValue?.(value);
  };
  const navigate = (key: Key): boolean => {
    if (key.name === "escape" && key.alone) {
      close();
      return true;
    }
    if (!key.alone || key.ctrl || key.alt) return false;
    if (key.name === "up") return moveHighlight(-1);
    if (key.name === "down") return moveHighlight(1);
    if (key.name === "tab") {
      const completed = completeAttachQuery(view.query, entries, view.highlighted);
      if (completed !== null) apply(completed);
      return true;
    }
    if (key.name === "backspace") {
      const parent = parentAttachQuery(view.query);
      if (parent === null) return false;
      apply(parent);
      return true;
    }
    if (key.name === "enter") {
      const picked = view.highlighted >= 0 ? entries[view.highlighted] : undefined;
      if (picked === undefined) attach(view.query);
      else if (picked.isDirectory) apply(queryForEntry(view.query, picked));
      else attach(queryForEntry(view.query, picked));
      return true;
    }
    return false;
  };
  const handleKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    return navigate(key) || (inputEdit?.(key) ?? false);
  };

  const rect = attachDialogRect(frame.rect);
  paint(frame, rect, styles.modalFrame);
  const title = mode === "folder" ? "Add folder" : "Add files";
  const body = drawBox(frame.cells, rect, { border: "rounded", style: styles.surfaces.modal.border, title, titleStyle: styles.surfaces.modal.bold });
  if (body.rows < 6 || body.columns < 12) return;
  renderOverlayBackdrop(
    frame,
    "t3-attach-backdrop",
    () => {
      if (!pointInsideRect(frame, rect)) close();
    },
    {
      label: "Dismiss attach dialog",
      onKey: (key) => {
        if (key.name !== "escape" || !key.alone) return false;
        close();
        return true;
      },
    },
  );
  const hit = (id: string, area: Rect, label: string, onPress: () => void) => {
    if (area.columns <= 0 || area.rows <= 0) return;
    AttachHit.Root(frame, { id, onPress }, (node) => AttachHit.Area(node, area, null, { value: id, label }));
  };
  const right = body.x + body.columns - 1;

  AttachKeys.Root(frame, { id: "t3-attach-keys", onKey: handleKey }, (keys) =>
    AttachKeys.Trap(keys, rect, () => {
      const inputY = body.y;
      const dividerY = body.y + 1;
      text(frame, body.x + 1, inputY, "❯", styles.surfaces.modal.accent, body);
      const inputRect: Rect = { x: body.x + 3, y: inputY, columns: Math.max(1, body.columns - 4), rows: 1 };
      Input.Root(
        frame,
        {
          id: "t3-attach-input",
          label: mode === "folder" ? "Folder path" : "File or folder path",
          placeholder: "~/path/to/file",
          value: view.query,
          onValueChange: (value) => {
            setQuery(value);
            frame.redraw();
          },
          onSubmit: () => undefined,
        },
        (input) => {
          inputSetValue = (value) => input.api.setValue(value);
          inputEdit = (key) => input.api.edit(key);
          Input.Field(input, inputRect);
        },
      );
      frame.focused = "t3-attach-keys/trap";
      // tui handles Tab as focus traversal before focused.keys when a focusable lives inside a trap; a fresh Tab press
      // on this frame is forwarded to the dialog's path completion.
      if (view.tabGeneration !== frame.generation) {
        view.tabGeneration = frame.generation;
        const wasHeld = view.tabHeld;
        view.tabHeld = frame.held("tab");
        if (!wasHeld && view.tabHeld) {
          handleKey({ name: "tab", base: "tab", text: "", shift: false, ctrl: false, alt: false, alone: true, event: "press" } as Key);
        }
      }
      text(frame, body.x, dividerY, "─".repeat(body.columns), styles.surfaces.modal.rule, body);

      const footerY = body.y + body.rows - 1;
      const errorY = footerY - 1;
      const listTop = dividerY + 1;
      const listRows = Math.max(0, errorY - listTop);
      if (entries.length === 0 && listRows > 0) {
        text(frame, body.x + 1, listTop, truncate(mode === "folder" ? "No matching folders" : "No matching files", body.columns - 2), styles.surfaces.modal.muted, body);
      }
      const first = Math.max(0, Math.min(view.highlighted - listRows + 1, Math.max(0, entries.length - listRows)));
      entries.slice(first, first + listRows).forEach((entry, offset) => {
        const index = first + offset;
        const y = listTop + offset;
        const rowRect: Rect = { x: body.x, y, columns: body.columns, rows: 1 };
        const selected = index === view.highlighted;
        if (selected) paint(frame, rowRect, styles.popoverSelected);
        hit(`t3-attach-entry-${index}`, rowRect, entry.name, () => {
          if (entry.isDirectory) apply(queryForEntry(view.query, entry));
          else attach(queryForEntry(view.query, entry));
          frame.redraw();
        });
        text(frame, body.x + 1, y, truncate(`${entry.name}${entry.isDirectory ? "/" : ""}`, body.columns - 2), selected ? styles.popoverSelected : styles.surfaces.modal.text, rowRect);
      });

      if (view.error !== null) text(frame, body.x + 1, errorY, truncate(view.error, body.columns - 2), styles.surfaces.modal.danger, body);
      const buttonLabel = mode === "folder" ? "[Add folder]" : "[Attach]";
      const buttonX = right - widthOf(buttonLabel) + 1;
      hit("t3-attach-submit", { x: buttonX, y: footerY, columns: widthOf(buttonLabel), rows: 1 }, title, () => attach(view.query));
      text(frame, buttonX, footerY, buttonLabel, styles.surfaces.modal.accent, body);
      const hint = "Tab complete · ↑↓ choose · Enter attach · Esc close";
      text(frame, body.x + 1, footerY, truncate(hint, Math.max(0, buttonX - body.x - 2)), styles.surfaces.modal.muted, body);

      const closeRect: Rect = { x: rect.x + Math.max(0, rect.columns - 4), y: rect.y, columns: Math.min(3, rect.columns), rows: 1 };
      hit("t3-attach-close", closeRect, "Close attach dialog", close);
      text(frame, closeRect.x, closeRect.y, "[×]", styles.surfaces.modal.muted, closeRect);
    }),
  );
}

const closedStalePreviews = new WeakSet<object>();

/**
 * Web's file preview dialog of a draft attachment: its name, type, size and upload state, with Remove (drops
 * the attachment and deletes its upload) and Close (Esc). A terminal shows no picture here, only name and size.
 */
export function renderAttachmentPreviewDialog(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "attachment-preview") return;
  const modal = state.modal;
  const close = () => actions.setModal({ kind: "none" });
  const attachment = state.composerAttachments?.find((candidate) => candidate.id === modal.attachmentId);
  if (attachment === undefined) {
    // Removed (or sent) behind the dialog: nothing left to show.
    if (!closedStalePreviews.has(modal)) {
      closedStalePreviews.add(modal);
      queueMicrotask(close);
    }
    return;
  }
  const status =
    attachment.upload.status === "failed"
      ? `Upload failed: ${attachment.upload.reason}`
      : attachment.upload.status === "ready"
        ? "Uploaded"
        : attachment.upload.status === "preparing"
          ? "Preparing the image…"
          : attachment.upload.status === "uploading"
            ? `Uploading ${Math.round(attachment.upload.progress * 100)}%`
            : "Waiting to upload";
  const size = attachment.sizeBytes > 0 ? T3State.AttachmentsState.formatAttachmentSize(attachment.sizeBytes, undefined, undefined) : "";
  renderConfirmDialog(frame, styles, {
    id: "t3-attachment-preview",
    title: attachment.name,
    message: [[attachment.type === "image" ? "Image" : "File", attachment.mimeType, size].filter((part) => part.length > 0).join(" · "), status].join("\n"),
    confirmLabel: "Remove",
    destructive: true,
    focusKey: modal.attachmentId,
    onConfirm: () => {
      actions.composerAttachments?.remove(attachment.id);
      close();
    },
    onCancel: close,
  });
}
