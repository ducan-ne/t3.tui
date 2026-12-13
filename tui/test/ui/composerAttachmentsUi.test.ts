/**
 * What the user sees and presses for composer attachments: the strip above the composer (chips with size
 * and upload state, remove, retry, preview, Show more, the attach buttons), the held send's banner, the
 * attach and preview dialogs, a pasted path and Ctrl+V, and the two sends (an existing thread's held send,
 * a new thread's first message). Web: `ComposerAttachmentStrip.tsx`, `ComposerHeldSendBanner.tsx`,
 * `ChatComposer.tsx` `onComposerPaste`, `useComposerSend.ts`.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestApp } from "tui";

import type { ComposerAttachmentActions, ComposerAttachmentView } from "../../src/state/composerAttachments.ts";
import { resetAttachmentStripExpansion } from "../../src/ui/attachmentStrip.ts";
import { renderComposerContextStrip, buildComposerContextChips } from "../../src/ui/composerContext.ts";
import type { ActiveDraftViewState, TuiAppActions } from "../../src/ui/types.ts";
import { clickComposer, createParityHarness, mountParityApp, screenText, type ParityHarness } from "../parity/harness.ts";

const view = (id: string, overrides: Partial<ComposerAttachmentView> = {}): ComposerAttachmentView => ({
  id,
  type: "file",
  name: `${id}.txt`,
  mimeType: "text/plain",
  sizeBytes: 2048,
  upload: { status: "ready" },
  ...overrides,
});

interface Fixture {
  readonly harness: ParityHarness;
  readonly app: ReturnType<typeof mountParityApp>;
  readonly calls: Array<readonly [string, ...unknown[]]>;
  readonly controls: {
    canAttachFolders: boolean;
    pasteTextResult: boolean;
    clipboardImage: boolean;
    hold: Promise<"ready" | "cancelled"> | null;
    prepareDraftSend: (draftText: string) => ReturnType<ComposerAttachmentActions["prepareDraftSend"]>;
  };
}

let disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers) dispose();
  disposers = [];
  resetAttachmentStripExpansion();
});

function mount(overrides: Parameters<typeof createParityHarness>[0] = {}, options: { readonly columns?: number; readonly rows?: number } = {}): Fixture {
  const harness = createParityHarness(overrides);
  const calls: Array<readonly [string, ...unknown[]]> = [];
  const controls: Fixture["controls"] = { canAttachFolders: false, pasteTextResult: false, clipboardImage: false, hold: null, prepareDraftSend: () => null };
  const attachments: ComposerAttachmentActions = {
    async addPaths(paths) {
      calls.push(["addPaths", paths]);
    },
    pasteClipboardImage() {
      calls.push(["pasteClipboardImage"]);
      return controls.clipboardImage;
    },
    pasteText(text) {
      calls.push(["pasteText", text]);
      return controls.pasteTextResult;
    },
    remove: (id) => void calls.push(["remove", id]),
    retry: (id) => void calls.push(["retry", id]),
    holdSend() {
      calls.push(["holdSend"]);
      // Once the images are ready there is nothing left to hold.
      const hold = controls.hold;
      controls.hold = null;
      return hold;
    },
    cancelHeldSend: () => void calls.push(["cancelHeldSend"]),
    canAttachFolders: () => controls.canAttachFolders,
    openDialog: (mode) => void calls.push(["openDialog", mode]),
    openPreview: (id) => void calls.push(["openPreview", id]),
    prepareDraftSend: (draftText) => controls.prepareDraftSend(draftText),
  };
  (harness.actions as { composerAttachments?: ComposerAttachmentActions }).composerAttachments = attachments;
  (harness.actions as { submitComposerPayload?: TuiAppActions["submitComposerPayload"] }).submitComposerPayload = (payload) => {
    calls.push(["submitComposerPayload", payload.text]);
  };
  const app = mountParityApp(harness, { columns: options.columns ?? 130, rows: options.rows ?? 30 });
  disposers.push(() => app.dispose());
  return { harness, app, calls, controls };
}

const settle = (app: ReturnType<typeof mountParityApp>, frames = 3) => {
  for (let index = 0; index < frames; index += 1) {
    app.frame.redraw();
    app.settle();
  }
};

function attach(fixture: Fixture, views: readonly ComposerAttachmentView[], extra: { readonly held?: boolean } = {}) {
  fixture.harness.setState((state) => ({ ...state, composerAttachments: views, composerHeldSend: extra.held === true }));
  settle(fixture.app);
}

function clickAt(app: ReturnType<typeof mountParityApp>, needle: string, offset = 0) {
  const at = app.find(needle);
  if (at == null) throw new Error(`not visible: ${needle}\n${screenText(app)}`);
  app.click(at.x + offset, at.y);
}

describe("the strip (ComposerAttachmentStrip.tsx)", () => {
  test("one chip per attachment: an image marker or file icon, the name, its size and its upload state", () => {
    const fixture = mount({}, { columns: 230 });
    attach(fixture, [
      view("shot", { type: "image", name: "shot.png", mimeType: "image/png", sizeBytes: 1536 * 1024, upload: { status: "uploading", progress: 0.45 } }),
      view("big", { name: "big.log", sizeBytes: 100, upload: { status: "failed", reason: "Upload rejected (500)" } }),
      view("wait", { type: "image", name: "wait.png", sizeBytes: 0, mimeType: "", upload: { status: "preparing" } }),
    ]);
    const screen = screenText(fixture.app);
    expect(screen).toContain("[🖼 shot.png · 1.5 MB · 45% ×]");
    expect(screen).toContain("big.log · 1 KB · ⚠ retry ×]");
    expect(screen).toContain("wait.png · preparing… ×]");
    // A finished upload shows only its size.
    attach(fixture, [view("notes", { name: "notes.txt", sizeBytes: 2048, upload: { status: "ready" } })]);
    expect(screenText(fixture.app)).toContain("notes.txt · 2 KB ×]");
  });

  test("× removes the attachment (the strip's X): attachments.delete follows in the runtime", () => {
    const fixture = mount();
    attach(fixture, [view("notes", { name: "notes.txt" })]);
    const at = fixture.app.find("notes.txt · 2 KB ×]")!;
    fixture.app.click(at.x + "notes.txt · 2 KB ".length, at.y);
    expect(fixture.calls).toContainEqual(["remove", "notes"]);
  });

  test("a failed upload's 'retry' retries it", () => {
    const fixture = mount();
    attach(fixture, [view("big", { name: "big.log", upload: { status: "failed", reason: "no" } })]);
    clickAt(fixture.app, "retry");
    expect(fixture.calls).toContainEqual(["retry", "big"]);
  });

  test("the name opens the attachment's preview", () => {
    const fixture = mount();
    attach(fixture, [view("notes", { name: "notes.txt" })]);
    clickAt(fixture.app, "notes.txt");
    expect(fixture.calls).toContainEqual(["openPreview", "notes"]);
  });

  test("the strip offers [+ File] always and [+ Folder] only where the server runs on this machine", () => {
    const remote = mount();
    attach(remote, [view("a")]);
    expect(screenText(remote.app)).toContain("[+ File]");
    expect(screenText(remote.app)).not.toContain("[+ Folder]");
    clickAt(remote.app, "[+ File]");
    expect(remote.calls).toContainEqual(["openDialog", "file"]);
    const local = mount();
    local.controls.canAttachFolders = true;
    attach(local, [view("a")]);
    clickAt(local.app, "[+ Folder]");
    expect(local.calls).toContainEqual(["openDialog", "folder"]);
  });

  test("chips that do not fit show [+N]; it expands the strip to more rows and [less] collapses it again (Show more)", () => {
    const fixture = mount({}, { columns: 100 });
    attach(fixture, Array.from({ length: 12 }, (_, index) => view(`file${index}`, { name: `attachment-${index}.txt` })));
    const collapsed = screenText(fixture.app);
    expect(collapsed).toMatch(/\[\+\d+\]/);
    expect(collapsed).not.toContain("attachment-8.txt");
    const badge = /\[\+\d+\]/.exec(collapsed.split("\n").find((row) => /\[\+\d+\]/.test(row)) ?? "")![0];
    clickAt(fixture.app, badge);
    settle(fixture.app);
    const expanded = screenText(fixture.app);
    expect(expanded).toContain("attachment-8.txt");
    expect(expanded).toContain("[less]");
    clickAt(fixture.app, "[less]");
    settle(fixture.app);
    expect(screenText(fixture.app)).not.toContain("attachment-8.txt");
  });
});

describe("chip keys", () => {
  function stripApp(onCalls: string[], chips: ReturnType<typeof buildComposerContextChips>) {
    const app = createTestApp({
      columns: 80,
      rows: 3,
      view(frame) {
        renderComposerContextStrip(frame, { x: 0, y: 1, columns: 80, rows: 1 }, {
          chips,
          onRemove: (chip) => void onCalls.push(`remove:${chip.attachment?.id ?? chip.id}`),
          onOpen: (chip) => void onCalls.push(`open:${chip.attachment?.id}`),
          onRetry: (chip) => void onCalls.push(`retry:${chip.attachment?.id}`),
        });
      },
    });
    return app;
  }

  test("on a focused attachment chip: Enter opens, Backspace and Delete remove, r retries only a failed one", () => {
    const calls: string[] = [];
    const ok = stripApp(calls, buildComposerContextChips({ attachments: [view("ok", { name: "ok.txt" })] }));
    ok.press("tab");
    ok.press("r");
    ok.press("enter");
    ok.press("backspace");
    expect(calls).toEqual(["open:ok", "remove:ok"]);
    const bad = stripApp(calls, buildComposerContextChips({ attachments: [view("bad", { name: "bad.txt", upload: { status: "failed", reason: "x" } })] }));
    bad.press("tab");
    bad.press("r");
    bad.press("delete");
    expect(calls).toEqual(["open:ok", "remove:ok", "retry:bad", "remove:bad"]);
  });
});

describe("the held send's banner (ComposerHeldSendBanner.tsx)", () => {
  test("says how many images it waits for, and Cancel cancels it", () => {
    const fixture = mount({}, { columns: 230 });
    attach(
      fixture,
      [view("a", { type: "image", name: "a.png", upload: { status: "preparing" } }), view("b", { type: "image", name: "b.png", upload: { status: "preparing" } })],
      { held: true },
    );
    expect(screenText(fixture.app)).toContain("Sending once 2 images are ready");
    expect(screenText(fixture.app)).toContain("Edit or press Esc to cancel");
    clickAt(fixture.app, "[Cancel]");
    expect(fixture.calls).toContainEqual(["cancelHeldSend"]);
  });

  test("one image reads 'Sending once image is ready', and Esc cancels the held send", () => {
    const fixture = mount();
    attach(fixture, [view("a", { type: "image", name: "a.png", upload: { status: "preparing" } })], { held: true });
    expect(screenText(fixture.app)).toContain("Sending once image is ready");
    clickComposer(fixture.app);
    fixture.app.press("escape");
    expect(fixture.calls.filter((call) => call[0] === "cancelHeldSend")).toHaveLength(1);
  });

  test("with no banner Esc does not cancel anything", () => {
    const fixture = mount();
    attach(fixture, [view("a")]);
    clickComposer(fixture.app);
    fixture.app.press("escape");
    expect(fixture.calls.filter((call) => call[0] === "cancelHeldSend")).toEqual([]);
  });
});

describe("the attach dialog", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const previousCwd = process.cwd();
  afterEach(() => process.chdir(previousCwd));
  function tree() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-attach-dialog-")));
    roots.push(root);
    // Paths are typed relative to the folder the TUI runs in, so they fit the dialog's field.
    process.chdir(root);
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "readme.md"), "hi");
    writeFileSync(join(root, "notes.txt"), "hi");
    return root;
  }
  function open(mode: "file" | "folder") {
    const fixture = mount();
    typed = `${process.cwd()}/`;
    fixture.harness.setState((state) => ({ ...state, modal: { kind: "attach", mode } }));
    settle(fixture.app);
    return fixture;
  }
  // The dialog starts on the folder the TUI runs in; each call replaces what is in the field.
  let typed = `${process.cwd()}/`;
  const typePath = (fixture: Fixture, path: string) => {
    for (let index = 0; index < typed.length; index += 1) fixture.app.press("backspace");
    fixture.app.type(path);
    typed = path;
    settle(fixture.app);
  };

  test("lists this machine's folders first, then files, under the typed path, and Enter on the typed file attaches its absolute path", () => {
    const root = tree();
    const fixture = open("file");
    expect(screenText(fixture.app)).toContain("Add files");
    typePath(fixture, "./");
    const screen = screenText(fixture.app);
    expect(screen.indexOf("docs/")).toBeGreaterThan(-1);
    expect(screen.indexOf("docs/")).toBeLessThan(screen.indexOf("notes.txt"));
    expect(screen).toContain("readme.md");
    typePath(fixture, "notes.txt");
    fixture.app.press("enter");
    settle(fixture.app);
    expect(fixture.calls).toContainEqual(["addPaths", [`${root}/notes.txt`]]);
    expect(fixture.harness.state.modal.kind).toBe("none");
  });

  test("Tab completes the shared prefix; ↓ then Enter on a folder opens it, on a file attaches it", () => {
    const root = tree();
    const fixture = open("file");
    typePath(fixture, "./re");
    fixture.app.press("tab");
    settle(fixture.app);
    expect(screenText(fixture.app)).toContain("./readme.md");
    typed = "./readme.md";
    typePath(fixture, "./");
    fixture.app.press("down");
    fixture.app.press("enter");
    settle(fixture.app);
    // The first entry is the folder `docs/`: Enter opened it.
    expect(screenText(fixture.app)).toContain("./docs/");
    expect(fixture.calls.filter((call) => call[0] === "addPaths")).toEqual([]);
  });

  test("a path that does not exist keeps the dialog open with web's copy", () => {
    const root = tree();
    const fixture = open("file");
    typePath(fixture, "missing.txt");
    fixture.app.press("enter");
    settle(fixture.app);
    expect(screenText(fixture.app)).toContain(`Couldn't find "missing.txt"`);
    expect(fixture.harness.state.modal.kind).toBe("attach");
    expect(fixture.calls.filter((call) => call[0] === "addPaths")).toEqual([]);
  });

  test("Add folder lists folders only, and refuses a file", () => {
    const root = tree();
    const fixture = open("folder");
    expect(screenText(fixture.app)).toContain("Add folder");
    typePath(fixture, "./");
    const screen = screenText(fixture.app);
    expect(screen).toContain("docs/");
    expect(screen).toContain("src/");
    expect(screen).not.toContain("readme.md");
    typePath(fixture, "readme.md");
    fixture.app.press("enter");
    settle(fixture.app);
    expect(screenText(fixture.app)).toContain("Choose a folder.");
    typePath(fixture, "src");
    fixture.app.press("enter");
    settle(fixture.app);
    expect(fixture.calls).toContainEqual(["addPaths", [`${root}/src`]]);
  });

  test("Esc closes it without attaching", () => {
    const fixture = open("file");
    fixture.app.press("escape");
    settle(fixture.app);
    expect(fixture.harness.state.modal.kind).toBe("none");
    expect(fixture.calls.filter((call) => call[0] === "addPaths")).toEqual([]);
  });
});

describe("the preview dialog (file preview dialog: Remove and Close)", () => {
  function open(upload: ComposerAttachmentView["upload"]) {
    const fixture = mount();
    attach(fixture, [view("notes", { name: "notes.txt", upload })]);
    fixture.harness.setState((state) => ({ ...state, modal: { kind: "attachment-preview", attachmentId: "notes" } }));
    settle(fixture.app);
    return fixture;
  }

  test("shows the name, type, size and upload state; Remove drops the attachment and closes", () => {
    const fixture = open({ status: "failed", reason: "Upload rejected (500)" });
    const screen = screenText(fixture.app);
    expect(screen).toContain("notes.txt");
    expect(screen).toContain("File · text/plain · 2 KB");
    expect(screen).toContain("Upload failed: Upload rejected (500)");
    clickAt(fixture.app, "[Remove]");
    expect(fixture.calls).toContainEqual(["remove", "notes"]);
    expect(fixture.harness.state.modal.kind).toBe("none");
  });

  test("Esc closes it and leaves the attachment", () => {
    const fixture = open({ status: "ready" });
    expect(screenText(fixture.app)).toContain("Uploaded");
    fixture.app.press("escape");
    settle(fixture.app);
    expect(fixture.harness.state.modal.kind).toBe("none");
    expect(fixture.calls.filter((call) => call[0] === "remove")).toEqual([]);
  });
});

describe("paste", () => {
  test("a bracketed paste goes to the attachment intake first: taken (a dropped path) it is not inserted; otherwise it is inserted as text", () => {
    const fixture = mount();
    clickComposer(fixture.app);
    fixture.controls.pasteTextResult = true;
    fixture.app.input("\x1b[200~/Users/me/a.png\x1b[201~");
    expect(fixture.calls).toContainEqual(["pasteText", "/Users/me/a.png"]);
    expect(fixture.harness.state.composerDraft).toBe("");
    fixture.controls.pasteTextResult = false;
    fixture.app.input("\x1b[200~just some text\x1b[201~");
    expect(fixture.harness.state.composerDraft).toBe("just some text");
  });

  test("Ctrl+V asks the clipboard for an image (tui.composer.pasteAttachment)", () => {
    const fixture = mount();
    clickComposer(fixture.app);
    fixture.controls.clipboardImage = true;
    fixture.app.input("\x16");
    expect(fixture.calls.filter((call) => call[0] === "pasteClipboardImage")).toHaveLength(1);
  });
});

describe("sending (useComposerSend.ts: the held send, prepareTurnAttachments)", () => {
  function send(fixture: Fixture, text: string) {
    clickComposer(fixture.app);
    fixture.app.type(text);
    fixture.app.press("enter");
    settle(fixture.app);
  }

  test("an image still preparing holds the send, and it goes out once the images are ready", async () => {
    const fixture = mount();
    let release: (result: "ready" | "cancelled") => void = () => undefined;
    const hold = new Promise<"ready" | "cancelled">((resolve) => {
      release = resolve;
    });
    fixture.controls.hold = hold;
    attach(fixture, [view("a", { type: "image", name: "a.png", upload: { status: "preparing" } })]);
    send(fixture, "look");
    expect(fixture.calls.filter((call) => call[0] === "submitComposerPayload")).toEqual([]);
    release("ready");
    await hold;
    await Promise.resolve();
    expect(fixture.calls.filter((call) => call[0] === "submitComposerPayload")).toEqual([["submitComposerPayload", "look"]]);
  });

  test("a cancelled held send never goes out", async () => {
    const fixture = mount();
    const hold = Promise.resolve<"ready" | "cancelled">("cancelled");
    fixture.controls.hold = hold;
    attach(fixture, [view("a", { type: "image", name: "a.png", upload: { status: "preparing" } })]);
    send(fixture, "look");
    await hold;
    await Promise.resolve();
    expect(fixture.calls.filter((call) => call[0] === "submitComposerPayload")).toEqual([]);
    expect(fixture.harness.state.composerDraft).toBe("look");
  });

  test("attachments alone are enough to send (no words)", () => {
    const fixture = mount();
    attach(fixture, [view("a")]);
    clickComposer(fixture.app);
    fixture.app.press("enter");
    settle(fixture.app);
    expect(fixture.calls).toContainEqual(["submitComposerPayload", ""]);
  });

  test("a new thread's first message waits for the draft's uploads, then creates the thread with their records", async () => {
    const fixture = mount();
    const created: Array<Record<string, unknown>> = [];
    const draft: ActiveDraftViewState = {
      draftId: "draft-1", projectId: "project-t3", environmentId: "env-local", projectTitle: "t3code", envMode: "local",
      branch: null, worktreePath: null, startFromOrigin: false, runtimeMode: "full-access", interactionMode: "default",
    } as never;
    fixture.harness.actions.createThreadWithOptions = (input) => {
      created.push({ ...input });
    };
    fixture.harness.actions.setActiveDraft = () => undefined;
    fixture.harness.setState((state) => ({ ...state, activeThreadId: null, activeDraft: draft, activeDraftThreadId: draft.draftId, activeProjectId: draft.projectId }));
    settle(fixture.app);
    const committed: string[] = [];
    let finish: () => void = () => undefined;
    fixture.controls.prepareDraftSend = (draftText) => {
      fixture.calls.push(["prepareDraftSend", draftText]);
      return new Promise((resolve) => {
        finish = () =>
          resolve({
            ok: true,
            attachments: [{ type: "file", id: "up-1", name: "a.txt", mimeType: "text/plain", sizeBytes: 5 }] as never,
            commit: () => void committed.push("committed"),
          });
      });
    };
    attach(fixture, [view("a", { name: "a.txt" })]);
    send(fixture, "start here");
    expect(fixture.calls).toContainEqual(["prepareDraftSend", "start here"]);
    expect(created).toEqual([]);
    finish();
    await new Promise((resolve) => setTimeout(resolve, 5));
    settle(fixture.app);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      initialPrompt: "start here",
      attachments: [{ type: "file", id: "up-1", name: "a.txt", mimeType: "text/plain", sizeBytes: 5 }],
    });
    expect(committed).toEqual(["committed"]);
  });

  test("a new thread's first message with attachments and no words sends web's attachment-only prompt; a failed upload creates nothing", async () => {
    const fixture = mount();
    const created: Array<Record<string, unknown>> = [];
    const draft = {
      draftId: "draft-2", projectId: "project-t3", environmentId: "env-local", projectTitle: "t3code", envMode: "local",
      branch: null, worktreePath: null, startFromOrigin: false, runtimeMode: "full-access", interactionMode: "default",
    } as never as ActiveDraftViewState;
    fixture.harness.actions.createThreadWithOptions = (input) => void created.push({ ...input });
    fixture.harness.actions.setActiveDraft = () => undefined;
    fixture.harness.setState((state) => ({ ...state, activeThreadId: null, activeDraft: draft, activeDraftThreadId: draft.draftId, activeProjectId: draft.projectId }));
    attach(fixture, [view("a", { name: "a.txt" })]);
    fixture.controls.prepareDraftSend = async () => ({ ok: false });
    clickComposer(fixture.app);
    fixture.app.press("enter");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(created).toEqual([]);
    fixture.controls.prepareDraftSend = async () => ({ ok: true, attachments: [{ type: "file", id: "up-1", name: "a.txt", mimeType: "text/plain", sizeBytes: 5 }] as never, commit: () => undefined });
    fixture.app.press("enter");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(created).toHaveLength(1);
    expect(String(created[0]!.initialPrompt)).toStartWith("[User attached one or more files");
    expect(created[0]!.providerText).toBeUndefined();
  });
});
