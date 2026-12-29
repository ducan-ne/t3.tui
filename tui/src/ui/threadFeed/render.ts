import type { Frame, Line } from "tui";
import { truncate, widthOf, wrap } from "tui";

import {
  resolveThreadFeedCommandOutput,
  threadFeedRunWorkFailed,
  threadFeedUpstream,
  type ThreadFeedProjection,
} from "../../state/feedProjection.ts";
import { collectProviderSkillsAndCommands } from "../../state/providerSkills.ts";
import {
  buildNewThreadLink,
  PROMPT_LINK_MAX_PROMPT_LENGTH,
  sanitizeLinkedPrompt,
} from "@t3tools/shared/promptLinks";

import { T3Features, T3Shared, T3State, T3WorkLog, type EnvironmentId, type ThreadId, type TurnItemId } from "../../t3-bridge/index.ts";
import { resolveLocalImage, subagentAvatarStatus } from "../graphics/fileIcons.ts";
import { uiIcons } from "../icons.ts";
import type { T3Styles } from "../theme.ts";
import { statusGlyph } from "../theme.ts";
import {
  appendBackgroundSetupChip,
  appendWorktreeSetupCard,
  isBackgroundSetupChipOpen,
  isWorktreeSetupDetailsOpen,
} from "../worktreeSetupCard.ts";
import { appendFeedbackRequestCard } from "../feedbackRequestCard.ts";
import { appendMcpSignInAction, appendMcpSignInCard } from "../mcpSignInCard.ts";
import type {
  RenderMarkdownLineOptions,
  ResolvedThreadLinkMetadata,
  T3AppRenderOptions,
  TuiAppActions,
  TuiAppState,
} from "../types.ts";
import { appendHistoryGap, historyGapsByEntry } from "./historyGap.ts";
import type { FeedImageOverlay, FeedMessageSpan, ThreadFeedAction, ThreadFeedActionRow, ThreadFeedLines } from "./types.ts";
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
  /**
   * Rows already rendered per entry. Valid only while every input the entries share stays the same (width, theme,
   * expansion, copy flashes, thread links, ...): the caller replaces it when one of those changes.
   */
  readonly entryCache?: ThreadFeedEntryCache | undefined;
}

/** One entry's rows; action rows and image overlays count lines from the entry's first row. */
interface EntryLines {
  readonly lines: readonly Line[];
  readonly actions: readonly ThreadFeedActionRow[];
  readonly overlays: readonly FeedImageOverlay[];
}

export type ThreadFeedEntryCache = WeakMap<FeedEntry, { readonly signature: string; readonly value: EntryLines }>;

export function createThreadFeedEntryCache(): ThreadFeedEntryCache {
  return new WeakMap();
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

/** A user block: markdown rows behind a one-cell accent bar, with no role header. */
function userBlockLines(source: readonly Line[], styles: T3Styles): Line[] {
  return source.map((row) => [{ text: "▌ ", style: styles.userRole }, ...row]);
}

const USER_MESSAGE_COLLAPSE_ROWS = 12;
const PLAN_COLLAPSE_ROWS = 20;

type TimestampFormat = "locale" | "12-hour" | "24-hour";

function calendarDayIndex(date: Date): number {
  return Math.floor((date.getTime() - date.getTimezoneOffset() * 60_000) / 86_400_000);
}

/** Time only for today, `yesterday at <time>` for yesterday, `<m/d> <time>` for older messages. Mirrors web `formatDayAwareTimestamp`. */
export function formatDayAwareTimestamp(
  iso: string | undefined,
  timestampFormat: TimestampFormat = "locale",
  nowMs: number = Date.now(),
): string {
  if (iso === undefined) return "";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  const date = new Date(parsed);
  const time = timeFormatter(timestampFormat).format(date);
  const now = new Date(nowMs);
  const dayDiff = calendarDayIndex(now) - calendarDayIndex(date);
  if (dayDiff <= 0) return time;
  if (dayDiff === 1) return `yesterday at ${time}`;
  const day = dayFormatter(now.getFullYear() === date.getFullYear()).format(date);
  return `${day} ${time}`;
}

// Building an `Intl.DateTimeFormat` costs far more than formatting with one, and a feed formats one per message.
const timeFormatters = new Map<TimestampFormat, Intl.DateTimeFormat>();
const dayFormatters = new Map<boolean, Intl.DateTimeFormat>();

function timeFormatter(timestampFormat: TimestampFormat): Intl.DateTimeFormat {
  let formatter = timeFormatters.get(timestampFormat);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(undefined, {
      hour: "numeric",
      minute: "2-digit",
      ...(timestampFormat === "locale" ? {} : { hour12: timestampFormat === "12-hour" }),
    });
    timeFormatters.set(timestampFormat, formatter);
  }
  return formatter;
}

function dayFormatter(sameYear: boolean): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(sameYear);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(undefined, {
      month: "numeric",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    });
    dayFormatters.set(sameYear, formatter);
  }
  return formatter;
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

function workspaceRootForState(state: TuiAppState): string | undefined {
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  return state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId))?.workspaceRoot ?? undefined;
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
  readonly linkHost: Pick<RenderMarkdownLineOptions, "homeDirectory" | "windowsDrivePaths" | "appOrigins">;
  readonly messageActions: MessageActionContext;
  /** Steers grouped under an earlier steer, which already carries the label (web's `continuesSteer`). */
  readonly continuedSteers: ReadonlySet<string>;
}

function continuedSteersOf(entries: ThreadFeedProjection["entries"]): ReadonlySet<string> {
  const continued = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const previous = entries[index - 1];
    if (entry.type !== "message" || previous?.type !== "message") continue;
    const grouping = T3WorkLog.UserMessagePresentation.resolveUserMessageGrouping(entry.message as never, previous.message as never, undefined);
    if (grouping.continuesSteer) continued.add(String(entry.message.id));
  }
  return continued;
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

/** What the thread's server says about its machine and address, which decides where links lead. */
function markdownLinkHost(state: TuiAppState): AssistantMarkdownContext["linkHost"] {
  const config = state.serverConfig;
  const origin = state.connection.serverOrigin;
  const drivePaths = config?.environment?.capabilities.windowsDrivePaths;
  return {
    ...(config?.homeDirectory === undefined ? {} : { homeDirectory: config.homeDirectory }),
    ...(drivePaths === undefined ? {} : { windowsDrivePaths: drivePaths }),
    ...(origin === undefined ? {} : { appOrigins: [origin] }),
  };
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

export function threadLinkVersionOf(state: TuiAppState): string {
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
  // Web's `hasThreadStartCheckpoint`: with history still to load, only a fork's marker shows the local runs start here.
  const threadStartAvailable =
    revertProjection !== null &&
    findRevertCheckpoint(revertProjection, 0) !== undefined &&
    (state.hasEarlierHistory !== true ||
      (state.activeThreadProjection?.visibleTurnItems ?? []).some(
        (row) => row.visibility === "synthetic" && row.item.type === "fork" && row.item.targetThreadId === state.activeThreadProjection?.thread.id,
      ));
  const unsettledRunId =
    projection.activeWorkStartedAt !== null && projection.latestRun !== null ? String(projection.latestRun.runId) : null;
  const targetByRunId = new Map<string, number | undefined>();
  const targets = new Map<string, RevertTarget>();
  const historyGaps = state.historyGaps ?? [];
  let nextGap = 0;
  let previousRunId: string | null = null;
  for (const entry of projection.feed) {
    if (entry.type !== "message") continue;
    const { message } = entry;
    if ((message as { visibility?: string }).visibility === "inherited") continue;
    // The run before the first one past a gap is among the skipped rows.
    const ordinal = message.projectedItem?.item.ordinal;
    if (ordinal !== undefined && nextGap < historyGaps.length && ordinal >= historyGaps[nextGap]!.ordinal) {
      while (nextGap < historyGaps.length && ordinal >= historyGaps[nextGap]!.ordinal) nextGap += 1;
      previousRunId = null;
      targetByRunId.clear();
    }
    if (message.runId === null || message.runId === undefined) continue;
    const runId = String(message.runId);
    if (!targetByRunId.has(runId)) {
      targetByRunId.set(
        runId,
        previousRunId === null ? (nextGap === 0 && threadStartAvailable ? 0 : undefined) : turnCountByRunId.get(previousRunId),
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
        activeProjectId: input.state.activeProjectId,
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
    continuedSteers: continuedSteersOf(input.projection.entries),
    linkHost: markdownLinkHost(input.state),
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

interface InlineRow {
  /** Non-clickable badges (`Steer`, `[interrupted]`) before the buttons. */
  readonly badges?: readonly string[];
  readonly actions: readonly InlineAction[];
  /** Muted trailing text, e.g. the day-aware timestamp. */
  readonly trailing?: string;
}

/** One muted row of clickable `[Label]` targets under a message; each records its own column range. */
function appendInlineActions(
  out: Line[],
  actions: ThreadFeedActionRow[],
  styles: T3Styles,
  inline: readonly InlineAction[] | InlineRow,
): void {
  const row: InlineRow = Array.isArray(inline) ? { actions: inline } : (inline as InlineRow);
  const badges = row.badges ?? [];
  if (row.actions.length === 0 && badges.length === 0 && !row.trailing) return;
  const rowIndex = out.length;
  const parts: Line = [{ text: "  ", style: 0 }];
  let column = 2;
  const gap = () => {
    if (column > 2) {
      parts.push({ text: "  ", style: 0 });
      column += 2;
    }
  };
  for (const badge of badges) {
    gap();
    parts.push({ text: badge, style: styles.accent });
    column += widthOf(badge);
  }
  for (const item of row.actions) {
    gap();
    const width = widthOf(item.label);
    parts.push({ text: item.label, style: styles.muted });
    actions.push({ action: item.action, start: rowIndex, rows: 1, column, columns: width });
    column += width;
  }
  if (row.trailing) {
    gap();
    parts.push({ text: `· ${row.trailing}`, style: styles.muted });
  }
  out.push(parts);
}

function copyLabel(frame: Frame, key: string): string {
  const icons = uiIcons();
  return isMessageCopied(frame, key) ? `[${icons.check}]` : `[${icons.copy}]`;
}

type FeedMessage = Extract<FeedEntry, { readonly type: "message" }>["message"];

function messageItemStatus(message: FeedMessage): string | undefined {
  const status = (message.projectedItem?.item as { readonly status?: unknown } | undefined)?.status;
  return typeof status === "string" ? status : undefined;
}

function timestampFor(input: BuildThreadFeedLinesInput, createdAt: string | undefined): string {
  return formatDayAwareTimestamp(createdAt, input.state.clientSettings?.timestampFormat);
}

function markdownRows(
  input: BuildThreadFeedLinesInput,
  markdownContext: AssistantMarkdownContext,
  message: FeedMessage,
  text: string,
  width: number,
): Line[] {
  const { frame, options, renderMarkdown } = input;
  const { cwd, skills, detailsOpenState, resolveThreadLink, threadLinkVersion } = markdownContext;
  return renderMarkdown(text, width, frame, options.highlighter, options.renderMarkdownLines, {
    streaming: message.streaming,
    graphics: frame.graphics === true,
    messageId: String(message.id),
    copyScope: String(message.id),
    detailsOpenState,
    resolveThreadLink,
    threadLinkVersion,
    ...markdownContext.linkHost,
    ...(cwd === undefined ? {} : { workspaceCwd: cwd }),
    ...(skills.length === 0 ? {} : { skills }),
  });
}

/** A one-line, collapsible stand-in for a prompt nobody typed: automation runs, agent and server messages. */
function appendFoldedMessage(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  disclosureId: string,
  label: string,
  body: string,
): void {
  const expanded = input.projection.expansion.expandedDisclosureIds.has(disclosureId);
  const summary = singleLinePreview(body.trim().split(/\r?\n/, 1)[0]);
  const start = out.length;
  const head = ` ${expanded ? "▾" : "▸"} ${label}`;
  out.push(
    spans(
      [head, input.styles.accent],
      [summary ? ` · ${truncate(summary, Math.max(4, input.columns - widthOf(head) - 5))}` : "", input.styles.muted],
    ),
  );
  recordAction(actions, out, start, { kind: "toggle-disclosure", disclosureId });
  if (expanded) appendPlain(out, body, Math.max(4, input.columns - 4), input.styles.text, "  │ ");
}

/** Web's `UserMessageDeliveryMarker`: what became of a steer, or of a message that never went out. */
function deliveryLabel(markdownContext: AssistantMarkdownContext, message: FeedMessage): string | null {
  const delivery = T3WorkLog.UserMessagePresentation.resolveUserMessageDelivery({
    intent: message.inputIntent,
    status: messageItemStatus(message) as never,
    continuesSteer: markdownContext.continuedSteers.has(String(message.id)),
  });
  if (delivery === null) return null;
  const problem = delivery.state === "failed" ? "Not sent" : delivery.state === "cancelled" ? "Cancelled" : null;
  const steer = delivery.isSteer ? (delivery.state === "unread" ? "Steer · waiting to be read" : "Steer") : null;
  return [steer, problem].filter((part) => part !== null).join(" · ");
}

/**
 * The display copy of a sent message, as web draws it: a saved key's file reference reads as a secret chip, and
 * quoted file passages follow the words. The prompt itself, and what Copy takes, keep their text.
 */
function userDisplayText(message: FeedMessage, text: string): string {
  const { text: words, quotes } = T3WorkLog.UserMessagePresentation.splitUserMessageFileQuotes(text, message.context?.records);
  const references = T3Shared.ComposerContextReferences.collectComposerContextReferences(text);
  const quoted = quotes.map(({ start }) => {
    const reference = references.find((candidate) => candidate.start === start);
    return reference === undefined ? "" : text.slice(reference.start, reference.end);
  });
  return [T3Features.SecretRequest.linkPastedSecretReferences(words).text, ...quoted].filter((part) => part.trim()).join("\n\n");
}

function appendMessage(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  markdownContext: AssistantMarkdownContext,
  entry: Extract<FeedEntry, { readonly type: "message" }>,
): void {
  const { styles } = input;
  const message = entry.message;
  const messageId = String(message.id);
  const width = Math.max(4, input.columns - 2);
  const timestamp = timestampFor(input, message.createdAt ?? entry.createdAt);
  const status = messageItemStatus(message);
  const badges: string[] = [];

  if (message.role === "user") {
    const presentation = T3WorkLog.UserMessagePresentation.resolveUserMessagePresentation(message as never);
    if (presentation.attribution === "automation" || presentation.attribution === "agent" || presentation.attribution === "t3code") {
      const label =
        presentation.attribution === "automation" ? "Automation" : presentation.attribution === "t3code" ? "T3 Code" : "Agent message";
      appendFoldedMessage(out, actions, input, `automation:${messageId}`, label, presentation.text);
      const delivered = deliveryLabel(markdownContext, message);
      if (delivered !== null) appendInlineActions(out, actions, styles, { badges: [delivered], actions: [] });
      out.push([]);
      return;
    }
    const rows = markdownRows(input, markdownContext, message, userDisplayText(message, presentation.text), Math.max(4, width - 2));
    const expanded = input.projection.expansion.expandedUserMessageIds.has(messageId);
    const tall = rows.length > USER_MESSAGE_COLLAPSE_ROWS;
    out.push(...userBlockLines(tall && !expanded ? rows.slice(0, USER_MESSAGE_COLLAPSE_ROWS) : rows, styles));
    if (tall) {
      appendInlineActions(out, actions, styles, [
        {
          label: expanded ? "[Show less]" : "[Show full message]",
          action: { kind: "toggle-user-message", messageId },
        },
      ]);
    }
    const delivered = deliveryLabel(markdownContext, message);
    if (delivered !== null) badges.push(delivered);
  } else if (message.role === "assistant") {
    const settledEmpty = !message.streaming && message.text.trim() === "" && status !== "running" && status !== "pending" && status !== "waiting";
    const rows = indented(markdownRows(input, markdownContext, message, message.text, width));
    if (message.streaming) {
      if (rows.length === 0) rows.push([{ text: "  ", style: 0 }]);
      const last = rows[rows.length - 1] ?? [];
      rows[rows.length - 1] = [...last, { text: " ▌", style: styles.assistantRole }];
    }
    if (settledEmpty) rows.push(line("  (empty response)", styles.muted));
    out.push(...rows);
    if (status === "interrupted") badges.push("[interrupted]");
  }
  const attachments = attachmentCount(message.attachments);
  if (attachments) {
    out.push(line(`  [${attachments} attachment${attachments === 1 ? "" : "s"}]`, styles.muted));
  }
  const inline = messageInlineActions(input.frame, message, markdownContext.messageActions);
  const showMeta = !(message.role === "assistant" && message.streaming);
  appendInlineActions(out, actions, styles, {
    badges,
    actions: inline,
    ...(showMeta && timestamp ? { trailing: timestamp } : {}),
  });
  out.push([]);
}

function messageInlineActions(
  frame: Frame,
  message: FeedMessage,
  context: MessageActionContext,
): InlineAction[] {
  const messageId = String(message.id);
  if (!message.text.trim()) return [];
  if (message.role === "user") {
    const revert = context.revertTargets.get(messageId);
    const link = promptLinkFor(message.text);
    const icons = uiIcons();
    return [
      { label: copyLabel(frame, `copy:${messageId}`), action: { kind: "copy-message", text: message.text, messageId } },
      ...(revert !== undefined && context.canEdit
        ? [
            {
              label: `[${icons.edit}]`,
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
              label: isMessageCopied(frame, `link:${messageId}`) ? `[${icons.check}]` : `[${icons.link}]`,
              action: { kind: "copy-prompt-link", text: link, messageId },
            } satisfies InlineAction,
          ]),
    ];
  }
  if (message.role !== "assistant" || message.streaming) return [];
  const runId = message.runId === null || message.runId === undefined ? undefined : String(message.runId);
  const icons = uiIcons();
  return [
    { label: copyLabel(frame, `copy:${messageId}`), action: { kind: "copy-message", text: message.text, messageId } },
    ...(runId !== undefined && context.canFork
      ? [{ label: `[${icons.fork}]`, action: { kind: "fork-from-response", runId, messageId } } satisfies InlineAction]
      : []),
    ...(context.canReply
      ? [{ label: `[${icons.reply}]`, action: { kind: "reply-to-response", messageId, text: message.text } } satisfies InlineAction]
      : []),
  ];
}

/** Text an agent sent out of band: folded to one line, never a user bubble. */
function appendSentMessage(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  entry: Extract<FeedEntry, { type: "sent-message" }>,
): void {
  appendFoldedMessage(out, actions, input, `automation:${entry.id}`, "Sent message", entry.text);
  const attachments = attachmentCount(objectField(entry, "attachments"));
  if (attachments) out.push(line(`  [${attachments} attachment${attachments === 1 ? "" : "s"}]`, input.styles.muted));
  out.push([]);
}

/** The live working row: `Working for 1m 05s`, `Compacting for 12s` or `Setting up worktree…`. */
function workingRowLabel(input: BuildThreadFeedLinesInput, entry: Extract<FeedEntry, { type: "thinking" }>): string {
  const raw = entry.providerStartingLabel ?? entry.label ?? "";
  if (/worktree/i.test(raw)) return "Setting up worktree…";
  if (entry.providerStartingLabel) return entry.providerStartingLabel;
  const since = input.projection.activeWorkStartedAt ?? entry.createdAt;
  const elapsed = since ? elapsedLabel(since) : "";
  const verb = /compact/i.test(raw) ? "Compacting" : "Working";
  return elapsed ? `${verb} for ${elapsed}` : `${verb}…`;
}

function appendThinking(out: Line[], input: BuildThreadFeedLinesInput, entry: Extract<FeedEntry, { type: "thinking" }>): void {
  const label = entry.providerStartingLabel ?? entry.label ?? "Thinking";
  const live = entry.runId !== null && input.projection.latestRun?.runId === entry.runId && input.projection.activeWorkStartedAt !== null;
  const glyph = live ? statusGlyph("working", input.frame) : "✓";
  const style = live ? input.styles.status.working : input.styles.muted;
  out.push(spans([`${glyph} `, style], [live ? workingRowLabel(input, entry) : label.replace(/^Thinking/i, "Thought"), style]));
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
  const deferred = entry.deferredWorkItemIds;
  const failed = deferred !== undefined && threadFeedRunWorkFailed(input.state.activeThreadId ?? "__no-thread__", entry.runId);
  const label = truncate(failed ? `${entry.label} · Couldn't load work. Click to retry.` : entry.label, Math.max(4, input.columns - 8));
  const used = widthOf(label) + 5;
  out.push(
    spans(
      [`${label} `, input.styles.muted],
      [chevron, working ? input.styles.status.working : input.styles.accent],
      [` ${"─".repeat(Math.max(0, input.columns - used))}`, input.styles.paneBorder],
    ),
  );
  if (!working) {
    recordAction(actions, out, start, { kind: "toggle-run-fold", runId: entry.runId });
  }
  if (entry.expanded && deferred !== undefined && !failed) out.push(line("  Loading work history…", input.styles.muted));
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
    if (entry.type === "activity-group") parts.push(activityGroupCommandOutputSignature(state, entry));
  }
  return parts.join("|");
}

function activityGroupCommandOutputSignature(
  state: TuiAppState,
  entry: Extract<FeedEntry, { type: "activity-group" }>,
): string {
  const parts: string[] = [];
  for (const activity of entry.activities) {
    const output = commandOutputOf(state, activity);
    if (output) parts.push(`${activity.id}:${output.output.text.length}:${output.output.truncated ? 1 : 0}:${output.running ? 1 : 0}`);
  }
  return parts.join("|");
}

/** Whether any rendered row animates a spinner glyph, so cached lines must refresh with the spinner tick. */
export function threadFeedHasLiveSpinner(projection: ThreadFeedProjection): boolean {
  if (projection.activeWorkStartedAt !== null) return true;
  return projection.entries.some(entryHasLiveSpinner);
}

function activityIsLive(activity: FeedActivity): boolean {
  const status = itemOf(activity).status;
  return (
    activity.live === true ||
    activity.lifecycleStatus === "inProgress" ||
    status === "running" ||
    status === "waiting" ||
    status === "pending"
  );
}

function entryHasLiveSpinner(entry: FeedEntry): boolean {
  if (entry.type === "work-toggle") return entry.live;
  if (entry.type !== "activity-group") return false;
  return entry.activities.some(activityIsLive);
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

/** The plan's first markdown heading, without markup. */
function planTitle(markdown: string): string | undefined {
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(markdown)?.[1];
  const title = heading?.replace(/[*_`]/g, "").trim();
  return title ? title : undefined;
}

function appendPlanCard(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
): void {
  const item = itemOf(activity);
  const markdown = typeof item.markdown === "string" ? item.markdown : activity.detail ?? "";
  const title = planTitle(markdown);
  const disclosureId = `plan:${activity.id}`;
  const expanded = input.projection.expansion.expandedDisclosureIds.has(disclosureId);
  const header = title === undefined ? "▣ Plan ready" : `▣ Plan · ${truncate(title, Math.max(4, input.columns - 12))}`;
  out.push(spans([header, input.styles.approval], ...(item.streaming === true ? [[" · streaming", input.styles.status.working] as const] : [])));
  const buttons: InlineAction[] = [];
  if (markdown.trim()) {
    const rows = input.renderMarkdown(markdown, Math.max(4, input.columns - 4), input.frame, input.options.highlighter, input.options.renderMarkdownLines);
    const tall = rows.length > PLAN_COLLAPSE_ROWS;
    const shown = tall && !expanded ? rows.slice(0, PLAN_COLLAPSE_ROWS) : rows;
    out.push(...indented(shown, "  │ "));
    if (tall && !expanded) out.push(line(`  │ … ${rows.length - PLAN_COLLAPSE_ROWS} more lines`, input.styles.muted));
    if (tall) {
      buttons.push({
        label: expanded ? "[Collapse plan]" : "[Expand plan]",
        action: { kind: "toggle-disclosure", disclosureId },
      });
    }
    buttons.push({ label: "[Copy]", action: { kind: "copy-text", text: markdown, label: "Plan" } });
  }
  buttons.push({ label: "[Implement Plan]", action: { kind: "implement-plan", prompt: "Implement the plan" } });
  appendInlineActions(out, actions, input.styles, buttons);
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

/** What a child thread waits on this user for, which web names on the agent's row (`subagentRequest`). */
function childRequest(state: TuiAppState, childThreadId: string | undefined): "Needs approval" | "Needs input" | null {
  if (childThreadId === undefined) return null;
  const shell = state.rawThreadShells?.find((candidate) => String(candidate.id) === childThreadId);
  const request = shell === undefined ? null : T3State.ThreadsState.subagentRequest(shell.source as never);
  return request === null ? null : request === "approval" ? "Needs approval" : "Needs input";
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
  // Web's `NOTIFICATION_OUTCOME_STATUS`: these two outcomes report no status, so they draw no dot.
  const unreported = notification && (outcome === "updated" || outcome === "unknown");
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
  const attention = notification ? null : childRequest(input.state, childThreadId);

  const statusText = attention !== null
    ? attention
    : active
    ? "Working"
    : failed
      ? "Failed"
      : stopped
        ? "Stopped"
        : idle
          ? "Idle · resumable"
          : outcome === "updated"
            ? "Updated"
            : "Finished";
  const statusStyle = attention !== null ? styles.approval : active ? styles.status.working : failed ? styles.status.error : styles.muted;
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

  const avatarStatus = unreported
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
          text: unreported ? uiIcons().thread : "●",
          style: unreported
            ? styles.muted
            : failed
              ? styles.status.error
              : active
                ? styles.status.working
                : stopped || idle
                  ? styles.muted
                  : styles.status.settled,
        },
        { text: unreported ? " " : ` ${uiIcons().thread} `, style: styles.muted },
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
  const remoteLabel = stringField(item.remoteChild, "label") ?? stringField(matched?.remoteChild, "label");
  const detail = `${remoteLabel === undefined ? "" : `on ${remoteLabel}${preview ? " · " : ""}`}${preview || (active ? (remoteLabel === undefined ? "Working…" : "") : "")}`;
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

/** When a usage limit lifts, in the viewer's time, naming the zone as web does. */
function retryAfterLabel(resetAt: string, timestampFormat: TimestampFormat = "locale"): string {
  const date = new Date(resetAt);
  const time = timeFormatter(timestampFormat).format(date);
  const day = calendarDayIndex(date) === calendarDayIndex(new Date()) ? "" : `${dayFormatter(false).format(date)} `;
  return `${day}${time} (${new Intl.DateTimeFormat().resolvedOptions().timeZone})`;
}

/** Web's failed provider error row: its title, then the message; a usage limit says only when to retry. */
function appendProviderFailure(out: Line[], input: BuildThreadFeedLinesInput, activity: FeedActivity): void {
  const failure = objectField(itemOf(activity), "failure");
  const width = Math.max(4, input.columns - 4);
  if (objectField(failure, "class") === "usage_limit") {
    const resetAt = stringField(failure, "resetAt");
    const label = resetAt === undefined
      ? "Usage limit reached."
      : `Usage limit reached. Retry after ${retryAfterLabel(resetAt, input.state.clientSettings?.timestampFormat)}.`;
    appendPlain(out, `⚠ ${label}`, width, input.styles.approval);
    return;
  }
  appendPlain(out, `✗ ${activity.summary}`, width, input.styles.status.error);
  const message = stringField(failure, "message");
  if (message) appendPlain(out, message, width, input.styles.muted, "  │ ");
}

const INSPECTABLE_ITEMS = new Set(["command_execution", "file_change", "file_search", "web_search", "dynamic_tool", "reasoning"]);
const INSPECTOR_OUTPUT_ROWS = 12;
const COMMAND_COLLAPSE_ROWS = 4;
const INSPECTOR_LIST_ROWS = 8;

function isExpandable(activity: FeedActivity): boolean {
  return INSPECTABLE_ITEMS.has(activityKind(activity)) || activity.canExpand || Boolean(activity.detail && activity.detail !== activity.summary);
}

function compactJson(value: unknown, columns: number, rows: number, style: number): Line[] {
  if (value === undefined || value === null || value === "") return [];
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  if (!text) return [];
  const wrapped = plain(text, columns, style);
  const shown = wrapped.slice(0, rows);
  return wrapped.length > rows ? [...shown, line(`… ${wrapped.length - rows} more lines`, style)] : shown;
}

function inspectorRows(rows: readonly Line[], styles: T3Styles): Line[] {
  return rows.map((row) => [{ text: "  │ ", style: styles.toolBorder }, ...row]);
}

function boundedList(items: readonly string[], limit: number): string[] {
  return items.length > limit ? [...items.slice(0, limit), `… ${items.length - limit} more`] : [...items];
}

/** The inline `V2ItemInspector` summary under an expanded tool row. */
function appendInspector(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
): void {
  const { styles } = input;
  const item = itemOf(activity);
  const room = Math.max(4, input.columns - 6);
  const body: Line[] = [];
  const addLines = (rows: readonly string[], style: number) => {
    for (const row of rows) body.push(...plain(row, room, style));
  };
  const diffButton = () => {
    const start = out.length + body.length;
    body.push(line("[Open diff]", styles.accent));
    return start;
  };
  let diffRow: number | null = null;
  let savedOutput: { readonly row: number; readonly path: string } | null = null;
  let commandToggle: { readonly row: number; readonly disclosureId: string } | null = null;
  switch (item.type) {
    case "command_execution": {
      const command = stringField(item, "input");
      if (command) {
        // Web's `ShellCommandBlock`: a long command shows its first lines behind Show more.
        const rows = plain(`$ ${command.trim()}`, room, styles.toolSummary);
        const disclosureId = `command:${activity.id}`;
        const expanded = input.projection.expansion.expandedDisclosureIds.has(disclosureId);
        body.push(...(expanded ? rows : rows.slice(0, COMMAND_COLLAPSE_ROWS)));
        if (rows.length > COMMAND_COLLAPSE_ROWS) {
          commandToggle = { row: body.length, disclosureId };
          body.push(line(expanded ? "[Show less]" : "[Show more]", styles.accent));
        }
      }
      const live = commandOutputOf(input.state, activity);
      const outputText = live?.output.text || (typeof item.output === "string" ? item.output : "");
      if (outputText) {
        const rows = plain(outputText.replace(/\s+$/, ""), room, styles.toolDetail);
        if (live?.output.truncated || rows.length > INSPECTOR_OUTPUT_ROWS) {
          body.push(line(`… ${Math.max(0, rows.length - INSPECTOR_OUTPUT_ROWS)} earlier lines`, styles.muted));
        }
        body.push(...rows.slice(-INSPECTOR_OUTPUT_ROWS));
      } else if (live?.running) {
        body.push(line("output streaming…", styles.muted));
      } else if (item.outputOmitted === true) {
        body.push(line("output not loaded", styles.muted));
      }
      const savedPath = stringField(item, "savedOutputPath");
      if (savedPath !== undefined) {
        savedOutput = { row: body.length, path: savedPath };
        body.push(spans(["Output truncated  ", styles.muted], ["[Copy saved path]", styles.accent]));
      }
      const exitCode = typeof item.exitCode === "number" ? item.exitCode : undefined;
      if (exitCode !== undefined) {
        body.push(line(`exit ${exitCode}`, exitCode === 0 ? styles.status.settled : styles.status.error));
      } else if (live?.running || activity.live === true) {
        body.push(line("running…", styles.status.working));
      }
      break;
    }
    case "file_change": {
      const additions = typeof item.additions === "number" ? item.additions : 0;
      const deletions = typeof item.deletions === "number" ? item.deletions : 0;
      const changes = Array.isArray(item.changes) ? (item.changes as readonly Record<string, unknown>[]) : [];
      const files = changes.length > 0
        ? changes.map((change) => `${String(change.operation ?? "edit")} ${String(change.path ?? "")}`)
        : [String(item.fileName ?? "file")];
      addLines(boundedList(files, INSPECTOR_LIST_ROWS), styles.toolSummary);
      body.push(spans([`+${additions}`, styles.diffAddition], [" ", 0], [`-${deletions}`, styles.diffDeletion]));
      diffRow = diffButton();
      break;
    }
    case "file_search": {
      const pattern = stringField(item, "pattern");
      if (pattern) addLines([`pattern: ${pattern}`], styles.toolSummary);
      const results = Array.isArray(item.results) ? (item.results as readonly Record<string, unknown>[]) : [];
      addLines(
        boundedList(results.map((result) => `${String(result.fileName ?? "")}${typeof result.line === "number" ? `:${result.line}` : ""}`), INSPECTOR_LIST_ROWS),
        styles.toolDetail,
      );
      if (results.length === 0) addLines(["no matches"], styles.muted);
      break;
    }
    case "web_search": {
      const patterns = Array.isArray(item.patterns) ? (item.patterns as readonly unknown[]).map(String) : [];
      if (patterns.length > 0) addLines([`query: ${patterns.join(", ")}`], styles.toolSummary);
      const results = Array.isArray(item.results) ? (item.results as readonly Record<string, unknown>[]) : [];
      addLines(
        boundedList(results.map((result) => [result.title, result.url].filter((part) => typeof part === "string" && part).join(" — ")), INSPECTOR_LIST_ROWS),
        styles.toolDetail,
      );
      if (results.length === 0) addLines(["no results"], styles.muted);
      break;
    }
    case "dynamic_tool": {
      const name = stringField(item, "toolName");
      if (name) addLines([name], styles.toolSummary);
      const args = compactJson(item.input, room, 6, styles.toolDetail);
      if (args.length > 0) {
        body.push(line("args", styles.muted), ...args);
      }
      const output = compactJson(item.output, room, 6, styles.toolDetail);
      if (output.length > 0) {
        body.push(line("output", styles.muted), ...output);
      } else if (item.outputOmitted === true) {
        body.push(line("output not loaded", styles.muted));
      }
      break;
    }
    case "reasoning": {
      const reasoning = stringField(item, "text") ?? activity.detail ?? "";
      if (reasoning) {
        const rows = input.renderMarkdown(reasoning, room, input.frame, input.options.highlighter, input.options.renderMarkdownLines);
        body.push(...rows.slice(0, 30));
        if (rows.length > 30) body.push(line(`… ${rows.length - 30} more lines`, styles.muted));
      }
      break;
    }
    default: {
      const detail = activity.detail && activity.detail !== activity.summary ? activity.detail : "";
      if (detail) addLines([detail], styles.toolDetail);
    }
  }
  if (body.length === 0) body.push(line("no details", styles.muted));
  const first = out.length;
  out.push(...inspectorRows(body, styles));
  if (diffRow !== null) {
    const row = first + (diffRow - first);
    actions.push({ action: { kind: "open-diff" }, start: row, rows: 1, column: 4, columns: widthOf("[Open diff]") });
  }
  if (commandToggle !== null) {
    actions.push({
      action: { kind: "toggle-disclosure", disclosureId: commandToggle.disclosureId },
      start: first + commandToggle.row,
      rows: 1,
      column: 4,
      columns: widthOf("[Show more]"),
    });
  }
  if (savedOutput !== null) {
    actions.push({
      action: { kind: "copy-text", text: savedOutput.path, label: "Saved output path" },
      start: first + savedOutput.row,
      rows: 1,
      column: 4 + widthOf("Output truncated  "),
      columns: widthOf("[Copy saved path]"),
    });
  }
}

/** Last prompt the user typed before this point, for `[Retry]`. */
function lastUserPrompt(input: BuildThreadFeedLinesInput): string | undefined {
  for (const entry of input.projection.feed.toReversed()) {
    if (entry.type === "message" && entry.message.role === "user" && entry.message.text.trim()) return entry.message.text;
  }
  return undefined;
}

function threadTitleOf(state: TuiAppState, threadId: string | undefined): string | undefined {
  if (threadId === undefined) return undefined;
  return state.threads.find((thread) => thread.id === threadId)?.title ?? state.rawThreadShells?.find((shell) => String(shell.id) === threadId)?.title;
}

interface ThreadReference {
  readonly threadId: string;
  readonly environmentId?: string | undefined;
  readonly title?: string | null | undefined;
}

function activeEnvironmentId(state: TuiAppState): string | undefined {
  return state.threads.find((thread) => thread.id === state.activeThreadId)?.environmentId;
}

/** Web's `ThreadNameLink`: the thread's name, which opens it. A thread of a linked environment only shows its name. */
function appendThreadLink(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  reference: ThreadReference,
  lead = "↳ ",
): void {
  const title = threadTitleOf(input.state, reference.threadId) ?? (reference.title?.trim() || "Open thread");
  const label = `${lead}${truncate(title, Math.max(4, input.columns - 6 - widthOf(lead)))}`;
  if (reference.environmentId !== undefined && reference.environmentId !== activeEnvironmentId(input.state)) {
    out.push(line(`    ${label}`, input.styles.muted));
    return;
  }
  const row = out.length;
  out.push(line(`    ${label}`, input.styles.accent));
  actions.push({ action: { kind: "open-child-thread", threadId: reference.threadId as ThreadId }, start: row, rows: 1, column: 4, columns: widthOf(label) });
}

/** The agent that asked for the stop, when a person did not. */
function stoppedByOf(state: TuiAppState, runId: string | undefined): ThreadReference | undefined {
  if (runId === undefined) return undefined;
  for (const row of state.activeThreadProjection?.visibleTurnItems ?? []) {
    const item = row.item;
    if (item.type === "run_interrupt_request" && item.runId === runId && item.stoppedBy) return item.stoppedBy;
  }
  return undefined;
}

/** The threads a row names: what a notice is about, who answered, or what a tool call acted on. */
function appendRelatedThreads(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
): void {
  const item = activity.projectedItem.item;
  if (item.type === "notification") {
    for (const reference of item.threads ?? []) appendThreadLink(out, actions, input, reference);
  } else if (item.type === "user_input_request") {
    if (item.answeredBy) appendThreadLink(out, actions, input, item.answeredBy, "answered by ");
  } else {
    const environmentId = activeEnvironmentId(input.state);
    if (environmentId === undefined) return;
    const reference = T3WorkLog.ItemDetail.threadActionReference(item, environmentId as EnvironmentId);
    if (reference !== null) appendThreadLink(out, actions, input, reference);
  }
}

/** A one-row work log label; a finished command's notice keeps its outcome however long the command is. */
function workLabel(activity: FeedActivity, fallback: string, room: number): string {
  const label = activity.summary || activity.workEntry.label || fallback;
  const item = activity.projectedItem.item;
  const command = item.type === "notification" && item.summary === label ? T3Shared.ToolActivity.commandNotificationLabel(item) : undefined;
  return command === undefined ? truncate(label, room) : `${truncate(command.label, Math.max(4, room - widthOf(command.suffix)))}${command.suffix}`;
}

/** V2 lifecycle items read as a labelled row with an optional button instead of a tool call. */
function appendLifecycleEvent(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: BuildThreadFeedLinesInput,
  activity: FeedActivity,
  kind: string,
): boolean {
  const { styles } = input;
  const item = itemOf(activity);
  const button = (label: string, action: ThreadFeedAction | null) => (action === null ? [] : [{ label, action } satisfies InlineAction]);
  switch (kind) {
    case "run_interrupt_result": {
      const reason = T3State.ContractLabels.runStopReasonLabel(stringField(item, "message") ?? "");
      appendPlain(out, reason ? `■ Run interrupted ${reason}` : "■ Run interrupted", Math.max(4, input.columns - 2), styles.approval);
      const stoppedBy = stoppedByOf(input.state, stringField(item, "runId"));
      if (stoppedBy !== undefined) appendThreadLink(out, actions, input, stoppedBy);
      const prompt = lastUserPrompt(input);
      appendInlineActions(out, actions, styles, button("[Retry]", prompt === undefined ? null : { kind: "retry-prompt", prompt }));
      return true;
    }
    case "fork": {
      out.push(spans(["  ⑂ ", styles.toolKind], ["Forked from conversation", styles.muted]));
      const source = objectField(item, "source");
      const sourceThread = objectField(source, "type") === "run" ? stringField(source, "threadId") : undefined;
      appendInlineActions(out, actions, styles, button("[Open]", sourceThread === undefined ? null : { kind: "open-child-thread", threadId: sourceThread as ThreadId }));
      return true;
    }
    case "handoff":
      out.push(spans(["── ", styles.muted], ["Context handoff", styles.muted], [" ──", styles.muted]));
      return true;
    case "thread_created": {
      const target = stringField(item, "targetThreadId");
      const title = threadTitleOf(input.state, target) ?? stringField(item, "targetModel") ?? "new thread";
      out.push(spans(["  ✚ ", styles.toolKind], [`Created thread · ${truncate(title, Math.max(4, input.columns - 20))}`, styles.muted]));
      appendInlineActions(out, actions, styles, button("[Open chat]", target === undefined ? null : { kind: "open-child-thread", threadId: target as ThreadId }));
      return true;
    }
    default:
      return false;
  }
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
  if (appendLifecycleEvent(out, actions, input, activity, kind)) return;
  if (appendFeedbackRequestCard(out, actions, input, activity.projectedItem) || appendMcpSignInCard(out, actions, input, activity.projectedItem)) return;
  if (kind === "error" && itemOf(activity).status === "failed") {
    appendProviderFailure(out, input, activity);
    return;
  }

  const active = activity.live === true || activity.lifecycleStatus === "inProgress";
  const icon = active ? statusGlyph("working", input.frame) : activity.lifecycleStatus === "failed" ? "✗" : "✓";
  const iconStyle = active ? input.styles.status.working : activity.lifecycleStatus === "failed" ? input.styles.status.error : input.styles.status.settled;
  const label = workLabel(activity, kind, Math.max(4, input.columns - 12));
  const expandable = isExpandable(activity);
  const expanded = expandable && input.projection.expansion.expandedWorkEntryIds.has(activity.id);
  const start = out.length;
  out.push(
    spans(
      ["  ", 0],
      [expandable ? (expanded ? "▾ " : "▸ ") : "  ", input.styles.accent],
      [icon, iconStyle],
      [` ${workLogIconGlyph(activity.icon)}`, input.styles.toolKind],
      [` ${label}`, input.styles.toolTitle],
    ),
  );
  if (expandable) recordAction(actions, out, start, { kind: "toggle-work-entry", workEntryId: activity.id });
  appendRelatedThreads(out, actions, input, activity);
  appendMcpSignInAction(out, actions, input, activity.projectedItem);
  if (expanded) {
    appendInspector(out, actions, input, activity);
    return;
  }
  if (kind === "command_execution" && (active || commandOutputOf(input.state, activity)?.running === true)) {
    out.push(...commandOutputLines(input, activity));
  }
  if (!expandable) {
    const detail = activity.detail && activity.detail !== activity.summary ? activity.detail : "";
    if (detail) appendPlain(out, detail, Math.max(4, input.columns - 6), input.styles.toolDetail, "  │ ");
  }
}

/** Web's `INLINE_AGENT_LIMIT`: agents shown before `Show N more`. */
const INLINE_AGENT_LIMIT = 3;

/**
 * A batch of agents, as web lists them: those that failed, wait or need the user always show, then running ones
 * before settled ones up to the limit, each at its launch position.
 */
function appendSubagentRun(
  out: Line[],
  actions: ThreadFeedActionRow[],
  overlays: FeedImageOverlay[],
  input: BuildThreadFeedLinesInput,
  groupId: string,
  members: readonly FeedActivity[],
): void {
  const disclosureId = `agents:${groupId}:${members[0]?.id ?? ""}`;
  const expanded = input.projection.expansion.expandedDisclosureIds.has(disclosureId);
  const pinned: FeedActivity[] = [];
  const running: FeedActivity[] = [];
  const settled: FeedActivity[] = [];
  for (const member of members) {
    const item = itemOf(member);
    const status = String(item.status ?? "");
    if (item.type !== "subagent" || status === "failed" || status === "waiting" || childRequest(input.state, stringField(item, "childThreadId")) !== null) {
      pinned.push(member);
    } else {
      (member.live === true || status === "running" || status === "pending" ? running : settled).push(member);
    }
  }
  const routine = [...running, ...settled];
  const shown = new Set([...pinned, ...(expanded ? routine : routine.slice(0, INLINE_AGENT_LIMIT))]);
  for (const member of members) {
    if (shown.has(member)) appendSubagentCard(out, actions, overlays, input, member);
  }
  const more = routine.length - INLINE_AGENT_LIMIT;
  if (more <= 0) return;
  appendInlineActions(out, actions, input.styles, [
    { label: expanded ? "[Show less]" : `[Show ${more} more]`, action: { kind: "toggle-disclosure", disclosureId } },
  ]);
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
  const activities = entry.activities;
  for (let index = 0; index < activities.length; ) {
    const activity = activities[index]!;
    if (!isSubagentLike(activity)) {
      appendActivity(out, actions, overlays, input, activity);
      index += 1;
      continue;
    }
    let end = index;
    while (end < activities.length && isSubagentLike(activities[end]!)) end += 1;
    const run = activities.slice(index, end);
    if (run.length > 1) appendSubagentRun(out, actions, overlays, input, entry.id, run);
    else appendActivity(out, actions, overlays, input, activity);
    index = end;
  }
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

/** A phone Home Screen widget an agent saved; only the mobile app can place it. */
function appendHomeWidget(out: Line[], input: BuildThreadFeedLinesInput): void {
  out.push(spans(["▦ ", input.styles.toolKind], ["Home Screen widget", input.styles.toolTitle]));
  appendPlain(out, "Home Screen widgets aren't supported on this platform. The next version of the T3 Code phone app can add this widget.", Math.max(4, input.columns - 4), input.styles.muted);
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
  if (phase === "connected") {
    return state.activeThreadId === null
      ? [line("Pick a thread to continue", styles.text), line("Select an existing thread or create a new one to get started.", styles.muted)]
      : [line("No messages yet", styles.text), line("Send a message to start the conversation.", styles.muted)];
  }
  const status = phase === "error" || phase === "disconnected" ? "Not connected to T3 Code" : `${phase[0]?.toUpperCase()}${phase.slice(1)} to T3 Code…`;
  return [
    line(`◇ ${status}`, phase === "error" ? styles.status.error : styles.muted),
    ...(errorMessage ? [line(`  ${errorMessage}`, styles.muted)] : []),
  ];
}

/**
 * Where the worktree setup sits (web `MessagesTimeline.logic.ts`): after the first user message and the working
 * row that follows it, or at the end while no message is shown yet.
 */
function worktreeSetupInsertIndex(entries: ThreadFeedProjection["entries"]): number {
  const first = entries.findIndex((entry) => entry.type === "message" && entry.message.role === "user");
  if (first < 0) return entries.length;
  return entries[first + 1]?.type === "thinking" ? first + 2 : first + 1;
}

function appendWorktreeSetup(out: Line[], actions: ThreadFeedActionRow[], input: BuildThreadFeedLinesInput): void {
  const setup = input.state.worktreeSetup;
  if (setup === null || setup === undefined) return;
  const { snapshot } = setup;
  const threadKey = String(snapshot.threadId);
  const handedOff = T3WorkLog.WorktreeSetup.worktreeSetupAgentStarted(snapshot) && setup.latestRunStarted;
  const spinner = statusGlyph("working", input.frame);
  const options = {
    columns: input.columns,
    styles: input.styles,
    spinner,
    nowMs: Date.now(),
    embedded: handedOff,
    detailsOpen: isWorktreeSetupDetailsOpen(threadKey),
    canOpenTerminal: input.state.activeThreadId === String(snapshot.threadId) && snapshot.setupScript !== null,
    canWorkLocally: setup.canWorkLocally,
    projectRoot: workspaceRootForState(input.state),
  };
  // A working row carries a background setup as a chip; the card shows only without one.
  const hasWorkingRow = input.projection.entries.some((entry) => entry.type === "thinking");
  if (handedOff && snapshot.phase === "running" && hasWorkingRow) {
    const open = isBackgroundSetupChipOpen(threadKey);
    appendBackgroundSetupChip(out, actions, snapshot, { styles: input.styles, spinner, open });
    if (open) appendWorktreeSetupCard(out, actions, snapshot, options);
    return;
  }
  appendWorktreeSetupCard(out, actions, snapshot, options);
}

/**
 * What an entry's rows depend on beyond the entry itself and the inputs every entry shares, or null when the rows
 * change with time (a spinner, an elapsed timer) and must be drawn every time.
 */
function entrySignature(
  input: BuildThreadFeedLinesInput,
  markdownContext: AssistantMarkdownContext,
  entry: FeedEntry,
  lastPrompt: () => string | undefined,
): string | null {
  switch (entry.type) {
    case "message": {
      const { revertTargets, canEdit } = markdownContext.messageActions;
      const revert = revertTargets.get(String(entry.message.id));
      const continued = markdownContext.continuedSteers.has(String(entry.message.id));
      return revert === undefined ? `${canEdit}:${continued}` : `${canEdit}:${continued}:${revert.turnCount}:${revert.checkpointId ?? ""}:${revert.scopeId ?? ""}`;
    }
    case "thinking":
      return entry.runId !== null && input.projection.latestRun?.runId === entry.runId && input.projection.activeWorkStartedAt !== null
        ? null
        : "";
    case "activity-group": {
      if (entryHasLiveSpinner(entry)) return null;
      // Compaction labels come from the whole feed; the row is two lines, so it is cheaper to draw than to key.
      if (threadFeedUpstream.isContextCompactionActivityGroup(entry) || threadFeedUpstream.isContextHandoffActivityGroup(entry)) {
        return null;
      }
      const retries = entry.activities.some((activity) => activityKind(activity) === "run_interrupt_result");
      return `${activityGroupCommandOutputSignature(input.state, entry)}\0${retries ? (lastPrompt() ?? "") : ""}`;
    }
    case "work-toggle":
      return entry.live ? null : "";
    default:
      return "";
  }
}

function renderEntry(
  input: BuildThreadFeedLinesInput,
  markdownContext: AssistantMarkdownContext,
  entry: FeedEntry,
): EntryLines {
  const out: Line[] = [];
  const actions: ThreadFeedActionRow[] = [];
  const overlays: FeedImageOverlay[] = [];
  switch (entry.type) {
    case "message":
      appendMessage(out, actions, input, markdownContext, entry);
      break;
    case "sent-message":
      appendSentMessage(out, actions, input, entry);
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
    case "home-widget":
      appendHomeWidget(out, input);
      break;
    case "viewed-images":
      appendViewedImages(out, overlays, input, entry);
      break;
    default:
      // An entry kind this client does not know yet: skipped rather than printed as a raw type name.
      break;
  }
  return { lines: out, actions, overlays };
}

export function buildThreadFeedLines(input: BuildThreadFeedLinesInput): ThreadFeedLines {
  const out: Line[] = [];
  const actions: ThreadFeedActionRow[] = [];
  const overlays: FeedImageOverlay[] = [];
  const messages: FeedMessageSpan[] = [];
  const markdownContext = assistantMarkdownContext(input);
  const cache = input.entryCache;
  let lastPrompt: { readonly value: string | undefined } | null = null;
  const lastPromptOnce = () => (lastPrompt ??= { value: lastUserPrompt(input) }).value;
  const setupAt = input.state.worktreeSetup == null ? -1 : worktreeSetupInsertIndex(input.projection.entries);
  const gaps = historyGapsByEntry(input.state.historyGaps, input.projection.entries);
  const appendGaps = (entryId: string | null) => {
    for (const seam of gaps.get(entryId) ?? []) appendHistoryGap(out, actions, input.state, seam, input.columns, input.styles);
  };
  for (const [entryIndex, entry] of input.projection.entries.entries()) {
    appendGaps(entry.id);
    if (entryIndex === setupAt) appendWorktreeSetup(out, actions, input);
    const signature = cache === undefined ? null : entrySignature(input, markdownContext, entry, lastPromptOnce);
    const cached = signature === null ? undefined : cache?.get(entry);
    let rendered: EntryLines;
    if (cached !== undefined && cached.signature === signature) {
      rendered = cached.value;
    } else {
      rendered = renderEntry(input, markdownContext, entry);
      if (signature !== null) cache?.set(entry, { signature, value: rendered });
    }
    const base = out.length;
    if (entry.type === "message") {
      messages.push({ messageId: String(entry.message.id), role: entry.message.role, text: entry.message.text, start: base, rows: rendered.lines.length });
    }
    for (const row of rendered.lines) out.push(row);
    for (const action of rendered.actions) actions.push(base === 0 ? action : { ...action, start: action.start + base });
    for (const overlay of rendered.overlays) overlays.push(base === 0 ? overlay : { ...overlay, line: overlay.line + base });
  }
  if (setupAt === input.projection.entries.length) appendWorktreeSetup(out, actions, input);
  appendGaps(null);
  while (out.length && (out[out.length - 1]?.length ?? 0) === 0) out.pop();
  return {
    lines: out.length ? out : emptyThreadNoticeLines(input.state, input.styles),
    actionRows: actions,
    imageOverlays: overlays,
    messages,
  };
}
