/**
 * A FERRET'S STORED FILES, as the app reads them: the list (every file the person sent in this chat, whatever its size or
 * kind), the key a reference names one by, and what kind of thing it is to look at.
 *
 * The list is the daemon's own (`GET /v1/ferrets/:ferretId/attachments`); the key and the token are the ones
 * docs/reference-standard.md fixes: `%attachment:<id>/<delivered name>`, the last two parts of the path the agent was
 * handed the file at. A file's NAME is shown as the person called it, never the delivered one.
 */

import { deliveredFilename } from '@ferretry/core-mailbox/contract';
import { type StoredFile, StoredFilesSchema } from '../../contract/index.ts';
import { referenceToken } from '../composer/composer-references.ts';
import { type ConversationCaller, DaemonCallError } from '../composer/seam.ts';

/** Every stored file of the ferret, newest first. A refusal or an answer that is not a list throws. */
export const listStoredFiles = async (
  client: ConversationCaller,
  ferretId: string,
  signal?: AbortSignal,
  /** True while a screen only SHOWS a file (no passkey question for a read nobody asked for); false for a press. */
  quiet = false,
): Promise<readonly StoredFile[]> => {
  const answer = await client.call('GET /v1/ferrets/:ferretId/attachments', {
    params: { ferretId },
    ...(quiet ? { quiet: true } : {}),
    ...(signal === undefined ? {} : { signal }),
  });
  const parsed = StoredFilesSchema.safeParse(answer);
  if (!parsed.success) throw new DaemonCallError(502, '', 'the daemon answered with no list of files');
  return parsed.data.files;
};

/** The key a reference names a file by: `<id>/<delivered name>`. */
export const fileKey = (file: Pick<StoredFile, 'id' | 'filename'>): string =>
  `${file.id}/${deliveredFilename(file.filename)}`;

/** The canonical `%attachment:` token of a file, or `null` when its delivered name cannot be written as one. */
export const fileToken = (file: Pick<StoredFile, 'id' | 'filename'>): string | null =>
  referenceToken({ kind: 'surface', surface: 'attachment', key: fileKey(file) });

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'other';

/**
 * What the app can SHOW of a file, from the type it was sent with. A type it does not know, and every kind that is active
 * content (a page, a script, a vector picture), is `other`: offered for download only, never drawn or run.
 */
export const fileKindOf = (mime: string): FileKind => {
  const type = mime.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/u.test(type)) return 'image';
  if (/^video\/(?:mp4|webm|quicktime|ogg|x-m4v)$/u.test(type)) return 'video';
  if (/^audio\/[\w.+-]+$/u.test(type)) return 'audio';
  if (type === 'application/pdf') return 'pdf';
  if ((type.startsWith('text/') && type !== 'text/html') || type === 'application/json') return 'text';
  return 'other';
};

/** The type a loaded file is given for display: only a kind the app shows keeps its own, the rest is plain bytes. */
export const displayType = (mime: string): string => {
  const kind = fileKindOf(mime);
  if (kind === 'text') return 'text/plain';
  if (kind === 'other') return 'application/octet-stream';
  return mime.split(';', 1)[0]?.trim().toLowerCase() ?? 'application/octet-stream';
};

// One small bus: an upload that finished tells every watcher of the list to read it again. A plain set, not an EventTarget: an
// Event made by a page's own DOM is not one a module-level EventTarget accepts.
const listeners = new Set<() => void>();

/** A file was added to a chat on this device: lists and proofs read again. */
export const announceFilesChanged = (): void => {
  for (const listener of [...listeners]) listener();
};

/** Calls `listener` whenever a file was added on this device. Returns how to stop. */
export const onFilesChanged = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
