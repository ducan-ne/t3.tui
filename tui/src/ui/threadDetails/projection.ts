import type {
  HostPressureLevel,
  ProjectScript,
  ThreadIssueLink,
  ThreadPullRequestLink,
} from "../../t3-bridge/index.ts";
import { T3Shared, T3State } from "../../t3-bridge/index.ts";
import type { TuiAppState } from "../types.ts";

export const THREAD_DETAILS_ITEMS = [
  { id: "workspace", label: "Workspace & branch", defaultVisible: true },
  { id: "git", label: "Git & changes", defaultVisible: true },
  { id: "usage", label: "Context & usage", defaultVisible: false },
  { id: "tasks", label: "Tasks", defaultVisible: false },
  { id: "pullRequests", label: "Pull requests", defaultVisible: true },
  { id: "issues", label: "Issues", defaultVisible: true },
  { id: "scripts", label: "Project scripts", defaultVisible: true },
  { id: "relationships", label: "Relationships", defaultVisible: true },
  { id: "machineLoad", label: "Machine load", defaultVisible: false },
] as const;

export type ThreadDetailsItemId = (typeof THREAD_DETAILS_ITEMS)[number]["id"];
export type ThreadDetailsBlockId = ThreadDetailsItemId;
export type ThreadDetailsVisibility = Readonly<Record<ThreadDetailsItemId, boolean>>;

export interface ThreadDetailsItemSettings {
  readonly threadDetailsItems?: Readonly<Record<string, boolean>>;
  readonly threadDetailsUsageEnabled?: boolean;
  readonly threadDetailsOrder?: readonly string[];
}

const ITEM_ALIASES: Readonly<Record<ThreadDetailsItemId, readonly string[]>> = {
  workspace: ["workspace", "environment", "openIn"],
  git: ["git", "gitActions", "changes"],
  usage: ["usage", "context"],
  tasks: ["tasks"],
  pullRequests: ["pullRequests", "branch"],
  issues: ["issues", "branch"],
  scripts: ["scripts"],
  relationships: ["relationships", "lineage", "sideChats"],
  machineLoad: ["machineLoad"],
};

function itemDefault(id: ThreadDetailsItemId, settings: ThreadDetailsItemSettings): boolean {
  if (id === "usage") return settings.threadDetailsUsageEnabled === true;
  return THREAD_DETAILS_ITEMS.find((item) => item.id === id)?.defaultVisible ?? true;
}

function configuredVisibility(
  settings: ThreadDetailsItemSettings,
  id: ThreadDetailsItemId,
): boolean | undefined {
  const overrides = settings.threadDetailsItems ?? {};
  for (const key of ITEM_ALIASES[id]) {
    const value = overrides[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

export function resolveThreadDetailsVisibility(
  settings: ThreadDetailsItemSettings = {},
): ThreadDetailsVisibility {
  return {
    workspace: configuredVisibility(settings, "workspace") ?? itemDefault("workspace", settings),
    git: configuredVisibility(settings, "git") ?? itemDefault("git", settings),
    usage: configuredVisibility(settings, "usage") ?? itemDefault("usage", settings),
    tasks: configuredVisibility(settings, "tasks") ?? itemDefault("tasks", settings),
    pullRequests: configuredVisibility(settings, "pullRequests") ?? itemDefault("pullRequests", settings),
    issues: configuredVisibility(settings, "issues") ?? itemDefault("issues", settings),
    scripts: configuredVisibility(settings, "scripts") ?? itemDefault("scripts", settings),
    relationships: configuredVisibility(settings, "relationships") ?? itemDefault("relationships", settings),
    machineLoad: configuredVisibility(settings, "machineLoad") ?? itemDefault("machineLoad", settings),
  };
}

export function setThreadDetailsItem(
  settings: ThreadDetailsItemSettings,
  item: ThreadDetailsItemId,
  visible: boolean,
): Record<string, boolean> {
  const { [item]: _previous, ...rest } = { ...(settings.threadDetailsItems ?? {}) };
  return visible === itemDefault(item, settings) ? rest : { ...rest, [item]: visible };
}

export const THREAD_DETAILS_BLOCK_ORDER = THREAD_DETAILS_ITEMS.map((item) => item.id);

function isDetailsBlockId(value: string): value is ThreadDetailsBlockId {
  return (THREAD_DETAILS_BLOCK_ORDER as readonly string[]).includes(value);
}

export function resolveThreadDetailsOrder(
  settings: Pick<ThreadDetailsItemSettings, "threadDetailsOrder"> = {},
): readonly ThreadDetailsBlockId[] {
  const order: ThreadDetailsBlockId[] = [];
  for (const value of settings.threadDetailsOrder ?? []) {
    if (isDetailsBlockId(value) && !order.includes(value)) order.push(value);
  }
  THREAD_DETAILS_BLOCK_ORDER.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = THREAD_DETAILS_BLOCK_ORDER[index - 1];
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  return order;
}

export function isDefaultThreadDetailsOrder(order: readonly ThreadDetailsBlockId[]): boolean {
  return order.join() === THREAD_DETAILS_BLOCK_ORDER.join();
}

export function moveThreadDetailsBlock(
  order: readonly ThreadDetailsBlockId[],
  id: ThreadDetailsBlockId,
  target: ThreadDetailsBlockId,
): readonly ThreadDetailsBlockId[] {
  const from = order.indexOf(id);
  const to = order.indexOf(target);
  if (from < 0 || to < 0 || from === to) return isDefaultThreadDetailsOrder(order) ? [] : [...order];
  const next = [...order];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return isDefaultThreadDetailsOrder(next) ? [] : next;
}

export interface ThreadDetailsWorkspaceBlock {
  readonly id: "workspace";
  readonly title: "Workspace";
  readonly environmentId: string | null;
  readonly environmentName: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly mode: "local" | "worktree";
  readonly workspaceRoot: string | null;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly branchMismatch: boolean;
}

export interface ThreadDetailsGitBlock {
  readonly id: "git";
  readonly title: "Git";
  readonly branch: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly fileCount: number;
  readonly aheadCount: number;
  readonly behindCount: number;
  readonly dirty: boolean;
  readonly openChanges: boolean;
}

export interface ThreadDetailsContextUsage {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingTokens: number | null;
  readonly autoCompactThreshold: number | null;
}

export interface ThreadDetailsTokenUsage {
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningOutputTokens: number | null;
  readonly totalProcessedTokens: number | null;
  readonly cost: { readonly amount: number; readonly currency: string } | null;
}

export interface ThreadDetailsUsageBlock {
  readonly id: "usage";
  readonly title: "Usage";
  readonly context: ThreadDetailsContextUsage | null;
  readonly tokens: ThreadDetailsTokenUsage;
}

export interface ThreadDetailsTaskStep {
  readonly id: string;
  readonly text: string;
  readonly status: "pending" | "running" | "completed";
  readonly durationMs?: number;
}

export interface ThreadDetailsTasksBlock {
  readonly id: "tasks";
  readonly title: "Tasks";
  readonly steps: readonly ThreadDetailsTaskStep[];
  readonly completedCount: number;
  readonly totalCount: number;
  readonly currentStepId: string | null;
}

export interface ThreadDetailsPullRequestRow {
  readonly key: string;
  readonly surfaceKey: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string | null;
  readonly checksState: string | null;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly headBranch: string | null;
  readonly baseBranch: string | null;
  readonly isDraft: boolean;
  readonly source: "linked" | "branch" | "workspace";
}

export interface ThreadDetailsPullRequestsBlock {
  readonly id: "pullRequests";
  readonly title: "Pull requests";
  readonly rows: readonly ThreadDetailsPullRequestRow[];
}

export interface ThreadDetailsIssueRow {
  readonly key: string;
  readonly surfaceKey: string;
  readonly displayKey: string;
  readonly title: string;
  readonly state: string;
  readonly url: string | null;
  readonly tracker: string | null;
  readonly scope: string | null;
  readonly commentCount: number | null;
  readonly source: "linked" | "workspace";
}

export interface ThreadDetailsIssuesBlock {
  readonly id: "issues";
  readonly title: "Issues";
  readonly rows: readonly ThreadDetailsIssueRow[];
}

export interface ThreadDetailsScriptsBlock {
  readonly id: "scripts";
  readonly title: "Scripts";
  readonly scripts: readonly ProjectScript[];
}

export interface ThreadDetailsRelationshipRow {
  readonly key: string;
  readonly threadId: string;
  readonly title: string;
  readonly relation: "parent" | "child";
  readonly status: string;
  readonly subagentId: string | null;
  readonly stoppable: boolean;
}

export interface ThreadDetailsRelationshipsBlock {
  readonly id: "relationships";
  readonly title: "Relationships";
  readonly rows: readonly ThreadDetailsRelationshipRow[];
}

export interface ThreadDetailsMachineLoadBlock {
  readonly id: "machineLoad";
  readonly title: "Machine load";
  readonly cpuFraction: number | null;
  readonly cpuLabel: string;
  readonly cpuPressure: HostPressureLevel;
  readonly memoryFraction: number | null;
  readonly memoryLabel: string;
  readonly memoryPressure: HostPressureLevel;
  readonly diskFreeBytes: number | null;
  readonly diskLabel: string | null;
}

export type ThreadDetailsBlock =
  | ThreadDetailsWorkspaceBlock
  | ThreadDetailsGitBlock
  | ThreadDetailsUsageBlock
  | ThreadDetailsTasksBlock
  | ThreadDetailsPullRequestsBlock
  | ThreadDetailsIssuesBlock
  | ThreadDetailsScriptsBlock
  | ThreadDetailsRelationshipsBlock
  | ThreadDetailsMachineLoadBlock;

export interface ThreadDetailsBlockMap {
  readonly workspace: ThreadDetailsWorkspaceBlock | null;
  readonly git: ThreadDetailsGitBlock | null;
  readonly usage: ThreadDetailsUsageBlock | null;
  readonly tasks: ThreadDetailsTasksBlock | null;
  readonly pullRequests: ThreadDetailsPullRequestsBlock | null;
  readonly issues: ThreadDetailsIssuesBlock | null;
  readonly scripts: ThreadDetailsScriptsBlock | null;
  readonly relationships: ThreadDetailsRelationshipsBlock | null;
  readonly machineLoad: ThreadDetailsMachineLoadBlock | null;
}

export type ThreadDetailsAction =
  | { readonly id: "open-changes"; readonly kind: "open-changes"; readonly block: "git"; readonly label: string }
  | {
      readonly id: `script:${string}`;
      readonly kind: "run-script";
      readonly block: "scripts";
      readonly label: string;
      readonly script: ProjectScript;
    }
  | {
      readonly id: `pull-request:${string}`;
      readonly kind: "open-pull-request";
      readonly block: "pullRequests";
      readonly label: string;
      readonly row: ThreadDetailsPullRequestRow;
    }
  | {
      readonly id: `issue:${string}`;
      readonly kind: "open-issue";
      readonly block: "issues";
      readonly label: string;
      readonly row: ThreadDetailsIssueRow;
    }
  | {
      readonly id: `thread:${string}`;
      readonly kind: "select-thread";
      readonly block: "relationships";
      readonly label: string;
      readonly row: ThreadDetailsRelationshipRow;
    }
  | {
      readonly id: `stop-subagent:${string}`;
      readonly kind: "stop-subagent";
      readonly block: "relationships";
      readonly label: string;
      readonly row: ThreadDetailsRelationshipRow;
    };

export interface ThreadDetailsModel {
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly environmentId: string | null;
  readonly visibility: ThreadDetailsVisibility;
  readonly order: readonly ThreadDetailsBlockId[];
  readonly blocks: ThreadDetailsBlockMap;
  readonly orderedBlocks: readonly ThreadDetailsBlockId[];
  readonly actions: readonly ThreadDetailsAction[];
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null ? value as UnknownRecord : null;
}

function stringValue(...values: readonly unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

function numberValue(...values: readonly unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return null;
}

function activeThreadSummary(state: TuiAppState) {
  return state.threads.find((thread) => thread.id === state.activeThreadId) ??
    state.threads.find((thread) => thread.projectId === state.activeProjectId) ??
    null;
}

function activeRawThread(state: TuiAppState): T3State.ModelsState.EnvironmentThreadShell | null {
  return state.rawThreadShells?.find((thread) => String(thread.id) === state.activeThreadId) ?? null;
}

function activeRawProject(state: TuiAppState, projectId: string | null): T3State.ModelsState.EnvironmentProject | null {
  return state.rawProjects?.find((project) => String(project.id) === projectId) ?? null;
}

function activeProjectSummary(state: TuiAppState, projectId: string | null) {
  return state.projects.find((project) => project.id === projectId) ?? null;
}

function isVcsStatus(value: unknown): value is {
  readonly isRepo?: boolean;
  readonly refName?: string | null;
  readonly hasWorkingTreeChanges?: boolean;
  readonly workingTree?: {
    readonly files?: readonly unknown[];
    readonly insertions?: number;
    readonly deletions?: number;
  };
  readonly branchChanges?: { readonly insertions?: number; readonly deletions?: number };
  readonly aheadCount?: number;
  readonly behindCount?: number;
  readonly pr?: unknown;
} {
  return asRecord(value) !== null;
}

function compactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 10_000) return `${Math.round(value / 100) / 10}k`;
  if (value < 999_500) return `${Math.round(value / 1_000)}k`;
  return `${Math.round(value / 100_000) / 10}m`;
}

export function formatThreadDetailsTokens(value: number | null): string {
  return value === null ? "0" : compactNumber(value);
}

export function formatThreadDetailsCost(cost: ThreadDetailsTokenUsage["cost"]): string | null {
  if (cost === null) return null;
  const maximumFractionDigits = cost.amount >= 10 ? 2 : cost.amount >= 1 ? 3 : 4;
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency: cost.currency,
    maximumFractionDigits,
  }).format(cost.amount);
}

function deriveContextUsage(state: TuiAppState): ThreadDetailsContextUsage | null {
  const snapshot = state.activeContextWindow;
  if (snapshot !== null && snapshot !== undefined) {
    const maxTokens = typeof snapshot.maxTokens === "number" && snapshot.maxTokens > 0 ? snapshot.maxTokens : null;
    return {
      usedTokens: snapshot.usedTokens ?? 0,
      maxTokens,
      usedPercentage: snapshot.usedPercentage ?? (maxTokens === null ? null : Math.min(100, ((snapshot.usedTokens ?? 0) / maxTokens) * 100)),
      remainingTokens: snapshot.remainingTokens ?? (maxTokens === null ? null : Math.max(0, maxTokens - (snapshot.usedTokens ?? 0))),
      autoCompactThreshold: snapshot.autoCompactThreshold ?? null,
    };
  }
  let latest: { readonly usedTokens: number; readonly maxTokens?: number | null; readonly autoCompactThreshold?: number; readonly updatedAt: string } | null = null;
  for (const turn of state.activeThreadProjection?.providerTurns ?? []) {
    const usage = turn.tokenUsage;
    if (usage === undefined) continue;
    if (latest === null || Date.parse(usage.updatedAt) >= Date.parse(latest.updatedAt)) latest = usage;
  }
  if (latest === null) return null;
  const maxTokens = typeof latest.maxTokens === "number" && latest.maxTokens > 0 ? latest.maxTokens : null;
  return {
    usedTokens: latest.usedTokens,
    maxTokens,
    usedPercentage: maxTokens === null ? null : Math.min(100, (latest.usedTokens / maxTokens) * 100),
    remainingTokens: maxTokens === null ? null : Math.max(0, maxTokens - latest.usedTokens),
    autoCompactThreshold: latest.autoCompactThreshold ?? null,
  };
}

function deriveTokenUsage(state: TuiAppState): ThreadDetailsTokenUsage {
  let inputTokens: number | null = null;
  let cachedInputTokens: number | null = null;
  let outputTokens: number | null = null;
  let reasoningOutputTokens: number | null = null;
  for (const turn of state.activeThreadProjection?.providerTurns ?? []) {
    const usage = turn.turnTokenUsage;
    if (usage === undefined) continue;
    if (typeof usage.inputTokens === "number") inputTokens = (inputTokens ?? 0) + usage.inputTokens;
    if (typeof usage.cachedInputTokens === "number") cachedInputTokens = (cachedInputTokens ?? 0) + usage.cachedInputTokens;
    if (typeof usage.outputTokens === "number") outputTokens = (outputTokens ?? 0) + usage.outputTokens;
    if (typeof usage.reasoningTokens === "number") reasoningOutputTokens = (reasoningOutputTokens ?? 0) + usage.reasoningTokens;
  }
  const snapshot = state.activeContextWindow;
  return {
    inputTokens: inputTokens ?? snapshot?.inputTokens ?? null,
    cachedInputTokens: cachedInputTokens ?? snapshot?.cachedInputTokens ?? null,
    outputTokens: outputTokens ?? snapshot?.outputTokens ?? null,
    reasoningOutputTokens: reasoningOutputTokens ?? snapshot?.reasoningOutputTokens ?? null,
    totalProcessedTokens: snapshot?.totalProcessedTokens ?? null,
    cost: snapshot?.cost ?? null,
  };
}

function deriveTaskSteps(state: TuiAppState): readonly ThreadDetailsTaskStep[] {
  const projection = state.activeThreadProjection;
  if (projection === null || projection === undefined) return [];
  const runOrdinals = new Map(projection.runs.map((run) => [run.id, run.ordinal] as const));
  let latest: Extract<NonNullable<typeof projection>["plans"][number], { readonly kind: "todo_list" }> | null = null;
  for (const plan of projection.plans) {
    if (plan.kind !== "todo_list" || plan.status === "superseded") continue;
    const planOrdinal = plan.runId === null ? undefined : runOrdinals.get(plan.runId);
    const latestOrdinal = latest?.runId == null ? undefined : runOrdinals.get(latest.runId);
    if (latest === null || (planOrdinal ?? -1) >= (latestOrdinal ?? -1)) {
      latest = plan;
    }
  }
  if (latest !== null && latest.steps.length > 0) return latest.steps.map((step) => ({ ...step }));
  for (let index = projection.turnItems.length - 1; index >= 0; index -= 1) {
    const item = projection.turnItems[index];
    if (item?.type === "todo_list" && item.steps.length > 0) return item.steps.map((step) => ({ ...step }));
  }
  for (let index = projection.turnItems.length - 1; index >= 0; index -= 1) {
    const item = projection.turnItems[index];
    if (item?.type !== "proposed_plan") continue;
    const lines = item.markdown.split("\n").filter((line) => /^\s*(?:[-*]\s+\[[ xX]\]|\d+\.\s+)/.test(line));
    return lines.map((line, stepIndex) => {
      const checked = /^\s*[-*]\s+\[[xX]\]/.test(line);
      const half = /^\s*[-*]\s+\[[-~]\]/.test(line);
      return {
        id: `proposed-${index}-${stepIndex}`,
        text: line.replace(/^\s*(?:[-*]\s+\[[ xX\-~]\]|\d+\.\s+)\s*/, "").trim(),
        status: checked ? "completed" as const : half ? "running" as const : "pending" as const,
      };
    }).filter((step) => step.text.length > 0);
  }
  return [];
}

function threadLinkRows(state: TuiAppState): readonly ThreadPullRequestLink[] {
  const raw = activeRawThread(state);
  const projectionThread = state.activeThreadProjection?.thread ?? null;
  const rows = [
    ...(projectionThread?.pullRequests ?? []),
    ...(raw?.pullRequests ?? []),
  ];
  const linked = projectionThread?.linkedPullRequest ?? raw?.linkedPullRequest ?? null;
  const branch = projectionThread?.branchPullRequest ?? raw?.branchPullRequest ?? null;
  const synthesized = [linked, branch].flatMap((entry) => {
    if (entry == null) return [];
    return [{
      host: "github.com",
      repository: entry.repository,
      number: entry.number,
      url: entry.url,
      source: "manual" as const,
      linkedAt: "",
      snapshot: null,
      stack: null,
    }];
  });
  const seen = new Set<string>();
  return [...rows, ...synthesized].filter((row) => {
    const key = `${row.host}:${row.repository}:${row.number}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizedPullRequestListEntries(state: TuiAppState) {
  return (state.pullRequestEntries ?? []).flatMap((entry) => {
    const record = asRecord(entry);
    if (record === null) return [];
    const number = numberValue(record.number);
    const title = stringValue(record.title);
    if (number === null || title === null) return [];
    return [{
      number,
      title,
      key: stringValue(record.key, record.id) ?? `${number}`,
      repository: stringValue(record.repository),
      projectId: stringValue(record.projectId),
      threadId: stringValue(record.threadId),
      headBranch: stringValue(record.headBranch),
      baseBranch: stringValue(record.baseBranch),
      state: stringValue(record.state) ?? "open",
      url: stringValue(record.url),
      checksState: stringValue(record.checksState, asRecord(record.checks)?.state),
      additions: numberValue(record.additions),
      deletions: numberValue(record.deletions),
      changedFiles: numberValue(record.changedFiles),
      isDraft: record.isDraft === true,
    }];
  });
}

function derivePullRequests(
  state: TuiAppState,
  branchName: string | null,
  projectId: string | null,
): readonly ThreadDetailsPullRequestRow[] {
  const entries = normalizedPullRequestListEntries(state);
  const rows: ThreadDetailsPullRequestRow[] = [];
  const seen = new Set<string>();
  const push = (row: ThreadDetailsPullRequestRow) => {
    const key = `${row.headBranch ?? ""}:${row.number}:${row.title}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };
  for (const link of threadLinkRows(state)) {
    const match = entries.find((entry) =>
      entry.number === link.number &&
      (entry.repository === null || entry.repository === link.repository)
    );
    const snapshot = link.snapshot;
    push({
      key: `${link.host}:${link.repository}:${link.number}`,
      surfaceKey: `${link.number}`,
      number: link.number,
      title: match?.title ?? snapshot?.title ?? `Pull request #${link.number}`,
      state: match?.state ?? snapshot?.state ?? "open",
      url: match?.url ?? link.url,
      checksState: match?.checksState ?? snapshot?.checksState ?? null,
      additions: match?.additions ?? snapshot?.additions ?? null,
      deletions: match?.deletions ?? snapshot?.deletions ?? null,
      changedFiles: match?.changedFiles ?? snapshot?.changedFiles ?? null,
      headBranch: match?.headBranch ?? snapshot?.headBranch ?? null,
      baseBranch: match?.baseBranch ?? snapshot?.baseBranch ?? null,
      isDraft: match?.isDraft ?? snapshot?.isDraft ?? false,
      source: "linked",
    });
  }
  const vcs = isVcsStatus(state.activeVcsStatus) ? state.activeVcsStatus : null;
  const vcsPr = asRecord(vcs?.pr);
  const vcsNumber = numberValue(vcsPr?.number);
  if (vcsPr !== null && vcsNumber !== null) {
    push({
      key: `vcs:${vcsNumber}`,
      surfaceKey: `${vcsNumber}`,
      number: vcsNumber,
      title: stringValue(vcsPr.title) ?? `Pull request #${vcsNumber}`,
      state: stringValue(vcsPr.state) ?? "open",
      url: stringValue(vcsPr.url),
      checksState: null,
      additions: null,
      deletions: null,
      changedFiles: null,
      headBranch: stringValue(vcsPr.headRef),
      baseBranch: stringValue(vcsPr.baseRef),
      isDraft: vcsPr.isDraft === true,
      source: "branch",
    });
  }
  if (rows.length === 0) {
    for (const entry of entries) {
      const related =
        (branchName !== null && entry.headBranch === branchName) ||
        (projectId !== null && entry.projectId === projectId) ||
        (state.activeThreadId !== null && entry.threadId === state.activeThreadId);
      if (!related) continue;
      push({
        key: entry.key,
        surfaceKey: `${entry.number}`,
        number: entry.number,
        title: entry.title,
        state: entry.state,
        url: entry.url,
        checksState: entry.checksState,
        additions: entry.additions,
        deletions: entry.deletions,
        changedFiles: entry.changedFiles,
        headBranch: entry.headBranch,
        baseBranch: entry.baseBranch,
        isDraft: entry.isDraft,
        source: branchName !== null && entry.headBranch === branchName ? "branch" : "workspace",
      });
    }
  }
  return rows;
}

function threadIssueLinks(state: TuiAppState): readonly ThreadIssueLink[] {
  const raw = activeRawThread(state);
  const projectionThread = state.activeThreadProjection?.thread ?? null;
  const rows = [...(projectionThread?.issues ?? []), ...(raw?.issues ?? [])];
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.tracker}:${row.host}:${row.scope}:${row.key}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizedIssueEntries(state: TuiAppState) {
  return (state.issueEntries ?? []).flatMap((entry) => {
    const record = asRecord(entry);
    if (record === null) return [];
    const title = stringValue(record.title);
    const key = stringValue(record.key, record.id, record.displayKey);
    if (title === null || key === null) return [];
    const stateRecord = asRecord(record.state);
    return [{
      key,
      displayKey: stringValue(record.displayKey, record.key) ?? key,
      title,
      state: stringValue(stateRecord?.name, typeof record.state === "string" ? record.state : null, stateRecord?.category) ?? "open",
      url: stringValue(record.url),
      tracker: stringValue(record.tracker),
      scope: stringValue(record.scope),
      projectId: stringValue(record.projectId),
      commentCount: numberValue(record.commentCount),
    }];
  });
}

function deriveIssues(state: TuiAppState, projectId: string | null): readonly ThreadDetailsIssueRow[] {
  const entries = normalizedIssueEntries(state);
  const rows: ThreadDetailsIssueRow[] = [];
  const seen = new Set<string>();
  const push = (row: ThreadDetailsIssueRow) => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };
  for (const link of threadIssueLinks(state)) {
    const match = entries.find((entry) => entry.key === link.key || entry.displayKey === link.displayKey || entry.url === link.url);
    push({
      key: link.key,
      surfaceKey: link.displayKey,
      displayKey: link.displayKey,
      title: match?.title ?? link.title,
      state: match?.state ?? "open",
      url: match?.url ?? link.url,
      tracker: link.tracker,
      scope: link.scope,
      commentCount: match?.commentCount ?? null,
      source: "linked",
    });
  }
  if (rows.length === 0) {
    for (const entry of entries) {
      if (projectId !== null && entry.projectId !== null && entry.projectId !== projectId) continue;
      push({
        key: entry.key,
        surfaceKey: entry.displayKey,
        displayKey: entry.displayKey,
        title: entry.title,
        state: entry.state,
        url: entry.url,
        tracker: entry.tracker,
        scope: entry.scope,
        commentCount: entry.commentCount,
        source: "workspace",
      });
    }
  }
  return rows;
}

function deriveRelationships(state: TuiAppState): readonly ThreadDetailsRelationshipRow[] {
  const activeId = state.activeThreadId;
  if (activeId === null) return [];
  const rows: ThreadDetailsRelationshipRow[] = [];
  const seen = new Set<string>();
  const titleFor = (threadId: string, fallback: string | null): string =>
    state.rawThreadShells?.find((thread) => String(thread.id) === threadId)?.title ??
    state.threads.find((thread) => thread.id === threadId)?.title ??
    fallback ??
    threadId;
  const push = (row: ThreadDetailsRelationshipRow) => {
    const key = `${row.relation}:${row.threadId}:${row.subagentId ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };
  const lineage = state.activeThreadProjection?.thread.lineage ?? activeRawThread(state)?.lineage ?? null;
  if (lineage?.parentThreadId != null) {
    const parentId = String(lineage.parentThreadId);
    push({
      key: `parent:${parentId}`,
      threadId: parentId,
      title: titleFor(parentId, "Parent thread"),
      relation: "parent",
      status: lineage.relationshipToParent ?? "parent",
      subagentId: null,
      stoppable: false,
    });
  }
  const subagents = state.activeTurnSubagents?.subagents ?? state.activeThreadProjection?.subagents ?? [];
  for (const subagent of subagents) {
    if (subagent.childThreadId === null) continue;
    const childId = String(subagent.childThreadId);
    const active = subagent.status === "pending" || subagent.status === "running" || subagent.status === "waiting";
    push({
      key: `child:${childId}:${String(subagent.id)}`,
      threadId: childId,
      title: titleFor(childId, subagent.title ?? subagent.prompt ?? "Subagent"),
      relation: "child",
      status: subagent.status,
      subagentId: String(subagent.id),
      stoppable: active,
    });
  }
  for (const shell of state.rawThreadShells ?? []) {
    if (String(shell.lineage.parentThreadId ?? "") !== activeId) continue;
    const childId = String(shell.id);
    push({
      key: `child:${childId}`,
      threadId: childId,
      title: shell.title,
      relation: "child",
      status: shell.runtime?.status ?? shell.latestRun?.status ?? "active",
      subagentId: null,
      stoppable: false,
    });
  }
  return rows;
}

function percentMetric(record: UnknownRecord, names: readonly string[]): number | null {
  for (const name of names) {
    const value = numberValue(record[name]);
    if (value === null) continue;
    if (value <= 1) return Math.max(0, Math.min(1, value));
    if (value <= 100) return Math.max(0, Math.min(1, value / 100));
  }
  return null;
}

function pressureFallback(level: HostPressureLevel): number | null {
  if (level === "severe") return 0.92;
  if (level === "elevated") return 0.68;
  return null;
}

function pressureLabel(fraction: number | null, level: HostPressureLevel, calm: string): string {
  if (fraction !== null) return `${Math.round(fraction * 100)}%`;
  return level === "none" ? calm : level;
}

function deriveMachineLoad(state: TuiAppState): ThreadDetailsMachineLoadBlock | null {
  const pressure = state.serverConfig?.hostPressure;
  if (pressure === undefined) return null;
  const record = asRecord(pressure) ?? {};
  const nested = asRecord(record.resources) ?? asRecord(record.hostResources) ?? asRecord(record.snapshot) ?? {};
  const cpuFraction =
    percentMetric(record, ["cpuUtilization", "cpuUsedPercent", "cpuPercent", "cpuFraction"]) ??
    percentMetric(nested, ["cpuUtilization", "cpuUsedPercent", "cpuPercent"]) ??
    pressureFallback(pressure.cpu);
  let memoryFraction =
    percentMetric(record, ["memoryUtilization", "memoryUsedPercent", "memoryPercent", "memoryFraction"]) ??
    percentMetric(nested, ["memoryUtilization", "memoryUsedPercent", "memoryPercent"]);
  const totalMemory = numberValue(record.totalMemoryBytes, nested.totalMemoryBytes);
  const availableMemory = numberValue(record.availableMemoryBytes, nested.availableMemoryBytes);
  const usedMemory = numberValue(record.usedMemoryBytes, nested.usedMemoryBytes, totalMemory !== null && availableMemory !== null ? totalMemory - availableMemory : null);
  if (memoryFraction === null && totalMemory !== null && totalMemory > 0 && usedMemory !== null) {
    memoryFraction = Math.max(0, Math.min(1, usedMemory / totalMemory));
  }
  memoryFraction ??= pressureFallback(pressure.memory);
  const diskFree = pressure.diskFreeBytes;
  return {
    id: "machineLoad",
    title: "Machine load",
    cpuFraction,
    cpuLabel: pressureLabel(cpuFraction, pressure.cpu, "calm"),
    cpuPressure: pressure.cpu,
    memoryFraction,
    memoryLabel: pressureLabel(memoryFraction, pressure.memory, "calm"),
    memoryPressure: pressure.memory,
    diskFreeBytes: diskFree,
    diskLabel: diskFree === null ? null : `${formatThreadDetailsBytes(diskFree)} free`,
  };
}

export function formatThreadDetailsBytes(value: number): string {
  if (Math.round(value) < 1024) return `${Math.round(value)} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let scaled = value / 1024;
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const digits = scaled < 10 ? 2 : scaled < 100 ? 1 : 0;
  return `${scaled.toFixed(digits)} ${units[unit]}`;
}

function buildWorkspace(state: TuiAppState, thread: ReturnType<typeof activeThreadSummary>, projectId: string | null): ThreadDetailsWorkspaceBlock | null {
  if (thread === null) return null;
  const rawThread = activeRawThread(state);
  const projectionThread = state.activeThreadProjection?.thread ?? null;
  const rawProject = activeRawProject(state, projectId);
  const project = activeProjectSummary(state, projectId);
  const environmentId = thread.environmentId ?? project?.environmentId ?? rawProject?.environmentId ?? state.activeEnvironmentId ?? null;
  const environment = state.environments?.find((entry) => entry.environmentId === environmentId);
  const branch = thread.branch ?? rawThread?.branch ?? projectionThread?.branch ?? null;
  const vcs = isVcsStatus(state.activeVcsStatus) ? state.activeVcsStatus : null;
  const worktreePath = thread.worktreePath ?? rawThread?.worktreePath ?? projectionThread?.worktreePath ?? null;
  return {
    id: "workspace",
    title: "Workspace",
    environmentId: environmentId === null ? null : String(environmentId),
    environmentName: environment?.label ?? state.connection.environmentName ?? null,
    projectId,
    projectName: project?.title ?? rawProject?.title ?? null,
    mode: worktreePath === null ? "local" : "worktree",
    workspaceRoot: rawProject?.workspaceRoot ?? project?.workspaceRoot ?? null,
    worktreePath,
    branch,
    branchMismatch: Boolean(branch && vcs?.refName && branch !== vcs.refName),
  };
}

function buildGit(state: TuiAppState, branch: string | null): ThreadDetailsGitBlock | null {
  const vcs = isVcsStatus(state.activeVcsStatus) ? state.activeVcsStatus : null;
  const diffAdditions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
  const diffDeletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);
  const additions = state.diffFiles.length > 0
    ? diffAdditions
    : vcs?.branchChanges?.insertions ?? vcs?.workingTree?.insertions ?? 0;
  const deletions = state.diffFiles.length > 0
    ? diffDeletions
    : vcs?.branchChanges?.deletions ?? vcs?.workingTree?.deletions ?? 0;
  const fileCount = state.diffFiles.length > 0 ? state.diffFiles.length : vcs?.workingTree?.files?.length ?? 0;
  const dirty = state.diffFiles.length > 0 || vcs?.hasWorkingTreeChanges === true || additions + deletions > 0;
  if (branch === null && vcs?.isRepo !== true && state.diffFiles.length === 0) return null;
  return {
    id: "git",
    title: "Git",
    branch,
    additions,
    deletions,
    fileCount,
    aheadCount: vcs?.aheadCount ?? 0,
    behindCount: vcs?.behindCount ?? 0,
    dirty,
    openChanges: true,
  };
}

function buildUsage(state: TuiAppState): ThreadDetailsUsageBlock | null {
  const context = deriveContextUsage(state);
  const tokens = deriveTokenUsage(state);
  const hasTokens = tokens.inputTokens !== null || tokens.outputTokens !== null || tokens.cachedInputTokens !== null || tokens.totalProcessedTokens !== null || tokens.cost !== null;
  if (context === null && !hasTokens) return null;
  return { id: "usage", title: "Usage", context, tokens };
}

function buildTasks(state: TuiAppState): ThreadDetailsTasksBlock | null {
  const steps = deriveTaskSteps(state);
  if (steps.length === 0) return null;
  const current = steps.find((step) => step.status === "running") ?? steps.find((step) => step.status === "pending") ?? null;
  return {
    id: "tasks",
    title: "Tasks",
    steps,
    completedCount: steps.filter((step) => step.status === "completed").length,
    totalCount: steps.length,
    currentStepId: current?.id ?? null,
  };
}

function buildScripts(state: TuiAppState, projectId: string | null): ThreadDetailsScriptsBlock | null {
  const rawProject = activeRawProject(state, projectId);
  if (rawProject === null) return null;
  const scripts = state.serverConfig
    ? T3Shared.ProjectScripts.resolveProjectScripts(state.serverConfig.settings, {
        id: rawProject.id,
        scripts: rawProject.scripts,
      })
    : rawProject.scripts;
  if (scripts.length === 0) return null;
  return { id: "scripts", title: "Scripts", scripts };
}

function blockHasContent(block: ThreadDetailsBlock | null): block is ThreadDetailsBlock {
  return block !== null;
}

export function deriveThreadDetailsModel(state: TuiAppState): ThreadDetailsModel {
  const thread = activeThreadSummary(state);
  const projectId = thread?.projectId ?? state.activeProjectId;
  const workspace = buildWorkspace(state, thread, projectId);
  const branch = workspace?.branch ?? (isVcsStatus(state.activeVcsStatus) ? state.activeVcsStatus.refName ?? null : null);
  const git = buildGit(state, branch);
  const usage = buildUsage(state);
  const tasks = buildTasks(state);
  const pullRequestRows = derivePullRequests(state, branch, projectId);
  const issueRows = deriveIssues(state, projectId);
  const scripts = buildScripts(state, projectId);
  const relationshipRows = deriveRelationships(state);
  const machineLoad = deriveMachineLoad(state);
  const blocks: ThreadDetailsBlockMap = {
    workspace,
    git,
    usage,
    tasks,
    pullRequests: pullRequestRows.length > 0 ? { id: "pullRequests", title: "Pull requests", rows: pullRequestRows } : null,
    issues: issueRows.length > 0 ? { id: "issues", title: "Issues", rows: issueRows } : null,
    scripts,
    relationships: relationshipRows.length > 0 ? { id: "relationships", title: "Relationships", rows: relationshipRows } : null,
    machineLoad,
  };
  const visibility = resolveThreadDetailsVisibility(state.clientSettings ?? {});
  const order = resolveThreadDetailsOrder(state.clientSettings ?? {});
  const orderedBlocks = order.filter((id) => visibility[id] && blockHasContent(blocks[id]));
  const actions: ThreadDetailsAction[] = [];
  if (orderedBlocks.includes("git") && git?.openChanges === true) {
    actions.push({ id: "open-changes", kind: "open-changes", block: "git", label: "Open Changes" });
  }
  if (orderedBlocks.includes("scripts")) {
    for (const script of scripts?.scripts ?? []) {
      actions.push({ id: `script:${script.id}`, kind: "run-script", block: "scripts", label: `▶ Run ${script.name}`, script });
    }
  }
  if (orderedBlocks.includes("pullRequests")) {
    for (const row of pullRequestRows) {
      actions.push({ id: `pull-request:${row.key}`, kind: "open-pull-request", block: "pullRequests", label: `Open PR #${row.number}`, row });
    }
  }
  if (orderedBlocks.includes("issues")) {
    for (const row of issueRows) {
      actions.push({ id: `issue:${row.key}`, kind: "open-issue", block: "issues", label: `Open issue ${row.displayKey}`, row });
    }
  }
  if (orderedBlocks.includes("relationships")) {
    for (const row of relationshipRows) {
      actions.push({ id: `thread:${row.key}`, kind: "select-thread", block: "relationships", label: `Open ${row.title}`, row });
      if (row.stoppable) {
        actions.push({ id: `stop-subagent:${row.key}`, kind: "stop-subagent", block: "relationships", label: `Stop ${row.title}`, row });
      }
    }
  }
  return {
    threadId: thread?.id ?? state.activeThreadId,
    projectId,
    environmentId: workspace?.environmentId ?? null,
    visibility,
    order,
    blocks,
    orderedBlocks,
    actions,
  };
}
