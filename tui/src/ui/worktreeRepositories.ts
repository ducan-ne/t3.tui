/**
 * Web's `WorktreeRepositoriesControl.tsx`: for a new worktree thread in a folder with several nested git
 * repositories, a chip names the choice (`All repositories`, `2 repositories`, `Choose repositories`) and opens a
 * checklist with a filter (above 8 repositories), the base branch for a plain project folder, and Select all /
 * Select none. Each toggle is stored in the draft and remembered for the project.
 *
 * Keys: ↑/↓ move, Space or Enter toggles the highlighted repository or presses Select all / Select none, typing
 * edits the Filter or Base branch row it sits on, Esc closes.
 */
import { center, Dialog, type Frame, type Key, paint, text, truncate, widthOf } from "tui";

import {
  FILTER_ABOVE_CHOICES,
  filterRepositories,
  selectAllRepositories,
  toggleRepository,
  type WorktreeRepositoriesView,
} from "../state/worktreeRepositories.ts";
import { ModalShortcutTrap, paintOpaqueDialogSurface, renderDialogBackdrop, renderDialogCloseButton } from "./dialogChrome.ts";
import { uiIcons } from "./icons.ts";
import type { T3Styles } from "./theme.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import type { TuiAppActions, TuiAppState } from "./types.ts";

/** The chip's one row, when the control shows. */
export function worktreeRepositoriesChipRows(state: TuiAppState): number {
  return state.worktreeRepositories == null ? 0 : 1;
}

export function renderWorktreeRepositoriesChip(
  frame: Frame,
  rect: { readonly x: number; readonly y: number; readonly columns: number; readonly rows: number },
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const view = state.worktreeRepositories;
  if (view == null || rect.rows <= 0) return;
  const label = `${uiIcons().folder} ${truncate(view.label, Math.max(4, rect.columns - 6))} ▾`;
  const area = { x: rect.x, y: rect.y, columns: Math.min(widthOf(label), rect.columns), rows: 1 };
  text(frame, area.x, area.y, label, view.needsChoice ? styles.status.waiting_approval : styles.text, area);
  ThreadFeedHitArea.Root(
    frame,
    { id: "t3-worktree-repositories-chip", label: `Repositories in the new worktree: ${view.label}`, onPress: () => actions.worktreeRepositories?.open() },
    (hit) => ThreadFeedHitArea.FocusableArea(hit, area),
  );
}

/** A printable key; Space reports its own base. */
const typed = (key: Key): boolean => (key.name === "char" || key.base === "space") && key.text.length > 0;

type RowKind = "filter" | "repository" | "base-branch" | "select-all" | "select-none";
interface MenuRow {
  readonly kind: RowKind;
  readonly repositoryPath?: string;
}

/** The menu's rows in order, as web lays its items out. */
export function worktreeRepositoryMenuRows(view: WorktreeRepositoriesView, filter: string): readonly MenuRow[] {
  const visible = filterRepositories(view.choices, filter);
  return [
    ...(view.choices.length > FILTER_ABOVE_CHOICES ? [{ kind: "filter" as const }] : []),
    ...visible.map((choice) => ({ kind: "repository" as const, repositoryPath: choice.repositoryPath })),
    ...(view.offersBaseBranch ? [{ kind: "base-branch" as const }] : []),
    { kind: "select-all" as const },
    { kind: "select-none" as const },
  ];
}

interface MenuState {
  cursor: number;
  filter: string;
}
const menuByFrame = new WeakMap<Frame, MenuState>();

export function clearWorktreeRepositoriesMenu(frame: Frame): void {
  menuByFrame.delete(frame);
}

export function renderWorktreeRepositoriesMenu(frame: Frame, state: TuiAppState, actions: TuiAppActions, styles: T3Styles): void {
  if (state.modal.kind !== "worktree-repositories") {
    clearWorktreeRepositoriesMenu(frame);
    return;
  }
  const view = state.worktreeRepositories;
  const close = () => {
    menuByFrame.delete(frame);
    actions.setModal({ kind: "none" });
  };
  if (view == null) {
    close();
    return;
  }
  // Closing resets the filter (web's `onOpenChange`).
  let menu = menuByFrame.get(frame);
  if (menu === undefined) {
    menu = { cursor: 0, filter: "" };
    menuByFrame.set(frame, menu);
  }
  const current = menu;
  const rows = worktreeRepositoryMenuRows(view, current.filter);
  current.cursor = Math.max(0, Math.min(rows.length - 1, current.cursor));
  const selected = new Set(view.selected);
  const press = (row: MenuRow) => {
    if (row.kind === "repository" && row.repositoryPath !== undefined) {
      actions.worktreeRepositories?.choose(toggleRepository(view, row.repositoryPath, !selected.has(row.repositoryPath)));
    } else if (row.kind === "select-all") {
      actions.worktreeRepositories?.choose(selectAllRepositories(view));
    } else if (row.kind === "select-none") {
      actions.worktreeRepositories?.choose([]);
    }
  };
  const selectAllDisabled = selected.size === view.choices.length;
  const selectNoneDisabled = view.chosen && selected.size === 0;
  const title = view.needsChoice ? "Choose the repositories this thread works on" : "Each gets its own worktree on the thread's branch";
  const names = new Map(view.choices.map((choice) => [choice.repositoryPath, choice] as const));
  const width = Math.max(40, Math.min(72, frame.rect.columns - 6));
  const height = Math.max(8, Math.min(frame.rect.rows - 2, rows.length + 6));
  Dialog.Root(
    frame,
    { id: "t3-worktree-repositories", label: "Repositories in the new worktree", title: "Repositories", open: true, onOpenChange: (open) => { if (!open) close(); } },
    (dialog) => {
      const rect = center(frame.rect, width, height);
      renderDialogBackdrop(frame, rect, "t3-worktree-repositories-backdrop", close, "Close repositories");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "Repositories");
        renderDialogCloseButton(frame, rect, "t3-worktree-repositories-close", close, styles);
        ModalShortcutTrap.Root(
          frame,
          {
            id: "t3-worktree-repositories-trap",
            onKey: (key) => {
              if (key.event === "release" || key.ctrl || key.alt) return false;
              const row = rows[current.cursor];
              if (key.name === "escape") {
                close();
                return true;
              }
              if (key.name === "down" || key.name === "tab") {
                current.cursor = Math.min(rows.length - 1, current.cursor + 1);
                return true;
              }
              if (key.name === "up") {
                current.cursor = Math.max(0, current.cursor - 1);
                return true;
              }
              if (key.name === "enter") {
                if (row === undefined) return true;
                if (row.kind === "filter" || row.kind === "base-branch") current.cursor = Math.min(rows.length - 1, current.cursor + 1);
                else if (!(row.kind === "select-all" && selectAllDisabled) && !(row.kind === "select-none" && selectNoneDisabled)) press(row);
                return true;
              }
              if (row?.kind === "filter") {
                if (key.name === "backspace") current.filter = current.filter.slice(0, -1);
                else if (typed(key)) current.filter += key.text;
                else return false;
                current.cursor = 0;
                return true;
              }
              if (row?.kind === "base-branch") {
                if (key.name === "backspace") actions.worktreeRepositories?.setBaseBranch(view.baseBranch.slice(0, -1));
                else if (typed(key)) actions.worktreeRepositories?.setBaseBranch(view.baseBranch + key.text);
                else return false;
                return true;
              }
              if (typed(key) && key.text === " " && row?.kind === "repository") {
                press(row);
                return true;
              }
              return false;
            },
          },
          (trap) => ModalShortcutTrap.Trap(trap, { x: rect.x, y: rect.y, columns: 0, rows: 0 }),
        );
        const content = { x: rect.x + 2, y: rect.y + 1, columns: rect.columns - 4, rows: rect.rows - 2 };
        text(frame, content.x, content.y, truncate(title, content.columns), styles.surfaces.modal.muted, content);
        const list = { x: content.x, y: content.y + 1, columns: content.columns, rows: content.rows - 1 };
        // Keep the cursor row in view.
        const first = Math.max(0, Math.min(current.cursor - list.rows + 1, Math.max(0, rows.length - list.rows)));
        for (const [offset, row] of rows.slice(first, first + list.rows).entries()) {
          const index = first + offset;
          const area = { x: list.x, y: list.y + offset, columns: list.columns, rows: 1 };
          const highlighted = index === current.cursor;
          if (highlighted) paint(frame, area, styles.popoverSelected);
          let label: string;
          let disabled = false;
          if (row.kind === "filter") label = `Filter repositories: ${current.filter}${highlighted ? "▏" : ""}`;
          else if (row.kind === "base-branch") label = `Start from this branch where a repository has it: ${view.baseBranch === "" ? "(each repository's default branch)" : view.baseBranch}${highlighted ? "▏" : ""}`;
          else if (row.kind === "select-all") {
            label = "Select all";
            disabled = selectAllDisabled;
          } else if (row.kind === "select-none") {
            label = "Select none";
            disabled = selectNoneDisabled;
          } else {
            const choice = names.get(row.repositoryPath ?? "");
            const detail = choice?.relativePath !== undefined && choice.relativePath !== choice.name ? `  ${choice.relativePath}` : "";
            label = `[${selected.has(row.repositoryPath ?? "") ? "x" : " "}] ${choice?.name ?? row.repositoryPath}${detail}`;
          }
          text(frame, area.x, area.y, truncate(label, area.columns), disabled ? styles.surfaces.modal.muted : highlighted ? styles.popoverSelected : styles.surfaces.modal.text, area);
          ThreadFeedHitArea.Root(
            frame,
            {
              id: `t3-worktree-repositories-row-${index}`,
              label,
              onPress: () => {
                current.cursor = index;
                if (!disabled) press(row);
                frame.redraw();
              },
            },
            (hit) => ThreadFeedHitArea.Area(hit, area),
          );
        }
        if (rows.filter((row) => row.kind === "repository").length === 0) {
          text(frame, list.x + 2, list.y + 1, "No repositories match", styles.surfaces.modal.muted, list);
        }
      });
    },
  );
}
