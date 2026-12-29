/**
 * What a composer send writes, through the real runtime (`createLiveTuiStore`) with recorded commands.
 * Web's call sites: `useComposerSend.ts` (`startThreadTurn`, title seed, fresh arm, advance),
 * `ChatView.tsx` `persistThreadSettingsForNextTurn` (`thread.runtime-mode.set`, `thread.interaction-mode.set`)
 * and the `AuthOrchestrationOperateScope` gate at the top of `onSend`.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { DateTime } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";

const shell = (id: string, overrides: Record<string, unknown> = {}) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "approval-required", interactionMode: "plan",
  runtime: { mode: "sandbox", providerInstanceId: "codex" }, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [], ...overrides,
});

const providers = [{
  instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, installed: true, version: null,
  auth: { status: "authenticated" }, checkedAt: BASE, slashCommands: [], skills: [],
  models: [{ slug: "gpt-5", name: "GPT-5" }, { slug: "gpt-6", name: "GPT-6" }],
}];

const config = (capabilities: Record<string, unknown> = { freshContext: true }) => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers,
});

const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};

const payload = (text: string, dispatchMode: "queue" | "steer" | null = null) => ({
  text, providerText: text, attachments: [], context: { version: 1 as const, records: [] }, dispatchMode,
});

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

function mounted(options: {
  readonly permissions?: readonly string[];
  readonly capabilities?: Record<string, unknown>;
  readonly threads?: readonly Record<string, unknown>[];
  readonly messages?: number;
} = {}) {
  live = isolatedLiveStore("t3-composer-send");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config(options.capabilities) }, options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make((options.threads ?? [shell("t1")]) as never));
  const messageCount = options.messages ?? 0;
  const original = services.threadDetails.threadAtom;
  Reflect.set(services.threadDetails, "threadAtom", (ref: { readonly environmentId: string; readonly threadId: string }) =>
    messageCount === 0
      ? original(ref as never)
      : Atom.make({
          projection: {
            thread: { id: ref.threadId, projectId: "p-a", title: "t", modelSelection: { instanceId: "codex", model: "gpt-5" }, branch: null, worktreePath: null, lineage: { parentThreadId: null }, updatedAt: DateTime.makeUnsafe(BASE) },
            messages: Array.from({ length: messageCount }, (_, index) => ({ id: `m${index}`, role: index % 2 === 0 ? "user" : "assistant", text: "hi" })),
            providerThreads: [], providerTurns: [], subagents: [],
          },
        }) as never,
  );
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  const record = (command: string, reply?: (request: any) => Effect.Effect<unknown, unknown>) => {
    recordCommand(services.commands, command, (request) => {
      calls.push({ command, request });
      return reply?.(request) ?? Effect.succeed(undefined);
    });
  };
  for (const command of ["startTurn", "setRuntimeMode", "setInteractionMode", "updateMetadata"]) record(command);
  refreshProjection(store);
  store.actions.selectThread("t1");
  return { store, services, calls, record };
}

describe("an existing thread's send writes what web writes", () => {
  test("a changed runtime mode is written (thread.runtime-mode.set), then interaction mode back to default, then the turn starts", async () => {
    const { store, calls } = mounted();
    store.actions.setRuntimeMode?.("full-access");
    await store.actions.submitComposerPayload?.(payload("fix the flaky test"));
    expect(calls.map((call) => call.command)).toEqual(["setRuntimeMode", "setInteractionMode", "startTurn"]);
    expect(calls[0]!.request).toMatchObject({ environmentId: "env-a", input: { threadId: "t1", runtimeMode: "full-access" } });
    expect(typeof calls[0]!.request.input.createdAt).toBe("string");
    expect(calls[1]!.request).toMatchObject({ environmentId: "env-a", input: { threadId: "t1", interactionMode: "default" } });
    expect(calls[2]!.request).toMatchObject({
      environmentId: "env-a",
      input: {
        threadId: "t1",
        message: { role: "user", text: "fix the flaky test", attachments: [] },
        modelSelection: { instanceId: "codex", model: "gpt-5" },
        titleSeed: "fix the flaky test",
        runtimeMode: "full-access",
        interactionMode: "default",
        dispatchMode: "auto",
      },
    });
    expect(calls[2]!.request.input.freshContext).toBeUndefined();
  });

  test("modes equal to the thread's are not written: only the turn starts", async () => {
    const { store, calls } = mounted({ threads: [shell("t1", { runtimeMode: "full-access", interactionMode: "default" })] });
    await store.actions.submitComposerPayload?.(payload("hello"));
    expect(calls.map((call) => call.command)).toEqual(["startTurn"]);
    expect(calls[0]!.request.input).toMatchObject({ runtimeMode: "full-access", interactionMode: "default" });
  });

  test("the alternate send reaches startTurn as the opposite dispatch mode (Mod+Enter while a turn runs)", async () => {
    const { store, calls } = mounted({ threads: [shell("t1", { runtimeMode: "full-access", interactionMode: "default" })] });
    await store.actions.submitComposerPayload?.(payload("later", "queue"), { intent: "alternate" });
    expect(calls.at(-1)!.request.input).toMatchObject({ dispatchMode: "queue", titleSeed: "later" });
  });

  test("without orchestration:operate nothing is written or sent, and the user is told", async () => {
    const { store, calls } = mounted({ permissions: ["orchestration:read"] });
    store.actions.setRuntimeMode?.("full-access");
    await store.actions.submitComposerPayload?.(payload("hello"));
    expect(calls).toEqual([]);
    expect(store.getState().statusMessage).toBe("This connection cannot change threads.");
  });

  test("a failed pre-send write aborts the send (web: the turn never starts) and reports it", async () => {
    const { store, calls, record } = mounted();
    record("setRuntimeMode", () => Effect.fail(new Error("server said no")));
    store.actions.setRuntimeMode?.("full-access");
    await store.actions.submitComposerPayload?.(payload("hello"));
    expect(calls.map((call) => call.command)).toEqual(["setRuntimeMode"]);
    expect(store.getState().statusMessage).toContain("server said no");
  });
});

describe("/clear arms a fresh provider session (web armFreshSession)", () => {
  test("needs a started conversation and the server's freshContext capability", () => {
    const empty = mounted({ messages: 0 });
    expect(empty.store.actions.clearSession?.()).toBe(false);
    live!.cleanup();
    const unsupported = mounted({ messages: 2, capabilities: {} });
    expect(unsupported.store.actions.clearSession?.()).toBe(false);
  });

  test("the next send carries freshContext:true (a steer becomes a queue) and consumes the arm; /clear itself sends nothing", async () => {
    const { store, calls } = mounted({ messages: 2, threads: [shell("t1", { runtimeMode: "full-access", interactionMode: "default" })] });
    expect(store.actions.clearSession?.()).toBe(true);
    expect(calls).toEqual([]);
    await store.actions.submitComposerPayload?.(payload("start over", "steer"));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.request.input).toMatchObject({ freshContext: true, dispatchMode: "queue" });
    await store.actions.submitComposerPayload?.(payload("and again"));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.request.input.freshContext).toBeUndefined();
  });

  test("a failed send keeps the arm for the retry", async () => {
    const { store, calls, record } = mounted({ messages: 2, threads: [shell("t1", { runtimeMode: "full-access", interactionMode: "default" })] });
    record("startTurn", () => Effect.fail(new Error("offline")));
    store.actions.clearSession?.();
    await store.actions.submitComposerPayload?.(payload("start over"));
    record("startTurn");
    await store.actions.submitComposerPayload?.(payload("start over"));
    expect(calls.map((call) => call.request.input.freshContext)).toEqual([true, true]);
  });
});

describe("send-and-next moves on after the send (web advanceToNextThread)", () => {
  const threads = [
    shell("t1", { runtimeMode: "full-access", interactionMode: "default", updatedAt: "2026-01-05T00:00:00.000Z" }),
    shell("t2", { runtimeMode: "full-access", interactionMode: "default", updatedAt: "2026-01-04T00:00:00.000Z" }),
  ];

  test("intent next selects the following thread once the turn started", async () => {
    const { store, calls } = mounted({ threads });
    await store.actions.submitComposerPayload?.(payload("go"), { intent: "next" });
    expect(calls.map((call) => call.command)).toEqual(["startTurn"]);
    expect(store.getState().activeThreadId).toBe("t2");
  });

  test("a failed send stays on the thread", async () => {
    const { store, record } = mounted({ threads });
    record("startTurn", () => Effect.fail(new Error("offline")));
    await store.actions.submitComposerPayload?.(payload("go"), { intent: "next" });
    expect(store.getState().activeThreadId).toBe("t1");
  });

  test("at the end of the list it opens a new thread draft in the project", async () => {
    const { store } = mounted({ threads });
    store.actions.selectThread("t2");
    await store.actions.submitComposerPayload?.(payload("go"), { intent: "next" });
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft?.projectId).toBe("p-a");
  });
});

describe("send-and-new-thread (web: submissionIntent 'background' on an existing thread)", () => {
  test("the turn starts, then a fresh draft opens in the thread's project", async () => {
    const { store, calls } = mounted({ threads: [shell("t1", { runtimeMode: "full-access", interactionMode: "default" })] });
    await store.actions.submitComposerPayload?.(payload("go on"), { intent: "background" });
    expect(calls.map((call) => call.command)).toEqual(["startTurn"]);
    expect(store.getState().activeThreadId).toBeNull();
    expect(store.getState().activeDraft).toMatchObject({ projectId: "p-a", environmentId: "env-a" });
  });
});

describe("the first send of a draft launches the thread with web's title seed", () => {
  test("startTurn gets titleSeed and a bootstrap whose title is the seed (launchThread: title=seed, generateTitle:true)", async () => {
    const { store, calls } = mounted();
    store.actions.createThread?.("p-a");
    expect(store.getState().activeDraft).not.toBeNull();
    store.actions.createThreadWithOptions?.({
      projectId: "p-a",
      environmentId: "env-a",
      title: "New thread",
      titleSeed: "Build the thing",
      initialPrompt: "Build the thing   now",
      providerText: "Build the thing   now",
      envMode: "local",
    });
    expect(calls.map((call) => call.command)).toEqual(["startTurn"]);
    const { input } = calls[0]!.request;
    expect(input).toMatchObject({
      titleSeed: "Build the thing",
      runtimeMode: "full-access",
      interactionMode: "default",
      dispatchMode: "auto",
      bootstrap: { createThread: { projectId: "p-a", title: "Build the thing", interactionMode: "default" } },
    });
  });
});

describe("`:name` reads the skill file (web `insertSkillText` with `providerSkillInstructions`)", () => {
  test("the file's text without its frontmatter; a truncated, missing or empty file is refused with web's copy", async () => {
    const { store, services } = mounted();
    store.actions.selectThread("t1");
    refreshProjection(store);
    let file: Record<string, unknown> = { contents: "---\nname: review\n---\nCheck the diff.", exists: true, truncated: false };
    const reads: unknown[] = [];
    Reflect.set(services.projectCommands, "readFile", (target: unknown) => {
      reads.push(target);
      return Atom.make(AsyncResult.success(file)) as never;
    });
    const read = () => store.actions.readSkillInstructions!({ cwd: "/work/repo", path: "/skills/review/SKILL.md" });
    expect(await read()).toBe("Check the diff.");
    expect(reads).toContainEqual({ environmentId: "env-a", input: { cwd: "/work/repo", relativePath: "/skills/review/SKILL.md" } });
    for (const refused of [{ truncated: true }, { exists: false }, { contents: "---\nname: review\n---\n" }]) {
      file = { contents: "x", exists: true, truncated: false, ...refused };
      expect(await read()).toBeNull();
      expect(store.getState().statusMessage).toBe("Couldn't insert skill instructions. Choose a complete, readable local skill file.");
    }
  });
});

describe("forkLatest (web `forkLatest` with `latestForkTargetAtom` and `resolveLatestForkTarget`)", () => {
  test("forks the latest reply once the composer gives the command up, and says when nothing can be forked", async () => {
    const { store, services, calls, record } = mounted();
    record("forkFromRun");
    let target: unknown = { sourceThreadId: "t1", runId: "run-9" };
    Reflect.set(services.threadDetails, "latestForkTargetAtom", () => Atom.make(target));
    store.actions.selectThread("t1");
    refreshProjection(store);
    expect(store.getState().forkAvailable).toBe(true);
    let consumed = 0;
    await store.actions.forkLatest!(() => (consumed += 1) > 0);
    expect(consumed).toBe(1);
    expect(calls.find((call) => call.command === "forkFromRun")!.request.input).toMatchObject({ sourceThreadId: "t1", runId: "run-9" });
    target = null;
    calls.length = 0;
    await store.actions.forkLatest!(() => (consumed += 1) > 0);
    expect([consumed, calls.length]).toEqual([1, 0]);
    expect(store.getState().statusMessage).toBe("Cannot fork from the last response.");
  });
});
