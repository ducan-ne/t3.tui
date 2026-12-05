// Whole-draft rewrites make all edits adjacent; explicit boundaries keep change kinds separate.
export const COMPOSER_UNDO_GROUP_DELAY = 1000;

export type ComposerChangeKind = "insert" | "delete" | "other";

export type ComposerEditCause =
  | "typing"
  | "composition"
  | "paste"
  | "cut"
  | "newline"
  | "rewrite"
  | "autocomplete"
  | "delete"
  | "other";

export interface ComposerEditorSnapshot {
  readonly text: string;
  readonly cursor: number;
  readonly selectionAnchor: number | null;
}

export interface ComposerEditMetadata {
  readonly kind?: ComposerChangeKind;
  readonly cause?: ComposerEditCause;
  readonly time?: number;
}

export interface SerializedComposerUndoHistory {
  readonly undo: readonly ComposerEditorSnapshot[];
  readonly redo: readonly ComposerEditorSnapshot[];
}

function cloneSnapshot(snapshot: ComposerEditorSnapshot): ComposerEditorSnapshot {
  return {
    text: snapshot.text,
    cursor: snapshot.cursor,
    selectionAnchor: snapshot.selectionAnchor,
  };
}

function snapshotsEqual(
  left: ComposerEditorSnapshot,
  right: ComposerEditorSnapshot,
): boolean {
  return (
    left.text === right.text &&
    left.cursor === right.cursor &&
    left.selectionAnchor === right.selectionAnchor
  );
}

function commonPrefixLength(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  let index = 0;
  while (index < length && left[index] === right[index]) index += 1;
  return index;
}

function commonSuffixLength(left: string, right: string, prefix: number): number {
  let length = 0;
  while (
    length < left.length - prefix &&
    length < right.length - prefix &&
    left[left.length - 1 - length] === right[right.length - 1 - length]
  ) {
    length += 1;
  }
  return length;
}

/** Classifies a one-step text replacement the way the web composer's ProseMirror grouping does. */
export function classifyComposerTextChange(before: string, after: string): ComposerChangeKind | null {
  if (before === after) return null;
  const prefix = commonPrefixLength(before, after);
  const suffix = commonSuffixLength(before, after, prefix);
  const deletes = before.length - prefix - suffix > 0;
  const inserts = after.length - prefix - suffix > 0;
  return inserts && !deletes ? "insert" : deletes && !inserts ? "delete" : "other";
}

export function changeKindForComposerEdit(
  before: string,
  after: string,
  metadata: ComposerEditMetadata = {},
): ComposerChangeKind | null {
  if (before === after) return null;
  if (metadata.kind) return metadata.kind;
  switch (metadata.cause) {
    case "paste":
    case "cut":
    case "newline":
    case "rewrite":
    case "autocomplete":
    case "other":
      return "other";
    case "delete":
      return "delete";
    case "typing":
    case "composition":
    case undefined:
      return classifyComposerTextChange(before, after) ?? "other";
  }
}

export interface ComposerUndoGroupDecision {
  readonly kind: ComposerChangeKind;
  readonly closeGroup: boolean;
}

/**
 * The T3 undo boundary rule, made pure for the TUI: typing and deleting each coalesce only with
 * their own adjacent run inside the group delay; every other edit is always its own group.
 */
export function groupUndoByChangeKind(input: {
  readonly kind: ComposerChangeKind;
  readonly previousKind: ComposerChangeKind | null;
  readonly elapsedMs: number;
  readonly delayMs?: number;
}): ComposerUndoGroupDecision {
  const delay = input.delayMs ?? COMPOSER_UNDO_GROUP_DELAY;
  const closeGroup =
    input.previousKind !== null &&
    (input.kind !== input.previousKind || input.kind === "other" || input.elapsedMs >= delay);
  return { kind: input.kind, closeGroup };
}

export function shouldCloseComposerUndoGroup(
  kind: ComposerChangeKind,
  previousKind: ComposerChangeKind | null,
  elapsedMs: number,
  delayMs = COMPOSER_UNDO_GROUP_DELAY,
): boolean {
  return groupUndoByChangeKind({ kind, previousKind, elapsedMs, delayMs }).closeGroup;
}

export interface ComposerUndoHistoryOptions {
  readonly delayMs?: number;
  readonly limit?: number;
  readonly now?: () => number;
  readonly initial?: SerializedComposerUndoHistory;
}

/**
 * A complete serializable undo/redo stack for a plain-text composer. It stores snapshots rather
 * than inverse operations so cursor and selection state survive every edit form exactly.
 */
export class ComposerUndoHistory {
  private readonly delayMs: number;
  private readonly limit: number;
  private readonly now: () => number;
  private undoStack: ComposerEditorSnapshot[];
  private redoStack: ComposerEditorSnapshot[];
  private previousKind: ComposerChangeKind | null = null;
  private lastEditTime: number | null = null;

  constructor(options: ComposerUndoHistoryOptions = {}) {
    this.delayMs = options.delayMs ?? COMPOSER_UNDO_GROUP_DELAY;
    this.limit = Math.max(1, options.limit ?? 200);
    this.now = options.now ?? (() => Date.now());
    this.undoStack = (options.initial?.undo ?? []).map(cloneSnapshot);
    this.redoStack = (options.initial?.redo ?? []).map(cloneSnapshot);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get size(): number {
    return this.undoStack.length;
  }

  recordEdit(
    before: ComposerEditorSnapshot,
    after: ComposerEditorSnapshot,
    metadata: ComposerEditMetadata = {},
  ): void {
    if (before.text === after.text) return;
    const time = metadata.time ?? this.now();
    const kind = changeKindForComposerEdit(before.text, after.text, metadata);
    if (kind === null) return;
    const elapsed = this.lastEditTime === null ? Number.POSITIVE_INFINITY : time - this.lastEditTime;
    const decision = groupUndoByChangeKind({
      kind,
      previousKind: this.previousKind,
      elapsedMs: elapsed,
      delayMs: this.delayMs,
    });
    const coalesces =
      this.previousKind === kind &&
      kind !== "other" &&
      !decision.closeGroup &&
      this.undoStack.length > 0;

    if (!coalesces) {
      this.undoStack.push(cloneSnapshot(before));
      if (this.undoStack.length > this.limit) {
        this.undoStack.splice(0, this.undoStack.length - this.limit);
      }
    }
    this.redoStack = [];
    this.previousKind = kind;
    this.lastEditTime = time;
  }

  undo(current: ComposerEditorSnapshot): ComposerEditorSnapshot | null {
    const previous = this.undoStack.pop();
    if (!previous) return null;
    if (!snapshotsEqual(current, previous)) {
      this.redoStack.push(cloneSnapshot(current));
    } else {
      this.redoStack.push(cloneSnapshot(current));
    }
    this.previousKind = null;
    this.lastEditTime = null;
    return cloneSnapshot(previous);
  }

  redo(current: ComposerEditorSnapshot): ComposerEditorSnapshot | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(cloneSnapshot(current));
    if (this.undoStack.length > this.limit) {
      this.undoStack.splice(0, this.undoStack.length - this.limit);
    }
    this.previousKind = null;
    this.lastEditTime = null;
    return cloneSnapshot(next);
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.previousKind = null;
    this.lastEditTime = null;
  }

  serialize(): SerializedComposerUndoHistory {
    return {
      undo: this.undoStack.map(cloneSnapshot),
      redo: this.redoStack.map(cloneSnapshot),
    };
  }

  restore(serialized: SerializedComposerUndoHistory): void {
    this.undoStack = serialized.undo.map(cloneSnapshot);
    this.redoStack = serialized.redo.map(cloneSnapshot);
    this.previousKind = null;
    this.lastEditTime = null;
  }

  static deserialize(
    serialized: SerializedComposerUndoHistory,
    options: Omit<ComposerUndoHistoryOptions, "initial"> = {},
  ): ComposerUndoHistory {
    return new ComposerUndoHistory({ ...options, initial: serialized });
  }
}

export function createComposerUndoHistory(
  options: ComposerUndoHistoryOptions = {},
): ComposerUndoHistory {
  return new ComposerUndoHistory(options);
}

export function composerSnapshot(
  text: string,
  cursor = text.length,
  selectionAnchor: number | null = null,
): ComposerEditorSnapshot {
  return { text, cursor, selectionAnchor };
}
