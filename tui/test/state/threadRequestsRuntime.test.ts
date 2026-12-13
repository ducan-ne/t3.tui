/**
 * Answers to blocked agent requests through the real runtime (`createLiveTuiStore`): each action must reach the
 * command web's `usePendingThreadRequests`, `ChildThreadApprovals` and `SecretRequestCard` call, with its
 * payload, for the right environment, under the same guards.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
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
  title: "Blocked thread",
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

const approval = (requestId: string, overrides: Record<string, unknown> = {}) => ({
  requestId,
  requestKind: "command",
  createdAt: "2026-01-01T00:00:00.000Z",
  detail: "Run the tests",
  responseCapability: "live",
  ...overrides,
});

const userInput = (requestId: string, overrides: Record<string, unknown> = {}) => ({
  requestId,
  createdAt: "2026-01-01T00:00:00.000Z",
  responseCapability: "live",
  dismissible: false,
  questions: [
    { id: "q1", header: "Target", question: "Where to?", options: [{ label: "Staging" }, { label: "Production" }], multiSelect: false },
    { id: "q2", header: "Notes", question: "Anything else?", options: [], multiSelect: false },
  ],
  ...overrides,
});

const secretItem = (overrides: Record<string, unknown> = {}) => ({
  type: "secret_request",
  id: "item-1",
  threadId: "thread-a",
  runId: "run-1",
  nodeId: null,
  createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  label: "Deploy token",
  reason: "Needed to publish",
  secretStatus: "pending",
  ...overrides,
});

const config = (extra: Record<string, unknown> = {}) => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS,
  keybindings: [],
  issues: [],
  providers: [],
  ...extra,
});

interface Mount {
  readonly pending?: Record<string, unknown>;
  readonly children?: readonly unknown[];
  readonly secrets?: readonly unknown[];
  readonly permissions?: readonly string[];
  readonly config?: Record<string, unknown>;
}

/** One blocked thread in `env-a`, its pending requests, child threads and visible secret cards as given. */
function mounted(options: Mount = {}) {
  live = isolatedLiveStore("t3-thread-requests-runtime");
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config(options.config) }, options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell]));
  const pendingAtom = Atom.make((options.pending ?? {}) as Record<string, unknown>);
  Reflect.set(services.threadDetails, "pendingRequestsAtom", (ref: { threadId: string }) =>
    Atom.make((services.registry.get(pendingAtom) as Record<string, unknown>)[ref.threadId] ?? null),
  );
  Reflect.set(services.threads, "childThreadInputsAtom", () => Atom.make((options.children ?? []) as unknown[]));
  Reflect.set(services.threadDetails, "visibleTurnItemsAtom", () =>
    Atom.make((options.secrets ?? []).map((item) => ({ visibility: "local", item }))),
  );
  refreshProjection(store);
  return { store, services };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("approvals (usePendingThreadRequests.onRespondToApproval)", () => {
  test("an approval decision reaches commands.respondToApproval for the thread's environment", async () => {
    const { store, services } = mounted({ pending: { "thread-a": { approvals: [approval("req-1")], userInputs: [] } } });
    const sent = recordCommand(services.commands, "respondToApproval");
    store.actions.respondApproval("req-1", "acceptForSession");
    await settle();
    expect(sent).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", requestId: "req-1", decision: "acceptForSession" } }]);
  });

  test("nothing is sent without the operate scope, or for a request the provider cannot answer", async () => {
    const denied = mounted({ permissions: [], pending: { "thread-a": { approvals: [approval("req-1")], userInputs: [] } } });
    const deniedSent = recordCommand(denied.services.commands, "respondToApproval");
    denied.store.actions.respondApproval("req-1", "accept");
    await settle();
    expect(deniedSent).toEqual([]);
    live?.cleanup();

    const gone = mounted({
      pending: { "thread-a": { approvals: [approval("req-1", { responseCapability: "not_resumable" })], userInputs: [] } },
    });
    const goneSent = recordCommand(gone.services.commands, "respondToApproval");
    gone.store.actions.respondApproval("req-1", "accept");
    await settle();
    expect(goneSent).toEqual([]);
  });

  test("a second answer while one is in flight is dropped, and a failure is kept against the request", async () => {
    const { store, services } = mounted({ pending: { "thread-a": { approvals: [approval("req-1")], userInputs: [] } } });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sent = recordCommand(services.commands, "respondToApproval", () =>
      Effect.promise(() => gate).pipe(Effect.flatMap(() => Effect.fail(new Error("the provider hung up")))),
    );
    store.actions.respondApproval("req-1", "accept");
    store.actions.respondApproval("req-1", "decline");
    await settle();
    expect(sent).toHaveLength(1);
    expect(store.getState().threadRequests?.responding).toEqual(["req-1"]);
    release();
    await settle();
    expect(store.getState().threadRequests?.responding).toEqual([]);
    expect(store.getState().threadRequests?.errors).toEqual({ "req-1": "the provider hung up" });
  });

  test("a failure that is not an Error shows web's 'Failed to submit approval decision.'", async () => {
    const { store, services } = mounted({ pending: { "thread-a": { approvals: [approval("req-1")], userInputs: [] } } });
    recordCommand(services.commands, "respondToApproval", () => Effect.fail("nope"));
    store.actions.respondApproval("req-1", "accept");
    await settle();
    expect(store.getState().threadRequests?.errors).toEqual({ "req-1": "Failed to submit approval decision." });
  });

  test("the oldest pending approval is the one shown (derivePendingApprovals)", () => {
    const { store } = mounted({
      pending: {
        "thread-a": {
          approvals: [approval("late", { createdAt: "2026-01-01T00:00:09.000Z" }), approval("early", { createdAt: "2026-01-01T00:00:01.000Z" })],
          userInputs: [],
        },
      },
    });
    expect(store.getState().pendingApproval?.requestId).toBe("early");
  });

  test("a request without options offers web's four defaults", () => {
    const { store } = mounted({ pending: { "thread-a": { approvals: [approval("req-1")], userInputs: [] } } });
    expect(store.getState().pendingApproval?.options.map((option) => option.decision)).toEqual([
      "cancel",
      "decline",
      "acceptForSession",
      "accept",
    ]);
  });
});

describe("child thread approvals (ChildThreadApprovals)", () => {
  const child = { environmentId: "env-a", id: "child-1", title: "Reviewer", hasPendingApprovals: true };
  const pending = {
    "thread-a": { approvals: [], userInputs: [] },
    "child-1": { approvals: [approval("child-req", { detail: "Edit the lockfile" })], userInputs: [] },
  };

  test("an approval a child thread raised is listed on the parent with its title", () => {
    const { store } = mounted({ pending, children: [child] });
    expect(store.getState().childThreadApprovals).toMatchObject([
      { environmentId: "env-a", threadId: "child-1", title: "Reviewer", approval: { requestId: "child-req", canRespond: true } },
    ]);
  });

  test("answering it sends the decision for the child thread, not the parent", async () => {
    const { store, services } = mounted({ pending, children: [child] });
    const sent = recordCommand(services.commands, "respondToApproval");
    store.actions.respondChildThreadApproval?.("child-1", "child-req", "decline");
    await settle();
    expect(sent).toEqual([{ environmentId: "env-a", input: { threadId: "child-1", requestId: "child-req", decision: "decline" } }]);
  });

  test("without the operate scope the child's approval is listed read-only and nothing is sent", async () => {
    const { store, services } = mounted({ pending, children: [child], permissions: [] });
    expect(store.getState().childThreadApprovals?.[0]?.approval.canRespond).toBe(false);
    const sent = recordCommand(services.commands, "respondToApproval");
    store.actions.respondChildThreadApproval?.("child-1", "child-req", "accept");
    await settle();
    expect(sent).toEqual([]);
  });

  test("a child that is not asking for approval is not listed", () => {
    const { store } = mounted({ pending, children: [{ ...child, hasPendingApprovals: false }] });
    expect(store.getState().childThreadApprovals).toEqual([]);
  });
});

describe("user input (usePendingThreadRequests.onRespondToUserInput and onDismissUserInput)", () => {
  test("every question's answer is sent under its own id, a multi-select as an array", async () => {
    const { store, services } = mounted({ pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1")] } } });
    const sent = recordCommand(services.commands, "respondToUserInput");
    store.actions.respondUserInput("input-1", { q1: ["Staging", "Production"], q2: "ship it" });
    await settle();
    expect(sent).toEqual([
      { environmentId: "env-a", input: { threadId: "thread-a", requestId: "input-1", answers: { q1: ["Staging", "Production"], q2: "ship it" } } },
    ]);
  });

  test("a request the provider cannot resume, or a session without the operate scope, sends nothing", async () => {
    const gone = mounted({
      pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1", { responseCapability: "not_resumable" })] } },
    });
    const goneSent = recordCommand(gone.services.commands, "respondToUserInput");
    gone.store.actions.respondUserInput("input-1", { q1: "Staging" });
    await settle();
    expect(goneSent).toEqual([]);
    live?.cleanup();

    const denied = mounted({ permissions: [], pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1")] } } });
    const deniedSent = recordCommand(denied.services.commands, "respondToUserInput");
    denied.store.actions.respondUserInput("input-1", { q1: "Staging" });
    await settle();
    expect(deniedSent).toEqual([]);
  });

  test("a double submit sends once; a failure shows web's 'Failed to submit user input.'", async () => {
    const { store, services } = mounted({ pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1")] } } });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sent = recordCommand(services.commands, "respondToUserInput", () =>
      Effect.promise(() => gate).pipe(Effect.flatMap(() => Effect.fail("rejected"))),
    );
    store.actions.respondUserInput("input-1", { q1: "Staging" });
    store.actions.respondUserInput("input-1", { q1: "Production" });
    release();
    await settle();
    expect(sent).toHaveLength(1);
    expect(store.getState().threadRequests?.errors).toEqual({ "input-1": "Failed to submit user input." });
  });

  test("dismiss sends thread.user-input.dismiss for the request, with no scope check of its own", async () => {
    const { store, services } = mounted({
      permissions: [],
      pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1", { dismissible: true })] } },
    });
    const sent = recordCommand(services.commands, "dismissUserInput");
    store.actions.dismissUserInput?.("input-1");
    await settle();
    expect(sent).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", requestId: "input-1" } }]);
  });

  test("a failed dismiss shows 'Failed to dismiss the question.'", async () => {
    const { store, services } = mounted({
      pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1", { dismissible: true })] } },
    });
    recordCommand(services.commands, "dismissUserInput", () => Effect.fail("rejected"));
    store.actions.dismissUserInput?.("input-1");
    await settle();
    expect(store.getState().threadRequests?.errors).toEqual({ "input-1": "Failed to dismiss the question." });
  });

  test("the projection carries dismissible and the response capability for the prompt", () => {
    const { store } = mounted({
      pending: { "thread-a": { approvals: [], userInputs: [userInput("input-1", { dismissible: true, responseCapability: "not_resumable" })] } },
    });
    expect(store.getState().pendingUserInput).toMatchObject({ requestId: "input-1", dismissible: true, responseCapability: "not_resumable" });
  });
});

describe("secret requests (SecretRequestCard)", () => {
  const FAKE = "fake-secret-value-123";

  test("a pending card of this thread becomes the prompt; one inherited from another thread does not", () => {
    const { store } = mounted({ secrets: [secretItem()] });
    expect(store.getState().pendingSecretRequest).toMatchObject({ id: "item-1", environmentId: "env-a", submitting: false, error: null, sources: [] });
    live?.cleanup();
    live = isolatedLiveStore("t3-thread-requests-runtime");
    const answered = mounted({ secrets: [secretItem({ secretStatus: "saved" })] });
    expect(answered.store.getState().pendingSecretRequest).toBeNull();
  });

  test("a single value is saved as secrets.answerRequest {threadId, turnItemId, answer:{type:'save', secret}}", async () => {
    const { store, services } = mounted({ secrets: [secretItem()] });
    const sent = recordCommand(services.server, "answerSecretRequest");
    expect(await store.actions.answerSecretRequest?.({ type: "save", values: { "": `  ${FAKE} ` } })).toBe(true);
    expect(sent).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", turnItemId: "item-1", answer: { type: "save", secret: FAKE } } }]);
    expect(JSON.stringify(store.getState())).not.toContain(FAKE);
  });

  test("a card with fields sends one value per field, and nothing until every field has one", async () => {
    const fields = [{ name: "email", label: "Email", secret: false }, { name: "password", label: "Password" }];
    const { store, services } = mounted({ secrets: [secretItem({ fields })] });
    const sent = recordCommand(services.server, "answerSecretRequest");
    expect(await store.actions.answerSecretRequest?.({ type: "save", values: { email: "a@acme.dev" } })).toBe(false);
    expect(sent).toEqual([]);
    expect(await store.actions.answerSecretRequest?.({ type: "save", values: { email: "a@acme.dev", password: FAKE } })).toBe(true);
    expect(sent).toEqual([
      { environmentId: "env-a", input: { threadId: "thread-a", turnItemId: "item-1", answer: { type: "save", values: { email: "a@acme.dev", password: FAKE } } } },
    ]);
  });

  test("decline sends {type:'decline'}", async () => {
    const { store, services } = mounted({ secrets: [secretItem()] });
    const sent = recordCommand(services.server, "answerSecretRequest");
    expect(await store.actions.answerSecretRequest?.({ type: "decline" })).toBe(true);
    expect(sent).toEqual([{ environmentId: "env-a", input: { threadId: "thread-a", turnItemId: "item-1", answer: { type: "decline" } } }]);
  });

  const withProviders = {
    featureFlags: { secretProviders: true },
    secretRequestReferences: true,
    settings: { ...DEFAULT_SERVER_SETTINGS, secretProviders: { "1password": { kind: "one_password", label: "1Password", config: { account: "my" } } } },
  };

  test("a configured secret provider is offered only with the providers-manage scope, and answers with a reference", async () => {
    const { store, services } = mounted({
      secrets: [secretItem()],
      config: withProviders,
      permissions: ["orchestration:operate", "providers:manage"],
    });
    const source = store.getState().pendingSecretRequest?.sources[0];
    expect(source?.label).toBe("1Password");
    const sent = recordCommand(services.server, "answerSecretRequest");
    expect(await store.actions.answerSecretRequest?.({ type: "reference", source: source!, reference: " op://vault/item/field " })).toBe(true);
    expect(sent).toEqual([
      {
        environmentId: "env-a",
        input: { threadId: "thread-a", turnItemId: "item-1", answer: { type: "reference", reference: { provider: "1password", reference: "op://vault/item/field" } } },
      },
    ]);
    // Not in the provider's syntax: nothing is sent.
    expect(await store.actions.answerSecretRequest?.({ type: "reference", source: source!, reference: "vault/item" })).toBe(false);
    expect(sent).toHaveLength(1);
    live?.cleanup();

    const unscoped = mounted({ secrets: [secretItem()], config: withProviders });
    expect(unscoped.store.getState().pendingSecretRequest?.sources).toEqual([]);
  });

  test("a failure shows only a known server message; the typed value never reaches state", async () => {
    const { store, services } = mounted({ secrets: [secretItem()] });
    recordCommand(services.server, "answerSecretRequest", () => Effect.fail(new Error(`transport broke while sending ${FAKE}`)));
    expect(await store.actions.answerSecretRequest?.({ type: "save", values: { "": FAKE } })).toBe(false);
    const shown = store.getState().pendingSecretRequest;
    expect(shown?.error).toBe("Could not answer the request. Try again.");
    expect(shown?.submitting).toBe(false);
    expect(JSON.stringify(store.getState())).not.toContain(FAKE);
  });

  test("a second answer while one is in flight is dropped", async () => {
    const { store, services } = mounted({ secrets: [secretItem()] });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sent = recordCommand(services.server, "answerSecretRequest", () => Effect.promise(() => gate));
    const first = store.actions.answerSecretRequest?.({ type: "save", values: { "": FAKE } });
    const second = await store.actions.answerSecretRequest?.({ type: "decline" });
    expect(second).toBe(false);
    expect(store.getState().pendingSecretRequest?.submitting).toBe(true);
    release();
    expect(await first).toBe(true);
    expect(sent).toHaveLength(1);
  });
});
