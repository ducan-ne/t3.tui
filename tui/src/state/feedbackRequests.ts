/**
 * The agent's feedback request, as web's `FeedbackRequestCard.tsx` answers it: `agentFeedback.answerRequest`
 * (`serverEnvironment.answerFeedbackRequest`) with the thread, the turn item, the answer and the conversation
 * switch, one answer at a time per card, and only the server's own failure message reaching the screen.
 *
 * The card shows for a request this thread asked and can still answer (`feedbackRequestDisplay` = pending). It
 * is disabled without the scope the command needs, as web's `permissionAtom` does.
 */
import * as Cause from "effect/Cause";

import { T3Features, type AgentFeedbackAnswerInput, type EnvironmentId } from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

export type FeedbackRequestItem = T3Features.FeedbackRequest.FeedbackRequestItem;
export type FeedbackReply = AgentFeedbackAnswerInput["answer"];

/** Which request, in which thread and environment, an action is about. */
export interface FeedbackRequestTarget {
  readonly environmentId: string;
  readonly threadId: string;
  readonly itemId: string;
}

/** What the controller publishes: the answer in flight, the last failure, and the cards' conversation switches. */
export interface FeedbackRequestsView {
  readonly submitting: string | null;
  readonly error: { readonly id: string; readonly message: string } | null;
  /** The turn items whose "Include the conversation" switch is on. */
  readonly includeConversation: readonly string[];
}

export const IDLE_FEEDBACK_REQUESTS: FeedbackRequestsView = { submitting: null, error: null, includeConversation: [] };

/** A pending request's card, as the thread feed draws it. */
export interface FeedbackCardView {
  readonly canAnswer: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly includeConversation: boolean;
}

type VisibleRow = {
  readonly visibility: "local" | "inherited" | "synthetic";
  readonly item: { readonly type: string };
};

/** The cards of the requests this thread can answer now, by turn item id; answered ones keep only their preview. */
export function deriveFeedbackCards(
  rows: ReadonlyArray<VisibleRow>,
  view: FeedbackRequestsView,
  canAnswer: boolean,
): Readonly<Record<string, FeedbackCardView>> {
  const cards: Record<string, FeedbackCardView> = {};
  for (const row of rows) {
    if (row.item.type !== "feedback_request") continue;
    const item = row.item as FeedbackRequestItem;
    if (T3Features.FeedbackRequest.feedbackRequestDisplay(item, row.visibility).kind !== "pending") continue;
    cards[item.id] = {
      canAnswer,
      submitting: view.submitting === item.id,
      error: view.error?.id === item.id ? view.error.message : null,
      includeConversation: view.includeConversation.includes(item.id),
    };
  }
  return cards;
}

export interface FeedbackRequestsDeps {
  /** `server.answerFeedbackRequest`. */
  readonly answer: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: AgentFeedbackAnswerInput;
  }) => Promise<ProviderCommandResult<unknown>>;
  /** Whether the card for `itemId` is pending and its environment's session may answer it. */
  readonly canAnswer: (target: FeedbackRequestTarget) => boolean;
  readonly publish: (view: FeedbackRequestsView) => void;
}

export function createFeedbackRequests(deps: FeedbackRequestsDeps) {
  let view = IDLE_FEEDBACK_REQUESTS;
  // Two presses can land before a render (web's `inFlight` ref).
  let inFlight = false;
  const publish = (next: FeedbackRequestsView) => {
    view = next;
    deps.publish(next);
  };
  return {
    /** Web's switch: whether Send includes the conversation. */
    toggleConversation(itemId: string): void {
      publish({
        ...view,
        includeConversation: view.includeConversation.includes(itemId)
          ? view.includeConversation.filter((id) => id !== itemId)
          : [...view.includeConversation, itemId],
      });
    },
    /** True when the server took the answer. */
    async answer(target: FeedbackRequestTarget, reply: FeedbackReply): Promise<boolean> {
      if (inFlight || !deps.canAnswer(target)) return false;
      inFlight = true;
      publish({ ...view, submitting: target.itemId, error: null });
      const result = await deps.answer({
        environmentId: target.environmentId as EnvironmentId,
        input: {
          threadId: target.threadId as AgentFeedbackAnswerInput["threadId"],
          turnItemId: target.itemId as AgentFeedbackAnswerInput["turnItemId"],
          answer: reply,
          includeConversation: view.includeConversation.includes(target.itemId),
        },
      });
      inFlight = false;
      const interrupted = result._tag === "Failure" && result.interrupted === true;
      publish({
        ...view,
        submitting: null,
        error:
          result._tag === "Failure" && !interrupted
            ? { id: target.itemId, message: T3Features.FeedbackRequest.feedbackRequestFailureMessage(Cause.squash(result.cause)) }
            : null,
      });
      return result._tag === "Success";
    },
  };
}

export type FeedbackRequests = ReturnType<typeof createFeedbackRequests>;
