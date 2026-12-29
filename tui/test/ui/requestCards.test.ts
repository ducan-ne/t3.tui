/**
 * The agent's feedback request and MCP sign-in notice in the thread feed, and the sign-in dialog: what web's
 * `FeedbackRequestCard`, `McpSignInCard`, `McpSignInAction` and `McpSignInDialog` show and which call each button
 * makes. The feed is built from real turn items by client-runtime's own `buildThreadFeed`.
 */
import { describe, expect, test } from "bun:test";

import * as DateTime from "effect/DateTime";

import type { McpNoticeView, McpSignInDialogView } from "../../src/state/mcpSignIn.ts";
import { T3WorkLog } from "../../src/t3-bridge/index.ts";
import type { ThreadRequestCards } from "../../src/state/requestCards.ts";
import type { TuiAppActions } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

type FeedbackActions = NonNullable<TuiAppActions["feedbackRequest"]>;
type McpActions = NonNullable<TuiAppActions["mcpSignIn"]>;

const base = {
  threadId: "thread-1",
  runId: "run-1",
  nodeId: null,
  providerThreadId: "pt-1",
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: null,
  completedAt: null,
  createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
};

const trace = {
  turns: 3,
  truncated: false,
  entries: [
    { turn: 2, type: "user", length: 16, text: "why does it hang" },
    { turn: 3, type: "assistant", length: 19, text: "let me look at that" },
  ],
};
const outline = { ...trace, entries: trace.entries.map(({ text: _text, ...entry }) => entry) };

const feedbackItem = (overrides: Record<string, unknown> = {}) => ({
  ...base,
  type: "feedback_request",
  id: "item-fb",
  feedbackStatus: "pending",
  preview: { kind: "bug", subject: "Shell hangs on exit", expected: "A prompt", actual: "Nothing happened", workaround: "", trace: outline },
  conversationTrace: trace,
  ...overrides,
});

const noticeItem = (overrides: Record<string, unknown> = {}) => ({
  ...base,
  type: "system_notice",
  id: "item-notice",
  ordinal: 2,
  message: "linear needs a sign-in",
  mcpSignIn: { server: "linear", requested: true },
  ...overrides,
});

const feedFor = (items: readonly unknown[], visibility = "local") =>
  T3WorkLog.ThreadFeed.buildThreadFeed(items.map((item) => ({ visibility, item })) as never) as never[];

const feedbackCard = (overrides: Record<string, unknown> = {}) => ({
  canAnswer: true,
  submitting: false,
  error: null,
  includeConversation: false,
  ...overrides,
});

const mcpNotice = (overrides: Partial<McpNoticeView> = {}): McpNoticeView => ({
  environmentId: "env",
  threadId: "thread-1",
  providerThreadId: "pt-1",
  server: "linear",
  requested: true,
  noticeAt: 0,
  allowed: true,
  signedIn: false,
  summary: "https://mcp.linear.app/mcp",
  canTurnOff: false,
  turnedOff: false,
  dismissible: true,
  ...overrides,
});

function mount(items: readonly unknown[], cards: Partial<ThreadRequestCards> = {}, options: { visibility?: string } = {}) {
  const harness = createHarness({
    sidebarVisible: false,
    activeThreadId: "thread-1",
    messages: [],
    feedEntries: feedFor(items, options.visibility),
    requestCards: { environmentId: "env", feedback: {}, mcp: {}, ...cards },
  });
  const calls: unknown[][] = [];
  const feedbackRequest: FeedbackActions = {
    answer: async (target, reply) => (calls.push(["answer", target, reply]), true),
    toggleConversation: (itemId) => void calls.push(["toggle", itemId]),
  };
  const mcpSignIn: McpActions = {
    begin: async (target) => void calls.push(["begin", target]),
    dismiss: async (request) => void calls.push(["dismiss", request]),
    turnOff: async (request) => void calls.push(["turnOff", request]),
    retry: async () => void calls.push(["retry"]),
    cancel: () => void calls.push(["cancel"]),
    setCallbackUrl: () => undefined,
    finish: async () => (calls.push(["finish"]), true),
    openPage: () => void calls.push(["openPage"]),
    copyLink: () => void calls.push(["copyLink"]),
  };
  Object.assign(harness.actions, { feedbackRequest, mcpSignIn });
  const app = createUiTestApp(harness, { columns: 150, rows: 40 });
  app.frame.redraw();
  app.settle();
  return { app, harness, calls };
}

function press(app: ReturnType<typeof createUiTestApp>, label: string) {
  const at = app.find(label);
  if (at === null) throw new Error(`no ${label} on screen:\n${screenText(app)}`);
  app.click(at.x + 1, at.y);
  app.settle();
}

describe("feedback request card (FeedbackRequestCard)", () => {
  test("a pending request shows what would be sent, the conversation switch and both buttons", () => {
    const { app } = mount([feedbackItem()], { feedback: { "item-fb": feedbackCard() } });
    const text = screenText(app);
    expect(text).toContain("Send this report to the T3 team?");
    expect(text).toContain("Nothing is sent unless you press Send.");
    expect(text).toContain("[ ] Include the conversation");
    expect(text).toContain("Adds the text of your messages and the agent's replies in the last 2 turns.");
    expect(text).toContain("Shell hangs on exit");
    expect(text).toContain("A prompt");
    expect(text).toContain("Nothing happened");
    expect(text).toContain("Outline of 3 recent turns");
    expect(text).toContain("[Don't send]");
    expect(text).toContain("[Send]");
    // The conversation's text is not in the outline.
    expect(text).not.toContain("why does it hang");
  });

  test("Send and Don't send answer through the card's request, for this thread and environment", () => {
    const { app, calls } = mount([feedbackItem()], { feedback: { "item-fb": feedbackCard() } });
    press(app, "[Send]");
    press(app, "[Don't send]");
    const target = { environmentId: "env", threadId: "thread-1", itemId: "item-fb" };
    expect(calls).toEqual([["answer", target, "send"], ["answer", target, "decline"]]);
  });

  test("the buttons are reachable by keyboard: Tab to a button, Enter presses it", () => {
    const harness = createHarness({
      sidebarVisible: false,
      activeThreadId: "thread-1",
      messages: [],
      feedEntries: feedFor([feedbackItem({ conversationTrace: undefined })]),
      requestCards: { environmentId: "env", feedback: { "item-fb": feedbackCard() }, mcp: {} },
    });
    const calls: unknown[][] = [];
    const feedbackRequest: FeedbackActions = { answer: async (target, reply) => (calls.push([target, reply]), true), toggleConversation: () => undefined };
    Object.assign(harness.actions, { feedbackRequest });
    const app = createUiTestApp(harness, { columns: 150, rows: 40, shortcuts: true });
    app.frame.redraw();
    app.settle();
    // The transcript, then Don't send, then Send.
    for (let tab = 0; tab < 3; tab += 1) app.press("tab");
    app.settle();
    app.press("enter");
    app.press("tab");
    app.settle();
    app.press("enter");
    app.settle();
    const target = { environmentId: "env", threadId: "thread-1", itemId: "item-fb" };
    expect(calls).toEqual([[target, "decline"], [target, "send"]]);
  });

  test("the switch toggles, and on it the preview is what Send sends: the conversation's text", () => {
    const { app, harness, calls } = mount([feedbackItem()], { feedback: { "item-fb": feedbackCard() } });
    press(app, "[ ] Include the conversation");
    expect(calls).toEqual([["toggle", "item-fb"]]);
    harness.state = { ...harness.state, requestCards: { environmentId: "env", feedback: { "item-fb": feedbackCard({ includeConversation: true }) }, mcp: {} } };
    app.frame.redraw();
    app.settle();
    press(app, "▸ Outline of");
    const text = screenText(app);
    expect(text).toContain("[x] Include the conversation");
    expect(text).toContain("why does it hang");
    expect(text).toContain("let me look at that");
  });

  test("a report with no conversation to include has no switch", () => {
    const { app } = mount([feedbackItem({ conversationTrace: undefined })], { feedback: { "item-fb": feedbackCard() } });
    expect(screenText(app)).not.toContain("Include the conversation");
  });

  test("without the scope the card says who can answer, and its buttons do nothing", () => {
    const { app, calls } = mount([feedbackItem()], { feedback: { "item-fb": feedbackCard({ canAnswer: false }) } });
    expect(screenText(app)).toContain("Only someone who can run agents on this machine can send or decline it.");
    press(app, "[Send]");
    press(app, "[Don't send]");
    expect(calls).toEqual([]);
  });

  test("a failed answer shows the server's message in place of the scope note", () => {
    const { app } = mount([feedbackItem()], { feedback: { "item-fb": feedbackCard({ error: "This feedback report was already answered." }) } });
    expect(screenText(app)).toContain("This feedback report was already answered.");
  });

  test("while an answer is in flight the buttons do nothing", () => {
    const { app, calls } = mount([feedbackItem()], { feedback: { "item-fb": feedbackCard({ submitting: true }) } });
    press(app, "[Send]");
    expect(calls).toEqual([]);
  });

  test("an answered request is one row, and opens to the report", () => {
    const { app } = mount([feedbackItem({ feedbackStatus: "sent" })]);
    expect(screenText(app)).toContain("Feedback for the T3 team · Sent");
    expect(screenText(app)).not.toContain("Shell hangs on exit");
    press(app, "Feedback for the T3 team");
    expect(screenText(app)).toContain("Shell hangs on exit");
    expect(screenText(app)).not.toContain("[Send]");
  });

  test("declined and closed requests read 'Not sent' and 'Closed without sending'", () => {
    expect(screenText(mount([feedbackItem({ feedbackStatus: "declined" })]).app)).toContain("Feedback for the T3 team · Not sent");
    expect(screenText(mount([feedbackItem({ feedbackStatus: "cancelled" })]).app)).toContain("Feedback for the T3 team · Closed without sending");
  });

  test("a request pending in the original thread of a fork has no buttons", () => {
    const { app } = mount([feedbackItem()], {}, { visibility: "inherited" });
    expect(screenText(app)).toContain("Feedback for the T3 team · Waiting in the original thread");
    expect(screenText(app)).not.toContain("[Send]");
  });
});

describe("MCP sign-in card (McpSignInCard)", () => {
  test("a requested notice is a card with the server's address and Sign in, which begins the sign-in for the notice", () => {
    const { app, calls } = mount([noticeItem()], { mcp: { "item-notice": mcpNotice() } });
    const text = screenText(app);
    expect(text).toContain("Sign in to linear");
    expect(text).toContain("https://mcp.linear.app/mcp");
    expect(text).toContain("The agent needs this sign-in to use the server. You'll finish it in your browser.");
    expect(text).not.toContain("linear needs a sign-in");
    press(app, "[Sign in]");
    expect(calls).toEqual([["begin", { environmentId: "env", threadId: "thread-1", providerThreadId: "pt-1", server: "linear" }]]);
  });

  test("once signed in it settles into one quiet row", () => {
    const { app } = mount([noticeItem()], { mcp: { "item-notice": mcpNotice({ signedIn: true }) } });
    const text = screenText(app);
    expect(text).toContain("Signed in to linear ✓");
    expect(text).not.toContain("[Sign in]");
  });

  test("without the scope it says T3 Code needs the sign-in, and offers none", () => {
    const { app } = mount([noticeItem()], { mcp: { "item-notice": mcpNotice({ allowed: false }) } });
    const text = screenText(app);
    expect(text).toContain("linear needs a sign-in in T3 Code");
    expect(text).not.toContain("[Sign in]");
  });
});

describe("MCP sign-in action on a notice row (McpSignInAction)", () => {
  const plain = () => noticeItem({ mcpSignIn: { server: "notion" } });
  const view = (overrides: Partial<McpNoticeView> = {}) => ({ "item-notice": mcpNotice({ requested: false, server: "notion", ...overrides }) });

  test("the notice stays its row and gains Sign in and Don't ask again, each making its call", () => {
    const { app, calls } = mount([plain()], { mcp: view() });
    expect(screenText(app)).toContain("linear needs a sign-in");
    press(app, "[Sign in]");
    press(app, "[Don't ask again]");
    expect(calls).toEqual([
      ["begin", { environmentId: "env", threadId: "thread-1", providerThreadId: "pt-1", server: "notion" }],
      ["dismiss", { environmentId: "env", server: "notion" }],
    ]);
  });

  test("the agent's own server offers Turn off instead, and reads Turned off once it is", () => {
    const offered = mount([plain()], { mcp: view({ canTurnOff: true, dismissible: false }) });
    expect(screenText(offered.app)).not.toContain("Don't ask again");
    press(offered.app, "[Turn off]");
    expect(offered.calls).toEqual([["turnOff", { environmentId: "env", server: "notion" }]]);
    const off = screenText(mount([plain()], { mcp: view({ turnedOff: true }) }).app);
    expect(off).toContain("Turned off");
    expect(off).not.toContain("[Sign in]");
  });

  test("Don't ask again is not offered when it cannot be written or the server is already listed", () => {
    expect(screenText(mount([plain()], { mcp: view({ dismissible: false }) }).app)).not.toContain("Don't ask again");
  });

  test("a signed-in notice says 'Signed in' instead of the buttons", () => {
    const text = screenText(mount([plain()], { mcp: view({ signedIn: true }) }).app);
    expect(text).toContain("Signed in");
    expect(text).not.toContain("[Sign in]");
  });

  test("without the scope the row has no action", () => {
    const text = screenText(mount([plain()], { mcp: view({ allowed: false }) }).app);
    expect(text).toContain("linear needs a sign-in");
    expect(text).not.toContain("[Sign in]");
    expect(text).not.toContain("Don't ask again");
  });
});

describe("the sign-in dialog (McpSignInDialog)", () => {
  const URL = "https://linear.app/oauth/authorize?state=abc";
  function dialog(signIn: Partial<McpSignInDialogView> = {}) {
    const harness = createHarness({
      sidebarVisible: false,
      modal: { kind: "mcp-sign-in" },
      mcpSignIn: { server: "linear", phase: "ready", url: URL, message: null, callbackUrl: "", ...signIn },
    });
    const calls: unknown[][] = [];
    const set = (patch: Partial<McpSignInDialogView>) => {
      harness.state = { ...harness.state, mcpSignIn: { ...harness.state.mcpSignIn!, ...patch } };
    };
    const mcpSignIn: McpActions = {
      begin: async () => undefined,
      dismiss: async () => undefined,
      turnOff: async () => undefined,
      retry: async () => void calls.push(["retry"]),
      cancel: () => void calls.push(["cancel"]),
      setCallbackUrl: (value) => (calls.push(["callback", value]), set({ callbackUrl: value })),
      finish: async () => (calls.push(["finish"]), true),
      openPage: () => void calls.push(["openPage"]),
      copyLink: () => void calls.push(["copyLink"]),
    };
    Object.assign(harness.actions, { mcpSignIn });
    const app = createUiTestApp(harness, { columns: 100, rows: 30, shortcuts: true });
    app.frame.redraw();
    app.settle();
    return { app, harness, calls };
  }

  test("shows web's title and help, the page's two buttons, the field and Cancel / Finish sign-in", () => {
    const { app } = dialog();
    const text = screenText(app);
    expect(text).toContain("Sign in to linear");
    expect(text).toContain("Approve access in your browser.");
    expect(text).toContain("paste it here.");
    expect(text).toContain("[Open sign-in page]");
    expect(text).toContain("[Copy link]");
    expect(text).toContain("Address of the page your browser opened");
    expect(text).toContain("[Cancel]");
    expect(text).toContain("[Finish sign-in]");
  });

  test("Open sign-in page and Copy link press their actions", () => {
    const { app, calls } = dialog();
    press(app, "[Open sign-in page]");
    press(app, "[Copy link]");
    expect(calls).toEqual([["openPage"], ["copyLink"]]);
  });

  test("a pasted address goes into the field, and Enter finishes", () => {
    const { app, calls } = dialog();
    app.type("http://localhost:6274/callback?code=fake-code");
    app.settle();
    expect(calls.at(-1)).toEqual(["callback", "http://localhost:6274/callback?code=fake-code"]);
    expect(screenText(app)).toContain("http://localhost:6274/callback?code=fake-code");
    app.press("enter");
    app.settle();
    expect(calls.at(-1)).toEqual(["finish"]);
  });

  test("Escape cancels", () => {
    const { app, calls } = dialog();
    app.press("escape");
    app.settle();
    expect(calls).toEqual([["cancel"]]);
  });

  test("Finish sign-in does nothing until an address is pasted", () => {
    const { app, calls } = dialog();
    press(app, "[Finish sign-in]");
    expect(calls).toEqual([]);
    const typed = dialog({ callbackUrl: "http://localhost/cb" });
    press(typed.app, "[Finish sign-in]");
    expect(typed.calls).toEqual([["finish"]]);
  });

  test("while starting it says so and has no page yet; while finishing Finish is off", () => {
    const starting = dialog({ phase: "starting", url: null });
    const text = screenText(starting.app);
    expect(text).toContain("Starting the sign-in…");
    expect(text).not.toContain("[Open sign-in page]");
    const finishing = dialog({ phase: "finishing", callbackUrl: "http://localhost/cb" });
    press(finishing.app, "[Finish sign-in]");
    expect(finishing.calls).toEqual([]);
  });

  test("a failed start shows its message and Try again", () => {
    const { app, calls } = dialog({ phase: "failed", url: null, message: "linear is unreachable" });
    const text = screenText(app);
    expect(text).toContain("linear is unreachable");
    expect(text).not.toContain("[Finish sign-in]");
    press(app, "[Try again]");
    expect(calls).toEqual([["retry"]]);
  });

  test("a failed finish keeps the page and the field, with Finish sign-in again", () => {
    const { app } = dialog({ phase: "failed", message: "That address has no code.", callbackUrl: "http://localhost/cb" });
    const text = screenText(app);
    expect(text).toContain("That address has no code.");
    expect(text).toContain("[Open sign-in page]");
    expect(text).toContain("http://localhost/cb");
    expect(text).toContain("[Finish sign-in]");
    expect(text).not.toContain("[Try again]");
  });
});
