/**
 * Settings › Archive as web's `ArchivedThreadsPanel` (apps/web/src/components/settings/ArchivedThreadsPanel.tsx)
 * runs it: the archived threads of the settings scope grouped by project, and each thread's Unarchive and
 * Delete (`useThreadActions`' `unarchiveThread` / `confirmAndDeleteThread`). The panel's grouping is inline in
 * a React component, so `archivedThreadGroups` ports it and `tui/test/state/archivedThreads.test.ts` checks each
 * rule with the web line it mirrors.
 */
import * as Cause from "effect/Cause";
import type { AsyncResult } from "effect/reactivity";

import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
  T3Shared,
  T3State,
  type AuthSessionState,
  type EnvironmentId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { settingsScopeEnvironmentLabels, type ResolvedSettingsScope, type SettingsScopeGroup, type SettingsScopeMenuEnvironment } from "./scopedSettings.ts";
import { sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";

const { makeArchivedThreadsEnvironmentKey } = T3State.ThreadsState;
const { presentThreadShell } = T3State.ModelsState;
const { threadSearchSubject } = T3State.ThreadSearchState;
const { foldSearchQuery, projectSearchPathTerm, scoreThreadSearch } = T3Shared.PaletteSearch;
const { foldSearchText } = T3Shared.PathShared;
const { scopedThreadKey, scopeThreadRef } = T3State.EnvironmentScope;

export type ArchivedSnapshotEntry = T3State.ThreadsState.ArchivedSnapshotEntry;
export type ArchivedThreadSnapshotsState = T3State.ThreadsState.ArchivedThreadSnapshotsState;

export interface ArchivedThreadRow extends T3State.ModelsState.EnvironmentThreadShell {
  readonly environmentLabel: string;
  /** What the page's search matches besides the thread: its project's title and folder. */
  readonly projectTitle: string;
  readonly projectSearchPath: string;
}

export interface ArchivedThreadGroup {
  readonly key: string;
  readonly title: string;
  /** The rows before this group's first, as web's `firstRow`. */
  readonly firstRow: number;
  readonly threads: readonly ArchivedThreadRow[];
}

export interface ArchivedThreadGroups {
  readonly groups: readonly ArchivedThreadGroup[];
  readonly hasMultipleEnvironments: boolean;
}

/** The page's grouping (web `ArchivedThreadsPanel`, the `archivedGroups` block). */
export function archivedThreadGroups(input: {
  readonly snapshots: readonly ArchivedSnapshotEntry[];
  readonly scope: Pick<ResolvedSettingsScope, "kind" | "members">;
  readonly projectGroups: readonly Pick<SettingsScopeGroup, "projectKey" | "displayName" | "memberProjects">[];
  readonly environments: readonly SettingsScopeMenuEnvironment[];
}): ArchivedThreadGroups {
  const { snapshots, scope, projectGroups, environments } = input;
  const selectedProjectKeys =
    scope.kind === "project" || scope.kind === "checkout"
      ? new Set<string>(scope.members.map((member) => `${member.environmentId}:${member.id}`))
      : null;
  const projectsByEnvironmentAndId = new Map(
    snapshots.flatMap(({ environmentId, snapshot }) =>
      snapshot.projects
        .filter((project) => selectedProjectKeys === null || selectedProjectKeys.has(`${environmentId}:${project.id}`))
        .map((project) => [`${environmentId}:${project.id}`, { ...project, environmentId }] as const),
    ),
  );
  const environmentLabels = new Map(
    environments.map((environment) => {
      const { primary, secondary } = settingsScopeEnvironmentLabels(environment, environments);
      return [environment.environmentId, secondary ? `${primary} (${secondary})` : primary];
    }),
  );
  const threads: ArchivedThreadRow[] = snapshots.flatMap(({ environmentId, snapshot }) =>
    snapshot.threads.flatMap((thread) => {
      const project = projectsByEnvironmentAndId.get(`${environmentId}:${thread.projectId}`);
      if (!project) return [];
      return [
        {
          ...presentThreadShell(environmentId, thread),
          environmentLabel: environmentLabels.get(environmentId) ?? environmentId,
          projectTitle: project.title,
          projectSearchPath: projectSearchPathTerm(project.workspaceRoot),
        },
      ];
    }),
  );
  const hasMultipleEnvironments = new Set(threads.map((thread) => thread.environmentId)).size > 1;
  const logicalGroupsByProjectKey = new Map<string, (typeof projectGroups)[number]>(
    projectGroups.flatMap((group) =>
      group.memberProjects.map((member) => [`${member.environmentId}:${member.id}`, group] as const),
    ),
  );

  const groups = new Map<string, { title: string; threads: ArchivedThreadRow[] }>();
  for (const project of projectsByEnvironmentAndId.values()) {
    const projectThreads = threads.filter(
      (thread) => thread.projectId === project.id && thread.environmentId === project.environmentId,
    );
    if (projectThreads.length === 0) continue;
    const physicalProjectKey: string = `${project.environmentId}:${project.id}`;
    const logicalGroup = hasMultipleEnvironments ? logicalGroupsByProjectKey.get(physicalProjectKey) : undefined;
    const groupKey = logicalGroup?.projectKey ?? physicalProjectKey;
    const group = groups.get(groupKey);
    if (group) group.threads.push(...projectThreads);
    else groups.set(groupKey, { title: logicalGroup?.displayName ?? project.title, threads: projectThreads });
  }
  const sortedGroups: ArchivedThreadGroup[] = [];
  let firstRow = 0;
  for (const [key, group] of groups) {
    sortedGroups.push({
      key,
      title: group.title,
      firstRow,
      threads: group.threads.toSorted((left, right) => {
        const leftKey = left.archivedAt ?? left.createdAt;
        const rightKey = right.archivedAt ?? right.createdAt;
        return rightKey.localeCompare(leftKey) || right.id.localeCompare(left.id);
      }),
    });
    firstRow += group.threads.length;
  }
  return { groups: sortedGroups, hasMultipleEnvironments };
}

/** The groups the page's search keeps (web `filteredGroups`), in archive order. */
export function filterArchivedThreadGroups(
  { groups, hasMultipleEnvironments }: ArchivedThreadGroups,
  searchQuery: string,
): readonly ArchivedThreadGroup[] {
  const query = foldSearchText(searchQuery.trim());
  const foldedQuery = foldSearchQuery(searchQuery);
  const matches = (text: string) => foldSearchText(text).includes(query);
  const filtered: ArchivedThreadGroup[] = [];
  let firstRow = 0;
  for (const group of groups) {
    let threads = group.threads;
    if (query && !matches(group.title)) {
      // As in rankSearchItems, only try typos without a strong match.
      for (const typos of [false, true]) {
        let strong = false;
        const found: ArchivedThreadRow[] = [];
        for (const thread of group.threads) {
          if (
            matches(thread.projectTitle) ||
            matches(thread.projectSearchPath) ||
            (hasMultipleEnvironments && matches(thread.environmentLabel))
          ) {
            strong = true;
            found.push(thread);
            continue;
          }
          if (!foldedQuery) continue;
          const match = scoreThreadSearch(
            foldedQuery,
            threadSearchSubject(thread, group.title, hasMultipleEnvironments ? thread.environmentLabel : undefined),
            0,
            { typos, picks: false },
          );
          if (match?.strong) strong = true;
          if (match) found.push(thread);
        }
        threads = found;
        if (strong || !foldedQuery) break;
      }
    }
    if (threads.length === 0) continue;
    filtered.push({ ...group, threads, firstRow });
    firstRow += threads.length;
  }
  return filtered;
}

/** What the page shows, published into `TuiAppState.archivedThreads`. */
export interface ArchivedThreadsView {
  /** The key of the scope the snapshots belong to; null while the page is not shown. */
  readonly environmentKey: string | null;
  readonly snapshots: readonly ArchivedSnapshotEntry[];
  readonly error: string | null;
  readonly isLoading: boolean;
  /** Keys (`environmentId:threadId`) of the threads an action runs on; their rows are read-only. */
  readonly pending: readonly string[];
}

export const IDLE_ARCHIVED_THREADS: ArchivedThreadsView = {
  environmentKey: null,
  snapshots: [],
  error: null,
  isLoading: false,
  pending: [],
};

/** The snapshots key of a scope, as web's `useArchivedThreadSnapshots`. */
export function archivedThreadsEnvironmentKey(environmentIds: readonly EnvironmentId[]): string {
  return makeArchivedThreadsEnvironmentKey(environmentIds);
}

export interface ConfirmRequest {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
  readonly destructive: boolean;
}

export interface ArchivedThreadsActions {
  /** Web's Unarchive button. */
  unarchive(environmentId: string, threadId: string): Promise<void>;
  /** Web's Delete button; `title` is the row's title the confirm names. */
  delete(environmentId: string, threadId: string, title: string): Promise<void>;
}

export interface ArchivedThreadsController {
  /** Shows the archived threads of these environments, or stops watching with null. */
  sync(environmentIds: readonly EnvironmentId[] | null): void;
  readonly actions: ArchivedThreadsActions;
  dispose(): void;
}

interface ThreadRequest {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly threadId: ThreadId };
}

export interface ArchivedThreadsDependencies {
  /** The snapshots atom of an environment key, observed until the returned function is called. */
  readonly watch: (environmentKey: string, onChange: (state: ArchivedThreadSnapshotsState) => void) => () => void;
  /** Refetches an environment's archived snapshot (web `refreshArchivedThreadsForEnvironment`). */
  readonly refresh: (environmentId: EnvironmentId) => void;
  /** `commands.unarchive`. */
  readonly unarchive: (request: ThreadRequest) => Promise<ProviderCommandResult<unknown>>;
  /** `commands.delete`. */
  readonly deleteThread: (request: ThreadRequest) => Promise<ProviderCommandResult<unknown>>;
  readonly readSessionState: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  /** The client setting `confirmThreadDelete`. */
  readonly confirmThreadDelete: () => boolean;
  /** Web's `localApi.dialogs.confirm`. */
  readonly confirm: (request: ConfirmRequest) => Promise<boolean>;
  readonly notify: (notice: SettingsNotice) => void;
  readonly publish: (view: ArchivedThreadsView) => void;
}

type ThreadAction = "unarchive" | "delete";

const FAILURE_TITLES: Readonly<Record<ThreadAction, string>> = {
  unarchive: "Failed to unarchive thread",
  delete: "Failed to delete thread",
};

export function createArchivedThreads(deps: ArchivedThreadsDependencies): ArchivedThreadsController {
  let environmentKey: string | null = null;
  let environmentIds: readonly EnvironmentId[] = [];
  let snapshots: ArchivedThreadSnapshotsState = { snapshots: [], error: null, isLoading: true };
  let unwatch: (() => void) | null = null;
  const pending = new Set<string>();

  const publish = () => {
    deps.publish(
      environmentKey === null
        ? IDLE_ARCHIVED_THREADS
        : { environmentKey, ...snapshots, pending: [...pending] },
    );
  };

  const refreshScope = () => {
    for (const environmentId of environmentIds) deps.refresh(environmentId);
  };

  const operateDenied = (environmentId: EnvironmentId, message: string): ProviderCommandResult<never> | null =>
    sessionHasScope(deps.readSessionState(environmentId), AuthOrchestrationOperateScope)
      ? null
      : {
          _tag: "Failure",
          cause: Cause.fail(new EnvironmentAuthorizationError({ requiredScope: AuthOrchestrationOperateScope, message })),
        };

  /** `useThreadActions.unarchiveThread`. */
  const unarchiveThread = async (environmentId: EnvironmentId, threadId: ThreadId): Promise<ProviderCommandResult<unknown>> => {
    const denied = operateDenied(environmentId, "This connection cannot change threads or projects.");
    if (denied) return denied;
    const result = await deps.unarchive({ environmentId, input: { threadId } });
    if (result._tag === "Success") deps.refresh(environmentId);
    return result;
  };

  /** `useThreadActions.confirmAndDeleteThread` for a thread that is not in the live shell, which every archived thread is. */
  const confirmAndDeleteThread = async (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    title: string,
  ): Promise<ProviderCommandResult<unknown>> => {
    const denied = operateDenied(environmentId, "This connection cannot change threads.");
    if (denied) return denied;
    if (deps.confirmThreadDelete()) {
      let confirmed: boolean;
      try {
        confirmed = await deps.confirm({
          title: "Delete thread",
          message: [`Delete thread "${title}"?`, "This permanently clears conversation history for this thread."].join("\n"),
          confirmLabel: "Delete",
          destructive: true,
        });
      } catch (error) {
        return { _tag: "Failure", cause: Cause.fail(error) };
      }
      if (!confirmed) return { _tag: "Success", value: undefined };
    }
    const result = await deps.deleteThread({ environmentId, input: { threadId } });
    if (result._tag === "Success") deps.refresh(environmentId);
    return result;
  };

  const reportFailure = (result: ProviderCommandResult<unknown>, title: string) => {
    if (result._tag !== "Failure" || result.interrupted === true || Cause.hasInterruptsOnly(result.cause)) return;
    const error = T3State.RuntimeState.squashAtomCommandFailure(result);
    deps.notify({
      level: "error",
      title,
      description: T3State.ClientErrors.thrownErrorMessage(error) ?? "An error occurred.",
    });
  };

  const handleThreadAction = async (action: ThreadAction, environmentId: string, threadId: string, title: string) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId as EnvironmentId, threadId as ThreadId));
    if (pending.has(key)) return;
    pending.add(key);
    publish();
    let result: ProviderCommandResult<unknown>;
    try {
      result =
        action === "unarchive"
          ? await unarchiveThread(environmentId as EnvironmentId, threadId as ThreadId)
          : await confirmAndDeleteThread(environmentId as EnvironmentId, threadId as ThreadId, title);
      if (result._tag === "Success") refreshScope();
    } catch (defect) {
      result = { _tag: "Failure", cause: Cause.die(defect) };
    } finally {
      pending.delete(key);
      publish();
    }
    reportFailure(result, FAILURE_TITLES[action]);
  };

  return {
    sync(next) {
      const nextKey = next === null ? null : archivedThreadsEnvironmentKey(next);
      if (nextKey === environmentKey) return;
      unwatch?.();
      unwatch = null;
      environmentKey = nextKey;
      environmentIds = next ?? [];
      snapshots = { snapshots: [], error: null, isLoading: true };
      publish();
      if (nextKey === null) return;
      unwatch = deps.watch(nextKey, (state) => {
        snapshots = state;
        publish();
      });
    },
    actions: {
      unarchive: (environmentId, threadId) => handleThreadAction("unarchive", environmentId, threadId, ""),
      delete: (environmentId, threadId, title) => handleThreadAction("delete", environmentId, threadId, title),
    },
    dispose() {
      unwatch?.();
      unwatch = null;
    },
  };
}
