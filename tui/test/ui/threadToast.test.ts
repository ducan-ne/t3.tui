/** The thread toast line with web's "Open thread", and the settings message for a terminal without notifications. */
import { afterEach, expect, test } from "bun:test";

import { createTestApp } from "tui";

import { DEFAULT_CLIENT_SETTINGS } from "../../src/t3-bridge/index.ts";
import { resolveAppLayout } from "../../src/ui/layout.ts";
import { buildSettingsRows } from "../../src/ui/settings/catalog.ts";
import { renderMouseFooter } from "../../src/ui/shell.ts";
import { createT3Styles } from "../../src/ui/theme.ts";
import type { TuiAppActions, TuiAppState } from "../../src/ui/types.ts";
import { createHarness } from "./testUtils.ts";

const toast = { environmentId: "env-a" as never, threadId: "t2" as never, title: "Approval needed", threadTitle: "Fix login", parentThreadId: null };

const savedEnv = { ...process.env };
afterEach(() => {
  process.env = { ...savedEnv };
});

test("the toast takes the footer row and its button opens the thread", () => {
  let opened = 0;
  const state = { threadToast: toast, statusMessage: "Saved" } as unknown as TuiAppState;
  const app = createTestApp({
    columns: 60,
    rows: 1,
    mouse: true,
    view(frame) {
      renderMouseFooter(frame, state, { openThreadToast: () => (opened += 1) } as unknown as TuiAppActions, createT3Styles(frame));
    },
  });
  const line = app.screen()[0]!;
  expect(line).toContain("Approval needed: Fix login");
  expect(line).not.toContain("Saved");
  app.click(line.indexOf("[Open thread]") + 1, 0);
  expect(opened).toBe(1);

  const rect = { x: 0, y: 0, columns: 100, rows: 30 };
  expect(resolveAppLayout(rect, { threadToast: toast } as unknown as TuiAppState).footer.rows).toBe(1);
  expect(resolveAppLayout(rect, {} as unknown as TuiAppState).footer.rows).toBe(0);
});

test("choosing notifications on a terminal without them says so, as web does when permission is refused", () => {
  const description = (notificationMode: "off" | "sound" | "notifications") => {
    const harness = createHarness({ clientSettings: { ...DEFAULT_CLIENT_SETTINGS, notificationMode } });
    return buildSettingsRows(harness.state, harness.actions).find((row) => row.id === "client.notificationMode")!.description;
  };
  process.env = { TERM: "xterm-256color" };
  expect(description("notifications")).toContain("Sound only is still available.");
  expect(description("sound")).toContain("System alerts when a thread finishes");
  process.env = { TERM: "xterm-256color", TERM_PROGRAM: "ghostty" };
  expect(description("notifications")).toContain("System alerts when a thread finishes");
});
