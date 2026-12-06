import { describe, expect, test } from "bun:test";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  T3State,
  ThreadId,
  type ClientSettings,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "../../../src/t3-bridge/index.ts";
import {
  createOlderSettledShelfController,
  type OlderSettledShelfUpstream,
} from "../../../src/state/olderSettledShelf.ts";
import {
  deriveSidebarModel,
  type SidebarRawProject,
  type SidebarRawThread,
} from "../../../src/state/sidebarProjection.ts";
import {
  buildSnoozeMenuItems,
  parseCustomSnoozeText,
} from "../../../src/ui/snoozeMenu.ts";
import type { TuiAppState } from "../../../src/ui/types.ts";
import { createHarness } from "../../ui/testUtils.ts";

/**
 * @ported-from t3/apps/web/src/components/Sidebar.logic.test.ts
 * @ported-from t3/apps/web/src/components/Sidebar.browser.test.tsx
 * @ported-from t3/apps/web/src/environmentGrouping.test.ts
 * @ported-from t3/apps/web/src/settleAndAdvance.test.ts
 * @ported-from t3/apps/web/src/state/olderSettledShelf.browser.test.tsx
 */

const NOW = "2026-01-01T12:00:00.000Z";
const BASE = "2026-01-01T00:00:00.000Z";

function rawThread(id: string, overrides: Record<string, unknown> = {}): SidebarRawThread {
  return {
    environmentId: "env",
    id,
    projectId: "p1",
    title: id,
    providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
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
    settledOverride: "active",
    settledAt: null,
    unsettledAt: BASE,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: null,
    ...overrides,
  } as unknown as SidebarRawThread;
}

function workingRuntime(updatedAt = BASE): NonNullable<SidebarRawThread["runtime"]> {
  return {
    status: "running",
    activeRunId: "run-1",
    activityStartedAt: updatedAt,
    providerInstanceId: "codex",
    providerName: "Codex",
    lastError: null,
    updatedAt,
  } as unknown as NonNullable<SidebarRawThread["runtime"]>;
}

function rawProject(id: string, title: string, overrides: Record<string, unknown> = {}): SidebarRawProject {
  return {
    id,
    environmentId: "env",
    title,
    workspaceRoot: `/work/${title}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: BASE,
    updatedAt: BASE,
    ...overrides,
  } as unknown as SidebarRawProject;
}

const shelfEnvironmentId = EnvironmentId.make("env");
const shelfProjectId = ProjectId.make("p1");
const DAY_MS = 24 * 60 * 60 * 1000;
const INITIAL_OLDER_VISIBLE = 10;
const OLDER_SETTLED_TOTAL = 40;

function shellSource(id: string, settledDay: number): OrchestrationV2ThreadShell {
  const createdAt = DateTime.makeUnsafe(DAY_MS);
  return {
    id: ThreadId.make(id),
    projectId: shelfProjectId,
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
    settledAt: DateTime.makeUnsafe(settledDay * DAY_MS),
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    deletedAt: null,
  } as unknown as OrchestrationV2ThreadShell;
}

function olderEnvThread(id: string, settledDay: number): SidebarRawThread {
  const source = shellSource(id, settledDay);
  return rawThread(id, {
    environmentId: shelfEnvironmentId,
    projectId: shelfProjectId,
    settledOverride: "settled",
    settledAt: DateTime.formatIso(DateTime.makeUnsafe(settledDay * DAY_MS)),
    unsettledAt: null,
    source,
  });
}

function makeOlderSettledFixture() {
  const registry = AtomRegistry.make();
  const baseRows = Array.from({ length: INITIAL_OLDER_VISIBLE }, (_, index) =>
    olderEnvThread(`recent-${index}`, 60 + index),
  );
  const olderRows = Array.from({ length: OLDER_SETTLED_TOTAL - INITIAL_OLDER_VISIBLE }, (_, index) =>
    olderEnvThread(`older-${index}`, 49 - index / 100),
  );
  const navigationAtom = Atom.make<readonly SidebarRawThread[]>(baseRows);
  const statusAtom = Atom.make<"ready" | "pending" | "failed">("ready");
  const mounts: string[] = [];
  const releases: string[] = [];
  const activeRows = new Map<string, readonly OrchestrationV2ThreadFamily[]>();
  let retryCount = 0;
  const before = DateTime.makeUnsafe(50 * DAY_MS);
  const older = {
    before: DateTime.formatIso(before),
    beforeMs: DateTime.toEpochMillis(before),
    counts: new Map([[shelfProjectId, OLDER_SETTLED_TOTAL - INITIAL_OLDER_VISIBLE]]),
  };
  const familiesForPages = (pages: number): OrchestrationV2ThreadFamily[] => {
    const rows = olderRows.slice(0, pages * T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT).map((thread) => thread.source);
    const families: OrchestrationV2ThreadFamily[] = [];
    for (let index = 0; index < rows.length; index += T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT) {
      families.push({
        snapshotSequence: 1,
        threads: rows.slice(index, index + T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT),
      } as OrchestrationV2ThreadFamily);
    }
    return families;
  };
  const initialFrontier = {
    settledAt: DateTime.formatIso(before),
    threadId: ThreadId.make("recent-0"),
  };
  const frontierForPages = (pages: number) => {
    const last = olderRows.at(pages * T3State.ThreadListState.THREAD_LIST_SETTLED_PAGE_COUNT - 1);
    if (pages === 0 || last === undefined) return initialFrontier;
    return {
      settledAt: DateTime.formatIso(last.source.settledAt ?? before),
      threadId: last.source.id,
    };
  };
  const upstream: OlderSettledShelfUpstream = {
    olderSettledThreads: {
      shelfAtom: (scopes) => Atom.make((get) => {
        const status = get(statusAtom);
        return new Map(scopes.map(({ scope, pages }) => [
          scope.environmentId,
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
      rowsKey: (scope, pages) => `rows:${String(scope.environmentId)}:${pages}`,
    },
    threadFamilies: {
      mountRows: (targetRegistry, _mountedEnvironmentId, rowsKey, rowsAtom) => {
        mounts.push(rowsKey);
        const rebuild = () => {
          const byId = new Map<string, OrchestrationV2ThreadShell>();
          for (const families of activeRows.values()) {
            for (const family of families) for (const row of family.threads) byId.set(String(row.id), row);
          }
          const mountedRows = [...byId.values()].map((source) =>
            olderRows.find((thread) => String(thread.id) === String(source.id)) ?? olderEnvThread(String(source.id), 1),
          );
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
    baseRows,
    olderRows,
    retryCount: () => retryCount,
  };
}

function clientSettings(overrides: Partial<ClientSettings> = {}): ClientSettings {
  return { ...DEFAULT_CLIENT_SETTINGS, ...overrides };
}

function stateWithRaw(
  threads: readonly SidebarRawThread[],
  projects: readonly SidebarRawProject[] = [rawProject("p1", "Repo One")],
  overrides: Partial<TuiAppState> = {},
): TuiAppState {
  return {
    ...createHarness().state,
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
    rawProjects: projects,
    rawThreadShells: threads,
    clientSettings: clientSettings(),
    ...overrides,
  };
}

function projection(state: TuiAppState, options: Parameters<typeof deriveSidebarModel>[1] = {}) {
  return deriveSidebarModel(state, {
    now: NOW,
    inboxReturnTracker: T3State.ThreadInboxState.createInboxReturnTracker(),
    ...options,
  });
}

function ids(threads: readonly SidebarRawThread[]): string[] {
  return threads.map((thread) => String(thread.id));
}

describe("web sidebar inbox shelf partitioning", () => {
  test("uses upstream precedence: snoozed and settled win over pin/work state, working wins over active", () => {
    const snoozedWinner = rawThread("snoozed-winner", {
      pinnedAt: BASE,
      runtime: workingRuntime(),
      settledOverride: "settled",
      settledAt: BASE,
      snoozedUntil: "2026-01-01T14:00:00.000Z",
      snoozedAt: BASE,
    });
    const settledWinner = rawThread("settled-winner", {
      pinnedAt: BASE,
      runtime: workingRuntime(),
      settledOverride: "settled",
      settledAt: BASE,
    });
    const workingWinner = rawThread("working-winner", { runtime: workingRuntime() });
    const pinned = rawThread("plain-pinned", { pinnedAt: BASE });
    const active = rawThread("plain-active");
    const model = projection(stateWithRaw([snoozedWinner, settledWinner, workingWinner, pinned, active]), {
      workingShelfExpanded: true,
      snoozedShelfExpanded: true,
      settledShelfExpanded: true,
    });

    expect(ids(model.inbox.snoozedThreads)).toEqual(["snoozed-winner"]);
    expect(ids(model.inbox.settledThreads)).toEqual(["settled-winner"]);
    expect(ids(model.inbox.workingThreads)).toEqual(["working-winner"]);
    expect(ids(model.inbox.pinnedThreads)).toEqual(["plain-pinned"]);
    expect(ids(model.inbox.activeThreads)).toEqual(["plain-active"]);
    expect(model.inbox.sections.pinned.title).toBe("Pinned");
    expect(model.inbox.sections.working.title).toBe("Working");
    expect(model.inbox.sections.snoozed.title).toBe("Snoozed");
    expect(model.inbox.sections.settled.title).toBe("Settled");
  });

  test("can collapse the working shelf into the active list when the user disables it", () => {
    const working = rawThread("working", { runtime: workingRuntime() });
    const disabled = stateWithRaw([working], undefined, {
      clientSettings: clientSettings({ sidebarWorkingShelfEnabled: false }),
    });
    const model = projection(disabled);
    expect(model.inbox.workingThreads).toEqual([]);
    expect(ids(model.inbox.activeThreads)).toEqual(["working"]);
    expect(model.inbox.workingShelfEnabled).toBe(false);
  });

  test("hides archived, subagent, and delegated children whose parents remain visible", () => {
    const parent = rawThread("parent");
    const subagent = rawThread("subagent-child", {
      lineage: { rootThreadId: "parent", parentThreadId: "parent", relationshipToParent: "subagent" },
    });
    const delegated = rawThread("delegated-child", {
      delegatedFrom: { environmentId: "env", threadId: "parent", title: "parent" },
    });
    const archived = rawThread("archived", { archivedAt: BASE });
    const model = projection(stateWithRaw([parent, subagent, delegated, archived]));
    expect(ids(model.inbox.visibleThreads)).toEqual(["parent"]);
  });

  test("keeps the routed thread visible inside collapsed working and settled shelves", () => {
    const working = rawThread("working-route", { runtime: workingRuntime() });
    const workingModel = projection(stateWithRaw([working], undefined, { activeThreadId: "working-route" }), {
      workingShelfExpanded: false,
    });
    expect(workingModel.inbox.sections.working.expanded).toBe(false);
    expect(workingModel.inbox.sections.working.rows.map((row) => row.id)).toEqual(["working-route"]);

    const settled = rawThread("settled-route", { settledOverride: "settled", settledAt: BASE });
    const settledModel = projection(stateWithRaw([settled], undefined, { activeThreadId: "settled-route" }), {
      settledShelfExpanded: false,
    });
    expect(settledModel.inbox.sections.settled.rows.map((row) => row.id)).toEqual(["settled-route"]);
  });

  test("sorts pinned rows by pin order and active rows by upstream active ordering", () => {
    const pinnedA = rawThread("pinned-a", { pinnedAt: BASE, pinOrderKey: "b" });
    const pinnedB = rawThread("pinned-b", { pinnedAt: BASE, pinOrderKey: "a" });
    const activeNewer = rawThread("active-newer", { updatedAt: "2026-01-01T11:00:00.000Z" });
    const activeOlder = rawThread("active-older", { updatedAt: "2026-01-01T10:00:00.000Z" });
    const model = projection(stateWithRaw([pinnedA, pinnedB, activeOlder, activeNewer]));
    expect(ids(model.inbox.pinnedThreads)).toEqual(["pinned-b", "pinned-a"]);
    expect(ids(model.inbox.activeThreads)).toEqual(["active-newer", "active-older"]);
  });

  test("keeps Ready rows in the Recent active ordering while exposing upstream row statuses", () => {
    const readyNewer = rawThread("ready-newer", {
      updatedAt: "2026-01-01T11:30:00.000Z",
      latestRun: {
        runId: "run-ready-newer",
        status: "completed",
        requestedAt: "2026-01-01T11:00:00.000Z",
        startedAt: "2026-01-01T11:00:01.000Z",
        completedAt: "2026-01-01T11:30:00.000Z",
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-01-01T10:00:00.000Z",
    });
    const approvalOlder = rawThread("approval-older", {
      updatedAt: "2026-01-01T11:00:00.000Z",
      hasPendingApprovals: true,
    });
    const model = projection(stateWithRaw([approvalOlder, readyNewer]));

    expect(ids(model.inbox.activeThreads)).toEqual(["ready-newer", "approval-older"]);
    const readyRow = model.rowsByThreadId.get("ready-newer");
    const approvalRow = model.rowsByThreadId.get("approval-older");
    expect(readyRow?.section).toBe("active");
    expect(readyRow?.listStatus).toBe("ready");
    expect(readyRow?.unseenCompletion).toBe(true);
    expect(approvalRow?.listStatus).toBe("approval");
    expect(approvalRow?.status).toBe("waiting_approval");
  });

  test("uses the upstream inbox return tracker so a just-finished run remains in Working briefly", () => {
    const tracker = T3State.ThreadInboxState.createInboxReturnTracker();
    const running = rawThread("returning", { runtime: workingRuntime() });
    const first = projection(stateWithRaw([running]), { inboxReturnTracker: tracker, workingShelfExpanded: true });
    expect(ids(first.inbox.workingThreads)).toEqual(["returning"]);

    const stopped = rawThread("returning", { runtime: null });
    const second = projection(stateWithRaw([stopped]), { inboxReturnTracker: tracker, workingShelfExpanded: true });
    expect(ids(second.inbox.workingThreads)).toEqual(["returning"]);
    expect(second.inbox.activeThreads).toEqual([]);
  });
});

describe("web sidebar settled shelf paging and older-settled integration", () => {
  function settledThreads(count: number): SidebarRawThread[] {
    return Array.from({ length: count }, (_, index) =>
      rawThread(`settled-${String(index).padStart(2, "0")}`, {
        settledOverride: "settled",
        settledAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
  }

  test("shows the initial upstream page, then larger pages with exact hidden counts", () => {
    const threads = settledThreads(40);
    const initial = projection(stateWithRaw(threads), { settledShelfExpanded: true });
    expect(initial.inbox.sections.settled.rows).toHaveLength(10);
    expect(initial.inbox.hiddenSettledCount).toBe(30);
    expect(initial.inbox.showMoreLabel).toBe("Show 25 more");
    expect(initial.inbox.showMoreCount).toBe(25);

    const expanded = projection(stateWithRaw(threads), { settledShelfExpanded: true, settledLimit: 35 });
    expect(expanded.inbox.sections.settled.rows).toHaveLength(35);
    expect(expanded.inbox.hiddenSettledCount).toBe(5);
    expect(expanded.inbox.showMoreLabel).toBe("Show 5 more");
  });

  test("collapsed settled shelves still count rows without rendering the whole list", () => {
    const threads = settledThreads(12);
    const model = projection(stateWithRaw(threads), { settledShelfExpanded: false });
    expect(model.inbox.sections.settled.count).toBe(12);
    expect(model.inbox.sections.settled.rows.length).toBeLessThanOrEqual(10);
    expect(model.inbox.settledCount).toBe(12);
  });

  test("unlisted older-settled rows are withheld from rendering", () => {
    const threads = settledThreads(12);
    const displayOrder = ids(threads).reverse();
    const listed = new Set(displayOrder.slice(0, 8));
    const model = projection(stateWithRaw(threads), {
      settledShelfExpanded: true,
      isListedSettled: (thread) => listed.has(String(thread.id)),
    });
    expect(model.inbox.sections.settled.rows.map((row) => row.id)).toEqual(displayOrder.slice(0, 8));
    expect(model.inbox.hiddenSettledCount).toBe(4);
  });

  test("older-settled unloaded counts contribute to the total and Show label", () => {
    const threads = settledThreads(8);
    const model = projection(stateWithRaw(threads), {
      settledShelfExpanded: true,
      unloadedSettledCount: 4,
    });
    expect(model.inbox.sections.settled.rows).toHaveLength(8);
    expect(model.inbox.settledCount).toBe(12);
    expect(model.inbox.hiddenSettledCount).toBe(4);
    expect(model.inbox.showMoreLabel).toBe("Show 4 more");
  });

  test("ordered inbox rows concatenate shelves in upstream keyboard-navigation order", () => {
    const pinned = rawThread("pinned", { pinnedAt: BASE });
    const active = rawThread("active");
    const working = rawThread("working", { runtime: workingRuntime() });
    const snoozed = rawThread("snoozed", { snoozedUntil: "2026-01-01T14:00:00.000Z", snoozedAt: BASE });
    const settled = rawThread("settled", { settledOverride: "settled", settledAt: BASE });
    const model = projection(stateWithRaw([settled, snoozed, working, active, pinned]), {
      workingShelfExpanded: true,
      snoozedShelfExpanded: true,
      settledShelfExpanded: true,
    });
    expect(model.inbox.orderedRows.map((row) => row.id)).toEqual(["pinned", "active", "working", "snoozed", "settled"]);
  });
});

describe("web sidebar olderSettledShelf controller", () => {
  test("pages older rows, preserves scope reorders, exposes the frontier, retries failures, and releases mounts", () => {
    const fixture = makeOlderSettledFixture();
    try {
      const controller = createOlderSettledShelfController({
        registry: fixture.registry,
        threadsService: { navigationThreadShellsAtom: fixture.navigationAtom },
        upstream: fixture.upstream,
        environmentIds: [shelfEnvironmentId],
        scopedProjectKeys: new Set([`${String(shelfEnvironmentId)}:${String(shelfProjectId)}`, `${String(shelfEnvironmentId)}:other`]),
        expanded: false,
        visibleCount: INITIAL_OLDER_VISIBLE,
        now: () => NOW,
      });

      expect(controller.unloadedCount(fixture.registry.get(fixture.navigationAtom))).toBe(OLDER_SETTLED_TOTAL - INITIAL_OLDER_VISIBLE);
      expect(fixture.mounts).toEqual([]);

      controller.setExpanded(true);
      controller.setVisibleCount(35);
      expect(controller.pages.get(shelfEnvironmentId)).toBe(1);
      expect(controller.listedCount).toBe(35);
      expect(controller.unloadedCount(controller.threads)).toBe(5);
      expect(fixture.mounts).toEqual([`rows:${String(shelfEnvironmentId)}:1`]);
      expect(String(controller.frontier?.threadId)).toBe("older-24");
      expect(controller.isListed(fixture.olderRows[0] ?? fixture.baseRows[0]!)).toBe(true);
      expect(controller.isListed(fixture.olderRows.at(-1) ?? fixture.baseRows[0]!)).toBe(false);

      const releaseCountBeforeScopeReorder = fixture.releases.length;
      controller.setScope({
        environmentIds: [shelfEnvironmentId],
        scopedProjectKeys: new Set([`${String(shelfEnvironmentId)}:other`, `${String(shelfEnvironmentId)}:${String(shelfProjectId)}`]),
      });
      expect(controller.pages.get(shelfEnvironmentId)).toBe(1);
      expect(fixture.releases).toHaveLength(releaseCountBeforeScopeReorder);

      fixture.registry.set(fixture.statusAtom, "failed");
      expect(controller.failed).toBe(true);
      controller.retry();
      expect(fixture.retryCount()).toBe(1);
      expect(controller.failed).toBe(false);

      controller.setExpanded(false);
      expect(controller.pages.size).toBe(0);
      expect(fixture.releases.length).toBeGreaterThan(releaseCountBeforeScopeReorder);
      expect(fixture.registry.get(fixture.navigationAtom)).toHaveLength(INITIAL_OLDER_VISIBLE);
      controller.dispose();
    } finally {
      fixture.registry.dispose();
    }
  });
});

describe("web sidebar project grouping", () => {
  test("groups repository copies into one logical project group in boring sidebar mode", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/demo",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/demo.git" },
      displayName: "acme/demo",
    };
    const primary = rawProject("p1", "demo primary", { repositoryIdentity });
    const copy = rawProject("p2", "demo copy", { repositoryIdentity });
    const active = rawThread("folder-active", { projectId: "p2", activeOrderKey: "aa" });
    const model = projection(
      stateWithRaw([active], [primary, copy], {
        clientSettings: clientSettings({ boringSidebarEnabled: true }),
      }),
    );
    expect(model.mode).toBe("projects");
    expect(model.projectGroups).toHaveLength(1);
    expect(model.projectGroups[0]?.memberProjectIds).toEqual(["p1", "p2"]);
    expect(model.projectGroups[0]?.rows.map((row) => row.id)).toEqual(["folder-active"]);
  });

  test("separate grouping keeps same-repository project checkouts as independent entries", () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/acme/demo",
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://github.com/acme/demo.git" },
      displayName: "acme/demo",
    };
    const projects = [
      rawProject("p1", "demo primary", { repositoryIdentity }),
      rawProject("p2", "demo copy", { repositoryIdentity }),
    ];
    const model = projection(
      stateWithRaw([], projects, {
        clientSettings: clientSettings({
          boringSidebarEnabled: true,
          sidebarProjectGroupingMode: "separate",
        }),
      }),
    );
    expect(model.projectGroups).toHaveLength(2);
  });
});

describe("web sidebar snooze presets and custom input", () => {
  const now = new Date("2026-01-01T12:00:00.000Z");

  test("shows upstream presets plus Custom, with Wake kept out of the snooze menu", () => {
    const items = buildSnoozeMenuItems({ clientSettings: {}, now, timestampFormat: "locale" });
    expect(items.at(-1)).toMatchObject({ kind: "custom", id: "custom" });
    // Waking a snoozed thread lives in the thread menu, never as an Unsnooze row here.
    expect(items.filter((item) => item.kind === "custom")).toHaveLength(1);
    expect(items.map((item) => item.id)).not.toContain("unsnooze");
    const presetIds = items.filter((item) => item.kind === "preset").map((item) => item.id);
    for (const id of ["after:60", "after:180", "at:tomorrow:09:00", "at:monday:09:00", "indefinite"]) {
      expect(presetIds).toContain(id);
    }
    expect(items.every((item) => item.label.length > 0)).toBe(true);

    const twentyFourHour = buildSnoozeMenuItems({ clientSettings: {}, now, timestampFormat: "24-hour" });
    expect(twentyFourHour.map((item) => item.id)).toEqual(items.map((item) => item.id));
  });

  test("parses date-only, date-time, and duration custom snooze input", () => {
    expect(parseCustomSnoozeText("2026-01-03")).toEqual({ mode: "date", date: "2026-01-03", time: "09:00" });
    expect(parseCustomSnoozeText("2026-01-03 17:30")).toEqual({ mode: "date", date: "2026-01-03", time: "17:30" });
    expect(parseCustomSnoozeText("45 minutes")).toEqual({ mode: "duration", amount: "45", unit: "minutes" });
    expect(parseCustomSnoozeText("2h")).toEqual({ mode: "duration", amount: "2", unit: "hours" });
    expect(parseCustomSnoozeText("3 days")).toEqual({ mode: "duration", amount: "3", unit: "days" });
  });

  test("resolves positive durations into the future and rejects invalid or past input", () => {
    const resolved = T3State.ThreadSettledState.resolveCustomSnooze(
      { mode: "duration", amount: "30", unit: "minutes" },
      now,
    );
    expect(resolved).not.toBeNull();
    expect(Date.parse(resolved ?? "")).toBe(now.getTime() + 30 * 60_000);
    expect(T3State.ThreadSettledState.resolveCustomSnooze({ mode: "duration", amount: "0", unit: "minutes" }, now)).toBeNull();
    expect(T3State.ThreadSettledState.resolveCustomSnooze({ mode: "date", date: "not a date", time: "" }, now)).toBeNull();
    expect(T3State.ThreadSettledState.resolveCustomSnooze({ mode: "date", date: "2025-01-01", time: "09:00" }, now)).toBeNull();
  });
});
