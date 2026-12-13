/**
 * What the thread feed needs to draw the agent's feedback requests and MCP sign-in notices: for the active
 * thread, each card's state by turn item id (`feedbackRequests.ts`, `mcpSignIn.ts`).
 */
import type { AsyncResult } from "effect/reactivity";

import type { AuthEnvironmentScope, AuthSessionState } from "../t3-bridge/index.ts";
import type { FeedbackCardView } from "./feedbackRequests.ts";
import type { McpNoticeView } from "./mcpSignIn.ts";
import { sessionHasScope } from "./settingsWrites.ts";

export interface ThreadRequestCards {
  readonly environmentId: string;
  readonly feedback: Readonly<Record<string, FeedbackCardView>>;
  readonly mcp: Readonly<Record<string, McpNoticeView>>;
}

/** Null when the thread has neither, so the feed's cache key stays put for threads without cards. */
export function threadRequestCards(
  environmentId: string,
  feedback: ThreadRequestCards["feedback"],
  mcp: ThreadRequestCards["mcp"],
): ThreadRequestCards | null {
  return Object.keys(feedback).length === 0 && Object.keys(mcp).length === 0 ? null : { environmentId, feedback, mcp };
}

/** Keeps the previous object while the cards read the same, so the feed's cached lines survive other changes. */
export function createRequestCardsMemo(): (next: ThreadRequestCards | null) => ThreadRequestCards | null {
  let last: { readonly key: string; readonly cards: ThreadRequestCards | null } = { key: "null", cards: null };
  return (next) => {
    const key = JSON.stringify(next);
    if (key === last.key) return last.cards;
    last = { key, cards: next };
    return next;
  };
}

/**
 * Web's `command.permissionAtom(environmentId)`: the session grants every scope the command's RPC needs
 * (`clientRpcRequiredScopes`, kept on the command as `requiredScopes`).
 */
export function sessionAllowsCommand(
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  command: { readonly requiredScopes: (input?: unknown) => ReadonlyArray<AuthEnvironmentScope> },
): boolean {
  return command.requiredScopes().every((scope) => sessionHasScope(session, scope));
}
