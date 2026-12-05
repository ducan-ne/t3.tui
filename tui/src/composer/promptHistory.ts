export const DEFAULT_COMPOSER_PROMPT_HISTORY_LIMIT = 100;

export type ComposerPromptHistoryScope = "thread" | "global";

export interface ComposerPromptHistoryEntry {
  readonly id: string;
  readonly threadId: string;
  readonly prompt: string;
  readonly ordinal: number;
}

export interface ComposerPromptHistoryPosition {
  readonly entryId: string;
  readonly recalled: string;
}

export interface SerializedComposerPromptHistoryNavigation {
  readonly position: ComposerPromptHistoryPosition | null;
  readonly draft: string | null;
  readonly scope?: ComposerPromptHistoryScope;
}

export interface SerializedComposerPromptHistory {
  readonly version: 1;
  readonly maxEntries: number;
  readonly entries: readonly ComposerPromptHistoryEntry[];
  readonly navigation: Readonly<Record<string, SerializedComposerPromptHistoryNavigation>>;
}

interface MutableNavigationState {
  position: ComposerPromptHistoryPosition | null;
  draft: string | null;
  scope: ComposerPromptHistoryScope;
}

export interface ComposerPromptHistoryOptions {
  /** Maximum submitted prompts retained for each thread. */
  readonly maxEntries?: number;
}

function boundedLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_COMPOSER_PROMPT_HISTORY_LIMIT;
  return Math.max(1, Math.floor(value ?? DEFAULT_COMPOSER_PROMPT_HISTORY_LIMIT));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEntry(value: unknown): ComposerPromptHistoryEntry | null {
  if (!isObject(value)) return null;
  const { id, threadId, prompt, ordinal } = value;
  if (
    typeof id !== "string" ||
    typeof threadId !== "string" ||
    typeof prompt !== "string" ||
    typeof ordinal !== "number" ||
    !Number.isFinite(ordinal)
  ) {
    return null;
  }
  return { id, threadId, prompt, ordinal };
}

function readPosition(value: unknown): ComposerPromptHistoryPosition | null {
  if (!isObject(value)) return null;
  const { entryId, recalled } = value;
  if (typeof entryId !== "string" || typeof recalled !== "string") return null;
  return { entryId, recalled };
}


const CLAUDE_ULTRATHINK_PREFIX = "Ultrathink:\n";
const REVIEW_COMMENT_BLOCK_PATTERN = /<review_comment\b[^>]*>[\s\S]*?<\/review_comment>/g;
const TRAILING_LEGACY_CONTEXT =
  /\n*<(terminal_context|element_context|preview_annotation)>\n([\s\S]*?)\n<\/\1>\s*$/;
const CANONICAL_CONTEXT_REFERENCE_PATTERN = /!?\[[^\]\n]*\]\(t3-context:\/\/[^\s)]+\)/g;
const ATTACHMENT_ONLY_BOOTSTRAP_PROMPT =
  "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]";
const PLAN_IMPLEMENTATION_PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";

function stripTrailingReviewComments(prompt: string): string {
  let cut = prompt.length;
  for (const match of [...prompt.matchAll(REVIEW_COMMENT_BLOCK_PATTERN)].reverse()) {
    const blockEnd = match.index + match[0].length;
    if (prompt.slice(blockEnd, cut).trim().length > 0) break;
    cut = match.index;
  }
  return cut === prompt.length ? prompt : prompt.slice(0, cut).trimEnd();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripInlineTerminalLabels(prompt: string, headers: readonly string[]): string {
  let result = prompt;
  for (const header of headers) {
    const match = /^(.+?) lines? (\d+(?:-\d+)?)$/.exec(header);
    if (!match) continue;
    const label = `@${match[1]!.trim().toLowerCase().replace(/\s+/g, "-")}:${match[2]}`;
    const labelPattern = new RegExp(`(?<![\\w@.-])${escapeRegExp(label)}(?![\\d-])`);
    const index = result.search(labelPattern);
    if (index < 0) continue;
    let end = index + label.length;
    let start = index;
    if (result[end] === " ") end += 1;
    else if (result[start - 1] === " ") start -= 1;
    result = result.slice(0, start) + result.slice(end);
  }
  return result;
}

function stripDanglingComposerContextReferences(prompt: string): string {
  let result = prompt;
  for (const match of [...prompt.matchAll(CANONICAL_CONTEXT_REFERENCE_PATTERN)].reverse()) {
    let start = match.index;
    let end = start + match[0].length;
    if (result[end] === " ") end += 1;
    else if (result[start - 1] === " ") start -= 1;
    result = result.slice(0, start) + result.slice(end);
  }
  return result;
}

/**
 * Returns the user-authored portion of a sent prompt. T3 messages can carry send-time terminal,
 * element, preview, review-comment, and canonical context payloads that must not come back as
 * ordinary editable text when the prompt is recalled. Malformed/nested annotation blocks and
 * ordinary prose are deliberately preserved.
 */
export function recallableComposerPrompt(messageText: string): string {
  let prompt = messageText.trim();
  if (prompt.startsWith(CLAUDE_ULTRATHINK_PREFIX)) {
    prompt = prompt.slice(CLAUDE_ULTRATHINK_PREFIX.length);
  }

  while (prompt.length > 0) {
    const withoutReviewComments = stripTrailingReviewComments(prompt);
    if (withoutReviewComments !== prompt) {
      prompt = withoutReviewComments;
      continue;
    }
    const legacy = TRAILING_LEGACY_CONTEXT.exec(prompt);
    if (legacy) {
      if (
        legacy[1] === "preview_annotation" &&
        /^<preview_annotation>\s*$/m.test(legacy[2] ?? "") &&
        !/^(?:Id|Page|Comment|Targets): /m.test(legacy[2] ?? "")
      ) {
        break;
      }
      const headers = Array.from((legacy[2] ?? "").matchAll(/^- (.+):$/gm), (match) => match[1] ?? "");
      if (legacy[1] !== "preview_annotation" && headers.length === 0) break;
      prompt = prompt.slice(0, legacy.index).trimEnd();
      if (legacy[1] === "terminal_context") prompt = stripInlineTerminalLabels(prompt, headers);
      continue;
    }
    break;
  }

  const cleaned = stripDanglingComposerContextReferences(prompt).trim();
  if (cleaned === ATTACHMENT_ONLY_BOOTSTRAP_PROMPT || cleaned.startsWith(PLAN_IMPLEMENTATION_PROMPT_PREFIX)) {
    return "";
  }
  return cleaned;
}

function cloneEntry(entry: ComposerPromptHistoryEntry): ComposerPromptHistoryEntry {
  return { ...entry };
}

function clonePosition(
  position: ComposerPromptHistoryPosition | null,
): ComposerPromptHistoryPosition | null {
  return position === null ? null : { ...position };
}

function findActive(
  entries: readonly ComposerPromptHistoryEntry[],
  position: ComposerPromptHistoryPosition,
): number {
  const byId = entries.findIndex((entry) => entry.id === position.entryId);
  if (byId >= 0) return byId;
  return entries.findLastIndex((entry) => entry.prompt === position.recalled);
}

/**
 * Shell-like submitted-prompt recall for the composer. One controller owns all threads: prompts
 * are stored and bounded per thread, navigation state is isolated per thread, and the global
 * chronological list remains available for a new-thread/global recall surface. `serialize()` is
 * plain JSON so the shell can persist it beside drafts.
 */
export class ComposerPromptHistory {
  private readonly maxEntries: number;
  private records: ComposerPromptHistoryEntry[] = [];
  private readonly navigation = new Map<string, MutableNavigationState>();
  private nextOrdinal = 1;

  constructor(options: ComposerPromptHistoryOptions = {}) {
    this.maxEntries = boundedLimit(options.maxEntries);
  }

  private scopedEntries(threadId: string, scope: ComposerPromptHistoryScope): ComposerPromptHistoryEntry[] {
    if (scope === "global") return [...this.records];
    return this.records.filter((entry) => entry.threadId === threadId);
  }

  private trimThread(threadId: string): void {
    let count = 0;
    for (const entry of this.records) {
      if (entry.threadId === threadId) count += 1;
    }
    while (count > this.maxEntries) {
      const removeAt = this.records.findIndex((entry) => entry.threadId === threadId);
      if (removeAt < 0) return;
      this.records.splice(removeAt, 1);
      count -= 1;
    }
  }

  /**
   * Records a submitted prompt oldest-to-newest. Consecutive duplicates within the same thread
   * collapse onto the existing entry, matching shell history and the desktop composer's recall.
   */
  record(threadId: string, prompt: string): ComposerPromptHistoryEntry | null {
    const recallable = recallableComposerPrompt(prompt);
    if (recallable.length === 0) return null;
    this.navigation.delete(threadId);
    const threadEntries = this.scopedEntries(threadId, "thread");
    const previous = threadEntries[threadEntries.length - 1];
    if (previous?.prompt === recallable) return cloneEntry(previous);

    const ordinal = this.nextOrdinal;
    this.nextOrdinal += 1;
    const entry: ComposerPromptHistoryEntry = {
      id: `prompt-${ordinal}`,
      threadId,
      prompt: recallable,
      ordinal,
    };
    this.records.push(entry);
    this.trimThread(threadId);
    return cloneEntry(entry);
  }

  /** Entries oldest-to-newest for one thread, or globally across threads when omitted. */
  entries(threadId?: string): readonly ComposerPromptHistoryEntry[] {
    return (threadId === undefined ? this.records : this.records.filter((entry) => entry.threadId === threadId)).map(
      cloneEntry,
    );
  }

  /** Global chronological entries oldest-to-newest. */
  globalEntries(): readonly ComposerPromptHistoryEntry[] {
    return this.entries();
  }

  count(threadId?: string): number {
    return threadId === undefined
      ? this.records.length
      : this.records.reduce((total, entry) => total + (entry.threadId === threadId ? 1 : 0), 0);
  }

  position(threadId: string): ComposerPromptHistoryPosition | null {
    return clonePosition(this.navigation.get(threadId)?.position ?? null);
  }

  pendingDraft(threadId: string): string | null {
    return this.navigation.get(threadId)?.draft ?? null;
  }

  /**
   * Walks one prompt older. The first press stores `currentDraft` unchanged, including the empty
   * draft, so walking forward past the newest prompt can restore exactly what the user had typed.
   */
  navigateUp(
    threadId: string,
    currentDraft: string,
    options: { readonly scope?: ComposerPromptHistoryScope } = {},
  ): string | null {
    const scope = options.scope ?? "thread";
    const entries = this.scopedEntries(threadId, scope);
    if (entries.length === 0) return null;

    let state = this.navigation.get(threadId);
    let index: number;
    if (!state || state.scope !== scope || state.position === null) {
      state = { position: null, draft: currentDraft, scope };
      this.navigation.set(threadId, state);
      index = entries.length - 1;
    } else if (state.position.recalled !== currentDraft) {
      // Editing a recalled prompt abandons that recall. Leave the edited text untouched on this
      // press; the next backward press treats it as a fresh draft and starts recall again.
      this.navigation.delete(threadId);
      return null;
    } else {
      const active = findActive(entries, state.position);
      if (active <= 0) return null;
      index = active - 1;
    }

    const entry = entries[index];
    if (!entry) return null;
    state.position = { entryId: entry.id, recalled: entry.prompt };
    return entry.prompt;
  }

  /**
   * Walks one prompt newer. Returning past the newest entry finishes navigation and restores the
   * draft saved by the first `navigateUp` call.
   */
  navigateDown(
    threadId: string,
    options: { readonly scope?: ComposerPromptHistoryScope; readonly currentDraft?: string } = {},
  ): string | null {
    const scope = options.scope ?? "thread";
    const state = this.navigation.get(threadId);
    if (!state || state.scope !== scope || state.position === null) return null;
    if (
      typeof options.currentDraft === "string" &&
      options.currentDraft !== state.position.recalled
    ) {
      this.navigation.delete(threadId);
      return null;
    }
    const entries = this.scopedEntries(threadId, scope);
    const active = findActive(entries, state.position);
    if (active < 0) return null;

    const entry = entries[active + 1];
    if (entry) {
      state.position = { entryId: entry.id, recalled: entry.prompt };
      return entry.prompt;
    }

    const draft = state.draft ?? "";
    this.navigation.delete(threadId);
    return draft;
  }

  resetNavigation(threadId: string): boolean {
    return this.navigation.delete(threadId);
  }

  clear(threadId?: string): void {
    if (threadId === undefined) {
      this.records = [];
      this.navigation.clear();
      return;
    }
    this.records = this.records.filter((entry) => entry.threadId !== threadId);
    this.navigation.delete(threadId);
  }

  serialize(): SerializedComposerPromptHistory {
    const navigation: Record<string, SerializedComposerPromptHistoryNavigation> = {};
    for (const [threadId, state] of this.navigation) {
      navigation[threadId] = {
        position: clonePosition(state.position),
        draft: state.draft,
        scope: state.scope,
      };
    }
    return {
      version: 1,
      maxEntries: this.maxEntries,
      entries: this.records.map(cloneEntry),
      navigation,
    };
  }

  static deserialize(
    serialized: unknown,
    options: ComposerPromptHistoryOptions = {},
  ): ComposerPromptHistory {
    const source = isObject(serialized) ? serialized : {};
    const history = new ComposerPromptHistory({
      maxEntries:
        options.maxEntries ??
        (typeof source.maxEntries === "number" ? source.maxEntries : undefined),
    });

    const entries = Array.isArray(source.entries)
      ? source.entries.map(readEntry).filter((entry): entry is ComposerPromptHistoryEntry => entry !== null)
      : [];
    entries.sort((left, right) => left.ordinal - right.ordinal);
    history.records = entries;
    history.nextOrdinal = entries.reduce((next, entry) => Math.max(next, entry.ordinal + 1), 1);

    if (isObject(source.navigation)) {
      for (const [threadId, value] of Object.entries(source.navigation)) {
        if (!isObject(value)) continue;
        const position = readPosition(value.position);
        const draft = typeof value.draft === "string" ? value.draft : null;
        const scope = value.scope === "global" ? "global" : "thread";
        if (position === null && draft === null) continue;
        history.navigation.set(threadId, { position, draft, scope });
      }
    }
    return history;
  }
}

export function createComposerPromptHistory(
  options: ComposerPromptHistoryOptions = {},
): ComposerPromptHistory {
  return new ComposerPromptHistory(options);
}
