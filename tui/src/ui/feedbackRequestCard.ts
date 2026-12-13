/**
 * Web's `FeedbackRequestCard.tsx` as feed rows. A request this thread can still answer is a card: what would be
 * sent (kind, subject, expected, happened, workaround, and the outline of the conversation), the "Include the
 * conversation" switch when the report has one, and Don't send / Send. A request that was answered, closed, or is
 * waiting in the original thread of a fork is one row ("Feedback for the T3 team · Sent") that opens to the report.
 */
import type { Line } from "tui";
import { truncate, widthOf, wrap } from "tui";

import type { FeedbackCardView, FeedbackRequestItem } from "../state/feedbackRequests.ts";
import { T3Features } from "../t3-bridge/index.ts";
import { appendCardButtons, appendWrapped, type CardButton, type RequestCardInput } from "./requestCardRows.ts";
import type { ThreadFeedAction, ThreadFeedActionRow } from "./threadFeed/types.ts";
import type { TuiAppActions } from "./types.ts";

type FeedbackAction = Extract<ThreadFeedAction, { readonly kind: "feedback-request" }>;

const { feedbackCardPreview, feedbackConversationHint, feedbackPreviewFields, feedbackRequestDisplay, feedbackTraceLines, feedbackTraceSummary } =
  T3Features.FeedbackRequest;

const TITLE = "Feedback for the T3 team";
const INDENT = 4;

function appendPreview(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: RequestCardInput,
  itemId: string,
  preview: FeedbackRequestItem["preview"],
  indent: number,
): void {
  const { styles, columns } = input;
  const fields = feedbackPreviewFields(preview);
  const labelWidth = Math.max(0, ...fields.map((field) => widthOf(field.label))) + 2;
  for (const field of fields) {
    const valueColumns = Math.max(8, columns - indent - labelWidth);
    const rows = wrapValue(field.value, valueColumns);
    rows.forEach((row, index) => {
      out.push([
        { text: " ".repeat(indent), style: 0 },
        { text: (index === 0 ? field.label : "").padEnd(labelWidth), style: styles.muted },
        { text: row, style: styles.text },
      ]);
    });
  }
  if (preview.trace === null) return;
  const disclosureId = `feedback-trace:${itemId}`;
  const open = input.projection.expansion.expandedDisclosureIds.has(disclosureId);
  const start = out.length;
  out.push([
    { text: `${" ".repeat(indent)}${open ? "▾" : "▸"} `, style: styles.accent },
    { text: truncate(feedbackTraceSummary(preview.trace), Math.max(4, columns - indent - 2)), style: styles.muted },
  ]);
  actions.push({ action: { kind: "toggle-disclosure", disclosureId }, start, rows: 1 });
  if (!open) return;
  for (const entry of feedbackTraceLines(preview.trace)) {
    out.push([{ text: " ".repeat(indent + 2), style: 0 }, { text: truncate(entry.line, Math.max(4, columns - indent - 2)), style: styles.muted }]);
    if (entry.text !== undefined) {
      for (const row of wrapValue(entry.text, Math.max(8, columns - indent - 2))) {
        out.push([{ text: " ".repeat(indent + 2), style: 0 }, { text: row, style: styles.text }]);
      }
    }
  }
}

/** One value's rows; `wrap` also breaks a long unbroken string (a path, a URL), as web's `wrap-anywhere` does. */
function wrapValue(value: string, columns: number): string[] {
  const rows = wrap(value, columns);
  return rows.length === 0 ? [""] : rows;
}

function appendAnswered(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: RequestCardInput,
  item: FeedbackRequestItem,
  display: Exclude<ReturnType<typeof feedbackRequestDisplay>, { readonly kind: "pending" }>,
): void {
  const { styles } = input;
  const disclosureId = `feedback:${item.id}`;
  const open = input.projection.expansion.expandedDisclosureIds.has(disclosureId);
  const icon = display.kind === "pending-elsewhere" ? "⊘" : display.outcome === "sent" ? "✓" : "−";
  const start = out.length;
  out.push([
    { text: `  ${open ? "▾" : "▸"} `, style: styles.accent },
    { text: `${icon} `, style: display.kind === "answered" && display.outcome === "sent" ? styles.status.settled : styles.muted },
    { text: truncate(`${TITLE} · ${display.label}`, Math.max(4, input.columns - 8)), style: styles.toolTitle },
  ]);
  actions.push({ action: { kind: "toggle-disclosure", disclosureId }, start, rows: 1 });
  if (open) appendPreview(out, actions, input, item.id, item.preview, INDENT);
  out.push([]);
}

function appendPending(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: RequestCardInput,
  item: FeedbackRequestItem,
  card: FeedbackCardView,
): void {
  const { styles, columns } = input;
  const disabled = card.submitting || !card.canAnswer;
  const target = (op: FeedbackAction["op"]): FeedbackAction | null =>
    disabled ? null : { kind: "feedback-request", op, environmentId: input.state.requestCards?.environmentId ?? "", threadId: item.threadId, itemId: item.id };

  out.push([
    { text: "  ✉ ", style: styles.accent },
    { text: "Send this report to the T3 team?", style: styles.toolTitle },
  ]);
  appendWrapped(out, "This is everything that leaves your machine. Nothing is sent unless you press Send.", columns, styles.muted, INDENT);
  if (item.conversationTrace !== undefined) {
    appendCardButtons(out, actions, styles, INDENT, [{ label: `[${card.includeConversation ? "x" : " "}] Include the conversation`, action: target("toggle-conversation") }]);
    appendWrapped(out, feedbackConversationHint(item.conversationTrace), columns, styles.muted, INDENT + 4);
  }
  appendPreview(out, actions, input, item.id, feedbackCardPreview(item, card.includeConversation), INDENT);
  if (card.error !== null) appendWrapped(out, card.error, columns, styles.status.error, INDENT);
  else if (!card.canAnswer) appendWrapped(out, "Only someone who can run agents on this machine can send or decline it.", columns, styles.muted, INDENT);
  const buttons: CardButton[] = [
    { label: "[Don't send]", action: target("decline") },
    { label: "[Send]", action: target("send") },
  ];
  appendCardButtons(out, actions, styles, INDENT, buttons);
  out.push([]);
}

/** Draws a `feedback_request` item; false when the item is anything else. */
export function appendFeedbackRequestCard(
  out: Line[],
  actions: ThreadFeedActionRow[],
  input: RequestCardInput,
  projected: { readonly visibility: "local" | "inherited" | "synthetic"; readonly item: { readonly type: string } },
): boolean {
  if (projected.item.type !== "feedback_request") return false;
  const item = projected.item as FeedbackRequestItem;
  const display = feedbackRequestDisplay(item, projected.visibility);
  const card = input.state.requestCards?.feedback[item.id];
  if (display.kind === "pending" && card !== undefined) appendPending(out, actions, input, item, card);
  else appendAnswered(out, actions, input, item, display.kind === "pending" ? { kind: "pending-elsewhere", label: "Waiting in the original thread" } : display);
  return true;
}

/** Runs a feedback card button. */
export function runFeedbackRequestAction(
  action: FeedbackAction,
  feedback: TuiAppActions["feedbackRequest"],
): void {
  if (feedback === undefined) return;
  if (action.op === "toggle-conversation") feedback.toggleConversation(action.itemId);
  else void feedback.answer({ environmentId: action.environmentId, threadId: action.threadId, itemId: action.itemId }, action.op);
}
