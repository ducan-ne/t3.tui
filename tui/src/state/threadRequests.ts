/**
 * Answers to blocked agent requests, as web's `usePendingThreadRequests` and `ChildThreadApprovals` write them:
 * `respondToApproval`, `respondToUserInput` and `dismissUserInput` on the thread, with web's guards (operate
 * scope, response capability, one answer in flight per request) and failure copy.
 *
 * Failures have no thread-level error slot in the terminal, so each is kept against its request id and shown
 * under the prompt that sent it.
 *
 * Also the web-only pieces that logic needs and that `@t3tools/client-runtime` does not carry: the oldest-first
 * order of pending requests (`derivePendingApprovals`), a question's progress (`derivePendingUserInputProgress`),
 * and the bookkeeping that sets a typed answer aside in the composer draft when an option replaces it.
 */
import * as Cause from "effect/Cause";

import {
  T3State,
  type EnvironmentId,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

type PendingThreadRequests = T3State.ThreadRequestsState.PendingThreadRequests;
type PendingUserInputQuestion = T3State.PendingUserInputState.PendingUserInputQuestion;
type PendingUserInputDraftAnswer = T3State.PendingUserInputState.PendingUserInputDraftAnswer;

/** What the prompts read: the requests being answered and the failures of the answers that did not land. */
export interface ThreadRequestsView {
  /** Request ids whose answer is in flight. */
  readonly responding: readonly string[];
  /** The failure of the last answer to a request, by request id. */
  readonly errors: Readonly<Record<string, string>>;
}

export const IDLE_THREAD_REQUESTS: ThreadRequestsView = { responding: [], errors: {} };

/** Oldest first, as web's `derivePendingApprovals` and `derivePendingUserInputs` order them. */
export function sortPendingRequests<T extends { readonly createdAt: string }>(requests: readonly T[]): T[] {
  return [...requests].toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
}

type Command<Input> = (request: {
  readonly environmentId: EnvironmentId;
  readonly input: Input;
}) => Promise<ProviderCommandResult<unknown>>;

export interface ThreadRequestsDeps {
  /** Web's `readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)`. */
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  /** The thread's pending requests as the server projects them. */
  readonly pending: (thread: ScopedThreadRef) => PendingThreadRequests | null;
  /** `commands.respondToApproval`. */
  readonly respondToApproval: Command<{
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly decision: ProviderApprovalDecision;
    readonly feedback?: string;
  }>;
  /** `commands.respondToUserInput`. */
  readonly respondToUserInput: Command<{
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly answers: Readonly<Record<string, unknown>>;
  }>;
  /** `commands.dismissUserInput`. */
  readonly dismissUserInput: Command<{ readonly threadId: ThreadId; readonly requestId: RuntimeRequestId }>;
  readonly publish: (view: ThreadRequestsView) => void;
}

export type RequestAnswerResult = ProviderCommandResult<unknown>;

function failureMessage(result: RequestAnswerResult, fallback: string): string | undefined {
  if (result._tag !== "Failure" || result.interrupted === true) return undefined;
  const error = Cause.squash(result.cause);
  return (error instanceof Error ? T3State.ClientErrors.thrownErrorMessage(error) : null) ?? fallback;
}

export function createThreadRequests(deps: ThreadRequestsDeps) {
  let view = IDLE_THREAD_REQUESTS;
  const publish = (next: ThreadRequestsView) => {
    view = next;
    deps.publish(next);
  };
  const withoutError = (errors: ThreadRequestsView["errors"], requestId: string) => {
    const { [requestId]: _dropped, ...rest } = errors;
    return rest;
  };
  const begin = (requestId: string) =>
    publish({ responding: [...view.responding, requestId], errors: withoutError(view.errors, requestId) });
  const finish = (requestId: string, error: string | undefined) =>
    publish({
      responding: view.responding.filter((id) => id !== requestId),
      errors: error === undefined ? view.errors : { ...view.errors, [requestId]: error },
    });
  const settle = async (requestId: string, send: () => Promise<RequestAnswerResult>, fallback: string) => {
    begin(requestId);
    const result = await send();
    finish(requestId, failureMessage(result, fallback));
    return result;
  };

  return {
    /** Web's `onRespondToApproval`; `feedback` is the text a decline carries to the agent. */
    async respondToApproval(
      thread: ScopedThreadRef,
      requestId: RuntimeRequestId,
      decision: ProviderApprovalDecision,
      feedback?: string,
    ): Promise<RequestAnswerResult | undefined> {
      if (!deps.canOperate(thread.environmentId)) return undefined;
      const approval = deps.pending(thread)?.approvals.find((candidate) => candidate.requestId === requestId);
      if (approval?.responseCapability !== "live" || view.responding.includes(requestId)) return undefined;
      return settle(
        requestId,
        () =>
          deps.respondToApproval({
            environmentId: thread.environmentId,
            input: {
              threadId: thread.threadId,
              requestId,
              decision,
              ...(feedback === undefined ? {} : { feedback }),
            },
          }),
        "Failed to submit approval decision.",
      );
    },

    /** Web's `onRespondToUserInput` without attachments: one answer in flight per request, never for a request the provider cannot resume. */
    async respondToUserInput(
      thread: ScopedThreadRef,
      requestId: RuntimeRequestId,
      answers: Readonly<Record<string, unknown>>,
    ): Promise<RequestAnswerResult | undefined> {
      if (!deps.canOperate(thread.environmentId)) return undefined;
      const input = deps.pending(thread)?.userInputs.find((candidate) => candidate.requestId === requestId);
      if (input === undefined || input.responseCapability === "not_resumable") return undefined;
      if (view.responding.includes(requestId)) return undefined;
      return settle(
        requestId,
        () =>
          deps.respondToUserInput({
            environmentId: thread.environmentId,
            input: { threadId: thread.threadId, requestId, answers },
          }),
        "Failed to submit user input.",
      );
    },

    /** Web's `onDismissUserInput`: no scope or capability check, the server decides. */
    dismissUserInput(thread: ScopedThreadRef, requestId: RuntimeRequestId): Promise<RequestAnswerResult> {
      return settle(
        requestId,
        () =>
          deps.dismissUserInput({
            environmentId: thread.environmentId,
            input: { threadId: thread.threadId, requestId },
          }),
        "Failed to dismiss the question.",
      );
    },
  };
}

export type ThreadRequests = ReturnType<typeof createThreadRequests>;

// ── Question progress ───────────────────────────────────────────────────────

export interface PendingUserInputProgress<Q extends PendingUserInputQuestion> {
  readonly questionIndex: number;
  readonly activeQuestion: Q | null;
  readonly activeDraft: PendingUserInputDraftAnswer | undefined;
  readonly selectedOptionValues: ReadonlyArray<string>;
  readonly customAnswer: string;
  readonly resolvedAnswer: T3State.PendingUserInputState.PendingUserInputAnswer | null;
  readonly usingCustomAnswer: boolean;
  readonly answeredQuestionCount: number;
  readonly isLastQuestion: boolean;
  readonly isComplete: boolean;
  readonly canAdvance: boolean;
}

/** Web's `derivePendingUserInputProgress`. */
export function derivePendingUserInputProgress<Q extends PendingUserInputQuestion>(
  questions: ReadonlyArray<Q>,
  draftAnswers: Readonly<Record<string, PendingUserInputDraftAnswer>>,
  questionIndex: number,
): PendingUserInputProgress<Q> {
  const { buildPendingUserInputAnswers, normalizeSelectedOptionValues, resolvePendingUserInputAnswer } =
    T3State.PendingUserInputState;
  const normalizedQuestionIndex =
    questions.length === 0 ? 0 : Math.max(0, Math.min(questionIndex, questions.length - 1));
  const activeQuestion = questions[normalizedQuestionIndex] ?? null;
  const activeDraft = activeQuestion ? draftAnswers[activeQuestion.id] : undefined;
  const resolvedAnswer = activeQuestion ? resolvePendingUserInputAnswer(activeQuestion, activeDraft) : null;
  const customAnswer = activeQuestion?.allowCustomAnswer === false ? "" : (activeDraft?.customAnswer ?? "");
  const answeredQuestionCount = questions.reduce(
    (count, question) => (resolvePendingUserInputAnswer(question, draftAnswers[question.id]) !== null ? count + 1 : count),
    0,
  );
  return {
    questionIndex: normalizedQuestionIndex,
    activeQuestion,
    activeDraft,
    selectedOptionValues: activeQuestion
      ? normalizeSelectedOptionValues(activeQuestion, activeDraft?.selectedOptionValues)
      : [],
    customAnswer,
    resolvedAnswer,
    usingCustomAnswer:
      (activeQuestion?.initialAnswer !== undefined ? customAnswer : customAnswer.trim()).length > 0,
    answeredQuestionCount,
    isLastQuestion: questions.length === 0 ? true : normalizedQuestionIndex >= questions.length - 1,
    isComplete: buildPendingUserInputAnswers(questions, draftAnswers) !== null,
    canAdvance:
      activeQuestion !== null && buildPendingUserInputAnswers([activeQuestion], draftAnswers) !== null,
  };
}

// ── Answers set aside in the composer draft ─────────────────────────────────

const DISPLACED_ANSWER_SEPARATOR = "\n\n";

/** Web's `carryDisplacedCustomAnswerIntoPrompt`. */
export function carryDisplacedCustomAnswerIntoPrompt(prompt: string, customAnswer: string | undefined): string {
  const displaced = customAnswer?.trim() ?? "";
  if (displaced.length === 0) return prompt;
  if (prompt.trim().length === 0) return displaced;
  return `${prompt.trimEnd()}${DISPLACED_ANSWER_SEPARATOR}${displaced}`;
}

/** Web's `withdrawDisplacedCustomAnswerFromPrompt`. */
export function withdrawDisplacedCustomAnswerFromPrompt(
  prompt: string,
  displaced: string,
  laterDisplaced: ReadonlyArray<string> = [],
): string {
  const text = displaced.trim();
  if (text.length === 0) return prompt;
  const later = laterDisplaced.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  const suffix = [text, ...later].join(DISPLACED_ANSWER_SEPARATOR);
  if (!prompt.endsWith(suffix)) return prompt;
  const before = prompt.slice(0, prompt.length - suffix.length);
  const after = later.join(DISPLACED_ANSWER_SEPARATOR);
  if (before.length === 0) return after;
  if (!before.endsWith(DISPLACED_ANSWER_SEPARATOR)) return prompt;
  return after.length === 0 ? before.slice(0, -DISPLACED_ANSWER_SEPARATOR.length) : before + after;
}

export interface DisplacedAnswersDeps {
  readonly readDraft: () => string;
  readonly writeDraft: (text: string) => void;
}

/**
 * Typed answer text an option replaced goes back to the composer draft instead of vanishing, and comes out
 * again when it becomes the answer again (web's `onSelectActivePendingUserInputOption` and
 * `withdrawRestoredAnswer`). Entries stay in the order their text went into the draft, which is how a copy
 * is found again.
 */
export function createDisplacedAnswers(deps: DisplacedAnswersDeps) {
  let entries: ReadonlyArray<{ readonly draft: string; readonly key: string; readonly text: string }> = [];
  return {
    /** True when the text went into the draft. */
    setAside(draft: string, key: string, text: string): boolean {
      const current = deps.readDraft();
      const next = carryDisplacedCustomAnswerIntoPrompt(current, text);
      if (next === current) return false;
      deps.writeDraft(next);
      entries = [...entries, { draft, key, text }];
      return true;
    },
    /** `value` is now the answer to `key`: take its set-aside copy back out of the draft. */
    withdraw(draft: string, key: string, value: string): void {
      const index = entries.findLastIndex(
        (entry) => entry.draft === draft && entry.key === key && entry.text.trim() === value.trim(),
      );
      const displaced = entries[index];
      if (displaced === undefined) return;
      const later = entries
        .slice(index + 1)
        .filter((entry) => entry.draft === displaced.draft)
        .map((entry) => entry.text);
      entries = entries.filter((entry) => entry !== displaced);
      const current = deps.readDraft();
      const next = withdrawDisplacedCustomAnswerFromPrompt(current, displaced.text, later);
      if (next !== current) deps.writeDraft(next);
    },
  };
}

export type DisplacedAnswers = ReturnType<typeof createDisplacedAnswers>;
