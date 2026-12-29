/**
 * What the Providers page's sections share: the page context, the open provider and the row builders.
 * providers.ts lays the sections out in web's order; each section lives in its own module.
 */
import type {
  EnvironmentId,
  ManagedPolicySummary,
  ProjectId,
  ProviderInstanceConfig,
  ServerConfig,
  ServerProvider,
  ServerSettings,
  T3Providers,
} from "../../t3-bridge/index.ts";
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

/** The instance the detail shows, as web's `describeProviderInstance` reads it. */
export interface OpenProvider extends T3Providers.ProviderInstanceSettings.ProviderInstanceDescription {
  /** On in the scope the page shows, or in some of its checkouts. */
  readonly enabled: boolean;
  readonly live: ServerProvider | undefined;
}

export interface PageContext {
  readonly state: TuiAppState;
  readonly actions: TuiAppActions;
  readonly view: ProvidersPageView;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly summary: TuiEnvironmentSummary | undefined;
  /** The environment's config, with this client's pending setting writes. */
  readonly config: ServerConfig;
  readonly settings: ServerSettings;
  readonly providers: readonly ServerProvider[];
  readonly readOnly: boolean;
  readonly canWriteSettings: boolean;
  readonly managedPolicy: ManagedPolicySummary | undefined;
  /** The selected project's checkouts on this environment, or null without a selected project. */
  readonly projectIds: readonly ProjectId[] | null;
}

/** Saves the open instance, one write at a time on top of the one before. */
export function updateInstance(context: PageContext, open: OpenProvider, next: ProviderInstanceConfig) {
  return context.actions.providerInstances?.update(context.environmentId, open.row.instanceId, open.instance, next);
}
