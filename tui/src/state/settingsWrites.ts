/**
 * The settings write paths of the web client, for the TUI runtime:
 * - scoped writes (`useUpdateScopedSettings`, `useClearScopedSettings`, `useClearProjectOverrides`
 *   in apps/web/src/components/settings/useScopedSettings.ts), planned by ./scopedSettings.ts;
 * - environment writes (`useUpdateEnvironmentSettings` in apps/web/src/hooks/useSettings.ts), which
 *   save local keys on one environment and fan shared keys out to every synced environment.
 */
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import {
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  requiredScopesForServerSettingsPatch,
  ServerSettings,
  sessionGrantsScope,
  T3Shared,
  T3State,
  type AuthEnvironmentScope,
  type ClientSettings,
  type AuthSessionState,
  type ClientSettingsPatch,
  type EnvironmentId,
  type ProjectScopedServerSettingKey,
  type ProviderInstanceId,
  type ServerSettingsPatch,
} from "../t3-bridge/index.ts";
import {
  createScopedSettingsWriter,
  planProjectOverridesClear,
  planScopedSettingsClear,
  planScopedSettingsPatch,
  settlePendingScopedWrites,
  type PendingScopedWrite,
  type ProjectOverrideEntry,
  type ResolvedSettingsScope,
  type ScopedSettingsEnvironment,
  type ScopedSettingsPatch,
  type ScopedSettingsPersistResult,
  type ScopedSettingsPlan,
} from "./scopedSettings.ts";

const SERVER_SETTINGS_KEYS = new Set<string>(Object.keys(ServerSettings.fields));

export interface SettingsNotice {
  readonly level: "success" | "warning" | "error";
  readonly title: string;
  /** Web's toast description; some toasts have only a title. */
  readonly description?: string;
}

export interface SettingsWriteRequest {
  readonly environmentId: EnvironmentId;
  readonly input: { readonly patch: ServerSettingsPatch };
}

export interface SettingsWriteDependencies {
  /** `server.updateSettings` for one environment; an interrupted request resolves with `interrupted`. */
  readonly persistServer: (request: SettingsWriteRequest) => Promise<ScopedSettingsPersistResult & { readonly interrupted?: boolean }>;
  /** The newest settings this client holds for an environment. */
  readonly readSettings: (environmentId: EnvironmentId) => ServerSettings | null;
  readonly readSessionState: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  readonly persistClient: (patch: ClientSettingsPatch) => void;
  readonly updatePendingWrites: (update: (writes: readonly PendingScopedWrite[]) => readonly PendingScopedWrite[]) => void;
  readonly notify: (notice: SettingsNotice) => void;
}

export interface SettingsWriteOptions {
  readonly onFailed?: () => void;
  readonly onSaved?: () => void;
}

export function sessionHasScope(
  result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  scope: AuthEnvironmentScope,
): boolean {
  const session = AsyncResult.getOrElse(result, () => null);
  return result._tag !== "Failure" && session !== null && sessionGrantsScope(session, scope);
}

function failureMessage(cause: Cause.Cause<unknown> | undefined): string {
  const error = cause === undefined ? undefined : Cause.squash(cause);
  return (
    (error instanceof Error ? T3State.ClientErrors.thrownErrorMessage(error) : null) ??
    "The save failed. Try reconnecting and saving again."
  );
}

export function createSettingsWrites(deps: SettingsWriteDependencies) {
  const writeScopedSettings = createScopedSettingsWriter(deps.readSettings);
  const readEnvironmentScope = (environmentId: EnvironmentId, scope: AuthEnvironmentScope) =>
    sessionHasScope(deps.readSessionState(environmentId), scope);

  function runScopedPlan(
    environments: readonly ScopedSettingsEnvironment[],
    planner: (environments: readonly ScopedSettingsEnvironment[]) => ScopedSettingsPlan,
    onFailed?: () => void,
  ): Promise<void> {
    const plan = planner(environments);
    if (plan.unavailableReason) {
      deps.notify({ level: "warning", title: "Setting not saved", description: plan.unavailableReason });
      onFailed?.();
      return Promise.resolve();
    }
    const save = {};
    const settle = (environmentId: EnvironmentId, saved?: ServerSettings) =>
      deps.updatePendingWrites((writes) =>
        settlePendingScopedWrites(writes, { save, environmentId }, (id) => deps.readSettings(id) ?? undefined, saved),
      );
    deps.updatePendingWrites((writes) => [
      ...writes,
      ...plan.serverWrites.map((write) => ({ ...write, save, plan: planner })),
    ]);
    return writeScopedSettings(
      environments,
      planner,
      async (request) => {
        deps.updatePendingWrites((writes) =>
          writes.map((write) =>
            write.save === save && write.environmentId === request.environmentId
              ? { ...write, patch: request.input.patch, plan: undefined }
              : write,
          ),
        );
        const missing = requiredScopesForServerSettingsPatch(request.input.patch).find(
          (scope) => !readEnvironmentScope(request.environmentId, scope),
        );
        const result: ScopedSettingsPersistResult = missing
          ? {
              _tag: "Failure",
              cause: Cause.fail(
                new EnvironmentAuthorizationError({
                  requiredScope: missing,
                  message: "This connection lacks permission to change these settings.",
                }),
              ),
            }
          : await deps.persistServer(request).catch((error: unknown) => {
              settle(request.environmentId);
              throw error;
            });
        settle(request.environmentId, result._tag === "Success" ? result.value : undefined);
        return result;
      },
      deps.persistClient,
    ).then(({ failedEnvironments, savedEnvironments, savedEnvironmentCount }) => {
      if (failedEnvironments.length === 0) return;
      onFailed?.();
      deps.notify({
        level: "error",
        title: savedEnvironmentCount > 0 ? "Setting saved on some environments" : "Setting not saved",
        description: [
          ...failedEnvironments.map(({ label, message }) => `Could not save on ${label}: ${message}`),
          ...(savedEnvironmentCount > 0
            ? [`Saved on ${savedEnvironments.map(({ label }) => label).join(", ")}.`]
            : []),
        ].join("\n"),
      });
    });
  }

  /** `useUpdateScopedSettings`: `environments` are the scope's selected environments. */
  function updateScoped(
    scope: ResolvedSettingsScope,
    environments: readonly ScopedSettingsEnvironment[],
    patch: ScopedSettingsPatch,
    options?: { readonly deviceOnly?: boolean; readonly onFailed?: () => void },
  ): Promise<void> {
    return runScopedPlan(
      environments,
      (current) => planScopedSettingsPatch(scope, current, patch, { deviceOnly: options?.deviceOnly === true }),
      options?.onFailed,
    );
  }

  /** `useClearScopedSettings`: resets project overrides of the selected project or checkout. */
  function clearScoped(
    scope: ResolvedSettingsScope,
    environments: readonly ScopedSettingsEnvironment[],
    keys: readonly ProjectScopedServerSettingKey[],
    field?: string,
  ): Promise<void> {
    return runScopedPlan(environments, (current) => planScopedSettingsClear(scope, current, keys, field));
  }

  /** `useClearProjectOverrides`: resets the listed projects' overrides, wherever they are. */
  function clearProjectOverrides(
    environments: readonly ScopedSettingsEnvironment[],
    entries: readonly ProjectOverrideEntry[],
    keys: readonly ProjectScopedServerSettingKey[],
    field?: string,
  ): Promise<void> {
    return runScopedPlan(environments, (current) => planProjectOverridesClear(current, entries, keys, field));
  }

  /**
   * `useUpdateEnvironmentSettings(environmentId)`: client keys save on this device, local server
   * keys on `environmentId`, and shared keys on every connected environment this session may write.
   * `environments` is every known environment, in catalog order.
   */
  function updateEnvironment(
    environmentId: EnvironmentId | null,
    environments: readonly ScopedSettingsEnvironment[],
    patch: ScopedSettingsPatch,
    options?: SettingsWriteOptions,
  ): Promise<void> {
    const serverPatch: Record<string, unknown> = {};
    const clientPatch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (SERVER_SETTINGS_KEYS.has(key)) serverPatch[key] = value;
      else clientPatch[key] = value;
    }
    const labelOf = (id: EnvironmentId) =>
      environments.find((environment) => environment.environmentId === id)?.label ?? id;
    const pending: Promise<void>[] = [];
    const persistOne = async (request: SettingsWriteRequest) => {
      const result = await deps.persistServer(request);
      if (result._tag === "Failure") options?.onFailed?.();
      if (result._tag === "Failure" && result.interrupted !== true) {
        deps.notify({
          level: "error",
          title: "Setting not saved",
          description: `Could not save on ${labelOf(request.environmentId)}: ${failureMessage(result.cause)}`,
        });
      }
      return result;
    };

    const canWriteServerPatch =
      environmentId === null ||
      requiredScopesForServerSettingsPatch(serverPatch as ServerSettingsPatch).every((scope) =>
        readEnvironmentScope(environmentId, scope),
      );
    if (Object.keys(serverPatch).length > 0 && !canWriteServerPatch) {
      options?.onFailed?.();
      const label = environmentId === null ? undefined : environments.find((target) => target.environmentId === environmentId)?.label;
      deps.notify({
        level: "warning",
        title: "Setting not saved",
        description:
          label === undefined
            ? "This connection lacks permission to change settings on the selected environment."
            : `This connection lacks permission to change settings on ${label}.`,
      });
    }
    if (Object.keys(serverPatch).length > 0 && canWriteServerPatch) {
      const { sharedPatch, localPatch } = T3State.SharedSettingsState.splitSharedServerPatch(serverPatch as ServerSettingsPatch);
      // Dropping the write silently leaves the control looking saved.
      const warnUnsaved = (description = "This setting is saved on a server, and no environment is selected.") => {
        options?.onFailed?.();
        deps.notify({ level: "warning", title: "Setting not saved", description });
      };
      if (Object.keys(localPatch).length > 0) {
        if (environmentId) {
          pending.push(
            persistOne({ environmentId, input: { patch: localPatch } }).then((result) => {
              if (result._tag === "Success") options?.onSaved?.();
            }),
          );
        } else {
          warnUnsaved();
        }
      }
      if (Object.keys(sharedPatch).length > 0) {
        const sourceSettings = environments.find((target) => target.environmentId === environmentId)?.serverConfig?.settings;
        // Cold grants count: the server authorizes a shared edit before the session state arrives.
        const targets = new Set(
          environments
            .filter(T3State.SharedSettingsState.supportsSharedSettingsSync)
            .flatMap(({ environmentId: id }) => {
              const session = deps.readSessionState(id);
              return session._tag === "Initial" || sessionHasScope(session, AuthSettingsWriteScope) ? [id] : [];
            }),
        );
        if (environmentId) targets.add(environmentId);
        const writes: SettingsWriteRequest[] = [];
        const deniedLabels: string[] = [];
        for (const targetId of targets) {
          const target = environments.find((candidate) => candidate.environmentId === targetId);
          const targetPatch = T3State.SharedSettingsState.filterSharedServerPatch(
            sharedPatch,
            target?.serverConfig?.settings,
            sourceSettings,
            targetId === environmentId,
          );
          if (Object.keys(targetPatch).length === 0) continue;
          const session = deps.readSessionState(targetId);
          if (
            session._tag !== "Initial" &&
            !requiredScopesForServerSettingsPatch(sharedPatch).every((scope) => readEnvironmentScope(targetId, scope))
          ) {
            deniedLabels.push(target?.label ?? targetId);
            continue;
          }
          writes.push({ environmentId: targetId, input: { patch: targetPatch } });
        }
        if (writes.length === 0) {
          warnUnsaved(
            deniedLabels.length > 0
              ? `This connection lacks permission to change settings on ${deniedLabels.join(", ")}.`
              : targets.size > 0
                ? "Update older servers to save this setting."
                : undefined,
          );
        } else {
          pending.push(
            Promise.all(
              writes.map(async (request) => ({
                label: labelOf(request.environmentId),
                result: await deps.persistServer(request),
              })),
            ).then((outcomes) => {
              if (deniedLabels.length > 0 || outcomes.some(({ result }) => result._tag === "Failure")) {
                options?.onFailed?.();
              }
              const failures = outcomes.flatMap(({ label, result }) =>
                result._tag !== "Failure" || result.interrupted === true
                  ? []
                  : [`Could not save on ${label}: ${failureMessage(result.cause)}`],
              );
              if (deniedLabels.length === 0 && outcomes.every(({ result }) => result._tag === "Success")) {
                options?.onSaved?.();
              }
              if (failures.length === 0) return;
              const saved = outcomes.filter(({ result }) => result._tag === "Success").map(({ label }) => label);
              deps.notify({
                level: "error",
                title: saved.length > 0 ? "Setting saved on some environments" : "Setting not saved",
                description: [...failures, ...(saved.length > 0 ? [`Saved on ${saved.join(", ")}.`] : [])].join("\n"),
              });
            }),
          );
        }
      }
    }
    if (Object.keys(clientPatch).length > 0) deps.persistClient(clientPatch as ClientSettingsPatch);
    return Promise.all(pending).then(() => undefined);
  }

  /**
   * `useUpdateEnvironmentModelPreferences`: favourites, hidden models and model order go straight to
   * one environment, carrying the device's legacy preferences until the server holds its own.
   */
  function updateModelPreferences(
    environmentId: EnvironmentId | null,
    patch: ServerSettingsPatch,
    clientSettings: ClientSettings,
  ): Promise<ScopedSettingsPersistResult | undefined> {
    const settings = environmentId === null ? null : deps.readSettings(environmentId);
    if (environmentId === null || settings === null) return Promise.resolve(undefined);
    const prepared = {
      ...T3Shared.ServerSettingsShared.modelPreferencesMigrationPatch(settings, clientSettings),
      ...patch,
    };
    return deps.persistServer({ environmentId, input: { patch: prepared } });
  }

  // Keeps an acknowledged favourite choice until the config stream catches up with the reply.
  const pendingFavorites = new Map<string, { favorite: boolean; settings: ServerSettings; pending: boolean }>();

  /** `useToggleEnvironmentModelFavorite`: sends the desired state so two clients do not cancel out. */
  async function toggleModelFavorite(
    environmentId: EnvironmentId | null,
    provider: ProviderInstanceId,
    model: string,
    clientSettings: ClientSettings,
  ): Promise<void> {
    if (!environmentId) return;
    const currentSettings = deps.readSettings(environmentId);
    if (!currentSettings) return;
    const favorites = T3Shared.ServerSettingsShared.resolveModelPreferences(currentSettings, clientSettings).favorites;
    const key = JSON.stringify([environmentId, provider, model]);
    const previous = pendingFavorites.get(key);
    const previousFavorite =
      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)
        ? previous.favorite
        : favorites.some((favorite) => favorite.provider === provider && favorite.model === model);
    const pending = { favorite: !previousFavorite, settings: currentSettings, pending: true };
    pendingFavorites.set(key, pending);
    const result = await updateModelPreferences(
      environmentId,
      { setModelFavorites: [{ provider, model, favorite: pending.favorite }] },
      clientSettings,
    );
    if (result?._tag === "Success" && deps.readSettings(environmentId)?.favorites === currentSettings.favorites) {
      pending.pending = false;
    }
    if (pending.pending && pendingFavorites.get(key) === pending) {
      if (previous && !previous.pending && deps.readSettings(environmentId)?.favorites === previous.settings.favorites) {
        pendingFavorites.set(key, previous);
      } else {
        pendingFavorites.delete(key);
      }
    }
  }

  return { updateScoped, clearScoped, clearProjectOverrides, updateEnvironment, updateModelPreferences, toggleModelFavorite };
}
