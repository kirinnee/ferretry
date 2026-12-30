/**
 * The files named under the reader's OWN message, read out of its text.
 *
 * A short message is typed or pasted, never handed over as a turn file, so the daemon's delivered
 * copy of every attachment is named in the text as a list under the words (`parseMessageAttachments`
 * owns the written shape and stays strict). The row reads that list so a picture in a message is a
 * picture, not a path.
 *
 * WHOSE FILE decides what is drawn, and nothing else is trusted:
 *  - with a send record that names ids, the folder of each file is one of those ids (`record.attachmentIds`);
 *  - without one, or with a record that names none, only a path ending `…/sessions/<THIS ferret's id>/attachments/<id>/<name>` is this ferret's;
 *  - the same ending under ANOTHER session's id (a copied or moved chat) keeps its name as a quiet chip, never a fetch;
 *  - any other path leaves the text whole, as the person wrote it.
 */

import { canEditOwnWords, ownWordsOf, readOwnerReply, withOwnWords } from '@ferretry/core-asks/contract/v2';
import { parseMessageAttachments } from '@ferretry/core-mailbox/contract';

/** One file of the message: fetchable when it has an `attachmentId`, a named chip otherwise. */
interface OwnMessageFile {
  readonly filename: string;
  readonly mime: string;
  readonly attachmentId?: string;
}

export interface OwnMessageFiles {
  /** The person's words, without the list. */
  readonly message: string;
  readonly attachments: readonly OwnMessageFile[];
  /** The list in the written form (words + list = the text, but a list standing alone always has its two line ends in front), so an edit of the words can put it back. Empty when the files come from the outbox. */
  readonly list: string;
}

/** A file this device uploaded for a message that has not reached the machine yet: its id and what it is called. */
export interface UploadedFile {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
}

const SEP = '[\\\\/]';
const LIST_ALONE = /^\s*Attached files — open them from these paths:\n/u;
const STORED_TAIL = new RegExp(
  `${SEP}sessions${SEP}([^\\\\/]+)${SEP}attachments${SEP}(?:large${SEP})?([^\\\\/]+)${SEP}([^\\\\/]+)$`,
  'u',
);

/**
 * The words and files of an own message, or `null` when it names none that are ours to draw
 * (the text then stays text, whole).
 */
export function readOwnMessageFiles(
  text: string,
  whose: {
    readonly ferretId?: string | undefined;
    readonly attachmentIds?: readonly string[] | undefined;
    /** Files this device holds the ids of, for a message whose text does not name them yet (the first moment). */
    readonly uploaded?: readonly UploadedFile[] | undefined;
  },
): OwnMessageFiles | null {
  return readListed(text, whose) ?? fromUploaded(text, whose.uploaded);
}

/** The first moment: the words are the whole text and the files come from the ids this device has. */
const fromUploaded = (text: string, uploaded: readonly UploadedFile[] | undefined): OwnMessageFiles | null =>
  uploaded === undefined || uploaded.length === 0
    ? null
    : {
        message: text,
        list: '',
        attachments: uploaded.map(file => ({ filename: file.filename, mime: file.mime, attachmentId: file.id })),
      };

const readListed = (
  text: string,
  whose: { readonly ferretId?: string | undefined; readonly attachmentIds?: readonly string[] | undefined },
): OwnMessageFiles | null => {
  // A message that is only a picture has no words, so the list is the whole text; a log may trim the blank lines before it.
  const alone = LIST_ALONE.test(text);
  const whole = alone ? `\n\n${text.trimStart()}` : text;
  const { message, files } = parseMessageAttachments(whole);
  if (files.length === 0) return null;
  const attachments: OwnMessageFile[] = [];
  for (const { path, mime } of files) {
    const [filename = path, folder] = path.split(/[\\/]/u).toReversed();
    if (whose.attachmentIds !== undefined && whose.attachmentIds.length > 0) {
      const attachmentId = whose.attachmentIds.find(id => id === folder);
      if (attachmentId !== undefined) {
        attachments.push({ filename, mime, attachmentId });
        continue;
      }
      // A path the record does not name: a file only NAMED by a token in the words, which the send handed over beside the attached
      // ones. It is drawn when it is this ferret's own stored file, and the words stay whole otherwise.
      const own = STORED_TAIL.exec(path);
      if (own === null || own[1] !== whose.ferretId) return null;
      attachments.push({ filename, mime, attachmentId: own[2] as string });
      continue;
    }
    const tail = STORED_TAIL.exec(path);
    if (tail === null || whose.ferretId === undefined) return null;
    if (tail[1] === whose.ferretId) attachments.push({ filename, mime, attachmentId: tail[2] as string });
    else attachments.push({ filename, mime });
  }
  // A list that stands alone is handed back in the written form, with the two line ends in front (what the machine's own text
  // had before it trimmed an edit): words typed in front of it later never glue to "Attached files".
  return { message, attachments, list: alone ? whole : text.slice(message.length) };
};

/** Does this message show a picture of its own, so the log's own copy of the picture must not stand beside it? */
export const showsStoredPicture = (files: OwnMessageFiles): boolean =>
  files.attachments.some(file => file.attachmentId !== undefined && file.mime.startsWith('image/'));

/** Edit of a message that waits: the words its box opens with, and the whole text again with other words in it. */
export interface MessageEdit {
  readonly words: string;
  readonly saved: (words: string) => string;
}

/**
 * The item a message is about and the list of its files are the program's, so they are not in the box and stand as they were. `files`: as
 * {@link readOwnMessageFiles} read them. `undefined`: more than one message in one, whose words no single box can hold; it has no Edit.
 */
export const editOf = (text: string, files: OwnMessageFiles | null): MessageEdit | undefined => {
  const message = files === null ? text : files.message;
  if (!canEditOwnWords(message)) return undefined;
  // About no item: every line of it is the person's, also one that only looks like the list of files.
  if (readOwnerReply(message) === undefined) return { words: message, saved: words => `${words}${files?.list ?? ''}` };
  return {
    words: ownWordsOf(message),
    // It can be edited, so there is a text for every edit; the message itself is the one that loses nothing.
    saved: words => `${withOwnWords(message, words) ?? message}${files?.list ?? ''}`,
  };
};
