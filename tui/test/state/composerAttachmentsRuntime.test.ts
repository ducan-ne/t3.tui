/**
 * Composer attachments through the real runtime (`createLiveTuiStore`) with recorded commands and a real
 * HTTP upload target. Web's call sites: `useComposerSend.ts` (the send waits for uploads, carries their
 * records, restores the draft on failure, `AuthOrchestrationOperateScope` gate), `chatViewSend.ts`
 * `prepareTurnAttachments` (data-URL images when the server's config is unknown, persisted by the shared
 * `startTurn` with `assets.persistChatAttachments`), `attachmentUploadQueue.ts` (`attachments.createUploadUrl`,
 * `attachments.delete`) and `ChatComposer.tsx` `onComposerPaste`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { loadImageCodec } from "../../src/platform/imageCodec.ts";
import { armPasteAsTextShortcut } from "../../src/state/pastedPaths.ts";
import { DEFAULT_SERVER_SETTINGS, T3Shared } from "../../src/t3-bridge/index.ts";
import { createLiveTuiStore } from "../../src/state/runtime.ts";
import type { PrepareImageForAttachment } from "../../src/state/imageCompression.ts";
import { connectEnvironments, isolatedLiveStore, recordCommand, refreshProjection, type IsolatedLiveStore } from "./liveStoreHarness.ts";

const BASE = "2026-01-01T00:00:00.000Z";
/** A real 1x1 PNG: an image that fits the budget still has to decode before it attaches. */
const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

const shell = (id: string) => ({
  environmentId: "env-a", id, projectId: "p-a", title: `Thread ${id}`, createdAt: BASE, updatedAt: BASE,
  branch: null, worktreePath: null, modelSelection: { instanceId: "codex", model: "gpt-5" },
  runtimeMode: "full-access", interactionMode: "default",
  runtime: { mode: "sandbox", providerInstanceId: "codex" }, lineage: { parentThreadId: null }, forkedFrom: null, latestRun: null,
  providerInstanceHistory: [], pendingBackgroundTasks: [], issues: [], pullRequests: [], settledOverride: "active", settledAt: null,
  snoozedUntil: null, lastVisitedAt: null, archivedAt: null, pinnedAt: null, tags: [],
});

const providers = [{
  instanceId: "codex", driver: "codex", displayName: "Codex", enabled: true, installed: true, version: null,
  auth: { status: "authenticated" }, checkedAt: BASE, slashCommands: [], skills: [],
  models: [{ slug: "gpt-5", name: "GPT-5" }],
}];

const config = (capabilities: Record<string, unknown> = { fileAttachments: { maxUploadBytes: 1_000_000 } }) => ({
  environment: { label: "Laptop", serverVersion: "3.0.0", capabilities, platform: { os: "linux", arch: "x64", machine: "laptop" } },
  settings: DEFAULT_SERVER_SETTINGS, keybindings: [], issues: [], providers,
});

const project = {
  environmentId: "env-a", id: "p-a", title: "repo", workspaceRoot: "/work/repo", repositoryIdentity: null,
  defaultModelSelection: null, scripts: [], createdAt: BASE, updatedAt: BASE,
};

const payload = (text: string) => ({ text, providerText: text, attachments: [], context: { version: 1 as const, records: [] }, dispatchMode: null });

let live: IsolatedLiveStore | null = null;
let files = "";
let server: ReturnType<typeof Bun.serve> | null = null;
let uploadStatus = 204;
const posts: Array<{ readonly path: string; readonly contentType: string | null; readonly body: string }> = [];

afterEach(() => {
  live?.cleanup();
  live = null;
  server?.stop(true);
  server = null;
  if (files !== "") rmSync(files, { recursive: true, force: true });
  files = "";
});

/** The harness's isolated store (temp T3 home and TUI config), with the image codec the runtime is given. */
function isolatedStoreWithCodec(prepareImage: PrepareImageForAttachment | undefined): IsolatedLiveStore {
  if (prepareImage === undefined) return isolatedLiveStore("t3-composer-attachments");
  const root = mkdtempSync(join(tmpdir(), "t3-composer-attachments-"));
  const home = join(root, "home");
  const configDir = join(root, "tui-config");
  const previous = { home: process.env.T3_HOME, config: process.env.T3_TUI_CONFIG_DIR };
  process.env.T3_HOME = home;
  process.env.T3_TUI_CONFIG_DIR = configDir;
  const store = createLiveTuiStore({
    argv: [],
    env: { T3_HOME: home, T3_TUI_CONFIG_DIR: configDir },
    configDir,
    autoIssueLocalToken: false,
    discoveryPollMs: 60_000,
    isProcessAlive: () => false,
    prepareImage,
  });
  return {
    store,
    services: store.liveServices!,
    root,
    home,
    configDir,
    cleanup() {
      store.dispose();
      if (previous.home === undefined) delete process.env.T3_HOME;
      else process.env.T3_HOME = previous.home;
      if (previous.config === undefined) delete process.env.T3_TUI_CONFIG_DIR;
      else process.env.T3_TUI_CONFIG_DIR = previous.config;
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function mounted(options: { readonly permissions?: readonly string[]; readonly capabilities?: Record<string, unknown>; readonly prepareImage?: PrepareImageForAttachment } = {}) {
  live = isolatedStoreWithCodec(options.prepareImage);
  files = mkdtempSync(join(tmpdir(), "t3-attachment-files-"));
  uploadStatus = 204;
  posts.length = 0;
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      posts.push({ path: new URL(request.url).pathname, contentType: request.headers.get("content-type"), body: await request.text() });
      return new Response(null, { status: uploadStatus });
    },
  });
  const { store, services } = live;
  connectEnvironments(services, { "env-a": config(options.capabilities) }, options.permissions ?? ["orchestration:operate"]);
  Reflect.set(services.session, "preparedConnectionValueAtom", () =>
    Atom.make(Option.some({ httpBaseUrl: `http://127.0.0.1:${server!.port}`, target: { _tag: "BearerConnectionTarget" } })),
  );
  Reflect.set(services.projects, "projectsAtom", Atom.make([project] as unknown[]));
  Reflect.set(services.threads, "navigationThreadShellsAtom", Atom.make([shell("t1"), shell("t2")] as never));
  const mints = recordCommand(services.attachmentCommands, "createUploadUrl", (request) => {
    const id = `up-${mints.length}`;
    return Effect.succeed({ attachmentId: id, relativeUrl: `/api/attachments/upload/${id}` });
  }) as Array<{ environmentId: string; input: Record<string, unknown> }>;
  const deletes = recordCommand(services.attachmentCommands, "remove") as Array<{ environmentId: string; input: { attachmentId: string } }>;
  recordCommand(services.attachmentCommands, "checkHttpOrigin");
  Reflect.set(services.assetCommands, "createUrl", () => Atom.make({ _tag: "Success", value: { url: "http://127.0.0.1/stored" } }));
  const turns: any[] = [];
  recordCommand(services.commands, "startTurn", (request) => {
    turns.push(request);
    return Effect.succeed(undefined);
  });
  for (const command of ["setRuntimeMode", "setInteractionMode", "updateMetadata"]) recordCommand(services.commands, command);
  refreshProjection(store);
  store.actions.selectThread("t1");
  const write = (name: string, content: string | Uint8Array) => {
    const path = join(files, name);
    writeFileSync(path, content);
    return path;
  };
  return { store, services, mints, deletes, turns, write };
}

async function until(condition: () => boolean, label: string) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("attaching in the runtime", () => {
  test("a file appears in the composer's attachments with its upload state, and uploads to the thread's environment", async () => {
    const { store, mints, write } = mounted();
    await store.actions.composerAttachments!.addPaths([write("notes.txt", "hello")]);
    const [attachment] = store.getState().composerAttachments ?? [];
    expect(attachment).toMatchObject({ type: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 });
    await until(() => store.getState().composerAttachments?.[0]?.upload.status === "ready", "the upload");
    expect(mints).toEqual([{ environmentId: "env-a", input: { type: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 } }]);
    expect(posts).toEqual([{ path: "/api/attachments/upload/up-1", contentType: "text/plain", body: "hello" }]);
  });

  test("attachments belong to the thread they were added in", async () => {
    const { store, write } = mounted();
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    expect(store.getState().composerAttachments).toHaveLength(1);
    store.actions.selectThread("t2");
    expect(store.getState().composerAttachments).toEqual([]);
    store.actions.selectThread("t1");
    expect(store.getState().composerAttachments).toHaveLength(1);
  });

  test("without orchestration:operate the file stages but nothing uploads (the same gate web checks before any upload)", async () => {
    const { store, mints, write } = mounted({ permissions: ["orchestration:read"] });
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    expect(store.getState().composerAttachments).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mints).toEqual([]);
    expect(store.getState().composerAttachments?.[0]?.upload).toEqual({ status: "waiting" });
  });

  test("removing an uploaded attachment sends attachments.delete {attachmentId}", async () => {
    const { store, deletes, write } = mounted();
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    await until(() => store.getState().composerAttachments?.[0]?.upload.status === "ready", "the upload");
    store.actions.composerAttachments!.remove(store.getState().composerAttachments![0]!.id);
    expect(store.getState().composerAttachments).toEqual([]);
    await until(() => deletes.length === 1, "the delete");
    expect(deletes[0]).toEqual({ environmentId: "env-a", input: { attachmentId: "up-1" } });
  });

  test("a failed upload can be retried from the composer's actions", async () => {
    const { store, mints, write } = mounted();
    uploadStatus = 500;
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    await until(() => store.getState().composerAttachments?.[0]?.upload.status === "failed", "the failure");
    uploadStatus = 204;
    store.actions.composerAttachments!.retry(store.getState().composerAttachments![0]!.id);
    await until(() => store.getState().composerAttachments?.[0]?.upload.status === "ready", "the retry");
    expect(mints).toHaveLength(2);
  });

  test("a pasted path attaches (a terminal's drop); armed by the paste-as-text chord it stays text; prose stays text", async () => {
    const { store, write } = mounted();
    const path = write("My File.txt", "x");
    expect(store.actions.composerAttachments!.pasteText(`'${path}'`)).toBe(true);
    await until(() => (store.getState().composerAttachments?.length ?? 0) === 1, "the attachment");
    armPasteAsTextShortcut();
    expect(store.actions.composerAttachments!.pasteText(path)).toBe(false);
    expect(store.actions.composerAttachments!.pasteText(`look at ${path}`)).toBe(false);
    expect(store.getState().composerAttachments).toHaveLength(1);
  });
});

describe("the send carries the attachments (useComposerSend.ts, prepareTurnAttachments)", () => {
  test("the turn waits for the upload and carries its record; the draft's attachments go with it, then are deleted as released", async () => {
    const { store, turns, deletes, write } = mounted();
    await store.actions.composerAttachments!.addPaths([write("notes.txt", "hello")]);
    expect(await store.actions.submitComposerPayload!(payload("read this"))).toBe(true);
    expect(turns).toHaveLength(1);
    expect(turns[0].input.message).toMatchObject({
      role: "user",
      text: "read this",
      attachments: [{ type: "file", id: "up-1", name: "notes.txt", mimeType: "text/plain", sizeBytes: 5 }],
    });
    expect(turns[0].input.titleSeed).toBe("read this");
    expect(store.getState().composerAttachments).toEqual([]);
    await until(() => deletes.length === 1, "the post-send cleanup");
  });

  test("attachments without words send web's attachment-only prompt", async () => {
    const { store, turns, write } = mounted();
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    expect(await store.actions.submitComposerPayload!(payload(""))).toBe(true);
    expect(turns[0].input.message.text).toBe(T3Shared.ComposerContextReferences.ATTACHMENT_ONLY_BOOTSTRAP_PROMPT);
    expect(turns[0].input.message.attachments).toHaveLength(1);
  });

  test("a failed upload keeps the turn from starting, tells the user, and puts the text and the attachment back", async () => {
    const { store, turns, write } = mounted();
    uploadStatus = 500;
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    expect(await store.actions.submitComposerPayload!(payload("read this"))).toBe(false);
    expect(turns).toEqual([]);
    expect(store.getState().statusMessage).toBe("Attachment 'a.txt' failed to upload.");
    expect(store.getState().composerDraft).toBe("read this");
    expect(store.getState().composerAttachments?.map((attachment) => attachment.name)).toEqual(["a.txt"]);
  });

  test("a failed turn start puts the attachments back too", async () => {
    const { store, services, write } = mounted();
    recordCommand(services.commands, "startTurn", () => Effect.fail(new Error("server said no")));
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    expect(await store.actions.submitComposerPayload!(payload("read this"))).toBe(false);
    expect(store.getState().composerAttachments?.map((attachment) => attachment.name)).toEqual(["a.txt"]);
  });

  test("with the server's config unknown, an image goes inline as a data URL (startTurn persists it with assets.persistChatAttachments)", async () => {
    const { store, services, turns, write } = mounted();
    Reflect.set(services.server, "configValueAtom", () => Atom.make(null));
    await store.actions.composerAttachments!.addPaths([write("shot.png", PNG)]);
    await until(() => (store.getState().composerAttachments?.length ?? 0) === 1, "the image");
    expect(await store.actions.submitComposerPayload!(payload("see"))).toBe(true);
    expect(turns[0].input.message.attachments).toEqual([
      { type: "image", id: expect.any(String), name: "shot.png", mimeType: "image/png", sizeBytes: PNG.length, dataUrl: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}` },
    ]);
  });

  test("by default the native codec fits an image to web's max edge before it joins the draft", async () => {
    const codec = loadImageCodec();
    if (!codec) throw new Error("native image codec did not load; run `bun scripts/build-rune-highlights.ts`");
    const width = 3000;
    const height = 1500;
    const source = codec.fromRgba(width, height, new Uint8Array(width * height * 4).fill(255));
    if (!source) throw new Error("fromRgba failed");
    let png: Uint8Array;
    try {
      png = source.encodePng();
    } finally {
      source.free();
    }
    const { store, services, turns, write } = mounted();
    Reflect.set(services.server, "configValueAtom", () => Atom.make(null));
    await store.actions.composerAttachments!.addPaths([write("wide.png", png)]);
    await until(() => (store.getState().composerAttachments?.length ?? 0) === 1, "the image");
    expect(await store.actions.submitComposerPayload!(payload("see"))).toBe(true);
    const [sent] = turns[0].input.message.attachments;
    expect(sent).toMatchObject({ type: "image", name: "wide.png", mimeType: "image/png" });
    const bytes = new Uint8Array(Buffer.from(sent.dataUrl.slice("data:image/png;base64,".length), "base64"));
    expect(sent.sizeBytes).toBe(bytes.length);
    expect(codec.readSize(bytes)).toEqual({ width: 2000, height: 1000 });
  });

  test("without orchestration:operate the send writes nothing and the attachments stay in the draft", async () => {
    const { store, turns, write } = mounted({ permissions: ["orchestration:read"] });
    await store.actions.composerAttachments!.addPaths([write("a.txt", "a")]);
    expect(await store.actions.submitComposerPayload!(payload("x"))).toBe(false);
    expect(turns).toEqual([]);
    expect(store.getState().statusMessage).toBe("This connection cannot change threads.");
    expect(store.getState().composerAttachments).toHaveLength(1);
  });
});

describe("the held send in the runtime (preparingComposerImages.ts holdComposerSend)", () => {
  function slowCodec() {
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const prepareImage: PrepareImageForAttachment = async (input) => {
      await gate;
      return { ok: true, ...input, recompressed: false };
    };
    return { prepareImage, finish };
  }

  test("nothing preparing: nothing to hold", async () => {
    const { store, write } = mounted();
    expect(store.actions.composerAttachments!.holdSend()).toBeNull();
    await store.actions.composerAttachments!.addPaths([write("a.png", PNG)]);
    expect(store.actions.composerAttachments!.holdSend()).toBeNull();
    expect(store.getState().composerHeldSend).toBe(false);
  });

  test("an image preparing shows as a placeholder; a send held for it goes ready when the image has joined the draft", async () => {
    const { prepareImage, finish } = slowCodec();
    const { store, write } = mounted({ prepareImage });
    const adding = store.actions.composerAttachments!.addPaths([write("a.png", PNG)]);
    await until(() => store.getState().composerAttachments?.[0]?.upload.status === "preparing", "the placeholder");
    const held = store.actions.composerAttachments!.holdSend()!;
    expect(store.getState().composerHeldSend).toBe(true);
    finish();
    expect(await held).toBe("ready");
    await adding;
    expect(store.getState().composerHeldSend).toBe(false);
    expect(store.getState().composerAttachments?.map((attachment) => [attachment.name, attachment.upload.status === "preparing"])).toEqual([["a.png", false]]);
  });

  test("cancelling the held send (Esc, Cancel) or editing the prompt cancels it", async () => {
    const { prepareImage, finish } = slowCodec();
    const { store, write } = mounted({ prepareImage });
    const adding = store.actions.composerAttachments!.addPaths([write("a.png", PNG)]);
    await until(() => store.getState().composerAttachments?.[0]?.upload.status === "preparing", "the placeholder");
    store.actions.updateComposerDraft("one");
    const cancelled = store.actions.composerAttachments!.holdSend()!;
    store.actions.composerAttachments!.cancelHeldSend();
    expect(await cancelled).toBe("cancelled");
    const edited = store.actions.composerAttachments!.holdSend()!;
    store.actions.updateComposerDraft("one two");
    expect(await edited).toBe("cancelled");
    finish();
    await adding;
  });
});
