/**
 * Web's file link dialog (`fileLinkOpenTarget: "dialog"`, the default): a file named in the chat opens over
 * the conversation and leaves the side panel as it is, until the reader hands the file over to the panel.
 */
import { center, definePrimitive, Dialog, type Frame, type Key, type PrimitiveContext, type RootProps, text, truncate, widthOf } from "tui";

import {
  createFileViewerState,
  drawFileViewer,
  handleFileViewerKey,
  mediaKindForPath,
  readWorkspaceFile,
  type FileViewerContent,
  type FileViewerState,
} from "../diff/fileViewer.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../state/rightPanelStore.ts";
import {
  isCtrlC,
  paintOpaqueDialogSurface,
  renderDialogBackdrop,
  renderDialogCloseButton,
  renderModalPressButton,
} from "./dialogChrome.ts";
import type { T3Styles } from "./theme.ts";
import type { ActiveModal, T3AppRenderOptions, TuiAppActions, TuiAppState } from "./types.ts";

type FilePreviewModal = Extract<ActiveModal, { readonly kind: "file-preview" }>;

/** Read and scrolled once per opening: a new link is a new modal object. */
const views = new WeakMap<FilePreviewModal, { readonly content: FileViewerContent; readonly viewer: FileViewerState }>();

interface FilePreviewInputProps extends RootProps {
  readonly onKey: (key: Key) => boolean;
  readonly onWheel: (rows: number) => void;
}

const FilePreviewInput = definePrimitive({
  name: "t3-file-preview-input",
  state: (_context: PrimitiveContext<FilePreviewInputProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Body = slot("body", {
      focusable: true,
      trap: true,
      // Ctrl+C is never captured by a modal: it falls through so the app can quit.
      keys: (key, part) => (isCtrlC(key) ? false : part.props.onKey(key)),
      mouse: (key, part) => {
        const action = key.mouse?.action;
        if (action !== "scroll-up" && action !== "scroll-down") return false;
        part.props.onWheel(action === "scroll-up" ? -3 : 3);
        return true;
      },
    });
    return { Root, Body };
  },
});

export function openFileInSidePanel(
  state: TuiAppState,
  actions: TuiAppActions,
  relativePath: string,
  line: number | null,
): void {
  getRightPanelStoreForIntegrationKey(actions).openFile(rightPanelThreadKeyFor(state), relativePath, line);
  if (!state.diffDrawerVisible) actions.toggleDiffDrawer();
}

export function renderFilePreviewDialog(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions,
): void {
  if (state.modal.kind !== "file-preview") return;
  const modal = state.modal;
  const { relativePath, line, workspaceRoot } = modal;
  let view = views.get(modal);
  if (view === undefined) {
    view = {
      content: readWorkspaceFile(workspaceRoot, relativePath) ?? { path: relativePath, text: "", error: "File content unavailable" },
      viewer: createFileViewerState(),
    };
    views.set(modal, view);
  }
  const { content, viewer } = view;
  // Bytes the terminal cannot show go to the host's viewer, as from the side panel.
  const media = mediaKindForPath(relativePath) !== undefined || content.binary !== undefined;
  const close = () => actions.setModal({ kind: "none" });
  const openInPanel = () => {
    close();
    openFileInSidePanel(state, actions, relativePath, line);
  };

  Dialog.Root(
    frame,
    {
      id: "t3-file-preview-dialog",
      label: relativePath,
      title: relativePath,
      open: true,
      onOpenChange: (open) => {
        if (!open) close();
      },
    },
    (dialog) => {
      const rect = center(frame.rect, Math.max(36, frame.rect.columns - 8), Math.max(12, frame.rect.rows - 6));
      renderDialogBackdrop(frame, rect, "t3-file-preview-backdrop", close, "Dismiss file");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "File");
        renderDialogCloseButton(frame, rect, "t3-file-preview-close", close, styles);
        const surface = styles.surfaces.modal;
        const body = { x: rect.x + 1, y: rect.y + 1, columns: rect.columns - 2, rows: rect.rows - 3 };
        if (media) {
          text(frame, body.x + 1, body.y + 1, truncate(relativePath, body.columns - 2), surface.text, body);
          text(frame, body.x + 1, body.y + 2, truncate("Binary content is not rendered in the terminal.", body.columns - 2), surface.muted, body);
        } else {
          drawFileViewer(frame, body, {
            content,
            highlighter: options.highlighter,
            styles: {
              background: surface.base,
              text: surface.text,
              muted: surface.muted,
              subtle: surface.muted,
              accent: surface.accent,
              selected: styles.selected,
            },
            state: viewer,
            revealLine: line,
            revealRequestId: line === null ? 0 : 1,
          });
        }

        FilePreviewInput.Root(
          frame,
          {
            id: "t3-file-preview-input",
            onKey: (key) => {
              if (key.event === "release") return false;
              if (key.name === "escape") {
                close();
                return true;
              }
              if (key.name === "char" && key.text === "o" && !key.ctrl && !key.alt) {
                openInPanel();
                return true;
              }
              if (media || !handleFileViewerKey(key, frame, content, viewer, options.highlighter)) return false;
              frame.redraw();
              return true;
            },
            // The viewer keeps its cursor line in view, so the wheel moves the cursor.
            onWheel: (rows) => {
              const step: Key = { name: rows < 0 ? "up" : "down", text: "", ctrl: false, alt: false, shift: false } as Key;
              for (let row = 0; row < Math.abs(rows); row += 1) handleFileViewerKey(step, frame, content, viewer, options.highlighter);
              frame.redraw();
            },
          },
          (input) => FilePreviewInput.Body(input, body),
        );

        const footerY = rect.y + rect.rows - 2;
        const buttons = [
          { id: "t3-file-preview-panel", label: "[Open in side panel]", run: openInPanel },
          ...(media && options.onOpenFile
            ? [{ id: "t3-file-preview-external", label: "[Open externally]", run: () => options.onOpenFile?.(`${workspaceRoot.replace(/\/$/, "")}/${relativePath}`) }]
            : []),
        ];
        let x = rect.x + 2;
        for (const button of buttons) {
          renderModalPressButton(frame, { x, y: footerY, columns: widthOf(button.label), rows: 1 }, button.id, button.label, button.run, surface.accent);
          x += widthOf(button.label) + 2;
        }
      });
    },
  );
}
