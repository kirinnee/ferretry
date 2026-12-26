/**
 * Browser-side attachment contracts and validation.
 *
 * The paired daemon remains authoritative: it validates content bytes and
 * confines attachment reads to its ferret store. These checks only prevent
 * obvious bad uploads and ensure the public PWA never renders daemon paths or
 * opaque daemon error text.
 */

import { isCarrierOutage } from '@ferretry/app';
import { UploadSentence } from './upload-sentence.ts';

/**
 * Up to this size a file that cannot go now waits ON THE DEVICE with the message (the outbox keeps its bytes); above it the
 * page says it waits for the connection and copies nothing into browser storage. It is NOT a limit: any size is sent.
 */
export const DEVICE_WAIT_BYTES = 20 * 1024 * 1024;
/** Up to this a file goes in one request (the daemon counts it over a relay); above it, in pieces. */
export const ONE_REQUEST_BYTES = 4 * 1024 * 1024;

const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
const DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
/** Voice notes and recordings: the agent is handed the file and transcribes or plays it itself. */
const AUDIO_MIME_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/webm', 'audio/ogg'] as const;
const ATTACHMENT_MIME_TYPES = [...IMAGE_MIME_TYPES, ...DOCUMENT_MIME_TYPES, ...AUDIO_MIME_TYPES] as const;
type AttachmentMime = (typeof ATTACHMENT_MIME_TYPES)[number];

export type AttachmentErrorCode =
  | 'invalid_identifier'
  | 'invalid_filename'
  | 'empty_attachment'
  | 'attachment_too_large'
  | 'unsupported_mime'
  | 'mime_mismatch'
  | 'attachment_not_found'
  | 'corrupt_attachment'
  | 'wrong_password'
  | 'attachment_not_locked'
  | 'decryption_unavailable'
  | 'decryption_timeout'
  | 'decryption_failed';

/** Another password can help only for this daemon verdict. */
const RETRYABLE_UNLOCK_ERROR_CODES: readonly AttachmentErrorCode[] = ['wrong_password'];

export const isRetryableUnlockError = (code: string | undefined): boolean =>
  code !== undefined && (RETRYABLE_UNLOCK_ERROR_CODES as readonly string[]).includes(code);

export interface TextExtraction {
  readonly method: 'pdfjs' | 'docx-xml';
  readonly characters: number;
  readonly truncated: boolean;
  readonly totalPages?: number;
  readonly pagesRead?: number;
}

const TEXT_EXTRACTION_FAILURE_CODES = [
  'password_protected_document',
  'no_extractable_text',
  'unreadable_document',
  'document_extraction_timeout',
  'document_too_complex',
] as const;
export type KnownTextExtractionFailureCode = (typeof TEXT_EXTRACTION_FAILURE_CODES)[number];
export type TextExtractionFailureCode = KnownTextExtractionFailureCode | (string & {});

export interface TextExtractionFailure {
  readonly code: TextExtractionFailureCode;
  /** Metadata only: UI copy is selected from `code`, never this field. */
  readonly message: string;
}

export interface AttachmentEncryption {
  readonly kind: 'pdf';
  readonly locked: boolean;
  readonly expiresAt?: string;
  readonly decryptedSize?: number;
}

export interface AttachmentView {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
  readonly size: number;
  readonly sha256: string;
  readonly createdAt: string;
  readonly textExtraction?: TextExtraction;
  readonly textExtractionFailure?: TextExtractionFailure;
  readonly encrypted?: AttachmentEncryption;
}

export interface StoredTranscriptAttachment {
  readonly kind: 'attachment';
  readonly ferretId: string;
  readonly attachmentId: string;
  readonly filename: string;
  readonly mime?: string;
  readonly size?: number;
  /** A tool path may be useful alt text but is never a request target. */
  readonly alt?: string;
  readonly textExtraction?: TextExtraction;
  readonly textExtractionFailure?: TextExtractionFailure;
  readonly encrypted?: AttachmentEncryption;
}

interface InlineTranscriptImage {
  readonly kind: 'inline';
  readonly src: string;
  readonly alt: string;
}

/**
 * An image the ferret's own transcript holds — a pasted screenshot, a tool's screenshot, a generated
 * picture — named by the handle its log line carries, never by a stored attachment id.
 */
interface TranscriptRecordImage {
  readonly kind: 'transcript';
  readonly ferretId: string;
  /** The handle as the log spells it: `4096.3145728.0`. */
  readonly handle: string;
  /** What the transcript declared: a hint for the placeholder, never proof. */
  readonly mediaType?: string;
  readonly alt: string;
}

export type TranscriptImage = StoredTranscriptAttachment | InlineTranscriptImage | TranscriptRecordImage;

const MIME_ALIASES: Readonly<Record<string, AttachmentMime>> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'application/x-pdf': 'application/pdf',
  'text/x-markdown': 'text/markdown',
  'text/x-csv': 'text/csv',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/mp3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
};

const ERROR_COPY: Readonly<Record<AttachmentErrorCode, string>> = {
  attachment_too_large: 'This file is too big for one request. Send it again.',
  unsupported_mime: "That file type isn't supported",
  mime_mismatch: 'The file type does not match its contents',
  empty_attachment: 'That file is empty',
  invalid_filename: "That file can't be attached",
  invalid_identifier: "That file can't be attached",
  attachment_not_found: 'Attachment is no longer available — re-add it',
  corrupt_attachment: 'Attachment is no longer available — re-add it',
  wrong_password: 'That password did not open this PDF — try again',
  attachment_not_locked: 'That file is not encrypted; no password is needed',
  decryption_unavailable:
    'This daemon cannot hold a decrypted copy in memory, and will not write one to disk. Decrypt the PDF yourself and re-attach it.',
  decryption_timeout: 'Decrypting that PDF took too long — try again',
  decryption_failed: 'That PDF could not be decrypted; it may be corrupt or use an unsupported scheme',
};

const TEXT_EXTRACTION_FAILURE_COPY: Readonly<Record<KnownTextExtractionFailureCode, string>> = {
  password_protected_document:
    'Agent text extraction failed: this PDF or Word document needs a password, so it could not be read. The original remains attached and downloadable.',
  no_extractable_text: 'Agent text extraction failed: no readable text was found; it may be a scan.',
  unreadable_document: 'Agent text extraction failed: the document is unreadable or corrupt.',
  document_extraction_timeout: 'Agent text extraction failed: document reading timed out.',
  document_too_complex: 'Agent text extraction failed: the document is too complex or exceeds extraction limits.',
};

const UNKNOWN_TEXT_EXTRACTION_FAILURE_COPY =
  'Agent text extraction failed: the daemon could not read the document text. The original remains attached and downloadable.';
const MAX_TEXT_EXTRACTION_FAILURE_CODE_LENGTH = 64;
const TEXT_EXTRACTION_FAILURE_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** Said when the machine did not recognise this device on an upload: the fix is the device's, not the file's. */
export const SIGNED_OUT_COPY =
  'Unauthorized: this machine did not recognise this device — reload the app, or pair it again from Settings';

export const attachmentErrorCopy = (code: AttachmentErrorCode): string => ERROR_COPY[code];

export const isTextExtraction = (value: unknown): value is TextExtraction => {
  if (value === null || typeof value !== 'object') return false;
  const extraction = value as Record<string, unknown>;
  return (
    (extraction.method === 'pdfjs' || extraction.method === 'docx-xml') &&
    typeof extraction.characters === 'number' &&
    typeof extraction.truncated === 'boolean' &&
    (extraction.totalPages === undefined || typeof extraction.totalPages === 'number') &&
    (extraction.pagesRead === undefined || typeof extraction.pagesRead === 'number')
  );
};

export const isTextExtractionFailure = (value: unknown): value is TextExtractionFailure => {
  if (value === null || typeof value !== 'object') return false;
  const failure = value as Record<string, unknown>;
  return (
    typeof failure.code === 'string' &&
    failure.code.length <= MAX_TEXT_EXTRACTION_FAILURE_CODE_LENGTH &&
    TEXT_EXTRACTION_FAILURE_CODE.test(failure.code) &&
    typeof failure.message === 'string' &&
    failure.message.length > 0 &&
    failure.message.length <= 500 &&
    failure.message === failure.message.trim() &&
    ![...failure.message].some(character => {
      const code = character.codePointAt(0) ?? 0;
      return code <= 0x1f || code === 0x7f;
    })
  );
};

export const isAttachmentEncryption = (value: unknown): value is AttachmentEncryption => {
  if (value === null || typeof value !== 'object') return false;
  const encryption = value as Record<string, unknown>;
  return (
    encryption.kind === 'pdf' &&
    typeof encryption.locked === 'boolean' &&
    (encryption.expiresAt === undefined ||
      (typeof encryption.expiresAt === 'string' && !Number.isNaN(Date.parse(encryption.expiresAt)))) &&
    (encryption.decryptedSize === undefined ||
      (typeof encryption.decryptedSize === 'number' && Number.isFinite(encryption.decryptedSize)))
  );
};

export const attachmentLockCopy = (encryption: AttachmentEncryption): string =>
  encryption.locked
    ? 'Encrypted PDF — enter its password and the daemon will decrypt it in memory for the agent. The decrypted copy is never written to disk.'
    : 'Unlocked — the agent gets a decrypted copy that exists only in daemon memory. Nothing was written to disk and the stored original stays encrypted.';

export const textExtractionFailureCopy = (code: TextExtractionFailureCode): string =>
  (TEXT_EXTRACTION_FAILURE_CODES as readonly string[]).includes(code)
    ? TEXT_EXTRACTION_FAILURE_COPY[code as KnownTextExtractionFailureCode]
    : UNKNOWN_TEXT_EXTRACTION_FAILURE_COPY;

/** File.type is a declaration, not proof. Empty permits daemon byte sniffing. */
export const validateAttachmentFile = (file: Pick<File, 'size' | 'type'>): AttachmentErrorCode | null => {
  if (file.size === 0) return 'empty_attachment';
  // No size limit and no list of kinds: a kind nobody knows is sent as `application/octet-stream`.
  return null;
};

export const normalizeAttachmentMime = (mime: string | undefined): string => {
  const bare = (mime ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return MIME_ALIASES[bare] ?? bare;
};

export const isImageMime = (mime: string | undefined): boolean =>
  (IMAGE_MIME_TYPES as readonly string[]).includes(normalizeAttachmentMime(mime));

/** What a file is, in words: every video is Video and every audio is Audio recording; the raw kind only when nothing better is known. */
export const attachmentTypeLabel = (mime: string | undefined): string => {
  const kind = normalizeAttachmentMime(mime);
  if (kind.startsWith('video/')) return 'Video';
  if (kind.startsWith('audio/')) return 'Audio recording';
  switch (kind) {
    case 'application/pdf':
      return 'PDF document';
    case 'text/plain':
      return 'Text file';
    case 'text/markdown':
      return 'Markdown file';
    case 'text/csv':
      return 'CSV file';
    case 'application/json':
      return 'JSON file';
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return 'Word document';
    default:
      return mime || 'File';
  }
};

export const isBrowserOpenableAttachment = (mime: string | undefined): boolean =>
  ['application/pdf', 'text/plain', 'text/markdown', 'text/csv', 'application/json'].includes(
    normalizeAttachmentMime(mime),
  );

/** Maps opaque daemon failures to curated copy and refuses to echo local paths. */
export const attachmentErrorMessage = (error: unknown): string => {
  // A sentence the daemon wrote for the person about an upload (no room, files wait for the day): shown as it is.
  if (error instanceof UploadSentence) return error.message;
  if (
    error !== null &&
    typeof error === 'object' &&
    typeof (error as { code?: unknown }).code === 'string' &&
    (error as { code: string }).code.startsWith('upload_') &&
    typeof (error as { message?: unknown }).message === 'string' &&
    (error as { message: string }).message !== ''
  )
    return (error as { message: string }).message;
  const object =
    error !== null && typeof error === 'object'
      ? (error as { readonly code?: unknown; readonly status?: unknown; readonly message?: unknown })
      : undefined;
  if (typeof object?.code === 'string' && object.code in ERROR_COPY)
    return ERROR_COPY[object.code as AttachmentErrorCode];
  if (object?.status === 404) return ERROR_COPY.attachment_not_found;
  if (object?.status === 401 && (object.code === undefined || object.code === 'unauthorized')) return SIGNED_OUT_COPY;

  const rawMessage = String(object?.message ?? error ?? '');
  const message = rawMessage.toLowerCase();
  if (/larger than|too large|byte limit/.test(message)) return ERROR_COPY.attachment_too_large;
  if (/declared mime.*does not match|mime mismatch/.test(message)) return ERROR_COPY.mime_mismatch;
  if (/unsupported (declared )?(mime|image type)/.test(message)) return ERROR_COPY.unsupported_mime;
  if (/attachment is empty|empty attachment/.test(message)) return ERROR_COPY.empty_attachment;
  if (/filename.*not safe|invalid filename/.test(message)) return ERROR_COPY.invalid_filename;
  if (/invalid (attachment|session|ferret) id/.test(message)) return ERROR_COPY.invalid_identifier;
  if (/not found|no longer available/.test(message)) return ERROR_COPY.attachment_not_found;
  if (/corrupt|manifest|escapes .*storage|content size/.test(message)) return ERROR_COPY.corrupt_attachment;
  if (/(?:^|[\\/])(?:home|tmp|var|private|attachments?)(?:[\\/]|$)/.test(message)) return ERROR_COPY.corrupt_attachment;
  if (typeof object?.status === 'number' && object.status >= 400 && object.status < 500 && rawMessage)
    return rawMessage;
  return transportFailureCopy(error) ?? 'File could not be attached — try again';
};

/** Said when the connection to the machine ended before the upload's answer arrived. */
export const UPLOAD_CONNECTION_DROPPED_COPY = 'The connection to this machine dropped before the upload finished';

/** Said while an upload waits for one of the few that go at once to finish. */
export const UPLOAD_QUEUED_COPY = 'waiting';

/** Said on a file that waits for the connection: the message can still be sent, and the file goes with it. */
export const UPLOAD_DEFERRED_COPY = 'uploads when the connection is back';

/** Said between automatic attempts, so a dropped connection reads as one being handled. */
export const uploadRetryingCopy = (attempt: number, attempts: number): string =>
  `connection dropped — retrying (${attempt} of ${attempts})`;

const errorName = (error: unknown): string =>
  error !== null && typeof error === 'object' && typeof (error as { readonly name?: unknown }).name === 'string'
    ? (error as { readonly name: string }).name
    : '';

const httpStatus = (error: unknown): number | undefined => {
  const status =
    error !== null && typeof error === 'object' ? (error as { readonly status?: unknown }).status : undefined;
  return typeof status === 'number' ? status : undefined;
};

/**
 * WHY an upload failed when the daemon gave no reason of its own — the cases that used to share one
 * "try again". Each names what actually went wrong, because "try again" after a full upload over a
 * phone connection is a minute of somebody's time: a file the phone could not read will fail the same
 * way every time, while a dropped connection is worth one more try.
 */
const transportFailureCopy = (error: unknown): string | undefined => {
  const name = errorName(error);
  if (name === 'NotReadableError' || name === 'NotFoundError')
    return 'This device could not read the file — remove it and add it again';
  if (name === 'RangeError') return 'That file is too large for this device to send';
  if (name === 'DeviceNotAcceptedError') return 'This device is no longer paired with that machine';
  if (name === 'AbortError' || name === 'TimeoutError') return 'The upload timed out — try again';
  const status = httpStatus(error);
  if (status === 413) return ERROR_COPY.attachment_too_large;
  if (status === 408 || status === 429) return `The machine was too busy to take the file (HTTP ${status}) — try again`;
  if (status !== undefined && status >= 500) return `The machine could not store the file (HTTP ${status}) — try again`;
  if (status === undefined && error instanceof Error) return `${UPLOAD_CONNECTION_DROPPED_COPY} — try again`;
  return undefined;
};

/**
 * Is this failure worth an automatic second attempt? Only what a moment can change: a connection that
 * dropped, a machine that was busy or failed on its side. A refusal the daemon gave a reason for, a
 * file the phone could not read and an unpaired device fail identically every time.
 *
 * Re-sending an upload is safe even when the first one may have landed: an upload only stores a file
 * under a fresh id, and a send names the ids of the attempts that answered — never the lost one.
 */
export const isTransientUploadFailure = (error: unknown): boolean => {
  const name = errorName(error);
  if (['NotReadableError', 'NotFoundError', 'RangeError', 'DeviceNotAcceptedError'].includes(name)) return false;
  // The connection to the machine was lost (a restart of the daemon, a line cut while a request was on its way): it carries status 0,
  // which is no answer of the daemon at all. Waiting for the connection is exactly what to do.
  if (isCarrierOutage(error)) return true;
  // A refusal the daemon wrote in words (`upload_*`, a full disk is a 507 `upload_no_room`) is final and shows its sentence; only the
  // pause for the relay day is waited out.
  const refused = error !== null && typeof error === 'object' ? (error as { readonly code?: unknown }).code : undefined;
  if (typeof refused === 'string' && refused.startsWith('upload_')) return refused === 'upload_paused';
  const status = httpStatus(error);
  if (status !== undefined) return status === 408 || status === 429 || status >= 500;
  return error instanceof Error;
};

export const formatAttachmentSize = (bytes?: number): string => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;
};
