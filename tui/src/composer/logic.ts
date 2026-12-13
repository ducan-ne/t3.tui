import type {
  AssistantCitation,
  ClientSettings,
  EnvironmentId,
  ResolvedKeybindingsConfig,
} from "../t3-bridge/index.ts";
import { T3Shared } from "../t3-bridge/index.ts";
import {
  splitPromptIntoComposerSegments,
  type ComposerPromptSegment,
} from "./mentions.ts";
import {
  resolveShortcutCommand,
  type ShortcutEventLike,
  type ShortcutMatchContext,
} from "./keybindings.ts";

export type ComposerTriggerKind = "path" | "pull-request" | "slash-command" | "skill";
export type ComposerSlashCommand = "model" | "side" | "btw" | "clear";
export type ComposerSubmissionIntent = "foreground" | "background" | "next" | "alternate";

export interface ComposerTrigger {
  kind: ComposerTriggerKind;
  query: string;
  rangeStart: number;
  rangeEnd: number;
}

export interface ComposerPathSearchTargetLike {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly query: string;
}

export function isPathSuggestionCurrent(
  searchTarget: ComposerPathSearchTargetLike,
  trigger: ComposerTrigger | null,
  environmentId: EnvironmentId | null,
  cwd: string | null,
) {
  return (
    trigger?.kind === "path" &&
    searchTarget.environmentId === environmentId &&
    searchTarget.cwd === cwd &&
    searchTarget.query === trigger.query.trim()
  );
}

export function formatAssistantCitationForComposer(citation: AssistantCitation, comment = "") {
  return `${T3Shared.AssistantCitations.serializeAssistantCitation(
    T3Shared.AssistantCitations.withAssistantCitationComment(citation, comment),
  )} `;
}

export function composerRequiresModifier(
  sendShortcut: ClientSettings["sendShortcut"] | undefined,
  prompt: string,
) {
  return (
    sendShortcut === "mod-enter" ||
    (sendShortcut === "mod-enter-multiline" && /[\r\n]/.test(prompt))
  );
}

export function composerSubmissionIntentForKey(input: {
  event: ShortcutEventLike & { isComposing?: boolean; keyCode?: number; repeat?: boolean };
  keybindings: ResolvedKeybindingsConfig;
  /** The when-clause context the shell's shortcut listeners see, so both resolve Enter alike. */
  context: Partial<ShortcutMatchContext>;
  platform?: string;
  isSoftwareKeyboardOpen: boolean;
  isDraftThread: boolean;
  isRunning?: boolean;
  sendShortcut?: ClientSettings["sendShortcut"];
  prompt?: string;
}): ComposerSubmissionIntent | null {
  const { event } = input;
  if (event.isComposing || event.keyCode === 229 || event.repeat) return null;
  if (input.isSoftwareKeyboardOpen && event.key === "Enter" && !event.metaKey && !event.ctrlKey)
    return null;
  const command = resolveShortcutCommand(event, input.keybindings, {
    ...(input.platform === undefined ? {} : { platform: input.platform }),
    context: {
      ...input.context,
      composerFocus: true,
      editableFocus: true,
      draftThreadRoute: input.isDraftThread,
      turnRunning: input.isRunning === true,
      composerRequiresModifier: composerRequiresModifier(input.sendShortcut, input.prompt ?? ""),
    },
  });
  if (command === "composer.sendAlternate" && input.isRunning) return "alternate";
  if (command === "composer.sendBackground" && input.isDraftThread) return "background";
  if (command === "composer.sendAndNewThread" && !input.isDraftThread) return "background";
  if (command === "composer.sendAndNextThread" && !input.isDraftThread) return "next";
  // The shell consumes `thread.steerQueuedMessage` while a queued message exists, so reaching
  // here means the queue is empty and the chord sends like Enter.
  if (
    (command !== null && command !== "thread.steerQueuedMessage") ||
    event.key !== "Enter" ||
    event.shiftKey ||
    event.altKey
  )
    return null;
  if (
    composerRequiresModifier(input.sendShortcut, input.prompt ?? "") &&
    !event.metaKey &&
    !event.ctrlKey
  )
    return null;
  return "foreground";
}

function clampCursor(text: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(cursor)));
}

function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

function tokenStartForCursor(text: string, cursor: number): number {
  let index = cursor - 1;
  while (index >= 0 && !isWhitespace(text[index] ?? "")) {
    index -= 1;
  }
  return index + 1;
}

export function expandCollapsedComposerCursor(
  text: string,
  cursorInput: number,
  literalText = false,
): number {
  if (literalText) return clampCursor(text, cursorInput);
  const collapsedCursor = clampCursor(text, cursorInput);
  const segments = splitPromptIntoComposerSegments(text);
  if (segments.length === 0) {
    return collapsedCursor;
  }

  let remaining = collapsedCursor;
  let expandedCursor = 0;

  for (const segment of segments) {
    if (
      segment.type === "mention" ||
      segment.type === "citation" ||
      segment.type === "context-reference"
    ) {
      const expandedLength = segment.source.length;
      if (remaining <= 1) {
        return expandedCursor + (remaining === 0 ? 0 : expandedLength);
      }
      remaining -= 1;
      expandedCursor += expandedLength;
      continue;
    }
    if (segment.type === "skill" || segment.type === "model") {
      const expandedLength = segment.source.length;
      if (remaining <= 1) {
        return expandedCursor + (remaining === 0 ? 0 : expandedLength);
      }
      remaining -= 1;
      expandedCursor += expandedLength;
      continue;
    }

    const segmentLength = segment.text.length;
    if (remaining <= segmentLength) {
      return expandedCursor + remaining;
    }
    remaining -= segmentLength;
    expandedCursor += segmentLength;
  }

  return expandedCursor;
}

function collapsedSegmentLength(segment: ComposerPromptSegment): number {
  if (segment.type === "text") {
    return segment.text.length;
  }
  return 1;
}

function clampCollapsedComposerCursorForSegments(
  segments: ReadonlyArray<ComposerPromptSegment>,
  cursorInput: number,
): number {
  const collapsedLength = segments.reduce(
    (total, segment) => total + collapsedSegmentLength(segment),
    0,
  );
  if (!Number.isFinite(cursorInput)) {
    return collapsedLength;
  }
  return Math.max(0, Math.min(collapsedLength, Math.floor(cursorInput)));
}

export function clampCollapsedComposerCursor(
  text: string,
  cursorInput: number,
  literalText = false,
): number {
  if (literalText) return clampCursor(text, cursorInput);
  return clampCollapsedComposerCursorForSegments(
    splitPromptIntoComposerSegments(text),
    cursorInput,
  );
}

export function collapseExpandedComposerCursor(
  text: string,
  cursorInput: number,
  literalText = false,
): number {
  if (literalText) return clampCursor(text, cursorInput);
  const expandedCursor = clampCursor(text, cursorInput);
  const segments = splitPromptIntoComposerSegments(text);
  if (segments.length === 0) {
    return expandedCursor;
  }

  let remaining = expandedCursor;
  let collapsedCursor = 0;

  for (const segment of segments) {
    if (
      segment.type === "mention" ||
      segment.type === "citation" ||
      segment.type === "context-reference"
    ) {
      const expandedLength = segment.source.length;
      if (remaining === 0) {
        return collapsedCursor;
      }
      if (remaining <= expandedLength) {
        return collapsedCursor + 1;
      }
      remaining -= expandedLength;
      collapsedCursor += 1;
      continue;
    }
    if (segment.type === "skill" || segment.type === "model") {
      const expandedLength = segment.source.length;
      if (remaining === 0) {
        return collapsedCursor;
      }
      if (remaining <= expandedLength) {
        return collapsedCursor + 1;
      }
      remaining -= expandedLength;
      collapsedCursor += 1;
      continue;
    }

    const segmentLength = segment.text.length;
    if (remaining <= segmentLength) {
      return collapsedCursor + remaining;
    }
    remaining -= segmentLength;
    collapsedCursor += segmentLength;
  }

  return collapsedCursor;
}

export function detectComposerTrigger(text: string, cursorInput: number): ComposerTrigger | null {
  const cursor = clampCursor(text, cursorInput);
  const tokenStart = tokenStartForCursor(text, cursor);
  const token = text.slice(tokenStart, cursor);
  if (token.startsWith("/")) {
    if (T3Shared.ComposerTrigger.isPathWord(text, tokenStart, cursor, isWhitespace)) return null;
    return {
      kind: "slash-command",
      query: token.slice(1),
      rangeStart: tokenStart,
      rangeEnd: cursor,
    };
  }
  const pullRequestTrigger = T3Shared.ComposerTrigger.detectComposerPullRequestTrigger(
    token,
    cursor,
  );
  if (pullRequestTrigger) return pullRequestTrigger;
  const skillPrefix = /^\p{Sc}/u.exec(token);
  if (skillPrefix) {
    if (T3Shared.ComposerTrigger.isCurrencyAmountQuery(token.slice(skillPrefix[0].length)))
      return null;
    return {
      kind: "skill",
      query: token.slice(skillPrefix[0].length),
      rangeStart: tokenStart,
      rangeEnd: cursor,
    };
  }
  if (!token.startsWith("@")) {
    return null;
  }

  return {
    kind: "path",
    query: token.slice(1),
    rangeStart: tokenStart,
    rangeEnd: cursor,
  };
}

export function pastedPathQueryLength(
  lineBefore: string,
  pasted: string,
  pathQueryActive = true,
): number {
  if (!pathQueryActive) return 0;
  if (detectComposerTrigger(lineBefore, lineBefore.length)?.kind !== "path") return 0;
  return /^\S*/.exec(pasted)![0].length;
}

export function composerStateAtPromptEnd(
  text: string,
  literalText = false,
): {
  cursor: number;
  trigger: ComposerTrigger | null;
} {
  const cursor = collapseExpandedComposerCursor(text, text.length, literalText);
  return {
    cursor,
    trigger: literalText
      ? null
      : detectComposerTrigger(text, expandCollapsedComposerCursor(text, cursor)),
  };
}

/**
 * A replacement ending in a space swallows one space already after the range, so inserting
 * `@file ` before existing text does not leave a double space.
 */
export function extendReplacementRangeForTrailingSpace(
  text: string,
  rangeEnd: number,
  replacement: string,
): number {
  if (!replacement.endsWith(" ")) {
    return rangeEnd;
  }
  return text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
}

export function replaceTextRange(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  replacement: string,
): { text: string; cursor: number } {
  return T3Shared.ComposerTrigger.replaceTextRange(text, rangeStart, rangeEnd, replacement);
}

export interface ComposerSlashCommandItem {
  readonly id: string;
  readonly type: "slash-command";
  readonly command: ComposerSlashCommand;
  readonly label: string;
  readonly description: string;
}

export interface ComposerProviderSlashCommandItem {
  readonly id: string;
  readonly type: "provider-slash-command";
  readonly command: { readonly name: string };
  readonly provider: string;
  readonly label: string;
  readonly description: string;
}

export interface ComposerSkillCommandItem {
  readonly id: string;
  readonly type: "skill";
  readonly provider: string;
  readonly skill: {
    readonly name: string;
    readonly displayName?: string | null;
    readonly shortDescription?: string | null;
    readonly description?: string | null;
    readonly scope?: string | null;
    readonly path?: string;
    readonly enabled?: boolean;
  };
  readonly label: string;
  readonly description: string;
}

export type ComposerSlashSearchItem =
  | ComposerSlashCommandItem
  | ComposerProviderSlashCommandItem
  | ComposerSkillCommandItem;

/** Provider commands, `/side`, `/btw` and `/clear` work only at the message start. */
export function slashCommandItemsForPromptPosition(
  items: ReadonlyArray<ComposerSlashSearchItem>,
  isAtPromptStart: boolean,
): ComposerSlashSearchItem[] {
  if (isAtPromptStart) {
    return [...items];
  }
  return items.filter(
    (item) =>
      item.type === "skill" ||
      (item.type === "slash-command" &&
        item.command !== "side" &&
        item.command !== "btw" &&
        item.command !== "clear"),
  );
}

function normalizeSearchQuery(input: string, options?: { trimLeadingPattern?: RegExp }): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  return options?.trimLeadingPattern
    ? trimmed.replace(options.trimLeadingPattern, "").toLowerCase()
    : trimmed.toLowerCase();
}

function scoreSubsequenceMatch(
  value: string,
  query: string,
  options?: { ignorePosition?: boolean },
): number | null {
  if (!query) return 0;
  let queryIndex = 0;
  let queryCodePoint = query.codePointAt(0);
  let firstMatchIndex = -1;
  let previousMatchIndex = -1;
  let gapPenalty = 0;

  for (let valueIndex = 0, valueStep = 1; valueIndex < value.length; valueIndex += valueStep) {
    const valueCodePoint = value.codePointAt(valueIndex)!;
    valueStep = valueCodePoint > 0xffff ? 2 : 1;
    if (valueCodePoint !== queryCodePoint) continue;

    if (firstMatchIndex === -1) firstMatchIndex = valueIndex;
    if (previousMatchIndex !== -1) gapPenalty += valueIndex - previousMatchIndex - 1;

    previousMatchIndex = valueIndex + valueStep - 1;
    queryIndex += valueStep;
    if (queryIndex === query.length) {
      const spanPenalty = previousMatchIndex - firstMatchIndex + 1 - query.length;
      if (options?.ignorePosition) return gapPenalty * 3 + spanPenalty;
      const lengthPenalty = Math.min(64, value.length - query.length);
      return firstMatchIndex * 2 + gapPenalty * 3 + spanPenalty + lengthPenalty;
    }
    queryCodePoint = query.codePointAt(queryIndex);
  }
  return null;
}

function lengthPenalty(value: string, query: string): number {
  return Math.min(64, Math.max(0, value.length - query.length));
}

function findBoundaryMatchIndex(
  value: string,
  query: string,
  boundaryMarkers: readonly string[],
): number | null {
  let bestIndex: number | null = null;
  for (const marker of boundaryMarkers) {
    const index = value.indexOf(`${marker}${query}`);
    if (index === -1) continue;
    const matchIndex = index + marker.length;
    if (bestIndex === null || matchIndex < bestIndex) bestIndex = matchIndex;
  }
  return bestIndex;
}

function scoreQueryMatch(input: {
  value: string;
  query: string;
  exactBase: number;
  prefixBase?: number;
  boundaryBase?: number;
  includesBase?: number;
  fuzzyBase?: number;
  boundaryMarkers?: readonly string[];
  ignorePosition?: boolean;
}): number | null {
  const { value, query } = input;
  const ignorePosition = input.ignorePosition === true;
  const penalty = ignorePosition ? 0 : lengthPenalty(value, query);
  if (!value || !query) return null;
  if (value === query) return input.exactBase;
  if (input.prefixBase !== undefined && value.startsWith(query)) {
    return input.prefixBase + penalty;
  }
  if (input.boundaryBase !== undefined) {
    const boundaryIndex = findBoundaryMatchIndex(
      value,
      query,
      input.boundaryMarkers ?? [" ", "-", "_", "/"],
    );
    if (boundaryIndex !== null) {
      return input.boundaryBase + (ignorePosition ? 0 : boundaryIndex * 2) + penalty;
    }
  }
  if (input.includesBase !== undefined) {
    const includesIndex = value.indexOf(query);
    if (includesIndex !== -1) {
      return input.includesBase + (ignorePosition ? 0 : includesIndex * 2) + penalty;
    }
  }
  if (input.fuzzyBase !== undefined) {
    const fuzzyScore = scoreSubsequenceMatch(value, query, { ignorePosition });
    if (fuzzyScore !== null) return input.fuzzyBase + fuzzyScore;
  }
  return null;
}

function compareRankedSearchResults<T>(
  left: { score: number; tieBreaker: string; item: T },
  right: { score: number; tieBreaker: string; item: T },
): number {
  const scoreDelta = left.score - right.score;
  if (scoreDelta !== 0) return scoreDelta;
  return left.tieBreaker.localeCompare(right.tieBreaker);
}

function insertRankedSearchResult<T>(
  rankedEntries: Array<{ score: number; tieBreaker: string; item: T }>,
  candidate: { score: number; tieBreaker: string; item: T },
  limit: number,
): void {
  if (limit <= 0) return;
  let low = 0;
  let high = rankedEntries.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    const current = rankedEntries[middle];
    if (!current) break;
    if (compareRankedSearchResults(candidate, current) < 0) high = middle;
    else low = middle + 1;
  }
  if (rankedEntries.length < limit) {
    rankedEntries.splice(low, 0, candidate);
    return;
  }
  if (low >= limit) return;
  rankedEntries.splice(low, 0, candidate);
  rankedEntries.pop();
}

function providerSkillDisplayName(skill: ComposerSkillCommandItem["skill"]): string {
  return skill.displayName?.trim() || skill.name;
}

function scoreProviderSkill(skill: ComposerSkillCommandItem["skill"], query: string): number | null {
  const normalizedName = skill.name.toLowerCase();
  const normalizedLabel = providerSkillDisplayName(skill).toLowerCase();
  const normalizedShortDescription = skill.shortDescription?.toLowerCase() ?? "";
  const normalizedDescription = skill.description?.toLowerCase() ?? "";
  const normalizedScope = skill.scope?.toLowerCase() ?? "";

  const scores = [
    scoreQueryMatch({
      value: normalizedName,
      query,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: normalizedLabel,
      query,
      exactBase: 1,
      prefixBase: 3,
      boundaryBase: 5,
      includesBase: 7,
      fuzzyBase: 110,
    }),
    scoreQueryMatch({
      value: normalizedShortDescription,
      query,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
    scoreQueryMatch({
      value: normalizedDescription,
      query,
      exactBase: 30,
      prefixBase: 32,
      boundaryBase: 34,
      includesBase: 36,
    }),
    scoreQueryMatch({
      value: normalizedScope,
      query,
      exactBase: 40,
      prefixBase: 42,
      includesBase: 44,
    }),
  ].filter((score): score is number => score !== null);

  return scores.length === 0 ? null : Math.min(...scores);
}

function scoreSlashCommandItem(item: ComposerSlashSearchItem, query: string): number | null {
  if (item.type === "skill") {
    if (query === "skill") return 0;
    const skillQuery = query.startsWith("skill:") ? query.slice("skill:".length) : query;
    const skillScore = skillQuery ? scoreProviderSkill(item.skill, skillQuery) : 0;
    if (skillScore !== null) return skillScore;
    return "skill".startsWith(query) ? Number.MAX_SAFE_INTEGER : null;
  }

  const primaryValue =
    item.type === "slash-command"
      ? item.command.toLowerCase()
      : item.command.name.normalize("NFC").toLowerCase();
  const description = item.description.normalize("NFC").toLowerCase();
  const commandQuery = query.normalize("NFC");

  const scores = [
    scoreQueryMatch({
      value: primaryValue,
      query: commandQuery,
      exactBase: 0,
      prefixBase: 2,
      boundaryBase: 4,
      includesBase: 6,
      fuzzyBase: 100,
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch({
      value: description,
      query: commandQuery,
      exactBase: 20,
      prefixBase: 22,
      boundaryBase: 24,
      includesBase: 26,
    }),
  ].filter((score): score is number => score !== null);

  return scores.length === 0 ? null : Math.min(...scores);
}

export function searchSlashCommandItems(
  items: ReadonlyArray<ComposerSlashSearchItem>,
  query: string,
): ComposerSlashSearchItem[] {
  const normalizedQuery = normalizeSearchQuery(query, { trimLeadingPattern: /^\/+/ });
  if (!normalizedQuery) return [...items];

  const ranked: Array<{
    item: ComposerSlashSearchItem;
    score: number;
    tieBreaker: string;
  }> = [];

  for (const item of items) {
    const score = scoreSlashCommandItem(item, normalizedQuery);
    if (score === null) continue;

    insertRankedSearchResult(
      ranked,
      {
        item,
        score,
        tieBreaker:
          item.type === "slash-command"
            ? `0\u0000${item.command}`
            : item.type === "provider-slash-command"
              ? `1\u0000${item.command.name}\u0000${item.provider}`
              : `2\u0000${item.skill.name}\u0000${item.provider}`,
      },
      Number.POSITIVE_INFINITY,
    );
  }

  return ranked.map((entry) => entry.item);
}
