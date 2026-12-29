/**
 * `thread.previousTurn`, `thread.nextTurn` (web's minimap step) and `chat.citeSelection` (web's selection toolbar
 * key), which act on the transcript drawn last.
 */
import { describe, expect, test } from "bun:test";

import { T3Shared } from "../../src/t3-bridge/index.ts";
import { invokeTuiKeybindingCommand } from "../../src/platform/keybindingHandlers.ts";
import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

const at = "2026-01-01T00:00:00.000Z";

const message = (id: string, role: "user" | "assistant", text: string) =>
  ({ type: "message", id, createdAt: at, message: { id, role, text, attachments: [], runId: `run-${id}`, streaming: false, visibility: "visible" } }) as never;

/** Three turns, each reply tall enough that only one turn fits the screen. */
function mount() {
  const reply = (turn: number) => Array.from({ length: 30 }, (_, row) => `answer ${turn} line ${row}`).join("\n\n");
  const harness = createHarness({
    sidebarVisible: false,
    messages: [],
    feedEntries: [1, 2, 3].flatMap((turn) => [message(`u${turn}`, "user", `question ${turn}`), message(`a${turn}`, "assistant", reply(turn))]),
  });
  const inserted: string[] = [];
  harness.actions.insertComposerText = (text) => void inserted.push(text);
  const app = createUiTestApp(harness, { columns: 100, rows: 30 });
  app.settle();
  const run = (command: "thread.previousTurn" | "thread.nextTurn" | "chat.citeSelection") => {
    const handled = invokeTuiKeybindingCommand(command, harness.state, harness.actions);
    app.frame.redraw();
    app.settle();
    return handled;
  };
  return { app, run, inserted };
}

describe("turn navigation", () => {
  test("previous and next step prompt by prompt, and leave the key alone past either end", () => {
    const { app, run } = mount();
    // At the live edge the last turn is current, and there is no next one.
    expect(run("thread.nextTurn")).toBe(false);
    expect(run("thread.previousTurn")).toBe(true);
    expect(screenText(app)).toContain("question 2");
    expect(run("thread.previousTurn")).toBe(true);
    expect(screenText(app)).toContain("question 1");
    expect(run("thread.previousTurn")).toBe(false);
    expect(run("thread.nextTurn")).toBe(true);
    expect(screenText(app)).toContain("question 2");
  });
});

describe("cite selection", () => {
  test("a selection inside one reply goes into the composer as a citation of that message", () => {
    const { app, run, inserted } = mount();
    expect(run("chat.citeSelection")).toBe(false);
    const line = app.find("answer 3 line 29")!;
    // SGR mouse reports: press, drag to the last cell, release.
    const end = line.x + "answer 3 line 29".length;
    app.input(`\x1b[<0;${line.x + 1};${line.y + 1}M`);
    app.input(`\x1b[<32;${end};${line.y + 1}M`);
    app.input(`\x1b[<0;${end};${line.y + 1}m`);
    app.settle();
    expect(run("chat.citeSelection")).toBe(true);
    const [citation] = T3Shared.AssistantCitations.collectAssistantCitations(inserted[0]!);
    expect(citation?.citation).toMatchObject({ environmentId: "env", threadId: "t1", messageId: "a3", text: "answer 3 line 29" });
  });
});
