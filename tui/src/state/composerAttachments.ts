/**
 * The composer's attachments: what is in a draft, how files and images get in, the held send, and what a
 * send carries. Web keeps this in `composerDraftStore` (images and files), `useComposerAttachmentIntake.ts`
 * (validation, reserved slots, the `preparingImages` loop), `preparingComposerImages.ts` (placeholders and
 * the held send) and `chatViewSend.ts` `prepareTurnAttachments` (what the turn carries).
 *
 * Differences a terminal forces, each deliberate:
 * - Nothing is dropped or picked: paths come from the attach dialog, a pasted path (a terminal's
 *   drag-and-drop) or the clipboard (`readClipboardImage`). A folder is not an attachment (web inserts its
 *   path as a link, only where the server runs on this machine).
 * - A file is read from its path when it uploads; an image is read once to be prepared and then held.
 * - No inline `[image]` chips in the prompt: the strip above the composer shows every attachment.
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve as resolvePath } from "node:path";

import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  T3Connection,
  T3Shared,
  T3State,
  type ChatAttachment,
  type EnvironmentId,
  type ServerConfig,
  type UploadChatAttachment,
} from "../t3-bridge/index.ts";
import type { ClipboardImageResult } from "../platform/clipboard.ts";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  composerImageDedupKey,
  environmentFileUploadLimit,
  fileAttachmentCapabilityBlockReason,
  fileAttachmentStagingLimit,
  fileFitsUploadLimit,
  mimeTypeForFileName,
  normalizedImageMimeType,
} from "./attachmentFiles.ts";
import {
  createAttachmentUploads,
  uploadedChatAttachment,
  uploadKey,
  type AttachmentUploadDeps,
  type AttachmentUploadStatus,
  type UploadRequest,
  type UploadableAttachment,
} from "./attachmentUploads.ts";
import { MAX_COMPRESSIBLE_SOURCE_BYTES, type PrepareImageForAttachment } from "./imageCompression.ts";

export type DraftAttachment =
  | (UploadableAttachment & { readonly type: "image"; readonly bytes: Uint8Array; readonly fingerprint: string })
  | (UploadableAttachment & { readonly type: "file"; readonly path: string });

type FileAttachment = Extract<DraftAttachment, { readonly type: "file" }>;

/** Web's `keepDistinctFiles`: a draft drops a byte-for-byte repeat; only files alike in name, type and size are read. */
function isRepeatedFile(held: FileAttachment, file: FileAttachment): boolean {
  if (held.name !== file.name || held.mimeType !== file.mimeType || held.sizeBytes !== file.sizeBytes) return false;
  if (held.path === file.path) return true;
  try {
    const heldBytes = readFileSync(held.path);
    const fileBytes = readFileSync(file.path);
    return heldBytes.length === fileBytes.length && heldBytes.every((byte, index) => byte === fileBytes[index]);
  } catch {
    return false;
  }
}

interface PreparingImage {
  readonly id: string;
  readonly name: string;
  /** Where the image will join the draft: ahead of what was added after it. */
  readonly addition: T3State.AttachmentsState.AttachmentAddition;
}

interface DraftEntry {
  readonly environmentId: EnvironmentId;
  readonly attachments: readonly DraftAttachment[];
}

export type AttachmentUploadView =
  | { readonly status: "preparing" }
  /** Not uploading yet: the environment is not connected or cannot take it. */
  | { readonly status: "waiting" }
  | { readonly status: "uploading"; readonly progress: number; readonly retrying?: true }
  | { readonly status: "ready" }
  | { readonly status: "failed"; readonly reason: string };

/** What the composer's strip shows for one attachment; the first fields are the ones a `ChatAttachment` has. */
export interface ComposerAttachmentView {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly upload: AttachmentUploadView;
}

export interface AttachmentsSnapshot {
  readonly drafts: Readonly<Record<string, DraftEntry>>;
  readonly preparing: Readonly<Record<string, readonly PreparingImage[]>>;
  readonly statuses: Readonly<Record<string, AttachmentUploadStatus>>;
  readonly held: Readonly<Record<string, true>>;
}

export const EMPTY_ATTACHMENTS_SNAPSHOT: AttachmentsSnapshot = { drafts: {}, preparing: {}, statuses: {}, held: {} };
const NO_VIEWS: readonly ComposerAttachmentView[] = [];

/** The key an attachment draft lives under: the composer's own (`composerKeyOf` in app.ts). */
export function composerAttachmentKey(input: { readonly draftId?: string | null; readonly threadId?: string | null }): string {
  return input.draftId != null ? `draft:${input.draftId}` : (input.threadId ?? "__default__");
}

/** The environment's own facts an upload needs, read through `read` so an atom can depend on them. */
export interface EnvironmentUploadFacts {
  readonly connected: boolean;
  readonly operable: boolean;
  readonly config: ServerConfig | null;
  readonly connection: { readonly httpBaseUrl: string; readonly target: T3Connection.PreparedConnection["target"] } | null;
}

type Read = <A>(atom: Atom.Atom<A>) => A;

export interface ComposerAttachmentsDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly commands: AttachmentUploadDeps["commands"];
  readonly createAssetUrl: AttachmentUploadDeps["createAssetUrl"];
  readonly stallTimeoutMs?: number;
  readonly environment: (read: Read, environmentId: EnvironmentId) => EnvironmentUploadFacts;
  readonly prepareImage: PrepareImageForAttachment;
  /** Shows a message (web `setThreadError`). */
  readonly notify: (message: string) => void;
  /** Appends text to the composer (web `insertComposerTextAtEnd`). */
  readonly insertComposerText: (text: string) => void;
  readonly readClipboardImage: () => ClipboardImageResult;
  /** Whether a folder's path means something to this environment's server: it runs on this machine. */
  readonly canReferenceFolders: (environmentId: EnvironmentId) => boolean;
  readonly randomId: () => string;
}

export interface AttachmentTarget {
  readonly key: string;
  readonly environmentId: EnvironmentId;
}

interface IntakeItem {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly path?: string;
  readonly bytes?: Uint8Array;
}

export type HeldSendResult = "ready" | "cancelled";

export type ResolvedSend =
  | { readonly ok: true; readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment> }
  | { readonly ok: false; readonly message: string };

/** A draft's attachments taken out for a send; `restore` puts them back, `release` lets their uploads go. */
export interface TakenAttachments {
  readonly environmentId: EnvironmentId;
  readonly items: readonly DraftAttachment[];
  readonly restore: () => void;
  readonly release: () => void;
}

function expandUserPath(raw: string): string {
  const trimmed = raw.trim();
  const expanded = trimmed === "~" || trimmed.startsWith("~/") ? `${homedir()}${trimmed.slice(1)}` : trimmed;
  return resolvePath(process.cwd(), expanded);
}

const attachmentLimitMessage = `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`;

export function createComposerAttachments(deps: ComposerAttachmentsDeps) {
  const { registry } = deps;
  const readAtom: Read = (atom) => registry.get(atom);
  const draftsAtom = Atom.make<Readonly<Record<string, DraftEntry>>>({}).pipe(Atom.keepAlive);
  const preparingAtom = Atom.make<Readonly<Record<string, readonly PreparingImage[]>>>({}).pipe(Atom.keepAlive);
  const statusesAtom = Atom.make<Readonly<Record<string, AttachmentUploadStatus>>>({}).pipe(Atom.keepAlive);
  const heldAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(Atom.keepAlive);
  const snapshotAtom = Atom.make(
    (get): AttachmentsSnapshot => ({
      drafts: get(draftsAtom),
      preparing: get(preparingAtom),
      statuses: get(statusesAtom),
      held: get(heldAtom),
    }),
  );

  const uploads = createAttachmentUploads({
    registry,
    commands: deps.commands,
    createAssetUrl: deps.createAssetUrl,
    ...(deps.stallTimeoutMs === undefined ? {} : { stallTimeoutMs: deps.stallTimeoutMs }),
    httpBaseUrl: (environmentId) => deps.environment(readAtom, environmentId).connection?.httpBaseUrl ?? null,
    canOperate: (environmentId) => deps.environment(readAtom, environmentId).operable,
    onChange: (statuses) => registry.set(statusesAtom, statuses),
  });

  const requestOf = (environmentId: EnvironmentId, attachment: DraftAttachment): UploadRequest => ({ environmentId, attachment });

  /** Web `canUploadComposerAttachment`: connected and operable; a file also has to fit the environment's cap. */
  const startable = (read: Read, environmentId: EnvironmentId, attachment: DraftAttachment): boolean => {
    const facts = deps.environment(read, environmentId);
    if (!facts.connected || !facts.operable || facts.connection === null || facts.config === null) return false;
    if (attachment.type === "image") return true;
    return fileFitsUploadLimit(attachment, environmentFileUploadLimit(facts.config, facts.connection).maxFileAttachmentBytes, environmentId);
  };

  // Draft attachments upload as soon as their environment is connected and operable, and a send joins the
  // running upload. An upload that is running or done stays held while its environment reconnects.
  const uploadRequestsAtom = Atom.make((get) =>
    Object.values(get(draftsAtom)).flatMap(({ environmentId, attachments }) =>
      attachments.map((attachment) => ({ startable: startable(get, environmentId, attachment), request: requestOf(environmentId, attachment) })),
    ),
  );
  registry.subscribe(
    uploadRequestsAtom,
    (entries) =>
      uploads.queue.sync(
        entries
          .filter((entry) => {
            if (entry.startable) return true;
            const status = uploads.queue.status(uploadKey(entry.request.environmentId, entry.request.attachment.id));
            return status?.status === "uploading" || status?.status === "ready";
          })
          .map((entry) => entry.request),
      ),
    { immediate: true },
  );

  // -- Draft bookkeeping -------------------------------------------------------------------------------------

  const draftOf = (key: string): DraftEntry | undefined => registry.get(draftsAtom)[key];
  const attachmentsOf = (key: string): readonly DraftAttachment[] => draftOf(key)?.attachments ?? [];
  const preparingOf = (key: string): readonly PreparingImage[] => registry.get(preparingAtom)[key] ?? [];
  const reservedCount = (key: string) => attachmentsOf(key).length + preparingOf(key).length;

  const heldSends = new Map<string, { readonly settle: (result: HeldSendResult) => void; readonly text: string }>();

  /**
   * Replaces a draft's attachments. A change the user did not make through the held send (`joining`: the
   * prepared images arriving) drops the held send, like web's `watchDraft` subscription.
   */
  function setDraft(key: string, environmentId: EnvironmentId, attachments: readonly DraftAttachment[], options: { readonly joining?: boolean } = {}) {
    const { [key]: previous, ...rest } = registry.get(draftsAtom);
    // A draft that moved to another environment uploads again there; what finished on the old one is deleted.
    if (previous !== undefined && previous.environmentId !== environmentId) {
      for (const attachment of previous.attachments) uploads.release(requestOf(previous.environmentId, attachment));
    }
    registry.set(draftsAtom, attachments.length === 0 ? rest : { ...rest, [key]: { environmentId, attachments } });
    if (options.joining !== true) heldSends.get(key)?.settle("cancelled");
  }

  function setPreparing(key: string, images: readonly PreparingImage[]) {
    const { [key]: _previous, ...rest } = registry.get(preparingAtom);
    registry.set(preparingAtom, images.length === 0 ? rest : { ...rest, [key]: images });
  }

  /** Web `removePreparingComposerImages`: the ids that were still preparing; any other id was cancelled from the strip. */
  function removePreparing(key: string, ids: ReadonlySet<string>, options: { readonly cancelSubmission?: boolean } = {}): ReadonlySet<string> {
    const current = preparingOf(key);
    const removed = new Set(current.filter((image) => ids.has(image.id)).map((image) => image.id));
    if (removed.size === 0) return removed;
    if (options.cancelSubmission === true) heldSends.get(key)?.settle("cancelled");
    setPreparing(key, current.filter((image) => !removed.has(image.id)));
    return removed;
  }

  // -- Held send (preparingComposerImages.ts `holdComposerSend`) ----------------------------------------------

  const setHeld = (key: string, held: boolean) => {
    const { [key]: _previous, ...rest } = registry.get(heldAtom);
    registry.set(heldAtom, held ? { ...rest, [key]: true } : rest);
  };

  /**
   * Holds a send made while the draft still has images preparing. Resolves `ready` once they join the
   * draft, or `cancelled` when the send is cancelled or the draft edited. Null means nothing needs to
   * wait. `text` is the draft's prompt, so a change to it is an edit.
   */
  function holdSend(key: string, text: string): Promise<HeldSendResult> | null {
    if (preparingOf(key).length === 0) return null;
    if (heldSends.has(key)) return Promise.resolve("cancelled");
    return new Promise<HeldSendResult>((resolve) => {
      const settle = (result: HeldSendResult) => {
        if (heldSends.get(key)?.settle !== settle) return;
        heldSends.delete(key);
        stopWatching();
        setHeld(key, false);
        resolve(result);
      };
      heldSends.set(key, { settle, text });
      const stopWatching = registry.subscribe(preparingAtom, (preparing) => {
        if (preparing[key] !== undefined) return;
        // Let the prepared images finish joining the draft in this tick first.
        queueMicrotask(() => settle("ready"));
      });
      setHeld(key, true);
    });
  }

  function cancelHeldSend(key: string) {
    heldSends.get(key)?.settle("cancelled");
  }

  /** The draft's prompt changed: an edit drops a held send (web `composerDraftContentChanged`). */
  function noteDraftText(key: string, text: string) {
    const held = heldSends.get(key);
    if (held !== undefined && held.text !== text) held.settle("cancelled");
  }

  // -- Intake (useComposerAttachmentIntake.ts `stageComposerAttachments`) --------------------------------------

  const environmentFacts = (environmentId: EnvironmentId) => deps.environment(readAtom, environmentId);

  /** Stages `items` as one act of adding, so the draft keeps the order things were added in (web `stageComposerAttachments`). */
  async function stageItems(target: AttachmentTarget, items: readonly IntakeItem[]): Promise<{ readonly staged: number }> {
    const addition = T3State.AttachmentsState.beginAttachmentAddition();
    try {
      return await stageAddition(addition, target, items);
    } finally {
      T3State.AttachmentsState.endAttachmentAddition(addition);
    }
  }

  /** Validates `items` into draft slots, then prepares the images; resolves with how many the draft took. */
  async function stageAddition(
    addition: T3State.AttachmentsState.AttachmentAddition,
    target: AttachmentTarget,
    items: readonly IntakeItem[],
  ): Promise<{ readonly staged: number }> {
    const { key, environmentId } = target;
    if (items.length === 0) return { staged: 0 };
    const facts = environmentFacts(environmentId);
    const { maxFileAttachmentBytes, indirectRoute } = environmentFileUploadLimit(facts.config, facts.connection);
    const stagingLimit = fileAttachmentStagingLimit({
      attachmentUploadsCapabilityKnown: facts.config !== null,
      supportsAttachmentUploads: facts.config !== null,
      maxFileAttachmentBytes,
    });
    // Validation is synchronous so concurrent pastes see each other: accepted files reserve their slots
    // (images as preparing placeholders) before the first await, keeping the total under the limit.
    let reserved = reservedCount(key);
    const acceptedImages: Array<IntakeItem & { readonly mimeType: string }> = [];
    const acceptedFiles: FileAttachment[] = [];
    let error: string | null = null;
    for (const item of items) {
      const named = { name: item.name, type: item.mimeType };
      const kind = classifyComposerAttachmentFile(named);
      // Rejected before it reserves a slot that a readable image later in the batch needs.
      if (kind === "image" && item.sizeBytes === 0) {
        error = `'${item.name}' could not be read as an image.`;
        continue;
      }
      const unstageable =
        kind === "file" && stagingLimit === null
          ? "This server does not support file attachments."
          : kind === "file" && stagingLimit !== null && item.sizeBytes > stagingLimit
            ? T3State.AttachmentsState.uploadTooLargeMessage(item, stagingLimit, indirectRoute)
            : kind === "unsupported-image"
              ? `'${item.name}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.`
              : kind === "image" && item.sizeBytes > MAX_COMPRESSIBLE_SOURCE_BYTES
                ? `'${item.name}' is too large to attach, even after compression.`
                : null;
      if (reserved >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        error = attachmentLimitMessage;
        continue;
      }
      if (kind !== "file" && unstageable !== null) {
        error = unstageable;
        continue;
      }
      if (kind === "image") {
        acceptedImages.push({ ...item, mimeType: normalizedImageMimeType(named) });
      } else {
        if (stagingLimit === null || unstageable !== null) {
          error = unstageable;
          continue;
        }
        if (item.sizeBytes <= 0) {
          error = `'${item.name}' is empty or could not be read.`;
          continue;
        }
        acceptedFiles.push({
          type: "file",
          id: deps.randomId(),
          name: item.name || "file",
          mimeType: composerFileAttachmentMimeType(named),
          sizeBytes: item.sizeBytes,
          path: item.path!,
        });
      }
      reserved += 1;
    }
    if (error !== null) deps.notify(error);
    let staged = 0;
    const newFiles: FileAttachment[] = [];
    const heldFiles = attachmentsOf(key).filter((attachment) => attachment.type === "file");
    for (const file of acceptedFiles) {
      if (![...heldFiles, ...newFiles].some((held) => isRepeatedFile(held, file))) newFiles.push(file);
    }
    if (newFiles.length > 0) {
      setDraft(key, environmentId, T3State.AttachmentsState.insertInAddedOrder(attachmentsOf(key), newFiles, addition));
      staged += newFiles.length;
    }
    if (acceptedImages.length === 0) return { staged };

    // The placeholders hold their slots and show in the strip while the images are prepared.
    const preparing = acceptedImages.map((image) => ({ id: deps.randomId(), name: image.name || "image", image }));
    // Images arriving drop a held send: it was made for the draft as it was.
    heldSends.get(key)?.settle("cancelled");
    setPreparing(key, [...preparingOf(key), ...preparing.map(({ id, name }) => ({ id, name, addition }))]);

    const prepared: DraftAttachment[] = [];
    // Keyed by image so a failure whose placeholder was removed (even mid-preparation) is not reported.
    const failures = new Map<string, string>();
    for (const { id, name, image } of preparing) {
      // Removed from the strip while an earlier image was preparing.
      if (!preparingOf(key).some((candidate) => candidate.id === id)) continue;
      let bytes: Uint8Array;
      try {
        bytes = image.bytes ?? new Uint8Array(readFileSync(image.path!));
      } catch {
        failures.set(id, `'${name}' could not be read as an image.`);
        continue;
      }
      // A rejection must still reach the cleanup below: a leaked placeholder would block sending for good.
      const result = await deps
        .prepareImage({ bytes, name, mimeType: image.mimeType }, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)
        .catch(() => ({ ok: false, reason: "unreadable" }) as const);
      if (!result.ok) {
        failures.set(
          id,
          result.reason === "unreadable"
            ? `'${name}' could not be read as an image.`
            : `'${name}' is too large to attach, even after compression.`,
        );
        continue;
      }
      const mimeType = result.mimeType;
      const finalName = result.name || name;
      prepared.push({
        type: "image",
        id,
        name: finalName,
        mimeType,
        sizeBytes: result.bytes.length,
        bytes: result.bytes,
        fingerprint: composerImageDedupKey({ name: finalName, mimeType, sizeBytes: result.bytes.length }, result.bytes),
      });
    }
    const ids = new Set(preparing.map(({ id }) => id));
    // An image still preparing joins the draft; one whose placeholder was removed is dropped, and a
    // byte-for-byte repeat of an image the draft has is dropped silently (web's draft store).
    const live = prepared.filter((attachment) => preparingOf(key).some((candidate) => candidate.id === attachment.id));
    const known = new Set(attachmentsOf(key).flatMap((attachment) => (attachment.type === "image" ? [attachment.fingerprint] : [])));
    const joining = live.filter((attachment) => {
      if (attachment.type !== "image" || known.has(attachment.fingerprint)) return false;
      known.add(attachment.fingerprint);
      return true;
    });
    if (joining.length > 0) {
      setDraft(key, environmentId, T3State.AttachmentsState.insertInAddedOrder(attachmentsOf(key), joining, addition), { joining: true });
    }
    staged += joining.length;
    const completionErrors = [...failures]
      .filter(([id]) => preparingOf(key).some((candidate) => candidate.id === id))
      .map(([, message]) => message)
      .slice(-1);
    // The placeholders go last, so a held send can be cancelled before the last one disappears.
    removePreparing(key, ids, { cancelSubmission: completionErrors.length > 0 });
    if (completionErrors.length > 0) deps.notify(completionErrors.join("\n"));
    return { staged };
  }

  /**
   * Adds paths to the draft. A file attaches; a folder is inserted into the prompt as a link, only where
   * the server runs on this machine (web `addComposerFolders`).
   */
  async function addPaths(target: AttachmentTarget, rawPaths: readonly string[]): Promise<{ readonly staged: number }> {
    const files: IntakeItem[] = [];
    const folders: string[] = [];
    let error: string | null = null;
    for (const raw of rawPaths) {
      const path = expandUserPath(raw);
      try {
        const stats = statSync(path);
        if (stats.isDirectory()) folders.push(path);
        else if (stats.isFile()) files.push({ name: basename(path), mimeType: mimeTypeForFileName(basename(path)), sizeBytes: stats.size, path });
        else error = `Couldn't read "${raw}"`;
      } catch {
        error = `Couldn't find "${raw}"`;
      }
    }
    if (folders.length > 0) {
      if (!deps.canReferenceFolders(target.environmentId)) {
        deps.notify("Folders can only be referenced on a server running on this computer");
      } else {
        for (const folder of folders) deps.insertComposerText(`${T3Shared.ComposerTrigger.serializeComposerFileLink(folder)} `);
      }
    }
    if (error !== null) deps.notify(error);
    return stageItems(target, files);
  }

  /**
   * Reads the clipboard's image into the draft. `found` is decided at once (the key is left to the terminal
   * when there is none); `done` settles when the image has been prepared and joined.
   */
  function pasteClipboardImage(target: AttachmentTarget): { readonly found: boolean; readonly done: Promise<void> } {
    const result = deps.readClipboardImage();
    if (result.status !== "image") {
      deps.notify(result.status === "none" ? "No image files found." : "Could not read the clipboard");
      return { found: false, done: Promise.resolve() };
    }
    const done = stageItems(target, [{ name: result.name, mimeType: result.mimeType, sizeBytes: result.bytes.length, bytes: result.bytes }]).then(() => undefined);
    return { found: true, done };
  }

  // -- Strip actions ---------------------------------------------------------------------------------------------

  /** Web `removeComposerImage` / the strip's remove: drops the attachment and deletes its upload. */
  function remove(key: string, id: string) {
    // A placeholder: its preparation finishes in the background and is dropped.
    if (removePreparing(key, new Set([id]), { cancelSubmission: true }).size > 0) return;
    const entry = draftOf(key);
    const attachment = entry?.attachments.find((candidate) => candidate.id === id);
    if (entry === undefined || attachment === undefined) return;
    uploads.release(requestOf(entry.environmentId, attachment));
    setDraft(key, entry.environmentId, entry.attachments.filter((candidate) => candidate.id !== id));
  }

  /** Web `retryAttachmentUpload`: starts a failed upload again. */
  function retry(key: string, id: string) {
    const entry = draftOf(key);
    if (entry === undefined || !entry.attachments.some((candidate) => candidate.id === id)) return;
    uploads.queue.retry(uploadKey(entry.environmentId, id));
  }

  /** Drops the whole draft's attachments (a discarded draft), deleting what was uploaded. */
  function clear(key: string) {
    const entry = draftOf(key);
    setPreparing(key, []);
    heldSends.get(key)?.settle("cancelled");
    if (entry === undefined) return;
    for (const attachment of entry.attachments) uploads.release(requestOf(entry.environmentId, attachment));
    setDraft(key, entry.environmentId, []);
  }

  // -- Send (chatViewSend.ts `prepareTurnAttachments`) ------------------------------------------------------------

  /** Web `liveAttachmentCapabilities`: why the draft's files cannot go to this environment, or null. */
  function fileBlockReason(environmentId: EnvironmentId, items: readonly DraftAttachment[]): string | null {
    const facts = environmentFacts(environmentId);
    return fileAttachmentCapabilityBlockReason({
      files: items.filter((item) => item.type === "file"),
      environmentId,
      attachmentUploadsCapabilityKnown: facts.config !== null,
      supportsAttachmentUploads: facts.config !== null,
      ...environmentFileUploadLimit(facts.config, facts.connection),
    });
  }

  /**
   * What the turn carries: the server's upload records when it takes uploads, otherwise images inlined as
   * data URLs (the shared `startTurn` persists those with `assets.persistChatAttachments`). Waits for
   * in-flight uploads; a failure names the attachment.
   */
  async function resolveForSend(environmentId: EnvironmentId, items: readonly DraftAttachment[]): Promise<ResolvedSend> {
    if (items.length === 0) return { ok: true, attachments: [] };
    const blocked = fileBlockReason(environmentId, items);
    if (blocked !== null) return { ok: false, message: blocked };
    const usesUploads = environmentFacts(environmentId).config !== null;
    try {
      const attachments = await Promise.all(
        items.map(async (attachment): Promise<ChatAttachment | UploadChatAttachment> => {
          if (usesUploads) {
            const result = await Effect.runPromiseExit(uploads.uploadForSend(requestOf(environmentId, attachment)));
            if (result._tag !== "Success") throw new Error(`Attachment '${attachment.name}' failed to upload.`);
            return uploadedChatAttachment(attachment, result.value);
          }
          if (attachment.type !== "image") throw new Error("This server does not support file attachments.");
          return {
            type: "image",
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            dataUrl: `data:${attachment.mimeType};base64,${Buffer.from(attachment.bytes).toString("base64")}`,
            ...(attachment.source ? { source: attachment.source } : {}),
          };
        }),
      );
      return { ok: true, attachments };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "Could not prepare the attachments." };
    }
  }

  /**
   * Takes a draft's attachments out for a send, keeping their uploads running until `release`, so a failed
   * send puts them back (`restore`) without uploading again (mobile's `takeDraftAttachments`).
   */
  function take(key: string): TakenAttachments | null {
    const entry = draftOf(key);
    if (entry === undefined || entry.attachments.length === 0) return null;
    const { environmentId } = entry;
    const items = entry.attachments;
    const holds = items.map((attachment) => uploads.queue.hold(requestOf(environmentId, attachment)));
    setDraft(key, environmentId, []);
    return {
      environmentId,
      items,
      restore: () => {
        const ids = new Set(items.map((item) => item.id));
        setDraft(key, environmentId, [...items, ...attachmentsOf(key).filter((attachment) => !ids.has(attachment.id))]);
        for (const release of holds) release();
      },
      release: () => {
        // Read what finished before the holds go: letting go of the last hold clears its status.
        for (const attachment of items) uploads.release(requestOf(environmentId, attachment));
        for (const release of holds) release();
      },
    };
  }

  return {
    snapshotAtom,
    holdSend,
    cancelHeldSend,
    noteDraftText,
    addPaths,
    pasteClipboardImage,
    remove,
    retry,
    clear,
    take,
    resolveForSend,
    fileBlockReason,
    attachmentsOf,
    preparingOf,
    uploadStatus: (environmentId: string, id: string) => uploads.queue.status(uploadKey(environmentId, id)),
    dispose: () => uploads.queue.dispose(),
  };
}

export type ComposerAttachments = ReturnType<typeof createComposerAttachments>;

/** The strip's attachments for one draft: each preparing placeholder sits where its image will join, as web's strip orders them. */
export function composerAttachmentViews(snapshot: AttachmentsSnapshot, key: string): readonly ComposerAttachmentView[] {
  const entry = snapshot.drafts[key];
  const preparing = snapshot.preparing[key];
  if (entry === undefined && preparing === undefined) return NO_VIEWS;
  const views = (entry?.attachments ?? []).map((attachment): ComposerAttachmentView => {
    const status = snapshot.statuses[uploadKey(entry!.environmentId, attachment.id)];
    return {
      id: attachment.id,
      type: attachment.type,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      upload: status === undefined ? { status: "waiting" } : status,
    };
  });
  for (const image of preparing ?? []) {
    views.splice(T3State.AttachmentsState.addedOrderIndex(views, image.addition), 0, {
      id: image.id,
      type: "image",
      name: image.name,
      mimeType: "",
      sizeBytes: 0,
      upload: { status: "preparing" },
    });
  }
  return views;
}


/**
 * Whether a server at `httpBaseUrl` runs on the machine the TUI does, so a path on this one means the same on
 * the server: web's `folderDropTarget` offers folders only then (a saved loopback address, not an SSH forward).
 */
export function httpBaseIsOnThisMachine(httpBaseUrl: string | null | undefined): boolean {
  if (httpBaseUrl == null) return false;
  try {
    const host = new URL(httpBaseUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** What a new thread's first send carries, once the draft's uploads have landed; `commit` takes them out of the draft. */
export type PreparedDraftSend =
  | { readonly ok: true; readonly attachments: ReadonlyArray<ChatAttachment | UploadChatAttachment>; readonly commit: () => void }
  | { readonly ok: false };

/** What the UI can do with the active draft's attachments (`TuiAppActions.composerAttachments`). */
export interface ComposerAttachmentActions {
  /** Attaches the files at these paths; a folder's path goes into the prompt as a link where the server runs on this machine. */
  addPaths(paths: readonly string[]): Promise<void>;
  /** Reads the OS clipboard's image into the draft. False when there is none, so the key is left to the terminal. */
  pasteClipboardImage(): boolean;
  /** A bracketed paste: true when it was nothing but paths and they were attached (web's drop, in a terminal). */
  pasteText(text: string): boolean;
  remove(id: string): void;
  retry(id: string): void;
  /** A send made while images prepare: waits for them. Null when nothing is preparing. */
  holdSend(): Promise<HeldSendResult> | null;
  cancelHeldSend(): void;
  /** Whether the draft's environment runs on this machine, so a folder can be attached. */
  canAttachFolders(): boolean;
  openDialog(mode: "file" | "folder"): void;
  openPreview(id: string): void;
  /** A new thread's first send: waits for the draft's uploads. Null when the draft has no attachments; fails when the prompt changed meanwhile. */
  prepareDraftSend(draftText: string): Promise<PreparedDraftSend> | null;
}
