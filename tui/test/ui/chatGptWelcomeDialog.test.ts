/** The ChatGPT plan welcome dialog (web ChatGptWelcomeCoordinator.tsx). */
import { describe, expect, test } from "bun:test";

import { createHarness, createUiTestApp, screenText } from "./testUtils.ts";

function mount() {
  const harness = createHarness({
    modal: { kind: "chatgpt-welcome", key: "welcome-key", providerName: "Codex", environmentLabel: "Laptop" },
  });
  const dismissed: string[] = [];
  const opened: string[] = [];
  harness.actions.dismissChatGptWelcome = (key) => void dismissed.push(key);
  const app = createUiTestApp(harness, { columns: 100, rows: 30, renderOptions: { onOpenExternalUrl: (url) => opened.push(url) } });
  app.frame.redraw();
  app.settle();
  return { app, dismissed, opened };
}

describe("ChatGPT plan welcome", () => {
  test("says the plan is connected, for which provider and environment", () => {
    const { app } = mount();
    const text = screenText(app);
    expect(text).toContain("Your ChatGPT plan is connected");
    expect(text).toContain("Eligible usage in T3 Code uses your ChatGPT plan.");
    expect(text).toContain("Codex on Laptop");
    expect(text).toContain("[Manage usage ↗]");
    expect(text).toContain("[Continue]");
  });

  test("Continue, Enter and Esc dismiss it with its key", () => {
    const first = mount();
    first.app.press("enter");
    expect(first.dismissed).toEqual(["welcome-key"]);
    const second = mount();
    second.app.press("escape");
    expect(second.dismissed).toEqual(["welcome-key"]);
  });

  test("Manage usage opens the ChatGPT usage page and leaves the welcome open", () => {
    const { app, dismissed, opened } = mount();
    app.press("left");
    app.press("enter");
    expect(opened).toEqual(["https://chatgpt.com/#settings/Usage"]);
    expect(dismissed).toEqual([]);
  });
});
