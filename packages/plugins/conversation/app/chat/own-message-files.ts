/**
 * The files named under the reader's OWN message, read out of its text.
 *
 * A short message is typed or pasted, never handed over as a turn file, so the daemon's delivered
 * copy of every attachment is named in the text as a list under the words (`parseMessageAttachments`
 * owns the written shape and stays strict). The row reads that list so a picture in a message is a
 * picture, not a path.
 *
 * WHOSE FILE decides what is drawn, and nothing else is trusted:
 *  - with a send record, the folder of each file is one of the ids the send names (`record.attachmentIds`);
 *  - without one, only a path ending `…/sessions/<THIS ferret's id>/attachments/<id>/<name>` is this ferret's;
 *  - the same ending under ANOTHER session's id (a copied or moved chat) keeps its name as a quiet chip, never a fetch;
 *  - any other path leaves the text whole, as the person wrote it.
 */

import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';

/** One file of the message: fetchable when it has an `attachmentId`, a named chip otherwise. */
export interface OwnMessageFile {
  readonly filename: string;
  readonly mime: string;
  readonly attachmentId?: string;
}

export interface OwnMessageFiles {
  /** The person's words, without the list. */
  readonly message: string;
  readonly attachments: readonly OwnMessageFile[];
}

const SEP = '[\\\\/]';
const LIST_ALONE = /^\s*Attached files — open them from these paths:\n/u;
const STORED_TAIL = new RegExp(
  `${SEP}sessions${SEP}([^\\\\/]+)${SEP}attachments${SEP}([^\\\\/]+)${SEP}([^\\\\/]+)$`,
  'u',
);

/**
 * The words and files of an own message, or `null` when it names none that are ours to draw
 * (the text then stays text, whole).
 */
export function readOwnMessageFiles(
  text: string,
  whose: { readonly ferretId?: string | undefined; readonly attachmentIds?: readonly string[] | undefined },
): OwnMessageFiles | null {
  // A message that is only a picture has no words, so the list is the whole text; a log may trim the blank lines before it.
  const whole = LIST_ALONE.test(text) ? `\n\n${text.trimStart()}` : text;
  const { message, files } = parseMessageAttachments(whole);
  if (files.length === 0) return null;
  const attachments: OwnMessageFile[] = [];
  for (const { path, mime } of files) {
    const [filename = path, folder] = path.split(/[\\/]/u).toReversed();
    if (whose.attachmentIds !== undefined) {
      const attachmentId = whose.attachmentIds.find(id => id === folder);
      if (attachmentId === undefined) return null;
      attachments.push({ filename, mime, attachmentId });
      continue;
    }
    const tail = STORED_TAIL.exec(path);
    if (tail === null || whose.ferretId === undefined) return null;
    if (tail[1] === whose.ferretId) attachments.push({ filename, mime, attachmentId: tail[2] as string });
    else attachments.push({ filename, mime });
  }
  return { message, attachments };
}

/** Does this message show a picture of its own, so the log's own copy of the picture must not stand beside it? */
export const showsStoredPicture = (files: OwnMessageFiles): boolean =>
  files.attachments.some(file => file.attachmentId !== undefined && file.mime.startsWith('image/'));
