/**
 * What the Providers page's sections share: the page context, an instance's presentation and the row
 * builders. providers.ts lays the sections out in web's order (ProviderSettingsPanel.tsx,
 * ProviderInstanceCard.tsx); each section lives in its own module.
 */
import type {
  EnvironmentId,
  ManagedPolicySummary,
  ProjectId,
  ProviderInstanceConfig,
  ProviderInstanceEnvironmentVariable,
  ServerProvider,
  ServerSettings,
  T3Features,
} from "../../t3-bridge/index.ts";
import type { ProviderInstanceListRow } from "../../state/providerSettings.ts";
import type { ProviderStatusKey } from "../../state/providerStatus.ts";
import type { TuiAppActions, TuiAppState, TuiEnvironmentSummary } from "../types.ts";
import type { SettingRow } from "./catalog.ts";
import type { ProvidersPageView } from "./providers.ts";

export type RowInput = Omit<SettingRow, "category" | "kind"> & { readonly kind?: SettingRow["kind"] };

export function row(input: RowInput): SettingRow {
  return { category: "providers", kind: "action", ...input } as SettingRow;
}

export function section(id: string, label: string, description?: string): SettingRow {
  return row({ id: `providers:section:${id}`, kind: "section", label, ...(description === undefined ? {} : { description }) });
}

export function info(id: string, label: string, options: { readonly valueText?: string; readonly description?: string } = {}): SettingRow {
  return row({
    id: `providers:info:${id}`,
    kind: "info",
    label,
    ...options,
    searchTerms: [label, options.valueText ?? "", options.description ?? ""],
  });
}

/** What web's card derives from an instance and its live snapshot, shared by the list row and the editor. */
export interface InstancePresentation {
  readonly instance: ProviderInstanceConfig;
  readonly live: ServerProvider | undefined;
  readonly driverOption: ReturnType<typeof T3Features.ProviderClients.providerClients.get>;
  readonly enabled: boolean;
  readonly displayName: string;
  readonly accentColor: string | undefined;
  readonly statusKey: ProviderStatusKey;
  readonly headline: string;
  readonly inlineStatusDetail: string | null;
  readonly needsAttention: boolean;
  readonly versionLabel: string | null;
}

export interface PageContext {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly view: ProvidersPageView;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly summary: TuiEnvironmentSummary | undefined;
  readonly settings: ServerSettings;
  readonly providers: readonly ServerProvider[];
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  readonly projectIds: readonly ProjectId[];
  readonly showProjectOverride: boolean;
}

export type EnvironmentField = NonNullable<NonNullable<InstancePresentation["driverOption"]>["environmentFields"]>[number];

/** Web's `nextProviderEnvironmentWithFieldValue`: a trimmed value replaces the field's variable, an empty one drops it. */
export function nextEnvironmentWithFieldValue(
  environment: readonly ProviderInstanceEnvironmentVariable[] | undefined,
  field: Pick<EnvironmentField, "name" | "sensitive">,
  value: string,
): ProviderInstanceEnvironmentVariable[] {
  const trimmed = value.trim();
  const next: ProviderInstanceEnvironmentVariable[] = [];
  let found = false;
  for (const variable of environment ?? []) {
    if (variable.name !== field.name) {
      next.push(variable);
      continue;
    }
    found = true;
    if (trimmed.length > 0) next.push({ name: variable.name, value: trimmed, sensitive: field.sensitive ?? true });
  }
  if (!found && trimmed.length > 0) next.push({ name: field.name, value: trimmed, sensitive: field.sensitive ?? true });
  return next;
}

/** Web's `updateEnvironment`: unnamed variables are dropped, and an empty list leaves the key out. */
export function updateEnvironment(
  context: PageContext,
  listRow: ProviderInstanceListRow,
  instance: ProviderInstanceConfig,
  environment: readonly ProviderInstanceEnvironmentVariable[],
) {
  const cleaned = environment.filter((variable) => variable.name.trim().length > 0);
  const { environment: _omit, ...rest } = instance;
  return context.actions.providerInstances?.update(
    context.environmentId,
    listRow.instanceId,
    instance,
    (cleaned.length > 0 ? { ...rest, environment: cleaned } : rest) as ProviderInstanceConfig,
  );
}
