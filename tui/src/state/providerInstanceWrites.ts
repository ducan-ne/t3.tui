/**
 * Provider instance writes as web's Providers page makes them: `EnvironmentProviderSettings` in
 * apps/web/src/components/settings/ProviderSettingsPanel.tsx (update, enable, delete, reset, project
 * override), `AddProviderInstanceDialog` (create) and `AddCodexAccountDialog` (a ChatGPT account). Each
 * change is one `server.updateSettings` call to the environment the page shows: a
 * `providerInstanceMutation`, except the ChatGPT account, which web writes as a settings patch.
 */
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  DEFAULT_SERVER_SETTINGS,
  T3Providers,
  T3Shared,
  T3State,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ProviderInstanceMutation,
  type ServerProvider,
  type ServerSettings,
  type ServerSettingsPatch,
} from "../t3-bridge/index.ts";
import { latestProviderCheckedAt, type ProviderRefreshStamp } from "./providerSettings.ts";
import { sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";
import type { ProviderWriteOutcome } from "./addProviderWizard.ts";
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

const { ProviderInstanceSettings: Instances, ProviderInstanceSaves: Saves, CustomModelEditor } = T3Providers;

export function createProviderInstanceWrites(deps: ProviderInstanceWriteDependencies) {
  const settingsOf = (environmentId: EnvironmentId) => deps.readSettings(environmentId) ?? DEFAULT_SERVER_SETTINGS;
  const hasScope = (environmentId: EnvironmentId, scope: AuthEnvironmentScope) =>
    sessionHasScope(deps.readSessionState(environmentId), scope);

  interface InstanceQueue {
    saves: ReturnType<typeof Saves.trackProviderInstance>;
    last: Promise<ProviderInstanceConfig | undefined> | null;
  }
  const instanceQueues = new Map<string, InstanceQueue>();
  let revision = 0;

  /** Web's per-instance saves: a save's reply stands in until the config stream catches up. */
  function instanceQueue(environmentId: EnvironmentId, instanceId: ProviderInstanceId): InstanceQueue {
    const streamed = settingsOf(environmentId).providerInstances?.[instanceId];
    const key = `${environmentId}\0${instanceId}`;
    let queue = instanceQueues.get(key);
    if (queue === undefined) {
      queue = { saves: Saves.trackProviderInstance(streamed), last: null };
      instanceQueues.set(key, queue);
    } else {
      queue.saves = Saves.observeProviderInstance(queue.saves, streamed);
    }
    return queue;
  }

  /** One save at a time, each on top of the one before: a save replaces the whole instance. */
  async function update(
    environmentId: EnvironmentId,
    instanceId: ProviderInstanceId,
    previous: ProviderInstanceConfig,
    next: ProviderInstanceConfig,
  ): Promise<boolean> {
    const queue = instanceQueue(environmentId, instanceId);
    const before = queue.last;
    let saved = false;
    const save = (async () => {
      const latest = (before === null ? undefined : await before) ?? queue.saves.reply?.instance ?? previous;
      queue.saves = Saves.startProviderInstanceSave(queue.saves);
      const { patch, providerInstanceMutation } = Instances.planProviderInstanceUpdate({
        settings: settingsOf(environmentId),
        providers: deps.readProviders(environmentId),
        instanceId,
        previous: latest,
        next: Saves.rebaseProviderInstance(previous, next, latest),
        canWriteSettings: hasScope(environmentId, AuthSettingsWriteScope),
      });
      const result = await deps.updateSettings({ environmentId, input: { patch, providerInstanceMutation } });
      const outcome = Instances.settleProviderInstanceSave(asAtomResult(result), providerInstanceMutation);
      saved = outcome.saved;
      if (!outcome.saved && outcome.error !== null) {
        deps.notify({ level: "error", title: "Could not save provider settings", description: outcome.error });
      }
      const reply = outcome.saved ? outcome.instance : undefined;
      queue.saves = Saves.finishProviderInstanceSave(queue.saves, reply === undefined ? null : { instance: reply });
      revision += 1;
      return reply;
    })();
    queue.last = save;
    await save;
    if (queue.last === save) queue.last = null;
    return saved;
  }

  function addFailed(instance: ProviderInstanceConfig, cause: Cause.Cause<unknown>, dialogClosed: boolean): ProviderWriteOutcome {
    const error = errorDescription(cause);
    if (!dialogClosed) return { created: false, error };
    deps.notify({ level: "error", title: `Could not add ${Instances.providerInstanceName(instance)}`, description: error });
    return { created: false, error: null };
  }

  const refreshing = new Set<EnvironmentId>();
  const customModelQueues = new Map<string, { storedKey: string; saves: readonly CustomModelSave[] }>();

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
     * The Add provider dialog's create. The success is a toast; a failure goes back to the dialog, or is a
     * toast once the dialog has closed.
     */
    async create(
      environmentId: EnvironmentId,
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      options: { readonly dialogClosed: () => boolean },
    ): Promise<ProviderWriteOutcome> {
      if (!hasScope(environmentId, AuthProvidersManageScope)) return { created: false, error: null };
      const result = await deps.updateSettings({
        environmentId,
        input: { patch: {}, providerInstanceMutation: { operation: "create", instanceId, instance } },
      });
      if (result._tag !== "Success") return addFailed(instance, result.cause, options.dialogClosed());
      deps.notify({ level: "success", title: `${instance.displayName ?? Instances.providerInstanceName(instance)} added` });
      return { created: true };
    },

    /** AddCodexAccountDialog's Add provider: the environment's instance map plus the new account, as one settings patch. */
    async addChatGptAccount(
      environmentId: EnvironmentId,
      instanceId: ProviderInstanceId,
      instance: ProviderInstanceConfig,
      options: { readonly dialogClosed: () => boolean },
    ): Promise<ProviderWriteOutcome> {
      if (!hasScope(environmentId, AuthProvidersManageScope)) return { created: false, error: null };
      const result = await deps.updateSettings({
        environmentId,
        input: { patch: { providerInstances: { ...settingsOf(environmentId).providerInstances, [instanceId]: instance } } },
      });
      if (result._tag !== "Success") return addFailed(instance, result.cause, options.dialogClosed());
      return { created: true };
    },

    update,

    /** The instance its editor shows and edits: the last save's reply until the config stream catches up. */
    instance(environmentId: EnvironmentId, instanceId: ProviderInstanceId): ProviderInstanceConfig | undefined {
      const { saves } = instanceQueue(environmentId, instanceId);
      return saves.reply ? saves.reply.instance : saves.streamed;
    },

    /**
     * Web's `removeInstance`: deletes a custom instance, or a default one's saved settings. A registry
     * agent's managed files are then uninstalled if nothing else uses them.
     */
    async remove(
      environmentId: EnvironmentId,
      row: Parameters<typeof Instances.providerInstanceRemovalPrompt>[0],
    ): Promise<boolean> {
      const result = await deps.updateSettings({
        environmentId,
        input: { patch: {}, providerInstanceMutation: { operation: "remove", instanceId: row.instanceId } },
      });
      if (result._tag === "Failure") {
        const error = Instances.providerInstanceFailureText(asAtomResult(result) as never);
        if (error !== null) {
          deps.notify({
            level: "error",
            title: row.isDefault ? "Could not reset provider" : "Could not remove provider",
            description: error,
          });
        }
        return false;
      }
      instanceQueues.delete(`${environmentId}\0${row.instanceId}`);
      const name = Instances.providerInstanceName(row.explicitInstance ?? { driver: row.driver });
      deps.notify({ level: "success", title: row.isDefault ? `${name} reset to its defaults` : `Removed ${name}` });
      const agentId =
        row.isDefault || row.explicitInstance === undefined ? null : Instances.removedInstanceManagedAgent(row.explicitInstance);
      if (agentId === null) return true;
      // Concurrent removals race client snapshots; the server decides whether the agent is still in use.
      const uninstall = await deps.uninstallAcpRegistryManagedBinary({ environmentId, input: { agentId } });
      if (uninstall._tag === "Failure" && uninstall.interrupted !== true) {
        deps.notify({
          level: "warning",
          title: "Provider removed, but its installed files remain",
          description: errorDescription(uninstall.cause, "Managed binary cleanup failed."),
        });
      }
      return true;
    },

    /** A project-scoped page's switch: the projects' override of the instance, or none to follow the device. */
    writeProjectOverride(
      environmentId: EnvironmentId,
      projectIds: readonly ProjectId[],
      instanceId: ProviderInstanceId,
      value: boolean | undefined,
    ): Promise<void> {
      return deps.updateEnvironmentSettings(environmentId, {
        projectSettingsOverrides: Instances.buildProviderInstanceOverridePatch(settingsOf(environmentId), projectIds, instanceId, value),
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
      revision += 1;
      const saved = await update(environmentId, instanceId, instance, CustomModelEditor.withCustomModels(instance, next));
      queue.saves = settleCustomModelSave(queue.saves, sent, saved);
      revision += 1;
      return saved;
    },

    /** Changes whenever a save starts or settles, so a view knows to read `instance` and `customModels` again. */
    revision(): number {
      return revision;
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

/** The command result as client-runtime's save helpers read it. */
function asAtomResult<T>(result: ProviderCommandResult<T>): never {
  return (result._tag === "Success" ? AsyncResult.success(result.value) : AsyncResult.failure(result.cause)) as never;
}

export const storedCustomModels = (instance: ProviderInstanceConfig): readonly CustomModelDefinition[] =>
  CustomModelEditor.readInstanceCustomModels(instance);
