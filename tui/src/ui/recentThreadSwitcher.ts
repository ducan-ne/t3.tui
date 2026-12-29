/**
 * Web's `RecentThreadSwitcher` (apps/web/src/components/recentThreads/RecentThreadSwitcher.tsx) as a modal:
 * the threads of this run's visits, most recent first, topped up to ten by recent use. With a Ctrl chord a tap
 * switches and a hold shows the list: Tab and the two commands move, releasing Ctrl or Enter opens the row, Esc
 * cancels. A terminal only says Ctrl is held when it reports key releases (kitty's keyboard protocol); in others
 * every press switches at once, as web's does for a binding without Ctrl. The rules live in state/recentThreads.ts.
 */
import { center, Dialog, type Frame, type Key, text, truncate, widthOf } from "tui";
import { mSource } from "gt-i18n";

import {
  openSwitcher,
  recentDraftIdOf,
  recentDraftKey,
  recentThreadList,
  switcherKeyEvent,
  updateSwitcher,
  type SwitcherEvent,
  type SwitcherOpen,
  type SwitcherResult,
} from "../state/recentThreads.ts";
import { draftHasUserContent, draftPreview } from "../state/sidebarDrafts.ts";
import { resolveTuiKeybindingCommand } from "../platform/keybindings.ts";
import { shortcuts } from "../platform/shortcutDispatcher.ts";
import { shortcutEventFromTuiKey } from "../composer/keybindings.ts";
import { T3Providers, T3Shared, T3State, type EnvironmentId, type ThreadId } from "../t3-bridge/index.ts";
import { paintOpaqueDialogSurface, renderDialogBackdrop, renderModalPressButton } from "./dialogChrome.ts";
import { resolveSidebarThreadStatus } from "./sidebar.ts";
import type { T3Styles } from "./theme.ts";
import type { T3AppRenderOptions, ThreadSummary, TuiAppActions, TuiAppState } from "./types.ts";

interface SwitcherRow {
  readonly title: string;
  readonly meta: string;
  readonly detail: string;
  readonly open: () => void;
}

interface SwitcherView {
  readonly modal: object;
  open: SwitcherOpen | null;
  readonly rows: ReadonlyMap<string, SwitcherRow>;
  /** The pending look for Ctrl's release. */
  releaseCheck?: ReturnType<typeof setTimeout>;
  /** Set once the switcher closes, so a redraw before the state catches up does not act twice. */
  done: boolean;
}

const views = new WeakMap<Frame, SwitcherView>();
const RELEASE_CHECK_MS = 40;

const STATUS_LABELS: Readonly<Record<string, string>> = { approval: "Approval", input: "Input", working: "Working", failed: "Failed" };

const movedKeyOf = (environmentId: string, threadId: string) =>
  T3State.EntitiesState.threadKey(T3State.EnvironmentScope.scopeThreadRef(environmentId as EnvironmentId, threadId as ThreadId));

/** The list and its rows as of the moment the switcher opened. */
function buildSwitcher(state: TuiAppState, actions: TuiAppActions, options: T3AppRenderOptions, backwards: boolean): Omit<SwitcherView, "modal" | "done"> {
  const rows = new Map<string, SwitcherRow>();
  const shells = state.rawThreadShells ?? [];
  const moved = T3State.ThreadsState.movedThreadCopyKeys(shells);
  const projectTitle = (projectId: string, environmentId: string) =>
    state.projects.find((project) => project.id === projectId && project.environmentId === environmentId)?.title;
  const environmentLabel = (environmentId: string) =>
    (state.environments?.length ?? 0) > 1 ? state.environments?.find((environment) => environment.environmentId === environmentId)?.label : undefined;
  const meta = (projectId: string, environmentId: string) =>
    [projectTitle(projectId, environmentId), environmentLabel(environmentId)].filter(Boolean).join(" · ");
  const threads: readonly ThreadSummary[] = state.threads.filter(
    (thread) => thread.archived !== true && !moved.has(movedKeyOf(thread.environmentId, thread.id)),
  );
  const current = state.activeDraft != null ? recentDraftKey(state.activeDraft.draftId) : state.activeThreadId;
  const now = Date.now();
  for (const thread of threads) {
    const status = STATUS_LABELS[resolveSidebarThreadStatus(thread)];
    rows.set(thread.id, {
      title: thread.title,
      meta: meta(thread.projectId, thread.environmentId),
      detail: status ?? (thread.id === current ? "Current" : T3Providers.RelativeTime.formatRelativeTimeLabel(thread.updatedAt, mSource, now)),
      open: () => actions.selectThread(thread.id),
    });
  }
  // A draft is listed once visited and while it holds something the user wrote.
  const drafts = options.sidebarDrafts?.source(state);
  const visits = state.threadVisits ?? [];
  for (const session of drafts?.sessions ?? []) {
    const draftId = String(session.draftId);
    const composer = { text: drafts!.textOf(draftId), attachmentCount: drafts!.attachmentCountOf(draftId) };
    if (!visits.includes(recentDraftKey(draftId)) || !draftHasUserContent(composer)) continue;
    const view = drafts!.viewOf(session);
    rows.set(recentDraftKey(draftId), {
      title: draftPreview(composer),
      meta: meta(view.projectId, view.environmentId),
      detail: "Unsent draft",
      open: () => actions.setActiveDraft?.(view),
    });
  }
  const fill = threads.map((thread) => {
    const shell = shells.find((candidate) => candidate.id === thread.id && candidate.environmentId === thread.environmentId);
    return {
      key: thread.id,
      recentUse: shell === undefined ? 0 : T3Shared.PaletteSearch.threadRecentUse(T3State.ThreadSearchState.threadSearchRecency(shell)),
    };
  });
  const { keys, ownCount } = recentThreadList(visits, new Set(rows.keys()), fill);
  // The first row is covered unless the app is on its thread.
  const covered = keys[0] !== current || (state.activeView ?? "threads") !== "threads";
  return { open: openSwitcher(keys, { backwards, covered, ownCount }).state, rows };
}

export function renderRecentThreadSwitcher(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions,
): void {
  if (state.modal.kind !== "recent-threads") return;
  let view = views.get(frame);
  if (view === undefined || view.modal !== state.modal) {
    view = { modal: state.modal, done: false, ...buildSwitcher(state, actions, options, state.modal.backwards) };
    views.set(frame, view);
  }
  const current = view;
  const close = (switchTo: string | null) => {
    if (current.done) return;
    current.done = true;
    actions.setModal({ kind: "none" });
    const row = switchTo === null ? undefined : current.rows.get(switchTo);
    if (row === undefined) return;
    actions.setActiveView?.("threads");
    row.open();
  };
  const apply = (result: SwitcherResult) => {
    if (result.state === null) close(result.switchTo);
    else {
      current.open = result.state;
      frame.redraw();
    }
  };
  const dispatch = (event: SwitcherEvent) => {
    if (current.open !== null && !current.done) apply(updateSwitcher(current.open, event));
  };
  const open = current.open;
  // Nothing to switch to, or Ctrl is not held: a tap switches without showing the list.
  if (open === null) return void queueMicrotask(() => close(null));
  if (!frame.held("ctrl")) return void queueMicrotask(() => dispatch({ type: "commit" }));
  // A key release reaches no handler and draws nothing, so the open list looks for it.
  clearTimeout(current.releaseCheck);
  current.releaseCheck = setTimeout(() => {
    if (!current.done) frame.redraw();
  }, RELEASE_CHECK_MS);
  current.releaseCheck.unref?.();

  const onKey = (key: Key) => {
    if (key.event === "release") return false;
    const command = resolveTuiKeybindingCommand(key, state.resolvedKeybindings, undefined,
      (candidate) => candidate === "thread.recent.next" || candidate === "thread.recent.previous");
    const event = switcherKeyEvent(
      { key: shortcutEventFromTuiKey(key).key, ctrlKey: key.ctrl, shiftKey: key.shift },
      command as Parameters<typeof switcherKeyEvent>[1],
    );
    if (event !== null) dispatch(event);
    return true;
  };
  // Every key is the list's while it is open (web's `releaseKeys` capture scope).
  shortcuts.registerDrawn(frame, {}, { capture: true, onKeyDown: onKey });

  const width = Math.min(72, Math.max(40, frame.rect.columns - 4));
  const height = open.order.length + 4;
  Dialog.Root(
    frame,
    {
      id: "t3-recent-threads",
      label: "Recent threads",
      title: "Recent threads",
      open: true,
      onOpenChange: (isOpen) => {
        if (!isOpen) close(null);
      },
    },
    (dialog) => {
      const rect = center(frame.rect, width, height);
      renderDialogBackdrop(frame, rect, "t3-recent-threads-backdrop", () => close(null), "Cancel switching threads");
      Dialog.Content(dialog, rect, () => {
        paintOpaqueDialogSurface(frame, rect, styles, "Recent threads");
        const columns = rect.columns - 4;
        for (const [index, key] of open.order.entries()) {
          const row = current.rows.get(key);
          if (row === undefined) continue;
          const detail = index === 0 && !open.covered && row.detail !== "Unsent draft" && !Object.values(STATUS_LABELS).includes(row.detail) ? "Current" : row.detail;
          const left = `${index === open.highlight ? "›" : " "} ${row.title}${row.meta === "" ? "" : ` · ${row.meta}`}`;
          const room = Math.max(1, columns - widthOf(detail) - 1);
          const clipped = truncate(left, room);
          renderModalPressButton(
            frame,
            { x: rect.x + 2, y: rect.y + 1 + index, columns, rows: 1 },
            `t3-recent-threads-row-${index}`,
            `${clipped}${" ".repeat(Math.max(1, columns - widthOf(clipped) - widthOf(detail)))}${detail}`,
            () => dispatch({ type: "choose", index }),
            index === open.highlight ? styles.surfaces.modal.accent : styles.surfaces.modal.text,
          );
        }
        text(frame, rect.x + 2, rect.y + rect.rows - 2, "Release Ctrl to open · Esc Cancel", styles.surfaces.modal.muted, rect);
      });
    },
  );
}
