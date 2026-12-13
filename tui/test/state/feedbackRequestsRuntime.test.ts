/**
 * The agent's feedback request through the real runtime (`createLiveTuiStore`): Send and Don't send must reach
 * the command web's `FeedbackRequestCard.tsx` calls (`serverEnvironment.answerFeedbackRequest`, the
 * `agentFeedback.answerRequest` RPC) with its payload, for the thread's environment, under the same permission
 * gate (`orchestration:operate`, read from the command's own `requiredScopes`).
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { AgentFeedbackRequestError, DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const shell = {
  environmentId: "env-a",
  id: "thread-a",
  projectId: "project-a",
  title: "Feedback thread",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  modelSelection: { provider: "claude", model: "sonnet", instanceId: "claude-main" },
  runtimeMode: "approval-required",
  runtime: null,
  providerInstanceHistory: [],
  pendingBackgroundTasks: [],
  issues: [],
  pullRequests: [],
  linkedPullRequest: null,
  branchPullRequest: null,
  settledOverride: null,
  settledAt: null,
  snoozedUntil: null,
  lastVisitedAt: null,
  latestRun: null,
  lineage: { parentThreadId: null },
  forkedFrom: null,
  worktreePath: null,
  branch: null,
  activeOrderKey: "a",
  pinOrderKey: "a",
  tags: [],
  archivedAt: null,
  pinnedAt: null,
};

const trace = {
  turns: 2,
  truncated: false,
  entries: [{ turn: 1, type: "user", length: 12, text: "hello there!" }],
};

const feedbackItem = (overrides: Record<string, unknown> = {}) => ({
  type: "feedback_request",
  id: "item-fb",
  threadId: "thread-a",
  runId: "run-1",
  nodeId: null,
  providerThreadId: null,
  createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  feedbackStatus: "pending",
  preview: { kind: "bug", subject: "Shell hangs", expected: "A prompt", actual: "Nothing", workaround: "", trace: null },
  conversationTrace: trace,
  ...overrides,
});

const config = () => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
});

function mounted(options: { readonly permissions?: readonly string[]; readonly items?: readonly unknown[]; readonly visibility?: string } = {}) {
  live = isolatedLiveStore("t3-feedback-request-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config() }, options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell]));
  Reflect.set(services.threadDetails, "visibleTurnItemsAtom", () =>
    Atom.make((options.items ?? [feedbackItem()]).map((item) => ({ visibility: options.visibility ?? "local", item }))),
  );
  refreshProjection(store);
  return { store, services };
}

/** Records `server.answerFeedbackRequest`, keeping the real command's permission table. */
function recordAnswers(services: ReturnType<typeof mounted>["services"], reply?: (request: any) => Effect.Effect<unknown, unknown>) {
  const real = services.server.answerFeedbackRequest;
  const sent = recordCommand(services.server, "answerFeedbackRequest", reply);
  Reflect.set(services.server.answerFeedbackRequest, "requiredScopes", real.requiredScopes);
  return sent;
}

const target = { environmentId: "env-a", threadId: "thread-a", itemId: "item-fb" };

describe("feedback request (FeedbackRequestCard.send)", () => {
  test("Send reaches serverEnvironment.answerFeedbackRequest with the item's ids, without the conversation by default", async () => {
    const { store, services } = mounted();
    const sent = recordAnswers(services);
    expect(await store.actions.feedbackRequest!.answer(target, "send")).toBe(true);
    expect(sent).toEqual([
      { environmentId: "env-a", input: { threadId: "thread-a", turnItemId: "item-fb", answer: "send", includeConversation: false } },
    ]);
  });

  test("Don't send is the decline answer, and the conversation switch is part of the payload", async () => {
    const { store, services } = mounted();
    const sent = recordAnswers(services);
    store.actions.feedbackRequest!.toggleConversation("item-fb");
    expect(store.getState().requestCards?.feedback["item-fb"]?.includeConversation).toBe(true);
    await store.actions.feedbackRequest!.answer(target, "decline");
    expect(sent).toEqual([
      { environmentId: "env-a", input: { threadId: "thread-a", turnItemId: "item-fb", answer: "decline", includeConversation: true } },
    ]);
  });

  test("the switch toggles back off", () => {
    const { store } = mounted();
    store.actions.feedbackRequest!.toggleConversation("item-fb");
    store.actions.feedbackRequest!.toggleConversation("item-fb");
    expect(store.getState().requestCards?.feedback["item-fb"]?.includeConversation).toBe(false);
  });

  test("without the operate scope nothing is sent and the card says so", async () => {
    const { store, services } = mounted({ permissions: [] });
    const sent = recordAnswers(services);
    expect(store.getState().requestCards?.feedback["item-fb"]?.canAnswer).toBe(false);
    expect(await store.actions.feedbackRequest!.answer(target, "send")).toBe(false);
    expect(sent).toEqual([]);
  });

  test("a second answer while one is in flight is dropped, and the card is busy meanwhile", async () => {
    const { store, services } = mounted();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sent = recordAnswers(services, () => Effect.promise(() => gate));
    const first = store.actions.feedbackRequest!.answer(target, "send");
    expect(await store.actions.feedbackRequest!.answer(target, "decline")).toBe(false);
    expect(store.getState().requestCards?.feedback["item-fb"]?.submitting).toBe(true);
    release();
    expect(await first).toBe(true);
    expect(sent).toHaveLength(1);
    expect(store.getState().requestCards?.feedback["item-fb"]?.submitting).toBe(false);
  });

  test("the server's own failure message shows on the card, and a retry clears it", async () => {
    const { store, services } = mounted();
    recordAnswers(services, () => Effect.fail(new AgentFeedbackRequestError({ reason: "already_answered" } as never)));
    expect(await store.actions.feedbackRequest!.answer(target, "send")).toBe(false);
    const error = store.getState().requestCards?.feedback["item-fb"]?.error;
    expect(error).toBe(new AgentFeedbackRequestError({ reason: "already_answered" } as never).message);
    recordAnswers(services);
    await store.actions.feedbackRequest!.answer(target, "send");
    expect(store.getState().requestCards?.feedback["item-fb"]?.error).toBeNull();
  });

  test("any other failure reads 'Could not send your answer. Try again.'", async () => {
    const { store, services } = mounted();
    recordAnswers(services, () => Effect.fail(new Error("socket closed")));
    await store.actions.feedbackRequest!.answer(target, "send");
    expect(store.getState().requestCards?.feedback["item-fb"]?.error).toBe("Could not send your answer. Try again.");
  });

  test("a request that is answered, or pending in the original thread of a fork, offers no answer", async () => {
    const answered = mounted({ items: [feedbackItem({ feedbackStatus: "sent" })] });
    expect(answered.store.getState().requestCards?.feedback["item-fb"]).toBeUndefined();
    live?.cleanup();
    const inherited = mounted({ visibility: "inherited" });
    const sent = recordAnswers(inherited.services);
    expect(await inherited.store.actions.feedbackRequest!.answer(target, "send")).toBe(false);
    expect(sent).toEqual([]);
  });
});
