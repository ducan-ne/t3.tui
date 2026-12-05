import { T3Shared } from "../t3-bridge/index.ts";

export type ComposerTriggerKind = "path" | "pull-request" | "slash-command" | "skill";

export interface ComposerTrigger {
  readonly kind: ComposerTriggerKind;
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

/**
 * Lightweight placeholder trigger detector wired to @t3tools/shared/composerTrigger.
 * Expanded in Track 2 with full ported T3 composer logic, mention segments, undo grouping,
 * keybindings, and custom vercel-labs/tui composer primitive.
 */
export function detectBasicComposerTrigger(text: string, cursorOffset: number): ComposerTrigger | null {
  return T3Shared.ComposerTrigger.detectComposerTrigger(text, cursorOffset);
}
