import {
  definePrimitive,
  drawBox,
  type Frame,
  type Key,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  text,
  truncate,
  widthOf,
} from "tui";

import { uiIcons } from "../icons.ts";
import { scriptIconGlyph } from "../projectScriptIcons.ts";
import { renderOverlayBackdrop } from "../overlayBackdrop.ts";
import { T3Shared } from "../../t3-bridge/index.ts";
import { selectUsageMetric } from "../workspace/usageView.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelThreadKeyFor,
} from "../../state/rightPanelStore.ts";
import type { T3Styles } from "../theme.ts";
import type { TuiAppActions, TuiAppState } from "../types.ts";
import {
  deriveThreadDetailsModel,
  formatTaskDuration,
  formatThreadDetailsTokens,
  isDefaultThreadDetailsOrder,
  isDefaultThreadDetailsVisibility,
  RESET_THREAD_DETAILS_ITEMS,
  resolveThreadDetailsCardDensity,
  setThreadDetailsItem,
  shiftThreadDetailsBlock,
  THREAD_DETAILS_BLOCKS,
  THREAD_DETAILS_ITEMS,
  type ThreadDetailsBlockGroup,
  type ThreadDetailsBlockId,
  type ThreadDetailsCardDensity,
  type ThreadDetailsModel,
} from "./projection.ts";

const MIN_CHAT_COLUMNS = 54;
const MIN_INLINE_ROWS = 10;

type PanelRowKind =
  | "text"
  | "action"
  | "centered-action"
  | "meter"
  | "divider";

type ToneKind = "error" | "warning" | null;

interface ThreadDetailsPanelActionInput {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
}

export interface ThreadDetailsPanelRow {
  readonly id: string;
  readonly kind: PanelRowKind;
  readonly block: ThreadDetailsBlockId;
  readonly label: string;
  readonly detail?: string;
  readonly icon?: string;
  readonly fillPercent?: number | null;
  readonly tickPercent?: number | null;
  readonly tone?: ToneKind;
  readonly action?: (input: ThreadDetailsPanelActionInput) => void;
  /** A second action drawn as an `[Edit]` button at the row's end (web's gear button on a project action). */
  readonly edit?: (input: ThreadDetailsPanelActionInput) => void;
}

const EDIT_BUTTON = "[Edit]";

const fallbackDetailsOpen = new WeakMap<TuiAppActions, boolean>();
const fallbackInlineOpen = new WeakMap<TuiAppActions, boolean>();
const lastFitsInline = new WeakMap<TuiAppActions, boolean>();
const detailsModelCache = new WeakMap<TuiAppState, ThreadDetailsModel>();

function computeInlineLayout(containerRect: Rect): {
  readonly cardWidth: number;
  readonly fits: boolean;
} {
  const cardWidth = Math.max(28, Math.min(34, Math.round(containerRect.columns * 0.28)));
  const fits =
    containerRect.columns - cardWidth - 2 >= MIN_CHAT_COLUMNS &&
    containerRect.rows >= MIN_INLINE_ROWS;
  return { cardWidth, fits };
}

export function resolveThreadDetailsInlineOpen(
  state: TuiAppState,
  actions: TuiAppActions,
): boolean {
  return state.threadDetailsInlineOpen ?? fallbackInlineOpen.get(actions) ?? true;
}

export function resolveThreadDetailsOpen(
  state: TuiAppState,
  actions: TuiAppActions,
): boolean {
  return state.threadDetailsOpen ?? fallbackDetailsOpen.get(actions) ?? false;
}

function hasThreadDetailsTarget(state: TuiAppState): boolean {
  return state.activeThreadId !== null || state.activeDraft != null;
}

export function measureInlineThreadDetailsWidth(
  containerRect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
): number {
  const { cardWidth, fits } = computeInlineLayout(containerRect);
  lastFitsInline.set(actions, fits);
  if (!fits || !hasThreadDetailsTarget(state)) return 0;
  return resolveThreadDetailsInlineOpen(state, actions) ? cardWidth + 1 : 0;
}

/**
 * The static, content-sized card pinned to the top-right of `containerRect`, below `topInset` rows
 * (the Thread Find bar). Upstream's `ThreadDetailsCard` shrink-wraps its rows; it never spans the full height.
 */
function inlineCardMaxRows(containerRect: Rect, topInset: number): number {
  const usable = Math.max(6, containerRect.rows - topInset - 7);
  return Math.max(6, Math.min(usable, Math.floor((containerRect.rows - topInset) * 0.7)));
}

function resolveInlineDensity(
  containerRect: Rect,
  state: TuiAppState,
  topInset: number,
): { readonly density: ThreadDetailsCardDensity; readonly maxCardRows: number; readonly contentRows: number } {
  const maxCardRows = inlineCardMaxRows(containerRect, topInset);
  const fullRows = buildThreadDetailsPanelRows(state, { density: "full" }).length;
  const compactRows = buildThreadDetailsPanelRows(state, { density: "compact" }).length;
  const density = resolveThreadDetailsCardDensity(maxCardRows, {
    full: fullRows + 2,
    compact: compactRows + 2,
  });
  const contentRows =
    density === "full"
      ? fullRows
      : density === "compact"
        ? compactRows
        : buildThreadDetailsPanelRows(state, { density: "essential" }).length;
  return { density, maxCardRows, contentRows };
}

function inlineCardRect(
  containerRect: Rect,
  state: TuiAppState,
  cardWidth: number,
  topInset: number,
): Rect {
  const { maxCardRows, contentRows } = resolveInlineDensity(containerRect, state, topInset);
  const rows = Math.min(maxCardRows, Math.max(3, contentRows + 2));
  return {
    x: containerRect.x + containerRect.columns - cardWidth,
    y: containerRect.y + topInset,
    columns: cardWidth,
    rows,
  };
}

/** The rect of the open inline card, or null when it is closed, has no thread, or the layout is too narrow for it. */
export function measureInlineThreadDetailsRect(
  containerRect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  topInset = 0,
): Rect | null {
  const { cardWidth, fits } = computeInlineLayout(containerRect);
  lastFitsInline.set(actions, fits);
  if (!fits || !hasThreadDetailsTarget(state) || !resolveThreadDetailsInlineOpen(state, actions)) return null;
  return inlineCardRect(containerRect, state, cardWidth, topInset);
}

function isInlineMode(actions: TuiAppActions, frame?: Frame): boolean {
  const recorded = lastFitsInline.get(actions);
  if (recorded !== undefined) return recorded;
  if (frame !== undefined) {
    return computeInlineLayout({ x: 0, y: 0, columns: frame.cells.columns, rows: frame.cells.rows }).fits;
  }
  return false;
}

export function setThreadDetailsOpen(
  state: TuiAppState,
  actions: TuiAppActions,
  open: boolean,
  frame?: Frame,
): void {
  if (isInlineMode(actions, frame)) {
    fallbackInlineOpen.set(actions, open);
    if (actions.setThreadDetailsInlineOpen) {
      actions.setThreadDetailsInlineOpen(open);
    } else {
      actions.toggleThreadDetails?.();
    }
    if (resolveThreadDetailsOpen(state, actions) && actions.setThreadDetailsInlineOpen) {
      if (state.threadDetailsOpen === undefined) fallbackDetailsOpen.set(actions, false);
      actions.toggleThreadDetails?.();
    }
    frame?.redraw();
    return;
  }
  const current = resolveThreadDetailsOpen(state, actions);
  if (current === open) return;
  if (state.threadDetailsOpen === undefined) {
    fallbackDetailsOpen.set(actions, open);
  }
  actions.toggleThreadDetails?.();
  frame?.redraw();
}

function pointInsideRect(frame: Frame, rect: Rect): boolean {
  const { x, y } = frame.pointer;
  return x >= rect.x && x < rect.x + rect.columns && y >= rect.y && y < rect.y + rect.rows;
}

export function isThreadDetailsCurrentlyOpen(
  state: TuiAppState,
  actions: TuiAppActions,
  frame?: Frame,
): boolean {
  if (isInlineMode(actions, frame)) return resolveThreadDetailsInlineOpen(state, actions);
  return resolveThreadDetailsOpen(state, actions);
}

export function toggleThreadDetailsOpen(
  state: TuiAppState,
  actions: TuiAppActions,
  frame?: Frame,
): void {
  if (isInlineMode(actions, frame)) {
    setThreadDetailsOpen(state, actions, !resolveThreadDetailsInlineOpen(state, actions), frame);
    return;
  }
  setThreadDetailsOpen(state, actions, !resolveThreadDetailsOpen(state, actions), frame);
}

function detailsModel(state: TuiAppState): ThreadDetailsModel {
  const cached = detailsModelCache.get(state);
  if (cached !== undefined) return cached;
  const model = deriveThreadDetailsModel(state);
  detailsModelCache.set(state, model);
  return model;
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

function openChangesSurface(state: TuiAppState, actions: TuiAppActions): void {
  const store = getRightPanelStoreForIntegrationKey(actions);
  store.open(rightPanelThreadKeyFor(state), "diff");
  revealRightPanelWhenHidden(state, actions);
}

function prStatusGlyph(state: string, isDraft: boolean, checksState: string | null): string {
  if (isDraft) return "○";
  if (checksState === "failing" || checksState === "failure" || checksState === "error") return "×";
  if (state === "merged") return "✓";
  if (checksState === "passing" || checksState === "success") return "✓";
  return "●";
}

/** Web's `ahead`: spent faster than the window passes, with less left than time to go. */
function spentAheadOfPace(win: { readonly usedPercent: number; readonly resetsAt?: string; readonly windowDurationMins?: number }): boolean {
  const now = Date.now();
  const timeLeft = T3Shared.UsageLimits.paceRemainingPercent(win as never, now);
  const left = 100 - win.usedPercent;
  return T3Shared.UsageLimits.paceOf(win as never, now) === "ahead" && left > 0 && timeLeft !== null && left < timeLeft && timeLeft < 100;
}

function limitTone(leftPercent: number, ahead: boolean): ToneKind {
  if (leftPercent <= 10) return "error";
  if (leftPercent <= 20 || ahead) return "warning";
  return null;
}

function contextTone(usedPercent: number | null): ToneKind {
  if (usedPercent === null) return null;
  if (usedPercent >= 90) return "error";
  if (usedPercent >= 80) return "warning";
  return null;
}

function pressureTone(level: "none" | "elevated" | "severe"): ToneKind {
  if (level === "severe") return "error";
  if (level === "elevated") return "warning";
  return null;
}

function blockGroupOf(id: ThreadDetailsBlockId): ThreadDetailsBlockGroup {
  return THREAD_DETAILS_BLOCKS.find((block) => block.id === id)?.group ?? null;
}

export interface BuildPanelRowsOptions {
  readonly density?: ThreadDetailsCardDensity;
  readonly tasksExpanded?: boolean;
  readonly prExpanded?: boolean;
  /** The usage group opened or closed by hand; absent, it starts closed when a weekly limit can stand for it. */
  readonly usageOpen?: boolean | undefined;
  readonly onToggleUsage?: (open: boolean) => void;
  readonly onToggleTasks?: () => void;
  readonly onTogglePr?: () => void;
  readonly onOpenMenu?: () => void;
}

export function buildThreadDetailsPanelRows(
  state: TuiAppState,
  options: BuildPanelRowsOptions = {},
): readonly ThreadDetailsPanelRow[] {
  const model = detailsModel(state);
  const density = options.density ?? "full";
  const icons = uiIcons();
  const rows: ThreadDetailsPanelRow[] = [];
  const usedIds = new Map<string, number>();
  const push = (row: ThreadDetailsPanelRow): void => {
    const count = usedIds.get(row.id) ?? 0;
    usedIds.set(row.id, count + 1);
    rows.push(count === 0 ? row : { ...row, id: `${row.id}:${count}` });
  };

  const shownBlocks = model.orderedBlocks.filter((id) => {
    if (density !== "full") {
      if (id === "environment" || id === "workspace" || id === "servers" || id === "automations" || id === "relationships") {
        return false;
      }
    }
    if (density === "essential") {
      if (id === "openIn" || id === "repositories") {
        return false;
      }
    }
    return true;
  });

  const blockRowsFor = (id: ThreadDetailsBlockId): readonly ThreadDetailsPanelRow[] => {
    const out: ThreadDetailsPanelRow[] = [];

    if (id === "environment") {
      const env = model.blocks.environment;
      if (env === null) return out;
      const envLabel = env.environmentName ?? "This device";
      const envList = state.environments ?? [];
      const canSwitchEnv = !env.envLocked && envList.length > 1;
      out.push({
        id: "environment:run-on",
        kind: canSwitchEnv ? "action" : "text",
        block: "environment",
        icon: icons.categoryEnvironments,
        label: `Run on · ${envLabel}`,
        ...(canSwitchEnv
          ? {
              detail: "▾",
              // Web's Run on select: the list of the project's machines, pinned first.
              action: ({ actions }) => void actions.branchToolbar?.open("host"),
            }
          : {}),
      });
      return out;
    }

    if (id === "workspace") {
      const env = model.blocks.environment;
      if (env === null) return out;
      if (!env.envLocked) {
        out.push({
          id: "environment:mode",
          kind: "action",
          block: "workspace",
          icon: icons.folder,
          // Web `resolveEnvModeLabel` / `resolveCurrentWorkspaceLabel`: a draft on a previous worktree reads Current worktree.
          label: env.worktreePath !== null ? "Current worktree" : env.mode === "worktree" ? "New worktree" : "Current checkout",
          detail: "▾",
          // Web's Workspace select: Current checkout, New worktree, Previous worktree.
          action: ({ actions }) => void actions.branchToolbar?.open("workspace"),
        });
      } else {
        const lockedLabel = env.worktreePath
          ? (env.worktreePath.split(/[\\/]/).findLast(Boolean) ?? "Worktree")
          : env.mode === "worktree"
            ? "New worktree"
            : "Local checkout";
        out.push({
          id: "environment:mode",
          kind: "text",
          block: "workspace",
          icon: icons.folder,
          label: lockedLabel,
        });
      }
      return out;
    }

    if (id === "openIn") {
      const openIn = model.blocks.openIn;
      if (openIn === null) return out;
      out.push({
        id: "openIn:editor",
        kind: "action",
        block: "openIn",
        icon: icons.file,
        label: "Open in editor",
        action: ({ actions }) => {
          if (actions.openEditor) {
            actions.openEditor(openIn.cwd);
          } else {
            actions.copyToClipboard?.(openIn.cwd, "path");
          }
        },
      });
      return out;
    }

    if (id === "scripts") {
      const scripts = model.blocks.scripts;
      if (scripts === null) return out;
      for (const row of scripts.rows) {
        out.push({
          id: `scripts:${row.script.id}`,
          kind: "action",
          block: "scripts",
          icon: scriptIconGlyph(row.script.icon),
          label: row.label,
          detail: row.chord ?? "Run",
          action: ({ actions }) => {
            actions.runProjectScript?.(row.script.id);
          },
          edit: ({ actions }) => actions.projectScripts?.edit(row.script.id),
        });
      }
      for (const fileScript of scripts.importable) {
        out.push({
          id: `scripts:import:${fileScript.name}:${fileScript.command}`,
          kind: "action",
          block: "scripts",
          icon: scriptIconGlyph(fileScript.icon ?? "play"),
          label: `${fileScript.name} (from t3.json)`,
          detail: "Import",
          action: ({ actions }) => void actions.projectScripts?.importScript(fileScript),
        });
      }
      out.push({
        id: "scripts:add",
        kind: "action",
        block: "scripts",
        icon: "+",
        label: "Add project script",
        action: ({ actions }) => actions.projectScripts?.add(),
      });
      return out;
    }

    if (id === "branch") {
      const branch = model.blocks.branch;
      if (branch === null) return out;
      if (branch.branch !== null) {
        // Web's panel branch select works on a started thread too: it checks the ref out and updates the thread.
        out.push({
          id: "branch:name",
          kind: "action",
          block: "branch",
          icon: icons.branch,
          label: branch.branch,
          detail: branch.branchMismatch ? "mismatch" : "▾",
          action: ({ actions }) => void actions.branchToolbar?.open("branch"),
        });
      }
      const prs = branch.pullRequests;
      const prExpanded = options.prExpanded === true;
      const visiblePrs = prExpanded ? prs : prs.slice(0, 1);
      for (const pr of visiblePrs) {
        const glyph = prStatusGlyph(pr.state, pr.isDraft, pr.checksState);
        out.push({
          id: `branch:pr:${pr.key}`,
          kind: "action",
          block: "branch",
          icon: icons.pullRequest,
          label: `#${pr.number}: ${pr.title}`,
          detail: glyph,
          action: ({ state: current, actions }) => openPullRequestSurface(current, actions, pr.surfaceKey),
        });
      }
      if (prs.length > 1) {
        out.push({
          id: "branch:pr-toggle",
          kind: "action",
          block: "branch",
          label: prExpanded ? "Show less" : `Show ${prs.length - 1} more`,
          detail: prExpanded ? "▾" : "▸",
          action: () => options.onTogglePr?.(),
        });
      }
      for (const issue of branch.issues) {
        out.push({
          id: `branch:issue:${issue.key}`,
          kind: "action",
          block: "branch",
          icon: icons.issue,
          label: `${issue.displayKey}: ${issue.title}`,
          detail: issue.state,
          action: ({ state: current, actions }) => openIssueSurface(current, actions, issue.key),
        });
      }
      return out;
    }

    if (id === "git") {
      const git = model.blocks.git;
      if (git === null) return out;
      if (git.showActions) {
        const aheadBehind: string[] = [];
        if (git.aheadCount > 0) aheadBehind.push(`↑${git.aheadCount}`);
        if (git.behindCount > 0) aheadBehind.push(`↓${git.behindCount}`);
        out.push({
          id: "git:actions",
          kind: "action",
          block: "git",
          icon: icons.branch,
          label: "Commit / Push / PR",
          ...(aheadBehind.length > 0 ? { detail: aheadBehind.join(" ") } : {}),
          action: ({ actions }) => actions.toggleDiffDrawer(),
        });
      }
      if (git.showChanges) {
        out.push({
          id: "git:changes",
          kind: "action",
          block: "git",
          icon: icons.file,
          label: `+${git.additions} -${git.deletions} · ${git.fileCount} files`,
          detail: "Diff",
          action: ({ state: current, actions }) => openChangesSurface(current, actions),
        });
      }
      return out;
    }

    if (id === "repositories") {
      const repos = model.blocks.repositories;
      if (repos === null) return out;
      for (const folder of repos.folders.slice(0, 3)) {
        out.push({
          id: `repositories:${folder}`,
          kind: "text",
          block: "repositories",
          icon: icons.folder,
          label: folder,
        });
      }
      if (repos.folders.length > 3) {
        out.push({
          id: "repositories:more",
          kind: "text",
          block: "repositories",
          label: `+${repos.folders.length - 3} more`,
        });
      }
      return out;
    }

    if (id === "servers") {
      const servers = model.blocks.servers;
      if (servers === null) return out;
      for (const server of servers.rows) {
        out.push({
          id: `servers:${server.key}`,
          kind: "text",
          block: "servers",
          icon: icons.terminal,
          label: server.label,
          detail: server.status,
        });
      }
      return out;
    }

    if (id === "automations") {
      const automations = model.blocks.automations;
      if (automations === null) return out;
      for (const automation of automations.rows) {
        out.push({
          id: `automations:${automation.key}`,
          kind: "text",
          block: "automations",
          icon: icons.tip,
          label: automation.label,
          detail: automation.status,
        });
      }
      return out;
    }

    if (id === "relationships") {
      const rels = model.blocks.relationships;
      if (rels === null) return out;
      for (const rel of rels.rows) {
        out.push({
          id: `relationships:${rel.key}`,
          kind: "action",
          block: "relationships",
          icon: icons.thread,
          label: rel.relation === "parent" ? `Parent: ${rel.title}` : rel.title,
          detail: rel.status,
          action: ({ actions }) => actions.selectThread(rel.threadId),
        });
      }
      return out;
    }

    if (id === "tasks") {
      const tasks = model.blocks.tasks;
      if (tasks === null) return out;
      const current =
        tasks.steps.find((step) => step.id === tasks.currentStepId) ?? null;
      const summaryText = current?.text ?? "All done";
      const countText = `${tasks.completedCount}/${tasks.totalCount}`;
      if (density === "compact" || density === "essential" || options.tasksExpanded !== true) {
        out.push({
          id: "tasks:summary",
          kind: density === "full" ? "action" : "text",
          block: "tasks",
          label: `Tasks · ${summaryText}`,
          detail: density === "full" ? `${countText} ▸` : countText,
          ...(density === "full" ? { action: () => options.onToggleTasks?.() } : {}),
        });
        return out;
      }
      out.push({
        id: "tasks:header",
        kind: "action",
        block: "tasks",
        label: "Tasks",
        detail: `${countText} ▾`,
        action: () => options.onToggleTasks?.(),
      });
      for (const step of tasks.steps) {
        const glyph =
          step.status === "completed" ? "✓" : step.status === "running" ? "◐" : "○";
        out.push({
          id: `tasks:${step.id}`,
          kind: "text",
          block: "tasks",
          icon: glyph,
          label: step.text,
          ...(step.durationMs !== undefined ? { detail: formatTaskDuration(step.durationMs) } : {}),
        });
      }
      return out;
    }

    if (id === "usage") {
      const usage = model.blocks.usage;
      if (usage === null) return out;
      const [weekly] = usage.weekly;
      const open = options.usageOpen ?? weekly === undefined;
      const summary = weekly !== undefined ? [weekly] : usage.windows.length > 3 ? usage.windows.slice(0, 2) : usage.windows;
      const left = (win: (typeof usage.windows)[number]) => Math.round(win.remainingPercent);
      const overflow = (weekly !== undefined ? usage.weekly : usage.windows).length - summary.length;
      out.push({
        id: "usage:group",
        kind: "action",
        block: "usage",
        label: open || weekly === undefined ? usage.provider : `${usage.provider} · ${weekly.label}`,
        detail: `${summary.map((win) => `${left(win)}%`).join(" ")}${overflow > 0 ? ` +${overflow}` : ""} ${open ? "▾" : "▸"}`,
        action: () => options.onToggleUsage?.(!open),
      });
      if (!open) return out;
      for (const win of usage.windows) {
        out.push({
          id: `usage:${win.key}`,
          kind: "meter",
          block: "usage",
          label: win.label,
          fillPercent: left(win),
          tone: limitTone(left(win), spentAheadOfPace(win)),
          detail: `${left(win)}% left`,
          action: ({ actions }) => {
            selectUsageMetric(actions, "limits");
            actions.setActiveView?.("usage");
          },
        });
      }
      return out;
    }

    if (id === "context") {
      const ctx = model.blocks.context;
      if (ctx === null) return out;
      const used = formatThreadDetailsTokens(ctx.usedTokens);
      const max = ctx.maxTokens !== null ? formatThreadDetailsTokens(ctx.maxTokens) : null;
      const tickPercent =
        ctx.maxTokens !== null &&
        ctx.autoCompactThreshold !== null &&
        ctx.autoCompactThreshold > 0 &&
        ctx.autoCompactThreshold < ctx.maxTokens
          ? (ctx.autoCompactThreshold / ctx.maxTokens) * 100
          : null;
      out.push({
        id: "context:window",
        kind: "meter",
        block: "context",
        label: "Context",
        fillPercent: ctx.usedPercentage,
        tickPercent,
        tone: contextTone(ctx.usedPercentage),
        detail: max !== null ? `${used}/${max}` : used,
      });
      return out;
    }

    if (id === "machineLoad") {
      const load = model.blocks.machineLoad;
      if (load === null) return out;
      out.push({
        id: "machineLoad:cpu",
        kind: "meter",
        block: "machineLoad",
        label: "CPU",
        fillPercent: load.cpuFraction === null ? null : Math.round(load.cpuFraction * 100),
        tone: pressureTone(load.cpuPressure),
        detail: load.cpuLabel,
      });
      out.push({
        id: "machineLoad:mem",
        kind: "meter",
        block: "machineLoad",
        label: "Mem",
        fillPercent: load.memoryFraction === null ? null : Math.round(load.memoryFraction * 100),
        tone: pressureTone(load.memoryPressure),
        detail: load.memoryLabel,
      });
      if (load.diskLabel !== null) {
        out.push({
          id: "machineLoad:disk",
          kind: "meter",
          block: "machineLoad",
          label: "Disk",
          fillPercent: load.diskFraction === null ? null : Math.round(load.diskFraction * 100),
          tone: pressureTone(load.diskPressure),
          detail: load.diskLabel,
        });
      }
      return out;
    }

    return out;
  };

  // Group adjacent blocks with the same non-null group into runs, separated by thin dividers.
  const runs: { readonly group: ThreadDetailsBlockGroup; readonly rows: ThreadDetailsPanelRow[] }[] = [];
  for (const blockId of shownBlocks) {
    const blockRows = blockRowsFor(blockId);
    if (blockRows.length === 0) continue;
    const group = blockGroupOf(blockId);
    const last = runs[runs.length - 1];
    if (last !== undefined && group !== null && last.group === group) {
      last.rows.push(...blockRows);
    } else {
      runs.push({ group, rows: [...blockRows] });
    }
  }

  runs.forEach((run, index) => {
    if (index > 0 && run.rows[0] !== undefined) {
      push({
        id: `divider:${index}`,
        kind: "divider",
        block: run.rows[0].block,
        label: "",
      });
    }
    for (const row of run.rows) push(row);
  });

  if (rows.length === 0) {
    push({
      id: "empty:choose",
      kind: "centered-action",
      block: "environment",
      label: "[Choose what to show]",
      action: () => options.onOpenMenu?.(),
    });
  }

  return rows;
}

export function threadDetailsPanelRect(boundary: Rect): Rect {
  const columns = Math.max(
    24,
    Math.min(34, Math.round(boundary.columns * 0.45), boundary.columns - 2),
  );
  const rows = Math.max(6, Math.min(24, boundary.rows));
  const x = Math.max(boundary.x, boundary.x + boundary.columns - columns);
  const y = boundary.y;
  return { x, y, columns, rows };
}

interface ThreadDetailsPanelState {
  scroll: number;
  highlighted: string;
  wasPopoverOpen: boolean;
  viewportRows: number;
  tasksExpanded: boolean;
  prExpanded: boolean;
  usageOpen: boolean | undefined;
  menuOpen: boolean;
  menuX: number;
  menuY: number;
  menuHighlighted: number;
  menuScroll: number;
  menuViewportRows: number;
}

interface ThreadDetailsPanelApi {
  rows(): readonly ThreadDetailsPanelRow[];
  row(id: string): ThreadDetailsPanelRow | null;
  current(): string;
  currentBlock(): ThreadDetailsBlockId | null;
  move(direction: -1 | 1, viewportRows: number): boolean;
  scrollRows(delta: number, viewportRows: number): boolean;
  scrollToStart(): boolean;
  scrollToEnd(viewportRows: number): boolean;
  activate(id: string, part?: "action" | "edit"): boolean;
  activateCurrent(part?: "action" | "edit"): boolean;
  reorderCurrent(delta: -1 | 1): boolean;
  openMenu(x?: number, y?: number): void;
  closeMenu(): void;
  moveMenu(direction: -1 | 1): void;
  scrollMenu(delta: number): boolean;
  activateMenuItem(index: number): void;
  close(): void;
  normalize(viewportRows: number): void;
}

interface ThreadDetailsPanelProps extends RootProps {
  readonly open: boolean;
  readonly isInline: boolean;
  readonly density: ThreadDetailsCardDensity;
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly styles: T3Styles;
  readonly onClose: () => void;
}

function clampScroll(value: number, total: number, viewportRows: number): number {
  return Math.max(0, Math.min(value, Math.max(0, total - viewportRows)));
}

function menuItemCount(): number {
  // 14 items + 1 Reset to default button
  return THREAD_DETAILS_ITEMS.length + 1;
}

export const ThreadDetailsPanel = definePrimitive({
  name: "t3-thread-details",
  state: (_context: PrimitiveContext<ThreadDetailsPanelProps>): ThreadDetailsPanelState => ({
    scroll: 0,
    highlighted: "",
    wasPopoverOpen: false,
    viewportRows: 1,
    tasksExpanded: false,
    prExpanded: false,
    usageOpen: undefined,
    menuOpen: false,
    menuX: 0,
    menuY: 0,
    menuHighlighted: 0,
    menuScroll: 0,
    menuViewportRows: THREAD_DETAILS_ITEMS.length + 2,
  }),
  api: (context, state): ThreadDetailsPanelApi => {
    const menuTotalRows = THREAD_DETAILS_ITEMS.length + 2;
    const menuRowForIndex = (index: number): number =>
      index < THREAD_DETAILS_ITEMS.length ? index : THREAD_DETAILS_ITEMS.length + 1;
    const ensureMenuHighlightVisible = () => {
      const viewRows = Math.max(1, state.menuViewportRows);
      const row = menuRowForIndex(state.menuHighlighted);
      if (row < state.menuScroll) state.menuScroll = row;
      else if (row >= state.menuScroll + viewRows) state.menuScroll = row - viewRows + 1;
      state.menuScroll = clampScroll(state.menuScroll, menuTotalRows, viewRows);
    };
    const openMenu = (x?: number, y?: number) => {
      state.menuOpen = true;
      if (x !== undefined) state.menuX = x;
      if (y !== undefined) state.menuY = y;
      state.menuHighlighted = 0;
      state.menuScroll = 0;
      context.redraw();
    };
    const closeMenu = () => {
      if (!state.menuOpen) return;
      state.menuOpen = false;
      context.redraw();
    };
    const rows = () => {
      const props = context.props();
      return buildThreadDetailsPanelRows(props.state, {
        density: props.density,
        tasksExpanded: state.tasksExpanded,
        prExpanded: state.prExpanded,
        usageOpen: state.usageOpen,
        onToggleUsage: (open) => {
          state.usageOpen = open;
          context.redraw();
        },
        onToggleTasks: () => {
          state.tasksExpanded = !state.tasksExpanded;
          context.redraw();
        },
        onTogglePr: () => {
          state.prExpanded = !state.prExpanded;
          context.redraw();
        },
        onOpenMenu: () => openMenu(),
      });
    };
    const selectableRows = () => {
      const all = rows();
      const blocksWithAction = new Set<ThreadDetailsBlockId>();
      for (const row of all) {
        if (row.action !== undefined) blocksWithAction.add(row.block);
      }
      const seenFallback = new Set<ThreadDetailsBlockId>();
      return all.filter((row) => {
        if (row.kind === "divider") return false;
        if (row.action !== undefined) return true;
        if (!blocksWithAction.has(row.block) && !seenFallback.has(row.block)) {
          seenFallback.add(row.block);
          return true;
        }
        return false;
      });
    };
    const current = () => {
      const selectable = selectableRows();
      if (selectable.some((row) => row.id === state.highlighted)) return state.highlighted;
      return selectable[0]?.id ?? "";
    };
    const currentBlock = (): ThreadDetailsBlockId | null => {
      const id = current();
      const row = rows().find((candidate) => candidate.id === id) ?? rows().find((candidate) => candidate.kind !== "divider");
      return row?.block ?? null;
    };
    const visibleBlockIds = (): readonly ThreadDetailsBlockId[] => {
      const seen: ThreadDetailsBlockId[] = [];
      for (const row of rows()) {
        if (row.kind === "divider" || row.kind === "centered-action") continue;
        if (!seen.includes(row.block)) seen.push(row.block);
      }
      return seen;
    };
    const activate = (id: string, part: "action" | "edit" = "action") => {
      const row = rows().find((candidate) => candidate.id === id);
      const run = part === "edit" ? row?.edit : row?.action;
      if (run === undefined) return false;
      run({ state: context.props().state, actions: context.props().actions });
      context.redraw();
      return true;
    };
    const ensureVisible = (rowIndex: number, viewportRows: number) => {
      if (rowIndex < state.scroll) state.scroll = rowIndex;
      else if (rowIndex >= state.scroll + viewportRows) state.scroll = rowIndex - viewportRows + 1;
      state.scroll = clampScroll(state.scroll, rows().length, viewportRows);
    };
    const activateMenuItem = (index: number) => {
      const { state: appState, actions } = context.props();
      const settings = appState.clientSettings ?? {};
      if (index < THREAD_DETAILS_ITEMS.length) {
        const item = THREAD_DETAILS_ITEMS[index];
        if (item === undefined) return;
        const model = detailsModel(appState);
        const nextVisible = !model.visibility[item.id];
        actions.updateClientSettings?.({
          threadDetailsItems: setThreadDetailsItem(settings, item.id, nextVisible),
        });
        context.redraw();
        return;
      }
      if (index === THREAD_DETAILS_ITEMS.length) {
        actions.updateClientSettings?.({ ...RESET_THREAD_DETAILS_ITEMS });
        context.redraw();
      }
    };
    return {
      rows,
      row: (id) => rows().find((candidate) => candidate.id === id) ?? null,
      current,
      currentBlock,
      move(direction, viewportRows) {
        const selectable = selectableRows();
        if (selectable.length === 0) return false;
        const at = Math.max(0, selectable.findIndex((row) => row.id === current()));
        const next = selectable[(at + direction + selectable.length) % selectable.length];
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
      activateCurrent(part = "action") {
        const id = current();
        return id !== "" && activate(id, part);
      },
      reorderCurrent(delta) {
        const block = currentBlock();
        if (block === null) return false;
        const { state: appState, actions } = context.props();
        const model = detailsModel(appState);
        const visible = visibleBlockIds();
        const nextOrder = shiftThreadDetailsBlock(model.order, block, delta, visible.length > 0 ? visible : undefined);
        if (actions.updateThreadDetailsOrder) {
          actions.updateThreadDetailsOrder(nextOrder);
        } else {
          actions.updateClientSettings?.({ threadDetailsOrder: [...nextOrder] });
        }
        context.redraw();
        return true;
      },
      openMenu,
      closeMenu,
      moveMenu(direction) {
        const count = menuItemCount();
        state.menuHighlighted = (state.menuHighlighted + direction + count) % count;
        ensureMenuHighlightVisible();
        context.redraw();
      },
      scrollMenu(delta) {
        const viewRows = Math.max(1, state.menuViewportRows);
        const before = state.menuScroll;
        state.menuScroll = clampScroll(state.menuScroll + delta, menuTotalRows, viewRows);
        if (state.menuScroll === before) return false;
        context.redraw();
        return true;
      },
      activateMenuItem,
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
    const drawHairlineBar = (
      frame: Frame,
      x: number,
      y: number,
      columns: number,
      fillPercent: number | null | undefined,
      tickPercent: number | null | undefined,
      tone: ToneKind | undefined,
      surface: T3Styles["surfaces"]["popover"],
      rect: Rect,
    ): void => {
      if (columns <= 0) return;
      const filled =
        fillPercent === null || fillPercent === undefined
          ? 0
          : Math.max(0, Math.min(columns, Math.round((fillPercent / 100) * columns)));
      const tickCol =
        tickPercent !== null && tickPercent !== undefined
          ? Math.max(0, Math.min(columns - 1, Math.round((tickPercent / 100) * (columns - 1))))
          : -1;
      const fillStyle =
        tone === "error"
          ? surface.danger
          : tone === "warning"
            ? surface.warning
            : surface.accent;
      for (let col = 0; col < columns; col += 1) {
        if (col === tickCol) {
          text(frame, x + col, y, "╷", surface.muted, rect);
        } else if (col < filled) {
          text(frame, x + col, y, "━", fillStyle, rect);
        } else {
          text(frame, x + col, y, "─", surface.muted, rect);
        }
      }
    };

    const Item = slot("item", {
      focusable: false,
      press: (item, key) => {
        if (key?.mouse?.button === "right") {
          item.api.openMenu(key.mouse.x, key.mouse.y);
          return;
        }
        item.state.highlighted = item.value;
        const row = item.api.row(item.value);
        const editX = item.rect.x + item.rect.columns - widthOf(EDIT_BUTTON) - 1;
        const onEdit = row?.edit !== undefined && key?.mouse !== undefined && key.mouse.x >= editX;
        item.api.activate(item.value, onEdit ? "edit" : "action");
      },
      mouse: (key, item) => {
        if (key.mouse?.action === "press" && key.mouse?.button === "right") {
          item.api.openMenu(key.mouse.x, key.mouse.y);
          return true;
        }
        if (key.mouse?.action === "scroll-up") {
          return item.api.scrollRows(-3, Math.max(1, item.state.viewportRows));
        }
        if (key.mouse?.action === "scroll-down") {
          return item.api.scrollRows(3, Math.max(1, item.state.viewportRows));
        }
        return false;
      },
      draw: (item) => {
        const row = item.api.row(item.value);
        if (row === null || item.rect.columns <= 0) return;
        const styles = item.props.styles;
        const surface = styles.surfaces.popover;
        const x = item.rect.x;
        const y = item.rect.y;
        const columns = item.rect.columns;

        if (row.kind === "divider") {
          text(frameFor(item), x, y, "─".repeat(columns), surface.border, item.rect);
          return;
        }

        const highlighted = item.api.current() === row.id;
        if (highlighted) paint(item.frame, item.rect, surface.selected);
        const baseStyle = highlighted ? surface.selected : surface.text;
        const mutedStyle = highlighted ? surface.selected : surface.muted;

        if (row.kind === "centered-action") {
          const label = truncate(row.label, Math.max(0, columns - 2));
          const pad = Math.max(0, Math.floor((columns - widthOf(label)) / 2));
          text(item.frame, x + pad, y, label, highlighted ? surface.selected : surface.accent, item.rect);
          return;
        }

        if (row.kind === "meter") {
          const labelMax = Math.min(8, Math.max(3, Math.floor(columns * 0.28)));
          const labelStr = truncate(row.label, labelMax);
          const labelW = widthOf(labelStr);
          text(item.frame, x + 1, y, labelStr, mutedStyle, item.rect);

          const detailStr = row.detail ?? "";
          const detailW = widthOf(detailStr);
          const barX = x + 1 + labelW + 1;
          const detailSpace = detailW > 0 ? detailW + 1 : 0;
          const barCols = Math.max(4, columns - 1 - labelW - 1 - detailSpace - 1);
          drawHairlineBar(
            item.frame,
            barX,
            y,
            barCols,
            row.fillPercent,
            row.tickPercent,
            row.tone,
            surface,
            item.rect,
          );
          if (detailW > 0) {
            const detailX = x + columns - detailW - 1;
            const valueStyle =
              highlighted
                ? surface.selected
                : row.tone === "error"
                  ? surface.danger
                  : row.tone === "warning"
                    ? surface.warning
                    : surface.text;
            if (detailX > barX + 1) {
              text(item.frame, detailX, y, detailStr, valueStyle, item.rect);
            }
          }
          return;
        }

        const iconOffset = row.icon !== undefined ? 2 : 0;
        if (row.icon !== undefined) {
          text(item.frame, x + 1, y, row.icon, highlighted ? surface.selected : surface.muted, item.rect);
        }
        const labelX = x + 1 + iconOffset;
        const editW = row.edit === undefined ? 0 : widthOf(EDIT_BUTTON) + 1;
        const detailStr = row.detail !== undefined ? truncate(row.detail, Math.max(0, Math.floor(columns * 0.35))) : "";
        const detailW = widthOf(detailStr);
        const labelMax = Math.max(0, columns - 1 - iconOffset - editW - (detailW > 0 ? detailW + 2 : 1));
        if (row.edit !== undefined) {
          text(item.frame, x + columns - editW, y, EDIT_BUTTON, highlighted ? surface.selected : surface.accent, item.rect);
        }
        text(
          item.frame,
          labelX,
          y,
          truncate(row.label, labelMax),
          row.kind === "action" && !highlighted ? surface.text : baseStyle,
          item.rect,
        );
        if (detailW > 0) {
          text(item.frame, x + columns - editW - detailW - 1, y, detailStr, mutedStyle, item.rect);
        }
      },
    });

    const contentHandlers = {
      focusable: true as const,
      keys: (key: Key, content: { readonly rect: Rect; readonly props: ThreadDetailsPanelProps; readonly api: ThreadDetailsPanelApi }) => {
        const viewportRows = Math.max(1, content.rect.rows - 2);
        if (key.name === "escape" && key.alone && !content.props.isInline) {
          content.api.close();
          return true;
        }
        if (key.ctrl && !key.alt && key.alone && (key.base === "i" || key.text === "i")) {
          content.api.close();
          return true;
        }
        if (key.name === "char" && key.text === "m" && !key.ctrl && !key.alt && key.alone) {
          content.api.openMenu(content.rect.x + 1, content.rect.y + 1);
          return true;
        }
        if (key.name === "char" && key.text === "e" && !key.ctrl && !key.alt && key.alone) {
          return content.api.activateCurrent("edit");
        }
        if (key.name === "char" && (key.text === "[" || key.text === "]") && !key.ctrl && !key.alt) {
          return content.api.reorderCurrent(key.text === "[" ? -1 : 1);
        }
        if (key.name === "up" && key.alone) return content.api.move(-1, viewportRows);
        if (key.name === "down" && key.alone) return content.api.move(1, viewportRows);
        if (key.name === "pageup" && key.alone) {
          return content.api.scrollRows(-Math.max(1, viewportRows - 1), viewportRows);
        }
        if (key.name === "pagedown" && key.alone) {
          return content.api.scrollRows(Math.max(1, viewportRows - 1), viewportRows);
        }
        if (key.name === "home" && key.alone) return content.api.scrollToStart();
        if (key.name === "end" && key.alone) return content.api.scrollToEnd(viewportRows);
        const pressed =
          key.name === "enter" ||
          ((key.name === "char" || key.base === "space") &&
            key.text === " " &&
            !key.ctrl &&
            !key.alt);
        if (pressed && key.alone) return content.api.activateCurrent();
        return false;
      },
      mouse: (key: Key, content: { readonly rect: Rect; readonly api: ThreadDetailsPanelApi }) => {
        const viewportRows = Math.max(1, content.rect.rows - 2);
        if (key.mouse?.action === "press" && key.mouse?.button === "right") {
          content.api.openMenu(key.mouse.x, key.mouse.y);
          return true;
        }
        if (key.mouse?.action === "scroll-up") return content.api.scrollRows(-3, viewportRows);
        if (key.mouse?.action === "scroll-down") return content.api.scrollRows(3, viewportRows);
        return false;
      },
      draw: (content: Parameters<NonNullable<Parameters<typeof slot>[1]["draw"]>>[0]) => {
        const styles = content.props.styles;
        const surface = styles.surfaces.popover;
        paint(content.frame, content.rect, surface.base);
        const body = drawBox(content.frame.cells, content.rect, {
          border: "rounded",
          style: surface.border,
        });
        const allRows = content.api.rows();
        content.api.normalize(body.rows);
        const state = content.state;
        state.viewportRows = Math.max(1, body.rows);
        const needsBar = allRows.length > body.rows && body.columns > 8;
        const rowColumns = needsBar ? body.columns - 1 : body.columns;
        const visible = allRows.slice(state.scroll, state.scroll + body.rows);

        if (allRows.length === 1 && allRows[0]?.kind === "centered-action") {
          const midY = body.y + Math.floor(Math.max(0, body.rows - 1) / 2);
          Item(content, { x: body.x, y: midY, columns: rowColumns, rows: 1 }, null, {
            value: allRows[0].id,
            label: allRows[0].label,
          });
          return;
        }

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
            text(
              content.frame,
              x,
              body.y + row,
              row >= top && row < top + thumb ? "┃" : "│",
              row >= top && row < top + thumb ? surface.accent : surface.muted,
              body,
            );
          }
        }
      },
    };

    const Content = slot("content", {
      ...contentHandlers,
      trap: false,
    });

    const PopoverContent = slot("popover-content", {
      ...contentHandlers,
      trap: true,
    });

    const MenuItem = slot("menu-item", {
      focusable: false,
      press: (item) => {
        const index = Number(item.value);
        if (Number.isFinite(index)) item.api.activateMenuItem(index);
      },
      draw: (item) => {
        const index = Number(item.value);
        const styles = item.props.styles;
        const surface = styles.surfaces.popover;
        const highlighted = item.state.menuHighlighted === index;
        if (highlighted) paint(item.frame, item.rect, surface.selected);
        const baseStyle = highlighted ? surface.selected : surface.text;
        const x = item.rect.x;
        const y = item.rect.y;
        const columns = item.rect.columns;

        if (index < THREAD_DETAILS_ITEMS.length) {
          const itemDef = THREAD_DETAILS_ITEMS[index];
          if (itemDef === undefined) return;
          const model = detailsModel(item.props.state);
          const checked = model.visibility[itemDef.id];
          const box = checked ? "[✓]" : "[ ]";
          text(item.frame, x + 1, y, box, highlighted ? surface.selected : surface.accent, item.rect);
          text(item.frame, x + 5, y, truncate(itemDef.label, Math.max(0, columns - 6)), baseStyle, item.rect);
          return;
        }

        const model = detailsModel(item.props.state);
        const disabled =
          isDefaultThreadDetailsVisibility(model.visibility) &&
          isDefaultThreadDetailsOrder(model.order);
        const labelStyle = highlighted
          ? surface.selected
          : disabled
            ? surface.muted
            : surface.accent;
        text(item.frame, x + 1, y, truncate("[Reset to default]", Math.max(0, columns - 2)), labelStyle, item.rect);
      },
    });

    const Menu = slot("menu", {
      focusable: true,
      trap: true,
      keys: (key, menu) => {
        if (key.name === "escape" && key.alone) {
          menu.api.closeMenu();
          return true;
        }
        if (key.name === "up" && key.alone) {
          menu.api.moveMenu(-1);
          return true;
        }
        if (key.name === "down" && key.alone) {
          menu.api.moveMenu(1);
          return true;
        }
        const pressed =
          key.name === "enter" ||
          ((key.name === "char" || key.base === "space") &&
            key.text === " " &&
            !key.ctrl &&
            !key.alt);
        if (pressed && key.alone) {
          menu.api.activateMenuItem(menu.state.menuHighlighted);
          return true;
        }
        return false;
      },
      mouse: (key, menu) => {
        if (key.mouse?.action === "scroll-up") return menu.api.scrollMenu(-2);
        if (key.mouse?.action === "scroll-down") return menu.api.scrollMenu(2);
        return false;
      },
      draw: (menu) => {
        const styles = menu.props.styles;
        const surface = styles.surfaces.popover;
        paint(menu.frame, menu.rect, surface.base);
        const body = drawBox(menu.frame.cells, menu.rect, {
          border: "rounded",
          style: surface.border,
          title: "Show in thread details",
          titleStyle: surface.bold,
        });
        const totalRows = THREAD_DETAILS_ITEMS.length + 2;
        menu.state.menuViewportRows = Math.max(1, body.rows);
        menu.state.menuScroll = clampScroll(menu.state.menuScroll, totalRows, menu.state.menuViewportRows);
        const needsBar = totalRows > body.rows && body.columns > 8;
        const rowCols = needsBar ? body.columns - 1 : body.columns;
        const sepVirtualRow = THREAD_DETAILS_ITEMS.length;
        const resetVirtualRow = sepVirtualRow + 1;
        for (let offset = 0; offset < body.rows; offset += 1) {
          const virtualRow = menu.state.menuScroll + offset;
          if (virtualRow >= totalRows) break;
          const y = body.y + offset;
          if (virtualRow < THREAD_DETAILS_ITEMS.length) {
            MenuItem(
              menu,
              { x: body.x, y, columns: rowCols, rows: 1 },
              null,
              { value: String(virtualRow), label: THREAD_DETAILS_ITEMS[virtualRow]!.label },
            );
          } else if (virtualRow === sepVirtualRow) {
            text(menu.frame, body.x, y, "─".repeat(rowCols), surface.border, body);
          } else if (virtualRow === resetVirtualRow) {
            MenuItem(
              menu,
              { x: body.x, y, columns: rowCols, rows: 1 },
              null,
              { value: String(THREAD_DETAILS_ITEMS.length), label: "Reset to default" },
            );
          }
        }
        if (needsBar) {
          const x = body.x + body.columns - 1;
          const thumb = Math.max(1, Math.round((body.rows * body.rows) / totalRows));
          const most = Math.max(1, totalRows - body.rows);
          const top = Math.round(((body.rows - thumb) * menu.state.menuScroll) / most);
          for (let row = 0; row < body.rows; row += 1) {
            text(
              menu.frame,
              x,
              body.y + row,
              row >= top && row < top + thumb ? "┃" : "│",
              row >= top && row < top + thumb ? surface.accent : surface.muted,
              body,
            );
          }
        }
      },
    });

    return { Root, Content, PopoverContent, Item, Menu, MenuItem };
  },
});

function frameFor(item: { readonly frame: Frame }): Frame {
  return item.frame;
}

export function renderThreadDetailsPanel(
  frame: Frame,
  containerRect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  open?: boolean,
  topInset = 0,
): void {
  const { cardWidth, fits } = computeInlineLayout(containerRect);
  lastFitsInline.set(actions, fits);
  const { density } = resolveInlineDensity(containerRect, state, topInset);

  // Upstream parity: entering wide inline mode clears any lingering narrow-popover open flag
  // so resizing wide -> narrow later never reopens the popover unasked.
  if (fits && resolveThreadDetailsOpen(state, actions)) {
    fallbackDetailsOpen.set(actions, false);
    if (state.threadDetailsOpen === true && actions.setThreadDetailsInlineOpen !== undefined) {
      actions.toggleThreadDetails?.();
    }
  }

  const hasTarget = hasThreadDetailsTarget(state);
  const inlineOpen = hasTarget && fits && resolveThreadDetailsInlineOpen(state, actions);
  const popoverOpen = hasTarget && !fits && (open ?? resolveThreadDetailsOpen(state, actions));
  const shouldRender = inlineOpen || popoverOpen;

  ThreadDetailsPanel.Root(
    frame,
    {
      id: "t3-thread-details",
      label: "Thread details",
      open: shouldRender,
      isInline: fits,
      density,
      state,
      actions,
      styles,
      onClose: () => setThreadDetailsOpen(state, actions, false, frame),
    },
    (panel) => {
      if (popoverOpen && !panel.state.wasPopoverOpen) {
        panel.state.wasPopoverOpen = true;
        frame.focused = "t3-thread-details/popover-content";
      } else if (!popoverOpen && panel.state.wasPopoverOpen) {
        panel.state.wasPopoverOpen = false;
      }

      if (!shouldRender) {
        panel.state.menuOpen = false;
        return;
      }

      const cardRect: Rect = fits
        ? inlineCardRect(containerRect, state, cardWidth, topInset)
        : threadDetailsPanelRect({
            ...containerRect,
            y: containerRect.y + topInset,
            rows: Math.max(1, containerRect.rows - topInset),
          });

      if (popoverOpen) {
        const close = () => {
          if (!pointInsideRect(frame, cardRect)) setThreadDetailsOpen(state, actions, false, frame);
        };
        renderOverlayBackdrop(frame, "t3-thread-details-backdrop", close);
        ThreadDetailsPanel.PopoverContent(panel, cardRect);
      } else {
        ThreadDetailsPanel.Content(panel, cardRect);
      }

      if (panel.state.menuOpen) {
        const menuW = Math.min(34, Math.max(26, frame.cells.columns - 2));
        const menuH = Math.min(THREAD_DETAILS_ITEMS.length + 4, Math.max(6, frame.cells.rows - 2));
        const rawX = panel.state.menuX > 0 ? panel.state.menuX : cardRect.x;
        const rawY = panel.state.menuY > 0 ? panel.state.menuY : cardRect.y;
        const menuX = Math.max(0, Math.min(rawX, frame.cells.columns - menuW));
        const menuY = Math.max(0, Math.min(rawY, frame.cells.rows - menuH));
        const menuRect: Rect = { x: menuX, y: menuY, columns: menuW, rows: menuH };
        renderOverlayBackdrop(frame, "t3-thread-details-menu-backdrop", () => {
          if (!pointInsideRect(frame, menuRect)) panel.api.closeMenu();
        });
        ThreadDetailsPanel.Menu(panel, menuRect);
        if (frame.focused !== "t3-thread-details/menu") {
          frame.focused = "t3-thread-details/menu";
        }
      }
    },
  );
}
