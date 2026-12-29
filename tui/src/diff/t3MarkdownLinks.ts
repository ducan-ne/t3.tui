import type { AssistantCitation } from "../t3-bridge/contracts.ts";
import {
  AssistantCitations,
  type CodexArtifactTemplates,
  ComposerContextReferences,
  FileLinks,
  MarkdownLinks,
  PathShared,
  ThreadLinks,
  WorkflowRunLinks,
} from "../t3-bridge/shared.ts";

export interface T3MarkdownSpan {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly strike?: boolean;
  readonly code?: boolean;
  readonly href?: string;
  readonly title?: string;
  readonly imageSrc?: string;
  readonly imageAlt?: string;
  readonly footnoteRef?: string;
}

export interface T3MarkdownHighlightedToken {
  readonly text: string;
  readonly fg?: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
}

export interface T3MarkdownHeadingBlock {
  readonly kind: "heading";
  readonly level: 1 | 2 | 3 | 4 | 5 | 6;
  readonly spans: readonly T3MarkdownSpan[];
}

export interface T3MarkdownParagraphBlock {
  readonly kind: "paragraph";
  readonly spans: readonly T3MarkdownSpan[];
}

export interface T3MarkdownCodeBlock {
  readonly kind: "code_block";
  readonly lang: string | null;
  readonly title?: string | null;
  readonly closed?: boolean;
  readonly rawCode: string;
  readonly highlightedLines: readonly (readonly T3MarkdownHighlightedToken[])[];
}

export interface T3MarkdownBlockquoteBlock {
  readonly kind: "blockquote";
  readonly alert?: "note" | "tip" | "important" | "warning" | "caution";
  readonly blocks: readonly T3MarkdownBlock[];
}

export interface T3MarkdownListItem {
  readonly checked?: boolean | null;
  readonly blocks: readonly T3MarkdownBlock[];
}

export interface T3MarkdownListBlock {
  readonly kind: "list";
  readonly ordered: boolean;
  readonly start?: number;
  readonly items: readonly T3MarkdownListItem[];
}

export type T3MarkdownTableAlignment = "left" | "center" | "right" | "none";

export interface T3MarkdownTableBlock {
  readonly kind: "table";
  readonly alignments: readonly T3MarkdownTableAlignment[];
  readonly header: readonly (readonly T3MarkdownSpan[])[];
  readonly rows: readonly (readonly (readonly T3MarkdownSpan[])[])[];
}

export interface T3MarkdownRuleBlock {
  readonly kind: "rule";
}

export interface T3MarkdownFootnoteBlock {
  readonly kind: "footnote";
  readonly label: string;
  readonly blocks: readonly T3MarkdownBlock[];
}

export interface T3MarkdownDetailsBlock {
  readonly kind: "details";
  readonly summary: readonly T3MarkdownSpan[];
  readonly open: boolean;
  readonly blocks: readonly T3MarkdownBlock[];
}

export type T3MarkdownBlock =
  | T3MarkdownHeadingBlock
  | T3MarkdownParagraphBlock
  | T3MarkdownCodeBlock
  | T3MarkdownBlockquoteBlock
  | T3MarkdownListBlock
  | T3MarkdownTableBlock
  | T3MarkdownRuleBlock
  | T3MarkdownFootnoteBlock
  | T3MarkdownDetailsBlock;

export interface T3MarkdownAstDocument {
  readonly blocks: readonly T3MarkdownBlock[];
}

export type T3MarkdownLinkTarget =
  | {
      readonly kind: "thread";
      readonly href: string;
      readonly threadId: string;
      readonly environmentId?: string;
    }
  | {
      readonly kind: "workspace-file";
      readonly path: string;
      readonly line?: number;
      readonly column?: number;
      readonly endLine?: number;
      readonly label: string;
    }
  | {
      readonly kind: "citation";
      readonly href: string;
      readonly label: string;
      readonly citation: AssistantCitation;
    }
  | {
      readonly kind: "composer-context";
      readonly href: string;
      readonly contextKind: string;
      readonly contextId: string;
      readonly label: string;
    }
  | {
      readonly kind: "external-url";
      readonly url: string;
      readonly host: string;
    }
  | {
      readonly kind: "details-toggle";
      readonly detailsKey: string;
      readonly open: boolean;
      readonly label: string;
    }
  | {
      readonly kind: "artifact-template";
      readonly template: CodexArtifactTemplates.CodexArtifactTemplate;
      readonly label: string;
    }
  | {
      readonly kind: "workflow-run";
      readonly href: string;
      readonly environmentId: string;
      readonly runId: string;
      readonly label: string;
    }
  | { readonly kind: "none" };

export interface T3MarkdownLinkTargetInput {
  readonly href: string;
  readonly label?: string;
  readonly workspaceCwd?: string;
  readonly cwd?: string;
  readonly baseDir?: string;
  readonly parentSuffixByPath?: ReadonlyMap<string, string>;
  /** The server's home folder, which `~/` paths are read under. */
  readonly homeDirectory?: string;
  /** Web origins whose thread addresses open in the app. */
  readonly appOrigins?: readonly string[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalBoolean(record: UnknownRecord, key: string): boolean | undefined | null {
  const value = record[key];
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : null;
}

function optionalString(record: UnknownRecord, key: string): string | undefined | null {
  const value = record[key];
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : null;
}

function booleanProps(
  record: UnknownRecord,
  keys: readonly string[],
): Readonly<Record<string, boolean>> | null {
  const out: Record<string, boolean> = {};
  for (const key of keys) {
    const value = optionalBoolean(record, key);
    if (value === null) return null;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function stringProps(
  record: UnknownRecord,
  keys: readonly string[],
): Readonly<Record<string, string>> | null {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = optionalString(record, key);
    if (value === null) return null;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function parseSpan(value: unknown): T3MarkdownSpan | null {
  if (!isRecord(value) || typeof value.text !== "string") return null;
  const booleans = booleanProps(value, ["bold", "italic", "strike", "code"]);
  const strings = stringProps(value, ["href", "title", "imageSrc", "imageAlt", "footnoteRef"]);
  if (booleans === null || strings === null) return null;
  return { text: value.text, ...booleans, ...strings };
}

function parseSpans(value: unknown): T3MarkdownSpan[] | null {
  if (!Array.isArray(value)) return null;
  const spans: T3MarkdownSpan[] = [];
  for (const item of value) {
    const span = parseSpan(item);
    if (span === null) return null;
    spans.push(span);
  }
  return spans;
}

function parseHighlightedToken(value: unknown): T3MarkdownHighlightedToken | null {
  if (!isRecord(value) || typeof value.text !== "string") return null;
  const booleans = booleanProps(value, ["bold", "italic"]);
  const strings = stringProps(value, ["fg"]);
  if (booleans === null || strings === null) return null;
  return { text: value.text, ...booleans, ...strings };
}

function parseHighlightedLines(
  value: unknown,
): (readonly T3MarkdownHighlightedToken[])[] | null {
  if (!Array.isArray(value)) return null;
  const lines: (readonly T3MarkdownHighlightedToken[])[] = [];
  for (const lineValue of value) {
    if (!Array.isArray(lineValue)) return null;
    const line: T3MarkdownHighlightedToken[] = [];
    for (const tokenValue of lineValue) {
      const token = parseHighlightedToken(tokenValue);
      if (token === null) return null;
      line.push(token);
    }
    lines.push(line);
  }
  return lines;
}

function isHeadingLevel(value: unknown): value is 1 | 2 | 3 | 4 | 5 | 6 {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6;
}

function isAlert(value: unknown): value is "note" | "tip" | "important" | "warning" | "caution" {
  return (
    value === "note" ||
    value === "tip" ||
    value === "important" ||
    value === "warning" ||
    value === "caution"
  );
}

function isTableAlignment(value: unknown): value is T3MarkdownTableAlignment {
  return value === "left" || value === "center" || value === "right" || value === "none";
}

function parseNestedBlocks(value: unknown, depth: number): T3MarkdownBlock[] | null {
  if (!Array.isArray(value) || depth > 64) return null;
  const blocks: T3MarkdownBlock[] = [];
  for (const item of value) {
    const block = parseBlock(item, depth + 1);
    if (block === null) return null;
    blocks.push(block);
  }
  return blocks;
}

function parseSpanMatrix(value: unknown): T3MarkdownSpan[][][] | null {
  if (!Array.isArray(value)) return null;
  const rows: T3MarkdownSpan[][][] = [];
  for (const rowValue of value) {
    if (!Array.isArray(rowValue)) return null;
    const row: T3MarkdownSpan[][] = [];
    for (const cellValue of rowValue) {
      const cell = parseSpans(cellValue);
      if (cell === null) return null;
      row.push(cell);
    }
    rows.push(row);
  }
  return rows;
}

function parseBlock(value: unknown, depth = 0): T3MarkdownBlock | null {
  if (!isRecord(value) || typeof value.kind !== "string" || depth > 64) return null;
  switch (value.kind) {
    case "heading": {
      if (!isHeadingLevel(value.level)) return null;
      const spans = parseSpans(value.spans);
      return spans === null ? null : { kind: "heading", level: value.level, spans };
    }
    case "paragraph": {
      const spans = parseSpans(value.spans);
      return spans === null ? null : { kind: "paragraph", spans };
    }
    case "code_block": {
      if (
        (typeof value.lang !== "string" && value.lang !== null) ||
        typeof value.rawCode !== "string"
      ) {
        return null;
      }
      const highlightedLines = parseHighlightedLines(value.highlightedLines);
      if (highlightedLines === null) return null;
      if (
        (value.title !== undefined && value.title !== null && typeof value.title !== "string") ||
        (value.closed !== undefined && typeof value.closed !== "boolean")
      ) {
        return null;
      }
      return {
        kind: "code_block",
        lang: value.lang,
        ...(value.title === undefined ? {} : { title: value.title }),
        ...(value.closed === undefined ? {} : { closed: value.closed }),
        rawCode: value.rawCode,
        highlightedLines,
      };
    }
    case "blockquote": {
      if (value.alert !== undefined && !isAlert(value.alert)) return null;
      const blocks = parseNestedBlocks(value.blocks, depth);
      if (blocks === null) return null;
      return {
        kind: "blockquote",
        ...(value.alert === undefined ? {} : { alert: value.alert }),
        blocks,
      };
    }
    case "list": {
      if (typeof value.ordered !== "boolean" || !Array.isArray(value.items)) return null;
      if (
        value.start !== undefined &&
        (typeof value.start !== "number" || !Number.isInteger(value.start) || value.start < 0)
      ) {
        return null;
      }
      const items: T3MarkdownListItem[] = [];
      for (const itemValue of value.items) {
        if (!isRecord(itemValue)) return null;
        if (
          itemValue.checked !== undefined &&
          typeof itemValue.checked !== "boolean" &&
          itemValue.checked !== null
        ) {
          return null;
        }
        const itemBlocks = parseNestedBlocks(itemValue.blocks, depth);
        if (itemBlocks === null) return null;
        items.push({
          ...(itemValue.checked === undefined ? {} : { checked: itemValue.checked }),
          blocks: itemBlocks,
        });
      }
      return {
        kind: "list",
        ordered: value.ordered,
        ...(value.start === undefined ? {} : { start: value.start }),
        items,
      };
    }
    case "table": {
      if (!Array.isArray(value.alignments) || !value.alignments.every(isTableAlignment)) return null;
      if (!Array.isArray(value.header)) return null;
      const header: T3MarkdownSpan[][] = [];
      for (const cellValue of value.header) {
        const cell = parseSpans(cellValue);
        if (cell === null) return null;
        header.push(cell);
      }
      const rows = parseSpanMatrix(value.rows);
      return rows === null
        ? null
        : { kind: "table", alignments: [...value.alignments], header, rows };
    }
    case "rule":
      return { kind: "rule" };
    case "footnote": {
      if (typeof value.label !== "string") return null;
      const blocks = parseNestedBlocks(value.blocks, depth);
      return blocks === null ? null : { kind: "footnote", label: value.label, blocks };
    }
    case "details": {
      if (typeof value.open !== "boolean") return null;
      const summary = parseSpans(value.summary);
      const blocks = parseNestedBlocks(value.blocks, depth);
      return summary === null || blocks === null
        ? null
        : { kind: "details", summary, open: value.open, blocks };
    }
    default:
      return null;
  }
}

export function parseT3MarkdownAstDocument(value: unknown): T3MarkdownAstDocument | null {
  if (!isRecord(value)) return null;
  const blocks = parseNestedBlocks(value.blocks, 0);
  return blocks === null ? null : { blocks };
}

export function parseT3MarkdownAstJson(json: string): T3MarkdownAstDocument | null {
  try {
    return parseT3MarkdownAstDocument(JSON.parse(json));
  } catch {
    return null;
  }
}

function targetInput(
  input: string | T3MarkdownLinkTargetInput,
  workspaceCwd: string | undefined,
  label: string | undefined,
): T3MarkdownLinkTargetInput {
  if (typeof input !== "string") return input;
  return {
    href: input,
    ...(workspaceCwd === undefined ? {} : { workspaceCwd }),
    ...(label === undefined ? {} : { label }),
  };
}

function workspaceFileTarget(
  path: string,
  line: number | undefined,
  column: number | undefined,
  endLine: number | undefined,
  parentSuffixByPath: ReadonlyMap<string, string> = new Map(),
): T3MarkdownLinkTarget {
  const position = {
    path,
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine }),
  };
  const label =
    line !== undefined && endLine !== undefined
      ? `${FileLinks.fileLinkLabel({ path }, parentSuffixByPath)}#L${line}-${endLine}`
      : FileLinks.fileLinkLabel(position, parentSuffixByPath);
  return {
    kind: "workspace-file",
    path,
    ...(line === undefined ? {} : { line }),
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine }),
    label,
  };
}

function resolveWorkspaceFileTarget(
  href: string,
  cwd: string | undefined,
  baseDir: string | undefined,
  parentSuffixByPath?: ReadonlyMap<string, string>,
  homeDirectory?: string,
): T3MarkdownLinkTarget | null {
  const resolved = MarkdownLinks.resolveMarkdownFileLink(href, cwd, baseDir, homeDirectory);
  if (resolved === null) return null;
  return workspaceFileTarget(
    resolved.position.path,
    resolved.position.line,
    resolved.position.column,
    resolved.position.endLine,
    parentSuffixByPath,
  );
}

function externalUrlTarget(href: string): T3MarkdownLinkTarget {
  try {
    const url = new URL(href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "none" };
    return { kind: "external-url", url: href, host: url.hostname };
  } catch {
    return { kind: "none" };
  }
}

export function resolveT3MarkdownLinkTarget(input: T3MarkdownLinkTargetInput): T3MarkdownLinkTarget;
export function resolveT3MarkdownLinkTarget(
  href: string,
  workspaceCwd?: string,
  label?: string,
): T3MarkdownLinkTarget;
export function resolveT3MarkdownLinkTarget(
  input: string | T3MarkdownLinkTargetInput,
  workspaceCwd?: string,
  label?: string,
): T3MarkdownLinkTarget {
  const resolvedInput = targetInput(input, workspaceCwd, label);
  const href = MarkdownLinks.normalizeMarkdownLinkDestination(resolvedInput.href);
  if (href.length === 0) return { kind: "none" };
  const cwd = resolvedInput.workspaceCwd ?? resolvedInput.cwd;
  const baseDir = resolvedInput.baseDir ?? cwd;

  const thread = ThreadLinks.parseThreadLinkHref(href, resolvedInput.appOrigins);
  if (thread !== null) {
    return {
      kind: "thread",
      href,
      threadId: thread.threadId,
      ...(thread.environmentId === null ? {} : { environmentId: thread.environmentId }),
    };
  }

  const citation = AssistantCitations.parseAssistantCitationHref(href);
  if (citation !== null) {
    return {
      kind: "citation",
      href,
      label: resolvedInput.label?.trim() || AssistantCitations.assistantCitationLabel(citation),
      citation,
    };
  }

  const composerContext = ComposerContextReferences.parseComposerContextHref(href);
  if (composerContext !== null) {
    return {
      kind: "composer-context",
      href,
      contextKind: composerContext.kind,
      contextId: composerContext.contextId,
      label: resolvedInput.label?.trim() || composerContext.contextId,
    };
  }

  const run = WorkflowRunLinks.parseWorkflowRunHref(href);
  if (run !== null) {
    return {
      kind: "workflow-run",
      href,
      environmentId: run.environmentId,
      runId: run.runId,
      label: resolvedInput.label?.trim() || "Workflow run",
    };
  }

  const fileTarget = resolveWorkspaceFileTarget(href, cwd, baseDir, resolvedInput.parentSuffixByPath, resolvedInput.homeDirectory);
  if (fileTarget !== null) return fileTarget;

  return externalUrlTarget(href);
}

export function resolveT3InlineCodeLinkTarget(
  text: string,
  workspaceCwd?: string,
  parentSuffixByPath?: ReadonlyMap<string, string>,
  host?: { readonly homeDirectory?: string | undefined; readonly windowsDrivePaths?: boolean | undefined },
): T3MarkdownLinkTarget {
  const candidate = MarkdownLinks.inlineCodeFilePathCandidate(text);
  // Code is linked by its shape alone: a host that cannot open drive paths leaves `C:\x` as code.
  if (candidate === null || (host?.windowsDrivePaths === false && PathShared.isWindowsDrivePath(candidate))) return { kind: "none" };
  return (
    resolveWorkspaceFileTarget(candidate, workspaceCwd, workspaceCwd, parentSuffixByPath, host?.homeDirectory) ?? { kind: "none" }
  );
}
