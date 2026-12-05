import type { AssistantCitation } from "../t3-bridge/index.ts";
import { T3Shared } from "../t3-bridge/index.ts";

export type ComposerPromptSegment =
  | {
      type: "text";
      text: string;
    }
  | {
      type: "mention";
      path: string;
      source: string;
    }
  | {
      type: "skill";
      name: string;
      source: string;
    }
  | {
      type: "model";
      instanceId: string;
      model: string;
      source: string;
    }
  | {
      type: "citation";
      citation: AssistantCitation;
      source: string;
    }
  | {
      type: "context-reference";
      kind: string;
      contextId: string;
      label: string;
      source: string;
    };

export interface ComposerModelMentionOccurrence {
  readonly instanceId: string;
  readonly model: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
}

type InlineToken = T3Shared.ComposerInlineTokens.ComposerInlineToken;

type PromptInlineToken =
  | InlineToken
  | (ComposerModelMentionOccurrence & { readonly type: "model" })
  | {
      readonly type: "citation";
      readonly citation: AssistantCitation;
      readonly source: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly type: "context-reference";
      readonly kind: string;
      readonly contextId: string;
      readonly label: string;
      readonly source: string;
      readonly start: number;
      readonly end: number;
    };

export type ComposerPromptInlineToken = PromptInlineToken;

function rangeIncludesIndex(start: number, end: number, index: number): boolean {
  return start <= index && index < end;
}

function pushTextSegment(segments: ComposerPromptSegment[], text: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.type === "text") {
    last.text += text;
    return;
  }
  segments.push({ type: "text", text });
}

function forEachPromptTextSlice(
  prompt: string,
  visitor: (text: string, promptOffset: number) => boolean | void,
): boolean {
  return prompt.length > 0 && visitor(prompt, 0) === true;
}

function forEachMentionMatch(
  prompt: string,
  visitor: (
    match: Extract<InlineToken, { type: "mention" }>,
    promptOffset: number,
  ) => boolean | void,
): boolean {
  return forEachPromptTextSlice(prompt, (text, promptOffset) => {
    for (const match of collectComposerPromptInlineTokens(text)) {
      if (match.type !== "mention") {
        continue;
      }
      if (visitor(match, promptOffset) === true) {
        return true;
      }
    }
    return false;
  });
}

function scanDelimitedMath(
  text: string,
  open: string,
  close: string,
  ranges: Array<{ start: number; end: number }>,
  multiline: boolean,
): void {
  let from = 0;
  while (from < text.length) {
    const start = text.indexOf(open, from);
    if (start === -1) return;
    const contentStart = start + open.length;
    let end = text.indexOf(close, contentStart);
    while (
      end !== -1 &&
      close === "$" &&
      (text[end - 1] === undefined || /\s/.test(text[end - 1] ?? ""))
    ) {
      end = text.indexOf(close, end + close.length);
    }
    if (end === -1) return;
    const content = text.slice(contentStart, end);
    if (content.length > 0 && (multiline || !/[\r\n]/.test(content))) {
      ranges.push({ start, end: end + close.length });
    }
    from = end + close.length;
  }
}

/**
 * A lightweight source-offset math scanner. It intentionally covers the delimiter forms the
 * composer needs to protect (`$…$`, `$$…$$`, `\(...\)`, `\[...\]`, and fenced math blocks)
 * without pulling the web app's Markdown renderer into the terminal package.
 */
export function markdownLikeMathRanges(text: string): Array<{ start: number; end: number }> {
  if (!/[$\\]|(?:`{3,}|~{3,})[ \t]*math\b/.test(text)) return [];
  const ranges: Array<{ start: number; end: number }> = [];

  const fence = /^[ \t]*(`{3,}|~{3,})[ \t]*math\b[^\n]*(?:\n|$)/gim;
  for (const match of text.matchAll(fence)) {
    const opener = match[1] ?? "```";
    const start = match.index ?? 0;
    const contentStart = start + match[0].length;
    const closePattern = new RegExp(`^[ \\t]*${opener[0] === "`" ? "`" : "~"}{${opener.length},}[ \\t]*$`, "m");
    const rest = text.slice(contentStart);
    const close = closePattern.exec(rest);
    if (close) {
      ranges.push({ start, end: contentStart + close.index + close[0].length });
    }
  }

  scanDelimitedMath(text, "\\(", "\\)", ranges, false);
  scanDelimitedMath(text, "\\[", "\\]", ranges, true);
  scanDelimitedMath(text, "$$", "$$", ranges, true);
  scanDelimitedMath(text, "$", "$", ranges, false);

  return ranges
    .filter(({ start, end }) => start < end)
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .filter((range, index, all) => index === 0 || range.start >= (all[index - 1]?.end ?? 0));
}

// Instance ids match ProviderInstanceId; model slugs may contain `/`, as in `opencode/anthropic/opus`.
const MODEL_MENTION_PATTERN = /(?<![^\s,(["'])model:([a-zA-Z][a-zA-Z0-9_-]*)\/([^\s,"']+)/gu;
const SENTENCE_PUNCTUATION = ".;:!?";
const CLOSING_BRACKETS: Readonly<Record<string, string>> = { ")": "(", "]": "[" };

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

// Slugs like `foo(bar)` or `GPT-6.1-Sol[1m]` keep balanced brackets; prose wrapping them does not.
function trimModelSlug(slug: string): string {
  let end = slug.length;
  const unmatched = new Map<string, number>();
  while (end > 0) {
    const last = slug[end - 1]!;
    if (SENTENCE_PUNCTUATION.includes(last)) {
      end -= 1;
      continue;
    }
    const opening = CLOSING_BRACKETS[last];
    if (opening === undefined) break;
    const excess = unmatched.get(last) ?? countOf(slug, last) - countOf(slug, opening);
    if (excess <= 0) break;
    unmatched.set(last, excess - 1);
    end -= 1;
  }
  return slug.slice(0, end);
}

/** Finds the `model:<instance>/<model>` references that T3 Code writes for model mentions. */
export function collectComposerModelMentions(
  text: string,
): ReadonlyArray<ComposerModelMentionOccurrence> {
  if (!text.includes("model:")) return [];
  const occurrences: ComposerModelMentionOccurrence[] = [];
  for (const match of text.matchAll(MODEL_MENTION_PATTERN)) {
    const instanceId = match[1]!;
    const model = trimModelSlug(match[2]!);
    if (model.length === 0) continue;
    const start = match.index;
    const end = start + "model:".length + instanceId.length + 1 + model.length;
    occurrences.push({ instanceId, model, source: text.slice(start, end), start, end });
  }
  return occurrences;
}

// Like `$skill`, a typed reference waits for whitespace so `gpt-6` cannot chip while typing `gpt-6.1`.
function collectModelTokens(text: string, inlineTokens: ReadonlyArray<InlineToken>) {
  const mentions = collectComposerModelMentions(text).filter((mention) =>
    /\s/.test(text[mention.end] ?? ""),
  );
  if (mentions.length === 0) return [];
  const taken = [
    ...inlineTokens,
    ...T3Shared.ComposerInlineTokens.composerMathRanges(text, markdownLikeMathRanges),
  ];
  return mentions
    .filter(
      (mention) => !taken.some((range) => mention.start < range.end && mention.end > range.start),
    )
    .map((mention) => ({ ...mention, type: "model" as const }));
}

export function collectComposerPromptInlineTokens(text: string): ComposerPromptInlineToken[] {
  const inlineTokens = T3Shared.ComposerInlineTokens.collectComposerInlineTokens(text, {
    findMath: markdownLikeMathRanges,
  });
  const models = collectModelTokens(text, inlineTokens);
  const tokens: PromptInlineToken[] =
    models.length === 0
      ? [...inlineTokens]
      : ([...inlineTokens, ...models].sort((left, right) => left.start - right.start) as PromptInlineToken[]);
  const citations = T3Shared.AssistantCitations.collectAssistantCitations(text);
  const references = T3Shared.ComposerContextReferences.collectComposerContextReferences(text);
  if (citations.length === 0 && references.length === 0) return tokens;

  // An unfinished @ mention can otherwise consume the start of a link label.
  const links: PromptInlineToken[] = [
    ...citations.map((match) => ({ ...match, type: "citation" as const })),
    ...references.map((match) => ({ ...match, type: "context-reference" as const })),
  ];
  return [
    ...tokens.filter(
      (token) => !links.some((link) => token.start < link.end && token.end > link.start),
    ),
    ...links,
  ].sort((left, right) => left.start - right.start);
}

function splitPromptTextIntoComposerSegments(text: string): ComposerPromptSegment[] {
  const segments: ComposerPromptSegment[] = [];
  if (!text) {
    return segments;
  }

  const tokenMatches = collectComposerPromptInlineTokens(text);
  let cursor = 0;
  for (const match of tokenMatches) {
    if (match.start < cursor) {
      continue;
    }

    if (match.start > cursor) {
      pushTextSegment(segments, text.slice(cursor, match.start));
    }

    if (match.type === "citation") {
      segments.push({ type: "citation", citation: match.citation, source: match.source });
    } else if (match.type === "context-reference") {
      segments.push({
        type: "context-reference",
        kind: match.kind,
        contextId: match.contextId,
        label: match.label,
        source: match.source,
      });
    } else if (match.type === "mention") {
      segments.push({
        type: "mention",
        path: match.value,
        source: match.source,
      });
    } else if (match.type === "model") {
      segments.push({
        type: "model",
        instanceId: match.instanceId,
        model: match.model,
        source: match.source,
      });
    } else {
      segments.push({ type: "skill", name: match.value, source: match.source });
    }

    cursor = match.end;
  }

  if (cursor < text.length) {
    pushTextSegment(segments, text.slice(cursor));
  }

  return segments;
}

export function selectionTouchesMentionBoundary(
  prompt: string,
  start: number,
  end: number,
): boolean {
  if (!prompt || start >= end) {
    return false;
  }

  return forEachMentionMatch(prompt, (match, promptOffset) => {
    const mentionStart = promptOffset + match.start;
    const mentionEnd = promptOffset + match.end;
    const beforeMentionIndex = mentionStart - 1;
    const afterMentionIndex = mentionEnd;

    if (
      beforeMentionIndex >= 0 &&
      /\s/.test(prompt[beforeMentionIndex] ?? "") &&
      rangeIncludesIndex(start, end, beforeMentionIndex)
    ) {
      return true;
    }

    if (
      afterMentionIndex < prompt.length &&
      /\s/.test(prompt[afterMentionIndex] ?? "") &&
      rangeIncludesIndex(start, end, afterMentionIndex)
    ) {
      return true;
    }
    return false;
  });
}

export function splitPromptIntoComposerSegments(prompt: string): ComposerPromptSegment[] {
  return splitPromptTextIntoComposerSegments(prompt);
}
