/**
 * Putting one file the reader chose onto the daemon that owns the ferret, so a send can name it.
 *
 * The route takes the bytes INLINE as base64 in a JSON body (`AttachmentUploadRequestSchema`): the
 * daemon's transport is JSON end to end, and the same request travels a relay unchanged. The answer
 * is the daemon's own `AttachmentView`, validated before anything trusts its id — an id is what the
 * send names, and an unvalidated one would be a send naming nothing.
 *
 * A refusal is surfaced through `attachmentErrorMessage`, which owns the copy and refuses to echo a
 * daemon path back into the page.
 */

import { type AttachmentView, AttachmentViewSchema } from '../../contract/index.ts';
import { DEVICE_WAIT_BYTES, normalizeAttachmentMime, ONE_REQUEST_BYTES } from './attachments.ts';
import { bytesToBase64 } from './bytes-base64.ts';
import { type ConversationCaller, DaemonCallError, type DaemonFerretScope } from './seam.ts';
import { assertClientDaemon } from './seam-attachments.ts';
import { type PieceFile, type UploadHooks, uploadInPieces } from './upload-pieces.ts';

export { bytesToBase64 };

/** The file as the route reads it: a name, a declared type, and the bytes (a chosen file also knows its size and how to cut a piece). */
export type UploadableFile = Pick<File, 'name' | 'type' | 'arrayBuffer'> &
  Partial<Pick<File, 'size' | 'lastModified' | 'slice'>>;

/** A file the pieces can send: it can be cut, so the page never holds it whole. */
const cuttable = (file: UploadableFile): file is UploadableFile & PieceFile =>
  typeof file.slice === 'function' && typeof file.size === 'number' && typeof file.lastModified === 'number';

/** `POST /v1/ferrets/:ferretId/attachments` on the daemon whose client this is. A refusal is the daemon's own. */
export const uploadAttachment = async (
  client: ConversationCaller,
  scope: DaemonFerretScope,
  file: UploadableFile,
  hooks?: UploadHooks,
): Promise<AttachmentView> => {
  assertClientDaemon(client, scope, 'attachment');
  // Up to 4 MiB one request (the daemon counts it over a relay); above it, in pieces at the daemon's pace, with progress, Cancel and
  // going on after a break. Up to 20 MiB the device may wait for a connection, so only 2 breaks before the file is put aside.
  if (cuttable(file) && file.size > ONE_REQUEST_BYTES)
    return await uploadInPieces(client, scope, file, file.size <= DEVICE_WAIT_BYTES ? { breaks: 2, ...hooks } : hooks);
  const body = {
    filename: file.name,
    mime: normalizeAttachmentMime(file.type) || 'application/octet-stream',
    base64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
  };
  const answer = await client.call('POST /v1/ferrets/:ferretId/attachments', {
    params: { ferretId: scope.ferretId },
    body,
  });
  const parsed = AttachmentViewSchema.safeParse(answer);
  if (!parsed.success) throw new DaemonCallError(502, '', 'the daemon answered the upload with no attachment');
  return parsed.data;
};
