/**
 * Provider instance writes as web's Providers page makes them: `EnvironmentProviderSettings` in
 * apps/web/src/components/settings/ProviderSettingsPanel.tsx (update, enable, delete, reset, project
 * override), `AddProviderInstanceDialog` (create) and `AddCodexAccountDialog` (a ChatGPT account). Each
 * change is one `server.updateSettings` call to the environment the page shows: a
 * `providerInstanceMutation`, except the ChatGPT account, which web writes as a settings patch.
 */
import * as Cause from "effect/Cause";
import type { AsyncResult } from "effect/reactivity";

import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  defaultInstanceIdForDriver,
  resolveProviderInstanceEnabled,
  T3Shared,
  T3State,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type EnvironmentId,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
} from "../t3-bridge/index.ts";
import {
  buildProviderInstanceOverridePatch,
  latestProviderCheckedAt,
  providerInstanceFieldsDropped,
  textGenerationInstanceId,
  type ProviderRefreshStamp,
} from "./providerSettings.ts";
import { sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";
import {
  customModelsKey,
  pendingCustomModelSaves,
  settleCustomModelSave,
  type CustomModelDefinition,
  type CustomModelSave,
} from "./customModelSaves.ts";

export interface ProviderInstanceWriteRequest {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly patch: ServerSettingsPatch; readonly providerInstanceMutation?: ProviderInstanceMutation };
}

export type ProviderCommandResult<T> =
  | { readonly _tag: "Success"; readonly value: T }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown>; readonly interrupted?: boolean };

export interface ProviderInstanceWriteDependencies {
  /** `server.updateSettings` (web's `mutateProviderInstance` is the same command); resolves with the saved settings. */
  readonly updateSettings: (request: ProviderInstanceWriteRequest) => Promise<ProviderCommandResult<ServerSettings>>;
  /** `server.uninstallAcpRegistryManagedBinary`. */
  readonly uninstallAcpRegistryManagedBinary: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly agentId: string };
  }) => Promise<ProviderCommandResult<unknown>>;
  /** `server.refreshProviders`. */
  readonly refreshProviders: (request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly refreshModels: true; readonly reloadSecrets: true };
  }) => Promise<ProviderCommandResult<unknown>>;
  readonly readSettings: (environmentId: EnvironmentId) => ServerSettings | null;
  readonly readProviders: (environmentId: EnvironmentId) => readonly ServerProvider[];
  readonly readSessionState: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  /** Web's `useUpdateEnvironmentSettings` for the page's environment. */
  readonly updateEnvironmentSettings: (environmentId: EnvironmentId, patch: ServerSettingsPatch) => Promise<void>;
  readonly notify: (notice: SettingsNotice) => void;
  /** A refresh started or ended; a successful one carries the stamp the "Checked" label shows. */
  readonly onRefresh: (environmentId: EnvironmentId, refreshing: boolean, stamp?: ProviderRefreshStamp) => void;
  readonly now: () => Date;
}

function errorDescription(cause: Cause.Cause<unknown>, fallback = "The settings update failed."): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? (T3State.ClientErrors.thrownErrorMessage(error) ?? error.message) : fallback;
}

function configString(config: unknown, key: string): string | null {
  if (config === null || typeof config !== "object") return null;
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function createProviderInstanceWrites(deps: ProviderInstanceWriteDependencies) {
  const settingsOf = (environmentId: EnvironmentId) => deps.readSettings(environmentId) ?? DEFAULT_SERVER_SETTINGS;
  const hasScope = (environmentId: EnvironmentId, scope: AuthEnvironmentScope) =>
    sessionHasScope(deps.readSessionState(environmentId), scope);

  /** Sends one mutation; a failure is reported under `title`, an interruption only with `reportInterrupt`. */
  async function send(
    environmentId: EnvironmentId,
    providerInstanceMutation: ProviderInstanceMutation,
    patch: ServerSettingsPatch,
    title: string,
    options: { readonly reportInterrupt?: boolean } = {},
  ): Promise<ProviderCommandResult<ServerSettings>> {
    const result = await deps.updateSettings({ environmentId, input: { patch, providerInstanceMutation } });
    if (result._tag === "Failure" && (result.interrupted !== true || options.reportInterrupt === true)) {
      deps.notify({ level: "error", title, description: errorDescription(result.cause) });
    }
    return result;
  }

  async function persistInstance(
    environmentId: EnvironmentId,
    instanceId: ProviderInstanceId,
    next: ProviderInstanceConfig,
    textGenerationModelSelection?: ServerSettings["textGenerationModelSelection"],
  ): Promise<boolean> {
    const patch: ServerSettingsPatch = textGenerationModelSelection === undefined ? {} : { textGenerationModelSelection };
    const result = await send(environmentId, { operation: "upsert", instanceId, instance: next }, patch, "Could not update provider instance");
    if (result._tag === "Failure") return false;
    if (providerInstanceFieldsDropped(next, result.value.providerInstances?.[instanceId])) {
      deps.notify({
        level: "error",
        title: "Could not update provider instance",
        description: "This environment does not support this setting. Update T3 Code on it.",
      });
      return false;
    }
    return true;
  }

  const refreshing = new Set<EnvironmentId>();
  const customModelQueues = new Map<string, { storedKey: string; saves: readonly CustomModelSave[] }>();
  let customModelRevision = 0;

  /** Web's `useCustomModelSaves`: a changed stored list settles the saves it echoes. */
  function customModelQueue(environmentId: EnvironmentId, instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) {
    const stored = storedCustomModels(instance);
    const storedKey = customModelsKey(stored);
    const key = `${environmentId}\0${instanceId}`;
    let queue = customModelQueues.get(key);
    if (queue === undefined) {
      queue = { storedKey, saves: [] };
      customModelQueues.set(key, queue);
    } else if (queue.storedKey !== storedKey) {
      queue.storedKey = storedKey;
      queue.saves = pendingCustomModelSaves(queue.saves, storedKey);
    }
    return { queue, current: queue.saves.at(-1)?.models ?? stored };
  }

  const writes = {
    /**
     * Adds an instance from the Add provider wizard; reports whether it was created. With
     * `announceAs` (the driver's label) a created instance is announced, as the wizard does when it closes.
     */
    async create(
      environmentId: EnvironmentId,
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      options: { readonly announceAs?: string } = {},
    ): Promise<boolean> {
      if (!hasScope(environmentId, AuthProvidersManageScope)) return false;
      const result = await deps.updateSettings({
        environmentId,
        input: { patch: {}, providerInstanceMutation: { operation: "create", instanceId, instance } },
      });
      if (result._tag === "Success") {
        if (options.announceAs !== undefined) {
          deps.notify({
            level: "success",
            title: "Provider instance added",
            description: `${options.announceAs} instance '${instanceId}' was added.`,
          });
        }
        return true;
      }
      // Unlike the page's other writes, the wizard reports an interrupted create too.
      deps.notify({ level: "error", title: "Could not add provider instance", description: errorDescription(result.cause) });
      return false;
    },

    /**
     * AddCodexAccountDialog's Continue: the environment's instance map plus the new account, as one
     * settings patch. Web only logs a failure, so nothing is reported here either.
     */
    async addChatGptAccount(environmentId: EnvironmentId, instanceId: ProviderInstanceId, instance: ProviderInstanceConfig): Promise<boolean> {
      if (!hasScope(environmentId, AuthProvidersManageScope)) return false;
      const result = await deps.updateSettings({
        environmentId,
        input: { patch: { providerInstances: { ...settingsOf(environmentId).providerInstances, [instanceId]: instance } } },
      });
      return result._tag === "Success";
    },

    /** Saves an edit. Turning off the instance generated text runs on also resets that selection. */
    update(
      environmentId: EnvironmentId,
      instanceId: ProviderInstanceId,
      previous: ProviderInstanceConfig,
      next: ProviderInstanceConfig,
    ): Promise<boolean> {
      const isDisabling = next.enabled === false && resolveProviderInstanceEnabled(previous);
      const clearsTextGeneration =
        isDisabling &&
        textGenerationInstanceId(settingsOf(environmentId), deps.readProviders(environmentId)) === instanceId &&
        hasScope(environmentId, AuthSettingsWriteScope);
      return persistInstance(
        environmentId,
        instanceId,
        next,
        clearsTextGeneration ? DEFAULT_SERVER_SETTINGS.textGenerationModelSelection : undefined,
      );
    },

    /** The setup section's Enable, which never touches the text generation selection. */
    enable(environmentId: EnvironmentId, instanceId: ProviderInstanceId, next: ProviderInstanceConfig): Promise<boolean> {
      return persistInstance(environmentId, instanceId, next);
    },

    /** Deletes a non-default instance; a registry agent's managed binary is then uninstalled if unused. */
    async remove(environmentId: EnvironmentId, instanceId: ProviderInstanceId, instance: ProviderInstanceConfig): Promise<boolean> {
      // Unlike the page's other writes, web's delete reports an interrupted removal too.
      const result = await send(environmentId, { operation: "remove", instanceId }, {}, "Could not delete provider instance", {
        reportInterrupt: true,
      });
      if (result._tag === "Failure") return false;
      if (instance.driver !== "acpRegistry" || configString(instance.config, "source") === "local") return true;
      const agentId = configString(instance.config, "agentId");
      if (agentId === null) return true;
      // Concurrent removals race client snapshots; the server decides whether the agent is still in use.
      const uninstall = await deps.uninstallAcpRegistryManagedBinary({ environmentId, input: { agentId } });
      if (uninstall._tag === "Failure" && uninstall.interrupted !== true) {
        deps.notify({
          level: "warning",
          title: "Provider deleted, but managed files remain",
          description: errorDescription(uninstall.cause, "Managed binary cleanup failed."),
        });
      }
      return true;
    },

    /** Drops a default slot's stored instance so the driver's defaults apply again. */
    async resetDefault(environmentId: EnvironmentId, driver: ProviderDriverKind): Promise<boolean> {
      const result = await send(
        environmentId,
        { operation: "remove", instanceId: defaultInstanceIdForDriver(driver) },
        {},
        "Could not reset provider instance",
      );
      return result._tag === "Success";
    },

    /** A project-scoped page's switch: the projects' override of the instance, or none to follow the device. */
    writeProjectOverride(
      environmentId: EnvironmentId,
      projectIds: readonly ProjectId[],
      instanceId: ProviderInstanceId,
      value: boolean | undefined,
    ): Promise<void> {
      return deps.updateEnvironmentSettings(environmentId, {
        projectSettingsOverrides: buildProviderInstanceOverridePatch(settingsOf(environmentId), projectIds, instanceId, value),
      });
    },

    /** The custom models an edit starts from: the last list sent until the config stream echoes it. */
    customModels(environmentId: EnvironmentId, instanceId: ProviderInstanceId, instance: ProviderInstanceConfig): readonly CustomModelDefinition[] {
      return customModelQueue(environmentId, instanceId, instance).current;
    },

    /** Saves an instance's whole custom model list into its config; resolves true once it is saved. */
    async saveCustomModels(
      environmentId: EnvironmentId,
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      next: readonly CustomModelDefinition[],
    ): Promise<boolean> {
      const { queue } = customModelQueue(environmentId, instanceId, instance);
      const sent: CustomModelSave = { models: next, key: customModelsKey(next) };
      queue.saves = [...queue.saves, sent];
      customModelRevision += 1;
      // Explicit empty lists are kept: clearing custom models differs from the driver's defaults.
      const config = isRecord(instance.config) ? { ...instance.config } : {};
      config.customModels = next.map(T3Shared.ModelShared.toCustomModelSetting);
      const { config: _omit, ...rest } = instance;
      const saved = await writes.update(environmentId, instanceId, instance, { ...rest, config } as ProviderInstanceConfig);
      queue.saves = settleCustomModelSave(queue.saves, sent, saved);
      customModelRevision += 1;
      return saved;
    },

    /** Changes whenever a custom model save starts or settles, so a view knows to read `customModels` again. */
    revision(): number {
      return customModelRevision;
    },

    /** Re-probes the environment's providers with fresh models and secrets; one refresh at a time. */
    async refresh(environmentId: EnvironmentId): Promise<void> {
      if (refreshing.has(environmentId) || !hasScope(environmentId, AuthOrchestrationReadScope)) return;
      refreshing.add(environmentId);
      deps.onRefresh(environmentId, true);
      const result = await deps.refreshProviders({ environmentId, input: { refreshModels: true, reloadSecrets: true } });
      refreshing.delete(environmentId);
      // Web only logs a failed refresh; the label keeps its previous time.
      deps.onRefresh(
        environmentId,
        false,
        result._tag === "Success"
          ? { refreshedAt: deps.now().toISOString(), serverCheckedAt: latestProviderCheckedAt(deps.readProviders(environmentId)) }
          : undefined,
      );
    },
  };
  return writes;
}

export type ProviderInstanceWrites = ReturnType<typeof createProviderInstanceWrites>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** Antigravity has no custom models; other drivers keep them in `config.customModels`. */
export function storedCustomModels(instance: ProviderInstanceConfig): readonly CustomModelDefinition[] {
  if (instance.driver === "antigravity") return [];
  return T3Shared.ModelShared.readCustomModelEntries(isRecord(instance.config) ? instance.config.customModels : undefined);
}

/** Whether resetting a default slot also turns the provider off, which web's confirm mentions. */
export function resetTurnsProviderOff(settings: Pick<ServerSettings, "providerInstances">, driver: ProviderDriverKind): boolean {
  const instance = settings.providerInstances?.[defaultInstanceIdForDriver(driver)] ?? { driver };
  return resolveProviderInstanceEnabled(instance) && !resolveProviderInstanceEnabled({ driver });
}
