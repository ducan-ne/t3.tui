/**
 * The composer answering the agent's open requests, as web's does.
 *
 * - A message sent over pending approvals declines them and redirects the agent, or goes as the decline's
 *   feedback when the first approval takes one (`useComposerSend.ts`: `sendApprovalFeedback`,
 *   `declinePendingApprovals`, `approvalFeedbackTarget`, `approvalRedirectNotice`).
 * - While a question is open the composer is its custom-answer field: typing sets the answer, an option replaces
 *   it (the typed text is set aside in the thread draft), and Enter advances or submits
 *   (`usePendingThreadRequests.ts`: `onChangeActivePendingUserInputCustomAnswer`,
 *   `onSelectActivePendingUserInputOption`, `onAdvanceActivePendingUserInput`).
 *
 * The answers live here, in one place, so the composer and the question prompt read and write the same ones.
 */
import { T3State } from "../t3-bridge/index.ts";
import type { PendingUserInputItem, TuiAppState } from "../ui/types.ts";
import {
  derivePendingUserInputProgress,
  type DisplacedAnswers,
  type PendingUserInputProgress,
} from "./threadRequests.ts";

type DraftAnswer = T3State.PendingUserInputState.PendingUserInputDraftAnswer;
type ThreadPendingApproval = T3State.ThreadRequestsState.ThreadPendingApproval;

// ── Sending over approvals ──────────────────────────────────────────────────

/** Web's `approvalRedirectNotice`: why a message sent over pending approvals did not go out, or null to stop quietly. */
export function approvalRedirectNotice(input: {
  readonly draftChanged: boolean;
  readonly declined: boolean;
  readonly approvalResponding: boolean;
  readonly approvalArrived: boolean;
}): string | null {
  if (input.draftChanged) {
    return input.declined
      ? "Approval declined. Your message changed, so it wasn't sent."
      : "Your message changed, so it wasn't sent.";
  }
  if (input.approvalResponding) return "An approval is already being answered, so your message wasn't sent.";
  if (input.declined && input.approvalArrived) return "Another approval arrived, so your message wasn't sent.";
  return null;
}

export interface ApprovalSendDeps {
  /**
   * The pending approvals that were shown when the send started, as they are now, oldest first. A request the
   * typing guard held at that moment is not among them: the user never saw it, so this send leaves it alone.
   */
  readonly approvals: () => readonly ThreadPendingApproval[];
  /** Every pending approval's id, shown or held, so an arrival is told from one that was only held. */
  readonly pendingIds: () => readonly string[];
  /** Request ids whose answer is in flight. */
  readonly responding: () => readonly string[];
  /** Web's `onRespondToApproval`. */
  readonly respond: T3State.ThreadRequestsState.ApprovalResponder;
  /** Everything the user sent that an edit would change: the text, the attachments and the context. */
  readonly draft: () => string;
  /** Waits for the draft's attachments to upload; a reason they cannot go, or null. */
  readonly uploads: () => Promise<string | null>;
  /** Whether the thread the send started on is still the one on screen. */
  readonly onThread: () => boolean;
  readonly clearDraft: () => void;
  readonly notify: (message: string) => void;
}

export interface ApprovalSend {
  readonly text: string;
  readonly attachments: boolean;
  readonly context: boolean;
}

/**
 * `none`: no approval is pending, the send goes on untouched. `redirect`: every approval is declined, the send
 * goes on as the message that redirects the agent. `feedback-sent`: the message was the decline's feedback.
 * `stopped`: nothing is sent and the draft stays.
 */
export type ApprovalSendOutcome = "none" | "redirect" | "feedback-sent" | "stopped";

/** Web's approval branch of `onSend`, from the attachment wait to the decline. */
export async function sendOverApprovals(send: ApprovalSend, deps: ApprovalSendDeps): Promise<ApprovalSendOutcome> {
  const shown = deps.approvals();
  if (shown.length === 0) return "none";
  const feedbackTarget = shown[0]?.supportsFeedback === true ? shown[0] : undefined;
  const atSend = deps.draft();
  // Declining is irreversible, so a redirect (and a feedback send, which web checks after) waits for its uploads instead of failing after.
  if (send.attachments) {
    const blocked = await deps.uploads();
    if (deps.draft() !== atSend) {
      deps.notify("Draft changed while preparing this message. Review it and send again.");
      return "stopped";
    }
    if (blocked !== null) {
      deps.notify(blocked);
      return "stopped";
    }
  }
  // After the wait the approvals are the ones pending now.
  const approvals = deps.approvals();
  const changedSinceSend = () => deps.draft() !== atSend;
  const changedBeforeDecline = changedSinceSend();
  const idsBeforeDecline = deps.pendingIds();
  const responding = deps.responding();
  const approvalResponding = approvals.some((approval) => responding.includes(approval.requestId));
  if (feedbackTarget !== undefined) {
    if (send.attachments || send.context) {
      deps.notify("Send approval feedback without attachments or added context.");
      return "stopped";
    }
    if (changedBeforeDecline || approvalResponding || !deps.onThread()) return "stopped";
    const sent = await T3State.ThreadRequestsState
      .sendApprovalFeedback(feedbackTarget, send.text, deps.respond)
      .catch(() => false);
    if (!sent) return "stopped";
    if (!changedSinceSend() && deps.onThread()) deps.clearDraft();
    return "feedback-sent";
  }
  const declined =
    !changedBeforeDecline &&
    !approvalResponding &&
    (await T3State.ThreadRequestsState.declinePendingApprovals(approvals, deps.respond).catch(() => false));
  const draftChanged = changedBeforeDecline || changedSinceSend();
  // An approval that arrived during the decline would block the redirect; the next send declines it too.
  const approvalArrived = deps.pendingIds().some((id) => !idsBeforeDecline.includes(id));
  if (!declined || draftChanged || approvalArrived || !deps.onThread()) {
    const notice = approvalRedirectNotice({ draftChanged, declined, approvalResponding, approvalArrived });
    if (notice !== null) deps.notify(`${notice} Send again when it's ready.`);
    return "stopped";
  }
  return "redirect";
}

// ── A question's answers ────────────────────────────────────────────────────

/** A question as client-runtime's pending-user-input helpers take it. */
export type RuntimeQuestion = T3State.PendingUserInputState.PendingUserInputQuestion & {
  readonly question: string;
  readonly header?: string;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value?: string | undefined;
    readonly description?: string | undefined;
    readonly preview?: string | undefined;
  }>;
};

export function userInputQuestions(input: PendingUserInputItem): readonly RuntimeQuestion[] {
  return (input.questions ?? []).map((question) => ({
    id: question.id,
    question: question.question,
    ...(question.header === undefined ? {} : { header: question.header }),
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      ...(option.value === undefined ? {} : { value: option.value }),
      ...(option.description === undefined ? {} : { description: option.description }),
      ...(option.preview === undefined ? {} : { preview: option.preview }),
    })),
    multiSelect: question.multiSelect === true,
    ...(question.allowCustomAnswer === undefined ? {} : { allowCustomAnswer: question.allowCustomAnswer }),
    ...(question.minSelections === undefined ? {} : { minSelections: question.minSelections }),
    ...(question.required === undefined ? {} : { required: question.required }),
    ...(question.initialAnswer === undefined ? {} : { initialAnswer: question.initialAnswer }),
  }));
}

/** What the user has answered of one request, and the question they are on. */
export interface RequestAnswers {
  readonly index: number;
  readonly drafts: Readonly<Record<string, DraftAnswer>>;
}

/** By request id, as web keeps them by request, so a new request starts empty. */
export type UserInputAnswers = Readonly<Record<string, RequestAnswers>>;

export const NO_USER_INPUT_ANSWERS: UserInputAnswers = {};

const requestIdOf = (input: PendingUserInputItem) => input.requestId ?? input.id;

export interface UserInputView {
  readonly questions: readonly RuntimeQuestion[];
  /** The stored drafts with the suggested answers of untouched questions seeded in: only edits are stored. */
  readonly drafts: Readonly<Record<string, DraftAnswer>>;
  readonly progress: PendingUserInputProgress<RuntimeQuestion>;
}

export function userInputProgress(input: PendingUserInputItem, answers: UserInputAnswers): UserInputView {
  const questions = userInputQuestions(input);
  const stored = answers[requestIdOf(input)];
  const drafts = T3State.ThreadRequestsState.seedUserInputDraftAnswers(questions, { ...stored?.drafts }) as Record<
    string,
    DraftAnswer
  >;
  return { questions, drafts, progress: derivePendingUserInputProgress(questions, drafts, stored?.index ?? 0) };
}

/** What the composer shows while a question is open: the active question's custom answer. Null when none is open. */
export function answerFieldText(state: Pick<TuiAppState, "pendingUserInput" | "userInputAnswers">): string | null {
  const input = state.pendingUserInput;
  if (input === null || input === undefined) return null;
  const { progress } = userInputProgress(input, state.userInputAnswers ?? NO_USER_INPUT_ANSWERS);
  return progress.activeQuestion === null ? null : progress.customAnswer;
}

/** The composer draft key while `state` has a question open: the active question's, else `threadKey`. */
export function answerComposerKey(state: Pick<TuiAppState, "pendingUserInput" | "userInputAnswers">, threadKey: string): string {
  const input = state.pendingUserInput;
  if (input === null || input === undefined) return threadKey;
  const question = userInputProgress(input, state.userInputAnswers ?? NO_USER_INPUT_ANSWERS).progress.activeQuestion;
  return question === null ? threadKey : `answer:${threadKey}:${requestIdOf(input)}:${question.id}`;
}

export interface UserInputAnswersDeps {
  /** True, saying why, while the answer may not go on: a pasted key still waits to be secured. */
  readonly held?: () => boolean;
  /** The open question, if any. */
  readonly input: () => PendingUserInputItem | null;
  readonly answers: () => UserInputAnswers;
  readonly setAnswers: (next: UserInputAnswers) => void;
  /** Web's `readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)`. */
  readonly canOperate: () => boolean;
  /** The thread draft typed text goes back to when an option replaces it. */
  readonly displaced: DisplacedAnswers;
  /** Which thread's draft that is. */
  readonly threadKey: () => string;
  /** Web's info toast: "Your typed text was set aside". */
  readonly notifySetAside: () => void;
  /** `onRespondToUserInput`. */
  readonly respond: (requestId: string, answers: Record<string, unknown>) => void;
}

export function createUserInputAnswers(deps: UserInputAnswersDeps) {
  const active = () => {
    const input = deps.input();
    if (input === null) return null;
    const view = userInputProgress(input, deps.answers());
    return { input, requestId: requestIdOf(input), ...view };
  };
  const store = (requestId: string, patch: { readonly index?: number; readonly draft?: readonly [string, DraftAnswer] }) => {
    const answers = deps.answers();
    const current = answers[requestId] ?? { index: 0, drafts: {} };
    deps.setAnswers({
      ...answers,
      [requestId]: {
        index: patch.index ?? current.index,
        drafts: patch.draft === undefined ? current.drafts : { ...current.drafts, [patch.draft[0]]: patch.draft[1] },
      },
    });
  };
  const key = (requestId: string, questionId: string) => `${requestId}:${questionId}`;

  const api = {
    /** The composer's text is the active question's custom answer (web's `onChangeActivePendingUserInputCustomAnswer`). */
    setCustom(value: string): void {
      const current = active();
      const question = current?.progress.activeQuestion;
      if (current === null || question === null || question === undefined || question.allowCustomAnswer === false) return;
      // Undo can put set-aside text back into the answer; left in the draft too, it is sent twice.
      deps.displaced.withdraw(deps.threadKey(), key(current.requestId, question.id), value);
      store(current.requestId, {
        draft: [
          question.id,
          T3State.PendingUserInputState.setPendingUserInputCustomAnswer(question, current.progress.activeDraft, value),
        ],
      });
    },

    /** Web's `onSelectActivePendingUserInputOption`: the option replaces the custom answer, whose text is set aside. */
    select(optionIndex: number): void {
      const current = active();
      const question = current?.progress.activeQuestion;
      const option = question?.options[optionIndex];
      if (current === null || question === null || question === undefined || option === undefined) return;
      const typed = current.progress.customAnswer;
      if (deps.displaced.setAside(deps.threadKey(), key(current.requestId, question.id), typed)) deps.notifySetAside();
      store(current.requestId, {
        draft: [
          question.id,
          T3State.PendingUserInputState.togglePendingUserInputOptionSelection(
            question,
            current.progress.activeDraft,
            option.value ?? option.label,
          ),
        ],
      });
    },

    /**
     * Web's `handleOptionSelection`: a click or a shortcut on an option. A multi-select only toggles it; a single
     * choice is the answer, so it goes on to the next question or submits.
     */
    choose(optionIndex: number): void {
      const question = active()?.progress.activeQuestion;
      if (question === null || question === undefined || question.options[optionIndex] === undefined) return;
      api.select(optionIndex);
      if (!question.multiSelect) api.advance();
    },

    /** Web's `onAdvanceActivePendingUserInput`: the next question, or every answer on the last. */
    advance(): void {
      const current = active();
      if (current === null || current.input.responseCapability === "not_resumable" || !deps.canOperate()) return;
      const { progress } = current;
      if (progress.activeQuestion === null || deps.held?.() === true) return;
      if (progress.isLastQuestion) {
        const answers = T3State.PendingUserInputState.buildPendingUserInputAnswers(current.questions, current.drafts);
        if (answers !== null) deps.respond(current.requestId, answers);
        return;
      }
      if (progress.canAdvance) store(current.requestId, { index: progress.questionIndex + 1 });
    },

    previous(): void {
      const current = active();
      if (current === null || current.progress.activeQuestion === null) return;
      store(current.requestId, { index: Math.max(current.progress.questionIndex - 1, 0) });
    },
  };
  return api;
}

export type UserInputAnswersApi = ReturnType<typeof createUserInputAnswers>;

/** Why a question cannot be answered now: web's `responseDisabled` (the provider cannot resume it, no operate scope, or an answer is in flight). */
function questionLocked(input: PendingUserInputItem, responding: boolean): boolean {
  return responding || input.canRespond === false || input.responseCapability === "not_resumable";
}

/**
 * Web's `answerBoxShortcutDigit` and its listener in `ComposerPendingUserInputPanel`: with the composer focused,
 * Alt+1..Alt+9 pick option N of the active question (Ctrl+digit is macOS-only there and a terminal cannot send it;
 * a bare digit types, except on a choice-only question, whose composer web disables). The index of the option, or
 * null when the key is not for the question.
 */
export function answerShortcutOption(input: {
  readonly input: PendingUserInputItem | null;
  readonly answers: UserInputAnswers;
  readonly responding: boolean;
  readonly composerFocused: boolean;
  readonly key: { readonly name: string; readonly text?: string; readonly alt?: boolean; readonly ctrl?: boolean; readonly shift?: boolean };
}): number | null {
  const { key } = input;
  if (input.input === null || !input.composerFocused || questionLocked(input.input, input.responding)) return null;
  if (key.name !== "char" || key.ctrl === true || key.shift === true) return null;
  const digit = /^[1-9]$/.test(key.text ?? "") ? Number(key.text) : Number.NaN;
  if (Number.isNaN(digit)) return null;
  const question = userInputProgress(input.input, input.answers).progress.activeQuestion;
  // Web disables the composer for a choice-only question, so its document listener takes a bare digit as well.
  if (key.alt !== true && question?.allowCustomAnswer !== false) return null;
  return question !== null && digit <= question.options.length ? digit - 1 : null;
}

// ── The primary pill while a question is open ───────────────────────────────

/** Web's `formatPendingPrimaryActionLabel` (`ComposerPrimaryActions.tsx`, not exported there). */
export function pendingPrimaryActionLabel(input: {
  readonly compact: boolean;
  readonly isLastQuestion: boolean;
  readonly isResponding: boolean;
  readonly questionIndex: number;
}): string {
  if (input.isResponding) return "Submitting...";
  if (input.compact) return input.isLastQuestion ? "Submit" : "Next";
  if (!input.isLastQuestion) return "Next question";
  return input.questionIndex > 0 ? "Submit answers" : "Submit answer";
}

/**
 * The send pill's label and enabled state while a question is open: web's `pendingAction` button, enabled when the
 * environment can be operated and the question can advance (or, on the last, every answer is complete).
 */
export function pendingQuestionPill(
  state: Pick<TuiAppState, "pendingUserInput" | "userInputAnswers" | "threadRequests">,
  compact: boolean,
): { readonly label: string; readonly enabled: boolean } | null {
  const input = state.pendingUserInput;
  if (input === null || input === undefined) return null;
  const { progress } = userInputProgress(input, state.userInputAnswers ?? NO_USER_INPUT_ANSWERS);
  if (progress.activeQuestion === null) return null;
  // Web counts a request the provider cannot resume as responding too (`activePendingIsResponding`).
  const isResponding =
    input.responseCapability === "not_resumable" || state.threadRequests?.responding.includes(requestIdOf(input)) === true;
  return {
    label: pendingPrimaryActionLabel({ compact, isLastQuestion: progress.isLastQuestion, isResponding, questionIndex: progress.questionIndex }),
    enabled: input.canRespond !== false && !isResponding && (progress.isLastQuestion ? progress.isComplete : progress.canAdvance),
  };
}

// ── The composer's draft scope while a question is open ─────────────────────

/**
 * The composer's draft while a question is open in it. Each question has its own draft key, so its text, cursor
 * and undo history are apart from the thread's, which waits in the thread's own key, as web keeps a question's
 * draft apart from the thread draft (`questionAttachmentDraftId`). The answers are the runtime's: the question's
 * draft is rewritten to match them whenever an option, Previous or Next changes the answer under it.
 */
export function createAnswerComposer(draftStore: {
  peek(key: string): { readonly text: string } | null;
  editCurrent(
    key: string,
    snapshot: { readonly text: string; readonly cursor: number; readonly selectionAnchor: number | null },
    options: { readonly cause: "rewrite" },
  ): unknown;
}) {
  const rewrite = (key: string, text: string) => {
    if ((draftStore.peek(key)?.text ?? "") === text) return;
    draftStore.editCurrent(key, { text, cursor: text.length, selectionAnchor: null }, { cause: "rewrite" });
  };
  return {
    /** The key the composer's draft lives under: `threadKey`, or the active question's. */
    key(
      state: Pick<TuiAppState, "pendingUserInput" | "userInputAnswers" | "stashedComposerDraft">,
      threadKey: string,
    ): string {
      const answer = answerFieldText(state);
      const key = answerComposerKey(state, threadKey);
      if (answer === null || key === threadKey) return threadKey;
      rewrite(key, answer);
      // The thread's draft may have gained set-aside text; its own key must hold it for when the question is gone.
      if (state.stashedComposerDraft !== undefined) rewrite(threadKey, state.stashedComposerDraft);
      return key;
    },
  };
}
