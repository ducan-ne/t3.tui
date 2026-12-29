/**
 * Settings › Archive against fake deps that record each request. Web's page logic is inline in
 * `components/settings/ArchivedThreadsPanel.tsx` and `hooks/useThreadActions.ts`, so each rule below names
 * the web code it mirrors.
 */
import { describe, expect, test } from "bun:test";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { AsyncResult } from "effect/reactivity";

import type { AuthSessionState, EnvironmentId } from "../../src/t3-bridge/index.ts";
import {
  archivedThreadGroups,
  createArchivedThreads,
  filterArchivedThreadGroups,
  IDLE_ARCHIVED_THREADS,
  type ArchivedSnapshotEntry,
  type ArchivedThreadSnapshotsState,
  type ArchivedThreadsDependencies,
  type ArchivedThreadsView,
  type ConfirmRequest,
} from "../../src/state/archivedThreads.ts";
import type { ProviderCommandResult } from "../../src/state/providerInstanceWrites.ts";
import type { SettingsNotice } from "../../src/state/settingsWrites.ts";

const ENV_A = "env-a" as EnvironmentId;
const ENV_B = "env-b" as EnvironmentId;

function wireThread(id: string, projectId: string, input: { createdAt: string; archivedAt?: string | null; title?: string }) {
  const createdAt = DateTime.makeUnsafe(input.createdAt);
  return {
    id, projectId, title: input.title ?? id, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null,
    lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null,
    activeProviderThreadId: null, latestRunId: null, status: "idle", pendingRuntimeRequest: null,
    hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [], goal: null,
    itemCount: 0, visibleItemCount: 0, pullRequests: [], issues: [], latestUserMessageAt: null,
    createdAt, updatedAt: createdAt,
    archivedAt: input.archivedAt === undefined || input.archivedAt === null ? null : DateTime.makeUnsafe(input.archivedAt),
    settledOverride: null, settledAt: null, unsettledAt: null, snoozedUntil: null, snoozedAt: null, pinnedAt: null, deletedAt: null,
  };
}

function entry(
  environmentId: EnvironmentId,
  projects: ReadonlyArray<{ id: string; title: string; workspaceRoot?: string }>,
  threads: ReadonlyArray<ReturnType<typeof wireThread>>,
): ArchivedSnapshotEntry {
  const rooted = projects.map((project) => ({ workspaceRoot: `/work/${project.id}`, ...project }));
  return { environmentId, snapshot: { projects: rooted, threads } } as unknown as ArchivedSnapshotEntry;
}

const member = (environmentId: EnvironmentId, id: string) => ({ environmentId, id }) as never;
const allScope = { kind: "all", members: [] } as const;

describe("archivedThreadGroups (web ArchivedThreadsPanel `archivedGroups`)", () => {
  test("groups threads by project and drops a project with no archived threads", () => {
    const { groups } = archivedThreadGroups({
      snapshots: [entry(ENV_A, [{ id: "p1", title: "Alpha" }, { id: "p2", title: "Empty" }], [
        wireThread("t1", "p1", { createdAt: "2026-01-01T00:00:00.000Z" }),
      ])],
      scope: allScope,
      projectGroups: [],
      environments: [{ environmentId: ENV_A, label: "Laptop" }],
    });
    expect(groups.map((group) => [group.key, group.title, group.threads.map((thread) => String(thread.id))])).toEqual([
      ["env-a:p1", "Alpha", ["t1"]],
    ]);
  });

  test("threads of a project missing from the snapshot are not listed", () => {
    const { groups } = archivedThreadGroups({
      snapshots: [entry(ENV_A, [{ id: "p1", title: "Alpha" }], [wireThread("t1", "ghost", { createdAt: "2026-01-01T00:00:00.000Z" })])],
      scope: allScope,
      projectGroups: [],
      environments: [{ environmentId: ENV_A, label: "Laptop" }],
    });
    expect(groups).toEqual([]);
  });

  test("a project or checkout scope keeps only its member projects (`selectedProjectKeys`)", () => {
    const snapshots = [entry(ENV_A, [{ id: "p1", title: "Alpha" }, { id: "p2", title: "Beta" }], [
      wireThread("t1", "p1", { createdAt: "2026-01-01T00:00:00.000Z" }),
      wireThread("t2", "p2", { createdAt: "2026-01-02T00:00:00.000Z" }),
    ])];
    for (const kind of ["project", "checkout"] as const) {
      const { groups } = archivedThreadGroups({
        snapshots,
        scope: { kind, members: [member(ENV_A, "p2")] },
        projectGroups: [],
        environments: [{ environmentId: ENV_A, label: "Laptop" }],
      });
      expect(groups.map((group) => group.title)).toEqual(["Beta"]);
    }
  });

  test("threads sort by archivedAt, else createdAt, newest first, then id descending", () => {
    const { groups } = archivedThreadGroups({
      snapshots: [entry(ENV_A, [{ id: "p1", title: "Alpha" }], [
        wireThread("old", "p1", { createdAt: "2026-01-01T00:00:00.000Z", archivedAt: "2026-02-01T00:00:00.000Z" }),
        wireThread("never-archived", "p1", { createdAt: "2026-03-01T00:00:00.000Z" }),
        wireThread("tie-a", "p1", { createdAt: "2026-01-01T00:00:00.000Z", archivedAt: "2026-04-01T00:00:00.000Z" }),
        wireThread("tie-b", "p1", { createdAt: "2026-01-02T00:00:00.000Z", archivedAt: "2026-04-01T00:00:00.000Z" }),
      ])],
      scope: allScope,
      projectGroups: [],
      environments: [{ environmentId: ENV_A, label: "Laptop" }],
    });
    expect(groups[0]?.threads.map((thread) => String(thread.id))).toEqual(["tie-b", "tie-a", "never-archived", "old"]);
  });

  test("firstRow counts the threads of the groups before it", () => {
    const { groups } = archivedThreadGroups({
      snapshots: [entry(ENV_A, [{ id: "p1", title: "Alpha" }, { id: "p2", title: "Beta" }], [
        wireThread("t1", "p1", { createdAt: "2026-01-01T00:00:00.000Z" }),
        wireThread("t2", "p1", { createdAt: "2026-01-02T00:00:00.000Z" }),
        wireThread("t3", "p2", { createdAt: "2026-01-03T00:00:00.000Z" }),
      ])],
      scope: allScope,
      projectGroups: [],
      environments: [{ environmentId: ENV_A, label: "Laptop" }],
    });
    expect(groups.map((group) => group.firstRow)).toEqual([0, 2]);
  });

  const logical = [{
    projectKey: "logical:t3",
    displayName: "T3 Code",
    memberProjects: [member(ENV_A, "p1"), member(ENV_B, "q1")],
  }];
  const twoEnvironments: ArchivedSnapshotEntry[] = [
    entry(ENV_A, [{ id: "p1", title: "t3-checkout-a" }], [wireThread("a1", "p1", { createdAt: "2026-01-01T00:00:00.000Z" })]),
    entry(ENV_B, [{ id: "q1", title: "t3-checkout-b" }], [wireThread("b1", "q1", { createdAt: "2026-01-02T00:00:00.000Z" })]),
  ];
  const environments = [{ environmentId: ENV_A, label: "Laptop" }, { environmentId: ENV_B, label: "Server" }];

  test("with several environments a logical project merges its checkouts under its display name", () => {
    const result = archivedThreadGroups({ snapshots: twoEnvironments, scope: allScope, projectGroups: logical, environments });
    expect(result.hasMultipleEnvironments).toBe(true);
    expect(result.groups.map((group) => [group.key, group.title, group.threads.map((thread) => String(thread.id))])).toEqual([
      ["logical:t3", "T3 Code", ["b1", "a1"]],
    ]);
  });

  test("with one environment a logical project is not merged: groups stay physical and use the project title", () => {
    const result = archivedThreadGroups({ snapshots: [twoEnvironments[0]!], scope: allScope, projectGroups: logical, environments });
    expect(result.hasMultipleEnvironments).toBe(false);
    expect(result.groups.map((group) => [group.key, group.title])).toEqual([["env-a:p1", "t3-checkout-a"]]);
  });

  test("a thread's environment label is `primary (secondary)` when environments share a name", () => {
    const { groups } = archivedThreadGroups({
      snapshots: twoEnvironments,
      scope: allScope,
      projectGroups: [],
      environments: [
        { environmentId: ENV_A, label: "Machine", displayUrl: "https://one.example" },
        { environmentId: ENV_B, label: "Machine", displayUrl: "https://two.example" },
      ],
    });
    expect(groups.flatMap((group) => group.threads.map((thread) => [String(thread.id), thread.environmentLabel]))).toEqual([
      ["a1", "Machine (one.example)"],
      ["b1", "Machine (two.example)"],
    ]);
    const plain = archivedThreadGroups({ snapshots: twoEnvironments, scope: allScope, projectGroups: [], environments });
    expect(plain.groups.flatMap((group) => group.threads.map((thread) => thread.environmentLabel))).toEqual(["Laptop", "Server"]);
  });
});

interface Fixture {
  readonly deps: ArchivedThreadsDependencies;
  readonly views: ArchivedThreadsView[];
  readonly notices: SettingsNotice[];
  readonly calls: unknown[];
  readonly controller: ReturnType<typeof createArchivedThreads>;
  readonly watchers: Map<string, (state: ArchivedThreadSnapshotsState) => void>;
  readonly unwatched: string[];
  readonly confirms: ConfirmRequest[];
}

function fixture(
  options: {
    scopes?: readonly string[];
    confirmThreadDelete?: boolean;
    confirmAnswer?: boolean | Promise<boolean>;
    unarchive?: () => Promise<ProviderCommandResult<unknown>> | ProviderCommandResult<unknown>;
    deleteThread?: () => Promise<ProviderCommandResult<unknown>> | ProviderCommandResult<unknown>;
  } = {},
): Fixture {
  const views: ArchivedThreadsView[] = [];
  const notices: SettingsNotice[] = [];
  const calls: unknown[] = [];
  const watchers = new Map<string, (state: ArchivedThreadSnapshotsState) => void>();
  const unwatched: string[] = [];
  const confirms: ConfirmRequest[] = [];
  const session = AsyncResult.success({
    authenticated: true,
    scopes: options.scopes ?? ["orchestration:operate"],
    role: "client",
  } as unknown as AuthSessionState);
  const ok: ProviderCommandResult<unknown> = { _tag: "Success", value: {} };
  const deps: ArchivedThreadsDependencies = {
    watch: (key, onChange) => {
      calls.push(["watch", key]);
      watchers.set(key, onChange);
      return () => unwatched.push(key);
    },
    refresh: (environmentId) => calls.push(["refresh", environmentId]),
    unarchive: async (request) => {
      calls.push(["unarchive", request]);
      return (await options.unarchive?.()) ?? ok;
    },
    deleteThread: async (request) => {
      calls.push(["delete", request]);
      return (await options.deleteThread?.()) ?? ok;
    },
    readSessionState: () => session,
    confirmThreadDelete: () => options.confirmThreadDelete ?? true,
    confirm: async (request) => {
      confirms.push(request);
      return options.confirmAnswer ?? true;
    },
    notify: (notice) => notices.push(notice),
    publish: (view) => views.push(view),
  };
  const controller = createArchivedThreads(deps);
  return { deps, views, notices, calls, controller, watchers, unwatched, confirms };
}

const failure = (error: unknown, interrupted = false): ProviderCommandResult<unknown> => ({
  _tag: "Failure",
  cause: interrupted ? Cause.interrupt() : Cause.fail(error),
  ...(interrupted ? { interrupted: true } : {}),
});

describe("archived threads controller", () => {
  test("sync watches the scope's key, re-keys on a new scope and stops with null (web `useArchivedThreadSnapshots`)", () => {
    const { controller, calls, watchers, unwatched, views } = fixture();
    controller.sync([ENV_B, ENV_A]);
    controller.sync([ENV_A, ENV_B]);
    expect(calls).toEqual([["watch", "env-a\u001fenv-b"]]);
    watchers.get("env-a\u001fenv-b")?.({ snapshots: [], error: null, isLoading: false });
    expect(views.at(-1)).toEqual({ environmentKey: "env-a\u001fenv-b", snapshots: [], error: null, isLoading: false, pending: [] });
    controller.sync([ENV_A]);
    expect(unwatched).toEqual(["env-a\u001fenv-b"]);
    expect(calls.at(-1)).toEqual(["watch", "env-a"]);
    controller.sync(null);
    expect(unwatched).toEqual(["env-a\u001fenv-b", "env-a"]);
    expect(views.at(-1)).toEqual(IDLE_ARCHIVED_THREADS);
  });

  test("Unarchive sends cmd.thread.unarchive for the thread, then refreshes its environment and the whole scope (web `unarchiveThread` + panel)", async () => {
    const { controller, calls, notices } = fixture();
    controller.sync([ENV_A, ENV_B]);
    calls.length = 0;
    await controller.actions.unarchive("env-b", "thread-1");
    expect(calls).toEqual([
      ["unarchive", { environmentId: "env-b", input: { threadId: "thread-1" } }],
      ["refresh", "env-b"],
      ["refresh", "env-a"],
      ["refresh", "env-b"],
    ]);
    expect(notices).toEqual([]);
  });

  test("Unarchive without the operate scope runs nothing and reports web's message", async () => {
    const { controller, calls, notices } = fixture({ scopes: [] });
    controller.sync([ENV_A]);
    calls.length = 0;
    await controller.actions.unarchive("env-a", "thread-1");
    expect(calls).toEqual([]);
    expect(notices).toEqual([{ level: "error", title: "Failed to unarchive thread", description: "This connection cannot change threads or projects." }]);
  });

  test("Delete without the operate scope checks the scope before asking and reports web's message", async () => {
    const { controller, calls, notices, confirms } = fixture({ scopes: [] });
    controller.sync([ENV_A]);
    calls.length = 0;
    await controller.actions.delete("env-a", "thread-1", "Fix bug");
    expect(confirms).toEqual([]);
    expect(calls).toEqual([]);
    expect(notices).toEqual([{ level: "error", title: "Failed to delete thread", description: "This connection cannot change threads." }]);
  });

  test("Delete asks with web's text, then sends cmd.thread.delete and refreshes (web `confirmAndDeleteThread`)", async () => {
    const { controller, calls, confirms } = fixture();
    controller.sync([ENV_A]);
    calls.length = 0;
    await controller.actions.delete("env-a", "thread-1", "Fix bug");
    expect(confirms).toEqual([{
      title: "Delete thread",
      message: 'Delete thread "Fix bug"?\nThis permanently clears conversation history for this thread.',
      confirmLabel: "Delete",
      destructive: true,
    }]);
    expect(calls).toEqual([
      ["delete", { environmentId: "env-a", input: { threadId: "thread-1" } }],
      ["refresh", "env-a"],
      ["refresh", "env-a"],
    ]);
  });

  test("a cancelled confirm deletes nothing but still refreshes the scope, as web's success(undefined) does", async () => {
    const { controller, calls, notices } = fixture({ confirmAnswer: false });
    controller.sync([ENV_A]);
    calls.length = 0;
    await controller.actions.delete("env-a", "thread-1", "Fix bug");
    expect(calls).toEqual([["refresh", "env-a"]]);
    expect(notices).toEqual([]);
  });

  test("with the Delete confirmation setting off the thread is deleted without asking", async () => {
    const { controller, calls, confirms } = fixture({ confirmThreadDelete: false });
    controller.sync([ENV_A]);
    calls.length = 0;
    await controller.actions.delete("env-a", "thread-1", "Fix bug");
    expect(confirms).toEqual([]);
    expect(calls[0]).toEqual(["delete", { environmentId: "env-a", input: { threadId: "thread-1" } }]);
  });

  test("a failed command reports web's title and the error's message and does not refresh", async () => {
    const { controller, calls, notices } = fixture({ deleteThread: () => failure(new Error("rpc failed")), unarchive: () => failure(new Error("gone")) });
    controller.sync([ENV_A]);
    calls.length = 0;
    await controller.actions.unarchive("env-a", "thread-1");
    await controller.actions.delete("env-a", "thread-1", "Fix bug");
    expect(calls.filter((call) => (call as unknown[])[0] === "refresh")).toEqual([]);
    expect(notices).toEqual([
      { level: "error", title: "Failed to unarchive thread", description: "gone" },
      { level: "error", title: "Failed to delete thread", description: "rpc failed" },
    ]);
  });

  test("a failure that is not an Error reads \"An error occurred.\"", async () => {
    const { controller, notices } = fixture({ unarchive: () => failure({ oops: true }) });
    controller.sync([ENV_A]);
    await controller.actions.unarchive("env-a", "thread-1");
    expect(notices.at(-1)?.description).toBe("An error occurred.");
  });

  test("an interrupted command reports nothing", async () => {
    const { controller, notices } = fixture({ unarchive: () => failure(undefined, true) });
    controller.sync([ENV_A]);
    await controller.actions.unarchive("env-a", "thread-1");
    expect(notices).toEqual([]);
  });

  test("a thread is locked while its action runs: a second action is ignored and the key is published as pending", async () => {
    let release: (result: ProviderCommandResult<unknown>) => void = () => undefined;
    const gate = new Promise<ProviderCommandResult<unknown>>((resolve) => (release = resolve));
    const { controller, calls, views } = fixture({ unarchive: () => gate });
    controller.sync([ENV_A]);
    calls.length = 0;
    const first = controller.actions.unarchive("env-a", "thread-1");
    await controller.actions.delete("env-a", "thread-1", "Fix bug");
    await controller.actions.unarchive("env-a", "thread-1");
    expect(views.at(-1)?.pending).toEqual(["env-a:thread-1"]);
    expect(calls.filter((call) => (call as unknown[])[0] === "unarchive")).toHaveLength(1);
    expect(calls.filter((call) => (call as unknown[])[0] === "delete")).toHaveLength(0);
    release({ _tag: "Success", value: {} });
    await first;
    expect(views.at(-1)?.pending).toEqual([]);
  });

  test("another thread is not locked by a running action", async () => {
    let release: (result: ProviderCommandResult<unknown>) => void = () => undefined;
    const gate = new Promise<ProviderCommandResult<unknown>>((resolve) => (release = resolve));
    const { controller, calls } = fixture({ unarchive: () => gate });
    controller.sync([ENV_A]);
    calls.length = 0;
    const first = controller.actions.unarchive("env-a", "thread-1");
    const second = controller.actions.unarchive("env-a", "thread-2");
    expect(calls.filter((call) => (call as unknown[])[0] === "unarchive")).toHaveLength(2);
    release({ _tag: "Success", value: {} });
    await Promise.all([first, second]);
  });
});

describe("filterArchivedThreadGroups (web ArchivedThreadsPanel `filteredGroups`)", () => {
  const page = archivedThreadGroups({
    snapshots: [
      entry(ENV_A, [{ id: "p1", title: "Alpha", workspaceRoot: "/work/alpha-repo" }, { id: "p2", title: "Beta", workspaceRoot: "/work/beta" }], [
        wireThread("t1", "p1", { createdAt: "2026-01-02T00:00:00.000Z", title: "Fix the login redirect" }),
        wireThread("t2", "p1", { createdAt: "2026-01-01T00:00:00.000Z", title: "Bump dependencies" }),
        wireThread("t3", "p2", { createdAt: "2026-01-03T00:00:00.000Z", title: "Draw charts" }),
      ]),
    ],
    scope: allScope,
    projectGroups: [],
    environments: [{ environmentId: ENV_A, label: "Laptop" }],
  });
  const shown = (query: string) =>
    filterArchivedThreadGroups(page, query).map((group) => [group.title, group.threads.map((thread) => String(thread.id)), group.firstRow]);

  test("a blank query keeps everything in archive order", () => {
    expect(shown("  ")).toEqual([["Alpha", ["t1", "t2"], 0], ["Beta", ["t3"], 2]]);
  });

  test("a thread title, a group title or a workspace path matches; other groups drop out", () => {
    expect(shown("login")).toEqual([["Alpha", ["t1"], 0]]);
    expect(shown("beta")).toEqual([["Beta", ["t3"], 0]]);
    expect(shown("alpha-repo")).toEqual([["Alpha", ["t1", "t2"], 0]]);
  });

  test("a mistyped word is tried only when nothing matches strongly", () => {
    expect(shown("dependancies")).toEqual([["Alpha", ["t2"], 0]]);
    expect(shown("zzzz")).toEqual([]);
  });

  test("the environment's name matches only while the list spans environments", () => {
    expect(shown("laptop")).toEqual([]);
  });
});
