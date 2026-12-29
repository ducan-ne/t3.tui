/**
 * The queue of follow-up messages as web runs it: the tray's Send now and Remove
 * (`components/chat/QueuedRunsControl.tsx`) and the edit of a queued message
 * (`components/chat/useQueuedRunEdit.ts`).
 *
 * - Send now resumes the queue (`queued-run.start`) when no run is active, and promotes the message to
 *   steer the active run otherwise. One send is in flight at a time, and a failure is a notice.
 * - Editing opens the message in the composer, under its own draft, so the thread's draft stays as it was.
 *   Save writes `queued-run.edit`, which keeps the run, its position, attachments and model; Cancel leaves
 *   without saving. The edit ends by itself when its run leaves the queue.
 *
 * The edit store and its exit watch are client-runtime's `makeQueuedRunEditStore`.
 */
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  T3Features,
  T3Shared,
  T3State,
  type ChatAttachment,
  type EnvironmentId,
  type MessageId,
  type OrchestrationMessageContext,
  type RunId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type { TuiAppState } from "../ui/types.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

type QueueWorkflow = T3State.ThreadWorkflowsState.ThreadQueueWorkflowState;
type QueuedRun = T3State.ThreadWorkflowsState.QueuedThreadRun;
type ContextRecord = NonNullable<OrchestrationMessageContext["records"]>[number];

/** The open edit of one thread's queued message. The live text is the composer's, kept in `QueuedRuns`. */
export interface QueuedRunEdit {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly messageId: MessageId;
  /** What the composer held when the edit began. */
  readonly originalText: string;
  readonly attachments: readonly ChatAttachment[];
  readonly context: OrchestrationMessageContext | undefined;
  /** Tells apart two edits of one run, so the composer is seeded again for the second. */
  readonly token: number;
}

export interface QueuedRunThreadRef {
  readonly environmentId: EnvironmentId;
  readonly id: string;
}

export const QUEUED_RUN_SEND_FAILED = "Could not send queued message";
export const QUEUED_RUN_SAVE_FAILED = "Could not save the edited queued message.";

/** The composer draft an edit owns: a thread's own draft is under its thread key. */
export function queuedRunEditComposerKey(threadId: string, runId: string): string {
  return `${threadId}#queued-edit:${runId}`;
}

/** `canSendRun` of `QueuedRunsControl`: whether Send now (and the steer chord) can act on this queued run. */
export function canSendQueuedRun(
  workflow: QueueWorkflow | null | undefined,
  queued: Pick<QueuedRun, "startsOwnTurn" | "stopBlocksPromotion">,
): boolean {
  if (!workflow) return false;
  return (
    workflow.canSendNow === true ||
    (workflow.canPromoteToSteer === true &&
      queued.stopBlocksPromotion !== true &&
      (queued.startsOwnTurn !== true || workflow.promoteSkipsCompaction === true))
  );
}

/** Why a queued message cannot be opened for editing now, or null (`queuedRunEditBlockedReason`). */
export function queuedRunEditBlockedReason(openQuestionCount: number): string | null {
  return T3Features.QueuedRunEdit.queuedRunEditBlockedReason({ openQuestionCount });
}

/** Chips the composer draws in the text: one the edit no longer has was removed by the user (`isOwnedByEditDraft`). */
const CHIP_RECORD_KINDS: ReadonlySet<string> = new Set(["terminal", "review-comment", "preview-annotation", "element", "response"]);

const referencedContextIds = (text: string) =>
  new Set(T3Shared.ComposerContextReferences.collectComposerContextReferences(text).map((reference) => reference.contextId));

/**
 * The context a saved edit keeps (`submitQueuedRunEdit`): every record the message had, except the thread and
 * machine mentions that the edited text no longer references and the chips the user took out of it.
 */
export function queuedRunEditContext(
  context: OrchestrationMessageContext | undefined,
  editedText: string,
  originalText: string,
): { readonly version: 1; readonly records: readonly ContextRecord[] } {
  const referenced = referencedContextIds(editedText);
  const shown = referencedContextIds(originalText);
  const kept = (context?.records ?? []).filter((record) => {
    if (referenced.has(record.contextId)) return true;
    if (record.kind === "thread" || record.kind === "environment") return false;
    return !(CHIP_RECORD_KINDS.has(record.kind) && shown.has(record.contextId));
  });
  return { version: 1, records: T3Features.QueuedRunEdit.withoutRemovedScreenshots(kept) };
}

type Command = { readonly run: (registry: AtomRegistry.AtomRegistry, request: never) => unknown };

export interface QueuedRunsDependencies {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly commands: {
    readonly resumeThreadQueue: Command;
    readonly promoteQueuedRun: Command;
    readonly cancelQueuedRun: Command;
    readonly reorderQueuedRun: Command;
    readonly editQueuedRun: Command;
  };
  /** Runs one command and settles it (`runProviderCommand`). */
  readonly run: <T>(command: Command, request: object) => Promise<ProviderCommandResult<T>>;
  readonly activeThread: () => QueuedRunThreadRef | undefined;
  readonly readWorkflow: (thread: QueuedRunThreadRef) => QueueWorkflow | null;
  /** What the exit watch reads (`makeQueuedRunsAtom`): the shell snapshot, the thread detail's status and its runs. */
  readonly snapshotAtom: (environmentId: EnvironmentId) => Parameters<typeof T3Features.QueuedRunEdit.makeQueuedRunsAtom>[0]["snapshot"];
  readonly statusAtom: (thread: QueuedRunThreadRef) => Parameters<typeof T3Features.QueuedRunEdit.makeQueuedRunsAtom>[0]["detailStatus"];
  readonly runsAtom: (thread: QueuedRunThreadRef) => Parameters<typeof T3Features.QueuedRunEdit.makeQueuedRunsAtom>[0]["runs"];
  /** Questions open in the thread; one takes the composer over for its answer. */
  readonly openQuestionCount: () => number;
  /** The composer's dispatch for a send that asks for the other action (`resolveComposerDispatchMode`). */
  readonly dispatchMode: (alternate: boolean) => string;
  /** The toast: the status line. */
  readonly notify: (message: string) => void;
  /** The run whose Send now or Remove is in flight. */
  readonly publishBusy: (runId: string | null) => void;
}

export interface QueuedRuns {
  readonly editsAtom: Atom.Atom<Readonly<Record<string, QueuedRunEdit>>>;
  readonly savingAtom: Atom.Atom<Readonly<Record<string, true>>>;
  threadKey(thread: QueuedRunThreadRef): string;
  /** The Send now of a queued row. */
  send(runId: string): Promise<void>;
  /** The steer chord: true whenever a queued head exists, so the chord never falls through to the composer. */
  steerNext(repeat: boolean): boolean;
  remove(runId: string): Promise<void>;
  /** Move up / Move down: the run lands before `beforeRunId`, or at the end with null. */
  move(runId: string, beforeRunId: string | null): Promise<void>;
  /** The Edit of a queued row. */
  beginEdit(runId: string): boolean;
  /** The edit chord: false leaves the key to the composer. */
  editLatest(repeat: boolean): boolean;
  cancelEdit(): void;
  save(text: string, options?: { readonly alternate?: boolean }): Promise<void>;
  /** The composer's live text, for the thread's open edit. */
  noteDraft(text: string): void;
}

export function createQueuedRuns(deps: QueuedRunsDependencies): QueuedRuns {
  const store = T3Features.QueuedRunEdit.makeQueuedRunEditStore<QueuedRunEdit>({
    registry: deps.registry,
    label: "tui-queued-run-edits",
  });
  const liveText = new Map<string, string>();
  let sendInFlight = false;
  let busyRunId: string | null = null;
  let editToken = 0;

  const keyOf = (thread: QueuedRunThreadRef) => T3State.EnvironmentScope.scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id as ThreadId });
  const setBusy = (runId: string | null) => {
    busyRunId = runId;
    deps.publishBusy(runId);
  };
  const currentEdit = () => {
    const thread = deps.activeThread();
    return thread === undefined ? null : store.get(keyOf(thread));
  };

  const failureMessage = (result: ProviderCommandResult<unknown>): string => {
    if (result._tag !== "Failure") return "";
    const error = T3State.RuntimeState.squashAtomCommandFailure(result);
    return error instanceof Error ? (T3State.ClientErrors.thrownErrorMessage(error) ?? error.message) : "An error occurred.";
  };
  const failed = (result: ProviderCommandResult<unknown>) =>
    result._tag === "Failure" && result.interrupted !== true;

  const send = async (runId: string) => {
    const thread = deps.activeThread();
    if (thread === undefined) return;
    const workflow = deps.readWorkflow(thread);
    const queued = workflow?.queuedRuns.find((entry) => entry.run.id === runId);
    if (!workflow || !queued || !canSendQueuedRun(workflow, queued) || sendInFlight) return;
    sendInFlight = true;
    setBusy(runId);
    // `queued-run.start` when no run is active, a steer into the active run otherwise.
    const result = workflow.canSendNow
      ? await deps.run(deps.commands.resumeThreadQueue, {
          environmentId: thread.environmentId,
          input: { threadId: thread.id, runId },
        })
      : workflow.activeRun !== null
        ? await deps.run(deps.commands.promoteQueuedRun, {
            environmentId: thread.environmentId,
            input: { threadId: thread.id, queuedRunId: runId, targetRunId: workflow.activeRun.id },
          })
        : null;
    sendInFlight = false;
    setBusy(null);
    if (result !== null && failed(result)) deps.notify(`${QUEUED_RUN_SEND_FAILED}: ${failureMessage(result)}`);
  };

  const steerNext = (repeat: boolean) => {
    const thread = deps.activeThread();
    const workflow = thread === undefined ? null : deps.readWorkflow(thread);
    const next = workflow?.queuedRuns[0];
    if (!next) return false;
    // A queued head keeps the chord even when it is blocked or being edited.
    if (next.run.id === currentEdit()?.runId || !canSendQueuedRun(workflow, next)) return true;
    if (!repeat && busyRunId === null) void send(next.run.id);
    return true;
  };

  const remove = async (runId: string) => {
    const thread = deps.activeThread();
    if (thread === undefined) return;
    setBusy(runId);
    await deps.run(deps.commands.cancelQueuedRun, {
      environmentId: thread.environmentId,
      input: { threadId: thread.id, runId },
    });
    setBusy(null);
  };

  const move = async (runId: string, beforeRunId: string | null) => {
    const thread = deps.activeThread();
    if (thread === undefined || busyRunId !== null) return;
    setBusy(runId);
    const result = await deps.run(deps.commands.reorderQueuedRun, {
      environmentId: thread.environmentId,
      input: { threadId: thread.id, runId, beforeRunId },
    });
    setBusy(null);
    if (failed(result)) deps.notify(failureMessage(result));
  };

  const blockedReason = () => queuedRunEditBlockedReason(deps.openQuestionCount());

  const beginEdit = (runId: string) => {
    const thread = deps.activeThread();
    const queued = thread === undefined ? undefined : deps.readWorkflow(thread)?.queuedRuns.find((entry) => entry.run.id === runId);
    if (thread === undefined || !queued || busyRunId !== null) return false;
    // A guest's message keeps the guest's words; the owner can cancel it, not rewrite it.
    if (queued.context?.guest !== undefined) return false;
    const blocked = blockedReason();
    if (blocked !== null) {
      deps.notify(blocked);
      return false;
    }
    const key = keyOf(thread);
    const text = T3Shared.ComposerContextReferences.stripAttachmentOnlyBootstrapPrompt(queued.text);
    liveText.set(key, text);
    editToken += 1;
    store.begin(
      key,
      {
        environmentId: thread.environmentId,
        threadId: thread.id as ThreadId,
        runId: queued.run.id,
        messageId: queued.messageId,
        originalText: text,
        attachments: queued.attachments,
        context: queued.context,
        token: editToken,
      },
      {
        runs: T3Features.QueuedRunEdit.makeQueuedRunsAtom({
          threadId: thread.id,
          snapshot: deps.snapshotAtom(thread.environmentId),
          detailStatus: deps.statusAtom(thread),
          runs: deps.runsAtom(thread),
        }),
        // Another client started or cancelled the run. The composer is back on the thread's own draft.
        onRunLeftQueue: (leftKey, edit) => {
          const changed = liveText.get(leftKey) !== edit.originalText;
          liveText.delete(leftKey);
          deps.notify(
            changed
              ? "Queued message is no longer queued. Your unsaved edit was discarded."
              : "Queued message is no longer queued.",
          );
        },
      },
    );
    return true;
  };

  const editLatest = (repeat: boolean) => {
    const thread = deps.activeThread();
    const latest = thread === undefined ? undefined : deps.readWorkflow(thread)?.queuedRuns.at(-1);
    if (
      !latest ||
      latest.context?.guest !== undefined ||
      currentEdit() !== null ||
      blockedReason() !== null ||
      busyRunId !== null
    ) {
      return false;
    }
    if (!repeat) beginEdit(latest.run.id);
    return true;
  };

  const cancelEdit = () => {
    const thread = deps.activeThread();
    if (thread === undefined || currentEdit() === null) return;
    const key = keyOf(thread);
    store.end(key);
    liveText.delete(key);
  };

  /** The same move as the queued row's Send now, for the run just saved. */
  const steerSavedRun = async (thread: QueuedRunThreadRef, edited: QueuedRunEdit) => {
    const workflow = deps.readWorkflow(thread);
    const queued = workflow?.queuedRuns.find((entry) => entry.run.id === edited.runId);
    if (
      !workflow ||
      queued === undefined ||
      workflow.activeRun === null ||
      !workflow.canPromoteToSteer ||
      queued.stopBlocksPromotion ||
      (queued.startsOwnTurn && !workflow.promoteSkipsCompaction)
    ) {
      return;
    }
    await deps.run(deps.commands.promoteQueuedRun, {
      environmentId: thread.environmentId,
      input: { threadId: thread.id, queuedRunId: edited.runId, targetRunId: workflow.activeRun.id },
    });
  };

  const save = async (text: string, options: { readonly alternate?: boolean } = {}) => {
    const thread = deps.activeThread();
    const edit = currentEdit();
    if (thread === undefined || edit === null) return;
    const key = keyOf(thread);
    // A message with no text and no attachment is not a message.
    if (text.trim().length === 0 && edit.attachments.length === 0) return;
    const finishSave = store.startSave(key);
    if (finishSave === null) return;
    liveText.set(key, text);
    const editedText = T3Shared.ModelShared.trimMessageText(text);
    const result = await deps.run(deps.commands.editQueuedRun, {
      environmentId: thread.environmentId,
      input: {
        threadId: edit.threadId,
        runId: edit.runId,
        text: T3Shared.ComposerContextReferences.restoreAttachmentOnlyBootstrapPrompt(editedText, edit.attachments.length > 0),
        edit: {
          messageId: edit.messageId,
          attachments: edit.attachments,
          context: queuedRunEditContext(edit.context, editedText, edit.originalText),
        },
      },
    });
    const error = result._tag === "Failure" ? QUEUED_RUN_SAVE_FAILED : null;
    // Typing while the save was in flight is not in it.
    const changedAfterSave = error === null && liveText.get(key) !== text;
    const problem = changedAfterSave ? "The earlier edit was saved. Review your newer changes and save again." : error;
    if (problem !== null) deps.notify(problem);
    if (!finishSave(error === null && !changedAfterSave)) return;
    if (error !== null || changedAfterSave) return;
    liveText.delete(key);
    // A plain submit means "Update queued message"; only the opposite action asks to steer.
    if (options.alternate === true && deps.dispatchMode(true) === "steer") await steerSavedRun(thread, edit);
  };

  return {
    editsAtom: store.atom,
    savingAtom: store.savingAtom,
    threadKey: keyOf,
    send,
    steerNext,
    remove,
    move,
    beginEdit,
    editLatest,
    cancelEdit,
    save,
    noteDraft(text) {
      const thread = deps.activeThread();
      if (thread === undefined) return;
      const key = keyOf(thread);
      if (store.get(key) !== null) liveText.set(key, text);
    },
  };
}

/**
 * The composer's draft while a queued message is open in it. The edit has its own draft key, so the
 * thread's own draft is back, untouched, once the edit ends; an edit left and returned to keeps its text.
 */
export function createQueuedRunEditComposer(draftStore: {
  editCurrent(
    key: string,
    snapshot: { readonly text: string; readonly cursor: number; readonly selectionAnchor: number | null },
    options: { readonly cause: "rewrite" },
  ): unknown;
}) {
  const seeded = new Map<string, number>();
  let editedThreadId: string | null = null;
  return {
    /** The key the composer's draft lives under: `threadKey`, or the open edit's. */
    key(state: Pick<TuiAppState, "activeThreadId" | "queuedRunEdit">, threadKey: string): string {
      const edit = state.queuedRunEdit;
      return edit == null || state.activeThreadId == null ? threadKey : queuedRunEditComposerKey(state.activeThreadId, edit.runId);
    },
    /**
     * Puts the message in the edit's draft when the edit begins; call before `key`. True when the composer
     * should take focus: an edit just began, or the thread's edit just ended (`focusComposerSoon`).
     */
    seed(state: Pick<TuiAppState, "activeThreadId" | "queuedRunEdit">): boolean {
      const edit = state.queuedRunEdit;
      const key = edit == null || state.activeThreadId == null ? null : queuedRunEditComposerKey(state.activeThreadId, edit.runId);
      const ended = key === null && editedThreadId !== null && editedThreadId === state.activeThreadId;
      editedThreadId = key === null ? null : state.activeThreadId;
      if (key === null || edit == null) return ended;
      if (seeded.get(key) === edit.token) return false;
      seeded.set(key, edit.token);
      draftStore.editCurrent(key, { text: edit.originalText, cursor: edit.originalText.length, selectionAnchor: null }, { cause: "rewrite" });
      return true;
    },
  };
}
