/**
 * Stands in for the React TraitsPicker, which web logic modules import for one helper. Only the
 * composer's reasoning step calls it; a differential test that reaches it must fail, not guess.
 */
export function getReasoningTraitStep(): never {
  throw new Error("TraitsPicker.getReasoningTraitStep is a React module helper, not available in differential tests");
}
