import { randomUUID } from "node:crypto";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  DEFAULT_RUNTIME_MODE,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  T3Shared,
  ThreadId,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadGroup,
  type ServerSettings,
  type T3State,
} from "../t3-bridge/index.ts";

export type DraftId = string;
export type DraftThreadEnvMode = "local" | "worktree";

export interface DraftThreadSession {
  readonly draftId: DraftId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly logicalProjectKey: string;
  /** The group this draft joins when sent ("New thread in group"): a group draft is its own draft of the project. */
  readonly group?: ThreadGroup;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly envMode: DraftThreadEnvMode;
  readonly startFromOrigin: boolean;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Composer text seeded before the user edits or submits it. Empty means the draft is reusable. */
  readonly initialPrompt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly status: "active" | "promoting";
}

export interface DraftThreadContextInput {
  /** Opens (or re-opens) the draft under this exact id instead of reusing a draft by project scope. */
  readonly draftId?: DraftId;
  readonly projectId: ProjectId | string;
  readonly environmentId: EnvironmentId | string;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly envMode?: DraftThreadEnvMode;
  readonly startFromOrigin?: boolean;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly initialPrompt?: string;
  readonly group?: ThreadGroup;
}

export interface DraftThreadConfigureInput {
  readonly projectId?: ProjectId | string;
  readonly environmentId?: EnvironmentId | string;
  readonly branch?: string | null;
  readonly worktreePath?: string | null;
  readonly envMode?: DraftThreadEnvMode;
  readonly startFromOrigin?: boolean;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly initialPrompt?: string;
}

export interface DraftThreadPromotionInput {
  readonly draftId: DraftId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly envMode: DraftThreadEnvMode;
  readonly startFromOrigin: boolean;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly initialPrompt: string;
  readonly createdAt: string;
}

export type CreateThreadWithOptions<A, E> = (
  input: DraftThreadPromotionInput,
) => Effect.Effect<A, E>;

export class InvalidDraftThreadContextError extends Schema.TaggedError<InvalidDraftThreadContextError>()(
  "InvalidDraftThreadContextError",
  {
    field: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid draft thread ${this.field}: ${this.reason}.`;
  }
}

export class DraftThreadNotFoundError extends Schema.TaggedError<DraftThreadNotFoundError>()(
  "DraftThreadNotFoundError",
  { draftId: Schema.String },
) {
  override get message(): string {
    return `Draft thread ${this.draftId} does not exist or has already been retired.`;
  }
}

export class DraftThreadAlreadyPromotingError extends Schema.TaggedError<DraftThreadAlreadyPromotingError>()(
  "DraftThreadAlreadyPromotingError",
  { draftId: Schema.String },
) {
  override get message(): string {
    return `Draft thread ${this.draftId} is already being promoted.`;
  }
}

export class EmptyDraftThreadPromptError extends Schema.TaggedError<EmptyDraftThreadPromptError>()(
  "EmptyDraftThreadPromptError",
  { draftId: Schema.String },
) {
  override get message(): string {
    return "Write a first prompt before creating the thread.";
  }
}

interface DraftThreadStoreState {
  readonly sessions: Readonly<Record<DraftId, DraftThreadSession>>;
  readonly draftIdByProjectScope: Readonly<Record<string, DraftId>>;
  readonly promotions: Readonly<Record<DraftId, DraftThreadPromotionInput>>;
}

const EMPTY_DRAFT_STORE_STATE: DraftThreadStoreState = {
  sessions: {},
  draftIdByProjectScope: {},
  promotions: {},
};

function scopeKey(environmentId: string, projectId: string): string {
  return `${environmentId}:${projectId}`;
}

/** The key a project's draft is mapped under: a group draft has its own, as web's `draftMappingKey`. */
function draftScopeKey(session: Pick<DraftThreadSession, "logicalProjectKey" | "group">): string {
  return session.group === undefined ? session.logicalProjectKey : `${session.logicalProjectKey}\ngroup:${session.group.id}`;
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function normalizeNullable(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function validateProjectTarget(input: {
  readonly projectId: string;
  readonly environmentId: string;
}): InvalidDraftThreadContextError | null {
  if (input.projectId.trim().length === 0) {
    return new InvalidDraftThreadContextError({ field: "projectId", reason: "must be non-blank" });
  }
  if (input.environmentId.trim().length === 0) {
    return new InvalidDraftThreadContextError({ field: "environmentId", reason: "must be non-blank" });
  }
  return null;
}

function patchSession(
  session: DraftThreadSession,
  patch: DraftThreadConfigureInput,
  now: string,
): DraftThreadSession {
  const projectId = patch.projectId === undefined ? session.projectId : ProjectId.make(String(patch.projectId));
  const environmentId =
    patch.environmentId === undefined ? session.environmentId : EnvironmentId.make(String(patch.environmentId));
  const projectChanged = projectId !== session.projectId || environmentId !== session.environmentId;
  const branch = hasOwn(patch, "branch")
    ? (normalizeNullable(patch.branch) ?? null)
    : projectChanged
      ? null
      : session.branch;
  const worktreePath = hasOwn(patch, "worktreePath")
    ? (normalizeNullable(patch.worktreePath) ?? null)
    : projectChanged
      ? null
      : session.worktreePath;
  const envMode = patch.envMode ?? (worktreePath === null ? session.envMode : "worktree");
  return {
    ...session,
    projectId,
    environmentId,
    logicalProjectKey: scopeKey(environmentId, projectId),
    branch,
    worktreePath,
    envMode,
    startFromOrigin: patch.startFromOrigin ?? session.startFromOrigin,
    ...(patch.modelSelection === undefined
      ? session.modelSelection === undefined
        ? {}
        : { modelSelection: session.modelSelection }
      : { modelSelection: patch.modelSelection }),
    runtimeMode: patch.runtimeMode ?? session.runtimeMode,
    interactionMode: patch.interactionMode ?? session.interactionMode,
    initialPrompt: patch.initialPrompt ?? session.initialPrompt,
    updatedAt: now,
  };
}

function creationInputFor(
  draft: DraftThreadSession,
  firstPrompt: string,
): DraftThreadPromotionInput {
  return {
    draftId: draft.draftId,
    threadId: draft.threadId,
    projectId: draft.projectId,
    environmentId: draft.environmentId,
    title: "New thread",
    branch: draft.branch,
    worktreePath: draft.worktreePath,
    envMode: draft.envMode,
    startFromOrigin: draft.startFromOrigin,
    ...(draft.modelSelection === undefined ? {} : { modelSelection: draft.modelSelection }),
    runtimeMode: draft.runtimeMode,
    interactionMode: draft.interactionMode,
    initialPrompt: firstPrompt,
    createdAt: draft.createdAt,
  };
}

export interface DraftThreadStore {
  readonly sessionsAtom: Atom.Atom<ReadonlyArray<DraftThreadSession>>;
  readonly promotionsAtom: Atom.Atom<Readonly<Record<DraftId, DraftThreadPromotionInput>>>;
  draftAtom(draftId: DraftId): Atom.Atom<DraftThreadSession | null>;
  openDraft(input: DraftThreadContextInput): Effect.Effect<DraftThreadSession, InvalidDraftThreadContextError>;
  configureDraft(
    draftId: DraftId,
    patch: DraftThreadConfigureInput,
  ): Effect.Effect<DraftThreadSession, InvalidDraftThreadContextError | DraftThreadNotFoundError>;
  setDraftPrompt(
    draftId: DraftId,
    prompt: string,
  ): Effect.Effect<DraftThreadSession, DraftThreadNotFoundError | InvalidDraftThreadContextError>;
  discardDraft(draftId: DraftId): Effect.Effect<void>;
  /** Puts a discarded session back as it was, with its project's draft mapping (web's Undo of Discarded). */
  restoreDraft(session: DraftThreadSession): Effect.Effect<void>;
  promoteDraftToThread<A, E>(
    draftId: DraftId,
    firstPrompt: string,
    createThreadWithOptions: CreateThreadWithOptions<A, E>,
  ): Effect.Effect<
    A,
    | DraftThreadNotFoundError
    | DraftThreadAlreadyPromotingError
    | EmptyDraftThreadPromptError
    | E
  >;
}

export interface CreateDraftThreadStoreOptions {
  readonly now?: () => Date;
  readonly makeDraftId?: () => DraftId;
  readonly makeThreadId?: () => ThreadId;
  readonly defaultRuntimeMode?: RuntimeMode;
  readonly defaultInteractionMode?: ProviderInteractionMode;
}

export function createDraftThreadStore(
  registry: AtomRegistry.AtomRegistry,
  options: CreateDraftThreadStoreOptions = {},
): DraftThreadStore {
  const now = () => (options.now ?? (() => new Date()))().toISOString();
  const makeDraftId = options.makeDraftId ?? (() => `draft-${randomUUID()}`);
  const makeThreadId = options.makeThreadId ?? (() => ThreadId.make(randomUUID()));
  const stateAtom = Atom.make<DraftThreadStoreState>(EMPTY_DRAFT_STORE_STATE).pipe(
    Atom.keepAlive,
    Atom.withLabel("tui:draft-threads:state"),
  );
  const sessionsAtom = Atom.make((get) =>
    Object.values(get(stateAtom).sessions).filter((session) => session.status !== "promoting"),
  ).pipe(Atom.withLabel("tui:draft-threads:sessions"));
  const promotionsAtom = Atom.make((get) => get(stateAtom).promotions).pipe(
    Atom.withLabel("tui:draft-threads:promotions"),
  );
  const draftFamily = Atom.family((draftId: DraftId) =>
    Atom.make((get) => get(stateAtom).sessions[draftId] ?? null).pipe(
      Atom.withLabel(`tui:draft-threads:draft:${draftId}`),
    ),
  );

  const removeDraft = (draftId: DraftId, promotion?: DraftThreadPromotionInput) => {
    registry.update(stateAtom, (state) => {
      const existing = state.sessions[draftId];
      if (existing === undefined) return state;
      const sessions = { ...state.sessions };
      delete sessions[draftId];
      const draftIdByProjectScope = { ...state.draftIdByProjectScope };
      if (draftIdByProjectScope[draftScopeKey(existing)] === draftId) {
        delete draftIdByProjectScope[draftScopeKey(existing)];
      }
      return {
        sessions,
        draftIdByProjectScope,
        promotions: promotion === undefined ? state.promotions : { ...state.promotions, [draftId]: promotion },
      };
    });
  };

  const store: DraftThreadStore = {
    sessionsAtom,
    promotionsAtom,
    draftAtom: (draftId) => draftFamily(draftId),

    openDraft(input) {
      return Effect.gen(function* () {
        const invalid = validateProjectTarget({
          projectId: String(input.projectId),
          environmentId: String(input.environmentId),
        });
        if (invalid !== null) return yield* invalid;
        const projectId = ProjectId.make(String(input.projectId));
        const environmentId = EnvironmentId.make(String(input.environmentId));
        const key = scopeKey(environmentId, projectId);
        const state = registry.get(stateAtom);
        const existingId = input.draftId ?? state.draftIdByProjectScope[draftScopeKey({ logicalProjectKey: key, ...(input.group === undefined ? {} : { group: input.group }) })];
        const existing = existingId === undefined ? undefined : state.sessions[existingId];
        if (existing !== undefined && (input.draftId !== undefined || existing.initialPrompt.trim().length === 0)) {
          const reused = patchSession(existing, input, now());
          registry.update(stateAtom, (current) => ({
            ...current,
            sessions: { ...current.sessions, [reused.draftId]: reused },
          }));
          return reused;
        }

        const branch = normalizeNullable(input.branch) ?? null;
        const worktreePath = normalizeNullable(input.worktreePath) ?? null;
        const envMode = input.envMode ?? (worktreePath === null ? "local" : "worktree");
        const timestamp = now();
        const draftId = input.draftId ?? makeDraftId();
        const session: DraftThreadSession = {
          draftId,
          threadId: makeThreadId(),
          projectId,
          environmentId,
          logicalProjectKey: key,
          ...(input.group === undefined ? {} : { group: input.group }),
          branch,
          worktreePath,
          envMode,
          startFromOrigin: input.startFromOrigin ?? false,
          ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
          runtimeMode: input.runtimeMode ?? options.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
          interactionMode: input.interactionMode ?? options.defaultInteractionMode ?? "default",
          initialPrompt: input.initialPrompt ?? "",
          createdAt: timestamp,
          updatedAt: timestamp,
          status: "active",
        };
        registry.update(stateAtom, (current) => ({
          ...current,
          sessions: { ...current.sessions, [draftId]: session },
          draftIdByProjectScope: { ...current.draftIdByProjectScope, [draftScopeKey(session)]: draftId },
        }));
        return session;
      });
    },

    configureDraft(draftId, patch) {
      return Effect.gen(function* () {
        const existing = registry.get(stateAtom).sessions[draftId];
        if (existing === undefined) return yield* new DraftThreadNotFoundError({ draftId });
        const nextProjectId = String(patch.projectId ?? existing.projectId);
        const nextEnvironmentId = String(patch.environmentId ?? existing.environmentId);
        const invalid = validateProjectTarget({
          projectId: nextProjectId,
          environmentId: nextEnvironmentId,
        });
        if (invalid !== null) return yield* invalid;
        const next = patchSession(existing, patch, now());
        registry.update(stateAtom, (state) => {
          const draftIdByProjectScope = { ...state.draftIdByProjectScope };
          if (draftIdByProjectScope[draftScopeKey(existing)] === draftId) {
            delete draftIdByProjectScope[draftScopeKey(existing)];
          }
          draftIdByProjectScope[draftScopeKey(next)] = draftId;
          return {
            ...state,
            sessions: { ...state.sessions, [draftId]: next },
            draftIdByProjectScope,
          };
        });
        return next;
      });
    },

    setDraftPrompt(draftId, prompt) {
      return store.configureDraft(draftId, { initialPrompt: prompt });
    },

    discardDraft(draftId) {
      return Effect.sync(() => removeDraft(draftId));
    },

    restoreDraft(session) {
      return Effect.sync(() =>
        registry.update(stateAtom, (state) => ({
          ...state,
          sessions: { ...state.sessions, [session.draftId]: session },
          draftIdByProjectScope: { ...state.draftIdByProjectScope, [draftScopeKey(session)]: state.draftIdByProjectScope[draftScopeKey(session)] ?? session.draftId },
        })),
      );
    },

    promoteDraftToThread(draftId, firstPrompt, createThreadWithOptions) {
      return Effect.gen(function* () {
        const draft = registry.get(stateAtom).sessions[draftId];
        if (draft === undefined) return yield* new DraftThreadNotFoundError({ draftId });
        if (draft.status === "promoting") {
          return yield* new DraftThreadAlreadyPromotingError({ draftId });
        }
        if (firstPrompt.trim().length === 0) {
          return yield* new EmptyDraftThreadPromptError({ draftId });
        }
        const promotion = creationInputFor(draft, firstPrompt);
        registry.update(stateAtom, (state) => ({
          ...state,
          sessions: {
            ...state.sessions,
            [draftId]: { ...draft, status: "promoting" as const, updatedAt: now() },
          },
        }));
        return yield* createThreadWithOptions(promotion).pipe(
          Effect.tap(() => Effect.sync(() => removeDraft(draftId, promotion))),
          Effect.tapError(() =>
            Effect.sync(() => {
              registry.update(stateAtom, (state) => {
                const current = state.sessions[draftId];
                if (current === undefined) return state;
                return {
                  ...state,
                  sessions: {
                    ...state.sessions,
                    [draftId]: { ...current, status: "active" as const, updatedAt: now() },
                  },
                };
              });
            }),
          ),
        );
      });
    },
  };
  return store;
}

export function promoteDraftToThread<A, E>(
  store: DraftThreadStore,
  draftId: DraftId,
  firstPrompt: string,
  createThreadWithOptions: CreateThreadWithOptions<A, E>,
) {
  return store.promoteDraftToThread(draftId, firstPrompt, createThreadWithOptions);
}

export interface NewDraftDefaultsInput {
  /** The target environment's server settings; the contract defaults apply before they load. */
  readonly serverSettings?: ServerSettings | null;
  readonly project?: T3State.ModelsState.EnvironmentProject | null;
  /** Explicit workspace root fallback when a newly created project has not yet hydrated into `rawProjects`. */
  readonly workspaceRoot?: string | null;
  readonly newProjectsRoot?: string | null;
  readonly projectHasThreads: boolean;
  readonly carryModelSelection?: ModelSelection | null;
  readonly carryInteractionMode?: ProviderInteractionMode | null;
  readonly providerDefaultModelSelection?: ModelSelection | null;
}

export interface NewDraftDefaults {
  readonly envMode: DraftThreadEnvMode;
  readonly startFromOrigin: boolean;
  /** The `newWorktreesStartFromOrigin` setting itself, for drafts whose workspace the user flips to worktree. */
  readonly newWorktreesStartFromOrigin: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly modelSelection?: ModelSelection;
}

/**
 * Upstream `useHandleNewThread` defaults for a fresh draft: project-scoped settings win over the
 * environment's, the model falls back project default -> carried-over -> provider default -> server
 * fallback, and a worktree draft starts from origin only when `newWorktreesStartFromOrigin` allows it.
 */
export function resolveNewDraftDefaults(input: NewDraftDefaultsInput): NewDraftDefaults {
  const serverSettings = input.serverSettings ?? DEFAULT_SERVER_SETTINGS;
  const project = input.project ?? null;
  const projectSettings = T3Shared.ProjectSettings.resolveProjectSettings(
    serverSettings,
    project?.id ?? null,
    project,
  );
  const envMode = T3Shared.ProjectSettings.resolveNewThreadEnvMode({
    projectSettings: T3Shared.ProjectSettings.resolveProjectSettings(
      serverSettings,
      project?.id ?? null,
      project,
      null,
    ),
    workspaceRoot: project?.workspaceRoot ?? input.workspaceRoot ?? null,
    newProjectsRoot: input.newProjectsRoot,
    projectHasThreads: input.projectHasThreads,
  });
  const modelSelection =
    projectSettings.settings.defaultModelSelection ??
    input.carryModelSelection ??
    input.providerDefaultModelSelection ??
    serverSettings.fallbackModelSelection ??
    undefined;
  return {
    envMode,
    startFromOrigin: envMode === "worktree" && projectSettings.settings.newWorktreesStartFromOrigin,
    newWorktreesStartFromOrigin: projectSettings.settings.newWorktreesStartFromOrigin,
    runtimeMode: projectSettings.settings.defaultRuntimeMode,
    interactionMode: input.carryInteractionMode ?? "default",
    ...(modelSelection === undefined || modelSelection === null ? {} : { modelSelection }),
  };
}
