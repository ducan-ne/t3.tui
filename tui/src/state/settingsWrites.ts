/**
 * The settings write paths of the web client, for the TUI runtime:
 * - scoped writes (`useUpdateScopedSettings`, `useClearScopedSettings`, `useClearProjectOverrides`
 *   in apps/web/src/components/settings/useScopedSettings.ts), planned by ./scopedSettings.ts;
 * - environment writes (`useUpdateEnvironmentSettings` in apps/web/src/hooks/useSettings.ts), which
 *   save client keys on this device and server keys on one environment.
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
  narrowSettingsScope,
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
  type ScopedSettingsTarget,
  type SettingField,
} from "./scopedSettings.ts";
import { targetsLackingModel } from "./scopedModelAvailability.ts";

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

  /**
   * `useUpdateScopedSettings`: `environments` are the scope's selected environments. `targets` and
   * `source` (the target the shown values come from) keep a model off the targets that lack it.
   */
  function updateScoped(
    scope: ResolvedSettingsScope,
    environments: readonly ScopedSettingsEnvironment[],
    patch: ScopedSettingsPatch,
    options?: {
      readonly deviceOnly?: boolean;
      readonly onFailed?: () => void;
      readonly targets?: readonly ScopedSettingsTarget[];
      readonly source?: ScopedSettingsTarget | null;
    },
  ): Promise<void> {
    const targets = options?.targets ?? [];
    const lacking =
      options?.source && targets.length > 1
        ? targetsLackingModel(targets, options.source, patch, environments)
        : [];
    if (lacking.length > 0) {
      deps.notify({
        level: "warning",
        title: `Model unavailable on ${[...new Set(lacking.map(({ label }) => label))].join(", ")}. Kept the existing selection there.`,
      });
      if (lacking.length === targets.length) {
        options?.onFailed?.();
        return Promise.resolve();
      }
    }
    const receivingScope =
      lacking.length === 0
        ? scope
        : narrowSettingsScope(scope, targets.filter((candidate) => !lacking.includes(candidate)));
    return runScopedPlan(
      environments,
      (current) => planScopedSettingsPatch(receivingScope, current, patch, { deviceOnly: options?.deviceOnly === true }),
      options?.onFailed,
    );
  }

  /** `useClearScopedSettings`: resets project overrides of the selected project or checkout. */
  function clearScoped(
    scope: ResolvedSettingsScope,
    environments: readonly ScopedSettingsEnvironment[],
    keys: readonly ProjectScopedServerSettingKey[],
    field?: SettingField,
  ): Promise<void> {
    return runScopedPlan(environments, (current) => planScopedSettingsClear(scope, current, keys, field));
  }

  /** `useClearProjectOverrides`: resets the listed projects' overrides, wherever they are. */
  function clearProjectOverrides(
    environments: readonly ScopedSettingsEnvironment[],
    entries: readonly ProjectOverrideEntry[],
    keys: readonly ProjectScopedServerSettingKey[],
    field?: SettingField,
  ): Promise<void> {
    return runScopedPlan(environments, (current) => planProjectOverridesClear(current, entries, keys, field));
  }

  /**
   * `useUpdateEnvironmentSettings(environmentId)`: client keys save on this device, server keys on
   * `environmentId`. `environments` is every known environment, for the label a notice names.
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
      if (environmentId !== null) {
        pending.push(
          persistOne({ environmentId, input: { patch: serverPatch as ServerSettingsPatch } }).then((result) => {
            if (result._tag === "Success") options?.onSaved?.();
          }),
        );
      } else {
        // Dropping the write silently leaves the control looking saved.
        options?.onFailed?.();
        deps.notify({
          level: "warning",
          title: "Setting not saved",
          description: "This setting is saved on a server, and no environment is selected.",
        });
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
