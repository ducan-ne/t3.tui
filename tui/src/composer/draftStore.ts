import type { ComposerContextRecord } from "../t3-bridge/index.ts";
import {
  ComposerUndoHistory,
  composerSnapshot,
  type ComposerEditMetadata,
  type ComposerEditorSnapshot,
  type SerializedComposerUndoHistory,
} from "./undo.ts";

export interface ComposerDraftState {
  readonly text: string;
  readonly cursor: number;
  readonly selectionAnchor: number | null;
  readonly pendingContextReferences: readonly ComposerContextRecord[];
  readonly undo: SerializedComposerUndoHistory;
}

interface MutableComposerDraft {
  text: string;
  cursor: number;
  selectionAnchor: number | null;
  pendingContextReferences: ComposerContextRecord[];
  history: ComposerUndoHistory;
}

function clamp(text: string, cursor: number): number {
  if (!Number.isFinite(cursor)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(cursor)));
}

function emptyDraft(): MutableComposerDraft {
  return {
    text: "",
    cursor: 0,
    selectionAnchor: null,
    pendingContextReferences: [],
    history: new ComposerUndoHistory(),
  };
}

function snapshotOf(draft: MutableComposerDraft): ComposerEditorSnapshot {
  return composerSnapshot(draft.text, draft.cursor, draft.selectionAnchor);
}

function cloneRecords(
  records: readonly ComposerContextRecord[],
): ComposerContextRecord[] {
  return records.map((record) => ({ ...record }));
}

function serializeDraft(draft: MutableComposerDraft): ComposerDraftState {
  return {
    text: draft.text,
    cursor: draft.cursor,
    selectionAnchor: draft.selectionAnchor,
    pendingContextReferences: cloneRecords(draft.pendingContextReferences),
    undo: draft.history.serialize(),
  };
}

function deserializeDraft(state: ComposerDraftState): MutableComposerDraft {
  const text = state.text;
  return {
    text,
    cursor: clamp(text, state.cursor),
    selectionAnchor:
      state.selectionAnchor === null ? null : clamp(text, state.selectionAnchor),
    pendingContextReferences: cloneRecords(state.pendingContextReferences),
    history: ComposerUndoHistory.deserialize(state.undo),
  };
}

/**
 * Per-thread composer drafts. Drafts are independent: switching threads preserves text, cursor,
 * selection, pending context chips, and the undo/redo stacks for each thread. `serialize()` is
 * JSON-safe and is the persistence boundary used by the shell.
 */
export class ComposerDraftStore {
  private readonly drafts = new Map<string, MutableComposerDraft>();

  constructor(initial?: Readonly<Record<string, ComposerDraftState>>) {
    if (!initial) return;
    for (const [threadId, state] of Object.entries(initial)) {
      this.drafts.set(threadId, deserializeDraft(state));
    }
  }

  private ensure(threadId: string): MutableComposerDraft {
    let draft = this.drafts.get(threadId);
    if (!draft) {
      draft = emptyDraft();
      this.drafts.set(threadId, draft);
    }
    return draft;
  }

  has(threadId: string): boolean {
    return this.drafts.has(threadId);
  }

  get(threadId: string): ComposerDraftState {
    return serializeDraft(this.ensure(threadId));
  }

  peek(threadId: string): ComposerDraftState | null {
    const draft = this.drafts.get(threadId);
    return draft ? serializeDraft(draft) : null;
  }

  setText(
    threadId: string,
    text: string,
    cursor = text.length,
    selectionAnchor: number | null = null,
  ): ComposerDraftState {
    const draft = this.ensure(threadId);
    draft.text = text;
    draft.cursor = clamp(text, cursor);
    draft.selectionAnchor = selectionAnchor === null ? null : clamp(text, selectionAnchor);
    return serializeDraft(draft);
  }

  updateSelection(
    threadId: string,
    cursor: number,
    selectionAnchor: number | null = null,
  ): ComposerDraftState {
    const draft = this.ensure(threadId);
    draft.cursor = clamp(draft.text, cursor);
    draft.selectionAnchor =
      selectionAnchor === null ? null : clamp(draft.text, selectionAnchor);
    return serializeDraft(draft);
  }

  /**
   * Records an edit in the thread's undo history and installs its after-state. The caller passes
   * the before snapshot it observed, so widget and non-widget editing paths share grouping rules.
   */
  recordEdit(
    threadId: string,
    before: ComposerEditorSnapshot,
    after: ComposerEditorSnapshot,
    metadata?: ComposerEditMetadata,
  ): ComposerDraftState {
    const draft = this.ensure(threadId);
    draft.history.recordEdit(before, after, metadata);
    draft.text = after.text;
    draft.cursor = clamp(after.text, after.cursor);
    draft.selectionAnchor =
      after.selectionAnchor === null ? null : clamp(after.text, after.selectionAnchor);
    return serializeDraft(draft);
  }

  editCurrent(
    threadId: string,
    after: ComposerEditorSnapshot,
    metadata?: ComposerEditMetadata,
  ): ComposerDraftState {
    const draft = this.ensure(threadId);
    return this.recordEdit(threadId, snapshotOf(draft), after, metadata);
  }

  undo(threadId: string): ComposerDraftState | null {
    const draft = this.drafts.get(threadId);
    if (!draft) return null;
    const previous = draft.history.undo(snapshotOf(draft));
    if (!previous) return null;
    draft.text = previous.text;
    draft.cursor = clamp(previous.text, previous.cursor);
    draft.selectionAnchor =
      previous.selectionAnchor === null ? null : clamp(previous.text, previous.selectionAnchor);
    return serializeDraft(draft);
  }

  redo(threadId: string): ComposerDraftState | null {
    const draft = this.drafts.get(threadId);
    if (!draft) return null;
    const next = draft.history.redo(snapshotOf(draft));
    if (!next) return null;
    draft.text = next.text;
    draft.cursor = clamp(next.text, next.cursor);
    draft.selectionAnchor =
      next.selectionAnchor === null ? null : clamp(next.text, next.selectionAnchor);
    return serializeDraft(draft);
  }

  addPendingContextReference(
    threadId: string,
    record: ComposerContextRecord,
  ): ComposerDraftState {
    const draft = this.ensure(threadId);
    const index = draft.pendingContextReferences.findIndex(
      (candidate) => candidate.contextId === record.contextId,
    );
    if (index === -1) draft.pendingContextReferences.push({ ...record });
    else draft.pendingContextReferences[index] = { ...record };
    return serializeDraft(draft);
  }

  removePendingContextReference(threadId: string, contextId: string): ComposerDraftState {
    const draft = this.ensure(threadId);
    draft.pendingContextReferences = draft.pendingContextReferences.filter(
      (record) => record.contextId !== contextId,
    );
    return serializeDraft(draft);
  }

  clearPendingContextReferences(threadId: string): ComposerDraftState {
    const draft = this.ensure(threadId);
    draft.pendingContextReferences = [];
    return serializeDraft(draft);
  }

  /** Puts back what `peek` returned before the draft was discarded. */
  restore(threadId: string, state: ComposerDraftState): void {
    this.drafts.set(threadId, deserializeDraft(state));
  }

  clear(threadId: string): ComposerDraftState {
    const draft = emptyDraft();
    this.drafts.set(threadId, draft);
    return serializeDraft(draft);
  }

  delete(threadId: string): boolean {
    return this.drafts.delete(threadId);
  }

  serialize(): Record<string, ComposerDraftState> {
    const serialized: Record<string, ComposerDraftState> = {};
    for (const [threadId, draft] of this.drafts) {
      serialized[threadId] = serializeDraft(draft);
    }
    return serialized;
  }

  static deserialize(serialized: Readonly<Record<string, ComposerDraftState>>): ComposerDraftStore {
    return new ComposerDraftStore(serialized);
  }
}

export function createComposerDraftStore(
  initial?: Readonly<Record<string, ComposerDraftState>>,
): ComposerDraftStore {
  return new ComposerDraftStore(initial);
}
