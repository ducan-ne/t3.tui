import {
  definePrimitive,
  drawBox,
  type Frame,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";

import { renderOverlayBackdrop, renderOverlayCloseButton } from "../overlayBackdrop.ts";
import {
  deriveThreadDetailsModel,
  formatThreadDetailsCost,
  formatThreadDetailsTokens,
  type ThreadDetailsIssueRow,
  type ThreadDetailsModel,
  type ThreadDetailsPullRequestRow,
  type ThreadDetailsRelationshipRow,
  resolveThreadDetailsVisibility,
} from "./projection.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelThreadKeyFor,
} from "../../state/rightPanelStore.ts";
import type { T3Styles } from "../theme.ts";
import type { ThreadSummary, TuiAppActions, TuiAppState } from "../types.ts";

type PanelDataBlockId =
  | "workspace"
  | "pullRequests"
  | "issues"
  | "subagents"
  | "checkpoints"
  | "tasks"
  | "usage";

type PanelBlockId = PanelDataBlockId | "customize";

type PanelRowKind = "section" | "text" | "action" | "toggle" | "meter";

interface ThreadDetailsPanelActionInput {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
}

export interface ThreadDetailsPanelRow {
  readonly id: string;
  readonly kind: PanelRowKind;
  readonly block: PanelBlockId;
  readonly label: string;
  readonly detail?: string;
  readonly checked?: boolean;
  readonly fraction?: number | null;
  readonly action?: (input: ThreadDetailsPanelActionInput) => void;
}

interface PanelBlockSetting {
  readonly id: PanelDataBlockId;
  readonly label: string;
  readonly aliases: readonly string[];
}

const PANEL_BLOCK_SETTINGS: readonly PanelBlockSetting[] = [
  { id: "workspace", label: "Show workspace & branch", aliases: ["workspace", "environment", "openIn", "branch", "gitActions", "changes"] },
  { id: "pullRequests", label: "Show pull requests", aliases: ["pullRequests", "branch"] },
  { id: "issues", label: "Show linked issues", aliases: ["issues"] },
  { id: "subagents", label: "Show subagents", aliases: ["subagents", "relationships", "lineage", "sideChats"] },
  { id: "checkpoints", label: "Show checkpoints", aliases: ["checkpoints"] },
  { id: "tasks", label: "Show plan & tasks", aliases: ["tasks"] },
  { id: "usage", label: "Show context & usage", aliases: ["usage", "context"] },
];

const fallbackDetailsOpen = new WeakMap<TuiAppActions, boolean>();
const detailsModelCache = new WeakMap<TuiAppState, ThreadDetailsModel>();
const detailsRowsCache = new WeakMap<TuiAppState, readonly ThreadDetailsPanelRow[]>();

export function resolveThreadDetailsOpen(state: TuiAppState, actions: TuiAppActions): boolean {
  return state.threadDetailsOpen ?? fallbackDetailsOpen.get(actions) ?? false;
}

export function setThreadDetailsOpen(
  state: TuiAppState,
  actions: TuiAppActions,
  open: boolean,
  frame?: Frame,
): void {
  const current = resolveThreadDetailsOpen(state, actions);
  if (current === open) return;
  if (state.threadDetailsOpen === undefined) {
    fallbackDetailsOpen.set(actions, open);
  }
  actions.toggleThreadDetails?.();
  frame?.redraw();
}

export function toggleThreadDetailsOpen(state: TuiAppState, actions: TuiAppActions, frame?: Frame): void {
  setThreadDetailsOpen(state, actions, !resolveThreadDetailsOpen(state, actions), frame);
}

function detailsModel(state: TuiAppState): ThreadDetailsModel {
  const cached = detailsModelCache.get(state);
  if (cached !== undefined) return cached;
  const model = deriveThreadDetailsModel(state);
  detailsModelCache.set(state, model);
  return model;
}

function activeThread(state: TuiAppState): ThreadSummary | null {
  return state.threads.find((thread) => thread.id === state.activeThreadId) ??
    state.threads.find((thread) => thread.projectId === state.activeProjectId) ??
    null;
}

function detailItems(state: TuiAppState): Record<string, boolean> {
  const value: unknown = state.clientSettings?.threadDetailsItems;
  if (typeof value !== "object" || value === null) return {};
  const result: Record<string, boolean> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "boolean") result[key] = item;
  }
  return result;
}

function panelBlockVisible(state: TuiAppState, id: PanelDataBlockId): boolean {
  const overrides = detailItems(state);
  const direct = overrides[id];
  if (direct !== undefined) return direct;
  const setting = PANEL_BLOCK_SETTINGS.find((candidate) => candidate.id === id);
  for (const alias of setting?.aliases ?? []) {
    const value = overrides[alias];
    if (value !== undefined) return value;
  }
  const canonical = resolveThreadDetailsVisibility(state.clientSettings ?? {});
  if (id === "workspace") return canonical.workspace || canonical.git;
  if (id === "pullRequests") return canonical.pullRequests;
  if (id === "issues") return canonical.issues;
  if (id === "subagents") return canonical.relationships;
  if (id === "tasks") return canonical.tasks;
  if (id === "usage") return canonical.usage;
  return true;
}

function visiblePanelBlocks(state: TuiAppState): ReadonlySet<PanelDataBlockId> {
  return new Set(PANEL_BLOCK_SETTINGS.filter((setting) => panelBlockVisible(state, setting.id)).map((setting) => setting.id));
}

function withDetailItem(state: TuiAppState, id: PanelDataBlockId, visible: boolean): Record<string, boolean> {
  return { ...detailItems(state), [id]: visible };
}

function revealRightPanelWhenHidden(state: TuiAppState, actions: TuiAppActions): void {
  if (!state.diffDrawerVisible) actions.toggleDiffDrawer();
}

function openPullRequestSurface(state: TuiAppState, actions: TuiAppActions, key: string): void {
  if (actions.openRightPanelSurface) {
    actions.openRightPanelSurface("pull-request", key);
    return;
  }
  const store = getRightPanelStoreForIntegrationKey(actions);
  store.openPullRequest(rightPanelThreadKeyFor(state), { key });
  revealRightPanelWhenHidden(state, actions);
}

function openIssueSurface(state: TuiAppState, actions: TuiAppActions, key: string): void {
  if (actions.openRightPanelSurface) {
    actions.openRightPanelSurface("issue", key);
    return;
  }
  const store = getRightPanelStoreForIntegrationKey(actions);
  store.openIssue(rightPanelThreadKeyFor(state), { key });
  revealRightPanelWhenHidden(state, actions);
}

function openCheckpointsSurface(state: TuiAppState, actions: TuiAppActions, runId?: string): void {
  if (actions.openCheckpointsSurface) {
    actions.openCheckpointsSurface(runId);
    revealRightPanelWhenHidden(state, actions);
    return;
  }
  const store = getRightPanelStoreForIntegrationKey(actions);
  store.openCheckpoints(rightPanelThreadKeyFor(state), runId);
  revealRightPanelWhenHidden(state, actions);
}

function openChangesSurface(state: TuiAppState, actions: TuiAppActions): void {
  const store = getRightPanelStoreForIntegrationKey(actions);
  store.open(rightPanelThreadKeyFor(state), "diff");
  revealRightPanelWhenHidden(state, actions);
}

function activeProviderAndModel(state: TuiAppState, thread: ThreadSummary | null): {
  readonly provider: string | null;
  readonly model: string | null;
} {
  const selection = state.activeThreadProjection?.thread.modelSelection ?? null;
  return {
    provider: thread?.provider ?? selection?.instanceId ?? state.composerControls?.provider ?? state.settings.defaultProvider ?? null,
    model: thread?.modelLabel ?? selection?.model ?? state.composerControls?.model ?? state.settings.defaultModel ?? null,
  };
}

function valueRow(block: PanelBlockId, id: string, label: string, value: string | null): ThreadDetailsPanelRow {
  return { id: `${block}:${id}`, kind: "text", block, label, detail: value ?? "—" };
}

function sectionRow(block: PanelBlockId, title: string, detail?: string): ThreadDetailsPanelRow {
  return {
    id: `section:${block}`,
    kind: "section",
    block,
    label: title,
    ...(detail === undefined ? {} : { detail }),
  };
}

function textRow(block: PanelBlockId, id: string, label: string, detail?: string): ThreadDetailsPanelRow {
  return {
    id: `${block}:${id}`,
    kind: "text",
    block,
    label,
    ...(detail === undefined ? {} : { detail }),
  };
}

function pullRequestMeta(row: ThreadDetailsPullRequestRow): string {
  const parts = [row.state];
  if (row.checksState !== null) parts.push(`checks ${row.checksState}`);
  if (row.additions !== null || row.deletions !== null) parts.push(`+${row.additions ?? 0} -${row.deletions ?? 0}`);
  if (row.changedFiles !== null) parts.push(`${row.changedFiles} files`);
  return parts.join(" · ");
}

function issueMeta(row: ThreadDetailsIssueRow): string {
  return [row.state, row.tracker, row.commentCount === null ? null : `${row.commentCount} comments`].filter((part) => part !== null).join(" · ");
}

interface PullRequestDisplayRow {
  readonly key: string;
  readonly surfaceKey: string;
  readonly label: string;
  readonly title: string;
  readonly meta: string;
}

function pullRequestDisplayRows(state: TuiAppState, model: ThreadDetailsModel): readonly PullRequestDisplayRow[] {
  const projected = model.blocks.pullRequests?.rows ?? [];
  const rows = projected.map((row) => ({
    key: row.key,
    surfaceKey: row.surfaceKey,
    label: `#${row.number}`,
    title: row.title,
    meta: pullRequestMeta(row),
  }));
  if (rows.length > 0) return rows;
  const thread = activeThread(state);
  if (thread?.pullRequestNumber === null || thread?.pullRequestNumber === undefined) return [];
  const number = String(thread.pullRequestNumber);
  return [{
    key: `thread:${number}`,
    surfaceKey: number,
    label: `#${number}`,
    title: `Pull request #${number}`,
    meta: thread.pullRequestState ?? "linked",
  }];
}

interface IssueDisplayRow {
  readonly key: string;
  readonly label: string;
  readonly title: string;
  readonly meta: string;
}

function issueDisplayRows(state: TuiAppState, model: ThreadDetailsModel): readonly IssueDisplayRow[] {
  return (model.blocks.issues?.rows ?? []).map((row) => ({
    key: row.key,
    label: row.displayKey,
    title: row.title,
    meta: issueMeta(row),
  }));
}

function subagentRows(model: ThreadDetailsModel): readonly ThreadDetailsRelationshipRow[] {
  return (model.blocks.relationships?.rows ?? []).filter((row) => row.relation === "child");
}

function checkpointTotals(checkpoint: NonNullable<TuiAppState["checkpoints"]>[number]): {
  readonly count: number;
  readonly additions: number;
  readonly deletions: number;
} {
  if (checkpoint.filesTotal !== undefined) return checkpoint.filesTotal;
  return {
    count: checkpoint.files.length,
    additions: checkpoint.files.reduce((total, file) => total + file.additions, 0),
    deletions: checkpoint.files.reduce((total, file) => total + file.deletions, 0),
  };
}

function percentageText(value: number | null): string {
  return value === null ? "—" : `${Math.round(value)}%`;
}

function usageRows(state: TuiAppState, model: ThreadDetailsModel): readonly ThreadDetailsPanelRow[] {
  const usage = model.blocks.usage;
  if (usage === null) {
    return [textRow("usage", "empty", "No context or usage data yet")];
  }
  const rows: ThreadDetailsPanelRow[] = [];
  const context = usage.context;
  if (context !== null) {
    const maximum = context.maxTokens === null ? "∞" : formatThreadDetailsTokens(context.maxTokens);
    rows.push({
      id: "usage:context",
      kind: "meter",
      block: "usage",
      label: "Context",
      detail: `${formatThreadDetailsTokens(context.usedTokens)}/${maximum} · ${percentageText(context.usedPercentage)}`,
      fraction: context.usedPercentage === null ? null : Math.max(0, Math.min(1, context.usedPercentage / 100)),
    });
    rows.push(valueRow("usage", "remaining", "Remaining", context.remainingTokens === null ? null : `${formatThreadDetailsTokens(context.remainingTokens)} tokens`));
  }
  const usageEnabled = state.clientSettings?.threadDetailsUsageEnabled === true;
  if (usageEnabled) {
    rows.push(valueRow("usage", "input", "Input", usage.tokens.inputTokens === null ? null : formatThreadDetailsTokens(usage.tokens.inputTokens)));
    rows.push(valueRow("usage", "cached", "Cached", usage.tokens.cachedInputTokens === null ? null : formatThreadDetailsTokens(usage.tokens.cachedInputTokens)));
    rows.push(valueRow("usage", "output", "Output", usage.tokens.outputTokens === null ? null : formatThreadDetailsTokens(usage.tokens.outputTokens)));
    rows.push(valueRow("usage", "cost", "Cost", formatThreadDetailsCost(usage.tokens.cost)));
  } else {
    rows.push(textRow("usage", "usage-disabled", "Token usage details are off"));
  }
  return rows;
}

function buildRowsUncached(state: TuiAppState): readonly ThreadDetailsPanelRow[] {
  const model = detailsModel(state);
  const thread = activeThread(state);
  const project = state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId)) ?? null;
  const visible = visiblePanelBlocks(state);
  const rows: ThreadDetailsPanelRow[] = [];
  const usedIds = new Map<string, number>();
  const push = (row: ThreadDetailsPanelRow): void => {
    const count = usedIds.get(row.id) ?? 0;
    usedIds.set(row.id, count + 1);
    rows.push(count === 0 ? row : { ...row, id: `${row.id}:${count}` });
  };

  const renderBlock = (blockId: PanelBlockId): void => {
    if (blockId === "workspace") {
      const workspace = model.blocks.workspace;
      const git = model.blocks.git;
      const selection = activeProviderAndModel(state, thread);
      push(sectionRow("workspace", "Workspace"));
      push(valueRow("workspace", "project", "Project", project?.title ?? workspace?.projectName ?? null));
      push(valueRow("workspace", "environment", "Environment", workspace?.environmentName ?? state.connection.environmentName ?? null));
      push(valueRow("workspace", "provider", "Provider", selection.provider));
      push(valueRow("workspace", "model", "Model", selection.model));
      push(valueRow("workspace", "branch", "Branch", workspace?.branch ?? thread?.branch ?? null));
      push(valueRow("workspace", "worktree", "Worktree", workspace?.worktreePath ?? thread?.worktreePath ?? null));
      push(valueRow("workspace", "path", "Path", workspace?.workspaceRoot ?? project?.workspaceRoot ?? null));
      if (git !== null) {
        const changeDetail = `${git.fileCount} files · +${git.additions} -${git.deletions}`;
        push(valueRow("workspace", "changes", "Changes", changeDetail));
        if (git.dirty) {
          push({
            id: "workspace:open-changes",
            kind: "action",
            block: "workspace",
            label: "Open changes",
            detail: "right panel",
            action: ({ state: current, actions }) => openChangesSurface(current, actions),
          });
        }
      }
      return;
    }

    if (blockId === "pullRequests") {
      const links = pullRequestDisplayRows(state, model);
      push(sectionRow("pullRequests", "Pull Requests", `${links.length}`));
      if (links.length === 0) push(textRow("pullRequests", "empty", "No linked pull requests"));
      for (const link of links) {
        push({
          id: `pullRequests:${link.key}`,
          kind: "action",
          block: "pullRequests",
          label: `${link.label} ${link.title}`,
          detail: link.meta,
          action: ({ state: current, actions }) => openPullRequestSurface(current, actions, link.surfaceKey),
        });
      }
      return;
    }

    if (blockId === "issues") {
      const issues = issueDisplayRows(state, model);
      push(sectionRow("issues", "Linked Issues", `${issues.length}`));
      if (issues.length === 0) push(textRow("issues", "empty", "No linked issues"));
      for (const issue of issues) {
        push({
          id: `issues:${issue.key}`,
          kind: "action",
          block: "issues",
          label: `${issue.label} ${issue.title}`,
          detail: issue.meta,
          action: ({ state: current, actions }) => openIssueSurface(current, actions, issue.key),
        });
      }
      return;
    }

    if (blockId === "subagents") {
      const subagents = subagentRows(model);
      push(sectionRow("subagents", "Subagents", `${subagents.length}`));
      if (subagents.length === 0) {
        const count = thread?.runningSubagentCount ?? 0;
        push(textRow("subagents", "empty", count > 0 ? `${count} running subagent${count === 1 ? "" : "s"}` : "No subagents"));
      }
      for (const subagent of subagents) {
        push({
          id: `subagents:${subagent.key}`,
          kind: "action",
          block: "subagents",
          label: subagent.title,
          detail: subagent.status,
          action: ({ actions }) => actions.selectThread(subagent.threadId),
        });
        if (subagent.stoppable && subagent.subagentId !== null) {
          push({
            id: `subagents:stop:${subagent.key}`,
            kind: "action",
            block: "subagents",
            label: `Stop ${subagent.title}`,
            detail: "subagent",
            action: ({ state: current, actions }) => {
              const threadId = current.activeThreadId;
              if (threadId !== null) actions.stopWorkflow?.({ threadId, subagentId: subagent.subagentId ?? "" });
            },
          });
        }
      }
      return;
    }

    if (blockId === "checkpoints") {
      const checkpoints = [...(state.checkpoints ?? [])]
        .sort((left, right) => right.checkpointTurnCount - left.checkpointTurnCount)
        .slice(0, 6);
      push(sectionRow("checkpoints", "Checkpoints", `${state.checkpoints?.length ?? 0}`));
      if (checkpoints.length === 0) push(textRow("checkpoints", "empty", "No checkpoints yet"));
      for (const checkpoint of checkpoints) {
        const totals = checkpointTotals(checkpoint);
        push({
          id: `checkpoints:${String(checkpoint.runId)}:${checkpoint.checkpointTurnCount}`,
          kind: "action",
          block: "checkpoints",
          label: `Turn #${checkpoint.checkpointTurnCount}`,
          detail: `${totals.count} files · +${totals.additions} -${totals.deletions} · ${checkpoint.status}`,
          action: ({ state: current, actions }) => openCheckpointsSurface(current, actions, String(checkpoint.runId)),
        });
      }
      const hiddenCount = Math.max(0, (state.checkpoints?.length ?? 0) - checkpoints.length);
      if (hiddenCount > 0) push(textRow("checkpoints", "more", `… ${hiddenCount} earlier checkpoints`));
      return;
    }

    if (blockId === "tasks") {
      const tasks = model.blocks.tasks;
      push(sectionRow("tasks", "Plan / Tasks", tasks === null ? "0" : `${tasks.completedCount}/${tasks.totalCount}`));
      if (tasks === null) {
        push(textRow("tasks", "empty", "No plan or task list yet"));
      } else {
        for (const step of tasks.steps.slice(0, 8)) {
          const glyph = step.status === "completed" ? "✓" : step.status === "running" ? "◐" : "○";
          push(textRow("tasks", step.id, `${glyph} ${step.text}`, step.status));
        }
        if (tasks.steps.length > 8) push(textRow("tasks", "more", `… ${tasks.steps.length - 8} more tasks`));
      }
      return;
    }

    if (blockId === "usage") {
      push(sectionRow("usage", "Context & Usage"));
      for (const row of usageRows(state, model)) push(row);
    }
  };

  const renderedBlocks = new Set<PanelDataBlockId>();
  const mapProjectionBlock = (id: string): PanelDataBlockId | null => {
    if (id === "relationships") return "subagents";
    if (id === "workspace" || id === "pullRequests" || id === "issues" || id === "tasks" || id === "usage") return id;
    return null;
  };
  for (const id of model.orderedBlocks) {
    const panelBlock = mapProjectionBlock(id);
    if (panelBlock !== null && visible.has(panelBlock) && !renderedBlocks.has(panelBlock)) {
      renderedBlocks.add(panelBlock);
      renderBlock(panelBlock);
    }
  }
  for (const id of model.order) {
    const panelBlock = mapProjectionBlock(id);
    if (panelBlock !== null && visible.has(panelBlock) && !renderedBlocks.has(panelBlock)) {
      renderedBlocks.add(panelBlock);
      renderBlock(panelBlock);
    }
  }
  if (visible.has("checkpoints") && !renderedBlocks.has("checkpoints")) {
    renderedBlocks.add("checkpoints");
    renderBlock("checkpoints");
  }

  push(sectionRow("customize", "Customize"));
  push(textRow("customize", "hint", "Show in thread details"));
  for (const setting of PANEL_BLOCK_SETTINGS) {
    const visibleNow = panelBlockVisible(state, setting.id);
    push({
      id: `customize:${setting.id}`,
      kind: "toggle",
      block: "customize",
      label: setting.label,
      checked: visibleNow,
      action: ({ state: current, actions }) => {
        actions.updateClientSettings?.({
          threadDetailsItems: withDetailItem(current, setting.id, !visibleNow),
        });
      },
    });
  }
  const usageDetailsEnabled = state.clientSettings?.threadDetailsUsageEnabled === true;
  push({
    id: "customize:usage-details",
    kind: "toggle",
    block: "customize",
    label: "Usage details",
    checked: usageDetailsEnabled,
    action: ({ actions }) => {
      actions.updateClientSettings?.({ threadDetailsUsageEnabled: !usageDetailsEnabled });
    },
  });
  return rows;
}

export function buildThreadDetailsPanelRows(state: TuiAppState): readonly ThreadDetailsPanelRow[] {
  const cached = detailsRowsCache.get(state);
  if (cached !== undefined) return cached;
  const rows = buildRowsUncached(state);
  detailsRowsCache.set(state, rows);
  return rows;
}

export function threadDetailsPanelRect(boundary: Rect): Rect {
  const columns = Math.max(28, Math.min(68, Math.floor(boundary.columns * 0.62), boundary.columns - 2));
  const rows = Math.max(7, Math.min(24, boundary.rows - 2));
  const x = Math.max(boundary.x + 1, boundary.x + boundary.columns - columns - 1);
  const y = Math.min(boundary.y + 1, boundary.y + Math.max(0, boundary.rows - rows));
  return { x, y, columns, rows };
}

interface ThreadDetailsPanelState {
  scroll: number;
  highlighted: string;
  wasOpen: boolean;
  viewportRows: number;
}

interface ThreadDetailsPanelApi {
  rows(): readonly ThreadDetailsPanelRow[];
  row(id: string): ThreadDetailsPanelRow | null;
  current(): string;
  move(direction: -1 | 1, viewportRows: number): boolean;
  scrollRows(delta: number, viewportRows: number): boolean;
  scrollToStart(): boolean;
  scrollToEnd(viewportRows: number): boolean;
  activate(id: string): boolean;
  activateCurrent(): boolean;
  close(): void;
  normalize(viewportRows: number): void;
}

interface ThreadDetailsPanelProps extends RootProps {
  readonly open: boolean;
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly styles: T3Styles;
  readonly onClose: () => void;
}

function clampScroll(value: number, total: number, viewportRows: number): number {
  return Math.max(0, Math.min(value, Math.max(0, total - viewportRows)));
}

export const ThreadDetailsPanel = definePrimitive({
  name: "t3-thread-details-panel",
  state: (_context: PrimitiveContext<ThreadDetailsPanelProps>): ThreadDetailsPanelState => ({
    scroll: 0,
    highlighted: "",
    wasOpen: false,
    viewportRows: 1,
  }),
  api: (context, state): ThreadDetailsPanelApi => {
    const rows = () => buildThreadDetailsPanelRows(context.props().state);
    const interactiveRows = () => rows().filter((row) => row.action !== undefined);
    const current = () => {
      const interactive = interactiveRows();
      if (interactive.some((row) => row.id === state.highlighted)) return state.highlighted;
      return interactive[0]?.id ?? "";
    };
    const activate = (id: string) => {
      const row = rows().find((candidate) => candidate.id === id);
      if (row?.action === undefined) return false;
      row.action({ state: context.props().state, actions: context.props().actions });
      context.redraw();
      return true;
    };
    const ensureVisible = (rowIndex: number, viewportRows: number) => {
      if (rowIndex < state.scroll) state.scroll = rowIndex;
      else if (rowIndex >= state.scroll + viewportRows) state.scroll = rowIndex - viewportRows + 1;
      state.scroll = clampScroll(state.scroll, rows().length, viewportRows);
    };
    return {
      rows,
      row: (id) => rows().find((candidate) => candidate.id === id) ?? null,
      current,
      move(direction, viewportRows) {
        const interactive = interactiveRows();
        if (interactive.length === 0) return false;
        const at = Math.max(0, interactive.findIndex((row) => row.id === current()));
        const next = interactive[(at + direction + interactive.length) % interactive.length];
        if (next === undefined) return false;
        state.highlighted = next.id;
        const rowIndex = rows().findIndex((row) => row.id === next.id);
        if (rowIndex >= 0) ensureVisible(rowIndex, Math.max(1, viewportRows));
        context.redraw();
        return true;
      },
      scrollRows(delta, viewportRows) {
        const before = state.scroll;
        state.scroll = clampScroll(state.scroll + delta, rows().length, Math.max(1, viewportRows));
        if (state.scroll === before) return false;
        context.redraw();
        return true;
      },
      scrollToStart() {
        if (state.scroll === 0) return false;
        state.scroll = 0;
        context.redraw();
        return true;
      },
      scrollToEnd(viewportRows) {
        const next = clampScroll(rows().length, rows().length, Math.max(1, viewportRows));
        if (state.scroll === next) return false;
        state.scroll = next;
        context.redraw();
        return true;
      },
      activate,
      activateCurrent() {
        const id = current();
        return id !== "" && activate(id);
      },
      close() {
        context.props().onClose();
      },
      normalize(viewportRows) {
        state.scroll = clampScroll(state.scroll, rows().length, Math.max(1, viewportRows));
        state.highlighted = current();
      },
    };
  },
  slots: (slot, Root) => {
    const meterText = (fraction: number | null, columns: number): string => {
      if (columns <= 0) return "";
      if (fraction === null) return "░".repeat(columns);
      const filled = Math.max(0, Math.min(columns, Math.round(fraction * columns)));
      return `${"█".repeat(filled)}${"░".repeat(columns - filled)}`;
    };

    const Item = slot("item", {
      focusable: false,
      press: (item) => {
        item.api.activate(item.value);
      },
      mouse: (key, item) => {
        if (key.mouse?.action === "scroll-up") return item.api.scrollRows(-3, Math.max(1, item.state.viewportRows));
        if (key.mouse?.action === "scroll-down") return item.api.scrollRows(3, Math.max(1, item.state.viewportRows));
        return false;
      },
      draw: (item) => {
        const row = item.api.row(item.value);
        if (row === null || item.rect.columns <= 0) return;
        const styles = item.props.styles;
        const interactive = row.action !== undefined;
        const highlighted = interactive && item.api.current() === row.id;
        const surface = styles.surfaces.popover;
        if (highlighted) paint(item.frame, item.rect, surface.selected);
        const baseStyle = highlighted
          ? surface.selected
          : row.kind === "section"
            ? surface.accent
            : row.kind === "toggle" || row.kind === "action"
              ? surface.accent
              : surface.text;
        const x = item.rect.x;
        const y = item.rect.y;
        const columns = item.rect.columns;
        if (row.kind === "section") {
          text(item.frame, x + 1, y, truncate(row.label, Math.max(0, columns - 2)), baseStyle, item.rect);
          if (row.detail !== undefined) {
            const detail = truncate(row.detail, Math.max(0, columns - widthOf(row.label) - 4));
            const detailX = x + columns - widthOf(detail) - 1;
            if (detailX > x + 1) text(item.frame, detailX, y, detail, highlighted ? baseStyle : surface.muted, item.rect);
          }
          return;
        }
        if (row.kind === "toggle") {
          text(item.frame, x + 1, y, row.checked === true ? "[x]" : "[ ]", baseStyle, item.rect);
          text(item.frame, x + 5, y, truncate(row.label, Math.max(0, columns - 6)), baseStyle, item.rect);
          return;
        }
        if (row.kind === "meter") {
          const labelColumns = Math.min(10, Math.max(6, Math.floor(columns * 0.24)));
          const barColumns = Math.min(12, Math.max(5, Math.floor(columns * 0.24)));
          text(item.frame, x + 1, y, truncate(row.label, labelColumns), highlighted ? baseStyle : surface.muted, item.rect);
          const barX = x + labelColumns + 2;
          text(item.frame, barX, y, meterText(row.fraction ?? null, barColumns), baseStyle, item.rect);
          const detailX = barX + barColumns + 1;
          if (row.detail !== undefined && detailX < x + columns - 1) {
            text(item.frame, detailX, y, truncate(row.detail, Math.max(0, x + columns - detailX - 1)), baseStyle, item.rect);
          }
          return;
        }
        if (row.kind === "action") {
          text(item.frame, x + 1, y, "›", baseStyle, item.rect);
          const labelX = x + 3;
          const detailWidth = row.detail === undefined ? 0 : Math.min(widthOf(row.detail), Math.max(0, Math.floor(columns * 0.38)));
          const labelWidth = Math.max(0, columns - 4 - detailWidth);
          text(item.frame, labelX, y, truncate(row.label, labelWidth), baseStyle, item.rect);
          if (row.detail !== undefined && detailWidth > 0) {
            const shown = truncate(row.detail, detailWidth);
            text(item.frame, x + columns - widthOf(shown) - 1, y, shown, highlighted ? baseStyle : surface.muted, item.rect);
          }
          return;
        }
        const labelColumns = Math.min(12, Math.max(7, Math.floor(columns * 0.28)));
        if (row.detail === undefined) {
          text(item.frame, x + 1, y, truncate(row.label, Math.max(0, columns - 2)), row.label.startsWith("No ") || row.label.startsWith("Token usage") ? surface.muted : baseStyle, item.rect);
          return;
        }
        text(item.frame, x + 1, y, truncate(row.label, labelColumns), highlighted ? baseStyle : surface.muted, item.rect);
        text(
          item.frame,
          x + labelColumns + 2,
          y,
          truncate(row.detail, Math.max(0, columns - labelColumns - 3)),
          baseStyle,
          item.rect,
        );
      },
    });

    const Content = slot("content", {
      focusable: true,
      trap: true,
      keys: (key, content) => {
        const viewportRows = Math.max(1, content.rect.rows - 2);
        if (key.name === "escape" && key.alone) {
          content.api.close();
          return true;
        }
        if (key.ctrl && !key.alt && key.alone && (key.base === "i" || key.text === "i")) {
          content.api.close();
          return true;
        }
        if (key.name === "up" && key.alone) return content.api.move(-1, viewportRows);
        if (key.name === "down" && key.alone) return content.api.move(1, viewportRows);
        if (key.name === "pageup" && key.alone) return content.api.scrollRows(-Math.max(1, viewportRows - 1), viewportRows);
        if (key.name === "pagedown" && key.alone) return content.api.scrollRows(Math.max(1, viewportRows - 1), viewportRows);
        if (key.name === "home" && key.alone) return content.api.scrollToStart();
        if (key.name === "end" && key.alone) return content.api.scrollToEnd(viewportRows);
        const pressed = key.name === "enter" || ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
        if (pressed && key.alone) return content.api.activateCurrent();
        return false;
      },
      mouse: (key, content) => {
        const viewportRows = Math.max(1, content.rect.rows - 2);
        if (key.mouse?.action === "scroll-up") return content.api.scrollRows(-3, viewportRows);
        if (key.mouse?.action === "scroll-down") return content.api.scrollRows(3, viewportRows);
        return false;
      },
      draw: (content) => {
        const styles = content.props.styles;
        const surface = styles.surfaces.popover;
        paint(content.frame, content.rect, surface.base);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: surface.border,
          title: "Thread details",
          titleStyle: surface.bold,
        });
        const allRows = content.api.rows();
        content.api.normalize(body.rows);
        const state = content.state;
        state.viewportRows = Math.max(1, body.rows);
        const needsBar = allRows.length > body.rows && body.columns > 8;
        const rowColumns = needsBar ? body.columns - 1 : body.columns;
        const visible = allRows.slice(state.scroll, state.scroll + body.rows);
        for (const [index, row] of visible.entries()) {
          Item(content, { x: body.x, y: body.y + index, columns: rowColumns, rows: 1 }, null, {
            value: row.id,
            label: row.label,
          });
        }
        if (needsBar) {
          const x = body.x + body.columns - 1;
          const thumb = Math.max(1, Math.round((body.rows * body.rows) / allRows.length));
          const most = Math.max(1, allRows.length - body.rows);
          const top = Math.round(((body.rows - thumb) * state.scroll) / most);
          for (let row = 0; row < body.rows; row += 1) {
            text(content.frame, x, body.y + row, row >= top && row < top + thumb ? "┃" : "│", row >= top && row < top + thumb ? surface.accent : surface.muted, body);
          }
        }
      },
    });
    return { Root, Content, Item };
  },
});

export function renderThreadDetailsPanel(
  frame: Frame,
  boundary: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  open = resolveThreadDetailsOpen(state, actions),
): void {
  ThreadDetailsPanel.Root(
    frame,
    {
      id: "t3-thread-details",
      label: "Thread details",
      open,
      state,
      actions,
      styles,
      onClose: () => setThreadDetailsOpen(state, actions, false, frame),
    },
    (panel) => {
      if (open && !panel.state.wasOpen) {
        panel.state.wasOpen = true;
        frame.focused = "t3-thread-details/content";
      } else if (!open && panel.state.wasOpen) {
        panel.state.wasOpen = false;
      }
      if (!open) return;
      const close = () => setThreadDetailsOpen(state, actions, false, frame);
      renderOverlayBackdrop(frame, "t3-thread-details-backdrop", close);
      const panelRect = threadDetailsPanelRect(boundary);
      ThreadDetailsPanel.Content(panel, panelRect);
      renderOverlayCloseButton(
        frame,
        {
          x: panelRect.x + panelRect.columns - 4,
          y: panelRect.y,
          columns: 3,
          rows: 1,
        },
        "t3-thread-details-close",
        close,
        { style: styles.surfaces.popover.muted, label: "Close thread details" },
      );
    },
  );
}
