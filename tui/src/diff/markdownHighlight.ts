import { pathToFileURL } from "node:url";
import {
  clusterAt,
  clusterEnd,
  clusterWidth,
  mergeStyles,
  truncate,
  widthOf,
  type Line,
  type StyleInput,
  type Styles,
  type Theme,
} from "tui";
import { resolveTerminalPolarity, type T3ThemeModeInput, type TerminalPolarity } from "../platform/terminalTheme.ts";
import { uiIcons } from "../ui/icons.ts";
import { createT3ElevatedSurfaceInputs } from "../ui/theme.ts";
import {
  compileHighlightedTokenLines,
  wrapHighlightedLine,
  type HighlightBackend,
  type HighlightedTokenSpan,
} from "./highlighter.ts";
import type { HighlightedMarkdown } from "./markdown.ts";
import {
  activateMarkdownCodeCopyTarget,
  activeMarkdownCodeCopyKeys,
  attachMarkdownCodeCopyTargetsToLine,
  attachMarkdownLinkTargetsToLine,
  createNativeHighlightedMarkdown as createMetadataMarkdown,
  createNativeMarkdownBackend,
  markdownCodeCopyTargetCopied,
  type MarkdownCodeCopyTarget,
  type NativeHighlightedMarkdown,
  type NativeHighlightedMarkdownOptions,
  type NativeMarkdownLinesOptions,
  type NativeMarkdownRenderResult,
} from "./nativeMarkdown.ts";
import { createRuneHighlightBackend } from "./runeBackend.ts";
import {
  resolveT3InlineCodeLinkTarget,
  resolveT3MarkdownLinkTarget,
  type T3MarkdownAstDocument,
  type T3MarkdownBlock,
  type T3MarkdownLinkTarget,
  type T3MarkdownSpan,
  type T3MarkdownTableAlignment,
} from "./t3MarkdownLinks.ts";
import {
  CodexArtifactTemplates,
  CodexArtifactTemplatesCopy,
  FileLinks,
  InlineSkills,
  MarkdownFrontmatter,
  MarkdownLinks,
  MediaPreview,
  PathShared,
} from "../t3-bridge/shared.ts";

export interface T3MarkdownInlineSkill {
  readonly name: string;
  readonly displayName?: string;
}

export interface ChatMarkdownLinesOptions extends NativeMarkdownLinesOptions {
  readonly skills?: readonly T3MarkdownInlineSkill[];
}

export interface ChatMarkdownRenderer extends NativeHighlightedMarkdown {
  lines(source: string, columns: number, options?: ChatMarkdownLinesOptions): Line[];
  render(source: string, columns: number, options?: ChatMarkdownLinesOptions): NativeMarkdownRenderResult;
}

interface LinkEntry {
  readonly line: number;
  readonly startCol: number;
  readonly endCol: number;
  readonly target: T3MarkdownLinkTarget;
}

interface RenderOutput {
  readonly lines: Line[];
  readonly copyTargets: MarkdownCodeCopyTarget[];
  readonly links: readonly LinkEntry[];
}

interface InlinePiece {
  readonly text: string;
  readonly input: StyleInput;
  readonly target?: T3MarkdownLinkTarget;
}

interface RenderContext {
  readonly styles: Styles;
  readonly theme: Theme;
  readonly width: number;
  readonly polarity: TerminalPolarity;
  readonly workspaceCwd?: string;
  readonly parentSuffixByPath: ReadonlyMap<string, string>;
  readonly skills: readonly T3MarkdownInlineSkill[];
  readonly highlightBackend: HighlightBackend | null;
  readonly onCopyCode?: (code: string) => void;
  readonly copyScope: string;
  readonly copyScopePrefix: string;
  readonly detailsOpenState: Readonly<Record<string, boolean>>;
  readonly citationNumbers: Map<string, number>;
  readonly completed?: boolean;
}

let nextCopyCallbackId = 1;
const copyCallbackIds = new WeakMap<(code: string) => void, number>();
let nextRendererId = 1;
const artifactDirectivePattern = /^::(?:artifact|artifact-template)\s*\{([\s\S]*)\}\s*$/;

function appendSpan(line: Line, text: string, style: number): void {
  if (!text) return;
  const last = line[line.length - 1];
  if (last && last.style === style) last.text += text;
  else line.push({ text, style });
}

function blank(line: Line | undefined): boolean {
  return line === undefined || line.every((span) => span.text.trim() === "");
}

function lineWidth(line: Line): number {
  return line.reduce((width, span) => width + widthOf(span.text), 0);
}

function fitLineToWidth(line: Line, width: number, paddingStyle: number): Line {
  const fitted: Line = [];
  let used = 0;
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > width) {
        appendSpan(fitted, " ".repeat(Math.max(0, width - used)), paddingStyle);
        return fitted;
      }
      appendSpan(fitted, span.text.slice(at, end), span.style);
      used += cellWidth;
      at = end;
    }
  }
  appendSpan(fitted, " ".repeat(Math.max(0, width - used)), paddingStyle);
  return fitted;
}

function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

function shiftOutput(output: RenderOutput, rows: number): RenderOutput {
  return {
    lines: output.lines,
    copyTargets: output.copyTargets.map((target) => ({ ...target, row: target.row + rows })),
    links: output.links.map((link) => ({ ...link, line: link.line + rows })),
  };
}

function combineOutputs(outputs: readonly RenderOutput[]): RenderOutput {
  const lines: Line[] = [];
  const copyTargets: MarkdownCodeCopyTarget[] = [];
  const links: LinkEntry[] = [];
  for (const output of outputs) {
    if (output.lines.length === 0) continue;
    if (lines.length > 0 && !blank(lines[lines.length - 1])) lines.push([]);
    const shifted = shiftOutput(output, lines.length);
    lines.push(...shifted.lines);
    copyTargets.push(...shifted.copyTargets);
    links.push(...shifted.links);
  }
  return { lines, copyTargets, links };
}

function concatOutputs(outputs: readonly RenderOutput[]): RenderOutput {
  const lines: Line[] = [];
  const copyTargets: MarkdownCodeCopyTarget[] = [];
  const links: LinkEntry[] = [];
  for (const output of outputs) {
    const shifted = shiftOutput(output, lines.length);
    lines.push(...shifted.lines);
    copyTargets.push(...shifted.copyTargets);
    links.push(...shifted.links);
  }
  return { lines, copyTargets, links };
}

function clipLineToWidth(line: Line, width: number): Line {
  const clipped: Line = [];
  let used = 0;
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > width) return clipped;
      appendSpan(clipped, span.text.slice(at, end), span.style);
      used += cellWidth;
      at = end;
    }
  }
  return clipped;
}

function prefixOutput(output: RenderOutput, firstPrefix: string, laterPrefix: string, style: number): RenderOutput {
  const firstWidth = widthOf(firstPrefix);
  const laterWidth = widthOf(laterPrefix);
  return {
    lines: output.lines.map((line, index) => [
      { text: index === 0 ? firstPrefix : laterPrefix, style },
      ...line,
    ]),
    copyTargets: output.copyTargets.map((target) => ({
      ...target,
      column: target.column + (target.row === 0 ? firstWidth : laterWidth),
    })),
    links: output.links.map((link) => ({
      ...link,
      startCol: link.startCol + (link.line === 0 ? firstWidth : laterWidth),
      endCol: link.endCol + (link.line === 0 ? firstWidth : laterWidth),
    })),
  };
}

function plainSpanText(spans: readonly T3MarkdownSpan[]): string {
  return spans.map((span) => span.text).join("");
}

function frontmatterSummary(source: string): { readonly keys: readonly string[]; readonly title?: string } | null {
  const masked = MarkdownFrontmatter.maskMarkdownFrontmatter(source);
  if (masked === source) return null;
  const match = /^\uFEFF?---[ \t]*(?:\r\n|\r|\n)([\s\S]*?)(?:\r\n|\r|\n)(?:---|\.\.\.)[ \t]*(?=\r\n|\r|\n|$)/.exec(source);
  if (!match) return { keys: [] };
  const keys: string[] = [];
  let title: string | undefined;
  for (const line of (match[1] ?? "").split(/\r\n|\r|\n/)) {
    const key = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!key) continue;
    keys.push(key[1]!);
    if (key[1]!.toLowerCase() === "title") title = (key[2] ?? "").trim().replace(/^['"]|['"]$/g, "");
  }
  return { keys, ...(title ? { title } : {}) };
}

function renderFrontmatterCard(source: string, width: number, context: RenderContext): RenderOutput {
  const summary = frontmatterSummary(source);
  if (!summary) return { lines: [], copyTargets: [], links: [] };
  const keys = summary.title ? [summary.title] : summary.keys.slice(0, 4);
  const suffix = keys.length > 0 ? keys.join(" / ") : `${summary.keys.length} keys`;
  const text = truncate(`◇ Frontmatter · ${suffix}`, Math.max(1, width - 2), "…");
  const style = context.styles.style(mergeStyles(context.theme.muted, { bold: true }));
  const line: Line = [{ text: "┃ ", style }, { text, style }];
  return { lines: [line], copyTargets: [], links: [] };
}

function attributeMap(source: string): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  const pattern = /([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s}]+))/g;
  for (const match of source.matchAll(pattern)) out[match[1]!] = match[2] ?? match[3] ?? match[4] ?? "";
  return out;
}

const codexInlineDirectivePattern = /:codex-(followup|file-citation)(?:\[((?:\\.|[^\]])*)\])?\{([^{}]*)\}/g;

function escapeMarkdownLinkLabel(label: string): string {
  return label.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function rewriteCodexInlineDirectives(markdown: string): string {
  if (!markdown.includes(":codex-")) return markdown;
  return markdown.replace(
    codexInlineDirectivePattern,
    (source, name: string, labelValue: string | undefined, attributeSource: string) => {
      const attributes = attributeMap(attributeSource);
      const label = (labelValue ?? "").trim();
      if (name === "followup") {
        return label && attributes.prompt?.trim() ? label : source;
      }
      const path = attributes.path?.trim();
      if (!path) return source;
      const line = attributes.line_range_start ?? attributes.line;
      const endLine = attributes.line_range_end;
      const position = line && /^\d+$/.test(line)
        ? `:${line}${endLine && /^\d+$/.test(endLine) && Number(endLine) > Number(line) ? `-${endLine}` : ""}`
        : "";
      const text = label || PathShared.fileBasename(path) || path;
      return `[${escapeMarkdownLinkLabel(text)}](${path}${position})`;
    },
  );
}

function artifactTemplate(text: string): CodexArtifactTemplates.CodexArtifactTemplate | null {
  const match = artifactDirectivePattern.exec(text.trim());
  if (!match) return null;
  return CodexArtifactTemplates.resolveCodexArtifactTemplate(attributeMap(match[1] ?? ""));
}

function renderArtifactCard(
  template: CodexArtifactTemplates.CodexArtifactTemplate,
  width: number,
  context: RenderContext,
): RenderOutput {
  const kind = CodexArtifactTemplatesCopy.codexArtifactTemplatePresentationLabel(template.artifactKind);
  const style = context.styles.style(mergeStyles(context.theme.primary, { bold: true }));
  const actionStyle = context.styles.style(mergeStyles(context.theme.link, { bold: true }));
  const label = truncate(`◇ Artifact · ${template.displayName} · ${kind}`, Math.max(1, width - 4), "…");
  const line: Line = [{ text: "┃ ", style }, { text: label, style }];
  const actionLabel = truncate("[Use template]", Math.max(0, width - 2), "…");
  const actionLine: Line = clipLineToWidth([{ text: "┃ ", style }, { text: actionLabel, style: actionStyle }], width);
  const prompt = CodexArtifactTemplates.codexArtifactTemplateUsePrompt(template);
  const endCol = Math.min(width, 2 + widthOf(actionLabel));
  return {
    lines: [line, actionLine],
    copyTargets: [],
    links: endCol > 2
      ? [{
          line: 1,
          startCol: 2,
          endCol,
          target: { kind: "artifact-template", prompt, label: template.displayName },
        }]
      : [],
  };
}

function resolveTarget(span: T3MarkdownSpan, context: RenderContext): T3MarkdownLinkTarget {
  if (span.href) {
    return resolveT3MarkdownLinkTarget({
      href: span.href,
      label: span.text,
      ...(context.workspaceCwd === undefined ? {} : { workspaceCwd: context.workspaceCwd }),
      parentSuffixByPath: context.parentSuffixByPath,
    });
  }
  if (span.code === true) {
    return resolveT3InlineCodeLinkTarget(span.text, context.workspaceCwd, context.parentSuffixByPath);
  }
  return { kind: "none" };
}

function oscLinkForTarget(target: T3MarkdownLinkTarget, href: string | undefined): string | undefined {
  if (target.kind === "external-url") return target.url;
  if (target.kind === "workspace-file") return pathToFileURL(target.path).href;
  if (href?.startsWith("http://") || href?.startsWith("https://")) return href;
  return undefined;
}

function baseSpanInput(span: T3MarkdownSpan, context: RenderContext): StyleInput {
  const input: StyleInput = {};
  if (span.bold) input.bold = true;
  if (span.italic) input.italic = true;
  if (span.strike || context.completed === true) input.strikethrough = true;
  if (span.code) input.fg = 6;
  if (span.footnoteRef || context.completed === true) input.dim = true;
  return input;
}

function targetInput(input: StyleInput, target: T3MarkdownLinkTarget, href: string | undefined): StyleInput {
  if (target.kind === "none" && !href) return input;
  const out: StyleInput = { ...input, fg: 4, underline: true };
  const link = oscLinkForTarget(target, href);
  if (link) out.link = link;
  return out;
}

function fileNameOf(source: string): string {
  const clean = source.split(/[?#]/, 1)[0] ?? source;
  return PathShared.fileBasename(clean) || clean || "media";
}

function mediaPieces(span: T3MarkdownSpan, context: RenderContext): InlinePiece[] {
  const src = span.imageSrc ?? "";
  const imageSource = MarkdownLinks.classifyMarkdownImageSource(src, context.workspaceCwd);
  const mediaKind = MediaPreview.mediaKindFromPath(src);
  if (MarkdownLinks.shouldRenderMarkdownImageAsFileLink(imageSource, mediaKind)) {
    const target = resolveT3MarkdownLinkTarget({
      href: src,
      label: span.imageAlt ?? span.text,
      ...(context.workspaceCwd === undefined ? {} : { workspaceCwd: context.workspaceCwd }),
      parentSuffixByPath: context.parentSuffixByPath,
    });
    if (target.kind === "workspace-file") {
      return [{ text: target.label, input: targetInput(baseSpanInput(span, context), target, src), target }];
    }
  }
  const kind = mediaKind ?? "image";
  const icon = kind === "audio" ? "♪" : kind === "video" ? "▶" : "▣";
  const alt = (span.imageAlt ?? span.text).trim();
  const filename = fileNameOf(src);
  const label = alt && alt !== filename
    ? `${icon} ${alt} · ${filename}`
    : `${icon} ${kind}${filename && filename !== kind ? ` · ${filename}` : ""}`;
  const target = resolveT3MarkdownLinkTarget({
    href: src,
    label: alt,
    ...(context.workspaceCwd === undefined ? {} : { workspaceCwd: context.workspaceCwd }),
    parentSuffixByPath: context.parentSuffixByPath,
  });
  const input = mergeStyles(baseSpanInput(span, context), { fg: 5 });
  return [{ text: label, input: targetInput(input, target, src), ...(target.kind === "none" ? {} : { target }) }];
}

function skillPieces(span: T3MarkdownSpan, input: StyleInput, context: RenderContext): InlinePiece[] {
  if (context.skills.length === 0 || span.code || span.href || span.imageSrc || span.footnoteRef) {
    return [{ text: span.text, input }];
  }
  const matches = [...InlineSkills.matchInlineSkills(span.text, context.skills)];
  if (matches.length === 0) return [{ text: span.text, input }];
  const pieces: InlinePiece[] = [];
  let cursor = 0;
  const skillInput = mergeStyles(createT3ElevatedSurfaceInputs(context.polarity).pillSurface, { bold: true });
  for (const match of matches) {
    if (match.start < cursor) continue;
    if (match.start > cursor) pieces.push({ text: span.text.slice(cursor, match.start), input });
    pieces.push({ text: match.rawText, input: skillInput });
    cursor = match.end;
  }
  if (cursor < span.text.length) pieces.push({ text: span.text.slice(cursor), input });
  return pieces;
}

function piecesForSpan(span: T3MarkdownSpan, context: RenderContext): InlinePiece[] {
  if (span.imageSrc) return mediaPieces(span, context);
  const base = baseSpanInput(span, context);
  const target = resolveTarget(span, context);
  if (target.kind === "thread") {
    const written = span.text.trim();
    const label = written && !written.includes("t3-thread://") ? written : target.threadId;
    return [{ text: `↗ ${label || "Thread"}`, input: targetInput({ ...base, bold: true }, target, span.href), target }];
  }
  if (target.kind === "citation") {
    let index = context.citationNumbers.get(target.href);
    if (index === undefined) {
      index = context.citationNumbers.size + 1;
      context.citationNumbers.set(target.href, index);
    }
    const label = target.label.replace(/\s+/g, " ").trim();
    const showTitle = label && label !== "Assistant quote" && !label.startsWith("t3-citation:");
    const text = showTitle ? `[${index} · ${truncate(label, 24, "…")}]` : `[${index}]`;
    return [{ text, input: targetInput({ ...base, bold: true }, target, span.href), target }];
  }
  if (target.kind === "composer-context") {
    const label = span.text.trim() && !span.text.includes("t3-context:") ? span.text.trim() : target.label;
    return [{ text: `◈ ${target.contextKind} · ${label}`, input: targetInput({ ...base, bold: true }, target, span.href), target }];
  }
  if (target.kind === "workspace-file") {
    return [{ text: target.label, input: targetInput({ ...base, bold: span.code === true }, target, span.href), target }];
  }
  if (target.kind === "external-url") {
    const label = span.text || target.url;
    const input = targetInput(base, target, span.href);
    if (label.includes(target.host)) return [{ text: label, input, target }];
    return [
      { text: label, input, target },
      { text: ` (${target.host})`, input: { ...input, dim: true, underline: false }, target },
    ];
  }
  return skillPieces(span, targetInput(base, target, span.href), context);
}

function renderInlinePieces(pieces: readonly InlinePiece[], width: number, context: RenderContext): RenderOutput {
  const rows: Line[] = [[]];
  const links: LinkEntry[] = [];
  let used = 0;
  const maxWidth = Math.max(1, width);
  const newline = () => {
    rows.push([]);
    used = 0;
  };
  for (const piece of pieces) {
    if (piece.text.length === 0) continue;
    const style = context.styles.style(piece.input);
    const targetKey = piece.target ? JSON.stringify(piece.target) : "";
    const pieceWidth = widthOf(piece.text);
    if (
      piece.target &&
      piece.target.kind !== "none" &&
      !piece.text.includes("\n") &&
      pieceWidth <= maxWidth &&
      used > 0 &&
      used + pieceWidth > maxWidth
    ) {
      newline();
    }
    let at = 0;
    while (at < piece.text.length) {
      if (piece.text[at] === "\n") {
        newline();
        at += 1;
        continue;
      }
      const packed = clusterAt(piece.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > maxWidth && used > 0) newline();
      const startCol = used;
      appendSpan(rows[rows.length - 1]!, piece.text.slice(at, end), style);
      used += cellWidth;
      if (piece.target && piece.target.kind !== "none") {
        const lineIndex = rows.length - 1;
        const previous = links[links.length - 1];
        if (previous && previous.line === lineIndex && previous.endCol === startCol && JSON.stringify(previous.target) === targetKey) {
          links[links.length - 1] = { ...previous, endCol: used };
        } else {
          links.push({ line: lineIndex, startCol, endCol: used, target: piece.target });
        }
      }
      at = end;
    }
  }
  return { lines: rows, copyTargets: [], links };
}

function renderInlineSpans(spans: readonly T3MarkdownSpan[], width: number, context: RenderContext, forceBold = false): RenderOutput {
  const pieces = spans.flatMap((span) => piecesForSpan(span, context));
  const adjusted = forceBold ? pieces.map((piece) => ({ ...piece, input: { ...piece.input, bold: true } })) : pieces;
  return renderInlinePieces(adjusted, width, context);
}

function headerLine(
  width: number,
  language: string,
  title: string | null,
  closed: boolean,
  copied: boolean,
  styles: Styles,
  headerInput: StyleInput,
): { readonly line: Line; readonly copyColumn: number; readonly copyWidth: number; readonly label: string } {
  const headerStyle = styles.style(headerInput);
  const copyStyle = styles.style(mergeStyles(headerInput, { bold: true }));
  const copyLabel = copied ? "[copied]" : "[copy]";
  const mermaid = language.toLowerCase() === "mermaid";
  const badges = `${language}${title ? ` · ${title}` : ""}${mermaid ? " · ◇ mermaid" : ""}${closed ? "" : " · streaming"}`;
  const innerWidth = Math.max(1, width - 2);
  const copyWidth = Math.min(widthOf(copyLabel), Math.max(0, innerWidth - 4));
  const copyText = truncate(copyLabel, copyWidth, "");
  const visibleCopyWidth = widthOf(copyText);
  const rightWidth = visibleCopyWidth > 0 ? visibleCopyWidth + 2 : 0;
  const remainder = Math.max(0, innerWidth - rightWidth);
  const leftCapacity = Math.max(0, remainder - 1);
  const badge = truncate(badges, Math.max(0, leftCapacity - 3), "…");
  const left = badge ? `─ ${badge} ` : "─";
  const filler = Math.max(1, remainder - widthOf(left));
  const copyColumn = visibleCopyWidth > 0 ? 1 + widthOf(left) + filler + 1 : 0;
  const line: Line = [];
  appendSpan(line, "╭", headerStyle);
  appendSpan(line, left, headerStyle);
  appendSpan(line, "─".repeat(filler), headerStyle);
  if (visibleCopyWidth > 0) appendSpan(line, ` ${copyText} `, copyStyle);
  appendSpan(line, "╮", headerStyle);
  return { line, copyColumn, copyWidth: visibleCopyWidth, label: copyText };
}

function plainTokenLines(code: string): readonly (readonly HighlightedTokenSpan[])[] {
  return code.replace(/\r\n?/g, "\n").split("\n").map((row) => (row.length > 0 ? [{ text: row }] : []));
}

function isHexColor(value: string): value is `#${string}` {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function renderCodeBlock(
  block: Extract<T3MarkdownBlock, { readonly kind: "code_block" }>,
  width: number,
  context: RenderContext,
  blockPath: string,
): RenderOutput {
  const surfaces = createT3ElevatedSurfaceInputs(context.polarity);
  const bodyInput = surfaces.codeBlockBg;
  const bodyStyle = context.styles.style(bodyInput);
  const language = block.lang ?? "code";
  const key = `${context.copyScopePrefix}:${blockPath}:${language}:${hashText(block.rawCode)}`;
  const copied = markdownCodeCopyTargetCopied(key);
  const header = headerLine(width, language, block.title ?? null, block.closed !== false, copied, context.styles, surfaces.codeBlockHeader);
  const nativeTokens = block.highlightedLines.map((line) =>
    line.map((token) => ({
      text: token.text,
      ...(token.fg && isHexColor(token.fg) ? { fg: token.fg } : {}),
      ...(token.bold === true ? { bold: true } : {}),
      ...(token.italic === true ? { italic: true } : {}),
    })),
  );
  const tokenLines = nativeTokens.length > 0
    ? nativeTokens
    : context.highlightBackend?.tokenizeToLines(block.rawCode, block.lang ?? undefined) ?? plainTokenLines(block.rawCode);
  const highlighted = compileHighlightedTokenLines(tokenLines, context.styles, {
    polarity: context.polarity,
    baseStyle: bodyInput,
  });
  const padded = width >= 6;
  const left = padded ? "│ " : "│";
  const right = padded ? " │" : "│";
  const contentWidth = Math.max(1, width - widthOf(left) - widthOf(right));
  const lines: Line[] = [fitLineToWidth(header.line, width, bodyStyle)];
  for (const highlightedLine of highlighted) {
    for (const wrapped of wrapHighlightedLine(highlightedLine, contentWidth)) {
      const row: Line = [];
      appendSpan(row, left, bodyStyle);
      for (const span of wrapped) appendSpan(row, span.text, span.style);
      appendSpan(row, `${" ".repeat(Math.max(0, contentWidth - lineWidth(wrapped)))}${right}`, bodyStyle);
      lines.push(fitLineToWidth(row, width, bodyStyle));
    }
  }
  const bottom: Line = [];
  appendSpan(bottom, `╰${"─".repeat(Math.max(0, width - 2))}╯`, bodyStyle);
  lines.push(fitLineToWidth(bottom, width, bodyStyle));
  const target: MarkdownCodeCopyTarget = {
    key,
    language,
    code: block.rawCode,
    row: 0,
    column: header.copyColumn,
    width: header.copyWidth,
    label: header.label,
    ...(context.onCopyCode ? { onCopyCode: context.onCopyCode } : {}),
    copy(clipboard) {
      activateMarkdownCodeCopyTarget(this, clipboard);
    },
  };
  return { lines, copyTargets: [target], links: [] };
}

function alertPresentation(alert: string): { readonly icon: string; readonly label: string; readonly input: StyleInput } {
  switch (alert) {
    case "tip": return { icon: uiIcons().tip, label: "Tip", input: { fg: 2, bold: true } };
    case "important": return { icon: "◈", label: "Important", input: { fg: 5, bold: true } };
    case "warning": return { icon: "▲", label: "Warning", input: { fg: 3, bold: true } };
    case "caution": return { icon: "⊘", label: "Caution", input: { fg: 1, bold: true } };
    default: return { icon: "ℹ", label: "Note", input: { fg: 4, bold: true } };
  }
}

function subtractLinkRanges(
  startCol: number,
  endCol: number,
  excluded: readonly LinkEntry[],
): readonly { readonly startCol: number; readonly endCol: number }[] {
  let segments: Array<{ readonly startCol: number; readonly endCol: number }> =
    endCol > startCol ? [{ startCol, endCol }] : [];
  for (const link of [...excluded].sort((a, b) => a.startCol - b.startCol)) {
    const next: Array<{ readonly startCol: number; readonly endCol: number }> = [];
    for (const seg of segments) {
      if (link.endCol <= seg.startCol || link.startCol >= seg.endCol) {
        next.push(seg);
        continue;
      }
      if (link.startCol > seg.startCol) next.push({ startCol: seg.startCol, endCol: link.startCol });
      if (link.endCol < seg.endCol) next.push({ startCol: link.endCol, endCol: seg.endCol });
    }
    segments = next;
  }
  return segments;
}

function renderTableCell(
  spans: readonly T3MarkdownSpan[],
  width: number,
  context: RenderContext,
  header: boolean,
): { readonly lines: readonly Line[]; readonly links: readonly LinkEntry[] } {
  const rendered = renderInlineSpans(spans, width, context, header);
  return { lines: rendered.lines, links: rendered.links };
}

function fittedCellLine(line: Line, width: number, alignment: T3MarkdownTableAlignment, context: RenderContext): { readonly line: Line; readonly leftPad: number } {
  const current = lineWidth(line);
  const overflowed: Line = [];
  let used = 0;
  for (const span of line) {
    let at = 0;
    while (at < span.text.length) {
      const packed = clusterAt(span.text, at);
      const end = clusterEnd(packed);
      const cellWidth = clusterWidth(packed);
      if (used + cellWidth > width) break;
      appendSpan(overflowed, span.text.slice(at, end), span.style);
      used += cellWidth;
      at = end;
    }
    if (used >= width) break;
  }
  const visible = Math.min(current, width);
  const remaining = Math.max(0, width - visible);
  const leftPad = alignment === "right" ? remaining : alignment === "center" ? Math.floor(remaining / 2) : 0;
  const rightPad = remaining - leftPad;
  const out: Line = [];
  if (leftPad > 0) appendSpan(out, " ".repeat(leftPad), context.styles.style({}));
  for (const span of overflowed) appendSpan(out, span.text, span.style);
  if (rightPad > 0) appendSpan(out, " ".repeat(rightPad), context.styles.style({}));
  return { line: out, leftPad };
}

function renderTable(block: Extract<T3MarkdownBlock, { readonly kind: "table" }>, width: number, context: RenderContext): RenderOutput {
  const rows = [block.header, ...block.rows];
  const columnCount = Math.max(1, block.alignments.length, block.header.length, ...block.rows.map((row) => row.length));
  const chrome = 3 * columnCount + 1;
  const available = Math.max(columnCount * 3, width - chrome);
  const widths: number[] = [];
  for (let column = 0; column < columnCount; column += 1) {
    widths[column] = Math.max(3, ...rows.map((row) => widthOf(plainSpanText(row[column] ?? []))));
  }
  const total = widths.reduce((sum, value) => sum + value, 0);
  if (total > available) {
    let remaining = available;
    for (let column = 0; column < columnCount; column += 1) {
      const columnsLeft = columnCount - column;
      const proportional = Math.max(3, Math.floor((widths[column]! / total) * available));
      widths[column] = Math.min(widths[column]!, Math.max(3, Math.min(proportional, remaining - (columnsLeft - 1) * 3)));
      remaining -= widths[column]!;
    }
  }
  const borderStyle = context.styles.style(context.theme.border);
  const horizontal = (left: string, joiner: string, right: string): Line => [
    { text: left + widths.map((value) => "─".repeat(value + 2)).join(joiner) + right, style: borderStyle },
  ];
  const lines: Line[] = [horizontal("┌", "┬", "┐")];
  const links: LinkEntry[] = [];
  const appendTableRow = (cells: readonly (readonly T3MarkdownSpan[])[], header: boolean) => {
    const renderedCells: { lines: readonly Line[]; links: readonly LinkEntry[] }[] = [];
    for (let column = 0; column < columnCount; column += 1) {
      renderedCells.push(renderTableCell(cells[column] ?? [], widths[column]!, context, header));
    }
    const height = Math.max(1, ...renderedCells.map((cell) => cell.lines.length));
    for (let subrow = 0; subrow < height; subrow += 1) {
      const line: Line = [];
      appendSpan(line, "│ ", borderStyle);
      let cellStart = 2;
      for (let column = 0; column < columnCount; column += 1) {
        if (column > 0) {
          appendSpan(line, " │ ", borderStyle);
          cellStart += 3;
        }
        const alignment = block.alignments[column] ?? "none";
        const cell = renderedCells[column]!;
        const fitted = fittedCellLine(cell.lines[subrow] ?? [], widths[column]!, alignment, context);
        for (const span of fitted.line) appendSpan(line, span.text, span.style);
        const outputLine = lines.length;
        for (const link of cell.links) {
          if (link.line !== subrow) continue;
          const rawStart = cellStart + fitted.leftPad + link.startCol;
          const rawEnd = cellStart + fitted.leftPad + link.endCol;
          const startCol = Math.max(rawStart, cellStart, 0);
          const endCol = Math.min(rawEnd, cellStart + widths[column]!, width);
          if (endCol <= startCol) continue;
          links.push({
            line: outputLine,
            startCol,
            endCol,
            target: link.target,
          });
        }
        cellStart += widths[column]!;
      }
      appendSpan(line, " │", borderStyle);
      lines.push(line);
    }
  };
  appendTableRow(block.header, true);
  lines.push(horizontal("├", "┼", "┤"));
  for (const row of block.rows) appendTableRow(row, false);
  lines.push(horizontal("└", "┴", "┘"));
  return { lines: lines.map((line) => clipLineToWidth(line, width)), copyTargets: [], links };
}

export function markdownDetailsBlockKey(scope: string, blockPath: string | number): string {
  return `${scope}:details:${blockPath}`;
}

function renderBlock(block: T3MarkdownBlock, width: number, context: RenderContext, depth: number, blockPath: string): RenderOutput {
  if (block.kind === "details") {
    const detailsKey = `${context.copyScopePrefix}:details:${blockPath}`;
    const open = context.detailsOpenState[detailsKey] ?? block.open;
    const summary = renderInlineSpans(block.summary, Math.max(1, width - 2), context, true);
    const marker = open ? "▾" : "▸";
    const summaryStyle = context.styles.style({ bold: true });
    const summaryRows = summary.lines.map((row, index) =>
      clipLineToWidth([{ text: index === 0 ? `${marker} ` : "  ", style: summaryStyle }, ...row], width),
    );
    if (summaryRows.length === 0) summaryRows.push(clipLineToWidth([{ text: `${marker} `, style: summaryStyle }], width));
    const bodyOffset = summaryRows.length;
    const summaryLinks = summary.links.flatMap((link) => {
      const startCol = link.startCol + 2;
      const endCol = Math.min(width, link.endCol + 2);
      return startCol < endCol ? [{ ...link, startCol, endCol }] : [];
    });
    const row0Links = summaryLinks.filter((link) => link.line === 0);
    const toggleEndCol = Math.min(width, Math.max(2, lineWidth(summaryRows[0] ?? [])));
    const toggleTarget: T3MarkdownLinkTarget = {
      kind: "details-toggle",
      detailsKey,
      open,
      label: plainSpanText(block.summary) || "Details",
    };
    const toggleLinks: LinkEntry[] = subtractLinkRanges(0, toggleEndCol, row0Links).map((seg) => ({
      line: 0,
      startCol: seg.startCol,
      endCol: seg.endCol,
      target: toggleTarget,
    }));
    if (!open) {
      return {
        lines: summaryRows,
        copyTargets: [],
        links: [...toggleLinks, ...summaryLinks],
      };
    }
    const inner = renderBlocks(block.blocks, Math.max(4, width - 2), context, depth + 1, blockPath);
    const prefixed = prefixOutput(inner, "│ ", "│ ", context.styles.style(context.theme.border));
    return {
      lines: [...summaryRows, ...prefixed.lines],
      copyTargets: prefixed.copyTargets.map((target) => ({ ...target, row: target.row + bodyOffset })),
      links: [
        ...toggleLinks,
        ...summaryLinks,
        ...prefixed.links.map((link) => ({ ...link, line: link.line + bodyOffset })),
      ],
    };
  }
  switch (block.kind) {
    case "heading":
      return renderInlineSpans(block.spans, width, context, true);
    case "paragraph": {
      const text = plainSpanText(block.spans).trim();
      const template = artifactTemplate(text);
      if (template) return renderArtifactCard(template, width, context);
      return renderInlineSpans(block.spans, width, context);
    }
    case "code_block":
      return renderCodeBlock(block, width, context, blockPath);
    case "blockquote": {
      const inner = renderBlocks(block.blocks, Math.max(4, width - 2), context, depth + 1, blockPath);
      if (!block.alert) {
        return prefixOutput(inner, "│ ", "│ ", context.styles.style(context.theme.muted));
      }
      const alert = alertPresentation(block.alert);
      const alertStyle = context.styles.style(alert.input);
      const prefixed = prefixOutput(inner, "┃ ", "┃ ", alertStyle);
      return {
        lines: [[{ text: `┃ ${alert.icon} ${alert.label}`, style: alertStyle }], ...prefixed.lines],
        copyTargets: prefixed.copyTargets.map((target) => ({ ...target, row: target.row + 1 })),
        links: prefixed.links.map((link) => ({ ...link, line: link.line + 1 })),
      };
    }
    case "list": {
      const outputs: RenderOutput[] = [];
      block.items.forEach((item, index) => {
        const itemContext = item.checked === true ? { ...context, completed: true } : context;
        const inner = renderBlocks(item.blocks, Math.max(4, width - 4), itemContext, depth + 1, `${blockPath}/li${index}`);
        const marker = item.checked === true ? "☑ " : item.checked === false ? "☐ " : block.ordered ? `${(block.start ?? 1) + index}. ` : "• ";
        outputs.push(prefixOutput(inner, marker, " ".repeat(widthOf(marker)), context.styles.style({ fg: item.checked === true ? 2 : 4 })));
      });
      return concatOutputs(outputs);
    }
    case "table":
      return renderTable(block, width, context);
    case "rule":
      return { lines: [[{ text: "─".repeat(Math.max(1, width)), style: context.styles.style(context.theme.muted) }]], copyTargets: [], links: [] };
    case "footnote": {
      const inner = renderBlocks(block.blocks, Math.max(4, width - block.label.length - 5), context, depth + 1, blockPath);
      return prefixOutput(inner, `[^${block.label}]: `, "    ", context.styles.style(context.theme.muted));
    }
  }
}

function renderBlocks(blocks: readonly T3MarkdownBlock[], width: number, context: RenderContext, depth = 0, parentPath = ""): RenderOutput {
  const outputs: RenderOutput[] = [];
  blocks.forEach((block, index) => {
    const blockPath = parentPath ? `${parentPath}/${index}` : `${index}`;
    outputs.push(renderBlock(block, width, context, depth, blockPath));
  });
  return combineOutputs(outputs);
}

function collectFilePaths(blocks: readonly T3MarkdownBlock[], workspaceCwd: string | undefined, out = new Set<string>()): Set<string> {
  const scanSpans = (spans: readonly T3MarkdownSpan[]) => {
    for (const span of spans) {
      const target = span.href
        ? resolveT3MarkdownLinkTarget({ href: span.href, label: span.text, ...(workspaceCwd === undefined ? {} : { workspaceCwd }) })
        : span.code === true
          ? resolveT3InlineCodeLinkTarget(span.text, workspaceCwd)
          : { kind: "none" as const };
      if (target.kind === "workspace-file") out.add(target.path);
    }
  };
  for (const block of blocks) {
    if (block.kind === "details") {
      scanSpans(block.summary);
      collectFilePaths(block.blocks, workspaceCwd, out);
      continue;
    }
    switch (block.kind) {
      case "heading":
      case "paragraph":
        scanSpans(block.spans);
        break;
      case "blockquote":
      case "footnote":
        collectFilePaths(block.blocks, workspaceCwd, out);
        break;
      case "list":
        for (const item of block.items) collectFilePaths(item.blocks, workspaceCwd, out);
        break;
      case "table":
        for (const cell of block.header) scanSpans(cell);
        for (const row of block.rows) for (const cell of row) scanSpans(cell);
        break;
      default:
        break;
    }
  }
  return out;
}

function renderDocument(document: T3MarkdownAstDocument, width: number, context: RenderContext): RenderOutput {
  return renderBlocks(document.blocks, width, context);
}

function copyCallbackId(callback: ((code: string) => void) | undefined): number {
  if (!callback) return 0;
  let id = copyCallbackIds.get(callback);
  if (id === undefined) {
    id = nextCopyCallbackId++;
    copyCallbackIds.set(callback, id);
  }
  return id;
}

function resultFromOutput(output: RenderOutput): NativeMarkdownRenderResult {
  return {
    lines: output.lines,
    copyTargets: output.copyTargets,
    linkTargets: output.links.map((link) => ({
      lineIndex: link.line,
      startCol: link.startCol,
      endCol: link.endCol,
      target: link.target,
    })),
  };
}

function attachInteractiveMetadata(result: NativeMarkdownRenderResult): void {
  const copyLines = new Map<number, MarkdownCodeCopyTarget[]>();
  for (const target of result.copyTargets) {
    const entries = copyLines.get(target.row) ?? [];
    entries.push(target);
    copyLines.set(target.row, entries);
  }
  for (const [lineIndex, targets] of copyLines) {
    const line = result.lines[lineIndex];
    if (line) attachMarkdownCodeCopyTargetsToLine(line, targets);
  }

  const linkLines = new Map<number, Array<{ readonly startCol: number; readonly endCol: number; readonly target: T3MarkdownLinkTarget }>>();
  for (const link of result.linkTargets) {
    const entries = linkLines.get(link.lineIndex) ?? [];
    entries.push({ startCol: link.startCol, endCol: link.endCol, target: link.target });
    linkLines.set(link.lineIndex, entries);
  }
  for (const [lineIndex, targets] of linkLines) {
    const line = result.lines[lineIndex];
    if (line) attachMarkdownLinkTargetsToLine(line, targets);
  }
}

export function createNativeHighlightedMarkdown(
  styles: Styles,
  theme: Theme,
  fallbackMarkdown?: HighlightedMarkdown,
  options: NativeHighlightedMarkdownOptions = {},
): ChatMarkdownRenderer {
  const copyScope = `chat-markdown-${nextRendererId++}`;
  const backend = options.backend === undefined ? createNativeMarkdownBackend(options) : options.backend;
  const highlightBackend = options.highlightBackend === undefined
    ? createRuneHighlightBackend({ libraryPath: options.libraryPath })
    : options.highlightBackend;
  const maxEntries = Math.max(1, options.maxCacheEntries ?? 512);
  const cache = new Map<string, NativeMarkdownRenderResult>();
  let hits = 0;
  let misses = 0;
  const fallbackRenderer = createMetadataMarkdown(styles, theme, fallbackMarkdown, {
    ...options,
    backend,
    highlightBackend,
    maxCacheEntries: maxEntries,
    cacheScope: `${options.cacheScope ?? "chat"}-base`,
  });

  const renderUncached = (source: string, width: number, renderOptions: ChatMarkdownLinesOptions): NativeMarkdownRenderResult => {
    const streaming = renderOptions.streaming === true;
    const polarity = renderOptions.polarity ?? resolveTerminalPolarity(options.themeMode);
    const frontmatter = frontmatterSummary(source);
    const body = rewriteCodexInlineDirectives(MarkdownFrontmatter.maskMarkdownFrontmatter(source));
    const ast = backend?.renderAst?.(body, width, { streaming });
    if (ast === null || ast === undefined) {
      return fallbackRenderer.render(source, width, renderOptions);
    }
    const paths = collectFilePaths(ast.blocks, renderOptions.workspaceCwd);
    const parentSuffixByPath = FileLinks.buildFileLinkParentSuffixByPath([...paths]);
    const context: RenderContext = {
      styles,
      theme,
      width,
      polarity,
      ...(renderOptions.workspaceCwd === undefined ? {} : { workspaceCwd: renderOptions.workspaceCwd }),
      parentSuffixByPath,
      skills: renderOptions.skills ?? [],
      highlightBackend,
      ...(renderOptions.onCopyCode === undefined ? {} : { onCopyCode: renderOptions.onCopyCode }),
      copyScope,
      copyScopePrefix: renderOptions.messageId ?? renderOptions.copyScope ?? copyScope,
      detailsOpenState: renderOptions.detailsOpenState ?? {},
      citationNumbers: new Map(),
    };
    const outputs: RenderOutput[] = [];
    if (frontmatter) outputs.push(renderFrontmatterCard(source, width, context));
    outputs.push(renderDocument(ast, width, context));
    const result = resultFromOutput(combineOutputs(outputs));
    attachInteractiveMetadata(result);
    return result;
  };

  const api: ChatMarkdownRenderer = {
    backendName: backend?.name ?? "fallback",
    lines(source, columns, lineOptions = {}) {
      return api.render(source, columns, lineOptions).lines;
    },
    render(source, columns, renderOptions = {}) {
      const width = Math.max(1, Math.floor(columns));
      const streaming = renderOptions.streaming === true;
      const polarity = renderOptions.polarity ?? resolveTerminalPolarity(options.themeMode);
      const callbackId = copyCallbackId(renderOptions.onCopyCode);
      const skillKey = (renderOptions.skills ?? []).map((skill) => skill.name).join("\u0001");
      const copyState = activeMarkdownCodeCopyKeys();
      const detailsKey = JSON.stringify(renderOptions.detailsOpenState ?? {});
      const key = `${width}\0${streaming ? 1 : 0}\0${polarity}\0${callbackId}\0${copyState}\0${renderOptions.workspaceCwd ?? ""}\0${renderOptions.messageId ?? ""}\0${renderOptions.copyScope ?? ""}\0${detailsKey}\0${skillKey}\0${source}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        hits += 1;
        cache.delete(key);
        cache.set(key, cached);
        return cached;
      }
      misses += 1;
      const result = renderUncached(source, width, { ...renderOptions, polarity });
      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, result);
      return result;
    },
    cacheStats() {
      return { size: cache.size, hits, misses };
    },
    clearCache() {
      cache.clear();
      hits = 0;
      misses = 0;
    },
  };
  return api;
}
