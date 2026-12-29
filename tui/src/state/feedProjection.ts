import { AsyncResult, Atom } from "effect/reactivity";

import {
  T3Shared,
  T3State,
  T3WorkLog,
  type EnvironmentId,
  type MessageId,
  type RunId,
  type ThreadId,
  type TurnItemId,
} from "../t3-bridge/index.ts";
import type { TuiAppState } from "../ui/types.ts";

export type ThreadFeedEntry = T3WorkLog.ThreadFeed.ThreadFeedEntry;
export type ThreadFeedLatestRun = T3WorkLog.ThreadFeed.ThreadFeedLatestRun;
export type ToolCallVisibility = NonNullable<
  NonNullable<TuiAppState["clientSettings"]>["toolCallVisibility"]
>;

export interface ThreadFeedExpansionState {
  readonly expandedRunIds: ReadonlySet<RunId>;
  readonly expandedWorkGroupIds: ReadonlySet<string>;
  /** Tool calls (activity ids) whose inline inspector is open. */
  readonly expandedWorkEntryIds: ReadonlySet<string>;
  /** Tall user messages shown in full instead of the 12-row preview. */
  readonly expandedUserMessageIds: ReadonlySet<string>;
  /** Plan cards (`plan:<id>`), subagent groups (`subagents:<id>`) and folded automation prompts (`automation:<id>`). */
  readonly expandedDisclosureIds: ReadonlySet<string>;
  readonly revealedMessageId: MessageId | null;
}

export interface CommandOutputTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
}

export type CommandOutputResolver = (
  target: CommandOutputTarget,
) => T3State.CommandOutputState.CommandOutputView | undefined;

export type ThreadStructureRuntime = ReturnType<
  typeof T3State.ThreadExecutionState.deriveThreadStructureRuntime
>;

export interface ThreadFeedProjection {
  readonly feed: readonly ThreadFeedEntry[];
  readonly entries: readonly ThreadFeedEntry[];
  readonly latestRun: ThreadFeedLatestRun | null;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive: boolean;
  readonly expansion: ThreadFeedExpansionState;
  readonly toolCallVisibility: ToolCallVisibility;
  readonly compactionLabels: ReadonlyMap<string, { readonly title: string; readonly compacting: string }>;
  readonly usageLimitNoticeRows: T3State.ThreadExecutionState.UsageLimitNoticeRows | null;
  readonly runtime: ThreadStructureRuntime;
  readonly queueWorkflow: T3State.ThreadWorkflowsState.ThreadQueueWorkflowState | null;
  readonly runStop: T3State.ThreadExecutionState.RunStopPresentation | null;
  readonly turnSubagents: T3State.ThreadSubagentsState.ThreadTurnSubagents | null;
  readonly subagentPill: T3State.ThreadSubagentsState.SubagentPillSegment | null;
  readonly pendingBackgroundWork: T3State.ThreadExecutionState.PendingBackgroundWorkPresentation | null;
  readonly contextWindow: T3State.ContextWindowState.ContextWindowSnapshot | null;
}

const feedCaches = new Map<string, T3WorkLog.ThreadFeed.ThreadFeedCache>();
export interface MutableThreadFeedExpansionState {
  /** Which finished runs are open, as client-runtime tracks them: an interrupted run opens its own. */
  runFolds: T3WorkLog.RunFolds.RunFolds;
  /** The latest run as last drawn, to tell an interruption or a new run. */
  latestRun: ThreadFeedLatestRun | null;
  readonly expandedRunIds: ReadonlySet<RunId>;
  readonly expandedWorkGroupIds: Set<string>;
  readonly expandedWorkEntryIds: Set<string>;
  readonly expandedUserMessageIds: Set<string>;
  readonly expandedDisclosureIds: Set<string>;
  revealedMessageId: MessageId | null;
}

const expansionStates = new Map<string, MutableThreadFeedExpansionState>();
/** Counts expansion toggles, which mutate the sets in place, so a memoized projection can tell it is stale. */
let expansionVersion = 0;
let commandOutputResolver: CommandOutputResolver | null = null;

function stateKey(state: Pick<TuiAppState, "activeThreadId">): string {
  return state.activeThreadId ?? "__no-thread__";
}

export function threadFeedCacheForThread(threadKey: string): T3WorkLog.ThreadFeed.ThreadFeedCache {
  let cache = feedCaches.get(threadKey);
  if (!cache) {
    cache = T3WorkLog.ThreadFeed.createThreadFeedCache();
    feedCaches.set(threadKey, cache);
  }
  return cache;
}

function threadFeedExpansionForThread(threadKey: string): MutableThreadFeedExpansionState {
  let state = expansionStates.get(threadKey);
  if (!state) {
    state = {
      runFolds: T3WorkLog.RunFolds.INITIAL_RUN_FOLDS,
      latestRun: null,
      get expandedRunIds() {
        return this.runFolds.expandedRunIds;
      },
      expandedWorkGroupIds: new Set<string>(),
      expandedWorkEntryIds: new Set<string>(),
      expandedUserMessageIds: new Set<string>(),
      expandedDisclosureIds: new Set<string>(),
      revealedMessageId: null,
    };
    expansionStates.set(threadKey, state);
  }
  return state;
}

export function toggleThreadFeedRunFold(threadKey: string, runId: RunId): void {
  expansionVersion += 1;
  const state = threadFeedExpansionForThread(threadKey);
  state.runFolds = T3WorkLog.RunFolds.toggleRunFold(state.runFolds, runId);
}

const failedRunWork = new Set<string>();

/** Whether loading an open run fold's work failed, so it offers a retry. */
export function threadFeedRunWorkFailed(threadKey: string, runId: RunId): boolean {
  return failedRunWork.has(`${threadKey}\0${runId}`);
}

export function setThreadFeedRunWorkFailed(threadKey: string, runId: RunId, failed: boolean): void {
  if (failed) failedRunWork.add(`${threadKey}\0${runId}`);
  else failedRunWork.delete(`${threadKey}\0${runId}`);
}

export function isThreadFeedRunExpanded(threadKey: string, runId: RunId): boolean {
  return threadFeedExpansionForThread(threadKey).expandedRunIds.has(runId);
}

export function toggleThreadFeedWorkGroup(threadKey: string, groupId: string): void {
  expansionVersion += 1;
  const state = threadFeedExpansionForThread(threadKey);
  if (state.expandedWorkGroupIds.has(groupId)) state.expandedWorkGroupIds.delete(groupId);
  else state.expandedWorkGroupIds.add(groupId);
}

function toggleMember(set: Set<string>, id: string): void {
  expansionVersion += 1;
  if (set.has(id)) set.delete(id);
  else set.add(id);
}

export function toggleThreadFeedWorkEntry(threadKey: string, workEntryId: string): void {
  toggleMember(threadFeedExpansionForThread(threadKey).expandedWorkEntryIds, workEntryId);
}

export function toggleThreadFeedUserMessage(threadKey: string, messageId: string): void {
  toggleMember(threadFeedExpansionForThread(threadKey).expandedUserMessageIds, messageId);
}

/** `disclosureId` is `plan:<id>`, `subagents:<id>` or `automation:<id>`. */
export function toggleThreadFeedDisclosure(threadKey: string, disclosureId: string): void {
  toggleMember(threadFeedExpansionForThread(threadKey).expandedDisclosureIds, disclosureId);
}

export function registerThreadFeedCommandOutputResolver(resolver: CommandOutputResolver | null): void {
  commandOutputResolver = resolver;
}

export function resolveThreadFeedCommandOutput(
  target: CommandOutputTarget,
): T3State.CommandOutputState.CommandOutputView | undefined {
  return commandOutputResolver?.(target);
}

export function createOrchestrationCommandOutputResolver(input: {
  readonly registry: {
    get<A>(atom: Atom.Atom<A>): A;
  };
  readonly orchestration: {
    readonly v2: {
      readonly commandOutput: (target: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly threadId: ThreadId; readonly itemId: TurnItemId };
      }) => Atom.Atom<AsyncResult.AsyncResult<T3State.CommandOutputState.CommandOutputView, unknown>>;
    };
  };
}): CommandOutputResolver {
  return (target) =>
    AsyncResult.getOrElse(
      input.registry.get(
        input.orchestration.v2.commandOutput({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, itemId: target.itemId },
        }),
      ),
      () => undefined,
    );
}

function asIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return Number.isFinite(Date.parse(value)) ? value : null;
  if (value instanceof Date) return value.toISOString();
  try {
    return (value as { toISOString(): string }).toISOString();
  } catch {
    return null;
  }
}

function latestProjectionRun(
  projection: NonNullable<TuiAppState["activeThreadProjection"]>,
): NonNullable<TuiAppState["activeThreadProjection"]>["runs"][number] | null {
  const activeStatuses = new Set(["preparing", "starting", "running", "waiting"]);
  return projection.runs.reduce<(typeof projection.runs)[number] | null>(
    (latest, run) =>
      activeStatuses.has(run.status) && (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  ) ?? projection.runs.reduce<(typeof projection.runs)[number] | null>(
    (latest, run) =>
      run.status !== "queued" && (latest === null || run.ordinal > latest.ordinal) ? run : latest,
    null,
  );
}

function latestRunFromProjection(
  projection: NonNullable<TuiAppState["activeThreadProjection"]>,
): ThreadFeedLatestRun | null {
  const structured = T3State.ThreadExecutionState.deriveThreadActivityRun(projection);
  if (structured !== null) return structured;
  const run = latestProjectionRun(projection);
  if (run === null) return null;
  return {
    runId: run.id,
    status: run.status,
    startedAt: asIso(run.startedAt),
    completedAt: asIso(run.completedAt),
  };
}

function activeWorkStartedAt(
  projection: NonNullable<TuiAppState["activeThreadProjection"]> | null,
  latestRun: ThreadFeedLatestRun | null,
  runtime: ThreadStructureRuntime,
): string | null {
  if (projection === null) return null;
  if (runtime?.activityStartedAt != null && Number.isFinite(Date.parse(runtime.activityStartedAt))) {
    return runtime.activityStartedAt;
  }
  if (
    latestRun?.completedAt === null &&
    latestRun.runId === runtime?.activeRunId &&
    latestRun.startedAt !== null
  ) {
    return latestRun.startedAt;
  }
  return null;
}

function visibilityFromSettings(settings: TuiAppState["clientSettings"]): ToolCallVisibility {
  return settings?.toolCallVisibility ?? "showAll";
}

function pendingBackgroundTasks(
  projection: NonNullable<TuiAppState["activeThreadProjection"]> | null,
) {
  if (projection === null) return [];
  const direct = (projection as { readonly pendingBackgroundTasks?: readonly unknown[] })
    .pendingBackgroundTasks;
  if (Array.isArray(direct)) return direct as never[];
  return projection.providerThreads.flatMap(
    (thread) => (thread as { readonly pendingBackgroundTasks?: never[] }).pendingBackgroundTasks ?? [],
  );
}

function deriveBuildInput(
  state: TuiAppState,
): {
  rows: readonly unknown[];
  notice: T3State.ThreadExecutionState.UsageLimitNoticeRows | null;
} {
  const projection = state.activeThreadProjection;
  if (!projection) return { rows: [], notice: null };
  const notice = T3State.ThreadExecutionState.deriveUsageLimitNoticeRows(projection);
  const rows = T3State.ThreadExecutionState.withoutUsageLimitNoticeRows(
    projection.visibleTurnItems,
    notice,
  );
  return { rows, notice };
}

interface ProjectionInputs {
  readonly threadKey: string;
  readonly expansionVersion: number;
  readonly activeThreadProjection: TuiAppState["activeThreadProjection"];
  readonly feedEntries: TuiAppState["feedEntries"];
  readonly toolCallVisibility: ToolCallVisibility;
  readonly foldBackgroundUpdates: boolean;
  readonly hasEarlierHistory: boolean;
  readonly windowsHost: boolean;
  readonly activeTurnSubagents: TuiAppState["activeTurnSubagents"];
  readonly activeContextWindow: TuiAppState["activeContextWindow"];
  readonly activeQueueWorkflow: TuiAppState["activeQueueWorkflow"];
  readonly activeRunStop: TuiAppState["activeRunStop"];
}

let lastProjection: { readonly inputs: ProjectionInputs; readonly projection: ThreadFeedProjection } | null = null;

/**
 * Every frame asks for the projection, and deriving it walks the whole feed, so the last one is reused until something
 * it reads changes.
 */
export function deriveThreadFeedProjection(state: TuiAppState): ThreadFeedProjection {
  const inputs: ProjectionInputs = {
    threadKey: stateKey(state),
    expansionVersion,
    activeThreadProjection: state.activeThreadProjection,
    feedEntries: state.feedEntries,
    toolCallVisibility: visibilityFromSettings(state.clientSettings),
    foldBackgroundUpdates: state.clientSettings?.foldBackgroundUpdates === true,
    hasEarlierHistory: state.hasEarlierHistory === true,
    windowsHost: isWindowsHost(state),
    activeTurnSubagents: state.activeTurnSubagents,
    activeContextWindow: state.activeContextWindow,
    activeQueueWorkflow: state.activeQueueWorkflow,
    activeRunStop: state.activeRunStop,
  };
  if (
    lastProjection !== null &&
    (Object.keys(inputs) as (keyof ProjectionInputs)[]).every((name) => Object.is(inputs[name], lastProjection!.inputs[name]))
  ) {
    return lastProjection.projection;
  }
  const projection = deriveUncachedThreadFeedProjection(state);
  lastProjection = { inputs, projection };
  return projection;
}

const isWindowsHost = (state: TuiAppState) => state.serverConfig?.environment?.platform?.os === "windows";

function deriveUncachedThreadFeedProjection(state: TuiAppState): ThreadFeedProjection {
  const key = stateKey(state);
  const cache = threadFeedCacheForThread(key);
  const expansion = threadFeedExpansionForThread(key);
  const projection = state.activeThreadProjection ?? null;
  const { rows, notice } = deriveBuildInput(state);
  const builtFeed =
    projection !== null && rows.length > 0
      ? T3WorkLog.ThreadFeed.buildThreadFeed(rows as never, {
          attempts: projection.attempts,
          nodes: projection.nodes,
          cache,
        })
      : (state.feedEntries ?? []);
  const feed = builtFeed.length > 0 ? builtFeed : (state.feedEntries ?? []);
  const latestRun = projection === null ? null : latestRunFromProjection(projection);
  const runtime = projection === null ? null : T3State.ThreadExecutionState.deriveThreadStructureRuntime(projection);
  const runlessStartedAt = projection === null ? null : T3State.ThreadExecutionState.deriveRunlessWorkStartedAt(projection);
  const workStartedAt = activeWorkStartedAt(projection, latestRun, runtime) ?? runlessStartedAt;
  const toolCallVisibility = visibilityFromSettings(state.clientSettings);
  if (latestRun !== null) {
    const previous = expansion.latestRun;
    if (previous !== null) {
      expansion.runFolds = T3WorkLog.RunFolds.runFoldsAfterLatestRunChange(expansion.runFolds, previous as never, latestRun as never);
    }
    expansion.latestRun = latestRun;
  }
  // The finished run the loaded history starts inside, whose start no loaded row tells.
  const cutOffRun =
    projection !== null && state.hasEarlierHistory === true
      ? T3State.ThreadHistoryMergeState.cutOffRun(projection.visibleTurnItems.find((row) => row.item.runId !== null)?.item, projection.runs)
      : undefined;
  const entries = T3WorkLog.ThreadFeed.deriveThreadFeedPresentation(
    feed,
    latestRun,
    expansion.expandedRunIds,
    expansion.expandedWorkGroupIds,
    workStartedAt,
    runlessStartedAt !== null,
    cache,
    {
      toolCallVisibility,
      foldBackgroundUpdates: state.clientSettings?.foldBackgroundUpdates === true,
      windowsHost: isWindowsHost(state),
      cutOffRun,
      revealedMessageId: expansion.revealedMessageId,
    },
  );
  const turnSubagents =
    state.activeTurnSubagents ??
    (projection === null ? null : T3State.ThreadSubagentsState.deriveThreadTurnSubagents(projection));
  const activeProviderThread = projection?.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const liveUsage = projection
    ? T3State.ContextWindowState.latestProviderTurnTokenUsage(
        projection.providerTurns,
        projection,
        activeProviderThread,
      )
    : null;
  const contextWindow =
    state.activeContextWindow ??
    (projection
      ? T3State.ContextWindowState.deriveLatestContextWindowSnapshot(
          projection.visibleTurnItems,
          liveUsage,
          activeProviderThread,
        )
      : null);
  const backgroundTasks = pendingBackgroundTasks(projection);

  return {
    feed,
    entries,
    latestRun,
    activeWorkStartedAt: workStartedAt,
    runlessWorkActive: runlessStartedAt !== null,
    expansion,
    toolCallVisibility,
    compactionLabels: T3WorkLog.ThreadFeed.threadFeedCompactionLabels(feed),
    usageLimitNoticeRows: notice,
    runtime,
    queueWorkflow:
      state.activeQueueWorkflow ??
      (projection === null ? null : T3State.ThreadWorkflowsState.deriveThreadQueueWorkflowState(projection)),
    runStop:
      state.activeRunStop ??
      (projection === null ? null : T3State.ThreadExecutionState.presentRunStop(projection)),
    turnSubagents,
    subagentPill: T3State.ThreadSubagentsState.resolveSubagentPillSegment(turnSubagents),
    pendingBackgroundWork:
      backgroundTasks.length === 0
        ? null
        : T3State.ThreadExecutionState.presentPendingBackgroundWork(backgroundTasks),
    contextWindow,
  };
}

export function makeThreadFeedProjectionAtom(
  stateAtom: Atom.Atom<TuiAppState>,
): Atom.Atom<ThreadFeedProjection> {
  return Atom.make((get) => deriveThreadFeedProjection(get(stateAtom)));
}

export const threadFeedUpstream = {
  buildThreadFeed: T3WorkLog.ThreadFeed.buildThreadFeed,
  deriveThreadFeedPresentation: T3WorkLog.ThreadFeed.deriveThreadFeedPresentation,
  isContextCompactionActivityGroup: T3WorkLog.ThreadFeed.isContextCompactionActivityGroup,
  threadFeedCompactionLabels: T3WorkLog.ThreadFeed.threadFeedCompactionLabels,
  isContextHandoffActivityGroup: T3WorkLog.ThreadFeed.isContextHandoffActivityGroup,
  deriveThreadTurnSubagents: T3State.ThreadSubagentsState.deriveThreadTurnSubagents,
  resolveSubagentPillSegment: T3State.ThreadSubagentsState.resolveSubagentPillSegment,
  deriveUsageLimitNoticeRows: T3State.ThreadExecutionState.deriveUsageLimitNoticeRows,
  withoutUsageLimitNoticeRows: T3State.ThreadExecutionState.withoutUsageLimitNoticeRows,
  presentRunStop: T3State.ThreadExecutionState.presentRunStop,
  presentPendingBackgroundWork: T3State.ThreadExecutionState.presentPendingBackgroundWork,
  deriveThreadQueueWorkflowState: T3State.ThreadWorkflowsState.deriveThreadQueueWorkflowState,
  getUserQueuedThreadRuns: T3State.ThreadWorkflowsState.getUserQueuedThreadRuns,
  deriveLatestContextWindowSnapshot: T3State.ContextWindowState.deriveLatestContextWindowSnapshot,
  pendingBackgroundWork: T3Shared.OrchestrationPendingBackgroundWork,
} as const;
