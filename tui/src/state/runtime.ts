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
  type RunId,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type {
  ActiveModal,
  ComposerInteractionMode,
  ComposerRuntimeMode,
  ConnectionPhase,
  CreateThreadOptionsInput,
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
import { loadClientSettings, saveClientSettingsOverride, watchClientSettings } from "../platform/clientSettings.ts";
import { createOrchestrationCommandOutputResolver, registerThreadFeedCommandOutputResolver } from "./feedProjection.ts";
import { makeStorageLayer, resolveTuiStoragePaths } from "../platform/storage.ts";
import { formatMarkedText } from "../platform/i18n.ts";
import { installWebSocketPolyfillIfNeeded } from "../platform/websocketPolyfill.ts";
import { createInitialAppState, type TuiStore } from "./index.ts";
import { createOlderSettledShelfUpstream } from "./olderSettledShelf.ts";
import { projectEnvironmentSummaries } from "./projections/environments.ts";
import { projectThreadShellSummary } from "./projections/threadShells.ts";
import { createThreadVisitDispatcher } from "./projections/visitTracker.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelThreadKeyFor,
} from "./rightPanelStore.ts";
import {
  activeProjectScopeAtom,
  clearProjectScope as clearProjectScopeEffect,
  toggleProjectScope as toggleProjectScopeEffect,
} from "./threadOperations.ts";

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

export interface TuiLiveServices {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly catalog: ReturnType<typeof createLocalCatalogAtoms>;
  readonly session: ReturnType<typeof T3State.SessionState.createEnvironmentSessionAtoms>;
  readonly shell: ReturnType<typeof T3State.ShellState.createEnvironmentShellAtoms>;
  readonly server: ReturnType<typeof T3State.ServerState.createServerEnvironmentAtoms>;
  readonly projects: ReturnType<typeof T3State.ProjectsState.createEnvironmentProjectAtoms>;
  readonly threads: ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadShellAtoms>;
  readonly threadStates: ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadStateAtoms>;
  readonly threadDetails: ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadDetailAtoms>;
  readonly commands: ReturnType<typeof T3State.ThreadsState.createThreadEnvironmentAtoms>;
  readonly orchestration: ReturnType<typeof T3State.OrchestrationState.createOrchestrationEnvironmentAtoms>;
  readonly filesystem: ReturnType<typeof T3State.FilesystemState.createFilesystemEnvironmentAtoms>;
  readonly terminal: ReturnType<typeof T3State.TerminalState.createTerminalEnvironmentAtoms>;
  readonly pullRequests: ReturnType<typeof T3State.PullRequestsState.createPullRequestEnvironmentAtoms>;
  readonly issues: ReturnType<typeof T3State.IssuesState.createIssueEnvironmentAtoms>;
  readonly vcs: ReturnType<typeof T3State.VcsState.createVcsEnvironmentAtoms>;
  readonly olderSettledUpstream: ReturnType<typeof createOlderSettledShelfUpstream>;
}

function usageDaysBack(days: number): { readonly sinceDay: string; readonly untilDay: string } {
  const until = new Date();
  const since = new Date(until.getTime() - days * 24 * 60 * 60 * 1000);
  const day = (value: Date) => value.toISOString().slice(0, 10);
  return { sinceDay: day(since), untilDay: day(until) };
}

function serializeResolvedShortcut(shortcut: {
  readonly key: string;
  readonly modKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}): string {
  const parts: string[] = [];
  if (shortcut.modKey) parts.push("mod");
  else {
    if (shortcut.ctrlKey) parts.push("ctrl");
    if (shortcut.metaKey) parts.push("cmd");
  }
  if (shortcut.altKey) parts.push("alt");
  if (shortcut.shiftKey) parts.push("shift");
  parts.push(shortcut.key.toLowerCase());
  return parts.join("+");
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
export function createLiveTuiStore(options: CreateLiveTuiStoreOptions = {}): TuiStore<TuiLiveServices> {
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
    T3State.PullRequestsState.PullRequestDiffLoader.layer,
  ).pipe(
    Layer.provideMerge(T3Connection.Connection.layerWithOptions({
      omitKeybindings: false,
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
  const session = T3State.SessionState.createEnvironmentSessionAtoms(runtime);
  const shell = T3State.ShellState.createEnvironmentShellAtoms(runtime);
  const server = T3State.ServerState.createServerEnvironmentAtoms(
    runtime,
    {
      initialConfigValueAtom: session.initialConfigValueAtom,
      omitKeybindings: false,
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
  const terminal = T3State.TerminalState.createTerminalEnvironmentAtoms(runtime);
  const pullRequests = T3State.PullRequestsState.createPullRequestEnvironmentAtoms(runtime);
  const issues = T3State.IssuesState.createIssueEnvironmentAtoms(runtime);
  const vcs = T3State.VcsState.createVcsEnvironmentAtoms(runtime);
  const olderSettledUpstream = createOlderSettledShelfUpstream({
    runtime,
    shellStateAtom: shell.stateAtom,
  });
  const liveServices: TuiLiveServices = {
    registry,
    catalog,
    session,
    shell,
    server,
    projects,
    threads,
    threadStates,
    threadDetails,
    commands,
    orchestration,
    filesystem,
    terminal,
    pullRequests,
    issues,
    vcs,
    olderSettledUpstream,
  };

  const toTuiDiffLayout = (layout: string): "unified" | "split" =>
    layout === "split" ? "split" : "unified";
  const layoutPrefsPath = join(storagePaths.rootDir, "layout.json");
  const initialLayoutPrefs = loadLayoutPrefs(layoutPrefsPath);
  const initial = createInitialAppState();
  const initialClientSettings = loadClientSettings(effectiveEnv).settings;
  registerThreadFeedCommandOutputResolver(createOrchestrationCommandOutputResolver({
    registry,
    orchestration,
  }));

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
    activeEnvironmentId: undefined as string | undefined,
    usageRange: (["7d", "30d", "90d", "all"].includes(String((initialClientSettings as { readonly usageRange?: unknown }).usageRange))
      ? (initialClientSettings as { readonly usageRange?: "7d" | "30d" | "90d" | "all" }).usageRange
      : "30d") as "7d" | "30d" | "90d" | "all",
    statusMessage: undefined as string | undefined,
    clientSettings: initialClientSettings,
    toolCollapse: new Map<string, boolean>(),
  }).pipe(Atom.keepAlive);
  const feedCache = T3WorkLog.ThreadFeed.createThreadFeedCache();
  const stateRightPanelMarker = Object.freeze({ integrated: true });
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
    const environments = projectEnvironmentSummaries(
      environmentIds.map((environmentId) => {
        const environmentConnection = get(catalog.stateValueAtom(environmentId));
        const environmentConfig = get(server.configValueAtom(environmentId));
        const environmentError = errorText(environmentConnection.lastFailure);
        return {
          environmentId,
          phase: toTuiConnectionPhase(environmentConnection.phase, environmentConnection.stage, true),
          serverConfig: environmentConfig,
          ...(environmentError === undefined ? {} : { errorMessage: environmentError }),
        };
      }),
    );
    const projectRows = get(projects.projectsAtom);
    const threadRows = get(threads.navigationThreadShellsAtom);

    const projectSummaries = projectRows.map((project) => ({
      id: project.id,
      title: project.title,
      ...(project.workspaceRoot === undefined ? {} : { workspaceRoot: project.workspaceRoot }),
      environmentId: project.environmentId,
      threadIds: [] as readonly string[],
    }));
    const threadProjections = threadRows.map((thread) => projectThreadShellSummary(thread));
    const threadSummaries: ThreadSummary[] = threadProjections.map(({ summary }) => summary);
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
    let activeThreadProjection: TuiAppState["activeThreadProjection"] = null;
    let activeQueueWorkflow: TuiAppState["activeQueueWorkflow"] = null;
    let activeRunStop: TuiAppState["activeRunStop"] = null;
    let activeTurnSubagents: TuiAppState["activeTurnSubagents"] = null;
    let activeContextWindow: TuiAppState["activeContextWindow"] = null;
    let terminalSessions: readonly unknown[] = [];
    if (activeThreadSummary !== undefined) {
      const ref = {
        environmentId: activeThreadSummary.environmentId as EnvironmentId,
        threadId: activeThreadSummary.id as ThreadId,
      };
      activeThreadProjection = get(threadDetails.threadAtom(ref))?.projection ?? null;
      activeQueueWorkflow = get(threadDetails.queueWorkflowAtom(ref));
      activeRunStop = get(threadDetails.runStopAtom(ref));
      activeTurnSubagents = get(threadDetails.turnSubagentsAtom(ref));
      const quietVisibleTurnItems = get(threadDetails.quietVisibleTurnItemsAtom(ref));
      const activeProviderThread = activeThreadProjection?.providerThreads.find(
        (thread) => thread.id === activeThreadProjection?.thread.activeProviderThreadId,
      );
      const activeThreadLiveTokenUsage = activeThreadProjection
        ? T3State.ContextWindowState.latestProviderTurnTokenUsage(
            activeThreadProjection.providerTurns,
            activeThreadProjection,
            activeProviderThread,
          )
        : null;
      activeContextWindow = T3State.ContextWindowState.deriveLatestContextWindowSnapshot(
        quietVisibleTurnItems,
        activeThreadLiveTokenUsage,
        activeProviderThread,
      );
      const terminalMetadata = AsyncResult.getOrElse(
        get(terminal.metadata({ environmentId: ref.environmentId, input: null })),
        () => [],
      );
      terminalSessions = terminalMetadata.filter((session) => session.threadId === ref.threadId);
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
                ignoreWhitespace: ui.clientSettings.diffIgnoreWhitespace,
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

    let activeVcsStatus: unknown = null;
    const activeWorkspaceCwd = activeThreadSummary?.worktreePath ?? activeProject?.workspaceRoot;
    const derivedEnvironmentId = (activeThreadSummary?.environmentId ?? activeProject?.environmentId ?? firstEnvironmentId) as
      | EnvironmentId
      | undefined;
    const activeEnvironmentId = ((ui.activeEnvironmentId !== undefined && environmentIds.some((id) => String(id) === ui.activeEnvironmentId)
      ? ui.activeEnvironmentId
      : derivedEnvironmentId) ?? derivedEnvironmentId) as EnvironmentId | undefined;
    if (activeEnvironmentId !== undefined && activeWorkspaceCwd !== undefined) {
      activeVcsStatus = AsyncResult.getOrElse(
        get(vcs.status({ environmentId: activeEnvironmentId, input: { cwd: activeWorkspaceCwd } })),
        () => null,
      );
    }
    let pullRequestEntries: readonly unknown[] = [];
    let issueEntries: readonly unknown[] = [];
    let usageSummary: unknown = null;
    if (activeEnvironmentId !== undefined) {
      const pullRequestList = AsyncResult.getOrElse(
        get(pullRequests.list({ environmentId: activeEnvironmentId, input: { state: "open", limit: 100 } })),
        () => null,
      );
      pullRequestEntries = pullRequestList?.entries ?? [];
      const issueList = AsyncResult.getOrElse(
        get(issues.list({ environmentId: activeEnvironmentId, input: { state: "open", limit: 100 } })),
        () => null,
      );
      issueEntries = issueList?.entries ?? [];
      const days = usageDaysBack(ui.usageRange === "7d" ? 7 : ui.usageRange === "90d" ? 90 : ui.usageRange === "all" ? 3650 : 30);
      usageSummary = AsyncResult.getOrElse(
        get(
          server.usageSummary({
            environmentId: activeEnvironmentId,
            input: {
              sinceDay: days.sinceDay as never,
              untilDay: days.untilDay as never,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
              ...(get(server.usageModelFilterAtom(activeEnvironmentId)) === undefined
                ? {}
                : { modelFilter: get(server.usageModelFilterAtom(activeEnvironmentId)) }),
            },
          }),
        ),
        () => null,
      );
    }

    const activeServerConfig = activeEnvironmentId === undefined
      ? serverConfig
      : get(server.configValueAtom(activeEnvironmentId));
    const shellError = shellState === null ? undefined : errorText(Option.getOrNull(shellState.error));
    const connectionError = errorText(connectionState.lastFailure) ?? shellError;
    const providerModels: ProviderModelOption[] = (activeServerConfig?.providers ?? []).flatMap((provider) => {
      const providerRecord = provider as unknown as Record<string, unknown>;
      const instanceId = String(providerRecord.instanceId ?? providerRecord.provider ?? providerRecord.driver ?? "default");
      const providerLabel = String(providerRecord.displayName ?? providerRecord.label ?? instanceId);
      return (provider.models ?? []).map((model) => {
        const modelRecord = model as unknown as Record<string, unknown>;
        const capabilities = Array.isArray(modelRecord.capabilities)
          ? modelRecord.capabilities.filter((value): value is string => typeof value === "string")
          : Array.isArray(modelRecord.capabilityBadges)
            ? modelRecord.capabilityBadges.filter((value): value is string => typeof value === "string")
            : [];
        const effortOptions = Array.isArray(modelRecord.reasoningEffortOptions)
          ? modelRecord.reasoningEffortOptions.filter((value): value is string => typeof value === "string")
          : Array.isArray(modelRecord.effortOptions)
            ? modelRecord.effortOptions.filter((value): value is string => typeof value === "string")
            : [];
        const contextWindow = typeof modelRecord.contextWindow === "number" || typeof modelRecord.contextWindow === "string"
          ? modelRecord.contextWindow
          : typeof modelRecord.contextWindowTokens === "number"
            ? modelRecord.contextWindowTokens
            : undefined;
        const unavailableReason = typeof modelRecord.unavailableReason === "string"
          ? modelRecord.unavailableReason
          : typeof modelRecord.authRequired === "boolean" && modelRecord.authRequired
            ? "authentication required"
            : undefined;
        return {
          provider: instanceId,
          providerLabel,
          model: model.slug,
          label: String((model as { readonly name?: string }).name ?? model.slug),
          instanceId,
          ...(typeof providerRecord.driver === "string" ? { driver: providerRecord.driver } : {}),
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(capabilities.length === 0 ? {} : { capabilities, capabilityBadges: capabilities }),
          ...(effortOptions.length === 0 ? {} : { reasoningEffortOptions: effortOptions, effortOptions, supportsReasoningEffort: true }),
          ...(typeof modelRecord.authStatus === "string" ? { authStatus: modelRecord.authStatus } : {}),
          ...(unavailableReason === undefined ? {} : { isUnavailable: true, unavailableReason }),
          ...(modelRecord.isFavorite === true ? { isFavorite: true } : {}),
          ...(modelRecord.isPinned === true ? { isPinned: true } : {}),
          ...(modelRecord.isRecent === true ? { isRecent: true } : {}),
        };
      });
    });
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
      serverConfig: activeServerConfig ?? serverConfig,
      clientSettings: ui.clientSettings,
      activeEnvironmentId: activeEnvironmentId === undefined ? null : String(activeEnvironmentId),
      rightPanel: stateRightPanelMarker,
      usageRange: ui.usageRange,
      composerControls: {
        ...(activeThreadSummary?.provider === undefined
          ? (ui.selectedProvider === undefined ? {} : { provider: ui.selectedProvider })
          : { provider: String(activeThreadSummary.provider) }),
        ...(activeThreadSummary?.modelLabel === undefined
          ? (ui.selectedModel === undefined ? {} : { model: ui.selectedModel })
          : { model: String(activeThreadSummary.modelLabel) }),
        ...(ui.selectedEffort === undefined ? {} : { effort: ui.selectedEffort }),
        runtimeMode: ui.runtimeMode,
        interactionMode: ui.interactionMode,
      },
      environments,
      rawProjects: projectRows,
      rawThreadShells: threadRows,
      activeThreadProjection,
      activeQueueWorkflow,
      activeRunStop,
      activeTurnSubagents,
      activeContextWindow,
      ...(activeServerConfig?.keybindings === undefined ? {} : { resolvedKeybindings: activeServerConfig.keybindings }),
      activeVcsStatus,
      pullRequestEntries,
      issueEntries,
      usageSummary,
      terminalSessions,
      sidebarVisible: ui.sidebarVisible,
      ...(ui.sidebarWidth === undefined ? {} : { sidebarWidth: ui.sidebarWidth }),
      diffDrawerVisible: ui.diffDrawerVisible,
      ...(ui.diffDrawerWidth === undefined ? {} : { diffDrawerWidth: ui.diffDrawerWidth }),
      terminalDrawerVisible: ui.terminalDrawerVisible,
      ...(ui.terminalHeightRows === undefined ? {} : { terminalHeightRows: ui.terminalHeightRows }),
      modal: ui.modal,
      activeProjectScope: get(activeProjectScopeAtom),
      composerDraft: ui.composerDraft,
      statusHint: initial.statusHint,
      ...(ui.statusMessage === undefined ? {} : { statusMessage: ui.statusMessage }),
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
    readonly activeEnvironmentId: string | undefined;
    readonly usageRange: "7d" | "30d" | "90d" | "all";
    readonly statusMessage: string | undefined;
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
  const reportCommandFailure = (operation: string) => (error: unknown) => {
    const message = errorText(error) ?? (error instanceof Error ? error.message : String(error));
    updateUi((ui) => ({ ...ui, statusMessage: `${operation} failed: ${message}` }));
  };
  const runCommandPromise = (promise: Promise<unknown>, operation: string) => {
    void promise.catch(reportCommandFailure(operation));
  };
  const voidCommand = (
    command: { readonly run: (registry: AtomRegistry.AtomRegistry, target: never) => Effect.Effect<unknown, unknown> },
    target: object | undefined,
    operation = "Command",
  ) => {
    if (target === undefined) return;
    runCommandPromise(Effect.runPromise(command.run(registry, target as never)), operation);
  };

  const upstreamVisitTracker = T3State.ThreadVisitsState.createThreadVisitTracker({
    threadShellAtom: threads.threadShellAtom,
    sessionGenerationAtom: (environmentId) =>
      T3State.RuntimeState.environmentSessionGenerationAtom(runtime, environmentId),
    visit: commands.visit,
  });
  const visitMountKeys = new Map<string, () => void>();
  const visitDispatcher = createThreadVisitDispatcher((ref) => {
    const key = `${ref.environmentId}:${ref.threadId}`;
    for (const [mountedKey, unmount] of visitMountKeys) {
      if (mountedKey !== key) {
        unmount();
        visitMountKeys.delete(mountedKey);
      }
    }
    if (!visitMountKeys.has(key)) {
      visitMountKeys.set(key, registry.mount(upstreamVisitTracker(ref)));
    }
  });
  const threadTargetById = (threadId: string, input: object) => {
    const targetThread = state.threads.find((candidate) => candidate.id === threadId) ??
      state.rawThreadShells?.find((candidate) => candidate.id === threadId);
    if (targetThread === undefined) return undefined;
    return {
      environmentId: targetThread.environmentId as EnvironmentId,
      input: { threadId: threadId as ThreadId, ...input },
    };
  };
  const defaultEnvironmentId = (explicit?: string) =>
    explicit ??
    (state.activeThreadId === null
      ? undefined
      : state.threads.find((thread) => thread.id === state.activeThreadId)?.environmentId) ??
    state.environments?.[0]?.environmentId ??
    state.projects[0]?.environmentId ??
    state.threads[0]?.environmentId;
  const defaultModelSelectionFor = (environmentId: string, projectId: string) => {
    const rawProject = state.rawProjects?.find(
      (project) => project.id === projectId && project.environmentId === environmentId,
    );
    if (rawProject?.defaultModelSelection != null) return rawProject.defaultModelSelection;
    const settings = registry.get(server.settingsValueAtom(environmentId as EnvironmentId));
    if (settings?.defaultModelSelection != null) return settings.defaultModelSelection;
    if (settings?.fallbackModelSelection != null) return settings.fallbackModelSelection;
    const provider = registry.get(server.configValueAtom(environmentId as EnvironmentId))?.providers?.[0];
    const model = provider?.models?.[0];
    const instanceId = (provider as { readonly instanceId?: string; readonly provider?: string } | undefined)?.instanceId ??
      (provider as { readonly provider?: string } | undefined)?.provider;
    return instanceId !== undefined && model !== undefined
      ? { instanceId, model: model.slug }
      : ({ instanceId: "default", model: "default" } as never);
  };

  const actions: TuiAppActions = {
    selectProject(projectId) {
      updateUi((ui) => ({ ...ui, activeProjectId: projectId, activeThreadId: null }));
    },
    selectThread(threadId) {
      updateUi((ui) => ({ ...ui, activeThreadId: threadId }));
      const targetThread = state.threads.find((candidate) => candidate.id === threadId) ??
        state.rawThreadShells?.find((candidate) => candidate.id === threadId);
      if (targetThread !== undefined) {
        visitDispatcher.selectThread({
          environmentId: targetThread.environmentId as EnvironmentId,
          threadId: threadId as ThreadId,
        });
      }
    },
    selectEnvironment(environmentId) {
      updateUi((ui) => ({ ...ui, activeEnvironmentId: environmentId }));
      const project = state.projects.find((candidate) => candidate.environmentId === environmentId);
      if (project !== undefined) {
        updateUi((ui) => ({ ...ui, activeProjectId: project.id }));
      }
    },
    setUsageRange(range) {
      updateUi((ui) => ({ ...ui, usageRange: range }));
      saveClientSettingsOverride({ usageRange: range } as Record<string, unknown>, effectiveEnv);
    },
    clearUsageModelFilter() {
      const targetEnvironmentId = defaultEnvironmentId() as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      voidCommand(server.updateSettings as never, {
        environmentId: targetEnvironmentId,
        input: { patch: { usageModelFilter: undefined } },
      });
    },
    createThread(projectId) {
      if (!state.projects.some((value) => value.id === projectId)) return;
      updateUi((ui) => ({ ...ui, activeProjectId: projectId, modal: { kind: "new-thread" } }));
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
    snoozeThread(threadId, snoozedUntil) {
      voidCommand(commands.snooze as never, threadTargetById(threadId, { snoozedUntil }));
    },
    unsnoozeThread(threadId) {
      voidCommand(commands.unsnooze as never, threadTargetById(threadId, { reason: "user" }));
    },
    renameThread(threadId, title) {
      voidCommand(commands.updateMetadata as never, threadTargetById(threadId, { title }));
    },
    markThreadUnread(threadId) {
      voidCommand(commands.markUnread as never, threadTargetById(threadId, {}));
    },
    reorderPinnedThread(threadId, orderKey) {
      voidCommand(commands.reorderPin as never, threadTargetById(threadId, { orderKey }));
    },
    reorderActiveThread(threadId, orderKey) {
      voidCommand(commands.reorderActive as never, threadTargetById(threadId, { orderKey }));
    },
    createThreadWithOptions(input: CreateThreadOptionsInput) {
      const project = input.environmentId === undefined
        ? state.projects.find((value) => value.id === input.projectId)
        : state.projects.find(
            (value) => value.id === input.projectId && value.environmentId === input.environmentId,
          );
      if (project === undefined) return;
      const threadId = randomUUID() as ThreadId;
      const modelSelection = input.modelSelection ?? defaultModelSelectionFor(project.environmentId, project.id);
      const runtimeMode = input.runtimeMode ?? "sandbox";
      const interactionMode = input.interactionMode ?? "default";
      const branch = input.branch ?? null;
      const worktreePath = input.worktreePath ?? null;
      if (input.initialPrompt !== undefined && input.initialPrompt.trim().length > 0) {
        voidCommand(commands.startTurn as never, {
          environmentId: project.environmentId as EnvironmentId,
          input: {
            threadId,
            message: {
              messageId: randomUUID(),
              role: "user",
              text: input.initialPrompt,
              attachments: [],
            },
            runtimeMode,
            interactionMode,
            bootstrap: {
              createThread: {
                projectId: project.id as ProjectId,
                title: input.title ?? "New thread",
                modelSelection,
                runtimeMode,
                interactionMode,
                branch,
                worktreePath,
                createdAt: new Date().toISOString(),
              },
            },
          },
        });
        return;
      }
      voidCommand(commands.create as never, {
        environmentId: project.environmentId as EnvironmentId,
        input: {
          threadId,
          projectId: project.id as ProjectId,
          title: input.title ?? "New thread",
          modelSelection,
          runtimeMode,
          interactionMode,
          branch,
          worktreePath,
        },
      });
    },
    promoteQueuedRun(runId) {
      const { thread } = activeRefs();
      const workflow = state.activeQueueWorkflow;
      const activeRun = workflow?.activeRun;
      if (thread === undefined || activeRun == null) return;
      voidCommand(commands.promoteQueuedRun as never, {
        environmentId: thread.environmentId as EnvironmentId,
        input: {
          threadId: thread.id as ThreadId,
          queuedRunId: runId as RunId,
          targetRunId: activeRun.id,
        },
      });
    },
    cancelQueuedRun(runId) {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      voidCommand(commands.cancelQueuedRun as never, {
        environmentId: thread.environmentId as EnvironmentId,
        input: { threadId: thread.id as ThreadId, runId: runId as RunId },
      });
    },
    updateClientSettings(patch) {
      const result = saveClientSettingsOverride(patch, effectiveEnv);
      updateUi((ui) => ({
        ...ui,
        clientSettings: result.settings,
        diffLayout: toTuiDiffLayout(result.settings.diffLayout),
      }));
    },
    updateServerSettings(patch, environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      voidCommand(server.updateSettings as never, {
        environmentId: targetEnvironmentId,
        input: { patch },
      });
    },
    upsertKeybinding(rule, environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined || typeof rule !== "object" || rule === null) return;
      voidCommand(server.upsertKeybinding as never, {
        environmentId: targetEnvironmentId,
        input: rule,
      });
    },
    removeKeybinding(command, environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      const keybindings = targetEnvironmentId === undefined
        ? undefined
        : registry.get(server.configValueAtom(targetEnvironmentId))?.keybindings;
      const binding = keybindings?.findLast((candidate) => candidate.command === command);
      if (binding === undefined) return;
      voidCommand(server.removeKeybinding as never, {
        environmentId: targetEnvironmentId,
        input: {
          key: serializeResolvedShortcut(binding.shortcut),
          command,
        },
      });
    },
    searchWorkspaceFiles(workspaceBrowseQuery) {
      updateUi((ui) => ({ ...ui, workspaceBrowseQuery }));
    },
    refreshUsageRates(environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      voidCommand(server.refreshUsageRates as never, { environmentId: targetEnvironmentId, input: {} });
    },
    stopWorkflow(input) {
      const targetEnvironmentId = defaultEnvironmentId() as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      voidCommand(orchestration.stopWorkflow as never, { environmentId: targetEnvironmentId, input });
    },
    openRightPanelSurface(kind, key) {
      const store = getRightPanelStoreForIntegrationKey(actions);
      const threadKey = rightPanelThreadKeyFor(state);
      if (kind === "pull-request") store.openPullRequest(threadKey, { key });
      else if (kind === "issue") store.openIssue(threadKey, { key });
      else store.openWorkflowRun(threadKey, { runId: key });
      updateUi((ui) => ({ ...ui, diffDrawerVisible: true }));
    },
    reopenRightPanelTab() {
      const store = getRightPanelStoreForIntegrationKey(actions);
      store.reopenLastClosedTab(rightPanelThreadKeyFor(state));
      updateUi((ui) => ({ ...ui, diffDrawerVisible: true }));
    },
    toggleRightPanelDockMode() {
      const store = getRightPanelStoreForIntegrationKey(actions);
      store.cycleMode(rightPanelThreadKeyFor(state));
      updateUi((ui) => ({ ...ui, diffDrawerVisible: true }));
    },
    toggleProjectScope(projectKey) {
      runCommandPromise(Effect.runPromise(toggleProjectScopeEffect(registry, projectKey as never)), "Toggle project scope");
    },
    clearProjectScope() {
      runCommandPromise(Effect.runPromise(clearProjectScopeEffect(registry)), "Clear project scope");
    },
    openThreadSearch() {
      updateUi((ui) => ({ ...ui, modal: { kind: "thread-search" } }));
    },
    openNewThreadDialog() {
      updateUi((ui) => ({ ...ui, modal: { kind: "new-thread" } }));
    },
    openSnoozeMenu(threadId) {
      updateUi((ui) => ({ ...ui, modal: { kind: "snooze", threadId } }));
    },
    confirmThreadOperation(threadId, operation) {
      const thread = state.threads.find((candidate) => candidate.id === threadId);
      if (thread === undefined) return;
      const label = operation === "delete" ? "Delete" : operation === "archive" ? "Archive" : "Unpin";
      updateUi((ui) => ({
        ...ui,
        modal: {
          kind: "confirm-thread-operation",
          operation,
          threadId,
          title: `${label} thread`,
          message: `${label} “${thread.title}”?`,
        },
      }));
    },
    cancelThreadOperation() {
      updateUi((ui) => ({ ...ui, modal: { kind: "none" } }));
    },
    submitComposerPayload(payload) {
      const { thread } = activeRefs();
      if (thread === undefined || payload.text.trim().length === 0) return;
      const currentUi = registry.get(uiAtom);
      updateUi((ui) => ({ ...ui, composerDraft: "" }));
      voidCommand(commands.startTurn as never, commandTarget({
        threadId: thread.id as ThreadId,
        message: {
          messageId: randomUUID(),
          role: "user",
          text: payload.providerText ?? payload.text,
          attachments: [...(payload.attachments ?? [])],
          ...(payload.context === undefined ? {} : { context: payload.context }),
        },
        runtimeMode: currentUi.runtimeMode,
        interactionMode: currentUi.interactionMode,
        ...(payload.dispatchMode === undefined ? {} : { dispatchMode: payload.dispatchMode }),
      }));
    },
    reconnect() {
      const first = state.projects[0]?.environmentId ?? state.threads[0]?.environmentId;
      if (first !== undefined) {
        runCommandPromise(Effect.runPromise(catalog.retryNow.run(registry, first as EnvironmentId)), "Reconnect");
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
    liveServices,
    dispose() {
      for (const unmount of visitMountKeys.values()) unmount();
      visitMountKeys.clear();
      stopWatchingSettings();
      stopProjection();
      listeners.clear();
      registerThreadFeedCommandOutputResolver(null);
      registry.dispose();
    },
  };
}
