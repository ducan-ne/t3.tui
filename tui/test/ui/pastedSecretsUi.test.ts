/**
 * Where a pasted key meets the rest of the app: the open secret request card takes a lone key (web
 * `fillPendingSecretRequest`), and a queued edit's save is held like a send. Every key is fake.
 */
import { describe, expect, test } from "bun:test";

import type { ComposerSecretActions } from "../../src/state/pastedSecrets.ts";
import { clickComposer, createParityHarness, mountParityApp, screenText } from "../parity/harness.ts";

const KEY = `ghp_${"FAKE0fake".repeat(4)}`;

const secretsStub = (overrides: Partial<ComposerSecretActions>): ComposerSecretActions => ({
  paste: () => null,
  holdSend: () => false,
  has: () => false,
  secure: async () => undefined,
  remove: () => undefined,
  rename: () => false,
  reveal: () => null,
  pastePlain: () => undefined,
  replaceExisting: () => undefined,
  ...overrides,
});

function mount(overrides: Record<string, unknown>, secrets: Partial<ComposerSecretActions> = {}) {
  const harness = createParityHarness(overrides as never);
  const calls: unknown[] = [];
  (harness.actions as { composerSecrets?: ComposerSecretActions }).composerSecrets = secretsStub(secrets);
  harness.actions.answerSecretRequest = async (reply) => {
    calls.push(reply);
    return true;
  };
  harness.actions.saveQueuedRunEdit = (text) => void calls.push(["save", text]);
  const app = mountParityApp(harness, { columns: 130, rows: 36 });
  return { harness, app, calls };
}

const settle = (app: ReturnType<typeof mountParityApp>) => {
  for (let index = 0; index < 3; index += 1) {
    app.frame.redraw();
    app.settle();
  }
};

test("a lone key pasted into the composer fills the open secret request, and only there", () => {
  const item = { type: "secret_request", id: "item-1", threadId: "thread-working", label: "Deploy token", reason: "To publish", secretStatus: "pending" };
  const taken: string[] = [];
  const { app, calls } = mount(
    { pendingSecretRequest: { id: "item-1", environmentId: "env", item, sources: [], submitting: false, error: null } },
    { paste: (text) => (taken.push(text), "") },
  );
  settle(app);
  clickComposer(app);
  app.input(`\x1b[200~${KEY}\x1b[201~`);
  settle(app);
  expect(taken).toEqual([]);
  expect(screenText(app)).not.toContain(KEY);
  const save = app.find("[Save securely]")!;
  app.click(save.x + 1, save.y);
  expect(calls).toEqual([{ type: "save", values: { "": KEY } }]);
});

test("a queued message open in the composer is not saved while a key is pending", () => {
  const { app, calls } = mount({ queuedRunEdit: { runId: "run-1" }, composerDraft: "edited" }, { holdSend: () => true });
  settle(app);
  clickComposer(app);
  app.press("enter");
  expect(calls).toEqual([]);
});
