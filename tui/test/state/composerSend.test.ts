/**
 * What a composer send writes, as pure planning (`state/composerSend.ts`). Web's sources:
 * `useComposerSend.ts` (title seed, dispatch mode, fresh arm, advance), `ChatView.tsx`
 * `persistThreadSettingsForNextTurn` (pre-send writes) and `ChatView.logic.ts` `planComposerTurn`.
 */
import { describe, expect, test } from "bun:test";

import {
  composerSendTitle,
  composerTurnDispatchMode,
  createFreshSessionArms,
  planAdvanceAfterSend,
  planThreadSettingsWrites,
  resolveComposerModel,
  resolveThreadMetadataUpdateForNextTurn,
} from "../../src/state/composerSend.ts";
import { DEFAULT_CLIENT_SETTINGS, T3Connection } from "../../src/t3-bridge/index.ts";
import type { TuiAppState } from "../../src/ui/types.ts";
import { createBaseState } from "../ui/testUtils.ts";

describe("title seed (web deriveComposerSendTitle -> deriveThreadTitleSeed)", () => {
  test("is the client-runtime seed of the message text, truncated like web", () => {
    const text = "  fix   the\n flaky   test in   auth  ";
    expect(composerSendTitle({ text, attachments: [] })).toBe(
      T3Connection.Operations.deriveThreadTitleSeed({ text: "fix the flaky test in auth", attachments: [] }),
    );
    expect(composerSendTitle({ text, attachments: [] })).toBe("fix the flaky test in auth");
    const long = "word ".repeat(60);
    const seed = composerSendTitle({ text: long, attachments: [] });
    expect(seed.length).toBeLessThan(long.length);
    expect(seed).toBe(T3Connection.Operations.deriveThreadTitleSeed({ text: long.trim(), attachments: [] }));
  });

  test("an attachment-only message is titled from its attachments, never 'New thread' for an image", () => {
    expect(composerSendTitle({ text: "", attachments: [{ type: "image", name: "shot.png" }] })).toBe("Attached image");
    expect(composerSendTitle({ text: "", attachments: [{ type: "file", name: "notes.md" }] })).toBe("File: notes.md");
    expect(composerSendTitle({ text: "", attachments: [] })).toBe("New thread");
  });
});

describe("dispatch mode (web planComposerTurn)", () => {
  test("a fresh session never steers or restarts: it queues", () => {
    expect(composerTurnDispatchMode({ dispatchMode: "steer", freshContext: true })).toBe("queue");
    expect(composerTurnDispatchMode({ dispatchMode: "restart", freshContext: true })).toBe("queue");
    expect(composerTurnDispatchMode({ dispatchMode: "queue", freshContext: true })).toBe("queue");
    expect(composerTurnDispatchMode({ dispatchMode: "auto", freshContext: true })).toBe("auto");
  });

  test("without a fresh session the mode passes through; no mode is 'auto' like web's default parameter", () => {
    expect(composerTurnDispatchMode({ dispatchMode: "steer", freshContext: false })).toBe("steer");
    expect(composerTurnDispatchMode({ dispatchMode: "queue", freshContext: false })).toBe("queue");
    expect(composerTurnDispatchMode({ dispatchMode: null, freshContext: false })).toBe("auto");
  });
});

describe("pre-send writes for an existing thread (web persistThreadSettingsForNextTurn)", () => {
  const thread = {
    runtimeMode: "approval-required" as const,
    interactionMode: "plan" as const,
    modelSelection: { instanceId: "codex", model: "gpt-5" } as never,
    branch: "main" as string | null,
  };

  test("a runtime mode that differs is set, then an interaction mode that differs is set to default", () => {
    expect(planThreadSettingsWrites({ thread, runtimeMode: "full-access" })).toEqual([
      { command: "setRuntimeMode", input: { runtimeMode: "full-access" } },
      { command: "setInteractionMode", input: { interactionMode: "default" } },
    ]);
  });

  test("equal modes write nothing", () => {
    expect(
      planThreadSettingsWrites({ thread: { ...thread, runtimeMode: "full-access", interactionMode: "default" }, runtimeMode: "full-access" }),
    ).toEqual([]);
  });

  test("a changed branch writes thread metadata first, and clears the worktree path (web metadata update)", () => {
    expect(
      planThreadSettingsWrites({
        thread: { ...thread, runtimeMode: "full-access", interactionMode: "default" },
        runtimeMode: "full-access",
        branch: "feature/x",
      }),
    ).toEqual([{ command: "updateMetadata", input: { branch: "feature/x", worktreePath: null } }]);
  });

  test("resolveThreadMetadataUpdateForNextTurn: null unless the model selection or branch changed", () => {
    const current = { instanceId: "codex", model: "gpt-5", options: [{ id: "effort", value: "high" }] } as never;
    expect(resolveThreadMetadataUpdateForNextTurn({ currentModelSelection: current, currentBranch: "main" })).toBeNull();
    expect(
      resolveThreadMetadataUpdateForNextTurn({ currentModelSelection: current, nextModelSelection: current, currentBranch: "main", nextBranch: "main" }),
    ).toBeNull();
    const next = { instanceId: "codex", model: "gpt-6" } as never;
    expect(
      resolveThreadMetadataUpdateForNextTurn({ currentModelSelection: current, nextModelSelection: next, currentBranch: null }),
    ).toEqual({ modelSelection: next });
    expect(
      resolveThreadMetadataUpdateForNextTurn({ currentModelSelection: current, nextModelSelection: next, currentBranch: null, nextBranch: "b" }),
    ).toEqual({ modelSelection: next, branch: "b", worktreePath: null });
  });
});

describe("fresh session arms (web freshSessionArms.ts)", () => {
  test("arm/read/disarm per thread; disarming with a stale arm leaves a newer arm in place", () => {
    let now = 100;
    const arms = createFreshSessionArms(() => now);
    expect(arms.read("env:t1")).toBeUndefined();
    arms.arm("env:t1");
    const first = arms.read("env:t1");
    expect(first).toBe(100);
    now = 200;
    arms.arm("env:t1");
    // A send read arm 100 and is in flight; the user armed again meanwhile. That arm belongs to the next message.
    arms.disarm("env:t1", first);
    expect(arms.read("env:t1")).toBe(200);
    arms.disarm("env:t1", 200);
    expect(arms.read("env:t1")).toBeUndefined();
    arms.arm("env:t2");
    arms.disarm("env:t2");
    expect(arms.read("env:t2")).toBeUndefined();
  });
});

describe("the composer's model (what the chip shows is what a send uses)", () => {
  const options = [
    { provider: "claude", providerLabel: "Claude", model: "opus", label: "Opus", isUnavailable: true },
    { provider: "codex", providerLabel: "Codex", model: "gpt-5", label: "GPT-5" },
  ] as never;
  const withModels = (patch: Partial<TuiAppState>): TuiAppState => {
    const base = createBaseState();
    return { ...base, ...patch, settings: { ...base.settings, providerModels: options, availableModels: ["opus", "gpt-5"], ...(patch.settings ?? {}) } };
  };

  test("explicit controls win", () => {
    expect(resolveComposerModel(withModels({ composerControls: { provider: "codex", model: "gpt-5", runtimeMode: "full-access", interactionMode: "default" } }))).toEqual({
      provider: "codex",
      model: "gpt-5",
    });
  });

  test("with no controls it is the first model that is available, not 'default' and not an unavailable one", () => {
    expect(resolveComposerModel(withModels({ composerControls: { runtimeMode: "full-access", interactionMode: "default" } }))).toEqual({
      provider: "codex",
      model: "gpt-5",
    });
  });

  test("no models at all is undefined", () => {
    const base = createBaseState();
    expect(resolveComposerModel({ ...base, settings: { ...base.settings, providerModels: [], availableModels: [] } })).toBeUndefined();
  });
});

const BASE = "2026-01-01T00:00:00.000Z";
const rawThread = (id: string, overrides: Record<string, unknown> = {}) =>
  ({
    environmentId: "env", id, projectId: "p1", title: id, providerInstanceId: "codex",
    modelSelection: { instanceId: "codex", model: "gpt-5" }, runtimeMode: "full-access", interactionMode: "default",
    branch: null, worktreePath: null, lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null, linkOrigin: null, delegatedFrom: null, handoff: null, workflowRun: null, activeProviderThreadId: null,
    latestRun: null, runtime: null, latestUserMessageAt: null, latestUserAuthoredMessageAt: null, hasPendingApprovals: false,
    hasPendingUserInput: false, hasActionableProposedPlan: false, pendingBackgroundTasks: [], providerInstanceHistory: [],
    goal: null, itemCount: 0, visibleItemCount: 0, createdAt: BASE, updatedAt: BASE, archivedAt: null, settledOverride: "active",
    settledAt: null, unsettledAt: BASE, snoozedUntil: null, snoozedAt: null, pinnedAt: null, pinOrderKey: null,
    activeOrderKey: null, pullRequests: [], deletedAt: null, source: null, ...overrides,
  }) as never;
const rawProject = {
  id: "p1", environmentId: "env", title: "Repo", workspaceRoot: "/w", repositoryIdentity: null, defaultModelSelection: null,
  scripts: [], pinnedAt: null, archivedAt: null, createdAt: BASE, updatedAt: BASE,
} as never;
const sidebarState = (activeThreadId: string, threads: readonly unknown[]): TuiAppState =>
  ({
    ...createBaseState(), projects: [], threads: [], activeProjectId: "p1", activeThreadId,
    rawProjects: [rawProject], rawThreadShells: threads, clientSettings: DEFAULT_CLIENT_SETTINGS,
  }) as never;

describe("send-and-next (web planAdvanceToNextThread: sidebar order, skips settled/snoozed, no wrap, else a new thread)", () => {
  // Sidebar order is by recency: a, b, e. Settled c and snoozed d are parked, so web skips them.
  const threads = [
    rawThread("a", { updatedAt: "2026-01-05T00:00:00.000Z" }),
    rawThread("b", { updatedAt: "2026-01-04T00:00:00.000Z" }),
    rawThread("c", { updatedAt: "2026-01-03T00:00:00.000Z", settledOverride: "settled", settledAt: BASE }),
    rawThread("d", { updatedAt: "2026-01-02T00:00:00.000Z", snoozedUntil: "9999-12-31T23:59:59.000Z", snoozedAt: BASE }),
    rawThread("e", { updatedAt: "2026-01-01T00:00:00.000Z" }),
  ];

  test("moves to the thread after the sent one in the sidebar order", () => {
    expect(planAdvanceAfterSend(sidebarState("a", threads), "next", "a")).toEqual({ kind: "thread", threadId: "b", projectId: "p1" });
    expect(planAdvanceAfterSend(sidebarState("b", threads), "next", "b")).toEqual({ kind: "thread", threadId: "e", projectId: "p1" });
  });

  test("at the end of the list it does not wrap: it opens a new thread in the project", () => {
    expect(planAdvanceAfterSend(sidebarState("e", threads), "next", "e")).toEqual({ kind: "draft", projectId: "p1" });
  });

  test("other intents do not advance; 'background' opens a fresh draft in the project", () => {
    const state = sidebarState("a", threads);
    expect(planAdvanceAfterSend(state, "foreground", "a")).toBeNull();
    expect(planAdvanceAfterSend(state, "alternate", "a")).toBeNull();
    expect(planAdvanceAfterSend(state, "background", "a")).toEqual({ kind: "draft", projectId: "p1" });
  });
});
