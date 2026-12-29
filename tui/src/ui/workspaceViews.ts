import { spawn } from "node:child_process";
import {
  definePrimitive,
  drawMatches,
  type Frame,
  Input,
  type Key,
  Listbox,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import { drawPane } from "./layout.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState, WorkspaceViewKind } from "./types.ts";
import {
  environmentConnection,
  issueEntriesOfState,
  pullRequestEntriesOfState,
  workflowEntriesOfState,
  type WorkspaceIssueEntry,
  type WorkspacePullRequestEntry,
  type WorkspaceWorkflowEntry,
} from "../state/workspaceProjection.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../state/rightPanelStore.ts";
import { renderUsageDashboard } from "./workspace/usageView.ts";

type ListView = Exclude<WorkspaceViewKind, "threads" | "usage">;

type WorkspaceRowAction =
  | { readonly kind: "none" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "thread"; readonly projectId: string; readonly threadId: string }
  | { readonly kind: "stop-active-run" }
  | { readonly kind: "stop-workflow"; readonly threadId: string; readonly subagentId: string }
  | { readonly kind: "open-right-panel"; readonly surfaceKind: "pull-request"; readonly key: string; readonly entry?: WorkspacePullRequestEntry }
  | { readonly kind: "open-right-panel"; readonly surfaceKind: "issue"; readonly key: string; readonly entry?: WorkspaceIssueEntry }
  | { readonly kind: "open-right-panel"; readonly surfaceKind: "workflow-run"; readonly key: string; readonly entry?: WorkspaceWorkflowEntry };

interface WorkflowQuestion {
  readonly runId: string;
  readonly questionId: string;
  readonly prompt: string;
  readonly choices: readonly string[];
}

interface WorkspaceRow {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
  readonly search?: string;
  readonly action: WorkspaceRowAction;
  /** `t`: start (or open the linked) thread for this row. */
  readonly startThread?: () => void;
  /** `o`: open the row's URL. */
  readonly url?: string;
  /** Inline question a workflow run is waiting on. */
  readonly question?: WorkflowQuestion;
}

// ---------------------------------------------------------------------------
// Header filter state (local to the TUI; refresh re-fetches through the server).
// ---------------------------------------------------------------------------

type PullRequestRole = "all" | "reviewing" | "authored";
type PullRequestState = "open" | "closed" | "merged" | "all";
type PullRequestSort = "updated" | "title" | "changes";
type IssueState = "open" | "closed" | "all";
type IssueScope = "everyone" | "assigned" | "authored" | "mentioned";
type WorkflowMode = "needs-you" | "all";

interface WorkspaceViewUi {
  pullRequestRole: PullRequestRole;
  pullRequestState: PullRequestState;
  pullRequestSort: PullRequestSort;
  issueState: IssueState;
  issueScope: IssueScope;
  workflowMode: WorkflowMode;
  highlighted: Partial<Record<ListView, string>>;
  offsets: Partial<Record<ListView, number>>;
}

const workspaceViewUis = new WeakMap<TuiAppActions, WorkspaceViewUi>();

function viewUi(actions: TuiAppActions): WorkspaceViewUi {
  let ui = workspaceViewUis.get(actions);
  if (!ui) {
    ui = {
      pullRequestRole: "all",
      pullRequestState: "open",
      pullRequestSort: "updated",
      issueState: "open",
      issueScope: "everyone",
      workflowMode: "all",
      highlighted: {},
      offsets: {},
    };
    workspaceViewUis.set(actions, ui);
  }
  return ui;
}

function cycle<T>(values: readonly T[], current: T): T {
  return values[(values.indexOf(current) + 1) % values.length] ?? current;
}

// ---------------------------------------------------------------------------
// Small raw-payload helpers (entries keep the server payload in `raw`).
// ---------------------------------------------------------------------------

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function rawString(raw: unknown, ...keys: readonly string[]): string | undefined {
  const source = record(raw);
  if (!source) return undefined;
  const nested = record(source.pullRequest) ?? record(source.issue) ?? record(source.run);
  for (const holder of [source, nested]) {
    for (const key of keys) {
      const value = holder?.[key];
      if (typeof value === "string" && value.length > 0) return value;
    }
  }
  return undefined;
}

function rawNumber(raw: unknown, ...keys: readonly string[]): number | undefined {
  const source = record(raw);
  if (!source) return undefined;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function rawBoolean(raw: unknown, ...keys: readonly string[]): boolean | undefined {
  const source = record(raw);
  if (!source) return undefined;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function rawLabels(raw: unknown): readonly string[] {
  const value = record(raw)?.labels;
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === "string") return [entry];
    const name = record(entry)?.name;
    return typeof name === "string" ? [name] : [];
  });
}

function humanize(value: string): string {
  return value.toLowerCase().replace(/[_-]+/g, " ");
}

// ---------------------------------------------------------------------------
// Pull requests
// ---------------------------------------------------------------------------

function pullRequestState(entry: WorkspacePullRequestEntry): "open" | "closed" | "merged" {
  const state = entry.state.toLowerCase();
  if (state === "merged") return "merged";
  if (state === "closed") return "closed";
  return "open";
}

function pullRequestGlyph(entry: WorkspacePullRequestEntry): string {
  const state = pullRequestState(entry);
  if (state === "merged") return "◆";
  if (state === "closed") return "✕";
  return entry.isDraft === true ? "◌" : "●";
}

function reviewDecision(entry: WorkspacePullRequestEntry): string | undefined {
  const decision = rawString(entry.raw, "reviewDecision");
  return decision === undefined ? undefined : humanize(decision);
}

function matchesPullRequestRole(entry: WorkspacePullRequestEntry, role: PullRequestRole): boolean {
  if (role === "all") return true;
  const hint = rawString(entry.raw, "viewerRole", "relation", "role", "scope");
  if (hint !== undefined) return hint.toLowerCase().includes(role === "authored" ? "author" : "review");
  const flag = role === "authored"
    ? rawBoolean(entry.raw, "viewerIsAuthor", "authoredByViewer", "isAuthoredByMe")
    : rawBoolean(entry.raw, "reviewRequested", "viewerIsReviewer", "isReviewRequested");
  // Without viewer data the server list is the only truth; do not hide what we cannot classify.
  return flag ?? true;
}

/** Web's row status: the one thing an open pull request waits on, most pressing first. */
function pullRequestRowStatus(entry: WorkspacePullRequestEntry): string | undefined {
  if (entry.state !== "open") return undefined;
  if (entry.checksState === "failing") return "Checks failing";
  if (rawString(entry.raw, "mergeability") === "conflicting") {
    const baseBranch = rawString(entry.raw, "baseBranch");
    return baseBranch === undefined ? "Has conflicts" : `Conflicts with ${baseBranch}`;
  }
  const decision = rawString(entry.raw, "reviewDecision");
  if (decision === "changes-requested") return "Changes requested";
  if (entry.isDraft === true) return "Draft";
  if (rawBoolean(entry.raw, "viewerReviewRequested") === true) return "Your review";
  if (entry.checksState === "pending") return "Checks running";
  if (decision === "review-required") return "Review required";
  if (decision === "approved") return entry.checksState === undefined ? "Approved" : "Ready to merge";
  return entry.checksState === "passing" ? "Checks passing" : undefined;
}

function pullRequestDetail(entry: WorkspacePullRequestEntry): string {
  return [
    entry.state,
    pullRequestRowStatus(entry),
    entry.additions === undefined && entry.deletions === undefined ? undefined : `+${entry.additions ?? 0} -${entry.deletions ?? 0}`,
    entry.labels.length === 0 ? undefined : entry.labels.map((label) => `[${label}]`).join(" "),
    entry.repository,
    entry.headBranch === undefined ? undefined : `branch ${entry.headBranch}`,
    entry.author === undefined ? undefined : `by ${entry.author}`,
    entry.updatedAt,
  ].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
}

function pullRequestRows(state: TuiAppState, actions: TuiAppActions): WorkspaceRow[] {
  const ui = viewUi(actions);
  const entries = pullRequestEntriesOfState(state)
    .filter((entry) => ui.pullRequestState === "all" || pullRequestState(entry) === ui.pullRequestState)
    .filter((entry) => matchesPullRequestRole(entry, ui.pullRequestRole));
  const sorted = [...entries];
  if (ui.pullRequestSort === "title") sorted.sort((left, right) => left.title.localeCompare(right.title));
  else if (ui.pullRequestSort === "changes") {
    sorted.sort((left, right) => (right.additions ?? 0) + (right.deletions ?? 0) - ((left.additions ?? 0) + (left.deletions ?? 0)));
  } else sorted.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  return sorted.map((entry) => {
    const projectId = entry.projectId ?? (entry.threadId === undefined ? undefined : state.threads.find((thread) => thread.id === entry.threadId)?.projectId);
    const label = `${pullRequestGlyph(entry)} ${entry.number !== undefined ? `#${entry.number} ` : ""}${entry.title}`;
    const action: WorkspaceRowAction = entry.typed
      ? { kind: "open-right-panel", surfaceKind: "pull-request", key: entry.key, entry }
      : entry.threadId && projectId
        ? { kind: "thread", threadId: entry.threadId, projectId }
        : projectId
          ? { kind: "project", projectId }
          : { kind: "none" };
    const startThread = entry.threadId !== undefined && projectId !== undefined
      ? () => {
          actions.selectProject(projectId);
          actions.selectThread(entry.threadId as string);
          actions.setActiveView?.("threads");
        }
      : entry.number !== undefined && actions.createThreadFromPr !== undefined
        ? () => actions.createThreadFromPr?.(entry.number as number, entry.title, projectId)
        : undefined;
    return {
      value: `pull-request:${entry.key}`,
      label,
      detail: pullRequestDetail(entry),
      search: [label, entry.repository, entry.headBranch, entry.author, entry.url, entry.checksState, reviewDecision(entry), ...entry.labels].filter((part): part is string => typeof part === "string").join(" "),
      action,
      ...(startThread === undefined ? {} : { startThread }),
      ...(entry.url === undefined ? {} : { url: entry.url }),
    };
  });
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

function issueIsClosed(entry: WorkspaceIssueEntry): boolean {
  const state = entry.state.toLowerCase();
  return state === "closed" || state === "done" || state === "resolved" || state === "completed" || state === "canceled" || state === "cancelled";
}

function matchesIssueScope(entry: WorkspaceIssueEntry, scope: IssueScope): boolean {
  if (scope === "everyone") return true;
  const hint = rawString(entry.raw, "viewerRole", "relation");
  const needle = scope === "assigned" ? "assign" : scope === "authored" ? "author" : "mention";
  if (hint !== undefined) return hint.toLowerCase().includes(needle);
  const flag = scope === "assigned"
    ? rawBoolean(entry.raw, "assignedToViewer", "isAssignedToMe")
    : scope === "authored"
      ? rawBoolean(entry.raw, "viewerIsAuthor", "authoredByViewer")
      : rawBoolean(entry.raw, "viewerMentioned", "mentionsViewer");
  if (flag !== undefined) return flag;
  return scope === "assigned" ? entry.assignee !== undefined : true;
}

function issueDetail(entry: WorkspaceIssueEntry): string {
  const labels = rawLabels(entry.raw);
  return [
    entry.tracker,
    entry.state,
    entry.author === undefined ? undefined : `by ${entry.author}`,
    entry.assignee === undefined ? undefined : `assigned ${entry.assignee}`,
    labels.length === 0 ? undefined : labels.map((label) => `[${label}]`).join(" "),
    entry.commentCount === undefined ? undefined : `${entry.commentCount} comments`,
    entry.updatedAt,
  ].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
}

function issueRows(state: TuiAppState, actions: TuiAppActions): WorkspaceRow[] {
  const ui = viewUi(actions);
  return issueEntriesOfState(state)
    .filter((entry) => ui.issueState === "all" || (ui.issueState === "closed") === issueIsClosed(entry))
    .filter((entry) => matchesIssueScope(entry, ui.issueScope))
    .map((entry) => {
      const label = `${entry.displayKey ?? entry.key} · ${entry.title}`;
      const projectId = entry.projectId;
      const action: WorkspaceRowAction = entry.typed
        ? { kind: "open-right-panel", surfaceKind: "issue", key: entry.key, entry }
        : projectId
          ? { kind: "project", projectId }
          : { kind: "none" };
      return {
        value: `issue:${entry.key}`,
        label,
        detail: issueDetail(entry),
        search: [label, entry.tracker, entry.author, entry.assignee, entry.url, entry.projectTitle, ...rawLabels(entry.raw)].filter((part): part is string => typeof part === "string").join(" "),
        action,
        ...(actions.createThreadFromIssue === undefined
          ? {}
          : { startThread: () => actions.createThreadFromIssue?.(entry.displayKey ?? entry.key, entry.title, projectId) }),
        ...(entry.url === undefined ? {} : { url: entry.url }),
      };
    });
}

// ---------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------

const WORKFLOW_PROGRESS_DOTS = 8;
const WORKFLOW_STALLED_MS = 15 * 60_000;

function workflowTerminal(status: string): boolean {
  return /^(completed|complete|succeeded|success|done|failed|error|errored|cancel|canceled|cancelled|stopped|settled)/i.test(status);
}

function workflowAwaitsInput(run: WorkspaceWorkflowEntry): boolean {
  if (workflowQuestion(run) !== undefined) return true;
  return /waiting|awaiting|needs[\s_-]?(you|input)|blocked/i.test(run.status) ||
    run.agents.some((agent) => /waiting|awaiting|needs[\s_-]?input/i.test(agent.state));
}

function workflowQuestion(run: WorkspaceWorkflowEntry): WorkflowQuestion | undefined {
  const raw = record(run.raw);
  const source = record(raw?.pendingQuestion) ?? record(raw?.question) ?? record(raw?.awaitingInput);
  if (!source) return undefined;
  const questionId = typeof source.id === "string" ? source.id : typeof source.questionId === "string" ? source.questionId : undefined;
  if (questionId === undefined) return undefined;
  const prompt = [source.prompt, source.question, source.text, source.title].find((value): value is string => typeof value === "string") ?? "Needs your answer";
  const rawChoices = Array.isArray(source.choices) ? source.choices : Array.isArray(source.options) ? source.options : [];
  const choices = rawChoices.flatMap((choice) => {
    if (typeof choice === "string") return [choice];
    const entry = record(choice);
    const value = entry?.value ?? entry?.label ?? entry?.id;
    return typeof value === "string" ? [value] : [];
  });
  return { runId: run.runId, questionId, prompt, choices };
}

function workflowProgress(run: WorkspaceWorkflowEntry): { readonly filled: number; readonly step: string | undefined } {
  const raw = run.raw;
  const total = rawNumber(raw, "totalSteps", "stepCount") ?? (run.phases.length > 0 ? run.phases.length : run.agents.length);
  const doneAgents = run.agents.filter((agent) => /^(completed|complete|succeeded|success|done|finished)/i.test(agent.state)).length;
  const done = rawNumber(raw, "completedSteps", "currentStepIndex") ?? doneAgents;
  const explicit = rawNumber(raw, "progress");
  const fraction = explicit !== undefined && explicit >= 0 && explicit <= 1
    ? explicit
    : /^(completed|complete|succeeded|success|done)/i.test(run.status)
      ? 1
      : total > 0 ? Math.min(1, done / total) : 0;
  const running = run.agents.find((agent) => /^(running|active|working|in[\s_-]?progress|waiting|awaiting)/i.test(agent.state));
  const step = rawString(raw, "currentStep", "currentPhase", "step") ?? running?.phaseTitle ?? running?.label ?? run.phases[Math.min(done, Math.max(0, run.phases.length - 1))];
  return { filled: Math.round(fraction * WORKFLOW_PROGRESS_DOTS), step };
}

function workflowStalled(run: WorkspaceWorkflowEntry, now: number): boolean {
  if (workflowTerminal(run.status) || /^queued|^pending/i.test(run.status) || workflowAwaitsInput(run)) return false;
  const stamp = rawString(run.raw, "lastActivityAt", "lastEventAt", "updatedAt", "startedAt");
  if (stamp === undefined) return false;
  const time = Date.parse(stamp);
  return Number.isFinite(time) && now - time > WORKFLOW_STALLED_MS;
}

function workflowRows(state: TuiAppState, actions: TuiAppActions): WorkspaceRow[] {
  const ui = viewUi(actions);
  const needsYouOnly = ui.workflowMode === "needs-you";
  const rows: WorkspaceRow[] = [];
  const now = Date.now();
  if (state.canStopRun === true && !needsYouOnly) {
    rows.push({
      value: "workflow:stop-active-run",
      label: "Stop active run",
      detail: "ctrl+.",
      search: "stop interrupt cancel active run",
      action: { kind: "stop-active-run" },
    });
  }
  for (const run of workflowEntriesOfState(state)) {
    const needsYou = workflowAwaitsInput(run);
    if (needsYouOnly && !needsYou) continue;
    if (run.stoppable && run.stopTarget !== undefined && !needsYouOnly) {
      rows.push({
        value: `workflow-stop:${run.runId}`,
        label: `[stop] ${run.title}`,
        detail: "server-marked stoppable",
        search: `stop ${run.title} ${run.status}`,
        action: { kind: "stop-workflow", threadId: run.stopTarget.threadId, subagentId: run.stopTarget.subagentId },
      });
    }
    const projectId = run.projectId ?? (run.threadId === undefined ? undefined : state.threads.find((thread) => thread.id === run.threadId)?.projectId);
    const progress = workflowProgress(run);
    const track = "●".repeat(progress.filled) + "○".repeat(WORKFLOW_PROGRESS_DOTS - progress.filled);
    const question = workflowQuestion(run);
    rows.push({
      value: `workflow:${run.key}`,
      label: `${needsYou ? "? " : ""}${run.title}`,
      detail: [
        track,
        progress.step,
        run.status,
        needsYou ? "needs you" : undefined,
        workflowStalled(run, now) ? "may be stalled" : undefined,
      ].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · "),
      search: `${run.title} ${run.status} ${run.scriptPath ?? ""} ${progress.step ?? ""}`,
      action:
        run.threadId && projectId
          ? { kind: "thread", threadId: run.threadId, projectId }
          : projectId
            ? { kind: "project", projectId }
            : { kind: "open-right-panel", surfaceKind: "workflow-run", key: run.runId, entry: run },
      ...(question === undefined ? {} : { question }),
    });
  }
  return rows;
}

function workflowNeedsYouCount(state: TuiAppState): number {
  return workflowEntriesOfState(state).filter((run) => workflowAwaitsInput(run)).length;
}

// ---------------------------------------------------------------------------
// Shared list plumbing
// ---------------------------------------------------------------------------

function connectionBannerRows(state: TuiAppState): WorkspaceRow[] {
  const connection = environmentConnection(state);
  if (connection.status === "connected") return [];
  const label = connection.status === "error" ? "⚠ Environment error" : "⚠ Environment disconnected";
  return [{
    value: `connection:${connection.status}`,
    label,
    detail: connection.error ?? (connection.status === "error" ? "The environment reported an error." : "Cached data may be unavailable or stale."),
    search: "connection disconnected error environment",
    action: { kind: "none" },
  }];
}

/** Cached rows stay visible offline; the banner explains why they may be stale. */
function rowsWithConnectionBanner(state: TuiAppState, rows: readonly WorkspaceRow[]): WorkspaceRow[] {
  return [...connectionBannerRows(state), ...rows];
}

function filterWorkspaceRows(rows: readonly WorkspaceRow[], query: string): WorkspaceRow[] {
  const normalized = T3Shared.PaletteSearch.foldSearchQuery(query);
  if (normalized.length === 0) return [...rows];
  return T3Shared.PaletteSearch.rankSearchItems(rows, (row, options) =>
    T3Shared.PaletteSearch.scoreSearchTerms(
      normalized,
      [row.label, ...(row.detail ? [row.detail] : []), ...(row.search ? [row.search] : [])],
      options,
    ),
  ).map(({ item }) => item);
}

export interface WorkspaceViewOptions {
  readonly onOpenExternalUrl?: (url: string) => void;
}

function openExternalUrl(url: string, options: WorkspaceViewOptions | undefined): void {
  if (options?.onOpenExternalUrl) {
    options.onOpenExternalUrl(url);
    return;
  }
  if (process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1" || process.stdout.isTTY !== true) return;
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(command, args, { detached: true, stdio: "ignore" }).unref();
  } catch {}
}

function activateWorkspaceRow(row: WorkspaceRow, actions: TuiAppActions, state?: TuiAppState): void {
  if (row.action.kind === "thread") {
    actions.selectProject(row.action.projectId);
    actions.selectThread(row.action.threadId);
    actions.setActiveView?.("threads");
  } else if (row.action.kind === "project") {
    actions.selectProject(row.action.projectId);
    actions.setActiveView?.("threads");
  } else if (row.action.kind === "stop-active-run") {
    actions.stopActiveRun?.();
  } else if (row.action.kind === "stop-workflow") {
    actions.stopWorkflow?.({ threadId: row.action.threadId, subagentId: row.action.subagentId });
  } else if (row.action.kind === "open-right-panel") {
    actions.openRightPanelSurface?.(row.action.surfaceKind, row.action.key);
    if (!actions.openRightPanelSurface && state) {
      const store = state.rightPanelStore ?? getRightPanelStoreForIntegrationKey(actions);
      const threadKey = rightPanelThreadKeyFor(state);
      if (row.action.surfaceKind === "pull-request") {
        const entry = row.action.entry;
        store.openPullRequest(threadKey, {
          key: row.action.key,
          ...(entry?.projectId === undefined ? {} : { projectId: entry.projectId }),
          ...(entry?.environmentId === undefined ? {} : { environmentId: entry.environmentId }),
          ...(entry?.repository === undefined ? {} : { repository: entry.repository }),
          ...(entry?.number === undefined ? {} : { number: entry.number }),
          title: entry?.title,
          ...(entry?.url === undefined ? {} : { url: entry.url }),
        });
      } else if (row.action.surfaceKind === "issue") {
        const entry = row.action.entry;
        store.openIssue(threadKey, {
          key: row.action.key,
          ...(entry?.projectId === undefined ? {} : { projectId: entry.projectId }),
          ...(entry?.environmentId === undefined ? {} : { environmentId: entry.environmentId }),
          ...(entry?.tracker === undefined ? {} : { tracker: entry.tracker }),
          ...(entry?.scope === undefined ? {} : { scope: entry.scope }),
          title: entry?.title,
          ...(entry?.url === undefined ? {} : { url: entry.url }),
        });
      } else {
        const entry = row.action.entry;
        store.openWorkflowRun(threadKey, {
          runId: row.action.key,
          title: entry?.title,
          ...(entry?.environmentId === undefined ? {} : { environmentId: entry.environmentId }),
          ...(entry?.threadId === undefined ? {} : { threadId: entry.threadId }),
        });
      }
    }
  }
}

function renderBackControl(
  frame: Frame,
  rect: Rect,
  view: WorkspaceViewKind,
  actions: TuiAppActions,
): void {
  Listbox.Root(
    frame,
    {
      id: `t3-${view}-back`,
      label: "Back to threads",
      items: [{ value: "back", label: "[Back to Threads]" }],
      onValueChange: () => actions.setActiveView?.("threads"),
    },
    (list) => Listbox.Content(list, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }),
  );
}

// ---------------------------------------------------------------------------
// Header chips
// ---------------------------------------------------------------------------

interface ChipProps extends RootProps {
  readonly text: string;
  readonly textStyle: number;
  readonly onPress: () => void;
}

const WorkspaceChip = definePrimitive({
  name: "t3-workspace-chip",
  state: (_context: PrimitiveContext<ChipProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      press: (part) => part.props.onPress(),
      draw: (part) => {
        text(part.frame, part.rect.x, part.rect.y, part.props.text, part.props.textStyle, part.rect);
      },
    });
    return { Root, Button };
  },
});

/** Draws one pressable `[label]` and returns the x after it (plus one space). */
function drawChip(
  frame: Frame,
  bounds: Rect,
  x: number,
  y: number,
  id: string,
  label: string,
  style: number,
  onPress: () => void,
): number {
  const width = widthOf(label);
  if (x + width > bounds.x + bounds.columns) return bounds.x + bounds.columns;
  WorkspaceChip.Root(
    frame,
    { id, label, text: label, textStyle: style, onPress },
    (root) => WorkspaceChip.Button(root, { x, y, columns: width, rows: 1 }, null, { value: "press", label }),
  );
  return x + width + 1;
}

interface ChipGroup {
  readonly title: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly active: string;
  readonly onSelect: (value: string) => void;
}

interface TrailingChip {
  readonly id: string;
  readonly label: string;
  readonly run: () => void;
}

function drawChipGroups(
  frame: Frame,
  rect: Rect,
  view: ListView,
  groups: readonly ChipGroup[],
  trailing: readonly TrailingChip[],
  styles: T3Styles,
): void {
  let x = rect.x;
  for (const group of groups) {
    text(frame, x, rect.y, group.title, styles.muted, rect);
    x += widthOf(group.title) + 1;
    for (const option of group.options) {
      x = drawChip(
        frame,
        rect,
        x,
        rect.y,
        `t3-${view}-chip-${group.title.toLowerCase()}-${option.value}`,
        `[${option.label}]`,
        option.value === group.active ? styles.accent : styles.muted,
        () => group.onSelect(option.value),
      );
    }
    x += 1;
  }
  for (const chip of trailing) {
    x = drawChip(frame, rect, x, rect.y, chip.id, chip.label, styles.text, chip.run);
  }
}

function headerGroups(
  view: ListView,
  state: TuiAppState,
  actions: TuiAppActions,
): { readonly groups: readonly ChipGroup[]; readonly trailing: readonly TrailingChip[] } {
  const ui = viewUi(actions);
  if (view === "pull-requests") {
    return {
      groups: [
        {
          title: "Role",
          options: [{ value: "all", label: "All" }, { value: "reviewing", label: "Reviewing" }, { value: "authored", label: "Authored" }],
          active: ui.pullRequestRole,
          onSelect: (value) => { ui.pullRequestRole = value as PullRequestRole; },
        },
        {
          title: "State",
          options: [{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }, { value: "merged", label: "Merged" }, { value: "all", label: "All" }],
          active: ui.pullRequestState,
          onSelect: (value) => { ui.pullRequestState = value as PullRequestState; },
        },
      ],
      trailing: [{
        id: "t3-pull-requests-sort",
        label: `[Sort: ${ui.pullRequestSort === "updated" ? "Updated" : ui.pullRequestSort === "title" ? "Title" : "Changes"}]`,
        run: () => { ui.pullRequestSort = cycle(["updated", "title", "changes"] as const, ui.pullRequestSort); },
      }],
    };
  }
  if (view === "issues") {
    return {
      groups: [
        {
          title: "State",
          options: [{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }, { value: "all", label: "All" }],
          active: ui.issueState,
          onSelect: (value) => { ui.issueState = value as IssueState; },
        },
        {
          title: "Scope",
          options: [{ value: "everyone", label: "Everyone" }, { value: "assigned", label: "Assigned" }, { value: "authored", label: "Authored" }, { value: "mentioned", label: "Mentioned" }],
          active: ui.issueScope,
          onSelect: (value) => { ui.issueScope = value as IssueScope; },
        },
      ],
      trailing: [],
    };
  }
  const needs = workflowNeedsYouCount(state);
  return {
    groups: [{
      title: "Runs",
      options: [{ value: "needs-you", label: needs > 0 ? `Needs you (${needs})` : "Needs you" }, { value: "all", label: "All runs" }],
      active: ui.workflowMode,
      onSelect: (value) => { ui.workflowMode = value as WorkflowMode; },
    }],
    trailing: [],
  };
}

// ---------------------------------------------------------------------------
// Row list (own focusable region: `t`, `o`, digits and arrows must not hit Listbox typeahead)
// ---------------------------------------------------------------------------

interface RowListProps extends RootProps {
  onKey(key: Key): boolean;
  onMouse(key: Key, rect: Rect): boolean;
}

const WorkspaceRowList = definePrimitive({
  name: "t3-workspace-row-list",
  state: (_context: PrimitiveContext<RowListProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Content = slot("content", {
      focusable: true,
      keys: (key, part) => part.props.onKey(key),
      mouse: (key, part) => part.props.onMouse(key, part.rect),
    });
    return { Root, Content };
  },
});

function printableKey(key: Key): string | null {
  return key.name === "char" && key.text.length > 0 && !key.ctrl && !key.alt ? key.text : null;
}

function currentRow(view: ListView, rows: readonly WorkspaceRow[], actions: TuiAppActions): WorkspaceRow | undefined {
  const stored = viewUi(actions).highlighted[view];
  return rows.find((row) => row.value === stored) ?? rows[0];
}

function renderRowList(
  frame: Frame,
  rect: Rect,
  view: ListView,
  rows: readonly WorkspaceRow[],
  query: string,
  actions: TuiAppActions,
  styles: T3Styles,
  state: TuiAppState,
  options: WorkspaceViewOptions | undefined,
): void {
  if (rows.length === 0 || rect.rows <= 0) return;
  const ui = viewUi(actions);
  const stored = ui.highlighted[view];
  const found = rows.findIndex((row) => row.value === stored);
  const highlight = found >= 0 ? found : 0;
  const highlighted = rows[highlight];
  if (highlighted) ui.highlighted[view] = highlighted.value;
  const visible = Math.max(1, rect.rows);
  let offset = Math.max(0, Math.min(ui.offsets[view] ?? 0, Math.max(0, rows.length - visible)));
  if (highlight < offset) offset = highlight;
  if (highlight >= offset + visible) offset = highlight - visible + 1;
  ui.offsets[view] = offset;

  const move = (target: number) => {
    const next = rows[Math.max(0, Math.min(rows.length - 1, target))];
    if (next) ui.highlighted[view] = next.value;
  };
  const onKey = (key: Key): boolean => {
    if (key.event === "release") return false;
    if (key.name === "down") { move(highlight + 1); return true; }
    if (key.name === "up") { move(highlight - 1); return true; }
    if (key.name === "pagedown") { move(highlight + visible); return true; }
    if (key.name === "pageup") { move(highlight - visible); return true; }
    if (key.name === "home") { move(0); return true; }
    if (key.name === "end") { move(rows.length - 1); return true; }
    if (key.name === "enter" && !key.ctrl && !key.alt) {
      if (highlighted) activateWorkspaceRow(highlighted, actions, state);
      return true;
    }
    const printable = printableKey(key)?.toLowerCase();
    if (printable === undefined) return false;
    if (printable === "t" && highlighted?.startThread) { highlighted.startThread(); return true; }
    if (printable === "o" && highlighted?.url) { openExternalUrl(highlighted.url, options); return true; }
    if (printable === "r" && actions.refreshWorkspaceView) { actions.refreshWorkspaceView(view); return true; }
    if (/^[1-9]$/.test(printable) && highlighted?.question) {
      const choice = highlighted.question.choices[Number(printable) - 1];
      if (choice !== undefined) {
        actions.answerWorkflowQuestion?.({ runId: highlighted.question.runId, questionId: highlighted.question.questionId, choice });
        return true;
      }
    }
    return false;
  };
  const hits: { readonly y: number; readonly value: string }[] = [];
  const onMouse = (key: Key, bounds: Rect): boolean => {
    const mouse = key.mouse;
    if (!mouse) return false;
    if (mouse.action === "scroll-up" || mouse.action === "scroll-down") {
      ui.offsets[view] = Math.max(0, Math.min(Math.max(0, rows.length - visible), (ui.offsets[view] ?? 0) + (mouse.action === "scroll-up" ? -1 : 1)));
      return true;
    }
    if (mouse.action !== "press" || mouse.button !== "left") return false;
    const hit = hits.find((candidate) => candidate.y === mouse.y);
    if (!hit || mouse.x < bounds.x || mouse.x >= bounds.x + bounds.columns) return false;
    ui.highlighted[view] = hit.value;
    const row = rows.find((candidate) => candidate.value === hit.value);
    if (row) activateWorkspaceRow(row, actions, state);
    return true;
  };

  WorkspaceRowList.Root(
    frame,
    { id: `t3-${view}-list`, label: `${view} entries`, onKey, onMouse },
    (root) => WorkspaceRowList.Content(root, rect, () => {
      for (let line = 0; line < rect.rows && offset + line < rows.length; line += 1) {
        const row = rows[offset + line];
        if (!row) continue;
        const y = rect.y + line;
        const isHighlighted = offset + line === highlight;
        const rowRect: Rect = { x: rect.x, y, columns: rect.columns, rows: 1 };
        const baseStyle = isHighlighted ? styles.popoverSelected : styles.text;
        if (isHighlighted) paint(frame, rowRect, styles.popoverSelected);
        hits.push({ y, value: row.value });
        const labelText = truncate(row.label, Math.max(0, rect.columns - 2));
        const labelWidth = widthOf(labelText);
        drawMatches(frame, rect.x + 1, y, labelText, query, baseStyle, rowRect, styles.sidebarMatch);
        if (row.detail && labelWidth + 3 < rect.columns) {
          text(frame, rect.x + labelWidth + 3, y, truncate(row.detail, Math.max(0, rect.columns - labelWidth - 4)), isHighlighted ? styles.popoverSelected : styles.muted, rowRect);
        }
      }
    }),
  );
}

function quickKeyHint(view: ListView, row: WorkspaceRow | undefined): string {
  const parts = ["Enter open"];
  if (row?.startThread) parts.push(view === "pull-requests" ? "t thread" : "t start thread");
  if (row?.url) parts.push("o open URL");
  if (row?.question && row.question.choices.length > 0) parts.push("1-9 answer");
  parts.push("r refresh");
  return parts.join(" · ");
}

function renderListWorkspaceView(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  view: ListView,
  rows: readonly WorkspaceRow[],
  emptyLines: readonly string[],
  options: WorkspaceViewOptions | undefined,
): void {
  let visibleRows: WorkspaceRow[] = [];
  const filterFocusId = `t3-${view}-filter/field`;
  if (frame.focused.length === 0) frame.focused = filterFocusId;
  const header = headerGroups(view, state, actions);
  Input.Root(
    frame,
    {
      id: `t3-${view}-filter`,
      label: `Filter ${view}`,
      placeholder: "Type to filter…",
      onSubmit: () => {
        const first = visibleRows[0];
        if (first) activateWorkspaceRow(first, actions, state);
      },
    },
    (input) => {
      const query = input.state.value.get();
      text(frame, rect.x, rect.y + 2, "/", styles.accent, rect);
      Input.Field(input, {
        x: rect.x + 2,
        y: rect.y + 2,
        columns: Math.max(1, rect.columns - 2),
        rows: 1,
      });
      text(frame, rect.x, rect.y + 3, "─".repeat(rect.columns), styles.paneBorder, rect);
      visibleRows = filterWorkspaceRows(rows, query);
      const footerRows = rect.rows > 6 ? 1 : 0;
      const body = { x: rect.x, y: rect.y + 4, columns: rect.columns, rows: Math.max(0, rect.rows - 4 - footerRows) };
      if (visibleRows.length === 0) {
        const guidance = rows.length === 0 ? emptyLines : ["No matching entries.", "Clear the filter to show everything again."];
        guidance.slice(0, body.rows).forEach((line, index) => {
          text(frame, body.x + 1, body.y + index, line, index === 0 ? styles.text : styles.muted, body);
        });
      } else {
        let listBody = body;
        const question = currentRow(view, visibleRows, actions)?.question;
        if (question && body.rows > 3) {
          const barY = body.y + body.rows - 1;
          listBody = { ...body, rows: body.rows - 1 };
          text(frame, body.x + 1, barY, truncate(`? ${question.prompt}`, Math.max(1, body.columns - 2)), styles.accent, body);
          let x = body.x + 3 + Math.min(widthOf(question.prompt), Math.max(0, body.columns - 30));
          question.choices.slice(0, 4).forEach((choice, index) => {
            x = drawChip(frame, body, x + 1, barY, `t3-workflows-answer-${question.questionId}-${index}`, `[${index + 1} ${truncate(choice, 14)}]`, styles.text, () => {
              actions.answerWorkflowQuestion?.({ runId: question.runId, questionId: question.questionId, choice });
            });
          });
        }
        renderRowList(frame, listBody, view, visibleRows, query, actions, styles, state, options);
      }
      if (footerRows > 0) {
        text(frame, rect.x + 1, rect.y + rect.rows - 1, truncate(quickKeyHint(view, currentRow(view, visibleRows, actions)), Math.max(1, rect.columns - 2)), styles.muted, rect);
      }
      // Header chips register last so Tab still goes filter → list.
      renderBackControl(frame, rect, view, actions);
      const refreshLabel = "[Refresh]";
      if (rect.columns > widthOf(refreshLabel) + 20) {
        drawChip(
          frame,
          rect,
          rect.x + rect.columns - widthOf(refreshLabel) - 1,
          rect.y,
          `t3-${view}-refresh`,
          refreshLabel,
          styles.accent,
          () => actions.refreshWorkspaceView?.(view),
        );
      }
      drawChipGroups(frame, { x: rect.x, y: rect.y + 1, columns: rect.columns, rows: 1 }, view, header.groups, header.trailing, styles);
    },
  );
}

function renderUsageView(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  renderBackControl(frame, rect, "usage", actions);
  const body = { x: rect.x, y: rect.y + 2, columns: rect.columns, rows: Math.max(0, rect.rows - 2) };
  if (body.rows <= 0) return;
  renderUsageDashboard(frame, body, state, actions, styles);
}

const VIEW_TITLES: Record<Exclude<WorkspaceViewKind, "threads">, string> = {
  "pull-requests": "Pull Requests",
  issues: "Issues",
  usage: "Usage & Cost",
  workflows: "Workflows & Scheduled Tasks",
};

export function renderWorkspaceView(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options?: WorkspaceViewOptions,
): void {
  const view = state.activeView ?? "threads";
  if (view === "threads" || rect.columns < 8 || rect.rows < 5) return;
  const inner = drawPane(frame, rect, {
    title: VIEW_TITLES[view],
    focused: frame.focused.startsWith(`t3-${view}`),
    styles,
  });
  if (inner.columns < 4 || inner.rows < 4) return;

  if (view === "pull-requests") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, rowsWithConnectionBanner(state, pullRequestRows(state, actions)), [
      `No ${viewUi(actions).pullRequestState === "all" ? "" : viewUi(actions).pullRequestState + " "}pull requests reported by the server.`,
      "Connect a source-control host or link a thread to a pull request.",
    ], options);
  } else if (view === "issues") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, rowsWithConnectionBanner(state, issueRows(state, actions)), [
      `No ${viewUi(actions).issueState === "all" ? "" : viewUi(actions).issueState + " "}issues reported by the server.`,
      "Connect an issue tracker to browse workspace issues here.",
    ], options);
  } else if (view === "workflows") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, rowsWithConnectionBanner(state, workflowRows(state, actions)), [
      viewUi(actions).workflowMode === "needs-you" ? "No workflow runs are waiting on you." : "No active or queued workflow runs.",
      "Workflow runs and scheduled tasks appear here when the server reports them.",
    ], options);
  } else {
    renderUsageView(frame, inner, state, actions, styles);
  }
}
