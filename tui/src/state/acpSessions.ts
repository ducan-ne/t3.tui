/**
 * Native sessions and agent providers of an ACP registry agent, as web's AcpSessionManagementSection.tsx
 * runs them: `server.listAcpRegistrySessions`, `importAcpRegistrySession`, `deleteAcpRegistrySession`,
 * `listAcpRegistryProviders`, `setAcpRegistryProvider`, `disableAcpRegistryProvider` and
 * `logoutAcpRegistry`, each with web's guards, request payloads and failure titles.
 *
 * Web keeps this state in a component keyed by environment and instance and reset when the selected
 * project changes. The controller holds one such scope at a time (environment, instance, project): an
 * action for another scope replaces it, and a request still pending for the replaced scope is dropped
 * when it settles, as web's `projectGeneration` does.
 */
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

import {
  AcpRegistryOperationError,
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  T3State,
  type AcpRegistryConfigurableProvider,
  type AcpRegistryDeleteSessionInput,
  type AcpRegistryDeleteSessionResult,
  type AcpRegistryDisableProviderInput,
  type AcpRegistryDisableProviderResult,
  type AcpRegistryImportSessionInput,
  type AcpRegistryImportSessionResult,
  type AcpRegistryListProvidersInput,
  type AcpRegistryListProvidersResult,
  type AcpRegistryListSessionsInput,
  type AcpRegistryListSessionsResult,
  type AcpRegistryLogoutInput,
  type AcpRegistryLogoutResult,
  type AcpRegistrySession,
  type AcpRegistrySetProviderInput,
  type AcpRegistrySetProviderResult,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
} from "../t3-bridge/index.ts";
import type { AsyncResult } from "effect/reactivity";
import type { ProviderCommandResult } from "./providerInstanceWrites.ts";
import { sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";

const isAcpRegistryOperationError = Schema.is(AcpRegistryOperationError);

type Request<Input> = { readonly environmentId: EnvironmentId; readonly input: Input };
type Command<Input, Output> = (request: Request<Input>) => Promise<ProviderCommandResult<Output>>;

export interface AcpSessionsDeps {
  readonly listSessions: Command<AcpRegistryListSessionsInput, AcpRegistryListSessionsResult>;
  readonly importSession: Command<AcpRegistryImportSessionInput, AcpRegistryImportSessionResult>;
  readonly deleteSession: Command<AcpRegistryDeleteSessionInput, AcpRegistryDeleteSessionResult>;
  readonly listProviders: Command<AcpRegistryListProvidersInput, AcpRegistryListProvidersResult>;
  readonly setProvider: Command<AcpRegistrySetProviderInput, AcpRegistrySetProviderResult>;
  readonly disableProvider: Command<AcpRegistryDisableProviderInput, AcpRegistryDisableProviderResult>;
  readonly logout: Command<AcpRegistryLogoutInput, AcpRegistryLogoutResult>;
  readonly readSessionState: (environmentId: EnvironmentId) => AsyncResult.AsyncResult<AuthSessionState, unknown>;
  readonly notify: (notice: SettingsNotice) => void;
  readonly publish: (view: AcpSessionsView) => void;
}

export interface AcpSessionsScope {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly projectId: ProjectId | null;
}

export interface AcpProviderDraft {
  readonly apiType: string;
  readonly baseUrl: string;
  /** Write-only headers JSON; the server never returns it. */
  readonly headers: string;
}

/** What the editor shows of the scope the controller holds. */
export interface AcpSessionsView {
  /** `acpScopeKey` of the scope the data belongs to. */
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly sessions: readonly AcpRegistrySession[];
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly importingSessionId: string | null;
  readonly deletingSessionId: string | null;
  readonly loggingOut: boolean;
  readonly providers: readonly AcpRegistryConfigurableProvider[];
  readonly loadingProviders: boolean;
  readonly savingProviderId: string | null;
  readonly drafts: Readonly<Record<string, AcpProviderDraft>>;
}

export const acpScopeKey = (scope: AcpSessionsScope) =>
  JSON.stringify([scope.environmentId, scope.instanceId, scope.projectId]);

/** What the editor shows before anything was listed for `scope`. */
export function emptyAcpSessionsView(scope: AcpSessionsScope): AcpSessionsView {
  return {
    key: acpScopeKey(scope),
    environmentId: scope.environmentId,
    instanceId: scope.instanceId,
    sessions: [],
    nextCursor: null,
    loading: false,
    importingSessionId: null,
    deletingSessionId: null,
    loggingOut: false,
    providers: [],
    loadingProviders: false,
    savingProviderId: null,
    drafts: {},
  };
}

/** Web's `needsImport`. */
export function acpSessionNeedsImport(session: AcpRegistrySession): boolean {
  return session.importedThreadId === null || session.nativeHistoryPending === true;
}

/** The draft web starts a provider's form from. */
export function acpProviderDraft(provider: AcpRegistryConfigurableProvider): AcpProviderDraft {
  return {
    apiType: provider.current?.apiType ?? provider.supported[0] ?? "",
    baseUrl: provider.current?.baseUrl ?? "",
    headers: "",
  };
}

/** Web's `parseProviderHeaders`. */
export function parseProviderHeaders(
  text: string,
):
  | { readonly ok: true; readonly headers: Record<string, string> | undefined }
  | { readonly ok: false; readonly error: string } {
  if (text.trim().length === 0) return { ok: true, headers: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? (T3State.ClientErrors.thrownErrorMessage(error) ?? error.message)
          : "Headers must be valid JSON.",
    };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every((value) => typeof value === "string")
  ) {
    return { ok: false, error: "Headers must be a JSON object with string values." };
  }
  return { ok: true, headers: parsed as Record<string, string> };
}

export interface AcpSessionsController {
  /** "List sessions" / Refresh, or Load more with the page's cursor. */
  listSessions(scope: AcpSessionsScope, cursor?: string): Promise<void>;
  importSession(scope: AcpSessionsScope, session: AcpRegistrySession): Promise<void>;
  /** The caller has confirmed. */
  deleteSession(scope: AcpSessionsScope, session: AcpRegistrySession): Promise<void>;
  /** "List providers" / Refresh. */
  listProviders(scope: AcpSessionsScope): Promise<void>;
  updateDraft(scope: AcpSessionsScope, providerId: string, update: Partial<AcpProviderDraft>): void;
  saveProvider(scope: AcpSessionsScope, provider: AcpRegistryConfigurableProvider): Promise<void>;
  /** The caller has confirmed. */
  disableProvider(scope: AcpSessionsScope, provider: AcpRegistryConfigurableProvider): Promise<void>;
  logout(scope: AcpSessionsScope): Promise<void>;
}

export function createAcpSessions(deps: AcpSessionsDeps): AcpSessionsController {
  let state: AcpSessionsView | null = null;
  let generation = 0;
  let deletionsDuringList: Set<string> | null = null;
  let ownershipDuringList: Map<string, Pick<AcpRegistrySession, "importedThreadId" | "nativeHistoryPending">> | null = null;

  const hasScope = (environmentId: EnvironmentId, scope: AuthEnvironmentScope) =>
    sessionHasScope(deps.readSessionState(environmentId), scope);

  /** Makes `scope` the held one; a different scope starts empty and retires what was pending. */
  const enter = (scope: AcpSessionsScope): AcpSessionsView => {
    if (state !== null && state.key === acpScopeKey(scope)) return state;
    generation += 1;
    deletionsDuringList = null;
    ownershipDuringList = null;
    const sameInstance = state?.environmentId === scope.environmentId && state.instanceId === scope.instanceId;
    state = { ...emptyAcpSessionsView(scope), loggingOut: sameInstance && state?.loggingOut === true };
    return state;
  };

  const update = (patch: Partial<AcpSessionsView>) => {
    if (state === null) return;
    state = { ...state, ...patch };
    deps.publish(state);
  };

  const reportFailure = (title: string, result: ProviderCommandResult<unknown>) => {
    if (result._tag !== "Failure" || result.interrupted === true) return;
    const error = Cause.squash(result.cause);
    deps.notify({
      level: "error",
      title,
      description:
        error instanceof Error
          ? (T3State.ClientErrors.thrownErrorMessage(error) ?? error.message)
          : "The ACP operation failed.",
    });
  };

  const recordOwnership = (
    sessionId: string,
    ownership: Pick<AcpRegistrySession, "importedThreadId" | "nativeHistoryPending">,
  ) => {
    ownershipDuringList?.set(sessionId, ownership);
    if (state === null) return;
    update({
      sessions: state.sessions.map((candidate) =>
        candidate.sessionId === sessionId ? { ...candidate, ...ownership } : candidate,
      ),
    });
  };

  const listSessions: AcpSessionsController["listSessions"] = async (scope, cursor) => {
    const held = enter(scope);
    const captured = generation;
    if (scope.projectId === null || held.loading) return;
    const deletedSessionIds = new Set<string>();
    deletionsDuringList = deletedSessionIds;
    const ownershipUpdates = new Map<string, Pick<AcpRegistrySession, "importedThreadId" | "nativeHistoryPending">>();
    ownershipDuringList = ownershipUpdates;
    update({ loading: true });
    const result = await deps.listSessions({
      environmentId: scope.environmentId,
      input: {
        instanceId: scope.instanceId,
        projectId: scope.projectId,
        ...(cursor === undefined ? {} : { cursor }),
      },
    });
    if (captured !== generation) return;
    deletionsDuringList = null;
    ownershipDuringList = null;
    if (result._tag === "Success") {
      // A pending list can return a snapshot taken before a deletion or import completed.
      const listedSessions = result.value.sessions
        .filter((session) => !deletedSessionIds.has(session.sessionId))
        .map((session) => {
          const ownership = ownershipUpdates.get(session.sessionId);
          return ownership === undefined ? session : { ...session, ...ownership };
        });
      update({
        loading: false,
        sessions: cursor === undefined ? listedSessions : [...(state?.sessions ?? []), ...listedSessions],
        nextCursor: result.value.nextCursor ?? result.value.longNextCursor ?? null,
      });
      return;
    }
    update({ loading: false });
    reportFailure("Could not list ACP sessions", result);
  };

  const importSession: AcpSessionsController["importSession"] = async (scope, session) => {
    const held = enter(scope);
    const captured = generation;
    if (
      !hasScope(scope.environmentId, AuthOrchestrationOperateScope) ||
      scope.projectId === null ||
      held.importingSessionId !== null
    )
      return;
    update({ importingSessionId: session.sessionId });
    const result = await deps.importSession({
      environmentId: scope.environmentId,
      input: {
        instanceId: scope.instanceId,
        projectId: scope.projectId,
        sessionId: session.sessionId,
        title: session.title,
        updatedAt: session.updatedAt,
      },
    });
    if (captured !== generation) return;
    update({ importingSessionId: null });
    if (result._tag === "Success") {
      recordOwnership(session.sessionId, { importedThreadId: result.value.threadId, nativeHistoryPending: false });
      deps.notify({
        level: "success",
        title: result.value.imported ? "ACP session imported" : "ACP session already imported",
      });
      return;
    }
    const error = Cause.squash(result.cause);
    const threadId = isAcpRegistryOperationError(error) ? error.threadId : undefined;
    if (threadId !== undefined) {
      // The thread now owns the native session; only its history copy needs a retry.
      recordOwnership(session.sessionId, { importedThreadId: threadId, nativeHistoryPending: true });
    }
    reportFailure("Could not import ACP session", result);
  };

  const deleteSession: AcpSessionsController["deleteSession"] = async (scope, session) => {
    const held = enter(scope);
    const captured = generation;
    if (
      scope.projectId === null ||
      held.deletingSessionId !== null ||
      session.importedThreadId !== null ||
      !hasScope(scope.environmentId, AuthOrchestrationOperateScope)
    )
      return;
    update({ deletingSessionId: session.sessionId });
    const result = await deps.deleteSession({
      environmentId: scope.environmentId,
      input: { instanceId: scope.instanceId, projectId: scope.projectId, sessionId: session.sessionId },
    });
    if (captured !== generation) return;
    if (result._tag === "Success") {
      deletionsDuringList?.add(session.sessionId);
      update({
        deletingSessionId: null,
        sessions: (state?.sessions ?? []).filter((candidate) => candidate.sessionId !== session.sessionId),
      });
      return;
    }
    update({ deletingSessionId: null });
    reportFailure("Could not delete ACP session", result);
  };

  const listProviders = async (scope: AcpSessionsScope, resetProviderId?: string) => {
    const held = enter(scope);
    const captured = generation;
    if (scope.projectId === null || held.loadingProviders) return;
    update({ loadingProviders: true });
    const result = await deps.listProviders({
      environmentId: scope.environmentId,
      input: { instanceId: scope.instanceId, projectId: scope.projectId },
    });
    if (captured !== generation) return;
    if (result._tag === "Success") {
      const current = state?.drafts ?? {};
      update({
        loadingProviders: false,
        providers: result.value.providers,
        drafts: Object.fromEntries(
          result.value.providers.map((provider) => [
            provider.providerId,
            (resetProviderId !== undefined && provider.providerId !== resetProviderId
              ? current[provider.providerId]
              : undefined) ?? acpProviderDraft(provider),
          ]),
        ),
      });
      return;
    }
    update({ loadingProviders: false });
    reportFailure("Could not list ACP providers", result);
  };

  const updateDraft: AcpSessionsController["updateDraft"] = (scope, providerId, patch) => {
    const held = enter(scope);
    const provider = held.providers.find((candidate) => candidate.providerId === providerId);
    const draft = held.drafts[providerId] ?? (provider === undefined ? undefined : acpProviderDraft(provider));
    if (draft === undefined) return;
    update({ drafts: { ...held.drafts, [providerId]: { ...draft, ...patch } } });
  };

  const saveProvider: AcpSessionsController["saveProvider"] = async (scope, provider) => {
    const held = enter(scope);
    const captured = generation;
    if (
      !hasScope(scope.environmentId, AuthProvidersManageScope) ||
      scope.projectId === null ||
      held.savingProviderId !== null ||
      held.loadingProviders
    )
      return;
    const draft = held.drafts[provider.providerId];
    if (draft === undefined || draft.apiType.length === 0 || draft.baseUrl.length === 0) return;
    const parsedHeaders = parseProviderHeaders(draft.headers);
    if (!parsedHeaders.ok) {
      deps.notify({ level: "error", title: "Invalid provider headers", description: parsedHeaders.error });
      return;
    }
    const headers = parsedHeaders.headers;
    update({ savingProviderId: provider.providerId });
    const result = await deps.setProvider({
      environmentId: scope.environmentId,
      input: {
        instanceId: scope.instanceId,
        projectId: scope.projectId,
        providerId: provider.providerId,
        apiType: draft.apiType,
        baseUrl: draft.baseUrl,
        ...(headers === undefined ? {} : { headers }),
      },
    });
    if (captured !== generation) return;
    update({ savingProviderId: null });
    if (result._tag === "Success") {
      await listProviders(scope, provider.providerId);
      return;
    }
    reportFailure("Could not configure ACP provider", result);
  };

  const disableProvider: AcpSessionsController["disableProvider"] = async (scope, provider) => {
    const held = enter(scope);
    const captured = generation;
    if (
      scope.projectId === null ||
      held.savingProviderId !== null ||
      held.loadingProviders ||
      provider.required ||
      !hasScope(scope.environmentId, AuthProvidersManageScope)
    )
      return;
    update({ savingProviderId: provider.providerId });
    const result = await deps.disableProvider({
      environmentId: scope.environmentId,
      input: { instanceId: scope.instanceId, projectId: scope.projectId, providerId: provider.providerId },
    });
    if (captured !== generation) return;
    update({ savingProviderId: null });
    if (result._tag === "Success") {
      await listProviders(scope, provider.providerId);
      return;
    }
    reportFailure("Could not disable ACP provider", result);
  };

  const logout: AcpSessionsController["logout"] = async (scope) => {
    const held = enter(scope);
    if (held.loggingOut || !hasScope(scope.environmentId, AuthProvidersManageScope)) return;
    update({ loggingOut: true });
    const result = await deps.logout({ environmentId: scope.environmentId, input: { instanceId: scope.instanceId } });
    // Logging out is not project-scoped: it settles even when the project changed meanwhile.
    if (state?.environmentId === scope.environmentId && state.instanceId === scope.instanceId) {
      update({ loggingOut: false, ...(result._tag === "Success" ? { sessions: [], nextCursor: null } : {}) });
    }
    if (result._tag !== "Success") reportFailure("Could not log out of ACP agent", result);
  };

  return {
    listSessions,
    importSession,
    deleteSession,
    listProviders: (scope) => listProviders(scope),
    updateDraft,
    saveProvider,
    disableProvider,
    logout,
  };
}
