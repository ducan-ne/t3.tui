/**
 * The composer's attachments (state/composerAttachments.ts): intake, the upload queue against a real HTTP
 * server, the held send and what a send carries. Web's call sites are named in each test:
 * `useComposerAttachmentIntake.ts` (`stageComposerAttachments`, the `preparingImages` loop),
 * `attachmentUploadQueue.ts` (`startAttachmentUpload`, `retryAttachmentUpload`, `releaseAttachmentUpload`),
 * `preparingComposerImages.ts` (`holdComposerSend`) and `chatViewSend.ts` (`prepareTurnAttachments`).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { composerAttachmentViews, createComposerAttachments, type ComposerAttachments, type EnvironmentUploadFacts } from "../../src/state/composerAttachments.ts";
import type { PrepareImageForAttachment } from "../../src/state/imageCompression.ts";
import type { ClipboardImageResult } from "../../src/platform/clipboard.ts";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, type EnvironmentId } from "../../src/t3-bridge/index.ts";

const ENV = "env-a" as EnvironmentId;
const TARGET = { key: "thread-1", environmentId: ENV };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

interface UploadRecord {
  readonly path: string;
  readonly method: string;
  readonly contentType: string | null;
  readonly contentLength: string | null;
  readonly body: Uint8Array;
}

let root = "";
let server: ReturnType<typeof Bun.serve> | null = null;
let uploadStatus = 204;
let uploadDelay: Promise<void> | null = null;
const received: UploadRecord[] = [];
let mints: Array<{ environmentId: string; input: Record<string, unknown> }> = [];
let removed: Array<{ environmentId: string; input: { attachmentId: string } }> = [];
let notices: string[] = [];
let inserted: string[] = [];
let registries: AtomRegistry.AtomRegistry[] = [];
let attachments: ComposerAttachments[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "t3-attachments-"));
  received.length = 0;
  mints = [];
  removed = [];
  notices = [];
  inserted = [];
  uploadStatus = 204;
  uploadDelay = null;
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (uploadDelay !== null) await uploadDelay;
      received.push({
        path: new URL(request.url).pathname,
        method: request.method,
        contentType: request.headers.get("content-type"),
        contentLength: request.headers.get("content-length"),
        body: new Uint8Array(await request.arrayBuffer()),
      });
      return new Response(null, { status: uploadStatus });
    },
  });
});

afterEach(() => {
  for (const instance of attachments) instance.dispose();
  for (const registry of registries) registry.dispose();
  attachments = [];
  registries = [];
  server?.stop(true);
  rmSync(root, { recursive: true, force: true });
});

const identityPrepare: PrepareImageForAttachment = async (input) => ({ ok: true, ...input, recompressed: false });

function facts(overrides: Partial<EnvironmentUploadFacts> = {}): EnvironmentUploadFacts {
  return {
    connected: true,
    operable: true,
    config: { environment: { capabilities: { fileAttachments: { maxUploadBytes: 1000 } } } } as never,
    connection: { httpBaseUrl: `http://127.0.0.1:${server!.port}`, target: { _tag: "BearerConnectionTarget" } as never },
    ...overrides,
  };
}

function mounted(options: {
  readonly facts?: () => EnvironmentUploadFacts;
  readonly prepareImage?: PrepareImageForAttachment;
  readonly clipboard?: ClipboardImageResult;
  readonly canReferenceFolders?: boolean;
  /** What the server answers when the send checks a finished upload is still stored (`assets.createUrl` for the attachment). */
  readonly stored?: "verified" | "missing" | "failed";
} = {}) {
  const registry = AtomRegistry.make();
  registries.push(registry);
  let counter = 0;
  const instance = createComposerAttachments({
    registry,
    commands: () =>
      ({
        createUploadUrl: {
          run: (_registry: unknown, request: { environmentId: string; input: Record<string, unknown> }) => {
            mints.push(request);
            return Effect.succeed({ attachmentId: `up-${mints.length}`, relativeUrl: `/api/attachments/upload/up-${mints.length}` });
          },
        },
        remove: {
          run: (_registry: unknown, request: { environmentId: string; input: { attachmentId: string } }) => {
            removed.push(request);
            return Effect.succeed(undefined);
          },
        },
        checkHttpOrigin: { run: () => Effect.succeed(undefined) },
      }) as never,
    createAssetUrl: (() =>
      Atom.make(
        options.stored === "missing"
          ? AsyncResult.fail({ _tag: "AssetAttachmentNotFoundError" })
          : options.stored === "failed"
            ? AsyncResult.fail({ _tag: "Offline" })
            : AsyncResult.success({ url: "http://127.0.0.1/stored" }),
      )) as never,
    environment: options.facts === undefined ? () => facts() : options.facts,
    prepareImage: options.prepareImage ?? identityPrepare,
    notify: (message) => notices.push(message),
    insertComposerText: (text) => inserted.push(text),
    readClipboardImage: () => options.clipboard ?? { status: "none" },
    canReferenceFolders: () => options.canReferenceFolders ?? false,
    randomId: () => `id-${++counter}`,
  });
  attachments = [...attachments, instance];
  registry.subscribe(instance.snapshotAtom, () => undefined, { immediate: true });
  const views = (key = TARGET.key) => composerAttachmentViews(registry.get(instance.snapshotAtom), key);
  return { registry, instance, views };
}

function write(name: string, content: Uint8Array | string): string {
  const path = join(root, name);
  writeFileSync(path, content);
  return path;
}

async function until(condition: () => boolean, label: string) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("adding files (useComposerAttachmentIntake.ts stageComposerAttachments)", () => {
  test("a file joins the draft and uploads: attachments.createUploadUrl {type:'file', name, mimeType, sizeBytes}, then a POST of its bytes", async () => {
    const { instance, views } = mounted();
    const path = write("notes.txt", "hello upload");
    expect(await instance.addPaths(TARGET, [path])).toEqual({ staged: 1 });
    expect(views().map((view) => [view.id, view.type, view.name, view.mimeType, view.sizeBytes])).toEqual([["id-1", "file", "notes.txt", "text/plain", 12]]);
    await until(() => views()[0]?.upload.status === "ready", "the upload to finish");
    expect(mints).toEqual([{ environmentId: ENV, input: { type: "file", name: "notes.txt", mimeType: "text/plain", sizeBytes: 12 } }]);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ path: "/api/attachments/upload/up-1", method: "POST", contentType: "text/plain", contentLength: "12" });
    expect(new TextDecoder().decode(received[0]!.body)).toBe("hello upload");
  });

  test("an image is prepared with PROVIDER_SEND_TURN_MAX_IMAGE_BYTES before it joins, and uploads without a type (an image upload)", async () => {
    const calls: Array<{ bytes: Uint8Array; name: string; mimeType: string; maxBytes: number }> = [];
    const { instance, views } = mounted({
      prepareImage: async (input, maxBytes) => {
        calls.push({ ...input, maxBytes });
        return { ok: true, bytes: new Uint8Array([9, 9, 9]), mimeType: "image/png", name: input.name, recompressed: true };
      },
    });
    expect(await instance.addPaths(TARGET, [write("shot.png", PNG)])).toEqual({ staged: 1 });
    expect(calls).toEqual([{ bytes: PNG, name: "shot.png", mimeType: "image/png", maxBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES }]);
    expect(views().map((view) => [view.type, view.name, view.mimeType, view.sizeBytes])).toEqual([["image", "shot.png", "image/png", 3]]);
    await until(() => views()[0]?.upload.status === "ready", "the upload to finish");
    expect(mints).toEqual([{ environmentId: ENV, input: { name: "shot.png", mimeType: "image/png", sizeBytes: 3 } }]);
    expect(Array.from(received[0]!.body)).toEqual([9, 9, 9]);
  });

  test("an unreadable image, a too-large one and a rejected preparation each show web's copy, and leave no placeholder", async () => {
    const outcomes = [{ ok: false, reason: "unreadable" }, { ok: false, reason: "too-large" }] as const;
    let call = 0;
    const { instance, views } = mounted({
      prepareImage: async () => {
        const outcome = outcomes[call++];
        if (outcome === undefined) throw new Error("codec crashed");
        return outcome;
      },
    });
    await instance.addPaths(TARGET, [write("a.png", PNG)]);
    expect(notices.at(-1)).toBe("'a.png' could not be read as an image.");
    await instance.addPaths(TARGET, [write("b.png", PNG)]);
    expect(notices.at(-1)).toBe("'b.png' is too large to attach, even after compression.");
    await instance.addPaths(TARGET, [write("c.png", PNG)]);
    expect(notices.at(-1)).toBe("'c.png' could not be read as an image.");
    expect(views()).toEqual([]);
  });

  test("an empty image, an unsupported image type, an empty file and a file over the environment's limit are refused with web's copy", async () => {
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("empty.png", "")]);
    expect(notices.at(-1)).toBe("'empty.png' could not be read as an image.");
    await instance.addPaths(TARGET, [write("pic.bmp", PNG)]);
    // .bmp is previewable as a file in web, so it attaches as a file.
    expect(views().map((view) => view.name)).toEqual(["pic.bmp"]);
    await instance.addPaths(TARGET, [write("zero.txt", "")]);
    expect(notices.at(-1)).toBe("'zero.txt' is empty or could not be read.");
    await instance.addPaths(TARGET, [write("big.bin", new Uint8Array(2000))]);
    expect(notices.at(-1)).toBe("'big.bin' exceeds the 1000 bytes attachment limit.");
    expect(views().map((view) => view.name)).toEqual(["pic.bmp"]);
  });

  test("a server with no file uploads refuses a file; before its config is known a file may stage up to the 50 MB turn limit", async () => {
    const noFiles = mounted({ facts: () => facts({ config: { environment: { capabilities: {} } } as never }) });
    await noFiles.instance.addPaths(TARGET, [write("a.txt", "x")]);
    expect(notices.at(-1)).toBe("This server does not support file attachments.");
    expect(noFiles.views()).toEqual([]);
    const unknown = mounted({ facts: () => facts({ config: null }) });
    await unknown.instance.addPaths(TARGET, [write("b.txt", "x")]);
    expect(unknown.views().map((view) => view.name)).toEqual(["b.txt"]);
  });

  test("a missing path says so, and a folder is inserted as a link only where the server runs on this machine (addComposerFolders)", async () => {
    const remote = mounted({ canReferenceFolders: false });
    mkdirSync(join(root, "src"));
    await remote.instance.addPaths(TARGET, [join(root, "src")]);
    expect(notices.at(-1)).toBe("Folders can only be referenced on a server running on this computer");
    expect(inserted).toEqual([]);
    await remote.instance.addPaths(TARGET, [join(root, "nope.txt")]);
    expect(notices.at(-1)).toBe(`Couldn't find "${join(root, "nope.txt")}"`);
    const local = mounted({ canReferenceFolders: true });
    await local.instance.addPaths(TARGET, [join(root, "src")]);
    expect(inserted).toEqual([`[src](${join(root, "src")}) `]);
    expect(local.views()).toEqual([]);
  });

  test("the draft holds at most 100 attachments (PROVIDER_SEND_TURN_MAX_ATTACHMENTS), with web's copy", async () => {
    const { instance, views } = mounted();
    const paths = Array.from({ length: 101 }, (_, index) => write(`f${index}.txt`, "x"));
    expect(await instance.addPaths(TARGET, paths)).toEqual({ staged: 100 });
    expect(views()).toHaveLength(100);
    expect(notices.at(-1)).toBe("You can attach up to 100 files per message.");
  });

  test("a byte-for-byte repeat of an image already in the draft is dropped; the same name with other bytes is kept", async () => {
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("a.png", PNG)]);
    await instance.addPaths(TARGET, [write("a.png", PNG)]);
    expect(views()).toHaveLength(1);
    await instance.addPaths(TARGET, [write("a.png", new Uint8Array([...PNG, 5]))]);
    expect(views()).toHaveLength(2);
  });

  test("a byte-for-byte repeat of a file already in the draft is dropped; the same name and size with other bytes is kept (keepDistinctFiles)", async () => {
    const { instance, views } = mounted();
    const copy = (folder: string, content: string) => {
      mkdirSync(join(root, folder), { recursive: true });
      const path = join(root, folder, "notes.txt");
      writeFileSync(path, content);
      return path;
    };
    const first = copy("a", "same");
    expect(await instance.addPaths(TARGET, [first])).toEqual({ staged: 1 });
    expect(await instance.addPaths(TARGET, [first])).toEqual({ staged: 0 });
    expect(await instance.addPaths(TARGET, [copy("b", "same")])).toEqual({ staged: 0 });
    expect(views()).toHaveLength(1);
    expect(await instance.addPaths(TARGET, [copy("c", "diff"), copy("d", "diff")])).toEqual({ staged: 1 });
    expect(views()).toHaveLength(2);
    expect(notices).toEqual([]);
  });

  test("attachments keep the order they were added in, however long an image takes to prepare (insertInAddedOrder)", async () => {
    let finish = () => {};
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { instance, views } = mounted({
      prepareImage: async (input) => {
        if (input.name === "slow.png") await gate;
        return { ok: true, ...input, recompressed: false };
      },
    });
    const slow = instance.addPaths(TARGET, [write("slow.png", PNG)]);
    await instance.addPaths(TARGET, [write("notes.txt", "x")]);
    await instance.addPaths(TARGET, [write("fast.png", new Uint8Array([...PNG, 7]))]);
    // The preparing image's chip already sits where it will join, ahead of what was added later.
    expect(views().map((view) => view.name)).toEqual(["slow.png", "notes.txt", "fast.png"]);
    finish();
    await slow;
    expect(views().map((view) => view.name)).toEqual(["slow.png", "notes.txt", "fast.png"]);
    expect(instance.attachmentsOf(TARGET.key).map((attachment) => attachment.name)).toEqual(["slow.png", "notes.txt", "fast.png"]);
  });

  test("a file over the limit of an indirect connection says which connection takes it (uploadTooLargeMessage)", async () => {
    const relayed = () =>
      facts({
        config: { environment: { capabilities: { fileAttachments: { maxUploadBytes: 5 * 1024 * 1024 * 1024 } } } } as never,
        connection: { httpBaseUrl: "https://relay.example.com", target: { _tag: "RelayConnectionTarget" } as never },
      });
    const { instance } = mounted({ facts: relayed });
    const path = write("movie.bin", "");
    truncateSync(path, PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1);
    await instance.addPaths(TARGET, [path]);
    expect(notices.at(-1)).toBe("'movie.bin' exceeds the 50 MB attachment limit over T3 Connect. Connect over LAN or Tailscale to attach files up to 2 GB.");
  });

  test("the clipboard's image attaches as image.png; with none, the copy is web's and nothing attaches", async () => {
    const withImage = mounted({ clipboard: { status: "image", bytes: PNG, mimeType: "image/png", name: "image.png" } });
    const pasted = withImage.instance.pasteClipboardImage(TARGET);
    expect(pasted.found).toBe(true);
    await pasted.done;
    expect(withImage.views().map((view) => [view.name, view.mimeType, view.sizeBytes])).toEqual([["image.png", "image/png", PNG.length]]);
    const none = mounted({ clipboard: { status: "none" } });
    expect(none.instance.pasteClipboardImage(TARGET).found).toBe(false);
    expect(notices.at(-1)).toBe("No image files found.");
    const broken = mounted({ clipboard: { status: "unavailable", reason: "ssh" } });
    expect(broken.instance.pasteClipboardImage(TARGET).found).toBe(false);
    expect(notices.at(-1)).toBe("Could not read the clipboard");
    expect(none.views()).toEqual([]);
  });
});

describe("the upload queue (attachmentUploadQueue.ts)", () => {
  test("a failed upload shows its reason; retry uploads it again from a fresh mint, and the failed mint is deleted", async () => {
    const { instance, views } = mounted();
    uploadStatus = 500;
    await instance.addPaths(TARGET, [write("a.txt", "retry me")]);
    await until(() => views()[0]?.upload.status === "failed", "the upload to fail");
    expect(views()[0]!.upload).toEqual({ status: "failed", reason: "Upload rejected (500)" });
    // The mint of a failed transfer is deleted (web: deletePendingUpload on failure).
    await until(() => removed.length === 1, "the failed mint to be deleted");
    expect(removed[0]).toEqual({ environmentId: ENV, input: { attachmentId: "up-1" } });
    uploadStatus = 204;
    instance.retry(TARGET.key, views()[0]!.id);
    await until(() => views()[0]?.upload.status === "ready", "the retry to finish");
    expect(mints).toHaveLength(2);
    expect(received.at(-1)!.path).toBe("/api/attachments/upload/up-2");
  });

  test("removing an uploaded attachment deletes it on the server (attachments.delete {attachmentId})", async () => {
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("a.txt", "bye")]);
    await until(() => views()[0]?.upload.status === "ready", "the upload to finish");
    instance.remove(TARGET.key, views()[0]!.id);
    expect(views()).toEqual([]);
    await until(() => removed.length === 1, "the delete");
    expect(removed[0]).toEqual({ environmentId: ENV, input: { attachmentId: "up-1" } });
  });

  test("removing an upload that is still running cancels it: the mint is deleted and no bytes are kept", async () => {
    let release: () => void = () => undefined;
    uploadDelay = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("a.txt", "slow")]);
    await until(() => mints.length === 1, "the mint");
    instance.remove(TARGET.key, views()[0]!.id);
    await until(() => removed.length === 1, "the cancelled mint to be deleted");
    expect(removed[0]).toEqual({ environmentId: ENV, input: { attachmentId: "up-1" } });
    expect(views()).toEqual([]);
    release();
  });

  test("nothing uploads while the environment is not connected, and it starts once it is", async () => {
    let connected = false;
    const { registry, instance, views } = mounted({ facts: () => facts({ connected }) });
    await instance.addPaths(TARGET, [write("a.txt", "later")]);
    expect(views()[0]!.upload).toEqual({ status: "waiting" });
    expect(mints).toEqual([]);
    connected = true;
    // A change in the draft re-evaluates the queue; the runtime re-evaluates on reconnect through the same atom.
    await instance.addPaths(TARGET, [write("b.txt", "now")]);
    registry.refresh(instance.snapshotAtom);
    await until(() => mints.length > 0, "an upload to start");
  });
});

describe("the held send (preparingComposerImages.ts holdComposerSend)", () => {
  function slowPrepare() {
    let finish: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const prepare: PrepareImageForAttachment = async (input) => {
      await gate;
      return { ok: true, ...input, recompressed: false };
    };
    return { prepare, finish };
  }

  test("with no image preparing there is nothing to hold", () => {
    const { instance } = mounted();
    expect(instance.holdSend(TARGET.key, "hello")).toBeNull();
  });

  test("a send made while an image prepares waits, and goes ready once the image has joined the draft", async () => {
    const { prepare, finish } = slowPrepare();
    const { instance, views, registry } = mounted({ prepareImage: prepare });
    const adding = instance.addPaths(TARGET, [write("a.png", PNG)]);
    await until(() => views().some((view) => view.upload.status === "preparing"), "the placeholder");
    expect(views()[0]).toMatchObject({ type: "image", name: "a.png", upload: { status: "preparing" } });
    const held = instance.holdSend(TARGET.key, "look at this")!;
    expect(registry.get(instance.snapshotAtom).held).toEqual({ [TARGET.key]: true });
    finish();
    expect(await held).toBe("ready");
    await adding;
    expect(views().map((view) => [view.name, view.upload.status === "preparing"])).toEqual([["a.png", false]]);
    expect(registry.get(instance.snapshotAtom).held).toEqual({});
  });

  test("editing the prompt, cancelling, or adding another image drops the held send", async () => {
    const { prepare, finish } = slowPrepare();
    const { instance, views } = mounted({ prepareImage: prepare });
    const adding = instance.addPaths(TARGET, [write("a.png", PNG)]);
    await until(() => views().length === 1, "the placeholder");
    const edited = instance.holdSend(TARGET.key, "one")!;
    instance.noteDraftText(TARGET.key, "one two");
    expect(await edited).toBe("cancelled");
    const cancelled = instance.holdSend(TARGET.key, "one")!;
    instance.cancelHeldSend(TARGET.key);
    expect(await cancelled).toBe("cancelled");
    const added = instance.holdSend(TARGET.key, "one")!;
    const another = instance.addPaths(TARGET, [write("b.png", new Uint8Array([...PNG, 1]))]);
    expect(await added).toBe("cancelled");
    finish();
    await Promise.all([adding, another]);
    expect(views()).toHaveLength(2);
  });

  test("removing the preparing image from the strip cancels the held send, and its result is dropped", async () => {
    const { prepare, finish } = slowPrepare();
    const { instance, views } = mounted({ prepareImage: prepare });
    const adding = instance.addPaths(TARGET, [write("a.png", PNG)]);
    await until(() => views().length === 1, "the placeholder");
    const held = instance.holdSend(TARGET.key, "x")!;
    instance.remove(TARGET.key, views()[0]!.id);
    expect(await held).toBe("cancelled");
    finish();
    await adding;
    expect(views()).toEqual([]);
  });

  test("a failed preparation cancels the held send (the user must look at the error)", async () => {
    let fail: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const { instance, views } = mounted({
      prepareImage: async () => {
        await gate;
        return { ok: false, reason: "too-large" };
      },
    });
    const adding = instance.addPaths(TARGET, [write("a.png", PNG)]);
    await until(() => views().length === 1, "the placeholder");
    const held = instance.holdSend(TARGET.key, "x")!;
    fail();
    expect(await held).toBe("cancelled");
    await adding;
    expect(notices.at(-1)).toBe("'a.png' is too large to attach, even after compression.");
  });
});

describe("what a send carries (chatViewSend.ts prepareTurnAttachments)", () => {
  test("the turn carries the upload records ({type,id,name,mimeType,sizeBytes}) of the uploaded attachments, in draft order", async () => {
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("a.txt", "aa"), write("b.png", PNG)]);
    const taken = instance.take(TARGET.key)!;
    expect(views()).toEqual([]);
    const resolved = await instance.resolveForSend(taken.environmentId, taken.items);
    expect(resolved).toEqual({
      ok: true,
      attachments: [
        { type: "file", id: "up-1", name: "a.txt", mimeType: "text/plain", sizeBytes: 2 },
        { type: "image", id: "up-2", name: "b.png", mimeType: "image/png", sizeBytes: PNG.length },
      ],
    });
    // Only the two mints: the send joined the draft's uploads instead of starting its own.
    expect(mints).toHaveLength(2);
    taken.release();
  });

  test("a failed upload fails the send with web's copy, and restore puts the attachment back in the draft", async () => {
    const { instance, views } = mounted();
    uploadStatus = 500;
    await instance.addPaths(TARGET, [write("a.txt", "x")]);
    const taken = instance.take(TARGET.key)!;
    const resolved = await instance.resolveForSend(taken.environmentId, taken.items);
    expect(resolved).toEqual({ ok: false, message: "Attachment 'a.txt' failed to upload." });
    taken.restore();
    expect(views().map((view) => view.name)).toEqual(["a.txt"]);
  });

  test("without the server's config (uploads unknown) images go inline as data URLs for startTurn to persist, and a file is refused", async () => {
    const { instance } = mounted({ facts: () => facts({ config: null, connected: false }) });
    await instance.addPaths(TARGET, [write("a.png", PNG)]);
    const taken = instance.take(TARGET.key)!;
    expect(await instance.resolveForSend(ENV, taken.items)).toEqual({
      ok: true,
      attachments: [{ type: "image", id: taken.items[0]!.id, name: "a.png", mimeType: "image/png", sizeBytes: PNG.length, dataUrl: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}` }],
    });
    await instance.addPaths({ ...TARGET, key: "other" }, [write("b.txt", "x")]);
    const file = instance.take("other")!;
    // Web checks `fileAttachmentCapabilityBlockReason` first: without the config a file waits for the server.
    expect(await instance.resolveForSend(ENV, file.items)).toEqual({ ok: false, message: "Waiting for the server before file attachments can send" });
  });

  test("a file larger than the environment takes blocks the send with web's copy", async () => {
    let limit = 1000;
    const { instance } = mounted({
      facts: () => facts({ config: { environment: { capabilities: { fileAttachments: { maxUploadBytes: limit } } } } as never }),
    });
    await instance.addPaths(TARGET, [write("a.bin", new Uint8Array(500))]);
    limit = 100;
    const taken = instance.take(TARGET.key)!;
    expect(await instance.resolveForSend(ENV, taken.items)).toEqual({ ok: false, message: "'a.bin' exceeds the 100 bytes attachment limit." });
  });

  test("an upload that finished earlier but expired on the server uploads again at send; one that cannot be verified fails the send", async () => {
    const expired = mounted({ stored: "missing" });
    await expired.instance.addPaths(TARGET, [write("a.txt", "x")]);
    await until(() => expired.views()[0]?.upload.status === "ready", "the upload to finish");
    const taken = expired.instance.take(TARGET.key)!;
    expect(await expired.instance.resolveForSend(ENV, taken.items)).toMatchObject({ ok: true, attachments: [{ id: "up-2" }] });
    expect(mints).toHaveLength(2);
    const unverifiable = mounted({ stored: "failed" });
    await unverifiable.instance.addPaths({ ...TARGET, key: "other" }, [write("b.txt", "x")]);
    await until(() => unverifiable.views("other")[0]?.upload.status === "ready", "the upload to finish");
    const second = unverifiable.instance.take("other")!;
    expect(await unverifiable.instance.resolveForSend(ENV, second.items)).toEqual({ ok: false, message: "Attachment 'b.txt' failed to upload." });
  });

  test("release deletes what was uploaded (releaseDraftAttachments after the turn started)", async () => {
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("a.txt", "x")]);
    await until(() => views()[0]?.upload.status === "ready", "the upload to finish");
    const taken = instance.take(TARGET.key)!;
    await instance.resolveForSend(ENV, taken.items);
    taken.release();
    await until(() => removed.length === 1, "the cleanup delete");
    expect(removed[0]).toEqual({ environmentId: ENV, input: { attachmentId: "up-1" } });
  });

  test("clearing a draft deletes its uploads and drops its placeholders", async () => {
    const { instance, views } = mounted();
    await instance.addPaths(TARGET, [write("a.txt", "x")]);
    await until(() => views()[0]?.upload.status === "ready", "the upload to finish");
    instance.clear(TARGET.key);
    expect(views()).toEqual([]);
    await until(() => removed.length === 1, "the delete");
  });
});
