/**
 * The composer answering the agent's open requests, through the integrated app with real key routing.
 * Web: `ChatComposer.tsx` (the field's value and placeholder while a question or approval is open),
 * `useComposerSend.ts` (`answeringQuestion` -> `onAdvanceActivePendingUserInput`; a send over approvals steers).
 */
import { describe, expect, test } from "bun:test";

import type { PendingApprovalItem, PendingUserInputItem } from "../../src/ui/types.ts";
import { clickComposer, clickText, createParityHarness, mountParityApp, screenText } from "../parity/harness.ts";

const approval = (overrides: Partial<PendingApprovalItem> = {}): PendingApprovalItem => ({
  id: "req-1",
  requestId: "req-1",
  title: "Run command",
  description: "Run the migration?",
  responseCapability: "live",
  options: [
    { id: "decline", decision: "decline", label: "Decline" },
    { id: "accept", decision: "accept", label: "Approve" },
  ],
  ...overrides,
});

const questions = (overrides: Record<string, unknown>[] = []) =>
  (overrides.length === 0
    ? [
        { id: "q1", question: "Where to?", options: [{ id: "a", label: "Staging" }, { id: "b", label: "Production" }] },
        { id: "q2", question: "Anything else?" },
      ]
    : overrides) as never;

const userInput = (overrides: Partial<PendingUserInputItem> = {}): PendingUserInputItem => ({
  id: "input-1",
  requestId: "input-1",
  prompt: "?",
  questions: questions(),
  ...overrides,
});

function mount(overrides: Parameters<typeof createParityHarness>[0] = {}) {
  const harness = createParityHarness(overrides);
  const sent: Array<{ readonly payload: { readonly text: string; readonly dispatchMode?: unknown }; readonly options: unknown }> = [];
  Object.assign(harness.actions, {
    submitComposerPayload(payload: (typeof sent)[number]["payload"], options: unknown) {
      sent.push({ payload, options });
      return Promise.resolve(true);
    },
  });
  const app = mountParityApp(harness, { columns: 130, rows: 34 });
  clickComposer(app);
  return { harness, app, sent };
}

function settle(app: ReturnType<typeof mountParityApp>) {
  app.frame.redraw();
  app.settle();
}

describe("the composer's placeholder over a pending request (ChatComposer placeholder precedence)", () => {
  test("an approval that takes feedback asks for it; one that does not invites a redirect", () => {
    const withFeedback = mount({ pendingApproval: approval({ supportsFeedback: true }) });
    expect(screenText(withFeedback.app)).toContain("Send feedback to decline this request");
    const without = mount({ pendingApproval: approval() });
    expect(screenText(without.app)).toContain("Send a message to decline and redirect the agent");
  });

  test("a question reads its active question: options invite an answer or the selected one, none asks to type, choices only point up", () => {
    const options = mount({ pendingUserInput: userInput() });
    expect(screenText(options.app)).toContain("Type your own answer, or leave this blank");

    // The second question has no options, though the first has: the active one decides.
    const second = mount({ pendingUserInput: userInput() });
    second.harness.actions.userInputAnswers!.select(0);
    second.harness.actions.userInputAnswers!.advance();
    settle(second.app);
    expect(screenText(second.app)).toContain("Type your answer");
    expect(screenText(second.app)).not.toContain("Type your own answer");

    const choiceOnly = mount({
      pendingUserInput: userInput({ questions: questions([{ id: "q1", question: "Where?", allowCustomAnswer: false, options: [{ id: "a", label: "Staging" }] }]) }),
    });
    expect(screenText(choiceOnly.app)).toContain("Choose an option above");
  });
});

describe("the composer is the answer field while a question is open (useComposerSend answeringQuestion)", () => {
  test("Enter advances to the next question or submits; it never sends a message", () => {
    const { harness, app, sent } = mount({ pendingUserInput: userInput() });
    harness.answers.open(harness.state.pendingUserInput);
    settle(app);
    app.type("the canary cluster");
    settle(app);
    expect(screenText(app)).toContain("the canary cluster");
    app.press("enter");
    expect(harness.calls.filter((call) => call[0] === "advance")).toHaveLength(1);
    expect(harness.calls.some((call) => call[0] === "submitComposer")).toBe(false);
    expect(sent).toEqual([]);
    settle(app);
    expect(screenText(app)).toContain("Input required · 2/2");
    app.type("after the freeze");
    app.press("enter");
    expect(harness.calls.filter((call) => call[0] === "respondUserInput")).toEqual([
      ["respondUserInput", "input-1", { q1: "the canary cluster", q2: "after the freeze" }],
    ]);
    expect(sent).toEqual([]);
  });

  test("an empty composer still advances: the selected option is the answer", () => {
    const { harness, app, sent } = mount({ pendingUserInput: userInput() });
    harness.answers.open(harness.state.pendingUserInput);
    settle(app);
    app.press("enter");
    expect(harness.calls.filter((call) => call[0] === "advance")).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  test("the thread's own draft is stashed while the question is open and back when it is answered", () => {
    const { harness, app } = mount();
    app.type("my half-written message");
    settle(app);
    expect(screenText(app)).toContain("my half-written message");
    harness.answers.open(userInput({ questions: questions([{ id: "q1", question: "Where?" }]) }));
    settle(app);
    expect(screenText(app)).not.toContain("my half-written message");
    app.type("the canary cluster");
    settle(app);
    expect(screenText(app)).toContain("the canary cluster");
    harness.answers.open(null);
    settle(app);
    expect(screenText(app)).toContain("my half-written message");
    expect(screenText(app)).not.toContain("the canary cluster");
    expect(harness.state.composerDraft).toBe("my half-written message");
  });

  test("an option replaces the typed answer, and the typed text lands in the thread draft that comes back", () => {
    const { harness, app } = mount();
    harness.answers.open(userInput());
    app.type("the canary cluster");
    settle(app);
    harness.actions.userInputAnswers!.select(1);
    settle(app);
    expect(harness.state.composerDraft).toBe("");
    harness.answers.open(null);
    settle(app);
    expect(screenText(app)).toContain("the canary cluster");
  });
});

describe("a message sent over a pending approval (useComposerSend approval branch)", () => {
  test("Enter sends the text through the send path as a steer, even when follow-ups are set to queue", () => {
    const { harness, app, sent } = mount({
      pendingApproval: approval(),
      composerRunning: true,
      activeRunActive: true,
      clientSettings: { followUpBehavior: "queue" } as never,
    });
    app.type("use the staging database");
    settle(app);
    app.press("enter");
    expect(sent.map((entry) => [entry.payload.text, entry.payload.dispatchMode])).toEqual([["use the staging database", "steer"]]);
    expect(harness.calls.some((call) => call[0] === "submitComposer")).toBe(false);
  });

  test("any shown approval makes the send a steer, even when the first one is held (web's followUpBehavior)", () => {
    const { app, sent } = mount({
      pendingApproval: null,
      pendingApprovalShown: true,
      composerRunning: true,
      activeRunActive: true,
      clientSettings: { followUpBehavior: "queue" } as never,
    });
    app.type("use the staging database");
    settle(app);
    app.press("enter");
    expect(sent.map((entry) => entry.payload.dispatchMode)).toEqual(["steer"]);
  });

  test("without an approval the follow-up setting still decides", () => {
    const { app, sent } = mount({
      composerRunning: true,
      activeRunActive: true,
      clientSettings: { followUpBehavior: "queue" } as never,
    });
    app.type("later");
    settle(app);
    app.press("enter");
    expect(sent.map((entry) => entry.payload.dispatchMode)).toEqual(["queue"]);
  });
});

describe("the composer feeds web's typing guard (ChatComposer onTypingGuardDraftChange / Focus / Blur)", () => {
  function guarded() {
    const mounted = mount();
    const events: string[] = [];
    mounted.harness.actions.composerTypingGuard = {
      type: () => void events.push("type"),
      focus: () => void events.push("focus"),
      blur: () => void events.push("blur"),
    };
    return { ...mounted, events };
  }

  test("blur, focus and every edit of the draft are reported as they happen", () => {
    const { app, events } = guarded();
    // The composer starts focused; the sidebar's search takes the focus away.
    app.click(5, 2);
    settle(app);
    expect(events).toEqual(["blur"]);
    clickComposer(app);
    settle(app);
    expect(events).toEqual(["blur", "focus"]);
    app.type("hi");
    settle(app);
    expect(events).toEqual(["blur", "focus", "type", "type"]);
  });
});

describe("Alt+digit picks an option from the composer (ComposerPendingUserInputPanel answerBoxShortcutDigit)", () => {
  const views = (harness: ReturnType<typeof createParityHarness>) => {
    const seen: string[] = [];
    harness.actions.setActiveView = (view) => void seen.push(view);
    return seen;
  };

  test("with the composer focused, Alt+2 picks the second option, and a single choice answers at once", () => {
    const { harness, app } = mount({ pendingUserInput: userInput() });
    const seen = views(harness);
    settle(app);
    app.press("alt+2");
    settle(app);
    expect(screenText(app)).toContain("Input required · 2/2");
    expect(seen).toEqual([]);
    expect(harness.state.userInputAnswers?.["input-1"]?.drafts.q1?.selectedOptionValues).toEqual(["Production"]);
  });

  test("it wins over the view chord only there: Alt+1 switches views again once no question is open", () => {
    const { harness, app } = mount({ pendingUserInput: userInput() });
    const seen = views(harness);
    settle(app);
    app.press("alt+1");
    expect(seen).toEqual([]);
    harness.answers.open(null);
    settle(app);
    app.press("alt+1");
    expect(seen).toEqual(["threads"]);
  });

  test("with the focus elsewhere, or past the last option, Alt+digit keeps its view meaning", () => {
    const { harness, app } = mount({ pendingUserInput: userInput() });
    const seen = views(harness);
    settle(app);
    // Only two options: Alt+3 is not an option.
    app.press("alt+3");
    expect(harness.state.userInputAnswers?.["input-1"]?.drafts.q1).toBeUndefined();
    expect(seen).toEqual(["issues"]);
    app.click(5, 2);
    settle(app);
    app.press("alt+1");
    expect(harness.state.userInputAnswers?.["input-1"]?.drafts.q1).toBeUndefined();
    expect(seen.at(-1)).toBe("threads");
  });

  test("on a choice-only question a bare digit picks, composer focused or not", () => {
    const choiceOnly = userInput({ questions: questions([{ id: "q1", question: "Which?", allowCustomAnswer: false, options: [{ id: "a", label: "Schema" }, { id: "b", label: "UI" }] }]) });
    const { harness, app } = mount({ pendingUserInput: choiceOnly });
    settle(app);
    expect(screenText(app)).toContain("Choose an option above");
    app.press("2");
    expect(harness.calls.filter((call) => call[0] === "respondUserInput")).toEqual([["respondUserInput", "input-1", { q1: "UI" }]]);
  });

  test("a bare digit still types in the composer", () => {
    const { harness, app } = mount({ pendingUserInput: userInput() });
    settle(app);
    app.type("2");
    settle(app);
    expect(harness.state.composerDraft).toBe("2");
    expect(harness.state.userInputAnswers?.["input-1"]?.drafts.q1?.selectedOptionValues).toBeUndefined();
  });
});

describe("the send pill while a question is open (ComposerPrimaryActions)", () => {
  test("reads Next question until the last question, then Submit answers; off until the question can advance", () => {
    const { harness, app } = mount({ pendingUserInput: userInput() });
    settle(app);
    expect(screenText(app)).toContain("[Next question]");
    expect(screenText(app)).not.toContain("[↑ Send]");
    // Nothing is answered yet: pressing the pill does nothing.
    clickText(app, "[Next question]");
    expect(harness.calls.filter((call) => call[0] === "advance")).toEqual([]);

    harness.actions.userInputAnswers!.select(0);
    settle(app);
    clickText(app, "[Next question]");
    expect(harness.calls.filter((call) => call[0] === "advance")).toHaveLength(1);
    settle(app);
    expect(screenText(app)).toContain("[Submit answers]");
  });

  test("a lone question's pill reads Submit answer, and submits what the composer holds", () => {
    const { harness, app } = mount({ pendingUserInput: userInput({ questions: questions([{ id: "q1", question: "Anything else?" }]) }) });
    settle(app);
    expect(screenText(app)).toContain("[Submit answer]");
    app.type("after the freeze");
    settle(app);
    clickText(app, "[Submit answer]");
    expect(harness.calls.filter((call) => call[0] === "respondUserInput")).toEqual([["respondUserInput", "input-1", { q1: "after the freeze" }]]);
  });

  test("while the answer is in flight it reads Submitting... and does nothing", () => {
    const { harness, app } = mount({
      pendingUserInput: userInput({ questions: questions([{ id: "q1", question: "Anything else?" }]) }),
      threadRequests: { responding: ["input-1"], errors: {} },
    });
    app.type("x");
    settle(app);
    expect(screenText(app)).toContain("[Submitting...]");
    clickText(app, "[Submitting...]");
    expect(harness.calls.filter((call) => call[0] === "advance")).toEqual([]);
  });

  test("a narrow composer uses the compact labels", () => {
    const harness = createParityHarness({ sidebarVisible: false, pendingUserInput: userInput() });
    const app = mountParityApp(harness, { columns: 50, rows: 34 });
    settle(app);
    // The prompt's own [Next] button is above; the pill is on the controls row, with the model chip.
    const controls = app.screen().find((row) => row.includes("gpt-5.3"));
    expect(controls).toContain("[Next]");
    expect(controls).not.toContain("Next question");
  });

  test("without a question the pill is the ordinary send", () => {
    const { app } = mount();
    settle(app);
    expect(screenText(app)).toContain("[↑ Send]");
  });
});
