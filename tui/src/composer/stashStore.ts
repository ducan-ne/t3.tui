export const DEFAULT_COMPOSER_STASH_LIMIT = 100;

export interface ComposerStashEntry {
  readonly id: string;
  readonly threadId: string;
  readonly text: string;
  readonly label?: string;
  readonly createdAt: string;
  readonly ordinal: number;
}

export interface SerializedComposerStashStore {
  readonly version: 1;
  readonly maxEntries: number;
  readonly entries: readonly ComposerStashEntry[];
}

export interface ComposerStashStoreOptions {
  /** Maximum entries retained per thread. A full stash refuses new entries instead of dropping old ones. */
  readonly maxEntries?: number;
  /** Injectable clock for deterministic tests and host persistence. */
  readonly now?: () => string;
}

function boundedLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return DEFAULT_COMPOSER_STASH_LIMIT;
  return Math.max(1, Math.floor(value ?? DEFAULT_COMPOSER_STASH_LIMIT));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEntry(value: unknown): ComposerStashEntry | null {
  if (!isObject(value)) return null;
  const { id, threadId, text, label, createdAt, ordinal } = value;
  if (
    typeof id !== "string" ||
    typeof threadId !== "string" ||
    typeof text !== "string" ||
    typeof createdAt !== "string" ||
    typeof ordinal !== "number" ||
    !Number.isFinite(ordinal)
  ) {
    return null;
  }
  return {
    id,
    threadId,
    text,
    ...(typeof label === "string" ? { label } : {}),
    createdAt,
    ordinal,
  };
}

function cloneEntry(entry: ComposerStashEntry): ComposerStashEntry {
  return {
    id: entry.id,
    threadId: entry.threadId,
    text: entry.text,
    ...(entry.label === undefined ? {} : { label: entry.label }),
    createdAt: entry.createdAt,
    ordinal: entry.ordinal,
  };
}

/**
 * Per-thread LIFO prompt stash. `pop` restores the newest entry and `restore` takes an arbitrary
 * entry out of the stash, matching the desktop menu's restore semantics; `remove` deletes without
 * producing the prompt. Entries are stored newest-first and serialization is plain JSON.
 */
export class ComposerStashStore {
  private readonly maxEntries: number;
  private readonly now: () => string;
  private entries: ComposerStashEntry[] = [];
  private nextOrdinal = 1;

  constructor(options: ComposerStashStoreOptions = {}) {
    this.maxEntries = boundedLimit(options.maxEntries);
    this.now = options.now ?? (() => new Date().toISOString());
  }

  stash(threadId: string, text: string, label?: string): ComposerStashEntry | null {
    if (text.length === 0) return null;
    if (this.count(threadId) >= this.maxEntries) return null;
    const ordinal = this.nextOrdinal;
    this.nextOrdinal += 1;
    const entry: ComposerStashEntry = {
      id: `stash-${ordinal}`,
      threadId,
      text,
      ...(label === undefined ? {} : { label }),
      createdAt: this.now(),
      ordinal,
    };
    this.entries.unshift(entry);
    return cloneEntry(entry);
  }

  /** Entries for one thread, newest first. */
  list(threadId: string): readonly ComposerStashEntry[] {
    return this.entries.filter((entry) => entry.threadId === threadId).map(cloneEntry);
  }

  count(threadId: string): number {
    return this.entries.reduce((total, entry) => total + (entry.threadId === threadId ? 1 : 0), 0);
  }

  /** Removes and returns the newest stashed prompt for the thread. */
  pop(threadId: string): ComposerStashEntry | null {
    const index = this.entries.findIndex((entry) => entry.threadId === threadId);
    if (index < 0) return null;
    const [entry] = this.entries.splice(index, 1);
    return entry ? cloneEntry(entry) : null;
  }

  /** Removes and returns a specific stashed prompt so its text can be restored into the composer. */
  restore(threadId: string, id: string): ComposerStashEntry | null {
    const index = this.entries.findIndex((entry) => entry.threadId === threadId && entry.id === id);
    if (index < 0) return null;
    const [entry] = this.entries.splice(index, 1);
    return entry ? cloneEntry(entry) : null;
  }

  remove(threadId: string, id: string): boolean {
    const index = this.entries.findIndex((entry) => entry.threadId === threadId && entry.id === id);
    if (index < 0) return false;
    this.entries.splice(index, 1);
    return true;
  }

  clear(threadId: string): number {
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.threadId !== threadId);
    return before - this.entries.length;
  }

  serialize(): SerializedComposerStashStore {
    return {
      version: 1,
      maxEntries: this.maxEntries,
      entries: this.entries.map(cloneEntry),
    };
  }

  static deserialize(
    serialized: unknown,
    options: ComposerStashStoreOptions = {},
  ): ComposerStashStore {
    const source = isObject(serialized) ? serialized : {};
    const store = new ComposerStashStore({
      ...options,
      maxEntries:
        options.maxEntries ??
        (typeof source.maxEntries === "number" ? source.maxEntries : undefined),
    });
    const entries = Array.isArray(source.entries)
      ? source.entries.map(readEntry).filter((entry): entry is ComposerStashEntry => entry !== null)
      : [];
    entries.sort((left, right) => right.ordinal - left.ordinal);
    store.entries = entries;
    store.nextOrdinal = entries.reduce((next, entry) => Math.max(next, entry.ordinal + 1), 1);
    return store;
  }
}

export function createComposerStashStore(options: ComposerStashStoreOptions = {}): ComposerStashStore {
  return new ComposerStashStore(options);
}
