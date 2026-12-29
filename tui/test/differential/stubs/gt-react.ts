// gt-react stub for differential tests: `msg` forms resolve to their source text.
type Template = TemplateStringsArray;
const render = (strings: Template, values: unknown[]) =>
  strings.reduce((text, part, index) => text + part + (index < values.length ? String(Object.values(values[index] as object)[0] ?? values[index]) : ""), "");
export function msg(first: unknown, ...values: unknown[]): string | ((strings: Template, ...rest: unknown[]) => string) {
  if (Array.isArray(first) && "raw" in first) return render(first as unknown as Template, values);
  if (typeof first === "string") return first;
  return (strings: Template, ...rest: unknown[]) => render(strings, rest);
}
/** A message already resolved to source text. */
export const mSource = (message: unknown): string => (typeof message === "string" ? message : JSON.stringify(message));
/** `part` templates render like `msg` ones. */
export const part = (strings: Template, ...values: unknown[]): string => render(strings, values);
/** Picks the `one` form for a count of 1, else `other`. */
export const plural = (value: { readonly count: number }, forms: { readonly one?: string; readonly other: string }): { readonly count: string } => ({
  count: value.count === 1 ? (forms.one ?? forms.other) : forms.other,
});
/** Web's message resolver hook: a message here is already its source text. */
export const useMessages = () => mSource;
/** Picks the form named by `value`, else `other`. */
export const select = (value: string, forms: Readonly<Record<string, string>>): string => forms[value] ?? forms.other ?? "";
/** Hooks and components web modules import beside the message helpers; inert here. */
export const useGT = () => (first: unknown) => mSource(first);
export const T = () => null;
export const GTProvider = () => null;
export const useLocale = () => "en";
export const getLocale = () => "en";
export const useDefaultLocale = () => "en";
export const useLocales = () => ["en"];
export const getMessages = async () => mSource;
