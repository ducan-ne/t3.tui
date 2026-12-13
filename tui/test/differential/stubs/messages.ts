// Web i18n stub for differential tests: messages resolve to their source text.
export type MessageResolver = (message: unknown) => string;
export const m: MessageResolver = (message) => (typeof message === "string" ? message : JSON.stringify(message));
/** Differential tests run in web's source language. */
export const getActiveLocale = (): string => "en";
