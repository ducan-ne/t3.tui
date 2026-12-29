import { Atom, AtomRegistry } from "effect/reactivity";

export const RIGHT_PANEL_DOCK_MODES = ["inline", "sheet", "maximized"] as const;
export type RightPanelDockMode = (typeof RIGHT_PANEL_DOCK_MODES)[number];

export type RightPanelSurfaceKind =
  | "diff"
  | "files"
  | "checkpoints"
  | "file"
  | "terminal"
  | "pull-request"
  | "issue"
  | "thread"
  | "workflow-run";

export type RightPanelSurface =
  | { readonly id: "diff"; readonly kind: "diff" }
  | { readonly id: "files"; readonly kind: "files"; readonly folderTrail?: string }
  | { readonly id: "checkpoints"; readonly kind: "checkpoints" }
  | {
      readonly id: `file:${string}`;
      readonly kind: "file";
      readonly relativePath: string;
      readonly revealLine: number | null;
      readonly revealRequestId: number;
      readonly folderTrail?: string;
    }
  | {
      readonly id: `terminal:${string}`;
      readonly kind: "terminal";
      readonly terminalId: string;
    }
  | {
      readonly id: `pull-request:${string}`;
      readonly kind: "pull-request";
      readonly key: string;
      readonly environmentId?: string;
      readonly projectId?: string;
      readonly repository?: string;
      readonly number?: number;
      readonly title?: string;
      readonly url?: string;
    }
  | {
      readonly id: `issue:${string}`;
      readonly kind: "issue";
      readonly key: string;
      readonly environmentId?: string;
      readonly projectId?: string;
      readonly tracker?: string;
      readonly scope?: string;
      readonly title?: string;
      readonly url?: string;
    }
  | {
      readonly id: `thread:${string}`;
      readonly kind: "thread";
      readonly threadId: string;
      readonly title?: string;
    }
  | {
      readonly id: `workflow-run:${string}`;
      readonly kind: "workflow-run";
      readonly environmentId?: string;
      readonly runId: string;
      readonly title: string;
      readonly threadId?: string;
    };

export interface ThreadRightPanelState {
  readonly isOpen: boolean;
  readonly mode: RightPanelDockMode;
  readonly activeSurfaceId: string | null;
  readonly surfaces: readonly RightPanelSurface[];
  readonly focusCheckpointRunId?: string;
  /** Increments on every focus request so consumers can track consumption without writing back. */
  readonly focusCheckpointRequestId?: number;
}

export interface ClosedRightPanelTab {
  readonly threadKey: string;
  readonly surface: RightPanelSurface;
  readonly closedAt: number;
}

/** The diff scope buttons; "turn" follows the newest turn. */
export type DiffScope = "unstaged" | "branch" | "turn";

export interface RightPanelStoreSnapshot {
  readonly diffScopeByThread: Readonly<Record<string, DiffScope>>;
  /** The scope picked last: threads without their own pick open on it. */
  readonly diffDefaultScope: DiffScope;
  readonly byThreadKey: Readonly<Record<string, ThreadRightPanelState>>;
  readonly closedTabs: readonly ClosedRightPanelTab[];
  readonly revision: number;
}

export interface PullRequestSurfaceTarget {
  readonly key?: string;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly repository?: string;
  readonly number?: number;
  readonly title?: string;
  readonly url?: string;
}

export interface IssueSurfaceTarget {
  readonly key: string;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly tracker?: string;
  readonly scope?: string;
  readonly title?: string;
  readonly url?: string;
}

export interface WorkflowRunSurfaceTarget {
  readonly runId: string;
  readonly title?: string;
  readonly environmentId?: string;
  readonly threadId?: string;
}

const DEFAULT_SURFACES: readonly RightPanelSurface[] = [
  { id: "diff", kind: "diff" },
  { id: "files", kind: "files" },
  { id: "checkpoints", kind: "checkpoints" },
];

export function createDefaultThreadRightPanelState(): ThreadRightPanelState {
  return {
    isOpen: true,
    mode: "inline",
    activeSurfaceId: "diff",
    surfaces: DEFAULT_SURFACES,
  };
}

const EMPTY_SNAPSHOT: RightPanelStoreSnapshot = {
  diffScopeByThread: {},
  diffDefaultScope: "branch",
  byThreadKey: {},
  closedTabs: [],
  revision: 0,
};

function optional<T extends object>(object: T): T {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T;
}

export function fileSurface(relativePath: string, revealLine: number | null = null, revealRequestId = 0): Extract<RightPanelSurface, { kind: "file" }> {
  return {
    id: `file:${relativePath}`,
    kind: "file",
    relativePath,
    revealLine,
    revealRequestId,
  };
}

export function terminalSurface(terminalId = "primary"): Extract<RightPanelSurface, { kind: "terminal" }> {
  return { id: `terminal:${terminalId}`, kind: "terminal", terminalId };
}

export function pullRequestSurfaceId(target: PullRequestSurfaceTarget): `pull-request:${string}` {
  const key = target.key ?? [target.projectId, target.repository, target.number]
    .filter((part) => part !== undefined && part !== "")
    .join(":");
  return `pull-request:${key || "unassigned"}`;
}

export function pullRequestSurface(target: PullRequestSurfaceTarget): Extract<RightPanelSurface, { kind: "pull-request" }> {
  const key = pullRequestSurfaceId(target).slice("pull-request:".length);
  return optional({
    id: pullRequestSurfaceId(target),
    kind: "pull-request",
    key,
    environmentId: target.environmentId,
    projectId: target.projectId,
    repository: target.repository,
    number: target.number,
    title: target.title,
    url: target.url,
  }) as Extract<RightPanelSurface, { kind: "pull-request" }>;
}

export function issueSurface(target: IssueSurfaceTarget): Extract<RightPanelSurface, { kind: "issue" }> {
  return optional({
    id: `issue:${target.key}`,
    kind: "issue",
    key: target.key,
    environmentId: target.environmentId,
    projectId: target.projectId,
    tracker: target.tracker,
    scope: target.scope,
    title: target.title,
    url: target.url,
  }) as Extract<RightPanelSurface, { kind: "issue" }>;
}

export function threadSurface(threadId: string, title?: string): Extract<RightPanelSurface, { kind: "thread" }> {
  return optional({
    id: `thread:${threadId}`,
    kind: "thread",
    threadId,
    title,
  }) as Extract<RightPanelSurface, { kind: "thread" }>;
}

export function workflowRunSurface(target: WorkflowRunSurfaceTarget): Extract<RightPanelSurface, { kind: "workflow-run" }> {
  return optional({
    id: `workflow-run:${target.runId}`,
    kind: "workflow-run",
    environmentId: target.environmentId,
    runId: target.runId,
    title: target.title ?? target.runId,
    threadId: target.threadId,
  }) as Extract<RightPanelSurface, { kind: "workflow-run" }>;
}

export function singletonSurface(kind: "diff" | "files" | "checkpoints"): RightPanelSurface {
  return { id: kind, kind } as RightPanelSurface;
}

export function selectThreadRightPanelState(
  snapshot: RightPanelStoreSnapshot,
  threadKey: string,
): ThreadRightPanelState {
  return snapshot.byThreadKey[threadKey] ?? createDefaultThreadRightPanelState();
}

export function selectActiveRightPanelSurface(
  snapshot: RightPanelStoreSnapshot,
  threadKey: string,
): RightPanelSurface | null {
  const thread = selectThreadRightPanelState(snapshot, threadKey);
  return thread.surfaces.find((surface) => surface.id === thread.activeSurfaceId) ?? thread.surfaces[0] ?? null;
}

export function isRightPanelSurfaceClosable(_surface: RightPanelSurface): boolean {
  return true;
}

export function rightPanelSurfaceTitle(surface: RightPanelSurface): string {
  switch (surface.kind) {
    case "diff": return "Diff";
    case "files": return "Files";
    case "checkpoints": return "Turns";
    case "file": {
      const at = Math.max(surface.relativePath.lastIndexOf("/"), surface.relativePath.lastIndexOf("\\"));
      return surface.relativePath.slice(at + 1) || surface.relativePath;
    }
    case "terminal": return surface.terminalId === "primary" ? "Terminal" : `Terminal ${surface.terminalId}`;
    case "pull-request": return surface.number === undefined ? (surface.title ?? "Pull Request") : `#${surface.number}`;
    case "issue": return /^\d+$/.test(surface.key) ? `#${surface.key}` : surface.key;
    case "thread": return "Thread";
    case "workflow-run": return "Workflow";
  }
}

export interface RightPanelStore {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly stateAtom: Atom.Writable<RightPanelStoreSnapshot, RightPanelStoreSnapshot>;
  readonly threadStateAtom: (threadKey: string) => Atom.Atom<ThreadRightPanelState>;
  readonly activeSurfaceAtom: (threadKey: string) => Atom.Atom<RightPanelSurface | null>;
  snapshot(): RightPanelStoreSnapshot;
  thread(threadKey: string): ThreadRightPanelState;
  surfaces(threadKey: string): readonly RightPanelSurface[];
  activeSurface(threadKey: string): RightPanelSurface | null;
  subscribe(listener: () => void): () => void;
  ensureThread(threadKey: string): ThreadRightPanelState;
  openSurface(threadKey: string, surface: RightPanelSurface, activate?: boolean): RightPanelSurface;
  open(threadKey: string, kind: "diff" | "files" | "checkpoints", activate?: boolean): RightPanelSurface;
  openCheckpoints(threadKey: string, focusCheckpointRunId?: string, activate?: boolean): RightPanelSurface;
  setCheckpointFocus(threadKey: string, runId?: string): void;
  openFile(threadKey: string, relativePath: string, line?: number | null): Extract<RightPanelSurface, { kind: "file" }>;
  openTerminal(threadKey: string, terminalId?: string): Extract<RightPanelSurface, { kind: "terminal" }>;
  openPullRequest(threadKey: string, target: PullRequestSurfaceTarget): Extract<RightPanelSurface, { kind: "pull-request" }>;
  openIssue(threadKey: string, target: IssueSurfaceTarget): Extract<RightPanelSurface, { kind: "issue" }>;
  openThread(threadKey: string, threadId: string, title?: string): Extract<RightPanelSurface, { kind: "thread" }>;
  openWorkflowRun(threadKey: string, target: WorkflowRunSurfaceTarget): Extract<RightPanelSurface, { kind: "workflow-run" }>;
  activateSurface(threadKey: string, surfaceId: string): boolean;
  closeSurface(threadKey: string, surfaceId: string): boolean;
  closeActiveSurface(threadKey: string): boolean;
  closeOtherTabs(threadKey: string, surfaceId: string): boolean;
  closeTabsToRight(threadKey: string, surfaceId: string): boolean;
  closeAllTabs(threadKey: string): boolean;
  moveTab(threadKey: string, surfaceId: string, direction: "left" | "right" | number): boolean;
  reopenLastClosedTab(threadKey?: string): RightPanelSurface | null;
  diffScope(threadKey: string): DiffScope;
  selectDiffScope(threadKey: string, scope: DiffScope): void;
  setMode(threadKey: string, mode: RightPanelDockMode): void;
  cycleMode(threadKey: string): RightPanelDockMode;
  show(threadKey: string): void;
  close(threadKey: string): void;
  dispose(): void;
}

function mergeSurface(existing: RightPanelSurface, incoming: RightPanelSurface): RightPanelSurface {
  if (existing.kind === "file" && incoming.kind === "file") {
    return {
      ...existing,
      revealLine: incoming.revealLine,
      revealRequestId: Math.max(existing.revealRequestId, incoming.revealRequestId),
    };
  }
  return { ...existing, ...incoming } as RightPanelSurface;
}

export function createRightPanelStore(options: {
  readonly registry?: AtomRegistry.AtomRegistry;
  readonly now?: () => number;
} = {}): RightPanelStore {
  const registry = options.registry ?? AtomRegistry.make();
  const ownsRegistry = options.registry === undefined;
  const now = options.now ?? (() => Date.now());
  const stateAtom = Atom.make(EMPTY_SNAPSHOT).pipe(Atom.keepAlive) as Atom.Writable<RightPanelStoreSnapshot, RightPanelStoreSnapshot>;
  const threadStates = Atom.family((threadKey: string) =>
    Atom.make((get) => selectThreadRightPanelState(get(stateAtom), threadKey)),
  );
  const activeSurfaces = Atom.family((threadKey: string) =>
    Atom.make((get) => selectActiveRightPanelSurface(get(stateAtom), threadKey)),
  );

  const update = (updater: (snapshot: RightPanelStoreSnapshot) => RightPanelStoreSnapshot) => {
    registry.update(stateAtom, (snapshot) => ({ ...updater(snapshot), revision: snapshot.revision + 1 }));
  };
  const updateThread = (
    threadKey: string,
    updater: (thread: ThreadRightPanelState) => ThreadRightPanelState,
    after?: (thread: ThreadRightPanelState, snapshot: RightPanelStoreSnapshot) => RightPanelStoreSnapshot,
  ) => {
    let nextThread: ThreadRightPanelState | null = null;
    update((snapshot) => {
      const current = selectThreadRightPanelState(snapshot, threadKey);
      const next = updater(current);
      nextThread = next;
      let nextSnapshot: RightPanelStoreSnapshot = {
        ...snapshot,
        byThreadKey: { ...snapshot.byThreadKey, [threadKey]: next },
      };
      if (after) nextSnapshot = after(next, nextSnapshot);
      return nextSnapshot;
    });
    return nextThread as unknown as ThreadRightPanelState;
  };

  const store: RightPanelStore = {
    registry,
    stateAtom,
    threadStateAtom: (threadKey) => threadStates(threadKey),
    activeSurfaceAtom: (threadKey) => activeSurfaces(threadKey),
    snapshot: () => registry.get(stateAtom),
    thread: (threadKey) => selectThreadRightPanelState(registry.get(stateAtom), threadKey),
    surfaces: (threadKey) => store.thread(threadKey).surfaces,
    activeSurface: (threadKey) => selectActiveRightPanelSurface(registry.get(stateAtom), threadKey),
    subscribe(listener) {
      return registry.subscribe(stateAtom, () => listener());
    },
    ensureThread(threadKey) {
      const existing = registry.get(stateAtom).byThreadKey[threadKey];
      if (existing !== undefined) return existing;
      return updateThread(threadKey, (thread) => thread);
    },
    openSurface(threadKey, surface, activate = true) {
      updateThread(threadKey, (thread) => {
        const index = thread.surfaces.findIndex((entry) => entry.id === surface.id);
        const surfaces = index < 0
          ? [...thread.surfaces, surface]
          : thread.surfaces.map((entry, entryIndex) => entryIndex === index ? mergeSurface(entry, surface) : entry);
        return {
          ...thread,
          isOpen: true,
          surfaces,
          activeSurfaceId: activate ? surface.id : thread.activeSurfaceId,
          ...(surface.kind === "checkpoints" ? {} : { focusCheckpointRunId: undefined }),
        };
      });
      return surface;
    },
    open(threadKey, kind, activate = true) {
      return store.openSurface(threadKey, singletonSurface(kind), activate);
    },
    openCheckpoints(threadKey, focusCheckpointRunId, activate = true) {
      const surface = store.openSurface(threadKey, singletonSurface("checkpoints"), activate);
      store.setCheckpointFocus(threadKey, focusCheckpointRunId);
      return surface;
    },
    setCheckpointFocus(threadKey, runId) {
      updateThread(threadKey, (thread) => ({
        ...thread,
        ...(runId === undefined
          ? { focusCheckpointRunId: undefined }
          : { focusCheckpointRunId: runId, focusCheckpointRequestId: (thread.focusCheckpointRequestId ?? 0) + 1 }),
      }));
    },
    openFile(threadKey, relativePath, line?: number | null) {
      const existing = store.surfaces(threadKey).find(
        (surface): surface is Extract<RightPanelSurface, { kind: "file" }> => surface.kind === "file" && surface.relativePath === relativePath,
      );
      const surface = fileSurface(
        relativePath,
        line === undefined ? existing?.revealLine ?? null : line,
        line === undefined || line === null ? (existing?.revealRequestId ?? 0) : (existing?.revealRequestId ?? 0) + 1,
      );
      store.openSurface(threadKey, surface, true);
      return surface;
    },
    openTerminal(threadKey, terminalId = "primary") {
      const surface = terminalSurface(terminalId);
      store.openSurface(threadKey, surface, true);
      return surface;
    },
    openPullRequest(threadKey, target) {
      const surface = pullRequestSurface(target);
      store.openSurface(threadKey, surface, true);
      return surface;
    },
    openIssue(threadKey, target) {
      const surface = issueSurface(target);
      store.openSurface(threadKey, surface, true);
      return surface;
    },
    openThread(threadKey, threadId, title) {
      const surface = threadSurface(threadId, title);
      store.openSurface(threadKey, surface, true);
      return surface;
    },
    openWorkflowRun(threadKey, target) {
      const surface = workflowRunSurface(target);
      store.openSurface(threadKey, surface, true);
      return surface;
    },
    activateSurface(threadKey, surfaceId) {
      if (!store.surfaces(threadKey).some((surface) => surface.id === surfaceId)) return false;
      updateThread(threadKey, (thread) => ({ ...thread, isOpen: true, activeSurfaceId: surfaceId }));
      return true;
    },
    closeSurface(threadKey, surfaceId) {
      const thread = store.thread(threadKey);
      const index = thread.surfaces.findIndex((surface) => surface.id === surfaceId);
      const closing = thread.surfaces[index];
      if (!closing || !isRightPanelSurfaceClosable(closing)) return false;
      const closedTab: ClosedRightPanelTab = { threadKey, surface: closing, closedAt: now() };
      updateThread(
        threadKey,
        (current) => {
          const surfaces = current.surfaces.filter((surface) => surface.id !== surfaceId);
          const activeSurfaceId = current.activeSurfaceId === surfaceId
            ? surfaces[Math.min(index, surfaces.length - 1)]?.id ?? null
            : current.activeSurfaceId;
          return { ...current, surfaces, activeSurfaceId };
        },
        (_thread, snapshot) => ({ ...snapshot, closedTabs: [...snapshot.closedTabs, closedTab].slice(-100) }),
      );
      return true;
    },
    closeActiveSurface(threadKey) {
      const active = store.activeSurface(threadKey);
      return active ? store.closeSurface(threadKey, active.id) : false;
    },
    closeOtherTabs(threadKey, surfaceId) {
      const thread = store.thread(threadKey);
      const keep = thread.surfaces.find((surface) => surface.id === surfaceId);
      if (!keep) return false;
      const closing = thread.surfaces.filter((surface) => surface.id !== surfaceId && isRightPanelSurfaceClosable(surface));
      if (closing.length === 0) return false;
      const timestamp = now();
      const closedEntries: ClosedRightPanelTab[] = closing.map((surface) => ({ threadKey, surface, closedAt: timestamp }));
      const closingIds = new Set(closing.map((surface) => surface.id));
      updateThread(
        threadKey,
        (current) => {
          const surfaces = current.surfaces.filter((surface) => !closingIds.has(surface.id));
          const activeSurfaceId = current.activeSurfaceId !== null && surfaces.some((surface) => surface.id === current.activeSurfaceId)
            ? current.activeSurfaceId
            : keep.id;
          return { ...current, surfaces, activeSurfaceId };
        },
        (_thread, snapshot) => ({ ...snapshot, closedTabs: [...snapshot.closedTabs, ...closedEntries].slice(-100) }),
      );
      return true;
    },
    closeTabsToRight(threadKey, surfaceId) {
      const thread = store.thread(threadKey);
      const index = thread.surfaces.findIndex((surface) => surface.id === surfaceId);
      if (index < 0 || index >= thread.surfaces.length - 1) return false;
      const closing = thread.surfaces.slice(index + 1).filter((surface) => isRightPanelSurfaceClosable(surface));
      if (closing.length === 0) return false;
      const timestamp = now();
      const closedEntries: ClosedRightPanelTab[] = closing.map((surface) => ({ threadKey, surface, closedAt: timestamp }));
      const closingIds = new Set(closing.map((surface) => surface.id));
      updateThread(
        threadKey,
        (current) => {
          const surfaces = current.surfaces.filter((surface) => !closingIds.has(surface.id));
          const activeStillOpen = current.activeSurfaceId !== null && surfaces.some((surface) => surface.id === current.activeSurfaceId);
          const activeSurfaceId = activeStillOpen ? current.activeSurfaceId : surfaces[Math.min(index, surfaces.length - 1)]?.id ?? null;
          return { ...current, surfaces, activeSurfaceId };
        },
        (_thread, snapshot) => ({ ...snapshot, closedTabs: [...snapshot.closedTabs, ...closedEntries].slice(-100) }),
      );
      return true;
    },
    closeAllTabs(threadKey) {
      const thread = store.thread(threadKey);
      const closing = thread.surfaces.filter((surface) => isRightPanelSurfaceClosable(surface));
      if (closing.length === 0) return false;
      const timestamp = now();
      const closedEntries: ClosedRightPanelTab[] = closing.map((surface) => ({ threadKey, surface, closedAt: timestamp }));
      const closingIds = new Set(closing.map((surface) => surface.id));
      updateThread(
        threadKey,
        (current) => {
          const surfaces = current.surfaces.filter((surface) => !closingIds.has(surface.id));
          return { ...current, surfaces, activeSurfaceId: surfaces[0]?.id ?? null };
        },
        (_thread, snapshot) => ({ ...snapshot, closedTabs: [...snapshot.closedTabs, ...closedEntries].slice(-100) }),
      );
      return true;
    },
    moveTab(threadKey, surfaceId, direction) {
      const thread = store.thread(threadKey);
      const index = thread.surfaces.findIndex((surface) => surface.id === surfaceId);
      if (index < 0) return false;
      const rawTarget = direction === "left" ? index - 1 : direction === "right" ? index + 1 : direction;
      const targetIndex = Math.max(0, Math.min(thread.surfaces.length - 1, rawTarget));
      if (targetIndex === index) return false;
      updateThread(threadKey, (current) => {
        const next = [...current.surfaces];
        const [moved] = next.splice(index, 1);
        if (!moved) return current;
        next.splice(targetIndex, 0, moved);
        return { ...current, surfaces: next };
      });
      return true;
    },
    reopenLastClosedTab(threadKey) {
      const snapshot = store.snapshot();
      const index = [...snapshot.closedTabs].map((entry, entryIndex) => ({ entry, entryIndex })).reverse().find(({ entry }) =>
        threadKey === undefined || entry.threadKey === threadKey,
      )?.entryIndex;
      if (index === undefined) return null;
      const entry = snapshot.closedTabs[index];
      if (!entry) return null;
      update((current) => ({
        ...current,
        closedTabs: current.closedTabs.filter((_, entryIndex) => entryIndex !== index),
      }));
      store.openSurface(entry.threadKey, entry.surface, true);
      return entry.surface;
    },
    diffScope(threadKey) {
      const snapshot = registry.get(stateAtom);
      return snapshot.diffScopeByThread[threadKey] ?? snapshot.diffDefaultScope;
    },
    selectDiffScope(threadKey, scope) {
      update((snapshot) => ({
        ...snapshot,
        diffScopeByThread: { ...snapshot.diffScopeByThread, [threadKey]: scope },
        diffDefaultScope: scope,
      }));
    },
    setMode(threadKey, mode) {
      updateThread(threadKey, (thread) => ({ ...thread, mode }));
    },
    cycleMode(threadKey) {
      const current = store.thread(threadKey).mode;
      const next = RIGHT_PANEL_DOCK_MODES[(RIGHT_PANEL_DOCK_MODES.indexOf(current) + 1) % RIGHT_PANEL_DOCK_MODES.length] ?? "inline";
      store.setMode(threadKey, next);
      return next;
    },
    show(threadKey) {
      updateThread(threadKey, (thread) => ({ ...thread, isOpen: true }));
    },
    close(threadKey) {
      updateThread(threadKey, (thread) => ({ ...thread, isOpen: false }));
    },
    dispose() {
      if (ownsRegistry) registry.dispose();
    },
  };
  return store;
}

let sharedRightPanelStore: RightPanelStore | null = null;

export function getSharedRightPanelStore(): RightPanelStore {
  sharedRightPanelStore ??= createRightPanelStore();
  return sharedRightPanelStore;
}

export function resetSharedRightPanelStoreForTests(): void {
  sharedRightPanelStore?.dispose();
  sharedRightPanelStore = null;
}

export function rightPanelThreadKeyFor(state: Pick<import("../ui/types.ts").TuiAppState, "activeThreadId" | "threads" | "projects" | "activeProjectId">): string {
  const thread = state.threads.find((candidate) => candidate.id === state.activeThreadId);
  const environmentId = thread?.environmentId ?? state.projects.find((candidate) => candidate.id === state.activeProjectId)?.environmentId;
  return `${environmentId ?? "local"}:${state.activeThreadId ?? "workspace"}`;
}

const rightPanelStoresByIntegrationKey = new WeakMap<object, RightPanelStore>();

/** Per-app integration store keyed by the stable actions object used by both workspace views and the panel. */
export function getRightPanelStoreForIntegrationKey(integrationKey: object): RightPanelStore {
  const existing = rightPanelStoresByIntegrationKey.get(integrationKey);
  if (existing !== undefined) return existing;
  const created = createRightPanelStore();
  rightPanelStoresByIntegrationKey.set(integrationKey, created);
  return created;
}
