/**
 * The pending-key controller where the composer's key is not a plain thread: a queued edit, an open question and
 * a draft discarded mid-save (web `movePendingKeys`, `isPendingKey`, `requiresSelections`). Every key is fake.
 */
import { describe, expect, test } from "bun:test";

import { AtomRegistry } from "effect/reactivity";

import { createPastedSecrets, pastedSecretsKey, PASTED_SECRETS_SELECTION } from "../../src/state/pastedSecrets.ts";
import type { TuiAppState } from "../../src/ui/types.ts";

const KEY = `ghp_${"FAKE0fake".repeat(4)}`;
const FILE = `/srv/t3/secrets/files/${"0".repeat(32)}`;

const base = {
  activeThreadId: "t1",
  activeDraft: null,
  queuedRunEdit: null,
  pendingUserInput: null,
  userInputAnswers: {},
  composerDraft: "",
  threads: [{ id: "t1", environmentId: "env" }],
} as unknown as TuiAppState;

const edit = { queuedRunEdit: { runId: "run-1" } } as unknown as Partial<TuiAppState>;
const question = (overrides: Record<string, unknown> = {}) =>
  ({
    pendingUserInput: {
      id: "input-1",
      requestId: "input-1",
      questions: [{ id: "q1", question: "?", options: [{ label: "a" }], ...overrides }],
    },
  }) as unknown as Partial<TuiAppState>;

function rig(store: () => Promise<any> = async () => ({ _tag: "Success", value: { file: FILE } })) {
  const fake = { state: base, written: [] as string[], notices: [] as string[] };
  const secrets = createPastedSecrets({
    registry: AtomRegistry.make(),
    state: () => fake.state,
    canStore: () => true,
    store,
    write: (text) => void fake.written.push(text),
    notify: (message) => void fake.notices.push(message),
    withdraw: () => undefined,
  });
  const enter = (patch: Partial<TuiAppState>) => {
    fake.state = { ...base, ...patch };
    secrets.adopt(fake.state);
  };
  const names = () => secrets.viewOf(pastedSecretsKey(fake.state), "").keys.map((key) => key.name);
  return { fake, secrets, enter, names };
}

describe("a queued message open in the composer", () => {
  test("holds its save while a key waits, and hands the key to the thread's draft when the edit ends", () => {
    const { secrets, enter, names } = rig();
    enter(edit);
    secrets.paste(KEY);
    expect(pastedSecretsKey({ ...base, ...edit })).toBe("t1#queued-edit:run-1");
    expect(secrets.holdSend()).toBe(true);
    enter({});
    expect(names()).toEqual(["GITHUB_TOKEN"]);
  });
});

describe("an open question", () => {
  test("keeps its key under the question, then the thread's draft takes it once the question is resolved", () => {
    const { secrets, enter, names } = rig();
    enter(question());
    secrets.paste(KEY);
    expect(secrets.has("answer:t1:input-1:q1")).toBe(true);
    enter(question());
    expect(secrets.has("answer:t1:input-1:q1")).toBe(true);
    enter({});
    expect(names()).toEqual(["GITHUB_TOKEN"]);
  });

  test("a multi-select that must hold options leaves the key in the thread's draft and says so", () => {
    const { fake, secrets, enter } = rig();
    enter(question({ multiSelect: true, required: true, minSelections: 1 }));
    secrets.paste(KEY);
    expect(secrets.has("t1")).toBe(true);
    expect(fake.notices).toEqual([PASTED_SECRETS_SELECTION]);
  });
});

describe("a save in flight", () => {
  test("writes nothing when its draft was discarded", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { fake, secrets } = rig(() => new Promise((resolve) => (finish = resolve)));
    secrets.paste(KEY);
    const saving = secrets.secure();
    secrets.clear("t1");
    finish({ _tag: "Success", value: { file: FILE } });
    await saving;
    expect(fake.written).toEqual([]);
  });

  test("keeps the key with its thread when the composer moved on, and takes no edits meanwhile", async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { fake, secrets } = rig(() => new Promise((resolve) => (finish = resolve)));
    secrets.paste(KEY);
    const saving = secrets.secure();
    secrets.remove(1);
    expect(secrets.has("t1")).toBe(true);
    fake.state = { ...base, activeThreadId: "t2", threads: [...base.threads, { id: "t2", environmentId: "env" }] as never };
    finish({ _tag: "Success", value: { file: FILE } });
    await saving;
    expect(fake.written).toEqual([]);
    expect(secrets.has("t1")).toBe(true);
  });
});

describe("names", () => {
  test("a rename to a key, a non env var name or a taken name is refused", () => {
    const { secrets, names } = rig();
    secrets.paste(`${KEY}\nAPI_KEY=${KEY}`);
    expect(names()).toEqual(["GITHUB_TOKEN", "API_KEY"]);
    for (const refused of [KEY, "has space", "API_KEY"]) expect(secrets.rename(1, refused)).toBe(false);
    expect(secrets.rename(1, "DEPLOY_TOKEN")).toBe(true);
  });

  test("Replace existing drops the saved reference the new key shares a name with", () => {
    const { fake, secrets } = rig();
    secrets.paste(KEY);
    const reference = `GITHUB_TOKEN (saved in \`${FILE}\`; read it inside commands and never print it)`;
    fake.state = { ...base, composerDraft: `use ${reference} ` };
    secrets.replaceExisting(1);
    expect(fake.written).toEqual(["use  "]);
  });
});
