import type {
  HostPressureLevel,
  ProjectScript,
  T3ProjectFileScript,
  ThreadIssueLink,
  ThreadPullRequestLink,
} from "../../t3-bridge/index.ts";
import { T3Shared, T3State } from "../../t3-bridge/index.ts";
import { normalizeUsageRateLimits, type UsageRateLimitWindow } from "../../state/workspaceProjection.ts";
import { tuiCommandChordLabel } from "../../platform/keybindings.ts";
import { commandForProjectScript, importableFileScripts } from "../../state/projectScripts.ts";
import type { TuiAppState } from "../types.ts";

export const THREAD_DETAILS_ITEMS = [
  { id: "environment", label: "Environment", defaultVisible: true },
  { id: "workspace", label: "Local checkout or worktree", defaultVisible: true },
  { id: "openIn", label: "Open in editor", defaultVisible: true },
  { id: "scripts", label: "Project scripts", defaultVisible: true },
  { id: "branch", label: "Branch and pull request", defaultVisible: true },
  { id: "gitActions", label: "Git actions", defaultVisible: false },
  { id: "repositories", label: "Repositories", defaultVisible: true },
  { id: "changes", label: "Changes", defaultVisible: true },
  { id: "servers", label: "Servers", defaultVisible: true },
  { id: "automations", label: "Automations", defaultVisible: true },
  { id: "lineage", label: "Lineage", defaultVisible: true },
  { id: "sideChats", label: "Side chats", defaultVisible: true },
  { id: "tasks", label: "Agent tasks", defaultVisible: false },
  { id: "usage", label: "Usage limits", defaultVisible: false },
  { id: "context", label: "Context window", defaultVisible: false },
  { id: "machineLoad", label: "Machine load", defaultVisible: false },
] as const;

export type ThreadDetailsItemId = (typeof THREAD_DETAILS_ITEMS)[number]["id"];
export type ThreadDetailsVisibility = Readonly<Record<ThreadDetailsItemId, boolean>>;

export interface ThreadDetailsItemSettings {
  readonly threadDetailsItems?: Readonly<Record<string, boolean>>;
  readonly threadDetailsUsageEnabled?: boolean;
  readonly threadDetailsOrder?: readonly string[];
}

// Items split out of an older one start as that one was set, until changed here.
const SPLIT_FROM = { repositories: "gitActions", workspace: "environment" } as const;

function itemDefault(id: ThreadDetailsItemId, settings: ThreadDetailsItemSettings): boolean {
  if (id === "usage" || id === "context") return settings.threadDetailsUsageEnabled === true;
  if (id === "repositories" || id === "workspace") return settings.threadDetailsItems?.[SPLIT_FROM[id]] ?? true;
  return THREAD_DETAILS_ITEMS.find((item) => item.id === id)?.defaultVisible ?? true;
}

function configuredVisibility(
  settings: ThreadDetailsItemSettings,
  id: ThreadDetailsItemId,
): boolean | undefined {
  const value = settings.threadDetailsItems?.[id];
  return typeof value === "boolean" ? value : undefined;
}

export function resolveThreadDetailsVisibility(
  settings: ThreadDetailsItemSettings = {},
): ThreadDetailsVisibility {
  return {
    environment: configuredVisibility(settings, "environment") ?? itemDefault("environment", settings),
    workspace: configuredVisibility(settings, "workspace") ?? itemDefault("workspace", settings),
    openIn: configuredVisibility(settings, "openIn") ?? itemDefault("openIn", settings),
    scripts: configuredVisibility(settings, "scripts") ?? itemDefault("scripts", settings),
    branch: configuredVisibility(settings, "branch") ?? itemDefault("branch", settings),
    gitActions: configuredVisibility(settings, "gitActions") ?? itemDefault("gitActions", settings),
    repositories: configuredVisibility(settings, "repositories") ?? itemDefault("repositories", settings),
    changes: configuredVisibility(settings, "changes") ?? itemDefault("changes", settings),
    servers: configuredVisibility(settings, "servers") ?? itemDefault("servers", settings),
    automations: configuredVisibility(settings, "automations") ?? itemDefault("automations", settings),
    lineage: configuredVisibility(settings, "lineage") ?? itemDefault("lineage", settings),
    sideChats: configuredVisibility(settings, "sideChats") ?? itemDefault("sideChats", settings),
    tasks: configuredVisibility(settings, "tasks") ?? itemDefault("tasks", settings),
    usage: configuredVisibility(settings, "usage") ?? itemDefault("usage", settings),
    context: configuredVisibility(settings, "context") ?? itemDefault("context", settings),
    machineLoad: configuredVisibility(settings, "machineLoad") ?? itemDefault("machineLoad", settings),
  };
}

export function setThreadDetailsItem(
  settings: ThreadDetailsItemSettings,
  item: ThreadDetailsItemId,
  visible: boolean,
): Record<string, boolean> {
  const { [item]: _previous, ...rest } = { ...(settings.threadDetailsItems ?? {}) };
  const next = visible === itemDefault(item, settings) ? rest : { ...rest, [item]: visible };
  // Changing the older item would otherwise change the split one's default with it.
  const split = Object.entries(SPLIT_FROM).find(([, from]) => from === item)?.[0];
  return split !== undefined && rest[split] === undefined
    ? { ...next, [split]: settings.threadDetailsItems?.[item] ?? true }
    : next;
}

export function isDefaultThreadDetailsVisibility(visibility: ThreadDetailsVisibility): boolean {
  return THREAD_DETAILS_ITEMS.every((item) => visibility[item.id] === item.defaultVisible);
}

export const RESET_THREAD_DETAILS_ITEMS = {
  threadDetailsItems: {},
  threadDetailsOrder: [],
  threadDetailsUsageEnabled: false,
} as const;

export const THREAD_DETAILS_BLOCKS = [
  { id: "environment", group: "workspace", label: "Environment" },
  { id: "workspace", group: "workspace", label: "Local checkout or worktree" },
  { id: "openIn", group: "workspace", label: "Open in editor" },
  { id: "scripts", group: "workspace", label: "Project scripts" },
  { id: "branch", group: "versionControl", label: "Branch and pull request" },
  { id: "git", group: "versionControl", label: "Git actions" },
  { id: "repositories", group: "versionControl", label: "Repositories" },
  { id: "servers", group: null, label: "Servers" },
  { id: "automations", group: null, label: "Automations" },
  { id: "relationships", group: null, label: "Lineage and side chats" },
  { id: "tasks", group: null, label: "Agent tasks" },
  { id: "usage", group: null, label: "Usage limits" },
  { id: "context", group: null, label: "Context window" },
  { id: "machineLoad", group: null, label: "Machine load" },
] as const;

export type ThreadDetailsBlockId = (typeof THREAD_DETAILS_BLOCKS)[number]["id"];
export type ThreadDetailsBlockGroup = (typeof THREAD_DETAILS_BLOCKS)[number]["group"];

export const THREAD_DETAILS_BLOCK_ORDER = THREAD_DETAILS_BLOCKS.map((block) => block.id);

function normalizeBlockId(value: string): ThreadDetailsBlockId | null {
  return (THREAD_DETAILS_BLOCK_ORDER as readonly string[]).includes(value)
    ? (value as ThreadDetailsBlockId)
    : null;
}

export function resolveThreadDetailsOrder(
  settings: Pick<ThreadDetailsItemSettings, "threadDetailsOrder"> = {},
): readonly ThreadDetailsBlockId[] {
  const order: ThreadDetailsBlockId[] = [];
  for (const value of settings.threadDetailsOrder ?? []) {
    const normalized = normalizeBlockId(value);
    if (normalized !== null && !order.includes(normalized)) order.push(normalized);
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

export function shiftThreadDetailsBlock(
  order: readonly ThreadDetailsBlockId[],
  id: ThreadDetailsBlockId,
  delta: -1 | 1,
  visibleBlocks?: readonly ThreadDetailsBlockId[],
): readonly ThreadDetailsBlockId[] {
  if (visibleBlocks !== undefined && visibleBlocks.length > 0) {
    const visibleIndex = visibleBlocks.indexOf(id);
    if (visibleIndex < 0) return isDefaultThreadDetailsOrder(order) ? [] : [...order];
    const targetVisibleIndex = visibleIndex + delta;
    if (targetVisibleIndex < 0 || targetVisibleIndex >= visibleBlocks.length) {
      return isDefaultThreadDetailsOrder(order) ? [] : [...order];
    }
    const target = visibleBlocks[targetVisibleIndex];
    if (target === undefined) return isDefaultThreadDetailsOrder(order) ? [] : [...order];
    return moveThreadDetailsBlock(order, id, target);
  }
  const index = order.indexOf(id);
  if (index < 0) return isDefaultThreadDetailsOrder(order) ? [] : [...order];
  const targetIndex = index + delta;
  if (targetIndex < 0 || targetIndex >= order.length) {
    return isDefaultThreadDetailsOrder(order) ? [] : [...order];
  }
  const target = order[targetIndex];
  if (target === undefined) return isDefaultThreadDetailsOrder(order) ? [] : [...order];
  return moveThreadDetailsBlock(order, id, target);
}

export type ThreadDetailsCardDensity = "full" | "compact" | "essential";

export function resolveThreadDetailsCardDensity(
  availableRows: number,
  content?: { readonly full: number; readonly compact: number },
): ThreadDetailsCardDensity {
  if (content !== undefined) {
    if (content.full === 0 || content.full <= availableRows) return "full";
    if (content.compact === 0 || content.compact <= availableRows) return "compact";
    return "essential";
  }
  if (availableRows >= 24) return "full";
  if (availableRows >= 16) return "compact";
  return "essential";
}

export interface ThreadDetailsEnvironmentBlock {
  readonly id: "environment";
  readonly environmentId: string | null;
  readonly environmentName: string | null;
  readonly envLocked: boolean;
  readonly projectId: string | null;
  readonly projectName: string | null;
  readonly mode: "local" | "worktree";
  readonly workspaceRoot: string | null;
  readonly worktreePath: string | null;
  readonly branch: string | null;
}

export interface ThreadDetailsOpenInBlock {
  readonly id: "openIn";
  readonly cwd: string;
}

export interface ThreadDetailsScriptRow {
  readonly script: ProjectScript;
  /** Web's `projectScriptMenuLabel`: the name, with "(setup)" and "(on settle)" when it has those roles. */
  readonly label: string;
  /** The terminal chord bound to `script.<id>.run`, as the actions menu shows it. */
  readonly chord: string | null;
}

export interface ThreadDetailsScriptsBlock {
  readonly id: "scripts";
  readonly scripts: readonly ProjectScript[];
  readonly rows: readonly ThreadDetailsScriptRow[];
  /** The project's `t3.json` actions it does not have yet: the menu's "From t3.json" imports. */
  readonly importable: readonly T3ProjectFileScript[];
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

export interface ThreadDetailsBranchBlock {
  readonly id: "branch";
  readonly branch: string | null;
  readonly availableBranches: readonly string[];
  readonly branchMismatch: boolean;
  readonly pullRequests: readonly ThreadDetailsPullRequestRow[];
  readonly issues: readonly ThreadDetailsIssueRow[];
}

export interface ThreadDetailsGitBlock {
  readonly id: "git";
  readonly branch: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly fileCount: number;
  readonly aheadCount: number;
  readonly behindCount: number;
  readonly dirty: boolean;
  readonly openChanges: boolean;
  readonly showActions: boolean;
  readonly showChanges: boolean;
}

export interface ThreadDetailsRepositoriesBlock {
  readonly id: "repositories";
  readonly folders: readonly string[];
}

export interface ThreadDetailsServerRow {
  readonly key: string;
  readonly label: string;
  readonly status: string;
}

export interface ThreadDetailsServersBlock {
  readonly id: "servers";
  readonly rows: readonly ThreadDetailsServerRow[];
}

export interface ThreadDetailsAutomationRow {
  readonly key: string;
  readonly label: string;
  readonly status: string;
}

export interface ThreadDetailsAutomationsBlock {
  readonly id: "automations";
  readonly rows: readonly ThreadDetailsAutomationRow[];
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
  readonly rows: readonly ThreadDetailsRelationshipRow[];
}

export interface ThreadDetailsTaskStep {
  readonly id: string;
  readonly text: string;
  readonly status: "pending" | "running" | "completed";
  readonly durationMs?: number;
}

export interface ThreadDetailsTasksBlock {
  readonly id: "tasks";
  readonly steps: readonly ThreadDetailsTaskStep[];
  readonly completedCount: number;
  readonly totalCount: number;
  readonly currentStepId: string | null;
}

export interface ThreadDetailsUsageBlock {
  readonly id: "usage";
  /** The active provider's name, heading its limits. */
  readonly provider: string;
  readonly windows: readonly UsageRateLimitWindow[];
  /** The general weekly limits, which stand for the group while it is closed. */
  readonly weekly: readonly UsageRateLimitWindow[];
}

export interface ThreadDetailsContextBlock {
  readonly id: "context";
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingTokens: number | null;
  readonly autoCompactThreshold: number | null;
}

export interface ThreadDetailsMachineLoadBlock {
  readonly id: "machineLoad";
  readonly cpuFraction: number | null;
  readonly cpuLabel: string;
  readonly cpuPressure: HostPressureLevel;
  readonly memoryFraction: number | null;
  readonly memoryLabel: string;
  readonly memoryPressure: HostPressureLevel;
  readonly diskFraction: number | null;
  readonly diskFreeBytes: number | null;
  readonly diskLabel: string | null;
  readonly diskPressure: HostPressureLevel;
}

export type ThreadDetailsBlock =
  | ThreadDetailsEnvironmentBlock
  | ThreadDetailsOpenInBlock
  | ThreadDetailsScriptsBlock
  | ThreadDetailsBranchBlock
  | ThreadDetailsGitBlock
  | ThreadDetailsRepositoriesBlock
  | ThreadDetailsServersBlock
  | ThreadDetailsAutomationsBlock
  | ThreadDetailsRelationshipsBlock
  | ThreadDetailsTasksBlock
  | ThreadDetailsUsageBlock
  | ThreadDetailsContextBlock
  | ThreadDetailsMachineLoadBlock;

export interface ThreadDetailsBlockMap {
  readonly environment: ThreadDetailsEnvironmentBlock | null;
  /** The checkout the thread runs in: web's `panelSection="workspace"` of the same toolbar. */
  readonly workspace: ThreadDetailsEnvironmentBlock | null;
  readonly openIn: ThreadDetailsOpenInBlock | null;
  readonly scripts: ThreadDetailsScriptsBlock | null;
  readonly branch: ThreadDetailsBranchBlock | null;
  readonly git: ThreadDetailsGitBlock | null;
  readonly repositories: ThreadDetailsRepositoriesBlock | null;
  readonly servers: ThreadDetailsServersBlock | null;
  readonly automations: ThreadDetailsAutomationsBlock | null;
  readonly relationships: ThreadDetailsRelationshipsBlock | null;
  readonly tasks: ThreadDetailsTasksBlock | null;
  readonly usage: ThreadDetailsUsageBlock | null;
  readonly context: ThreadDetailsContextBlock | null;
  readonly machineLoad: ThreadDetailsMachineLoadBlock | null;
}

export interface ThreadDetailsModel {
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly environmentId: string | null;
  readonly isDraft: boolean;
  readonly visibility: ThreadDetailsVisibility;
  readonly order: readonly ThreadDetailsBlockId[];
  readonly blocks: ThreadDetailsBlockMap;
  readonly orderedBlocks: readonly ThreadDetailsBlockId[];
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null ? (value as UnknownRecord) : null;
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
  return (
    state.threads.find((thread) => thread.id === state.activeThreadId) ??
    state.threads.find((thread) => thread.projectId === state.activeProjectId) ??
    null
  );
}

function activeRawThread(state: TuiAppState): T3State.ModelsState.EnvironmentThreadShell | null {
  return state.rawThreadShells?.find((thread) => String(thread.id) === state.activeThreadId) ?? null;
}

function activeRawProject(
  state: TuiAppState,
  projectId: string | null,
): T3State.ModelsState.EnvironmentProject | null {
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

export function formatTaskDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

/**
 * The context window belongs to the current conversation. While the picked provider cannot carry it on, the next
 * message starts from a handoff, so web shows none.
 */
function providerChangePending(state: TuiAppState): boolean {
  const projection = state.activeThreadProjection;
  const picked = state.composerControls?.provider;
  const providers = state.serverConfig?.providers ?? [];
  const current = projection?.providerThreads.find((thread) => thread.id === projection.thread.activeProviderThreadId);
  const next = providers.find((provider) => provider.instanceId === picked);
  return (
    current !== undefined &&
    next !== undefined &&
    !T3State.HandoffState.canContinueConversation(current.providerInstanceId, next.instanceId, providers)
  );
}

function deriveContextBlock(state: TuiAppState): ThreadDetailsContextBlock | null {
  if (providerChangePending(state)) return null;
  const snapshot = state.activeContextWindow;
  if (snapshot !== null && snapshot !== undefined) {
    const maxTokens =
      typeof snapshot.maxTokens === "number" && snapshot.maxTokens > 0 ? snapshot.maxTokens : null;
    const usedTokens = snapshot.usedTokens ?? 0;
    return {
      id: "context",
      usedTokens,
      maxTokens,
      usedPercentage:
        snapshot.usedPercentage ??
        (maxTokens === null ? null : Math.min(100, (usedTokens / maxTokens) * 100)),
      remainingTokens:
        snapshot.remainingTokens ?? (maxTokens === null ? null : Math.max(0, maxTokens - usedTokens)),
      autoCompactThreshold: snapshot.autoCompactThreshold ?? null,
    };
  }
  let latest: {
    readonly usedTokens: number;
    readonly maxTokens?: number | null;
    readonly autoCompactThreshold?: number;
    readonly updatedAt: string;
  } | null = null;
  for (const turn of state.activeThreadProjection?.providerTurns ?? []) {
    const usage = turn.tokenUsage;
    if (usage === undefined) continue;
    if (latest === null || Date.parse(usage.updatedAt) >= Date.parse(latest.updatedAt)) latest = usage;
  }
  if (latest === null) return null;
  const maxTokens =
    typeof latest.maxTokens === "number" && latest.maxTokens > 0 ? latest.maxTokens : null;
  return {
    id: "context",
    usedTokens: latest.usedTokens,
    maxTokens,
    usedPercentage: maxTokens === null ? null : Math.min(100, (latest.usedTokens / maxTokens) * 100),
    remainingTokens: maxTokens === null ? null : Math.max(0, maxTokens - latest.usedTokens),
    autoCompactThreshold: latest.autoCompactThreshold ?? null,
  };
}

const PROVIDER_FAMILY_ALIASES: Record<string, readonly string[]> = {
  claudeagent: ["claudeagent", "claude", "anthropic"],
  claude: ["claudeagent", "claude", "anthropic"],
  anthropic: ["claudeagent", "claude", "anthropic"],
  codex: ["codex", "openai"],
  openai: ["codex", "openai"],
  gemini: ["gemini", "google"],
  google: ["gemini", "google"],
};

function providerAliasesFor(value: string): readonly string[] {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return PROVIDER_FAMILY_ALIASES[normalized] ?? [value.toLowerCase()];
}

function resolveActiveProviderTarget(state: TuiAppState): {
  readonly environmentId: string | null;
  readonly instanceId: string | null;
  readonly driver: string | null;
  readonly displayName: string | null;
} {
  const isDraft = state.activeDraft != null;
  const projectionThread = isDraft ? null : (state.activeThreadProjection?.thread ?? null);
  const rawThread = isDraft ? null : activeRawThread(state);
  const draftRecord = asRecord(state.activeDraft);
  const rawModelSelection =
    asRecord(projectionThread?.modelSelection) ??
    asRecord(rawThread?.modelSelection) ??
    asRecord(draftRecord?.modelSelection) ??
    null;
  const instanceId = stringValue(rawModelSelection?.providerInstanceId);
  const providers = state.serverConfig?.providers ?? [];
  const matchedProvider =
    instanceId !== null
      ? providers.find((entry) => String(entry.instanceId) === instanceId)
      : undefined;
  const driver =
    matchedProvider?.driver ??
    stringValue(rawModelSelection?.provider, state.composerControls?.provider) ??
    null;
  const displayName = matchedProvider?.displayName ?? null;
  const environmentId =
    state.activeDraft?.environmentId ??
    stringValue(asRecord(matchedProvider)?.environmentId) ??
    state.activeEnvironmentId ??
    null;
  return {
    environmentId: environmentId === null ? null : String(environmentId),
    instanceId,
    driver,
    displayName,
  };
}

function windowMatchesActiveProvider(
  win: UsageRateLimitWindow,
  target: ReturnType<typeof resolveActiveProviderTarget>,
): boolean {
  if (
    target.environmentId !== null &&
    win.environmentId !== undefined &&
    win.environmentId !== target.environmentId
  ) {
    return false;
  }
  const winProvider = win.provider.toLowerCase();
  const winKey = win.key.toLowerCase();
  if (target.instanceId !== null) {
    const idLower = target.instanceId.toLowerCase();
    if (winProvider === idLower || winKey.startsWith(`${idLower}:`)) return true;
  }
  if (target.displayName !== null && winProvider === target.displayName.toLowerCase()) {
    return true;
  }
  if (target.driver !== null) {
    const aliases = providerAliasesFor(target.driver);
    if (aliases.some((alias) => winProvider === alias || winProvider.includes(alias))) {
      return true;
    }
  }
  return false;
}

function deriveUsageBlock(state: TuiAppState): ThreadDetailsUsageBlock | null {
  const allWindows = normalizeUsageRateLimits(
    state.usageSummary,
    state.serverConfig?.providers ?? [],
  );
  if (allWindows.length === 0) return null;
  const target = resolveActiveProviderTarget(state);
  const hasProviderFilter =
    target.instanceId !== null || target.driver !== null || target.displayName !== null;
  const relevant = hasProviderFilter
    ? allWindows.filter((win) => windowMatchesActiveProvider(win, target))
    : allWindows;
  const pool = relevant.length > 0 ? relevant : hasProviderFilter ? [] : allWindows;
  if (pool.length === 0) return null;
  // Only native Claude windows use seven_day to tell the general allowance from a model's.
  const weekly = pool.filter((win) => win.kind === "weekly" && (target.driver !== "claudeAgent" || win.key.endsWith(":seven_day")));
  return { id: "usage", provider: target.displayName ?? pool[0]!.provider, windows: pool, weekly };
}

function deriveTaskSteps(state: TuiAppState): readonly ThreadDetailsTaskStep[] {
  const projection = state.activeThreadProjection;
  if (projection === null || projection === undefined) return [];
  const runOrdinals = new Map(projection.runs.map((run) => [run.id, run.ordinal] as const));
  let latest: Extract<
    NonNullable<typeof projection>["plans"][number],
    { readonly kind: "todo_list" }
  > | null = null;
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
    if (item?.type === "todo_list" && item.steps.length > 0) {
      return item.steps.map((step) => ({ ...step }));
    }
  }
  for (let index = projection.turnItems.length - 1; index >= 0; index -= 1) {
    const item = projection.turnItems[index];
    if (item?.type !== "proposed_plan") continue;
    const lines = item.markdown
      .split("\n")
      .filter((line) => /^\s*(?:[-*]\s+\[[ xX]\]|\d+\.\s+)/.test(line));
    return lines
      .map((line, stepIndex) => {
        const checked = /^\s*[-*]\s+\[[xX]\]/.test(line);
        const half = /^\s*[-*]\s+\[[-~]\]/.test(line);
        return {
          id: `proposed-${index}-${stepIndex}`,
          text: line.replace(/^\s*(?:[-*]\s+\[[ xX\-~]\]|\d+\.\s+)\s*/, "").trim(),
          status: checked ? ("completed" as const) : half ? ("running" as const) : ("pending" as const),
        };
      })
      .filter((step) => step.text.length > 0);
  }
  return [];
}

function threadLinkRows(state: TuiAppState): readonly ThreadPullRequestLink[] {
  const raw = activeRawThread(state);
  const projectionThread = state.activeThreadProjection?.thread ?? null;
  const rows = [...(projectionThread?.pullRequests ?? []), ...(raw?.pullRequests ?? [])];
  const linked = projectionThread?.linkedPullRequest ?? raw?.linkedPullRequest ?? null;
  const branch = projectionThread?.branchPullRequest ?? raw?.branchPullRequest ?? null;
  const synthesized = [linked, branch].flatMap((entry) => {
    if (entry == null) return [];
    return [
      {
        host: "github.com",
        repository: entry.repository,
        number: entry.number,
        url: entry.url,
        source: "manual" as const,
        linkedAt: "",
        snapshot: null,
        stack: null,
      },
    ];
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
    return [
      {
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
      },
    ];
  });
}

function derivePullRequests(
  state: TuiAppState,
  branchName: string | null,
  projectId: string | null,
): readonly ThreadDetailsPullRequestRow[] {
  const entries = normalizedPullRequestListEntries(state);
  const rows: ThreadDetailsPullRequestRow[] = [];
  const indexByKey = new Map<string, number>();
  const richnessScore = (row: ThreadDetailsPullRequestRow): number => {
    const synthetic = row.title === `Pull request #${row.number}`;
    return (
      (synthetic ? 0 : 4) +
      (row.headBranch !== null ? 2 : 0) +
      (row.checksState !== null ? 1 : 0) +
      (row.url !== null ? 1 : 0) +
      (row.additions !== null || row.deletions !== null ? 1 : 0)
    );
  };
  const prDedupeKey = (row: ThreadDetailsPullRequestRow): string => {
    const parts = row.key.split(":");
    const repo = parts.length >= 3 ? parts.slice(1, -1).join(":").trim().toLowerCase() : "";
    return repo.length > 0 ? `${repo}:${row.number}` : `#${row.number}`;
  };
  const push = (row: ThreadDetailsPullRequestRow) => {
    const dedupeKey = prDedupeKey(row);
    const numberKey = `#${row.number}`;
    const existingIndex = indexByKey.get(dedupeKey) ?? indexByKey.get(numberKey);
    if (existingIndex !== undefined) {
      const existing = rows[existingIndex]!;
      if (richnessScore(row) > richnessScore(existing)) {
        rows[existingIndex] = row;
      }
      indexByKey.set(dedupeKey, existingIndex);
      indexByKey.set(numberKey, existingIndex);
      return;
    }
    const nextIndex = rows.length;
    rows.push(row);
    indexByKey.set(dedupeKey, nextIndex);
    indexByKey.set(numberKey, nextIndex);
  };
  for (const link of threadLinkRows(state)) {
    const match = entries.find(
      (entry) =>
        entry.number === link.number &&
        (entry.repository === null || entry.repository === link.repository),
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
  if (rows.length === 0) {
    const thread = activeThreadSummary(state);
    if (thread?.pullRequestNumber !== null && thread?.pullRequestNumber !== undefined) {
      const num = Number(thread.pullRequestNumber);
      if (Number.isFinite(num)) {
        push({
          key: `thread:${num}`,
          surfaceKey: `${num}`,
          number: num,
          title: `Pull request #${num}`,
          state: thread.pullRequestState ?? "open",
          url: null,
          checksState: null,
          additions: null,
          deletions: null,
          changedFiles: null,
          headBranch: thread.branch ?? null,
          baseBranch: null,
          isDraft: false,
          source: "linked",
        });
      }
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
    return [
      {
        key,
        displayKey: stringValue(record.displayKey, record.key) ?? key,
        title,
        state:
          stringValue(
            stateRecord?.name,
            typeof record.state === "string" ? record.state : null,
            stateRecord?.category,
          ) ?? "open",
        url: stringValue(record.url),
        tracker: stringValue(record.tracker),
        scope: stringValue(record.scope),
        projectId: stringValue(record.projectId),
        commentCount: numberValue(record.commentCount),
      },
    ];
  });
}

function deriveIssues(
  state: TuiAppState,
  projectId: string | null,
): readonly ThreadDetailsIssueRow[] {
  const entries = normalizedIssueEntries(state);
  const rows: ThreadDetailsIssueRow[] = [];
  const seen = new Set<string>();
  const push = (row: ThreadDetailsIssueRow) => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    rows.push(row);
  };
  for (const link of threadIssueLinks(state)) {
    const match = entries.find(
      (entry) =>
        entry.key === link.key || entry.displayKey === link.displayKey || entry.url === link.url,
    );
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

function deriveRelationships(
  state: TuiAppState,
  visibility: ThreadDetailsVisibility,
): readonly ThreadDetailsRelationshipRow[] {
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
  if (visibility.lineage) {
    const lineage =
      state.activeThreadProjection?.thread.lineage ?? activeRawThread(state)?.lineage ?? null;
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
    } else {
      const activeSummary = activeThreadSummary(state);
      if (activeSummary?.parentThreadId != null) {
        const parentId = activeSummary.parentThreadId;
        push({
          key: `parent:${parentId}`,
          threadId: parentId,
          title: titleFor(parentId, "Parent thread"),
          relation: "parent",
          status: "parent",
          subagentId: null,
          stoppable: false,
        });
      }
    }
  }
  if (visibility.sideChats || visibility.lineage) {
    const subagents =
      state.activeTurnSubagents?.subagents ?? state.activeThreadProjection?.subagents ?? [];
    for (const subagent of subagents) {
      if (subagent.childThreadId === null) continue;
      const childId = String(subagent.childThreadId);
      const active =
        subagent.status === "pending" ||
        subagent.status === "running" ||
        subagent.status === "waiting";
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
    for (const thread of state.threads) {
      if (thread.parentThreadId !== activeId) continue;
      push({
        key: `child:${thread.id}`,
        threadId: thread.id,
        title: thread.title,
        relation: "child",
        status: thread.status,
        subagentId: null,
        stoppable: false,
      });
    }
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
  if (state.connection.phase !== "connected") return null;
  const pressure = state.serverConfig?.hostPressure;
  if (pressure === undefined) return null;
  const record = asRecord(pressure) ?? {};
  const nested =
    asRecord(record.resources) ??
    asRecord(record.hostResources) ??
    asRecord(record.snapshot) ??
    {};
  const cpuFraction =
    percentMetric(record, ["cpuUtilization", "cpuUsedPercent", "cpuPercent", "cpuFraction"]) ??
    percentMetric(nested, ["cpuUtilization", "cpuUsedPercent", "cpuPercent"]) ??
    pressureFallback(pressure.cpu);
  let memoryFraction =
    percentMetric(record, [
      "memoryUtilization",
      "memoryUsedPercent",
      "memoryPercent",
      "memoryFraction",
    ]) ?? percentMetric(nested, ["memoryUtilization", "memoryUsedPercent", "memoryPercent"]);
  const totalMemory = numberValue(record.totalMemoryBytes, nested.totalMemoryBytes);
  const availableMemory = numberValue(record.availableMemoryBytes, nested.availableMemoryBytes);
  const usedMemory = numberValue(
    record.usedMemoryBytes,
    nested.usedMemoryBytes,
    totalMemory !== null && availableMemory !== null ? totalMemory - availableMemory : null,
  );
  if (memoryFraction === null && totalMemory !== null && totalMemory > 0 && usedMemory !== null) {
    memoryFraction = Math.max(0, Math.min(1, usedMemory / totalMemory));
  }
  memoryFraction ??= pressureFallback(pressure.memory);
  const diskFree = pressure.diskFreeBytes;
  const diskTotal = numberValue(record.diskTotalBytes, nested.diskTotalBytes);
  const diskFraction =
    percentMetric(record, ["diskUtilization", "diskUsedPercent", "diskPercent"]) ??
    percentMetric(nested, ["diskUtilization", "diskUsedPercent", "diskPercent"]) ??
    (diskFree !== null && diskTotal !== null && diskTotal > 0
      ? Math.max(0, Math.min(1, (diskTotal - diskFree) / diskTotal))
      : pressureFallback(pressure.disk));
  return {
    id: "machineLoad",
    cpuFraction,
    cpuLabel: pressureLabel(cpuFraction, pressure.cpu, "calm"),
    cpuPressure: pressure.cpu,
    memoryFraction,
    memoryLabel: pressureLabel(memoryFraction, pressure.memory, "calm"),
    memoryPressure: pressure.memory,
    diskFraction,
    diskFreeBytes: diskFree,
    diskLabel: diskFree === null ? null : `${formatThreadDetailsBytes(diskFree)} free`,
    diskPressure: pressure.disk,
  };
}

function buildEnvironment(
  state: TuiAppState,
  thread: ReturnType<typeof activeThreadSummary>,
  projectId: string | null,
  isDraft: boolean,
): ThreadDetailsEnvironmentBlock | null {
  const draft = state.activeDraft ?? null;
  if (draft === null && thread === null && projectId === null) return null;
  const rawThread = activeRawThread(state);
  const projectionThread = state.activeThreadProjection?.thread ?? null;
  const rawProject = activeRawProject(state, projectId);
  const project = activeProjectSummary(state, projectId);
  const environmentId =
    draft?.environmentId ??
    thread?.environmentId ??
    project?.environmentId ??
    rawProject?.environmentId ??
    state.activeEnvironmentId ??
    null;
  const environment = state.environments?.find((entry) => entry.environmentId === environmentId);
  const isPrimary =
    environment === undefined ||
    (state.environments?.[0]?.environmentId !== undefined &&
      environment.environmentId === state.environments[0].environmentId);
  const rawEnvLabel = environment?.label ?? state.connection.environmentName ?? null;
  const genericLocalLabels = new Set(["local", "this device", "local environment", "primary"]);
  const environmentName =
    rawEnvLabel !== null && (!isPrimary || !genericLocalLabels.has(rawEnvLabel.toLowerCase()))
      ? rawEnvLabel
      : isPrimary
        ? "This device"
        : (rawEnvLabel ?? (environmentId !== null ? String(environmentId) : "This device"));
  const branch =
    draft?.branch ?? thread?.branch ?? rawThread?.branch ?? projectionThread?.branch ?? null;
  const worktreePath =
    draft !== null
      ? draft.worktreePath
      : (thread?.worktreePath ?? rawThread?.worktreePath ?? projectionThread?.worktreePath ?? null);
  const mode: "local" | "worktree" =
    draft !== null ? draft.envMode : worktreePath === null ? "local" : "worktree";
  return {
    id: "environment",
    environmentId: environmentId === null ? null : String(environmentId),
    environmentName,
    envLocked: !isDraft,
    projectId,
    projectName: draft?.projectTitle ?? project?.title ?? rawProject?.title ?? null,
    mode,
    workspaceRoot: rawProject?.workspaceRoot ?? project?.workspaceRoot ?? null,
    worktreePath,
    branch,
  };
}

function buildOpenIn(
  environment: ThreadDetailsEnvironmentBlock | null,
): ThreadDetailsOpenInBlock | null {
  const cwd = environment?.worktreePath ?? environment?.workspaceRoot ?? null;
  if (cwd === null || cwd.length === 0) return null;
  return { id: "openIn", cwd };
}

function availableVcsBranches(vcs: ReturnType<typeof isVcsStatus> extends false ? never : unknown): readonly string[] {
  const record = asRecord(vcs);
  if (record === null) return [];
  const out: string[] = [];
  const push = (name: string | null) => {
    if (name !== null && !out.includes(name)) out.push(name);
  };
  if (Array.isArray(record.branches)) {
    for (const entry of record.branches) {
      if (typeof entry === "string") {
        push(stringValue(entry));
      } else {
        const entryRecord = asRecord(entry);
        if (entryRecord !== null) {
          push(stringValue(entryRecord.name, entryRecord.refName, entryRecord.branch));
        }
      }
    }
  }
  push(stringValue(record.refName));
  push(stringValue(record.defaultBranch));
  return out;
}

function buildBranch(
  state: TuiAppState,
  environment: ThreadDetailsEnvironmentBlock | null,
  projectId: string | null,
  isDraft: boolean,
): ThreadDetailsBranchBlock | null {
  const vcs = isVcsStatus(state.activeVcsStatus) ? state.activeVcsStatus : null;
  const branch = environment?.branch ?? vcs?.refName ?? null;
  const availableBranches = availableVcsBranches(vcs);
  const pullRequests = isDraft ? [] : derivePullRequests(state, branch, projectId);
  const issues = isDraft ? [] : deriveIssues(state, projectId);
  if (branch === null && pullRequests.length === 0 && issues.length === 0) return null;
  return {
    id: "branch",
    branch,
    availableBranches,
    branchMismatch: Boolean(branch && vcs?.refName && branch !== vcs.refName),
    pullRequests,
    issues,
  };
}

function buildGit(
  state: TuiAppState,
  branch: string | null,
  visibility: ThreadDetailsVisibility,
): ThreadDetailsGitBlock | null {
  if (!visibility.gitActions && !visibility.changes) return null;
  const vcs = isVcsStatus(state.activeVcsStatus) ? state.activeVcsStatus : null;
  const diffAdditions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
  const diffDeletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);
  const additions =
    state.diffFiles.length > 0
      ? diffAdditions
      : (vcs?.branchChanges?.insertions ?? vcs?.workingTree?.insertions ?? 0);
  const deletions =
    state.diffFiles.length > 0
      ? diffDeletions
      : (vcs?.branchChanges?.deletions ?? vcs?.workingTree?.deletions ?? 0);
  const fileCount =
    state.diffFiles.length > 0 ? state.diffFiles.length : (vcs?.workingTree?.files?.length ?? 0);
  const dirty =
    state.diffFiles.length > 0 || vcs?.hasWorkingTreeChanges === true || additions + deletions > 0;
  if (branch === null && vcs?.isRepo !== true && state.diffFiles.length === 0) return null;
  return {
    id: "git",
    branch,
    additions,
    deletions,
    fileCount,
    aheadCount: vcs?.aheadCount ?? 0,
    behindCount: vcs?.behindCount ?? 0,
    dirty,
    openChanges: true,
    showActions: visibility.gitActions,
    showChanges: visibility.changes,
  };
}

function buildTasks(state: TuiAppState): ThreadDetailsTasksBlock | null {
  const steps = deriveTaskSteps(state);
  if (steps.length === 0) return null;
  const current =
    steps.find((step) => step.status === "running") ??
    steps.find((step) => step.status === "pending") ??
    null;
  return {
    id: "tasks",
    steps,
    completedCount: steps.filter((step) => step.status === "completed").length,
    totalCount: steps.length,
    currentStepId: current?.id ?? null,
  };
}

function buildScripts(
  state: TuiAppState,
  projectId: string | null,
): ThreadDetailsScriptsBlock | null {
  const rawProject = activeRawProject(state, projectId);
  if (rawProject === null) return null;
  // The project's own environment holds the settings that resolve its actions and the chords bound to them.
  const serverConfig =
    state.environments?.find((environment) => environment.environmentId === rawProject.environmentId)?.serverConfig ??
    state.serverConfig;
  const scripts = serverConfig
    ? T3Shared.ProjectScripts.resolveProjectScripts(serverConfig.settings, {
        id: rawProject.id,
        scripts: rawProject.scripts,
      })
    : rawProject.scripts;
  return {
    id: "scripts",
    scripts,
    rows: scripts.map((script) => {
      const command = commandForProjectScript(script.id);
      return {
        script,
        label: T3Shared.ProjectScriptsCopy.projectScriptMenuLabel(script),
        chord: command === null ? null : tuiCommandChordLabel(command, serverConfig?.keybindings),
      };
    }),
    importable: importableFileScripts(scripts, state.projectFileScripts ?? []),
  };
}

function buildServers(state: TuiAppState, isDraft: boolean): ThreadDetailsServersBlock | null {
  if (isDraft) return null;
  const rows: ThreadDetailsServerRow[] = [];
  const projectionRecord = asRecord(state.activeThreadProjection);
  const discoveredServers = Array.isArray(projectionRecord?.servers)
    ? projectionRecord.servers
    : Array.isArray(projectionRecord?.discoveredServers)
      ? projectionRecord.discoveredServers
      : [];
  for (const entry of discoveredServers) {
    const record = asRecord(entry);
    if (record === null) continue;
    const port = typeof record.port === "number" && Number.isFinite(record.port) ? record.port : null;
    const url = stringValue(record.url);
    const label = stringValue(record.title, record.label, record.name, url) ?? (port !== null ? `:${port}` : null);
    if (label === null) continue;
    const status = stringValue(record.status) ?? (port !== null ? `:${port}` : "running");
    rows.push({
      key: stringValue(record.id, record.key, url) ?? label,
      label,
      status,
    });
  }
  for (const entry of state.terminalSessions ?? []) {
    const record = asRecord(entry);
    if (record === null) continue;
    const ports = Array.isArray(record.ports) ? record.ports : [];
    const port = typeof record.port === "number" && Number.isFinite(record.port) ? record.port : null;
    const url = stringValue(record.url);
    if (ports.length === 0 && port === null && url === null) continue;
    const label = stringValue(record.title, record.label, record.command, record.name, url) ?? (port !== null ? `:${port}` : null);
    if (label === null) continue;
    const status =
      port !== null
        ? `:${port}`
        : typeof ports[0] === "number"
          ? `:${ports[0]}`
          : (stringValue(record.status) ?? "running");
    rows.push({
      key: stringValue(record.id, record.sessionId, url) ?? label,
      label,
      status,
    });
  }
  if (rows.length === 0) return null;
  return { id: "servers", rows };
}

function buildAutomations(
  state: TuiAppState,
  isDraft: boolean,
): ThreadDetailsAutomationsBlock | null {
  if (isDraft) return null;
  const rows: ThreadDetailsAutomationRow[] = [];
  const projectionRecord = asRecord(state.activeThreadProjection);
  const scheduled = Array.isArray(projectionRecord?.scheduledTasks)
    ? projectionRecord.scheduledTasks
    : Array.isArray(projectionRecord?.automations)
      ? projectionRecord.automations
      : [];
  for (const item of scheduled) {
    const record = asRecord(item);
    if (record === null) continue;
    const label = stringValue(record.title, record.label, record.name, record.prompt);
    if (label === null) continue;
    rows.push({
      key: stringValue(record.id, record.key) ?? label,
      label: label.slice(0, 40),
      status: stringValue(record.status, record.schedule) ?? "scheduled",
    });
  }
  if (rows.length === 0) return null;
  return { id: "automations", rows };
}

function buildRepositories(
  state: TuiAppState,
  projectId: string | null,
): ThreadDetailsRepositoriesBlock | null {
  const rawProject = activeRawProject(state, projectId);
  const folders = (rawProject?.trackedFolders ?? []).map((folder) => folder.name || folder.path);
  if (folders.length === 0) return null;
  return { id: "repositories", folders };
}

function blockVisible(
  id: ThreadDetailsBlockId,
  visibility: ThreadDetailsVisibility,
): boolean {
  if (id === "git") return visibility.gitActions || visibility.changes;
  if (id === "relationships") return visibility.lineage || visibility.sideChats;
  return visibility[id];
}

export function deriveThreadDetailsModel(state: TuiAppState): ThreadDetailsModel {
  const isDraft = state.activeDraft != null;
  const thread = isDraft ? null : activeThreadSummary(state);
  const projectId = state.activeDraft?.projectId ?? thread?.projectId ?? state.activeProjectId;
  const visibility = resolveThreadDetailsVisibility(state.clientSettings ?? {});
  const order = resolveThreadDetailsOrder(state.clientSettings ?? {});

  const environment = buildEnvironment(state, thread, projectId, isDraft);
  const openIn = buildOpenIn(environment);
  const scripts = buildScripts(state, projectId);
  const branch = buildBranch(state, environment, projectId, isDraft);
  const git = buildGit(state, branch?.branch ?? environment?.branch ?? null, visibility);
  const repositories = buildRepositories(state, projectId);
  const servers = buildServers(state, isDraft);
  const automations = buildAutomations(state, isDraft);
  const relationshipRows = isDraft ? [] : deriveRelationships(state, visibility);
  const relationships: ThreadDetailsRelationshipsBlock | null =
    relationshipRows.length > 0 ? { id: "relationships", rows: relationshipRows } : null;
  const tasks = isDraft ? null : buildTasks(state);
  const usage = deriveUsageBlock(state);
  const context = isDraft ? null : deriveContextBlock(state);
  const machineLoad = deriveMachineLoad(state);

  const blocks: ThreadDetailsBlockMap = {
    environment,
    workspace: environment,
    openIn,
    scripts,
    branch,
    git,
    repositories,
    servers,
    automations,
    relationships,
    tasks,
    usage,
    context,
    machineLoad,
  };

  const orderedBlocks = order.filter((id) => blockVisible(id, visibility) && blocks[id] !== null);

  return {
    threadId: isDraft ? null : (thread?.id ?? state.activeThreadId),
    projectId,
    environmentId: environment?.environmentId ?? null,
    isDraft,
    visibility,
    order,
    blocks,
    orderedBlocks,
  };
}
