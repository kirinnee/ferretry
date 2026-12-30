import { z } from 'zod';
import {
  fileOfGuestInstruction,
  guestFileInstruction,
  isGuestMessage,
  sendIdOfQueuedName,
} from '@ferretry/core-ferrets/contract';
import { QueueAuthorSchema } from '@ferretry/core-mailbox/contract';
import { withoutCarriedNotes } from './carried-note.ts';

/**
 * How the daemon hands an agent a message through a FILE, and how the app reads that hand-off back.
 *
 * WHY A FILE. A long, multi-line or attached message typed into a terminal composer gets mangled —
 * quoting, paste handling and line breaks each turn one message into several — so the daemon writes the
 * message to a document in the session's own directory and types one short line that points at it. The
 * agent's transcript therefore records THAT line as what "the user" said, and an app that showed it
 * verbatim drew a bubble reading "Read the file …/turn-008.md now, then carefully follow every
 * instruction inside it" where the person's own words belong — which reads exactly like an injected
 * instruction.
 *
 * ONE OWNER FOR BOTH ENDS, for the reason `agent-messages.ts` gives: the daemon writes these sentences
 * and the app recognises them, the two live in packages that may not import one another, and a pointer
 * the daemon rewords while the app still matches the old wording would silently put the raw instruction
 * back in the person's bubble. So every sentence and document shape is written once, here, beside the
 * parser that reads it.
 *
 * THE PARSERS DEGRADE ONE WAY. A pointer is recognised only as the WHOLE message, so a person who quotes
 * one inside their own sentence keeps their sentence; and a document whose attachment list does not have
 * exactly the shape written below is returned as text rather than half-stripped.
 */

/** What follows the path in a turn pointer. */
const TURN_POINTER_TAIL =
  ' now, then carefully follow every instruction inside it. This is your complete task for this turn.';
const TURN_POINTER_HEAD = 'Read the file ';

/** What surrounds the path in a queued-message pointer, typed into a BUSY pane. */
const QUEUED_POINTER_HEAD = 'Read the queued message file at ';
const QUEUED_POINTER_TAIL = ' completely now, then follow every instruction inside it.';

/** What is typed into a ready pane so the agent picks up the turn written to `turnFile`; a guest's `message` has a sentence of its own. */
export function turnFileInstruction(turnFile: string, message?: string): string {
  if (message !== undefined && isGuestMessage(message)) return guestFileInstruction(turnFile);
  return `${TURN_POINTER_HEAD}${turnFile}${TURN_POINTER_TAIL}`;
}

/** What is typed into a BUSY pane when the message was too long to type and went to `payloadFile`; a guest's `message` as above. */
export function queuedMessageInstruction(payloadFile: string, message?: string): string {
  if (message !== undefined && isGuestMessage(message)) return guestFileInstruction(payloadFile);
  return `${QUEUED_POINTER_HEAD}${payloadFile}${QUEUED_POINTER_TAIL}`;
}

/**
 * The name of one hand-off document inside a session: `turn-008` for a turn, `queued-<send id>` for a
 * message queued behind a busy turn. It is the document's own file stem, and the whole of what the
 * read route accepts — a closed grammar, so no caller can name a path.
 */
export const HandoffNameSchema = z
  .string()
  .regex(/^(?:turn-\d{1,9}|queued-[\w-]{1,128})$/u, 'not a hand-off document name');
export type HandoffName = z.infer<typeof HandoffNameSchema>;

/** A pointer read back out of a transcript. */
export type HandoffPointer =
  | { readonly kind: 'turn'; readonly name: HandoffName; readonly turn: number; readonly path: string }
  | { readonly kind: 'queued'; readonly name: HandoffName; readonly sendId: string; readonly path: string };

const SEP = '[\\\\/]';
const TURN_FILE = new RegExp(`${SEP}turns${SEP}(turn-(\\d{1,9}))\\.md$`, 'u');
const QUEUED_FILE = new RegExp(`${SEP}channel${SEP}(queued-([\\w-]{1,128}))\\.md$`, 'u');

/** The path between a fixed head and tail, when `text` is exactly that sentence. */
const between = (text: string, head: string, tail: string): string | null =>
  text.startsWith(head) && text.endsWith(tail) && text.length > head.length + tail.length
    ? text.slice(head.length, text.length - tail.length)
    : null;

/**
 * The hand-off a user record IS, or `null` when it is anything else.
 *
 * The path is home-, user- and platform-agnostic: only its `…/turns/turn-NNN.md` or
 * `…/channel/queued-<id>.md` tail is read, because the state home is relocatable. The fixed sentence
 * around it, matched whole, is what keeps a person's prose from ever matching.
 */
export function parseHandoffPointer(text: string): HandoffPointer | null {
  const trimmed = text.trim();
  const guestPath = fileOfGuestInstruction(trimmed) ?? null;
  const turnPath = guestPath ?? between(trimmed, TURN_POINTER_HEAD, TURN_POINTER_TAIL);
  const turn = turnPath === null ? null : TURN_FILE.exec(turnPath);
  if (turnPath !== null && turn !== null)
    return { kind: 'turn', name: turn[1] as string, turn: Number(turn[2]), path: turnPath };
  const queuedPath = guestPath ?? between(trimmed, QUEUED_POINTER_HEAD, QUEUED_POINTER_TAIL);
  const queued = queuedPath === null ? null : QUEUED_FILE.exec(queuedPath);
  if (queuedPath !== null && queued !== null)
    return {
      kind: 'queued',
      name: queued[1] as string,
      sendId: sendIdOfQueuedName(queued[2] as string),
      path: queuedPath,
    };
  return null;
}

/** How the turn-one document opens, above the task it assigns. */
const ASSIGNED_TASK_HEADING = '# Assigned task\n\n';

/** The turn-one document an agent reads. */
export function assignedTaskDocument(prompt: string): string {
  return `${ASSIGNED_TASK_HEADING}${prompt}\n`;
}

/** One file as the agent is told about it: the path of its delivered copy and its type. */
export interface DeliveredAttachment {
  readonly path: string;
  readonly mime: string;
  /** A large file lies once under its first name; this is the name THIS message called it by, when that is another. Said on its line. */
  readonly named?: string;
}

/** The line that introduces the delivered files, after a blank line below the person's message. */
const ATTACHED_FILES = '\n\nAttached files — open them from these paths:\n';
const ATTACHED_LINE = /^- (.+) \(([^()\s]+)\)(?: — .+)?$/u;

/** Said beside the path of a file the agent cannot look at directly (a hint, never a gate: every kind is delivered). */
export const CANNOT_LOOK_DIRECTLY = 'You cannot look at this kind directly. Use a program on this computer to read it.';

/**
 * Kinds that are SURELY not readable by the agent's own file reading: sound, video, archives, office files and programs.
 * Only these are told "you cannot look at this kind directly". A kind nobody knows (a browser says nothing for .rs, .log or
 * .yaml: application/octet-stream), JSON, source code and the rest say nothing: the sentence would be untrue for most of them.
 */
const SURELY_UNREADABLE =
  /^(?:audio|video)\/|^application\/(?:zip|gzip|x-gzip|x-tar|x-bzip2|x-xz|zstd|x-zstd|x-7z-compressed|vnd\.rar|x-rar-compressed|java-archive|vnd\.android\.package-archive|x-msdownload|x-msi|x-executable|x-mach-binary|x-sharedlib|x-apple-diskimage|x-debian-package|x-rpm|wasm|msword|vnd\.ms-(?:excel|powerpoint)|vnd\.openxmlformats-officedocument\.|vnd\.oasis\.opendocument\.)/u;

/** A kind as it is written for the agent: `word/word` alone. What the sender said beyond that shape is never repeated. */
const PLAIN_KIND = /^[a-z0-9][a-z0-9.+-]{0,99}\/[a-z0-9][a-z0-9.+-]{0,99}$/iu;
const writtenKind = (mime: string): string => {
  const kind = (mime.split(';')[0] ?? '').trim();
  return PLAIN_KIND.test(kind) ? kind : 'application/octet-stream';
};

/** Whether the kind is surely unreadable by the agent's own file reading (a hint, never a gate: every kind is delivered). */
export function cannotLookDirectly(mime: string): boolean {
  return SURELY_UNREADABLE.test(mime.toLowerCase());
}

/**
 * THE SECTION A START APPENDS to its opening message when it carries files (`start -f`, the New ferret page's box): a heading of
 * Ferretry's, one sentence, and a line per file. It is Ferretry's words, never the person's, so every reader of a first message
 * (the title, the chat's first bubble, the hand-off the app is shown) takes it off by the shape written here. Written here, beside
 * its parser, as the attachment list above is.
 */
export const OPENING_ATTACHMENTS_HEADING = '## Attachments';
export const OPENING_ATTACHMENTS_LEAD_HEAD = 'This assignment came with ';
export const OPENING_ATTACHMENTS_LEAD_TAIL = ', stored beside this document. Open them by path.';

/** One file of that section: its stored name, kind, size and the absolute path of its copy. */
export interface OpeningFile {
  readonly filename: string;
  readonly mime: string;
  readonly bytes: number;
  readonly file: string;
}

/** The line that names one file in the section (what {@link parseOpeningAttachments} reads back). */
export const openingFileLine = (file: OpeningFile): string =>
  `- \`${file.filename}\` — ${writtenKind(file.mime)}, ${file.bytes} bytes — ${file.file}`;
const OPENING_FILE_LINE = /^- `(.+?)` — ([^,\s]+), (\d+) bytes — (.+)$/u;
/** What a file's extracted text or a refusal to extract it adds under its line: indented, never a file of its own. */
const OPENING_SUB_LINE = /^ {2}- /u;

/**
 * A start's opening message split into the person's words and the files its attachment section names, or `undefined` when the text has
 * no such section at its end. Only a section whose every line has the written shape is taken off.
 */
export function parseOpeningAttachments(
  text: string,
): { readonly message: string; readonly files: readonly DeliveredAttachment[] } | undefined {
  const lead = `\n${OPENING_ATTACHMENTS_HEADING}\n\n${OPENING_ATTACHMENTS_LEAD_HEAD}`;
  for (let at = text.lastIndexOf(lead); at >= 0; at = text.lastIndexOf(lead, at - 1)) {
    const rest = text
      .slice(at + lead.length)
      .replace(/\n+$/u, '')
      .split('\n');
    const sentence = rest[0] ?? '';
    if (/^(?:one file|\d+ files)/u.test(sentence) && sentence.endsWith(OPENING_ATTACHMENTS_LEAD_TAIL)) {
      const files: DeliveredAttachment[] = [];
      let readable = rest[1] === '';
      for (const line of rest.slice(2)) {
        const match = OPENING_FILE_LINE.exec(line);
        if (match !== null) files.push({ path: match[4] as string, mime: match[2] as string });
        else if (!OPENING_SUB_LINE.test(line)) readable = false;
      }
      if (readable && files.length > 0) return { message: text.slice(0, at).trimEnd(), files };
    }
    if (at === 0) break;
  }
  return undefined;
}

/** The person's message, followed by the files the agent should open. */
export function messageWithAttachments(message: string, files: readonly DeliveredAttachment[]): string {
  if (files.length === 0) return message;
  const lines = files.map(
    file =>
      `- ${file.path} (${writtenKind(file.mime)})${file.named === undefined ? '' : ` — In this message it is ${file.named}`}${cannotLookDirectly(writtenKind(file.mime)) ? ` — ${CANNOT_LOOK_DIRECTLY}` : ''}`,
  );
  return `${message}${ATTACHED_FILES}${lines.join('\n')}`;
}

/**
 * Splits a delivered message into the person's words and the files named under it.
 *
 * Only a list in the LAST position, every line of which has the written shape, is taken off; anything
 * else leaves the text whole and names no files.
 */
export function parseMessageAttachments(delivered: string): {
  readonly message: string;
  readonly files: readonly DeliveredAttachment[];
} {
  const text = withoutCarriedNotes(delivered);
  const at = text.lastIndexOf(ATTACHED_FILES);
  if (at === -1) return parseOpeningAttachments(text) ?? { message: text, files: [] };
  const lines = text
    .slice(at + ATTACHED_FILES.length)
    .replace(/\n+$/u, '')
    .split('\n');
  const files: DeliveredAttachment[] = [];
  for (const line of lines) {
    const match = ATTACHED_LINE.exec(line);
    if (match === null) return { message: text, files: [] };
    files.push({ path: match[1] as string, mime: match[2] as string });
  }
  return { message: text.slice(0, at), files };
}

/**
 * The person's message, read back out of a hand-off document.
 *
 * `reminder` is the trailing protocol note a revived turn carries (the daemon's own setting), taken off
 * when the document ends with it. The turn-one heading and the attachment list are taken off by their
 * written shapes above.
 */
export function readHandoffDocument(
  document: string,
  reminder?: string,
): { readonly message: string; readonly files: readonly DeliveredAttachment[] } {
  let body = document.replace(/\n$/u, '');
  const note = reminder?.trim();
  if (note !== undefined && note !== '' && body.endsWith(`\n\n${note}`))
    body = body.slice(0, body.length - note.length - 2);
  if (body.startsWith(ASSIGNED_TASK_HEADING)) body = body.slice(ASSIGNED_TASK_HEADING.length);
  return parseMessageAttachments(body);
}

/** One attached file of a hand-off, as the app is shown it. */
export const HandoffAttachmentSchema = z.strictObject({
  /** Present only when the file is one of THIS session's stored attachments, and so can be fetched. */
  attachmentId: z.string().min(1).optional(),
  filename: z.string().min(1),
  mime: z.string().min(1),
});
export type HandoffAttachment = z.infer<typeof HandoffAttachmentSchema>;

/** `GET /v1/sessions/:sessionId/handoffs/:name` — what the person actually sent in that hand-off. */
export const HandoffDocumentSchema = z.strictObject({
  name: HandoffNameSchema,
  message: z.string(),
  attachments: z.array(HandoffAttachmentSchema),
  /**
   * Who the turn is from, when Ferretry wrote it — a Warden resume, a restart's notice — so the app shows a
   * sender chip rather than drawing Ferretry's words as the owner's. Never text in the message.
   */
  by: QueueAuthorSchema.optional(),
});
export type HandoffDocument = z.infer<typeof HandoffDocumentSchema>;

/**
 * The name a delivered attachment is written under: the uploaded file's own base name, reduced to characters
 * that need no quoting in a prompt, never one of the store's reserved entry names, and short enough for any
 * filesystem's name limit (the stem is cut, the extension kept: a harness decides what a file IS from its
 * extension).
 *
 * ONE OWNER FOR BOTH ENDS: the daemon writes the copy under this name, and the app writes `%attachment:<name>`
 * (docs/reference-standard.md) so the agent that was handed `…/<id>/<name>` can tell which file a token means.
 */
const MAX_DELIVERED_NAME = 120;
export function deliveredFilename(filename: string): string {
  const bare = (filename.replaceAll('\\', '/').replace(/\/+$/u, '').split('/').pop() ?? '')
    .replace(/[^\w.-]+/gu, '-')
    .replace(/^[-.]+/u, '');
  if (bare === '' || bare === 'original' || bare === 'manifest.json') return `attachment-${bare || 'file'}`;
  if (bare.length <= MAX_DELIVERED_NAME) return bare;
  const dot = bare.lastIndexOf('.');
  const extension = dot > 0 && bare.length - dot <= 16 ? bare.slice(dot) : '';
  return `${bare.slice(0, MAX_DELIVERED_NAME - extension.length)}${extension}`;
}

/** What a stored file is known by for a short token: its id and the name the person called it. */
export interface StoredFileName {
  readonly id: string;
  readonly filename: string;
}

/**
 * THE ONE RULE FOR READING `%attachment:<digits>/<name>`, for the app (which proves a token) and the send (which hands a file named
 * only by a token over): `att_` may stand or not, at least 8 hex digits, and the digits are the START of the id (after `att_`)
 * of exactly ONE file of THIS ferret whose delivered name is `name`. None, or two, prove nothing: the token stays as written.
 * The app writes the first 10 digits; a ferret that writes the whole folder name fits the same rule.
 */
export function fileOfToken<File extends StoredFileName>(
  list: readonly File[],
  digits: string,
  name: string,
): File | undefined {
  const start = digits.replace(/^att_/iu, '').toLowerCase();
  if (!/^[0-9a-f]{8,64}$/u.test(start)) return undefined;
  // A whole id is the content: it proves the file whatever name the token carries (the name is what is SHOWN: a message may call the
  // same content by another number than the store's first name). A short start of an id also needs the name, taken without a number's prefix.
  const whole = start.length === 64;
  const plain = withoutNumberPrefix(name);
  const fits = list.filter(
    file =>
      file.id.replace(/^att_/u, '').toLowerCase().startsWith(start) &&
      (whole || withoutNumberPrefix(deliveredFilename(file.filename)) === plain),
  );
  return fits.length === 1 ? fits[0] : undefined;
}

/** The number a message's file name carries is `picture-2-` / `file-3-` before the name the person's file came with. */
const NUMBER_PREFIX = /^(?:picture|file)-[1-9]\d{0,2}-(?=.)/u;

/** A stored name without its number's prefix: the name a person knows the file by (`picture-2-shot.png` is `shot.png`). */
export function withoutNumberPrefix(name: string): string {
  return name.replace(NUMBER_PREFIX, '');
}
