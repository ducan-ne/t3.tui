/**
 * The terminal's part of web's ProviderSettingsForm: what its own controls do around the shared field model
 * (a text row's commit, a select's clear-on-default, the local ACP command's argument rows).
 */
import { isSecretReference, type SecretReference } from "../t3-bridge/index.ts";
import { T3Providers } from "../t3-bridge/index.ts";

export type ProviderSettingsFieldModel = ReturnType<typeof T3Providers.ProviderSettingsForm.deriveProviderSettingsFields>[number];

const { nextProviderConfigWithFieldValue, configuredCommandArgs } = T3Providers.ProviderSettingsForm;

/** A select's change: choosing its first option, which an unset select shows anyway, clears the key. */
export function nextConfigForSelect(
  config: unknown,
  field: ProviderSettingsFieldModel,
  next: string,
): Record<string, unknown> | undefined {
  const fallback = field.options?.[0]?.value ?? "";
  return nextProviderConfigWithFieldValue(config, field, next === fallback ? "" : next);
}

export const REJECTED_FIELD_TEXT = "Enter a valid value. It was not saved.";

/**
 * A text field's commit. One its schema rejects is never stored and the field shows
 * `REJECTED_FIELD_TEXT` instead; clearing an omit-when-empty field is always accepted.
 */
export function commitTextField(
  config: unknown,
  field: ProviderSettingsFieldModel,
  next: string,
): { readonly rejected: false; readonly config: Record<string, unknown> | undefined } | { readonly rejected: true } {
  const clears = field.clearWhenEmpty === "omit" && next.trim().length === 0;
  if (!clears && field.accepts?.(next) === false) return { rejected: true };
  return { rejected: false, config: nextProviderConfigWithFieldValue(config, field, next) };
}

/** Whether a secret field names a secret reference, or has a value the server keeps (never shown). */
export function readSecretState(
  config: unknown,
  field: ProviderSettingsFieldModel,
): { readonly reference: SecretReference | undefined; readonly configured: boolean } {
  const saved =
    config !== null && typeof config === "object" ? (config as Record<string, unknown>)[field.key] : undefined;
  const reference = isSecretReference(saved) ? saved : undefined;
  return { reference, configured: reference !== undefined || (typeof saved === "string" && saved.length > 0) };
}

/** Local ACP `commandArgs`: every row change writes the whole list. */
export function withCommandArguments(config: unknown, args: readonly string[]): Record<string, unknown> {
  const base = config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};
  return { ...base, commandArgs: [...args] };
}

export const addCommandArgument = (config: unknown): Record<string, unknown> =>
  withCommandArguments(config, [...configuredCommandArgs(config), ""]);

export const editCommandArgument = (config: unknown, index: number, value: string): Record<string, unknown> =>
  withCommandArguments(
    config,
    configuredCommandArgs(config).map((argument, at) => (at === index ? value : argument)),
  );

export const removeCommandArgument = (config: unknown, index: number): Record<string, unknown> =>
  withCommandArguments(
    config,
    configuredCommandArgs(config).filter((_, at) => at !== index),
  );
