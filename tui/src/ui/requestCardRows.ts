/** Rows the agent-request cards of the thread feed share: wrapped text and a row of `[Button]` targets. */
import { type Line, widthOf, wrap } from "tui";

import type { TuiAppState } from "./types.ts";
import type { T3Styles } from "./theme.ts";
import type { ThreadFeedAction, ThreadFeedActionRow } from "./threadFeed/types.ts";

/** What a card reads from the feed it is drawn in. */
export interface RequestCardInput {
  readonly state: TuiAppState;
  readonly styles: T3Styles;
  readonly columns: number;
  readonly projection: { readonly expansion: { readonly expandedDisclosureIds: ReadonlySet<string> } };
}

/** A button; one with no action is drawn dim and does nothing (web's disabled button). */
export interface CardButton {
  readonly label: string;
  readonly action: ThreadFeedAction | null;
}

export function appendWrapped(out: Line[], text: string, columns: number, style: number, indent: number): void {
  for (const row of wrap(text, Math.max(1, columns - indent))) out.push([{ text: " ".repeat(indent), style: 0 }, { text: row, style }]);
}

/** One row of buttons, each recording its own column range as a feed action. */
export function appendCardButtons(
  out: Line[],
  actions: ThreadFeedActionRow[],
  styles: T3Styles,
  indent: number,
  buttons: readonly CardButton[],
): void {
  if (buttons.length === 0) return;
  const rowIndex = out.length;
  const parts: Line = [{ text: " ".repeat(indent), style: 0 }];
  let column = indent;
  for (const button of buttons) {
    if (column > indent) {
      parts.push({ text: "  ", style: 0 });
      column += 2;
    }
    const width = widthOf(button.label);
    parts.push({ text: button.label, style: button.action === null ? styles.subtle : styles.accent });
    if (button.action !== null) actions.push({ action: button.action, start: rowIndex, rows: 1, column, columns: width });
    column += width;
  }
  out.push(parts);
}
