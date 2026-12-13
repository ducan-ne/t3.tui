/** The generic confirm dialog (web `localApi.dialogs.confirm`): `actions.confirm` awaits `actions.resolveConfirm`. */
import { describe, expect, test } from "bun:test";

import type { ActiveModal } from "../../src/ui/types.ts";
import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

type ConfirmModal = Extract<ActiveModal, { readonly kind: "confirm" }>;

function confirmHarness(overrides: Partial<ConfirmModal> = {}): UiHarness {
  const harness = createHarness({
    modal: {
      kind: "confirm",
      confirmId: "confirm-1",
      title: "Delete thread",
      message: 'Delete thread "Fix flaky test"?\nThis permanently clears conversation history for this thread.',
      confirmLabel: "Delete",
      destructive: true,
      ...overrides,
    },
  });
  harness.actions.resolveConfirm = (confirmId, confirmed) => harness.calls.push(["resolveConfirm", confirmId, confirmed]);
  return harness;
}

const answers = (harness: UiHarness) => harness.calls.filter(([name]) => name === "resolveConfirm");

describe("confirm dialog", () => {
  test("shows the title, both message lines and the Cancel and confirm buttons", () => {
    const screen = screenText(createUiTestApp(confirmHarness(), { columns: 100, rows: 24 }));
    expect(screen).toContain("Delete thread");
    expect(screen).toContain('Delete thread "Fix flaky test"?');
    // The dialog is at most 62 columns wide, so the second line wraps.
    expect(screen).toContain("This permanently clears conversation history for this");
    expect(screen).toContain("thread.");
    expect(screen).toContain("[Cancel]");
    expect(screen).toContain("[Delete]");
  });

  test("a destructive confirm starts on Cancel, so a stray Enter answers no", () => {
    const harness = confirmHarness();
    createUiTestApp(harness, { columns: 100, rows: 24 }).press("enter");
    expect(answers(harness)).toEqual([["resolveConfirm", "confirm-1", false]]);
  });

  test("a non-destructive confirm starts on the confirm button", () => {
    const harness = confirmHarness({ destructive: false, confirmLabel: "Continue" });
    const app = createUiTestApp(harness, { columns: 100, rows: 24 });
    expect(screenText(app)).toContain("[Continue]");
    app.press("enter");
    expect(answers(harness)).toEqual([["resolveConfirm", "confirm-1", true]]);
  });

  test("Tab, ← and → move between the buttons and Enter presses the focused one", () => {
    for (const key of ["tab", "left", "right"]) {
      const harness = confirmHarness();
      const app = createUiTestApp(harness, { columns: 100, rows: 24 });
      app.press(key);
      app.press("enter");
      expect([key, answers(harness)]).toEqual([key, [["resolveConfirm", "confirm-1", true]]]);
    }
  });

  test("y confirms; n and Escape cancel", () => {
    for (const [key, expected] of [["y", true], ["n", false], ["escape", false]] as const) {
      const harness = confirmHarness();
      createUiTestApp(harness, { columns: 100, rows: 24 }).press(key);
      expect([key, answers(harness)]).toEqual([key, [["resolveConfirm", "confirm-1", expected]]]);
    }
  });

  test("clicking a button answers with it", () => {
    for (const [label, expected] of [["[Cancel]", false], ["[Delete]", true]] as const) {
      const harness = confirmHarness();
      const app = createUiTestApp(harness, { columns: 100, rows: 24 });
      const lines = app.screen();
      const y = lines.findIndex((line) => line.includes(label));
      app.click(lines[y]!.indexOf(label) + 1, y);
      expect([label, answers(harness)]).toEqual([label, [["resolveConfirm", "confirm-1", expected]]]);
    }
  });
});
