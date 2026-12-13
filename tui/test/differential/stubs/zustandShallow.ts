/** `session-logic.ts` imports `shallow` for a helper the branch toolbar logic never calls; zustand is not installed. */
export const shallow = (): boolean => {
  throw new Error("zustand shallow is stubbed");
};
