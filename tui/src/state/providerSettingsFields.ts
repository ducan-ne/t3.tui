/**
 * The provider config form's logic, UI-agnostic: what apps/web/src/components/settings/ProviderSettingsForm.tsx
 * derives from a driver's `settingsSchema` and how each control writes back into an instance's `config`.
 * - `deriveProviderSettingsFields`        the field descriptors (text, textarea, select, switch, secret, password)
 * - `readProviderConfig*`, `readSelectValue`, `readSecretState`   how each control reads the config
 * - `nextProviderConfigWithFieldValue`    the config a control's `onChange` produces for an edit, clear or secret
 * - `commitTextField`, `nextConfigForSelect`   the text input's and the select's own rules around it
 * - `configuredCommandArgs`, `withCommandArguments`   the local ACP `commandArgs` list rows
 * - `managedInstanceLocks`                web's state/managedPolicy.ts, what an administrator pins on a driver
 * - `publishEnvironmentRows`              ProviderEnvironmentSection's rule for turning variable rows into `environment`
 *
 * The Add provider wizard and the editor's Runtime section both render these descriptors. Field text is
 * shown as authored: the TUI has no translation catalog.
 */
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  acceptsSecretReference,
  isSecretReference,
  isSecretSetting,
  T3Features,
  type ManagedPolicySummary,
  type ProviderDriverKind,
  type ProviderInstanceEnvironmentVariable,
  type ProviderSettingsFormAnnotation,
  type ProviderSettingsFormControl,
  type ProviderSettingsFormOption,
  type ProviderSettingsFormSchemaAnnotation,
  type SecretReference,
} from "../t3-bridge/index.ts";

type ProviderClientDefinition = (typeof T3Features.ProviderClients.providerClients.definitions)[number];
type FieldSchema = ProviderClientDefinition["settingsSchema"]["fields"][string];

export type SettingsFormDefinition = Pick<ProviderClientDefinition, "settingsSchema"> & {
  readonly driverKind?: ProviderClientDefinition["driverKind"];
};

export interface ProviderSettingsFieldModel {
  readonly key: string;
  readonly control: ProviderSettingsFormControl;
  readonly label: string;
  readonly description?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly clearWhenEmpty: "omit" | "persist";
  /** Kept in the server's secret store: a saved value arrives as `SECRET_REDACTED` and never shows. */
  readonly secret?: boolean | undefined;
  /** Typed `SettingsSecretValue`: may name a secret provider reference instead of a value. */
  readonly acceptsSecretReference?: boolean | undefined;
  readonly defaultBooleanValue?: boolean | undefined;
  /** Whether the field's schema decodes a typed string; one it rejects is never stored. */
  readonly accepts?: ((value: string) => boolean) | undefined;
  readonly options?: ReadonlyArray<ProviderSettingsFormOption> | undefined;
}

function titleizeFieldKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .replace(/^./, (char) => char.toUpperCase());
}

function readFieldAnnotations(fieldSchema: FieldSchema) {
  return Schema.resolveAnnotationsKey(fieldSchema) ?? Schema.resolveAnnotations(fieldSchema);
}

function readFieldAnnotationString(fieldSchema: FieldSchema, key: "title" | "description"): string | undefined {
  const value = readFieldAnnotations(fieldSchema)?.[key];
  return typeof value === "string" ? value : undefined;
}

function readProviderSettingsFormAnnotation(fieldSchema: FieldSchema): ProviderSettingsFormAnnotation {
  return readFieldAnnotations(fieldSchema)?.providerSettingsForm ?? {};
}

function readProviderSettingsFormSchemaAnnotation(definition: SettingsFormDefinition): ProviderSettingsFormSchemaAnnotation {
  return Schema.resolveAnnotations(definition.settingsSchema)?.providerSettingsFormSchema ?? {};
}

function readFieldBooleanDefault(fieldSchema: FieldSchema): boolean | undefined {
  const decoded = Schema.decodeUnknownOption(fieldSchema as Schema.Decoder<unknown>)(undefined);
  return Option.isSome(decoded) && typeof decoded.value === "boolean" ? decoded.value : undefined;
}

function fieldAcceptsString(fieldSchema: FieldSchema): (value: string) => boolean {
  const decode = Schema.decodeUnknownOption(fieldSchema as Schema.Decoder<unknown>);
  return (value) => Option.isSome(decode(value));
}

export function readProviderConfigString(config: unknown, key: string): string {
  if (config === null || typeof config !== "object") return "";
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

export function readProviderConfigBoolean(config: unknown, key: string, defaultValue = false): boolean {
  if (config === null || typeof config !== "object") return defaultValue;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "boolean" ? value : defaultValue;
}

/** An unset select shows, and acts as, its first option. */
export function readSelectValue(
  config: unknown,
  key: string,
  options: ReadonlyArray<ProviderSettingsFormOption> | undefined,
): string {
  return readProviderConfigString(config, key) || (options?.[0]?.value ?? "");
}

function hasConfiguredValue(config: unknown, key: string): boolean {
  if (config === null || typeof config !== "object") return false;
  const value = (config as Record<string, unknown>)[key];
  return value !== undefined && value !== "";
}

/** A local ACP instance runs an installed executable: its form shows the source and the executable only. */
export function isLocalAcpConfig(definition: Pick<SettingsFormDefinition, "driverKind">, config: unknown): boolean {
  return definition.driverKind === "acpRegistry" && readProviderConfigString(config, "source") === "local";
}

/**
 * Without a `value`, lists every field. With one, a `visibleWhen` field is hidden only while empty:
 * a leftover value still reaches the server, so it stays visible and clearable.
 */
export function deriveProviderSettingsFields(
  definition: SettingsFormDefinition,
  value?: unknown,
): ReadonlyArray<ProviderSettingsFieldModel> {
  const isLocalAcp = isLocalAcpConfig(definition, value);
  const orderedKeys = new Map(
    (readProviderSettingsFormSchemaAnnotation(definition).order ?? []).map((key, index) => [key, index] as const),
  );
  const orderFallbackOffset = orderedKeys.size;

  return Object.keys(definition.settingsSchema.fields)
    .map((key, index) => ({ key, index }))
    .toSorted(
      (left, right) =>
        (orderedKeys.get(left.key) ?? orderFallbackOffset + left.index) -
        (orderedKeys.get(right.key) ?? orderFallbackOffset + right.index),
    )
    .flatMap(({ key }) => {
      const fieldSchema = definition.settingsSchema.fields[key]!;
      const formAnnotation = readProviderSettingsFormAnnotation(fieldSchema);
      if (formAnnotation.hidden) return [];
      const visibleWhen = formAnnotation.visibleWhen;
      const controller = visibleWhen === undefined ? undefined : definition.settingsSchema.fields[visibleWhen.field];
      if (
        visibleWhen !== undefined &&
        value !== undefined &&
        !hasConfiguredValue(value, key) &&
        !visibleWhen.values.includes(
          readSelectValue(value, visibleWhen.field, controller && readProviderSettingsFormAnnotation(controller).options),
        )
      ) {
        return [];
      }
      if (isLocalAcp && key !== "source" && key !== "commandPath") return [];

      const localExecutable = isLocalAcp && key === "commandPath";
      const annotatedTitle = readFieldAnnotationString(fieldSchema, "title");
      const annotatedDescription = readFieldAnnotationString(fieldSchema, "description");
      return [
        {
          key,
          control: formAnnotation.control ?? "text",
          label: localExecutable ? "Executable" : (annotatedTitle ?? titleizeFieldKey(key)),
          ...(localExecutable
            ? { description: "Executable name or path on this environment." }
            : annotatedDescription !== undefined
              ? { description: annotatedDescription }
              : {}),
          ...(localExecutable
            ? { placeholder: "e.g. dsh" }
            : formAnnotation.placeholder !== undefined
              ? { placeholder: formAnnotation.placeholder }
              : {}),
          clearWhenEmpty: formAnnotation.clearWhenEmpty ?? "omit",
          ...(isSecretSetting(fieldSchema) ? { secret: true } : {}),
          ...(acceptsSecretReference(fieldSchema) ? { acceptsSecretReference: true } : {}),
          ...(formAnnotation.control === "switch" ? { defaultBooleanValue: readFieldBooleanDefault(fieldSchema) } : {}),
          accepts: fieldAcceptsString(fieldSchema),
          ...(formAnnotation.control === "select" && formAnnotation.options
            ? { options: formAnnotation.options.map((option) => ({ ...option })) }
            : {}),
        } satisfies ProviderSettingsFieldModel,
      ];
    });
}

/** The config an edit of `field` produces; `undefined` when it leaves the config empty. */
export function nextProviderConfigWithFieldValue(
  config: unknown,
  field: ProviderSettingsFieldModel,
  value: string | boolean | SecretReference,
): Record<string, unknown> | undefined {
  const base: Record<string, unknown> =
    config !== null && typeof config === "object" ? { ...(config as Record<string, unknown>) } : {};

  if (typeof value === "object") {
    base[field.key] = value;
    return base;
  }

  if (typeof value === "boolean") {
    const emptyBooleanValue = field.defaultBooleanValue ?? false;
    if (field.clearWhenEmpty === "omit" && value === emptyBooleanValue) {
      delete base[field.key];
    } else {
      base[field.key] = value;
    }
    return Object.keys(base).length > 0 ? base : undefined;
  }

  const trimmed = value.trim();
  if (field.clearWhenEmpty === "omit" && trimmed.length === 0) {
    delete base[field.key];
  } else if (field.accepts?.(value) !== false) {
    base[field.key] = value;
  }
  return Object.keys(base).length > 0 ? base : undefined;
}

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

export interface SecretFieldState {
  /** The reference a `SettingsSecretValue` field names instead of a value. */
  readonly reference: SecretReference | undefined;
  /** Something is saved: a reference, or a value the server keeps (never shown). */
  readonly configured: boolean;
}

/** SecretSettingsControl: whether a secret field holds a reference or a stored value. */
export function readSecretState(config: unknown, field: ProviderSettingsFieldModel): SecretFieldState {
  const saved =
    config !== null && typeof config === "object" ? (config as Record<string, unknown>)[field.key] : undefined;
  const reference = isSecretReference(saved) ? saved : undefined;
  return { reference, configured: reference !== undefined || (typeof saved === "string" && saved.length > 0) };
}

/** The clear button of a configured secret field writes an empty string, which drops the key. */
export function clearSecretField(config: unknown, field: ProviderSettingsFieldModel): Record<string, unknown> | undefined {
  return nextProviderConfigWithFieldValue(config, field, "");
}

/** Local ACP `commandArgs`: the configured strings, in launch order. */
export function configuredCommandArgs(config: unknown): readonly string[] {
  const configured = config !== null && typeof config === "object" ? (config as Record<string, unknown>).commandArgs : undefined;
  return Array.isArray(configured) ? configured.filter((argument): argument is string => typeof argument === "string") : [];
}

/** ProviderCommandArguments' `updateArguments`: every row change writes the whole list. */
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

export interface ManagedInstanceLocks {
  /** Keys inside the instance's `config` users cannot change. */
  readonly configKeys: ReadonlySet<string>;
  /** Environment variables users cannot edit, rename, or remove. */
  readonly environmentNames: ReadonlySet<string>;
  /** Under a runtime-mode ceiling every variable is the administrator's, not only named ones. */
  readonly wholeEnvironment: boolean;
  readonly reason: string;
}

/** What the policy pins on instances of `driver`, or undefined when nothing is (state/managedPolicy.ts). */
export function managedInstanceLocks(
  policy: ManagedPolicySummary | undefined,
  driver: ProviderDriverKind,
): ManagedInstanceLocks | undefined {
  const paths = policy?.limits?.providers?.lockedInstanceFields?.[driver];
  if (policy === undefined || paths === undefined || paths.length === 0) return undefined;
  const fieldsUnder = (prefix: string) =>
    new Set(paths.flatMap((path) => (path.startsWith(prefix) ? [path.slice(prefix.length)] : [])));
  return {
    configKeys: fieldsUnder("config."),
    environmentNames: fieldsUnder("environment."),
    wholeEnvironment: paths.includes("environment"),
    reason: `Managed by ${policy.organization}.`,
  };
}

const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** A row of the variables list; a new one is sensitive until marked plain, as web's Add variable makes it. */
export interface EnvironmentDraftRow {
  readonly name: string;
  readonly value: ProviderInstanceEnvironmentVariable["value"];
  readonly sensitive: boolean;
  readonly valueRedacted?: boolean;
}

export const newEnvironmentDraftRow = (): EnvironmentDraftRow => ({ name: "", value: "", sensitive: true });

// A blank row is skipped; any other row with a bad name, or a saved secret with no name, holds back every edit.
function environmentRowBlocksPublish(row: EnvironmentDraftRow): boolean {
  const name = row.name.trim();
  if (ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) return false;
  return name.length > 0 || row.value !== "" || row.sensitive !== true || row.valueRedacted === true;
}

/**
 * ProviderEnvironmentSection's `publishRows`: the `environment` the rows describe, or `null` while a row
 * blocks publishing (the rows stay in the draft, the instance keeps its last published variables).
 */
export function publishEnvironmentRows(
  rows: readonly EnvironmentDraftRow[],
): readonly ProviderInstanceEnvironmentVariable[] | null {
  const published: ProviderInstanceEnvironmentVariable[] = [];
  for (const row of rows) {
    if (environmentRowBlocksPublish(row)) return null;
    const name = row.name.trim();
    if (!ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) continue;
    published.push({ ...row, name });
  }
  return published;
}
