import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";

import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AuthOrchestrationOperateScope,
  DEFAULT_CLIENT_SETTINGS,
  AuthSourceControlWriteScope,
  trimAsciiWhitespace,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  DEFAULT_RUNTIME_MODE,
  DEFAULT_SERVER_SETTINGS,
  T3_PROJECT_FILE_NAME,
  T3Connection,
  T3Features,
  T3Shared,
  T3State,
  T3WorkLog,
  type EnvironmentId,
  type ProjectId,
  type ProjectScopedServerSettingKey,
  type ProviderInstanceId,
  type RunId,
  type RuntimeMode,
  type ModelSelection,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type ThreadGroup,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type {
  ActiveDraftViewState,
  ActiveModal,
  ChildThreadApprovalItem,
  ComposerInteractionMode,
  ComposerRuntimeMode,
  ConnectionPhase,
  CreateThreadOptionsInput,
  DiffFileEntry,
  PendingApprovalItem,
  PendingUserInputItem,
  ProjectIconMetadata,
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
import {
  clearLocalUsageModelFilter,
  createInitialAppState,
  type TuiStore,
} from "./index.ts";
import { resolveNewDraftDefaults } from "./draftThreads.ts";
import { draftAttachmentCounts } from "./sidebarDrafts.ts";
import type { PendingThreadFind } from "./threadFindStart.ts";
import {
  EMPTY_VIEW_HISTORY,
  stepViewHistory,
  viewHistoryAvailability,
  viewLocationOf,
  visitViewLocation,
  type ViewLocation,
} from "./viewHistory.ts";
import { recentDraftKey, recordThreadVisit } from "./recentThreads.ts";
import { readNewThreadProject } from "./newThreadProject.ts";
import { launchThreadPopout, readThreadPopoutCommand, threadPopoutArgv } from "../platform/threadPopout.ts";
import { mostRecentProject } from "./startupLaunch.ts";
import { createOlderSettledShelfUpstream } from "./olderSettledShelf.ts";
import { createQueuedRuns } from "./queuedRuns.ts";
import { createPastedSecrets, pastedSecretsKey } from "./pastedSecrets.ts";
import {
  composerAttachmentKey,
  composerAttachmentViews,
  createComposerAttachments,
  httpBaseIsOnThisMachine,
  type AttachmentTarget,
  type ComposerAttachmentActions,
} from "./composerAttachments.ts";
import { prepareImageForAttachment, type PrepareImageForAttachment } from "./imageCompression.ts";
import { consumePasteAsTextShortcut, parsePastedPaths } from "./pastedPaths.ts";
import { readClipboardImage } from "../platform/clipboard.ts";
import {
  composerSendTitle,
  composerTurnDispatchMode,
  createFreshSessionArms,
  freshSessionAvailable,
  planAdvanceAfterSend,
  planThreadSettingsWrites,
  resolveComposerModel,
  SEND_INTERACTION_MODE,
} from "./composerSend.ts";
import {
  isProviderSkillsScanning,
  resolveActiveWorkspaceCwd,
  resolveEffectiveSkillProvider,
} from "./providerSkills.ts";
import { composerProviderPickerEntries, providerInstanceEnabledForPicker } from "./providerPickerVisibility.ts";
import type { PendingScopedWrite, SettingsScopeSearch } from "./scopedSettings.ts";
import { settingsScopeContextOf, toScopedSettingsEnvironment } from "./settingsScopeContext.ts";
import { createWorktreeLayoutApproval } from "./worktreeLayoutApproval.ts";
import { createWorktreeSetupTracker } from "./worktreeSetup.ts";
import { readWorktreeRepositoryChoices, writeWorktreeRepositoryChoices } from "../platform/worktreeRepositoryChoices.ts";
import {
  chooseWorktreeRepositories,
  deriveWorktreeRepositoriesView,
  initialWorktreeRepositoryChoices,
  setWorktreeBaseBranch,
  worktreeBaseBranch,
  type WorktreeRepositoryChoices,
} from "./worktreeRepositories.ts";
import { createProjectWorktreeLayout, IDLE_PROJECT_WORKTREE_LAYOUT, type ProjectWorktreeLayoutView } from "./projectWorktreeLayout.ts";
import { createBranchRestore, resolveLocalCheckoutBranchMismatch } from "./branchMismatch.ts";
import { createSettingsWrites, sessionHasScope, type SettingsNotice } from "./settingsWrites.ts";
import { createAcpRegistryActions } from "./acpRegistry.ts";
import { createAcpSessions, type AcpSessionsView } from "./acpSessions.ts";
import { createProviderAuth } from "./providerAuth.ts";
import { createProviderUpdates, type ProviderUpdatesView } from "./providerUpdates.ts";
import type { ProviderAuthView } from "./providerAuthFlow.ts";
import { createProviderSetup, providerSetupTargets, type ProviderSetupState } from "./providerRuntimeInstall.ts";
import { createArchivedThreads, IDLE_ARCHIVED_THREADS, type ArchivedThreadsView } from "./archivedThreads.ts";
import { createBranchToolbarController, type BranchToolbarPickerView } from "./branchToolbarController.ts";
import { worktreeRepositoryIsGit } from "./branchToolbar.ts";
import { createCloneAnnouncer, projectCloneRows as projectCloneRowsOf } from "./projectClones.ts";
import { createProjectActions } from "./projectActions.ts";
import {
  canPinProjectGroup,
  createProjectPinStates,
  createProjectSettings,
  IDLE_PROJECT_SETTINGS,
  projectSettingsScopeFor,
  unloadedProjectThreadCount,
  type ProjectSettingsView,
} from "./projectSettings.ts";
import { chatGptWelcomeProfiles, nextChatGptWelcome } from "./chatGptWelcome.ts";
import { readAcknowledgedChatGptProfiles, writeAcknowledgedChatGptProfiles } from "../platform/chatGptWelcomeStore.ts";
import { createProviderInstanceWrites, type ProviderCommandResult } from "./providerInstanceWrites.ts";
import { createKeybindingsSettings, keybindingsPageScope } from "./keybindingsSettings.ts";
import { createProjectScriptEditing } from "./projectScripts.ts";
import { NO_PROJECT_FILE_SCRIPTS, projectFileScriptsOf } from "./projectFileScripts.ts";
import { resolveThreadDetailsVisibility } from "../ui/threadDetails/projection.ts";
import { createProjectScriptsActions, type ActiveProjectScripts } from "./projectScriptsActions.ts";
import { runProjectScript as runProjectScriptInTerminal } from "./projectScriptRun.ts";
import type { LiveTerminalController } from "./terminalProjection.ts";
import { createTextGenerators, type TextGeneratorModelsState } from "./textGenerators.ts";
import { resolveProviderOperateAccess, type ProviderRefreshStamp } from "./providerSettings.ts";
import { projectEnvironmentSummaries } from "./projections/environments.ts";
import { projectThreadShellSummary } from "./projections/threadShells.ts";
import { createThreadVisitDispatcher } from "./projections/visitTracker.ts";
import {
  getRightPanelStoreForIntegrationKey,
  rightPanelThreadKeyFor,
} from "./rightPanelStore.ts";
import { createComposerTypingGuard } from "./composerTypingGuard.ts";
import {
  answerFieldText,
  createUserInputAnswers,
  NO_USER_INPUT_ANSWERS,
  sendOverApprovals,
  type UserInputAnswers,
} from "./composerRequests.ts";
import {
  createDisplacedAnswers,
  createThreadRequests,
  IDLE_THREAD_REQUESTS,
  sortPendingRequests,
  type ThreadRequestsView,
} from "./threadRequests.ts";
import { createFeedbackRequests, deriveFeedbackCards, IDLE_FEEDBACK_REQUESTS, type FeedbackRequestsView } from "./feedbackRequests.ts";
import { createMcpSignIn, deriveMcpNotices, type McpSignInDialogView } from "./mcpSignIn.ts";
import { createThreadActions } from "./threadActions.ts";
import { createThreadGroupActions } from "./threadGroupActions.ts";
import { draftSendGroup } from "./threadGroups.ts";
import type { SidebarOptimisticDrop } from "./sidebarDrop.ts";
import { createThreadReorder } from "./threadReorder.ts";
import { createThreadUndoNotices, type ThreadUndoNoticeView } from "./threadUndoNotice.ts";
import { createThreadNotifications, type ThreadToast } from "./threadNotifications.ts";
import type { TerminalAlerts } from "../platform/terminalNotifications.ts";
import { createRequestCardsMemo, sessionAllowsCommand, threadRequestCards, type ThreadRequestCards } from "./requestCards.ts";
import {
  createSecretRequests,
  firstPendingSecretRequest,
  IDLE_SECRET_REQUESTS,
  secretRequestSourcesFor,
  type PendingSecretRequestView,
  type SecretRequestsView,
} from "./secretRequests.ts";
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
  /** The right panel's width on each thread, used unless `sharedPanelWidth` is on. */
  readonly diffDrawerWidths?: Readonly<Record<string, number>>;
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
      diffDrawerWidths: Object.fromEntries(Object.entries(parsed.diffDrawerWidths ?? {}).filter(([, width]) => Number.isFinite(width))),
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

/** Web `ChatView`: the right panel's width is the thread's own unless `sharedPanelWidth` is on; unsaved is the default. */
function shownDiffDrawerWidth(ui: {
  readonly diffDrawerWidth: number | undefined;
  readonly diffDrawerWidths: Readonly<Record<string, number>>;
  readonly activeThreadId: string | null;
  readonly clientSettings: { readonly sharedPanelWidth: boolean };
}): number | undefined {
  return ui.clientSettings.sharedPanelWidth || ui.activeThreadId === null ? ui.diffDrawerWidth : ui.diffDrawerWidths[ui.activeThreadId];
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

/**
 * The store projection recomputes on every state change, and parsing a long thread's full diff takes seconds, so the
 * last answer is kept until the diff text or the checkpoints change.
 */
function createCheckpointDiffFilesMemo(): typeof extractCheckpointDiffFiles {
  let last: {
    readonly fullDiffText: string | null;
    readonly checkpoints: readonly T3State.ThreadCheckpointsState.ThreadCheckpointSummary[];
    readonly files: readonly DiffFileEntry[];
  } | null = null;
  return (fullDiffText, checkpoints) => {
    if (last !== null && last.fullDiffText === fullDiffText && last.checkpoints === checkpoints) return last.files;
    const files = extractCheckpointDiffFiles(fullDiffText, checkpoints);
    last = { fullDiffText, checkpoints, files };
    return files;
  };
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

function unknownRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function stringField(record: Record<string, unknown>, ...keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/** The options web's `ComposerPendingApprovalActions` offers a request that names none. */
const DEFAULT_APPROVAL_OPTIONS = [
  { id: "cancel", decision: "cancel", label: "Cancel" },
  { id: "decline", decision: "decline", label: "Decline" },
  { id: "acceptForSession", decision: "acceptForSession", label: "Always allow this session" },
  { id: "accept", decision: "accept", label: "Approve" },
] as const;

/** `canRemember` is web's `canRememberApproval` (settings:write): without it a project-wide option is not offered. */
function pendingApprovalFrom(value: unknown, canRemember: boolean): PendingApprovalItem | null {
  const requests = value as { readonly approvals?: ReadonlyArray<unknown> } | null;
  const first = unknownRecord(requests?.approvals?.[0]);
  if (first === null) return null;
  const requestId = stringField(first, "requestId", "id");
  if (requestId === undefined) return null;
  const rawOptions = Array.isArray(first.options) ? first.options : [];
  const options = rawOptions.flatMap((raw, index) => {
    const option = unknownRecord(raw);
    if (option === null) return [];
    const projectWide = option.scope === "project";
    if (projectWide && !canRemember) return [];
    const decision = stringField(option, "decision", "id") ?? (index === 0 ? "accept" : "decline");
    const label = projectWide
      ? formatMarkedText(T3State.ThreadRequestsState.PROJECT_APPROVAL_LABEL)
      : (stringField(option, "label") ?? decision);
    return [{
      ...option,
      id: decision,
      decision,
      label,
    }];
  });
  const detail = stringField(first, "detail", "description", "prompt");
  return {
    ...first,
    id: requestId,
    requestId,
    ...(stringField(first, "requestKind") === undefined ? {} : { requestKind: stringField(first, "requestKind") }),
    title: stringField(first, "title") ?? detail ?? "Approval required",
    ...(detail === undefined ? {} : { detail, description: detail }),
    ...(stringField(first, "reason") === undefined ? {} : { reason: stringField(first, "reason") }),
    ...(stringField(first, "responseCapability") === undefined
      ? {}
      : { responseCapability: stringField(first, "responseCapability") }),
    ...(stringField(first, "command") === undefined ? {} : { command: stringField(first, "command") }),
    options: Array.isArray(first.options) ? options : DEFAULT_APPROVAL_OPTIONS,
  };
}

function pendingInputFrom(value: unknown): PendingUserInputItem | null {
  const requests = value as { readonly userInputs?: ReadonlyArray<unknown> } | null;
  const first = unknownRecord(requests?.userInputs?.[0]);
  if (first === null) return null;
  const requestId = stringField(first, "requestId", "id");
  if (requestId === undefined) return null;
  const questions = Array.isArray(first.questions)
    ? first.questions.flatMap((raw) => {
        const question = unknownRecord(raw);
        if (question === null) return [];
        const id = stringField(question, "id");
        const text = stringField(question, "question", "prompt", "header");
        if (id === undefined || text === undefined) return [];
        const rawChoices = Array.isArray(question.options)
          ? question.options
          : Array.isArray(question.choices)
            ? question.choices
            : undefined;
        return [{
          ...question,
          id,
          ...(stringField(question, "header") === undefined ? {} : { header: stringField(question, "header") }),
          question: text,
          ...(rawChoices === undefined
            ? {}
            : {
                options: rawChoices.flatMap((choiceRaw, index) => {
                  const choice = unknownRecord(choiceRaw);
                  if (choice === null) return [];
                  const choiceId = stringField(choice, "id", "value") ?? stringField(choice, "label")?.trim() ?? String(index);
                  const choiceLabel = stringField(choice, "label", "value", "id") ?? choiceId;
                  return [{
                    ...choice,
                    id: choiceId,
                    label: choiceLabel,
                  }];
                }),
              }),
          ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect === true }),
          ...(question.allowCustomAnswer === undefined ? {} : { allowCustomAnswer: question.allowCustomAnswer === true }),
        }];
      })
    : [];
  const firstQuestion = questions[0];
  return {
    ...first,
    id: requestId,
    requestId,
    prompt: stringField(first, "prompt") ?? firstQuestion?.question ?? "Input requested",
    ...(firstQuestion?.options === undefined ? {} : { choices: firstQuestion.options }),
    ...(firstQuestion?.multiSelect === undefined ? {} : { multiSelect: firstQuestion.multiSelect }),
    ...(firstQuestion?.allowCustomAnswer === undefined ? {} : { allowCustomAnswer: firstQuestion.allowCustomAnswer }),
    ...(questions.length === 0 ? {} : { questions }),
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
  readonly shellCommands: ReturnType<typeof T3State.ShellState.createShellEnvironmentAtoms>;
  readonly server: ReturnType<typeof T3State.ServerState.createServerEnvironmentAtoms>;
  readonly projects: ReturnType<typeof T3State.ProjectsState.createEnvironmentProjectAtoms>;
  readonly projectCommands: ReturnType<typeof T3State.ProjectsState.createProjectEnvironmentAtoms>;
  readonly sourceControl: ReturnType<typeof T3State.SourceControlState.createSourceControlEnvironmentAtoms>;
  readonly threads: ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadShellAtoms>;
  readonly threadStates: ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadStateAtoms>;
  readonly threadDetails: ReturnType<typeof T3State.ThreadsState.createEnvironmentThreadDetailAtoms>;
  readonly commands: ReturnType<typeof T3State.ThreadsState.createThreadEnvironmentAtoms>;
  readonly orchestration: ReturnType<typeof T3State.OrchestrationState.createOrchestrationEnvironmentAtoms>;
  readonly filesystem: ReturnType<typeof T3State.FilesystemState.createFilesystemEnvironmentAtoms>;
  readonly terminal: ReturnType<typeof T3State.TerminalState.createTerminalEnvironmentAtoms>;
  readonly pullRequests: ReturnType<typeof T3State.PullRequestsState.createPullRequestEnvironmentAtoms<
    never,
    Layer.Error<ReturnType<typeof T3Connection.Connection.layerWithOptions>>
  >>;
  readonly issues: ReturnType<typeof T3State.IssuesState.createIssueEnvironmentAtoms>;
  readonly vcs: ReturnType<typeof T3State.VcsState.createVcsEnvironmentAtoms>;
  readonly environmentCatalog: ReturnType<typeof T3State.ConnectionsState.createEnvironmentCatalogAtoms>;
  readonly olderSettledUpstream: ReturnType<typeof createOlderSettledShelfUpstream>;
  readonly attachmentCommands: ReturnType<typeof T3State.AttachmentsState.createAttachmentEnvironmentAtoms>;
  readonly assetCommands: ReturnType<typeof T3State.AssetsState.createAssetEnvironmentAtoms>;
  readonly refreshActiveProviderCatalog: (cwd?: string | null) => void;
  /** The drawer's terminal controller, which runs project actions; the app sets it once it has one. */
  readonly setTerminalController: (controller: LiveTerminalController | null) => void;
  readonly setActiveDraft: (
    draft: {
      readonly draftId: string;
      readonly projectId: string;
      readonly environmentId: string;
      readonly modelSelection?: ModelSelection;
      readonly runtimeMode?: RuntimeMode;
      readonly interactionMode?: ComposerInteractionMode;
    } | null,
  ) => void;
}

function runningTerminalCountsByThread(
  metadataByEnvironment: ReadonlyMap<EnvironmentId, readonly unknown[]>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const [environmentId, metadata] of metadataByEnvironment) {
    for (const session of metadata) {
      if (typeof session !== "object" || session === null) continue;
      const record = session as Record<string, unknown>;
      if (record.hasRunningSubprocess !== true || typeof record.threadId !== "string") continue;
      const key = `${environmentId}:${record.threadId}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function shellParentThreadId(thread: T3State.ModelsState.EnvironmentThreadShell): string | null {
  if (thread.forkedFrom?.type === "run") return String(thread.forkedFrom.threadId);
  return thread.lineage.parentThreadId === null ? null : String(thread.lineage.parentThreadId);
}

function threadPullRequestMetadata(thread: T3State.ModelsState.EnvironmentThreadShell): {
  readonly number: number | string | null;
  readonly state: string | null;
} {
  const current = T3Features.ThreadPullRequestsRuntime.resolveThreadCurrentPullRequestLink(thread.pullRequests ?? []);
  if (current !== null) {
    return { number: current.number, state: current.snapshot?.state ?? null };
  }
  const legacy = thread.branchPullRequest ?? thread.linkedPullRequest ?? null;
  return legacy === null ? { number: null, state: null } : { number: legacy.number, state: null };
}

function enrichThreadSummary(
  summary: ThreadSummary,
  thread: T3State.ModelsState.EnvironmentThreadShell,
  terminalCounts: ReadonlyMap<string, number>,
): ThreadSummary {
  const providerStack = T3State.ModelsState.resolveThreadProviderStack(thread)
    .map((instanceId) => String(instanceId))
    .filter((instanceId) => instanceId.length > 0);
  const pullRequest = threadPullRequestMetadata(thread);
  const parentThreadId = shellParentThreadId(thread);
  const workingStartedAt = T3State.ModelsState.resolveThreadWorkingStartedAt(thread);
  const runningSubagentCount = (thread.pendingBackgroundTasks ?? []).filter((task) => task.kind === "subagent").length;
  const linkedIssueCount = thread.issues?.length ?? 0;
  const runningTerminalCount = terminalCounts.get(`${thread.environmentId}:${thread.id}`) ?? 0;
  return {
    ...summary,
    ...(parentThreadId === null ? {} : { parentThreadId }),
    ...(providerStack.length === 0 ? {} : { providerStack }),
    ...(runningTerminalCount === 0 ? {} : { runningTerminalCount }),
    ...(pullRequest.number === null ? {} : { pullRequestNumber: pullRequest.number }),
    ...(pullRequest.state === null ? {} : { pullRequestState: pullRequest.state }),
    ...(linkedIssueCount === 0 ? {} : { linkedIssueCount }),
    ...(runningSubagentCount === 0 ? {} : { runningSubagentCount }),
    ...(workingStartedAt === null ? {} : { workingStartedAt }),
  };
}

function runtimeModeToUpstream(mode: ComposerRuntimeMode | RuntimeMode | null | undefined): RuntimeMode {
  if (mode === "approval-required" || mode === "auto" || mode === "auto-accept-edits" || mode === "full-access") {
    return mode;
  }
  return DEFAULT_RUNTIME_MODE;
}

function runtimeModeFromUpstream(mode: unknown): ComposerRuntimeMode {
  return asUpstreamRuntimeMode(mode) ?? DEFAULT_RUNTIME_MODE;
}

function asUpstreamRuntimeMode(mode: unknown): RuntimeMode | undefined {
  return mode === "approval-required" || mode === "auto" || mode === "auto-accept-edits" || mode === "full-access"
    ? mode
    : undefined;
}

function asInteractionMode(mode: unknown): ComposerInteractionMode | undefined {
  return mode === "default" || mode === "plan" ? mode : undefined;
}

/** Composer control overrides only apply inside the draft or thread they were chosen in. */
function composerControlsScope(draftThreadId: string | null | undefined, threadId: string | null | undefined): string {
  return draftThreadId != null ? `draft:${draftThreadId}` : `thread:${threadId ?? ""}`;
}

/** Upstream mode actually in effect: explicit override, then the thread, then the server default. Never escalates. */
function resolveUpstreamRuntimeMode(
  override: RuntimeMode | undefined,
  threadMode: unknown,
  serverDefaultMode: unknown,
): RuntimeMode {
  return override ?? asUpstreamRuntimeMode(threadMode) ?? asUpstreamRuntimeMode(serverDefaultMode) ?? DEFAULT_RUNTIME_MODE;
}

const EFFORT_OPTION_ID = /effort|reasoning/i;

function effortFromModelSelectionOptions(options: unknown): string | undefined {
  if (!Array.isArray(options)) return undefined;
  for (const entry of options) {
    const record = unknownRecord(entry);
    if (record !== null && typeof record.id === "string" && EFFORT_OPTION_ID.test(record.id) && typeof record.value === "string") {
      return record.value;
    }
  }
  return undefined;
}

function composerTriggerSigil(draft: string): string | null {
  return /(?:^|\s)([@/$])\S*$/.exec(draft)?.[1] ?? null;
}

function normalizeProjectIcon(record: Record<string, unknown> | null): ProjectIconMetadata | null {
  if (record === null) return null;
  const kind = stringField(record, "kind", "type");
  const value = stringField(record, "value", "text", "emoji", "name");
  const color = stringField(record, "color");
  return {
    ...(kind === undefined ? {} : { kind }),
    ...(value === undefined ? {} : { value }),
    ...(color === undefined ? {} : { color }),
  };
}

function capabilityBadgesOf(modelRecord: Record<string, unknown>): string[] {
  const strings = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;
  const fromArray = strings(modelRecord.capabilities) ?? strings(modelRecord.capabilityBadges);
  if (fromArray !== undefined) return fromArray;
  const badges = providerOptionDescriptorsOf(modelRecord).flatMap((descriptor) => {
    const label = stringField(descriptor, "label", "id");
    return label === undefined ? [] : [label];
  });
  return [...new Set(badges)];
}

function providerOptionDescriptorsOf(modelRecord: Record<string, unknown>): readonly Record<string, unknown>[] {
  const capabilities = unknownRecord(modelRecord.capabilities);
  const descriptors = capabilities?.optionDescriptors;
  return Array.isArray(descriptors)
    ? descriptors.filter((entry): entry is Record<string, unknown> => unknownRecord(entry) !== null)
    : [];
}

function isReasoningOptionDescriptor(descriptor: Record<string, unknown> | null | undefined): boolean {
  if (!descriptor) return false;
  if (descriptor.role === "reasoning") return true;
  const id = typeof descriptor.id === "string" ? descriptor.id : "";
  return id === "effort" || id === "reasoningEffort" || id === "thought_level" || id === "reasoning";
}

function providerOptionsForModel(modelRecord: Record<string, unknown>) {
  return providerOptionDescriptorsOf(modelRecord).map((descriptor) => {
    const choices = Array.isArray(descriptor.options) ? descriptor.options : [];
    const values: string[] = [];
    const optionLabels: Record<string, string> = {};
    const optionDescriptions: Record<string, string> = {};
    for (const choice of choices) {
      const record = unknownRecord(choice);
      const id = record?.id;
      if (typeof id === "string" && id.length > 0) {
        values.push(id);
        if (typeof record?.label === "string" && record.label.length > 0) {
          optionLabels[id] = record.label;
        }
        if (typeof record?.description === "string" && record.description.length > 0) {
          optionDescriptions[id] = record.description;
        }
      }
    }
    const defaultChoice = choices.find((choice) => unknownRecord(choice)?.isDefault === true);
    const defaultRecord = unknownRecord(defaultChoice);
    const defaultValue = typeof descriptor.currentValue === "string"
      ? descriptor.currentValue
      : typeof defaultRecord?.id === "string"
        ? defaultRecord.id
        : undefined;
    const role = typeof descriptor.role === "string" ? descriptor.role : undefined;
    const kind = typeof descriptor.type === "string"
      ? descriptor.type
      : typeof descriptor.kind === "string"
        ? descriptor.kind
        : undefined;
    return {
      ...descriptor,
      id: String(descriptor.id ?? "option"),
      label: String(descriptor.label ?? descriptor.id ?? "Option"),
      values,
      ...(defaultValue === undefined ? {} : { defaultValue }),
      ...(role === undefined ? {} : { role }),
      ...(kind === undefined ? {} : { kind }),
      ...(Object.keys(optionLabels).length === 0 ? {} : { optionLabels }),
      ...(Object.keys(optionDescriptions).length === 0 ? {} : { optionDescriptions }),
    };
  });
}

function reasoningEffortOptionsForModel(modelRecord: Record<string, unknown>): readonly string[] {
  const descriptors = providerOptionDescriptorsOf(modelRecord);
  const reasoning = descriptors.find((descriptor) => isReasoningOptionDescriptor(descriptor));
  const values = Array.isArray(reasoning?.options)
    ? reasoning.options.flatMap((choice) => {
        const record = unknownRecord(choice);
        return typeof record?.id === "string" ? [record.id] : [];
      })
    : [];
  if (values.length > 0) return values;
  if (Array.isArray(modelRecord.reasoningEffortOptions)) {
    return modelRecord.reasoningEffortOptions.filter((value): value is string => typeof value === "string");
  }
  if (Array.isArray(modelRecord.effortOptions)) {
    return modelRecord.effortOptions.filter((value): value is string => typeof value === "string");
  }
  return [];
}

function providerOptionSelectionsFor(
  providerModel: ProviderModelOption | undefined,
  effort: string | undefined,
  optionOverrides?: Readonly<Record<string, string | boolean>>,
): ModelSelection["options"] | undefined {
  const selections: Array<{ readonly id: string; readonly value: string | boolean }> = [];
  const seen = new Set<string>();
  for (const descriptor of providerModel?.providerOptions ?? []) {
    const raw = unknownRecord(descriptor);
    const isReasoning = isReasoningOptionDescriptor(raw);
    const type = raw?.type ?? descriptor.kind;
    const override = optionOverrides?.[descriptor.id];
    if (isReasoning) {
      const value =
        typeof override === "string"
          ? override
          : effort ?? descriptor.defaultValue;
      if (value !== undefined) {
        selections.push({ id: descriptor.id, value });
        seen.add(descriptor.id);
      }
    } else if (type === "boolean") {
      const value =
        typeof override === "boolean"
          ? override
          : typeof raw?.currentValue === "boolean"
            ? raw.currentValue
            : undefined;
      if (value !== undefined) {
        selections.push({ id: descriptor.id, value });
        seen.add(descriptor.id);
      }
    } else {
      const value =
        typeof override === "string"
          ? override
          : typeof raw?.currentValue === "string"
            ? raw.currentValue
            : undefined;
      if (value !== undefined) {
        selections.push({ id: descriptor.id, value });
        seen.add(descriptor.id);
      }
    }
  }
  const hasProviderOptions = (providerModel?.providerOptions?.length ?? 0) > 0;
  if (!hasProviderOptions && optionOverrides !== undefined) {
    for (const [id, value] of Object.entries(optionOverrides)) {
      if (!seen.has(id)) {
        selections.push({ id, value });
        seen.add(id);
      }
    }
  }
  if (selections.length === 0 && effort !== undefined && (!hasProviderOptions || providerModel?.supportsReasoningEffort === true)) {
    selections.push({ id: "effort", value: effort });
  }
  return selections.length === 0 ? undefined : selections;
}

function usageDaysBack(days: number): { readonly sinceDay: string; readonly untilDay: string } {
  const until = new Date();
  const since = new Date(until.getTime() - days * 24 * 60 * 60 * 1000);
  const day = (value: Date) => value.toISOString().slice(0, 10);
  return { sinceDay: day(since), untilDay: day(until) };
}

export interface CreateLiveTuiStoreOptions extends DiscoverLocalT3ServerOptions {
  readonly fetchImpl?: typeof fetch;
  readonly discoveryPollMs?: number;
  readonly configDir?: string;
  readonly autoIssueLocalToken?: boolean;
  readonly watchSettings?: boolean;
  readonly onQuit?: () => void;
  /** Opens a link in the system browser (provider sign-in pages). */
  readonly onOpenExternalUrl?: (url: string) => void;
  /** Fits an image to the provider's byte limit before it joins a draft (web's `prepareImageForAttachment`); the native codec unless a test passes its own. */
  readonly prepareImage?: PrepareImageForAttachment;
  /** The terminal thread alerts are written to; absent in headless runs. */
  readonly terminalAlerts?: TerminalAlerts;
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
  const layerConnection = T3State.ClientState.layer().pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        T3State.ShellState.ShellSnapshotLoader.layer,
        T3State.ThreadsState.BoundedThreadSnapshotLoader.layer,
        T3State.ThreadsState.ThreadHistoryController.layer,
        T3State.PullRequestsState.PullRequestDiffLoader.layer,
      ),
    ),
    Layer.provideMerge(T3Connection.Connection.layerWithOptions({
      keybindingsOverridesOnly: true,
      sparseSettings: true,
      usageLimitSources: true,
      usageLimitsCommand: true,
      environmentThemes: true,
      hostPressure: true,
      providerCatalogsOnDemand: true,
      providerCatalogDigests: true,
      providerStatusDeltas: true,
      modelCapabilityProfiles: true,
      directWebSocketHeaders: false,
      pingInterval: "10 seconds",
    })),
    Layer.provideMerge(layerHost),
  );
  const runtime = Atom.runtime(layerConnection);
  const catalog = createLocalCatalogAtoms(runtime);
  const session = T3State.SessionState.createEnvironmentSessionAtoms(runtime);
  const shell = T3State.ShellState.createEnvironmentShellAtoms(runtime);
  const shellCommands = T3State.ShellState.createShellEnvironmentAtoms(runtime);
  const server = T3State.ServerState.createServerEnvironmentAtoms(
    runtime,
    {
      initialConfigValueAtom: session.initialConfigValueAtom,
    },
  );
  const snapshotAtom = (environmentId: EnvironmentId) =>
    Atom.make((get) => Option.getOrNull(get(shell.stateValueAtom(environmentId)).snapshot));
  const projects = T3State.ProjectsState.createEnvironmentProjectAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    snapshotAtom,
    serverConfigValueAtom: server.configValueAtom,
  });
  const projectCommands = T3State.ProjectsState.createProjectEnvironmentAtoms(runtime, {
    projectAtom: projects.projectAtom,
  });
  const sourceControl = T3State.SourceControlState.createSourceControlEnvironmentAtoms(runtime);
  const projectPinStates = createProjectPinStates();
  const olderSettledUpstream = createOlderSettledShelfUpstream({
    runtime,
    shellStateAtom: shell.stateAtom,
  });
  // Web's `state/threads.ts`: thread commands lay their optimistic updates over the snapshot with thread families, and
  // the thread shells read that, so a settle, pin or snooze shows before the server's event (and the settle advance sees it).
  const commands = T3State.ThreadsState.createThreadEnvironmentAtoms(
    runtime,
    olderSettledUpstream.threadFamilies.snapshotAtom,
    shell.commandHistoryAtom,
  );
  const threads = T3State.ThreadsState.createEnvironmentThreadShellAtoms({
    catalogValueAtom: catalog.catalogValueAtom,
    connectionPhaseAtom: (environmentId) =>
      Atom.make((get) => T3Connection.presentConnectionState(get(catalog.stateValueAtom(environmentId))).phase),
    snapshotAtom: commands.snapshotAtom,
    shellStateAtom: shell.stateValueAtom,
    threadFamilyAtom: olderSettledUpstream.threadFamilies.familyAtom,
    hiddenThreadTagsAtom: server.hiddenThreadTagsAtom,
    threadGroupsEnabledAtom: server.threadGroupsEnabledAtom,
  });
  const threadStates = T3State.ThreadsState.createEnvironmentThreadStateAtoms(runtime);
  const threadDetails = T3State.ThreadsState.createEnvironmentThreadDetailAtoms(threadStates.stateAtom);
  const childThreadApprovalsAtom = T3State.ThreadRequestsState.createChildThreadApprovalsAtom({
    childThreadInputsAtom: (ref) => threads.childThreadInputsAtom(ref),
    pendingRequestsAtom: (ref) => threadDetails.pendingRequestsAtom(ref),
  });
  const attachmentCommands = T3State.AttachmentsState.createAttachmentEnvironmentAtoms(runtime);
  const assetCommands = T3State.AssetsState.createAssetEnvironmentAtoms(runtime);
  const orchestration = T3State.OrchestrationState.createOrchestrationEnvironmentAtoms(runtime, {
    shellState: shell.stateValueAtom,
  });
  const filesystem = T3State.FilesystemState.createFilesystemEnvironmentAtoms(runtime);
  const terminal = T3State.TerminalState.createTerminalEnvironmentAtoms(runtime);
  const pullRequests = T3State.PullRequestsState.createPullRequestEnvironmentAtoms(runtime);
  const issues = T3State.IssuesState.createIssueEnvironmentAtoms(runtime);
  const vcs = T3State.VcsState.createVcsEnvironmentAtoms(runtime);
  const environmentCatalog = T3State.ConnectionsState.createEnvironmentCatalogAtoms(runtime);
  const providerWorkspaceSnapshotRefresh =
    T3Features.ProviderSkills.createProviderWorkspaceSnapshotRefreshAtomFamily({
      providers: server.providersValueAtom,
      refreshProviders: server.refreshProviders,
    });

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
    activeThreadEnvironmentId: undefined as string | undefined,
    activeThreadTitleHint: undefined as string | undefined,
    activeView: "threads" as WorkspaceViewKind,
    activeDraftThreadId: null as string | null,
    pendingThreadFind: null as { readonly threadId: string; readonly find: PendingThreadFind } | null,
    activeDraft: null as ActiveDraftViewState | null,
    lastUsedProjectKey: null as string | null,
    controlsScope: null as string | null,
    sidebarVisible: initial.sidebarVisible,
    sidebarWidth: initialLayoutPrefs.sidebarWidth as number | undefined,
    diffDrawerVisible: initial.diffDrawerVisible,
    diffDrawerWidth: initialLayoutPrefs.diffDrawerWidth as number | undefined,
    diffDrawerWidths: initialLayoutPrefs.diffDrawerWidths ?? {},
    terminalDrawerVisible: false,
    terminalHeightRows: undefined as number | undefined,
    threadDetailsOpen: false,
    threadDetailsInlineOpen: true,
    modal: initial.modal as ActiveModal,
    diffLayout: toTuiDiffLayout(initialClientSettings.diffLayout),
    selectedProvider: undefined as string | undefined,
    selectedModel: undefined as string | undefined,
    selectedEffort: undefined as string | undefined,
    selectedOptionOverrides: {} as Readonly<Record<string, string | boolean>>,
    runtimeMode: undefined as RuntimeMode | undefined,
    interactionMode: undefined as ComposerInteractionMode | undefined,
    workspaceBrowseQuery: "",
    activeEnvironmentId: undefined as string | undefined,
    usageRange: (["1d", "7d", "30d", "90d", "all"].includes(String((initialClientSettings as { readonly usageRange?: unknown }).usageRange))
      ? (initialClientSettings as { readonly usageRange?: "1d" | "7d" | "30d" | "90d" | "all" }).usageRange
      : "30d") as "1d" | "7d" | "30d" | "90d" | "all",
    statusMessage: undefined as string | undefined,
    threadToast: null as ThreadToast | null,
    clientSettingsError: null as string | null,
    settingsNotice: null as SettingsNotice | null,
    keybindingsSaving: null as string | null,
    providerAuth: null as ProviderAuthView | null,
    providerSetup: {} as ProviderSetupState,
    addProviderSignIn: null as { readonly environmentId: string; readonly instanceId: string } | null,
    providerCreated: null as { readonly environmentId: string; readonly instanceId: string; readonly token: number } | null,
    settingsCategory: "general" as string,
    archivedThreads: IDLE_ARCHIVED_THREADS as ArchivedThreadsView,
    branchToolbarPicker: null as BranchToolbarPickerView | null,
    projectSettings: IDLE_PROJECT_SETTINGS as ProjectSettingsView,
    queuedRunBusyId: null as string | null,
    branchRestoring: [] as readonly string[],
    projectWorktreeLayout: IDLE_PROJECT_WORKTREE_LAYOUT as ProjectWorktreeLayoutView,
    worktreeRepositoryChoices: initialWorktreeRepositoryChoices(readWorktreeRepositoryChoices(effectiveEnv)),
    threadRequests: IDLE_THREAD_REQUESTS as ThreadRequestsView,
    secretRequests: IDLE_SECRET_REQUESTS as SecretRequestsView,
    feedbackRequests: IDLE_FEEDBACK_REQUESTS as FeedbackRequestsView,
    mcpSignIn: null as McpSignInDialogView | null,
    threadUndoNotice: null as ThreadUndoNoticeView | null,
    chatGptWelcomeAcknowledged: readAcknowledgedChatGptProfiles(effectiveEnv) as readonly string[],
    providerRefresh: {} as Readonly<Record<string, { readonly refreshing: boolean; readonly stamp: ProviderRefreshStamp | null }>>,
    providerUpdates: { checking: false, updatingAll: false, updating: [], pill: null } as ProviderUpdatesView,
    textGeneratorModels: {} as TextGeneratorModelsState,
    acpSessions: null as AcpSessionsView | null,
    settingsScope: {} as SettingsScopeSearch,
    pendingScopedWrites: [] as readonly PendingScopedWrite[],
    optimisticThreadDrop: null as SidebarOptimisticDrop | null,
    sidebarNavigations: 0,
    clientSettings: initialClientSettings,
    toolCollapse: new Map<string, boolean>(),
  }).pipe(Atom.keepAlive);
  const composerDraftAtom = Atom.make("").pipe(Atom.keepAlive);
  const viewHistoryAtom = Atom.make(EMPTY_VIEW_HISTORY).pipe(Atom.keepAlive);
  const threadVisitsAtom = Atom.make<readonly string[]>([]).pipe(Atom.keepAlive);
  // Apart from the ui atom: every keystroke of an answer writes it, and the heavy projection must not rerun for that.
  const userInputAnswersAtom = Atom.make(NO_USER_INPUT_ANSWERS as UserInputAnswers).pipe(Atom.keepAlive);
  // Requests web's typing guard holds unseen; what the projection shows and what a send declines both leave them out.
  const heldRequestIdsAtom = Atom.make(new Set<string>() as ReadonlySet<string>).pipe(Atom.keepAlive);
  const typingGuard = createComposerTypingGuard({
    now: () => Date.now(),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    onHeldChange: (held) => registry.set(heldRequestIdsAtom, held),
  });
  const worktreeSetupTracker = createWorktreeSetupTracker();
  const queuedRuns = createQueuedRuns({
    registry,
    commands: commands as never,
    run: (command, request) => runProviderCommand(command as never, request),
    activeThread: () => {
      const { thread } = activeRefs();
      return thread === undefined ? undefined : { environmentId: thread.environmentId as EnvironmentId, id: thread.id };
    },
    readWorkflow: (thread) =>
      registry.get(threadDetails.queueWorkflowAtom({ environmentId: thread.environmentId, threadId: thread.id as ThreadId })),
    snapshotAtom,
    statusAtom: (thread) => threadDetails.statusAtom({ environmentId: thread.environmentId, threadId: thread.id as ThreadId }),
    runsAtom: (thread) => {
      const ref = { environmentId: thread.environmentId, threadId: thread.id as ThreadId };
      return Atom.make((get) => get(threadDetails.quietThreadAtom(ref))?.projection.runs ?? null);
    },
    openQuestionCount: () => (state.pendingUserInput == null ? 0 : 1),
    dispatchMode: (alternate) =>
      T3State.ComposerDispatchState.resolveComposerDispatchMode({
        running: state.composerRunning ?? state.activeRunActive ?? false,
        alternateModifier: alternate,
        activeTurnDefault: state.clientSettings?.followUpBehavior ?? "steer",
        canSteer: state.composerCanSteer ?? true,
      }),
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
    publishBusy: (runId) => updateUi((ui) => ({ ...ui, queuedRunBusyId: runId })),
  });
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

  const memoRequestCards = createRequestCardsMemo();
  /** The active thread's feedback requests and MCP sign-in notices, by turn item (`requestCards.ts`). */
  const readRequestCards = (
    get: <A>(atom: Atom.Atom<A>) => A,
    environmentId: EnvironmentId,
    rows: Parameters<typeof deriveFeedbackCards>[0],
    feedbackView: FeedbackRequestsView,
  ): ThreadRequestCards | null => {
    const sessionOf = (id: string) => get(session.sessionStateAtom(id as EnvironmentId));
    const feedback = deriveFeedbackCards(rows, feedbackView, sessionAllowsCommand(sessionOf(environmentId), server.answerFeedbackRequest));
    const mcp = deriveMcpNotices(environmentId, rows, {
      allowed: (id) => sessionAllowsCommand(sessionOf(id), commands.mcpSignInStart),
      signedInHere: (id, notice) => get(commands.mcpSignedInAtom(id as EnvironmentId, notice as never)),
      gateway: (id) => AsyncResult.getOrElse(get(server.mcpGatewayServers({ environmentId: id as EnvironmentId, input: {} })), () => null),
      canDismiss: (id) => sessionHasScope(sessionOf(id), AuthSettingsWriteScope),
      dismissed: (id) => get(server.settingsValueAtom(id as EnvironmentId))?.dismissedMcpSignIns,
      tools: (id) => get(server.settingsValueAtom(id as EnvironmentId)) ?? undefined,
    });
    return memoRequestCards(threadRequestCards(environmentId, feedback, mcp));
  };

  // A moved row keeps its new place while its key writes run (`createPendingThreadOrderHold`). The atoms are read at
  // evaluation time, so a replaced `threads` or `server` atom still feeds the hold.
  const pendingThreadOrderHold = T3State.ThreadOrderHoldState.createPendingThreadOrderHold({
    registry,
    threadsAtom: Atom.make((get) => get(threads.navigationThreadShellsAtom)),
    serverConfigsAtom: Atom.make((get) => {
      const loaded = new Map<EnvironmentId, unknown>();
      for (const environmentId of enabledEnvironmentIds(get(catalog.catalogValueAtom))) {
        const config = get(server.configValueAtom(environmentId));
        if (config != null) loaded.set(environmentId, config);
      }
      return loaded as ReadonlyMap<EnvironmentId, unknown>;
    }),
    label: "tui:pending-thread-order",
  });

  const checkpointDiffFiles = createCheckpointDiffFilesMemo();
  const heavyProjectionAtom = Atom.make((get): Omit<TuiAppState, "composerDraft"> => {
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
          settingsWriteAllowed: sessionHasScope(get(session.sessionStateAtom(environmentId)), AuthSettingsWriteScope),
          providersManageAllowed: sessionHasScope(get(session.sessionStateAtom(environmentId)), AuthProvidersManageScope),
          providerOperateAccess: resolveProviderOperateAccess(get(session.sessionStateAtom(environmentId))),
          sessionState: (() => {
            const current = get(session.sessionStateAtom(environmentId));
            return current._tag === "Success" ? current.value : null;
          })(),
          orchestrationReadAllowed: sessionHasScope(get(session.sessionStateAtom(environmentId)), AuthOrchestrationReadScope),
          orchestrationOperateAllowed: sessionHasScope(get(session.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope),
          pinned: catalogValue.entries.get(environmentId)?.pinned === true,
          ...(environmentError === undefined ? {} : { errorMessage: environmentError }),
        };
      }),
    );
    const projectRows = get(projects.projectsAtom);
    const threadRows = get(threads.navigationThreadShellsAtom);
    const terminalMetadataByEnvironment = new Map<EnvironmentId, readonly unknown[]>();
    const terminalEnvironmentIds = new Set<EnvironmentId>(environmentIds);
    for (const thread of threadRows) terminalEnvironmentIds.add(thread.environmentId);
    for (const environmentId of terminalEnvironmentIds) {
      terminalMetadataByEnvironment.set(
        environmentId,
        AsyncResult.getOrElse(
          get(terminal.metadata({ environmentId, input: null })),
          () => [],
        ),
      );
    }
    const terminalCounts = runningTerminalCountsByThread(terminalMetadataByEnvironment);

    const projectCloneRows = projectCloneRowsOf(
      environments.flatMap((environment) =>
        environment.serverConfig == null
          ? []
          : AsyncResult.getOrElse(
              get(sourceControl.projectClones({ environmentId: environment.environmentId as EnvironmentId, input: {} })),
              () => [],
            ).map((snapshot) => ({ environmentId: environment.environmentId, environmentLabel: environment.serverConfig?.environment.label ?? null, snapshot })),
      ),
    );
    const pinStates = projectPinStates({ projects: projectRows, settings: ui.clientSettings, environments });
    const projectSummaries = projectRows.map((project) => {
      const projectRecord = unknownRecord(project) ?? {};
      const pin = pinStates.get(`${project.environmentId}:${project.id}`);
      const projectIcon = normalizeProjectIcon(
        unknownRecord(projectRecord.projectIcon) ?? unknownRecord(projectRecord.icon),
      );
      return {
        id: project.id,
        title: project.title,
        ...(project.workspaceRoot === undefined ? {} : { workspaceRoot: project.workspaceRoot }),
        environmentId: project.environmentId,
        ...(typeof projectRecord.faviconPath === "string" || projectRecord.faviconPath === null
          ? { faviconPath: projectRecord.faviconPath as string | null }
          : {}),
        ...(projectIcon === null ? {} : { projectIcon }),
        ...(typeof projectRecord.iconUrl === "string" || projectRecord.iconUrl === null
          ? { iconUrl: projectRecord.iconUrl as string | null }
          : {}),
        ...(pin === undefined ? {} : { pinned: pin.pinned, canPin: pin.canPin }),
        threadIds: [] as readonly string[],
      };
    });
    const threadProjections = threadRows.map((thread) => projectThreadShellSummary(thread));
    const threadSummaries: ThreadSummary[] = threadProjections.map(({ summary, raw }) =>
      enrichThreadSummary(summary, raw, terminalCounts),
    );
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
    // A selected thread missing from the shell list (a subagent child, an older settled thread, a
    // search hit) is loaded by id and synthesized, never replaced by the project's first thread.
    const selectedEnvId = (ui.activeThreadEnvironmentId ?? ui.activeEnvironmentId ??
      projectSummaries.find((project) => project.id === activeProjectId)?.environmentId ??
      firstEnvironmentId) as EnvironmentId | undefined;
    const unlistedThreadProjection = ui.activeThreadId !== null && selectedSummary === undefined && selectedEnvId !== undefined
      ? get(threadDetails.threadAtom({ environmentId: selectedEnvId, threadId: ui.activeThreadId as ThreadId }))?.projection ?? null
      : null;
    const unlistedThreadSummary: ThreadSummary | undefined =
      ui.activeThreadId === null || selectedSummary !== undefined || selectedEnvId === undefined
        ? undefined
        : unlistedThreadProjection === null
          ? {
              id: ui.activeThreadId,
              projectId: activeProjectId ?? "",
              environmentId: String(selectedEnvId),
              title: ui.activeThreadTitleHint ?? "Subagent thread",
              status: "idle",
              updatedAt: new Date().toISOString(),
              unreadCount: 0,
            }
          : (unlistedThreadProjection.thread as { readonly deletedAt?: unknown }).deletedAt != null
            ? undefined
            : (() => {
              const thread = unlistedThreadProjection.thread;
              const parentThreadId = thread.lineage?.parentThreadId ?? null;
              return {
                id: ui.activeThreadId,
                projectId: String(thread.projectId),
                environmentId: String(selectedEnvId),
                title: thread.title,
                ...(thread.branch == null ? {} : { branch: String(thread.branch) }),
                ...(thread.worktreePath == null ? {} : { worktreePath: String(thread.worktreePath) }),
                ...(thread.modelSelection?.instanceId === undefined ? {} : { provider: String(thread.modelSelection.instanceId) }),
                ...(thread.modelSelection?.model === undefined ? {} : { modelLabel: String(thread.modelSelection.model) }),
                ...(parentThreadId === null ? {} : { parentThreadId: String(parentThreadId) }),
                status: "idle" as const,
                updatedAt: DateTime.formatIso(thread.updatedAt),
                unreadCount: 0,
              };
            })();
    // A draft thread is its own view: it never falls back to (or shows) a real thread behind it.
    const activeThreadSummary = ui.activeDraft !== null
      ? undefined
      : ui.activeThreadId === null
        ? threadsInProject[0] ?? threadSummaries[0]
        : selectedSummary ?? unlistedThreadSummary;
    const visibleThreadSummaries = unlistedThreadSummary === undefined
      ? threadSummaries
      : [...threadSummaries, unlistedThreadSummary];

    let messages: readonly ThreadFeedMessage[] = [];
    let feedEntries: readonly T3WorkLog.ThreadFeed.ThreadFeedEntry[] = [];
    let checkpoints: readonly T3State.ThreadCheckpointsState.ThreadCheckpointSummary[] = [];
    let diffFiles: readonly DiffFileEntry[] = [];
    let activeRunActive = false;
    let canStopRun = false;
    let hasEarlierHistory = false;
    let historyGaps: TuiAppState["historyGaps"];
    let historyLoading = false;
    let historyError: string | null = null;
    let pendingApproval: PendingApprovalItem | null = null;
    let pendingApprovalShown = false;
    let forkAvailable = false;
    let pendingUserInput: PendingUserInputItem | null = null;
    let pendingSecretRequest: PendingSecretRequestView | null = null;
    let requestCards: ThreadRequestCards | null = null;
    let childThreadApprovals: readonly ChildThreadApprovalItem[] = [];
    let activeThreadProjection: TuiAppState["activeThreadProjection"] = null;
    let activeQueueWorkflow: TuiAppState["activeQueueWorkflow"] = null;
    let activeWorktreeSetup: TuiAppState["worktreeSetup"] = null;
    let queuedRunEdit: TuiAppState["queuedRunEdit"] = null;
    let queuedRunSaving = false;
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
      {
        // Web's `useWorktreeSetup`: subscribes while this client started the setup, or the thread shows signs of one.
        const setupKey = `${ref.environmentId}:${ref.threadId}`;
        const runs = activeThreadProjection?.runs ?? [];
        const setupInputs = {
          threadId: ref.threadId,
          runs,
          userMessages: (activeThreadProjection?.messages ?? []).flatMap((message) =>
            message.role === "user" ? [{ id: String(message.id), createdAt: String(message.createdAt) }] : [],
          ),
          runStatus: runs.at(-1)?.status,
          hasWorktreePath: activeThreadSummary.worktreePath != null,
        };
        const latest = worktreeSetupTracker.wantsSnapshot(setupKey, setupInputs)
          ? AsyncResult.getOrElse(get(vcs.worktreeSetup({ environmentId: ref.environmentId, input: { threadId: ref.threadId } })), () => undefined)
          : undefined;
        const setup = worktreeSetupTracker.resolve(setupKey, setupInputs, latest);
        if (setup.snapshot !== null) {
          activeWorktreeSetup = {
            snapshot: setup.snapshot,
            canWorkLocally: worktreeSetupTracker.pendingSend(setupKey) !== undefined,
            latestRunStarted: runs.at(-1)?.startedAt != null,
          };
        }
      }
      const queuedEditKey = queuedRuns.threadKey({ environmentId: ref.environmentId, id: ref.threadId });
      queuedRunEdit = get(queuedRuns.editsAtom)[queuedEditKey] ?? null;
      queuedRunSaving = get(queuedRuns.savingAtom)[queuedEditKey] === true;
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
      const detailsActive = ui.threadDetailsOpen || ui.threadDetailsInlineOpen;
      const diffNeeded = ui.diffDrawerVisible || ui.modal.kind === "diff" || detailsActive;
      if (diffNeeded && latestTurnCount > 0) {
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
      diffFiles = checkpointDiffFiles(fullDiffText, checkpoints);

      const queueWorkflow = get(threadDetails.queueWorkflowAtom(ref));
      const runStop = get(threadDetails.runStopAtom(ref));
      activeRunActive = queueWorkflow?.activeRun != null || activeThreadSummary.status === "working";
      canStopRun = activeRunActive && runStop?.state !== "stopping";
      const history = get(threadDetails.historyAtom(ref));
      hasEarlierHistory = Boolean(history?.hasMoreHistory);
      historyGaps = history?.gaps;
      historyLoading = Boolean(history?.loading);
      historyError = history?.error ?? null;

      const pending = get(threadDetails.pendingRequestsAtom(ref)) as {
        readonly approval?: unknown;
        readonly userInput?: unknown;
        readonly approvals?: unknown;
        readonly userInputs?: unknown;
      } | null;
      const approvalList: readonly unknown[] = Array.isArray(pending?.approvals)
        ? sortPendingRequests(pending.approvals as Parameters<typeof sortPendingRequests>[0])
        : pending?.approval === undefined || pending.approval === null
          ? []
          : [pending.approval];
      const inputList: readonly unknown[] = Array.isArray(pending?.userInputs)
        ? sortPendingRequests(pending.userInputs as Parameters<typeof sortPendingRequests>[0])
        : pending?.userInput === undefined || pending.userInput === null
          ? []
          : [pending.userInput];
      // Web's typing guard: a request that arrived while the user typed stays unseen until typing is idle.
      get(heldRequestIdsAtom);
      const idOf = (request: unknown) => stringField(unknownRecord(request) ?? {}, "requestId", "id") ?? "";
      const held = typingGuard.observe(ref.threadId, [...approvalList.map(idOf), ...inputList.map(idOf)]);
      const canRemember = (environmentId: EnvironmentId) =>
        sessionHasScope(get(session.sessionStateAtom(environmentId)), AuthSettingsWriteScope);
      pendingApproval = pendingApprovalFrom({ approvals: held.has(idOf(approvalList[0])) ? [] : approvalList }, canRemember(ref.environmentId));
      pendingApprovalShown = approvalList.some((approval) => !held.has(idOf(approval)));
      pendingUserInput = pendingInputFrom({ userInputs: held.has(idOf(inputList[0])) ? [] : inputList });
      const canOperate = (environmentId: EnvironmentId) =>
        sessionHasScope(get(session.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope);
      if (pendingApproval !== null) pendingApproval = { ...pendingApproval, canRespond: canOperate(ref.environmentId) };
      if (pendingUserInput !== null) pendingUserInput = { ...pendingUserInput, canRespond: canOperate(ref.environmentId) };
      // Web `forkEnabled`: a session that may operate the thread, with no request waiting on an answer.
      forkAvailable =
        canOperate(ref.environmentId) &&
        approvalList.length === 0 &&
        inputList.length === 0 &&
        get(threadDetails.latestForkTargetAtom(ref)) !== null;
      childThreadApprovals = get(childThreadApprovalsAtom(ref)).flatMap((entry) => {
        const approval = pendingApprovalFrom({ approvals: [entry.approval] }, canRemember(ref.environmentId));
        return approval === null
          ? []
          : [{
              environmentId: entry.thread.environmentId,
              threadId: entry.thread.threadId,
              title: entry.title,
              approval: { ...approval, canRespond: canOperate(entry.thread.environmentId) },
            }];
      });
      const secretItem = firstPendingSecretRequest(visibleTurnItems);
      if (secretItem !== null) {
        pendingSecretRequest = {
          id: secretItem.id,
          environmentId: ref.environmentId,
          item: secretItem,
          sources: secretRequestSourcesFor(
            secretItem,
            get(server.configValueAtom(ref.environmentId)),
            sessionHasScope(get(session.sessionStateAtom(ref.environmentId)), AuthProvidersManageScope),
          ),
          submitting: ui.secretRequests.submitting === secretItem.id,
          error: ui.secretRequests.error?.id === secretItem.id ? ui.secretRequests.error.message : null,
        };
      }
      // The agent's feedback requests and MCP sign-in notices the feed draws as cards.
      requestCards = readRequestCards(get, ref.environmentId, visibleTurnItems, ui.feedbackRequests);
    }

    const draftProject =
      ui.activeDraft == null
        ? undefined
        : projectsWithThreads.find(
            (project) => project.id === ui.activeDraft?.projectId && project.environmentId === ui.activeDraft?.environmentId,
          );
    const activeProject = draftProject ?? projectsWithThreads.find((project) => project.id === activeProjectId);
    const activeWorkspaceCwd =
      resolveActiveWorkspaceCwd({
        activeDraft: ui.activeDraft,
        activeThread: activeThreadSummary,
        activeProject,
        serverConfig,
      }) ?? undefined;
    let workspaceFiles: readonly string[] = [];
    const workspaceEnvId = (
      activeProject?.environmentId ??
      activeThreadSummary?.environmentId ??
      firstEnvironmentId
    ) as EnvironmentId | undefined;
    if (workspaceEnvId !== undefined && activeWorkspaceCwd) {
      const browseQuery = ui.workspaceBrowseQuery.trim();
      const searchResult = AsyncResult.getOrElse(
        get(
          projectCommands.searchEntries({
            environmentId: workspaceEnvId,
            input: {
              cwd: activeWorkspaceCwd,
              query: browseQuery,
              limit: 256,
            } as never,
          }),
        ),
        () => null,
      );
      const searchEntries =
        searchResult && Array.isArray((searchResult as { readonly entries?: unknown }).entries)
          ? (searchResult as { readonly entries: readonly { readonly path?: string; readonly kind?: string }[] }).entries
          : [];
      if (searchEntries.length > 0) {
        workspaceFiles = searchEntries
          .slice(0, 256)
          .map((entry) => {
            const path = typeof entry.path === "string" ? entry.path : "";
            return entry.kind === "directory" && path.length > 0 && !path.endsWith("/") ? `${path}/` : path;
          })
          .filter((path) => path.length > 0 && path !== ".");
      } else {
        const listFn = (projectCommands as {
          readonly listEntries?: (args: {
            readonly environmentId: EnvironmentId;
            readonly input: { readonly cwd: string };
          }) => unknown;
        }).listEntries;
        const listResult =
          typeof listFn === "function"
            ? AsyncResult.getOrElse(
                get(
                  listFn({
                    environmentId: workspaceEnvId,
                    input: { cwd: activeWorkspaceCwd },
                  }) as never,
                ) as AsyncResult.AsyncResult<unknown, unknown>,
                () => null,
              )
            : null;
        const listedEntries =
          listResult && Array.isArray((listResult as { readonly entries?: unknown }).entries)
            ? (listResult as { readonly entries: readonly { readonly path?: string; readonly kind?: string }[] }).entries
            : [];
        if (listedEntries.length > 0) {
          workspaceFiles = listedEntries
            .slice(0, 256)
            .map((entry) => {
              const path = typeof entry.path === "string" ? entry.path : "";
              return entry.kind === "directory" && path.length > 0 && !path.endsWith("/") ? `${path}/` : path;
            })
            .filter((path) => path.length > 0 && path !== ".");
        } else {
          const root = activeWorkspaceCwd.replace(/[\/]+$/, "");
          const browseResult = AsyncResult.getOrElse(
            get(
              filesystem.browse({
                environmentId: workspaceEnvId,
                input: {
                  partialPath: browseQuery || `${root}/`,
                  cwd: activeWorkspaceCwd,
                } as never,
              }),
            ),
            () => null,
          );
          if (browseResult && Array.isArray(browseResult.entries)) {
            workspaceFiles = browseResult.entries
              .slice(0, 256)
              .map((entry) => {
                const fullPath = typeof entry.fullPath === "string" && entry.fullPath.length > 0 ? entry.fullPath : entry.name;
                if (fullPath === root) return "";
                if (fullPath.startsWith(`${root}/`) || fullPath.startsWith(root + "\\")) return fullPath.slice(root.length + 1);
                return fullPath;
              })
              .filter((path) => path.length > 0 && path !== ".");
          }
        }
      }
    }

    const workspaceEntries = workspaceFiles.length === 0 ? [] : workspaceFiles.map((path) => ({
      path,
      kind: path.endsWith("/") ? "directory" as const : "file" as const,
      ...(path.includes("/") ? { parentPath: path.slice(0, path.lastIndexOf("/")) } : {}),
    }));

    let activeVcsStatus: unknown = null;
    const derivedEnvironmentId = (
      activeThreadSummary?.environmentId ??
      ui.activeDraft?.environmentId ??
      activeProject?.environmentId ??
      firstEnvironmentId
    ) as EnvironmentId | undefined;
    const activeEnvironmentId = ((ui.activeEnvironmentId !== undefined && environmentIds.some((id) => String(id) === ui.activeEnvironmentId)
      ? ui.activeEnvironmentId
      : derivedEnvironmentId) ?? derivedEnvironmentId) as EnvironmentId | undefined;
    if (activeEnvironmentId !== undefined && activeWorkspaceCwd !== undefined) {
      activeVcsStatus = AsyncResult.getOrElse(
        get(vcs.status({ environmentId: activeEnvironmentId, input: { cwd: activeWorkspaceCwd } })),
        () => null,
      );
    }
    if (
      activeProject !== undefined &&
      activeProject.workspaceRoot != null &&
      activeProject.workspaceRoot !== activeWorkspaceCwd
    ) {
      get(vcs.status({ environmentId: activeProject.environmentId as EnvironmentId, input: { cwd: activeProject.workspaceRoot } }));
    }
    // Web's `resolveLocalCheckoutBranchMismatch`: a local thread whose recorded branch is not the checkout's.
    let activeBranchMismatch: TuiAppState["branchMismatch"] = null;
    if (activeThreadSummary !== undefined && activeProject?.workspaceRoot != null) {
      const status = activeVcsStatus as { readonly refName?: string | null; readonly hasWorkingTreeChanges?: boolean } | null;
      const mismatch = resolveLocalCheckoutBranchMismatch({
        effectiveEnvMode: activeThreadSummary.worktreePath != null ? "worktree" : "local",
        activeWorktreePath: activeThreadSummary.worktreePath ?? null,
        activeThreadBranch: activeThreadSummary.branch ?? null,
        currentGitBranch: status?.refName ?? null,
      });
      if (mismatch !== null) {
        const threadEnvironmentId = activeThreadSummary.environmentId as EnvironmentId;
        activeBranchMismatch = {
          threadId: activeThreadSummary.id,
          mismatch,
          hasWorkingTreeChanges: status?.hasWorkingTreeChanges === true,
          canWriteSourceControl: sessionHasScope(get(session.sessionStateAtom(threadEnvironmentId)), AuthSourceControlWriteScope),
          restoring: ui.branchRestoring.includes(`${threadEnvironmentId}:${activeThreadSummary.id}`),
        };
      }
    }
    // Web's `WorktreeRepositoriesControl`: which tracked repositories a new worktree draft takes.
    let activeWorktreeRepositories: TuiAppState["worktreeRepositories"] = null;
    const draft = ui.activeDraft;
    if (draft !== null && draft.envMode === "worktree" && draft.worktreePath === null) {
      const draftProject = projectRows.find((row) => row.id === draft.projectId && row.environmentId === draft.environmentId);
      if (draftProject !== undefined && (draftProject.trackedFolders?.length ?? 0) > 0) {
        const folders = AsyncResult.getOrElse(
          get(filesystem.listFolders({ environmentId: draft.environmentId as EnvironmentId, input: { projectId: draft.projectId as ProjectId } })),
          () => null,
        );
        activeWorktreeRepositories = deriveWorktreeRepositoriesView({
          folders: folders?.folders ?? null,
          projectRoot: draftProject.workspaceRoot,
          project: { environmentId: draft.environmentId, id: draft.projectId },
          draftId: draft.draftId,
          store: ui.worktreeRepositoryChoices,
          offersBaseBranch: (activeVcsStatus as { readonly isRepo?: boolean } | null)?.isRepo === false,
        });
      }
    }
    const detailsActiveForLists = ui.threadDetailsOpen || ui.threadDetailsInlineOpen;
    let pullRequestEntries: readonly unknown[] = [];
    let issueEntries: readonly unknown[] = [];
    let usageSummary: unknown = null;
    let usageLoading = false;
    if (activeEnvironmentId !== undefined && (ui.activeView === "threads" || ui.activeView === "pull-requests" || detailsActiveForLists || ui.diffDrawerVisible)) {
      const pullRequestList = AsyncResult.getOrElse(
        get(pullRequests.list({ environmentId: activeEnvironmentId, input: { state: "open", limit: 100 } })),
        () => null,
      );
      pullRequestEntries = pullRequestList?.entries ?? [];
    }
    if (activeEnvironmentId !== undefined && (ui.activeView === "threads" || ui.activeView === "issues" || detailsActiveForLists || ui.diffDrawerVisible)) {
      const issueList = AsyncResult.getOrElse(
        get(issues.list({ environmentId: activeEnvironmentId, input: { state: "open", limit: 100 } })),
        () => null,
      );
      issueEntries = issueList?.entries ?? [];
    }
    if (activeEnvironmentId !== undefined && ui.activeView === "usage") {
      const days = usageDaysBack(
        ui.usageRange === "1d"
          ? 1
          : ui.usageRange === "7d"
            ? 7
            : ui.usageRange === "90d"
              ? 90
              : ui.usageRange === "all"
                ? 3650
                : 30,
      );
      const usageResult = get(
        server.usageSummary({
          environmentId: activeEnvironmentId,
          input: {
            sinceDay: days.sinceDay as never,
            untilDay: days.untilDay as never,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          },
        }),
      );
      usageLoading = AsyncResult.isInitial(usageResult) || AsyncResult.isWaiting(usageResult);
      usageSummary = AsyncResult.getOrElse(usageResult, () => null);
    }

    // Web's `useT3ProjectFileState`: the project's `t3.json` actions, read while the Project scripts block shows.
    const projectFileScripts =
      workspaceEnvId !== undefined && activeWorkspaceCwd && resolveThreadDetailsVisibility(ui.clientSettings).scripts
        ? projectFileScriptsOf(
            AsyncResult.getOrElse(
              get(projectCommands.readFile({ environmentId: workspaceEnvId, input: { cwd: activeWorkspaceCwd, relativePath: T3_PROJECT_FILE_NAME, allowMissing: true } })),
              () => null,
            ),
          )
        : NO_PROJECT_FILE_SCRIPTS;

    const activeServerConfig = activeEnvironmentId === undefined
      ? serverConfig
      : get(server.configValueAtom(activeEnvironmentId));
    const shellError = shellState === null ? undefined : errorText(Option.getOrNull(shellState.error));
    const connectionError = errorText(connectionState.lastFailure) ?? shellError;
    const rawProviders = activeServerConfig?.providers ?? [];
    const pickerProviderEntries = composerProviderPickerEntries({
      providers: rawProviders,
      settings: activeServerConfig?.settings,
      projectId: activeProjectId,
    });
    const driverInstanceCounts = new Map<string, number>();
    for (const entry of pickerProviderEntries) {
      const rec = entry.snapshot as unknown as Record<string, unknown>;
      const driverKey = String(rec.driver ?? rec.provider ?? rec.instanceId ?? "");
      if (driverKey) driverInstanceCounts.set(driverKey, (driverInstanceCounts.get(driverKey) ?? 0) + 1);
    }
    const providerModels: ProviderModelOption[] = pickerProviderEntries.flatMap((pickerEntry) => {
      const provider = pickerEntry.snapshot;
      const providerRecord = provider as unknown as Record<string, unknown>;
      const instanceId = String(providerRecord.instanceId ?? providerRecord.provider ?? providerRecord.driver ?? "default");
      const providerLabel = String(providerRecord.displayName ?? providerRecord.label ?? instanceId);
      const driverKey = typeof providerRecord.driver === "string" ? providerRecord.driver : undefined;
      const showInstanceBadge = driverKey !== undefined && (driverInstanceCounts.get(driverKey) ?? 0) > 1;
      const authRecord = providerRecord.auth !== null && typeof providerRecord.auth === "object" && !Array.isArray(providerRecord.auth)
        ? providerRecord.auth as Record<string, unknown>
        : undefined;
      const providerAuthStatus = typeof authRecord?.status === "string"
        ? authRecord.status
        : typeof providerRecord.authStatus === "string"
          ? providerRecord.authStatus
          : undefined;
      const unavailableSubProvider = provider.subProviders?.find((subProvider) => subProvider.unavailableReason !== undefined);
      const providerUnavailableReason = pickerEntry.pickerReady
        ? undefined
        : typeof providerRecord.unavailableReason === "string"
          ? providerRecord.unavailableReason
          : providerRecord.installed === false
            ? "not installed"
            : providerAuthStatus === "unauthenticated"
              ? "authentication required"
              : unavailableSubProvider?.unavailableReason ??
                (typeof providerRecord.message === "string" && providerRecord.message.length > 0
                  ? providerRecord.message
                  : providerRecord.availability === "unavailable"
                    ? "unavailable"
                    : "setup required");
      return pickerEntry.models.map((model) => {
        const modelRecord = model as unknown as Record<string, unknown>;
        const capabilities = capabilityBadgesOf(modelRecord);
        const effortOptions = reasoningEffortOptionsForModel(modelRecord);
        const providerOptions = providerOptionsForModel(modelRecord);
        const contextWindow = typeof modelRecord.contextWindow === "number" || typeof modelRecord.contextWindow === "string"
          ? modelRecord.contextWindow
          : typeof modelRecord.contextWindowTokens === "number"
            ? modelRecord.contextWindowTokens
            : undefined;
        const unavailableReason =
          providerUnavailableReason ??
          (typeof modelRecord.unavailableReason === "string"
            ? modelRecord.unavailableReason
            : typeof modelRecord.authRequired === "boolean" && modelRecord.authRequired
              ? "authentication required"
              : undefined);
        const shortName = typeof modelRecord.shortName === "string" && modelRecord.shortName.length > 0
          ? modelRecord.shortName
          : undefined;
        const badge = typeof modelRecord.badge === "string" && modelRecord.badge.length > 0
          ? modelRecord.badge
          : undefined;
        const subProvider = typeof modelRecord.subProvider === "string" && modelRecord.subProvider.length > 0
          ? modelRecord.subProvider
          : undefined;
        const subProviderLabel = typeof modelRecord.subProviderLabel === "string" && modelRecord.subProviderLabel.length > 0
          ? modelRecord.subProviderLabel
          : undefined;
        const authStatus = typeof modelRecord.authStatus === "string"
          ? modelRecord.authStatus
          : providerAuthStatus;
        return {
          provider: instanceId,
          providerLabel,
          model: model.slug,
          label: String((model as { readonly name?: string }).name ?? model.slug),
          ...(shortName === undefined ? {} : { shortName }),
          ...(badge === undefined ? {} : { badge }),
          ...(modelRecord.isLegacy === true ? { isLegacy: true } : {}),
          ...(subProvider === undefined ? {} : { subProvider }),
          ...(subProviderLabel === undefined ? {} : { subProviderLabel }),
          ...(showInstanceBadge ? { instanceBadge: providerLabel } : {}),
          instanceId,
          ...(driverKey === undefined ? {} : { driver: driverKey }),
          ...(typeof providerRecord.accentColor === "string" ? { accentColor: providerRecord.accentColor } : {}),
          ...(typeof providerRecord.acpRegistryAgentId === "string" ? { acpRegistryAgentId: providerRecord.acpRegistryAgentId } : {}),
          ...(typeof providerRecord.iconUrl === "string" ? { iconUrl: providerRecord.iconUrl } : {}),
          ...(contextWindow === undefined ? {} : { contextWindow }),
          ...(capabilities.length === 0 ? {} : { capabilities, capabilityBadges: capabilities }),
          ...(effortOptions.length === 0 ? {} : { reasoningEffortOptions: effortOptions, effortOptions, supportsReasoningEffort: true }),
          ...(providerOptions.length === 0 ? {} : { providerOptions }),
          ...(authStatus === undefined ? {} : { authStatus }),
          pickerReady: pickerEntry.pickerReady,
          ...(unavailableReason === undefined ? {} : { isUnavailable: true, unavailableReason }),
          ...(modelRecord.isFavorite === true ? { isFavorite: true } : {}),
          ...(modelRecord.isPinned === true ? { isPinned: true } : {}),
          ...(modelRecord.isRecent === true ? { isRecent: true } : {}),
        };
      });
    });
    const availableModels = providerModels
      .filter((entry) => entry.pickerReady !== false && entry.isUnavailable !== true)
      .map((entry) => entry.model);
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
      threads: visibleThreadSummaries,
      activeProjectId,
      activeThreadId: activeThreadSummary?.id ?? null,
      activeView: ui.activeView,
      messages,
      feedEntries,
      checkpoints,
      activeRunActive,
      composerRunning: activeRunActive,
      providerSkillsScanning: (() => {
        const effectiveConfig = activeServerConfig ?? serverConfig;
        if (!effectiveConfig || activeEnvironmentId === undefined || !activeWorkspaceCwd) return false;
        const effectiveProvider = resolveEffectiveSkillProvider({
          composerControls: { provider: ui.selectedProvider },
          activeThread: activeThreadSummary,
          settings: { defaultProvider: ui.selectedProvider },
          serverConfig: effectiveConfig,
          activeProjectId,
        });
        const matchedProvider = effectiveProvider
          ? effectiveConfig.providers.find(
              (p) =>
                providerInstanceEnabledForPicker(p, effectiveConfig.settings, activeProjectId ?? null) &&
                p.installed &&
                (String(p.instanceId) === effectiveProvider || String(p.driver) === effectiveProvider),
            )
          : effectiveConfig.providers.find((p) => providerInstanceEnabledForPicker(p, effectiveConfig.settings, activeProjectId ?? null) && p.installed);
        const waiting =
          matchedProvider !== undefined
            ? T3Features.ProviderSkills.isProviderWorkspaceSnapshotScanning(
                get(
                  providerWorkspaceSnapshotRefresh({
                    environmentId: activeEnvironmentId,
                    instanceId: matchedProvider.instanceId,
                    cwd: activeWorkspaceCwd,
                  }),
                ),
              )
            : false;
        return isProviderSkillsScanning(effectiveConfig.providers, activeWorkspaceCwd, waiting);
      })(),
      canStopRun,
      hasEarlierHistory,
      ...(historyGaps === undefined ? {} : { historyGaps }),
      historyLoading,
      historyError,
      threadDetailsOpen: ui.threadDetailsOpen,
      threadDetailsInlineOpen: ui.threadDetailsInlineOpen,
      workspaceFiles,
      workspaceEntries,
      pendingApproval,
      ...(pendingApprovalShown ? { pendingApprovalShown } : {}),
      ...(forkAvailable ? { forkAvailable } : {}),
      pendingUserInput,
      pendingSecretRequest,
      requestCards,
      mcpSignIn: ui.mcpSignIn,
      threadUndoNotice: ui.threadUndoNotice,
      childThreadApprovals,
      threadRequests: ui.threadRequests,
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
      usageLoading,
      clientSettingsError: ui.clientSettingsError,
      settingsNotice: ui.settingsNotice,
      keybindingsSaving: ui.keybindingsSaving,
      providerAuth: ui.providerAuth,
      providerSetup: ui.providerSetup,
      addProviderSignIn: ui.addProviderSignIn,
      providerCreated: ui.providerCreated,
      settingsCategory: ui.settingsCategory,
      archivedThreads: ui.archivedThreads,
      branchToolbarPicker: ui.branchToolbarPicker,
      projectSettings: ui.projectSettings,
      providerRefresh: ui.providerRefresh,
      providerUpdates: ui.providerUpdates,
      textGeneratorModels: ui.textGeneratorModels,
      acpSessions: ui.acpSessions,
      settingsScope: ui.settingsScope,
      pendingScopedWrites: ui.pendingScopedWrites,
      composerControls: (() => {
        const scoped = ui.controlsScope === composerControlsScope(ui.activeDraftThreadId, activeThreadSummary?.id)
          ? ui
          : null;
        const threadRow = threadRows.find((thread) => thread.id === activeThreadSummary?.id);
        const provider = scoped?.selectedProvider ??
          (activeThreadSummary?.provider === undefined ? undefined : String(activeThreadSummary.provider));
        const model = scoped?.selectedModel ??
          (activeThreadSummary?.modelLabel === undefined ? undefined : String(activeThreadSummary.modelLabel));
        const effort = scoped?.selectedEffort ??
          effortFromModelSelectionOptions(unknownRecord(threadRow?.modelSelection)?.options);
        return {
          ...(provider === undefined ? {} : { provider }),
          ...(model === undefined ? {} : { model }),
          ...(effort === undefined ? {} : { effort }),
          runtimeMode: runtimeModeFromUpstream(
            resolveUpstreamRuntimeMode(scoped?.runtimeMode, threadRow?.runtimeMode, activeServerConfig?.settings?.defaultRuntimeMode),
          ),
          interactionMode: scoped?.interactionMode ??
            asInteractionMode(unknownRecord(threadRow)?.interactionMode) ??
            "default",
        };
      })(),
      environments,
      rawProjects: projectRows,
      projectFileScripts,
      rawThreadShells: threadRows,
      pendingThreadOrder: get(pendingThreadOrderHold.pendingThreadOrderAtom),
      optimisticThreadDrop: ui.optimisticThreadDrop,
      sidebarNavigations: ui.sidebarNavigations,
      activeThreadProjection,
      activeQueueWorkflow,
      worktreeSetup: activeWorktreeSetup,
      queuedRunEdit,
      queuedRunSaving,
      queuedRunBusyId: ui.queuedRunBusyId,
      branchMismatch: activeBranchMismatch,
      projectWorktreeLayout: ui.projectWorktreeLayout,
      worktreeRepositories: activeWorktreeRepositories,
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
      ...(shownDiffDrawerWidth(ui) === undefined ? {} : { diffDrawerWidth: shownDiffDrawerWidth(ui) }),
      terminalDrawerVisible: ui.terminalDrawerVisible,
      ...(ui.terminalHeightRows === undefined ? {} : { terminalHeightRows: ui.terminalHeightRows }),
      modal: ui.modal,
      activeProjectScope: get(activeProjectScopeAtom),
      ...(projectCloneRows.length === 0 ? {} : { projectClones: projectCloneRows }),
      activeDraftThreadId: ui.activeDraftThreadId,
      activeDraft: ui.activeDraft,
      ...(ui.pendingThreadFind === null ? {} : { pendingThreadFind: ui.pendingThreadFind }),
      statusHint: initial.statusHint,
      ...(ui.statusMessage === undefined ? {} : { statusMessage: ui.statusMessage }),
      ...(ui.threadToast === null ? {} : { threadToast: ui.threadToast }),
    };
  });

  // A folder's path means something to the server only when it runs on this machine (web `folderDropTarget`).
  const canReferenceAttachmentFolders = (environmentId: EnvironmentId) =>
    httpBaseIsOnThisMachine(Option.getOrNull(registry.get(session.preparedConnectionValueAtom(environmentId)))?.httpBaseUrl);
  // The composer's attachments (web's draft images and files, upload queue and held send), per draft or thread.
  const composerAttachments = createComposerAttachments({
    registry,
    commands: () => attachmentCommands as never,
    createAssetUrl: ((query: never) => assetCommands.createUrl(query)) as never,
    environment: (read, environmentId) => {
      const phase = T3Connection.presentConnectionState(read(catalog.stateValueAtom(environmentId))).phase;
      const prepared = Option.getOrNull(read(session.preparedConnectionValueAtom(environmentId)));
      return {
        connected: phase === "connected",
        operable: sessionHasScope(read(session.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope),
        config: read(server.configValueAtom(environmentId)) ?? null,
        connection: prepared === null ? null : { httpBaseUrl: prepared.httpBaseUrl, target: prepared.target },
      };
    },
    // Until the native codec is wired in, an image goes through unchanged.
    prepareImage: options.prepareImage ?? prepareImageForAttachment,
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
    insertComposerText: (text) =>
      registry.update(composerDraftAtom, (draft) => (draft.length === 0 || /\s$/.test(draft) ? `${draft}${text}` : `${draft} ${text}`)),
    readClipboardImage: () => readClipboardImage(),
    canReferenceFolders: (environmentId) => canReferenceAttachmentFolders(environmentId),
    randomId: () => randomUUID(),
  });
  const attachmentKeyOf = (current: Pick<TuiAppState, "activeDraft" | "activeThreadId">) =>
    composerAttachmentKey({ draftId: current.activeDraft?.draftId ?? null, threadId: current.activeThreadId });

  /** The draft or thread the composer is on and the environment its attachments upload to. */
  const attachmentTarget = (): AttachmentTarget | null => {
    const current = state;
    const thread = current.threads.find((candidate) => candidate.id === current.activeThreadId);
    const environmentId = (current.activeDraft?.environmentId ?? thread?.environmentId) as EnvironmentId | undefined;
    return environmentId === undefined ? null : { key: attachmentKeyOf(current), environmentId };
  };

  // Keys pasted into the composer (web's pending keys): kept in memory, never in the draft.
  const pastedSecrets = createPastedSecrets({
    registry,
    state: () => registry.get(stateAtom),
    canStore: (environmentId) =>
      sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope) &&
      registry.get(server.configValueAtom(environmentId))?.pastedSecretFiles === true,
    store: (request) => runProviderCommand(server.storePastedSecret as never, request),
    write: (text) => actions.updateComposerDraft(text),
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
    withdraw: (message) => updateUi((ui) => (ui.statusMessage === message ? { ...ui, statusMessage: undefined } : ui)),
  });

  const stateAtom: Atom.Atom<TuiAppState> = Atom.make((get): TuiAppState => {
    const heavy = get(heavyProjectionAtom);
    const key = attachmentKeyOf(heavy);
    const snapshot = get(composerAttachments.snapshotAtom);
    const answers = get(userInputAnswersAtom);
    // While a question is open the composer is its answer field; the thread's own draft waits in the atom.
    const answer = answerFieldText({ pendingUserInput: heavy.pendingUserInput, userInputAnswers: answers });
    const composerDraft = answer ?? get(composerDraftAtom);
    get(pastedSecrets.revisionAtom);
    return {
      ...heavy,
      userInputAnswers: answers,
      composerDraft,
      composerSecrets: pastedSecrets.viewOf(pastedSecretsKey({ ...heavy, userInputAnswers: answers }), composerDraft),
      ...(answer === null ? {} : { stashedComposerDraft: get(composerDraftAtom) }),
      // A queued message open in the composer has no attachments of its own.
      composerAttachments: heavy.queuedRunEdit == null ? composerAttachmentViews(snapshot, key) : [],
      composerHeldSend: snapshot.held[key] === true,
      viewHistory: viewHistoryAvailability(get(viewHistoryAtom)),
      threadVisits: get(threadVisitsAtom),
      draftAttachmentCounts: draftAttachmentCounts(snapshot),
    };
  });

  let state = registry.get(stateAtom);

  const providerCatalogMounts = new Map<string, () => void>();
  const unmountProviderCatalogs = () => {
    for (const unmount of providerCatalogMounts.values()) unmount();
    providerCatalogMounts.clear();
  };
  const refreshActiveProviderCatalog = (cwdOverride?: string | null, forceRefresh = false) => {
    if (providerCatalogsDisposed) return;
    const current = state;
    const activeThread = current.threads.find((thread) => thread.id === current.activeThreadId);
    const activeProject = current.projects.find(
      (project) =>
        project.id === (current.activeDraft?.projectId ?? activeThread?.projectId ?? current.activeProjectId),
    );
    const environmentId = (
      current.activeDraft?.environmentId ??
      current.activeEnvironmentId ??
      activeThread?.environmentId ??
      activeProject?.environmentId ??
      current.environments?.[0]?.environmentId
    ) as EnvironmentId | undefined;
    if (environmentId === undefined) {
      unmountProviderCatalogs();
      return;
    }
    const connectionState = registry.get(catalog.stateValueAtom(environmentId));
    const activeServerConfig = registry.get(server.configValueAtom(environmentId));
    const explicitCwd =
      typeof cwdOverride === "string" && cwdOverride.trim().length > 0
        ? cwdOverride.trim()
        : null;
    const cwd =
      explicitCwd ??
      resolveActiveWorkspaceCwd({
        activeDraft: current.activeDraft,
        activeThread,
        activeProject,
        serverConfig: activeServerConfig,
      });
    if (connectionState.phase !== "connected" || activeServerConfig == null || cwd === null) {
      unmountProviderCatalogs();
      return;
    }
    const usableProviders = activeServerConfig.providers.filter((provider) =>
      providerInstanceEnabledForPicker(provider, activeServerConfig.settings, current.activeProjectId ?? null) && provider.installed,
    );
    const rawActiveThread = current.rawThreadShells?.find((thread) => thread.id === current.activeThreadId);
    const rawModelSelection = rawActiveThread?.modelSelection as { readonly instanceId?: unknown } | null | undefined;
    const runtimeProvider = typeof rawActiveThread?.runtime?.providerInstanceId === "string" ? rawActiveThread.runtime.providerInstanceId : undefined;
    const legacyProvider = typeof (rawActiveThread as { readonly providerInstanceId?: unknown } | undefined)?.providerInstanceId === "string"
      ? String((rawActiveThread as { readonly providerInstanceId?: unknown } | undefined)?.providerInstanceId)
      : undefined;
    const threadProvider = typeof rawModelSelection?.instanceId === "string" ? rawModelSelection.instanceId : runtimeProvider ?? legacyProvider;
    const resolvedProviderKey = resolveEffectiveSkillProvider({
      composerControls: current.composerControls,
      activeThread: threadProvider ? { provider: threadProvider } : activeThread,
      settings: current.settings,
      serverConfig: activeServerConfig,
      activeProjectId: current.activeProjectId,
    });
    const activeProvider =
      (resolvedProviderKey === null
        ? undefined
        : usableProviders.find((provider) => String(provider.instanceId) === resolvedProviderKey) ??
          usableProviders.find((provider) => String(provider.driver) === resolvedProviderKey)) ??
      usableProviders[0];
    const providers = activeProvider === undefined ? [] : [activeProvider];
    const desired = new Map(
      providers.map((provider) => [
        JSON.stringify([environmentId, provider.instanceId, cwd]),
        provider,
      ] as const),
    );
    for (const [key, unmount] of providerCatalogMounts) {
      if (!desired.has(key)) {
        unmount();
        providerCatalogMounts.delete(key);
      }
    }
    for (const [key, provider] of desired) {
      const target = { environmentId, instanceId: provider.instanceId, cwd };
      if (!providerCatalogMounts.has(key)) {
        providerCatalogMounts.set(key, registry.mount(providerWorkspaceSnapshotRefresh(target)));
      } else if (forceRefresh || explicitCwd !== null) {
        registry.refresh(providerWorkspaceSnapshotRefresh(target));
      }
    }
  };
  let providerCatalogRefreshQueued = false;
  let providerCatalogRefreshForcePending = false;
  let providerCatalogsDisposed = false;
  const queueProviderCatalogRefresh = (forceRefresh = false) => {
    if (providerCatalogsDisposed) return;
    if (forceRefresh) providerCatalogRefreshForcePending = true;
    if (providerCatalogRefreshQueued) return;
    providerCatalogRefreshQueued = true;
    queueMicrotask(() => {
      providerCatalogRefreshQueued = false;
      const shouldForce = providerCatalogRefreshForcePending;
      providerCatalogRefreshForcePending = false;
      if (!providerCatalogsDisposed) refreshActiveProviderCatalog(undefined, shouldForce);
    });
  };

  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const stopProjection = registry.subscribe(
    stateAtom,
    (next) => {
      state = next;
      emit();
    },
    { immediate: true },
  );
  // Typing only touches the lightweight draft atom; provider catalogs refresh when the heavy
  // projection changes or the composer trigger sigil (`@`, `/`, `$`) changes.
  // A queued edit that ended or a question that was resolved hands its pending keys back to the thread's draft.
  const stopPastedSecretsWatch = registry.subscribe(stateAtom, (next) => pastedSecrets.adopt(next));
  const stopCatalogRefresh = registry.subscribe(heavyProjectionAtom, () => queueProviderCatalogRefresh(), {
    immediate: true,
  });
  let lastTriggerSigil = composerTriggerSigil(registry.get(composerDraftAtom));
  const stopDraftTriggerWatch = registry.subscribe(composerDraftAtom, (draft) => {
    const sigil = composerTriggerSigil(draft);
    if (sigil === lastTriggerSigil) return;
    lastTriggerSigil = sigil;
    queueProviderCatalogRefresh(sigil === "/" || sigil === "$");
  });
  // An edit to the prompt drops a send held for the draft's images (web `composerDraftContentChanged`).
  const stopAttachmentDraftWatch = registry.subscribe(composerDraftAtom, (draft) =>
    composerAttachments.noteDraftText(attachmentKeyOf(state), draft),
  );
  void randomUUID; // keeps Bun's crypto path warm; SecureRandom supplies command ids in normal use.

  type UiState = {
    readonly activeProjectId: string | null;
    readonly activeThreadId: string | null;
    /** Environment of the selected thread when it is not in the shell list (subagent child, search hit). */
    readonly activeThreadEnvironmentId: string | undefined;
    readonly activeThreadTitleHint: string | undefined;
    readonly activeView: WorkspaceViewKind;
    readonly activeDraftThreadId: string | null;
    readonly activeDraft: ActiveDraftViewState | null;
    /** Find a search result asked the thread view to open (web's `openThreadFindOnQuery`). */
    readonly pendingThreadFind: { readonly threadId: string; readonly find: PendingThreadFind } | null;
    readonly lastUsedProjectKey: string | null;
    readonly controlsScope: string | null;
    readonly sidebarVisible: boolean;
    readonly sidebarWidth: number | undefined;
    readonly diffDrawerVisible: boolean;
    readonly diffDrawerWidth: number | undefined;
    readonly diffDrawerWidths: Readonly<Record<string, number>>;
    readonly terminalDrawerVisible: boolean;
    readonly terminalHeightRows: number | undefined;
    readonly threadDetailsOpen: boolean;
    readonly threadDetailsInlineOpen: boolean;
    readonly modal: ActiveModal;
    readonly diffLayout: "unified" | "split";
    readonly selectedProvider: string | undefined;
    readonly selectedModel: string | undefined;
    readonly selectedEffort: string | undefined;
    readonly selectedOptionOverrides: Readonly<Record<string, string | boolean>>;
    readonly runtimeMode: RuntimeMode | undefined;
    readonly interactionMode: ComposerInteractionMode | undefined;
    readonly workspaceBrowseQuery: string;
    readonly activeEnvironmentId: string | undefined;
    readonly usageRange: "1d" | "7d" | "30d" | "90d" | "all";
    readonly statusMessage: string | undefined;
    readonly threadToast: ThreadToast | null;
    readonly clientSettingsError: string | null;
    readonly settingsNotice: SettingsNotice | null;
    readonly keybindingsSaving: string | null;
    readonly providerAuth: ProviderAuthView | null;
    readonly providerSetup: ProviderSetupState;
    readonly addProviderSignIn: { readonly environmentId: string; readonly instanceId: string } | null;
    readonly providerCreated: { readonly environmentId: string; readonly instanceId: string; readonly token: number } | null;
    readonly settingsCategory: string;
    readonly archivedThreads: ArchivedThreadsView;
    readonly branchToolbarPicker: BranchToolbarPickerView | null;
    readonly projectSettings: ProjectSettingsView;
    readonly queuedRunBusyId: string | null;
    readonly branchRestoring: readonly string[];
    readonly projectWorktreeLayout: ProjectWorktreeLayoutView;
    readonly worktreeRepositoryChoices: WorktreeRepositoryChoices;
    readonly threadRequests: ThreadRequestsView;
    readonly secretRequests: SecretRequestsView;
    readonly feedbackRequests: FeedbackRequestsView;
    readonly mcpSignIn: McpSignInDialogView | null;
    readonly threadUndoNotice: ThreadUndoNoticeView | null;
    readonly chatGptWelcomeAcknowledged: readonly string[];
    readonly providerRefresh: Readonly<Record<string, { readonly refreshing: boolean; readonly stamp: ProviderRefreshStamp | null }>>;
    readonly providerUpdates: ProviderUpdatesView;
    readonly textGeneratorModels: TextGeneratorModelsState;
    readonly acpSessions: AcpSessionsView | null;
    readonly settingsScope: SettingsScopeSearch;
    readonly pendingScopedWrites: readonly PendingScopedWrite[];
    readonly optimisticThreadDrop: SidebarOptimisticDrop | null;
    readonly sidebarNavigations: number;
    readonly clientSettings: typeof initialClientSettings;
    readonly toolCollapse: Map<string, boolean>;
  };
  const updateUi = (updater: (ui: UiState) => UiState) => {
    registry.update(uiAtom, updater);
  };
  const persistLayout = (ui: UiState): UiState => {
    saveLayoutPrefs(layoutPrefsPath, {
      ...(ui.sidebarWidth === undefined ? {} : { sidebarWidth: ui.sidebarWidth }),
      ...(ui.diffDrawerWidth === undefined ? {} : { diffDrawerWidth: ui.diffDrawerWidth }),
      diffDrawerWidths: ui.diffDrawerWidths,
    });
    return ui;
  };
  const settingsWrites = createSettingsWrites({
    persistServer: (request) =>
      Effect.runPromiseExit(server.updateSettings.run(registry, request)).then((exit) =>
        Exit.isSuccess(exit)
          ? { _tag: "Success" as const, value: exit.value }
          : { _tag: "Failure" as const, cause: exit.cause, interrupted: Cause.hasInterruptsOnly(exit.cause) },
      ),
    readSettings: (environmentId) => registry.get(server.configValueAtom(environmentId))?.settings ?? null,
    readSessionState: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    persistClient: (patch) => actions.updateClientSettings?.(patch),
    updatePendingWrites: (update) =>
      updateUi((ui) => ({ ...ui, pendingScopedWrites: update(ui.pendingScopedWrites) })),
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
  });
  /** Runs a server command for one environment, settling to web's atom command result shape. */
  const runProviderCommand = <T>(
    command: { readonly run: (registry: AtomRegistry.AtomRegistry, request: never) => Effect.Effect<T, unknown> },
    request: object,
  ): Promise<ProviderCommandResult<T>> =>
    Effect.runPromiseExit(command.run(registry, request as never)).then((exit) =>
      Exit.isSuccess(exit)
        ? { _tag: "Success" as const, value: exit.value }
        : { _tag: "Failure" as const, cause: exit.cause, interrupted: Cause.hasInterruptsOnly(exit.cause) },
    );
  const branchRestore = createBranchRestore({
    canWriteSourceControl: (environmentId) => sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), AuthSourceControlWriteScope),
    switchRef: (request) => runProviderCommand(vcs.switchRef as never, request),
    updateMetadata: (request) => runProviderCommand(commands.updateMetadata as never, request),
    refreshStatus: (environmentId, cwd) => registry.refresh(vcs.status({ environmentId, input: { cwd } })),
    confirm: (request) => actions.confirm?.(request) ?? Promise.resolve(false),
    notify: (title, description) => updateUi((ui) => ({ ...ui, statusMessage: `${title}: ${description}` })),
    publishRestoring: (threadKeys) => updateUi((ui) => ({ ...ui, branchRestoring: threadKeys })),
  });
  const projectWorktreeLayout = createProjectWorktreeLayout({
    hasScope: (environmentId, scope) => sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), scope),
    managedPolicy: (environmentId) => registry.get(server.configValueAtom(environmentId))?.managedPolicy,
    readCommands: (request) => runProviderCommand(filesystem.readLayoutCommands as never, request),
    approveCommands: (request) => runProviderCommand(filesystem.approveLayoutCommands as never, request),
    publish: (view) => updateUi((ui) => ({ ...ui, projectWorktreeLayout: view })),
    notify: (title, description) =>
      updateUi((ui) => ({ ...ui, settingsNotice: { level: "error", title, ...(description === undefined ? {} : { description }) } })),
  });
  const providerInstanceWrites = createProviderInstanceWrites({
    updateSettings: (request) => runProviderCommand(server.updateSettings as never, request),
    uninstallAcpRegistryManagedBinary: (request) => runProviderCommand(server.uninstallAcpRegistryManagedBinary as never, request),
    refreshProviders: (request) => runProviderCommand(server.refreshProviders as never, request),
    readSettings: (environmentId) => registry.get(server.configValueAtom(environmentId))?.settings ?? null,
    readProviders: (environmentId) => registry.get(server.providersValueAtom(environmentId)) ?? [],
    readSessionState: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    updateEnvironmentSettings: (environmentId, patch) =>
      settingsWrites.updateEnvironment(environmentId, (state.environments ?? []).map(toScopedSettingsEnvironment), patch),
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
    onRefresh: (environmentId, refreshing, stamp) =>
      updateUi((ui) => ({
        ...ui,
        providerRefresh: {
          ...ui.providerRefresh,
          [environmentId]: { refreshing, stamp: stamp ?? ui.providerRefresh[environmentId]?.stamp ?? null },
        },
      })),
    now: () => new Date(),
  });
  const acpSessions = createAcpSessions({
    listSessions: (request) => runProviderCommand(server.listAcpRegistrySessions as never, request),
    importSession: (request) => runProviderCommand(server.importAcpRegistrySession as never, request),
    deleteSession: (request) => runProviderCommand(server.deleteAcpRegistrySession as never, request),
    listProviders: (request) => runProviderCommand(server.listAcpRegistryProviders as never, request),
    setProvider: (request) => runProviderCommand(server.setAcpRegistryProvider as never, request),
    disableProvider: (request) => runProviderCommand(server.disableAcpRegistryProvider as never, request),
    logout: (request) => runProviderCommand(server.logoutAcpRegistry as never, request),
    readSessionState: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
    publish: (view) => updateUi((ui) => ({ ...ui, acpSessions: view })),
  });
  const textGenerators = createTextGenerators({
    listModels: (request) => runProviderCommand(server.listTextGeneratorModels as never, request),
    readSettings: (environmentId) => registry.get(server.configValueAtom(environmentId))?.settings ?? null,
    updateEnvironmentSettings: (patch, environmentId, saveOptions) =>
      actions.updateEnvironmentSettings?.(patch as never, environmentId, saveOptions) ?? Promise.resolve(),
    models: {
      read: () => registry.get(uiAtom).textGeneratorModels,
      write: (update) => updateUi((ui) => ({ ...ui, textGeneratorModels: update(ui.textGeneratorModels) })),
    },
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
  });
  // Settings › Keybindings: web's saves, removals and "Open keybindings.json", on every connected environment of the page's scope.
  const keybindings = createKeybindingsSettings({
    scope: () => keybindingsPageScope(state).scope,
    hasScope: (environmentId, scope) => sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), scope),
    upsert: (request) => runProviderCommand(server.upsertKeybinding as never, request),
    remove: (request) => runProviderCommand(server.removeKeybinding as never, request),
    openInEditor: (request) => runProviderCommand(shellCommands.openInEditor as never, request),
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
    setSaving: (command) => updateUi((ui) => ({ ...ui, keybindingsSaving: command })),
  });
  const providerUpdates = createProviderUpdates({
    updateProvider: (request) => runProviderCommand(server.updateProvider as never, request),
    refreshProviders: (request) => runProviderCommand(server.refreshProviders as never, request),
    environments: () =>
      (state.environments ?? []).map((environment) => ({
        environmentId: environment.environmentId as EnvironmentId,
        label: environment.label ?? environment.environmentId,
        connected: environment.phase === "connected",
      })),
    readProviders: (environmentId) => registry.get(server.providersValueAtom(environmentId)) ?? [],
    // Web's `primaryServerProvidersAtom`; the first environment is the TUI's primary.
    primaryProviders: () => {
      const primary = state.environments?.[0]?.environmentId;
      return primary === undefined ? [] : (registry.get(server.providersValueAtom(primary as EnvironmentId)) ?? []);
    },
    readSessionState: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
    copy: (text, label) => actions.copyToClipboard?.(text, label),
    publish: (view) => updateUi((ui) => ({ ...ui, providerUpdates: view })),
    schedule: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const stopProviderUpdatesWatch = registry.subscribe(stateAtom, () => providerUpdates.syncPill(), { immediate: true });
  const threadNotifications = createThreadNotifications({
    registry,
    environmentIds: () => enabledEnvironmentIds(registry.get(catalog.catalogValueAtom)),
    shellStateAtom: (environmentId) => shell.stateValueAtom(environmentId),
    threads,
    settings: () => registry.get(uiAtom).clientSettings,
    inProjectScope: (environmentId, projectId) =>
      registry.get(activeProjectScopeAtom)?.has(`${environmentId}:${projectId}`) ?? true,
    // Settings cover the thread, as web's settings route does.
    isOnScreen: (environmentId, thread) => {
      if ((state.activeView ?? "threads") !== "threads" || state.activeDraft != null || state.modal.kind === "settings") return false;
      const active = state.rawThreadShells?.find((candidate) => candidate.id === state.activeThreadId);
      if (active?.environmentId !== environmentId) return false;
      if (active.id === thread.id) return true;
      if (thread.lineage.sideChat !== true || !state.diffDrawerVisible) return false;
      const surface = getRightPanelStoreForIntegrationKey(actions).activeSurface(rightPanelThreadKeyFor(state));
      return surface?.kind === "thread" && surface.threadId === thread.id;
    },
    subscribe: (listener) => registry.subscribe(stateAtom, () => listener()),
    alerts: options.terminalAlerts,
    publish: (toast) => updateUi((ui) => ({ ...ui, threadToast: toast })),
  });
  // Web's success toast for a finished clone: its message goes to the status line, once per attempt.
  const announceFinishedClones = createCloneAnnouncer();
  const stopCloneAnnouncements = registry.subscribe(
    heavyProjectionAtom,
    (heavy) => {
      const messages = announceFinishedClones(heavy.projectClones ?? []);
      const message = messages.at(-1);
      if (message !== undefined) updateUi((ui) => ({ ...ui, statusMessage: message }));
    },
    { immediate: true },
  );
  const providerAuth = createProviderAuth({
    registry,
    server,
    session,
    openExternalUrl: options.onOpenExternalUrl,
    copy: (text, label) => actions.copyToClipboard?.(text, label),
    publish: (view) => updateUi((ui) => ({ ...ui, providerAuth: view })),
  });
  // The sign-in session lives as long as its dialog, or the Add provider dialog's ChatGPT account: any other modal closes it.
  const stopProviderAuthWatch = registry.subscribe(uiAtom, (ui) => {
    const wanted = ui.modal.kind === "provider-auth" || (ui.modal.kind === "add-provider" && ui.addProviderSignIn !== null);
    if (!wanted && providerAuth.view() !== null) providerAuth.close();
  });
  const providerSetup = createProviderSetup({
    registry,
    server,
    openExternalUrl: options.onOpenExternalUrl,
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
    publish: (setup) => updateUi((ui) => ({ ...ui, providerSetup: setup })),
  });
  // The Setup sections read install and auth state while Settings is open, as web's editor does while mounted.
  const providerSetupTargetsAtom = Atom.make((get) => {
    const ui = get(uiAtom);
    if (ui.modal.kind !== "settings") return "[]";
    return JSON.stringify(
      providerSetupTargets(
        enabledEnvironmentIds(get(catalog.catalogValueAtom)).map((environmentId) => {
          const config = get(server.configValueAtom(environmentId));
          return { environmentId, providers: config?.providers ?? [], settings: config?.settings ?? null };
        }),
      ),
    );
  });
  const stopProviderSetupWatch = registry.subscribe(
    providerSetupTargetsAtom,
    (targets) => providerSetup.sync(JSON.parse(targets)),
    { immediate: true },
  );
  // Settings › Archive: the archived snapshots of the page's scope (web `archivedThreadsState.ts`), watched only
  // while the page is shown.
  const archivedSnapshotAtom = (environmentId: EnvironmentId) =>
    orchestration.archivedShellSnapshot({ environmentId, input: {} });
  const archivedSnapshotsAtom = T3State.ThreadsState.createArchivedThreadSnapshotsAtomFamily({
    getSnapshotAtom: archivedSnapshotAtom,
    hiddenThreadTagsAtom: server.hiddenThreadTagsAtom,
    hiddenThreadKeysAtom: threads.hiddenThreadKeysAtom,
    liveThreadRefsAtom: threads.threadRefsAtom,
    anyEnvironmentHidingAtom: threads.anyEnvironmentHidingAtom,
    labelPrefix: "tui:archived-thread-snapshots",
  });
  const archivedThreads = createArchivedThreads({
    watch: (environmentKey, onChange) =>
      registry.subscribe(archivedSnapshotsAtom(environmentKey), onChange, { immediate: true }),
    refresh: (environmentId) => registry.refresh(archivedSnapshotAtom(environmentId)),
    unarchive: (request) => runProviderCommand(commands.unarchive as never, request),
    // The sidebar's delete, so an archived thread's orphaned worktree is offered too.
    deleteThread: (request) => threadActions.deleteThread({ environmentId: request.environmentId, threadId: request.input.threadId }),
    readSessionState: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    confirmThreadDelete: () => registry.get(uiAtom).clientSettings.confirmThreadDelete,
    confirm: (request) => actions.confirm?.(request) ?? Promise.resolve(false),
    notify: (notice) => updateUi((ui) => ({ ...ui, settingsNotice: notice })),
    publish: (view) => updateUi((ui) => ({ ...ui, archivedThreads: view })),
  });
  const archivedThreadsScopeAtom = Atom.make((get) => {
    const current = get(stateAtom);
    const showingSettings =
      current.modal.kind === "settings" || ("returnTo" in current.modal && current.modal.returnTo === "settings");
    return showingSettings && current.settingsCategory === "archived"
      ? JSON.stringify(settingsScopeContextOf(current, "scoped").scope.environmentIds)
      : null;
  });
  const stopArchivedThreadsWatch = registry.subscribe(
    archivedThreadsScopeAtom,
    (environmentIds) => archivedThreads.sync(environmentIds === null ? null : JSON.parse(environmentIds)),
    { immediate: true },
  );
  // The composer's branch toolbar (web `BranchToolbar`): the Branch, Workspace and Run on pickers.
  const branchToolbar = createBranchToolbarController({
    registry,
    getState: () => state,
    vcs: vcs as never,
    commands: commands as never,
    run: runProviderCommand as never,
    session: (environmentId) => registry.get(session.sessionStateAtom(environmentId as EnvironmentId)),
    setPinned: (environmentId, pinned) => runProviderCommand(environmentCatalog.setPinned as never, { environmentId, pinned }),
    updateDraft: (patch) => actions.updateActiveDraft?.(patch),
    publish: (view) => updateUi((ui) => ({ ...ui, branchToolbarPicker: view })),
    setModalOpen: (open) =>
      updateUi((ui) => ({ ...ui, modal: open ? { kind: "branch-toolbar" } : ui.modal.kind === "branch-toolbar" ? { kind: "none" } : ui.modal })),
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
    copy: (text) => actions.copyToClipboard?.(text, "branch name"),
    newWorktreesStartFromOrigin: (environmentId, projectId) => {
      const project = state.rawProjects?.find((candidate) => candidate.id === projectId && candidate.environmentId === environmentId) ?? null;
      const settings = registry.get(server.settingsValueAtom(environmentId as EnvironmentId)) ?? DEFAULT_SERVER_SETTINGS;
      return T3Shared.ProjectSettings.resolveProjectSettings(settings, (project?.id ?? null) as ProjectId | null, project).settings.newWorktreesStartFromOrigin;
    },
  });
  listeners.add(() => branchToolbar.onState());
  // Settings › Projects (web `ProjectSettingsPanel`, `useProjectGroupUpdate`): group writes, removal and the page's locks.
  // Waits for a project to show up in, or leave, the project list (a clone, an added folder, a removal): true once it
  // does, false after the timeout. Closing the app drops the waits unsettled, so nothing after them reads a closed store.
  const projectListingWaits = new Set<() => void>();
  const waitForProjectListing = (environmentId: string, projectId: string, listed: boolean, timeoutMs: number) =>
    new Promise<boolean>((resolve) => {
      let settled = false;
      let unsubscribe = () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      const drop = () => {
        settled = true;
        clearTimeout(timer);
        unsubscribe();
        projectListingWaits.delete(drop);
      };
      const finish = (met: boolean) => {
        if (settled) return;
        drop();
        resolve(met);
      };
      unsubscribe = registry.subscribe(
        projects.projectsAtom,
        (rows) => {
          if (rows.some((row) => row.environmentId === environmentId && row.id === projectId) === listed) finish(true);
        },
        { immediate: true },
      );
      if (settled) unsubscribe();
      else {
        projectListingWaits.add(drop);
        timer = setTimeout(() => finish(false), timeoutMs);
      }
    });
  const waitForProjectRemoval = (environmentId: EnvironmentId, projectId: ProjectId, timeoutMs = 5_000) =>
    waitForProjectListing(environmentId, projectId, false, timeoutMs);
  // Thread details › Project scripts: web's useProjectScriptEditing (writes), ProjectScriptsControl (menu) and
  // useChatTerminalActions.runProjectScript (running).
  let terminalController: LiveTerminalController | null = null;
  const hasEnvironmentScope = (environmentId: EnvironmentId, scope: Parameters<typeof sessionHasScope>[1]) =>
    sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), scope);
  const projectScriptEditing = createProjectScriptEditing({
    readSettings: (environmentId) => registry.get(server.configValueAtom(environmentId))?.settings ?? null,
    readConfig: (environmentId) => {
      const config = registry.get(server.configValueAtom(environmentId));
      return config === null || config === undefined
        ? null
        : { keybindings: config.keybindings, projectSettingsOverrides: config.environment.capabilities.projectSettingsOverrides === true };
    },
    readProjects: (environmentId) => registry.get(projects.projectsAtom).filter((project) => project.environmentId === environmentId),
    hasScope: hasEnvironmentScope,
    updateSettings: (request) => runProviderCommand(server.updateSettings as never, request),
    upsertKeybinding: (request) => runProviderCommand(server.upsertKeybinding as never, request),
    removeKeybinding: (request) => runProviderCommand(server.removeKeybinding as never, request),
  });
  /** The project the details panel shows: the active draft's, else the active thread's, else the active project. */
  const activeScriptsProject = () => {
    const thread = state.threads.find((value) => value.id === state.activeThreadId);
    const projectId = state.activeDraft?.projectId ?? thread?.projectId ?? state.activeProjectId;
    const environmentId = (state.activeDraft?.environmentId ?? thread?.environmentId) as EnvironmentId | undefined;
    return state.rawProjects?.find(
      (candidate) => String(candidate.id) === projectId && (environmentId === undefined || candidate.environmentId === environmentId),
    );
  };
  const activeProjectScripts = (): ActiveProjectScripts | null => {
    const project = activeScriptsProject();
    if (project === undefined) return null;
    const config = registry.get(server.configValueAtom(project.environmentId));
    if (config === null || config === undefined) return null;
    return {
      target: { environmentId: project.environmentId, project },
      scripts: T3Shared.ProjectScripts.resolveProjectScripts(config.settings, project),
      keybindings: config.keybindings,
    };
  };
  const offlineScriptTerminal = {
    tabs: [] as const,
    activeTabId: "",
    runScript: async () => ({ ok: false as const, message: "The terminal is not ready." }),
  };
  const projectScripts = createProjectScriptsActions({
    editing: projectScriptEditing,
    active: activeProjectScripts,
    hasScope: hasEnvironmentScope,
    run: (script) =>
      runProjectScriptInTerminal(
        {
          target: () => {
            const thread = state.threads.find((value) => value.id === state.activeThreadId);
            const project = thread === undefined ? undefined : state.projects.find((value) => value.id === thread.projectId && value.environmentId === thread.environmentId);
            if (thread === undefined || project?.workspaceRoot === undefined) return null;
            return {
              environmentId: thread.environmentId as EnvironmentId,
              threadId: thread.id as ThreadId,
              worktreePath: thread.worktreePath ?? null,
              projectWorkspaceRoot: project.workspaceRoot,
            };
          },
          hasScope: hasEnvironmentScope,
          terminals: () => {
            const controller = terminalController;
            return controller === null
              ? offlineScriptTerminal
              : { tabs: controller.state.tabs, activeTabId: controller.state.activeTabId, runScript: (options) => controller.runScript(options) };
          },
          sessions: (target) => {
            const metadata = registry.get(terminal.metadata({ environmentId: target.environmentId, input: null }));
            return metadata._tag === "Success"
              ? metadata.value.filter((summary) => summary.threadId === target.threadId)
              : null;
          },
          showDrawer: () => updateUi((ui) => ({ ...ui, terminalDrawerVisible: true })),
          notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
        },
        script,
      ),
    openEditor: (editor) => updateUi((ui) => ({ ...ui, modal: { kind: "project-script-editor", session: editor } })),
    closeEditor: (editor) =>
      updateUi((ui) => (ui.modal.kind === "project-script-editor" && ui.modal.session === editor ? { ...ui, modal: { kind: "none" } } : ui)),
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
  });
  const projectSettings = createProjectSettings({
    updateProject: (request) => runProviderCommand(projectCommands.update as never, request),
    deleteProject: (request) => runProviderCommand(projectCommands.delete as never, request),
    readSessionState: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    environmentReady: (environmentId) => {
      const environment = state.environments?.find((candidate) => candidate.environmentId === environmentId);
      return environment?.phase === "connected" && environment.serverConfig != null;
    },
    readContext: () => settingsScopeContextOf(state, "scoped"),
    selectScope: (search) => updateUi((ui) => ({ ...ui, settingsScope: search })),
    readGroupingSettings: () => registry.get(uiAtom).clientSettings,
    updateClientSettings: (patch) => actions.updateClientSettings?.(patch),
    readThreads: () => state.rawThreadShells ?? [],
    snapshotSequence: (environmentId) =>
      T3State.ShellState.shellSnapshotSequence(registry.get(shell.stateValueAtom(environmentId))),
    unloadedThreadCount: (members) =>
      unloadedProjectThreadCount({
        members,
        threads: state.rawThreadShells ?? [],
        olderSettled: (environmentId) =>
          registry.get(olderSettledUpstream.olderSettledThreads.olderSettledAtom(environmentId)),
      }),
    waitForRemoval: waitForProjectRemoval,
    // The TUI keeps one draft thread at a time, as `activeDraft`; its text and attachments belong to the draft, not the project.
    moveDraft: (from, to) => {
      const draft = registry.get(uiAtom).activeDraft;
      if (draft === null || draft.projectId !== from.id || draft.environmentId !== from.environmentId) return;
      applyActiveDraft(
        to === null
          ? null
          : {
              ...draft,
              projectId: to.id,
              environmentId: to.environmentId,
              projectTitle: to.title,
              workspaceRoot: to.workspaceRoot,
              branch: null,
              worktreePath: null,
            },
      );
    },
    confirm: (request) => actions.confirm?.(request) ?? Promise.resolve(false),
    // Web's toast: the settings page shows the notice itself, anywhere else (the sidebar's pin) it goes to the status line.
    notify: (notice) =>
      updateUi((ui) => ({
        ...ui,
        settingsNotice: notice,
        ...(ui.modal.kind === "settings"
          ? {}
          : { statusMessage: notice.description ? `${notice.title}: ${notice.description}` : notice.title }),
      })),
    publish: (view) => updateUi((ui) => ({ ...ui, projectSettings: view })),
  });
  // Web's `localApi.dialogs.confirm`: the promise settles when the dialog answers, or false when anything replaces it.
  let pendingConfirm: { readonly id: string; readonly resolve: (confirmed: boolean) => void } | null = null;
  const settleConfirm = (confirmed: boolean) => {
    const settling = pendingConfirm;
    pendingConfirm = null;
    settling?.resolve(confirmed);
  };
  const stopConfirmWatch = registry.subscribe(uiAtom, (ui) => {
    if (pendingConfirm !== null && !(ui.modal.kind === "confirm" && ui.modal.confirmId === pendingConfirm.id)) {
      settleConfirm(false);
    }
  });
  // Web's `worktreeLayoutApproval.ts`: the question a worktree send asks before the project's layout commands run.
  let pendingLayoutApproval: { readonly id: number; readonly resolve: (approved: boolean) => void } | null = null;
  let lastLayoutApprovalId = 0;
  const settleLayoutApproval = (approved: boolean) => {
    const settling = pendingLayoutApproval;
    pendingLayoutApproval = null;
    settling?.resolve(approved);
  };
  const stopLayoutApprovalWatch = registry.subscribe(uiAtom, (ui) => {
    if (pendingLayoutApproval !== null && !(ui.modal.kind === "worktree-layout-approval" && ui.modal.requestId === pendingLayoutApproval.id)) {
      settleLayoutApproval(false);
    }
  });
  // Web's router history: every place the view shows is one entry (`state/viewHistory.ts`).
  // One entry per settled change: an action that clears the thread and then selects another is one visit.
  let viewHistoryVisitQueued = false;
  let viewHistoryStopped = false;
  // Navigations web makes with `replace` say so: the next visit swaps the entry at the cursor instead of pushing.
  let replaceNextViewVisit = false;
  const visitCurrentViewLocation = () => {
    const replace = replaceNextViewVisit;
    replaceNextViewVisit = false;
    const location = viewLocationOf(registry.get(uiAtom));
    registry.update(viewHistoryAtom, (history) => visitViewLocation(history, location, { replace }));
    if (location.kind === "thread") registry.update(threadVisitsAtom, (visits) => recordThreadVisit(visits, location.threadId));
    else if (location.kind === "draft") registry.update(threadVisitsAtom, (visits) => recordThreadVisit(visits, recentDraftKey(location.draft.draftId)));
  };
  visitCurrentViewLocation();
  const stopViewHistorySubscription = registry.subscribe(uiAtom, () => {
    if (viewHistoryVisitQueued) return;
    viewHistoryVisitQueued = true;
    queueMicrotask(() => {
      viewHistoryVisitQueued = false;
      if (!viewHistoryStopped) visitCurrentViewLocation();
    });
  });
  /** Runs a navigation that web makes with `replace: true`. */
  const navigateReplacing = (navigate: () => void) => {
    replaceNextViewVisit = true;
    try {
      navigate();
    } finally {
      // The visit is queued by the navigation itself; a navigation that changed nothing must not leave the flag set.
      queueMicrotask(() => {
        replaceNextViewVisit = false;
      });
    }
  };
  /** Drafts that became threads (`ThreadRouteView`'s draftRedirect) and drafts discarded: their entries resolve when visited. */
  const promotedDrafts = new Map<string, string>();
  const discardedDrafts = new Set<string>();
  const stopViewHistoryWatch = () => {
    viewHistoryStopped = true;
    stopViewHistorySubscription();
  };
  /** Shows `location` again, through the same actions a click would run. */
  const openViewLocation = (location: ViewLocation) => {
    if (location.kind === "settings") {
      updateUi((ui) => ({ ...ui, modal: { kind: "settings" } }));
      return;
    }
    if (registry.get(uiAtom).modal.kind === "settings") updateUi((ui) => ({ ...ui, modal: { kind: "none" } }));
    if (location.kind === "view") {
      actions.setActiveView?.(location.view);
      return;
    }
    if (registry.get(uiAtom).activeView !== "threads") actions.setActiveView?.("threads");
    const threadExists = (threadId: string) =>
      state.threads.some((thread) => thread.id === threadId) ||
      state.rawThreadShells?.some((thread) => thread.id === threadId) === true;
    // Web's draft route: a promoted draft redirects to its thread, a gone one to the index, both with `replace`.
    const openThreadOrIndex = (threadId: string) =>
      navigateReplacing(() => (threadExists(threadId) ? actions.selectThread(threadId) : openIndex()));
    if (location.kind === "draft") {
      const promotedTo = promotedDrafts.get(location.draft.draftId);
      if (promotedTo !== undefined) openThreadOrIndex(promotedTo);
      else if (discardedDrafts.has(location.draft.draftId)) navigateReplacing(() => openIndex());
      else actions.setActiveDraft?.(location.draft);
    } else if (location.kind === "thread") {
      // A thread that is gone sends the router home with `replace`, and the entries ahead stay.
      if (threadExists(location.threadId)) actions.selectThread(location.threadId);
      else navigateReplacing(() => openIndex());
    } else {
      openIndex();
    }
  };
  const stepViewHistoryTo = (direction: "back" | "forward") => {
    const stepped = stepViewHistory(registry.get(viewHistoryAtom), direction);
    if (stepped === null) return;
    registry.set(viewHistoryAtom, stepped.history);
    openViewLocation(stepped.location);
  };
  const worktreeLayoutApproval = createWorktreeLayoutApproval({
    hasScope: (environmentId, scope) => sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), scope),
    managedPolicy: (environmentId) => registry.get(server.configValueAtom(environmentId))?.managedPolicy,
    readCommands: (request) => runProviderCommand(filesystem.readLayoutCommands as never, request),
    approveCommands: (request) => runProviderCommand(filesystem.approveLayoutCommands as never, request),
    ask: (request) => {
      settleLayoutApproval(false);
      const id = ++lastLayoutApprovalId;
      return new Promise<boolean>((resolve) => {
        pendingLayoutApproval = { id, resolve };
        updateUi((ui) => ({
          ...ui,
          modal: { kind: "worktree-layout-approval", requestId: id, projectTitle: request.projectTitle, commands: request.commands },
        }));
      });
    },
  });
  // web's ChatGptWelcomeCoordinator: the next connected ChatGPT plan nobody was welcomed for, shown once
  // nothing else is open.
  const chatGptWelcomeAtom = Atom.make((get) => {
    const ui = get(uiAtom);
    if (ui.modal.kind !== "none") return null;
    const next = nextChatGptWelcome(
      chatGptWelcomeProfiles(
        enabledEnvironmentIds(get(catalog.catalogValueAtom)).map((environmentId) => {
          const config = get(server.configValueAtom(environmentId));
          return {
            environmentId,
            label: config?.environment.label ?? environmentId,
            connected: get(catalog.stateValueAtom(environmentId)).phase === "connected",
            providers: config?.providers ?? [],
          };
        }),
      ),
      ui.chatGptWelcomeAcknowledged,
    );
    return next === undefined ? null : JSON.stringify(next);
  });
  const stopChatGptWelcomeWatch = registry.subscribe(
    chatGptWelcomeAtom,
    (welcome) => {
      if (welcome === null) return;
      const next = JSON.parse(welcome) as { readonly key: string; readonly providerName: string; readonly environmentLabel: string };
      updateUi((ui) => (ui.modal.kind === "none" ? { ...ui, modal: { kind: "chatgpt-welcome", ...next } } : ui));
    },
    { immediate: true },
  );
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

  const threadRequests = createThreadRequests({
    canOperate: (environmentId) =>
      sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope),
    pending: (ref) => registry.get(threadDetails.pendingRequestsAtom(ref)),
    respondToApproval: (request) => runProviderCommand(commands.respondToApproval as never, request),
    respondToUserInput: (request) => runProviderCommand(commands.respondToUserInput as never, request),
    dismissUserInput: (request) => runProviderCommand(commands.dismissUserInput as never, request),
    publish: (view) => updateUi((ui) => ({ ...ui, threadRequests: view })),
  });
  const displacedAnswers = createDisplacedAnswers({
    readDraft: () => registry.get(composerDraftAtom),
    writeDraft: (text) => registry.set(composerDraftAtom, text),
  });
  const userInputAnswers = createUserInputAnswers({
    held: () => pastedSecrets.holdSend(),
    input: () => state.pendingUserInput,
    answers: () => registry.get(userInputAnswersAtom),
    setAnswers: (next) => registry.set(userInputAnswersAtom, next),
    canOperate: () => {
      const ref = activeThreadRef();
      return ref !== undefined && sessionHasScope(registry.get(session.sessionStateAtom(ref.environmentId)), AuthOrchestrationOperateScope);
    },
    displaced: displacedAnswers,
    threadKey: () => state.activeThreadId ?? "",
    // Web's info toast: its title, then its description.
    notifySetAside: () =>
      updateUi((ui) => ({
        ...ui,
        statusMessage: "Your typed text was set aside. It will be back in the composer once the question is answered.",
      })),
    respond: (requestId, answers) => actions.respondUserInput(requestId, answers as never),
  });
  const secretRequests = createSecretRequests({
    answer: (request) => runProviderCommand(server.answerSecretRequest as never, request),
    publish: (view) => updateUi((ui) => ({ ...ui, secretRequests: view })),
  });
  const feedbackRequests = createFeedbackRequests({
    answer: (request) => runProviderCommand(server.answerFeedbackRequest as never, request),
    // Only a request this thread can answer now has a card; its view holds the session's permission.
    canAnswer: (target) =>
      state.requestCards?.environmentId === target.environmentId && state.requestCards.feedback[target.itemId]?.canAnswer === true,
    publish: (view) => updateUi((ui) => ({ ...ui, feedbackRequests: view })),
  });
  const mcpSignIn = createMcpSignIn({
    start: (request) => runProviderCommand(commands.mcpSignInStart as never, request),
    complete: (request) => runProviderCommand(commands.mcpSignInComplete as never, request),
    updateSettings: (request) => runProviderCommand(server.updateSettings as never, request),
    allowed: (environmentId) =>
      sessionAllowsCommand(registry.get(session.sessionStateAtom(environmentId as EnvironmentId)), commands.mcpSignInStart),
    canDismiss: (environmentId) =>
      sessionHasScope(registry.get(session.sessionStateAtom(environmentId as EnvironmentId)), AuthSettingsWriteScope),
    dismissed: (environmentId) => registry.get(server.settingsValueAtom(environmentId as EnvironmentId))?.dismissedMcpSignIns,
    disabledServers: (environmentId) => registry.get(server.settingsValueAtom(environmentId as EnvironmentId))?.disabledAgentMcpServers,
    openExternalUrl: options.onOpenExternalUrl,
    copy: (text, label) => actions.copyToClipboard?.(text, label),
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
    publish: (view) => updateUi((ui) => ({ ...ui, mcpSignIn: view })),
    setDialogOpen: (open) =>
      updateUi((ui) =>
        open ? { ...ui, modal: { kind: "mcp-sign-in" } } : ui.modal.kind === "mcp-sign-in" ? { ...ui, modal: { kind: "none" } } : ui,
      ),
  });
  // The sign-in dialog lives as long as its modal: any other modal drops it, and a late result with it.
  const stopMcpSignInWatch = registry.subscribe(uiAtom, (ui) => {
    if (ui.modal.kind !== "mcp-sign-in" && mcpSignIn.view() !== null) mcpSignIn.discard();
  });
  const activeThreadRef = () => {
    const { thread } = activeRefs();
    return thread === undefined
      ? undefined
      : { environmentId: thread.environmentId as EnvironmentId, threadId: thread.id as ThreadId };
  };

  const upstreamVisitTracker = T3State.ThreadVisitsState.createThreadVisitTracker({
    threadOpens: T3State.ThreadSearchState.appThreadOpens,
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
    state.activeEnvironmentId ??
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
    return providerDefaultModelSelectionFor(environmentId, projectId);
  };

  const modelSelectionFor = (provider: string, model: string, effort: string | undefined): ModelSelection => {
    const providerModel = state.settings.providerModels?.find((entry) => entry.provider === provider && entry.model === model);
    const ui = registry.get(uiAtom);
    const optionOverrides = ui.controlsScope === currentControlsScope(ui) ? ui.selectedOptionOverrides : undefined;
    const options = providerOptionSelectionsFor(providerModel, effort, optionOverrides);
    return {
      instanceId: provider,
      model,
      ...(options === undefined ? {} : { options }),
    } as ModelSelection;
  };

  /** Draft-scoped or thread-scoped effective controls: the projection already resolved override > thread. */
  const currentComposerModelSelection = (): ModelSelection | undefined => {
    const resolved = resolveComposerModel(state);
    if (resolved === undefined) return undefined;
    return modelSelectionFor(resolved.provider, resolved.model, state.composerControls?.effort);
  };

  const currentControlsScope = (ui: UiState) => composerControlsScope(ui.activeDraftThreadId, state.activeThreadId);
  /** Writes composer control overrides, discarding overrides that belonged to a different draft/thread. */
  const updateComposerControls = (
    patch: Partial<Pick<UiState, "selectedProvider" | "selectedModel" | "selectedEffort" | "selectedOptionOverrides" | "runtimeMode" | "interactionMode">>,
  ) => {
    updateUi((ui) => {
      const scope = currentControlsScope(ui);
      const base: UiState = ui.controlsScope === scope
        ? ui
        : {
            ...ui,
            selectedProvider: undefined,
            selectedModel: undefined,
            selectedEffort: undefined,
            selectedOptionOverrides: {},
            runtimeMode: undefined,
            interactionMode: undefined,
          };
      return { ...base, ...patch, controlsScope: scope };
    });
  };
  const effectiveUpstreamRuntimeMode = (): RuntimeMode => {
    const ui = registry.get(uiAtom);
    const scoped = ui.controlsScope === currentControlsScope(ui) ? ui.runtimeMode : undefined;
    const threadRow = state.rawThreadShells?.find((thread) => thread.id === state.activeThreadId);
    return resolveUpstreamRuntimeMode(scoped, threadRow?.runtimeMode, state.serverConfig?.settings?.defaultRuntimeMode);
  };
  const activeDraftPending = () => registry.get(uiAtom).activeDraftThreadId !== null;
  const freshSessionArms = createFreshSessionArms();
  const threadArmKey = (thread: { readonly environmentId: string; readonly id: string }) => `${thread.environmentId}:${thread.id}`;
  /** Web `ChatView` `freshSessionAvailable`: a started conversation on a server with the `freshContext` capability. */
  const freshSessionAvailableFor = (thread: { readonly environmentId: string; readonly id: string }) =>
    freshSessionAvailable({
      messageCount: Math.max(state.messages.length, state.activeThreadProjection?.messages?.length ?? 0),
      serverSupportsFreshContext:
        registry.get(server.configValueAtom(thread.environmentId as EnvironmentId))?.environment.capabilities.freshContext === true,
    });

  /** The first picker-visible provider that lists a model, with its default model; undefined when none does. */
  const providerDefaultModelSelectionFor = (environmentId: string, projectId?: string | null): ModelSelection | undefined => {
    const config = registry.get(server.configValueAtom(environmentId as EnvironmentId));
    const entries = composerProviderPickerEntries({
      providers: config?.providers ?? [],
      settings: config?.settings,
      projectId: projectId ?? null,
    });
    for (const entry of entries) {
      if (!entry.pickerReady || entry.models.length === 0) continue;
      const instanceId = String(entry.snapshot.instanceId);
      const model =
        entry.models.find((candidate) => candidate.isDefault === true && candidate.isCustom !== true) ??
        entry.models.find((candidate) => candidate.isCustom !== true) ??
        entry.models[0]!;
      return { instanceId, model: model.slug } as ModelSelection;
    }
    return undefined;
  };
  const modelLabelOf = (selection: ModelSelection | undefined): string | null =>
    selection === undefined ? null : `${selection.instanceId} · ${selection.model}`;
  const modelSelectionFromLabel = (label: string | null | undefined): ModelSelection | undefined => {
    if (label == null) return undefined;
    const entry = state.settings.providerModels?.find(
      (candidate) => `${candidate.provider} · ${candidate.model}` === label || candidate.model === label,
    );
    return entry === undefined ? undefined : modelSelectionFor(entry.provider, entry.model, undefined);
  };

  /**
   * Enters (or leaves, with `null`) the draft thread view: no real thread is selected behind it, the project
   * becomes the active scope, and the draft's own controls are seeded so they never inherit another thread's.
   */
  const applyActiveDraft = (draft: ActiveDraftViewState | null, modelSelection?: ModelSelection) => {
    if (draft === null) {
      updateUi((ui) => ({ ...ui, activeDraft: null, activeDraftThreadId: null }));
      return;
    }
    const selection = modelSelection ??
      modelSelectionFromLabel(draft.modelLabel) ??
      defaultModelSelectionFor(draft.environmentId, draft.projectId);
    const effort = selection === undefined ? undefined : effortFromModelSelectionOptions((selection as { readonly options?: unknown }).options);
    updateUi((ui) => ({
      ...ui,
      activeDraft: draft,
      activeDraftThreadId: draft.draftId,
      activeThreadId: null,
      activeThreadEnvironmentId: undefined,
      activeThreadTitleHint: undefined,
      activeProjectId: draft.projectId,
      activeEnvironmentId: draft.environmentId,
      activeView: "threads",
      lastUsedProjectKey: `${draft.environmentId}:${draft.projectId}`,
      controlsScope: composerControlsScope(draft.draftId, null),
      // No resolvable selection leaves the controls unset, so the chip and the send both use the first available model.
      selectedProvider: selection === undefined ? undefined : String(selection.instanceId),
      selectedModel: selection === undefined ? undefined : String(selection.model),
      selectedEffort: effort,
      runtimeMode: draft.runtimeMode === undefined ? undefined : runtimeModeToUpstream(draft.runtimeMode),
      interactionMode: draft.interactionMode,
    }));
  };

  /** Opens a fresh draft for a project with the upstream `useHandleNewThread` defaults. */
  const openDraftForProject = (target: {
    readonly id: string;
    readonly environmentId: string;
    readonly title?: string;
    readonly workspaceRoot?: string;
  }, options: { readonly group?: ThreadGroup } = {}) => {
    const summary = state.projects.find(
      (project) => project.id === target.id && project.environmentId === target.environmentId,
    );
    const rawProject = state.rawProjects?.find(
      (project) => project.id === target.id && project.environmentId === target.environmentId,
    );
    const environmentId = target.environmentId as EnvironmentId;
    const hasContext = state.activeThreadId !== null || state.activeDraft != null;
    const carryModelSelection = hasContext ? currentComposerModelSelection() : undefined;
    const projectHasThreads = (state.rawThreadShells ?? []).some(
      (thread) => thread.projectId === target.id && thread.environmentId === target.environmentId,
    ) || state.threads.some(
      (thread) => thread.projectId === target.id && thread.environmentId === target.environmentId,
    );
    const defaults = resolveNewDraftDefaults({
      serverSettings: registry.get(server.settingsValueAtom(environmentId)),
      project: rawProject ?? null,
      workspaceRoot: rawProject?.workspaceRoot ?? summary?.workspaceRoot ?? target.workspaceRoot ?? null,
      newProjectsRoot: registry.get(server.configValueAtom(environmentId))?.newProjectsRoot,
      projectHasThreads,
      carryModelSelection: carryModelSelection ?? null,
      carryInteractionMode: hasContext ? state.composerControls?.interactionMode ?? null : null,
      providerDefaultModelSelection: providerDefaultModelSelectionFor(target.environmentId, target.id) ?? null,
    });
    applyActiveDraft(
      {
        draftId: `draft-${randomUUID()}`,
        projectId: target.id,
        environmentId: target.environmentId,
        projectTitle: summary?.title ?? target.title ?? rawProject?.title ?? target.id,
        workspaceRoot: rawProject?.workspaceRoot ?? summary?.workspaceRoot ?? target.workspaceRoot ?? null,
        envMode: defaults.envMode,
        branch: null,
        worktreePath: null,
        startFromOrigin: defaults.startFromOrigin,
        runtimeMode: defaults.runtimeMode,
        interactionMode: defaults.interactionMode,
        modelLabel: modelLabelOf(defaults.modelSelection),
        ...(options.group === undefined ? {} : { group: options.group }),
      },
      defaults.modelSelection,
    );
  };

  /**
   * Web's `router.navigate({ to: "/" })`: the index opens a draft in the most recent project that is not archived
   * (`IndexDraftLanding`), or shows the no-projects hero when there is none. Nothing carries over from the view left.
   */
  const openIndex = (options?: { readonly replace?: boolean }) => {
    if (options?.replace === true) {
      navigateReplacing(() => openIndex());
      return;
    }
    updateUi((ui) => ({
      ...ui,
      activeThreadId: null,
      activeThreadEnvironmentId: undefined,
      activeThreadTitleHint: undefined,
      activeDraft: null,
      activeDraftThreadId: null,
    }));
    const project = mostRecentProject(
      registry.get(projects.projectsAtom),
      registry.get(threads.visibleThreadShellsAtom),
      (environmentId) => connectedEnvironmentPhase(environmentId) === "connected",
    );
    if (project !== null) openDraftForProject(onReadyMachine(project));
  };


  /** Web's `readNewThreadProject`, for the openings where the user named no machine. */
  const onReadyMachine = <T extends { readonly id: string; readonly environmentId: string }>(target: T) =>
    readNewThreadProject(target, {
      projects: state.rawProjects ?? [],
      settings: state.clientSettings ?? DEFAULT_CLIENT_SETTINGS,
      connected: (environmentId) => connectedEnvironmentPhase(environmentId) === "connected",
      hasScope: (environmentId, scope) => sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), scope),
      config: (environmentId) => registry.get(server.configValueAtom(environmentId)),
    });

  /** Web's sidebar `navigateToThread` / `navigateToDraft` clear the thread selection; the sidebar reads this count. */
  const endSidebarSelection = () => updateUi((ui) => ({ ...ui, sidebarNavigations: ui.sidebarNavigations + 1 }));

  /** Upstream `shouldCreateNewThreadInCurrentProject`: go direct only for single-project scope, shift, or a single project. */
  const contextualDraftProject = (shiftKey = false) => {
    const live = state.projects.filter((project) => project.archived !== true);
    const scope = registry.get(activeProjectScopeAtom);
    const scoped = scope == null ? [] : live.filter((project) => scope.has(`${project.environmentId}:${project.id}`));
    if (scoped.length === 1) return scoped[0];
    if (live.length === 1) return live[0];
    if (shiftKey && live.length > 0) {
      return live.find((project) => project.id === state.activeProjectId) ?? live[0];
    }
    return undefined;
  };
  const projectKeyOf = (project: { readonly id: string; readonly environmentId: string }) =>
    `${project.environmentId}:${project.id}`;
  const connectedEnvironmentPhase = (environmentId: string) =>
    T3Connection.presentConnectionState(registry.get(catalog.stateValueAtom(environmentId as EnvironmentId))).phase;
  const environmentPlatform = (environmentId: string): string =>
    registry.get(server.configValueAtom(environmentId as EnvironmentId))?.environment?.platform?.os ?? "";

  /** Directory listing for the add-project path field; offline/local falls back to the process filesystem. */
  const browseLocalDirectory = (partialPath: string, cwd: string | undefined) => {
    try {
      const expanded = partialPath === "~" || partialPath.startsWith("~/")
        ? join(homedir(), partialPath.slice(1))
        : partialPath;
      const directory = resolvePath(cwd ?? process.cwd(), expanded);
      const entries = readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({ name: entry.name, fullPath: join(directory, entry.name) }))
        .sort((left, right) => left.name.localeCompare(right.name));
      return { parentPath: directory, entries };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  };

  const runProjectCommand = async <A>(effect: Effect.Effect<A, unknown>): Promise<
    { readonly ok: true; readonly value: A } | { readonly ok: false; readonly error: string }
  > => {
    try {
      return { ok: true, value: await Effect.runPromise(effect) };
    } catch (error) {
      return { ok: false, error: errorText(error) ?? "An error occurred." };
    }
  };
  /** The thread a draft just became: selected immediately (it joins the shell list a moment later), draft view closed. */
  const showCreatedThread = (threadId: string, environmentId: string, title: string | undefined, promotedDraftId?: string) => {
    // A promoted draft's entry becomes its thread: web's draftRedirect is `<Navigate replace />`.
    if (promotedDraftId === undefined) actions.selectThread(threadId);
    else {
      promotedDrafts.set(promotedDraftId, threadId);
      navigateReplacing(() => actions.selectThread(threadId));
    }
    updateUi((ui) => ({
      ...ui,
      activeEnvironmentId: environmentId,
      activeThreadEnvironmentId: environmentId,
      activeThreadTitleHint: title ?? "New thread",
    }));
  };
  const openAddedProject = (target: {
    readonly id: string;
    readonly environmentId: string;
    readonly title?: string;
    readonly workspaceRoot?: string;
  }) => {
    updateUi((ui) => ({ ...ui, modal: { kind: "none" } }));
    openDraftForProject(target);
  };

  // Cloning, removing a failed clone, the scratch project and opening a folder (web `useScratchProject`, `useOpenLocalWorkspace`,
  // `useRemoveClonedProject`, the palette's clone flow): `projectActions.ts`.
  const projectActions = createProjectActions({
    environments: () => state.environments ?? [],
    projects: () => registry.get(projects.projectsAtom),
    hasScope: (environmentId, scope) => sessionHasScope(registry.get(session.sessionStateAtom(environmentId as EnvironmentId)), scope as never),
    activeProjectWorkspaceRoot: (environmentId) =>
      state.rawProjects?.find((project) => project.id === state.activeProjectId && project.environmentId === environmentId)?.workspaceRoot ?? null,
    run: (command, request) => runProviderCommand(command as never, request),
    // Read at call time: a harness replaces commands on `liveServices`.
    commands: {
      get startClone() { return sourceControl.startProjectClone; },
      get cancelClone() { return sourceControl.cancelProjectClone; },
      get retryClone() { return sourceControl.retryProjectClone; },
      get deleteProject() { return projectCommands.delete; },
      get createProject() { return projectCommands.create; },
      get updateProject() { return projectCommands.update; },
      get openScratch() { return projectCommands.openScratch; },
      get publishRepository() { return sourceControl.publishRepository; },
    },
    queries: {
      discovery: (environmentId) =>
        T3State.RuntimeState.executeAtomQuery(
          registry,
          sourceControl.discovery({ environmentId: environmentId as EnvironmentId, input: {} }) as never,
          { label: "Source control discovery", reportFailure: false },
        ) as never,
      lookupRepository: (environmentId, input) =>
        T3State.RuntimeState.executeAtomQuery(
          registry,
          sourceControl.repository({ environmentId: environmentId as EnvironmentId, input } as never) as never,
          { label: "Repository lookup", reportFailure: false, refresh: true },
        ) as never,
    },
    waitForProject: (environmentId, projectId, timeoutMs) => waitForProjectListing(environmentId, projectId, true, timeoutMs),
    waitForRemoval: waitForProjectRemoval,
    openDraft: (project) => openAddedProject(project),
    dropDraftOf: (project) => {
      const draft = registry.get(uiAtom).activeDraft;
      if (draft !== null && draft.projectId === project.id && draft.environmentId === project.environmentId) openIndex({ replace: true });
    },
    notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
    hostPlatformOs: process.platform === "win32" ? "windows" : process.platform,
  });

  // Every thread operation of the sidebar, the thread menu and the keymap (web `useThreadActions`).
  const threadUndoNotices = createThreadUndoNotices({
    publish: (notice) => updateUi((ui) => ({ ...ui, threadUndoNotice: notice })),
    reportFailure: (title, error) =>
      updateUi((ui) => ({ ...ui, statusMessage: `${title}: ${T3State.ClientErrors.thrownErrorMessage(error) ?? "An error occurred."}` })),
    announce: () => {},
  });
  const threadActions = createThreadActions({
    state: () => state,
    command: (name, request) => runProviderCommand(commands[name] as never, request),
    session: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    serverConfig: (environmentId) => (registry.get(server.configValueAtom(environmentId)) ?? null) as never,
    worktreeThreadIds: (environmentId, worktreePath) =>
      T3State.RuntimeState.executeAtomQuery(
        registry,
        orchestration.worktreeThreadIds({ environmentId, input: { worktreePath } } as never),
        { refresh: true, reportFailure: false, reportDefect: false },
      ) as never,
    threadFamily: (environmentId, threadId) =>
      T3State.RuntimeState.executeAtomQuery(
        registry,
        orchestration.threadFamily({ environmentId, input: { threadId } } as never),
        { refresh: true, reportFailure: false, reportDefect: false },
      ) as never,
    archivedSnapshot: (environmentId) =>
      T3State.RuntimeState.executeAtomQuery(registry, archivedSnapshotAtom(environmentId), {
        refresh: true,
        reportFailure: false,
        reportDefect: false,
      }) as never,
    removeWorktree: (request) => runProviderCommand(vcs.removeWorktree as never, request),
    refreshVcsStatus: (request) => runProviderCommand(vcs.refreshStatus as never, request),
    createProjectFromThread: (request) => runProviderCommand(projectCommands.createFromThread as never, request),
    confirm: (request) => actions.confirm?.(request) ?? Promise.resolve(false),
    notify: (title, description) =>
      updateUi((ui) => ({ ...ui, statusMessage: description === undefined ? title : `${title}: ${description}` })),
    delegatedUnderParent: () => registry.get(threads.delegatedUnderParentAtom),
    navigateToThread: (ref, options) =>
      options?.replace === true ? navigateReplacing(() => actions.selectThread(ref.threadId)) : actions.selectThread(ref.threadId),
    navigateHome: (options) => openIndex(options),
    endSidebarSelection: () => endSidebarSelection(),
    openDraft: (environmentId, projectId) => {
      const project = state.projects.find((candidate) => candidate.id === projectId && candidate.environmentId === environmentId);
      if (project !== undefined) openDraftForProject(project);
    },
    waitForThread: (ref) =>
      new Promise<boolean>((resolve) => {
        const listed = () => (state.rawThreadShells ?? []).some((shell) => shell.id === ref.threadId && shell.environmentId === ref.environmentId);
        if (listed()) return resolve(true);
        const timer = setTimeout(() => finish(false), 5_000);
        const stop = registry.subscribe(stateAtom, () => {
          if (listed()) finish(true);
        });
        const finish = (found: boolean) => {
          clearTimeout(timer);
          stop();
          resolve(found);
        };
      }),
    clearLocalThreadState: (ref) => {
      composerAttachments.clear(ref.threadId);
      pastedSecrets.clear(ref.threadId);
    },
    refreshArchived: (environmentId) => registry.refresh(archivedSnapshotAtom(environmentId)),
    undoNotices: threadUndoNotices,
  });

  // Moving a thread in Pinned or Active, or onto another section (web's drag and drop; the sidebar's alt+up / alt+down).
  const threadReorder = createThreadReorder({
    ...threadActions.moves,
    state: () => state,
    connected: (environmentId) => connectedEnvironmentPhase(environmentId) === "connected",
    groupsEnabled: (environmentId) => registry.get(server.threadGroupsEnabledAtom(environmentId)),
    setGroup: (request) => runProviderCommand(commands.setGroup as never, request),
    optimistic: {
      current: () => state.optimisticThreadDrop ?? null,
      set: (drop) => updateUi((ui) => ({ ...ui, optimisticThreadDrop: drop })),
    },
    watch: (listener) => registry.subscribe(stateAtom, listener),
    hold: {
      current: () => pendingThreadOrderHold.getPendingThreadOrder(),
      begin: pendingThreadOrderHold.beginPendingThreadOrder,
    },
  });

  // Thread groups and the bulk menu over those operations (web `ThreadGroupDialog`, `Sidebar` `snoozeThreads` & co).
  const threadGroupActions = createThreadGroupActions({
    state: () => state,
    session: (environmentId) => registry.get(session.sessionStateAtom(environmentId)),
    groupsEnabled: (environmentId) => registry.get(server.threadGroupsEnabledAtom(environmentId)),
    setGroup: (request) => runProviderCommand(commands.setGroup as never, request),
    regenerateTitle: (request) => runProviderCommand(commands.regenerateTitle as never, request),
    threadActions,
    confirm: (request) => actions.confirm?.(request) ?? Promise.resolve(false),
    notify: (title, description) =>
      updateUi((ui) => ({ ...ui, statusMessage: description === undefined ? title : `${title}: ${description}` })),
    delegatedUnderParent: () => registry.get(threads.delegatedUnderParentAtom),
    openGroupDraft: (projectRef, group) => {
      const project = state.projects.find(
        (candidate) => candidate.id === projectRef.projectId && candidate.environmentId === projectRef.environmentId,
      );
      if (project !== undefined) openDraftForProject(project, { group });
    },
    openDialog: (dialog) => updateUi((ui) => ({ ...ui, modal: { kind: "thread-group-dialog", session: dialog } })),
    closeDialog: () => updateUi((ui) => (ui.modal.kind === "thread-group-dialog" ? { ...ui, modal: { kind: "none" } } : ui)),
  });

  const actions: TuiAppActions = {
    ...threadActions.actions,
    ...threadGroupActions,
    selectProject(projectId) {
      const project = state.projects.find((candidate) => candidate.id === projectId);
      updateUi((ui) => ({
        ...ui,
        activeProjectId: projectId,
        activeThreadId: null,
        activeDraft: null,
        activeDraftThreadId: null,
        activeThreadEnvironmentId: undefined,
        activeThreadTitleHint: undefined,
        activeEnvironmentId: project?.environmentId ?? ui.activeEnvironmentId,
      }));
    },
    selectThread(threadId) {
      const targetThread = state.threads.find((candidate) => candidate.id === threadId) ??
        state.rawThreadShells?.find((candidate) => candidate.id === threadId);
      // A thread outside the shell list (subagent child, older settled, search hit) still resolves
      // its environment from the thread it was opened from.
      const subagent = targetThread !== undefined
        ? undefined
        : (state.activeTurnSubagents?.subagents ?? state.activeThreadProjection?.subagents ?? []).find(
            (candidate) => candidate.childThreadId !== null && String(candidate.childThreadId) === threadId,
          );
      const currentActiveThread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
      const activeProject = state.projects.find((candidate) => candidate.id === state.activeProjectId);
      const uiBefore = registry.get(uiAtom);
      const envId: string | undefined = targetThread?.environmentId ??
        uiBefore.activeThreadEnvironmentId ??
        currentActiveThread?.environmentId ??
        uiBefore.activeEnvironmentId ??
        activeProject?.environmentId ??
        state.environments?.[0]?.environmentId;
      updateUi((ui) => ({
        ...ui,
        activeDraft: null,
        activeDraftThreadId: null,
        activeThreadId: threadId,
        activeThreadEnvironmentId: envId,
        activeThreadTitleHint: subagent?.title ?? undefined,
        activeEnvironmentId: envId ?? ui.activeEnvironmentId,
        ...(targetThread?.projectId === undefined
          ? {}
          : { activeProjectId: targetThread.projectId, lastUsedProjectKey: `${targetThread.environmentId}:${targetThread.projectId}` }),
      }));
      if (envId !== undefined) {
        visitDispatcher.selectThread({
          environmentId: envId as EnvironmentId,
          threadId: threadId as ThreadId,
        });
      }
    },
    selectEnvironment(environmentId) {
      const project = state.projects.find((candidate) => candidate.environmentId === environmentId);
      updateUi((ui) => ({
        ...ui,
        activeEnvironmentId: environmentId,
        activeDraft: null,
        activeDraftThreadId: null,
        ...(project === undefined ? {} : { activeProjectId: project.id }),
      }));
    },
    setUsageRange(range) {
      updateUi((ui) => ({ ...ui, usageRange: range }));
      saveClientSettingsOverride({ usageRange: range } as Record<string, unknown>, effectiveEnv);
    },
    clearUsageModelFilter() {
      clearLocalUsageModelFilter(actions);
    },
    createThread(projectId) {
      const project = state.projects.find((value) => value.id === projectId);
      if (project === undefined) return;
      openDraftForProject(onReadyMachine(project));
    },
    submitComposer(text) {
      void actions.submitComposerPayload?.({ text: text.trim() });
    },
    updateComposerDraft(text) {
      // Web's composer value is the active question's custom answer while one is open, not the thread draft.
      if (answerFieldText(state) !== null) {
        userInputAnswers.setCustom(text);
        return;
      }
      registry.set(composerDraftAtom, text);
      queuedRuns.noteDraft(text);
    },
    respondApproval(approvalId, optionId) {
      const ref = activeThreadRef();
      if (ref === undefined) return;
      void threadRequests.respondToApproval(ref, approvalId as RuntimeRequestId, optionId as ProviderApprovalDecision);
    },
    respondChildThreadApproval(childThreadId, approvalId, optionId) {
      const entry = state.childThreadApprovals?.find(
        (candidate) => candidate.threadId === childThreadId && candidate.approval.requestId === approvalId,
      );
      if (entry === undefined) return;
      void threadRequests.respondToApproval(
        { environmentId: entry.environmentId as EnvironmentId, threadId: entry.threadId as ThreadId },
        approvalId as RuntimeRequestId,
        optionId as ProviderApprovalDecision,
      );
    },
    respondUserInput(inputId, answers) {
      const ref = activeThreadRef();
      if (ref === undefined) return;
      void threadRequests.respondToUserInput(ref, inputId as RuntimeRequestId, answers);
    },
    dismissUserInput(inputId) {
      const ref = activeThreadRef();
      if (ref === undefined) return;
      void threadRequests.dismissUserInput(ref, inputId as RuntimeRequestId);
    },
    userInputAnswers,
    composerTypingGuard: {
      type: () => typingGuard.type(),
      focus: () => typingGuard.focus(),
      blur: () => typingGuard.blur(),
    },
    answerSecretRequest(reply) {
      const request = state.pendingSecretRequest;
      return request === null || request === undefined ? Promise.resolve(false) : secretRequests.answer(request, reply);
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
    openProviderAuth(instanceId, environmentId, options) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId);
      if (targetEnvironmentId === undefined) return;
      updateUi((ui) => ({
        ...ui,
        modal: {
          kind: "provider-auth",
          environmentId: targetEnvironmentId,
          instanceId,
          ...(options?.returnTo === undefined ? {} : { returnTo: options.returnTo }),
          ...(options?.accountPicker === true ? { accountPicker: true } : {}),
        },
      }));
      providerAuth.open(targetEnvironmentId, instanceId, options?.autoStart === undefined ? undefined : { autoStart: options.autoStart });
    },
    openAddProvider(environmentId, options) {
      updateUi((ui) => ({
        ...ui,
        addProviderSignIn: null,
        modal: { kind: "add-provider", environmentId, ...(options?.returnTo === undefined ? {} : { returnTo: options.returnTo }) },
      }));
    },
    openCustomModelEditor(environmentId, instanceId, slug, options) {
      updateUi((ui) => ({
        ...ui,
        modal: {
          kind: "custom-model-editor",
          environmentId,
          instanceId,
          slug,
          ...(options?.returnTo === undefined ? {} : { returnTo: options.returnTo }),
        },
      }));
    },
    openTextGeneratorModels(environmentId, target, options) {
      // The model lists a picker or the list dialog draws are read when it opens.
      if (target.kind === "generator") textGenerators.load(environmentId as EnvironmentId, target.id as ProviderInstanceId);
      else {
        for (const [id, config] of Object.entries(registry.get(server.configValueAtom(environmentId as EnvironmentId))?.settings.textGenerators ?? {})) {
          if (config.enabled) textGenerators.load(environmentId as EnvironmentId, id as ProviderInstanceId);
        }
      }
      updateUi((ui) => ({
        ...ui,
        modal: { kind: "text-generator-models", environmentId, target, ...(options?.returnTo === undefined ? {} : { returnTo: options.returnTo }) },
      }));
    },
    textGenerators,
    feedbackRequest: { answer: feedbackRequests.answer, toggleConversation: feedbackRequests.toggleConversation },
    mcpSignIn: {
      begin: mcpSignIn.begin,
      retry: mcpSignIn.retry,
      cancel: mcpSignIn.cancel,
      setCallbackUrl: mcpSignIn.setCallbackUrl,
      finish: mcpSignIn.finish,
      openPage: mcpSignIn.openPage,
      copyLink: mcpSignIn.copyLink,
      dismiss: mcpSignIn.dismiss,
      turnOff: mcpSignIn.turnOff,
    },
    providerAuth: providerAuth.actions,
    providerSetup: providerSetup.actions,
    addProviderWizard: {
      created: (environmentId, instanceId) =>
        updateUi((ui) => ({ ...ui, providerCreated: { environmentId, instanceId, token: (ui.providerCreated?.token ?? 0) + 1 } })),
      watchSignIn: (environmentId, instanceId, options) => {
        updateUi((ui) => ({ ...ui, addProviderSignIn: instanceId === null ? null : { environmentId, instanceId } }));
        if (instanceId !== null) providerAuth.open(environmentId, instanceId, options);
      },
    },
    dismissChatGptWelcome(key) {
      const acknowledged = [...registry.get(uiAtom).chatGptWelcomeAcknowledged.filter((known) => known !== key), key];
      writeAcknowledgedChatGptProfiles(acknowledged, effectiveEnv);
      updateUi((ui) => ({ ...ui, chatGptWelcomeAcknowledged: acknowledged, modal: { kind: "none" } }));
    },
    // The Add provider wizard's ACP Registry search and prepare.
    acpRegistry: createAcpRegistryActions({ registry, server }),
    updateDiffLayout(layout) {
      updateUi((ui) => ({ ...ui, diffLayout: layout }));
    },
    selectModel(model) {
      const matched = state.settings.providerModels?.find((entry) => entry.model === model);
      const provider = matched?.provider;
      const effort = state.composerControls?.effort;
      updateComposerControls({
        selectedModel: model,
        selectedOptionOverrides: {},
        ...(provider === undefined ? {} : { selectedProvider: provider }),
      });
      const { thread } = activeRefs();
      if (thread === undefined || activeDraftPending()) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        modelSelection: provider
          ? modelSelectionFor(provider, model, effort)
          : { instanceId: "default", model },
      });
      voidCommand(commands.setModelSelection as never, target);
    },
    selectProviderModel(provider, model) {
      const effort = state.composerControls?.effort;
      updateComposerControls({ selectedProvider: provider, selectedModel: model, selectedOptionOverrides: {} });
      const { thread } = activeRefs();
      if (thread === undefined || activeDraftPending()) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        modelSelection: modelSelectionFor(provider, model, effort),
      });
      voidCommand(commands.setModelSelection as never, target);
    },
    resizeSidebar(columns) {
      const clamped = Math.max(18, Math.min(56, Math.round(columns)));
      updateUi((ui) => persistLayout({ ...ui, sidebarWidth: clamped }));
    },
    resizeDiffDrawer(columns) {
      const clamped = Math.max(32, Math.min(120, Math.round(columns)));
      updateUi((ui) =>
        persistLayout(
          ui.clientSettings.sharedPanelWidth || ui.activeThreadId === null
            ? { ...ui, diffDrawerWidth: clamped }
            : { ...ui, diffDrawerWidths: { ...ui.diffDrawerWidths, [ui.activeThreadId]: clamped } },
        ),
      );
    },
    toggleTerminalDrawer() {
      updateUi((ui) => ({ ...ui, terminalDrawerVisible: !ui.terminalDrawerVisible }));
    },
    setActiveView(activeView) {
      updateUi((ui) => ({ ...ui, activeView }));
    },
    openThreadFindOnQuery(threadId, find) {
      updateUi((ui) => ({ ...ui, pendingThreadFind: { threadId, find } }));
    },
    clearPendingThreadFind() {
      if (registry.get(uiAtom).pendingThreadFind !== null) updateUi((ui) => ({ ...ui, pendingThreadFind: null }));
    },
    navigateBack: () => stepViewHistoryTo("back"),
    navigateForward: () => stepViewHistoryTo("forward"),
    forgetDraft(draftId, restore) {
      const attachmentKey = composerAttachmentKey({ draftId });
      discardedDrafts.add(draftId);
      // The draft's entry stays in the history and resolves to the index when visited, as web's draft route does.
      if (registry.get(uiAtom).activeDraft?.draftId === draftId) openIndex({ replace: true });
      if (restore === undefined) {
        composerAttachments.clear(attachmentKey);
        pastedSecrets.clear(attachmentKey);
        return;
      }
      // Web's `discardComposerDraft`: Undo puts the draft back, or is refused and stays offered; the attachments are
      // released on commit.
      const claim = T3State.ThreadUndoState.begin("discard", `draft:${draftId}`);
      const release = () => {
        composerAttachments.clear(attachmentKey);
        pastedSecrets.clear(attachmentKey);
      };
      threadUndoNotices.show({
        action: "Discarded",
        claim,
        failureTitle: "Failed to restore draft",
        undo: async () => {
          const restored = restore();
          if (!restored.ok) return { _tag: "Refused", message: restored.message };
          discardedDrafts.delete(draftId);
          return { _tag: "Success", value: undefined };
        },
        commit: release,
      });
    },
    stopActiveRun() {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({ threadId: thread.id as ThreadId });
      voidCommand(commands.interruptTurn as never, target);
    },
    toggleThreadDetails() {
      updateUi((ui) => ({ ...ui, threadDetailsOpen: !ui.threadDetailsOpen }));
    },
    loadEarlierHistory(gapSeamItemId) {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({ threadId: thread.id as ThreadId, ...(gapSeamItemId === undefined ? {} : { gapSeamItemId }) });
      voidCommand(commands.loadEarlierHistory as never, target);
    },
    async loadDeferredWork(anchorIds) {
      const { thread } = activeRefs();
      if (thread === undefined) return false;
      const results = await Promise.all(
        anchorIds.map((workAnchorId) => {
          const target = commandTarget({ threadId: thread.id as ThreadId, workAnchorId });
          return target === undefined ? undefined : runProviderCommand(commands.loadEarlierHistory as never, target);
        }),
      );
      return results.every((result) => result?._tag === "Success" && (result.value as { readonly _tag?: string })._tag !== "error");
    },
    setInteractionMode(interactionMode) {
      updateComposerControls({ interactionMode });
    },
    setRuntimeMode(runtimeMode) {
      updateComposerControls({ runtimeMode: runtimeModeToUpstream(runtimeMode) });
    },
    setEffort(selectedEffort) {
      updateComposerControls({ selectedEffort });
    },
    dropThread(drop) {
      void threadReorder.dropThread(drop);
    },
    isThreadDraggable: (threadId) => threadReorder.isThreadDraggable(threadId),
    moveThread(threadId, direction) {
      void threadReorder.moveThread(threadId, direction);
    },
    createThreadWithOptions(input: CreateThreadOptionsInput) {
      const foundProject = input.environmentId === undefined
        ? state.projects.find((value) => value.id === input.projectId)
        : state.projects.find(
            (value) => value.id === input.projectId && value.environmentId === input.environmentId,
          );
      const draftFallback =
        foundProject === undefined && state.activeDraft?.projectId === input.projectId
          ? state.activeDraft
          : null;
      const projectId = foundProject?.id ?? draftFallback?.projectId ?? (input.environmentId ? input.projectId : undefined);
      const projectEnvironmentId = foundProject?.environmentId ?? draftFallback?.environmentId ?? input.environmentId;
      if (projectId === undefined || projectEnvironmentId === undefined) return;
      const rawProject = state.rawProjects?.find(
        (candidate) => candidate.id === projectId && candidate.environmentId === projectEnvironmentId,
      );
      const workspaceRoot = foundProject?.workspaceRoot ?? rawProject?.workspaceRoot ?? draftFallback?.workspaceRoot ?? undefined;
      const threadId = randomUUID() as ThreadId;
      // A draft promotion carries the draft's own controls (including effort); otherwise explicit input wins.
      const promotingDraft = activeDraftPending();
      const promotedDraftId = promotingDraft ? (registry.get(uiAtom).activeDraftThreadId ?? undefined) : undefined;
      const composerSelection = currentComposerModelSelection();
      const modelSelection = promotingDraft
        ? composerSelection ?? input.modelSelection ?? defaultModelSelectionFor(projectEnvironmentId, projectId)
        : input.modelSelection ?? composerSelection ?? defaultModelSelectionFor(projectEnvironmentId, projectId);
      if (modelSelection === undefined) {
        updateUi((ui) => ({ ...ui, statusMessage: "No model is available to start a thread." }));
        return;
      }
      const runtimeMode = promotingDraft || input.runtimeMode === undefined
        ? effectiveUpstreamRuntimeMode()
        : runtimeModeToUpstream(input.runtimeMode);
      // Web's draft send, bootstrap and launch all carry `DEFAULT_INTERACTION_MODE`: its composer has no plan toggle.
      const interactionMode = SEND_INTERACTION_MODE;
      const branch = input.branch ?? null;
      const worktreePath = input.worktreePath ?? null;
      const vcsStatus =
        workspaceRoot != null && workspaceRoot.length > 0
          ? (AsyncResult.getOrElse(
              registry.get(vcs.status({ environmentId: projectEnvironmentId as EnvironmentId, input: { cwd: workspaceRoot } })),
              () => null,
            ) as { readonly isRepo?: boolean; readonly refName?: string | null } | null)
          : null;
      // Web `planComposerTurn`: always send prepareWorktree + runSetupScript when envMode === "worktree" (a plain
      // workspace folder can still hold nested git repos). A Git project starts from the picked base branch, never a
      // silent default; before the checkout's status is known a server that can launch without a base gets none.
      const isGitRepo = worktreeRepositoryIsGit(vcsStatus?.isRepo, registry.get(server.configValueAtom(projectEnvironmentId as EnvironmentId)));
      if (input.envMode === "worktree" && worktreePath === null && isGitRepo === true && branch === null) {
        updateUi((ui) => ({ ...ui, statusMessage: "Select a base branch before sending in New worktree mode." }));
        return;
      }
      const plainBase = input.plainProjectBaseBranch || undefined;
      const prepareWorktree =
        input.envMode === "worktree" && worktreePath === null && workspaceRoot != null && workspaceRoot.length > 0
          ? {
              projectCwd: workspaceRoot,
              ...(isGitRepo === false
                ? { baseBranch: plainBase ?? "HEAD" }
                : branch !== null
                  ? { baseBranch: branch }
                  : plainBase === undefined
                    ? {}
                    : { plainProjectBaseBranch: plainBase }),
              ...(input.startFromOrigin === true ? { startFromOrigin: true } : {}),
              ...(input.repositories === undefined ? {} : { repositories: input.repositories }),
            }
          : undefined;
      // Web's `draftSendGroup`: a group draft's first send starts the thread in the group, under its current name.
      const sendGroup = promotingDraft
        ? draftSendGroup(
            state.activeDraft?.group,
            registry.get(server.threadGroupsEnabledAtom(projectEnvironmentId as EnvironmentId)),
            state.rawThreadShells ?? [],
          )
        : undefined;
      if (prepareWorktree !== undefined) worktreeSetupTracker.begin(`${projectEnvironmentId}:${threadId}`, { input });
      registry.set(composerDraftAtom, "");
      voidCommand(commands.startTurn as never, {
        environmentId: projectEnvironmentId as EnvironmentId,
        input: {
          threadId,
          message: {
            messageId: randomUUID(),
            role: "user",
            text: input.providerText ?? input.initialPrompt,
            attachments: [...(input.attachments ?? [])],
            ...(input.context === undefined ? {} : { context: input.context }),
          },
          ...(input.titleSeed === undefined ? {} : { titleSeed: input.titleSeed }),
          runtimeMode,
          interactionMode,
          dispatchMode: "auto",
          bootstrap: {
            createThread: {
              projectId: projectId as ProjectId,
              title: input.titleSeed ?? input.title ?? "New thread",
              modelSelection,
              runtimeMode,
              interactionMode,
              branch,
              worktreePath,
              createdAt: new Date().toISOString(),
              ...(sendGroup === undefined ? {} : { group: sendGroup }),
            },
            ...(prepareWorktree === undefined ? {} : { prepareWorktree, runSetupScript: true }),
          },
        },
      });
      showCreatedThread(threadId, projectEnvironmentId, input.titleSeed ?? input.title, promotedDraftId);
    },
    sendQueuedRun(runId) {
      void queuedRuns.send(runId);
    },
    steerNextQueuedRun: (repeat) => queuedRuns.steerNext(repeat),
    cancelQueuedRun(runId) {
      void queuedRuns.remove(runId);
    },
    moveQueuedRun(runId, beforeRunId) {
      void queuedRuns.move(runId, beforeRunId);
    },
    editQueuedRun(runId) {
      queuedRuns.beginEdit(runId);
    },
    editLatestQueuedRun: (repeat) => queuedRuns.editLatest(repeat),
    saveQueuedRunEdit(text, options) {
      void queuedRuns.save(text, options);
    },
    cancelQueuedRunEdit() {
      queuedRuns.cancelEdit();
    },
    updateClientSettings(patch) {
      const result = saveClientSettingsOverride(patch, effectiveEnv);
      const errMsg = result.errors.length > 0 ? result.errors.join("; ") : null;
      updateUi((ui) => ({
        ...ui,
        clientSettings: result.settings,
        clientSettingsError: errMsg,
        diffLayout: toTuiDiffLayout(result.settings.diffLayout),
        ...(errMsg === null ? {} : { statusMessage: `Settings save failed: ${errMsg}` }),
      }));
    },
    selectSettingsScope(search) {
      updateUi((ui) => ({ ...ui, settingsScope: search }));
    },
    updateScopedSettings(patch, options) {
      const context = settingsScopeContextOf(state, options?.mode ?? "scoped");
      updateUi((ui) => ({ ...ui, settingsNotice: null }));
      return settingsWrites.updateScoped(context.scope, context.environments, patch, {
        targets: context.targets,
        source: context.target,
        deviceOnly: context.mode === "deviceOnly",
        ...(options?.onFailed === undefined ? {} : { onFailed: options.onFailed }),
      });
    },
    clearScopedSettings(keys, field, options) {
      const context = settingsScopeContextOf(state, options?.mode ?? "scoped");
      updateUi((ui) => ({ ...ui, settingsNotice: null }));
      return settingsWrites.clearScoped(context.scope, context.environments, keys as readonly ProjectScopedServerSettingKey[], field);
    },
    clearProjectOverrides(entries, keys, field) {
      updateUi((ui) => ({ ...ui, settingsNotice: null }));
      return settingsWrites.clearProjectOverrides(
        (state.environments ?? []).map(toScopedSettingsEnvironment),
        entries,
        keys as readonly ProjectScopedServerSettingKey[],
        field,
      );
    },
    updateEnvironmentSettings(patch, environmentId, options) {
      updateUi((ui) => ({ ...ui, settingsNotice: null }));
      const target = environmentId === null ? null : (defaultEnvironmentId(environmentId) as EnvironmentId | undefined) ?? null;
      return settingsWrites.updateEnvironment(target, (state.environments ?? []).map(toScopedSettingsEnvironment), patch, options);
    },
    updateModelPreferences(patch, environmentId) {
      const target = (defaultEnvironmentId(environmentId) as EnvironmentId | undefined) ?? null;
      return settingsWrites.updateModelPreferences(target, patch, registry.get(uiAtom).clientSettings).then(() => undefined);
    },
    toggleModelFavorite(provider, model, environmentId) {
      const target = (defaultEnvironmentId(environmentId) as EnvironmentId | undefined) ?? null;
      return settingsWrites.toggleModelFavorite(target, provider as ProviderInstanceId, model, registry.get(uiAtom).clientSettings);
    },
    providerInstances: providerInstanceWrites,
    providerUpdates,
    acpSessions,
    keybindings,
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
    openThreadActions() {
      updateUi((ui) => ({ ...ui, modal: { kind: "command-palette" } }));
    },
    stopSubagent(input) {
      const threadId = input.threadId ?? state.activeThreadId;
      if (threadId == null) return;
      voidCommand(orchestration.stopWorkflow as never, {
        environmentId: defaultEnvironmentId() as EnvironmentId,
        input: { threadId, subagentId: input.itemId },
      });
    },
    openCheckpointsSurface(runId) {
      const store = getRightPanelStoreForIntegrationKey(actions);
      store.openCheckpoints(rightPanelThreadKeyFor(state), runId);
      updateUi((ui) => ({ ...ui, diffDrawerVisible: true }));
    },
    insertComposerText(text) {
      registry.update(composerDraftAtom, (draft) => `${draft}${text}`);
    },
    composerAttachments: {
      async addPaths(paths) {
        const target = attachmentTarget();
        if (target !== null) await composerAttachments.addPaths(target, paths);
      },
      pasteClipboardImage() {
        const target = attachmentTarget();
        return target !== null && composerAttachments.pasteClipboardImage(target).found;
      },
      pasteText(text) {
        // Web's paste-as-text shortcut keeps a pasted path as text; otherwise a paste of only paths (a terminal's drop) attaches them.
        if (consumePasteAsTextShortcut()) return false;
        const paths = parsePastedPaths(text);
        const target = attachmentTarget();
        if (paths === null || target === null) return false;
        void composerAttachments.addPaths(target, paths);
        return true;
      },
      remove(id) {
        const target = attachmentTarget();
        if (target !== null) composerAttachments.remove(target.key, id);
      },
      retry(id) {
        const target = attachmentTarget();
        if (target !== null) composerAttachments.retry(target.key, id);
      },
      holdSend() {
        const target = attachmentTarget();
        return target === null ? null : composerAttachments.holdSend(target.key, registry.get(composerDraftAtom));
      },
      cancelHeldSend() {
        const target = attachmentTarget();
        if (target !== null) composerAttachments.cancelHeldSend(target.key);
      },
      canAttachFolders() {
        const target = attachmentTarget();
        return target !== null && canReferenceAttachmentFolders(target.environmentId);
      },
      openDialog(mode) {
        const target = attachmentTarget();
        if (target === null) return;
        if (mode === "folder" && !canReferenceAttachmentFolders(target.environmentId)) {
          updateUi((ui) => ({ ...ui, statusMessage: "Folders can only be referenced on a server running on this computer" }));
          return;
        }
        updateUi((ui) => ({ ...ui, modal: { kind: "attach", mode } }));
      },
      openPreview(id) {
        updateUi((ui) => ({ ...ui, modal: { kind: "attachment-preview", attachmentId: id } }));
      },
      prepareDraftSend(draftText) {
        const target = attachmentTarget();
        if (target === null) return null;
        const items = composerAttachments.attachmentsOf(target.key);
        if (items.length === 0) return null;
        return composerAttachments.resolveForSend(target.environmentId, items).then((resolved) => {
          if (!resolved.ok) {
            updateUi((ui) => ({ ...ui, statusMessage: resolved.message }));
            return { ok: false as const };
          }
          // Web `draftChangedDuringPreparation`: a prompt edited while the uploads ran is no longer the message sent.
          if (registry.get(composerDraftAtom) !== draftText) {
            updateUi((ui) => ({ ...ui, statusMessage: "Draft changed while preparing this message. Review it and send again." }));
            return { ok: false as const };
          }
          return { ok: true as const, attachments: resolved.attachments, commit: () => composerAttachments.take(target.key)?.release() };
        });
      },
    } satisfies ComposerAttachmentActions,
    composerSecrets: pastedSecrets,
    setTuiThemePolarity(polarity) {
      try {
        const path = join(storagePaths.rootDir, "theme-polarity.json");
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        writeFileSync(path, `${JSON.stringify({ polarity }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      } catch {}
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
    openNewThreadDialog(openOptions) {
      if (openOptions?.retargetDraftId) {
        updateUi((ui) => ({
          ...ui,
          modal: {
            kind: "new-thread",
            retargetDraftId: openOptions.retargetDraftId,
            ...(openOptions.initialProjectId === undefined ? {} : { initialProjectId: openOptions.initialProjectId }),
          },
        }));
        return;
      }
      if (openOptions?.forcePicker === true) {
        const initialProjectId = openOptions.initialProjectId ?? state.activeProjectId ?? undefined;
        updateUi((ui) => ({
          ...ui,
          modal: {
            kind: "new-thread",
            ...(initialProjectId === undefined ? {} : { initialProjectId }),
          },
        }));
        return;
      }
      const target = contextualDraftProject(openOptions?.shiftKey === true);
      if (target === undefined) {
        const initialProjectId = openOptions?.initialProjectId ?? state.activeProjectId ?? undefined;
        updateUi((ui) => ({
          ...ui,
          modal: {
            kind: "new-thread",
            ...(initialProjectId === undefined ? {} : { initialProjectId }),
          },
        }));
        return;
      }
      openDraftForProject(onReadyMachine(target));
    },
    retargetDraftProject(draftId, projectId) {
      const target = state.projects.find((project) => project.id === projectId);
      if (target === undefined) return;
      const currentDraft = state.activeDraft;
      if (currentDraft === null || currentDraft === undefined || currentDraft.draftId !== draftId) {
        openDraftForProject(target);
        return;
      }
      const rawProject = state.rawProjects?.find(
        (candidate) => candidate.id === target.id && candidate.environmentId === target.environmentId,
      );
      applyActiveDraft({
        ...currentDraft,
        projectId: target.id,
        environmentId: target.environmentId,
        projectTitle: target.title ?? rawProject?.title ?? target.id,
        workspaceRoot: rawProject?.workspaceRoot ?? target.workspaceRoot ?? null,
        branch: null,
        worktreePath: null,
      });
    },
    refreshProviderCatalogForTyping() {
      queueProviderCatalogRefresh(true);
    },
    async readSkillInstructions({ cwd, path }) {
      const environmentId = defaultEnvironmentId() as EnvironmentId | undefined;
      const result =
        environmentId === undefined
          ? null
          : await T3State.RuntimeState.executeAtomQuery(
              registry,
              projectCommands.readFile({ environmentId, input: { cwd, relativePath: path } }) as never,
              { refresh: true, reportFailure: false, reportDefect: false },
            );
      const instructions = result?._tag === "Success" ? T3Features.ProviderSkills.providerSkillInstructions(result.value as never) : null;
      if (instructions === null) {
        updateUi((ui) => ({ ...ui, statusMessage: "Couldn't insert skill instructions. Choose a complete, readable local skill file." }));
      }
      return instructions;
    },
    async revertCheckpoint(input) {
      const targetThread = state.threads.find((candidate) => candidate.id === input.threadId);
      const environmentId = (targetThread?.environmentId ?? state.activeEnvironmentId ?? state.environments?.[0]?.environmentId) as EnvironmentId | undefined;
      updateUi((ui) => ({ ...ui, modal: { kind: "none" } }));
      if (environmentId === undefined) return;
      const result = await runProjectCommand(
        commands.revertCheckpoint.run(registry, {
          environmentId,
          input: {
            threadId: input.threadId as ThreadId,
            turnCount: input.turnCount,
            restoreFiles: input.restoreFiles,
            ...(input.checkpointId === undefined ? {} : { checkpointId: input.checkpointId }),
            ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
          } as never,
        }),
      );
      if (!result.ok) {
        updateUi((ui) => ({ ...ui, statusMessage: `Rewind failed: ${result.error}` }));
        return;
      }
      if (typeof input.restorePromptText === "string" && input.restorePromptText.length > 0) {
        registry.set(composerDraftAtom, input.restorePromptText);
      }
    },
    async forkFromRun(input) {
      const targetThread = state.threads.find((candidate) => candidate.id === input.sourceThreadId);
      const environmentId = (targetThread?.environmentId ?? state.activeEnvironmentId ?? state.environments?.[0]?.environmentId) as EnvironmentId | undefined;
      if (environmentId === undefined) return;
      const targetThreadId = randomUUID() as ThreadId;
      const result = await runProjectCommand(
        commands.forkFromRun.run(registry, {
          environmentId,
          input: {
            sourceThreadId: input.sourceThreadId as ThreadId,
            targetThreadId,
            runId: input.runId,
            ...(input.title === undefined ? {} : { title: input.title }),
          } as never,
        }),
      );
      if (!result.ok) {
        updateUi((ui) => ({ ...ui, statusMessage: `Fork failed: ${result.error}` }));
        return;
      }
      showCreatedThread(String(targetThreadId), String(environmentId), input.title);
    },
    replyToResponse(input) {
      const firstLine = input.text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
      if (!firstLine) return;
      const snippet = firstLine.length > 140 ? `${firstLine.slice(0, 139)}…` : firstLine;
      const quote = `> ${snippet}\n\n`;
      registry.update(composerDraftAtom, (draft) => (draft.length > 0 ? `${quote}${draft}` : quote));
    },
    openIndex,
    endSidebarSelection,
    openDraftThread(projectId, openOptions) {
      if (openOptions?.openPicker === true) {
        updateUi((ui) => ({ ...ui, modal: { kind: "new-thread" } }));
        return;
      }
      const ui = registry.get(uiAtom);
      const live = state.projects.filter((project) => project.archived !== true);
      const pool = live.length > 0 ? live : state.projects;
      const target = (projectId === undefined ? undefined : pool.find((project) => project.id === projectId)) ??
        (projectId !== undefined ? undefined : pool.find((project) => project.id === state.activeProjectId)) ??
        pool.find((project) => projectKeyOf(project) === ui.lastUsedProjectKey) ??
        pool[0];
      if (target === undefined) {
        updateUi((current) => ({ ...current, modal: { kind: "new-thread" } }));
        return;
      }
      openDraftForProject(target);
    },
    setActiveDraft(draft) {
      applyActiveDraft(draft);
    },
    openAddProjectModal(modalOptions) {
      updateUi((ui) => ({
        ...ui,
        modal: {
          kind: "add-project",
          ...(modalOptions?.environmentId === undefined ? {} : { environmentId: modalOptions.environmentId }),
          ...(modalOptions?.draftId === undefined ? {} : { draftId: modalOptions.draftId }),
        },
      }));
    },
    openCloneProjectModal(modalOptions) {
      updateUi((ui) => ({
        ...ui,
        modal: {
          kind: "clone-project",
          ...(modalOptions?.environmentId === undefined ? {} : { environmentId: modalOptions.environmentId }),
          ...(modalOptions?.draftId === undefined ? {} : { draftId: modalOptions.draftId }),
        },
      }));
    },
    loadCloneSources: (environmentId) => projectActions.loadCloneSources(environmentId),
    loadPublishTargets: (environmentId) => projectActions.loadPublishTargets(environmentId),
    lookupCloneRepository: (input) => projectActions.lookupCloneRepository(input),
    async startProjectClone(input) {
      const result = await projectActions.startProjectClone(input);
      if (result.ok) {
        updateUi((ui) => ({ ...ui, modal: { kind: "none" } }));
        void projectActions.openClonedProject(input.environmentId, result.projectId);
      }
      return result;
    },
    cancelProjectClone: (row) => void projectActions.cancelProjectClone(row),
    retryProjectClone: (row) => void projectActions.retryProjectClone(row),
    removeClonedProject: (row) => projectActions.removeClonedProject(row),
    startScratchThread: (environmentId) => projectActions.startScratchThread(environmentId),
    scratchEnvironmentId: (fallback) => projectActions.scratchEnvironmentId(fallback ?? null),
    async openLocalWorkspace(path) {
      const result = await projectActions.openLocalWorkspace(path);
      if (!result.ok) updateUi((ui) => ({ ...ui, statusMessage: `Could not open ${path}: ${result.error}` }));
      return result;
    },
    async browseFilesystem(input) {
      if (connectedEnvironmentPhase(input.environmentId) !== "connected") {
        return browseLocalDirectory(input.partialPath, input.cwd);
      }
      const query = filesystem.browse({
        environmentId: input.environmentId as EnvironmentId,
        input: { partialPath: input.partialPath, ...(input.cwd === undefined ? {} : { cwd: input.cwd }) } as never,
      });
      const result = await runProjectCommand(
        Effect.scoped(
          AtomRegistry.mount(registry, query).pipe(
            Effect.andThen(AtomRegistry.getResult(registry, query, { suspendOnWaiting: true })),
            Effect.timeout("10 seconds"),
          ),
        ),
      );
      if (!result.ok) return { error: result.error };
      return { parentPath: result.value.parentPath, entries: result.value.entries };
    },
    async addProject(input) {
      const environmentId = input.environmentId as EnvironmentId;
      if (connectedEnvironmentPhase(input.environmentId) !== "connected") {
        return { ok: false, error: "This environment is not connected." };
      }
      const activeProject = state.rawProjects?.find(
        (project) => project.id === state.activeProjectId && project.environmentId === input.environmentId,
      );
      const resolved = T3State.ProjectsOperations.resolveAddProjectPath({
        rawPath: input.rawPath,
        currentProjectCwd: activeProject?.workspaceRoot ?? null,
        platform: environmentPlatform(input.environmentId),
      });
      if (!resolved.ok) return { ok: false, error: resolved.error };
      const existing = T3State.ProjectsOperations.findExistingAddProject({
        projects: state.rawProjects ?? [],
        environmentId,
        path: resolved.path,
      });
      if (existing !== null) {
        // Adding an archived project's folder again brings the project back.
        if (existing.archivedAt != null) {
          const unarchived = await runProjectCommand(
            projectCommands.update.run(registry, {
              environmentId,
              input: { projectId: existing.id, archived: false },
            }),
          );
          if (!unarchived.ok) return { ok: false, error: unarchived.error };
        }
        const latestThread = (state.rawThreadShells ?? [])
          .filter((thread) => thread.projectId === existing.id && thread.environmentId === existing.environmentId && thread.archivedAt == null)
          .sort((left, right) => Date.parse(String(right.updatedAt)) - Date.parse(String(left.updatedAt)))[0];
        updateUi((ui) => ({ ...ui, modal: { kind: "none" }, activeProjectId: existing.id, activeEnvironmentId: input.environmentId }));
        if (latestThread !== undefined && state.threads.find((thread) => thread.id === latestThread.id)?.status !== "settled") {
          actions.selectThread(latestThread.id);
        } else {
          openDraftForProject(existing);
        }
        return { ok: true, projectId: existing.id };
      }
      const projectId = randomUUID() as ProjectId;
      const title = T3State.ProjectsState.inferProjectTitleFromPath(resolved.path);
      const created = await runProjectCommand(
        projectCommands.create.run(registry, {
          environmentId,
          input: {
            projectId,
            title,
            workspaceRoot: resolved.path,
            createWorkspaceRootIfMissing: true,
            defaultModelSelection: null,
          },
        }),
      );
      if (!created.ok) return { ok: false, error: created.error };
      openAddedProject({ id: projectId, environmentId: input.environmentId, title, workspaceRoot: resolved.path });
      return { ok: true, projectId };
    },
    async createNewProject(input) {
      const environmentId = input.environmentId as EnvironmentId;
      if (connectedEnvironmentPhase(input.environmentId) !== "connected") {
        return { ok: false, error: "This environment is not connected." };
      }
      if (registry.get(server.configValueAtom(environmentId))?.newProjectsRoot == null) {
        return { ok: false, error: "This environment has no folder for new projects." };
      }
      const name = input.name.trim();
      if (name.length === 0) return { ok: false, error: "Enter a project name." };
      const created = await runProjectCommand(
        projectCommands.createNew.run(registry, { environmentId, input: { name } as never }),
      );
      if (!created.ok) return { ok: false, error: created.error };
      const { projectId, workspaceRoot, commitError } = created.value as {
        readonly projectId: string;
        readonly workspaceRoot: string;
        readonly commitError?: string | null;
      };
      openAddedProject({ id: projectId, environmentId: input.environmentId, title: name, workspaceRoot });
      if (input.publishTo !== undefined) {
        void projectActions.publishNewRepository({ environmentId: input.environmentId, workspaceRoot, kind: input.publishTo });
      }
      if (typeof commitError === "string" && commitError.trim().length > 0) {
        updateUi((ui) => ({
          ...ui,
          statusMessage: `Created ${name} without a first commit: ${commitError.trim()}`,
        }));
      }
      return { ok: true, projectId };
    },
    setThreadDetailsInlineOpen(open) {
      updateUi((ui) => ({ ...ui, threadDetailsInlineOpen: open }));
    },
    updateThreadDetailsOrder(order) {
      actions.updateClientSettings?.({ threadDetailsOrder: [...order] });
    },
    openSnoozeMenu(threadId) {
      updateUi((ui) => ({ ...ui, modal: { kind: "snooze", threadId } }));
    },
    openSnoozeThreadsMenu(threadIds, onSnoozed) {
      const [threadId] = threadIds;
      if (threadId === undefined) return;
      updateUi((ui) => ({
        ...ui,
        modal: { kind: "snooze", threadId, threadIds, ...(onSnoozed === undefined ? {} : { onSnoozed }) },
      }));
    },
    confirmThreadOperation(threadId, operation) {
      const thread = state.threads.find((candidate) => candidate.id === threadId);
      if (thread === undefined) return;
      const label = operation === "delete" ? "Delete" : operation === "archive" ? "Archive" : "Unpin";
      // Web's confirm texts (`confirmAndDeleteThread`, `useThreadActionMenu` archive, `confirmAndUnpinThread`).
      const message = operation === "delete"
        ? [`Delete thread "${thread.title}"?`, "This permanently clears conversation history for this thread."].join("\n")
        : operation === "archive"
          ? `Archive thread "${thread.title}"?`
          : [`Unpin thread "${thread.title}"?`, "This will move the thread out of your pinned section."].join("\n");
      updateUi((ui) => ({
        ...ui,
        modal: { kind: "confirm-thread-operation", operation, threadId, title: `${label} thread`, message },
      }));
    },
    cancelThreadOperation() {
      updateUi((ui) => ({ ...ui, modal: { kind: "none" } }));
    },
    async submitComposerPayload(payload, options) {
      const { thread } = activeRefs();
      const draftAttachmentKey = attachmentKeyOf(state);
      const hasAttachments =
        (Array.isArray(payload.attachments) && payload.attachments.length > 0) ||
        composerAttachments.attachmentsOf(draftAttachmentKey).length > 0;
      if (thread === undefined || (payload.text.trim().length === 0 && !hasAttachments)) return false;
      const environmentId = thread.environmentId as EnvironmentId;
      // Web `onSend`: no `orchestration:operate` scope, no send.
      if (!sessionHasScope(registry.get(session.sessionStateAtom(environmentId)), AuthOrchestrationOperateScope)) {
        updateUi((ui) => ({ ...ui, statusMessage: "This connection cannot change threads." }));
        return false;
      }
      // Web's approval branch of `onSend`: a message over pending approvals declines them (or is the decline's
      // feedback) before anything else is written, and the send goes on only as the redirect.
      const threadRef = { environmentId, threadId: thread.id as ThreadId };
      const draftFingerprint = () =>
        JSON.stringify([
          registry.get(composerDraftAtom),
          composerAttachments.attachmentsOf(draftAttachmentKey).map((attachment) => attachment.id),
          (state.pendingContextReferences ?? []).map((record) => record.contextId),
        ]);
      const pendingApprovals = () => sortPendingRequests(registry.get(threadDetails.pendingRequestsAtom(threadRef))?.approvals ?? []);
      // The approvals the user saw when they sent: a request the typing guard holds is pending but not among them,
      // and sending releases it (web's `shownPendingApprovalIds`, then `onTypingGuardSend`).
      const held = typingGuard.held();
      const shownIds = pendingApprovals().flatMap((approval) => (held.has(approval.requestId) ? [] : [approval.requestId]));
      typingGuard.send();
      // Without a shown approval the send must not yield before its first command, as it never did.
      const approvalSend = shownIds.length === 0 ? "none" : await sendOverApprovals(
        {
          text: payload.text,
          attachments: hasAttachments,
          context: (payload.context?.records.length ?? 0) > 0,
        },
        {
          approvals: () => pendingApprovals().filter((approval) => shownIds.includes(approval.requestId)),
          pendingIds: () => pendingApprovals().map((approval) => approval.requestId),
          responding: () => state.threadRequests?.responding ?? [],
          respond: (requestId, decision, feedback) => threadRequests.respondToApproval(threadRef, requestId, decision, feedback) as never,
          draft: draftFingerprint,
          uploads: async () => {
            const resolved = await composerAttachments.resolveForSend(environmentId, composerAttachments.attachmentsOf(draftAttachmentKey));
            return resolved.ok ? null : resolved.message;
          },
          onThread: () => state.activeThreadId === thread.id,
          clearDraft: () => registry.set(composerDraftAtom, ""),
          notify: (message) => updateUi((ui) => ({ ...ui, statusMessage: message })),
        },
      );
      if (approvalSend === "feedback-sent") return true;
      if (approvalSend === "stopped") return false;
      const intent = options?.intent ?? "foreground";
      const threadId = thread.id as ThreadId;
      const armKey = threadArmKey(thread);
      // Read once: an arm made while this send is in flight belongs to the next message.
      const freshArm = freshSessionAvailableFor(thread) ? freshSessionArms.read(armKey) : undefined;
      const rawThread = state.rawThreadShells?.find((candidate) => candidate.id === thread.id);
      const runtimeMode = effectiveUpstreamRuntimeMode();
      const modelSelection = currentComposerModelSelection();
      const createdAt = new Date().toISOString();
      const advance = planAdvanceAfterSend(state, intent, thread.id);
      registry.set(composerDraftAtom, "");
      // The draft's attachments go with the message; a failed send puts them back (web `restoreComposerDraft`).
      const taken = composerAttachments.take(draftAttachmentKey);
      const failed = (result: Extract<ProviderCommandResult<unknown>, { readonly _tag: "Failure" }>) => {
        taken?.restore();
        if (registry.get(composerDraftAtom) === "") registry.set(composerDraftAtom, payload.text);
        if (result.interrupted === true) return false;
        const error = T3State.RuntimeState.squashAtomCommandFailure(result as never);
        updateUi((ui) => ({ ...ui, statusMessage: errorText(error) ?? "Failed to send message." }));
        return false;
      };
      // Web `persistThreadSettingsForNextTurn`: only an existing thread, each write only when it differs.
      for (const write of rawThread === undefined ? [] : planThreadSettingsWrites({ thread: rawThread as never, runtimeMode })) {
        const result = await runProviderCommand(commands[write.command] as never, {
          environmentId,
          input: { threadId, ...write.input, createdAt },
        });
        if (result._tag === "Failure") return failed(result);
      }
      // Web `prepareTurnAttachments`: the turn waits for the uploads and carries their records.
      let turnAttachments = payload.attachments ?? [];
      if (taken !== null) {
        updateUi((ui) => ({ ...ui, statusMessage: "Uploading attachments…" }));
        const resolved = await composerAttachments.resolveForSend(taken.environmentId, taken.items);
        updateUi((ui) => (ui.statusMessage === "Uploading attachments…" ? { ...ui, statusMessage: resolved.ok ? undefined : resolved.message } : ui));
        if (!resolved.ok) {
          taken.restore();
          if (registry.get(composerDraftAtom) === "") registry.set(composerDraftAtom, payload.text);
          return false;
        }
        turnAttachments = [...turnAttachments, ...resolved.attachments];
      }
      const turn = await runProviderCommand(commands.startTurn as never, {
        environmentId,
        input: {
          threadId,
          message: {
            messageId: randomUUID(),
            role: "user",
            // Web sends the attachment-only prompt when there are files and no words.
            text: (payload.providerText ?? payload.text) || (turnAttachments.length > 0 ? T3Shared.ComposerContextReferences.ATTACHMENT_ONLY_BOOTSTRAP_PROMPT : ""),
            attachments: [...turnAttachments],
            ...(payload.context === undefined ? {} : { context: payload.context }),
          },
          ...(modelSelection === undefined ? {} : { modelSelection }),
          titleSeed: composerSendTitle({ text: payload.text, attachments: turnAttachments }),
          runtimeMode,
          interactionMode: SEND_INTERACTION_MODE,
          dispatchMode: composerTurnDispatchMode({ dispatchMode: payload.dispatchMode, freshContext: freshArm !== undefined }),
          ...(freshArm === undefined ? {} : { freshContext: true }),
        },
      });
      if (turn._tag === "Failure") return failed(turn);
      taken?.release();
      if (freshArm !== undefined) freshSessionArms.disarm(armKey, freshArm);
      if (advance !== null && state.activeThreadId === thread.id) {
        if (advance.kind === "thread") {
          actions.selectProject(advance.projectId);
          actions.selectThread(advance.threadId);
        } else {
          actions.createThread(advance.projectId);
        }
      }
      return true;
    },
    setModelOption(optionId, value) {
      updateUi((ui) => {
        const scope = currentControlsScope(ui);
        const prev = ui.controlsScope === scope ? ui.selectedOptionOverrides : {};
        return {
          ...ui,
          controlsScope: scope,
          selectedOptionOverrides: { ...prev, [optionId]: value },
          ...(typeof value === "string" && (optionId === "effort" || optionId === "reasoningEffort" || optionId === "thought_level" || optionId === "reasoning")
            ? { selectedEffort: value }
            : {}),
        };
      });
      const { thread } = activeRefs();
      const selection = currentComposerModelSelection();
      if (thread !== undefined && !activeDraftPending() && selection !== undefined) {
        voidCommand(commands.setModelSelection as never, commandTarget({
          threadId: thread.id as ThreadId,
          modelSelection: selection,
        }));
      }
    },
    updateActiveDraft(patch) {
      const currentDraft = state.activeDraft;
      if (!currentDraft) return;
      const next: ActiveDraftViewState = {
        ...currentDraft,
        ...patch,
      };
      applyActiveDraft(next);
    },
    setTerminalDrawerHeight(rows) {
      const clamped = Math.max(5, Math.min(28, Math.round(rows)));
      updateUi((ui) => ({ ...ui, terminalHeightRows: clamped }));
    },
    pinProject(projectId, pinned) {
      const group = settingsScopeContextOf(state, "scoped").groups.find((candidate) =>
        candidate.memberProjects.some((member) => member.id === projectId),
      );
      if (group === undefined || !canPinProjectGroup(group.memberProjects, state.environments ?? [])) return;
      void projectSettings.actions.setGroupPinned(group.memberProjects, pinned);
    },
    openProjectSettings(projectId) {
      const scope = projectSettingsScopeFor(settingsScopeContextOf(state, "scoped").groups, projectId);
      updateUi((ui) => ({
        ...ui,
        ...(scope === null ? {} : { settingsScope: scope }),
        settingsCategory: "projects",
        modal: { kind: "settings" },
      }));
    },
    openSettingsCategory(category) {
      updateUi((ui) => ({ ...ui, settingsCategory: category, modal: { kind: "settings" } }));
    },
    confirm(request) {
      settleConfirm(false);
      const confirmId = randomUUID();
      return new Promise<boolean>((resolve) => {
        pendingConfirm = { id: confirmId, resolve };
        updateUi((ui) => ({
          ...ui,
          modal: { kind: "confirm", confirmId, ...request, ...(ui.modal.kind === "settings" ? { returnTo: "settings" as const } : {}) },
        }));
      });
    },
    resolveConfirm(confirmId, confirmed) {
      if (pendingConfirm?.id !== confirmId) return;
      settleConfirm(confirmed);
      updateUi((ui) =>
        ui.modal.kind === "confirm" && ui.modal.confirmId === confirmId
          ? { ...ui, modal: ui.modal.returnTo === "settings" ? { kind: "settings" } : { kind: "none" } }
          : ui,
      );
    },
    projectWorktreeLayout,
    worktreeRepositories: {
      open() {
        // Opening the menu reads the tracked repositories again: one may have had its first commit since.
        const draft = state.activeDraft;
        if (draft == null) return;
        registry.refresh(filesystem.listFolders({ environmentId: draft.environmentId as EnvironmentId, input: { projectId: draft.projectId as ProjectId } }));
        updateUi((ui) => ({ ...ui, modal: { kind: "worktree-repositories" } }));
      },
      choose(paths) {
        const draft = state.activeDraft;
        if (draft == null) return;
        updateUi((ui) => {
          const next = chooseWorktreeRepositories(ui.worktreeRepositoryChoices, { environmentId: draft.environmentId, id: draft.projectId }, draft.draftId, paths);
          writeWorktreeRepositoryChoices(next, effectiveEnv);
          return { ...ui, worktreeRepositoryChoices: next };
        });
      },
      setBaseBranch(baseBranch) {
        const draft = state.activeDraft;
        if (draft == null) return;
        updateUi((ui) => {
          const next = setWorktreeBaseBranch(ui.worktreeRepositoryChoices, { environmentId: draft.environmentId, id: draft.projectId }, trimAsciiWhitespace(baseBranch));
          writeWorktreeRepositoryChoices(next, effectiveEnv);
          return { ...ui, worktreeRepositoryChoices: next };
        });
      },
    },
    async restoreThreadBranch() {
      // Web's `handleRestoreThreadBranch` on the banner's Restore branch.
      const { thread, project } = activeRefs();
      const mismatch = state.branchMismatch;
      if (thread === undefined || mismatch == null || mismatch.threadId !== thread.id || project?.workspaceRoot == null) return;
      await branchRestore.restore({
        environmentId: thread.environmentId as EnvironmentId,
        threadId: thread.id as ThreadId,
        branch: thread.branch ?? null,
        projectCwd: project.workspaceRoot,
        mismatch: mismatch.mismatch,
        hasWorkingTreeChanges: mismatch.hasWorkingTreeChanges,
      });
    },
    async cancelWorktreeSetup(threadId) {
      // Web's `useWorktreeSetup` `cancel`: only a running setup, on the thread's own environment.
      const setup = state.worktreeSetup;
      const { thread } = activeRefs();
      if (setup == null || setup.snapshot.phase !== "running" || String(setup.snapshot.threadId) !== threadId || thread === undefined) return false;
      const result = await runProviderCommand(vcs.cancelWorktreeSetup as never, {
        environmentId: thread.environmentId as EnvironmentId,
        input: { threadId: setup.snapshot.threadId },
      });
      return result._tag === "Success" && (result.value as { readonly cancelled: boolean }).cancelled;
    },
    async worktreeSetupWorkLocally(threadId) {
      // Web's `onWorktreeSetupWorkLocally`: the resend follows only if the cancel returned `cancelled: true`.
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const key = `${thread.environmentId}:${threadId}`;
      const pending = worktreeSetupTracker.pendingSend(key);
      if (pending === undefined || !(await actions.cancelWorktreeSetup?.(threadId))) return;
      worktreeSetupTracker.forgetPendingSend(key);
      actions.createThreadWithOptions?.({ ...pending.input, envMode: "local", startFromOrigin: false });
    },
    async ensureWorktreeLayoutApproved(input) {
      const outcome = await worktreeLayoutApproval.ensureApproved({
        environmentId: input.environmentId as EnvironmentId,
        projectId: input.projectId as ProjectId,
        projectTitle: input.projectTitle,
      });
      if (outcome.status === "blocked") {
        updateUi((ui) => ({ ...ui, statusMessage: outcome.message }));
        return outcome;
      }
      if (outcome.status === "proceed" && input.draftUnchanged?.() === false) {
        updateUi((ui) => ({ ...ui, statusMessage: "Draft changed while preparing this message. Review it and send again." }));
        return { status: "cancelled" };
      }
      return outcome;
    },
    resolveWorktreeLayoutApproval(requestId, approved) {
      if (pendingLayoutApproval?.id !== requestId) return;
      settleLayoutApproval(approved);
      updateUi((ui) =>
        ui.modal.kind === "worktree-layout-approval" && ui.modal.requestId === requestId ? { ...ui, modal: { kind: "none" } } : ui,
      );
    },
    archivedThreads: archivedThreads.actions,
    branchToolbar: branchToolbar.actions,
    projectSettings: projectSettings.actions,
    projectScripts,
    openThreadToast() {
      const toast = registry.get(uiAtom).threadToast;
      if (toast === null) return;
      threadNotifications.dismissToast();
      actions.setActiveView?.("threads");
      actions.selectThread(toast.parentThreadId ?? toast.threadId);
      if (toast.parentThreadId === null) return;
      getRightPanelStoreForIntegrationKey(actions).openThread(rightPanelThreadKeyFor(state), toast.threadId);
      updateUi((ui) => ({ ...ui, diffDrawerVisible: true }));
    },
    dismissThreadError() {
      updateUi((ui) => ({ ...ui, statusMessage: undefined }));
    },
    async forkLatest(consumeCommand) {
      const { thread } = activeRefs();
      const ref =
        thread === undefined || !sessionHasScope(registry.get(session.sessionStateAtom(thread.environmentId as EnvironmentId)), AuthOrchestrationOperateScope)
          ? null
          : { environmentId: thread.environmentId as EnvironmentId, threadId: thread.id as ThreadId };
      const target = await T3State.ThreadsState.resolveLatestForkTarget(
        registry,
        threadDetails.latestForkTargetAtom(ref),
        commands.loadEarlierHistory,
      );
      if (state.activeThreadId !== (thread?.id ?? null)) return;
      if (target === null || !("runId" in target) || target.runId === null) {
        updateUi((ui) => ({ ...ui, statusMessage: formatMarkedText(T3State.ComposerDispatchState.FORK_UNAVAILABLE) }));
      } else if (consumeCommand()) {
        await actions.forkFromRun?.({ sourceThreadId: String(target.sourceThreadId), runId: target.runId });
      }
    },
    clearSession() {
      const { thread } = activeRefs();
      // Web sends `/clear` as plain text unless it is the whole draft on a thread that can start a fresh session.
      const holdsOnlyText =
        (state.composerAttachments?.length ?? 0) === 0 && (state.pendingContextReferences?.length ?? 0) === 0;
      if (thread === undefined || !holdsOnlyText || !freshSessionAvailableFor(thread)) return false;
      freshSessionArms.arm(threadArmKey(thread));
      updateUi((ui) => ({ ...ui, statusMessage: "Your next message starts a fresh session." }));
      return true;
    },
    restartSession() {
      const { thread } = activeRefs();
      if (!thread) return;
      const restart = (commands as Record<string, unknown>).restartSession;
      if (restart) {
        voidCommand(restart as never, commandTarget({ threadId: thread.id as ThreadId }));
      } else {
        actions.stopActiveRun?.();
      }
    },
    popOutThread(threadId) {
      const notify = (message: string) => updateUi((ui) => ({ ...ui, statusMessage: message }));
      const command = readThreadPopoutCommand();
      if (command === "") {
        notify("Set Pop-out command in Settings to open threads in another terminal (for tmux: tmux new-window).");
        return;
      }
      launchThreadPopout(command, threadPopoutArgv(threadId), (message) => notify(`Could not pop out the thread: ${message}`));
    },
    openEditor(targetPath) {
      const cwd = targetPath ?? state.activeDraft?.workspaceRoot ?? state.projects.find((p) => p.id === state.activeProjectId)?.workspaceRoot;
      if (!cwd) return;
      try {
        if (process.platform === "darwin") {
          spawnSync("open", [cwd], { stdio: "ignore" });
        } else {
          spawnSync("xdg-open", [cwd], { stdio: "ignore" });
        }
        updateUi((ui) => ({ ...ui, statusMessage: `Opened ${cwd}` }));
      } catch {
        actions.copyToClipboard?.(cwd, "path");
      }
    },
    runProjectScript(scriptId) {
      projectScripts.run(scriptId);
    },
    refreshWorkspaceView(view) {
      const envId = defaultEnvironmentId() as EnvironmentId | undefined;
      if (!envId) return;
      if (view === "usage") {
        actions.refreshUsageRates?.(envId);
      } else if (view === "pull-requests") {
        registry.refresh(pullRequests.list({ environmentId: envId, input: { state: "open", limit: 100 } }));
      } else if (view === "issues") {
        registry.refresh(issues.list({ environmentId: envId, input: { state: "open", limit: 100 } }));
      }
    },
    copyToClipboard(text, label) {
      try {
        if (process.platform === "darwin") {
          spawnSync("pbcopy", [], { input: text, encoding: "utf8", stdio: ["pipe", "ignore", "ignore"] });
        }
        updateUi((ui) => ({ ...ui, statusMessage: label ? `Copied ${label}` : "Copied to clipboard" }));
      } catch {
        // Clipboard tool unavailable in headless environment.
      }
    },
    runShellCommandInTerminal(command) {
      updateUi((ui) => ({ ...ui, terminalDrawerVisible: true, statusMessage: `Terminal: ${command.slice(0, 60)}` }));
    },
    createThreadFromIssue(issueKey, title, projectId) {
      const targetProjectId = projectId ?? state.activeProjectId ?? state.projects[0]?.id;
      if (!targetProjectId) return;
      const project = state.projects.find((p) => p.id === targetProjectId);
      if (!project) return;
      openDraftForProject(project);
      registry.set(composerDraftAtom, `Work on issue ${issueKey}: ${title}`);
    },
    createThreadFromPr(prNumber, title, projectId) {
      const targetProjectId = projectId ?? state.activeProjectId ?? state.projects[0]?.id;
      if (!targetProjectId) return;
      const project = state.projects.find((p) => p.id === targetProjectId);
      if (!project) return;
      openDraftForProject(project);
      registry.set(composerDraftAtom, `Review PR #${prNumber}: ${title}`);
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

  /**
   * Marks a draft thread as the composer's active scope. Seeds the draft's own provider/model/effort/modes
   * so they are never shadowed by whichever real thread happens to be selected behind it.
   */
  const setActiveDraft: TuiLiveServices["setActiveDraft"] = (draft) => {
    if (draft === null) {
      applyActiveDraft(null);
      return;
    }
    const modelSelection = draft.modelSelection ?? defaultModelSelectionFor(draft.environmentId, draft.projectId);
    const effort = modelSelection === undefined ? undefined : effortFromModelSelectionOptions((modelSelection as { readonly options?: unknown }).options);
    updateUi((ui) => ({
      ...ui,
      activeDraftThreadId: draft.draftId,
      controlsScope: composerControlsScope(draft.draftId, state.activeThreadId),
      selectedProvider: modelSelection === undefined ? undefined : String(modelSelection.instanceId),
      selectedModel: modelSelection === undefined ? undefined : String(modelSelection.model),
      selectedEffort: effort,
      runtimeMode: draft.runtimeMode,
      interactionMode: draft.interactionMode,
    }));
  };

  const liveServices: TuiLiveServices = {
    registry,
    catalog,
    session,
    shell,
    shellCommands,
    server,
    projects,
    projectCommands,
    sourceControl,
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
    environmentCatalog,
    olderSettledUpstream,
    attachmentCommands,
    assetCommands,
    refreshActiveProviderCatalog,
    setTerminalController: (controller) => {
      terminalController = controller;
    },
    setActiveDraft,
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
      providerCatalogsDisposed = true;
      unmountProviderCatalogs();
      for (const unmount of visitMountKeys.values()) unmount();
      visitMountKeys.clear();
      stopWatchingSettings();
      stopProjection();
      stopCatalogRefresh();
      stopDraftTriggerWatch();
      stopAttachmentDraftWatch();
      stopPastedSecretsWatch();
      typingGuard.dispose();
      composerAttachments.dispose();
      threadUndoNotices.dispose();
      threadReorder.dispose();
      stopProviderAuthWatch();
      stopMcpSignInWatch();
      stopProviderUpdatesWatch();
      stopCloneAnnouncements();
      threadNotifications.dispose();
      providerUpdates.stop();
      providerAuth.close();
      stopProviderSetupWatch();
      stopArchivedThreadsWatch();
      branchToolbar.dispose();
      stopConfirmWatch();
      stopLayoutApprovalWatch();
      stopViewHistoryWatch();
      archivedThreads.dispose();
      stopChatGptWelcomeWatch();
      providerSetup.dispose();
      for (const drop of [...projectListingWaits]) drop();
      listeners.clear();
      registerThreadFeedCommandOutputResolver(null);
      registry.dispose();
    },
  };
}
