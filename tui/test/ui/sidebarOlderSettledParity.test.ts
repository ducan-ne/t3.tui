import { describe, expect, test } from "bun:test";
import { createTestApp } from "tui";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as DateTime from "effect/DateTime";

import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "../../src/t3-bridge/index.ts";
import {
  createOlderSettledShelfController,
  type OlderSettledShelfUpstream,
} from "../../src/state/olderSettledShelf.ts";
import {
  deriveSidebarModel,
  type SidebarRawProject,
  type SidebarRawThread,
} from "../../src/state/sidebarProjection.ts";
import { flattenSidebarModelEntries, renderSidebar } from "../../src/ui/sidebar.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import type { TuiAppActions, TuiAppState } from "../../src/ui/types.ts";

const environmentId = EnvironmentId.make("env");
const projectId = ProjectId.make("p1");
const DAY = 24 * 60 * 60 * 1000;
const NOW = "2026-01-01T12:00:00.000Z";
const BASE = "2026-01-01T00:00:00.000Z";
const TOTAL_SETTLED = 870;
const INITIAL_VISIBLE = 10;

function shellSource(id: string, settledDay: number): OrchestrationV2ThreadShell {
  const createdAt = DateTime.makeUnsafe(DAY);
  return {
    id: ThreadId.make(id),
    projectId,
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: {
      rootThreadId: ThreadId.make(id),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRunId: null,
    status: "idle",
    pendingRuntimeRequest: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    pullRequests: [],
    issues: [],
    latestUserMessageAt: null,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: DateTime.makeUnsafe(settledDay * DAY),
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    deletedAt: null,
  } as unknown as OrchestrationV2ThreadShell;
}

function envThread(id: string, settledDay: number): SidebarRawThread {
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId,
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    handoff: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    latestUserAuthoredMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: BASE,
    updatedAt: BASE,
    archivedAt: null,
    settledOverride: "settled",
    settledAt: DateTime.formatIso(DateTime.makeUnsafe(settledDay * DAY)),
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: shellSource(id, settledDay),
  } as unknown as SidebarRawThread;
}

function rawProject(): SidebarRawProject {
  return {
    id: projectId,
    environmentId,
    title: "Repo One",
    workspaceRoot: "/work/repo-one",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: BASE,
    updatedAt: BASE,
  } as unknown as SidebarRawProject;
}

function makeState(threads: readonly SidebarRawThread[]): TuiAppState {
  return {
    connection: { phase: "connected", environmentName: "test" },
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    messages: [],
    pendingApproval: null,
    pendingUserInput: null,
    diffFiles: [],
    settings: {
      serverOrigin: "http://localhost:3777",
      environmentName: "test",
      defaultModel: "gpt-5",
      availableModels: ["gpt-5"],
      themeName: "t3-dark",
      diffLayout: "unified",
      autoSyncEnabled: true,
    },
    sidebarVisible: true,
    diffDrawerVisible: false,
    modal: { kind: "none" },
    composerDraft: "",
    rawProjects: [rawProject()],
    rawThreadShells: threads,
    clientSettings: { ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false },
  };
}

function makeFixture() {
  const registry = AtomRegistry.make();
  const baseRows = Array.from({ length: INITIAL_VISIBLE }, (_, index) => envThread(`recent-${index}`, 60 + index));
  const olderRows = Array.from({ length: TOTAL_SETTLED - INITIAL_VISIBLE }, (_, index) => envThread(`older-${index}`, 49 - index / 100));
  const navigationAtom = Atom.make<readonly SidebarRawThread[]>(baseRows);
  const statusAtom = Atom.make<"ready" | "pending" | "failed">("ready");
  const mounts: string[] = [];
  const releases: string[] = [];
  const activeRows = new Map<string, readonly OrchestrationV2ThreadFamily[]>();
  let retryCount = 0;
  const before = DateTime.makeUnsafe(50 * DAY);
  const older = {
    before: DateTime.formatIso(before),
    beforeMs: DateTime.toEpochMillis(before),
    counts: new Map([[projectId, TOTAL_SETTLED - INITIAL_VISIBLE]]),
  };
  const familiesForPages = (pages: number) => {
    const rows = olderRows.slice(0, pages * 25).map((thread) => thread.source);
    const families = [];
    for (let index = 0; index < rows.length; index += 25) {
      families.push({ snapshotSequence: 1, threads: rows.slice(index, index + 25) });
    }
    return families;
  };
  const initialFrontier = { settledAt: DateTime.formatIso(before), threadId: ThreadId.make("recent-0") };
  const frontierForPages = (pages: number) => {
    const last = olderRows.at(pages * 25 - 1);
    if (pages === 0 || last === undefined) return initialFrontier;
    return {
      settledAt: String(last.source.settledAt === null ? initialFrontier.settledAt : DateTime.formatIso(last.source.settledAt)),
      threadId: last.source.id,
    };
  };
  const upstream: OlderSettledShelfUpstream = {
    olderSettledThreads: {
      shelfAtom: (scopes) => Atom.make((get) => {
        const status = get(statusAtom);
        return new Map(scopes.map(({ scope: requestedScope, pages }) => [
          requestedScope.environmentId,
          {
            older,
            pages: {
              status,
              reads: status === "failed" ? [] : familiesForPages(pages),
              frontier: frontierForPages(pages),
            },
          },
        ]));
      }),
      pageRowsAtom: (_scope, pages) => Atom.make((get) => {
        const status = get(statusAtom);
        return status === "failed" ? [] : familiesForPages(pages);
      }),
      retryPages: () => {
        retryCount += 1;
        registry.set(statusAtom, "ready");
      },
      rowsKey: (requestedScope, pages) => `rows:${String(requestedScope.environmentId)}:${pages}`,
    },
    threadFamilies: {
      mountRows: (targetRegistry, mountedEnvironmentId, rowsKey, rowsAtom) => {
        mounts.push(rowsKey);
        const rebuild = () => {
          const byId = new Map<string, OrchestrationV2ThreadShell>();
          for (const families of activeRows.values()) {
            for (const family of families) for (const row of family.threads) byId.set(String(row.id), row);
          }
          const mountedRows = [...byId.values()].map((source) => {
            const found = olderRows.find((thread) => thread.id === source.id);
            return found ?? envThread(String(source.id), 1);
          });
          targetRegistry.set(navigationAtom, [...baseRows, ...mountedRows]);
        };
        const merge = (rows: readonly OrchestrationV2ThreadFamily[]) => {
          activeRows.set(rowsKey, rows);
          rebuild();
        };
        const unsubscribe = targetRegistry.subscribe(rowsAtom, merge, { immediate: true });
        return () => {
          releases.push(rowsKey);
          unsubscribe();
          activeRows.delete(rowsKey);
          rebuild();
        };
      },
    },
  };
  return {
    registry,
    navigationAtom,
    statusAtom,
    upstream,
    mounts,
    releases,
    retryCount: () => retryCount,
    baseRows,
    dispose: () => registry.dispose(),
  };
}

function noopActions(): TuiAppActions {
  return {
    selectProject: () => undefined,
    selectThread: () => undefined,
    createThread: () => undefined,
    submitComposer: () => undefined,
    updateComposerDraft: () => undefined,
    respondApproval: () => undefined,
    respondUserInput: () => undefined,
    toggleToolCard: () => undefined,
    toggleSidebar: () => undefined,
    toggleDiffDrawer: () => undefined,
    setModal: () => undefined,
    updateDiffLayout: () => undefined,
    selectModel: () => undefined,
    reconnect: () => undefined,
    quit: () => undefined,
    setActiveView: () => undefined,
    pinThread: () => undefined,
    archiveThread: () => undefined,
    settleThread: () => undefined,
    deleteThread: () => undefined,
    regenerateThreadTitle: () => undefined,
    updateClientSettings: () => undefined,
  };
}

describe("older settled shelf parity", () => {
  test("reports the exact total while collapsed, grows paged rows when expanded, and releases them on collapse", () => {
    const fixture = makeFixture();
    try {
      const controller = createOlderSettledShelfController({
        registry: fixture.registry,
        threadsService: { navigationThreadShellsAtom: fixture.navigationAtom },
        upstream: fixture.upstream,
        environmentIds: [environmentId],
        scopedProjectKeys: new Set([`${String(environmentId)}:p2`, `${String(environmentId)}:${String(projectId)}`]),
        expanded: false,
        visibleCount: INITIAL_VISIBLE,
        now: () => NOW,
      });

      expect(controller.unloadedCount(fixture.registry.get(fixture.navigationAtom))).toBe(TOTAL_SETTLED - INITIAL_VISIBLE);
      expect(controller.loading).toBe(false);
      expect(fixture.mounts).toEqual([]);

      controller.setExpanded(true);
      expect(controller.listedCount).toBe(INITIAL_VISIBLE);
      controller.setVisibleCount(35);
      expect(controller.pages.get(environmentId)).toBe(1);
      expect(fixture.mounts.length).toBe(1);
      expect(controller.listedCount).toBe(35);
      expect(fixture.registry.get(fixture.navigationAtom).length).toBe(35);

      controller.setVisibleCount(60);
      expect(controller.pages.get(environmentId)).toBe(2);
      expect(controller.listedCount).toBe(60);
      const releaseCountBeforeScopeReorder = fixture.releases.length;
      controller.setScope({
        environmentIds: [environmentId],
        scopedProjectKeys: new Set([`${String(environmentId)}:${String(projectId)}`, `${String(environmentId)}:p2`]),
      });
      expect(controller.pages.get(environmentId)).toBe(2);
      expect(fixture.releases.length).toBe(releaseCountBeforeScopeReorder);

      fixture.registry.set(fixture.statusAtom, "failed");
      expect(controller.failed).toBe(true);
      controller.retry();
      expect(fixture.retryCount()).toBe(1);
      expect(controller.failed).toBe(false);

      controller.setExpanded(false);
      expect(controller.pages.size).toBe(0);
      expect(fixture.releases.length).toBeGreaterThan(0);
      expect(fixture.registry.get(fixture.navigationAtom).length).toBe(INITIAL_VISIBLE);
      controller.dispose();
    } finally {
      fixture.dispose();
    }
  });

  test("projection includes unloaded older threads in the exact settled count and renders loading/retry rows", () => {
    const fixture = makeFixture();
    try {
      const controller = createOlderSettledShelfController({
        registry: fixture.registry,
        threadsService: { navigationThreadShellsAtom: fixture.navigationAtom },
        upstream: fixture.upstream,
        environmentIds: [environmentId],
        expanded: false,
        visibleCount: INITIAL_VISIBLE,
        now: () => NOW,
      });
      const model = deriveSidebarModel(makeState(fixture.registry.get(fixture.navigationAtom)), {
        now: NOW,
        inboxMode: true,
        settledShelfExpanded: false,
        isListedSettled: (thread) => controller.isListed(thread),
        unloadedSettledCount: (threads) => controller.unloadedCount(threads),
      });
      expect(model.inbox.sections.settled.count).toBe(TOTAL_SETTLED);
      expect(model.inbox.showMoreCount).toBe(25);

      controller.setExpanded(true);
      controller.setVisibleCount(35);
      fixture.registry.set(fixture.statusAtom, "pending");
      const loadingModel = deriveSidebarModel(makeState(fixture.registry.get(fixture.navigationAtom)), {
        now: NOW,
        inboxMode: true,
        settledShelfExpanded: true,
        isListedSettled: (thread) => controller.isListed(thread),
        unloadedSettledCount: (threads) => controller.unloadedCount(threads),
      });
      const entries = flattenSidebarModelEntries(loadingModel, { olderSettledShelf: controller });
      expect(entries.some((entry) => entry.kind === "show-more" && entry.label === "Loading older threads…")).toBe(true);

      fixture.registry.set(fixture.statusAtom, "failed");
      const failedEntries = flattenSidebarModelEntries(loadingModel, { olderSettledShelf: controller });
      expect(failedEntries.some((entry) => entry.kind === "show-more" && entry.label === "Retry loading older threads")).toBe(true);
      controller.dispose();
    } finally {
      fixture.dispose();
    }
  });

  test("expanding Settled and clicking Show more grows pages in the rendered sidebar", () => {
    const fixture = makeFixture();
    try {
      const controller = createOlderSettledShelfController({
        registry: fixture.registry,
        threadsService: { navigationThreadShellsAtom: fixture.navigationAtom },
        upstream: fixture.upstream,
        environmentIds: [environmentId],
        expanded: false,
        visibleCount: INITIAL_VISIBLE,
        now: () => NOW,
      });
      const app = createTestApp({
        columns: 54,
        rows: 32,
        mouse: true,
        view: (frame) =>
          renderSidebar(
            frame,
            frame.rect,
            makeState(controller.threads),
            noopActions(),
            createT3Styles(frame),
            { olderSettledShelf: controller },
          ),
      });
      const screen = () => app.screen().join("\n");
      expect(screen()).toContain("Settled (870)");
      const settled = app.find("Settled (870)");
      expect(settled).not.toBeNull();
      app.click(settled!.x, settled!.y);
      expect(controller.pages.get(environmentId) ?? 0).toBe(0);
      expect(screen()).toContain("Show 25 more");

      const showMore = app.find("Show 25 more");
      expect(showMore).not.toBeNull();
      app.click(showMore!.x, showMore!.y);
      expect(controller.pages.get(environmentId)).toBe(1);
      expect(controller.listedCount).toBe(35);
      expect(screen()).toContain("older-0");
      controller.dispose();
    } finally {
      fixture.dispose();
    }
  });
});
