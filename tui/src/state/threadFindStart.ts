/**
 * Opening thread find on a search result, as web's palette and sidebar do: `findForMessageMatch`
 * (`components/chat/threadFindStore.ts`) picks the text to find and where to start, and find starts at the
 * hit of that message that reads most like the snippet around the match.
 */
import { T3Shared, type OrchestrationThreadSearchMatch } from "../t3-bridge/index.ts";

const Palette = T3Shared.PaletteSearch;
const NEAR_LENGTH = 120;

/** Where find starts: a message, and the text around the hit in it (web's `ThreadFindStart`). */
export interface ThreadFindStartHint {
  readonly entryId: string;
  readonly occurrence: number;
  readonly near?: { readonly before: string; readonly after: string };
}

export interface PendingThreadFind {
  readonly query: string;
  readonly start?: ThreadFindStartHint;
}

/**
 * The find a message search result opens, on the snippet's hit: the whole query when the snippet holds it as
 * typed ("vp run dev"), else its longest word ("sidebar" in "fix sidebar"), written as the snippet writes it.
 */
export function findForMessageMatch(
  match: Pick<OrchestrationThreadSearchMatch, "snippet" | "quality"> & { readonly messageId?: string | undefined },
  query: string,
): PendingThreadFind {
  const { snippet, messageId, quality } = match;
  // The snippet collapses paragraph breaks, which find does not search across.
  const together = quality === undefined || Palette.isMessagePhraseMatch(quality);
  const word =
    Palette.messageSearchTokens(query).long.reduce((longest, token) => (token.length > longest.length ? token : longest), "") ||
    query;
  const words = Palette.findSearchTokenRanges(snippet, word);
  const shown =
    (Palette.messageSearchTokens(query).exact ? Palette.findSearchTokenRanges(snippet, query)[0] : undefined) ??
    (together ? Palette.findMessagePhrase(snippet, query) : null) ??
    // As search ranked it: a whole word, then a word start, then a word that holds it.
    words.find((range) => Palette.isMessageWordAt(snippet, range)) ??
    words.find((range) => Palette.isMessageWordStartAt(snippet, range)) ??
    words[0];
  if (!shown) return { query: word, ...(messageId ? { start: { entryId: String(messageId), occurrence: 0 } } : {}) };
  return {
    query: snippet.slice(shown.start, shown.end),
    ...(messageId
      ? {
          start: {
            entryId: String(messageId),
            occurrence: 0,
            // The message can hold the same text earlier, as in "décafé, then café".
            near: {
              before: snippet.slice(0, shown.start).slice(-NEAR_LENGTH),
              after: snippet.slice(shown.end, shown.end + NEAR_LENGTH),
            },
          },
        }
      : {}),
  };
}

const normalize = (value: string) => value.replace(/\s+/g, " ").toLowerCase();

function commonSuffix(left: string, right: string): number {
  let length = 0;
  while (length < left.length && length < right.length && left[left.length - 1 - length] === right[right.length - 1 - length]) length += 1;
  return length;
}

function commonPrefix(left: string, right: string): number {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length += 1;
  return length;
}

export interface FindStartMatch {
  readonly lineIndex: number;
  readonly start: number;
  readonly end: number;
}

/**
 * The index of the match find starts on: among the hits in the start message, the one whose surrounding text
 * reads most like `near` (the first on a tie, and when the message is not known, the first of the thread).
 */
export function findStartMatchIndex(input: {
  readonly matches: readonly FindStartMatch[];
  readonly lineText: (lineIndex: number) => string;
  readonly messageIdOfLine: (lineIndex: number) => string | undefined;
  readonly start: ThreadFindStartHint;
}): number {
  const { matches, start } = input;
  const inMessage = matches.flatMap((match, index) => (input.messageIdOfLine(match.lineIndex) === start.entryId ? [index] : []));
  if (inMessage.length === 0) return 0;
  const near = start.near;
  if (near === undefined || inMessage.length === 1) return inMessage[Math.min(start.occurrence, inMessage.length - 1)] ?? inMessage[0]!;
  const lines = [...new Set(matches.flatMap((match) => (input.messageIdOfLine(match.lineIndex) === start.entryId ? [match.lineIndex] : [])))];
  const first = Math.min(...lines);
  // Lines of the message from its first hit's line back to where the message starts are not known, so the context
  // is read from the lines around each hit: its own line and its neighbours that belong to the same message.
  const contextOf = (match: FindStartMatch) => {
    let before = "";
    let after = "";
    const own = input.lineText(match.lineIndex);
    before = own.slice(0, match.start);
    after = own.slice(match.end);
    for (let line = match.lineIndex - 1; line >= Math.max(0, first - 8) && before.length < near.before.length; line -= 1) {
      if (input.messageIdOfLine(line) !== start.entryId) break;
      before = `${input.lineText(line)} ${before}`;
    }
    for (let line = match.lineIndex + 1; after.length < near.after.length; line += 1) {
      if (input.messageIdOfLine(line) !== start.entryId) break;
      after = `${after} ${input.lineText(line)}`;
    }
    return { before: normalize(before), after: normalize(after) };
  };
  const wantedBefore = normalize(near.before);
  const wantedAfter = normalize(near.after);
  let best = inMessage[0]!;
  let bestScore = -1;
  for (const index of inMessage) {
    const context = contextOf(matches[index]!);
    const score = commonSuffix(context.before, wantedBefore) + commonPrefix(context.after.trimStart(), wantedAfter.trimStart());
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  }
  return best;
}
