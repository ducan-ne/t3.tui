import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { T3State } from "../t3-bridge/index.ts";
import type { TuiAppState, TuiEnvironmentSummary } from "../ui/types.ts";

type UnknownRecord = Record<string, unknown>;
type AtomValue<T> = Atom.Atom<T>;

export type WorkspaceProjectionStatus = "loading" | "error" | "disconnected" | "empty" | "ready";

export interface WorkspaceProjectionSlice<T> {
  readonly status: WorkspaceProjectionStatus;
  readonly entries: readonly T[];
  readonly loading: boolean;
  readonly error?: string;
  readonly disconnected: boolean;
}

export interface WorkspacePullRequestEntry {
  readonly key: string;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly projectTitle?: string;
  readonly repository?: string;
  readonly number?: number;
  readonly title: string;
  readonly url?: string;
  readonly state: string;
  readonly isDraft?: boolean;
  readonly author?: string;
  readonly headBranch?: string;
  readonly baseBranch?: string;
  readonly updatedAt?: string;
  readonly checksState?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly labels: readonly string[];
  readonly threadId?: string;
  readonly typed: boolean;
  readonly raw: unknown;
}

export interface WorkspaceIssueEntry {
  readonly key: string;
  readonly displayKey?: string;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly projectTitle?: string;
  readonly tracker?: string;
  readonly scope?: string;
  readonly title: string;
  readonly url?: string;
  readonly state: string;
  readonly author?: string;
  readonly assignee?: string;
  readonly updatedAt?: string;
  readonly commentCount?: number;
  readonly comments: readonly WorkspaceIssueComment[];
  readonly typed: boolean;
  readonly raw: unknown;
}

export interface WorkspaceIssueComment {
  readonly id?: string;
  readonly author?: string;
  readonly body: string;
  readonly createdAt?: string;
  readonly internal?: boolean;
}

export interface WorkspaceWorkflowEntry {
  readonly key: string;
  readonly runId: string;
  readonly title: string;
  readonly status: string;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly threadId?: string;
  readonly stoppable: boolean;
  readonly stopTarget?: { readonly threadId: string; readonly subagentId: string };
  readonly scriptPath?: string;
  readonly agents: readonly WorkspaceWorkflowAgent[];
  readonly phases: readonly string[];
  readonly raw?: unknown;
}

export interface WorkspaceWorkflowAgent {
  readonly id?: string;
  readonly label: string;
  readonly state: string;
  readonly childThreadId?: string;
  readonly phaseTitle?: string;
  readonly model?: string;
  readonly durationMs?: number;
}

export interface WorkspaceUsageProjection {
  readonly status: WorkspaceProjectionStatus;
  readonly summary: unknown;
  readonly normalized: NormalizedUsageSummary;
  readonly rateLimits: readonly UsageRateLimitWindow[];
  readonly modelFilter?: unknown;
  readonly loading: boolean;
  readonly disconnected: boolean;
  readonly error?: string;
}

export interface WorkspaceStateProjection {
  readonly environments: readonly TuiEnvironmentSummary[];
  readonly pullRequests: WorkspaceProjectionSlice<WorkspacePullRequestEntry>;
  readonly issues: WorkspaceProjectionSlice<WorkspaceIssueEntry>;
  readonly workflows: WorkspaceProjectionSlice<WorkspaceWorkflowEntry>;
  readonly usage: WorkspaceUsageProjection;
}

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null ? value as UnknownRecord : null;
}

function firstString(...values: readonly unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0);
}

function firstNumber(...values: readonly unknown[]): number | undefined {
  return values.find((value): value is number => typeof value === "number" && Number.isFinite(value));
}

function actorName(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const record = asRecord(value);
  return record ? firstString(record.login, record.name, record.displayName, record.email) : undefined;
}

function uniqueBy<T>(values: readonly T[], keyOf: (value: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const value of values) {
    const key = keyOf(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function compact(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(":");
}

export function normalizePullRequestEntry(input: unknown, typed = true): WorkspacePullRequestEntry | null {
  const record = asRecord(input);
  if (!record) return null;
  const nested = asRecord(record.pullRequest) ?? asRecord(record.summary) ?? record;
  const title = firstString(nested.title, record.title);
  if (!title) return null;
  const state = (firstString(nested.state, nested.status) ?? "open").toLowerCase();
  const number = firstNumber(nested.number, nested.prNumber, record.number);
  const repository = firstString(nested.repository, nested.repositoryName, nested.repo, record.repository);
  const projectId = firstString(nested.projectId, record.projectId);
  const host = firstString(nested.host, record.host);
  const url = firstString(nested.url, nested.htmlUrl, record.url);
  const key = firstString(
    nested.key,
    nested.id,
    record.key,
    record.id,
    compact([projectId, host, repository, number === undefined ? undefined : String(number)]),
  ) ?? `${title}`;
  const labels = Array.isArray(nested.labels)
    ? nested.labels.flatMap((label) => {
      if (typeof label === "string") return [label];
      const labelRecord = asRecord(label);
      return typeof labelRecord?.name === "string" ? [labelRecord.name] : [];
    })
    : [];
  const environmentId = firstString(nested.environmentId, record.environmentId);
  const projectTitle = firstString(nested.projectTitle, record.projectTitle);
  const author = actorName(nested.author ?? record.author);
  const headBranch = firstString(nested.headBranch, nested.branch, nested.sourceBranch, record.headBranch);
  const baseBranch = firstString(nested.baseBranch, nested.targetBranch, record.baseBranch);
  const updatedAt = firstString(nested.updatedAt, record.updatedAt);
  const checksState = firstString(nested.checksState, asRecord(nested.checks)?.state, record.checksState);
  const additions = firstNumber(nested.additions, record.additions);
  const deletions = firstNumber(nested.deletions, record.deletions);
  const threadId = firstString(nested.threadId, record.threadId, asRecord(nested.thread)?.id, asRecord(record.thread)?.id);
  return {
    key,
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(projectTitle === undefined ? {} : { projectTitle }),
    ...(repository === undefined ? {} : { repository }),
    ...(number === undefined ? {} : { number }),
    title,
    ...(url === undefined ? {} : { url }),
    state,
    ...(nested.isDraft === true || record.isDraft === true ? { isDraft: true } : {}),
    ...(author === undefined ? {} : { author }),
    ...(headBranch === undefined ? {} : { headBranch }),
    ...(baseBranch === undefined ? {} : { baseBranch }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(checksState === undefined ? {} : { checksState }),
    ...(additions === undefined ? {} : { additions }),
    ...(deletions === undefined ? {} : { deletions }),
    labels,
    ...(threadId === undefined ? {} : { threadId }),
    typed,
    raw: input,
  };
}

function normalizeIssueComments(value: unknown): readonly WorkspaceIssueComment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((comment) => {
    const record = asRecord(comment);
    const body = firstString(record?.body, record?.text, typeof comment === "string" ? comment : undefined);
    if (!body) return [];
    return [{
      ...(firstString(record?.id) === undefined ? {} : { id: firstString(record?.id) }),
      ...(actorName(record?.author) === undefined ? {} : { author: actorName(record?.author) }),
      body,
      ...(firstString(record?.createdAt) === undefined ? {} : { createdAt: firstString(record?.createdAt) }),
      ...(record?.internal === true ? { internal: true } : {}),
    }];
  });
}

export function normalizeIssueEntry(input: unknown, typed = true): WorkspaceIssueEntry | null {
  const record = asRecord(input);
  if (!record) return null;
  const nested = asRecord(record.issue) ?? asRecord(record.summary) ?? record;
  const title = firstString(nested.title, record.title);
  if (!title) return null;
  const stateRecord = asRecord(nested.state) ?? asRecord(nested.status);
  const stateCategory = firstString(stateRecord?.category)?.toLowerCase();
  const state = firstString(
    stateRecord?.name,
    typeof nested.state === "string" ? nested.state : undefined,
    typeof nested.status === "string" ? nested.status : undefined,
    stateCategory,
  ) ?? "open";
  const keyValue = firstString(nested.key, nested.id, record.key, record.id, nested.displayKey, record.displayKey, title) ?? title;
  const displayKey = firstString(nested.displayKey, record.displayKey, nested.key, keyValue);
  const environmentId = firstString(nested.environmentId, record.environmentId);
  const projectId = firstString(nested.projectId, record.projectId);
  const projectTitle = firstString(nested.projectTitle, record.projectTitle);
  const tracker = firstString(nested.tracker, nested.host, nested.provider, record.tracker);
  const scope = firstString(nested.scope, record.scope);
  const url = firstString(nested.url, record.url);
  const author = actorName(nested.author);
  const assigneeValue = Array.isArray(nested.assignees) ? nested.assignees[0] : nested.assignee;
  const assignee = actorName(assigneeValue);
  const updatedAt = firstString(nested.updatedAt, record.updatedAt);
  const commentCount = firstNumber(nested.commentCount, record.commentCount);
  return {
    key: keyValue,
    ...(displayKey === undefined ? {} : { displayKey }),
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(projectTitle === undefined ? {} : { projectTitle }),
    ...(tracker === undefined ? {} : { tracker }),
    ...(scope === undefined ? {} : { scope }),
    title,
    ...(url === undefined ? {} : { url }),
    state,
    ...(author === undefined ? {} : { author }),
    ...(assignee === undefined ? {} : { assignee }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(commentCount === undefined ? {} : { commentCount }),
    comments: normalizeIssueComments(nested.comments ?? record.comments),
    typed,
    raw: input,
  };
}

function activeWorkflowStatus(status: string): boolean {
  return [
    "preparing",
    "starting",
    "pending",
    "running",
    "waiting",
    "waiting_input",
    "waiting_approval",
    "needs_input",
    "awaiting_input",
    "active",
    "idle",
  ].includes(status);
}

function workflowAgent(input: unknown): WorkspaceWorkflowAgent | null {
  const record = asRecord(input);
  if (!record) return null;
  const label = firstString(record.label, record.title, record.prompt, record.id);
  if (!label) return null;
  const id = firstString(record.id);
  const childThreadId = firstString(record.childThreadId);
  const phaseTitle = firstString(record.phaseTitle);
  const model = firstString(record.model);
  const durationMs = firstNumber(record.durationMs);
  return {
    ...(id === undefined ? {} : { id }),
    label,
    state: firstString(record.state, record.status) ?? "running",
    ...(childThreadId === undefined ? {} : { childThreadId }),
    ...(phaseTitle === undefined ? {} : { phaseTitle }),
    ...(model === undefined ? {} : { model }),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}

export function workflowEntriesFromSubagents(state: TuiAppState): readonly WorkspaceWorkflowEntry[] {
  const subagents = state.activeTurnSubagents?.subagents ?? state.activeThreadProjection?.subagents ?? [];
  const entries: WorkspaceWorkflowEntry[] = [];
  for (const subagent of subagents) {
    const workflow = subagent.workflow;
    if (workflow === undefined) continue;
    const stopTarget = T3State.ThreadSubagentsState.resolveSubagentStopTarget(subagent);
    const runId = workflow.runHandles?.runId ?? String(subagent.runId ?? subagent.id);
    const activeThread = state.threads.find((thread) => thread.id === subagent.threadId) ?? state.threads.find((thread) => thread.id === state.activeThreadId);
    entries.push({
      key: String(runId),
      runId: String(runId),
      title: workflow.name ?? subagent.title ?? subagent.prompt ?? "Workflow run",
      status: subagent.status,
      ...(activeThread?.environmentId === undefined ? {} : { environmentId: activeThread.environmentId }),
      ...(activeThread?.projectId === undefined ? {} : { projectId: activeThread.projectId }),
      threadId: String(subagent.threadId),
      stoppable: stopTarget?.kind === "workflow",
      ...(stopTarget?.kind === "workflow" ? { stopTarget: { threadId: String(stopTarget.input.threadId), subagentId: String(stopTarget.input.subagentId) } } : {}),
      ...(workflow.runHandles?.scriptPath === undefined ? {} : { scriptPath: workflow.runHandles.scriptPath }),
      agents: workflow.agents.map(workflowAgent).filter((agent): agent is WorkspaceWorkflowAgent => agent !== null),
      phases: workflow.phases.map((phase) => phase.title),
      raw: subagent,
    });
  }
  return entries;
}

function normalizeWorkflowEntry(input: unknown): WorkspaceWorkflowEntry | null {
  const record = asRecord(input);
  if (!record) return null;
  const nested = asRecord(record.run) ?? asRecord(record.workflowRun) ?? record;
  const status = (firstString(nested.status, nested.state) ?? (nested.queued === true ? "queued" : "active")).toLowerCase();
  if (!activeWorkflowStatus(status) && status !== "queued") return null;
  const runId = firstString(nested.runId, nested.id, record.runId, record.id);
  if (!runId) return null;
  const workflow = asRecord(nested.workflow);
  const agents = Array.isArray(workflow?.agents) ? workflow.agents : Array.isArray(nested.agents) ? nested.agents : [];
  const phases = Array.isArray(workflow?.phases)
    ? workflow.phases.flatMap((phase) => typeof asRecord(phase)?.title === "string" ? [asRecord(phase)?.title as string] : [])
    : Array.isArray(nested.phases) ? nested.phases.filter((phase): phase is string => typeof phase === "string") : [];
  const environmentId = firstString(nested.environmentId, record.environmentId);
  const projectId = firstString(nested.projectId, record.projectId);
  const threadId = firstString(nested.threadId, record.threadId);
  const stopTarget = asRecord(nested.stopTarget);
  const scriptPath = firstString(asRecord(workflow?.runHandles)?.scriptPath, nested.scriptPath);
  return {
    key: runId,
    runId,
    title: firstString(nested.title, nested.name, workflow?.name, record.title, record.text) ?? "Workflow run",
    status,
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(projectId === undefined ? {} : { projectId }),
    ...(threadId === undefined ? {} : { threadId }),
    stoppable: nested.stoppable === true || record.stoppable === true,
    ...(stopTarget?.threadId !== undefined && stopTarget.subagentId !== undefined
      ? { stopTarget: { threadId: String(stopTarget.threadId), subagentId: String(stopTarget.subagentId) } }
      : {}),
    ...(scriptPath === undefined ? {} : { scriptPath }),
    agents: agents.map(workflowAgent).filter((agent): agent is WorkspaceWorkflowAgent => agent !== null),
    phases,
    raw: input,
  };
}

function legacyValue(state: TuiAppState, key: string): unknown {
  return (state as unknown as UnknownRecord)[key];
}

function entriesOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value;
  const record = asRecord(value);
  return Array.isArray(record?.entries) ? record.entries : [];
}

export function pullRequestEntriesOfState(state: TuiAppState): readonly WorkspacePullRequestEntry[] {
  const typed = (state.pullRequestEntries ?? []).map((entry) => normalizePullRequestEntry(entry, true));
  const legacyDirect = entriesOf(legacyValue(state, "pullRequests")).map((entry) => normalizePullRequestEntry(entry, false));
  const threadLinked = state.threads.flatMap((thread) => {
    const record = asRecord(thread);
    if (!record) return [];
    const values: unknown[] = [];
    for (const key of ["linkedPullRequest", "branchPullRequest"]) {
      if (asRecord(record[key])) values.push({ ...asRecord(record[key]), threadId: thread.id, projectId: thread.projectId });
    }
    if (Array.isArray(record.pullRequests)) {
      for (const entry of record.pullRequests) {
        if (asRecord(entry)) values.push({ ...asRecord(entry), threadId: thread.id, projectId: thread.projectId });
      }
    }
    return values.map((entry) => normalizePullRequestEntry(entry, false));
  });
  return uniqueBy(
    [...typed, ...legacyDirect, ...threadLinked].filter((entry): entry is WorkspacePullRequestEntry => entry !== null),
    (entry) => entry.key,
  );
}

export function issueEntriesOfState(state: TuiAppState): readonly WorkspaceIssueEntry[] {
  const typed = (state.issueEntries ?? []).map((entry) => normalizeIssueEntry(entry, true));
  const legacy = entriesOf(legacyValue(state, "issues")).map((entry) => normalizeIssueEntry(entry, false));
  return uniqueBy(
    [...typed, ...legacy].filter((entry): entry is WorkspaceIssueEntry => entry !== null),
    (entry) => entry.key,
  );
}

export function workflowEntriesOfState(state: TuiAppState): readonly WorkspaceWorkflowEntry[] {
  const explicit = [
    ...entriesOf(legacyValue(state, "workflowEntries")),
    ...entriesOf(legacyValue(state, "workflowRuns")),
  ].map(normalizeWorkflowEntry);
  const threadWorkflows = asRecord(legacyValue(state, "threadWorkflows"));
  const queued = threadWorkflows === null ? [] : Object.entries(threadWorkflows).flatMap(([threadId, value]) => {
    const record = asRecord(value);
    if (!record) return [];
    const thread = state.threads.find((candidate) => candidate.id === threadId);
    const out: unknown[] = [];
    if (asRecord(record.activeRun)) out.push({ ...asRecord(record.activeRun), title: thread?.title, threadId, projectId: thread?.projectId });
    if (Array.isArray(record.queuedRuns)) {
      for (const queuedRun of record.queuedRuns) {
        const queuedRecord = asRecord(queuedRecordValue(queuedRun));
        if (queuedRecord) out.push({ ...queuedRecord, threadId, projectId: thread?.projectId });
      }
    }
    return out;
  });
  const derived = state.threads.flatMap((thread) => {
    const active = thread.status === "working" || thread.status === "waiting_approval" || thread.status === "waiting_input" ||
      (state.activeRunActive === true && thread.id === state.activeThreadId);
    return active ? [{ id: `derived:${thread.id}`, runId: `derived:${thread.id}`, title: thread.title, status: "active", threadId: thread.id, projectId: thread.projectId, environmentId: thread.environmentId }] : [];
  });
  const normalized = [...workflowEntriesFromSubagents(state), ...explicit, ...queued.map(normalizeWorkflowEntry), ...derived.map(normalizeWorkflowEntry)]
    .filter((entry): entry is WorkspaceWorkflowEntry => entry !== null);
  return uniqueBy(normalized, (entry) => entry.key).sort((left, right) => {
    const activeLeft = activeWorkflowStatus(left.status) ? 0 : 1;
    const activeRight = activeWorkflowStatus(right.status) ? 0 : 1;
    return activeLeft - activeRight;
  });
}

function queuedRecordValue(value: unknown): unknown {
  const record = asRecord(value);
  if (!record) return value;
  const run = asRecord(record.run) ?? record;
  return {
    ...run,
    title: firstString(record.text, asRecord(record.message)?.text, run.title),
    status: firstString(run.status, "queued"),
  };
}

export function activeEnvironmentId(state: TuiAppState): string | undefined {
  if (state.activeEnvironmentId) return state.activeEnvironmentId;
  return state.threads.find((thread) => thread.id === state.activeThreadId)?.environmentId ??
    state.projects.find((project) => project.id === state.activeProjectId)?.environmentId ??
    state.environments?.[0]?.environmentId ??
    state.projects[0]?.environmentId ??
    state.threads[0]?.environmentId;
}

export function environmentConnection(state: TuiAppState, environmentId = activeEnvironmentId(state)): {
  readonly status: "connected" | "disconnected" | "error";
  readonly error?: string;
} {
  const environment = environmentId === undefined ? undefined : state.environments?.find((entry) => entry.environmentId === environmentId);
  const phase = environment?.phase ?? state.connection.phase;
  const error = environment?.errorMessage ?? state.connection.errorMessage;
  if (phase === "error") return { status: "error", ...(error === undefined ? {} : { error }) };
  if (phase !== "connected") return { status: "disconnected", ...(error === undefined ? {} : { error }) };
  return { status: "connected" };
}

function sliceStatus<T>(entries: readonly T[], state: TuiAppState): WorkspaceProjectionSlice<T> {
  const connection = environmentConnection(state);
  if (connection.status !== "connected") {
    return {
      status: connection.status === "error" ? "error" : "disconnected",
      entries: [],
      loading: false,
      disconnected: connection.status === "disconnected",
      ...(connection.error === undefined ? {} : { error: connection.error }),
    };
  }
  return {
    status: entries.length === 0 ? "empty" : "ready",
    entries,
    loading: false,
    disconnected: false,
  };
}

export function projectWorkspaceState(state: TuiAppState): WorkspaceStateProjection {
  const pullRequestEntries = pullRequestEntriesOfState(state);
  const issueEntries = issueEntriesOfState(state);
  const workflowEntries = workflowEntriesOfState(state);
  const connection = environmentConnection(state);
  return {
    environments: state.environments ?? [],
    pullRequests: sliceStatus(pullRequestEntries, state),
    issues: sliceStatus(issueEntries, state),
    workflows: sliceStatus(workflowEntries, state),
    usage: {
      status: connection.status !== "connected" ? (connection.status === "error" ? "error" : "disconnected") : state.usageSummary == null ? (state.usageLoading ? "loading" : "empty") : "ready",
      summary: state.usageSummary ?? null,
      normalized: normalizeUsageSummary(state.usageSummary),
      rateLimits: normalizeUsageRateLimits(state.usageSummary, state.serverConfig?.providers ?? []),
      loading: state.usageLoading === true,
      disconnected: connection.status === "disconnected",
      ...(connection.error === undefined ? {} : { error: connection.error }),
    },
  };
}

export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly records: number;
  readonly models: readonly { readonly provider: string; readonly model: string; readonly tokens: number; readonly costUsd: number; readonly records: number }[];
}

export function summarizeUsage(summary: unknown): UsageTotals {
  const record = asRecord(summary);
  const buckets = Array.isArray(record?.buckets) ? record.buckets : [];
  const models = new Map<string, { provider: string; model: string; tokens: number; costUsd: number; records: number }>();
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let records = 0;
  for (const bucketValue of buckets) {
    const bucket = asRecord(bucketValue);
    const totals = asRecord(bucket?.totals);
    if (!bucket || !totals) continue;
    const input = firstNumber(totals.uncachedInputTokens) ?? 0;
    const cached = firstNumber(totals.cachedInputTokens) ?? 0;
    const cacheWrite = firstNumber(totals.cacheCreationTokens) ?? 0;
    const output = firstNumber(totals.outputTokens) ?? 0;
    const cost = firstNumber(bucket.costUsd) ?? 0;
    const count = firstNumber(bucket.records) ?? 0;
    inputTokens += input + cached + cacheWrite;
    outputTokens += output + (firstNumber(totals.reasoningTokens) ?? 0);
    costUsd += cost;
    records += count;
    const provider = firstString(bucket.provider) ?? "unknown";
    const model = firstString(bucket.model) ?? "unknown";
    const key = `${provider}:${model}`;
    const current = models.get(key) ?? { provider, model, tokens: 0, costUsd: 0, records: 0 };
    current.tokens += input + cached + cacheWrite + output;
    current.costUsd += cost;
    current.records += count;
    models.set(key, current);
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    costUsd,
    records,
    models: [...models.values()].sort((left, right) => right.costUsd - left.costUsd || right.tokens - left.tokens),
  };
}

function resultStatus(result: unknown): { readonly loading: boolean; readonly error?: string; readonly value?: unknown } {
  const record = asRecord(result);
  if (!record || typeof record._tag !== "string") return { loading: false, value: result };
  if (record._tag === "Failure") {
    const cause = asRecord(record.cause);
    return { loading: record.waiting === true, error: firstString(record.message, cause?.message, cause?.toString?.() as never) ?? "Request failed" };
  }
  if (record._tag === "Success") return { loading: record.waiting === true, value: record.value };
  return { loading: record.waiting === true || record._tag === "Initial" };
}

function mergeSlice<T>(values: readonly { readonly status: WorkspaceProjectionStatus; readonly entries: readonly T[]; readonly loading: boolean; readonly disconnected: boolean; readonly error?: string }[]): WorkspaceProjectionSlice<T> {
  const entries = values.flatMap((value) => value.entries);
  const error = values.find((value) =>value.error !== undefined)?.error;
  const disconnected = values.length > 0 && values.every((value) => value.disconnected);
  const loading = values.some((value) => value.loading);
  const status = disconnected ? "disconnected" : error !== undefined ? "error" : loading ? "loading" : entries.length === 0 ? "empty" : "ready";
  return {
    status,
    entries,
    loading,
    disconnected,
    ...(error === undefined ? {} : { error }),
  };
}

export interface WorkspaceLiveServicesLike {
  readonly pullRequests?: {
    readonly list: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly detail?: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly checks?: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly diff?: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
  };
  readonly issues?: {
    readonly list: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly listPage?: unknown;
    readonly detail?: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly comments?: unknown;
  };
  readonly server?: {
    readonly usageSummary?: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly usageModelFilterAtom?: (environmentId: string) => AtomValue<unknown>;
    readonly refreshUsageRates?: unknown;
  };
  readonly orchestration?: {
    readonly workflowScript?: (target: { readonly environmentId: string; readonly input: unknown }) => AtomValue<unknown>;
    readonly stopWorkflow?: unknown;
  };
}

export interface WorkspaceLiveProjectionInput {
  readonly services: WorkspaceLiveServicesLike;
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly environmentIds: readonly string[];
  readonly environments?: readonly TuiEnvironmentSummary[];
  readonly usageInput?: { readonly sinceDay: string; readonly untilDay: string; readonly timeZone: string };
  readonly usageRange?: UsageRangePreset;
  readonly listInput?: unknown;
  readonly workflowRunsAtom?: AtomValue<unknown>;
  readonly workflowEntries?: readonly unknown[];
}

export interface WorkspaceLiveProjection {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly atom: Atom.Atom<WorkspaceStateProjection>;
  refreshUsageRates(environmentId?: string): Promise<unknown>;
  listNextIssuePage(environmentId?: string): Promise<unknown>;
  pullRequestDetailAtom(target: { readonly environmentId: string; readonly input: unknown }): AtomValue<unknown> | null;
  pullRequestChecksAtom(target: { readonly environmentId: string; readonly input: unknown }): AtomValue<unknown> | null;
  pullRequestDiffAtom(target: { readonly environmentId: string; readonly input: unknown }): AtomValue<unknown> | null;
  issueDetailAtom(target: { readonly environmentId: string; readonly input: unknown }): AtomValue<unknown> | null;
  loadIssueComments(target: { readonly environmentId: string; readonly input: unknown }): Promise<unknown>;
  stopWorkflow(input: { readonly threadId: string; readonly subagentId: string }, environmentId?: string): Promise<unknown>;
  workflowScriptAtom(target: { readonly environmentId: string; readonly input: unknown }): AtomValue<unknown> | null;
  usageRange(): UsageRangePreset;
  setUsageRange(range: UsageRangePreset): void;
  dispose(): void;
}

function environmentPhase(environments: readonly TuiEnvironmentSummary[] | undefined, environmentId: string): TuiEnvironmentSummary | undefined {
  return environments?.find((environment) => environment.environmentId === environmentId);
}

async function invokeCommand(command: unknown, registry: AtomRegistry.AtomRegistry, target: unknown): Promise<unknown> {
  const callable = typeof command === "function"
    ? command as (input: unknown) => unknown
    : typeof asRecord(command)?.run === "function"
      ? (input: unknown) => (asRecord(command)?.run as (registry: AtomRegistry.AtomRegistry, target: unknown) => unknown)(registry, input)
      : null;
  if (callable === null) throw new Error("Workspace live command is unavailable");
  const result = callable(target);
  return Effect.isEffect(result) ? await Effect.runPromise(result as Effect.Effect<unknown, unknown>) : await result;
}

function usageWindow(): { readonly sinceDay: string; readonly untilDay: string; readonly timeZone: string } {
  const until = new Date();
  const since = new Date(until.getTime() - 30 * 24 * 60 * 60 * 1000);
  const day = (value: Date) => value.toISOString().slice(0, 10);
  return { sinceDay: day(since), untilDay: day(until), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" };
}

export function createWorkspaceLiveProjection(input: WorkspaceLiveProjectionInput): WorkspaceLiveProjection {
  const registry = input.registry ?? AtomRegistry.make();
  const ownsRegistry = input.registry === undefined;
  const initialUsageRange = input.usageRange ?? "30d";
  const usageRangeAtom = Atom.make<UsageRangePreset>(initialUsageRange);
  const listInput = input.listInput ?? { state: "open", limit: 100 };
  const atom = Atom.make((get): WorkspaceStateProjection => {
    const pullSlices: WorkspaceProjectionSlice<WorkspacePullRequestEntry>[] = [];
    const issueSlices: WorkspaceProjectionSlice<WorkspaceIssueEntry>[] = [];
    let usageSummary: unknown = null;
    let usageLoading = false;
    let usageError: string | undefined;
    let usageDisconnected = false;
    let usageFilter: unknown;

    for (const environmentId of input.environmentIds) {
      const environment = environmentPhase(input.environments, environmentId);
      const disconnected = environment !== undefined && environment.phase !== "connected" && environment.phase !== "error";
      const environmentError = environment?.phase === "error" ? environment.errorMessage ?? "Environment error" : undefined;
      if (disconnected || environmentError !== undefined) {
        pullSlices.push({ status: disconnected ? "disconnected" : "error", entries: [], loading: false, disconnected, ...(environmentError === undefined ? {} : { error: environmentError }) });
        issueSlices.push({ status: disconnected ? "disconnected" : "error", entries: [], loading: false, disconnected, ...(environmentError === undefined ? {} : { error: environmentError }) });
        usageDisconnected ||= disconnected;
        usageError ??= environmentError;
        continue;
      }
      if (input.services.pullRequests?.list) {
        const result = resultStatus(get(input.services.pullRequests.list({ environmentId, input: listInput })));
        const value = asRecord(result.value);
        const entries = (Array.isArray(value?.entries) ? value.entries : []).map((entry) => normalizePullRequestEntry({ ...asRecord(entry), environmentId }, true)).filter((entry): entry is WorkspacePullRequestEntry => entry !== null);
        pullSlices.push({
          status: result.error !== undefined ? "error" : result.loading ? "loading" : entries.length === 0 ? "empty" : "ready",
          entries,
          loading: result.loading,
          disconnected: false,
          ...(result.error === undefined ? {} : { error: result.error }),
        });
      }
      if (input.services.issues?.list) {
        const result = resultStatus(get(input.services.issues.list({ environmentId, input: listInput })));
        const value = asRecord(result.value);
        const entries = (Array.isArray(value?.entries) ? value.entries : []).map((entry) => normalizeIssueEntry({ ...asRecord(entry), environmentId }, true)).filter((entry): entry is WorkspaceIssueEntry => entry !== null);
        issueSlices.push({
          status: result.error !== undefined ? "error" : result.loading ? "loading" : entries.length === 0 ? "empty" : "ready",
          entries,
          loading: result.loading,
          disconnected: false,
          ...(result.error === undefined ? {} : { error: result.error }),
        });
      }
      if (input.services.server?.usageSummary) {
        usageFilter = input.services.server.usageModelFilterAtom === undefined ? undefined : get(input.services.server.usageModelFilterAtom(environmentId));
        const selectedUsageInput = input.usageInput ?? usageWindowForRange(get(usageRangeAtom));
        const result = resultStatus(get(input.services.server.usageSummary({
          environmentId,
          input: { ...selectedUsageInput, ...(usageFilter === undefined ? {} : { modelFilter: usageFilter }) },
        })));
        usageSummary = result.value ?? usageSummary;
        usageLoading ||= result.loading;
        usageError ??= result.error;
      }
    }

    const pullRequests = mergeSlice(pullSlices);
    const issues = mergeSlice(issueSlices);
    let workflowEntries = (input.workflowEntries ?? []).map(normalizeWorkflowEntry).filter((entry): entry is WorkspaceWorkflowEntry => entry !== null);
    let workflowLoading = false;
    let workflowError: string | undefined;
    if (input.workflowRunsAtom !== undefined) {
      const result = resultStatus(get(input.workflowRunsAtom));
      workflowLoading = result.loading;
      workflowError = result.error;
      workflowEntries = entriesOf(result.value).map(normalizeWorkflowEntry).filter((entry): entry is WorkspaceWorkflowEntry => entry !== null);
    }
    const workflows: WorkspaceProjectionSlice<WorkspaceWorkflowEntry> = {
      status: workflowError !== undefined ? "error" : workflowLoading ? "loading" : workflowEntries.length === 0 ? "empty" : "ready",
      entries: workflowEntries,
      loading: workflowLoading,
      disconnected: false,
      ...(workflowError === undefined ? {} : { error: workflowError }),
    };
    return {
      environments: input.environments ?? input.environmentIds.map((environmentId) => ({ environmentId, phase: "connected" as const })),
      pullRequests,
      issues,
      workflows,
      usage: {
        status: usageDisconnected ? "disconnected" : usageError !== undefined ? "error" : usageLoading ? "loading" : usageSummary == null ? "empty" : "ready",
        summary: usageSummary,
        normalized: normalizeUsageSummary(usageSummary),
        rateLimits: normalizeUsageRateLimits(
          usageSummary,
          input.environments?.flatMap((environment) => environment.serverConfig?.providers ?? []) ?? [],
        ),
        ...(usageFilter === undefined ? {} : { modelFilter: usageFilter }),
        loading: usageLoading,
        disconnected: usageDisconnected,
        ...(usageError === undefined ? {} : { error: usageError }),
      },
    };
  }).pipe(Atom.keepAlive);

  return {
    registry,
    atom,
    refreshUsageRates(environmentId = input.environmentIds[0]) {
      return environmentId === undefined
        ? Promise.resolve(undefined)
        : invokeCommand(input.services.server?.refreshUsageRates, registry, { environmentId, input: {} });
    },
    listNextIssuePage(environmentId = input.environmentIds[0]) {
      if (environmentId === undefined) return Promise.resolve(undefined);
      const list = input.services.issues?.list({ environmentId, input: listInput });
      const result = list === undefined ? undefined : resultStatus(registry.get(list));
      const cursors = result === undefined ? undefined : asRecord(result.value)?.nextCursors;
      return invokeCommand(input.services.issues?.listPage, registry, {
        environmentId,
        input: { ...(asRecord(listInput) ?? {}), cursors },
      });
    },
    pullRequestDetailAtom(target) {
      return input.services.pullRequests?.detail?.(target) ?? null;
    },
    pullRequestChecksAtom(target) {
      return input.services.pullRequests?.checks?.(target) ?? null;
    },
    pullRequestDiffAtom(target) {
      return input.services.pullRequests?.diff?.(target) ?? null;
    },
    issueDetailAtom(target) {
      return input.services.issues?.detail?.(target) ?? null;
    },
    loadIssueComments(target) {
      return invokeCommand(input.services.issues?.comments, registry, target);
    },
    stopWorkflow(target, environmentId = input.environmentIds[0]) {
      return environmentId === undefined
        ? Promise.resolve(undefined)
        : invokeCommand(input.services.orchestration?.stopWorkflow, registry, { environmentId, input: target });
    },
    workflowScriptAtom(target) {
      return input.services.orchestration?.workflowScript?.(target) ?? null;
    },
    usageRange() {
      return registry.get(usageRangeAtom);
    },
    setUsageRange(range) {
      registry.set(usageRangeAtom, range);
    },
    dispose() {
      if (ownsRegistry) registry.dispose();
    },
  };
}

export type UsageRangePreset = "1d" | "7d" | "30d" | "90d" | "all";

export interface UsageTotalsSummary {
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRatio: number;
  readonly activeDays: number;
  readonly activeRuns: number;
  readonly records: number;
  readonly sessions: number;
}

export interface UsageProviderTotal {
  readonly provider: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly share: number;
  readonly tokenShare: number;
  readonly records: number;
  readonly sessions: number;
}

export interface UsageModelTotal {
  readonly key: string;
  readonly provider: string;
  readonly model: string;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRatio: number;
  readonly share: number;
  readonly tokenShare: number;
  readonly records: number;
}

export interface UsageDailyTotal {
  readonly date: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly byProvider: readonly UsageProviderTotal[];
}

export interface UsageProjectTotal {
  readonly key: string;
  readonly projectId?: string;
  readonly name: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly share: number;
}

export type UsageRateLimitStatus = "ok" | "warning" | "limited";

export interface UsageRateLimitWindow {
  readonly key: string;
  readonly provider: string;
  readonly account?: string;
  readonly environmentId?: string;
  readonly label: string;
  readonly kind: string;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly windowDurationMins?: number;
  readonly resetsAt?: string;
  readonly resetInMs?: number;
  readonly status: UsageRateLimitStatus;
}

export interface NormalizedUsageSummary {
  readonly valid: boolean;
  readonly sinceDay?: string;
  readonly untilDay?: string;
  readonly timeZone?: string;
  readonly totals: UsageTotalsSummary;
  readonly daily: readonly UsageDailyTotal[];
  readonly providers: readonly UsageProviderTotal[];
  readonly models: readonly UsageModelTotal[];
  readonly projects: readonly UsageProjectTotal[];
  readonly rateLimits: readonly UsageRateLimitWindow[];
  readonly sourceMessages: readonly string[];
  readonly accessRequestCount: number;
  readonly raw: unknown;
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function stringValue(...values: readonly unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === "string" && value.length > 0);
}

function entriesArray(record: UnknownRecord | null, ...keys: readonly string[]): readonly unknown[] {
  for (const key of keys) {
    const value = record?.[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

function zeroUsageTotals(): UsageTotalsSummary {
  return {
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    cacheHitRatio: 0,
    activeDays: 0,
    activeRuns: 0,
    records: 0,
    sessions: 0,
  };
}

function shareOf(value: number, total: number): number {
  return total === 0 ? 0 : value / total;
}

function usageProviderSort<T extends { readonly costUsd: number; readonly totalTokens: number }>(left: T, right: T): number {
  return right.costUsd - left.costUsd || right.totalTokens - left.totalTokens;
}

export function normalizeUsageRateLimits(
  summary: unknown,
  providersInput: readonly unknown[] = [],
  now = Date.now(),
): readonly UsageRateLimitWindow[] {
  const out: UsageRateLimitWindow[] = [];
  const pushWindow = (input: {
    readonly provider: string;
    readonly account?: string;
    readonly environmentId?: string;
    readonly window: UnknownRecord;
    readonly ordinal: number;
  }) => {
    const used = Math.max(0, Math.min(100, finiteNumber(input.window.usedPercent, finiteNumber(input.window.used, 0))));
    const label = stringValue(input.window.label, input.window.id, input.window.kind) ?? "Usage window";
    const kind = stringValue(input.window.kind, input.window.id) ?? "other";
    const resetsAt = stringValue(input.window.resetsAt, input.window.resetAt);
    const windowDurationMins = finiteNumber(input.window.windowDurationMins, 0);
    const resetMs = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt);
    const resetInMs = Number.isFinite(resetMs) ? Math.max(0, resetMs - now) : undefined;
    out.push({
      key: `${input.provider}:${input.account ?? "account"}:${stringValue(input.window.id) ?? `${kind}:${input.ordinal}`}`,
      provider: input.provider,
      ...(input.account === undefined ? {} : { account: input.account }),
      ...(input.environmentId === undefined ? {} : { environmentId: input.environmentId }),
      label,
      kind,
      usedPercent: used,
      remainingPercent: Math.max(0, 100 - used),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(windowDurationMins > 0 ? { windowDurationMins } : {}),
      ...(resetInMs === undefined ? {} : { resetInMs }),
      status: used >= 100 ? "limited" : used >= 80 ? "warning" : "ok",
    });
  };

  const providers = providersInput.length > 0
    ? providersInput
    : entriesArray(asRecord(summary), "providers");
  for (const providerValue of providers) {
    const provider = asRecord(providerValue);
    if (!provider) continue;
    const providerName = stringValue(provider.displayName, provider.instanceId, provider.provider, provider.driver) ?? "Provider";
    const environmentId = stringValue(provider.environmentId);
    const usageLimits = asRecord(provider.usageLimits);
    entriesArray(usageLimits, "windows").forEach((windowValue, ordinal) => {
      const window = asRecord(windowValue);
      if (window) pushWindow({ provider: providerName, ...(environmentId === undefined ? {} : { environmentId }), window, ordinal });
    });
  }

  const summaryRecord = asRecord(summary);
  for (const direct of entriesArray(summaryRecord, "rateLimits", "usageLimits", "limits")) {
    const record = asRecord(direct);
    if (!record) continue;
    if (asRecord(record.window)) {
      const nested = asRecord(record.window);
      if (nested) {
        pushWindow({
          provider: stringValue(record.provider, record.account, record.displayName) ?? "Provider",
          ...(stringValue(record.account, record.email, record.displayName) === undefined ? {} : { account: stringValue(record.account, record.email, record.displayName) }),
          window: nested,
          ordinal: out.length,
        });
      }
    } else if (record.usedPercent !== undefined || record.used !== undefined) {
      pushWindow({
        provider: stringValue(record.provider, record.account, record.displayName) ?? "Provider",
        ...(stringValue(record.account, record.email, record.displayName) === undefined ? {} : { account: stringValue(record.account, record.email, record.displayName) }),
        window: record,
        ordinal: out.length,
      });
    }
  }

  for (const sourceValue of entriesArray(summaryRecord, "usageLimitSources", "limitSources")) {
    const source = asRecord(sourceValue);
    if (!source) continue;
    for (const accountValue of entriesArray(source, "accounts", "quotaAccounts")) {
      const account = asRecord(accountValue);
      if (!account) continue;
      const provider = stringValue(account.driver, account.provider, account.id, source.label) ?? "Provider";
      const accountName = stringValue(account.email, account.label, account.id);
      const usageLimits = asRecord(account.usageLimits);
      const windows = entriesArray(usageLimits, "windows");
      const directWindows = entriesArray(account, "windows");
      [...windows, ...directWindows].forEach((windowValue, ordinal) => {
        const window = asRecord(windowValue);
        if (window) {
          pushWindow({
            provider,
            ...(accountName === undefined ? {} : { account: accountName }),
            window,
            ordinal,
          });
        }
      });
    }
  }
  return uniqueBy(out, (entry) => entry.key);
}

export function normalizeUsageSummary(input: unknown, now = Date.now()): NormalizedUsageSummary {
  const record = asRecord(input);
  const totalsMutable = { ...zeroUsageTotals() };
  const providers = new Map<string, { costUsd: number; totalTokens: number; records: number; sessions: number }>();
  const models = new Map<string, {
    provider: string;
    model: string;
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
    records: number;
  }>();
  const days = new Map<string, { costUsd: number; totalTokens: number; byProvider: Map<string, { costUsd: number; totalTokens: number }> }>();
  const projects = new Map<string, { projectId?: string; name: string; costUsd: number; totalTokens: number }>();
  const buckets = entriesArray(record, "buckets");
  let valid = record !== null;

  const addUsage = (usage: {
    readonly provider: string;
    readonly model: string;
    readonly day: string;
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly cost: number;
    readonly records: number;
    readonly sessions: number;
    readonly projectId?: string;
    readonly projectName?: string;
  }) => {
    const totalTokens = usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
    totalsMutable.costUsd += usage.cost;
    totalsMutable.inputTokens += usage.input;
    totalsMutable.outputTokens += usage.output;
    totalsMutable.cacheReadTokens += usage.cacheRead;
    totalsMutable.cacheWriteTokens += usage.cacheWrite;
    totalsMutable.totalTokens += totalTokens;
    totalsMutable.records += usage.records;
    totalsMutable.sessions += usage.sessions;

    const provider = providers.get(usage.provider) ?? { costUsd: 0, totalTokens: 0, records: 0, sessions: 0 };
    provider.costUsd += usage.cost;
    provider.totalTokens += totalTokens;
    provider.records += usage.records;
    provider.sessions += usage.sessions;
    providers.set(usage.provider, provider);

    const modelKey = `${usage.provider}:${usage.model}`;
    const model = models.get(modelKey) ?? {
      provider: usage.provider,
      model: usage.model,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      records: 0,
    };
    model.costUsd += usage.cost;
    model.inputTokens += usage.input;
    model.outputTokens += usage.output;
    model.cacheReadTokens += usage.cacheRead;
    model.cacheWriteTokens += usage.cacheWrite;
    model.totalTokens += totalTokens;
    model.records += usage.records;
    models.set(modelKey, model);

    const day = days.get(usage.day) ?? { costUsd: 0, totalTokens: 0, byProvider: new Map<string, { costUsd: number; totalTokens: number }>() };
    day.costUsd += usage.cost;
    day.totalTokens += totalTokens;
    const dayProvider = day.byProvider.get(usage.provider) ?? { costUsd: 0, totalTokens: 0 };
    dayProvider.costUsd += usage.cost;
    dayProvider.totalTokens += totalTokens;
    day.byProvider.set(usage.provider, dayProvider);
    days.set(usage.day, day);

    const projectName = usage.projectName ?? usage.projectId;
    if (projectName !== undefined) {
      const key = usage.projectId ?? projectName;
      const project = projects.get(key) ?? { ...(usage.projectId === undefined ? {} : { projectId: usage.projectId }), name: projectName, costUsd: 0, totalTokens: 0 };
      project.costUsd += usage.cost;
      project.totalTokens += totalTokens;
      projects.set(key, project);
    }
  };

  for (const bucketValue of buckets) {
    const bucket = asRecord(bucketValue);
    if (!bucket) {
      valid = false;
      continue;
    }
    const tokenTotals = asRecord(bucket.totals) ?? bucket;
    const input = finiteNumber(tokenTotals.uncachedInputTokens, finiteNumber(tokenTotals.inputTokens));
    const cacheRead = finiteNumber(tokenTotals.cachedInputTokens, finiteNumber(tokenTotals.cacheReadTokens));
    const cacheWrite = finiteNumber(tokenTotals.cacheCreationTokens, finiteNumber(tokenTotals.cacheWriteTokens));
    const output = finiteNumber(tokenTotals.outputTokens);
    const project = asRecord(bucket.project);
    addUsage({
      provider: stringValue(bucket.provider) ?? "unknown",
      model: stringValue(bucket.model) ?? "unknown",
      day: stringValue(bucket.day, bucket.date, record?.sinceDay) ?? "unknown",
      input,
      output,
      cacheRead,
      cacheWrite,
      cost: finiteNumber(bucket.costUsd, finiteNumber(bucket.cost)),
      records: finiteNumber(bucket.records, 1),
      sessions: finiteNumber(bucket.sessions, 0),
      ...(stringValue(bucket.projectId, project?.id) === undefined ? {} : { projectId: stringValue(bucket.projectId, project?.id) }),
      ...(stringValue(bucket.projectName, project?.name, project?.title) === undefined ? {} : { projectName: stringValue(bucket.projectName, project?.name, project?.title) }),
    });
  }

  if (buckets.length === 0) {
    const preTotals = asRecord(record?.totals);
    if (preTotals) {
      const cacheRead = finiteNumber(preTotals.cacheReadTokens, finiteNumber(preTotals.cachedInputTokens));
      const cacheWrite = finiteNumber(preTotals.cacheWriteTokens, finiteNumber(preTotals.cacheCreationTokens));
      totalsMutable.costUsd = finiteNumber(preTotals.costUsd, finiteNumber(preTotals.cost));
      totalsMutable.inputTokens = finiteNumber(preTotals.inputTokens, finiteNumber(preTotals.uncachedInputTokens));
      totalsMutable.outputTokens = finiteNumber(preTotals.outputTokens);
      totalsMutable.cacheReadTokens = cacheRead;
      totalsMutable.cacheWriteTokens = cacheWrite;
      totalsMutable.totalTokens = finiteNumber(preTotals.totalTokens, totalsMutable.inputTokens + totalsMutable.outputTokens + cacheRead + cacheWrite);
      totalsMutable.records = finiteNumber(preTotals.records, finiteNumber(preTotals.activeRuns));
      totalsMutable.sessions = finiteNumber(preTotals.sessions);
    }
    for (const providerValue of entriesArray(record, "byProvider", "providers")) {
      const provider = asRecord(providerValue);
      if (!provider) continue;
      const name = stringValue(provider.provider, provider.name, provider.id) ?? "unknown";
      providers.set(name, {
        costUsd: finiteNumber(provider.costUsd, finiteNumber(provider.cost)),
        totalTokens: finiteNumber(provider.totalTokens, finiteNumber(provider.tokens)),
        records: finiteNumber(provider.records),
        sessions: finiteNumber(provider.sessions),
      });
    }
    for (const modelValue of entriesArray(record, "byModel", "models")) {
      const modelRecord = asRecord(modelValue);
      if (!modelRecord) continue;
      const provider = stringValue(modelRecord.provider) ?? "unknown";
      const model = stringValue(modelRecord.model, modelRecord.name, modelRecord.id) ?? "unknown";
      const inputTokens = finiteNumber(modelRecord.inputTokens);
      const outputTokens = finiteNumber(modelRecord.outputTokens);
      const cacheReadTokens = finiteNumber(modelRecord.cacheReadTokens, finiteNumber(modelRecord.cachedInputTokens));
      const cacheWriteTokens = finiteNumber(modelRecord.cacheWriteTokens, finiteNumber(modelRecord.cacheCreationTokens));
      models.set(`${provider}:${model}`, {
        provider,
        model,
        costUsd: finiteNumber(modelRecord.costUsd, finiteNumber(modelRecord.cost)),
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens: finiteNumber(modelRecord.totalTokens, inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens),
        records: finiteNumber(modelRecord.records),
      });
    }
    for (const dayValue of entriesArray(record, "byDay", "daily")) {
      const dayRecord = asRecord(dayValue);
      if (!dayRecord) continue;
      const date = stringValue(dayRecord.date, dayRecord.day) ?? "unknown";
      const holder = { costUsd: finiteNumber(dayRecord.costUsd, finiteNumber(dayRecord.cost)), totalTokens: finiteNumber(dayRecord.totalTokens, finiteNumber(dayRecord.tokens)), byProvider: new Map<string, { costUsd: number; totalTokens: number }>() };
      for (const providerValue of entriesArray(dayRecord, "byProvider", "providers")) {
        const provider = asRecord(providerValue);
        if (!provider) continue;
        holder.byProvider.set(stringValue(provider.provider, provider.name, provider.id) ?? "unknown", {
          costUsd: finiteNumber(provider.costUsd, finiteNumber(provider.cost)),
          totalTokens: finiteNumber(provider.totalTokens, finiteNumber(provider.tokens)),
        });
      }
      days.set(date, holder);
    }
    for (const projectValue of entriesArray(record, "byProject", "projects")) {
      const projectRecord = asRecord(projectValue);
      if (!projectRecord) continue;
      const projectId = stringValue(projectRecord.projectId, projectRecord.id);
      const name = stringValue(projectRecord.name, projectRecord.title, projectId) ?? "Project";
      projects.set(projectId ?? name, {
        ...(projectId === undefined ? {} : { projectId }),
        name,
        costUsd: finiteNumber(projectRecord.costUsd, finiteNumber(projectRecord.cost)),
        totalTokens: finiteNumber(projectRecord.totalTokens, finiteNumber(projectRecord.tokens)),
      });
    }
  }

  if (totalsMutable.totalTokens === 0) {
    totalsMutable.totalTokens = totalsMutable.inputTokens + totalsMutable.outputTokens + totalsMutable.cacheReadTokens + totalsMutable.cacheWriteTokens;
  }
  totalsMutable.cacheHitRatio = totalsMutable.totalTokens === 0 ? 0 : totalsMutable.cacheReadTokens / totalsMutable.totalTokens;
  totalsMutable.activeDays = days.size;
  totalsMutable.activeRuns = totalsMutable.records;

  const providerRows = [...providers.entries()].map(([provider, value]) => ({
    provider,
    costUsd: value.costUsd,
    totalTokens: value.totalTokens,
    share: shareOf(value.costUsd, totalsMutable.costUsd),
    tokenShare: shareOf(value.totalTokens, totalsMutable.totalTokens),
    records: value.records,
    sessions: value.sessions,
  })).sort(usageProviderSort);
  const modelRows = [...models.entries()].map(([key, value]) => {
    const inputWithCache = value.inputTokens + value.cacheReadTokens + value.cacheWriteTokens;
    return {
      key,
      provider: value.provider,
      model: value.model,
      costUsd: value.costUsd,
      inputTokens: value.inputTokens,
      outputTokens: value.outputTokens,
      cacheReadTokens: value.cacheReadTokens,
      cacheWriteTokens: value.cacheWriteTokens,
      totalTokens: value.totalTokens,
      cacheHitRatio: inputWithCache === 0 ? 0 : value.cacheReadTokens / inputWithCache,
      share: shareOf(value.costUsd, totalsMutable.costUsd),
      tokenShare: shareOf(value.totalTokens, totalsMutable.totalTokens),
      records: value.records,
    };
  }).sort(usageProviderSort);
  const dailyRows = [...days.entries()].map(([date, value]) => ({
    date,
    costUsd: value.costUsd,
    totalTokens: value.totalTokens,
    byProvider: [...value.byProvider.entries()].map(([provider, providerValue]) => ({
      provider,
      costUsd: providerValue.costUsd,
      totalTokens: providerValue.totalTokens,
      share: shareOf(providerValue.costUsd, value.costUsd),
      tokenShare: shareOf(providerValue.totalTokens, value.totalTokens),
      records: 0,
      sessions: 0,
    })).sort(usageProviderSort),
  })).sort((left, right) => left.date.localeCompare(right.date));
  const projectRows = [...projects.entries()].map(([key, value]) => ({
    key,
    ...(value.projectId === undefined ? {} : { projectId: value.projectId }),
    name: value.name,
    costUsd: value.costUsd,
    totalTokens: value.totalTokens,
    share: shareOf(value.costUsd, totalsMutable.costUsd),
  })).sort(usageProviderSort);
  const sourceMessages = entriesArray(record, "sources").flatMap((sourceValue) => {
    const source = asRecord(sourceValue);
    const message = stringValue(source?.message);
    return message === undefined ? [] : [message];
  });

  return {
    valid,
    ...(stringValue(record?.sinceDay) === undefined ? {} : { sinceDay: stringValue(record?.sinceDay) }),
    ...(stringValue(record?.untilDay) === undefined ? {} : { untilDay: stringValue(record?.untilDay) }),
    ...(stringValue(record?.timeZone) === undefined ? {} : { timeZone: stringValue(record?.timeZone) }),
    totals: totalsMutable,
    daily: dailyRows,
    providers: providerRows,
    models: modelRows,
    projects: projectRows,
    rateLimits: normalizeUsageRateLimits(input, [], now),
    sourceMessages,
    accessRequestCount: entriesArray(record, "accessRequests").length,
    raw: input,
  };
}

function isoDayInTimeZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function usageWindowForRange(range: UsageRangePreset, now = new Date()): { readonly sinceDay: string; readonly untilDay: string; readonly timeZone: string } {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const untilDay = isoDayInTimeZone(now, timeZone);
  if (range === "all") return { sinceDay: "2000-01-01", untilDay, timeZone };
  const days = range === "1d" ? 1 : range === "7d" ? 7 : range === "90d" ? 90 : 30;
  const [year = 0, month = 1, dayOfMonth = 1] = untilDay.split("-").map((part) => Number.parseInt(part, 10));
  const start = new Date(Date.UTC(year, month - 1, dayOfMonth - (days - 1)));
  return { sinceDay: start.toISOString().slice(0, 10), untilDay, timeZone };
}

