/**
 * What may become a composer attachment, ported from `apps/web/src/components/chat/composerAttachmentFiles.ts`
 * (kept pure: a `File` is a `{ name, type }` here, and a path's type comes from its extension). Differential
 * tests run both against the same inputs.
 */
import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  T3Connection,
  T3Shared,
  T3State,
  type EnvironmentId,
  type ServerConfig,
} from "../t3-bridge/index.ts";

const { isSvgAttachment } = T3Shared.ImageShared;
const { videoMimeType } = T3Shared.VideoShared;
const { isWorkspaceImagePreviewPath, mediaMimeTypeFromExtension, audioMimeTypeFromExtension } = T3Shared.MediaPreview;

export interface NamedFile {
  readonly name: string;
  readonly type: string;
}

export type AttachmentFileKind = "image" | "file" | "unsupported-image";

const IMAGE_MIME_TYPE_BY_EXTENSION = new Map([
  ["gif", "image/gif"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

const OTHER_MIME_TYPE_BY_EXTENSION = new Map([
  ["txt", "text/plain"],
  ["log", "text/plain"],
  ["md", "text/markdown"],
  ["markdown", "text/markdown"],
  ["csv", "text/csv"],
  ["html", "text/html"],
  ["htm", "text/html"],
  ["css", "text/css"],
  ["js", "text/javascript"],
  ["mjs", "text/javascript"],
  ["json", "application/json"],
  ["xml", "application/xml"],
  ["yaml", "application/yaml"],
  ["yml", "application/yaml"],
  ["pdf", "application/pdf"],
  ["zip", "application/zip"],
  ["gz", "application/gzip"],
  ["tar", "application/x-tar"],
  ["py", "text/x-python"],
  ["rb", "text/x-ruby"],
  ["sh", "text/x-shellscript"],
]);

/** The type a browser reports for a file with this name: its extension's, or "" when it has none it knows. */
export function mimeTypeForFileName(name: string): string {
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex <= 0) return "";
  const extension = name.slice(dotIndex + 1).toLowerCase();
  return (
    mediaMimeTypeFromExtension(`.${extension}`) ??
    audioMimeTypeFromExtension(`.${extension}`) ??
    OTHER_MIME_TYPE_BY_EXTENSION.get(extension) ??
    ""
  );
}

const HEIC_IMAGE_MIME_TYPE = /^image\/hei(?:c|f)$/i;
const HEIC_IMAGE_EXTENSION = /\.(?:heic|heif)$/i;

/** Web `isHeicImageFile` (`lib/imageCompression.ts`). */
export function isHeicImageFile(file: NamedFile): boolean {
  if (HEIC_IMAGE_MIME_TYPE.test(file.type)) return true;
  return (file.type === "" || file.type.toLowerCase() === "application/octet-stream") && HEIC_IMAGE_EXTENSION.test(file.name);
}

function inferImageMimeTypeFromName(name: string): string | null {
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex <= 0) return null;
  return IMAGE_MIME_TYPE_BY_EXTENSION.get(name.slice(dotIndex + 1).toLowerCase()) ?? null;
}

/** Web `inferImageMimeTypeForUnknownFile`: a file with an empty or generic type is an image by its name. */
export function inferImageMimeTypeForUnknownFile(file: NamedFile): string | null {
  const mimeType = file.type.toLowerCase();
  if (mimeType !== "" && mimeType !== "application/octet-stream") return null;
  return inferImageMimeTypeFromName(file.name);
}

/** Web `normalizeComposerImageFileMimeType`: the type an image with an empty or generic one is given. */
export function normalizedImageMimeType(file: NamedFile): string {
  return inferImageMimeTypeForUnknownFile(file) ?? file.type;
}

function isDngFile(file: NamedFile): boolean {
  const mimeType = file.type.split(";", 1)[0]?.trim().toLowerCase();
  return (
    file.name.toLowerCase().endsWith(".dng") ||
    mimeType === "image/dng" ||
    mimeType === "image/x-dng" ||
    mimeType === "image/x-adobe-dng"
  );
}

/** Web `composerFileAttachmentMimeType`. */
export function composerFileAttachmentMimeType(file: NamedFile): string {
  if (isDngFile(file)) return "image/x-adobe-dng";
  if (isSvgAttachment({ name: file.name, mimeType: file.type })) return "image/svg+xml";
  return videoMimeType({ name: file.name, mimeType: file.type }) ?? (file.type || "application/octet-stream");
}

/** Web `classifyComposerAttachmentFile`. */
export function classifyComposerAttachmentFile(file: NamedFile): AttachmentFileKind {
  if (isSvgAttachment({ name: file.name, mimeType: file.type })) return "file";
  if (isDngFile(file)) return "file";
  if (isHeicImageFile(file)) return "image";
  if (inferImageMimeTypeForUnknownFile(file)) return "image";
  if (!file.type.toLowerCase().startsWith("image/")) return "file";
  if (isProviderSendTurnSupportedImageMimeType(file.type)) return "image";
  // These can be previewed as files, but providers must not receive them as images.
  return isWorkspaceImagePreviewPath(file.name) ? "file" : "unsupported-image";
}

interface FileAttachmentCapabilityState {
  readonly attachmentUploadsCapabilityKnown: boolean;
  readonly supportsAttachmentUploads: boolean;
  /** From `environmentFileAttachmentBytes`, so it already reflects the route. */
  readonly maxFileAttachmentBytes: number | null;
}

interface UploadedFile {
  readonly uploadedAttachmentId?: string | undefined;
  readonly uploadEnvironmentId?: string | undefined;
}

/** Web `environmentFileAttachmentBytes`: the largest file this client may upload to the environment now; null when its server takes none. */
export function environmentFileAttachmentBytes(
  config: Pick<ServerConfig, "environment"> | null,
  connection: Pick<T3Connection.PreparedConnection, "target" | "httpBaseUrl"> | null,
): number | null {
  const advertised = config?.environment.capabilities.fileAttachments;
  return advertised === undefined
    ? null
    : T3State.AttachmentsState.directFileAttachmentUploadBytes(
        advertised.maxUploadBytes,
        T3Connection.isDirectUploadConnection(connection, advertised.tailscalePeer),
      );
}

/** Web `fileAttachmentStagingLimit`. */
export function fileAttachmentStagingLimit(input: FileAttachmentCapabilityState): number | null {
  if (!input.attachmentUploadsCapabilityKnown) return PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  if (!input.supportsAttachmentUploads || input.maxFileAttachmentBytes === null) return null;
  return input.maxFileAttachmentBytes;
}

/** Web `fileFitsUploadLimit`: a file the environment already stores does not upload again. */
export function fileFitsUploadLimit(
  file: { readonly sizeBytes: number } & UploadedFile,
  maxFileAttachmentBytes: number | null,
  environmentId: EnvironmentId | string,
): boolean {
  return (
    maxFileAttachmentBytes !== null &&
    (file.sizeBytes <= maxFileAttachmentBytes ||
      (file.uploadedAttachmentId !== undefined && file.uploadEnvironmentId === environmentId))
  );
}

/** Web `fileAttachmentCapabilityBlockReason`. */
export function fileAttachmentCapabilityBlockReason(
  input: FileAttachmentCapabilityState & {
    readonly files: ReadonlyArray<{ readonly name: string; readonly sizeBytes: number } & UploadedFile>;
    readonly environmentId: EnvironmentId | string;
  },
): string | null {
  if (input.files.length === 0) return null;
  if (!input.attachmentUploadsCapabilityKnown) return "Waiting for the server before file attachments can send";
  const maxFileAttachmentBytes = fileAttachmentStagingLimit(input);
  if (maxFileAttachmentBytes === null) {
    return "This server does not accept file attachments right now. Remove the files to send.";
  }
  const oversizedFile = input.files.find((file) => !fileFitsUploadLimit(file, maxFileAttachmentBytes, input.environmentId));
  if (oversizedFile) return T3State.AttachmentsState.fileAttachmentTooLargeMessage(oversizedFile.name, maxFileAttachmentBytes);
  return null;
}

/** Web `MAX_COMPRESSIBLE_SOURCE_BYTES` (`lib/imageCompression.ts`): a larger image is refused before any compression. */
export const MAX_COMPRESSIBLE_SOURCE_BYTES = 50 * 1024 * 1024;

function composerImageSignature(image: { readonly mimeType: string; readonly sizeBytes: number; readonly name: string }): string {
  // Hydrated images get fresh lastModified values, so exclude it from dedupe.
  return `${image.mimeType}\u0000${image.sizeBytes}\u0000${image.name}`;
}

/**
 * Web `rememberComposerImageBytes` + `composerImageDedupKey`: name, type, size and a hash of the bytes
 * (cyrb53, synchronous), so a draft drops an image only as a byte-for-byte repeat.
 */
export function composerImageDedupKey(
  image: { readonly mimeType: string; readonly sizeBytes: number; readonly name: string },
  bytes: Uint8Array,
): string {
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index]!;
    first = Math.imul(first ^ byte, 2654435761);
    second = Math.imul(second ^ byte, 1597334677);
  }
  first = Math.imul(first ^ (first >>> 16), 2246822507);
  first ^= Math.imul(second ^ (second >>> 13), 3266489909);
  second = Math.imul(second ^ (second >>> 16), 2246822507);
  second ^= Math.imul(first ^ (first >>> 13), 3266489909);
  return `${composerImageSignature(image)}\u0000${second >>> 0}:${first >>> 0}`;
}
