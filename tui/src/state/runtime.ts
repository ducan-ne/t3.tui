import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";

import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  DEFAULT_RUNTIME_MODE,
  T3Connection,
  T3Features,
  T3State,
  T3WorkLog,
  type EnvironmentId,
  type ProjectId,
  type RunId,
  type RuntimeMode,
  type ModelSelection,
  type ThreadId,
} from "../t3-bridge/index.ts";
import type {
  ActiveDraftViewState,
  ActiveModal,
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
import { createOlderSettledShelfUpstream } from "./olderSettledShelf.ts";
import {
  isProviderSkillsScanning,
  resolveActiveWorkspaceCwd,
  resolveEffectiveSkillProvider,
} from "./providerSkills.ts";
import { whenAstToExpression } from "../platform/keybindings.ts";
import { assertSafeServerSettingsPatch } from "./serverSettingsSafety.ts";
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

function pendingApprovalFrom(value: unknown): PendingApprovalItem | null {
  const requests = value as { readonly approvals?: ReadonlyArray<unknown> } | null;
  const first = unknownRecord(requests?.approvals?.[0]);
  if (first === null) return null;
  const requestId = stringField(first, "requestId", "id");
  if (requestId === undefined) return null;
  const rawOptions = Array.isArray(first.options) ? first.options : [];
  const options = rawOptions.flatMap((raw, index) => {
    const option = unknownRecord(raw);
    if (option === null) return [];
    const decision = stringField(option, "decision", "id") ?? (index === 0 ? "accept" : "decline");
    const label = stringField(option, "label") ?? decision;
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
    options: options.length > 0
      ? options
      : [
          { id: "accept", decision: "accept", label: "Accept" },
          { id: "decline", decision: "decline", label: "Decline" },
        ],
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
  readonly server: ReturnType<typeof T3State.ServerState.createServerEnvironmentAtoms>;
  readonly projects: ReturnType<typeof T3State.ProjectsState.createEnvironmentProjectAtoms>;
  readonly projectCommands: ReturnType<typeof T3State.ProjectsState.createProjectEnvironmentAtoms>;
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
  readonly refreshActiveProviderCatalog: (cwd?: string | null) => void;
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
      environmentThemes: true,
      hostPressure: true,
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
      environmentThemes: true,
      hostPressure: true,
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
  const projectCommands = T3State.ProjectsState.createProjectEnvironmentAtoms(runtime, {
    projectAtom: projects.projectAtom,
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
    activeDraft: null as ActiveDraftViewState | null,
    lastUsedProjectKey: null as string | null,
    controlsScope: null as string | null,
    sidebarVisible: initial.sidebarVisible,
    sidebarWidth: initialLayoutPrefs.sidebarWidth as number | undefined,
    diffDrawerVisible: initial.diffDrawerVisible,
    diffDrawerWidth: initialLayoutPrefs.diffDrawerWidth as number | undefined,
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
    clientSettingsError: null as string | null,
    serverSettingsError: null as string | null,
    clientSettings: initialClientSettings,
    toolCollapse: new Map<string, boolean>(),
  }).pipe(Atom.keepAlive);
  const composerDraftAtom = Atom.make("").pipe(Atom.keepAlive);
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

    const projectSummaries = projectRows.map((project) => {
      const projectRecord = unknownRecord(project) ?? {};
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
    let historyLoading = false;
    let historyError: string | null = null;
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
      diffFiles = extractCheckpointDiffFiles(fullDiffText, checkpoints);

      const queueWorkflow = get(threadDetails.queueWorkflowAtom(ref));
      const runStop = get(threadDetails.runStopAtom(ref));
      activeRunActive = queueWorkflow?.activeRun != null || activeThreadSummary.status === "working";
      canStopRun = activeRunActive && runStop?.state !== "stopping";
      const history = get(threadDetails.historyAtom(ref));
      hasEarlierHistory = Boolean(history?.hasMoreHistory);
      historyLoading = Boolean(history?.loading);
      historyError = history?.error ?? null;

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

    const activeServerConfig = activeEnvironmentId === undefined
      ? serverConfig
      : get(server.configValueAtom(activeEnvironmentId));
    const shellError = shellState === null ? undefined : errorText(Option.getOrNull(shellState.error));
    const connectionError = errorText(connectionState.lastFailure) ?? shellError;
    const rawProviders = activeServerConfig?.providers ?? [];
    const driverInstanceCounts = new Map<string, number>();
    for (const provider of rawProviders) {
      const rec = provider as unknown as Record<string, unknown>;
      if (rec.enabled === false) continue;
      const driverKey = String(rec.driver ?? rec.provider ?? rec.instanceId ?? "");
      if (driverKey) driverInstanceCounts.set(driverKey, (driverInstanceCounts.get(driverKey) ?? 0) + 1);
    }
    const providerModels: ProviderModelOption[] = rawProviders.flatMap((provider) => {
      const providerRecord = provider as unknown as Record<string, unknown>;
      const instanceId = String(providerRecord.instanceId ?? providerRecord.provider ?? providerRecord.driver ?? "default");
      const providerLabel = String(providerRecord.displayName ?? providerRecord.label ?? instanceId);
      const driverKey = typeof providerRecord.driver === "string" ? providerRecord.driver : undefined;
      const showInstanceBadge = driverKey !== undefined && (driverInstanceCounts.get(driverKey) ?? 0) > 1;
      const providerAuthStatus = typeof providerRecord.authStatus === "string"
        ? providerRecord.authStatus
        : typeof providerRecord.status === "string"
          ? providerRecord.status
          : undefined;
      const providerUnavailableReason =
        providerRecord.enabled === false
          ? "disabled"
          : providerRecord.installed === false
            ? "not installed"
            : undefined;
      return (provider.models ?? []).map((model) => {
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
        });
        const matchedProvider = effectiveProvider
          ? effectiveConfig.providers.find(
              (p) =>
                p.enabled &&
                p.installed &&
                (String(p.instanceId) === effectiveProvider || String(p.driver) === effectiveProvider),
            )
          : effectiveConfig.providers.find((p) => p.enabled && p.installed);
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
      historyLoading,
      historyError,
      threadDetailsOpen: ui.threadDetailsOpen,
      threadDetailsInlineOpen: ui.threadDetailsInlineOpen,
      workspaceFiles,
      workspaceEntries,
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
      usageLoading,
      clientSettingsError: ui.clientSettingsError,
      serverSettingsError: ui.serverSettingsError,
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
      activeDraftThreadId: ui.activeDraftThreadId,
      activeDraft: ui.activeDraft,
      statusHint: initial.statusHint,
      ...(ui.statusMessage === undefined ? {} : { statusMessage: ui.statusMessage }),
    };
  });

  const stateAtom = Atom.make((get): TuiAppState => ({
    ...get(heavyProjectionAtom),
    composerDraft: get(composerDraftAtom),
  }));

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
    const usableProviders = activeServerConfig.providers.filter((provider) => provider.enabled && provider.installed);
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
    readonly lastUsedProjectKey: string | null;
    readonly controlsScope: string | null;
    readonly sidebarVisible: boolean;
    readonly sidebarWidth: number | undefined;
    readonly diffDrawerVisible: boolean;
    readonly diffDrawerWidth: number | undefined;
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
    readonly clientSettingsError: string | null;
    readonly serverSettingsError: string | null;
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
    const provider = registry.get(server.configValueAtom(environmentId as EnvironmentId))?.providers?.[0];
    const model = provider?.models?.[0];
    const instanceId = (provider as { readonly instanceId?: string; readonly provider?: string } | undefined)?.instanceId ??
      (provider as { readonly provider?: string } | undefined)?.provider;
    return instanceId !== undefined && model !== undefined
      ? { instanceId, model: model.slug }
      : ({ instanceId: "default", model: "default" } as never);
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
    const controls = state.composerControls;
    const provider = controls?.provider;
    const model = controls?.model;
    if (provider === undefined || model === undefined) return undefined;
    return modelSelectionFor(provider, model, controls?.effort);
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

  const providerDefaultModelSelectionFor = (environmentId: string): ModelSelection | undefined => {
    const provider = registry.get(server.configValueAtom(environmentId as EnvironmentId))?.providers?.[0];
    const model = provider?.models?.[0];
    const instanceId = (provider as { readonly instanceId?: string; readonly provider?: string } | undefined)?.instanceId ??
      (provider as { readonly provider?: string } | undefined)?.provider;
    return instanceId !== undefined && model !== undefined
      ? ({ instanceId, model: model.slug } as ModelSelection)
      : undefined;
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
    const effort = effortFromModelSelectionOptions((selection as { readonly options?: unknown }).options);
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
      selectedProvider: String(selection.instanceId),
      selectedModel: String(selection.model),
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
  }) => {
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
      providerDefaultModelSelection: providerDefaultModelSelectionFor(target.environmentId) ?? null,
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
      },
      defaults.modelSelection,
    );
  };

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
  const showCreatedThread = (threadId: string, environmentId: string, title: string | undefined) => {
    actions.selectThread(threadId);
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

  const actions: TuiAppActions = {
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
      openDraftForProject(project);
    },
    submitComposer(text) {
      const trimmed = text.trim();
      const { thread } = activeRefs();
      if (trimmed.length === 0 || thread === undefined) return;
      registry.set(composerDraftAtom, "");
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        message: {
          messageId: randomUUID(),
          role: "user",
          text: trimmed,
          attachments: [],
        },
        ...(currentComposerModelSelection() === undefined ? {} : { modelSelection: currentComposerModelSelection() }),
        runtimeMode: effectiveUpstreamRuntimeMode(),
        interactionMode: state.composerControls?.interactionMode ?? "default",
      });
      voidCommand(commands.startTurn as never, target);
    },
    updateComposerDraft(text) {
      registry.set(composerDraftAtom, text);
    },
    respondApproval(approvalId, optionId) {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        requestId: approvalId,
        decision: optionId,
      });
      voidCommand(commands.respondToApproval as never, target);
    },
    respondUserInput(inputId, answer) {
      const { thread } = activeRefs();
      if (thread === undefined) return;
      const answers = typeof answer === "string"
        ? { [state.pendingUserInput?.questions?.[0]?.id ?? "answer"]: answer }
        : answer;
      const target = commandTarget({
        threadId: thread.id as ThreadId,
        requestId: inputId,
        answers,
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
    toggleThreadDetails() {
      updateUi((ui) => ({ ...ui, threadDetailsOpen: !ui.threadDetailsOpen }));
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
      if (registry.get(uiAtom).activeThreadId === threadId) {
        updateUi((ui) => ({
          ...ui,
          activeThreadId: null,
          activeThreadEnvironmentId: undefined,
          activeThreadTitleHint: undefined,
        }));
      }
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
      updateComposerControls({ interactionMode });
    },
    setRuntimeMode(runtimeMode) {
      updateComposerControls({ runtimeMode: runtimeModeToUpstream(runtimeMode) });
    },
    setEffort(selectedEffort) {
      updateComposerControls({ selectedEffort });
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
      const composerSelection = currentComposerModelSelection();
      const modelSelection = promotingDraft
        ? composerSelection ?? input.modelSelection ?? defaultModelSelectionFor(projectEnvironmentId, projectId)
        : input.modelSelection ?? composerSelection ?? defaultModelSelectionFor(projectEnvironmentId, projectId);
      const runtimeMode = promotingDraft || input.runtimeMode === undefined
        ? effectiveUpstreamRuntimeMode()
        : runtimeModeToUpstream(input.runtimeMode);
      const interactionMode = promotingDraft
        ? state.composerControls?.interactionMode ?? input.interactionMode ?? "default"
        : input.interactionMode ?? state.composerControls?.interactionMode ?? "default";
      const branch = input.branch ?? null;
      const worktreePath = input.worktreePath ?? null;
      const vcsStatus =
        workspaceRoot != null && workspaceRoot.length > 0
          ? (AsyncResult.getOrElse(
              registry.get(vcs.status({ environmentId: projectEnvironmentId as EnvironmentId, input: { cwd: workspaceRoot } })),
              () => null,
            ) as { readonly isRepo?: boolean; readonly refName?: string | null } | null)
          : null;
      // Upstream ChatView.logic.ts:1515-1520: always send prepareWorktree + runSetupScript when envMode === "worktree"
      // (a plain workspace folder can still hold nested git repos, where `HEAD` leaves each repo on its default branch).
      const isGitRepo = vcsStatus?.isRepo !== false;
      const resolvedBaseBranch = isGitRepo ? (branch ?? (vcsStatus?.refName?.trim() || null) ?? "HEAD") : "HEAD";
      const prepareWorktree =
        input.envMode === "worktree" && worktreePath === null && workspaceRoot != null && workspaceRoot.length > 0
          ? {
              projectCwd: workspaceRoot,
              baseBranch: resolvedBaseBranch,
              ...(input.startFromOrigin === undefined ? {} : { startFromOrigin: input.startFromOrigin }),
            }
          : undefined;
      if (input.initialPrompt !== undefined && input.initialPrompt.trim().length > 0) {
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
            runtimeMode,
            interactionMode,
            bootstrap: {
              createThread: {
                projectId: projectId as ProjectId,
                title: input.title ?? "New thread",
                modelSelection,
                runtimeMode,
                interactionMode,
                branch,
                worktreePath,
                createdAt: new Date().toISOString(),
              },
              ...(prepareWorktree === undefined ? {} : { prepareWorktree, runSetupScript: true }),
            },
          },
        });
        showCreatedThread(threadId, projectEnvironmentId, input.title);
        return;
      }
      voidCommand(commands.create as never, {
        environmentId: projectEnvironmentId as EnvironmentId,
        input: {
          threadId,
          projectId: projectId as ProjectId,
          title: input.title ?? "New thread",
          modelSelection,
          runtimeMode,
          interactionMode,
          branch,
          worktreePath,
        },
      });
      showCreatedThread(threadId, projectEnvironmentId, input.title);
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
      const errMsg = result.errors.length > 0 ? result.errors.join("; ") : null;
      updateUi((ui) => ({
        ...ui,
        clientSettings: result.settings,
        clientSettingsError: errMsg,
        diffLayout: toTuiDiffLayout(result.settings.diffLayout),
        ...(errMsg === null ? {} : { statusMessage: `Settings save failed: ${errMsg}` }),
      }));
    },
    updateServerSettings(patch, environmentId) {
      assertSafeServerSettingsPatch(patch);
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) {
        updateUi((ui) => ({ ...ui, serverSettingsError: "Reconnect to change server settings." }));
        return Promise.resolve();
      }
      updateUi((ui) => ({ ...ui, serverSettingsError: null }));
      const operation = Effect.runPromise((server.updateSettings as never as { readonly run: (registry: AtomRegistry.AtomRegistry, target: never) => Effect.Effect<unknown, unknown> }).run(registry, {
        environmentId: targetEnvironmentId,
        input: { patch },
      } as never)).then(() => undefined);
      return operation.catch((error: unknown) => {
        const message = errorText(error) ?? "Failed to update server settings.";
        updateUi((ui) => ({ ...ui, serverSettingsError: message }));
        reportCommandFailure("Update server settings")(error);
        throw error;
      });
    },
    upsertProviderInstance(instanceId, instance, environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      voidCommand(server.mutateProviderInstance as never, {
        environmentId: targetEnvironmentId,
        input: { patch: {}, providerInstanceMutation: { operation: "upsert", instanceId, instance } },
      });
    },
    removeProviderInstance(instanceId, environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      voidCommand(server.mutateProviderInstance as never, {
        environmentId: targetEnvironmentId,
        input: { patch: {}, providerInstanceMutation: { operation: "remove", instanceId } },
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
    removeKeybinding(target, environmentId) {
      const targetEnvironmentId = defaultEnvironmentId(environmentId) as EnvironmentId | undefined;
      if (targetEnvironmentId === undefined) return;
      if (typeof target === "string") {
        const keybindings = registry.get(server.configValueAtom(targetEnvironmentId))?.keybindings;
        const binding = keybindings?.findLast((candidate) => candidate.command === target);
        if (binding === undefined) return;
        const when = binding.whenAst === undefined
          ? stringField(unknownRecord(binding) ?? {}, "when")
          : whenAstToExpression(binding.whenAst) || undefined;
        voidCommand(server.removeKeybinding as never, {
          environmentId: targetEnvironmentId,
          input: {
            key: serializeResolvedShortcut(binding.shortcut),
            command: target,
            ...(when === undefined ? {} : { when }),
          },
        });
        return;
      }
      voidCommand(server.removeKeybinding as never, {
        environmentId: targetEnvironmentId,
        input: {
          key: target.key,
          command: target.command,
          ...(target.when === undefined ? {} : { when: target.when }),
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
      openDraftForProject(target);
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
      const hasAttachments = Array.isArray(payload.attachments) && payload.attachments.length > 0;
      if (thread === undefined || (payload.text.trim().length === 0 && !hasAttachments)) return;
      registry.set(composerDraftAtom, "");
      voidCommand(commands.startTurn as never, commandTarget({
        threadId: thread.id as ThreadId,
        message: {
          messageId: randomUUID(),
          role: "user",
          text: payload.providerText ?? payload.text,
          attachments: [...(payload.attachments ?? [])],
          ...(payload.context === undefined ? {} : { context: payload.context }),
        },
        ...(currentComposerModelSelection() === undefined ? {} : { modelSelection: currentComposerModelSelection() }),
        runtimeMode: effectiveUpstreamRuntimeMode(),
        interactionMode: state.composerControls?.interactionMode ?? "default",
        ...(payload.dispatchMode === undefined ? {} : { dispatchMode: payload.dispatchMode }),
      }));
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
      const project = state.projects.find((candidate) => candidate.id === projectId);
      if (!project) return;
      voidCommand(projectCommands.update as never, {
        environmentId: project.environmentId as EnvironmentId,
        input: { projectId: project.id as ProjectId, pinned },
      });
    },
    openProjectSettings() {
      updateUi((ui) => ({ ...ui, modal: { kind: "settings" } }));
    },
    openSettingsCategory() {
      updateUi((ui) => ({ ...ui, modal: { kind: "settings" } }));
    },
    dismissThreadError() {
      updateUi((ui) => ({ ...ui, statusMessage: undefined }));
    },
    clearSession() {
      const { thread } = activeRefs();
      if (!thread) return;
      const startFresh = (commands as Record<string, unknown>).startFreshSession ?? (commands as Record<string, unknown>).clearSession;
      if (startFresh) {
        voidCommand(startFresh as never, commandTarget({ threadId: thread.id as ThreadId }));
      } else {
        updateUi((ui) => ({ ...ui, statusMessage: "Fresh session requested." }));
      }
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
      updateUi((ui) => ({ ...ui, terminalDrawerVisible: true, statusMessage: `Run script: ${scriptId}` }));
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
    editQueuedRun(runId, text) {
      const queued = state.activeQueueWorkflow?.queuedRuns?.find((run) => String((run as { readonly id?: unknown }).id) === runId);
      const queuedRecord = unknownRecord(queued);
      const promptText = text ?? (typeof queuedRecord?.prompt === "string"
        ? queuedRecord.prompt
        : typeof queuedRecord?.text === "string"
          ? queuedRecord.text
          : "");
      if (promptText.length > 0) {
        const existing = registry.get(composerDraftAtom);
        registry.set(composerDraftAtom, existing.trim().length > 0 ? `${promptText}\n\n${existing}` : promptText);
      }
      actions.cancelQueuedRun?.(runId);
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
    dismissWoke(threadId) {
      const acknowledgeWoke = (commands as Record<string, unknown>).acknowledgeWoke ?? (commands as Record<string, unknown>).dismissWoke;
      if (acknowledgeWoke) {
        voidCommand(acknowledgeWoke as never, threadTargetById(threadId, {}));
      }
    },
    setAutoSettleBehavior(threadId, mode) {
      voidCommand(commands.updateMetadata as never, threadTargetById(threadId, { autoSettleMode: mode }));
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
    const effort = effortFromModelSelectionOptions((modelSelection as { readonly options?: unknown }).options);
    updateUi((ui) => ({
      ...ui,
      activeDraftThreadId: draft.draftId,
      controlsScope: composerControlsScope(draft.draftId, state.activeThreadId),
      selectedProvider: String(modelSelection.instanceId),
      selectedModel: String(modelSelection.model),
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
    server,
    projects,
    projectCommands,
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
    refreshActiveProviderCatalog,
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
      listeners.clear();
      registerThreadFeedCommandOutputResolver(null);
      registry.dispose();
    },
  };
}
