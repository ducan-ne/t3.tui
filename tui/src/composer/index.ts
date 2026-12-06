import { detectComposerTrigger } from "./logic.ts";

export * from "./mentions.ts";
export * from "./logic.ts";
export * from "./undo.ts";
export * from "./keybindings.ts";
export * from "./draftStore.ts";
export * from "./promptHistory.ts";
export * from "./stashStore.ts";
export * from "./controlsBar.ts";
export * from "./composer.ts";
export type {
  T3ComposerAutocompleteInput,
  T3ComposerAutocompleteStatus,
  T3ComposerAutocompleteSuggestion,
  T3ComposerProps,
} from "./widget.ts";
export {
  T3Composer,
  activeTriggerAtCursor,
  buildProviderAutocompleteSuggestions,
  composerAutocompleteStatus,
} from "./T3Composer.ts";
export * from "./modelPicker.ts";

/** Compatibility export used by the scaffold smoke test and simple shell integration. */
export function detectBasicComposerTrigger(text: string, cursorOffset: number) {
  return detectComposerTrigger(text, cursorOffset);
}
