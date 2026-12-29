/**
 * Web's `McpSignInCard.tsx` and `McpSignInAction.tsx` as feed rows, for the notice that an MCP server needs a
 * sign-in. A notice an agent raised after adding a server for the user is a card ("Sign in to <server>" with
 * the server's address and Sign in) that settles into one quiet row once signed in; any other notice stays its
 * row and gains Sign in with Turn off or Don't ask again, or "Signed in" or "Turned off".
 */
import type { Line } from "tui";
import { truncate } from "tui";

import type { McpNoticeView, McpSignInTarget } from "../state/mcpSignIn.ts";
import { appendCardButtons, appendWrapped, type CardButton, type RequestCardInput } from "./requestCardRows.ts";
import type { ThreadFeedAction, ThreadFeedActionRow } from "./threadFeed/types.ts";
import type { TuiAppActions } from "./types.ts";

type McpAction = Extract<ThreadFeedAction, { readonly kind: "mcp-sign-in" }>;

type Projected = { readonly item: { readonly type: string; readonly id?: string } };

function noticeFor(input: RequestCardInput, projected: Projected): McpNoticeView | undefined {
  const id = projected.item.id;
  return projected.item.type === "system_notice" && id !== undefined ? input.state.requestCards?.mcp[id] : undefined;
}

const targetOf = (notice: McpNoticeView): McpSignInTarget => ({
  environmentId: notice.environmentId,
  threadId: notice.threadId,
  providerThreadId: notice.providerThreadId,
  server: notice.server,
});

/** Draws a requested sign-in notice as its card; false for any other item, which draws as its row. */
export function appendMcpSignInCard(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: RequestCardInput,
  projected: Projected,
): boolean {
  const notice = noticeFor(input, projected);
  if (notice === undefined || !notice.requested) return false;
  const { styles, columns } = input;
  if (notice.signedIn || !notice.allowed) {
    out.push([
      { text: "  ◇ ", style: styles.muted },
      { text: truncate(notice.signedIn ? `Signed in to ${notice.server}` : `${notice.server} needs a sign-in in T3 Code`, Math.max(4, columns - 6)), style: styles.muted },
      ...(notice.signedIn ? [{ text: " ✓", style: styles.status.settled }] : []),
    ]);
    out.push([]);
    return true;
  }
  out.push([
    { text: "  ◇ ", style: styles.accent },
    { text: truncate(`Sign in to ${notice.server}`, Math.max(4, columns - 6)), style: styles.toolTitle },
  ]);
  if (notice.summary !== undefined) out.push([{ text: "    ", style: 0 }, { text: truncate(notice.summary, Math.max(4, columns - 6)), style: styles.muted }]);
  appendWrapped(out, "The agent needs this sign-in to use the server. You'll finish it in your browser.", columns, styles.muted, 4);
  appendCardButtons(out, actions, styles, 4, [{ label: "[Sign in]", action: { kind: "mcp-sign-in", op: "begin", target: targetOf(notice) } }]);
  out.push([]);
  return true;
}

/** The buttons under a notice's own row: Sign in with Turn off or Don't ask again. Nothing without the scope. */
export function appendMcpSignInAction(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: RequestCardInput,
  projected: Projected,
): void {
  const notice = noticeFor(input, projected);
  if (notice === undefined || notice.requested || !notice.allowed) return;
  const { styles } = input;
  if (notice.signedIn) {
    out.push([{ text: "    Signed in", style: styles.status.settled }]);
    return;
  }
  if (notice.turnedOff) {
    out.push([{ text: "    Turned off", style: styles.muted }]);
    return;
  }
  const buttons: CardButton[] = [{ label: "[Sign in]", action: { kind: "mcp-sign-in", op: "begin", target: targetOf(notice) } }];
  if (notice.canTurnOff) buttons.push({ label: "[Turn off]", action: { kind: "mcp-sign-in", op: "turn-off", target: targetOf(notice) } });
  if (notice.dismissible) buttons.push({ label: "[Don't ask again]", action: { kind: "mcp-sign-in", op: "dismiss", target: targetOf(notice) } });
  appendCardButtons(out, actions, styles, 4, buttons);
}

/** Runs a sign-in card or notice button. */
export function runMcpSignInAction(action: McpAction, mcp: TuiAppActions["mcpSignIn"]): void {
  if (mcp === undefined) return;
  if (action.op === "begin") void mcp.begin(action.target);
  else if (action.op === "turn-off") void mcp.turnOff({ environmentId: action.target.environmentId, server: action.target.server });
  else void mcp.dismiss({ environmentId: action.target.environmentId, server: action.target.server });
}
