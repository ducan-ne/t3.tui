/**
 * The composer's send chords and /clear, through the integrated app with real key routing. Web: `ChatComposer.tsx`
 * (`composer.sendAlternate`, `composer.sendAndNextThread` via `composerSubmissionIntentForKey`),
 * `useComposerSend.ts` (`/clear`, title seed) and `ComposerPrimaryActions.tsx` (modifier-click = alternate).
 */
import { describe, expect, test } from "bun:test";

import type { ActiveDraftViewState, CreateThreadOptionsInput } from "../../src/ui/types.ts";
import { invokeTuiKeybindingCommand } from "../../src/platform/keybindingHandlers.ts";
import { clickComposer, createParityHarness, mountParityApp } from "../parity/harness.ts";

type Sent = { readonly payload: { readonly text: string; readonly dispatchMode?: unknown }; readonly options: unknown };

function sendHarness(overrides: Parameters<typeof createParityHarness>[0] = {}) {
  const harness = createParityHarness(overrides);
  const sent: Sent[] = [];
  const cleared: boolean[] = [];
  Object.assign(harness.actions, {
    submitComposerPayload(payload: Sent["payload"], options: unknown) {
      sent.push({ payload, options });
      harness.setState((state) => ({ ...state, composerDraft: "" }));
      return Promise.resolve(true);
    },
    clearSession: () => {
      cleared.push(true);
      return false;
    },
  });
  return { harness, sent, cleared };
}

function typeAndPress(harness: ReturnType<typeof createParityHarness>, text: string, key: string) {
  const app = mountParityApp(harness, { columns: 130, rows: 30 });
  clickComposer(app);
  app.type(text);
  app.press(key);
  app.frame.redraw();
  app.settle();
  return app;
}

describe("send chords while a turn runs (composer.sendAlternate)", () => {
  test("Enter sends the default follow-up (steer) as the foreground intent", () => {
    const { harness, sent } = sendHarness({ composerRunning: true, activeRunActive: true });
    const app = typeAndPress(harness, "keep going", "enter");
    expect(sent).toEqual([{ payload: expect.objectContaining({ text: "keep going", dispatchMode: "steer" }), options: { intent: "foreground" } }]);
    app.dispose();
  });

  test("Mod+Enter sends the alternate: queue instead of steer, and the intent says so", () => {
    const { harness, sent } = sendHarness({ composerRunning: true, activeRunActive: true });
    const app = typeAndPress(harness, "after this", "ctrl+enter");
    expect(sent).toEqual([{ payload: expect.objectContaining({ text: "after this", dispatchMode: "queue" }), options: { intent: "alternate" } }]);
    app.dispose();
  });

  test("with queue as the follow-up behaviour, Enter queues and Mod+Enter steers", () => {
    const base = createParityHarness();
    const { harness, sent } = sendHarness({
      composerRunning: true,
      activeRunActive: true,
      clientSettings: { ...base.state.clientSettings!, followUpBehavior: "queue" },
    });
    const app = typeAndPress(harness, "now", "ctrl+enter");
    expect(sent.map((entry) => entry.payload.dispatchMode)).toEqual(["steer"]);
    app.dispose();
  });
});

describe("send and next thread (composer.sendAndNextThread)", () => {
  test("Mod+Enter on an idle existing thread sends with the 'next' intent", () => {
    const { harness, sent } = sendHarness();
    const app = typeAndPress(harness, "ship it", "ctrl+enter");
    expect(sent).toEqual([{ payload: expect.objectContaining({ text: "ship it", dispatchMode: "auto" }), options: { intent: "next" } }]);
    app.dispose();
  });
});

describe("send and next stays while the thread looks like it means the queue (web `readSendAndNextChord`)", () => {
  test("a thread that still owes a queued message is not left by Mod+Enter", () => {
    const { harness, sent } = sendHarness({ activeQueueWorkflow: { queuedRuns: [{ run: { id: "r1" }, text: "later", attachments: [] }] } as never });
    const app = typeAndPress(harness, "ship it", "ctrl+enter");
    expect(sent.map((entry) => entry.options)).toEqual([{ intent: "foreground" }]);
    app.dispose();
  });

  test("a draft written while a turn ran is not sent away when the turn ends under it", () => {
    const { harness, sent } = sendHarness({ composerRunning: true, activeRunActive: true });
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    clickComposer(app);
    app.type("after this");
    app.frame.redraw();
    app.settle();
    harness.setState((state) => ({ ...state, composerRunning: false, activeRunActive: false }));
    app.frame.redraw();
    app.settle();
    app.press("ctrl+enter");
    expect(sent.map((entry) => entry.options)).toEqual([{ intent: "foreground" }]);
    // The next draft is a new one: with nothing owed, Mod+Enter moves on again.
    app.frame.redraw();
    app.settle();
    app.type("and this");
    app.press("ctrl+enter");
    expect(sent.map((entry) => entry.options).at(-1)).toEqual({ intent: "next" });
    app.dispose();
  });
});

describe("send and new thread (composer.sendAndNewThread)", () => {
  test("Mod+Alt+Enter on an existing thread sends with the 'background' intent", () => {
    const { harness, sent } = sendHarness();
    const app = typeAndPress(harness, "and a fresh one", "ctrl+alt+enter");
    expect(sent).toEqual([{ payload: expect.objectContaining({ text: "and a fresh one" }), options: { intent: "background" } }]);
    app.dispose();
  });
});

describe("/clear", () => {
  test("is the whole draft: the runtime is asked to arm a fresh session and nothing is sent", () => {
    const { harness, sent, cleared } = sendHarness();
    harness.actions.clearSession = () => {
      cleared.push(true);
      return true;
    };
    const app = typeAndPress(harness, "/clear", "enter");
    expect(cleared).toEqual([true]);
    expect(sent).toEqual([]);
    expect(harness.state.composerDraft).toBe("");
    app.dispose();
  });

  test("where web cannot arm it (no conversation, or no server capability) it is sent as text", () => {
    const { harness, sent, cleared } = sendHarness();
    const app = typeAndPress(harness, "/clear", "enter");
    expect(cleared).toEqual([true]);
    expect(sent.map((entry) => entry.payload.text)).toEqual(["/clear"]);
    app.dispose();
  });
});

describe("the first send of a draft", () => {
  test("promotes the draft with web's title seed of the message", () => {
    const harness = createParityHarness();
    const created: CreateThreadOptionsInput[] = [];
    const draft: ActiveDraftViewState = {
      draftId: "draft-1", projectId: "project-t3", environmentId: "env-local", projectTitle: "t3", envMode: "local",
      branch: null, worktreePath: null, startFromOrigin: false, runtimeMode: "full-access", interactionMode: "default", modelLabel: null,
    };
    Object.assign(harness.actions, {
      createThreadWithOptions: (input: CreateThreadOptionsInput) => {
        created.push(input);
        harness.setState((state) => ({ ...state, activeDraft: null, activeDraftThreadId: null, composerDraft: "" }));
      },
    });
    harness.setState((state) => ({ ...state, activeThreadId: null, activeDraft: draft, activeDraftThreadId: draft.draftId }));
    const app = typeAndPress(harness, "  build   the\n thing  ", "enter");
    expect(app.screen().join("\n")).toBeDefined();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ projectId: "project-t3", initialPrompt: expect.stringContaining("build"), titleSeed: "build the thing" });
    app.dispose();
  });
});

describe("the Send pill", () => {
  test("is Steer while a turn runs with something to send; a plain click sends the default, a Ctrl-click the alternate", () => {
    const { harness, sent } = sendHarness({ composerRunning: true, activeRunActive: true, canStopRun: true });
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    clickComposer(app);
    app.type("hello there");
    app.frame.redraw();
    app.settle();
    const pill = app.find("Steer");
    expect(pill).toBeDefined();
    // SGR mouse: button 0 plus the ctrl bit (16), 1-based cell, press then release.
    const cell = `${pill!.x + 3};${pill!.y + 1}`;
    app.input(`\x1b[<16;${cell}M\x1b[<16;${cell}m`);
    expect(sent.map((entry) => [entry.payload.dispatchMode, entry.options])).toEqual([["queue", { intent: "alternate" }]]);
    app.type("again");
    app.frame.redraw();
    app.settle();
    app.click(pill!.x + 3, pill!.y);
    expect(sent.map((entry) => [entry.payload.dispatchMode, entry.options]).at(-1)).toEqual(["steer", { intent: "foreground" }]);
    app.dispose();
  });
});

describe("Esc (web's default `thread.stop` chord)", () => {
  const stopsAfterEscape = (running: boolean, typed: string) => {
    const harness = createParityHarness({ composerRunning: running, activeRunActive: running, canStopRun: running });
    let stops = 0;
    harness.actions.stopActiveRun = () => {
      stops += 1;
    };
    const app = mountParityApp(harness, { columns: 130, rows: 30 });
    clickComposer(app);
    if (typed !== "") app.type(typed);
    app.frame.redraw();
    app.settle();
    app.press("escape");
    app.dispose();
    return stops;
  };

  test("stops the running turn from an empty composer only, and is left alone when nothing runs", () => {
    expect(stopsAfterEscape(true, "")).toBe(1);
    expect(stopsAfterEscape(true, "half a thought")).toBe(0);
    expect(stopsAfterEscape(false, "")).toBe(0);
    const idle = createParityHarness();
    expect(invokeTuiKeybindingCommand("thread.stop", idle.state, idle.actions)).toBe(false);
  });
});

describe("/fork (web `useComposerSend`: fork the latest reply instead of sending)", () => {
  test("runs the fork and clears the command once the runtime takes it", () => {
    const { harness, sent } = sendHarness();
    let forks = 0;
    harness.actions.forkLatest = async (consumeCommand) => {
      forks += 1;
      consumeCommand();
    };
    const app = typeAndPress(harness, "/fork", "enter");
    expect(forks).toBe(1);
    expect(sent).toEqual([]);
    expect(harness.state.composerDraft).toBe("");
    app.dispose();
  });

  test("keeps the command when nothing can be forked, and is listed only when a reply can be", () => {
    const { harness, sent } = sendHarness();
    harness.actions.forkLatest = async () => {};
    const app = typeAndPress(harness, "/fork", "enter");
    expect(sent).toEqual([]);
    expect(harness.state.composerDraft).toBe("/fork");
    app.dispose();
    const listed = (forkAvailable: boolean) => {
      const next = sendHarness({ forkAvailable });
      const view = mountParityApp(next.harness, { columns: 130, rows: 34 });
      clickComposer(view);
      view.type("/for");
      view.frame.redraw();
      view.settle();
      const screen = view.screen().join("\n");
      view.dispose();
      return screen.includes("Branch off from");
    };
    expect([listed(true), listed(false)]).toEqual([true, false]);
  });
});
