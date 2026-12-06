import type { Frame, Line } from "tui";
import { truncate, widthOf, wrap } from "tui";

import {
  resolveThreadFeedCommandOutput,
  threadFeedUpstream,
  type ThreadFeedProjection,
} from "../../state/feedProjection.ts";
import { collectProviderSkillsAndCommands } from "../../state/providerSkills.ts";
import { T3Shared, type EnvironmentId, type ThreadId, type TurnItemId } from "../../t3-bridge/index.ts";
import { resolveLocalImage, subagentAvatarStatus } from "../graphics/fileIcons.ts";
import { uiIcons } from "../icons.ts";
import type { T3Styles } from "../theme.ts";
import { statusGlyph } from "../theme.ts";
import type { RenderMarkdownLineOptions, T3AppRenderOptions, TuiAppState } from "../types.ts";
import type { FeedImageOverlay, ThreadFeedAction, ThreadFeedActionRow, ThreadFeedLines } from "./types.ts";
import { markdownDetailsStateRecord } from "./types.ts";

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

interface AssistantMarkdownContext {
  readonly cwd: string | undefined;
  readonly detailsOpenState: Record<string, boolean>;
  readonly skills: readonly { readonly name: string; readonly displayName?: string }[];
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
  return { cwd, skills, detailsOpenState: markdownDetailsStateRecord() };
}

function appendMessage(
  out: Line[],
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
    const { cwd, skills, detailsOpenState } = markdownContext;
    const rows = indented(
      renderMarkdown(message.text, width, frame, options.highlighter, options.renderMarkdownLines, {
        streaming: message.streaming,
        graphics: frame.graphics === true,
        messageId: String(message.id),
        copyScope: String(message.id),
        detailsOpenState,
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
  out.push([]);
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
  const title = cleanSubagentTitle(
    activity.summary || stringField(item, "title") || stringField(item, "prompt")?.split("\n", 1)[0] || stringField(item, "summary") || "Subagent",
  );
  const result = singleLinePreview(stringField(item, "result") ?? (notification ? stringField(item, "detail") : undefined));
  const progress = singleLinePreview(stringField(item, "progress"));
  const preview = active ? progress || result : result || progress;
  const childThreadId = stringField(item, "childThreadId") ?? stringField(item.source, "childThreadId");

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
  const provider = stringField(item, "driver") ?? stringField(item, "providerInstanceId") ?? title;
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

export function buildThreadFeedLines(input: BuildThreadFeedLinesInput): ThreadFeedLines {
  const out: Line[] = [];
  const actions: ThreadFeedActionRow[] = [];
  const overlays: FeedImageOverlay[] = [];
  const markdownContext = assistantMarkdownContext(input);
  for (const entry of input.projection.entries) {
    switch (entry.type) {
      case "message":
        appendMessage(out, input, markdownContext, entry);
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
    lines: out.length ? out : [line("◆ Connected to T3 Code. Ask anything in the composer below.", input.styles.muted)],
    actionRows: actions,
    imageOverlays: overlays,
  };
}
