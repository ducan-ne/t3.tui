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
import { connectionKind, statusGlyph, type T3Styles } from "./theme.ts";
import { pendingPromptRows, renderPendingPrompts } from "./prompts.ts";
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
): Line[] {
  if (render) return render(source, columns, frame, highlighter);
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

  for (const message of state.messages) {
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

function drawThreadHeader(
  frame: Frame,
  rect: Rect,
  state: TuiAppState,
  styles: T3Styles,
): Rect | null {
  if (rect.rows <= 0) return null;
  const activeThread =
    state.threads.find((thread) => thread.id === state.activeThreadId) ??
    state.threads.find((thread) => thread.projectId === state.activeProjectId) ??
    null;
  const title = activeThread?.title ?? "No thread selected";
  const additions = state.diffFiles.reduce((total, file) => total + file.additions, 0);
  const deletions = state.diffFiles.reduce((total, file) => total + file.deletions, 0);
  const latest = latestAssistantText(state);
  const copyWidth = latest ? 7 : 0;
  const stats = state.diffFiles.length > 0 ? `+${additions} -${deletions}` : "±0";
  const connection = connectionKind(state.connection.phase);
  const model = activeThread?.modelLabel ?? state.settings.defaultModel ?? "";

  let x = rect.x;
  if (activeThread) {
    text(frame, x, rect.y, statusGlyph(activeThread.status, frame), statusStyle(styles, activeThread.status), rect);
    x += 2;
  }
  const rightText = `${model ? `${model} · ` : ""}${state.connection.phase} · ${stats}`;
  const copyCellWidth = latest ? copyWidth : 0;
  const availableRight = Math.max(0, rect.columns - copyCellWidth - (latest ? 1 : 0));
  const shownRight = truncate(rightText, Math.max(0, availableRight - 2));
  const rightX = rect.x + Math.max(0, availableRight - widthOf(shownRight) - 2);
  const titleWidth = Math.max(4, rightX - rect.x - 3);
  x = text(frame, x, rect.y, truncate(title, titleWidth), styles.text, rect);
  const branch = activeThread?.branch ? ` [${activeThread.branch}]` : "";
  if (branch && x - rect.x + widthOf(branch) < titleWidth) {
    text(frame, x, rect.y, branch, styles.muted, rect);
  }
  text(frame, rightX, rect.y, "●", styles.connection[connection], rect);
  text(frame, rightX + 2, rect.y, shownRight, styles.muted, rect);
  return latest
    ? {
        x: rect.x + Math.max(0, rect.columns - copyWidth),
        y: rect.y,
        columns: copyWidth,
        rows: 1,
      }
    : null;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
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
    frame.focused.startsWith("t3-thread-copy") ||
    frame.focused.startsWith("t3-approval") ||
    frame.focused.startsWith("t3-user-input");
  const inner = drawPane(frame, rect, { title: "Thread", focused, styles });
  if (inner.columns < 4 || inner.rows < 4) return;

  const copyRect = drawThreadHeader(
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
      const composerRows = clamp(desiredRows, 2, Math.max(2, Math.min(6, work.rows)));
      const neededPromptRows = pendingPromptRows(state);
      const promptRows = Math.min(neededPromptRows, Math.max(0, work.rows - composerRows - 3));
      const transcriptRows = Math.max(0, work.rows - composerRows - promptRows);
      const transcriptRect = { x: work.x, y: work.y, columns: work.columns, rows: transcriptRows };
      const promptsRect = {
        x: work.x,
        y: work.y + transcriptRows,
        columns: work.columns,
        rows: promptRows,
      };
      const composerRect = {
        x: work.x,
        y: work.y + transcriptRows + promptRows,
        columns: work.columns,
        rows: Math.max(0, work.rows - transcriptRows - promptRows),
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

      if (promptRows > 0) renderPrompts();
      renderComposer();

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
        },
        (toolCards) => {
          const transcript = buildTranscriptLines(
            frame,
            state,
            Math.max(8, transcriptRect.columns - 1),
            styles,
            options,
            toolCards.api.current(),
            toolCards.focusWithin,
          );
          ScrollArea.Root(
            frame,
            {
              id: "transcript",
              label: "Transcript",
              total: transcript.lines.length,
              stickToEnd: true,
            },
            (area) =>
              ScrollArea.Viewport(area, transcriptRect, (viewport) => {
                if (viewport.rect.rows > 0 && viewport.rect.columns > 0) {
                  drawLines(frame, viewport.rect, transcript.lines, viewport.api.offset());
                }
                if (allTools.length > 0) {
                  ToolCards.Content(
                    toolCards,
                    { x: viewport.rect.x, y: viewport.rect.y, columns: 0, rows: 0 },
                    (content) => {
                      const offset = viewport.api.offset();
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
              }),
          );
        },
      );

      if (copyRect) {
        ActionButton.Root(
          frame,
          {
            id: "t3-thread-copy",
            label: "Copy latest assistant reply",
            labelText: "[copy]",
            styles,
            onPress: copyLatest,
          },
          (button) => ActionButton.Button(button, copyRect, null, { value: "copy", label: "copy" }),
        );
      }
    },
  );
}
