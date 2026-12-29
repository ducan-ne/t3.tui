/**
 * The prompts for blocked agent requests, drawn and driven through the real key and mouse routing: approvals
 * (web's `ComposerPendingApprovalActions`), approvals from child threads (`ChildThreadApprovals`), multi-question
 * user input (`ComposerPendingUserInputPanel`) and secret requests (`SecretRequestCard`). Each test names what the
 * user sees and the exact action call.
 */
import { describe, expect, test } from "bun:test";

import type { PendingApprovalItem, PendingUserInputItem, TuiAppState } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

const OPTIONS = { columns: 110, rows: 40 } as const;

function approvalItem(overrides: Partial<PendingApprovalItem> = {}): PendingApprovalItem {
  return {
    id: "req-1",
    requestId: "req-1",
    title: "Run command",
    description: "Run the migration?",
    responseCapability: "live",
    options: [
      { id: "cancel", decision: "cancel", label: "Cancel" },
      { id: "decline", decision: "decline", label: "Decline" },
      { id: "acceptForSession", decision: "acceptForSession", label: "Always allow this session" },
      { id: "accept", decision: "accept", label: "Approve" },
    ],
    ...overrides,
  };
}

function recording(harness: UiHarness) {
  const record = (name: string) => (...args: unknown[]) => void harness.calls.push([name, ...args]);
  harness.actions.respondApproval = (...args) => record("respondApproval")(...args);
  harness.actions.respondChildThreadApproval = (...args) => record("respondChildThreadApproval")(...args);
  harness.actions.dismissUserInput = (...args) => record("dismissUserInput")(...args);
  return harness;
}

function mount(state: Partial<TuiAppState>, options: Parameters<typeof createUiTestApp>[1] = {}) {
  const harness = recording(createHarness({ sidebarVisible: false, ...state }));
  const app = createUiTestApp(harness, { ...OPTIONS, shortcuts: true, ...options });
  return { harness, app };
}

/** The calls that are answers: `advance` is the key or button that moves on or submits, `respondUserInput` is the submit it ends in. */
function sent(harness: UiHarness) {
  return harness.calls.filter((call) => call[0] === "respondUserInput" || call[0] === "dismissUserInput");
}

/** Types into the composer, which is a question's answer field while one is open. */
function typeInComposer(app: ReturnType<typeof createUiTestApp>, value: string) {
  clickText(app, "Ask anything...");
  app.type(value);
}

function clickText(app: ReturnType<typeof createUiTestApp>, label: string) {
  const at = app.find(label);
  expect(at).not.toBeNull();
  app.click(at!.x, at!.y);
}

describe("pending approval (usePendingThreadRequests.onRespondToApproval, ComposerPendingApprovalActions)", () => {
  test("Decline and Approve are the buttons, the other decisions sit under More, and digits follow that order", () => {
    const { harness, app } = mount({ pendingApproval: approvalItem() });
    const screen = screenText(app);
    expect(screen).toContain("1 Decline");
    expect(screen).toContain("2 Approve");
    expect(screen).toContain("More:");
    expect(screen).toContain("3 Cancel");
    expect(screen).toContain("4 Always allow this session");
    app.press("4");
    expect(harness.calls).toEqual([["respondApproval", "req-1", "acceptForSession"]]);
  });

  test("a button press answers with that option's decision", () => {
    const { harness, app } = mount({ pendingApproval: approvalItem() });
    clickText(app, "2 Approve");
    expect(harness.calls).toEqual([["respondApproval", "req-1", "accept"]]);
  });

  test("an option's warning is marked on it and spelled out while it is highlighted", () => {
    const { app } = mount({
      pendingApproval: approvalItem({
        options: [
          { id: "decline", decision: "decline", label: "Decline" },
          { id: "accept", decision: "accept", label: "Approve", warning: "This deletes the branch" },
        ],
      }),
    });
    expect(screenText(app)).toContain("2 ⚠ Approve");
    expect(screenText(app)).not.toContain("This deletes the branch");
    app.press("right");
    expect(screenText(app)).toContain("⚠ This deletes the branch");
  });

  test("a feedback-capable approval has no message field of its own: the decline's feedback is typed in the composer", () => {
    const { harness, app } = mount({ pendingApproval: approvalItem({ supportsFeedback: true }) });
    expect(screenText(app)).not.toContain("Send feedback to decline this request");
    app.press("tab");
    app.type("use the staging database");
    app.press("enter");
    expect(harness.calls.some((call) => call[0] === "respondApproval")).toBe(false);
  });

  test("an answer in flight blocks a second one, and its failure is shown under the options", () => {
    const { harness, app } = mount({
      pendingApproval: approvalItem(),
      threadRequests: { responding: ["req-1"], errors: {} },
    });
    app.press("2");
    expect(harness.calls).toEqual([]);

    const failed = mount({
      pendingApproval: approvalItem(),
      threadRequests: { responding: [], errors: { "req-1": "the provider hung up" } },
    });
    expect(screenText(failed.app)).toContain("the provider hung up");
  });

  test("a request the provider can no longer answer, or without the operate scope, is read-only", () => {
    const gone = mount({ pendingApproval: approvalItem({ responseCapability: "not_resumable" }) });
    expect(screenText(gone.app)).toContain("Read-only");
    gone.app.press("2");
    expect(gone.harness.calls).toEqual([]);

    const denied = mount({ pendingApproval: approvalItem({ canRespond: false }) });
    expect(screenText(denied.app)).toContain("Read-only");
    denied.app.press("2");
    expect(denied.harness.calls).toEqual([]);
  });

  test("push hooks, an app name and the full-access explanation are shown", () => {
    const { app } = mount({
      pendingApproval: approvalItem({
        description: "Run this repository's push hooks?",
        appName: "Codex",
        fullAccessOverride: "ask_rule",
        pushHooks: { branch: "main", files: [".husky/pre-push"], commands: [{ name: "lint", command: "bun run lint" }] },
      }),
    });
    const screen = screenText(app);
    expect(screen).toContain("Run this repository's push hooks?");
    expect(screen).toContain("Branch: main");
    expect(screen).toContain("Hook file: .husky/pre-push");
    expect(screen).toContain("Configured hook: lint · bun run lint");
    expect(screen).toContain("App: Codex");
    expect(screen).toContain("an ask rule in the agent's own settings");
  });
});

describe("approvals from child threads (ChildThreadApprovals)", () => {
  const entry = (overrides: Partial<PendingApprovalItem> = {}, threadId = "child-1", title = "Reviewer") => ({
    environmentId: "env",
    threadId,
    title,
    approval: approvalItem({ id: `${threadId}-req`, requestId: `${threadId}-req`, description: "Edit the lockfile?", ...overrides }),
  });

  test("each is shown under its child's title and answered for that child thread", () => {
    const { harness, app } = mount({ childThreadApprovals: [entry(), entry({}, "child-2", "Tester")] });
    const screen = screenText(app);
    expect(screen).toContain("Approval needed from Reviewer");
    expect(screen).toContain("Approval needed from Tester");
    const named = app.find("Reviewer")!;
    app.click(named.x + 1, named.y);
    app.settle();
    expect(harness.calls).toEqual([["selectThread", "child-1"]]);
    harness.calls.length = 0;
    expect(screen).toContain("Edit the lockfile?");
    const second = app.screen().findIndex((row) => row.includes("Approval needed from Tester"));
    const approve = app.screen().findIndex((row, index) => index > second && row.includes("2 Approve"));
    app.click(app.screen()[approve]!.indexOf("2 Approve"), approve);
    expect(harness.calls).toEqual([["respondChildThreadApproval", "child-2", "child-2-req", "accept"]]);
  });

  test("a child whose provider process is gone says so and cannot be answered", () => {
    const { harness, app } = mount({ childThreadApprovals: [entry({ responseCapability: "not_resumable" })] });
    expect(screenText(app)).toContain("Provider process is gone. Interrupt or restart the child thread to respond.");
    app.press("2");
    expect(harness.calls).toEqual([]);
  });

  test("the parent's own approval is answered through the ordinary action, not the child's", () => {
    const { harness, app } = mount({ pendingApproval: approvalItem(), childThreadApprovals: [entry()] });
    expect(app.focused()).toBe("t3-child-approval-child-1-child-1-req/content");
    clickText(app, "Run the migration?");
    app.press("2");
    expect(harness.calls).toEqual([["respondApproval", "req-1", "accept"]]);
  });
});

const twoQuestions = (overrides: Partial<PendingUserInputItem> = {}): PendingUserInputItem => ({
  id: "input-1",
  requestId: "input-1",
  prompt: "Deployment",
  questions: [
    { id: "q1", header: "Target", question: "Where should this deploy?", options: [{ id: "a", label: "Staging" }, { id: "b", label: "Production" }] },
    { id: "q2", header: "Notes", question: "Anything else?" },
  ],
  ...overrides,
});

describe("pending user input (ComposerPendingUserInputPanel, usePendingThreadRequests)", () => {
  test("questions are asked one at a time; the last Submit sends every answer under its question id", () => {
    const { harness, app } = mount({ pendingUserInput: twoQuestions() });
    expect(screenText(app)).toContain("Input required · 1/2");
    expect(screenText(app)).toContain("Where should this deploy?");
    expect(screenText(app)).not.toContain("Anything else?");
    app.press("2");
    expect(sent(harness)).toEqual([]);
    expect(screenText(app)).toContain("Input required · 2/2");
    expect(screenText(app)).toContain("Anything else?");
    typeInComposer(app, "after the freeze");
    clickText(app, "[Submit]");
    expect(sent(harness)).toEqual([["respondUserInput", "input-1", { q1: "Production", q2: "after the freeze" }]]);
  });

  test("the prompt has no answer box of its own: no Other row, no field to type in, whatever the question", () => {
    const { app } = mount({ pendingUserInput: twoQuestions() });
    expect(screenText(app)).not.toContain("Other:");
    expect(screenText(app)).not.toContain("Type your own answer…");
    app.press("2");
    expect(screenText(app)).not.toContain("Type your answer…");
  });

  test("Previous goes back to the first question with its answer kept", () => {
    const { harness, app } = mount({ pendingUserInput: twoQuestions() });
    app.press("1");
    clickText(app, "[Previous]");
    expect(screenText(app)).toContain("Input required · 1/2");
    expect(screenText(app)).toContain("(●) 1 Staging");
    expect(sent(harness)).toEqual([]);
  });

  test("Next stays disabled until the question has an answer", () => {
    const { harness, app } = mount({
      pendingUserInput: twoQuestions({ questions: [{ id: "q1", question: "Name?", options: [{ id: "a", label: "Alpha" }] }, { id: "q2", question: "Other?" }] }),
    });
    app.press("right");
    expect(screenText(app)).toContain("Input required · 1/2");
    app.press("1");
    expect(screenText(app)).toContain("Input required · 2/2");
    expect(sent(harness)).toEqual([]);
  });

  test("a multi-select answers with an array of the checked options", () => {
    const { harness, app } = mount({
      pendingUserInput: twoQuestions({
        questions: [{ id: "q1", question: "Which checks?", multiSelect: true, options: [{ id: "t", label: "Tests" }, { id: "l", label: "Lint" }, { id: "b", label: "Build" }] }],
      }),
    });
    app.press("1");
    app.press("3");
    expect(screenText(app)).toContain("[x] 1 Tests");
    expect(screenText(app)).toContain("[x] 3 Build");
    expect(sent(harness)).toEqual([]);
    app.press("enter");
    expect(sent(harness)).toEqual([["respondUserInput", "input-1", { q1: ["Tests", "Build"] }]]);
  });

  test("an option's value, not its label, is the answer when the provider gives one", () => {
    const { harness, app } = mount({
      pendingUserInput: twoQuestions({
        questions: [{ id: "q1", question: "Env?", options: [{ id: "a", label: "Staging", value: "env-stg" }] }],
      }),
    });
    app.press("1");
    expect(sent(harness)).toEqual([["respondUserInput", "input-1", { q1: "env-stg" }]]);
  });

  test("a custom answer typed in the composer replaces the selection", () => {
    const { harness, app } = mount({
      pendingUserInput: twoQuestions({ questions: [{ id: "q1", question: "Where?", multiSelect: true, options: [{ id: "a", label: "Staging" }] }] }),
    });
    app.press("1");
    expect(screenText(app)).toContain("[x] 1 Staging");
    typeInComposer(app, "the canary cluster");
    expect(screenText(app)).toContain("[ ] 1 Staging");
    clickText(app, "[Submit]");
    expect(sent(harness)).toEqual([["respondUserInput", "input-1", { q1: "the canary cluster" }]]);
  });

  test("an option that replaces typed text sets the text aside in the thread draft; typing it back takes it out again", () => {
    const { harness, app } = mount({
      composerDraft: "my half-written message",
      pendingUserInput: twoQuestions({
        questions: [{ id: "q1", question: "Where?", multiSelect: true, options: [{ id: "a", label: "Staging" }, { id: "b", label: "Production" }] }],
      }),
    });
    expect(harness.state.composerDraft).toBe("");
    typeInComposer(app, "the canary cluster");
    clickText(app, "2 Production");
    expect(harness.calls).toContainEqual(["setAside"]);
    expect(harness.state.stashedComposerDraft).toBe("my half-written message\n\nthe canary cluster");
    expect(harness.state.composerDraft).toBe("");
    typeInComposer(app, "the canary cluster");
    expect(harness.state.stashedComposerDraft).toBe("my half-written message");
  });

  test("a dismissible request has a Dismiss button and answers Escape; one that is not has neither", () => {
    const { harness, app } = mount({ pendingUserInput: twoQuestions({ dismissible: true }) });
    expect(screenText(app)).toContain("[Dismiss]");
    clickText(app, "[Dismiss]");
    expect(sent(harness)).toEqual([["dismissUserInput", "input-1"]]);

    const escaped = mount({ pendingUserInput: twoQuestions({ dismissible: true }) });
    escaped.app.press("escape");
    expect(sent(escaped.harness)).toEqual([["dismissUserInput", "input-1"]]);

    const fixed = mount({ pendingUserInput: twoQuestions() });
    expect(screenText(fixed.app)).not.toContain("[Dismiss]");
    fixed.app.press("escape");
    expect(sent(fixed.harness)).toEqual([]);
  });

  test("a request the provider cannot resume is shown read-only and takes no answer", () => {
    const { harness, app } = mount({ pendingUserInput: twoQuestions({ responseCapability: "not_resumable" }) });
    expect(screenText(app)).toContain("Read-only");
    app.press("1");
    expect(screenText(app)).toContain("Input required · 1/2");
    expect(harness.calls).toEqual([]);
  });

  test("an answer in flight blocks another, and its failure is shown", () => {
    const { harness, app } = mount({
      pendingUserInput: twoQuestions({ questions: [{ id: "q1", question: "Where?", options: [{ id: "a", label: "Staging" }] }] }),
      threadRequests: { responding: ["input-1"], errors: {} },
    });
    app.press("1");
    expect(harness.calls).toEqual([]);

    const failed = mount({
      pendingUserInput: twoQuestions(),
      threadRequests: { responding: [], errors: { "input-1": "Failed to submit user input." } },
    });
    expect(screenText(failed.app)).toContain("Failed to submit user input.");
  });

  test("a suggested answer is the composer's text until it is edited, and submits as the answer", () => {
    const { harness, app } = mount({
      pendingUserInput: twoQuestions({ questions: [{ id: "q1", question: "Branch name?", initialAnswer: "release/next" }] }),
    });
    expect(harness.state.composerDraft).toBe("release/next");
    expect(screenText(app)).toContain("release/next");
    clickText(app, "[Submit]");
    expect(sent(harness)).toEqual([["respondUserInput", "input-1", { q1: "release/next" }]]);
  });
});

describe("pending secret request (SecretRequestCard)", () => {
  const FAKE = "fake-secret-value-123";
  const item = (overrides: Record<string, unknown> = {}) =>
    ({ type: "secret_request", id: "item-1", threadId: "t1", label: "Deploy token", reason: "Needed to publish", secretStatus: "pending", ...overrides }) as never;
  const request = (itemOverrides: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) =>
    ({ id: "item-1", environmentId: "env", item: item(itemOverrides), sources: [], submitting: false, error: null, ...rest }) as never;

  function mountSecret(pending: unknown, answer: (reply: unknown) => Promise<boolean> = () => Promise.resolve(true), options: Parameters<typeof createUiTestApp>[1] = {}) {
    const harness = createHarness({ sidebarVisible: false, pendingSecretRequest: pending as never });
    harness.actions.answerSecretRequest = (reply) => {
      harness.calls.push(["answerSecretRequest", reply]);
      return answer(reply);
    };
    const app = createUiTestApp(harness, { ...OPTIONS, shortcuts: true, ...options });
    return { harness, app };
  }

  test("the label, the reason and the privacy note are shown; typed characters are masked", () => {
    const { app } = mountSecret(request());
    app.type(FAKE);
    const screen = screenText(app);
    expect(screen).toContain("Deploy token");
    expect(screen).toContain("Needed to publish");
    expect(screen).toContain("Stored securely, never shown to the agent");
    expect(screen).toContain("•".repeat(FAKE.length));
    expect(screen).not.toContain(FAKE);
  });

  test("a link written in the reason reads as its host there", () => {
    const screen = screenText(mountSecret(request({ reason: "Create one at https://example.com/settings/tokens first" })).app);
    expect(screen).toContain("Create one at example.com first");
    expect(screen).toContain("Open example.com  (ctrl+o)");
  });

  test("Enter saves the value as {type:'save', values:{'': value}} and the field is emptied before the answer settles", async () => {
    let settle: (ok: boolean) => void = () => {};
    const { harness, app } = mountSecret(request(), () => new Promise<boolean>((resolve) => (settle = resolve)));
    app.type(FAKE);
    app.press("enter");
    expect(harness.calls).toEqual([["answerSecretRequest", { type: "save", values: { "": FAKE } }]]);
    expect(screenText(app)).not.toContain("•");
    settle(true);
    await Promise.resolve();
    expect(screenText(app)).not.toContain("•");
  });

  test("a failed answer puts the typed value back", async () => {
    let settle: (ok: boolean) => void = () => {};
    const { app } = mountSecret(request(), () => new Promise<boolean>((resolve) => (settle = resolve)));
    app.type(FAKE);
    app.press("enter");
    settle(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screenText(app)).toContain("•".repeat(FAKE.length));
  });

  test("Enter on an empty card sends nothing", () => {
    const { harness, app } = mountSecret(request());
    app.press("enter");
    expect(harness.calls).toEqual([]);
  });

  test("a card with fields has one masked line per secret field; Tab walks them and Enter saves once all are filled", () => {
    const fields = [{ name: "email", label: "Email", secret: false }, { name: "password", label: "Password" }];
    const { harness, app } = mountSecret(request({ fields }));
    app.type("a@acme.dev");
    expect(screenText(app)).toContain("Email: a@acme.dev");
    app.press("enter");
    expect(harness.calls).toEqual([]);
    app.type(FAKE);
    expect(screenText(app)).toContain(`Password: ${"•".repeat(FAKE.length)}`);
    app.press("tab");
    app.press("shift+tab");
    app.press("enter");
    expect(harness.calls).toEqual([["answerSecretRequest", { type: "save", values: { email: "a@acme.dev", password: FAKE } }]]);
  });

  test("Ctrl+R reveals the focused field and hides it again", () => {
    const { app } = mountSecret(request());
    app.type(FAKE);
    app.press("ctrl+r");
    expect(screenText(app)).toContain(FAKE);
    app.press("ctrl+r");
    expect(screenText(app)).not.toContain(FAKE);
  });

  test("Decline sends {type:'decline'}", () => {
    const { harness, app } = mountSecret(request());
    clickText(app, "[Decline]");
    expect(harness.calls).toEqual([["answerSecretRequest", { type: "decline" }]]);
    const keyed = mountSecret(request());
    keyed.app.press("ctrl+d");
    expect(keyed.harness.calls).toEqual([["answerSecretRequest", { type: "decline" }]]);
  });

  test("the link the agent attached is shown with its host and opened on request", () => {
    const opened: string[] = [];
    const { app } = mountSecret(request({ url: "https://github.com/settings/tokens" }), undefined, {
      renderOptions: { onOpenExternalUrl: (url) => opened.push(url) },
    });
    expect(screenText(app)).toContain("Open github.com");
    expect(screenText(app)).toContain("https://github.com/settings/tokens");
    app.press("ctrl+o");
    expect(opened).toEqual(["https://github.com/settings/tokens"]);
  });

  test("a configured secret provider can answer with a reference, validated before anything is sent", () => {
    const source = {
      id: "1password",
      label: "1Password",
      isReference: (reference: string) => reference.startsWith("op://"),
      referencePlaceholder: "op://vault/item/field",
      invalidReferenceMessage: "Use a 1Password reference like op://vault/item/field.",
    };
    const { harness, app } = mountSecret(request({}, { sources: [source] }));
    expect(screenText(app)).toContain("Source: Type the value");
    app.press("ctrl+t");
    expect(screenText(app)).toContain("Source: 1Password");
    expect(screenText(app)).toContain("op://vault/item/field");
    app.type("vault/item");
    app.press("enter");
    expect(harness.calls).toEqual([]);
    expect(screenText(app)).toContain("Use a 1Password reference like op://vault/item/field.");
    for (let index = 0; index < "vault/item".length; index++) app.press("backspace");
    app.type("op://vault/item/field");
    app.press("enter");
    expect(harness.calls).toEqual([["answerSecretRequest", { type: "reference", source, reference: "op://vault/item/field" }]]);
  });

  test("a card with fields never offers a provider reference, and an answer's failure is shown under the field", () => {
    const { app } = mountSecret(request({ fields: [{ name: "password", label: "Password" }] }, { error: "Could not answer the request. Try again." }));
    expect(screenText(app)).not.toContain("Source:");
    expect(screenText(app)).toContain("Could not answer the request. Try again.");
  });
});
