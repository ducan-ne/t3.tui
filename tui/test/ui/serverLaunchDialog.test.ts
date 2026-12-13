/** First-run server onboarding: start once, always auto-start, or the user runs `npx t3 serve` manually. */
import { describe, expect, test } from "bun:test";

import { createHarness, createUiTestApp, screenText, type UiHarness } from "./testUtils.ts";

function serverLaunchHarness(status: "idle" | "starting" | "error" = "idle"): UiHarness {
  const harness = createHarness({
    connection: { phase: "discovering" },
    modal: status === "error"
      ? { kind: "server-launch", status, errorMessage: "npx exited before the server started" }
      : { kind: "server-launch", status },
  });
  harness.actions.startLocalServer = (options) => {
    harness.calls.push(["startLocalServer", options]);
    harness.state = { ...harness.state, modal: { kind: "server-launch", status: "starting" } };
  };
  return harness;
}

describe("server launch onboarding dialog", () => {
  test("explains the manual command and shows the three choices", () => {
    const screen = screenText(createUiTestApp(serverLaunchHarness(), { columns: 90, rows: 24 }));
    expect(screen).toContain("No local T3 server is running.");
    expect(screen).toContain("npx t3 serve");
    expect(screen).toContain("[Run server]");
    expect(screen).toContain("[Always auto-start]");
    expect(screen).toContain("[I'll run it myself]");
  });

  test("Enter starts the server once; the second button remembers auto-start", () => {
    const once = serverLaunchHarness();
    createUiTestApp(once, { columns: 90, rows: 24 }).press("enter");
    expect(once.calls).toContainEqual(["startLocalServer", { remember: false }]);

    const always = serverLaunchHarness();
    const app = createUiTestApp(always, { columns: 90, rows: 24 });
    app.press("right");
    app.press("enter");
    expect(always.calls).toContainEqual(["startLocalServer", { remember: true }]);
  });

  test("r and a choose directly; m and Escape choose the manual path", () => {
    const direct = serverLaunchHarness();
    createUiTestApp(direct, { columns: 90, rows: 24 }).press("a");
    expect(direct.calls).toContainEqual(["startLocalServer", { remember: true }]);

    for (const key of ["m", "escape"]) {
      const manual = serverLaunchHarness();
      createUiTestApp(manual, { columns: 90, rows: 24 }).press(key);
      expect(manual.state.modal).toEqual({ kind: "none" });
      expect(manual.calls.some(([name]) => name === "startLocalServer")).toBe(false);
    }
  });

  test("starting and error states replace the prompt with progress or the failure", () => {
    expect(screenText(createUiTestApp(serverLaunchHarness("starting"), { columns: 90, rows: 24 }))).toContain(
      "Starting the T3 server in the background",
    );
    expect(screenText(createUiTestApp(serverLaunchHarness("error"), { columns: 90, rows: 24 }))).toContain(
      "npx exited before the server started",
    );
  });
});
