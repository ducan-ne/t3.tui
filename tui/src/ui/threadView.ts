import {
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
import { T3Shared } from "../t3-bridge/index.ts";
import { drawPane } from "./layout.ts";
import { drawThreadHeader as drawRichThreadHeader } from "./threadHeader.ts";
import { deriveThreadFeedProjection, toggleThreadFeedRunFold, toggleThreadFeedWorkGroup } from "../state/feedProjection.ts";
import { buildThreadFeedLines } from "./threadFeed/render.ts";
import { ThreadFeedHitArea } from "./threadFeed/hitArea.ts";
import {
  activateMarkdownCodeCopyTarget,
  markdownCodeCopyLineTargets,
  markdownLinkLineTargets,
} from "../diff/nativeMarkdown.ts";
import { getRightPanelStoreForIntegrationKey, rightPanelThreadKeyFor } from "../state/rightPanelStore.ts";
import type { T3MarkdownLinkTarget } from "../diff/t3MarkdownLinks.ts";
import type { ThreadFeedAction } from "./threadFeed/types.ts";
import { connectionKind, statusGlyph, type T3Styles } from "./theme.ts";
import { pendingPromptRows, renderPendingPrompts } from "./prompts.ts";
import {
  findThreadMatches,
  highlightThreadFindMatches,
  installThreadFindKeys,
  renderThreadFindBar,
  ThreadFind,
} from "./threadFind.ts";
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
  SyntaxHighlighter,
  T3AppRenderOptions,
  ThreadActivityStatus,
  ThreadFeedMessage,
  ToolActivityEntry,
  TuiAppActions,
  TuiAppState,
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
  options?: { readonly streaming?: boolean },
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
        return false;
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
  const title = truncate(`${tool.title}${target}${inlineSummary}`, Math.max(4, columns - 14));
  out.push([
    { text: `${marker} ${chevron} `, style: selected && focused ? styles.accent : styles.toolBorder },
    { text: icon, style: iconStyle },
    { text: ` ${toolKindLabel(tool.kind)}`, style: styles.toolKind },
    { text: ` · ${title}`, style: styles.toolTitle },
  ]);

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
  metadata.push({ toolId: tool.id, start, rows: out.length - start });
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
    out.push([
      { text: "◆ ", style: styles.assistantRole },
      { text: "Connected to T3 Code. Ask anything in the composer below.", style: styles.muted },
    ]);
    return { lines: out, toolRows: metadata };
  }

  const checkpointByMessageId = checkpointsByMessageId(state);
  for (const message of state.messages) {
    const compactToolActivity = toolOnlySystemMessage(message);
    if (!compactToolActivity) {
      const roleStyle =
        message.role === "user" ? styles.userRole : message.role === "assistant" ? styles.assistantRole : styles.systemRole;
      const marker = message.role === "user" ? "❯" : message.role === "assistant" ? "◆" : "●";
      const timestamp = timestampOf(message);
      out.push([
        { text: `${marker} `, style: roleStyle },
        { text: message.role, style: roleStyle },
        ...(timestamp ? [{ text: ` · ${timestamp}`, style: styles.muted }] : []),
        ...(message.streaming ? [{ text: " · streaming", style: styles.status.working }] : []),
      ]);

      if (message.role === "assistant") {
        const markdown = renderMarkdownLines(
          message.text,
          Math.max(4, width - 2),
          frame,
          options.highlighter,
          options.renderMarkdownLines,
          {
            streaming: message.streaming === true,
            ...(transcriptWorkspaceCwd(state) === undefined ? {} : { workspaceCwd: transcriptWorkspaceCwd(state) }),
          },
        );
        const indented = indentLines(markdown, "  ", 0);
        if (message.streaming && indented.length > 0) {
          const last = indented[indented.length - 1] ?? [];
          indented[indented.length - 1] = [...last, { text: " ▌", style: styles.assistantRole }];
        }
        out.push(...indented);
      } else {
        const style = message.role === "user" ? styles.text : styles.muted;
        out.push(...indentLines(plainLines(message.text, Math.max(4, width - 2), style), "  ", 0));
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

interface ThreadHeaderActionRects {
  readonly diff: Rect;
  readonly stop: Rect | null;
  readonly copy: Rect | null;
}

function worktreeBadge(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const name = trimmed.split(/[\\/]/).filter(Boolean).at(-1) ?? trimmed;
  return `[wt:${name}]`;
}

function drawThreadHeader(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  styles: T3Styles,
): ThreadHeaderActionRects | null {
  if (rect.rows <= 0) return null;
  const activeThread =
    state.threads.find((thread) => thread.id === state.activeThreadId) ??
    state.threads.find((thread) => thread.projectId === state.activeProjectId) ??
    null;
  const title = activeThread?.title ?? "No thread selected";
  const additions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
  const deletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);
  const latest = latestAssistantText(state);
  const stats = state.diffFiles.length > 0 ? `+${additions} -${deletions}` : "±0";
  const connection = connectionKind(state.connection.phase);

  let actionX = rect.x + rect.columns;
  const placeAction = (label: string): Rect => {
    const columns = widthOf(label);
    actionX -= columns;
    const actionRect = { x: actionX, y: rect.y, columns, rows: 1 };
    actionX -= 1;
    return actionRect;
  };
  const copyRect = latest ? placeAction("[copy]") : null;
  const stopRect = state.canStopRun === true ? placeAction("[stop]") : null;
  const diffRect = placeAction(`[${stats}]`);

  const provider = activeThread?.provider ?? state.composerControls?.provider ?? state.settings.defaultProvider ?? "";
  const model = activeThread?.modelLabel ?? state.composerControls?.model ?? state.settings.defaultModel ?? "";
  const pill = provider && model ? `[${provider}·${model}]` : model ? `[${model}]` : provider ? `[${provider}]` : "";
  const info = pill ? `${state.connection.phase} · ${pill}` : state.connection.phase;
  const infoRight = Math.max(rect.x, diffRect.x - 2);
  const infoWidth = widthOf(info) + 2;
  const infoX = Math.max(rect.x + 8, infoRight - infoWidth);
  const shownInfo = truncate(info, Math.max(0, infoRight - infoX - 2));

  let x = rect.x;
  if (activeThread) {
    text(frame, x, rect.y, statusGlyph(activeThread.status, frame), statusStyle(styles, activeThread.status), rect);
    x += 2;
  }
  const titleLimit = shownInfo ? infoX - 1 : infoRight;
  const titleWidth = Math.max(0, titleLimit - x);
  x = text(frame, x, rect.y, truncate(title, titleWidth), styles.text, rect);
  const badges = [
    ...(activeThread?.branch ? [`[${activeThread.branch}]`] : []),
    ...(activeThread?.worktreePath ? [worktreeBadge(activeThread.worktreePath)] : []),
  ];
  for (const badge of badges) {
    if (x + widthOf(badge) + 1 >= titleLimit) break;
    x = text(frame, x, rect.y, ` ${badge}`, styles.muted, rect);
  }

  if (shownInfo) {
    text(frame, infoX, rect.y, "●", styles.connection[connection], rect);
    text(frame, infoX + 2, rect.y, shownInfo, styles.muted, rect);
  }
  return { diff: diffRect, stop: stopRect, copy: copyRect };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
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
  return (
    id.startsWith("composer") ||
    id.startsWith("t3-composer") ||
    id.startsWith("transcript") ||
    id.startsWith("t3-tool-cards") ||
    id.startsWith("t3-thread") ||
    id.startsWith("t3-thread-feed-hit-area")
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

function runThreadFeedAction(
  frame: Frame,
  state: TuiAppState,
  actions: TuiAppActions,
  action: ThreadFeedAction,
): void {
  const key = transcriptThreadKey(state);
  switch (action.kind) {
    case "toggle-work-group":
      toggleThreadFeedWorkGroup(key, action.groupId);
      frame.redraw();
      return;
    case "toggle-run-fold":
      toggleThreadFeedRunFold(key, action.runId);
      frame.redraw();
      return;
    case "implement-plan":
      actions.submitComposer(action.prompt);
      return;
    case "open-child-thread":
      actions.selectThread(action.threadId);
      return;
    case "stop-subagent":
      actions.stopActiveRun?.();
      return;
    case "copy-text":
      frame.copy(action.text);
      return;
    case "open-url": {
      const opener = (frame as Frame & { open?: (url: string) => void }).open;
      if (opener) opener(action.url);
      else frame.copy(action.url);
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
  if (target.kind === "workspace-file") {
    const store = getRightPanelStoreForIntegrationKey(actions);
    store.openFile(rightPanelThreadKeyFor(state), target.path, target.line ?? null);
    if (!state.diffDrawerVisible) actions.toggleDiffDrawer();
    frame.redraw();
    return;
  }
  if (target.kind === "thread") {
    actions.selectThread(target.threadId);
    return;
  }
  const url = target.kind === "external-url"
    ? target.url
    : target.kind === "citation" || target.kind === "composer-context"
      ? target.href
      : "";
  if (!url) return;
  if (options.onOpenExternalUrl) options.onOpenExternalUrl(url);
  else frame.copy(url);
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
  const focused =
    frame.focused.startsWith("composer") ||
    frame.focused.startsWith("t3-composer") ||
    frame.focused.startsWith("transcript") ||
    frame.focused.startsWith("t3-tool-cards") ||
    frame.focused.startsWith("t3-thread") ||
    frame.focused.startsWith("t3-load-earlier") ||
    frame.focused.startsWith("t3-approval") ||
    frame.focused.startsWith("t3-user-input");
  const inner = drawPane(frame, rect, { title: "Thread", focused, styles });
  if (inner.columns < 4 || inner.rows < 4) return;

  const headerRects = drawRichThreadHeader(
    frame,
    { x: inner.x, y: inner.y, columns: inner.columns, rows: 1 },
    state,
    styles,
  );
  text(frame, inner.x, inner.y + 1, "─".repeat(inner.columns), styles.paneBorder, inner);
  const work = {
    x: inner.x,
    y: inner.y + 2,
    columns: inner.columns,
    rows: Math.max(0, inner.rows - 2),
  };
  if (work.rows <= 0) return;

  const latest = latestAssistantText(state);
  const copyLatest = () => {
    if (latest) frame.copy(latest);
  };
  const allTools = state.messages.flatMap((message) => message.tools ?? []);
  const feedProjection = deriveThreadFeedProjection(state);
  const useUpstreamFeed = (state.feedEntries?.length ?? 0) > 0 || feedProjection.entries.length > 0;

  ThreadFind.Root(frame, { id: "t3-thread-find-controller", label: "Thread find" }, (find) => {
    Textarea.Root(
      frame,
      {
        id: "composer",
        label: "Composer",
        value: state.composerDraft,
        placeholder: "Ask T3 Code anything…",
        onValueChange: (value) => actions.updateComposerDraft(value),
        onSubmit: (value) => actions.submitComposer(value),
      },
      (composer) => {
        const inputColumns = Math.max(10, work.columns - 5);
        const defaultRows = composer.api.rows(inputColumns);
        const customRows =
          typeof options.composerRows === "function"
            ? options.composerRows(state)
            : (options.composerRows ?? 3);
        const desiredRows = options.renderComposer ? Math.max(1, customRows) : defaultRows + 1;
        const composerRows = clamp(desiredRows, 2, Math.max(2, Math.min(7, work.rows)));
        const findRows = find.state.open ? 1 : 0;
        const historyRows = state.hasEarlierHistory === true ? 1 : 0;
        const queuedRuns = feedProjection.queueWorkflow
          ? feedProjection.queueWorkflow.queuedRuns
          : [];
        const queuedRows = queuedRuns.length > 0 ? 1 : 0;
        const runtimeErrorRows = feedProjection.runtime?.lastError ? 1 : 0;
        const chromeRows = findRows + historyRows + queuedRows + runtimeErrorRows;
        const neededPromptRows = pendingPromptRows(state);
        const promptRows = Math.min(
          neededPromptRows,
          Math.max(0, work.rows - composerRows - chromeRows - 3),
        );
        const transcriptRows = Math.max(0, work.rows - composerRows - promptRows - chromeRows);
        const findRect = { x: work.x, y: work.y, columns: work.columns, rows: findRows };
        const historyRect = {
          x: work.x,
          y: work.y + findRows,
          columns: work.columns,
          rows: historyRows,
        };
        const queuedRect = {
          x: work.x,
          y: work.y + findRows + historyRows,
          columns: work.columns,
          rows: queuedRows,
        };
        const runtimeErrorRect = {
          x: work.x,
          y: work.y + findRows + historyRows + queuedRows,
          columns: work.columns,
          rows: runtimeErrorRows,
        };
        const transcriptRect = {
          x: work.x,
          y: work.y + chromeRows,
          columns: work.columns,
          rows: transcriptRows,
        };
        const promptsRect = {
          x: work.x,
          y: work.y + chromeRows + transcriptRows,
          columns: work.columns,
          rows: promptRows,
        };
        const composerRect = {
          x: work.x,
          y: work.y + chromeRows + transcriptRows + promptRows,
          columns: work.columns,
          rows: Math.max(0, work.rows - chromeRows - transcriptRows - promptRows),
        };

        const renderComposer = () => {
          if (composerRect.rows <= 0) return;
          if (options.renderComposer) {
            options.renderComposer(frame, composerRect, state, actions);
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
            renderPendingPrompts(frame, promptsRect, state, actions, styles);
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
              if (textToCopy) frame.copy(textToCopy);
            },
            onCopyLatest: copyLatest,
            onWheel: (key) => scrollTranscriptWheel(key, state, frame),
          },
          (toolCards) => {
            const feedLines = useUpstreamFeed
              ? buildThreadFeedLines({
                  frame,
                  state,
                  projection: feedProjection,
                  columns: Math.max(8, transcriptRect.columns - 1),
                  styles,
                  options,
                  renderMarkdown: renderMarkdownLines,
                })
              : null;
            const transcript = feedLines
              ? { lines: feedLines.lines, toolRows: [] as readonly ToolRowMetadata[] }
              : buildTranscriptLines(
                  frame,
                  state,
                  Math.max(8, transcriptRect.columns - 1),
                  styles,
                  options,
                  toolCards.api.current(),
                  toolCards.focusWithin,
                );
            if (find.state.open) {
              find.api.setMatches(findThreadMatches(transcript.lines, find.state.query));
            }
            const displayLines =
              find.state.open && find.state.query
                ? highlightThreadFindMatches(
                    transcript.lines,
                    find.state.matches,
                    find.state.matchIndex,
                    styles.sidebarMatch,
                    styles.selected,
                  )
                : transcript.lines;

            renderThreadFindBar(frame, findRect, find, styles);

            if (historyRect.rows > 0) {
              ActionButton.Root(
                frame,
                {
                  id: "t3-load-earlier",
                  label: "Load earlier messages",
                  labelText: "↑ Load earlier messages",
                  styles,
                  onPress: () => actions.loadEarlierHistory?.(),
                },
                (button) => ActionButton.Button(button, historyRect, null, { value: "load", label: "load earlier" }),
              );
            }

            if (runtimeErrorRect.rows > 0 && feedProjection.runtime?.lastError) {
              const usage = feedProjection.runtime.lastErrorClass === "usage_limit";
              const prefix = usage ? "⚠ Usage limit reached" : "✗ Runtime error";
              text(
                frame,
                runtimeErrorRect.x,
                runtimeErrorRect.y,
                truncate(`${prefix} · ${feedProjection.runtime.lastError}`, runtimeErrorRect.columns),
                usage ? styles.approval : styles.status.error,
                runtimeErrorRect,
              );
            }

            if (queuedRect.rows > 0 && queuedRuns.length > 0) {
              const first = queuedRuns[0]!;
              const count = `${queuedRuns.length} queued prompt${queuedRuns.length === 1 ? "" : "s"}`;
              let x = queuedRect.x;
              x = text(frame, x, queuedRect.y, `◇ ${count} `, styles.approval, queuedRect);
              const steerX = x;
              x = text(frame, x, queuedRect.y, "[Steer now]", styles.accent, queuedRect);
              x = text(frame, x, queuedRect.y, " ", styles.muted, queuedRect);
              const cancelX = x;
              text(frame, x, queuedRect.y, "[Cancel]", styles.accent, queuedRect);
              ThreadFeedHitArea.Root(
                frame,
                {
                  id: "t3-queued-run-steer",
                  label: "Steer queued run now",
                  onPress: () => actions.promoteQueuedRun?.(String(first.run.id)),
                },
                (hit) => ThreadFeedHitArea.Area(hit, { x: steerX, y: queuedRect.y, columns: widthOf("[Steer now]"), rows: 1 }),
              );
              ThreadFeedHitArea.Root(
                frame,
                {
                  id: "t3-queued-run-cancel",
                  label: "Cancel queued run",
                  onPress: () => actions.cancelQueuedRun?.(String(first.run.id)),
                },
                (hit) => ThreadFeedHitArea.Area(hit, { x: cancelX, y: queuedRect.y, columns: widthOf("[Cancel]"), rows: 1 }),
              );
            }

            ScrollArea.Root(
              frame,
              {
                id: "transcript",
                label: "Transcript",
                total: displayLines.length,
                stickToEnd: true,
                onOffsetChange: (next: number) => {
                  const key = transcriptThreadKey(state);
                  const binding = transcriptScrollBindings.get(key);
                  transcriptScrollPositions.set(key, {
                    offset: next,
                    atEnd: binding?.isAtEnd() ?? false,
                    total: binding?.total() ?? 0,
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
                if (previousTranscriptThreadKey !== null && previousTranscriptThreadKey !== scrollKey) {
                  const saved = transcriptScrollPositions.get(scrollKey);
                  if (saved && !saved.atEnd && saved.total === area.api.total()) area.api.scrollTo(saved.offset);
                  else area.api.scrollToEnd();
                }
                previousTranscriptThreadKey = scrollKey;

                const wheelScroll = (key: Key): boolean => scrollTranscriptWheel(key, state, frame);

                return ScrollArea.Viewport(area, transcriptRect, (viewport) => {
                  const binding = transcriptScrollBindings.get(scrollKey);
                  if (binding) binding.rowsVisible = viewport.rect.rows;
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

                  ThreadFeedHitArea.Root(
                    frame,
                    {
                      id: "t3-transcript-wheel",
                      label: "Transcript mouse scroll",
                      onPress: () => {},
                      onWheel: wheelScroll,
                    },
                    (hit) => ThreadFeedHitArea.Area(hit, viewport.rect),
                  );

                  if (viewport.rect.rows > 0 && viewport.rect.columns > 0) {
                    drawLines(frame, viewport.rect, displayLines, offset);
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
                  }
                  for (const [index, row] of (feedLines?.actionRows ?? []).entries()) {
                    const first = Math.max(row.start, offset);
                    const last = Math.min(row.start + row.rows, offset + viewport.rect.rows);
                    if (first >= last) continue;
                    ThreadFeedHitArea.Root(
                      frame,
                      {
                        id: `t3-feed-action-${index}-${row.start}`,
                        label: "Thread feed action",
                        onPress: () => runThreadFeedAction(frame, state, actions, row.action),
                        onWheel: wheelScroll,
                      },
                      (hit) =>
                        ThreadFeedHitArea.Area(hit, {
                          x: viewport.rect.x,
                          y: viewport.rect.y + first - offset,
                          columns: viewport.rect.columns,
                          rows: last - first,
                        }),
                    );
                  }

                  for (let lineIndex = Math.max(0, offset); lineIndex < Math.min(displayLines.length, offset + viewport.rect.rows); lineIndex += 1) {
                    const line = displayLines[lineIndex];
                    if (!line) continue;
                    const y = viewport.rect.y + lineIndex - offset;
                    for (const [copyIndex, copyHit] of markdownCodeCopyLineTargets(line).entries()) {
                      ThreadFeedHitArea.Root(
                        frame,
                        {
                          id: `t3-markdown-copy-${lineIndex}-${copyIndex}`,
                          label: copyHit.target.label,
                          onPress: () => {
                            activateMarkdownCodeCopyTarget(copyHit.target, (code) => frame.copy(code));
                            frame.redraw();
                          },
                          onWheel: wheelScroll,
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
                    const pill = "[↓ Jump to latest]";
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
                });
              },
            );
          },
        );

        const interactiveFocusStart = frame.focusables.length;
        if (promptRows > 0) renderPrompts();
        renderComposer();
        if (frame.focusables.length > interactiveFocusStart) {
          const interactiveFocusables = frame.focusables.splice(interactiveFocusStart);
          frame.focusables.splice(transcriptFocusStart, 0, ...interactiveFocusables);
        }

        if (headerRects) {
          const additions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
          const deletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);
          const stats = state.diffFiles.length > 0 ? `+${additions} -${deletions}` : "±0";
          ActionButton.Root(
            frame,
            {
              id: "t3-thread-diff-stats",
              label: "Toggle diff drawer",
              labelText: `[${stats}]`,
              styles,
              onPress: () => actions.toggleDiffDrawer(),
            },
            (button) => ActionButton.Button(button, headerRects.diff, null, { value: "diff", label: "diff stats" }),
          );
          if (headerRects.panel) {
            ActionButton.Root(
              frame,
              {
                id: "t3-thread-panel-toggle",
                label: "Toggle right panel",
                labelText: state.diffDrawerVisible ? "[Panel ▾]" : "[Panel ▸]",
                styles,
                onPress: () => actions.toggleDiffDrawer(),
              },
              (button) => ActionButton.Button(button, headerRects.panel!, null, { value: "panel", label: "panel" }),
            );
          }
          if (headerRects.stop) {
            ActionButton.Root(
              frame,
              {
                id: "t3-thread-stop",
                label: "Stop active run",
                labelText: "[stop]",
                styles,
                onPress: () => actions.stopActiveRun?.(),
              },
              (button) => ActionButton.Button(button, headerRects.stop!, null, { value: "stop", label: "stop" }),
            );
          }
          if (headerRects.copy) {
            ActionButton.Root(
              frame,
              {
                id: "t3-thread-copy",
                label: "Copy latest assistant reply",
                labelText: "[copy]",
                styles,
                onPress: copyLatest,
              },
              (button) => ActionButton.Button(button, headerRects.copy!, null, { value: "copy", label: "copy" }),
            );
          }
        }
      },
    );
    installThreadFindKeys(frame, find);
    installTranscriptScrollKeys(frame);
  });
}
