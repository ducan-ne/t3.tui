/**
 * The composer answering the agent's open requests, without the runtime: a message sent over pending
 * approvals (web's `useComposerSend.ts` approval branch) and the composer as a question's answer field
 * (`usePendingThreadRequests.ts`). The runtime wiring is in composerRequestsRuntime.test.ts.
 */
import { describe, expect, test } from "bun:test";

import {
  answerFieldText,
  answerShortcutOption,
  createUserInputAnswers,
  NO_USER_INPUT_ANSWERS,
  pendingPrimaryActionLabel,
  pendingQuestionPill,
  sendOverApprovals,
  userInputProgress,
  type ApprovalSendDeps,
  type UserInputAnswers,
} from "../../src/state/composerRequests.ts";
import { createDisplacedAnswers } from "../../src/state/threadRequests.ts";
import type { PendingUserInputItem } from "../../src/ui/types.ts";

// ── Sending over approvals ──────────────────────────────────────────────────

const approval = (requestId: string, overrides: Record<string, unknown> = {}) =>
  ({ requestId, requestKind: "command", createdAt: "2026-01-01T00:00:00.000Z", responseCapability: "live", ...overrides }) as never;

interface Rig {
  readonly deps: ApprovalSendDeps;
  readonly responded: Array<readonly [string, string, string | undefined]>;
  readonly notices: string[];
  readonly cleared: number[];
  /** Pending approvals the typing guard holds: pending, but never shown. */
  held: string[];
  uploadCalls: number;
  draft: string;
  pending: ReturnType<typeof approval>[];
  responding: string[];
  onThread: boolean;
  respondResult: "Success" | "Failure" | undefined;
  uploadBlock: string | null;
  /** Runs inside the first respond call, as an edit or an arrival while the decline is in flight. */
  duringRespond: () => void;
}

function rig(pending: ReturnType<typeof approval>[]): Rig {
  const responded: Array<readonly [string, string, string | undefined]> = [];
  const notices: string[] = [];
  const cleared: number[] = [];
  const state: Rig = {
    deps: undefined as never,
    responded,
    notices,
    cleared,
    held: [],
    uploadCalls: 0,
    draft: "ship it",
    pending,
    responding: [],
    onThread: true,
    respondResult: "Success",
    uploadBlock: null,
    duringRespond: () => {},
  };
  // As the runtime does: the shown ids are the pending ones that are not held when the send starts.
  let shownAtStart: string[] | null = null;
  Object.assign(state, {
    deps: {
      approvals: () => {
        shownAtStart ??= state.pending.filter((a: any) => !state.held.includes(a.requestId)).map((a: any) => a.requestId);
        return state.pending.filter((a: any) => shownAtStart!.includes(a.requestId));
      },
      pendingIds: () => state.pending.map((a: any) => a.requestId as string),
      responding: () => state.responding,
      respond: async (requestId: string, decision: string, feedback?: string) => {
        responded.push([requestId, decision, feedback]);
        state.duringRespond();
        return state.respondResult === undefined ? undefined : ({ _tag: state.respondResult } as never);
      },
      draft: () => state.draft,
      uploads: async () => {
        state.uploadCalls += 1;
        return state.uploadBlock;
      },
      onThread: () => state.onThread,
      clearDraft: () => void cleared.push(1),
      notify: (message: string) => void notices.push(message),
    } satisfies ApprovalSendDeps,
  });
  return state;
}

const text = (value: string, extra: Partial<{ attachments: boolean; context: boolean }> = {}) => ({
  text: value,
  attachments: extra.attachments ?? false,
  context: extra.context ?? false,
});

describe("sendOverApprovals (useComposerSend onSend: sendApprovalFeedback / declinePendingApprovals)", () => {
  test("with no approval pending the send goes on untouched", async () => {
    const r = rig([]);
    expect(await sendOverApprovals(text("hello"), r.deps)).toBe("none");
    expect(r.responded).toEqual([]);
  });

  test("a message over approvals declines every one, oldest first, and the send goes on as the redirect", async () => {
    const r = rig([approval("a"), approval("b")]);
    expect(await sendOverApprovals(text("use staging"), r.deps)).toBe("redirect");
    expect(r.responded).toEqual([
      ["a", "decline", undefined],
      ["b", "decline", undefined],
    ]);
    expect(r.notices).toEqual([]);
  });

  test("an approval the provider can no longer answer is skipped, not declined", async () => {
    const r = rig([approval("a", { responseCapability: "not_resumable" }), approval("b")]);
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("redirect");
    expect(r.responded).toEqual([["b", "decline", undefined]]);
  });

  test("when the first approval takes feedback, the message is the decline's feedback and nothing else is sent", async () => {
    const r = rig([approval("a", { supportsFeedback: true }), approval("b")]);
    expect(await sendOverApprovals(text("  use the staging database  "), r.deps)).toBe("feedback-sent");
    expect(r.responded).toEqual([["a", "decline", "use the staging database"]]);
    expect(r.cleared).toEqual([1]);
  });

  test("feedback goes to the first approval only; a feedback-capable second one makes this a plain redirect", async () => {
    const r = rig([approval("a"), approval("b", { supportsFeedback: true })]);
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("redirect");
    expect(r.responded).toEqual([
      ["a", "decline", undefined],
      ["b", "decline", undefined],
    ]);
  });

  test("feedback refuses a draft with attachments or added context, as web does, and declines nothing", async () => {
    for (const extra of [{ attachments: true }, { context: true }]) {
      const r = rig([approval("a", { supportsFeedback: true })]);
      expect(await sendOverApprovals(text("go", extra), r.deps)).toBe("stopped");
      expect(r.notices).toEqual(["Send approval feedback without attachments or added context."]);
      expect(r.responded).toEqual([]);
      expect(r.cleared).toEqual([]);
    }
  });

  test("feedback waits for the draft's uploads before it refuses attachments, as web's order is: a failed upload is what is reported", async () => {
    const r = rig([approval("a", { supportsFeedback: true })]);
    r.uploadBlock = "Attachment 'a.png' failed to upload.";
    expect(await sendOverApprovals(text("go", { attachments: true }), r.deps)).toBe("stopped");
    expect(r.uploadCalls).toBe(1);
    expect(r.notices).toEqual(["Attachment 'a.png' failed to upload."]);

    const landed = rig([approval("a", { supportsFeedback: true })]);
    expect(await sendOverApprovals(text("go", { attachments: true }), landed.deps)).toBe("stopped");
    expect(landed.uploadCalls).toBe(1);
    expect(landed.notices).toEqual(["Send approval feedback without attachments or added context."]);
  });

  test("feedback with only added context refuses at once, with no upload wait", async () => {
    const r = rig([approval("a", { supportsFeedback: true })]);
    expect(await sendOverApprovals(text("go", { context: true }), r.deps)).toBe("stopped");
    expect(r.uploadCalls).toBe(0);
  });

  test("an approval the typing guard holds is not declined, and is not the feedback target", async () => {
    const r = rig([approval("a"), approval("b", { supportsFeedback: true })]);
    r.held = ["a"];
    // The first approval is held, so the first shown one is b.
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("feedback-sent");
    expect(r.responded).toEqual([["b", "decline", "go"]]);

    const redirect = rig([approval("a"), approval("b", { createdAt: "2026-01-02T00:00:00.000Z" })]);
    redirect.held = ["b"];
    expect(await sendOverApprovals(text("go"), redirect.deps)).toBe("redirect");
    expect(redirect.responded).toEqual([["a", "decline", undefined]]);
  });

  test("with every approval held the send goes on untouched", async () => {
    const r = rig([approval("a")]);
    r.held = ["a"];
    expect(await sendOverApprovals(text("go", { attachments: true }), r.deps)).toBe("none");
    expect(r.responded).toEqual([]);
    expect(r.uploadCalls).toBe(0);
  });

  test("a held approval is not an arrival: only one that was not pending before the decline is", async () => {
    const r = rig([approval("a"), approval("b")]);
    r.held = ["b"];
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("redirect");
    expect(r.notices).toEqual([]);
  });

  test("feedback whose decline fails keeps the draft", async () => {
    const r = rig([approval("a", { supportsFeedback: true })]);
    r.respondResult = "Failure";
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("stopped");
    expect(r.cleared).toEqual([]);
  });

  test("a redirect with attachments waits for them to upload before it declines, and a failed upload declines nothing", async () => {
    const r = rig([approval("a")]);
    r.uploadBlock = "Attachment 'a.png' failed to upload.";
    expect(await sendOverApprovals(text("go", { attachments: true }), r.deps)).toBe("stopped");
    expect(r.notices).toEqual(["Attachment 'a.png' failed to upload."]);
    expect(r.responded).toEqual([]);

    const ok = rig([approval("a")]);
    expect(await sendOverApprovals(text("go", { attachments: true }), ok.deps)).toBe("redirect");
    expect(ok.responded).toEqual([["a", "decline", undefined]]);
  });

  test("a failed decline stops the send and keeps the draft; an unanswerable one stops quietly", async () => {
    const failed = rig([approval("a"), approval("b")]);
    failed.respondResult = "Failure";
    expect(await sendOverApprovals(text("go"), failed.deps)).toBe("stopped");
    expect(failed.responded).toEqual([["a", "decline", undefined]]);
    expect(failed.notices).toEqual([]);

    const refused = rig([approval("a")]);
    refused.respondResult = undefined;
    expect(await sendOverApprovals(text("go"), refused.deps)).toBe("stopped");
    expect(refused.notices).toEqual([]);
  });

  test("a draft edited while the decline ran is not the message sent: the approval is declined, the send stops, the user is told", async () => {
    const r = rig([approval("a")]);
    r.duringRespond = () => {
      r.draft = "ship it, but later";
    };
    expect(await sendOverApprovals(text("ship it"), r.deps)).toBe("stopped");
    expect(r.notices).toEqual(["Approval declined. Your message changed, so it wasn't sent. Send again when it's ready."]);
  });

  test("an approval already being answered stops the send before it declines anything", async () => {
    const r = rig([approval("a")]);
    r.responding = ["a"];
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("stopped");
    expect(r.responded).toEqual([]);
    expect(r.notices).toEqual(["An approval is already being answered, so your message wasn't sent. Send again when it's ready."]);
  });

  test("an approval that arrives during the decline blocks the redirect", async () => {
    const r = rig([approval("a")]);
    r.duringRespond = () => {
      r.pending = [approval("c")];
    };
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("stopped");
    expect(r.notices).toEqual(["Another approval arrived, so your message wasn't sent. Send again when it's ready."]);
  });

  test("leaving the thread during the decline stops the send quietly", async () => {
    const r = rig([approval("a")]);
    r.duringRespond = () => {
      r.onThread = false;
    };
    expect(await sendOverApprovals(text("go"), r.deps)).toBe("stopped");
    expect(r.notices).toEqual([]);
  });
});

// ── The composer as a question's answer field ───────────────────────────────

const question = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  question: `Question ${id}?`,
  options: [
    { id: "a", label: "Staging" },
    { id: "b", label: "Production" },
  ],
  ...overrides,
});

const item = (questions: readonly unknown[], overrides: Partial<PendingUserInputItem> = {}) =>
  ({ id: "input-1", requestId: "input-1", prompt: "?", questions, ...overrides }) as unknown as PendingUserInputItem;

interface AnswerRig {
  answers: UserInputAnswers;
  draft: string;
  readonly responded: Array<readonly [string, unknown]>;
  readonly notices: number[];
  operate: boolean;
  input: PendingUserInputItem | null;
  readonly api: ReturnType<typeof createUserInputAnswers>;
}

function answerRig(input: PendingUserInputItem): AnswerRig {
  const rig: AnswerRig = { answers: NO_USER_INPUT_ANSWERS, draft: "", responded: [], notices: [], operate: true, input, api: undefined as never };
  const displaced = createDisplacedAnswers({ readDraft: () => rig.draft, writeDraft: (value) => void (rig.draft = value) });
  Object.assign(rig, {
    api: createUserInputAnswers({
      input: () => rig.input,
      answers: () => rig.answers,
      setAnswers: (next) => void (rig.answers = next),
      canOperate: () => rig.operate,
      displaced,
      threadKey: () => "thread-a",
      notifySetAside: () => void rig.notices.push(1),
      respond: (requestId, answers) => void rig.responded.push([requestId, answers]),
    }),
  });
  return rig;
}

describe("the composer as a question's answer field (usePendingThreadRequests)", () => {
  test("an answer does not go on while a pasted key is pending (web canAdvance with attachmentBlockReason)", () => {
    const answered: unknown[] = [];
    const input = item([question("q1", { options: [] })]);
    const api = createUserInputAnswers({
      held: () => true,
      input: () => input,
      answers: () => NO_USER_INPUT_ANSWERS,
      setAnswers: () => undefined,
      canOperate: () => true,
      displaced: createDisplacedAnswers({ readDraft: () => "", writeDraft: () => undefined }),
      threadKey: () => "thread-a",
      notifySetAside: () => undefined,
      respond: (requestId) => void answered.push(requestId),
    });
    api.advance();
    expect(answered).toEqual([]);
  });

  test("typing is the custom answer of the active question; the composer shows it", () => {
    const rig = answerRig(item([question("q1")]));
    rig.api.setCustom("the canary cluster");
    expect(answerFieldText({ pendingUserInput: rig.input, userInputAnswers: rig.answers })).toBe("the canary cluster");
    expect(rig.draft).toBe("");
  });

  test("with no question open the composer is the thread's draft", () => {
    expect(answerFieldText({ pendingUserInput: null, userInputAnswers: NO_USER_INPUT_ANSWERS })).toBeNull();
  });

  test("a suggested answer shows in the field until it is edited", () => {
    const input = item([question("q1", { options: [], initialAnswer: "release/next" })]);
    expect(answerFieldText({ pendingUserInput: input, userInputAnswers: NO_USER_INPUT_ANSWERS })).toBe("release/next");
  });

  test("a choice-only question has no custom answer to type", () => {
    const rig = answerRig(item([question("q1", { allowCustomAnswer: false })]));
    rig.api.setCustom("anything");
    expect(answerFieldText({ pendingUserInput: rig.input, userInputAnswers: rig.answers })).toBe("");
  });

  test("Enter advances to the next question, and the last Enter sends every answer under its question id", () => {
    const rig = answerRig(item([question("q1", { options: [] }), question("q2", { options: [] })]));
    rig.api.advance();
    expect(rig.responded).toEqual([]);
    rig.api.setCustom("one");
    rig.api.advance();
    expect(userInputProgress(rig.input!, rig.answers).progress.questionIndex).toBe(1);
    expect(answerFieldText({ pendingUserInput: rig.input, userInputAnswers: rig.answers })).toBe("");
    rig.api.setCustom("two");
    rig.api.advance();
    expect(rig.responded).toEqual([["input-1", { q1: "one", q2: "two" }]]);
  });

  test("Previous goes back with the typed answer kept", () => {
    const rig = answerRig(item([question("q1", { options: [] }), question("q2", { options: [] })]));
    rig.api.setCustom("one");
    rig.api.advance();
    rig.api.previous();
    expect(answerFieldText({ pendingUserInput: rig.input, userInputAnswers: rig.answers })).toBe("one");
  });

  test("an option replaces the typed answer; the typed text goes back to the thread draft with the set-aside notice", () => {
    const rig = answerRig(item([question("q1")]));
    rig.draft = "my earlier draft";
    rig.api.setCustom("the canary cluster");
    rig.api.select(1);
    expect(rig.draft).toBe("my earlier draft\n\nthe canary cluster");
    expect(rig.notices).toEqual([1]);
    expect(answerFieldText({ pendingUserInput: rig.input, userInputAnswers: rig.answers })).toBe("");
    rig.api.advance();
    expect(rig.responded).toEqual([["input-1", { q1: "Production" }]]);
  });

  test("typing the set-aside text back takes it out of the thread draft again", () => {
    const rig = answerRig(item([question("q1")]));
    rig.api.setCustom("the canary cluster");
    rig.api.select(0);
    expect(rig.draft).toBe("the canary cluster");
    rig.api.setCustom("the canary cluster");
    expect(rig.draft).toBe("");
  });

  test("an option picked with nothing typed sets nothing aside", () => {
    const rig = answerRig(item([question("q1")]));
    rig.draft = "draft";
    rig.api.select(0);
    expect(rig.draft).toBe("draft");
    expect(rig.notices).toEqual([]);
  });

  test("a multi-select toggles options and answers with an array", () => {
    const rig = answerRig(item([question("q1", { multiSelect: true })]));
    rig.api.select(0);
    rig.api.select(1);
    rig.api.select(0);
    rig.api.advance();
    expect(rig.responded).toEqual([["input-1", { q1: ["Production"] }]]);
  });

  test("a request the provider cannot resume, or a session without the operate scope, answers nothing", () => {
    const gone = answerRig(item([question("q1", { options: [] })], { responseCapability: "not_resumable" }));
    gone.api.setCustom("x");
    gone.api.advance();
    expect(gone.responded).toEqual([]);

    const denied = answerRig(item([question("q1", { options: [] })]));
    denied.operate = false;
    denied.api.setCustom("x");
    denied.api.advance();
    expect(denied.responded).toEqual([]);
  });

  test("a question that still needs an answer does not advance", () => {
    const rig = answerRig(item([question("q1", { options: [] }), question("q2", { options: [] })]));
    rig.api.advance();
    expect(userInputProgress(rig.input!, rig.answers).progress.questionIndex).toBe(0);
  });

  test("the answers of one request do not leak into the next", () => {
    const rig = answerRig(item([question("q1", { options: [] })]));
    rig.api.setCustom("one");
    rig.input = item([question("q1", { options: [] })], { id: "input-2", requestId: "input-2" });
    expect(answerFieldText({ pendingUserInput: rig.input, userInputAnswers: rig.answers })).toBe("");
  });
});

describe("choosing an option (web's handleOptionSelection)", () => {
  test("a single choice is taken and answers at once: the next question, or the submit", () => {
    const rig = answerRig(item([question("q1"), question("q2", { options: [] })]));
    rig.api.choose(1);
    expect(userInputProgress(rig.input!, rig.answers).progress.questionIndex).toBe(1);
    expect(rig.responded).toEqual([]);

    const last = answerRig(item([question("q1")]));
    last.api.choose(0);
    expect(last.responded).toEqual([["input-1", { q1: "Staging" }]]);
  });

  test("a multi-select option is only toggled", () => {
    const rig = answerRig(item([question("q1", { multiSelect: true })]));
    rig.api.choose(0);
    rig.api.choose(1);
    expect(rig.responded).toEqual([]);
    rig.api.advance();
    expect(rig.responded).toEqual([["input-1", { q1: ["Staging", "Production"] }]]);
  });

  test("an option the question does not have is ignored", () => {
    const rig = answerRig(item([question("q1")]));
    rig.api.choose(5);
    expect(rig.responded).toEqual([]);
  });
});

describe("Alt+digit in the composer (web's answerBoxShortcutDigit)", () => {
  const key = (overrides: Record<string, unknown>) => ({ name: "char", text: "2", alt: true, ctrl: false, shift: false, ...overrides }) as never;
  const open = (overrides: Partial<PendingUserInputItem> = {}) => item([question("q1")], overrides);

  test("selects option N of the active question when it is answerable and the composer has focus", () => {
    expect(answerShortcutOption({ input: open(), answers: NO_USER_INPUT_ANSWERS, responding: false, composerFocused: true, key: key({}) })).toBe(1);
    expect(answerShortcutOption({ input: open(), answers: NO_USER_INPUT_ANSWERS, responding: false, composerFocused: true, key: key({ text: "1" }) })).toBe(0);
  });

  test("is left alone without focus, without a question, past the last option, or for any other chord", () => {
    const base = { input: open(), answers: NO_USER_INPUT_ANSWERS, responding: false, composerFocused: true, key: key({}) };
    expect(answerShortcutOption({ ...base, composerFocused: false })).toBeNull();
    expect(answerShortcutOption({ ...base, input: null })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ text: "3" }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ alt: false }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ ctrl: true }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ shift: true }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ text: "0" }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ name: "up", text: "" }) })).toBeNull();
  });

  test("is left alone while the question cannot be answered", () => {
    const base = { answers: NO_USER_INPUT_ANSWERS, responding: false, composerFocused: true, key: key({}) };
    expect(answerShortcutOption({ ...base, input: open({ responseCapability: "not_resumable" }) })).toBeNull();
    expect(answerShortcutOption({ ...base, input: open({ canRespond: false }) })).toBeNull();
    expect(answerShortcutOption({ ...base, input: open(), responding: true })).toBeNull();
  });

  test("on a choice-only question a bare digit picks too: web disables the composer there, so its document listener takes the digit", () => {
    const choiceOnly = item([question("q1", { allowCustomAnswer: false })]);
    const base = { input: choiceOnly, answers: NO_USER_INPUT_ANSWERS, responding: false, composerFocused: true };
    expect(answerShortcutOption({ ...base, key: key({ alt: false, text: "2" }) })).toBe(1);
    expect(answerShortcutOption({ ...base, key: key({ alt: true, text: "1" }) })).toBe(0);
    expect(answerShortcutOption({ ...base, key: key({ alt: false, text: "3" }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ alt: false, ctrl: true }) })).toBeNull();
    expect(answerShortcutOption({ ...base, key: key({ alt: false, shift: true }) })).toBeNull();
    // A question that takes typing keeps its bare digits for the composer.
    expect(answerShortcutOption({ ...base, input: open(), key: key({ alt: false }) })).toBeNull();
  });

  test("works on the question the user is on", () => {
    const input = item([question("q1"), question("q2", { options: [{ id: "x", label: "Only" }] })]);
    const answers = { "input-1": { index: 1, drafts: {} } } as UserInputAnswers;
    const base = { input, answers, responding: false, composerFocused: true };
    expect(answerShortcutOption({ ...base, key: key({ text: "1" }) })).toBe(0);
    expect(answerShortcutOption({ ...base, key: key({ text: "2" }) })).toBeNull();
  });
});

describe("the primary pill while a question is open (ComposerPrimaryActions formatPendingPrimaryActionLabel)", () => {
  const label = (input: Partial<Parameters<typeof pendingPrimaryActionLabel>[0]>) =>
    pendingPrimaryActionLabel({ compact: false, isLastQuestion: true, isResponding: false, questionIndex: 0, ...input });

  test("the full labels", () => {
    expect(label({ isLastQuestion: false })).toBe("Next question");
    expect(label({ isLastQuestion: true, questionIndex: 0 })).toBe("Submit answer");
    expect(label({ isLastQuestion: true, questionIndex: 1 })).toBe("Submit answers");
    expect(label({ isResponding: true })).toBe("Submitting...");
  });

  test("the compact labels", () => {
    expect(label({ compact: true, isLastQuestion: false })).toBe("Next");
    expect(label({ compact: true, isLastQuestion: true, questionIndex: 2 })).toBe("Submit");
    expect(label({ compact: true, isResponding: true })).toBe("Submitting...");
  });

  const pill = (input: PendingUserInputItem | null, answers: UserInputAnswers = NO_USER_INPUT_ANSWERS, responding = false) =>
    pendingQuestionPill({ pendingUserInput: input, userInputAnswers: answers, threadRequests: { responding: responding ? ["input-1"] : [], errors: {} } }, false);

  test("is off with no question, and enabled only when the question can advance or the answers are complete", () => {
    expect(pill(null)).toBeNull();
    const two = item([question("q1"), question("q2", { options: [] })]);
    expect(pill(two)).toEqual({ label: "Next question", enabled: false });
    expect(pill(two, { "input-1": { index: 0, drafts: { q1: { selectedOptionValues: ["Staging"] } } } })).toEqual({ label: "Next question", enabled: true });
    const last = { "input-1": { index: 1, drafts: { q1: { selectedOptionValues: ["Staging"] } } } };
    expect(pill(two, last)).toEqual({ label: "Submit answers", enabled: false });
    expect(pill(two, { "input-1": { index: 1, drafts: { q1: { selectedOptionValues: ["Staging"] }, q2: { customAnswer: "x" } } } })).toEqual({ label: "Submit answers", enabled: true });
  });

  test("shows Submitting... and is off while the answer is in flight or the provider cannot take it", () => {
    const one = item([question("q1", { options: [] })]);
    const typed = { "input-1": { index: 0, drafts: { q1: { customAnswer: "x" } } } };
    expect(pill(one, typed, true)).toEqual({ label: "Submitting...", enabled: false });
    expect(pill(item([question("q1", { options: [] })], { responseCapability: "not_resumable" }), typed)).toEqual({ label: "Submitting...", enabled: false });
    expect(pill(item([question("q1", { options: [] })], { canRespond: false }), typed)).toEqual({ label: "Submit answer", enabled: false });
  });
});
