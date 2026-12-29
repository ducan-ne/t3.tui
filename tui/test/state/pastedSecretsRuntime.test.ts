/**
 * Pasted API keys through the real runtime and the real composer (web `ChatComposer.tsx`'s pending keys): a
 * bracketed paste becomes a chip, `secrets.storePasted` turns it into a file reference, and no send goes out
 * while a key waits. Every key here is fake.
 */
import { afterEach, describe, expect, test } from "bun:test";

import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { createTestApp } from "tui";

import { createIntegratedRenderOptions } from "../../src/app.ts";
import { ComposerDraftStore } from "../../src/composer/draftStore.ts";
import { ComposerPromptHistory } from "../../src/composer/promptHistory.ts";
import { createMemorySearchQueryHistory } from "../../src/platform/searchQueryHistory.ts";
import { armPasteAsTextShortcut } from "../../src/state/pastedPaths.ts";
import { createDraftThreadStore } from "../../src/state/draftThreads.ts";
import { DEFAULT_SERVER_SETTINGS, T3Features } from "../../src/t3-bridge/index.ts";
import { renderT3App } from "../../src/ui/index.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
const KEY = `ghp_${"FAKE0fake".repeat(4)}`;
const OTHER_KEY = `ghp_${"FAKE1test".repeat(4)}`;
const FILE = `/srv/t3/secrets/files/${"0".repeat(32)}`;
const REFERENCE = T3Features.SecretRequest.pastedSecretReference("GITHUB_TOKEN", FILE);
const PENDING = "Secure or remove pending keys before sending.";
const FAILED = "Could not secure all keys. Try again.";

const shell = (id: string) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "full-access", interactionMode: "default",
  runtime: { mode: "sandbox", providerInstanceId: "codex" }, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [],
});

const config = (pastedSecretFiles: boolean) => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities: {}, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], pastedSecretFiles,
  providers: [{
    instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, installed: true, version: null,
    auth: { status: "authenticated" }, checkedAt: BASE, slashCommands: [], skills: [], models: [{ slug: "gpt-5", name: "GPT-5" }],
  }],
});

const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};

let live: IsolatedLiveStore | null = null;
afterEach(() => {
  live?.cleanup();
  live = null;
});

const flush = async () => {
  for (let index = 0; index < 5; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function mounted(options: { readonly permissions?: readonly string[]; readonly capable?: boolean; readonly question?: boolean } = {}) {
  live = isolatedLiveStore("t3-pasted-secrets");
  const { store, services } = live;
  const connect = (permissions: readonly string[]) => connectEnvironments(services, { "env-a": config(options.capable ?? true) }, permissions);
  connect(options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1"), shell("t2")] as never));
  const calls: Array<{ readonly command: string; readonly request: any }> = [];
  const record = (target: object, command: string, reply: (request: any) => Effect.Effect<unknown, unknown> = () => Effect.succeed(undefined)) =>
    recordCommand(target, command, (request) => {
      calls.push({ command, request });
      return reply(request);
    });
  for (const command of ["startTurn", "setRuntimeMode", "setInteractionMode", "updateMetadata", "editQueuedRun"]) record(services.commands, command);
  record(services.server, "storePastedSecret", () => Effect.succeed({ file: FILE }));
  refreshProjection(store);
  store.actions.selectThread("t1");

  const registry = AtomRegistry.make();
  const draftStore = new ComposerDraftStore();
  const promptHistory = new ComposerPromptHistory();
  const draftThreadStore = createDraftThreadStore(registry);
  const renderOptions = createIntegratedRenderOptions({ registry, draftStore, promptHistory, draftThreadStore, searchHistory: createMemorySearchQueryHistory() });
  const app = createTestApp({ columns: 130, rows: 32, mouse: true, view: (frame) => renderT3App(frame, store.getState(), store.actions, renderOptions) });

  const settle = async () => {
    await flush();
    for (let index = 0; index < 3; index += 1) {
      app.frame.redraw();
      app.settle();
    }
  };
  const screen = () => app.screen().join("\n");
  const click = async (needle: string) => {
    const at = app.find(needle);
    if (at == null) throw new Error(`not visible: ${needle}\n${screen()}`);
    app.click(at.x + 1, at.y);
    await settle();
  };
  const paste = async (text: string) => {
    app.input(`\x1b[200~${text}\x1b[201~`);
    await settle();
  };
  const type = async (text: string) => {
    app.type(text);
    await settle();
  };
  const press = async (key: string) => {
    app.press(key);
    await settle();
  };
  const sent = () => calls.filter((call) => call.command === "startTurn");
  const stored = () => calls.filter((call) => call.command === "storePastedSecret");
  /** Everywhere the client could keep or show text: none of it may hold the key. */
  const everywhere = (key = KEY) =>
    [
      JSON.stringify(store.getState(), (_, value) => (typeof value === "bigint" ? String(value) : value instanceof Map ? [...value] : value)),
      JSON.stringify([draftStore.peek("t1"), draftStore.peek("t2")]),
      JSON.stringify([promptHistory.navigateUp("t1", ""), promptHistory.position("t1")]),
      screen(),
    ].filter((text) => text.includes(key));
  return { store, services, calls, record, app, draftStore, draftThreadStore, connect, settle, screen, click, paste, type, press, sent, stored, everywhere };
}

async function ready(options: Parameters<typeof mounted>[0] = {}) {
  const fixture = mounted(options);
  await fixture.settle();
  await fixture.click("Ask anything");
  return fixture;
}

describe("a paste holding a key", () => {
  test("takes the key out of the draft into a chip, keeping the rest of the paste, and stores nothing yet", async () => {
    const fixture = await ready();
    await fixture.paste(`use this\r${KEY}\r`);
    expect(fixture.store.getState().composerDraft).toBe("use this\n");
    expect(fixture.screen()).toContain("GITHUB_TOKEN");
    expect(fixture.screen()).toContain("[Secure key]");
    expect(fixture.stored()).toEqual([]);
    expect(fixture.everywhere()).toEqual([]);
  });

  test("typing a key is left as typed", async () => {
    const fixture = await ready();
    await fixture.type(KEY);
    expect(fixture.store.getState().composerDraft).toBe(KEY);
    expect(fixture.screen()).not.toContain("[Secure key]");
  });

  test("Ctrl+Z after the paste cannot bring the key back", async () => {
    const fixture = await ready();
    await fixture.type("hello ");
    await fixture.paste(KEY);
    await fixture.press("ctrl+z");
    await fixture.press("ctrl+shift+z");
    expect(fixture.everywhere()).toEqual([]);
  });

  test("goes in as text when the server cannot keep it, or the session cannot operate (web canStorePastedSecrets)", async () => {
    for (const options of [{ capable: false }, { permissions: ["orchestration:read"] }]) {
      const fixture = await ready(options);
      await fixture.paste(KEY);
      expect(fixture.store.getState().composerDraft).toBe(KEY);
      expect(fixture.screen()).not.toContain("[Secure key]");
      live?.cleanup();
      live = null;
    }
  });

  test("goes in as text after the paste-as-text shortcut", async () => {
    const fixture = await ready();
    armPasteAsTextShortcut();
    await fixture.paste(KEY);
    expect(fixture.store.getState().composerDraft).toBe(KEY);
  });

  test("stays with its own thread's draft", async () => {
    const fixture = await ready();
    await fixture.paste(KEY);
    fixture.store.actions.selectThread("t2");
    await fixture.settle();
    expect(fixture.screen()).not.toContain("[Secure key]");
    fixture.store.actions.selectThread("t1");
    await fixture.settle();
    expect(fixture.screen()).toContain("[Secure key]");
  });
});

describe("securing and sending", () => {
  test("no send goes out while a key waits: Enter and the alternate send say why", async () => {
    const fixture = await ready();
    await fixture.type("go ");
    await fixture.paste(KEY);
    await fixture.press("enter");
    await fixture.press("ctrl+enter");
    expect(fixture.sent()).toEqual([]);
    expect(fixture.store.getState().statusMessage).toBe(PENDING);
    expect(fixture.store.getState().composerDraft).toBe("go ");
    await fixture.press("ctrl+z");
    expect(fixture.everywhere()).toEqual([]);
  });

  test("the notice that held the send goes away once the key is secured", async () => {
    const fixture = await ready();
    await fixture.paste(KEY);
    await fixture.press("enter");
    expect(fixture.store.getState().statusMessage).toBe(PENDING);
    await fixture.click("[Secure key]");
    expect(fixture.store.getState().composerDraft).toBe(`${REFERENCE} `);
    expect(fixture.store.getState().statusMessage).toBeUndefined();
  });

  test("Secure key stores it for this thread and the draft and the message carry the server's reference", async () => {
    const fixture = await ready();
    await fixture.type("use");
    await fixture.paste(KEY);
    await fixture.click("[Secure key]");
    expect(fixture.stored().map((call) => call.request)).toEqual([{ environmentId: "env-a", input: { threadId: "t1", value: KEY } }]);
    expect(fixture.store.getState().composerDraft).toBe(`use ${REFERENCE} `);
    expect(fixture.draftStore.peek("t1")?.text).toBe(`use ${REFERENCE} `);
    expect(fixture.screen()).not.toContain("[Secure key]");
    await fixture.press("enter");
    expect(fixture.sent()).toHaveLength(1);
    expect(fixture.sent()[0]!.request.input.message.text).toContain(REFERENCE);
    expect(JSON.stringify(fixture.sent())).not.toContain(KEY);
    expect(fixture.everywhere()).toEqual([]);
  });

  test("the reference survives leaving the thread right after securing", async () => {
    const fixture = await ready();
    await fixture.paste(KEY);
    await fixture.click("[Secure key]");
    fixture.store.actions.selectThread("t2");
    await fixture.settle();
    fixture.store.actions.selectThread("t1");
    await fixture.settle();
    expect(fixture.store.getState().composerDraft).toBe(`${REFERENCE} `);
  });

  test("a failed store keeps the chip, shows web's message without the cause, and sends nothing", async () => {
    const fixture = await ready();
    fixture.record(fixture.services.server, "storePastedSecret", (request) => Effect.fail(new Error(`rejected ${request.input.value}`)));
    await fixture.paste(KEY);
    await fixture.click("[Secure key]");
    expect(fixture.store.getState().statusMessage).toBe(FAILED);
    expect(fixture.screen()).toContain("[Secure key]");
    await fixture.press("enter");
    expect(fixture.sent()).toEqual([]);
    expect(fixture.everywhere()).toEqual([]);
  });

  test("of two keys the stored one is referenced and the failed one stays", async () => {
    const fixture = await ready();
    let asked = 0;
    fixture.record(fixture.services.server, "storePastedSecret", () =>
      (asked += 1) === 1 ? Effect.succeed({ file: FILE }) : Effect.fail(new Error("no")),
    );
    await fixture.paste(`${KEY}\r${OTHER_KEY}`);
    expect(fixture.screen()).toContain("⚠");
    await fixture.press("enter");
    expect(fixture.store.getState().statusMessage).toBe("Resolve duplicate key names before sending.");
    expect(fixture.sent()).toEqual([]);
    // Renaming the second clears the duplicate.
    await fixture.click("⚠ GITHUB_TOKEN");
    await fixture.type("_2");
    await fixture.press("enter");
    await fixture.press("escape");
    await fixture.click("[Secure all (2)]");
    expect(fixture.store.getState().composerDraft).toBe(`${REFERENCE} `);
    expect(fixture.screen()).toContain("GITHUB_TOKEN_2");
    expect(fixture.everywhere(OTHER_KEY)).toEqual([]);
  });

  test("the scope lost after the paste: securing says so and nothing is stored or sent", async () => {
    const fixture = await ready();
    await fixture.paste(KEY);
    fixture.connect(["orchestration:read"]);
    refreshProjection(live!.store);
    await fixture.settle();
    await fixture.click("[Secure key]");
    expect(fixture.stored()).toEqual([]);
    expect(fixture.store.getState().statusMessage).toBe(FAILED);
    expect(fixture.screen()).toContain("[Secure key]");
  });

  test("a new thread's first message is held, then carries the reference", async () => {
    const fixture = mounted();
    fixture.store.actions.createThread("p-a");
    await fixture.settle();
    await fixture.click("Ask anything");
    await fixture.type("start ");
    await fixture.paste(KEY);
    await fixture.press("enter");
    expect(fixture.sent()).toEqual([]);
    expect(fixture.store.getState().statusMessage).toBe(PENDING);
    await fixture.click("[Secure key]");
    expect(typeof fixture.stored()[0]!.request.input.threadId).toBe("string");
    await fixture.press("enter");
    expect(fixture.sent()).toHaveLength(1);
    expect(fixture.sent()[0]!.request.input.message.text).toContain(REFERENCE);
    expect(JSON.stringify(fixture.sent())).not.toContain(KEY);
  });
});

describe("a new thread's draft holding only a key", () => {
  test("is kept when left and listed in the sidebar as API key, so its chip can be reached (web SidebarDraftBlock)", async () => {
    const fixture = mounted();
    fixture.store.actions.createThread("p-a");
    await fixture.settle();
    await fixture.click("Ask anything");
    await fixture.paste(KEY);
    const draftId = fixture.store.getState().activeDraft!.draftId;
    fixture.store.actions.selectThread("t1");
    await fixture.settle();
    await fixture.click("API key");
    expect(fixture.store.getState().activeDraft?.draftId).toBe(draftId);
    expect(fixture.screen()).toContain("[Secure key]");
  });
});

describe("the chip's dialog (web's popover)", () => {
  const open = async () => {
    const fixture = await ready();
    await fixture.paste(KEY);
    await fixture.click("🔑 GITHUB_TOKEN");
    return fixture;
  };

  test("masks the key until revealed", async () => {
    const fixture = await open();
    expect(fixture.screen()).toContain(`•••• •••• ${KEY.slice(-4)}`);
    expect(fixture.screen()).toContain("Kept out of chat");
    expect(fixture.everywhere()).toEqual([]);
    await fixture.click("[Show]");
    expect(fixture.screen()).toContain(KEY);
    await fixture.click("[Hide]");
    expect(fixture.screen()).not.toContain(KEY);
  });

  test("Remove drops the key and lets the send go", async () => {
    const fixture = await open();
    await fixture.click("[Remove]");
    expect(fixture.store.getState().modal.kind).toBe("none");
    expect(fixture.screen()).not.toContain("[Secure key]");
    await fixture.click("Ask anything");
    await fixture.type("plain message");
    await fixture.press("enter");
    expect(fixture.sent()).toHaveLength(1);
  });

  test("Paste as is asks first, then puts the key into the draft", async () => {
    const fixture = await open();
    await fixture.click("[Paste as is]");
    expect(fixture.screen()).toContain("The full key will appear");
    expect(fixture.store.getState().composerDraft).toBe("");
    await fixture.click("[Cancel]");
    expect(fixture.store.getState().composerDraft).toBe("");
    await fixture.click("[Paste as is]");
    await fixture.click("[Paste as is]");
    expect(fixture.store.getState().composerDraft).toBe(KEY);
    expect(fixture.draftStore.peek("t1")?.text).toBe(KEY);
    expect(fixture.screen()).not.toContain("[Secure key]");
  });

  test("Backspace on a focused chip removes it, as on an attachment chip", async () => {
    const fixture = await ready();
    await fixture.paste(KEY);
    fixture.app.frame.focused = "";
    for (let index = 0; index < 60 && !String(fixture.app.focused()).startsWith("t3-pasted-keys/"); index += 1) await fixture.press("tab");
    await fixture.press("backspace");
    expect(fixture.screen()).not.toContain("[Secure key]");
  });
});
