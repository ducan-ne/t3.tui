import type { Frame, Line } from "tui";
import { truncate, widthOf, wrap } from "tui";

import {
  resolveThreadFeedCommandOutput,
  threadFeedUpstream,
  type ThreadFeedProjection,
} from "../../state/feedProjection.ts";
import { collectProviderSkillsAndCommands } from "../../state/providerSkills.ts";
import {
  buildNewThreadLink,
  PROMPT_LINK_MAX_PROMPT_LENGTH,
  sanitizeLinkedPrompt,
} from "@t3tools/shared/promptLinks";

import { T3Shared, T3State, type EnvironmentId, type ThreadId, type TurnItemId } from "../../t3-bridge/index.ts";
import { resolveLocalImage, subagentAvatarStatus } from "../graphics/fileIcons.ts";
import { uiIcons } from "../icons.ts";
import type { T3Styles } from "../theme.ts";
import { statusGlyph } from "../theme.ts";
import type {
  RenderMarkdownLineOptions,
  ResolvedThreadLinkMetadata,
  T3AppRenderOptions,
  TuiAppActions,
  TuiAppState,
} from "../types.ts";
import type { FeedImageOverlay, ThreadFeedAction, ThreadFeedActionRow, ThreadFeedLines } from "./types.ts";
import { isMessageCopied, markdownDetailsStateRecord } from "./types.ts";

type FeedEntry = ThreadFeedProjection["entries"][number];
type FeedActivity = Extract<FeedEntry, { readonly type: "activity-group" }>["activities"][number];

export type RenderMarkdown = (
  source: string,
  columns: number,
  frame: Frame,
  highlighter?: T3AppRenderOptions["highlighter"],
  render?: T3AppRenderOptions["renderMarkdownLines"],
  options?: RenderMarkdownLineOptions & { readonly graphics?: boolean },
) => Line[];

export interface BuildThreadFeedLinesInput {
  readonly frame: Frame;
  readonly state: TuiAppState;
  readonly projection: ThreadFeedProjection;
  readonly columns: number;
  readonly styles: T3Styles;
  readonly options: T3AppRenderOptions;
  readonly renderMarkdown: RenderMarkdown;
  /** Wired app actions; decides which message actions (`[Fork]`, `[Reply]`) are offered. */
  readonly actions?: Pick<TuiAppActions, "forkFromRun" | "replyToResponse" | "insertComposerText"> | undefined;
}

function line(value: string, style: number): Line {
  return value ? [{ text: value, style }] : [];
}

function spans(...parts: readonly (readonly [string, number])[]): Line {
  return parts.filter(([value]) => value.length > 0).map(([text, style]) => ({ text, style }));
}

function indented(source: readonly Line[], prefix = "  "): Line[] {
  return source.map((row) => (row.length ? [{ text: prefix, style: 0 }, ...row] : row));
}

function userCardLines(source: readonly Line[], width: number, styles: T3Styles): Line[] {
  return source.map((row) => {
    const used = row.reduce((sum, span) => sum + widthOf(span.text), 0);
    return [
      { text: "▌ ", style: styles.userRole },
      ...row.map((span) => ({ ...span, style: styles.pillSurface })),
      { text: " ".repeat(Math.max(0, width - used - 2)), style: styles.pillSurface },
    ];
  });
}

function plain(source: string, columns: number, style: number): Line[] {
  return wrap(source, Math.max(1, columns)).map((row) => line(row, style));
}

function appendPlain(out: Line[], source: string, columns: number, style: number, prefix = "  "): void {
  for (const row of plain(source, columns, style)) out.push([{ text: prefix, style: 0 }, ...row]);
}

function recordAction(
  actions: ThreadFeedActionRow[],
  out: Line[],
  start: number,
  action: ThreadFeedAction,
): void {
  const rows = Math.max(1, out.length - start);
  actions.push({ action, start, rows });
}

function objectField(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

function stringField(value: unknown, key: string): string | undefined {
  const field = objectField(value, key);
  return typeof field === "string" && field.trim() ? field : undefined;
}

function itemOf(activity: FeedActivity): Record<string, unknown> {
  return activity.projectedItem.item as unknown as Record<string, unknown>;
}

function activityKind(activity: FeedActivity): string {
  return String(itemOf(activity).type ?? activity.workEntry.itemType ?? "tool");
}

function attachmentCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

const WORK_LOG_ICON_GLYPHS: Readonly<Record<string, string>> = {
  agent: "◆",
  alert: "✗",
  browser: "▣",
  computer: "▣",
  code: "‹",
  check: "✓",
  command: "❯",
  edit: "◫",
  eye: "◉",
  globe: "◎",
  search: "⌕",
  stop: "⊘",
  hammer: "◈",
  lock: "⊘",
  message: "•",
  warning: "▲",
  wrench: "⚙",
  zap: "✦",
};

/** Maps an upstream work-log (Lucide) icon name to a width-1 glyph; names are never printed as text. */
export function workLogIconGlyph(name: string): string {
  return WORK_LOG_ICON_GLYPHS[name] ?? "•";
}

function workspaceCwdForState(state: TuiAppState): string | undefined {
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const project = state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId));
  return thread?.worktreePath ?? project?.workspaceRoot ?? undefined;
}

interface RevertTarget {
  readonly turnCount: number;
  readonly checkpointId?: string;
  readonly scopeId?: string;
}

interface MessageActionContext {
  readonly revertTargets: ReadonlyMap<string, RevertTarget>;
  readonly canEdit: boolean;
  readonly canFork: boolean;
  readonly canReply: boolean;
}

interface AssistantMarkdownContext {
  readonly cwd: string | undefined;
  readonly detailsOpenState: Record<string, boolean>;
  readonly skills: readonly { readonly name: string; readonly displayName?: string }[];
  readonly resolveThreadLink: (threadId: string, environmentId?: string) => ResolvedThreadLinkMetadata | undefined;
  readonly threadLinkVersion: string;
  readonly messageActions: MessageActionContext;
}

function hashString(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(36);
}

function subagentsOf(state: TuiAppState): readonly Record<string, unknown>[] {
  const subagents = state.activeTurnSubagents?.subagents ?? state.activeThreadProjection?.subagents ?? [];
  return subagents as unknown as readonly Record<string, unknown>[];
}

function findSubagent(
  subagents: readonly Record<string, unknown>[],
  ids: { readonly childThreadId?: string | undefined; readonly subagentId?: string | undefined },
): Record<string, unknown> | undefined {
  return subagents.find(
    (subagent) =>
      (ids.childThreadId !== undefined && subagent.childThreadId === ids.childThreadId) ||
      (ids.subagentId !== undefined && subagent.id === ids.subagentId),
  );
}

/** Resolves a thread id seen in markdown to its title and provider, from the thread list, shells, and subagents. */
function createThreadLinkResolver(state: TuiAppState): AssistantMarkdownContext["resolveThreadLink"] {
  const subagents = subagentsOf(state);
  return (threadId, environmentId) => {
    const thread = state.threads.find(
      (candidate) => candidate.id === threadId && (environmentId === undefined || candidate.environmentId === environmentId),
    );
    const shell = state.rawThreadShells?.find(
      (candidate) => String(candidate.id) === threadId && (environmentId === undefined || String(candidate.environmentId) === environmentId),
    );
    const subagent = findSubagent(subagents, { childThreadId: threadId });
    if (thread === undefined && shell === undefined && subagent === undefined) return undefined;
    const title = thread?.title ?? shell?.title ?? stringField(subagent, "title");
    const driver = stringField(subagent, "driver") ?? thread?.provider;
    const providerInstanceId = stringField(subagent, "providerInstanceId") ?? (shell === undefined ? undefined : String(shell.providerInstanceId));
    const status = stringField(subagent, "status") ?? thread?.status;
    const projectId = thread?.projectId ?? (shell === undefined ? undefined : String(shell.projectId));
    return {
      ...(title === undefined ? {} : { title }),
      ...(driver === undefined ? {} : { driver }),
      ...(providerInstanceId === undefined ? {} : { providerInstanceId }),
      isSubagent: subagent !== undefined || (thread?.parentThreadId ?? null) !== null,
      ...(status === undefined ? {} : { status }),
      ...(projectId === undefined ? {} : { projectId }),
    };
  };
}

function threadLinkVersionOf(state: TuiAppState): string {
  const parts = [
    ...state.threads.map((thread) => `${thread.id}:${thread.title}:${thread.status}:${thread.provider ?? ""}`),
    ...(state.rawThreadShells ?? []).map((shell) => `${String(shell.id)}:${shell.title}:${String(shell.providerInstanceId)}`),
    ...subagentsOf(state).map((subagent) => `${String(subagent.childThreadId)}:${String(subagent.title)}:${String(subagent.status)}`),
  ];
  return hashString(parts.join("|"));
}

interface RevertProjection {
  readonly checkpoints: readonly {
    readonly id: string;
    readonly scopeId: string;
    readonly status: string;
    readonly ordinalWithinScope: number;
    readonly appRunOrdinal: number | null;
  }[];
  readonly checkpointScopes: readonly { readonly id: string; readonly repositoryPath?: unknown }[];
}

/** The thread's own rewind checkpoint for `turnCount`; a tracked repository's baseline is never a target. */
function findRevertCheckpoint(projection: RevertProjection | null | undefined, turnCount: number) {
  if (projection == null) return undefined;
  const repositoryScopeIds = new Set(
    projection.checkpointScopes.filter((scope) => typeof scope.repositoryPath === "string").map((scope) => scope.id),
  );
  return projection.checkpoints.findLast(
    (checkpoint) =>
      !repositoryScopeIds.has(checkpoint.scopeId) &&
      checkpoint.status !== "stale" &&
      (turnCount === 0
        ? checkpoint.ordinalWithinScope === 0 && checkpoint.appRunOrdinal === null
        : checkpoint.appRunOrdinal === turnCount),
  );
}

/**
 * Each user message's rewind target: the turn count of the run before it, so `[Edit]` rewinds to just before the prompt.
 * Mirrors upstream `deriveRevertTurnCountByUserMessageId`.
 */
function deriveRevertTargets(input: BuildThreadFeedLinesInput): ReadonlyMap<string, RevertTarget> {
  const { state, projection } = input;
  const summaries = state.checkpoints ?? [];
  const revertProjection = (state.activeThreadProjection ?? null) as unknown as RevertProjection | null;
  const turnCountByRunId = new Map<string, number>();
  for (const checkpoint of summaries) {
    if (checkpoint.status !== "stale") turnCountByRunId.set(String(checkpoint.runId), checkpoint.checkpointTurnCount);
  }
  const threadStartAvailable =
    state.hasEarlierHistory !== true && (revertProjection === null ? false : findRevertCheckpoint(revertProjection, 0) !== undefined);
  const unsettledRunId =
    projection.activeWorkStartedAt !== null && projection.latestRun !== null ? String(projection.latestRun.runId) : null;
  const targetByRunId = new Map<string, number | undefined>();
  const targets = new Map<string, RevertTarget>();
  let previousRunId: string | null = null;
  for (const entry of projection.feed) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if ((message as { visibility?: string }).visibility === "inherited") continue;
    if (message.runId === null || message.runId === undefined) continue;
    const runId = String(message.runId);
    if (!targetByRunId.has(runId)) {
      targetByRunId.set(
        runId,
        previousRunId === null ? (threadStartAvailable ? 0 : undefined) : turnCountByRunId.get(previousRunId),
      );
      previousRunId = runId;
    }
    if (message.role !== "user" || runId === unsettledRunId) continue;
    const intent = (message as { inputIntent?: string }).inputIntent;
    if (intent !== "turn_start" && intent !== "queued_turn") continue;
    const turnCount = targetByRunId.get(runId);
    if (turnCount === undefined) continue;
    const projected = findRevertCheckpoint(revertProjection, turnCount);
    if (revertProjection !== null && projected === undefined) continue;
    const summary = summaries.find((candidate) => candidate.checkpointTurnCount === turnCount);
    const checkpointId = projected?.id ?? (summary?.checkpointId === undefined ? undefined : String(summary.checkpointId));
    const scopeId = projected?.scopeId ?? (summary?.scopeId === undefined ? undefined : String(summary.scopeId));
    targets.set(String(message.id), {
      turnCount,
      ...(checkpointId === undefined ? {} : { checkpointId }),
      ...(scopeId === undefined ? {} : { scopeId }),
    });
  }
  return targets;
}

function assistantMarkdownContext(input: BuildThreadFeedLinesInput): AssistantMarkdownContext {
  const cwd = workspaceCwdForState(input.state);
  const { serverConfig } = input.state;
  const skills = serverConfig
    ? collectProviderSkillsAndCommands({
        serverConfig,
        workspaceCwd: cwd ?? null,
        selectedProvider: input.state.composerControls?.provider ?? input.state.settings.defaultProvider ?? null,
        includeLocalFallback: false,
      }).skills.map((skill) => ({
        name: skill.name,
        ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
      }))
    : [];
  const { actions } = input;
  return {
    cwd,
    skills,
    detailsOpenState: markdownDetailsStateRecord(),
    resolveThreadLink: createThreadLinkResolver(input.state),
    threadLinkVersion: threadLinkVersionOf(input.state),
    messageActions: {
      revertTargets: deriveRevertTargets(input),
      canEdit: input.state.activeThreadId !== null && input.state.activeRunActive !== true,
      canFork: actions?.forkFromRun !== undefined,
      canReply: actions?.replyToResponse !== undefined || actions?.insertComposerText !== undefined,
    },
  };
}

/** A shareable `/new?prompt=` link for a prompt, or null when it is empty or too long for a link. */
function promptLinkFor(prompt: string): string | null {
  const trimmed = prompt.trim();
  if (trimmed.length === 0 || trimmed.length > PROMPT_LINK_MAX_PROMPT_LENGTH) return null;
  if (sanitizeLinkedPrompt(trimmed).text.length === 0) return null;
  return buildNewThreadLink({ prompt: trimmed });
}

interface InlineAction {
  readonly label: string;
  readonly action: ThreadFeedAction;
}

/** One muted row of clickable `[Label]` targets under a message; each records its own column range. */
function appendInlineActions(
  out: Line[],
  actions: ThreadFeedActionRow[],
  styles: T3Styles,
  inline: readonly InlineAction[],
): void {
  if (inline.length === 0) return;
  const row = out.length;
  const parts: Line = [{ text: "  ", style: 0 }];
  let column = 2;
  for (const [index, item] of inline.entries()) {
    if (index > 0) {
      parts.push({ text: "  ", style: 0 });
      column += 2;
    }
    const width = widthOf(item.label);
    parts.push({ text: item.label, style: styles.muted });
    actions.push({ action: item.action, start: row, rows: 1, column, columns: width });
    column += width;
  }
  out.push(parts);
}

function copyLabel(frame: Frame, key: string): string {
  return isMessageCopied(frame, key) ? "[Copied]" : "[Copy]";
}

function appendMessage(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  markdownContext: AssistantMarkdownContext,
  entry: Extract<FeedEntry, { readonly type: "message" }>,
): void {
  const { styles, frame, options, renderMarkdown } = input;
  const message = entry.message;
  const width = Math.max(4, input.columns - 2);
  const roleStyle = message.role === "user" ? styles.userRole : styles.assistantRole;
  // Assistant prose is the default voice of the thread: it carries no role header, only user and system rows do.
  if (message.role !== "assistant") out.push(spans([message.role === "user" ? "❯ " : "◆ ", roleStyle], [message.role, roleStyle]));
  if (message.role === "assistant") {
    const { cwd, skills, detailsOpenState, resolveThreadLink, threadLinkVersion } = markdownContext;
    const rows = indented(
      renderMarkdown(message.text, width, frame, options.highlighter, options.renderMarkdownLines, {
        streaming: message.streaming,
        graphics: frame.graphics === true,
        messageId: String(message.id),
        copyScope: String(message.id),
        detailsOpenState,
        resolveThreadLink,
        threadLinkVersion,
        ...(cwd === undefined ? {} : { workspaceCwd: cwd }),
        ...(skills.length === 0 ? {} : { skills }),
      }),
    );
    if (message.streaming) {
      if (rows.length === 0) rows.push([{ text: "  ", style: 0 }]);
      const last = rows[rows.length - 1] ?? [];
      rows[rows.length - 1] = [...last, { text: " ▌", style: styles.assistantRole }];
    }
    out.push(...rows);
  } else if (message.role === "user") {
    out.push(...userCardLines(plain(message.text, width - 2, styles.text), width, styles));
  } else {
    out.push(...indented(plain(message.text, width, styles.text)));
  }
  const attachments = attachmentCount(message.attachments);
  if (attachments) {
    out.push(line(`  [${attachments} attachment${attachments === 1 ? "" : "s"}]`, styles.muted));
  }
  appendInlineActions(out, actions, styles, messageInlineActions(frame, message, markdownContext.messageActions));
  out.push([]);
}

function messageInlineActions(
  frame: Frame,
  message: Extract<FeedEntry, { readonly type: "message" }>["message"],
  context: MessageActionContext,
): InlineAction[] {
  const messageId = String(message.id);
  if (!message.text.trim()) return [];
  if (message.role === "user") {
    const revert = context.revertTargets.get(messageId);
    const link = promptLinkFor(message.text);
    return [
      { label: copyLabel(frame, `copy:${messageId}`), action: { kind: "copy-message", text: message.text, messageId } },
      ...(revert !== undefined && context.canEdit
        ? [
            {
              label: "[Edit]",
              action: {
                kind: "edit-from-here",
                messageId,
                turnCount: revert.turnCount,
                promptText: message.text,
                ...(revert.checkpointId === undefined ? {} : { checkpointId: revert.checkpointId }),
                ...(revert.scopeId === undefined ? {} : { scopeId: revert.scopeId }),
              },
            } satisfies InlineAction,
          ]
        : []),
      ...(link === null
        ? []
        : [
            {
              label: isMessageCopied(frame, `link:${messageId}`) ? "[Copied link]" : "[Link]",
              action: { kind: "copy-prompt-link", text: link, messageId },
            } satisfies InlineAction,
          ]),
    ];
  }
  if (message.role !== "assistant" || message.streaming) return [];
  const runId = message.runId === null || message.runId === undefined ? undefined : String(message.runId);
  return [
    { label: copyLabel(frame, `copy:${messageId}`), action: { kind: "copy-message", text: message.text, messageId } },
    ...(runId !== undefined && context.canFork
      ? [{ label: "[Fork]", action: { kind: "fork-from-response", runId, messageId } } satisfies InlineAction]
      : []),
    ...(context.canReply
      ? [{ label: "[Reply]", action: { kind: "reply-to-response", messageId, text: message.text } } satisfies InlineAction]
      : []),
  ];
}

function appendSentMessage(out: Line[], input: BuildThreadFeedLinesInput, entry: Extract<FeedEntry, { type: "sent-message" }>): void {
  const width = Math.max(4, input.columns - 2);
  out.push(spans(["❯ sent", input.styles.userRole]));
  out.push(...indented(plain(entry.text, width, input.styles.text)));
  const attachments = attachmentCount(objectField(entry, "attachments"));
  if (attachments) out.push(line(`  [${attachments} attachment${attachments === 1 ? "" : "s"}]`, input.styles.muted));
  out.push([]);
}

function appendThinking(out: Line[], input: BuildThreadFeedLinesInput, entry: Extract<FeedEntry, { type: "thinking" }>): void {
  const label = entry.providerStartingLabel ?? entry.label ?? "Thinking";
  const live = entry.runId !== null && input.projection.latestRun?.runId === entry.runId && input.projection.activeWorkStartedAt !== null;
  const glyph = live ? statusGlyph("working", input.frame) : "✓";
  const style = live ? input.styles.status.working : input.styles.muted;
  out.push(spans([`${glyph} `, style], [live ? label : label.replace(/^Thinking/i, "Thought"), style]));
  out.push([]);
}

function appendWorkToggle(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  entry: Extract<FeedEntry, { type: "work-toggle" }>,
): void {
  const start = out.length;
  const chevron = entry.expanded ? "▾" : "▸";
  const hidden = entry.hiddenCount > 0 ? ` · ${entry.hiddenCount} hidden` : "";
  const live = entry.live ? `${statusGlyph("working", input.frame)} ` : "";
  out.push(
    spans(
      [` ${chevron} `, input.styles.accent],
      [live, input.styles.status.working],
      [truncate(`${entry.summary}${hidden}`, Math.max(4, input.columns - 6)), input.styles.toolTitle],
    ),
  );
  if (entry.thought) appendPlain(out, entry.thought, Math.max(4, input.columns - 4), input.styles.muted, "  │ ");
  recordAction(actions, out, start, { kind: "toggle-work-group", groupId: entry.groupId });
  out.push([]);
}

function appendRunFold(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  entry: Extract<FeedEntry, { type: "run-fold" }>,
): void {
  const start = out.length;
  const working = entry.workingSince !== undefined;
  const chevron = working ? "•" : entry.expanded ? "▾" : "▸";
  const label = truncate(entry.label, Math.max(4, input.columns - 8));
  const used = widthOf(label) + 5;
  out.push(
    spans(
      [`${label} `, input.styles.muted],
      [chevron, working ? input.styles.status.working : input.styles.accent],
      [` ${"─".repeat(Math.max(0, input.columns - used))}`, input.styles.paneBorder],
    ),
  );
  if (!working) recordAction(actions, out, start, { kind: "toggle-run-fold", runId: entry.runId });
  out.push([]);
}

function commandOutputOf(
  state: TuiAppState,
  activity: FeedActivity,
): ReturnType<typeof resolveThreadFeedCommandOutput> {
  const item = itemOf(activity);
  if (item.type !== "command_execution") return undefined;
  const itemId = item.id as TurnItemId | undefined;
  const threadId = state.activeThreadId;
  if (!itemId || !threadId) return undefined;
  const environmentId = ((state as { activeEnvironmentId?: string }).activeEnvironmentId ?? "local") as EnvironmentId;
  return resolveThreadFeedCommandOutput({ environmentId, threadId: threadId as ThreadId, itemId });
}

/**
 * Command output streams in through an external store, outside the feed projection.
 * This signature changes whenever any visible command's output does, so callers
 * caching rendered feed lines can invalidate on it.
 */
export function threadFeedCommandOutputSignature(state: TuiAppState, projection: ThreadFeedProjection): string {
  const parts: string[] = [];
  for (const entry of projection.entries) {
    if (entry.type !== "activity-group") continue;
    for (const activity of entry.activities) {
      const output = commandOutputOf(state, activity);
      if (output) parts.push(`${activity.id}:${output.output.text.length}:${output.output.truncated ? 1 : 0}:${output.running ? 1 : 0}`);
    }
  }
  return parts.join("|");
}

/** Whether any rendered row animates a spinner glyph, so cached lines must refresh with the spinner tick. */
export function threadFeedHasLiveSpinner(projection: ThreadFeedProjection): boolean {
  if (projection.activeWorkStartedAt !== null) return true;
  return projection.entries.some((entry) => {
    if (entry.type === "work-toggle") return entry.live;
    if (entry.type !== "activity-group") return false;
    return entry.activities.some((activity) => {
      const status = itemOf(activity).status;
      return (
        activity.live === true ||
        activity.lifecycleStatus === "inProgress" ||
        status === "running" ||
        status === "waiting" ||
        status === "pending"
      );
    });
  });
}

function commandOutputLines(input: BuildThreadFeedLinesInput, activity: FeedActivity): readonly Line[] {
  const output = commandOutputOf(input.state, activity);
  if (!output?.output.text) return output?.running ? [line("  │ output streaming…", input.styles.muted)] : [];
  const rows = plain(output.output.text, Math.max(4, input.columns - 6), input.styles.toolDetail).slice(-30);
  return [
    ...(output.output.truncated ? [line("  │ earlier output not shown", input.styles.muted)] : []),
    ...rows.map((row) => [{ text: "  │ ", style: input.styles.toolBorder }, ...row]),
  ];
}

function appendPlanCard(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
): void {
  const item = itemOf(activity);
  const markdown = typeof item.markdown === "string" ? item.markdown : activity.detail ?? "";
  out.push(spans(["▣ Plan ready", input.styles.approval], ...(item.streaming === true ? [[" · streaming", input.styles.status.working] as const] : [])));
  if (markdown.trim()) {
    const rows = input.renderMarkdown(markdown, Math.max(4, input.columns - 4), input.frame, input.options.highlighter, input.options.renderMarkdownLines);
    out.push(...indented(rows.slice(0, 16), "  │ "));
  }
  const start = out.length;
  out.push(line("  [Implement Plan]", input.styles.accent));
  recordAction(actions, out, start, { kind: "implement-plan", prompt: "Implement the plan" });
}

const DELEGATED_TITLE = /^(?:delegated task|subagent)\s*[:·-]?\s*["“'‘](.+?)["”'’]\s*(?:finished|failed|stopped|completed)?\s*$/i;

/** `Delegated task "Audit R3" finished` reads as just `Audit R3`; the status is shown on the right. */
function cleanSubagentTitle(raw: string): string {
  const title = raw.replace(/\s+/g, " ").trim();
  const match = DELEGATED_TITLE.exec(title);
  return (match?.[1] ?? title).replace(/\*\*/g, "").trim();
}

function singleLinePreview(raw: string | undefined): string {
  if (raw === undefined) return "";
  return raw
    .replace(/```[a-z]*\n?/gi, " ")
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isSubagentLike(activity: FeedActivity): boolean {
  const item = itemOf(activity);
  if (item.type === "subagent") return true;
  const sourceKind = stringField(item.source, "kind");
  if (item.type === "notification" && (sourceKind === "subagent" || sourceKind === "delegated_task")) return true;
  return typeof item.childThreadId === "string" && item.childThreadId.length > 0;
}

function elapsedLabel(fromIso: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(fromIso)) / 1000));
  if (Number.isNaN(seconds)) return "";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` : `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function appendSubagentCard(
  out: Line[],
  actions: ThreadFeedActionRow[],
  overlays: FeedImageOverlay[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
): void {
  const { styles, frame, columns } = input;
  const item = itemOf(activity);
  const notification = item.type === "notification";
  const outcome = notification ? String(item.outcome ?? "") : "";
  const rawStatus = notification ? outcome : String(item.status ?? "");
  const failed = notification ? outcome === "failed" : rawStatus === "failed";
  const stopped = notification
    ? outcome === "cancelled" || outcome === "interrupted"
    : rawStatus === "cancelled" || rawStatus === "interrupted";
  const idle = !notification && rawStatus === "idle";
  const updated = notification && (outcome === "updated" || outcome === "unknown");
  const active = !notification && (activity.live === true || rawStatus === "running" || rawStatus === "waiting" || rawStatus === "pending");
  const sourceChildThreadId = stringField(item, "childThreadId") ?? stringField(item.source, "childThreadId");
  const knownSubagents = [
    ...((input.projection.turnSubagents?.subagents ?? []) as unknown as readonly Record<string, unknown>[]),
    ...((input.state.activeThreadProjection?.subagents ?? []) as unknown as readonly Record<string, unknown>[]),
  ];
  const taskIds = objectField(item.source, "taskIds");
  const matched =
    findSubagent(knownSubagents, {
      childThreadId: sourceChildThreadId,
      subagentId: stringField(item, "subagentId") ?? (notification ? undefined : stringField(item, "id")),
    }) ??
    (Array.isArray(taskIds)
      ? knownSubagents.find((subagent) => typeof subagent.id === "string" && taskIds.includes(subagent.id))
      : undefined);
  const matchedTitle = stringField(matched, "title");
  const title = T3State.SubagentDisplayState.formatSubagentDisplayTitle(
    cleanSubagentTitle(
      matchedTitle ??
        (activity.summary || stringField(item, "title") || stringField(item, "prompt")?.split("\n", 1)[0] || stringField(item, "summary") || "Subagent"),
    ),
  );
  const result = singleLinePreview(stringField(item, "result") ?? (notification ? stringField(item, "detail") : undefined));
  const progress = singleLinePreview(stringField(item, "progress"));
  const preview = active ? progress || result : result || progress;
  const childThreadId = sourceChildThreadId ?? stringField(matched, "childThreadId");

  const statusText = active
    ? "Working"
    : failed
      ? "Failed"
      : stopped
        ? "Stopped"
        : idle
          ? "Idle · resumable"
          : updated
            ? "Updated"
            : "Finished";
  const statusStyle = active ? styles.status.working : failed ? styles.status.error : styles.muted;
  const timeText = active
    ? elapsedLabel(activity.createdAt)
    : T3Shared.MessageTimestamp.formatMessageTimestamp(activity.createdAt);
  const rightParts = [
    ...(active ? [`${statusGlyph("working", frame)} `] : []),
    statusText,
    ...(timeText ? [`  ${timeText}`] : []),
    ...(childThreadId ? ["  >"] : []),
  ];
  const right = rightParts.join("");
  const rightWidth = widthOf(right);

  const avatarStatus = updated
    ? undefined
    : failed
      ? "failed"
      : stopped || idle
        ? "canceled"
        : active
          ? "running"
          : subagentAvatarStatus(rawStatus === "" ? "completed" : rawStatus);
  const provider =
    stringField(matched, "driver") ??
    stringField(matched, "providerInstanceId") ??
    stringField(item, "driver") ??
    stringField(item, "providerInstanceId") ??
    title;
  const row = out.length;
  const lead: Line = frame.graphics === true
    ? [{ text: "     ", style: 0 }]
    : [
        { text: "  ", style: 0 },
        {
          text: updated ? uiIcons().thread : "●",
          style: updated
            ? styles.muted
            : failed
              ? styles.status.error
              : active
                ? styles.status.working
                : stopped || idle
                  ? styles.muted
                  : styles.status.settled,
        },
        { text: updated ? " " : ` ${uiIcons().thread} `, style: styles.muted },
      ];
  const leadWidth = lead.reduce((sum, span) => sum + widthOf(span.text), 0);
  if (frame.graphics === true) {
    overlays.push({
      line: row,
      column: 2,
      columns: 2,
      rows: 1,
      source: avatarStatus === undefined ? { kind: "avatar", provider } : { kind: "avatar", provider, status: avatarStatus },
    });
  }
  const titleRoom = Math.max(4, columns - leadWidth - rightWidth - 2);
  const shownTitle = truncate(title, titleRoom);
  const gap = Math.max(1, columns - leadWidth - widthOf(shownTitle) - rightWidth - 1);
  out.push([
    ...lead,
    { text: shownTitle, style: frame.styles.style({ bold: true }) },
    { text: " ".repeat(gap), style: 0 },
    { text: right, style: statusStyle },
  ]);
  const detail = preview || (active ? "Working…" : "");
  out.push([
    { text: " ".repeat(leadWidth), style: 0 },
    { text: truncate(detail || statusText, Math.max(4, columns - leadWidth - 1)), style: failed ? styles.status.error : styles.muted },
  ]);
  if (childThreadId) recordAction(actions, out, row, { kind: "open-child-thread", threadId: childThreadId as ThreadId });
  if (active) {
    const start = out.length;
    const stopId = stringField(item, "subagentId") ?? stringField(item, "id") ?? item.id;
    out.push(line(`${" ".repeat(leadWidth)}[Stop]`, styles.status.error));
    recordAction(actions, out, start, { kind: "stop-subagent", itemId: stopId as TurnItemId });
  }
}

function appendFailureBanner(out: Line[], input: BuildThreadFeedLinesInput, activity: FeedActivity): void {
  const failure = objectField(itemOf(activity), "failure");
  const message = stringField(failure, "message") ?? activity.detail ?? activity.summary;
  const usage = objectField(failure, "class") === "usage_limit";
  out.push(line(`  ${usage ? "⚠ Usage limit reached" : "✗ Runtime error"}`, usage ? input.styles.approval : input.styles.status.error));
  if (message) appendPlain(out, message, Math.max(4, input.columns - 4), input.styles.muted, "  │ ");
}

function appendActivity(
  out: Line[],
  actions: ThreadFeedActionRow[],
  overlays: FeedImageOverlay[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
): void {
  const kind = activityKind(activity);
  if (kind === "proposed_plan") {
    appendPlanCard(out, actions, input, activity);
    return;
  }
  if (isSubagentLike(activity)) {
    appendSubagentCard(out, actions, overlays, input, activity);
    return;
  }
  if (kind === "runtime.error" || activity.lifecycleStatus === "failed") {
    appendFailureBanner(out, input, activity);
    if (!activity.detail) return;
  }

  const active = activity.live === true || activity.lifecycleStatus === "inProgress";
  const icon = active ? statusGlyph("working", input.frame) : activity.lifecycleStatus === "failed" ? "✗" : "✓";
  const iconStyle = active ? input.styles.status.working : activity.lifecycleStatus === "failed" ? input.styles.status.error : input.styles.status.settled;
  const label = truncate(activity.summary || activity.workEntry.label || kind, Math.max(4, input.columns - 10));
  out.push(spans(["  ", 0], [icon, iconStyle], [` ${workLogIconGlyph(activity.icon)}`, input.styles.toolKind], [` ${label}`, input.styles.toolTitle]));
  const detail = activity.detail && activity.detail !== activity.summary ? activity.detail : "";
  if (detail) appendPlain(out, detail, Math.max(4, input.columns - 6), input.styles.toolDetail, "  │ ");
  out.push(...commandOutputLines(input, activity));
}

function appendActivityGroup(
  out: Line[],
  actions: ThreadFeedActionRow[],
  overlays: FeedImageOverlay[],
  input: BuildThreadFeedLinesInput,
  entry: Extract<FeedEntry, { type: "activity-group" }>,
): void {
  const compaction = threadFeedUpstream.isContextCompactionActivityGroup(entry);
  const handoff = threadFeedUpstream.isContextHandoffActivityGroup(entry);
  if (compaction || handoff) {
    const labels = input.projection.compactionLabels.get(entry.id);
    const first = entry.activities[0];
    const running = first?.live === true || first?.lifecycleStatus === "inProgress";
    const label = compaction
      ? running
        ? (labels?.compacting ?? "Compacting…")
        : (labels?.title ?? first?.summary ?? "Context compacted")
      : (first?.summary ?? "Context handoff");
    out.push(spans(["── ", input.styles.muted], [label, input.styles.muted], [" ──", input.styles.muted]));
    out.push([]);
    return;
  }
  for (const activity of entry.activities) appendActivity(out, actions, overlays, input, activity);
  out.push([]);
}

function appendHtmlRender(out: Line[], actions: ThreadFeedActionRow[], input: BuildThreadFeedLinesInput, entry: Extract<FeedEntry, { type: "html-render" }>): void {
  const render = entry.render as unknown as Record<string, unknown>;
  const title = stringField(render, "title") ?? stringField(render, "label") ?? stringField(render, "path") ?? "HTML render";
  const summary = stringField(render, "summary") ?? stringField(render, "description") ?? "";
  const url = stringField(render, "url") ?? stringField(render, "href") ?? stringField(render, "path") ?? "";
  out.push(spans(["▦ ", input.styles.toolKind], [truncate(title, Math.max(4, input.columns - 4)), input.styles.toolTitle]));
  if (summary) appendPlain(out, summary, Math.max(4, input.columns - 4), input.styles.muted);
  const copyText = stringField(render, "html") ?? url;
  if (copyText) {
    const start = out.length;
    out.push(line("  [copy]", input.styles.accent));
    recordAction(actions, out, start, { kind: "copy-text", text: copyText, label: "HTML render" });
  }
  if (url) {
    const start = out.length;
    out.push(line("  [open]", input.styles.accent));
    recordAction(actions, out, start, { kind: "open-url", url });
  }
  out.push([]);
}

function appendMcpApp(out: Line[], actions: ThreadFeedActionRow[], input: BuildThreadFeedLinesInput, entry: Extract<FeedEntry, { type: "mcp-app" }>): void {
  const app = entry.app as unknown as Record<string, unknown>;
  const title = stringField(app, "title") ?? stringField(app, "name") ?? "MCP app";
  const summary = stringField(app, "description") ?? stringField(app, "summary") ?? `revision ${entry.revision}`;
  out.push(spans(["◈ ", input.styles.toolKind], [truncate(title, Math.max(4, input.columns - 4)), input.styles.toolTitle]));
  if (summary) appendPlain(out, summary, Math.max(4, input.columns - 4), input.styles.muted);
  const copy = JSON.stringify({ itemId: entry.itemId, revision: entry.revision });
  const start = out.length;
  out.push(line("  [copy app reference]", input.styles.accent));
  recordAction(actions, out, start, { kind: "copy-text", text: copy, label: "MCP app reference" });
  out.push([]);
}

function appendViewedImages(
  out: Line[],
  overlays: FeedImageOverlay[],
  input: BuildThreadFeedLinesInput,
  entry: Extract<FeedEntry, { type: "viewed-images" }>,
): void {
  const cwd = workspaceCwdForState(input.state);
  for (const image of entry.images) {
    const pending = objectField(image, "pending") === true;
    const path = stringField(image, "path") ?? String(objectField(image, "path") ?? "image");
    out.push(spans(["◉ ", input.styles.toolKind], [pending ? "viewing image… " : "viewed image ", input.styles.muted], [truncate(path, Math.max(4, input.columns - 18)), input.styles.toolTitle]));
    const local = input.frame.graphics === true && !pending ? resolveLocalImage(path, cwd) : null;
    if (local === null) continue;
    const columns = Math.min(local.columns, Math.max(1, input.columns - 2));
    overlays.push({ line: out.length, column: 2, columns, rows: local.rows, source: { kind: "image", path: local.path } });
    for (let row = 0; row < local.rows; row += 1) out.push([{ text: " ".repeat(columns + 2), style: 0 }]);
  }
  out.push([]);
}

/** What an empty thread says; it never claims a connection the app does not have. */
export function emptyThreadNoticeLines(state: TuiAppState, styles: T3Styles): Line[] {
  const { phase, errorMessage } = state.connection;
  if (phase === "connected") return [line("◆ Ask anything in the composer below.", styles.muted)];
  const status = phase === "error" || phase === "disconnected" ? "Not connected to T3 Code" : `${phase[0]?.toUpperCase()}${phase.slice(1)} to T3 Code…`;
  return [
    line(`◇ ${status}`, phase === "error" ? styles.status.error : styles.muted),
    ...(errorMessage ? [line(`  ${errorMessage}`, styles.muted)] : []),
  ];
}

export function buildThreadFeedLines(input: BuildThreadFeedLinesInput): ThreadFeedLines {
  const out: Line[] = [];
  const actions: ThreadFeedActionRow[] = [];
  const overlays: FeedImageOverlay[] = [];
  const markdownContext = assistantMarkdownContext(input);
  for (const entry of input.projection.entries) {
    switch (entry.type) {
      case "message":
        appendMessage(out, actions, input, markdownContext, entry);
        break;
      case "sent-message":
        appendSentMessage(out, input, entry);
        break;
      case "thinking":
        appendThinking(out, input, entry);
        break;
      case "work-toggle":
        appendWorkToggle(out, actions, input, entry);
        break;
      case "run-fold":
        appendRunFold(out, actions, input, entry);
        break;
      case "activity-group":
        appendActivityGroup(out, actions, overlays, input, entry);
        break;
      case "html-render":
        appendHtmlRender(out, actions, input, entry);
        break;
      case "mcp-app":
        appendMcpApp(out, actions, input, entry);
        break;
      case "viewed-images":
        appendViewedImages(out, overlays, input, entry);
        break;
      default:
        out.push(line(`● ${String((entry as { type?: string }).type ?? "feed entry")}`, input.styles.muted));
        out.push([]);
        break;
    }
  }
  while (out.length && (out[out.length - 1]?.length ?? 0) === 0) out.pop();
  return {
    lines: out.length ? out : emptyThreadNoticeLines(input.state, input.styles),
    actionRows: actions,
    imageOverlays: overlays,
  };
}
