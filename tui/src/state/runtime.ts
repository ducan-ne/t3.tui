import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
  ComposerInteractionMode,
  ComposerRuntimeMode,
  ConnectionPhase,
  DiffFileEntry,
  PendingApprovalItem,
  PendingUserInputItem,
  ProviderModelOption,
  ThreadActivityStatus,
  ThreadFeedMessage,
  ThreadSummary,
  TuiAppActions,
  TuiAppState,
  WorkspaceViewKind,
} from "../ui/types.ts";
import { parsePatch } from "../diff/parser.ts";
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

interface PersistedLayoutPrefs {
  readonly sidebarWidth?: number;
  readonly diffDrawerWidth?: number;
}

function loadLayoutPrefs(path: string): PersistedLayoutPrefs {
  try {
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<PersistedLayoutPrefs>;
    return {
      ...(typeof parsed.sidebarWidth === "number" && Number.isFinite(parsed.sidebarWidth)
        ? { sidebarWidth: parsed.sidebarWidth }
        : {}),
      ...(typeof parsed.diffDrawerWidth === "number" && Number.isFinite(parsed.diffDrawerWidth)
        ? { diffDrawerWidth: parsed.diffDrawerWidth }
        : {}),
    };
  } catch {
    return {};
  }
}

function saveLayoutPrefs(path: string, prefs: PersistedLayoutPrefs): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(prefs, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // Best-effort permission tightening
    }
    renameSync(tmp, path);
  } catch {
    // Non-fatal: layout persists in-memory even if disk write fails
  }
}

function splitRawUnifiedDiffByFile(rawDiff: string): readonly DiffFileEntry[] {
  const trimmed = rawDiff.trim();
  if (trimmed.length === 0) return [];
  const rawChunks = rawDiff
    .split(/(?=^diff --git )/m)
    .map((chunk) => chunk.trimEnd())
    .filter((chunk) => chunk.trim().length > 0);
  const parsedFiles = parsePatch(rawDiff);
  if (parsedFiles.length === 0) return [];
  return parsedFiles.map((file, index) => ({
    path: file.path,
    ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
    additions: file.additions,
    deletions: file.deletions,
    patch: rawChunks[index] ?? rawDiff,
  }));
}

function extractCheckpointDiffFiles(
  fullDiffText: string | null,
  checkpoints: readonly T3State.ThreadCheckpointsState.ThreadCheckpointSummary[],
): readonly DiffFileEntry[] {
  if (fullDiffText !== null && fullDiffText.trim().length > 0) {
    const parsed = splitRawUnifiedDiffByFile(fullDiffText);
    if (parsed.length > 0) return parsed;
  }
  const latest = checkpoints.at(-1);
  if (!latest || latest.files.length === 0) return [];
  return latest.files.map((file) => ({
    path: file.path,
    additions: file.additions,
    deletions: file.deletions,
    patch: "",
  }));
}

function statusFromListStatus(
  listStatus: T3State.ThreadStatusState.ThreadListStatus,
  settledAt: unknown,
): ThreadActivityStatus {
  switch (listStatus) {
    case "approval":
      return "waiting_approval";
    case "input":
    case "request":
      return "waiting_input";
    case "failed":
    case "limited":
      return "error";
    case "working":
    case "preparing":
    case "waiting":
      return "working";
    default:
      return settledAt != null ? "settled" : "idle";
  }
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
  const orchestration = T3State.OrchestrationState.createOrchestrationEnvironmentAtoms(runtime, {
    shellState: shell.stateValueAtom,
  });
  const filesystem = T3State.FilesystemState.createFilesystemEnvironmentAtoms(runtime);

  const toTuiDiffLayout = (layout: string): "unified" | "split" =>
    layout === "split" ? "split" : "unified";
  const layoutPrefsPath = join(storagePaths.rootDir, "layout.json");
  const initialLayoutPrefs = loadLayoutPrefs(layoutPrefsPath);
  const initial = createInitialAppState();
  const initialClientSettings = loadClientSettings(effectiveEnv).settings;
  const uiAtom = Atom.make({
    activeProjectId: null as string | null,
    activeThreadId: null as string | null,
    activeView: "threads" as WorkspaceViewKind,
    composerDraft: "",
    sidebarVisible: initial.sidebarVisible,
    sidebarWidth: initialLayoutPrefs.sidebarWidth as number | undefined,
    diffDrawerVisible: initial.diffDrawerVisible,
    diffDrawerWidth: initialLayoutPrefs.diffDrawerWidth as number | undefined,
    terminalDrawerVisible: false,
    terminalHeightRows: undefined as number | undefined,
    modal: initial.modal as ActiveModal,
    diffLayout: toTuiDiffLayout(initialClientSettings.diffLayout),
    selectedProvider: undefined as string | undefined,
    selectedModel: undefined as string | undefined,
    selectedEffort: undefined as string | undefined,
    runtimeMode: "sandbox" as ComposerRuntimeMode,
    interactionMode: "default" as ComposerInteractionMode,
    workspaceBrowseQuery: "",
    clientSettings: initialClientSettings,
    toolCollapse: new Map<string, boolean>(),
  }).pipe(Atom.keepAlive);
  const feedCache = T3WorkLog.ThreadFeed.createThreadFeedCache();
  const stopWatchingSettings =
    options.watchSettings === false
      ? () => undefined
      : watchClientSettings((result) => {
          const nextLayout = toTuiDiffLayout(result.settings.diffLayout);
          registry.update(uiAtom, (ui) => ({
            ...ui,
            diffLayout: nextLayout,
            clientSettings: result.settings,
          }));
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
    const threadSummaries: ThreadSummary[] = threadRows.map((thread) => {
      const listStatus = T3State.ThreadStatusState.resolveThreadListRowStatus(thread);
      const unseenCompletion = T3State.ThreadStatusState.hasUnseenCompletion(thread);
      const rawProvider = (thread.modelSelection as { readonly provider?: string } | null | undefined)?.provider;
      const rawPinnedAt = (thread as { readonly pinnedAt?: unknown }).pinnedAt;
      const rawArchivedAt = (thread as { readonly archivedAt?: unknown }).archivedAt;
      const rawSnoozedUntil = (thread as { readonly snoozedUntil?: string | null }).snoozedUntil;
      const rawWorktreePath = (thread as { readonly worktreePath?: string | null }).worktreePath;
      return {
        id: thread.id,
        projectId: thread.projectId,
        environmentId: thread.environmentId,
        title: thread.title,
        ...(thread.branch == null ? {} : { branch: thread.branch }),
        ...(rawWorktreePath == null ? {} : { worktreePath: rawWorktreePath }),
        ...(rawProvider === undefined ? {} : { provider: String(rawProvider) }),
        ...(thread.modelSelection?.model === undefined
          ? {}
          : { modelLabel: String(thread.modelSelection.model) }),
        status: statusFromListStatus(listStatus, thread.settledAt),
        listStatus,
        ...(rawPinnedAt != null ? { pinned: true } : {}),
        ...(rawArchivedAt != null ? { archived: true } : {}),
        ...(rawSnoozedUntil !== undefined ? { snoozedUntil: rawSnoozedUntil } : {}),
        ...(unseenCompletion ? { unseenCompletion: true } : {}),
        updatedAt: typeof thread.updatedAt === "string" ? thread.updatedAt : new Date().toISOString(),
        unreadCount: unseenCompletion ? 1 : 0,
      };
    });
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
    let feedEntries: readonly T3WorkLog.ThreadFeed.ThreadFeedEntry[] = [];
    let checkpoints: readonly T3State.ThreadCheckpointsState.ThreadCheckpointSummary[] = [];
    let diffFiles: readonly DiffFileEntry[] = [];
    let activeRunActive = false;
    let canStopRun = false;
    let hasEarlierHistory = false;
    let pendingApproval: PendingApprovalItem | null = null;
    let pendingUserInput: PendingUserInputItem | null = null;
    if (activeThreadSummary !== undefined) {
      const ref = {
        environmentId: activeThreadSummary.environmentId as EnvironmentId,
        threadId: activeThreadSummary.id as ThreadId,
      };
      const visibleTurnItems = get(threadDetails.visibleTurnItemsAtom(ref));
      feedEntries = T3WorkLog.ThreadFeed.buildThreadFeed(visibleTurnItems, { cache: feedCache });
      messages = feedMessages(feedEntries).map((message) =>
        message.tools
          ? {
              ...message,
              tools: message.tools.map((tool) => {
                const toggled = ui.toolCollapse.get(tool.id);
                return toggled === undefined ? tool : { ...tool, collapsed: !toggled };
              }),
            }
          : message,
      );
      checkpoints = get(threadDetails.checkpointSummariesAtom(ref));
      const latestTurnCount = checkpoints.at(-1)?.checkpointTurnCount ?? 0;
      let fullDiffText: string | null = null;
      if (latestTurnCount > 0) {
        const diffResult = AsyncResult.getOrElse(
          get(
            orchestration.fullThreadDiff({
              environmentId: ref.environmentId,
              input: {
                threadId: ref.threadId,
                toTurnCount: latestTurnCount,
                ignoreWhitespace: false,
              },
            }),
          ),
          () => null,
        );
        if (diffResult !== null) {
          const repoDiffs = (diffResult.repositories ?? [])
            .map((repo) => repo.diff)
            .filter((patch) => patch.trim().length > 0);
          const combined = [diffResult.diff, ...repoDiffs]
            .filter((patch) => patch.trim().length > 0)
            .join("\n");
          fullDiffText = combined.length > 0 ? combined : null;
        }
      }
      diffFiles = extractCheckpointDiffFiles(fullDiffText, checkpoints);

      const queueWorkflow = get(threadDetails.queueWorkflowAtom(ref));
      const runStop = get(threadDetails.runStopAtom(ref));
      activeRunActive = queueWorkflow?.activeRun != null || activeThreadSummary.status === "working";
      canStopRun = activeRunActive && runStop?.state !== "stopping";
      const history = get(threadDetails.historyAtom(ref));
      hasEarlierHistory = Boolean((history as { readonly hasEarlier?: boolean } | null)?.hasEarlier);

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

    const activeProject = projectsWithThreads.find((project) => project.id === activeProjectId);
    let workspaceFiles: readonly string[] = [];
    if (firstEnvironmentId !== undefined && activeProject?.workspaceRoot) {
      const browseResult = AsyncResult.getOrElse(
        get(
          filesystem.browse({
            environmentId: activeProject.environmentId as EnvironmentId,
            input: {
              partialPath: ui.workspaceBrowseQuery.trim() || ".",
              cwd: activeProject.workspaceRoot,
            } as never,
          }),
        ),
        () => null,
      );
      if (browseResult && Array.isArray(browseResult.entries)) {
        workspaceFiles = browseResult.entries.slice(0, 64).map((entry) => entry.name);
      }
    }

    const shellError = shellState === null ? undefined : errorText(Option.getOrNull(shellState.error));
    const connectionError = errorText(connectionState.lastFailure) ?? shellError;
    const providerModels: ProviderModelOption[] = (serverConfig?.providers ?? []).flatMap((provider) =>
      (provider.models ?? []).map((model) => ({
        provider: String((provider as { readonly provider?: string }).provider ?? "default"),
        providerLabel: String(
          (provider as { readonly label?: string; readonly provider?: string }).label ??
            (provider as { readonly provider?: string }).provider ??
            "Provider",
        ),
        model: model.slug,
        label: String((model as { readonly name?: string }).name ?? model.slug),
      })),
    );
    const availableModels = providerModels.map((entry) => entry.model);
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
      activeView: ui.activeView,
      messages,
      feedEntries,
      checkpoints,
      activeRunActive,
      canStopRun,
      hasEarlierHistory,
      workspaceFiles,
      pendingApproval,
      pendingUserInput,
      diffFiles,
      settings: {
        ...(serverOrigin === undefined ? {} : { serverOrigin }),
        ...(firstEnvironmentId === undefined || serverConfig === null
          ? {}
          : {
              environmentName: serverConfig.environment.label,
            }),
        ...(ui.selectedProvider === undefined ? {} : { defaultProvider: ui.selectedProvider }),
        ...(ui.selectedModel === undefined ? {} : { defaultModel: ui.selectedModel }),
        availableModels,
        providerModels,
        themeName: "default",
        diffLayout: ui.diffLayout,
        autoSyncEnabled: true,
      },
      serverConfig,
      clientSettings: ui.clientSettings,
      composerControls: {
        ...(ui.selectedProvider === undefined ? {} : { provider: ui.selectedProvider }),
        ...(ui.selectedModel === undefined ? {} : { model: ui.selectedModel }),
        ...(ui.selectedEffort === undefined ? {} : { effort: ui.selectedEffort }),
        runtimeMode: ui.runtimeMode,
        interactionMode: ui.interactionMode,
      },
      sidebarVisible: ui.sidebarVisible,
      ...(ui.sidebarWidth === undefined ? {} : { sidebarWidth: ui.sidebarWidth }),
      diffDrawerVisible: ui.diffDrawerVisible,
      ...(ui.diffDrawerWidth === undefined ? {} : { diffDrawerWidth: ui.diffDrawerWidth }),
      terminalDrawerVisible: ui.terminalDrawerVisible,
      ...(ui.terminalHeightRows === undefined ? {} : { terminalHeightRows: ui.terminalHeightRows }),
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
    readonly activeView: WorkspaceViewKind;
    readonly composerDraft: string;
    readonly sidebarVisible: boolean;
    readonly sidebarWidth: number | undefined;
    readonly diffDrawerVisible: boolean;
    readonly diffDrawerWidth: number | undefined;
    readonly terminalDrawerVisible: boolean;
    readonly terminalHeightRows: number | undefined;
    readonly modal: ActiveModal;
    readonly diffLayout: "unified" | "split";
    readonly selectedProvider: string | undefined;
    readonly selectedModel: string | undefined;
    readonly selectedEffort: string | undefined;
    readonly runtimeMode: ComposerRuntimeMode;
    readonly interactionMode: ComposerInteractionMode;
    readonly workspaceBrowseQuery: string;
    readonly clientSettings: typeof initialClientSettings;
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
      const currentUi = registry.get(uiAtom);
      updateUi((ui) => ({ ...ui, composerDraft: "" }));
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        message: {
          messageId: randomUUID(),
          role: "user",
          text: trimmed,
          attachments: [],
        },
        runtimeMode: currentUi.runtimeMode,
        interactionMode: currentUi.interactionMode,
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
      const matched = state.settings.providerModels?.find((entry) => entry.model === model);
      const provider = matched?.provider;
      updateUi((ui) => ({
        ...ui,
        selectedModel: model,
        ...(provider === undefined ? {} : { selectedProvider: provider }),
      }));
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        modelSelection: provider
          ? { kind: "custom", provider, model }
          : { kind: "custom", model },
      });
      voidCommand(commands.setModelSelection as never, target);
    },
    selectProviderModel(provider, model) {
      updateUi((ui) => ({ ...ui, selectedProvider: provider, selectedModel: model }));
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        modelSelection: { kind: "custom", provider, model },
      });
      voidCommand(commands.setModelSelection as never, target);
    },
    resizeSidebar(columns) {
      const clamped = Math.max(18, Math.min(56, Math.round(columns)));
      updateUi((ui) => {
        saveLayoutPrefs(layoutPrefsPath, {
          sidebarWidth: clamped,
          ...(ui.diffDrawerWidth === undefined ? {} : { diffDrawerWidth: ui.diffDrawerWidth }),
        });
        return { ...ui, sidebarWidth: clamped };
      });
    },
    resizeDiffDrawer(columns) {
      const clamped = Math.max(32, Math.min(120, Math.round(columns)));
      updateUi((ui) => {
        saveLayoutPrefs(layoutPrefsPath, {
          ...(ui.sidebarWidth === undefined ? {} : { sidebarWidth: ui.sidebarWidth }),
          diffDrawerWidth: clamped,
        });
        return { ...ui, diffDrawerWidth: clamped };
      });
    },
    toggleTerminalDrawer() {
      updateUi((ui) => ({ ...ui, terminalDrawerVisible: !ui.terminalDrawerVisible }));
    },
    setActiveView(activeView) {
      updateUi((ui) => ({ ...ui, activeView }));
    },
    stopActiveRun() {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({ threadId: thread.id as ThreadId });
      voidCommand(commands.interruptTurn as never, target);
    },
    loadEarlierHistory() {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({ threadId: thread.id as ThreadId });
      voidCommand(commands.loadEarlierHistory as never, target);
    },
    pinThread(threadId, pinned) {
      const targetThread = state.threads.find((candidate) => candidate.id === threadId);
      if (!targetThread) return;
      voidCommand((pinned ? commands.pin : commands.unpin) as never, {
        environmentId: targetThread.environmentId as EnvironmentId,
        input: { threadId: targetThread.id as ThreadId },
      });
    },
    archiveThread(threadId, archived) {
      const targetThread = state.threads.find((candidate) => candidate.id === threadId);
      if (!targetThread) return;
      voidCommand((archived ? commands.archive : commands.unarchive) as never, {
        environmentId: targetThread.environmentId as EnvironmentId,
        input: { threadId: targetThread.id as ThreadId },
      });
    },
    settleThread(threadId, settled) {
      const targetThread = state.threads.find((candidate) => candidate.id === threadId);
      if (!targetThread) return;
      voidCommand((settled ? commands.settle : commands.unsettle) as never, {
        environmentId: targetThread.environmentId as EnvironmentId,
        input: { threadId: targetThread.id as ThreadId },
      });
    },
    deleteThread(threadId) {
      const targetThread = state.threads.find((candidate) => candidate.id === threadId);
      if (!targetThread) return;
      voidCommand(commands.delete as never, {
        environmentId: targetThread.environmentId as EnvironmentId,
        input: { threadId: targetThread.id as ThreadId },
      });
    },
    regenerateThreadTitle(threadId) {
      const targetThread = state.threads.find((candidate) => candidate.id === threadId);
      if (!targetThread) return;
      voidCommand(commands.regenerateTitle as never, {
        environmentId: targetThread.environmentId as EnvironmentId,
        input: { threadId: targetThread.id as ThreadId },
      });
    },
    setInteractionMode(interactionMode) {
      updateUi((ui) => ({ ...ui, interactionMode }));
    },
    setRuntimeMode(runtimeMode) {
      updateUi((ui) => ({ ...ui, runtimeMode }));
    },
    setEffort(selectedEffort) {
      updateUi((ui) => ({ ...ui, selectedEffort }));
    },
    searchWorkspaceFiles(workspaceBrowseQuery) {
      updateUi((ui) => ({ ...ui, workspaceBrowseQuery }));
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
