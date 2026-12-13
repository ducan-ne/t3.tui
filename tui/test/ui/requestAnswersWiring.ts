/**
 * The runtime's answering behavior over a UI test harness's state, built from the real pieces (`createUserInputAnswers`,
 * `answerFieldText`, `createDisplacedAnswers`): the answers live in state, the composer shows the active question's
 * custom answer while the thread's own draft waits, and Enter's `advance` submits through `respondUserInput`.
 */
import {
  answerFieldText,
  createUserInputAnswers,
  NO_USER_INPUT_ANSWERS,
  type UserInputAnswers,
} from "../../src/state/composerRequests.ts";
import { createDisplacedAnswers } from "../../src/state/threadRequests.ts";
import type { PendingUserInputItem, TuiAppActions, TuiAppState } from "../../src/ui/types.ts";

export interface AnswersHost {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly calls: Array<readonly [string, ...unknown[]]>;
  update(change: (state: TuiAppState) => TuiAppState): void;
}

export function wireRequestAnswers(host: AnswersHost) {
  // The thread's own draft; read from state again whenever no question is open, which is when it can change.
  let thread = host.state.composerDraft;
  let answers: UserInputAnswers = NO_USER_INPUT_ANSWERS;
  const publish = () =>
    host.update((state) => {
      const field = answerFieldText({ pendingUserInput: state.pendingUserInput, userInputAnswers: answers });
      const { stashedComposerDraft: _stale, ...rest } = state;
      return {
        ...rest,
        userInputAnswers: answers,
        composerDraft: field ?? thread,
        ...(field === null ? {} : { stashedComposerDraft: thread }),
      };
    });
  const displaced = createDisplacedAnswers({
    readDraft: () => thread,
    writeDraft: (text) => {
      thread = text;
    },
  });
  const api = createUserInputAnswers({
    input: () => host.state.pendingUserInput ?? null,
    answers: () => answers,
    setAnswers: (next) => {
      answers = next;
      publish();
    },
    canOperate: () => true,
    displaced,
    threadKey: () => host.state.activeThreadId ?? "",
    notifySetAside: () => void host.calls.push(["setAside"]),
    respond: (requestId, sent) => host.actions.respondUserInput(requestId, sent as never),
  });
  host.actions.updateComposerDraft = (text) => {
    if (answerFieldText(host.state) !== null) api.setCustom(text);
    else {
      thread = text;
      publish();
    }
  };
  host.actions.userInputAnswers = {
    select: (index) => api.select(index),
    choose: (index) => api.choose(index),
    advance: () => {
      host.calls.push(["advance"]);
      api.advance();
    },
    previous: () => api.previous(),
  };
  // A question already in the harness's initial state shows its answer at once.
  if (host.state.pendingUserInput != null) publish();
  return {
    /** Opens (or, with null, closes) the question, as the server's pending request does. */
    open(input: PendingUserInputItem | null) {
      if (answerFieldText(host.state) === null) thread = host.state.composerDraft;
      host.update((state) => ({ ...state, pendingUserInput: input }));
      publish();
    },
    thread: () => thread,
  };
}
