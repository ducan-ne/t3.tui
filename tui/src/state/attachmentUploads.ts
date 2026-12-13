/**
 * The composer's upload queue: the shared client-runtime pieces (`createAttachmentUploadRegistry`,
 * `runAttachmentUploadCycle`, `verifyPersistedAttachmentUpload`) wired for a terminal, the way
 * `apps/web/src/lib/attachmentUploadQueue.ts` wires them for a browser. Three uploads at once per
 * environment, a stall timeout of five minutes without a byte of progress, and a failed upload stays
 * held until it is retried or removed.
 *
 * Mint {threadId?, name, mimeType, sizeBytes} with `attachments.createUploadUrl`, then POST the bytes to
 * the signed URL (the server's upload route is a POST; web sends it with XHR, here it is `postChunks`). The
 * body goes in chunks so a large file is never held in memory and the chunks count as progress.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

import * as Effect from "effect/Effect";
import type { AtomRegistry } from "effect/reactivity";

import { postChunks } from "../platform/httpUpload.ts";
import {
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  T3State,
  type ChatAttachment,
  type EnvironmentId,
} from "../t3-bridge/index.ts";

const { attachmentUploadError, createAttachmentUploadRegistry } = T3State.AttachmentUploadsState;
const { deletePendingAttachmentUpload, runAttachmentUploadCycle, verifyPersistedAttachmentUpload } = T3State.AttachmentsState;

export type AttachmentUploadStatus = T3State.AttachmentUploadsState.AttachmentUploadStatus;

export const MAX_UPLOADS_PER_ENVIRONMENT = 3;
export const UPLOAD_STALL_TIMEOUT_MS = 5 * 60_000;
const UPLOAD_CHUNK_BYTES = 256 * 1024;

/** A composer attachment as the queue sees it: an image holds its (prepared) bytes, a file is read from its path when it uploads. */
export interface UploadableAttachment {
  readonly id: string;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly bytes?: Uint8Array;
  readonly path?: string;
  readonly source?: { readonly _tag: "pasted-text" };
}

export interface UploadRequest {
  readonly environmentId: EnvironmentId;
  readonly attachment: UploadableAttachment;
}

export const uploadKey = (environmentId: string, attachmentId: string) => `${environmentId}:${attachmentId}`;
const requestKey = (request: UploadRequest) => uploadKey(request.environmentId, request.attachment.id);

type AttachmentCommands = ReturnType<typeof T3State.AttachmentsState.createAttachmentEnvironmentAtoms>;

export interface AttachmentUploadDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  /** Read when an upload runs, so a replaced command is the one that runs. */
  readonly commands: () => Pick<AttachmentCommands, "createUploadUrl" | "remove" | "checkHttpOrigin">;
  /** The environment's prepared connection, or null while it has none. */
  readonly httpBaseUrl: (environmentId: EnvironmentId) => string | null;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
  readonly createAssetUrl: Parameters<typeof verifyPersistedAttachmentUpload>[0]["createAssetUrl"];
  readonly stallTimeoutMs?: number;
  readonly onChange: (statuses: Readonly<Record<string, AttachmentUploadStatus>>) => void;
}

/** The mime type the server stores an upload under: the attachment's own for a file, a supported image type for an image. */
function uploadMimeType(attachment: UploadableAttachment): string | null {
  if (attachment.type === "file") return attachment.mimeType.toLowerCase();
  return PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((type) => type === attachment.mimeType.toLowerCase()) ?? null;
}

/** The bytes of an attachment chunk by chunk: an image's from memory, a file's read from its path as they go. */
function uploadBody(attachment: UploadableAttachment) {
  let sent = 0;
  let fd: number | null = null;
  const release = () => {
    if (fd !== null) closeSync(fd);
    fd = null;
  };
  if (attachment.type === "file") {
    fd = openSync(attachment.path!, "r");
    // The size the server was told is the size it will check: a file that changed since staging is not sent.
    if (fstatSync(fd).size !== attachment.sizeBytes) {
      release();
      throw new Error("The file changed after it was attached.");
    }
  }
  const next = (): Uint8Array => {
    let chunk: Uint8Array;
    if (attachment.type === "image") {
      chunk = attachment.bytes!.subarray(sent, sent + UPLOAD_CHUNK_BYTES);
    } else {
      const buffer = new Uint8Array(Math.min(UPLOAD_CHUNK_BYTES, attachment.sizeBytes - sent));
      const read = buffer.length === 0 ? 0 : readSync(fd!, buffer, 0, buffer.length, sent);
      chunk = buffer.subarray(0, read);
    }
    if (chunk.length === 0) release();
    sent += chunk.length;
    return chunk;
  };
  return { next, release };
}

export function createAttachmentUploads(deps: AttachmentUploadDeps) {
  const { registry } = deps;
  const stallMs = deps.stallTimeoutMs ?? UPLOAD_STALL_TIMEOUT_MS;

  /** Web `uploadBytes`: the progress callback re-arms the stall timer, so a large file takes as long as it moves. */
  async function transfer(
    url: string,
    attachment: UploadableAttachment,
    mimeType: string,
    signal: AbortSignal,
    onProgress: (progress: number) => void,
    onTransportFailure: () => void,
  ): Promise<void> {
    const body = uploadBody(attachment);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    let stall: ReturnType<typeof setTimeout> | undefined;
    const armStall = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, stallMs);
    };
    armStall();
    try {
      const status = await postChunks(url, {
        headers: { "content-type": mimeType, "content-length": String(attachment.sizeBytes) },
        next: body.next,
        onSent: (sent) => {
          armStall();
          if (attachment.sizeBytes > 0) onProgress(sent / attachment.sizeBytes);
        },
        signal: controller.signal,
      });
      if (status < 200 || status >= 300) throw new Error(`Upload rejected (${status})`);
    } catch (cause) {
      if (signal.aborted) throw new Error("Upload cancelled");
      onTransportFailure();
      if (timedOut) throw new Error("Upload timed out");
      throw cause instanceof Error && cause.message.startsWith("Upload rejected") ? cause : new Error("Upload failed");
    } finally {
      clearTimeout(stall);
      signal.removeEventListener("abort", abort);
      body.release();
    }
  }

  const fail = (reason: string) => Effect.fail(attachmentUploadError(new Error(reason)));

  /** Uploads one composer attachment; its progress and failure reach `onChange` through the registry. */
  const uploadAttachment = Effect.fn("TuiAttachmentUploads.upload")(function* (
    request: UploadRequest,
    onProgress: (progress: number) => void,
  ) {
    const { environmentId, attachment } = request;
    if (!deps.canOperate(environmentId)) return yield* fail("This connection cannot upload attachments.");
    const mimeType = uploadMimeType(attachment);
    if (mimeType === null) return yield* fail("Unsupported image type");
    if (attachment.type === "file" && attachment.path === undefined) return yield* fail("Original file is no longer available");
    const { createUploadUrl, remove, checkHttpOrigin } = deps.commands();
    let transportFailed = false;
    const result = yield* runAttachmentUploadCycle({
      registry,
      createUploadUrl,
      remove,
      environmentId,
      upload:
        attachment.type === "file"
          ? { type: "file" as const, name: attachment.name, mimeType, sizeBytes: attachment.sizeBytes }
          : { name: attachment.name, mimeType: mimeType as (typeof PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES)[number], sizeBytes: attachment.sizeBytes },
      // Resolved at transfer time: a reconnect may move the base URL.
      resolveUploadUrl: (relativeUrl) => {
        const base = deps.canOperate(environmentId) ? deps.httpBaseUrl(environmentId) : null;
        return base === null ? null : T3State.AssetsState.resolveAssetUrl(base, relativeUrl);
      },
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) =>
            transfer(url, attachment, mimeType, signal, onProgress, () => {
              transportFailed = true;
            }),
          catch: attachmentUploadError,
        }),
    });
    if (result.status === "uploaded") return result.attachmentId;
    if (result.attachmentId !== null) {
      deletePendingAttachmentUpload({ registry, remove, environmentId, attachmentId: result.attachmentId });
    }
    if (transportFailed) {
      void Effect.runPromise(checkHttpOrigin.run(registry, environmentId) as Effect.Effect<unknown, unknown>).catch(() => undefined);
    }
    return yield* fail(
      result.step === "mint"
        ? "Upload could not start"
        : result.step === "resolve-url"
          ? deps.canOperate(environmentId)
            ? "Not connected"
            : "This connection cannot upload attachments."
          : result.error instanceof Error
            ? result.error.message
            : "Upload failed",
    );
  });

  /** The id the server gave each finished upload, so removing one can delete its stored copy. */
  const uploadedIds = new Map<string, string>();

  const queue = createAttachmentUploadRegistry<UploadRequest>({
    key: requestKey,
    environmentId: (request) => request.environmentId,
    concurrencyPerEnvironment: MAX_UPLOADS_PER_ENVIRONMENT,
    upload: (request, onProgress) =>
      uploadAttachment(request, onProgress).pipe(
        Effect.catchDefect(() => fail("Upload failed")),
      ),
    onUploaded: (request, uploadedId) =>
      Effect.sync(() => {
        uploadedIds.set(requestKey(request), uploadedId);
      }),
    onChange: deps.onChange,
  });

  /**
   * One attachment's upload for a send: joins the draft's, and verifies one that finished earlier (a
   * pending upload expires, so a long-lived draft can outlive it); an expired one uploads again.
   */
  const uploadForSend = Effect.fn("TuiAttachmentUploads.uploadForSend")(function* (request: UploadRequest) {
    const key = requestKey(request);
    const finishedEarlier = queue.status(key)?.status === "ready";
    const uploadedId = yield* queue.upload(request);
    if (!finishedEarlier) return uploadedId;
    const verification = yield* verifyPersistedAttachmentUpload({
      registry,
      createAssetUrl: deps.createAssetUrl,
      environmentId: request.environmentId,
      attachmentId: uploadedId,
    });
    if (verification.status === "verified") return uploadedId;
    if (verification.status === "failed") return yield* attachmentUploadError(verification.error);
    queue.restart(key);
    return yield* queue.upload(request);
  });

  /**
   * Web `releaseAttachmentUpload`: lets go of an attachment's upload. A running one is interrupted (which
   * aborts the transfer and deletes its mint); a finished one is deleted on the server (`attachments.delete`,
   * a no-op once a message holds it).
   */
  const release = (request: UploadRequest) => {
    const key = requestKey(request);
    const status = queue.status(key);
    const uploadedId = uploadedIds.get(key);
    uploadedIds.delete(key);
    if (status?.status === "ready" && uploadedId !== undefined && deps.canOperate(request.environmentId)) {
      deletePendingAttachmentUpload({ registry, remove: deps.commands().remove, environmentId: request.environmentId, attachmentId: uploadedId });
    }
  };

  return { queue, uploadForSend, release };
}

export type AttachmentUploads = ReturnType<typeof createAttachmentUploads>;

/** What a turn carries for an uploaded attachment (web `getUploadedAttachments`). */
export function uploadedChatAttachment(attachment: UploadableAttachment, attachmentId: string): ChatAttachment {
  return {
    type: attachment.type,
    id: attachmentId,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    ...(attachment.source ? { source: attachment.source } : {}),
  } as ChatAttachment;
}
