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
import {
  activeEnvironmentId,
  environmentConnection,
  issueEntriesOfState,
  pullRequestEntriesOfState,
  summarizeUsage,
  workflowEntriesOfState,
  type WorkspaceIssueEntry,
  type WorkspacePullRequestEntry,
  type WorkspaceWorkflowEntry,
} from "../state/workspaceProjection.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../state/rightPanelStore.ts";

type WorkspaceRowAction =
  | { readonly kind: "none" }
  | { readonly kind: "project"; readonly projectId: string }
  | { readonly kind: "thread"; readonly projectId: string; readonly threadId: string }
  | { readonly kind: "stop-active-run" }
  | { readonly kind: "stop-workflow"; readonly threadId: string; readonly subagentId: string }
  | { readonly kind: "open-right-panel"; readonly surfaceKind: "pull-request"; readonly key: string; readonly entry?: WorkspacePullRequestEntry }
  | { readonly kind: "open-right-panel"; readonly surfaceKind: "issue"; readonly key: string; readonly entry?: WorkspaceIssueEntry }
  | { readonly kind: "open-right-panel"; readonly surfaceKind: "workflow-run"; readonly key: string; readonly entry?: WorkspaceWorkflowEntry };

interface WorkspaceRow {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
  readonly search?: string;
  readonly action: WorkspaceRowAction;
}

function pullRequestDetail(entry: WorkspacePullRequestEntry): string {
  return [
    entry.repository,
    entry.state,
    entry.checksState === undefined ? undefined : `checks ${entry.checksState}`,
    entry.headBranch === undefined ? undefined : `branch ${entry.headBranch}`,
    entry.author === undefined ? undefined : `by ${entry.author}`,
    entry.updatedAt,
  ].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
}

function pullRequestRows(state: TuiAppState): WorkspaceRow[] {
  return pullRequestEntriesOfState(state).map((entry) => {
    const projectId = entry.projectId ?? (entry.threadId === undefined ? undefined : state.threads.find((thread) => thread.id === entry.threadId)?.projectId);
    const label = `${entry.number !== undefined ? `#${entry.number} ` : ""}${entry.title}`;
    const action: WorkspaceRowAction = entry.typed
      ? { kind: "open-right-panel", surfaceKind: "pull-request", key: entry.key, entry }
      : entry.threadId && projectId
        ? { kind: "thread", threadId: entry.threadId, projectId }
        : projectId
          ? { kind: "project", projectId }
          : { kind: "none" };
    return {
      value: `pull-request:${entry.key}`,
      label,
      detail: pullRequestDetail(entry),
      search: [label, entry.repository, entry.headBranch, entry.author, entry.url, entry.checksState].filter((part): part is string => typeof part === "string").join(" "),
      action,
    };
  });
}

function issueDetail(entry: WorkspaceIssueEntry): string {
  return [
    entry.tracker,
    entry.state,
    entry.assignee === undefined ? undefined : `assigned ${entry.assignee}`,
    entry.commentCount === undefined ? undefined : `${entry.commentCount} comments`,
    entry.updatedAt,
  ].filter((part): part is string => typeof part === "string" && part.length > 0).join(" · ");
}

function issueRows(state: TuiAppState): WorkspaceRow[] {
  return issueEntriesOfState(state).map((entry) => {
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
      search: [label, entry.tracker, entry.author, entry.assignee, entry.url, entry.projectTitle].filter((part): part is string => typeof part === "string").join(" "),
      action,
    };
  });
}

function workflowRows(state: TuiAppState): WorkspaceRow[] {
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
  for (const run of workflowEntriesOfState(state)) {
    if (run.stoppable && run.stopTarget !== undefined) {
      rows.push({
        value: `workflow-stop:${run.runId}`,
        label: `[stop] ${run.title}`,
        detail: "server-marked stoppable",
        search: `stop ${run.title} ${run.status}`,
        action: { kind: "stop-workflow", threadId: run.stopTarget.threadId, subagentId: run.stopTarget.subagentId },
      });
    }
    const projectId = run.projectId ?? (run.threadId === undefined ? undefined : state.threads.find((thread) => thread.id === run.threadId)?.projectId);
    rows.push({
      value: `workflow:${run.key}`,
      label: run.title,
      detail: run.status,
      search: `${run.title} ${run.status} ${run.scriptPath ?? ""}`,
      action:
        run.threadId && projectId
          ? { kind: "thread", threadId: run.threadId, projectId }
          : projectId
            ? { kind: "project", projectId }
            : { kind: "open-right-panel", surfaceKind: "workflow-run", key: run.runId, entry: run },
    });
  }
  return rows;
}

function connectionBannerRows(state: TuiAppState): WorkspaceRow[] {
  const connection = environmentConnection(state);
  if (connection.status === "connected") return [];
  const label = connection.status === "error" ? "⚠ Environment error" : "⚠ Environment disconnected";
  return [{
    value: `connection:${connection.status}`,
    label,
    detail: connection.error ?? (connection.status === "error" ? "The environment reported an error." : "Data is unavailable while this environment is disconnected."),
    search: "connection disconnected error environment",
    action: { kind: "none" },
  }];
}

function rowsWithConnectionBanner(state: TuiAppState, rows: readonly WorkspaceRow[]): WorkspaceRow[] {
  const banner = connectionBannerRows(state);
  return banner.length > 0 ? banner : [...rows];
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

function renderWorkspaceRows(
  frame: Frame,
  rect: Rect,
  view: WorkspaceViewKind,
  rows: readonly WorkspaceRow[],
  query: string,
  actions: TuiAppActions,
  styles: T3Styles,
  state: TuiAppState,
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
        if (row) activateWorkspaceRow(row, actions, state);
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
        if (first) activateWorkspaceRow(first, actions, state);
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
        renderWorkspaceRows(frame, body, view, visibleRows, query, actions, styles, state);
      }
      renderBackControl(frame, rect, view, actions);
    },
  );
}

function renderUsageRefreshControl(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
): void {
  if (rect.rows <= 0) return;
  Listbox.Root(
    frame,
    {
      id: "t3-usage-refresh",
      label: "Refresh usage rates",
      items: [{ value: "refresh", label: "[refresh rates]" }],
      onValueChange: () => actions.refreshUsageRates?.(activeEnvironmentId(state)),
    },
    (list) => Listbox.Content(list, { x: rect.x, y: rect.y, columns: rect.columns, rows: 1 }),
  );
}

function usageModelFilterLabel(state: TuiAppState): string | undefined {
  const filter = state.usageModelFilter ?? (typeof state.usageSummary === "object" && state.usageSummary !== null
    ? (state.usageSummary as Record<string, unknown>).modelFilter
    : undefined);
  if (filter === undefined || filter === null) return undefined;
  if (typeof filter === "string") return filter;
  if (Array.isArray(filter)) return filter.map((entry) => typeof entry === "string" ? entry : JSON.stringify(entry)).join(", ");
  return JSON.stringify(filter);
}

function renderLiveUsageSummary(
  frame: Frame,
  body: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
): void {
  const totals = summarizeUsage(state.usageSummary);
  const environment = state.connection.environmentName ?? state.serverConfig?.environment.label ?? state.settings.environmentName ?? "local";
  const filter = usageModelFilterLabel(state);
  const lines = [
    `Environment: ${environment}`,
    filter === undefined ? "Model filter: all models" : `Model filter: ${filter}`,
    `Input tokens: ${totals.inputTokens.toLocaleString()} · Output tokens: ${totals.outputTokens.toLocaleString()} · Total: ${totals.totalTokens.toLocaleString()}`,
    `Cost: $${totals.costUsd.toFixed(4)} · Records: ${totals.records}`,
    "Models:",
  ];
  let y = body.y;
  lines.forEach((line, index) => {
    if (y < body.y + body.rows) text(frame, body.x, y, truncate(line, body.columns), index === 0 ? styles.accent : styles.text, body);
    y += 1;
  });
  for (const model of totals.models.slice(0, Math.max(0, body.y + body.rows - y - 2))) {
    text(
      frame,
      body.x + 1,
      y,
      truncate(`${model.provider}/${model.model} — ${model.tokens.toLocaleString()} tokens — $${model.costUsd.toFixed(4)} (${model.records} records)`, Math.max(0, body.columns - 1)),
      styles.text,
      body,
    );
    y += 1;
  }
  if (totals.models.length === 0 && y < body.y + body.rows - 1) {
    text(frame, body.x + 1, y, "No billable model usage in this window.", styles.muted, body);
    y += 1;
  }
  if (y + 1 < body.y + body.rows) {
    renderUsageRefreshControl(frame, { x: body.x, y: y + 1, columns: body.columns, rows: 1 }, state, actions);
  }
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
  const connection = environmentConnection(state);
  if (connection.status !== "connected") {
    text(frame, body.x, body.y, connection.status === "error" ? "⚠ Environment error" : "⚠ Environment disconnected", styles.accent, body);
    text(frame, body.x, body.y + 1, truncate(connection.error ?? "Usage data is unavailable until the environment reconnects.", body.columns), styles.muted, body);
    return;
  }
  if (state.usageSummary != null) {
    renderLiveUsageSummary(frame, body, state, actions, styles);
    return;
  }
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
    renderListWorkspaceView(frame, inner, state, actions, styles, view, rowsWithConnectionBanner(state, pullRequestRows(state)), [
      "No open pull requests reported by the server.",
      "Connect a source-control host or link a thread to a pull request.",
    ]);
  } else if (view === "issues") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, rowsWithConnectionBanner(state, issueRows(state)), [
      "No open issues reported by the server.",
      "Connect an issue tracker to browse workspace issues here.",
    ]);
  } else if (view === "workflows") {
    renderListWorkspaceView(frame, inner, state, actions, styles, view, rowsWithConnectionBanner(state, workflowRows(state)), [
      "No active or queued workflow runs.",
      "Workflow runs and scheduled tasks appear here when the server reports them.",
    ]);
  } else {
    renderUsageView(frame, inner, state, actions, styles);
  }
}
