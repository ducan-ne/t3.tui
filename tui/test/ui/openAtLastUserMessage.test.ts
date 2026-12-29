/** `client.openThreadsAtLastUserMessage` (web MessagesTimeline): a thread opens at the last prompt, not at the end. */
import { describe, expect, test } from "bun:test";

import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const at = "2026-01-01T00:00:00.000Z";
const message = (id: string, role: "user" | "assistant", text: string) =>
  ({ type: "message", id, createdAt: at, message: { id, role, text, attachments: [], runId: `run-${id}`, streaming: false, visibility: "visible" } }) as never;
const reply = Array.from({ length: 40 }, (_, row) => `answer line ${row}`).join("\n\n");

function open(openThreadsAtLastUserMessage: boolean) {
  const harness = createHarness({ sidebarVisible: false, messages: [], feedEntries: [], clientSettings: { openThreadsAtLastUserMessage } as never });
  const app = createUiTestApp(harness, { columns: 100, rows: 30 });
  const show = (activeThreadId: string, feedEntries: unknown[]) => {
    harness.state = { ...harness.state, activeThreadId, feedEntries: feedEntries as never };
    app.frame.redraw();
    app.settle();
  };
  // The thread's messages arrive after it is selected.
  show("t2", []);
  show("t2", [message("u1", "user", "the last question"), message("a1", "assistant", reply)]);
  app.frame.redraw();
  app.settle();
  return screenText(app);
}

describe("opening a thread", () => {
  test("shows the last prompt at the top when the setting is on", () => {
    const screen = open(true);
    expect(screen).toContain("the last question");
    expect(screen).not.toContain("answer line 39");
  });

  test("opens at the end when it is off", () => {
    const screen = open(false);
    expect(screen).toContain("answer line 39");
    expect(screen).not.toContain("the last question");
  });
});
