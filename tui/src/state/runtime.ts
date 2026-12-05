import { createHash, randomBytes, randomUUID } from "node:crypto";

import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  T3Connection,
  T3State,
  T3WorkLog,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type {
  ActiveModal,
  ConnectionPhase,
  PendingApprovalItem,
  PendingUserInputItem,
  ThreadActivityStatus,
  ThreadFeedMessage,
  ThreadSummary,
  TuiAppActions,
  TuiAppState,
} from "../ui/types.ts";
import { makeNodeConnectionPlatformLayer } from "../platform/connectivity.ts";
import { discoverLocalT3Server, type DiscoverLocalT3ServerOptions } from "../platform/discovery.ts";
import { loadClientSettings, watchClientSettings } from "../platform/clientSettings.ts";
import { makeStorageLayer, resolveTuiStoragePaths } from "../platform/storage.ts";
import { formatMarkedText } from "../platform/i18n.ts";
import { installWebSocketPolyfillIfNeeded } from "../platform/websocketPolyfill.ts";
import { createInitialAppState, type TuiStore } from "./index.ts";

const EMPTY_CATALOG = Object.freeze({ isReady: false, entries: new Map() });

function createLocalCatalogAtoms<R, E>(runtime: Atom.AtomRuntime<T3Connection.EnvironmentRegistry.EnvironmentRegistry | R, E>) {
  const catalogAtom = runtime.atom(
    Stream.unwrap(
      T3Connection.EnvironmentRegistry.EnvironmentRegistry.pipe(
        Effect.map((registry) =>
          SubscriptionRef.changes(registry.entries).pipe(
            Stream.map((entries) => ({ isReady: true, entries })),
          ),
        ),
      ),
    ),
    { initialValue: EMPTY_CATALOG },
  );
  const catalogValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(get(catalogAtom), () => EMPTY_CATALOG),
  );
  const stateAtom = Atom.family((environmentId: EnvironmentId) =>
    runtime.atom(
      Stream.unwrap(
        T3Connection.EnvironmentRegistry.EnvironmentRegistry.pipe(
          Effect.map((registry) => registry.stateChanges(environmentId)),
        ),
      ),
      { initialValue: T3Connection.AVAILABLE_CONNECTION_STATE },
    ),
  );
  const stateValueAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(get(stateAtom(environmentId)), () => T3Connection.AVAILABLE_CONNECTION_STATE),
    ),
  );
  const retryNow = {
    run: (atomRegistry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
      Effect.scoped(
        AtomRegistry.mount(atomRegistry, runtime).pipe(
          Effect.andThen(AtomRegistry.getResult(atomRegistry, runtime)),
          Effect.flatMap((context) =>
            Effect.provide(
              T3Connection.EnvironmentRegistry.EnvironmentRegistry.pipe(
                Effect.flatMap((registry) => registry.retryNow(environmentId)),
              ),
              context,
            ),
          ),
        ),
      ),
  };
  return { catalogValueAtom, stateValueAtom, retryNow };
}

const layerCrypto = Layer.mergeAll(
  Layer.succeed(
    SecureRandom.SecureRandom,
    SecureRandom.make((length) => new Uint8Array(randomBytes(length))),
  ),
  Layer.succeed(
    Digest.Digest,
    Digest.Digest.of({
      digest: (algorithm, data) =>
        Effect.sync(() => new Uint8Array(createHash(algorithm.name).update(data).digest())),
      digestHex: (algorithm, data) =>
        Effect.sync(() => Hex.encode(createHash(algorithm.name).update(data).digest())),
    }),
  ),
);

function enabledEnvironmentIds(catalog: {
  readonly entries: ReadonlyMap<EnvironmentId, { readonly enabled: boolean; readonly unsupportedReason?: unknown }>;
}): EnvironmentId[] {
  return [...catalog.entries]
    .filter(([, entry]) => entry.enabled && entry.unsupportedReason === undefined)
    .map(([environmentId]) => environmentId);
}

function toTuiConnectionPhase(
  phase: string,
  stage: string | null,
  hasEnvironment: boolean,
): ConnectionPhase {
  if (phase === "connected") return "connected";
  if (phase === "connecting") return stage === "synchronizing" ? "connecting" : "authenticating";
  if (phase === "backoff") return "reconnecting";
  if (phase === "blocked") return "error";
  return hasEnvironment ? "connecting" : "discovering";
}

function statusOfThread(thread: {
  readonly runtime?: { readonly status?: string } | null;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly settledAt?: unknown;
  readonly failedAt?: unknown;
}): ThreadActivityStatus {
  if (thread.hasPendingApprovals === true) return "waiting_approval";
  if (thread.hasPendingUserInput === true) return "waiting_input";
  if (thread.failedAt != null || thread.runtime?.status === "failed") return "error";
  if (thread.runtime?.status != null && thread.runtime.status !== "idle") return "working";
  if (thread.settledAt != null) return "settled";
  return "idle";
}

function feedMessages(feed: ReadonlyArray<T3WorkLog.ThreadFeed.ThreadFeedEntry>): readonly ThreadFeedMessage[] {
  const messages: ThreadFeedMessage[] = [];
  for (const entry of feed) {
    if (entry.type === "message") {
      messages.push({
        id: entry.id,
        role: entry.message.role,
        text: entry.message.text,
        timestamp: entry.createdAt,
        streaming: entry.message.streaming,
      });
    } else if (entry.type === "sent-message") {
      messages.push({ id: entry.id, role: "user", text: entry.text, timestamp: entry.createdAt });
    } else if (entry.type === "activity-group") {
      const tools = entry.activities.map((activity) => ({
        id: activity.id,
        kind: activity.icon,
        title: activity.summary,
        ...(activity.detail === null ? {} : { detail: activity.detail }),
        status:
          activity.lifecycleStatus === "failed"
            ? ("failed" as const)
            : activity.live === true
              ? ("running" as const)
              : ("completed" as const),
      }));
      if (tools.length > 0) {
        messages.push({
          id: entry.id,
          role: "system",
          text: `${tools.length} tool activit${tools.length === 1 ? "y" : "ies"}`,
          timestamp: entry.createdAt,
          tools,
        });
      }
    }
  }
  return messages;
}

function pendingApprovalFrom(value: unknown): PendingApprovalItem | null {
  const requests = value as {
    readonly approvals?: ReadonlyArray<{
      readonly id: string;
      readonly title?: string;
      readonly detail?: string;
      readonly command?: string;
      readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    }>;
  } | null;
  const first = requests?.approvals?.[0];
  if (first === undefined) return null;
  return {
    id: first.id,
    title: first.title ?? "Approval required",
    ...(first.detail === undefined ? {} : { description: first.detail }),
    ...(first.command === undefined ? {} : { command: first.command }),
    options:
      first.options !== undefined && first.options.length > 0
        ? first.options
        : [
            { id: "approve", label: "Approve" },
            { id: "reject", label: "Reject" },
          ],
  };
}

function pendingInputFrom(value: unknown): PendingUserInputItem | null {
  const requests = value as {
    readonly userInputs?: ReadonlyArray<{
      readonly id: string;
      readonly prompt?: string;
      readonly questions?: ReadonlyArray<{
        readonly id: string;
        readonly prompt?: string;
        readonly question?: string;
        readonly choices?: ReadonlyArray<{ readonly id: string; readonly label: string; readonly description?: string }>;
      }>;
    }>;
  } | null;
  const first = requests?.userInputs?.[0];
  if (first === undefined) return null;
  const question = first.questions?.[0];
  return {
    id: first.id,
    prompt: question?.prompt ?? question?.question ?? first.prompt ?? "Input requested",
    ...(question?.choices === undefined ? {} : { choices: question.choices }),
  };
}

function errorText(error: unknown): string | undefined {
  if (error == null) return undefined;
  const marked = typeof error === "object" && error !== null && "i18nMessage" in error
    ? (error as { readonly i18nMessage?: unknown }).i18nMessage
    : undefined;
  if (Array.isArray(marked)) return formatMarkedText(marked as never);
  return error instanceof Error ? error.message : String(error);
}

export interface CreateLiveTuiStoreOptions extends DiscoverLocalT3ServerOptions {
  readonly fetchImpl?: typeof fetch;
  readonly discoveryPollMs?: number;
  readonly configDir?: string;
  readonly autoIssueLocalToken?: boolean;
  readonly watchSettings?: boolean;
  readonly onQuit?: () => void;
}

/**
 * Boots the real client-runtime connection stack and keeps a plain immutable TuiAppState
 * projection. The store intentionally starts with disconnected local state: discovery itself is
 * asynchronous through the platform registration stream, so a missing server never prevents the
 * UI process from rendering.
 */
export function createLiveTuiStore(options: CreateLiveTuiStoreOptions = {}): TuiStore {
  installWebSocketPolyfillIfNeeded();
  const env = options.env ?? process.env;
  const effectiveEnv =
    options.configDir === undefined ? env : { ...env, T3_TUI_CONFIG_DIR: options.configDir };
  const initialDiscovery = discoverLocalT3Server(options);
  const registry = AtomRegistry.make();
  const storagePaths = resolveTuiStoragePaths(effectiveEnv, options.configDir);
  const layerHost = Layer.mergeAll(
    T3Connection.layerRemoteHttpClient(((input: RequestInfo | URL, init?: RequestInit) => (options.fetchImpl ?? fetch)(input, init)) as unknown as typeof fetch),
    Socket.layerWebSocketConstructorGlobal,
    layerCrypto,
    makeStorageLayer(storagePaths),
    makeNodeConnectionPlatformLayer({
      ...options,
      env: effectiveEnv,
      configDir: storagePaths.rootDir,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      ...(options.discoveryPollMs === undefined ? {} : { pollMs: options.discoveryPollMs }),
      ...(options.autoIssueLocalToken === undefined
        ? {}
        : { autoIssueLocalToken: options.autoIssueLocalToken }),
    }),
  );
  const layerConnection = Layer.mergeAll(
    T3State.ShellState.ShellSnapshotLoader.layer,
    T3State.ThreadsState.BoundedThreadSnapshotLoader.layer,
    T3State.ThreadsState.ThreadHistoryController.layer,
  ).pipe(
    Layer.provideMerge(T3Connection.Connection.layerWithOptions({
      omitKeybindings: true,
      usageLimitSources: true,
      usageLimitsCommand: true,
      providerCatalogsOnDemand: true,
      providerCatalogDigests: true,
      providerStatusDeltas: true,
      directWebSocketHeaders: false,
      pingInterval: "10 seconds",
    })),
    Layer.provideMerge(layerHost),
  );
  const runtime = Atom.runtime(layerConnection as Layer.Layer<any, any, any>);
  const catalog = createLocalCatalogAtoms(runtime);
  const shell = T3State.ShellState.createEnvironmentShellAtoms(runtime);
  const server = T3State.ServerState.createServerEnvironmentAtoms(
    runtime,
    {
      initialConfigValueAtom: () => Atom.make(null),
      omitKeybindings: true,
      usageLimitSources: true,
      usageLimitsCommand: true,
      providerCatalogsOnDemand: true,
      providerCatalogDigests: true,
      providerStatusDeltas: true,
    },
  );
  const snapshotAtom = (environmentId: EnvironmentId) =>
    Atom.make((get) => Option.getOrNull(get(shell.stateValueAtom(environmentId)).snapshot));
  const projects = T3State.ProjectsState.createEnvironmentProjectAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    snapshotAtom,
    serverConfigValueAtom: server.configValueAtom,
  });
  const threads = T3State.ThreadsState.createEnvironmentThreadShellAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    connectionPhaseAtom: (environmentId) =>
      Atom.make((get) => T3Connection.presentConnectionState(get(catalog.stateValueAtom(environmentId))).phase),
    snapshotAtom,
    hiddenThreadTagsAtom: server.hiddenThreadTagsAtom,
  });
  const threadStates = T3State.ThreadsState.createEnvironmentThreadStateAtoms(runtime);
  const threadDetails = T3State.ThreadsState.createEnvironmentThreadDetailAtoms(threadStates.stateAtom);
  const commands = T3State.ThreadsState.createThreadEnvironmentAtoms(
    runtime,
    snapshotAtom,
    shell.statusAtom,
    shell.commandHistoryAtom,
  );

  const toTuiDiffLayout = (layout: string): "unified" | "split" =>
    layout === "split" ? "split" : "unified";
  const initial = createInitialAppState();
  const initialClientSettings = loadClientSettings(effectiveEnv).settings;
  const uiAtom = Atom.make({
    activeProjectId: null as string | null,
    activeThreadId: null as string | null,
    composerDraft: "",
    sidebarVisible: initial.sidebarVisible,
    diffDrawerVisible: initial.diffDrawerVisible,
    modal: initial.modal as ActiveModal,
    diffLayout: toTuiDiffLayout(initialClientSettings.diffLayout),
    selectedModel: undefined as string | undefined,
    toolCollapse: new Map<string, boolean>(),
  }).pipe(Atom.keepAlive);
  const feedCache = T3WorkLog.ThreadFeed.createThreadFeedCache();
  const stopWatchingSettings =
    options.watchSettings === false
      ? () => undefined
      : watchClientSettings((result) => {
          const nextLayout = toTuiDiffLayout(result.settings.diffLayout);
          registry.update(uiAtom, (ui) =>
            ui.diffLayout === nextLayout ? ui : { ...ui, diffLayout: nextLayout },
          );
        }, effectiveEnv);

  const projectionAtom = Atom.make((get): TuiAppState => {
    const ui = get(uiAtom);
    const catalogValue = get(catalog.catalogValueAtom);
    const environmentIds = enabledEnvironmentIds(catalogValue);
    const firstEnvironmentId = environmentIds[0];
    const connectionState = firstEnvironmentId === undefined
      ? T3Connection.AVAILABLE_CONNECTION_STATE
      : get(catalog.stateValueAtom(firstEnvironmentId));
    const shellState = firstEnvironmentId === undefined
      ? null
      : get(shell.stateValueAtom(firstEnvironmentId));
    const serverConfig = firstEnvironmentId === undefined
      ? null
      : get(server.configValueAtom(firstEnvironmentId));
    const projectRows = get(projects.projectsAtom);
    const threadRows = get(threads.navigationThreadShellsAtom);

    const projectSummaries = projectRows.map((project) => ({
      id: project.id,
      title: project.title,
      ...(project.workspaceRoot === undefined ? {} : { workspaceRoot: project.workspaceRoot }),
      environmentId: project.environmentId,
      threadIds: [] as readonly string[],
    }));
    const threadSummaries: ThreadSummary[] = threadRows.map((thread) => ({
      id: thread.id,
      projectId: thread.projectId,
      environmentId: thread.environmentId,
      title: thread.title,
      ...(thread.branch == null ? {} : { branch: thread.branch }),
      ...(thread.modelSelection?.model === undefined
        ? {}
        : { modelLabel: String(thread.modelSelection.model) }),
      status: statusOfThread(thread),
      updatedAt: typeof thread.updatedAt === "string" ? thread.updatedAt : new Date().toISOString(),
      unreadCount: 0,
    }));
    const projectsWithThreads = projectSummaries.map((project) => ({
      ...project,
      threadIds: threadSummaries
        .filter((thread) => thread.projectId === project.id && thread.environmentId === project.environmentId)
        .map((thread) => thread.id),
    }));

    const activeProjectId = ui.activeProjectId ?? projectsWithThreads[0]?.id ?? null;
    const threadsInProject = activeProjectId === null
      ? threadSummaries
      : threadSummaries.filter((thread) => thread.projectId === activeProjectId);
    const selectedSummary = ui.activeThreadId === null
      ? undefined
      : threadSummaries.find((thread) => thread.id === ui.activeThreadId);
    const activeThreadSummary = selectedSummary ?? threadsInProject[0] ?? threadSummaries[0];

    let messages: readonly ThreadFeedMessage[] = [];
    let pendingApproval: PendingApprovalItem | null = null;
    let pendingUserInput: PendingUserInputItem | null = null;
    if (activeThreadSummary !== undefined) {
      const ref = {
        environmentId: activeThreadSummary.environmentId as EnvironmentId,
        threadId: activeThreadSummary.id as ThreadId,
      };
      const visibleTurnItems = get(threadDetails.visibleTurnItemsAtom(ref));
      messages = feedMessages(T3WorkLog.ThreadFeed.buildThreadFeed(visibleTurnItems, { cache: feedCache }));
      const pending = get(threadDetails.pendingRequestsAtom(ref)) as {
        readonly approval?: unknown;
        readonly userInput?: unknown;
        readonly approvals?: unknown;
        readonly userInputs?: unknown;
      } | null;
      pendingApproval = pendingApprovalFrom({
        approvals: Array.isArray(pending?.approvals)
          ? pending.approvals
          : pending?.approval === undefined || pending.approval === null
            ? []
            : [pending.approval],
      });
      pendingUserInput = pendingInputFrom({
        userInputs: Array.isArray(pending?.userInputs)
          ? pending.userInputs
          : pending?.userInput === undefined || pending.userInput === null
            ? []
            : [pending.userInput],
      });
    }

    const shellError = shellState === null ? undefined : errorText(Option.getOrNull(shellState.error));
    const connectionError = errorText(connectionState.lastFailure) ?? shellError;
    const availableModels = (serverConfig?.providers ?? []).flatMap((provider) =>
      (provider.models ?? []).map((model) => model.slug),
    );
    const phase = toTuiConnectionPhase(
      connectionState.phase,
      connectionState.stage,
      firstEnvironmentId !== undefined,
    );
    const serverOrigin = initialDiscovery?.origin;
    return {
      connection: {
        phase,
        ...(serverOrigin === undefined ? {} : { serverOrigin }),
        ...(firstEnvironmentId === undefined || serverConfig === null
          ? {}
          : {
              environmentName: serverConfig.environment.label,
            }),
        ...(connectionError === undefined || phase === "connected" ? {} : { errorMessage: connectionError }),
      },
      projects: projectsWithThreads,
      threads: threadSummaries,
      activeProjectId,
      activeThreadId: activeThreadSummary?.id ?? null,
      messages,
      pendingApproval,
      pendingUserInput,
      diffFiles: [],
      settings: {
        ...(serverOrigin === undefined ? {} : { serverOrigin }),
        ...(firstEnvironmentId === undefined || serverConfig === null
          ? {}
          : {
              environmentName: serverConfig.environment.label,
            }),
        ...(ui.selectedModel === undefined ? {} : { defaultModel: ui.selectedModel }),
        availableModels,
        themeName: "default",
        diffLayout: ui.diffLayout,
        autoSyncEnabled: true,
      },
      sidebarVisible: ui.sidebarVisible,
      diffDrawerVisible: ui.diffDrawerVisible,
      modal: ui.modal,
      composerDraft: ui.composerDraft,
      statusHint: initial.statusHint,
    };
  });

  let state = registry.get(projectionAtom);
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const stopProjection = registry.subscribe(
    projectionAtom,
    (next) => {
      state = next;
      emit();
    },
    { immediate: true },
  );
  void randomUUID; // keeps Bun's crypto path warm; SecureRandom supplies command ids in normal use.

  type UiState = {
    readonly activeProjectId: string | null;
    readonly activeThreadId: string | null;
    readonly composerDraft: string;
    readonly sidebarVisible: boolean;
    readonly diffDrawerVisible: boolean;
    readonly modal: ActiveModal;
    readonly diffLayout: "unified" | "split";
    readonly selectedModel: string | undefined;
    readonly toolCollapse: Map<string, boolean>;
  };
  const updateUi = (updater: (ui: UiState) => UiState) => {
    registry.update(uiAtom, updater);
  };
  const activeRefs = () => {
    const current = state;
    const thread = current.threads.find((value) => value.id === current.activeThreadId);
    return {
      project: current.projects.find((value) => value.id === current.activeProjectId),
      thread,
    };
  };
  const commandTarget = (input: object) => {
    const { thread, project } = activeRefs();
    const environmentId = (thread?.environmentId ?? project?.environmentId) as EnvironmentId | undefined;
    return environmentId === undefined ? undefined : { environmentId, input };
  };
  const voidCommand = (
    command: { readonly run: (registry: AtomRegistry.AtomRegistry, target: never) => Effect.Effect<unknown, unknown> },
    target: object | undefined,
  ) => {
    if (target === undefined) return;
    void Effect.runPromise(command.run(registry, target as never)).catch(() => undefined);
  };

  const actions: TuiAppActions = {
    selectProject(projectId) {
      updateUi((ui) => ({ ...ui, activeProjectId: projectId, activeThreadId: null }));
    },
    selectThread(threadId) {
      updateUi((ui) => ({ ...ui, activeThreadId: threadId }));
    },
    createThread(projectId) {
      const project = state.projects.find((value) => value.id === projectId);
      if (project === undefined) return;
      const input = {
        threadId: randomUUID() as ThreadId,
        projectId: project.id as ProjectId,
        title: "New thread",
        modelSelection: { kind: "default" },
        runtimeMode: "sandbox",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      };
      voidCommand(commands.create as never, {
        environmentId: project.environmentId as EnvironmentId,
        input,
      });
    },
    submitComposer(text) {
      const trimmed = text.trim();
      const { thread } = activeRefs();
      if (trimmed.length === 0 || thread === undefined) return;
      updateUi((ui) => ({ ...ui, composerDraft: "" }));
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        message: {
          messageId: randomUUID(),
          role: "user",
          text: trimmed,
          attachments: [],
        },
        runtimeMode: "sandbox",
        interactionMode: "default",
      });
      voidCommand(commands.startTurn as never, target);
    },
    updateComposerDraft(text) {
      updateUi((ui) => ({ ...ui, composerDraft: text }));
    },
    respondApproval(approvalId, optionId) {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        requestId: approvalId,
        decision: optionId === "reject" || optionId === "deny" ? "deny" : "approve",
      });
      voidCommand(commands.respondToApproval as never, target);
    },
    respondUserInput(inputId, answer) {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        requestId: inputId,
        answers: { answer },
      });
      voidCommand(commands.respondToUserInput as never, target);
    },
    toggleToolCard(toolId) {
      updateUi((ui) => {
        const toolCollapse = new Map(ui.toolCollapse);
        toolCollapse.set(toolId, !(toolCollapse.get(toolId) ?? false));
        return { ...ui, toolCollapse };
      });
    },
    toggleSidebar() {
      updateUi((ui) => ({ ...ui, sidebarVisible: !ui.sidebarVisible }));
    },
    toggleDiffDrawer() {
      updateUi((ui) => ({ ...ui, diffDrawerVisible: !ui.diffDrawerVisible }));
    },
    setModal(modal) {
      updateUi((ui) => ({ ...ui, modal }));
    },
    updateDiffLayout(layout) {
      updateUi((ui) => ({ ...ui, diffLayout: layout }));
    },
    selectModel(model) {
      updateUi((ui) => ({ ...ui, selectedModel: model }));
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        modelSelection: { kind: "custom", model },
      });
      voidCommand(commands.setModelSelection as never, target);
    },
    reconnect() {
      const first = state.projects[0]?.environmentId ?? state.threads[0]?.environmentId;
      if (first !== undefined) {
        void Effect.runPromise(catalog.retryNow.run(registry, first as EnvironmentId)).catch(() => undefined);
      }
    },
    quit() {
      options.onQuit?.();
    },
  };

  return {
    registry,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions,
    dispose() {
      stopWatchingSettings();
      stopProjection();
      listeners.clear();
      registry.dispose();
    },
  };
}
