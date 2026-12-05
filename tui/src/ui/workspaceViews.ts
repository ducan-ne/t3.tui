import {
  drawMatches,
  drawMeter,
  type Frame,
  Input,
  Listbox,
  type Rect,
  scrollIntoView,
  text,
  truncate,
  widthOf,
} from "tui";
import { T3Shared } from "../t3-bridge/index.ts";
import { drawPane } from "./layout.ts";
import type { T3Styles } from "./theme.ts";
import type { TuiAppActions, TuiAppState, WorkspaceViewKind } from "./types.ts";

type UnknownRecord = Record<string, unknown>;

type WorkspaceRowAction =
  | { readonly kind: "none" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "thread"; readonly projectId: string; readonly threadId: string }
  | { readonly kind: "stop-active-run" };

interface WorkspaceRow {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
  readonly search?: string;
  readonly action: WorkspaceRowAction;
}

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null ? (value as UnknownRecord) : null;
}

function firstString(...values: readonly unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function firstNumber(...values: readonly unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function collectRecords(value: unknown, depth = 0): UnknownRecord[] {
  if (depth > 3) return [];
  if (Array.isArray(value)) return value.flatMap((entry) => collectRecords(entry, depth + 1));
  const record = asRecord(value);
  if (!record) return [];
  return [
    record,
    ...Object.values(record).flatMap((nested) =>
      Array.isArray(nested) || asRecord(nested) ? collectRecords(nested, depth + 1) : [],
    ),
  ];
}

function stateRecordsMatching(state: TuiAppState, keyPattern: RegExp): UnknownRecord[] {
  const source = state as unknown as UnknownRecord;
  return Object.entries(source).flatMap(([key, value]) => (keyPattern.test(key) ? collectRecords(value) : []));
}

function nestedRecord(record: UnknownRecord, ...keys: readonly string[]): UnknownRecord {
  for (const key of keys) {
    const nested = asRecord(record[key]);
    if (nested) return nested;
  }
  return record;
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

interface PullRequestRowData {
  readonly key: string;
  readonly title: string;
  readonly number?: number;
  readonly detail: string;
  readonly search: string;
  readonly projectId?: string;
  readonly threadId?: string;
}

function normalizePullRequest(
  input: UnknownRecord,
  fallback: { readonly projectId?: string; readonly threadId?: string } = {},
): PullRequestRowData | null {
  const record = nestedRecord(input, "pullRequest", "summary", "pr");
  const title = firstString(record.title, input.title);
  if (!title) return null;
  const rawState = firstString(record.state, record.status)?.toLowerCase();
  if (rawState === "closed" || rawState === "merged") return null;
  const number = firstNumber(record.number, record.prNumber, input.number);
  const repository = firstString(record.repository, record.repositoryName, record.repo, input.repository);
  const projectId = firstString(record.projectId, input.projectId, fallback.projectId);
  const threadId = firstString(
    record.threadId,
    input.threadId,
    asRecord(record.thread)?.id,
    asRecord(input.thread)?.id,
    fallback.threadId,
  );
  const author = firstString(asRecord(record.author)?.login, asRecord(record.author)?.name, record.author);
  const branch = firstString(record.headBranch, record.branch, record.sourceBranch);
  const url = firstString(record.url, record.htmlUrl, input.url);
  const detail = [
    repository,
    rawState ?? "open",
    branch ? `branch ${branch}` : undefined,
    author ? `by ${author}` : undefined,
    record.updatedAt,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" · ");
  const label = `${number !== undefined ? `#${number} ` : ""}${title}`;
  return {
    key: firstString(record.id, url, `${projectId ?? ""}:${repository ?? ""}:${number ?? title}`) ?? label,
    title,
    ...(number === undefined ? {} : { number }),
    detail,
    search: [label, repository, branch, author, url].filter((part): part is string => typeof part === "string").join(" "),
    ...(projectId === undefined ? {} : { projectId }),
    ...(threadId === undefined ? {} : { threadId }),
  };
}

function pullRequestRows(state: TuiAppState): WorkspaceRow[] {
  const direct = stateRecordsMatching(state, /pull.?request/i);
  const fromThreads: UnknownRecord[] = [];
  for (const thread of state.threads) {
    const record = asRecord(thread);
    if (!record) continue;
    for (const key of ["linkedPullRequest", "branchPullRequest"]) {
      const value = asRecord(record[key]);
      if (value) fromThreads.push({ ...value, threadId: thread.id, projectId: thread.projectId });
    }
    const list = record.pullRequests;
    if (Array.isArray(list)) {
      for (const entry of list) {
        const value = asRecord(entry);
        if (value) fromThreads.push({ ...value, threadId: thread.id, projectId: thread.projectId });
      }
    }
  }
  const normalized = uniqueBy(
    [...direct, ...fromThreads]
      .map((record) => normalizePullRequest(record))
      .filter((row): row is PullRequestRowData => row !== null)
      .map((row) => {
        if (row.projectId !== undefined || row.threadId === undefined) return row;
        const projectId = state.threads.find((thread) => thread.id === row.threadId)?.projectId;
        return projectId === undefined ? row : { ...row, projectId };
      }),
    (row) => row.key,
  );
  return normalized.map((row) => ({
    value: `pull-request:${row.key}`,
    label: `${row.number !== undefined ? `#${row.number} ` : ""}${row.title}`,
    detail: row.detail,
    search: row.search,
    action:
      row.threadId && row.projectId
        ? { kind: "thread", threadId: row.threadId, projectId: row.projectId }
        : row.projectId
          ? { kind: "project", projectId: row.projectId }
          : { kind: "none" },
  }));
}

interface IssueRowData {
  readonly key: string;
  readonly displayKey?: string;
  readonly title: string;
  readonly detail: string;
  readonly search: string;
  readonly projectId?: string;
}

function normalizeIssue(input: UnknownRecord): IssueRowData | null {
  const record = nestedRecord(input, "issue", "summary");
  const title = firstString(record.title, input.title);
  if (!title) return null;
  const stateRecord = asRecord(record.state) ?? asRecord(record.status);
  const stateCategory = firstString(stateRecord?.category)?.toLowerCase();
  const stateName = firstString(
    stateRecord?.name,
    typeof record.state === "string" ? record.state : undefined,
    typeof record.status === "string" ? record.status : undefined,
  );
  const stateLabel = stateName ?? stateCategory ?? "open";
  const rawState = stateLabel.toLowerCase();
  if (stateCategory === "closed" || rawState === "closed" || rawState === "done" || rawState === "completed") return null;
  const displayKey = firstString(
    record.displayKey,
    record.key,
    typeof record.number === "number" ? String(record.number) : undefined,
  );
  const projectId = firstString(record.projectId, input.projectId);
  const projectTitle = firstString(record.projectTitle, input.projectTitle);
  const tracker = firstString(record.tracker, record.host, record.provider);
  const assigneeRecord = Array.isArray(record.assignees) ? asRecord(record.assignees[0]) : null;
  const assignee = firstString(assigneeRecord?.login, assigneeRecord?.name);
  const detail = [
    tracker,
    projectTitle,
    stateLabel,
    assignee ? `assigned ${assignee}` : undefined,
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" · ");
  return {
    key: firstString(record.id, record.url, `${projectId ?? ""}:${tracker ?? ""}:${displayKey ?? title}`) ?? title,
    ...(displayKey === undefined ? {} : { displayKey }),
    title,
    detail,
    search: [displayKey, title, tracker, projectTitle, assignee]
      .filter((part): part is string => typeof part === "string")
      .join(" "),
    ...(projectId === undefined ? {} : { projectId }),
  };
}
function issueRows(state: TuiAppState): WorkspaceRow[] {
  const rows = uniqueBy(
    stateRecordsMatching(state, /issue/i)
      .map((record) => normalizeIssue(record))
      .filter((row): row is IssueRowData => row !== null),
    (row) => row.key,
  );
  return rows.map((row) => ({
    value: `issue:${row.key}`,
    label: `${row.displayKey !== undefined ? `${row.displayKey} ` : ""}${row.title}`,
    detail: row.detail,
    search: row.search,
    action: row.projectId ? { kind: "project", projectId: row.projectId } : { kind: "none" },
  }));
}

interface WorkflowRunData {
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly projectId?: string;
  readonly threadId?: string;
}

function activeWorkflowStatus(status: string): boolean {
  return ["preparing", "starting", "running", "waiting", "active"].includes(status);
}

function normalizeWorkflowRun(
  input: UnknownRecord,
  fallback: { readonly projectId?: string; readonly threadId?: string; readonly title?: string } = {},
): WorkflowRunData | null {
  const record = nestedRecord(input, "run", "workflowRun", "task");
  const status = (firstString(record.status, record.state) ?? (record.queued === true ? "queued" : "active")).toLowerCase();
  if (!activeWorkflowStatus(status) && status !== "queued") return null;
  const threadId = firstString(record.threadId, input.threadId, asRecord(record.thread)?.id, fallback.threadId);
  const projectId = firstString(record.projectId, input.projectId, fallback.projectId);
  const messageRecord = asRecord(record.message) ?? asRecord(input.message);
  const title = firstString(
    record.title,
    record.name,
    record.text,
    typeof record.message === "string" ? record.message : undefined,
    input.title,
    input.text,
    typeof input.message === "string" ? input.message : undefined,
    messageRecord?.text,
    messageRecord?.title,
    fallback.title,
  ) ?? (status === "queued" ? "Queued run" : "Active run");
  return {
    key: firstString(record.id, record.runId, `${threadId ?? ""}:${status}:${title}`) ?? title,
    title,
    status,
    ...(projectId === undefined ? {} : { projectId }),
    ...(threadId === undefined ? {} : { threadId }),
  };
}

function looksLikeWorkflowRun(record: UnknownRecord): boolean {
  return (
    (typeof record.status === "string" || typeof record.state === "string") &&
    (typeof record.id === "string" ||
      typeof record.runId === "string" ||
      typeof record.threadId === "string" ||
      typeof record.title === "string" ||
      typeof record.text === "string")
  );
}

function collectWorkflowCandidates(value: unknown, out: UnknownRecord[] = [], depth = 0): UnknownRecord[] {
  if (depth > 3) return out;
  if (Array.isArray(value)) {
    for (const entry of value) collectWorkflowCandidates(entry, out, depth + 1);
    return out;
  }
  const record = asRecord(value);
  if (!record) return out;

  const inheritedThreadId = firstString(record.threadId, asRecord(record.thread)?.id);
  const inheritedProjectId = firstString(record.projectId);
  const activeRun = asRecord(record.activeRun);
  if (activeRun) {
    const title = firstString(activeRun.title, asRecord(record.thread)?.title);
    out.push({
      ...activeRun,
      ...(title === undefined ? {} : { title }),
      ...(inheritedThreadId === undefined ? {} : { threadId: inheritedThreadId }),
      ...(inheritedProjectId === undefined ? {} : { projectId: inheritedProjectId }),
    });
  }
  if (Array.isArray(record.queuedRuns)) {
    for (const entry of record.queuedRuns) {
      const queued = asRecord(entry);
      if (!queued) continue;
      const run = asRecord(queued.run) ?? queued;
      out.push({
        ...run,
        title: firstString(queued.text, asRecord(queued.message)?.text, run.title),
        threadId: firstString(run.threadId, inheritedThreadId),
        projectId: firstString(run.projectId, inheritedProjectId),
      });
    }
  }
  if (Array.isArray(record.runs)) {
    const messages = Array.isArray(record.messages) ? record.messages.map(asRecord).filter((m): m is UnknownRecord => m !== null) : [];
    for (const entry of record.runs) {
      const run = asRecord(entry);
      if (!run) continue;
      const message = messages.find((candidate) => candidate.id === run.userMessageId);
      out.push({
        ...run,
        title: firstString(run.title, message?.text, message?.title),
        threadId: firstString(run.threadId, inheritedThreadId, asRecord(record.thread)?.id),
        projectId: firstString(run.projectId, inheritedProjectId, asRecord(record.thread)?.projectId),
      });
    }
  }
  if (activeRun || Array.isArray(record.queuedRuns) || Array.isArray(record.runs)) return out;
  if (looksLikeWorkflowRun(record)) {
    out.push(record);
    return out;
  }
  for (const nested of Object.values(record)) {
    if (Array.isArray(nested) || asRecord(nested)) collectWorkflowCandidates(nested, out, depth + 1);
  }
  return out;
}

function workflowCandidates(state: TuiAppState): UnknownRecord[] {
  const source = state as unknown as UnknownRecord;
  const out: UnknownRecord[] = [];
  for (const [key, value] of Object.entries(source)) {
    if (/workflow|scheduledtask|^runs$|threadruns/i.test(key)) collectWorkflowCandidates(value, out);
  }
  return out;
}

function workflowRows(state: TuiAppState): WorkspaceRow[] {
  const direct = workflowCandidates(state)
    .map((record) => normalizeWorkflowRun(record))
    .filter((row): row is WorkflowRunData => row !== null)
    .map((row) => {
      const thread = row.threadId === undefined ? undefined : state.threads.find((candidate) => candidate.id === row.threadId);
      const title = (row.title === "Active run" || row.title === "Queued run") && thread ? thread.title : row.title;
      if (row.projectId !== undefined) return title === row.title ? row : { ...row, title };
      return thread ? { ...row, title, projectId: thread.projectId } : { ...row, title };
    });
  const directThreadIds = new Set(direct.map((row) => row.threadId).filter((id) => id !== undefined));
  const derived = state.threads.flatMap((thread) => {
    if (directThreadIds.has(thread.id)) return [];
    const active =
      thread.status === "working" ||
      thread.status === "waiting_approval" ||
      thread.status === "waiting_input" ||
      (state.activeRunActive === true && thread.id === state.activeThreadId);
    if (!active) return [];
    const row = normalizeWorkflowRun(
      {
        id: `derived:${thread.id}`,
        title: thread.title,
        status: "active",
        threadId: thread.id,
        projectId: thread.projectId,
      },
      { title: thread.title },
    );
    return row ? [row] : [];
  });
  const runs = uniqueBy([...direct, ...derived], (row) => row.key).sort((left, right) => {
    const leftActive = activeWorkflowStatus(left.status) ? 0 : 1;
    const rightActive = activeWorkflowStatus(right.status) ? 0 : 1;
    return leftActive - rightActive;
  });
  const rows: WorkspaceRow[] = [];
  if (state.canStopRun === true) {
    rows.push({
      value: "workflow:stop-active-run",
      label: "Stop active run",
      detail: "ctrl+.",
      search: "stop interrupt cancel active run",
      action: { kind: "stop-active-run" },
    });
  }
  for (const run of runs) {
    rows.push({
      value: `workflow:${run.key}`,
      label: run.title,
      detail: run.status,
      search: `${run.title} ${run.status}`,
      action:
        run.threadId && run.projectId
          ? { kind: "thread", threadId: run.threadId, projectId: run.projectId }
          : run.projectId
            ? { kind: "project", projectId: run.projectId }
            : { kind: "none" },
    });
  }
  return rows;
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

function activateWorkspaceRow(row: WorkspaceRow, actions: TuiAppActions): void {
  if (row.action.kind === "thread") {
    actions.selectProject(row.action.projectId);
    actions.selectThread(row.action.threadId);
    actions.setActiveView?.("threads");
  } else if (row.action.kind === "project") {
    actions.selectProject(row.action.projectId);
    actions.setActiveView?.("threads");
  } else if (row.action.kind === "stop-active-run") {
    actions.stopActiveRun?.();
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

function renderWorkspaceRows(
  frame: Frame,
  rect: Rect,
  view: WorkspaceViewKind,
  rows: readonly WorkspaceRow[],
  query: string,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  if (rows.length === 0 || rect.rows <= 0) return;
  Listbox.Root(
    frame,
    {
      id: `t3-${view}-list`,
      label: `${view} entries`,
      items: rows.map((row) => ({ value: row.value, label: row.label })),
      onValueChange: (value) => {
        const row = rows.find((candidate) => candidate.value === value);
        if (row) activateWorkspaceRow(row, actions);
      },
    },
    (list) =>
      Listbox.Content(list, rect, (content) => {
        const items = content.api.items();
        const current = content.api.current();
        const index = Math.max(0, items.findIndex((item) => item.value === current));
        const offset = scrollIntoView(content.state.offset, index, content.rect.rows, items.length);
        content.state.offset = offset;
        for (let line = 0; line < content.rect.rows && offset + line < items.length; line++) {
          const item = items[offset + line];
          if (!item) continue;
          Listbox.Item(
            content,
            { x: content.rect.x, y: content.rect.y + line, columns: content.rect.columns, rows: 1 },
            (itemPart) => {
              const row = rows.find((candidate) => candidate.value === itemPart.value);
              const labelWidth = Math.min(widthOf(itemPart.label), Math.max(0, itemPart.rect.columns - 2));
              drawMatches(
                itemPart.frame,
                itemPart.rect.x + 1,
                itemPart.rect.y,
                truncate(itemPart.label, Math.max(0, itemPart.rect.columns - 2)),
                query,
                itemPart.style,
                itemPart.rect,
                styles.sidebarMatch,
              );
              if (row?.detail && labelWidth + 3 < itemPart.rect.columns) {
                text(
                  itemPart.frame,
                  itemPart.rect.x + labelWidth + 2,
                  itemPart.rect.y,
                  truncate(row.detail, Math.max(0, itemPart.rect.columns - labelWidth - 3)),
                  styles.muted,
                  itemPart.rect,
                );
              }
            },
            item,
          );
        }
      }),
  );
}

function renderListWorkspaceView(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  view: Exclude<WorkspaceViewKind, "threads" | "usage">,
  rows: readonly WorkspaceRow[],
  emptyLines: readonly string[],
): void {
  let visibleRows: WorkspaceRow[] = [];
  Input.Root(
    frame,
    {
      id: `t3-${view}-filter`,
      label: `Filter ${view}`,
      placeholder: "Type to filter…",
      onSubmit: () => {
        const first = visibleRows[0];
        if (first) activateWorkspaceRow(first, actions);
      },
    },
    (input) => {
      const query = input.state.value.get();
      text(frame, rect.x, rect.y + 1, "/", styles.accent, rect);
      Input.Field(input, {
        x: rect.x + 2,
        y: rect.y + 1,
        columns: Math.max(1, rect.columns - 2),
        rows: 1,
      });
      text(frame, rect.x, rect.y + 2, "─".repeat(rect.columns), styles.paneBorder, rect);
      visibleRows = filterWorkspaceRows(rows, query);
      const body = { x: rect.x, y: rect.y + 3, columns: rect.columns, rows: Math.max(0, rect.rows - 3) };
      if (visibleRows.length === 0) {
        const guidance = rows.length === 0 ? emptyLines : ["No matching entries.", "Clear the filter to show everything again."];
        guidance.slice(0, body.rows).forEach((line, index) => {
          text(frame, body.x + 1, body.y + index, line, index === 0 ? styles.text : styles.muted, body);
        });
      } else {
        renderWorkspaceRows(frame, body, view, visibleRows, query, actions, styles);
      }
      renderBackControl(frame, rect, view, actions);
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
  const serverProviderCount = Array.isArray(state.serverConfig?.providers) ? state.serverConfig.providers.length : 0;
  const providerCount = state.settings.providerModels
    ? new Set(state.settings.providerModels.map((option) => option.provider)).size
    : serverProviderCount > 0
      ? serverProviderCount
      : state.settings.defaultProvider
        ? 1
        : 0;
  const modelCount = state.settings.providerModels?.length ?? state.settings.availableModels.length;
  const working = state.threads.filter(
    (thread) => thread.status === "working" || thread.status === "waiting_approval" || thread.status === "waiting_input",
  ).length;
  const active = state.threads.filter((thread) => thread.status !== "settled" && thread.status !== "error").length;
  const settled = state.threads.filter((thread) => thread.status === "settled").length;
  const errored = state.threads.filter((thread) => thread.status === "error").length;
  const lines = [
    `Environment: ${state.connection.environmentName ?? state.serverConfig?.environment.label ?? state.settings.environmentName ?? "local"}`,
    `Providers: ${providerCount} · Models: ${modelCount}`,
    `Threads — Active: ${active} · Working: ${working} · Settled: ${settled} · Error: ${errored}`,
    `Active runs: ${state.activeRunActive === true ? 1 : 0}`,
    "Threads by project:",
  ];
  lines.forEach((line, index) => {
    if (index < body.rows) text(frame, body.x, body.y + index, truncate(line, body.columns), index === 0 ? styles.accent : styles.text, body);
  });
  const barStart = body.y + lines.length + 1;
  const projectRows = state.projects.map((project) => ({
    project,
    count: Math.max(
      project.threadIds.length,
      state.threads.filter((thread) => thread.projectId === project.id).length,
    ),
  }));
  const maximum = Math.max(1, ...projectRows.map((row) => row.count));
  const available = Math.max(0, body.y + body.rows - barStart);
  projectRows.slice(0, available).forEach((row, index) => {
    const y = barStart + index;
    const label = truncate(row.project.title, Math.min(20, Math.max(8, body.columns - 24)));
    text(frame, body.x, y, label, styles.text, body);
    const barX = body.x + Math.min(22, Math.max(10, Math.floor(body.columns * 0.35)));
    const barWidth = Math.max(4, body.x + body.columns - barX - 6);
    if (barX + barWidth <= body.x + body.columns) {
      drawMeter(
        frame,
        { x: barX, y, columns: barWidth, rows: 1 },
        row.count / maximum,
        { style: styles.accent, track: styles.muted },
      );
      text(frame, body.x + body.columns - 4, y, String(row.count), styles.muted, body);
    }
  });
  if (projectRows.length === 0 && available > 0) {
    text(frame, body.x, barStart, "No project thread distribution reported yet.", styles.muted, body);
  }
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
    renderListWorkspaceView(frame, inner, state, actions, styles, view, pullRequestRows(state), [
      "No open pull requests reported by the server.",
      "Connect a source-control host or link a thread to a pull request.",
    ]);
  } else if (view === "issues") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, issueRows(state), [
      "No open issues reported by the server.",
      "Connect an issue tracker to browse workspace issues here.",
    ]);
  } else if (view === "workflows") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, workflowRows(state), [
      "No active or queued workflow runs.",
      "Workflow runs and scheduled tasks appear here when the server reports them.",
    ]);
  } else {
    renderUsageView(frame, inner, state, actions, styles);
  }
}
