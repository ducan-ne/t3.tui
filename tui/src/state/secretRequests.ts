/**
 * Answers to an agent's secret request, as web's `SecretRequestCard` sends them: `secrets.answerRequest`
 * with `secretRequestAnswerInput(item, reply)`, one answer at a time per card, and only the known server
 * failures reach the screen, so a typed value can never surface in an error.
 *
 * The typed values stay in the prompt that holds them. Nothing here keeps, logs or publishes them: the
 * controller sees a value only as the argument of one `answer` call, which hands it to the command.
 */
import * as Cause from "effect/Cause";

import {
  T3Features,
  T3State,
  type EnvironmentId,
  type ServerConfig,
} from "../t3-bridge/index.ts";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";

export type SecretRequestItem = T3Features.SecretRequest.SecretRequestItem;
export type SecretRequestSource = T3Features.SecretRequest.SecretRequestSource;
export type SecretRequestReply = T3Features.SecretRequest.SecretRequestReply;
type SecretRequestAnswerInput = NonNullable<ReturnType<typeof T3Features.SecretRequest.secretRequestAnswerInput>>;

/** The card the prompt shows: the request, where it was asked and what can answer it besides a typed value. */
export interface PendingSecretRequestView {
  /** The request's turn item id. */
  readonly id: string;
  readonly environmentId: string;
  readonly item: SecretRequestItem;
  /** Secret providers a reference can come from: empty for a card with fields, or without the scope. */
  readonly sources: readonly SecretRequestSource[];
  readonly submitting: boolean;
  readonly error: string | null;
}

/** What the controller publishes about the answer in flight or the last one that failed. */
export interface SecretRequestsView {
  readonly submitting: string | null;
  readonly error: { readonly id: string; readonly message: string } | null;
}

export const IDLE_SECRET_REQUESTS: SecretRequestsView = { submitting: null, error: null };

type VisibleRow = {
  readonly visibility: "local" | "inherited" | "synthetic";
  readonly item: { readonly type: string };
};

/** The oldest card this thread can answer; one asked in another thread (a fork) is only answered there. */
export function firstPendingSecretRequest(rows: ReadonlyArray<VisibleRow>): SecretRequestItem | null {
  for (const row of rows) {
    if (row.item.type !== "secret_request") continue;
    const item = row.item as SecretRequestItem;
    if (T3Features.SecretRequest.secretRequestDisplay(item, row.visibility).kind === "pending") return item;
  }
  return null;
}

/**
 * Web's `useSecretRequestSources`: the server accepts a reference answer only with the providers-manage
 * scope and its `secretProviders` flag. A card with fields answers typed values only.
 */
export function secretRequestSourcesFor(
  item: Pick<SecretRequestItem, "fields">,
  config: ServerConfig | null,
  canUseReferences: boolean,
): readonly SecretRequestSource[] {
  if (item.fields !== undefined) return [];
  if (!canUseReferences || !T3State.ServerState.hasFeatureFlag(config, "secretProviders")) return [];
  return T3Features.SecretRequest.secretRequestSources(config, config?.settings.secretProviders ?? {});
}

export interface SecretRequestsDeps {
  /** `server.answerSecretRequest`. */
  readonly answer: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: SecretRequestAnswerInput;
  }) => Promise<ProviderCommandResult<unknown>>;
  readonly publish: (view: SecretRequestsView) => void;
}

export function createSecretRequests(deps: SecretRequestsDeps) {
  let inFlight = false;
  return {
    /** True when the server took the answer. A reply that is not complete sends nothing. */
    async answer(
      request: { readonly environmentId: string; readonly item: SecretRequestItem },
      reply: SecretRequestReply,
    ): Promise<boolean> {
      const input = T3Features.SecretRequest.secretRequestAnswerInput(request.item, reply);
      if (input === null || inFlight) return false;
      inFlight = true;
      deps.publish({ submitting: request.item.id, error: null });
      const result = await deps.answer({ environmentId: request.environmentId as EnvironmentId, input });
      inFlight = false;
      const interrupted = result._tag === "Failure" && result.interrupted === true;
      deps.publish({
        submitting: null,
        error:
          result._tag === "Failure" && !interrupted
            ? {
                id: request.item.id,
                message: T3Features.SecretRequest.secretRequestFailureMessage(Cause.squash(result.cause)),
              }
            : null,
      });
      return result._tag === "Success";
    },
  };
}

export type SecretRequests = ReturnType<typeof createSecretRequests>;
