/**
 * The composer answering the agent's open requests, through the real runtime (`createLiveTuiStore`) with
 * recorded commands. Web's call sites: `useComposerSend.ts` (the approval branch of `onSend`:
 * `sendApprovalFeedback`, `declinePendingApprovals`, then the message as a steer or turn; `answeringQuestion`
 * -> `onAdvanceActivePendingUserInput`) and `usePendingThreadRequests.ts` (`onChangeActivePendingUserInputCustomAnswer`,
 * `onSelectActivePendingUserInputOption`, `onRespondToUserInput`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { DEFAULT_SERVER_SETTINGS } from "../../src/t3-bridge/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";

const shell = {
  environmentId: "env-a", id: "thread-a", projectId: "p-a", title: "Blocked thread", createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "full-access", interactionMode: "default",
  runtime: { mode: "sandbox", providerInstanceId: "codex" }, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [],
};

const providers = [{
  instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, installed: true, version: null,
  auth: { status: "authenticated" }, checkedAt: BASE, slashCommands: [], skills: [],
  models: [{ slug: "gpt-5", name: "GPT-5" }],
}];

const config = () => ({
  environment: {
    label: "Laptop", serverVersion: "3.0.0", capabilities: { fileAttachments: { maxUploadBytes: 1_000_000 } },
    platform: { os: "linux", arch: "x64", machine: "laptop" },
  },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers,
});

const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};

const approval = (requestId: string, overrides: Record<string, unknown> = {}) => ({
  requestId, requestKind: "command", createdAt: BASE, detail: "Run the tests", responseCapability: "live", ...overrides,
});

const userInput = (requestId: string, overrides: Record<string, unknown> = {}) => ({
  requestId, createdAt: BASE, responseCapability: "live", dismissible: false,
  questions: [
    { id: "q1", header: "Target", question: "Where to?", options: [{ label: "Staging" }, { label: "Production" }], multiSelect: false },
    { id: "q2", header: "Notes", question: "Anything else?", options: [], multiSelect: false },
  ],
  ...overrides,
});

const payload = (text: string, extra: Record<string, unknown> = {}) => ({
  text, providerText: text, attachments: [], context: { version: 1 as const, records: [] }, dispatchMode: "steer" as const, ...extra,
});

let live: IsolatedLiveStore | null = null;
let files = "";
let server: ReturnType<typeof Bun.serve> | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
  server?.stop(true);
  server = null;
  if (files !== "") rmSync(files, { recursive: true, force: true });
  files = "";
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function until(condition: () => boolean, label: string) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

type Pending = { readonly approvals: readonly unknown[]; readonly userInputs: readonly unknown[] };

function mounted(pending: Pending, options: { readonly permissions?: readonly string[] } = {}) {
  live = isolatedLiveStore("t3-composer-requests");
  files = mkdtempSync(join(tmpdir(), "t3-composer-requests-files-"));
  const uploads: string[] = [];
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      uploads.push(new URL(request.url).pathname);
      await request.text();
      return new Response(null, { status: 204 });
    },
  });
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config() }, options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.session, "preparedConnectionValueAtom", () =>
    Atom.make(Option.some({ httpBaseUrl: `http://127.0.0.1:${server!.port}`, target: { _tag: "BearerConnectionTarget" } })),
  );
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell] as never));
  const pendingAtom = Atom.make(pending);
  Reflect.set(services.threadDetails, "pendingRequestsAtom", (ref: { threadId: string }) => (ref.threadId === "thread-a" ? pendingAtom : Atom.make(null)));
  const calls: Array<{ readonly command: string; readonly request: any; readonly uploadsSeen: number }> = [];
  const record = (command: string, reply?: (request: any) => Effect.Effect<unknown, unknown>) =>
    recordCommand(services.commands, command, (request) => {
      calls.push({ command, request, uploadsSeen: uploads.length });
      return reply?.(request) ?? Effect.succeed(undefined);
    });
  for (const command of ["respondToApproval", "respondToUserInput", "startTurn", "setRuntimeMode", "setInteractionMode", "updateMetadata"]) record(command);
  let mints = 0;
  recordCommand(services.attachmentCommands, "createUploadUrl", () => {
    mints += 1;
    return Effect.succeed({ attachmentId: `up-${mints}`, relativeUrl: `/api/attachments/upload/up-${mints}` });
  });
  recordCommand(services.attachmentCommands, "remove");
  recordCommand(services.attachmentCommands, "checkHttpOrigin");
  Reflect.set(services.assetCommands, "createUrl", () => Atom.make({ _tag: "Success", value: { url: "http://127.0.0.1/stored" } }));
  refreshProjection(store);
  store.actions.selectThread("thread-a");
  const setPending = (next: Pending) => {
    services.registry.set(pendingAtom, next);
  };
  const attach = async (name: string, content: string) => {
    const path = join(files, name);
    writeFileSync(path, content);
    await store.actions.composerAttachments!.addPaths([path]);
  };
  return { store, services, calls, record, setPending, uploads, attach };
}

const commandsOf = (calls: ReadonlyArray<{ readonly command: string }>) => calls.map((call) => call.command);

describe("a message sent over pending approvals (useComposerSend onSend)", () => {
  test("declines every pending approval, then sends the message as the redirect (a steer)", async () => {
    const { store, calls } = mounted({ approvals: [approval("a"), approval("b", { createdAt: "2026-01-01T00:00:05.000Z" })], userInputs: [] });
    store.actions.updateComposerDraft("use the staging database");
    expect(await store.actions.submitComposerPayload!(payload("use the staging database"))).toBe(true);
    expect(commandsOf(calls)).toEqual(["respondToApproval", "respondToApproval", "startTurn"]);
    expect(calls[0]!.request).toEqual({ environmentId: "env-a", input: { threadId: "thread-a", requestId: "a", decision: "decline" } });
    expect(calls[1]!.request).toEqual({ environmentId: "env-a", input: { threadId: "thread-a", requestId: "b", decision: "decline" } });
    expect(calls[2]!.request.input).toMatchObject({
      threadId: "thread-a",
      message: { role: "user", text: "use the staging database" },
      dispatchMode: "steer",
    });
    expect(store.getState().composerDraft).toBe("");
  });

  test("an approval that takes feedback gets the message as the decline's feedback, and no turn starts", async () => {
    const { store, calls } = mounted({ approvals: [approval("a", { supportsFeedback: true })], userInputs: [] });
    store.actions.updateComposerDraft("  use the staging database ");
    expect(await store.actions.submitComposerPayload!(payload("use the staging database"))).toBe(true);
    expect(calls.map((call) => [call.command, call.request])).toEqual([
      ["respondToApproval", { environmentId: "env-a", input: { threadId: "thread-a", requestId: "a", decision: "decline", feedback: "use the staging database" } }],
    ]);
    expect(store.getState().composerDraft).toBe("");
  });

  test("feedback refuses a draft with an attachment and sends nothing", async () => {
    const { store, calls, attach } = mounted({ approvals: [approval("a", { supportsFeedback: true })], userInputs: [] });
    await attach("notes.txt", "hello");
    store.actions.updateComposerDraft("see this");
    expect(await store.actions.submitComposerPayload!(payload("see this"))).toBe(false);
    expect(calls).toEqual([]);
    expect(store.getState().statusMessage).toBe("Send approval feedback without attachments or added context.");
    expect(store.getState().composerDraft).toBe("see this");
    expect(store.getState().composerAttachments).toHaveLength(1);
  });

  test("feedback refuses added context (a context chip) and sends nothing", async () => {
    const { store, calls } = mounted({ approvals: [approval("a", { supportsFeedback: true })], userInputs: [] });
    store.actions.updateComposerDraft("see this");
    const context = { version: 1 as const, records: [{ type: "thread", contextId: "c1" }] };
    expect(await store.actions.submitComposerPayload!(payload("see this", { context }))).toBe(false);
    expect(calls).toEqual([]);
    expect(store.getState().statusMessage).toBe("Send approval feedback without attachments or added context.");
  });

  test("a redirect with an attachment waits for the upload before it declines, and the turn carries the attachment", async () => {
    const { store, calls, attach } = mounted({ approvals: [approval("a")], userInputs: [] });
    await attach("notes.txt", "hello");
    store.actions.updateComposerDraft("read this instead");
    expect(await store.actions.submitComposerPayload!(payload("read this instead"))).toBe(true);
    expect(commandsOf(calls)).toEqual(["respondToApproval", "startTurn"]);
    // The upload had landed by the time the irreversible decline went out.
    expect(calls[0]!.uploadsSeen).toBe(1);
    expect(calls[1]!.request.input.message.attachments).toMatchObject([{ type: "file", name: "notes.txt" }]);
  });

  test("a decline that fails stops the send, keeps the draft, and shows the failure under the approval", async () => {
    const { store, calls, record } = mounted({ approvals: [approval("a")], userInputs: [] });
    record("respondToApproval", () => Effect.fail(new Error("the provider hung up")));
    store.actions.updateComposerDraft("go");
    expect(await store.actions.submitComposerPayload!(payload("go"))).toBe(false);
    expect(commandsOf(calls)).toEqual(["respondToApproval"]);
    expect(store.getState().composerDraft).toBe("go");
    expect(store.getState().threadRequests?.errors).toEqual({ a: "the provider hung up" });
  });

  test("a draft edited while the decline ran is kept and not sent, with web's notice", async () => {
    const { store, calls, record } = mounted({ approvals: [approval("a")], userInputs: [] });
    record("respondToApproval", () =>
      Effect.sync(() => {
        store.actions.updateComposerDraft("go, but slower");
      }),
    );
    store.actions.updateComposerDraft("go");
    expect(await store.actions.submitComposerPayload!(payload("go"))).toBe(false);
    expect(commandsOf(calls)).toEqual(["respondToApproval"]);
    expect(store.getState().composerDraft).toBe("go, but slower");
    expect(store.getState().statusMessage).toBe("Approval declined. Your message changed, so it wasn't sent. Send again when it's ready.");
  });

  test("an approval the provider can no longer answer is not declined, and the message just goes out", async () => {
    const { store, calls } = mounted({ approvals: [approval("a", { responseCapability: "not_resumable" })], userInputs: [] });
    store.actions.updateComposerDraft("go");
    expect(await store.actions.submitComposerPayload!(payload("go"))).toBe(true);
    expect(commandsOf(calls)).toEqual(["startTurn"]);
  });

  test("without orchestration:operate nothing is declined or sent", async () => {
    const { store, calls } = mounted({ approvals: [approval("a")], userInputs: [] }, { permissions: ["orchestration:read"] });
    store.actions.updateComposerDraft("go");
    expect(await store.actions.submitComposerPayload!(payload("go"))).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("the composer while a question is open (usePendingThreadRequests)", () => {
  const open = (overrides: Record<string, unknown> = {}) => ({ approvals: [], userInputs: [userInput("input-1", overrides)] });

  test("typing is the custom answer; the thread's own draft is stashed and comes back when the question is gone", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    store.actions.updateComposerDraft("my half-written message");
    setPending(open());
    expect(store.getState().composerDraft).toBe("");
    expect(store.getState().stashedComposerDraft).toBe("my half-written message");
    store.actions.updateComposerDraft("the canary cluster");
    expect(store.getState().composerDraft).toBe("the canary cluster");
    expect(store.getState().stashedComposerDraft).toBe("my half-written message");
    setPending({ approvals: [], userInputs: [] });
    expect(store.getState().composerDraft).toBe("my half-written message");
    expect(store.getState().stashedComposerDraft).toBeUndefined();
  });

  test("Enter on the first question moves on, and Enter on the last sends every answer (respondToUserInput)", async () => {
    const { store, calls, setPending } = mounted({ approvals: [], userInputs: [] });
    setPending(open());
    store.actions.userInputAnswers!.select(1);
    store.actions.userInputAnswers!.advance();
    expect(store.getState().composerDraft).toBe("");
    store.actions.updateComposerDraft("after the freeze");
    store.actions.userInputAnswers!.advance();
    await settle();
    expect(calls.map((call) => [call.command, call.request])).toEqual([
      ["respondToUserInput", { environmentId: "env-a", input: { threadId: "thread-a", requestId: "input-1", answers: { q1: "Production", q2: "after the freeze" } } }],
    ]);
  });

  test("an option replaces the typed answer and sets the text aside in the thread draft, with the notice", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    store.actions.updateComposerDraft("my half-written message");
    setPending(open());
    store.actions.updateComposerDraft("the canary cluster");
    store.actions.userInputAnswers!.select(0);
    expect(store.getState().composerDraft).toBe("");
    expect(store.getState().stashedComposerDraft).toBe("my half-written message\n\nthe canary cluster");
    expect(store.getState().statusMessage).toBe("Your typed text was set aside. It will be back in the composer once the question is answered.");
    // Typing it back takes it out of the thread draft again.
    store.actions.updateComposerDraft("the canary cluster");
    expect(store.getState().stashedComposerDraft).toBe("my half-written message");
  });

  test("Previous returns to the first question with its answer in the composer", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    setPending({ approvals: [], userInputs: [userInput("input-1", { questions: [
      { id: "q1", question: "One?", options: [], multiSelect: false },
      { id: "q2", question: "Two?", options: [], multiSelect: false },
    ] })] });
    store.actions.updateComposerDraft("first");
    store.actions.userInputAnswers!.advance();
    store.actions.userInputAnswers!.previous();
    expect(store.getState().composerDraft).toBe("first");
  });

  test("a suggested answer fills the composer until it is edited", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    setPending({ approvals: [], userInputs: [userInput("input-1", { questions: [
      { id: "q1", question: "Branch?", options: [], multiSelect: false, initialAnswer: "release/next" },
    ] })] });
    expect(store.getState().composerDraft).toBe("release/next");
  });

  test("a request the provider cannot resume, or without the operate scope, answers nothing", async () => {
    const gone = mounted({ approvals: [], userInputs: [userInput("input-1", { responseCapability: "not_resumable" })] });
    gone.store.actions.userInputAnswers!.select(0);
    gone.store.actions.userInputAnswers!.advance();
    gone.store.actions.userInputAnswers!.advance();
    await settle();
    expect(gone.calls).toEqual([]);
    live?.cleanup();

    const denied = mounted(open(), { permissions: ["orchestration:read"] });
    denied.store.actions.userInputAnswers!.select(0);
    denied.store.actions.userInputAnswers!.advance();
    await settle();
    expect(denied.store.getState().userInputAnswers?.["input-1"]?.index ?? 0).toBe(0);
  });
});

describe("the typing guard holds a request that arrives while the user types (useComposerTypingGuard, ChatComposer heldRequestIds)", () => {
  const typing = (store: ReturnType<typeof mounted>["store"]) => {
    store.actions.composerTypingGuard!.focus();
    store.actions.composerTypingGuard!.type();
  };

  test("an approval that arrives mid-typing is not offered until the guard releases it", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    typing(store);
    setPending({ approvals: [approval("a")], userInputs: [] });
    expect(store.getState().pendingApproval).toBeNull();
    store.actions.composerTypingGuard!.blur();
    expect(store.getState().pendingApproval?.requestId).toBe("a");
  });

  test("an approval that arrives while the composer is not focused or typing is offered at once", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    setPending({ approvals: [approval("a")], userInputs: [] });
    expect(store.getState().pendingApproval?.requestId).toBe("a");
  });

  test("an Enter meant for a message does not decline an approval the user never saw", async () => {
    const { store, calls, setPending } = mounted({ approvals: [], userInputs: [] });
    typing(store);
    store.actions.updateComposerDraft("fix the flaky test");
    setPending({ approvals: [approval("a")], userInputs: [] });
    expect(await store.actions.submitComposerPayload!(payload("fix the flaky test"))).toBe(true);
    expect(calls.map((call) => call.command)).toEqual(["startTurn"]);
    // The send released it: it is on screen now, still pending.
    expect(store.getState().pendingApproval?.requestId).toBe("a");
  });

  test("a send declines only the approvals that were shown when it started", async () => {
    const { store, calls, setPending } = mounted({ approvals: [approval("a")], userInputs: [] });
    typing(store);
    setPending({ approvals: [approval("a"), approval("b", { createdAt: "2026-01-01T00:00:09.000Z" })], userInputs: [] });
    expect(store.getState().pendingApproval?.requestId).toBe("a");
    store.actions.updateComposerDraft("use staging");
    expect(await store.actions.submitComposerPayload!(payload("use staging"))).toBe(true);
    expect(calls.map((call) => [call.command, call.request.input.requestId])).toEqual([
      ["respondToApproval", "a"],
      ["startTurn", undefined],
    ]);
  });

  test("with the first approval held, a later shown one still counts as shown (web's shownPendingApprovalIds)", () => {
    const later = approval("b", { createdAt: "2026-01-01T00:00:09.000Z" });
    const { store, setPending } = mounted({ approvals: [later], userInputs: [] });
    typing(store);
    setPending({ approvals: [approval("a"), later], userInputs: [] });
    expect(store.getState().pendingApproval).toBeNull();
    expect(store.getState().pendingApprovalShown).toBe(true);
    setPending({ approvals: [approval("a")], userInputs: [] });
    expect(store.getState().pendingApprovalShown ?? false).toBe(false);
  });

  test("a held question keeps the composer the thread's draft, and opens as the answer field once released", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    typing(store);
    store.actions.updateComposerDraft("my half-written message");
    setPending({ approvals: [], userInputs: [userInput("input-1")] });
    expect(store.getState().pendingUserInput).toBeNull();
    expect(store.getState().composerDraft).toBe("my half-written message");
    store.actions.composerTypingGuard!.blur();
    expect(store.getState().pendingUserInput?.requestId).toBe("input-1");
    expect(store.getState().composerDraft).toBe("");
  });

  test("a request the guard held and the user then answered elsewhere is simply gone", () => {
    const { store, setPending } = mounted({ approvals: [], userInputs: [] });
    typing(store);
    setPending({ approvals: [approval("a")], userInputs: [] });
    setPending({ approvals: [], userInputs: [] });
    store.actions.composerTypingGuard!.blur();
    expect(store.getState().pendingApproval).toBeNull();
  });
});

describe("project-wide approval options (web `ComposerPendingApprovalActions`)", () => {
  const options = [
    { decision: "decline", label: "Decline" },
    { decision: "acceptForSession", label: "Always allow in the whole repo", scope: "project" },
    { decision: "accept", label: "Approve" },
  ];
  const offered = (permissions: readonly string[]) => {
    const { store } = mounted({ approvals: [approval("a", { options })], userInputs: [] }, { permissions });
    return store.getState().pendingApproval!.options.map((option) => option.label);
  };

  test("is offered, under web's own label, only to a session that may change settings", () => {
    expect(offered(["orchestration:operate", "settings:write"])).toEqual(["Decline", "Always allow in this project", "Approve"]);
    live!.cleanup();
    live = null;
    expect(offered(["orchestration:operate"])).toEqual(["Decline", "Approve"]);
  });
});
