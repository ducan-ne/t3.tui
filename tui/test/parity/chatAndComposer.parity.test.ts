import { describe, expect, test } from "bun:test";
import {
  clickSidebarText,
  clickText,
  composerCalls,
  createParityHarness,
  mountParityApp,
  screenText,
} from "./harness.ts";

describe("chat transcript and composer behavior parity", () => {
  test("submits a composer message with Enter, clears the draft, and appends it to the transcript", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(app.focused()).toBe("t3-composer/field");
    app.type("Ship the terminal parity pass");
    app.press("enter");

    expect(composerCalls(harness.calls)).toEqual(["Ship the terminal parity pass"]);
    expect(harness.state.composerDraft).toBe("");
    expect(harness.state.messages.at(-1)?.text).toBe("Ship the terminal parity pass");
    expect(screenText(app)).toContain("Ship the terminal parity pass");
  });

  test("Shift+Enter inserts a newline, grows the composer, and Enter submits the multiline draft", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("first line");
    app.press("shift+enter");
    app.type("second line");

    expect(harness.state.composerDraft).toBe("first line\nsecond line");
    const first = app.find("first line");
    const second = app.find("second line");
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.y).toBe(first!.y + 1);

    app.press("enter");
    expect(composerCalls(harness.calls)).toEqual(["first line\nsecond line"]);
    expect(harness.state.composerDraft).toBe("");
  });

  test("Ctrl+Z and Ctrl+Shift+Z undo/redo composer typing bursts", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("hello parity");
    expect(harness.state.composerDraft).toBe("hello parity");
    app.press("ctrl+z");
    expect(harness.state.composerDraft).toBe("");
    app.press("ctrl+shift+z");
    expect(harness.state.composerDraft).toBe("hello parity");
  });

  test("preserves independent composer drafts when switching threads and returning", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("draft for working");
    clickSidebarText(app, "Fix approval");
    expect(harness.state.activeThreadId).toBe("thread-approval");
    expect(harness.state.composerDraft).toBe("");

    clickText(app, "Ask anything. @ files");
    app.type("draft for approval");
    expect(harness.draftStore.peek("thread-working")?.text).toBe("draft for working");
    expect(harness.draftStore.peek("thread-approval")?.text).toBe("draft for approval");

    clickSidebarText(app, "Implement terminal");
    expect(harness.state.activeThreadId).toBe("thread-working");
    expect(harness.state.composerDraft).toBe("draft for working");
    expect(screenText(app)).toContain("draft for working");
    expect(screenText(app)).not.toContain("draft for approval");

    clickSidebarText(app, "Fix approval");
    expect(harness.state.composerDraft).toBe("draft for approval");
    expect(screenText(app)).toContain("draft for approval");
  });

  test("completes /set with Enter and executes the completed settings command with Enter", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("/set");
    expect(screenText(app)).toContain("/settings");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("/settings ");
    app.press("enter");

    expect(harness.state.modal.kind).toBe("settings");
    expect(harness.state.composerDraft).toBe("");
    expect(screenText(app)).toContain("Settings");
  });

  test("completes an @ file mention and submits it as part of the message", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("@src/ex");
    expect(screenText(app)).toContain("example.ts src");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("@src/example.ts ");
    app.type("inspect this diff");
    app.press("enter");

    expect(composerCalls(harness.calls)).toEqual(["@src/example.ts inspect this diff"]);
  });

  test("completes a # pull request reference autocomplete", () => {
    const harness = createParityHarness({
      pullRequestEntries: [
        {
          projectId: "project-t3",
          repository: "acme/t3.tui",
          number: 42,
          title: "Fix approval prompt focus",
          url: "https://github.com/acme/t3.tui/pull/42",
          host: "github.com",
          state: "open",
          isDraft: false,
          updatedAt: 1,
        } as never,
      ],
    });
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("#42");
    expect(screenText(app)).toContain("#42 Fix approval prompt focus");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("#42 ");
  });

  test("executes exact local slash commands /diff /settings /sidebar /model and /clear", () => {
    const harness = createParityHarness();
    // /clear arms a fresh session only where web can (a started conversation on a server that supports it).
    harness.actions.clearSession = () => true;
    const app = mountParityApp(harness, { columns: 140, rows: 30 });
    const typeCommand = (command: string) => {
      app.type(command);
      app.press("enter");
    };

    typeCommand("/diff");
    expect(harness.state.diffDrawerVisible).toBe(true);
    expect(screenText(app)).toContain("src/example.ts");

    typeCommand("/settings");
    expect(harness.state.modal.kind).toBe("settings");
    app.press("escape");

    typeCommand("/sidebar");
    expect(harness.state.sidebarVisible).toBe(false);
    typeCommand("/sidebar");
    expect(harness.state.sidebarVisible).toBe(true);

    typeCommand("/model gpt-5.3");
    expect(harness.calls).toContainEqual(["selectModel", "gpt-5.3"]);

    typeCommand("/clear");
    expect(harness.state.composerDraft).toBe("");
    expect(composerCalls(harness.calls)).toEqual([]);
  });


  test("autocompletes partial /conn prefix with Enter and then opens the connect dialog", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    app.type("/conn");
    app.press("enter");
    expect(harness.state.composerDraft).toBe("/connect ");
    expect(harness.state.modal.kind).toBe("none");
    app.press("enter");
    expect(harness.state.modal.kind).toBe("connect");
  });

  test("renders streaming markdown and fenced code, then updates as the stream completes", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    const initial = screenText(app);
    expect(initial).toContain("streaming");
    expect(initial).toContain("Parity update");
    expect(initial).toContain("export const answer = 42;");
    expect(initial).toContain("▌");

    harness.setState((current) => ({
      ...current,
      messages: current.messages.map((message) =>
        message.id === "message-assistant-1"
          ? { ...message, streaming: false, text: `${message.text}\n\nFinished streaming.` }
          : message,
      ),
    }));

    const updated = screenText(app);
    expect(updated).toContain("Finished streaming.");
    expect(updated).not.toContain("keyboard-first navigation ▌");
  });

  test("expands and collapses a tool card by mouse click", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    expect(screenText(app)).toContain("Read file");
    expect(screenText(app)).not.toContain("first detail line");
    clickText(app, "Read file");
    expect(harness.calls).toContainEqual(["toggleToolCard", "tool-read"]);
    expect(screenText(app)).toContain("first detail line");
    expect(screenText(app)).toContain("second detail line");

    clickText(app, "Read file");
    expect(screenText(app)).not.toContain("first detail line");
  });

  test("toggles the selected tool card with keyboard focus and copies its output with c", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    for (let index = 0; index < 8 && app.focused() !== "transcript/viewport"; index += 1) {
      app.press("tab");
    }
    expect(app.focused()).toBe("transcript/viewport");
    app.press("tab");
    expect(app.focused()).toBe("t3-tool-cards/content");
    app.press("enter");
    expect(harness.calls).toContainEqual(["toggleToolCard", "tool-read"]);
    expect(screenText(app)).toContain("first detail line");

    app.press("c");
    expect(app.copied().at(-1)).toBe("first detail line\nsecond detail line");
  });

  test("copies the fenced code block from the transcript [copy] action", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });

    clickText(app, "[copy]");
    expect(app.copied().at(-1)).toBe("export const answer = 42;\nexport const ready = true;");
    expect(app.copied().at(-1)).toContain("export const answer = 42;");
  });


  // Bug repro for the coordinator: "/connect" is also a substring of "/reconnect", so exact-command
  // suppression does not apply and the first Enter only accepts the autocomplete row.
  test("executes an exactly typed /connect command with one Enter", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    app.type("/connect");
    app.press("enter");
    expect(harness.state.modal.kind).toBe("connect");
  });

  // Bug repro for the coordinator: createIntegratedRenderOptions writes only text into
  // ComposerDraftStore. It never records cursor, selection, or undo history even though
  // ComposerDraftStore is documented as the per-thread persistence boundary for those fields.
  test("persists per-thread cursor and undo history in ComposerDraftStore", () => {
    const harness = createParityHarness();
    const app = mountParityApp(harness, { columns: 120, rows: 30 });
    app.type("draft with history");
    const draft = harness.draftStore.peek("thread-working");
    expect(draft?.undo.undo.length).toBeGreaterThan(0);
  });
});
