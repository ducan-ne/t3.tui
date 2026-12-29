/**
 * What opening the app does.
 *
 * - `t3-tui --thread <id>` (a popped-out TUI, see `platform/threadPopout.ts`): opens that thread once it is listed.
 * - `t3-tui <dir>`: opens that folder's project on this computer's environment (`useOpenLocalWorkspace`, web's `t3 <dir>`
 *   activation), adding or unarchiving it first.
 * - otherwise: the index (`openIndex`, web's `routes/_chat.index.tsx` `IndexDraftLanding`), once a project that is not
 *   archived is listed, and only while the user has not opened anything yet. With no project the thread view shows the
 *   no-projects hero.
 *
 * Web's "Couldn't start a new thread / Try again" has no counterpart: a draft is client-only here and cannot fail.
 */
import { resolve } from "node:path";

import { T3State } from "../t3-bridge/index.ts";
import type { TuiAppActions, TuiAppState } from "../ui/types.ts";

const { getThreadSortTimestamp, toSortableTimestamp } = T3State.ThreadSortState;

type ProjectRow = T3State.ModelsState.EnvironmentProject;
type ThreadRow = T3State.ModelsState.EnvironmentThreadShell;

/**
 * The project the index opens a draft in (web's `pickHomeProject`): the most recent one whose machine is connected,
 * else the most recent of all.
 */
export function mostRecentProject(
  projects: readonly ProjectRow[],
  threads: readonly Pick<ThreadRow, "environmentId" | "projectId" | "archivedAt" | "updatedAt" | "createdAt" | "latestUserMessageAt">[],
  isConnected: (environmentId: ProjectRow["environmentId"]) => boolean = () => true,
): ProjectRow | null {
  const byProject = new Map<string, number>();
  for (const thread of threads) {
    if (thread.archivedAt != null) continue;
    const key = `${thread.environmentId}\u0000${thread.projectId}`;
    byProject.set(key, Math.max(byProject.get(key) ?? Number.NEGATIVE_INFINITY, getThreadSortTimestamp(thread as never, "updated_at")));
  }
  const timestampOf = (project: ProjectRow) =>
    byProject.get(`${project.environmentId}\u0000${project.id}`) ??
    toSortableTimestamp(project.updatedAt ?? project.createdAt) ??
    Number.NEGATIVE_INFINITY;
  const live = projects.filter((project) => project.archivedAt == null);
  const recent = live
      .map((project) => ({ project, timestamp: timestampOf(project) }))
      .sort((left, right) => {
        const byTimestamp = right.timestamp === left.timestamp ? 0 : right.timestamp > left.timestamp ? 1 : -1;
        return (
          byTimestamp ||
          left.project.title.localeCompare(right.project.title) ||
          left.project.environmentId.localeCompare(right.project.environmentId) ||
          left.project.id.localeCompare(right.project.id)
        );
      })
      .map(({ project }) => project);
  return recent.find((project) => isConnected(project.environmentId)) ?? recent[0] ?? null;
}

interface StartupStore {
  getState(): TuiAppState;
  subscribe(listener: () => void): () => void;
  readonly actions: Pick<TuiAppActions, "openLocalWorkspace" | "openIndex" | "selectThread">;
}

/** Runs the launch once its inputs exist, and stops listening. Returns what stops it early. */
export function runStartupLaunch(
  store: StartupStore,
  options: { readonly directory: string | null; readonly threadId: string | null; readonly cwd: string },
): () => void {
  let stop = () => {};
  let done = false;
  const finish = () => {
    done = true;
    stop();
  };
  const attempt = () => {
    if (done) return;
    const state = store.getState();
    if (options.threadId !== null) {
      // The user got somewhere first.
      if (state.activeThreadId !== null || state.activeDraft != null) return finish();
      if (!(state.rawThreadShells ?? []).some((thread) => thread.id === options.threadId)) return;
      finish();
      store.actions.selectThread(options.threadId);
      return;
    }
    if (options.directory !== null) {
      const primary = state.environments?.[0];
      if (primary === undefined || primary.phase !== "connected" || primary.serverConfig == null) return;
      finish();
      void store.actions.openLocalWorkspace?.(resolve(options.cwd, options.directory));
      return;
    }
    // The user got somewhere first: web does not replace the page they picked.
    if (state.activeThreadId !== null || state.activeDraft != null || state.modal.kind !== "none") {
      finish();
      return;
    }
    if (!(state.rawProjects ?? []).some((project) => project.archivedAt == null)) return;
    finish();
    store.actions.openIndex?.();
  };
  stop = store.subscribe(attempt);
  attempt();
  return finish;
}
