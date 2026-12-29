import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { AtomRegistry } from "effect/reactivity";

import { composerRequiresModifier } from "../../src/composer/logic.ts";
import {
  buildComposerSubmissionPayload,
  resolveComposerSubmission,
  type ComposerSendShortcut,
} from "../../src/state/composerProjection.ts";
import {
  createDraftThreadStore,
  DraftThreadAlreadyPromotingError,
  EmptyDraftThreadPromptError,
  type DraftThreadConfigureInput,
  type DraftThreadContextInput,
  type DraftThreadPromotionInput,
  type DraftThreadSession,
} from "../../src/state/draftThreads.ts";
import {
  createRightPanelStore,
  RIGHT_PANEL_DOCK_MODES,
  type RightPanelDockMode,
  type RightPanelStore,
  type RightPanelSurface,
  type ThreadRightPanelState,
} from "../../src/state/rightPanelStore.ts";
import {
  activeProjectScopeAtom,
  clearProjectScope,
  filterProjectsByScope,
  InvalidProjectScopeKeyError,
  makeScopedProjectKey,
  runConfirmationGatedThreadOperation,
  scopedProjectKeysAtom,
  ThreadOperationConfirmationRequiredError,
  toggleProjectScope,
  type ConfirmationGatedThreadOperation,
} from "../../src/state/threadOperations.ts";
import {
  ComposerContextId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  T3State,
  ThreadId,
  type ChatAttachment,
  type ComposerContextRecord,
  type ModelSelection,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "../../src/t3-bridge/index.ts";
import {
  arbBool,
  arbInt,
  arbMultilingualText,
  arbPick,
  runOracle,
  type OracleRng,
  type OracleStepContext,
} from "./oracleKit.ts";

async function effectOutcome<A, E>(
  effect: Effect.Effect<A, E>,
): Promise<
  | { readonly tag: "success"; readonly value: A }
  | { readonly tag: "failure"; readonly error: unknown }
> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) return { tag: "success", value: exit.value };
  return { tag: "failure", error: Cause.squash(exit.cause) };
}

interface PanelClosedEntry {
  readonly threadKey: string;
  readonly surface: RightPanelSurface;
  readonly closedAt: number;
}

interface PanelThreadModel {
  isOpen: boolean;
  mode: RightPanelDockMode;
  activeSurfaceId: string | null;
  surfaces: RightPanelSurface[];
}

interface PanelReference {
  readonly threads: Map<string, PanelThreadModel>;
  readonly closedTabs: PanelClosedEntry[];
  clock: number;
}

function expectedSingletonSurface(kind: "diff" | "files" | "checkpoints"): RightPanelSurface {
  if (kind === "diff") return { id: "diff", kind: "diff" };
  if (kind === "files") return { id: "files", kind: "files" };
  return { id: "checkpoints", kind: "checkpoints" };
}

function expectedFileSurface(
  relativePath: string,
  revealLine: number | null,
  revealRequestId: number,
): Extract<RightPanelSurface, { kind: "file" }> {
  return {
    id: `file:${relativePath}`,
    kind: "file",
    relativePath,
    revealLine,
    revealRequestId,
  };
}

function expectedTerminalSurface(terminalId: string): Extract<RightPanelSurface, { kind: "terminal" }> {
  return { id: `terminal:${terminalId}`, kind: "terminal", terminalId };
}

function expectedPullRequestSurface(target: {
  readonly key: string;
  readonly number: number;
  readonly title: string;
}): Extract<RightPanelSurface, { kind: "pull-request" }> {
  return {
    id: `pull-request:${target.key}`,
    kind: "pull-request",
    key: target.key,
    number: target.number,
    title: target.title,
  };
}

function expectedIssueSurface(target: {
  readonly key: string;
  readonly title: string;
}): Extract<RightPanelSurface, { kind: "issue" }> {
  return {
    id: `issue:${target.key}`,
    kind: "issue",
    key: target.key,
    title: target.title,
  };
}

function defaultPanelThread(): PanelThreadModel {
  return {
    isOpen: true,
    mode: "inline",
    activeSurfaceId: "diff",
    surfaces: [expectedSingletonSurface("diff"), expectedSingletonSurface("files"), expectedSingletonSurface("checkpoints")],
  };
}

function panelThreadModel(model: PanelReference, threadKey: string): PanelThreadModel {
  const existing = model.threads.get(threadKey);
  if (existing !== undefined) return existing;
  const created = defaultPanelThread();
  model.threads.set(threadKey, created);
  return created;
}

function mergePanelSurface(existing: RightPanelSurface, incoming: RightPanelSurface): RightPanelSurface {
  if (existing.kind === "file" && incoming.kind === "file") {
    return {
      ...existing,
      revealLine: incoming.revealLine,
      revealRequestId: Math.max(existing.revealRequestId, incoming.revealRequestId),
    };
  }
  return { ...existing, ...incoming } as RightPanelSurface;
}

function modelOpenPanelSurface(
  model: PanelReference,
  threadKey: string,
  surface: RightPanelSurface,
): void {
  const thread = panelThreadModel(model, threadKey);
  const index = thread.surfaces.findIndex((entry) => entry.id === surface.id);
  if (index < 0) thread.surfaces.push(surface);
  else thread.surfaces[index] = mergePanelSurface(thread.surfaces[index] as RightPanelSurface, surface);
  thread.activeSurfaceId = surface.id;
  thread.isOpen = true;
}

function modelClosePanelSurface(model: PanelReference, threadKey: string, surfaceId: string): boolean {
  const thread = panelThreadModel(model, threadKey);
  const index = thread.surfaces.findIndex((surface) => surface.id === surfaceId);
  const closing = thread.surfaces[index];
  if (closing === undefined) return false;
  thread.surfaces = thread.surfaces.filter((surface) => surface.id !== surfaceId);
  if (thread.activeSurfaceId === surfaceId) {
    thread.activeSurfaceId = thread.surfaces[Math.min(index, thread.surfaces.length - 1)]?.id ?? null;
  }
  model.clock += 1;
  model.closedTabs.push({ threadKey, surface: closing, closedAt: model.clock });
  if (model.closedTabs.length > 100) model.closedTabs.splice(0, model.closedTabs.length - 100);
  return true;
}

function modelReopenPanelSurface(model: PanelReference, threadKey: string): RightPanelSurface | null {
  const index = [...model.closedTabs.keys()].reverse().find((entryIndex) => {
    const entry = model.closedTabs[entryIndex];
    return entry?.threadKey === threadKey;
  });
  if (index === undefined) return null;
  const entry = model.closedTabs[index];
  if (entry === undefined) return null;
  model.closedTabs.splice(index, 1);
  modelOpenPanelSurface(model, entry.threadKey, entry.surface);
  return entry.surface;
}

function expectPanelStoreMatchesModel(
  store: RightPanelStore,
  model: PanelReference,
  threadKeys: readonly string[],
): void {
  for (const threadKey of threadKeys) {
    const actual = store.thread(threadKey);
    const expected = model.threads.get(threadKey) ?? defaultPanelThread();
    expect(actual.isOpen).toBe(expected.isOpen);
    expect(actual.mode).toBe(expected.mode);
    expect(actual.activeSurfaceId).toBe(expected.activeSurfaceId);
    expect(actual.surfaces).toEqual(expected.surfaces);
    expect(RIGHT_PANEL_DOCK_MODES).toContain(actual.mode);
    expect(
      actual.activeSurfaceId === null ||
        actual.surfaces.some((surface) => surface.id === actual.activeSurfaceId),
    ).toBe(true);
  }
  expect(store.snapshot().closedTabs).toEqual(model.closedTabs);
}

function expectUnchangedPanelThreads(
  before: ReadonlyMap<string, ThreadRightPanelState>,
  store: RightPanelStore,
  threadKeys: readonly string[],
  changedThreadKey: string | null,
): void {
  for (const threadKey of threadKeys) {
    if (threadKey === changedThreadKey) continue;
    const expected = before.get(threadKey);
    expect(expected).toBeDefined();
    if (expected !== undefined) expect(store.thread(threadKey)).toEqual(expected);
  }
}

const panelFilePaths = [
  "src/oracle.ts",
  "src/Đại chiến 3 phe.ts",
  "docs/日本語テスト.md",
  "very/long/path/that/keeps/going/through/many/nested/folders/file.tsx",
] as const;

interface PanelExecution {
  readonly changedThreadKey: string | null;
  readonly currentThreadKey?: string;
}

interface PanelOperationPlan {
  readonly label: string;
  readonly execute: (currentThreadKey: string) => PanelExecution;
}

function planPanelOperation(
  rng: OracleRng,
  store: RightPanelStore,
  model: PanelReference,
  threadKeys: readonly string[],
  currentThreadKey: string,
): PanelOperationPlan {
  const operation = arbPick(rng, [
    "open",
    "close",
    "reopen",
    "activate",
    "cycleDockMode",
    "switchThread",
  ] as const);

  if (operation === "open") {
    const surfaceKind = arbPick(rng, ["diff", "files", "file", "terminal", "pull-request", "issue"] as const);
    if (surfaceKind === "diff" || surfaceKind === "files") {
      return {
        label: `open(${surfaceKind})`,
        execute: (threadKey) => {
          const surface = expectedSingletonSurface(surfaceKind);
          store.open(threadKey, surfaceKind);
          modelOpenPanelSurface(model, threadKey, surface);
          return { changedThreadKey: threadKey };
        },
      };
    }
    if (surfaceKind === "file") {
      const path = arbPick(rng, panelFilePaths);
      const requestedLine = arbPick(rng, [undefined, null, 1, 7, 80] as const);
      const lineLabel = requestedLine === undefined ? "" : `:${requestedLine ?? "null"}`;
      return {
        label: `open(file:${path}${lineLabel})`,
        execute: (threadKey) => {
          const existing = (model.threads.get(threadKey) ?? defaultPanelThread()).surfaces.find(
            (surface): surface is Extract<RightPanelSurface, { kind: "file" }> =>
              surface.kind === "file" && surface.relativePath === path,
          );
          const revealLine = requestedLine === undefined ? existing?.revealLine ?? null : requestedLine;
          const revealRequestId = requestedLine === undefined || requestedLine === null
            ? existing?.revealRequestId ?? 0
            : (existing?.revealRequestId ?? 0) + 1;
          store.openFile(threadKey, path, requestedLine);
          modelOpenPanelSurface(model, threadKey, expectedFileSurface(path, revealLine, revealRequestId));
          return { changedThreadKey: threadKey };
        },
      };
    }
    if (surfaceKind === "terminal") {
      const terminalId = arbPick(rng, ["primary", "build", "test", "agent"] as const);
      return {
        label: `open(terminal:${terminalId})`,
        execute: (threadKey) => {
          store.openTerminal(threadKey, terminalId);
          modelOpenPanelSurface(model, threadKey, expectedTerminalSurface(terminalId));
          return { changedThreadKey: threadKey };
        },
      };
    }
    if (surfaceKind === "pull-request") {
      const number = arbInt(rng, 1, 120);
      const target = { key: `pr-${number}`, number, title: `Pull request ${number}` };
      return {
        label: `open(pull-request:${number})`,
        execute: (threadKey) => {
          store.openPullRequest(threadKey, target);
          modelOpenPanelSurface(model, threadKey, expectedPullRequestSurface(target));
          return { changedThreadKey: threadKey };
        },
      };
    }
    const number = arbInt(rng, 1, 120);
    const target = { key: `T3-${number}`, title: `Issue ${number}` };
    return {
      label: `open(issue:T3-${number})`,
      execute: (threadKey) => {
        store.openIssue(threadKey, target);
        modelOpenPanelSurface(model, threadKey, expectedIssueSurface(target));
        return { changedThreadKey: threadKey };
      },
    };
  }

  if (operation === "close" || operation === "activate") {
    const openSurfaces = (model.threads.get(currentThreadKey) ?? defaultPanelThread()).surfaces;
    const useExisting = openSurfaces.length > 0 && rng() < (operation === "close" ? 0.82 : 0.8);
    const surfaceId = useExisting
      ? arbPick(rng, openSurfaces).id
      : `missing:${arbInt(rng, 0, 30)}`;
    return {
      label: `${operation}(${surfaceId})`,
      execute: (threadKey) => {
        if (operation === "close") {
          const actual = store.closeSurface(threadKey, surfaceId);
          const expected = modelClosePanelSurface(model, threadKey, surfaceId);
          expect(actual).toBe(expected);
        } else {
          const actual = store.activateSurface(threadKey, surfaceId);
          const thread = panelThreadModel(model, threadKey);
          const expected = thread.surfaces.some((surface) => surface.id === surfaceId);
          if (expected) {
            thread.activeSurfaceId = surfaceId;
            thread.isOpen = true;
          }
          expect(actual).toBe(expected);
        }
        return { changedThreadKey: threadKey };
      },
    };
  }

  if (operation === "reopen") {
    return {
      label: "reopenLastClosed()",
      execute: (threadKey) => {
        const actual = store.reopenLastClosedTab(threadKey);
        const expected = modelReopenPanelSurface(model, threadKey);
        expect(actual).toEqual(expected);
        return { changedThreadKey: threadKey };
      },
    };
  }

  if (operation === "cycleDockMode") {
    return {
      label: "cycleDockMode()",
      execute: (threadKey) => {
        const actual = store.cycleMode(threadKey);
        const thread = panelThreadModel(model, threadKey);
        const index = RIGHT_PANEL_DOCK_MODES.indexOf(thread.mode);
        thread.mode = RIGHT_PANEL_DOCK_MODES[(index + 1) % RIGHT_PANEL_DOCK_MODES.length] ?? "inline";
        expect(actual).toBe(thread.mode);
        return { changedThreadKey: threadKey };
      },
    };
  }

  const targetThread = arbPick(rng, threadKeys);
  return {
    label: `switchThread(${targetThread})`,
    execute: () => ({ changedThreadKey: null, currentThreadKey: targetThread }),
  };
}

async function runRightPanelOracle(oracle: OracleStepContext): Promise<void> {
  const threadKeys = ["env-a:thread-a", "env-a:thread-b", "env-b:thread-c"] as const;
  let clock = 0;
  const store = createRightPanelStore({ now: () => ++clock });
  const model: PanelReference = { threads: new Map(), closedTabs: [], clock: 0 };
  let currentThread = threadKeys[0] as string;

  try {
    for (let stepIndex = 0; stepIndex < oracle.steps; stepIndex += 1) {
      if (stepIndex === 0) {
        await oracle.step("setup open(file:src/oracle.ts)", () => {
          const before: ReadonlyMap<string, ThreadRightPanelState> = new Map(
            threadKeys.map((key) => [key, store.thread(key)] as const),
          );
          store.openFile(currentThread, "src/oracle.ts");
          modelOpenPanelSurface(
            model,
            currentThread,
            expectedFileSurface("src/oracle.ts", null, 0),
          );
          expectPanelStoreMatchesModel(store, model, threadKeys);
          expectUnchangedPanelThreads(before, store, threadKeys, currentThread);
        });
        continue;
      }
      if (stepIndex === 1) {
        await oracle.step("setup close(file:src/oracle.ts)", () => {
          expect(store.closeSurface(currentThread, "file:src/oracle.ts")).toBe(true);
          expect(modelClosePanelSurface(model, currentThread, "file:src/oracle.ts")).toBe(true);
          expectPanelStoreMatchesModel(store, model, threadKeys);
        });
        continue;
      }
      if (stepIndex === 2) {
        await oracle.step("setup reopenLastClosed()", () => {
          const restored = store.reopenLastClosedTab(currentThread);
          expect(restored?.id).toBe("file:src/oracle.ts");
          expect(modelReopenPanelSurface(model, currentThread)?.id).toBe("file:src/oracle.ts");
          expect(store.activeSurface(currentThread)?.id).toBe("file:src/oracle.ts");
          expectPanelStoreMatchesModel(store, model, threadKeys);
        });
        continue;
      }

      const plan = planPanelOperation(oracle.rng, store, model, threadKeys, currentThread);
      const before: ReadonlyMap<string, ThreadRightPanelState> = new Map(
        threadKeys.map((key) => [key, store.thread(key)] as const),
      );
      await oracle.step(plan.label, () => {
        const execution = plan.execute(currentThread);
        if (execution.currentThreadKey !== undefined) currentThread = execution.currentThreadKey;
        expectPanelStoreMatchesModel(store, model, threadKeys);
        expectUnchangedPanelThreads(before, store, threadKeys, execution.changedThreadKey);
      });
    }
  } finally {
    store.dispose();
  }
}

function scopeKey(environmentId: string, projectId: string): string {
  return `${environmentId}:${projectId}`;
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function normalizeNullable(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

interface DraftReference {
  readonly sessions: Map<string, DraftThreadSession>;
  readonly scope: Map<string, string>;
  readonly promotions: Map<string, DraftThreadPromotionInput>;
  nextDraft: number;
  nextThread: number;
}

function patchDraftModel(
  session: DraftThreadSession,
  patch: DraftThreadConfigureInput,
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
    updatedAt: session.updatedAt,
  };
}

function configureDraftModel(
  model: DraftReference,
  draftId: string,
  patch: DraftThreadConfigureInput,
): DraftThreadSession | null {
  const existing = model.sessions.get(draftId);
  if (existing === undefined) return null;
  const next = patchDraftModel(existing, patch);
  if (model.scope.get(existing.logicalProjectKey) === draftId) {
    model.scope.delete(existing.logicalProjectKey);
  }
  model.scope.set(next.logicalProjectKey, draftId);
  model.sessions.set(draftId, next);
  return next;
}

function openDraftModel(model: DraftReference, input: DraftThreadContextInput): DraftThreadSession {
  const projectId = ProjectId.make(String(input.projectId));
  const environmentId = EnvironmentId.make(String(input.environmentId));
  const key = scopeKey(environmentId, projectId);
  const existingId = model.scope.get(key);
  const existing = existingId === undefined ? undefined : model.sessions.get(existingId);
  if (existing !== undefined && existing.initialPrompt.trim().length === 0) {
    const reused = patchDraftModel(existing, input);
    model.sessions.set(reused.draftId, reused);
    return reused;
  }
  const branch = normalizeNullable(input.branch) ?? null;
  const worktreePath = normalizeNullable(input.worktreePath) ?? null;
  const envMode = input.envMode ?? (worktreePath === null ? "local" : "worktree");
  const timestamp = "2026-12-05T12:00:00.000Z";
  const draftId = `draft-${model.nextDraft++}`;
  const session: DraftThreadSession = {
    draftId,
    threadId: ThreadId.make(`thread-${model.nextThread++}`),
    projectId,
    environmentId,
    logicalProjectKey: key,
    branch,
    worktreePath,
    envMode,
    startFromOrigin: input.startFromOrigin ?? false,
    ...(input.modelSelection === undefined ? {} : { modelSelection: input.modelSelection }),
    runtimeMode: input.runtimeMode ?? "approval-required",
    interactionMode: input.interactionMode ?? "default",
    initialPrompt: input.initialPrompt ?? "",
    createdAt: timestamp,
    updatedAt: timestamp,
    status: "active",
  };
  model.sessions.set(draftId, session);
  model.scope.set(key, draftId);
  return session;
}

function discardDraftModel(model: DraftReference, draftId: string): void {
  const existing = model.sessions.get(draftId);
  if (existing === undefined) return;
  model.sessions.delete(draftId);
  if (model.scope.get(existing.logicalProjectKey) === draftId) {
    model.scope.delete(existing.logicalProjectKey);
  }
}

function draftCreationInputModel(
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

function sortedDraftSessions(sessions: Iterable<DraftThreadSession>): DraftThreadSession[] {
  return [...sessions].sort((left, right) => left.draftId.localeCompare(right.draftId));
}

function expectDraftConfigurationResult(
  outcome: { readonly tag: "success"; readonly value: DraftThreadSession } | { readonly tag: "failure"; readonly error: unknown },
  expected: DraftThreadSession | null,
): void {
  expect(outcome.tag).toBe("success");
  expect(expected).not.toBeNull();
  if (outcome.tag === "success" && expected !== null) expect(outcome.value).toEqual(expected);
}

function expectDraftStoreMatchesModel(
  registry: AtomRegistry.AtomRegistry,
  store: ReturnType<typeof createDraftThreadStore>,
  model: DraftReference,
): void {
  expect(sortedDraftSessions(registry.get(store.sessionsAtom))).toEqual(
    sortedDraftSessions(model.sessions.values()),
  );
  const promotions = registry.get(store.promotionsAtom);
  expect(Object.keys(promotions).sort()).toEqual([...model.promotions.keys()].sort());
  for (const [draftId, promotion] of model.promotions) {
    expect(promotions[draftId]).toEqual(promotion);
  }
}

const draftProjects = ["p1", "p2", "p3"] as const;
const draftEnvironments = ["env-a", "env-b"] as const;
const runtimeModes: readonly RuntimeMode[] = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const interactionModes: readonly ProviderInteractionMode[] = ["default", "plan"];

function randomModelSelection(rng: OracleRng): ModelSelection {
  return {
    instanceId: ProviderInstanceId.make(arbPick(rng, ["claude", "codex", "luna"] as const)),
    model: arbPick(rng, ["opus", "gpt-5.4", "sonnet"] as const),
  };
}

function randomDraftId(model: DraftReference, rng: OracleRng): string | null {
  const ids = [...model.sessions.keys()];
  return ids.length === 0 ? null : arbPick(rng, ids);
}

function randomDraftOpenInput(rng: OracleRng): DraftThreadContextInput {
  const worktree = arbBool(rng);
  return {
    projectId: arbPick(rng, draftProjects),
    environmentId: arbPick(rng, draftEnvironments),
    ...(arbBool(rng) ? { branch: arbPick(rng, ["main", "feature/oracle", "đại-chiến", null] as const) } : {}),
    ...(worktree ? { worktreePath: `/worktrees/oracle-${arbInt(rng, 1, 20)}` } : {}),
    ...(worktree && arbBool(rng) ? { envMode: "worktree" as const } : {}),
    ...(arbBool(rng) ? { startFromOrigin: arbBool(rng) } : {}),
    ...(arbBool(rng)
      ? {
          modelSelection: randomModelSelection(rng),
        }
      : {}),
    ...(arbBool(rng) ? { runtimeMode: arbPick(rng, runtimeModes) } : {}),
    ...(arbBool(rng) ? { interactionMode: arbPick(rng, interactionModes) } : {}),
    ...(rng() < 0.25 ? { initialPrompt: arbMultilingualText(rng) } : {}),
  };
}

async function runDraftLifecycleOracle(oracle: OracleStepContext): Promise<void> {
  const registry = AtomRegistry.make();
  let nextDraft = 1;
  let nextThread = 1;
  const store = createDraftThreadStore(registry, {
    now: () => new Date("2026-12-05T12:00:00.000Z"),
    makeDraftId: () => `draft-${nextDraft++}`,
    makeThreadId: () => ThreadId.make(`thread-${nextThread++}`),
    defaultRuntimeMode: "approval-required",
  });
  const model: DraftReference = {
    sessions: new Map(),
    scope: new Map(),
    promotions: new Map(),
    nextDraft: 1,
    nextThread: 1,
  };
  const createCalls: DraftThreadPromotionInput[] = [];

  try {
    for (let stepIndex = 0; stepIndex < oracle.steps; stepIndex += 1) {
      const chosenOperation = stepIndex === 0
        ? "openNewDraft"
        : stepIndex === 1
          ? "setup empty-promote then editPrompt"
          : stepIndex === 2
            ? "promote concurrent setup"
            : arbPick(oracle.rng, [
                "openNewDraft",
                "updateProject",
                "updateBranch",
                "updateWorktreeMode",
                "updateModel",
                "updateModes",
                "editPrompt",
                "promote succeed",
                "promote fail",
                "discard",
              ] as const);
      const operation = model.sessions.size === 0 && stepIndex > 2 ? "openNewDraft" : chosenOperation;
      await oracle.step(operation, async () => {
        const callsBefore = createCalls.length;
        if (operation === "setup empty-promote then editPrompt") {
          const draftId = [...model.sessions.keys()][0];
          expect(draftId).toBeDefined();
          if (draftId !== undefined) {
            const draft = model.sessions.get(draftId);
            expect(draft).toBeDefined();
            const emptyPromotion = await effectOutcome(
              store.promoteDraftToThread(draftId, "", (input) => {
                createCalls.push(input);
                return Effect.succeed(input);
              }),
            );
            expect(emptyPromotion.tag).toBe("failure");
            expect(emptyPromotion.tag === "failure" ? emptyPromotion.error : null).toBeInstanceOf(
              EmptyDraftThreadPromptError,
            );
            expect(createCalls).toHaveLength(callsBefore);
            if (draft !== undefined) expect(registry.get(store.draftAtom(draftId))).toEqual(draft);

            const prompt = "concurrent promotion probe";
            const outcome = await effectOutcome(store.setDraftPrompt(draftId, prompt));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, { initialPrompt: prompt }));
          }
        } else if (operation === "promote concurrent setup") {
          const draftId = [...model.sessions.keys()][0];
          expect(draftId).toBeDefined();
          if (draftId !== undefined) {
            const draft = model.sessions.get(draftId);
            expect(draft).toBeDefined();
            if (draft !== undefined) {
              const prompt = "concurrent promotion probe";
              const expectedInput = draftCreationInputModel(draft, prompt);
              let resolveCreationReached!: () => void;
              let releaseCreation!: () => void;
              const creationReached = new Promise<void>((resolve) => {
                resolveCreationReached = resolve;
              });
              const creationGate = new Promise<void>((resolve) => {
                releaseCreation = resolve;
              });
              const firstPromise = Effect.runPromise(
                store.promoteDraftToThread(draftId, prompt, (input) => {
                  createCalls.push(input);
                  resolveCreationReached();
                  return Effect.promise(() => creationGate.then(() => input));
                }),
              );
              await creationReached;
              try {
                const second = await effectOutcome(
                  store.promoteDraftToThread(draftId, prompt, (input) => {
                    createCalls.push(input);
                    return Effect.succeed(input);
                  }),
                );
                expect(second.tag).toBe("failure");
                expect(second.tag === "failure" ? second.error : null).toBeInstanceOf(
                  DraftThreadAlreadyPromotingError,
                );
                expect(createCalls).toHaveLength(callsBefore + 1);
              } finally {
                releaseCreation();
              }
              const firstValue = await firstPromise;
              expect(firstValue).toEqual(expectedInput);
              expect(createCalls).toHaveLength(callsBefore + 1);
              expect(createCalls[callsBefore]).toEqual(expectedInput);
              model.promotions.set(draftId, expectedInput);
              discardDraftModel(model, draftId);
            }
          }
        } else if (operation === "openNewDraft") {
          const input = randomDraftOpenInput(oracle.rng);
          const outcome = await effectOutcome(store.openDraft(input));
          expect(outcome.tag).toBe("success");
          if (outcome.tag === "success") {
            const expected = openDraftModel(model, input);
            expect(outcome.value).toEqual(expected);
          }
        } else if (operation === "updateProject") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const patch = {
              projectId: arbPick(oracle.rng, draftProjects),
              environmentId: arbPick(oracle.rng, draftEnvironments),
            };
            const outcome = await effectOutcome(store.configureDraft(draftId, patch));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, patch));
          }
        } else if (operation === "updateBranch") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const branch = arbPick(oracle.rng, ["main", "feature/oracle", "  ", null] as const);
            const outcome = await effectOutcome(store.configureDraft(draftId, { branch }));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, { branch }));
          }
        } else if (operation === "updateWorktreeMode") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const patch: DraftThreadConfigureInput = arbBool(oracle.rng)
              ? {
                  worktreePath: `/worktrees/mode-${arbInt(oracle.rng, 1, 30)}`,
                  envMode: "worktree",
                }
              : { worktreePath: null, envMode: "local" };
            const outcome = await effectOutcome(store.configureDraft(draftId, patch));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, patch));
          }
        } else if (operation === "updateModel") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const patch = {
              modelSelection: randomModelSelection(oracle.rng),
            };
            const outcome = await effectOutcome(store.configureDraft(draftId, patch));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, patch));
          }
        } else if (operation === "updateModes") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const patch = {
              runtimeMode: arbPick(oracle.rng, runtimeModes),
              interactionMode: arbPick(oracle.rng, interactionModes),
            };
            const outcome = await effectOutcome(store.configureDraft(draftId, patch));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, patch));
          }
        } else if (operation === "editPrompt") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const prompt = rngPrompt(oracle.rng);
            const outcome = await effectOutcome(store.setDraftPrompt(draftId, prompt));
            expectDraftConfigurationResult(outcome, configureDraftModel(model, draftId, { initialPrompt: prompt }));
          }
        } else if (operation === "discard") {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const outcome = await effectOutcome(store.discardDraft(draftId));
            expect(outcome.tag).toBe("success");
            discardDraftModel(model, draftId);
          }
        } else {
          const draftId = randomDraftId(model, oracle.rng);
          if (draftId !== null) {
            const draft = model.sessions.get(draftId);
            expect(draft).not.toBeUndefined();
            if (draft !== undefined) {
              const prompt = oracle.rng() < 0.3 ? "" : oracle.rng() < 0.5 ? draft.initialPrompt : `promote ${arbMultilingualText(oracle.rng)}`;
              const shouldFail = operation === "promote fail";
              const expectedInput = draftCreationInputModel(draft, prompt);
              const first = await effectOutcome(
                store.promoteDraftToThread(draftId, prompt, (input) => {
                  createCalls.push(input);
                  return shouldFail ? Effect.fail("offline") : Effect.succeed(input);
                }),
              );
              if (prompt.trim().length === 0) {
                expect(first.tag).toBe("failure");
                expect(first.tag === "failure" ? first.error : null).toBeInstanceOf(EmptyDraftThreadPromptError);
                expect(createCalls).toHaveLength(callsBefore);
                expect(registry.get(store.draftAtom(draftId))).toEqual(draft);
              } else if (shouldFail) {
                expect(first.tag).toBe("failure");
                expect(first.tag === "failure" ? first.error : null).toBe("offline");
                expect(createCalls).toHaveLength(callsBefore + 1);
                expect(createCalls[callsBefore]).toEqual(expectedInput);
                expect(registry.get(store.draftAtom(draftId))).toEqual(draft);

                const retry = await effectOutcome(
                  store.promoteDraftToThread(draftId, prompt, (input) => {
                    createCalls.push(input);
                    return Effect.succeed(input);
                  }),
                );
                expect(retry.tag).toBe("success");
                expect(createCalls).toHaveLength(callsBefore + 2);
                expect(createCalls[callsBefore + 1]).toEqual(expectedInput);
                model.promotions.set(draftId, expectedInput);
                discardDraftModel(model, draftId);
              } else {
                expect(first.tag).toBe("success");
                expect(createCalls).toHaveLength(callsBefore + 1);
                expect(createCalls[callsBefore]).toEqual(expectedInput);
                model.promotions.set(draftId, expectedInput);
                discardDraftModel(model, draftId);
              }
            }
          }
        }
        if (!operation.startsWith("promote")) {
          expect(createCalls).toHaveLength(callsBefore);
        }
        if (stepIndex === 0) expect(createCalls).toHaveLength(0);
        expectDraftStoreMatchesModel(registry, store, model);
      });
    }
  } finally {
    registry.dispose();
  }
}

function rngPrompt(rng: OracleRng): string {
  const roll = rng();
  if (roll < 0.2) return "";
  if (roll < 0.3) return "   ";
  return arbMultilingualText(rng);
}

function keyFor(keystroke: "Enter" | "Shift+Enter" | "Ctrl/Cmd+Enter" | "Alt+Enter") {
  return {
    ctrl: keystroke === "Ctrl/Cmd+Enter",
    shift: keystroke === "Shift+Enter",
    alt: keystroke === "Alt+Enter",
  };
}

function runComposerTruthTable(): number {
  const sendShortcuts: readonly ComposerSendShortcut[] = ["enter", "mod-enter", "mod-enter-multiline"];
  const followUpBehaviors = ["steer", "queue"] as const;
  const keystrokes = ["Enter", "Shift+Enter", "Ctrl/Cmd+Enter", "Alt+Enter"] as const;
  const record: ComposerContextRecord = {
    version: 1,
    kind: "mention",
    contextId: ComposerContextId.make("mention-oracle"),
    label: "src/oracle.ts",
    path: "src/oracle.ts",
  };
  const attachment: ChatAttachment = {
    type: "file",
    id: "attachment-oracle",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
  };
  let combinations = 0;

  for (const sendShortcut of sendShortcuts) {
    for (const followUpBehavior of followUpBehaviors) {
      for (const isRunning of [true, false] as const) {
        for (const isCompacting of [true, false] as const) {
          for (const hasMultilineDraft of [true, false] as const) {
            for (const alternateModifier of [false, true] as const) {
              for (const keystroke of keystrokes) {
                combinations += 1;
                const prompt = hasMultilineDraft ? "first line\nsecond line" : "single line";
                const key = keyFor(keystroke);
                const compaction = {
                  compactCommandIsActive: isCompacting,
                  compactionRunning: false,
                  steersDuringCompaction: false,
                };
                const resolution = resolveComposerSubmission({
      fork: false,
                  prompt,
                  sendShortcut,
                  key,
                  running: isRunning,
                  alternateModifier,
                  activeTurnDefault: followUpBehavior,
                  compaction,
                });

                const expectedRequiresModifier =
                  sendShortcut === "mod-enter" ||
                  (sendShortcut === "mod-enter-multiline" && hasMultilineDraft);
                const expectedBlocked = isCompacting;
                const expectNewline = key.shift || key.alt || (expectedRequiresModifier && !key.ctrl);
                const expectedDispatch = !isRunning
                  ? "auto"
                  : expectedBlocked
                    ? "queue"
                    : alternateModifier
                      ? followUpBehavior === "steer"
                        ? "queue"
                        : "steer"
                      : followUpBehavior;

                expect(resolution.requiresModifier).toBe(expectedRequiresModifier);
                expect(resolution.requiresModifier).toBe(composerRequiresModifier(sendShortcut, prompt));
                expect(resolution.blockedByCompaction).toBe(expectedBlocked);
                expect(resolution.action).toBe(expectNewline ? "newline" : "submit");
                if (expectNewline) {
                  expect(resolution.dispatchMode).toBeNull();
                  expect(resolution.submissionIntent).toBeNull();
                } else {
                  expect(resolution.dispatchMode).toBe(expectedDispatch);
                  expect(resolution.submissionIntent).toBe(alternateModifier ? "alternate" : "foreground");
                }

                const payload = buildComposerSubmissionPayload({
                  text: "look [src/oracle.ts](t3-context://v1/mention/mention-oracle)",
                  pendingContextReferences: [record],
                  attachments: [attachment],
                  resolution,
                });
                expect(payload.text).toBe("look [src/oracle.ts](t3-context://v1/mention/mention-oracle)");
                expect(payload.context).toEqual({ version: 1, records: [record] });
                expect(payload.attachments).toEqual([attachment]);
                expect(payload.dispatchMode).toBe(resolution.dispatchMode);
                expect(payload.providerText).toContain("<t3_context ");
              }
            }
          }
        }
      }
    }
  }

  const compactionCases = [
    {
      input: {
        compactCommandIsActive: true,
        compactionRunning: false,
        steersDuringCompaction: true,
        run: undefined,
        messages: [],
      },
      expected: true,
    },
    {
      input: {
        compactCommandIsActive: false,
        compactionRunning: false,
        steersDuringCompaction: false,
        run: undefined,
        messages: [],
      },
      expected: false,
    },
    {
      input: {
        compactCommandIsActive: false,
        compactionRunning: true,
        steersDuringCompaction: false,
        run: undefined,
        messages: [],
      },
      expected: true,
    },
    {
      input: {
        compactCommandIsActive: false,
        compactionRunning: true,
        steersDuringCompaction: true,
        run: undefined,
        messages: [],
      },
      expected: false,
    },
    {
      input: {
        compactCommandIsActive: false,
        compactionRunning: true,
        steersDuringCompaction: true,
        run: { userMessageId: "compact-message" },
        messages: [{ id: "compact-message", text: "/compact", attachments: [] }],
      },
      expected: true,
    },
  ] as const;
  for (const compactionCase of compactionCases) {
    expect(
      T3State.ComposerDispatchState.compactionBlocksSteering(compactionCase.input),
      JSON.stringify(compactionCase.input),
    ).toBe(compactionCase.expected);
  }

  return combinations;
}

interface ProjectRow {
  readonly environmentId: string;
  readonly projectId: string;
  readonly title: string;
}

function projectRows(): readonly ProjectRow[] {
  return [
    { environmentId: "env-a", projectId: "p1", title: "one" },
    { environmentId: "env-a", projectId: "p2", title: "two" },
    { environmentId: "env-b", projectId: "p1", title: "three" },
    { environmentId: "env-b", projectId: "p3", title: "four" },
  ];
}

async function runThreadOperationsOracle(oracle: OracleStepContext): Promise<void> {
  const registry = AtomRegistry.make();
  const model = new Set<string>();
  const rows = projectRows();
  const validKeys = rows.map((row) => makeScopedProjectKey(row));
  const invalidKeys = ["", ":missing", "missing:", "no-separator"] as const;
  let executions = 0;

  try {
    await effectOutcome(clearProjectScope(registry));
    for (let stepIndex = 0; stepIndex < oracle.steps; stepIndex += 1) {
      const operation = arbPick(oracle.rng, [
        "toggleProjectScope",
        "clearProjectScope",
        "filterProjectsByScope",
        "delete",
        "archive",
        "unpin",
      ] as const);
      await oracle.step(operation, async () => {
        if (operation === "toggleProjectScope") {
          const useValid = oracle.rng() < 0.86;
          const key = useValid ? arbPick(oracle.rng, validKeys) : arbPick(oracle.rng, invalidKeys);
          const outcome = await effectOutcome(toggleProjectScope(registry, key));
          if (useValid) {
            expect(outcome.tag).toBe("success");
            if (!model.delete(key)) model.add(key);
          } else {
            expect(outcome.tag).toBe("failure");
            expect(outcome.tag === "failure" ? outcome.error : null).toBeInstanceOf(InvalidProjectScopeKeyError);
          }
        } else if (operation === "clearProjectScope") {
          const outcome = await effectOutcome(clearProjectScope(registry));
          expect(outcome.tag).toBe("success");
          model.clear();
        } else if (operation === "filterProjectsByScope") {
          const scoped = registry.get(activeProjectScopeAtom);
          const actual = filterProjectsByScope(rows, scoped);
          const expected = rows.filter((row) => {
            const key = makeScopedProjectKey(row);
            return model.size === 0 || model.has(key);
          });
          expect(actual).toEqual(expected);
        } else {
          const threadOperation = operation as ConfirmationGatedThreadOperation;
          const confirmSetting = oracle.rng() < 0.65;
          const settings = {
            confirmThreadDelete: threadOperation === "delete" ? confirmSetting : oracle.rng() < 0.5,
            confirmThreadArchive: threadOperation === "archive" ? confirmSetting : oracle.rng() < 0.5,
            confirmThreadUnpin: threadOperation === "unpin" ? confirmSetting : oracle.rng() < 0.5,
          };
          const approved = oracle.rng() < 0.5;
          const includeConfirmation = oracle.rng() < 0.85;
          const executionsBefore = executions;
          const threadId = `thread-${arbInt(oracle.rng, 1, 20)}`;
          const title = arbMultilingualText(oracle.rng);
          let confirmationRequests = 0;
          let confirmationRequest: unknown = null;
          const outcome = await effectOutcome(
            runConfirmationGatedThreadOperation({
              operation: threadOperation,
              threadId,
              title,
              settings,
              ...(includeConfirmation
                ? {
                    confirm: (request) => {
                      confirmationRequests += 1;
                      confirmationRequest = request;
                      return Effect.succeed(approved);
                    },
                  }
                : {}),
              run: () =>
                Effect.sync(() => {
                  executions += 1;
                  return executions;
                }),
            }),
          );
          const required =
            threadOperation === "delete"
              ? settings.confirmThreadDelete
              : threadOperation === "archive"
                ? settings.confirmThreadArchive
                : settings.confirmThreadUnpin;
          if (!required) {
            expect(outcome.tag).toBe("success");
            expect(outcome.tag === "success" ? outcome.value : null).toEqual({
              _tag: "completed",
              value: executionsBefore + 1,
            });
            expect(confirmationRequests).toBe(0);
            expect(executions).toBe(executionsBefore + 1);
          } else if (!includeConfirmation) {
            expect(outcome.tag).toBe("failure");
            expect(outcome.tag === "failure" ? outcome.error : null).toBeInstanceOf(
              ThreadOperationConfirmationRequiredError,
            );
            expect(executions).toBe(executionsBefore);
          } else if (!approved) {
            expect(outcome.tag).toBe("success");
            expect(outcome.tag === "success" ? outcome.value : null).toEqual({ _tag: "cancelled" });
            expect(confirmationRequests).toBe(1);
            expect(executions).toBe(executionsBefore);
          } else {
            expect(outcome.tag).toBe("success");
            expect(outcome.tag === "success" ? outcome.value : null).toEqual({
              _tag: "completed",
              value: executionsBefore + 1,
            });
            expect(confirmationRequests).toBe(1);
            expect(executions).toBe(executionsBefore + 1);
          }
          if (required && includeConfirmation) {
            expect(confirmationRequest).toMatchObject({
              operation: threadOperation,
              threadId,
              title,
              destructive: threadOperation === "delete",
            });
            expect(confirmationRequest).toMatchObject({
              message: expect.stringContaining(title),
            });
          }
        }
        expect([...registry.get(scopedProjectKeysAtom)].sort()).toEqual([...model].sort());
        const active = registry.get(activeProjectScopeAtom);
        if (model.size === 0) expect(active).toBeNull();
        else expect([...(active ?? [])].sort()).toEqual([...model].sort());
      });
    }
  } finally {
    await effectOutcome(clearProjectScope(registry));
    registry.dispose();
  }
}

describe("model-based state machine oracles", () => {
  test("Law 2.1 — right panel dock stack matches an independent per-thread reference model", async () => {
    await runOracle("right-panel-dock-stack", { seeds: 25, steps: 44 }, runRightPanelOracle);
  });

  test("Law 2.2 — draft-first thread lifecycle never creates early and restores failed promotions exactly", async () => {
    await runOracle("draft-first-thread-lifecycle", { seeds: 25, steps: 44 }, runDraftLifecycleOracle);
  });

  test("Law 2.3 — composer dispatch truth table exactly matches upstream for every combination", () => {
    const combinations = runComposerTruthTable();
    expect(combinations).toBe(384);
  });

  test("Law 2.4 — thread project scope and confirmation-gated operations match their reference model", async () => {
    await runOracle("thread-operations-project-scope", { seeds: 25, steps: 44 }, runThreadOperationsOracle);
  });
});
