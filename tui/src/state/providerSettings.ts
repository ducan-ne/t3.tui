/**
 * The logic of web's Providers page (apps/web/src/components/settings/ProviderSettingsPanel.tsx and
 * ProviderSettingsPanel.logic.ts, ProviderInstanceCard.tsx, modelSelection.ts) for the TUI. Web-only
 * modules cannot be imported here; differential tests compare these functions with the web ones.
 */
import type { AsyncResult } from "effect/reactivity";

import {
  AuthProvidersManageScope,
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  T3Features,
  type AuthSessionState,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderInstanceConfig,
  type ServerProvider,
  type ServerSettings,
  type T3Connection,
} from "../t3-bridge/index.ts";
import { sessionHasScope } from "./settingsWrites.ts";

/** The name web's confirms and titles use: the display name, else the driver's label, else the driver. */
export function providerInstanceName(instance: Pick<ProviderInstanceConfig, "displayName" | "driver">): string {
  return (
    instance.displayName?.trim() ||
    T3Features.ProviderClients.providerClients.get(instance.driver)?.label ||
    String(instance.driver)
  );
}

export type ProviderEnvironmentAccess =
  | { readonly kind: "editable" }
  | { readonly kind: "loading"; readonly reason: "config" | "permissions" }
  | { readonly kind: "read-only" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "error" };

export type ProviderOperateAccess = "granted" | "denied" | "pending";

/** Web's `resolveRemoteOperateAccess` over the environment's session state: may it manage providers? */
export function resolveProviderOperateAccess(
  session: AsyncResult.AsyncResult<AuthSessionState, unknown>,
): ProviderOperateAccess {
  if (session._tag === "Failure") return "denied";
  if (session._tag === "Initial") return session.waiting ? "pending" : "denied";
  return sessionHasScope(session, AuthProvidersManageScope) ? "granted" : "denied";
}

/** Web's `classifyProviderEnvironmentAccess`: whether the page can show, and edit, the environment's providers. */
export function classifyProviderEnvironmentAccess(input: {
  readonly connectionPhase: T3Connection.EnvironmentConnectionPhase;
  readonly hasServerConfig: boolean;
  readonly operateAccess: ProviderOperateAccess;
}): ProviderEnvironmentAccess {
  if (input.connectionPhase === "error") return { kind: "error" };
  if (input.connectionPhase !== "connected") return { kind: "unavailable" };
  if (!input.hasServerConfig) return { kind: "loading", reason: "config" };
  if (input.operateAccess === "pending") return { kind: "loading", reason: "permissions" };
  if (input.operateAccess === "denied") return { kind: "read-only" };
  return { kind: "editable" };
}

/** A manual refresh's time, kept while the server's newest check is the one it produced (web `providerManualRefreshStampAtom`). */
export interface ProviderRefreshStamp {
  readonly refreshedAt: string;
  readonly serverCheckedAt: string | null;
}

export function latestProviderCheckedAt(providers: readonly Pick<ServerProvider, "checkedAt">[]): string | null {
  if (providers.length === 0) return null;
  return providers.reduce(
    (latest, provider) => (provider.checkedAt > latest ? provider.checkedAt : latest),
    providers[0]!.checkedAt,
  );
}

/** Web's `createProviderLastCheckedAtAtom`: the newest server check, or the manual refresh that confirmed it. */
export function providerLastCheckedAt(
  providers: readonly Pick<ServerProvider, "checkedAt">[],
  stamp: ProviderRefreshStamp | null,
): string | null {
  const serverCheckedAt = latestProviderCheckedAt(providers);
  if (serverCheckedAt === null) return null;
  return stamp !== null && stamp.serverCheckedAt === serverCheckedAt && stamp.refreshedAt > serverCheckedAt
    ? stamp.refreshedAt
    : serverCheckedAt;
}

/** Older servers save an instance without the fields their schema lacks (e.g. `usageAccess`). */
export function providerInstanceFieldsDropped(
  sent: ProviderInstanceConfig,
  saved: ProviderInstanceConfig | undefined,
): boolean {
  if (saved === undefined) return false;
  return Object.entries(sent).some(
    ([key, value]) => key !== "config" && value !== undefined && saved[key as keyof ProviderInstanceConfig] === undefined,
  );
}

/** Each project's override entry with the instance's `enabled` set, or cleared when `value` is undefined. */
export function buildProviderInstanceOverridePatch(
  settings: Pick<ServerSettings, "projectSettingsOverrides">,
  projectIds: readonly ProjectId[],
  instanceId: ProviderInstanceId,
  value: boolean | undefined,
): Record<ProjectId, ProjectSettingsOverrides | null> {
  const patch: Record<ProjectId, ProjectSettingsOverrides | null> = {};
  for (const projectId of projectIds) {
    const current = settings.projectSettingsOverrides[projectId];
    const instances = { ...current?.providerInstances };
    const instance = { ...instances[instanceId] };
    if (value === undefined) delete instance.enabled;
    else instance.enabled = value;
    if (Object.keys(instance).length > 0) instances[instanceId] = instance;
    else delete instances[instanceId];
    const { providerInstances: _omit, ...rest } = current ?? {};
    patch[projectId] =
      Object.keys(rest).length === 0 && Object.keys(instances).length === 0 ? null : { ...rest, providerInstances: instances };
  }
  return patch;
}

const DEFAULT_TEXT_GENERATION_INSTANCE_ID = ProviderInstanceId.make("codex");

/**
 * The instance web's `resolveAppModelSelectionState` picks for generated text: the selected one when
 * it is enabled and available, else the first such instance that supports text generation.
 */
export function textGenerationInstanceId(
  settings: Pick<ServerSettings, "textGenerationModelSelection">,
  providers: readonly ServerProvider[],
): ProviderInstanceId | null {
  const selected = settings.textGenerationModelSelection?.instanceId ?? DEFAULT_TEXT_GENERATION_INSTANCE_ID;
  const usable = providers.filter(
    (provider) => provider.supportsTextGeneration !== false && provider.enabled && provider.availability !== "unavailable",
  );
  return (usable.find((provider) => provider.instanceId === selected) ?? usable[0])?.instanceId ?? null;
}

/** One entry of the Providers page's instance list. */
export interface ProviderInstanceListRow {
  readonly instanceId: ProviderInstanceId;
  /** Undefined for a default slot the user never configured. */
  readonly explicitInstance: ProviderInstanceConfig | undefined;
  readonly driver: ProviderDriverKind;
  readonly isDefault: boolean;
  /** A default slot with a stored instance, which can be reset. */
  readonly isDirty: boolean;
}

/**
 * Web's instance list: per client driver in catalog order, its default slot (when shown) and then
 * its other instances, followed by instances of drivers this client does not know.
 */
export function providerInstanceListRows(
  settings: Pick<ServerSettings, "providerInstances">,
  providers: readonly Pick<ServerProvider, "instanceId">[],
  targetInstanceId?: ProviderInstanceId,
): ProviderInstanceListRow[] {
  const cursor = ProviderDriverKind.make("cursor");
  const definitions = T3Features.ProviderClients.providerClients.definitions.filter(
    (definition) =>
      definition.driverKind !== cursor ||
      providers.some((provider) => provider.instanceId === defaultInstanceIdForDriver(cursor)),
  );
  const instancesByDriver = new Map<ProviderDriverKind, [ProviderInstanceId, ProviderInstanceConfig][]>();
  for (const [id, instance] of Object.entries(settings.providerInstances ?? {})) {
    const list = instancesByDriver.get(instance.driver) ?? [];
    list.push([id as ProviderInstanceId, instance]);
    instancesByDriver.set(instance.driver, list);
  }
  const rows: ProviderInstanceListRow[] = [];
  const known = new Set<ProviderDriverKind>(definitions.map((definition) => definition.driverKind));
  for (const definition of definitions) {
    const driver = definition.driverKind;
    const defaultInstanceId = defaultInstanceIdForDriver(driver);
    const explicitInstance = settings.providerInstances?.[defaultInstanceId];
    // An instance of another driver can own this id; it is listed under its own driver.
    const slotTakenByOtherDriver = explicitInstance !== undefined && explicitInstance.driver !== driver;
    const isDirty = explicitInstance !== undefined;
    const hasDefaultSlot = definition.hasDefaultInstance !== false || explicitInstance !== undefined;
    if (
      hasDefaultSlot &&
      !slotTakenByOtherDriver &&
      (driver === "codex" ||
        driver === "claudeAgent" ||
        isDirty ||
        resolveProviderInstanceEnabled(explicitInstance ?? { driver }) ||
        defaultInstanceId === targetInstanceId)
    ) {
      rows.push({ instanceId: defaultInstanceId, explicitInstance, driver, isDefault: true, isDirty });
    }
    for (const [id, instance] of instancesByDriver.get(driver) ?? []) {
      if (id === defaultInstanceId) continue;
      rows.push({ instanceId: id, explicitInstance: instance, driver: instance.driver, isDefault: false, isDirty: false });
    }
  }
  for (const [driver, list] of instancesByDriver) {
    if (known.has(driver)) continue;
    for (const [id, instance] of list) {
      rows.push({ instanceId: id, explicitInstance: instance, driver: instance.driver, isDefault: false, isDirty: false });
    }
  }
  return rows;
}
