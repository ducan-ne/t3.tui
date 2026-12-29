import { spawn } from "node:child_process";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";
import {
  capturePointer,
  clusterAt,
  clusterEnd,
  clusterWidth,
  createMarkdown,
  createListNavigation,
  definePrimitive,
  drawLines,
  type Frame,
  type Key,
  type Line,
  paint,
  type PrimitiveContext,
  type Rect,
  type RootProps,
  ScrollArea,
  type Styles,
  Textarea,
  text,
  type Theme,
  truncate,
  widthOf,
  wrap,
} from "tui";
import {
  ASSISTANT_CITATION_CONTEXT_LENGTH,
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  T3Shared,
  type AssistantCitation,
} from "../t3-bridge/index.ts";
import { drawOverlaySource } from "./graphics/fileIcons.ts";
import { uiIcons } from "./icons.ts";
import {
  collectProviderSkillsAndCommands,
} from "../state/providerSkills.ts";
import {
  measureInlineThreadDetailsRect,
  renderThreadDetailsPanel,
  resolveThreadDetailsOpen,
  toggleThreadDetailsOpen,
} from "./threadDetails/index.ts";
import {
  deriveThreadFeedProjection,
  toggleThreadFeedDisclosure,
  isThreadFeedRunExpanded,
  setThreadFeedRunWorkFailed,
  threadFeedRunWorkFailed,
  toggleThreadFeedRunFold,
  toggleThreadFeedUserMessage,
  toggleThreadFeedWorkEntry,
  toggleThreadFeedWorkGroup,
  type ThreadFeedProjection,
} from "../state/feedProjection.ts";
import {
  markdownCodeActionLineTargets,
  markdownShellRunnerRegistered,
  registerMarkdownShellRunner,
} from "../diff/markdownHighlight.ts";
import {
  buildThreadFeedLines,
  emptyThreadNoticeLines,
  threadFeedCommandOutputSignature,
  threadFeedHasLiveSpinner,
  threadLinkVersionOf,
  createThreadFeedEntryCache,
  type ThreadFeedEntryCache,
} from "./threadFeed/render.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import { heldGapOffset, rememberGapView } from "./threadFeed/historyGap.ts";
import {
  activateMarkdownCodeCopyTarget,
  activeMarkdownCodeCopyKeys,
  markdownCodeCopyLineTargets,
  markdownImageOverlayLineTargets,
  markdownLinkLineTargets,
} from "../diff/nativeMarkdown.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../state/rightPanelStore.ts";
import type { T3MarkdownLinkTarget } from "../diff/t3MarkdownLinks.ts";
import type { FeedImageOverlay, FeedMessageSpan, ThreadFeedAction, ThreadFeedActionRow, ThreadFeedLines } from "./threadFeed/types.ts";
import {
  flashMessageCopied,
  markdownDetailsStateRecord,
  messageCopyFlashSignature,
  toggleMarkdownDetailsOpen,
} from "./threadFeed/types.ts";
import { scheduleThrottledSpinnerRedraw, statusGlyph, type T3Styles } from "./theme.ts";
import { pendingPromptRows, renderPendingPrompts } from "./prompts.ts";
import { queuedTrayRowCount, renderQueuedTray } from "./queuedRunsTray.ts";
import { attachmentTrayRows, renderAttachmentTray } from "./attachmentStrip.ts";
import { openFileInSidePanel } from "./filePreviewDialog.ts";
import { branchToolbarRowCount, renderBranchToolbarLine } from "./branchToolbar.ts";
import { renderWorktreeRepositoriesChip, worktreeRepositoriesChipRows } from "./worktreeRepositories.ts";
import { branchMismatchBanner, renderBranchMismatchBanner } from "./branchMismatchBanner.ts";
import { toggleBackgroundSetupChip, toggleWorktreeSetupDetails } from "./worktreeSetupCard.ts";
import { runFeedbackRequestAction } from "./feedbackRequestCard.ts";
import { runMcpSignInAction } from "./mcpSignInCard.ts";
import {
  findThreadMatches,
  highlightThreadFindMatches,
  installThreadFindKeys,
  lineText as transcriptLineText,
  renderThreadFindBar,
  ThreadFind,
} from "./threadFind.ts";
import { findStartMatchIndex } from "../state/threadFindStart.ts";
export {
  findThreadMatches,
  formatThreadFindCount,
  highlightThreadFindMatches,
  installThreadFindKeys,
  lineText,
  stepThreadFindIndex,
  THREAD_FIND_INPUT_ID,
  ThreadFind,
} from "./threadFind.ts";
export type { ThreadFindMatch } from "./threadFind.ts";

import type {
  ActiveDraftViewState,
  SyntaxHighlighter,
  T3AppRenderOptions,
  ThreadActivityStatus,
  ThreadFeedMessage,
  ToolActivityEntry,
  TuiAppActions,
  TuiAppState,
  RenderMarkdownLineOptions,
} from "./types.ts";

type MarkdownRenderer = ReturnType<typeof createMarkdown>;

const markdownCache = new WeakMap<Styles, WeakMap<Theme, MarkdownRenderer>>();

function markdownFor(frame: Frame): MarkdownRenderer {
  let byTheme = markdownCache.get(frame.styles);
  if (!byTheme) {
    byTheme = new WeakMap();
    markdownCache.set(frame.styles, byTheme);
  }
  let renderer = byTheme.get(frame.theme);
  if (!renderer) {
    renderer = createMarkdown(frame.styles, frame.theme);
    byTheme.set(frame.theme, renderer);
  }
  return renderer;
}

interface MarkdownSegment {
  readonly kind: "markdown" | "code";
  readonly source: string;
  readonly lang?: string;
}

const fencePattern = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function fenceLanguage(info: string): string | undefined {
  let first = info.trim().split(/\s+/)[0] ?? "";
  if (first.startsWith("{") && first.endsWith("}")) first = first.slice(1, -1);
  if (first.startsWith(".")) first = first.slice(1);
  return first.replace(/\{.*$/, "") || undefined;
}

function markdownSegments(source: string): MarkdownSegment[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const segments: MarkdownSegment[] = [];
  let markdown: string[] = [];
  const flushMarkdown = () => {
    if (markdown.length === 0) return;
    segments.push({ kind: "markdown", source: markdown.join("\n") });
    markdown = [];
  };
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = fencePattern.exec(line);
    if (!fence) {
      markdown.push(line);
      index += 1;
      continue;
    }
    flushMarkdown();
    const marker = fence[1] ?? "```";
    const lang = fenceLanguage(fence[2] ?? "");
    const body: string[] = [];
    index += 1;
    while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
      body.push(lines[index] ?? "");
      index += 1;
    }
    if (index < lines.length) index += 1;
    segments.push({ kind: "code", source: body.join("\n"), lang });
  }
  flushMarkdown();
  return segments;
}

function blankLine(line: Line | undefined): boolean {
  return line === undefined || line.every((span) => span.text.trim() === "");
}

function appendSpan(line: Line, value: string, style: number): void {
  if (!value) return;
  const last = line[line.length - 1];
  if (last && last.style === style) last.text += value;
  else line.push({ text: value, style });
}

function wrapHighlightedLine(line: Line, columns: number): Line[] {
  const width = Math.max(1, columns);
  if (line.length === 0) return [[]];
  const rows: Line[] = [];
  let current: Line = [];
  let used = 0;
  const flush = () => {
    rows.push(current);
    current = [];
    used = 0;
  };
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > width && used > 0) flush();
      appendSpan(current, span.text.slice(at, end), span.style);
      used += cellWidth;
      at = end;
    }
  }
  if (current.length > 0 || rows.length === 0) rows.push(current);
  return rows;
}

function appendRows(out: Line[], rows: readonly Line[]): void {
  if (rows.length === 0) return;
  if (out.length > 0 && !blankLine(out[out.length - 1])) out.push([]);
  out.push(...rows);
}

const highlightedMarkdownCache = new WeakMap<
  Styles,
  WeakMap<Theme, WeakMap<SyntaxHighlighter, Map<string, Line[]>>>
>();

function highlighterVersion(highlighter: SyntaxHighlighter): number {
  const version = (highlighter as Partial<{ readonly version: number }>).version;
  return typeof version === "number" ? version : 0;
}

function highlightedMarkdownLines(
  source: string,
  columns: number,
  frame: Frame,
  highlighter: SyntaxHighlighter,
): Line[] {
  const width = Math.max(4, columns);
  let byTheme = highlightedMarkdownCache.get(frame.styles);
  if (!byTheme) {
    byTheme = new WeakMap();
    highlightedMarkdownCache.set(frame.styles, byTheme);
  }
  let byHighlighter = byTheme.get(frame.theme);
  if (!byHighlighter) {
    byHighlighter = new WeakMap();
    byTheme.set(frame.theme, byHighlighter);
  }
  let cache = byHighlighter.get(highlighter);
  if (!cache) {
    cache = new Map();
    byHighlighter.set(highlighter, cache);
  }
  const key = `${highlighterVersion(highlighter)}\0${width}\0${source}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const segments = markdownSegments(source);
  const rows: Line[] = [];
  for (const segment of segments) {
    if (segment.kind === "markdown") {
      appendRows(rows, markdownFor(frame).lines(segment.source, width));
      continue;
    }
    const codeRows: Line[] = [];
    for (const line of highlighter.highlightCodeToLines(segment.source, segment.lang, frame.styles)) {
      for (const wrapped of wrapHighlightedLine(line, Math.max(1, width - 2))) {
        codeRows.push([{ text: "  ", style: 0 }, ...wrapped]);
      }
    }
    appendRows(rows, codeRows);
  }
  if (cache.size >= 500) cache.clear();
  cache.set(key, rows);
  return rows;
}

export function renderMarkdownLines(
  source: string,
  columns: number,
  frame: Frame,
  highlighter?: SyntaxHighlighter,
  render?: T3AppRenderOptions["renderMarkdownLines"],
  options?: RenderMarkdownLineOptions & { readonly graphics?: boolean },
): Line[] {
  if (render) return render(source, columns, frame, highlighter, options);
  if (highlighter) return highlightedMarkdownLines(source, columns, frame, highlighter);
  return markdownFor(frame).lines(source, columns);
}

function indentLines(lines: readonly Line[], prefix: string, style: number): Line[] {
  return lines.map((line) => [{ text: prefix, style }, ...line]);
}

function plainLines(source: string, columns: number, style: number): Line[] {
  return wrap(source, Math.max(1, columns)).map((line) => (line ? [{ text: line, style }] : []));
}

interface ActionButtonProps extends RootProps {
  labelText: string;
  styles: T3Styles;
  onPress(): void;
}

const ActionButton = definePrimitive({
  name: "t3-action-button",
  state: (_context: PrimitiveContext<ActionButtonProps>) => ({}),
  api: () => ({}),
  slots: (slot, Root) => {
    const Button = slot("button", {
      focusable: true,
      keys: (key, button) => {
        const pressed =
          key.name === "enter" ||
          ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
        if (!pressed || !key.alone) return false;
        button.props.onPress();
        return true;
      },
      press: (button) => button.props.onPress(),
      draw: (button) => {
        text(
          button.frame,
          button.rect.x,
          button.rect.y,
          button.props.labelText,
          button.focused ? button.props.styles.selected : button.props.styles.accent,
          button.rect,
        );
      },
    });
    return { Root, Button };
  },
});

interface ToolCardsProps extends RootProps {
  tools: readonly ToolActivityEntry[];
  onToggle(toolId: string): void;
  onCopyTool(toolId: string): void;
  onCopyLatest(): void;
  onWheel?(key: Key): boolean;
  /** Mouse events over a tool row, with the row's own click action deferred to release. */
  onSelectMouse?(key: Key, pending: () => void): boolean;
}

const ToolCards = definePrimitive({
  name: "t3-tool-cards",
  state: (_context: PrimitiveContext<ToolCardsProps>) => ({ highlighted: "" }),
  api: (context, state) => {
    const navigation = createListNavigation({ loop: true });
    function values() {
      return context.props().tools.map((tool) => tool.id).filter(Boolean);
    }
    function current() {
      const all = values();
      return all.includes(state.highlighted) ? state.highlighted : (all[0] ?? "");
    }
    function toggle(value: string) {
      if (value) context.props().onToggle(value);
    }
    function navigate(key: Key) {
      const at = current();
      const moved = navigation.move(values(), at, key);
      if (moved !== null) {
        state.highlighted = moved;
        return true;
      }
      const pressed =
        key.name === "enter" ||
        ((key.name === "char" || key.base === "space") && key.text === " " && !key.ctrl && !key.alt);
      if (pressed && key.alone && at) {
        toggle(at);
        return true;
      }
      if (key.name === "char" && key.text === "e" && !key.ctrl && !key.alt && key.alone && at) {
        toggle(at);
        return true;
      }
      if (key.name === "char" && key.text === "c" && !key.ctrl && !key.alt && key.alone) {
        if (at) context.props().onCopyTool(at);
        else context.props().onCopyLatest();
        return true;
      }
      if (key.name === "char" && key.text === "y" && !key.ctrl && !key.alt && key.alone) {
        context.props().onCopyLatest();
        return true;
      }
      return false;
    }
    return { values, current, toggle, navigate };
  },
  slots: (slot, Root) => {
    const Item = slot("item", {
      mouse: (key, item) => {
        if (key.mouse?.action === "scroll-up" || key.mouse?.action === "scroll-down") {
          return item.props.onWheel?.(key) ?? false;
        }
        return item.props.onSelectMouse?.(key, () => item.api.toggle(item.value)) ?? false;
      },
      press: (item) => item.api.toggle(item.value),
    });
    const Content = slot("content", {
      focusable: true,
      keys: (key, content) => content.api.navigate(key),
    });
    return { Root, Content, Item };
  },
});

export interface ToolRowMetadata {
  readonly toolId: string;
  readonly start: number;
  readonly rows: number;
  readonly copyColumn?: number;
  readonly copyWidth?: number;
}

/** The message a feed line belongs to: the one whose copy row is the first at or below it. */
function messageIdOfFeedLine(rows: readonly ThreadFeedActionRow[], line: number): string | undefined {
  for (const row of rows) {
    if (row.start >= line && (row.action.kind === "copy-message" || row.action.kind === "copy-prompt-link")) return row.action.messageId;
  }
  return undefined;
}

export interface TranscriptLines {
  readonly lines: Line[];
  readonly toolRows: readonly ToolRowMetadata[];
}

function timestampOf(message: ThreadFeedMessage): string {
  return message.timestamp ? T3Shared.MessageTimestamp.formatMessageTimestamp(message.timestamp) : "";
}

function statusStyle(styles: T3Styles, status: ThreadActivityStatus): number {
  return styles.status[status] ?? styles.muted;
}

function toolKindLabel(kind: string): string {
  switch (kind) {
    case "hammer":
    case "wrench":
      return "tool";
    case "command":
    case "terminal":
      return "$";
    case "agent":
      return "agent";
    case "warning":
      return "warn";
    case "zap":
      return "run";
    default:
      return kind;
  }
}

function appendToolLines(
  out: Line[],
  metadata: ToolRowMetadata[],
  tool: ToolActivityEntry,
  columns: number,
  styles: T3Styles,
  frame: Frame,
  selected: boolean,
  focused: boolean,
): void {
  const start = out.length;
  const expanded = tool.collapsed === false;
  const icon = tool.status === "running" ? statusGlyph("working", frame) : tool.status === "completed" ? "✓" : "✗";
  const iconStyle =
    tool.status === "running"
      ? styles.status.working
      : tool.status === "completed"
        ? styles.status.settled
        : styles.status.error;
  const marker = selected && focused ? "❯" : " ";
  const chevron = expanded ? "▾" : "▸";
  const target = tool.target ? ` — ${tool.target}` : "";
  const inlineSummary = !expanded && tool.summary ? ` · ${tool.summary}` : "";
  const copyBadge = "[copy]";
  const copyBadgeWidth = widthOf(copyBadge);
  const showCopy = columns >= 20;
  const title = truncate(
    `${tool.title}${target}${inlineSummary}`,
    Math.max(4, columns - 14 - (showCopy ? copyBadgeWidth + 1 : 0)),
  );
  const leftPrefix = `${marker} ${chevron} `;
  const leftKind = ` ${toolKindLabel(tool.kind)}`;
  const leftTitle = ` · ${title}`;
  const headerSpans = [
    { text: leftPrefix, style: selected && focused ? styles.accent : styles.toolBorder },
    { text: icon, style: iconStyle },
    { text: leftKind, style: styles.toolKind },
    { text: leftTitle, style: styles.toolTitle },
  ];
  let copyColumn: number | undefined;
  let copyWidth: number | undefined;
  if (showCopy) {
    const leftWidth = widthOf(leftPrefix) + widthOf(icon) + widthOf(leftKind) + widthOf(leftTitle);
    copyColumn = Math.max(leftWidth + 1, columns - copyBadgeWidth);
    copyWidth = copyBadgeWidth;
    headerSpans.push(
      { text: " ".repeat(Math.max(1, copyColumn - leftWidth)), style: styles.muted },
      { text: copyBadge, style: styles.muted },
    );
  }
  out.push(headerSpans);

  if (expanded) {
    if (tool.summary) {
      for (const line of wrap(tool.summary, Math.max(4, columns - 6))) {
        out.push([
          { text: "  │ ", style: styles.toolBorder },
          { text: line, style: styles.toolSummary },
        ]);
      }
    }
    if (tool.filePaths?.length) {
      out.push([
        { text: "  │ ", style: styles.toolBorder },
        { text: truncate(tool.filePaths.join(", "), Math.max(4, columns - 6)), style: styles.toolSummary },
      ]);
    }
    if (tool.detail) {
      for (const line of plainLines(tool.detail, Math.max(4, columns - 6), styles.toolDetail)) {
        out.push([
          { text: "  │ ", style: styles.toolBorder },
          ...line,
        ]);
      }
    }
    out.push([{ text: "  ╰", style: styles.toolBorder }]);
  }
  metadata.push({
    toolId: tool.id,
    start,
    rows: out.length - start,
    ...(copyColumn !== undefined && copyWidth !== undefined ? { copyColumn, copyWidth } : {}),
  });
}

type CheckpointSummary = NonNullable<TuiAppState["checkpoints"]>[number];

function checkpointTotals(checkpoint: CheckpointSummary): { additions: number; deletions: number } {
  if (checkpoint.filesTotal) {
    return { additions: checkpoint.filesTotal.additions, deletions: checkpoint.filesTotal.deletions };
  }
  return checkpoint.files.reduce(
    (totals, file) => ({
      additions: totals.additions + file.additions,
      deletions: totals.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
}

function checkpointsByMessageId(state: TuiAppState): Map<string, CheckpointSummary> {
  const result = new Map<string, CheckpointSummary>();
  const checkpoints = state.checkpoints ?? [];
  if (checkpoints.length === 0) return result;

  const entryIdByMessageId = new Map<string, string>();
  const assistantEntries: { entryId: string; messageId: string; runId: string | null }[] = [];
  for (const entry of state.feedEntries ?? []) {
    if (entry.type !== "message") continue;
    const entryId = String(entry.id);
    const messageId = String(entry.message.id);
    entryIdByMessageId.set(messageId, entryId);
    if (entry.message.role === "assistant") {
      assistantEntries.push({
        entryId,
        messageId,
        runId: entry.message.runId === null ? null : String(entry.message.runId),
      });
    }
  }

  for (const checkpoint of checkpoints) {
    if (checkpoint.assistantMessageId === null) continue;
    const messageId = String(checkpoint.assistantMessageId);
    result.set(messageId, checkpoint);
    const entryId = entryIdByMessageId.get(messageId);
    if (entryId) result.set(entryId, checkpoint);
  }

  for (const checkpoint of checkpoints) {
    const runId = String(checkpoint.runId);
    const entry = assistantEntries.findLast((candidate) => candidate.runId === runId);
    if (!entry) continue;
    if (!result.has(entry.entryId)) result.set(entry.entryId, checkpoint);
    if (!result.has(entry.messageId)) result.set(entry.messageId, checkpoint);
  }

  const assistantMessages = state.messages.filter((message) => message.role === "assistant");
  const ordered = [...checkpoints].sort((a, b) => a.checkpointTurnCount - b.checkpointTurnCount);
  for (const checkpoint of ordered) {
    const ordinalTarget = assistantMessages[Math.max(0, checkpoint.checkpointTurnCount - 1)];
    const target =
      ordinalTarget ?? (ordered.length === 1 && assistantMessages.length === 1 ? assistantMessages[0] : undefined);
    if (target && !result.has(target.id)) result.set(target.id, checkpoint);
  }
  return result;
}

function appendCheckpointBadge(out: Line[], checkpoint: CheckpointSummary, styles: T3Styles): void {
  const totals = checkpointTotals(checkpoint);
  out.push([
    { text: "  ", style: 0 },
    { text: `checkpoint #${checkpoint.checkpointTurnCount} · `, style: styles.muted },
    { text: `+${totals.additions}`, style: styles.diffAddition },
    { text: " ", style: styles.muted },
    { text: `-${totals.deletions}`, style: styles.diffDeletion },
  ]);
}

function toolOnlySystemMessage(message: ThreadFeedMessage): boolean {
  if (message.role !== "system" || (message.tools?.length ?? 0) === 0) return false;
  const textValue = message.text.trim();
  return textValue === "" || /^\d+\s+tool\s+activit(?:y|ies)$/i.test(textValue);
}

function transcriptWorkspaceCwd(state: TuiAppState): string | undefined {
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const project = state.projects.find((candidate) => candidate.id === (thread?.projectId ?? state.activeProjectId));
  return thread?.worktreePath ?? project?.workspaceRoot ?? undefined;
}

function transcriptInlineSkills(state: TuiAppState): readonly { readonly name: string; readonly displayName?: string }[] {
  if (!state.serverConfig) return [];
  const projection = collectProviderSkillsAndCommands({
    serverConfig: state.serverConfig,
    workspaceCwd: transcriptWorkspaceCwd(state) ?? null,
    activeProjectId: state.activeProjectId,
    selectedProvider: state.composerControls?.provider ?? state.settings.defaultProvider ?? null,
    includeLocalFallback: false,
  });
  return projection.skills.map((skill) => ({
    name: skill.name,
    ...(skill.displayName === undefined ? {} : { displayName: skill.displayName }),
  }));
}

export function buildTranscriptLines(
  frame: Frame,
  state: TuiAppState,
  columns: number,
  styles: T3Styles,
  options: T3AppRenderOptions,
  selectedToolId = "",
  toolFocus = false,
): TranscriptLines {
  const out: Line[] = [];
  const metadata: ToolRowMetadata[] = [];
  const width = Math.max(8, columns);

  if (state.messages.length === 0) {
    return { lines: emptyThreadNoticeLines(state, styles), toolRows: metadata };
  }

  const checkpointByMessageId = checkpointsByMessageId(state);
  for (const message of state.messages) {
    const compactToolActivity = toolOnlySystemMessage(message);
    if (!compactToolActivity) {
      const roleStyle =
        message.role === "user" ? styles.userRole : message.role === "assistant" ? styles.assistantRole : styles.systemRole;
      const marker = message.role === "user" ? "❯" : message.role === "assistant" ? "◆" : "●";
      const timestamp = timestampOf(message);
      // A user turn is a plain accent-barred block; only assistant and system rows carry a role header.
      if (message.role !== "user") {
        out.push([
          { text: `${marker} `, style: roleStyle },
          { text: message.role, style: roleStyle },
          ...(timestamp ? [{ text: ` · ${timestamp}`, style: styles.muted }] : []),
          ...(message.streaming ? [{ text: " · streaming", style: styles.status.working }] : []),
        ]);
      }

      if (message.role === "assistant") {
        const inlineSkills = transcriptInlineSkills(state);
        const markdown = renderMarkdownLines(
          message.text,
          Math.max(4, width - 2),
          frame,
          options.highlighter,
          options.renderMarkdownLines,
          {
            streaming: message.streaming === true,
            graphics: frame.graphics === true,
            messageId: message.id,
            copyScope: message.id,
            detailsOpenState: markdownDetailsStateRecord(),
            ...(transcriptWorkspaceCwd(state) === undefined ? {} : { workspaceCwd: transcriptWorkspaceCwd(state) }),
            ...(inlineSkills.length === 0 ? {} : { skills: inlineSkills }),
          },
        );
        const indented = indentLines(markdown, "  ", 0);
        if (message.streaming && indented.length > 0) {
          const last = indented[indented.length - 1] ?? [];
          indented[indented.length - 1] = [...last, { text: " ▌", style: styles.assistantRole }];
        }
        out.push(...indented);
      } else {
        if (message.role === "user") {
          out.push(...indentLines(plainLines(message.text, Math.max(4, width - 2), styles.text), "▌ ", styles.userRole));
        } else {
          out.push(...indentLines(plainLines(message.text, Math.max(4, width - 2), styles.muted), "  ", 0));
        }
      }
    }

    for (const tool of message.tools ?? []) {
      appendToolLines(
        out,
        metadata,
        tool,
        width,
        styles,
        frame,
        tool.id === selectedToolId,
        toolFocus,
      );
    }
    const checkpoint = message.role === "assistant" ? checkpointByMessageId.get(message.id) : undefined;
    if (checkpoint) appendCheckpointBadge(out, checkpoint, styles);
    out.push([]);
  }

  return { lines: out, toolRows: metadata };
}

function latestAssistantText(state: TuiAppState): string {
  for (let index = state.messages.length - 1; index >= 0; index--) {
    const message = state.messages[index];
    if (message?.role === "assistant" && message.text) return message.text;
  }
  return "";
}

function toolCopyText(tool: ToolActivityEntry | undefined): string {
  if (!tool) return "";
  return tool.detail || tool.summary || [tool.kind, tool.title, tool.target].filter(Boolean).join(" ");
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

// ── Mouse text selection ────────────────────────────────────────────────────
// SGR mouse tracking hands drags to the app instead of the terminal, so the transcript
// implements its own selection: drag to select, double-click a word, triple-click a line.
// A press on a clickable target (link, [Copy], tool card, feed action) defers that click
// to release, so a drag that starts on one selects text instead of activating it.

const DOUBLE_CLICK_MS = 400;

interface SelectionPoint {
  readonly line: number;
  readonly col: number;
}

interface TranscriptSelection {
  anchor: SelectionPoint | null;
  focus: SelectionPoint | null;
  dragging: boolean;
  lastClick: { time: number; line: number; col: number; count: number };
  /** `Copied N chars`, shown with a [×] while the copied selection stays active. */
  copiedNotice: string | null;
  /** The click action of the target the press landed on; runs on release if the pointer never moved. */
  pending: (() => void) | null;
  /** The transcript viewport and display lines of the latest frame. */
  viewport: Rect | null;
  lines: readonly Line[];
}

/** Selections live per app frame and thread, so one app instance never sees another's. */
const transcriptSelections = new WeakMap<Frame, Map<string, TranscriptSelection>>();

function transcriptSelectionFor(frame: Frame, threadKey: string): TranscriptSelection {
  let byThread = transcriptSelections.get(frame);
  if (!byThread) {
    byThread = new Map();
    transcriptSelections.set(frame, byThread);
  }
  let selection = byThread.get(threadKey);
  if (!selection) {
    selection = {
      anchor: null,
      focus: null,
      dragging: false,
      lastClick: { time: 0, line: -1, col: -1, count: 0 },
      copiedNotice: null,
      pending: null,
      viewport: null,
      lines: [],
    };
    byThread.set(threadKey, selection);
  }
  return selection;
}

function hasTranscriptSelection(selection: TranscriptSelection): boolean {
  return selection.anchor !== null && selection.focus !== null;
}

function clearTranscriptSelection(selection: TranscriptSelection): boolean {
  const had = hasTranscriptSelection(selection);
  selection.anchor = null;
  selection.focus = null;
  selection.dragging = false;
  selection.pending = null;
  selection.copiedNotice = null;
  return had;
}

function lineString(line: Line): string {
  return line.map((span) => span.text).join("");
}

interface CellCluster {
  readonly start: number;
  readonly end: number;
  readonly col: number;
  readonly width: number;
}

function lineClusters(value: string): CellCluster[] {
  const clusters: CellCluster[] = [];
  let at = 0;
  let col = 0;
  while (at < value.length) {
    const packed = clusterAt(value, at);
    const end = Math.max(at + 1, clusterEnd(packed));
    const width = clusterWidth(packed);
    clusters.push({ start: at, end, col, width });
    col += width;
    at = end;
  }
  return clusters;
}

function clusterCoversCells(cluster: CellCluster, from: number, to: number): boolean {
  return cluster.col + Math.max(1, cluster.width) > from && cluster.col <= to;
}

function orderedSelection(selection: TranscriptSelection): { start: SelectionPoint; end: SelectionPoint } | null {
  const { anchor, focus } = selection;
  if (anchor === null || focus === null) return null;
  const forward = anchor.line < focus.line || (anchor.line === focus.line && anchor.col <= focus.col);
  return forward ? { start: anchor, end: focus } : { start: focus, end: anchor };
}

/** The selected cells (inclusive at both ends) of one line, or null when the line is outside the selection. */
function selectionCellsOnLine(
  range: { start: SelectionPoint; end: SelectionPoint },
  lineIndex: number,
): { from: number; to: number } | null {
  if (lineIndex < range.start.line || lineIndex > range.end.line) return null;
  return {
    from: lineIndex === range.start.line ? range.start.col : 0,
    to: lineIndex === range.end.line ? range.end.col : Number.POSITIVE_INFINITY,
  };
}

function selectedTranscriptText(selection: TranscriptSelection): string {
  const range = orderedSelection(selection);
  if (range === null) return "";
  const rows: string[] = [];
  const last = Math.min(range.end.line, selection.lines.length - 1);
  for (let lineIndex = range.start.line; lineIndex <= last; lineIndex += 1) {
    const cells = selectionCellsOnLine(range, lineIndex);
    if (cells === null) continue;
    const value = lineString(selection.lines[lineIndex] ?? []);
    let piece = "";
    for (const cluster of lineClusters(value)) {
      if (clusterCoversCells(cluster, cells.from, cells.to)) piece += value.slice(cluster.start, cluster.end);
    }
    rows.push(piece.trimEnd());
  }
  return rows.join("\n");
}

function highlightLineCells(line: Line, from: number, to: number, style: number): Line {
  const out: Line = [];
  let col = 0;
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = Math.max(at + 1, clusterEnd(packed));
      const width = clusterWidth(packed);
      const selected = col + Math.max(1, width) > from && col <= to;
      appendSpan(out, span.text.slice(at, end), selected ? style : span.style);
      col += width;
      at = end;
    }
  }
  return out;
}

/** The display lines with the visible part of the selection painted in `style`. */
function paintTranscriptSelection(
  lines: readonly Line[],
  selection: TranscriptSelection,
  offset: number,
  rows: number,
  style: number,
): readonly Line[] {
  const range = orderedSelection(selection);
  if (range === null) return lines;
  const first = Math.max(range.start.line, offset);
  const last = Math.min(range.end.line, offset + rows - 1, lines.length - 1);
  if (first > last) return lines;
  const painted = lines.slice();
  for (let lineIndex = first; lineIndex <= last; lineIndex += 1) {
    const cells = selectionCellsOnLine(range, lineIndex);
    const line = lines[lineIndex];
    if (cells !== null && line) painted[lineIndex] = highlightLineCells(line, cells.from, cells.to, style);
  }
  return painted;
}

function isWordCluster(value: string, cluster: CellCluster | undefined): boolean {
  return cluster !== undefined && /^[\p{L}\p{N}_-]/u.test(value.slice(cluster.start, cluster.end));
}

function wordCellsAt(value: string, col: number): { from: number; to: number } | null {
  const clusters = lineClusters(value);
  const index = clusters.findIndex((cluster) => col >= cluster.col && col < cluster.col + Math.max(1, cluster.width));
  if (!isWordCluster(value, clusters[index])) return null;
  let left = index;
  let right = index;
  while (isWordCluster(value, clusters[left - 1])) left -= 1;
  while (isWordCluster(value, clusters[right + 1])) right += 1;
  const first = clusters[left];
  const last = clusters[right];
  if (!first || !last) return null;
  return { from: first.col, to: last.col + Math.max(1, last.width) - 1 };
}

function isTestEnvironment(): boolean {
  return process.env.NODE_ENV === "test" || process.env.BUN_TEST === "1" || process.env.T3_TUI_TEST === "1";
}

/** OSC 52 (`frame.copy`) is not honored everywhere; on macOS also feed pbcopy so Cmd+V works at once. */
function copyToSystemClipboard(frame: Frame, value: string): void {
  frame.copy(value);
  if (process.platform !== "darwin" || isTestEnvironment() || !process.stdout.isTTY) return;
  try {
    const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(value);
    child.unref();
  } catch {
    // Best effort: the OSC 52 copy above already ran.
  }
}

/** Copies the current selection; returns the number of characters copied. */
function copyTranscriptSelection(frame: Frame, selection: TranscriptSelection): number {
  const value = selectedTranscriptText(selection);
  if (value.length === 0) return 0;
  copyToSystemClipboard(frame, value);
  const count = [...value].length;
  selection.copiedNotice = `Copied ${count} chars`;
  return count;
}

const requestedRunWork = new WeakMap<Frame, Set<string>>();

/**
 * Web's `useDeferredWorkLoading`: an open run fold loads the work the server left out of the history, however it was
 * opened, and once: a fold restored open, opened by an interruption or refetched asks again.
 */
function loadOpenRunWork(
  frame: Frame,
  threadKey: string,
  entries: ReturnType<typeof deriveThreadFeedProjection>["entries"],
  actions: TuiAppActions,
): void {
  if (actions.loadDeferredWork === undefined) return;
  const requested = requestedRunWork.get(frame) ?? new Set<string>();
  const open = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "run-fold" || !entry.expanded || entry.deferredWorkItemIds === undefined) continue;
    if (threadFeedRunWorkFailed(threadKey, entry.runId)) continue;
    const request = `${threadKey}\0${entry.runId}\0${entry.deferredWorkItemIds.join("\0")}`;
    open.add(request);
    if (requested.has(request)) continue;
    void actions.loadDeferredWork(entry.deferredWorkItemIds).then((loaded) => {
      if (loaded) return;
      setThreadFeedRunWorkFailed(threadKey, entry.runId, true);
      expansionVersion += 1;
      frame.redraw();
    });
  }
  requestedRunWork.set(frame, open);
}

/** What the turn and citation commands act on: the transcript drawn last. */
let transcriptNavigation: {
  readonly scrollKey: string;
  readonly messages: readonly FeedMessageSpan[];
  readonly selection: TranscriptSelection;
  readonly environmentId: string | undefined;
  readonly threadId: string | null;
} | null = null;

/**
 * Web's `thread.previousTurn` and `thread.nextTurn` (the minimap's `step`): from the turn in view, scroll to the
 * prompt before or after it. False when there is none, so the key keeps its other use.
 */
export function stepTranscriptTurn(direction: "previous" | "next"): boolean {
  const navigation = transcriptNavigation;
  const binding = navigation === null ? undefined : transcriptScrollBindings.get(navigation.scrollKey);
  if (navigation === null || binding === undefined) return false;
  const starts = navigation.messages.filter((message) => message.role === "user").map((message) => message.start);
  const atEnd = binding.isAtEnd();
  if (direction === "next" && atEnd) return false;
  const current = atEnd ? starts.length - 1 : Math.max(0, starts.findLastIndex((start) => start <= binding.offset()));
  const target = starts[direction === "previous" ? current - 1 : current + 1];
  if (target === undefined) return false;
  binding.scrollTo(target);
  return true;
}

/** The selected source text of one message, with the context web's selector keeps around it. */
function citationSelector(message: string, selected: string) {
  // Rows are wrapped and indented, so any run of whitespace matches any other.
  const words = selected.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const found = new RegExp(words.join("\\s+")).exec(message);
  // Markdown markup the rows hide can keep the words from matching; the citation then carries the words as shown.
  const source = found === null ? selected.trim() : message;
  const start = found?.index ?? 0;
  const text = found?.[0] ?? source;
  const end = start + text.length;
  const context = ASSISTANT_CITATION_CONTEXT_LENGTH;
  return { text, start, end, prefix: source.slice(Math.max(0, start - context), start), suffix: source.slice(end, end + context) };
}

/** Web's `chat.citeSelection`: a selection inside one reply goes into the composer as a citation. */
export function citeTranscriptSelection(actions: Pick<TuiAppActions, "insertComposerText">): boolean {
  const navigation = transcriptNavigation;
  const range = navigation === null ? null : orderedSelection(navigation.selection);
  if (navigation === null || range === null || navigation.threadId === null || navigation.environmentId === undefined) return false;
  const message = navigation.messages.find(
    (candidate) => candidate.role === "assistant" && range.start.line >= candidate.start && range.end.line < candidate.start + candidate.rows,
  );
  const selected = selectedTranscriptText(navigation.selection);
  if (message === undefined || !selected.trim() || actions.insertComposerText === undefined) return false;
  const selector = citationSelector(message.text, selected);
  if (selector.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH) return false;
  actions.insertComposerText(
    `${T3Shared.AssistantCitations.serializeAssistantCitation({
      version: 1,
      environmentId: navigation.environmentId,
      threadId: navigation.threadId,
      messageId: message.messageId,
      ...selector,
    } as AssistantCitation)} `,
  );
  clearTranscriptSelection(navigation.selection);
  return true;
}

function transcriptViewportOffset(threadKey: string): number {
  return transcriptScrollBindings.get(threadKey)?.offset() ?? 0;
}

function beginTranscriptSelectionPress(
  frame: Frame,
  selection: TranscriptSelection,
  viewport: Rect,
  threadKey: string,
  mouse: { readonly x: number; readonly y: number },
  pending: (() => void) | undefined,
): boolean {
  const lineIndex = transcriptViewportOffset(threadKey) + mouse.y - viewport.y;
  const line = selection.lines[lineIndex];
  if (line === undefined) return false;
  const point: SelectionPoint = {
    line: lineIndex,
    col: clamp(mouse.x - viewport.x, 0, Math.max(0, viewport.columns - 1)),
  };
  const now = Date.now();
  const previous = selection.lastClick;
  const sameCell = previous.line === point.line && previous.col === point.col;
  const count = sameCell && now - previous.time <= DOUBLE_CLICK_MS && previous.count < 3 ? previous.count + 1 : 1;
  selection.lastClick = { time: now, line: point.line, col: point.col, count };
  selection.pending = null;
  if (count >= 2) {
    const value = lineString(line);
    const cells =
      count === 2 ? wordCellsAt(value, point.col) : value.trim() ? { from: 0, to: widthOf(value) - 1 } : null;
    selection.dragging = false;
    if (cells === null) {
      clearTranscriptSelection(selection);
      return true;
    }
    selection.anchor = { line: point.line, col: cells.from };
    selection.focus = { line: point.line, col: cells.to };
    copyTranscriptSelection(frame, selection);
    return true;
  }
  selection.anchor = point;
  selection.focus = null;
  selection.dragging = true;
  selection.copiedNotice = null;
  selection.pending = pending ?? null;
  // The capture follows the drag wherever the pointer goes: leaving the viewport still extends
  // the selection (and auto-scrolls), the release always lands, and losing terminal focus ends it.
  capturePointer(frame, (captured) => {
    const cm = captured.mouse;
    if (!cm) return false;
    const currentViewport = selection.viewport;
    if (!currentViewport) return false;
    if (cm.action === "drag") return dragTranscriptSelection(selection, currentViewport, threadKey, cm);
    if (cm.action === "release") return releaseTranscriptSelection(frame, selection);
    return true;
  }, {
    onCancel: () => {
      selection.dragging = false;
      selection.pending = null;
    },
  });
  return true;
}

function dragTranscriptSelection(
  selection: TranscriptSelection,
  viewport: Rect,
  threadKey: string,
  mouse: { readonly x: number; readonly y: number },
): boolean {
  const { anchor } = selection;
  if (!selection.dragging || anchor === null) return false;
  const binding = transcriptScrollBindings.get(threadKey);
  let row = mouse.y - viewport.y;
  if (row < 0) {
    binding?.scrollTo(binding.offset() - 1);
    row = 0;
  } else if (row >= viewport.rows) {
    binding?.scrollTo(binding.offset() + 1);
    row = Math.max(0, viewport.rows - 1);
  }
  const point: SelectionPoint = {
    line: clamp((binding?.offset() ?? 0) + row, 0, Math.max(0, selection.lines.length - 1)),
    col: clamp(mouse.x - viewport.x, 0, Math.max(0, viewport.columns - 1)),
  };
  if (selection.focus === null && point.line === anchor.line && point.col === anchor.col) return true;
  selection.focus = point;
  selection.pending = null;
  return true;
}

function releaseTranscriptSelection(frame: Frame, selection: TranscriptSelection): boolean {
  if (!selection.dragging) return false;
  selection.dragging = false;
  const pending = selection.pending;
  selection.pending = null;
  if (hasTranscriptSelection(selection)) {
    if (copyTranscriptSelection(frame, selection) === 0) clearTranscriptSelection(selection);
    return true;
  }
  selection.anchor = null;
  if (pending) {
    // A click that activated a target is not the first half of a double-click: rapid
    // repeat clicks keep toggling the card or re-following the link.
    selection.lastClick.count = 0;
    pending();
  }
  return true;
}

/**
 * Routes press/drag/release over the transcript into the selection. `pending` is the click
 * action of the hit target under the pointer, deferred until release so a drag can start on it.
 */
function handleTranscriptSelectionMouse(
  frame: Frame,
  threadKey: string,
  key: Key,
  pending?: () => void,
): boolean {
  const mouse = key.mouse;
  if (!mouse) return false;
  const selection = transcriptSelectionFor(frame, threadKey);
  const viewport = selection.viewport;
  if (!viewport) return false;
  if (mouse.action === "press") {
    const inside =
      mouse.x >= viewport.x &&
      mouse.x < viewport.x + viewport.columns &&
      mouse.y >= viewport.y &&
      mouse.y < viewport.y + viewport.rows;
    if (mouse.button !== "left" || !inside) return false;
    return beginTranscriptSelectionPress(frame, selection, viewport, threadKey, mouse, pending);
  }
  if (mouse.action === "drag") return dragTranscriptSelection(selection, viewport, threadKey, mouse);
  if (mouse.action === "release") return releaseTranscriptSelection(frame, selection);
  return false;
}

interface TranscriptScrollBinding {
  readonly offset: () => number;
  readonly total: () => number;
  readonly scrollTo: (offset: number) => boolean;
  readonly scrollToEnd: () => boolean;
  readonly isAtEnd: () => boolean;
  rowsVisible: number;
}

interface TranscriptScrollPosition {
  offset: number;
  atEnd: boolean;
  total: number;
}

const transcriptScrollBindings = new Map<string, TranscriptScrollBinding>();
const transcriptScrollPositions = new Map<string, TranscriptScrollPosition>();
let activeTranscriptScrollKey = "default";
let previousTranscriptThreadKey: string | null = null;
/** The thread still to be opened at the user's last prompt (`openThreadsAtLastUserMessage`), until its messages arrive. */
let anchoringThreadKey: string | null = null;

function transcriptThreadKey(state: TuiAppState): string {
  return state.activeThreadId ?? "default";
}

function scrollTranscriptWheel(key: Key, state: TuiAppState, frame: Frame): boolean {
  const mouse = key.mouse;
  if (!mouse) return false;
  const delta = mouse.action === "scroll-up" ? -3 : mouse.action === "scroll-down" ? 3 : 0;
  if (delta === 0) return false;
  const binding = transcriptScrollBindings.get(transcriptThreadKey(state));
  if (!binding) return false;
  binding.scrollTo(binding.offset() + delta);
  frame.redraw();
  return true;
}

export interface TranscriptScrollController {
  scrollByRows(delta: number): boolean;
  scrollByPage(direction: -1 | 1): boolean;
  scrollToEnd(): boolean;
  isScrolledUp(): boolean;
  offset(): number;
}

export function transcriptScrollController(threadId?: string): TranscriptScrollController | null {
  const key = threadId ?? activeTranscriptScrollKey;
  const binding = transcriptScrollBindings.get(key);
  if (!binding) return null;
  return {
    scrollByRows(delta) {
      return binding.scrollTo(binding.offset() + delta);
    },
    scrollByPage(direction) {
      const page = Math.max(1, binding.rowsVisible - 1);
      return binding.scrollTo(binding.offset() + direction * page);
    },
    scrollToEnd() {
      return binding.scrollToEnd();
    },
    isScrolledUp() {
      return !binding.isAtEnd();
    },
    offset() {
      return binding.offset();
    },
  };
}

export function scrollTranscriptByPage(direction: -1 | 1, threadId?: string): boolean {
  return transcriptScrollController(threadId)?.scrollByPage(direction) ?? false;
}

export function scrollTranscriptToEnd(threadId?: string): boolean {
  return transcriptScrollController(threadId)?.scrollToEnd() ?? false;
}

export function isTranscriptScrolledUp(threadId?: string): boolean {
  return transcriptScrollController(threadId)?.isScrolledUp() ?? false;
}

function transcriptKeyScope(id: string): boolean {
  if (id.startsWith("t3-thread-details")) return false;
  return (
    id.startsWith("composer") ||
    id.startsWith("t3-composer") ||
    id.startsWith("transcript") ||
    id.startsWith("t3-tool-cards") ||
    id.startsWith("t3-thread") ||
    id.startsWith("t3-feed-action")
  );
}

export function installTranscriptScrollKeys(frame: Frame): void {
  for (const focusable of frame.focusables) {
    if (!transcriptKeyScope(focusable.id)) continue;
    const original = focusable.keys;
    focusable.keys = (key: Key) => {
      if (key.name === "pageup" && !key.ctrl) {
        return scrollTranscriptByPage(-1) || original(key);
      }
      if (key.name === "pagedown" && !key.ctrl) {
        return scrollTranscriptByPage(1) || original(key);
      }
      if (key.alt && key.name === "up") {
        return (transcriptScrollController()?.scrollByRows(-3) ?? false) || original(key);
      }
      if (key.alt && key.name === "down") {
        return (transcriptScrollController()?.scrollByRows(3) ?? false) || original(key);
      }
      return original(key);
    };
  }
}

function installThreadViewKeys(frame: Frame, state: TuiAppState, actions: TuiAppActions): void {
  for (const focusable of frame.focusables) {
    const original = focusable.keys;
    focusable.keys = (key: Key) => {
      const selection = transcriptSelectionFor(frame, transcriptThreadKey(state));
      if (hasTranscriptSelection(selection) && key.alone && !key.alt && !focusable.id.startsWith("t3-thread-find")) {
        if (key.name === "escape") {
          clearTranscriptSelection(selection);
          return true;
        }
        const transcriptFocused =
          focusable.id.startsWith("transcript") ||
          focusable.id.startsWith("t3-transcript") ||
          focusable.id.startsWith("t3-feed-action");
        const copyKey = key.ctrl ? key.base === "c" : key.name === "char" && key.text === "c";
        if (copyKey && transcriptFocused) {
          copyTranscriptSelection(frame, selection);
          return true;
        }
      }
      if (
        ((key.ctrl && !key.alt) || (key.alt && !key.ctrl)) &&
        key.alone &&
        (key.base === "i" || key.text === "i")
      ) {
        toggleThreadDetailsOpen(state, actions, frame);
        return true;
      }
      const historyKey =
        key.alone &&
        !key.ctrl &&
        !key.alt &&
        (key.name === "enter" || (key.name === "char" && key.text === "l"));
      const canLoadHistory =
        state.historyLoading !== true &&
        (state.hasEarlierHistory === true || (Boolean(state.historyError) && (state.historyGaps?.length ?? 0) === 0));
      if (
        historyKey &&
        canLoadHistory &&
        focusable.id.startsWith("transcript") &&
        (transcriptScrollController()?.offset() ?? 1) === 0
      ) {
        actions.loadEarlierHistory?.();
        return true;
      }
      return original(key);
    };
  }
}

// ── Feed line memoization ───────────────────────────────────────────────────
// Building the feed re-renders every message's markdown. Scrolling, dragging a selection,
// hovering, or opening Settings leaves its inputs untouched, so those redraws reuse the
// last result. Anything that does change the rendered rows is part of the key.

const FEED_CACHE_CAPACITY = 8;
const SPINNER_TICK_MS = 125;

let detailsVersion = 0;
let copyVersion = 0;
let expansionVersion = 0;

export const threadFeedCacheStats = { hits: 0, misses: 0 };

/** Inputs every feed entry's rows share; while they hold, each entry keeps the rows it last rendered. */
interface FeedContextKey {
  readonly columns: number;
  readonly polarity: T3Styles["polarity"];
  readonly graphics: boolean;
  readonly frameStyles: Frame["styles"];
  readonly frameTheme: Frame["theme"];
  readonly threadId: TuiAppState["activeThreadId"];
  readonly workspaceCwd: string | undefined;
  readonly serverConfig: TuiAppState["serverConfig"];
  readonly provider: string | null;
  readonly highlighter: SyntaxHighlighter | undefined;
  readonly highlighterVersion: number;
  readonly renderMarkdownLines: T3AppRenderOptions["renderMarkdownLines"];
  readonly detailsVersion: number;
  readonly copyVersion: number;
  readonly expansionVersion: number;
  readonly copyFlash: string;
  readonly threadLinkVersion: string;
  readonly subagents: unknown;
  readonly messageActions: string;
  readonly shellRunner: boolean;
  readonly timestampFormat: string;
  /** Message timestamps read `yesterday at` relative to today. */
  readonly day: number;
  readonly requestCards: TuiAppState["requestCards"];
}

interface FeedLinesCacheKey {
  readonly context: FeedContextKey;
  readonly entries: ThreadFeedProjection["entries"];
  /** The latest run by value: the projection derives a fresh object every frame. */
  readonly latestRun: string;
  readonly activeWorkStartedAt: ThreadFeedProjection["activeWorkStartedAt"];
  readonly checkpoints: TuiAppState["checkpoints"];
  readonly projectionCheckpoints: unknown;
  readonly hasEarlierHistory: boolean;
  readonly historyGaps: TuiAppState["historyGaps"];
  /** The gap row reads `Loading…` and shows a failed load. */
  readonly historyLoading: boolean;
  readonly historyError: TuiAppState["historyError"];
  readonly activeRunActive: boolean;
  readonly commandOutput: string;
  readonly spinnerTick: number;
  readonly worktreeSetup: TuiAppState["worktreeSetup"];
  readonly worktreeSetupTick: number;
}

interface FeedLinesCacheEntry {
  readonly key: FeedLinesCacheKey;
  readonly value: ThreadFeedLines;
  readonly entryCache: ThreadFeedEntryCache;
}

const feedLinesCache = new Map<string, FeedLinesCacheEntry>();

function sameFields<T extends object>(a: T, b: T): boolean {
  return (Object.keys(a) as (keyof T)[]).every((name) => Object.is(a[name], b[name]));
}

function feedLinesKeyEquals(a: FeedLinesCacheKey, b: FeedLinesCacheKey): boolean {
  if (a.entries.length !== b.entries.length || a.entries.some((entry, index) => entry !== b.entries[index])) {
    return false;
  }
  return (
    sameFields(a.context, b.context) &&
    (Object.keys(a) as (keyof FeedLinesCacheKey)[]).every(
      (name) => name === "entries" || name === "context" || Object.is(a[name], b[name]),
    )
  );
}

function latestRunSignature(run: ThreadFeedProjection["latestRun"]): string {
  return run === null ? "" : `${run.runId}\0${run.status}\0${run.startedAt ?? ""}\0${run.completedAt ?? ""}`;
}

function localDayIndex(nowMs: number): number {
  return Math.floor((nowMs - new Date(nowMs).getTimezoneOffset() * 60_000) / 86_400_000);
}

function memoizedThreadFeedLines(
  threadKey: string,
  input: Parameters<typeof buildThreadFeedLines>[0],
): ThreadFeedLines {
  const { state, projection, frame, options, styles } = input;
  const nowMs = Date.now();
  const context: FeedContextKey = {
    columns: input.columns,
    polarity: styles.polarity,
    graphics: frame.graphics === true,
    frameStyles: frame.styles,
    frameTheme: frame.theme,
    threadId: state.activeThreadId,
    workspaceCwd: transcriptWorkspaceCwd(state),
    serverConfig: state.serverConfig,
    provider: state.composerControls?.provider ?? state.settings.defaultProvider ?? null,
    highlighter: options.highlighter,
    highlighterVersion: options.highlighter ? highlighterVersion(options.highlighter) : 0,
    renderMarkdownLines: options.renderMarkdownLines,
    detailsVersion,
    copyVersion,
    expansionVersion,
    copyFlash: `${activeMarkdownCodeCopyKeys()}\0${messageCopyFlashSignature(frame)}`,
    threadLinkVersion: threadLinkVersionOf(state),
    subagents: state.activeTurnSubagents ?? state.activeThreadProjection?.subagents ?? null,
    messageActions: [
      input.actions?.forkFromRun !== undefined,
      input.actions?.replyToResponse !== undefined,
      input.actions?.insertComposerText !== undefined,
    ].join(","),
    shellRunner: markdownShellRunnerRegistered(),
    timestampFormat: state.clientSettings?.timestampFormat ?? "locale",
    day: localDayIndex(nowMs),
    requestCards: state.requestCards,
  };
  const key: FeedLinesCacheKey = {
    context,
    entries: projection.entries,
    latestRun: latestRunSignature(projection.latestRun),
    activeWorkStartedAt: projection.activeWorkStartedAt,
    checkpoints: state.checkpoints,
    projectionCheckpoints: state.activeThreadProjection?.checkpoints,
    hasEarlierHistory: state.hasEarlierHistory === true,
    historyGaps: state.historyGaps,
    historyLoading: state.historyLoading === true,
    historyError: state.historyError,
    activeRunActive: state.activeRunActive === true,
    commandOutput: threadFeedCommandOutputSignature(state, projection),
    spinnerTick: threadFeedHasLiveSpinner(projection) ? Math.floor(nowMs / SPINNER_TICK_MS) : 0,
    worktreeSetup: state.worktreeSetup,
    worktreeSetupTick: state.worktreeSetup?.snapshot.phase === "running" ? Math.floor(nowMs / 1000) : 0,
  };
  const cached = feedLinesCache.get(threadKey);
  if (cached && feedLinesKeyEquals(cached.key, key)) {
    threadFeedCacheStats.hits += 1;
    feedLinesCache.delete(threadKey);
    feedLinesCache.set(threadKey, cached);
    if (key.spinnerTick !== 0) scheduleThrottledSpinnerRedraw(frame);
    return cached.value;
  }
  threadFeedCacheStats.misses += 1;
  // Entries keep their rows while the shared inputs hold, so a new message or a spinner tick redraws only what changed.
  const entryCache =
    cached !== undefined && sameFields(cached.key.context, context) ? cached.entryCache : createThreadFeedEntryCache();
  const value = buildThreadFeedLines({ ...input, entryCache });
  feedLinesCache.delete(threadKey);
  feedLinesCache.set(threadKey, { key, value, entryCache });
  if (feedLinesCache.size > FEED_CACHE_CAPACITY) {
    const oldest = feedLinesCache.keys().next();
    if (!oldest.done) feedLinesCache.delete(oldest.value);
  }
  return value;
}

function runThreadFeedAction(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  action: ThreadFeedAction,
  options: T3AppRenderOptions = {},
): void {
  const key = transcriptThreadKey(state);
  switch (action.kind) {
    case "load-history-gap":
      if (state.historyLoading !== true) actions.loadEarlierHistory?.(action.seamItemId);
      return;
    case "toggle-work-group":
      toggleThreadFeedWorkGroup(key, action.groupId);
      expansionVersion += 1;
      frame.redraw();
      return;
    case "toggle-run-fold": {
      // A failed open fold retries instead of closing; the next draw loads it again.
      const retrying = threadFeedRunWorkFailed(key, action.runId) && isThreadFeedRunExpanded(key, action.runId);
      if (!retrying) toggleThreadFeedRunFold(key, action.runId);
      setThreadFeedRunWorkFailed(key, action.runId, false);
      expansionVersion += 1;
      frame.redraw();
      return;
    }
    case "toggle-work-entry":
      toggleThreadFeedWorkEntry(key, action.workEntryId);
      expansionVersion += 1;
      frame.redraw();
      return;
    case "toggle-user-message":
      toggleThreadFeedUserMessage(key, action.messageId);
      expansionVersion += 1;
      frame.redraw();
      return;
    case "toggle-disclosure":
      toggleThreadFeedDisclosure(key, action.disclosureId);
      expansionVersion += 1;
      frame.redraw();
      return;
    case "open-diff": {
      getRightPanelStoreForIntegrationKey(actions).open(rightPanelThreadKeyFor(state), "diff");
      if (!state.diffDrawerVisible) actions.toggleDiffDrawer();
      frame.redraw();
      return;
    }
    case "implement-plan":
    case "retry-prompt":
      actions.submitComposer(action.prompt);
      return;
    case "open-child-thread":
      actions.selectThread(action.threadId);
      return;
    case "stop-subagent":
      if (actions.stopSubagent) {
        actions.stopSubagent({ threadId: state.activeThreadId ?? undefined, itemId: action.itemId });
      } else if (actions.stopWorkflow) {
        actions.stopWorkflow({ threadId: state.activeThreadId ?? "", subagentId: action.itemId });
      } else {
        actions.stopActiveRun?.();
      }
      return;
    case "copy-text":
      copyToSystemClipboard(frame, action.text);
      return;
    case "copy-message":
    case "copy-prompt-link": {
      copyToSystemClipboard(frame, action.text);
      const flashKey = `${action.kind === "copy-message" ? "copy" : "link"}:${action.messageId}`;
      flashMessageCopied(frame, flashKey, () => {
        copyVersion += 1;
        frame.redraw();
      });
      copyVersion += 1;
      frame.redraw();
      return;
    }
    case "edit-from-here":
      if (state.activeThreadId === null) return;
      actions.setModal({
        kind: "revert-confirm",
        threadId: state.activeThreadId,
        messageId: action.messageId,
        turnCount: action.turnCount,
        promptText: action.promptText,
        ...(action.checkpointId === undefined ? {} : { checkpointId: action.checkpointId }),
        ...(action.scopeId === undefined ? {} : { scopeId: action.scopeId }),
      });
      return;
    case "fork-from-response":
      if (state.activeThreadId === null) return;
      void actions.forkFromRun?.({
        sourceThreadId: state.activeThreadId,
        runId: action.runId,
        ...(action.title === undefined ? {} : { title: action.title }),
      });
      return;
    case "reply-to-response":
      if (actions.replyToResponse) {
        if (state.activeThreadId === null) return;
        actions.replyToResponse({ threadId: state.activeThreadId, messageId: action.messageId, text: action.text });
      } else {
        const quoted = action.text.split("\n").map((row) => `> ${row}`.trimEnd()).join("\n");
        actions.insertComposerText?.(`${quoted}\n\n`);
      }
      return;
    case "feedback-request":
      runFeedbackRequestAction(action, actions.feedbackRequest);
      return;
    case "mcp-sign-in":
      runMcpSignInAction(action, actions.mcpSignIn);
      return;
    case "worktree-setup": {
      const threadKey = String(action.threadId);
      if (action.op === "details" || action.op === "background-chip") {
        if (action.op === "details") toggleWorktreeSetupDetails(threadKey);
        else toggleBackgroundSetupChip(threadKey);
        expansionVersion += 1;
        frame.redraw();
      } else if (action.op === "cancel") {
        void actions.cancelWorktreeSetup?.(threadKey);
      } else if (action.op === "work-locally") {
        void actions.worktreeSetupWorkLocally?.(threadKey);
      } else if (action.terminalId !== undefined) {
        options.openTerminalTab?.(action.terminalId);
        frame.redraw();
      }
      return;
    }
    case "open-url": {
      if (options.onOpenExternalUrl) {
        options.onOpenExternalUrl(action.url);
        return;
      }
      const opener = (frame as Frame & { open?: (url: string) => void }).open;
      if (opener) opener(action.url);
      else copyToSystemClipboard(frame, action.url);
      return;
    }
  }
}

function runMarkdownLinkTarget(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  options: T3AppRenderOptions,
  target: T3MarkdownLinkTarget,
): void {
  if (target.kind === "details-toggle") {
    toggleMarkdownDetailsOpen(target.detailsKey, target.open);
    detailsVersion += 1;
    frame.redraw();
    return;
  }
  if (target.kind === "artifact-template") {
    const prompt = T3Shared.CodexArtifactTemplates.codexArtifactTemplatePromptToAppend(state.composerDraft ?? "", target.template);
    if (prompt !== null) actions.insertComposerText?.(prompt);
    return;
  }
  if (target.kind === "workspace-file") {
    const workspaceCwd = transcriptWorkspaceCwd(state);
    const insideWorkspace =
      workspaceCwd !== undefined &&
      (target.path === workspaceCwd || target.path.startsWith(`${workspaceCwd.replace(/\/$/, "")}/`));
    // The right panel keys files, tabs and `[View diff]` by workspace-relative path, like `diffFiles`.
    const relativePath = insideWorkspace ? relative(workspaceCwd, target.path) : "";
    if (!insideWorkspace || relativePath === "") {
      if (options.onOpenFile) {
        options.onOpenFile(target.path, target.line, target.endLine);
      } else if (options.onOpenExternalUrl) {
        options.onOpenExternalUrl(pathToFileURL(target.path).href);
      } else {
        copyToSystemClipboard(frame, target.path);
      }
      return;
    }
    if (state.clientSettings?.fileLinkOpenTarget !== "panel" && !target.path.endsWith("/")) {
      actions.setModal({ kind: "file-preview", workspaceRoot: workspaceCwd, relativePath, line: target.line ?? null });
    } else {
      openFileInSidePanel(state, actions, relativePath, target.line ?? null);
    }
    frame.redraw();
    return;
  }
  if (target.kind === "workflow-run") {
    actions.setActiveView?.("workflows");
    return;
  }
  if (target.kind === "thread") {
    actions.selectThread(target.threadId);
    return;
  }
  if (target.kind === "citation") {
    if (target.citation.threadId && target.citation.threadId !== state.activeThreadId) {
      actions.selectThread(target.citation.threadId);
    }
    return;
  }
  if (target.kind === "composer-context") {
    if (target.contextKind === "file" && options.onOpenFile) {
      options.onOpenFile(target.contextId);
    }
    return;
  }
  const url = target.kind === "external-url" ? target.url : "";
  if (!url) return;
  if (options.onOpenExternalUrl) options.onOpenExternalUrl(url);
  else copyToSystemClipboard(frame, url);
}

// ── Scrollable "Load earlier turns" banner ─────────────────────────────────

interface HistoryBanner {
  readonly kind: "load" | "loading" | "error";
  readonly line: Line;
  /** Width of the right-aligned `[Retry]` button, error banners only. */
  readonly retryWidth: number;
}

const LOAD_EARLIER_LABEL = "↑ Load earlier turns";
const RETRY_LABEL = "[Retry]";

function historyBannerFor(state: TuiAppState, columns: number, styles: T3Styles): HistoryBanner | null {
  // With nothing older than the loaded history, loading and errors belong to the gap, and its row shows them.
  if (state.hasEarlierHistory !== true && (state.historyGaps?.length ?? 0) > 0) return null;
  if (state.historyLoading === true) {
    return { kind: "loading", line: [{ text: truncate("⟳ Loading earlier turns…", columns), style: styles.approval }], retryWidth: 0 };
  }
  if (state.historyError) {
    const retryWidth = widthOf(RETRY_LABEL);
    const prefix = truncate(`⚠ Failed to load earlier turns: ${state.historyError}`, Math.max(1, columns - retryWidth - 2));
    return {
      kind: "error",
      // The clickable `[Retry]` button is drawn directly by `ActionButton` at the right edge of row 0.
      line: [{ text: prefix, style: styles.approval }],
      retryWidth,
    };
  }
  if (state.hasEarlierHistory === true) {
    return { kind: "load", line: [{ text: LOAD_EARLIER_LABEL, style: styles.accent }], retryWidth: 0 };
  }
  return null;
}

const bannerLinesCache = new WeakMap<Line[], Map<string, Line[]>>();

/** `[banner, ...lines]`, memoized per source array so scrolling never re-spreads a long transcript. */
function linesWithBanner(lines: Line[], banner: HistoryBanner): Line[] {
  let byBanner = bannerLinesCache.get(lines);
  if (!byBanner) {
    byBanner = new Map();
    bannerLinesCache.set(lines, byBanner);
  }
  const key = `${banner.kind}\0${banner.line.map((span) => span.text).join("")}`;
  let shifted = byBanner.get(key);
  if (!shifted) {
    shifted = [banner.line, ...lines];
    byBanner.set(key, shifted);
  }
  return shifted;
}

// ── Draft hero ──────────────────────────────────────────────────────────────

interface HeroTarget {
  readonly line: number;
  readonly column: number;
  readonly columns: number;
  readonly label: string;
  readonly press: () => void;
}

interface HeroLines {
  readonly lines: Line[];
  readonly targets: HeroTarget[];
}

/** Lays out centered hero rows, recording where each clickable part landed. */
function layoutHero(
  rows: readonly (readonly { readonly text: string; readonly style: number; readonly press?: () => void; readonly label?: string }[])[],
  columns: number,
  height: number,
): HeroLines {
  const top = Math.max(0, Math.floor((height - rows.length) / 2) - 1);
  const lines: Line[] = Array.from({ length: top }, (): Line => []);
  const targets: HeroTarget[] = [];
  for (const parts of rows) {
    const used = parts.reduce((sum, part) => sum + widthOf(part.text), 0);
    const pad = Math.max(0, Math.floor((columns - used) / 2));
    let column = pad;
    for (const part of parts) {
      const width = widthOf(part.text);
      if (part.press !== undefined) {
        targets.push({ line: lines.length, column, columns: width, label: part.label ?? part.text, press: part.press });
      }
      column += width;
    }
    lines.push([...(pad > 0 ? [{ text: " ".repeat(pad), style: 0 }] : []), ...parts.map(({ text, style }) => ({ text, style }))]);
  }
  return { lines, targets };
}

/** The upstream empty-draft hero: `What should we build in [Project ▾]?`, the pill reopening the project picker. */
function draftHeroLines(
  draft: ActiveDraftViewState,
  actions: TuiAppActions,
  columns: number,
  rows: number,
  styles: T3Styles,
): HeroLines {
  const press = () =>
    actions.openNewThreadDialog?.({
      forcePicker: true,
      retargetDraftId: draft.draftId,
      initialProjectId: draft.projectId,
    });
  const lead = "What should we build in ";
  const roomForTitle = Math.max(4, columns - widthOf(lead) - 5);
  const pillFor = (room: number) => `[${truncate(draft.projectTitle || "Project", room)} ▾]`;
  const pill = pillFor(roomForTitle);
  const pillPart = { text: pill, style: styles.pillSurface, press, label: `Project ${draft.projectTitle}` };
  if (widthOf(lead) + widthOf(pill) + 1 <= columns && roomForTitle >= widthOf(draft.projectTitle || "Project")) {
    return layoutHero([[{ text: lead, style: styles.accent }, pillPart, { text: "?", style: styles.accent }]], columns, rows);
  }
  return layoutHero(
    [
      [{ text: "What should we build?", style: styles.accent }],
      [{ ...pillPart, text: pillFor(Math.max(4, columns - 6)) }],
    ],
    columns,
    rows,
  );
}

/** Shown when there is nothing to work in yet: no project, no thread, no draft (web's `NoProjectsHero`). */
function noProjectsHeroLines(
  actions: TuiAppActions,
  columns: number,
  rows: number,
  styles: T3Styles,
): HeroLines {
  const addProject = () => {
    if (actions.openAddProjectModal) actions.openAddProjectModal();
    else actions.setModal({ kind: "add-project" });
  };
  // `Start without a project` only where an environment offers a scratch folder (web's `scratchTargetEnvironmentId`).
  const scratchEnvironmentId = actions.startScratchThread === undefined ? null : (actions.scratchEnvironmentId?.() ?? null);
  const addPill = { text: "[+ Add project]", style: styles.pillSurface, press: addProject, label: "Add project" };
  const scratchPill = scratchEnvironmentId === null
    ? null
    : {
        text: "[Start without a project]",
        style: styles.pillSurface,
        press: () => void actions.startScratchThread?.(scratchEnvironmentId),
        label: "Start without a project",
      };
  const sideBySide = scratchPill !== null && widthOf(addPill.text) + 2 + widthOf(scratchPill.text) <= columns;
  return layoutHero(
    [
      [{ text: "What should we work on?", style: styles.accent }],
      [{ text: scratchPill === null ? "Add a project to start your first thread." : "Add a project, or start without one.", style: styles.muted }],
      [],
      sideBySide ? [addPill, { text: "  ", style: 0 }, scratchPill] : [addPill],
      ...(scratchPill === null || sideBySide ? [] : [[scratchPill]]),
    ],
    columns,
    rows,
  );
}

/** Honest status for an app that is not connected yet; never claims a connection. */
function offlineHeroLines(
  state: TuiAppState,
  actions: TuiAppActions,
  columns: number,
  rows: number,
  styles: T3Styles,
): HeroLines {
  const { phase } = state.connection;
  const settled = phase === "error" || phase === "disconnected";
  const notice = emptyThreadNoticeLines(state, styles).map((line) => line.map((span) => ({ ...span, text: span.text.trim() })));
  return layoutHero(
    [
      ...notice,
      ...(settled
        ? [[], [{ text: "[Reconnect]", style: styles.pillSurface, press: () => actions.reconnect(), label: "Reconnect" }]]
        : []),
    ],
    columns,
    rows,
  );
}

// ── Thread error banner ─────────────────────────────────────────────────────

const dismissedThreadErrors = new Map<string, string>();
const THREAD_ERROR_MAX_ROWS = 3;
const DISMISS_LABEL = "[×]";

/** Providers return `{"error":{"message":"…"}}` payloads; show the message, not the JSON. */
export function unwrapThreadErrorMessage(raw: string, depth = 0): string {
  const trimmed = raw.trim();
  if (depth < 3 && trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      const error = parsed.error;
      const nested =
        typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : typeof error === "string"
            ? error
            : typeof parsed.message === "string"
              ? parsed.message
              : undefined;
      if (nested !== undefined && nested.trim()) return unwrapThreadErrorMessage(nested, depth + 1);
    } catch {
      // Not JSON after all: show it as written.
    }
  }
  return trimmed;
}

export function threadErrorBannerLines(
  runtime: ThreadFeedProjection["runtime"],
  columns: number,
  dismissed: string | undefined,
): { readonly rows: readonly string[]; readonly usage: boolean; readonly raw: string } | null {
  const raw = runtime?.lastError;
  if (!raw || dismissed === raw) return null;
  const usage = runtime.lastErrorClass === "usage_limit";
  // Web's banner has no title: the icon tells a usage limit from a failure.
  const wrapped = wrap(`${usage ? "⚠" : "✗"} ${unwrapThreadErrorMessage(raw)}`, Math.max(4, columns - widthOf(DISMISS_LABEL) - 2));
  const rows = wrapped.slice(0, THREAD_ERROR_MAX_ROWS);
  if (wrapped.length > rows.length) rows[rows.length - 1] = `${truncate(rows[rows.length - 1] ?? "", Math.max(4, columns - widthOf(DISMISS_LABEL) - 3))}…`;
  return { rows, usage, raw };
}

/** Compact activity summary shown in the scroll-to-end pill. */
function jumpToLatestPill(state: TuiAppState, projection: ThreadFeedProjection, columns: number): string {
  const summary =
    projection.activeWorkStartedAt !== null || state.activeRunActive === true
      ? "Working"
      : state.pendingApproval
        ? "Approval needed"
        : state.pendingUserInput || state.pendingSecretRequest
          ? "Input needed"
          : "";
  const pill = summary ? `[↓ Jump to latest · ${summary}]` : "[↓ Jump to latest]";
  return widthOf(pill) + 2 <= columns ? pill : "[↓ Jump to latest]";
}

// ── Kitty overlays ──────────────────────────────────────────────────────────

/** Overlays recorded by feed rows plus the ones markdown attached to rendered lines, as `[line, column]` anchored boxes. */
function collectVisibleOverlays(
  lines: readonly Line[],
  feedOverlays: readonly FeedImageOverlay[],
  offset: number,
  rows: number,
): readonly FeedImageOverlay[] {
  const visible: FeedImageOverlay[] = [];
  const viewEnd = offset + rows;
  const consider = (overlay: FeedImageOverlay) => {
    if (overlay.rows <= 1) {
      if (overlay.line >= offset && overlay.line < viewEnd) visible.push(overlay);
      return;
    }
    if (overlay.line < viewEnd && overlay.line + overlay.rows > offset) visible.push(overlay);
  };
  for (const overlay of feedOverlays) consider(overlay);
  const scanStart = Math.max(0, offset - 8);
  for (let index = scanStart; index < Math.min(lines.length, viewEnd); index += 1) {
    const line = lines[index];
    if (!line) continue;
    for (const target of markdownImageOverlayLineTargets(line)) {
      consider({ line: index, column: target.column, columns: target.columns, rows: target.rows, source: target.source });
    }
  }
  return visible;
}

const RGB_FLAG = 0x1000000;

/** The opaque `#rrggbb` background already painted under an overlay (a selection, a card), if any; the transparent canvas has none. */
function paintedSurfaceBg(frame: Frame, rect: Rect): `#${string}` | undefined {
  if (rect.x < 0 || rect.y < 0 || rect.x >= frame.cells.columns || rect.y >= frame.cells.rows) return undefined;
  const value = frame.styles.backgrounds[frame.cells.styles[rect.y * frame.cells.columns + rect.x] ?? 0];
  if (value === undefined || value < 0 || (value & RGB_FLAG) === 0) return undefined;
  return `#${(value & 0xffffff).toString(16).padStart(6, "0")}`;
}

function drawOverlays(
  frame: Frame,
  viewport: Rect,
  overlays: readonly FeedImageOverlay[],
  offset: number,
  styles: T3Styles,
): void {
  if (frame.graphics !== true) return;
  const viewEnd = offset + viewport.rows;
  for (const overlay of overlays) {
    if (overlay.column < 0 || overlay.column + overlay.columns > viewport.columns) continue;
    const clippedStart = Math.max(overlay.line, offset);
    const clippedEnd = Math.min(overlay.line + overlay.rows, viewEnd);
    const visibleRows = clippedEnd - clippedStart;
    if (visibleRows <= 0) continue;
    const rect: Rect = {
      x: viewport.x + overlay.column,
      y: viewport.y + clippedStart - offset,
      columns: overlay.columns,
      rows: visibleRows,
    };
    const isPartial = clippedStart > overlay.line || visibleRows < overlay.rows;
    if (isPartial && overlay.source.kind !== "image") continue;
    const surfaceBg = paintedSurfaceBg(frame, rect);
    drawOverlaySource(frame, rect, overlay.source, {
      polarity: styles.polarity,
      ...(surfaceBg === undefined ? {} : { surfaceBg }),
      ...(isPartial
        ? { crop: { startRow: clippedStart - overlay.line, visibleRows, totalRows: overlay.rows } }
        : {}),
    });
  }
}

/** Upstream `chatCanvasLayout`: the chat lane is capped and centered on the canvas. */
const MAX_CHAT_COLUMNS = 108;
const DETAILS_CARD_CLEARANCE = 2;

/** The centered chat lane, centered in the area left of the Thread Details card when they would meet. */
function chatLane(inner: Rect, card: Rect | null): { readonly x: number; readonly columns: number } {
  const columns = Math.min(inner.columns, MAX_CHAT_COLUMNS);
  const centered = inner.x + Math.floor((inner.columns - columns) / 2);
  if (card === null) return { x: centered, columns };
  const right = card.x - DETAILS_CARD_CLEARANCE;
  if (centered + columns <= right) return { x: centered, columns };
  const available = Math.max(20, right - inner.x);
  const width = Math.min(columns, available);
  return { x: inner.x + Math.floor((available - width) / 2), columns: width };
}

export function renderThreadView(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  actions: TuiAppActions,
  styles: T3Styles,
  options: T3AppRenderOptions = {},
): void {
  if (rect.columns < 4 || rect.rows < 4) return;
  // The thread is a borderless painted canvas: no pane title and no header row, only a one-cell inset.
  paint(frame, rect, styles.pane);
  const inner: Rect = { x: rect.x + 1, y: rect.y, columns: Math.max(0, rect.columns - 2), rows: rect.rows };
  if (inner.columns < 4 || inner.rows < 4) return;

  registerMarkdownShellRunner(
    actions.runShellCommandInTerminal === undefined ? null : (command) => actions.runShellCommandInTerminal?.(command),
  );
  const latest = latestAssistantText(state);
  const copyLatest = () => {
    if (latest) copyToSystemClipboard(frame, latest);
  };
  const allTools = state.messages.flatMap((message) => message.tools ?? []);
  const feedProjection = deriveThreadFeedProjection(state);
  const useUpstreamFeed = (state.feedEntries?.length ?? 0) > 0 || feedProjection.entries.length > 0;

  ThreadFind.Root(frame, { id: "t3-thread-find-controller", label: "Thread find" }, (find) => {
    // A search result asked for find on this thread (web's `openThreadFindOnQuery`): it opens on the query, at the result's message.
    const pendingFind = state.pendingThreadFind;
    if (pendingFind !== undefined && pendingFind.threadId === state.activeThreadId) {
      find.api.setQuery(pendingFind.find.query);
      find.api.setStart(pendingFind.find.start ?? null);
      find.api.open(frame);
      actions.clearPendingThreadFind?.();
    }
    const findRows = find.state.open ? 1 : 0;
    // Thread Details is a static, content-sized card at the top-right; the chat lane steps aside for it only where they meet.
    const detailsRect = measureInlineThreadDetailsRect(inner, state, actions, findRows);
    const fullLane = chatLane(inner, null);
    const cardLane = chatLane(inner, detailsRect);
    const laneAt = (y: number) => (detailsRect !== null && y < detailsRect.y + detailsRect.rows ? cardLane : fullLane);
    const work = { x: fullLane.x, y: inner.y, columns: fullLane.columns, rows: inner.rows };
    Textarea.Root(
      frame,
      {
        id: "composer",
        label: "Composer",
        value: state.composerDraft,
        placeholder: "Ask anything...",
        onValueChange: (value) => actions.updateComposerDraft(value),
        onSubmit: (value) => {
          actions.submitComposer(value);
          scrollTranscriptToEnd(transcriptThreadKey(state));
        },
      },
      (composer) => {
        const customRows =
          typeof options.composerRows === "function"
            ? options.composerRows(state)
            : (options.composerRows ?? 3);
        const maximumComposerRows = Math.max(1, Math.min(7, work.rows));
        const minimumComposerRows = options.renderComposer
          ? Math.min(5, maximumComposerRows)
          : Math.min(2, maximumComposerRows);
        const composerRowsFor = (columns: number) => {
          const defaultRows = composer.api.rows(Math.max(10, columns - 5));
          const desiredRows = options.renderComposer ? Math.max(1, customRows) : defaultRows + 1;
          return clamp(desiredRows, minimumComposerRows, maximumComposerRows);
        };
        // Keep the composer aligned and centered with the active chat lane so it never shifts off-axis from the feed.
        const composerLane = cardLane;
        const composerRows = composerRowsFor(composerLane.columns);
        const threadKey = transcriptThreadKey(state);
        const queueRows = queuedTrayRowCount(threadKey, feedProjection.queueWorkflow, state);
        // The attachments (and a held send's banner) sit under the queue, directly above the composer.
        const attachmentRows = attachmentTrayRows(state, cardLane.columns, actions);
        const trayRows = queueRows + attachmentRows;
        // Web's branch toolbar sits under the composer: one row, when the terminal has room for it.
        const toolbarRows = work.rows >= composerRows + trayRows + 8 ? branchToolbarRowCount(state) : 0;
        // Web's branch-changed notice: one row above the composer's tray.
        const branchBanner = branchMismatchBanner(state);
        const chipRows = worktreeRepositoriesChipRows(state);
        const bannerRows = chipRows + (branchBanner === null ? 0 : 1);
        const errorBanner = threadErrorBannerLines(feedProjection.runtime, cardLane.columns, dismissedThreadErrors.get(threadKey));
        const runtimeErrorRows = errorBanner?.rows.length ?? 0;
        const chromeRows = findRows + runtimeErrorRows;
        const neededPromptRows = pendingPromptRows(state);
        const promptRows = Math.min(
          neededPromptRows,
          Math.max(0, work.rows - composerRows - chromeRows - trayRows - toolbarRows - bannerRows - 3),
        );
        const transcriptRows = Math.max(0, work.rows - composerRows - promptRows - trayRows - toolbarRows - bannerRows - chromeRows);
        const findRect = { x: fullLane.x, y: work.y, columns: fullLane.columns, rows: findRows };
        const runtimeErrorRect = {
          x: cardLane.x,
          y: work.y + findRows,
          columns: cardLane.columns,
          rows: runtimeErrorRows,
        };
        const transcriptRect = {
          x: cardLane.x,
          y: work.y + chromeRows,
          columns: cardLane.columns,
          rows: transcriptRows,
        };
        const promptsY = work.y + chromeRows + transcriptRows;
        const promptsLane = laneAt(promptsY);
        const promptsRect = {
          x: promptsLane.x,
          y: promptsY,
          columns: promptsLane.columns,
          rows: promptRows,
        };
        const bannerRect = { x: composerLane.x, y: promptsY + promptRows, columns: composerLane.columns, rows: bannerRows };
        const trayRect = {
          x: composerLane.x,
          y: promptsY + promptRows + bannerRows,
          columns: composerLane.columns,
          rows: trayRows,
        };
        const composerRect = {
          x: composerLane.x,
          y: work.y + chromeRows + transcriptRows + promptRows + bannerRows + trayRows,
          columns: composerLane.columns,
          rows: Math.max(0, work.rows - chromeRows - transcriptRows - promptRows - bannerRows - trayRows - toolbarRows),
        };
        const toolbarRect = { x: composerLane.x, y: composerRect.y + composerRect.rows, columns: composerLane.columns, rows: toolbarRows };

        const renderComposer = () => {
          if (composerRect.rows <= 0) return;
          if (options.renderComposer) {
            const submitPayload = actions.submitComposerPayload;
            const composerActions: TuiAppActions = {
              ...actions,
              submitComposer: (value) => {
                actions.submitComposer(value);
                scrollTranscriptToEnd(transcriptThreadKey(state));
              },
              ...(submitPayload === undefined
                ? {}
                : {
                    submitComposerPayload: (
                      payload: Parameters<NonNullable<TuiAppActions["submitComposerPayload"]>>[0],
                      sendOptions?: Parameters<NonNullable<TuiAppActions["submitComposerPayload"]>>[1],
                    ) => {
                      const sent = submitPayload(payload, sendOptions);
                      scrollTranscriptToEnd(transcriptThreadKey(state));
                      return sent;
                    },
                  }),
            };
            options.renderComposer(frame, composerRect, state, composerActions);
            return;
          }
          text(frame, composerRect.x, composerRect.y, "─".repeat(composerRect.columns), styles.paneBorder, composerRect);
          if (composerRect.rows > 1) {
            text(frame, composerRect.x, composerRect.y + 1, "❯", styles.accent, composerRect);
            Textarea.Field(composer, {
              x: composerRect.x + 2,
              y: composerRect.y + 1,
              columns: Math.max(1, composerRect.columns - 3),
              rows: Math.max(1, composerRect.rows - 1),
            });
          }
        };

        const renderPrompts = () => {
          if (promptsRect.rows > 0) {
            renderPendingPrompts(frame, promptsRect, state, actions, styles, options.onOpenExternalUrl);
          }
        };

        const transcriptFocusStart = frame.focusables.length;
        ToolCards.Root(
          frame,
          {
            id: "t3-tool-cards",
            label: "Tool activity",
            tools: allTools,
            onToggle: (toolId) => actions.toggleToolCard(toolId),
            onCopyTool: (toolId) => {
              const textToCopy = toolCopyText(allTools.find((tool) => tool.id === toolId));
              if (textToCopy) copyToSystemClipboard(frame, textToCopy);
            },
            onCopyLatest: copyLatest,
            onWheel: (key) => scrollTranscriptWheel(key, state, frame),
            onSelectMouse: (key, pending) => handleTranscriptSelectionMouse(frame, transcriptThreadKey(state), key, pending),
          },
          (toolCards) => {
            const feedLines = useUpstreamFeed
              ? memoizedThreadFeedLines(transcriptThreadKey(state), {
                  frame,
                  state,
                  projection: feedProjection,
                  columns: Math.max(8, transcriptRect.columns - 1),
                  styles,
                  options,
                  renderMarkdown: renderMarkdownLines,
                  actions,
                })
              : null;
            if (useUpstreamFeed) loadOpenRunWork(frame, transcriptThreadKey(state), feedProjection.entries, actions);
            const transcriptColumns = Math.max(8, transcriptRect.columns - 1);
            const emptyFeed = state.messages.length === 0 && feedProjection.entries.length === 0;
            const heroColumns = transcriptColumns;
            const draftHero: HeroLines | null =
              !emptyFeed
                ? null
                : state.activeDraft != null
                  ? draftHeroLines(state.activeDraft, actions, heroColumns, transcriptRect.rows, styles)
                  : state.activeThreadId === null && state.connection.phase !== "connected"
                    ? offlineHeroLines(state, actions, heroColumns, transcriptRect.rows, styles)
                    : state.activeThreadId === null && state.projects.length === 0
                      ? noProjectsHeroLines(actions, heroColumns, transcriptRect.rows, styles)
                      : null;
            const baseTranscript = draftHero
              ? { lines: draftHero.lines, toolRows: [] as readonly ToolRowMetadata[] }
              : feedLines
                ? { lines: feedLines.lines, toolRows: [] as readonly ToolRowMetadata[] }
                : buildTranscriptLines(
                    frame,
                    state,
                    transcriptColumns,
                    styles,
                    options,
                    toolCards.api.current(),
                    toolCards.focusWithin,
                  );
            // The history banner is the first row of the scrollable transcript, so it only shows at offset 0.
            const banner = draftHero ? null : historyBannerFor(state, transcriptColumns, styles);
            const transcript = banner
              ? {
                  lines: linesWithBanner(baseTranscript.lines, banner),
                  toolRows: baseTranscript.toolRows.map((row) => ({ ...row, start: row.start + 1 })),
                }
              : baseTranscript;
            const feedActionRows = banner
              ? (feedLines?.actionRows ?? []).map((row) => ({ ...row, start: row.start + 1 }))
              : (feedLines?.actionRows ?? []);
            const feedOverlays = banner
              ? (feedLines?.imageOverlays ?? []).map((overlay) => ({ ...overlay, line: overlay.line + 1 }))
              : (feedLines?.imageOverlays ?? []);
            const transcriptRows = {
              total: transcript.lines.length,
              messages: (feedLines?.messages ?? []).map((message) => (banner ? { ...message, start: message.start + 1 } : message)),
            };
            if (find.state.open) {
              // A gap's row is a control, not thread text.
              const gapLines = new Set(
                feedActionRows.flatMap((row) =>
                  row.action.kind === "load-history-gap" ? Array.from({ length: row.rows }, (_, index) => row.start + index) : [],
                ),
              );
              const searched = gapLines.size === 0 ? transcript.lines : transcript.lines.map((line, index) => (gapLines.has(index) ? [] : line));
              find.api.setMatches(findThreadMatches(searched, find.state.query));
              // A search result starts find on its own message's hit: the message a line belongs to is the next one whose copy row follows it.
              const start = find.api.takeStart();
              if (start !== null) {
                find.api.select(
                  findStartMatchIndex({
                    matches: find.state.matches,
                    lineText: (line) => transcriptLineText(transcript.lines[line] ?? []),
                    messageIdOfLine: (line) => messageIdOfFeedLine(feedActionRows, line),
                    start,
                  }),
                );
              }
            }
            const displayLines =
              find.state.open && find.state.query
                ? highlightThreadFindMatches(
                    transcript.lines,
                    find.state.matches,
                    find.state.matchIndex,
                    styles.sidebarMatch,
                    frame.styles.style({ inverse: true, bold: true }),
                  )
                : transcript.lines;

            renderThreadFindBar(frame, findRect, find, styles);

            if (runtimeErrorRect.rows > 0 && errorBanner) {
              for (const [index, row] of errorBanner.rows.entries()) {
                text(
                  frame,
                  runtimeErrorRect.x,
                  runtimeErrorRect.y + index,
                  row,
                  errorBanner.usage ? styles.approval : styles.status.error,
                  runtimeErrorRect,
                );
              }
              const dismissRect = {
                x: runtimeErrorRect.x + runtimeErrorRect.columns - widthOf(DISMISS_LABEL),
                y: runtimeErrorRect.y,
                columns: widthOf(DISMISS_LABEL),
                rows: 1,
              };
              text(frame, dismissRect.x, dismissRect.y, DISMISS_LABEL, styles.muted, dismissRect);
              ThreadFeedHitArea.Root(
                frame,
                {
                  id: "t3-thread-error-dismiss",
                  label: "Dismiss error",
                  onPress: () => {
                    dismissedThreadErrors.set(threadKey, errorBanner.raw);
                    actions.dismissThreadError?.();
                    frame.redraw();
                  },
                },
                (hit) => ThreadFeedHitArea.FocusableArea(hit, dismissRect),
              );
            }

            ScrollArea.Root(
              frame,
              {
                id: "transcript",
                label: "Transcript",
                total: displayLines.length,
                anchor: "end",
                stickToEnd: true,
                wheelRows: 3,
                onOffsetChange: (next: number) => {
                  const key = transcriptThreadKey(state);
                  const total = displayLines.length;
                  const maxOffset = Math.max(0, total - Math.max(0, transcriptRect.rows));
                  transcriptScrollPositions.set(key, {
                    offset: next,
                    atEnd: next >= maxOffset,
                    total,
                  });
                },
              },
              (area) => {
                const scrollKey = transcriptThreadKey(state);
                activeTranscriptScrollKey = scrollKey;
                transcriptScrollBindings.set(scrollKey, {
                  offset: area.api.offset,
                  total: area.api.total,
                  scrollTo: area.api.scrollTo,
                  scrollToEnd: area.api.scrollToEnd,
                  isAtEnd: area.api.isAtEnd,
                  rowsVisible: transcriptRect.rows,
                });
                if (previousTranscriptThreadKey !== scrollKey) {
                  const saved = transcriptScrollPositions.get(scrollKey);
                  if (previousTranscriptThreadKey !== null) {
                    if (saved && !saved.atEnd && saved.total === area.api.total()) area.api.scrollTo(saved.offset);
                    else area.api.scrollToEnd();
                  }
                  // Web `MessagesTimeline`: a thread left above its end keeps that place instead.
                  anchoringThreadKey = state.clientSettings?.openThreadsAtLastUserMessage === true && saved?.atEnd !== false ? scrollKey : null;
                }
                previousTranscriptThreadKey = scrollKey;
                if (anchoringThreadKey === scrollKey) {
                  const prompt = feedLines?.messages?.findLast((message) => message.role === "user");
                  if (prompt !== undefined) {
                    anchoringThreadKey = null;
                    area.api.scrollTo(banner ? prompt.start + 1 : prompt.start);
                  }
                }

                const wheelScroll = (key: Key): boolean => scrollTranscriptWheel(key, state, frame);

                return ScrollArea.Viewport(area, transcriptRect, (viewport) => {
                  const binding = transcriptScrollBindings.get(scrollKey);
                  if (binding) binding.rowsVisible = viewport.rect.rows;
                  const held = heldGapOffset(frame, scrollKey, viewport.api.offset(), area.api.isAtEnd(), transcriptRows);
                  if (held !== null && area.api.scrollTo(held)) frame.redraw();
                  const before = viewport.api.offset();
                  const pendingScroll = find.state.open ? find.api.takePendingScroll() : null;
                  if (
                    pendingScroll !== null &&
                    (pendingScroll < before || pendingScroll >= before + Math.max(1, viewport.rect.rows))
                  ) {
                    if (area.api.scrollTo(pendingScroll)) frame.redraw();
                  }
                  const offset = viewport.api.offset();
                  transcriptScrollPositions.set(scrollKey, { offset, atEnd: area.api.isAtEnd(), total: area.api.total() });
                  rememberGapView(frame, scrollKey, feedActionRows, transcriptRows);

                  const selection = transcriptSelectionFor(frame, scrollKey);
                  selection.viewport = viewport.rect;
                  selection.lines = displayLines;
                  transcriptNavigation = {
                    scrollKey,
                    messages: transcriptRows.messages,
                    selection,
                    environmentId: state.threads.find((thread) => thread.id === state.activeThreadId)?.environmentId,
                    threadId: state.activeThreadId,
                  };
                  const selectionMouse = (key: Key, pending?: () => void): boolean =>
                    handleTranscriptSelectionMouse(frame, scrollKey, key, pending);

                  ThreadFeedHitArea.Root(
                    frame,
                    {
                      id: "t3-transcript-wheel",
                      label: "Transcript mouse scroll",
                      onPress: () => {},
                      onWheel: wheelScroll,
                      onMouse: (key) => selectionMouse(key),
                    },
                    (hit) => ThreadFeedHitArea.Area(hit, viewport.rect),
                  );

                  if (viewport.rect.rows > 0 && viewport.rect.columns > 0) {
                    drawLines(
                      frame,
                      viewport.rect,
                      paintTranscriptSelection(displayLines, selection, offset, viewport.rect.rows, styles.popoverSelected),
                      offset,
                    );
                    drawOverlays(
                      frame,
                      viewport.rect,
                      collectVisibleOverlays(transcript.lines, feedOverlays, offset, viewport.rect.rows),
                      offset,
                      styles,
                    );
                  }
                  if (banner && offset === 0 && viewport.rect.rows > 0 && banner.kind !== "loading") {
                    const bannerRect = { x: viewport.rect.x, y: viewport.rect.y, columns: viewport.rect.columns, rows: 1 };
                    if (banner.kind === "error") {
                      const retryRect = {
                        x: bannerRect.x + bannerRect.columns - banner.retryWidth,
                        y: bannerRect.y,
                        columns: banner.retryWidth,
                        rows: 1,
                      };
                      ActionButton.Root(
                        frame,
                        {
                          id: "t3-load-earlier-retry",
                          label: "Retry loading earlier turns",
                          labelText: RETRY_LABEL,
                          styles,
                          onPress: () => actions.loadEarlierHistory?.(),
                        },
                        (button) => ActionButton.Button(button, retryRect, null, { value: "retry", label: "retry earlier turns" }),
                      );
                    } else {
                      ActionButton.Root(
                        frame,
                        {
                          id: "t3-load-earlier",
                          label: "Load earlier turns",
                          labelText: LOAD_EARLIER_LABEL,
                          styles,
                          onPress: () => actions.loadEarlierHistory?.(),
                        },
                        (button) =>
                          ActionButton.Button(
                            button,
                            { ...bannerRect, columns: Math.min(bannerRect.columns, widthOf(LOAD_EARLIER_LABEL)) },
                            null,
                            { value: "load", label: "load earlier turns" },
                          ),
                      );
                    }
                  }
                  if (allTools.length > 0) {
                    ToolCards.Content(
                      toolCards,
                      { x: viewport.rect.x, y: viewport.rect.y, columns: 0, rows: 0 },
                      (content) => {
                        for (const row of transcript.toolRows) {
                          const first = Math.max(row.start, offset);
                          const last = Math.min(row.start + row.rows, offset + viewport.rect.rows);
                          if (first >= last) continue;
                          ToolCards.Item(
                            content,
                            {
                              x: viewport.rect.x,
                              y: viewport.rect.y + first - offset,
                              columns: viewport.rect.columns,
                              rows: last - first,
                            },
                            null,
                            { value: row.toolId, label: row.toolId },
                          );
                        }
                      },
                    );
                    for (const row of transcript.toolRows) {
                      if (row.copyColumn === undefined || row.copyWidth === undefined) continue;
                      if (row.start < offset || row.start >= offset + viewport.rect.rows) continue;
                      ThreadFeedHitArea.Root(
                        frame,
                        {
                          id: `t3-tool-copy-${row.toolId}`,
                          label: "Copy tool output",
                          onPress: () => toolCards.props.onCopyTool(row.toolId),
                          onWheel: wheelScroll,
                          onMouse: (key) => selectionMouse(key, () => toolCards.props.onCopyTool(row.toolId)),
                        },
                        (hit) =>
                          ThreadFeedHitArea.Area(hit, {
                            x: viewport.rect.x + row.copyColumn!,
                            y: viewport.rect.y + row.start - offset,
                            columns: row.copyWidth!,
                            rows: 1,
                          }),
                      );
                    }
                  }
                  for (const [index, target] of (draftHero?.targets ?? []).entries()) {
                    if (target.line < offset || target.line >= offset + viewport.rect.rows) continue;
                    ThreadFeedHitArea.Root(
                      frame,
                      {
                        id: `t3-hero-action-${index}`,
                        label: target.label,
                        onPress: target.press,
                        onWheel: wheelScroll,
                        onMouse: (key) => selectionMouse(key, target.press),
                      },
                      (hit) =>
                        ThreadFeedHitArea.FocusableArea(hit, {
                          x: viewport.rect.x + target.column,
                          y: viewport.rect.y + target.line - offset,
                          columns: Math.max(1, Math.min(target.columns, viewport.rect.columns - target.column)),
                          rows: 1,
                        }),
                    );
                  }
                  for (const [index, row] of feedActionRows.entries()) {
                    const first = Math.max(row.start, offset);
                    const last = Math.min(row.start + row.rows, offset + viewport.rect.rows);
                    if (first >= last) continue;
                    ThreadFeedHitArea.Root(
                      frame,
                      {
                        id: `t3-feed-action-${index}-${row.start}`,
                        label: "Thread feed action",
                        onPress: () => runThreadFeedAction(frame, state, actions, row.action, options),
                        onWheel: wheelScroll,
                        onMouse: (key) =>
                          selectionMouse(key, () => runThreadFeedAction(frame, state, actions, row.action, options)),
                      },
                      (hit) =>
                        ThreadFeedHitArea.FocusableArea(hit, {
                          x: viewport.rect.x + (row.column ?? 0),
                          y: viewport.rect.y + first - offset,
                          columns: Math.max(1, Math.min(row.columns ?? viewport.rect.columns, viewport.rect.columns - (row.column ?? 0))),
                          rows: last - first,
                        }),
                    );
                  }

                  for (let lineIndex = Math.max(0, offset); lineIndex < Math.min(displayLines.length, offset + viewport.rect.rows); lineIndex += 1) {
                    const line = displayLines[lineIndex];
                    if (!line) continue;
                    const y = viewport.rect.y + lineIndex - offset;
                    for (const [copyIndex, copyHit] of markdownCodeCopyLineTargets(line).entries()) {
                      for (const [buttonIndex, button] of markdownCodeActionLineTargets(copyHit).entries()) {
                        const press = () => {
                          button.activate();
                          copyVersion += 1;
                          frame.redraw();
                        };
                        ThreadFeedHitArea.Root(
                          frame,
                          {
                            id: `t3-markdown-code-action-${lineIndex}-${copyIndex}-${buttonIndex}`,
                            label: button.label,
                            onPress: press,
                            onWheel: wheelScroll,
                            onMouse: (key) => selectionMouse(key, press),
                          },
                          (hit) => ThreadFeedHitArea.Area(hit, { x: viewport.rect.x + button.column, y, columns: button.width, rows: 1 }),
                        );
                      }
                      const copyCode = () => {
                        activateMarkdownCodeCopyTarget(copyHit.target, (code) => copyToSystemClipboard(frame, code));
                        copyVersion += 1;
                        frame.redraw();
                      };
                      ThreadFeedHitArea.Root(
                        frame,
                        {
                          id: `t3-markdown-copy-${lineIndex}-${copyIndex}`,
                          label: copyHit.target.label,
                          onPress: copyCode,
                          onWheel: wheelScroll,
                          onMouse: (key) => selectionMouse(key, copyCode),
                        },
                        (hit) => ThreadFeedHitArea.Area(hit, {
                          x: viewport.rect.x + copyHit.column,
                          y,
                          columns: copyHit.width,
                          rows: 1,
                        }),
                      );
                    }
                    for (const [linkIndex, linkHit] of markdownLinkLineTargets(line).entries()) {
                      ThreadFeedHitArea.Root(
                        frame,
                        {
                          id: `t3-markdown-link-${lineIndex}-${linkIndex}`,
                          label: "Markdown link",
                          onPress: () => runMarkdownLinkTarget(frame, state, actions, options, linkHit.target),
                          onWheel: wheelScroll,
                          onMouse: (key) =>
                            selectionMouse(key, () => runMarkdownLinkTarget(frame, state, actions, options, linkHit.target)),
                        },
                        (hit) => ThreadFeedHitArea.Area(hit, {
                          x: viewport.rect.x + linkHit.startCol,
                          y,
                          columns: Math.max(1, linkHit.endCol - linkHit.startCol),
                          rows: 1,
                        }),
                      );
                    }
                  }

                  if (!area.api.isAtEnd() && viewport.rect.rows > 0 && viewport.rect.columns >= 22) {
                    const pill = jumpToLatestPill(state, feedProjection, viewport.rect.columns);
                    const pillRect = {
                      x: viewport.rect.x + viewport.rect.columns - widthOf(pill) - 1,
                      y: viewport.rect.y + viewport.rect.rows - 1,
                      columns: widthOf(pill),
                      rows: 1,
                    };
                    text(frame, pillRect.x, pillRect.y, pill, styles.selected, pillRect);
                    ThreadFeedHitArea.Root(
                      frame,
                      {
                        id: "t3-transcript-jump-latest",
                        label: "Jump to latest",
                        onPress: () => {
                          area.api.scrollToEnd();
                          frame.redraw();
                        },
                        onWheel: wheelScroll,
                      },
                      (hit) => ThreadFeedHitArea.Area(hit, pillRect),
                    );
                  }

                  const selectedText = hasTranscriptSelection(selection) ? selectedTranscriptText(selection) : "";
                  if (selectedText.length > 0 && viewport.rect.rows > 0) {
                    const copyLabel = selection.copiedNotice !== null
                      ? `✓ [${selection.copiedNotice}]`
                      : `[Copy ${[...selectedText].length} chars]`;
                    const clearLabel = "[×]";
                    const labelsWidth = widthOf(copyLabel) + 1 + widthOf(clearLabel);
                    if (viewport.rect.columns > labelsWidth + 1) {
                      const y = viewport.rect.y;
                      const clearX = viewport.rect.x + viewport.rect.columns - widthOf(clearLabel) - 1;
                      const copyX = clearX - 1 - widthOf(copyLabel);
                      const copyRect = { x: copyX, y, columns: widthOf(copyLabel), rows: 1 };
                      const clearRect = { x: clearX, y, columns: widthOf(clearLabel), rows: 1 };
                      text(frame, copyRect.x, y, copyLabel, styles.selected, copyRect);
                      text(frame, clearRect.x, y, clearLabel, styles.selected, clearRect);
                      ThreadFeedHitArea.Root(
                        frame,
                        {
                          id: "t3-transcript-selection-copy",
                          label: "Copy selected text",
                          onPress: () => {
                            copyTranscriptSelection(frame, selection);
                            frame.redraw();
                          },
                          onWheel: wheelScroll,
                        },
                        (hit) => ThreadFeedHitArea.Area(hit, copyRect),
                      );
                      ThreadFeedHitArea.Root(
                        frame,
                        {
                          id: "t3-transcript-selection-clear",
                          label: "Clear text selection",
                          onPress: () => {
                            clearTranscriptSelection(selection);
                            frame.redraw();
                          },
                          onWheel: wheelScroll,
                        },
                        (hit) => ThreadFeedHitArea.Area(hit, clearRect),
                      );
                    }
                  }
                });
              },
            );
          },
        );

        const interactiveFocusStart = frame.focusables.length;
        if (promptRows > 0) renderPrompts();
        if (chipRows > 0) renderWorktreeRepositoriesChip(frame, { ...bannerRect, rows: chipRows }, state, actions, styles);
        if (branchBanner !== null) renderBranchMismatchBanner(frame, { ...bannerRect, y: bannerRect.y + chipRows, rows: 1 }, branchBanner, actions, styles);
        renderQueuedTray(frame, { ...trayRect, rows: queueRows }, threadKey, feedProjection.queueWorkflow, state, actions, styles);
        renderAttachmentTray(frame, { ...trayRect, y: trayRect.y + queueRows, rows: attachmentRows }, state, actions, styles);
        renderComposer();
        renderBranchToolbarLine(frame, toolbarRect, state, actions, styles);
        if (frame.focusables.length > interactiveFocusStart) {
          const interactiveFocusables = frame.focusables.splice(interactiveFocusStart);
          frame.focusables.splice(transcriptFocusStart, 0, ...interactiveFocusables);
        }

      },
    );
    renderThreadDetailsPanel(frame, inner, state, actions, styles, undefined, findRows);
    installThreadFindKeys(frame, find, state.resolvedKeybindings);
    installTranscriptScrollKeys(frame);
    installThreadViewKeys(frame, state, actions);
  });
}
