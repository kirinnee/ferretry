/**
 * Files of any size: the upload door's wire, its numbers and the two state files it adds.
 *
 * An upload is four small requests (begin, piece, finish, cancel) and a fifth that says how far it is. A piece is
 * {@link UPLOAD_PIECE_BYTES} of the file. Up to {@link SMALL_FILE_BYTES} the finished file is stored exactly as before
 * (the same two places and the same manifest); above it the file lies once, in the ferret's own folder at
 * `attachments/large/<id>/<name>`, and a note in Conversation's own state says what was sent.
 */
import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { AttachmentViewSchema } from './wire-media.ts';

/** A piece of a file: neither side ever holds more of it than this (the app cuts with `File.slice`). */
export const UPLOAD_PIECE_BYTES = 1024 * 1024;
/** Up to this many bytes a file is stored exactly as it always was; one byte more and it is a large file. */
export const SMALL_FILE_BYTES = 32 * 1024 * 1024;
/** The most one range read answers (the media route's chunk, `MEDIA_CHUNK_BYTES`). */
export const READ_RANGE_BYTES = 4 * 1024 * 1024;
/** The folder of a ferret's `attachments/` where files above {@link SMALL_FILE_BYTES} lie: nothing else ever does. */
export const LARGE_FOLDER = 'large';
/** Where unfinished uploads wait (beside, never inside, `large`). */
export const UPLOAD_PARTS_FOLDER = '.uploads';
/** An upload with no piece for this long is removed. */
export const UPLOAD_IDLE_MS = 24 * 60 * 60 * 1000;
/** The disk keeps this much free: no upload may take the last of it. */
export const KEEP_FREE_BYTES = 5_000_000_000;
/** At most this much file a second over the relay, all files of all devices together, up and down. */
export const RELAY_FILE_BYTES_PER_SECOND = 4_000_000;
/** The relay closes every connection of a computer above these (encoded, all devices together). */
export const RELAY_MINUTE_CEILING_BYTES = 512 * 1024 * 1024;
export const RELAY_DAY_CEILING_BYTES = 20 * 1024 ** 3;
/** Always left to the chats on a day: uploads and reads of files pause before the day's count comes this near the ceiling. */
export const RELAY_DAY_RESERVE_BYTES = 5 * 1024 ** 3;

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/u);
const UploadId = z.string().regex(/^up_[0-9a-f]{32}$/u);
export const UploadIdSchema = UploadId;

/** Begin: what the person chose. `first` is the SHA-256 of the first piece (the whole file when it is one piece): it is how a chosen-again file finds the upload it was. */
export const UploadBeginRequestSchema = z.strictObject({
  filename: z.string().trim().min(1).max(255),
  mime: z.string().trim().min(1).max(255).default('application/octet-stream'),
  size: z.number().int().positive(),
  first: Sha256,
  /** The file's `lastModified` (ms): only name + size + first piece + this finds an earlier upload; anything else is a new one. */
  modified: z.number().int().nonnegative(),
});
export type UploadBeginRequest = z.infer<typeof UploadBeginRequestSchema>;

export const UploadPieceRequestSchema = z.strictObject({
  offset: z.number().int().nonnegative(),
  base64: z.string().min(1),
});
export type UploadPieceRequest = z.infer<typeof UploadPieceRequestSchema>;

/**
 * What the daemon answers to begin, a piece and "how far": where the upload stands and when the next piece may come.
 * `waitMs` is the daemon's pace for ALL files of ALL devices together (0 over a connection that is not the relay);
 * `pausedUntil` is set when the day's relay count is near its ceiling: the upload pauses and goes on by itself then.
 */
export const UploadProgressSchema = z.strictObject({
  uploadId: UploadId,
  /**
   * `receiving`: pieces are wanted from `next`. `reading`: after a restart the daemon reads what is there to go on with its
   * hash; no piece is taken yet, ask again. `checking`: all bytes are here and the daemon checks the file on the disk; ask
   * again. `done`: stored (`attachment`). `failed`: it was not kept, and `failure` says why and what to do.
   */
  state: z.enum(['receiving', 'reading', 'checking', 'done', 'failed']),
  attachment: AttachmentViewSchema.optional(),
  failure: z.string().optional(),
  size: z.number().int().positive(),
  /** The bytes the daemon holds in order; the next piece starts here. */
  next: z.number().int().nonnegative(),
  pieceBytes: z.literal(UPLOAD_PIECE_BYTES),
  waitMs: z.number().int().nonnegative(),
  pausedUntil: InstantSchema.optional(),
  /** One plain sentence about the state when there is one to say: why it waits, or what it will try again. */
  note: z.string().optional(),
  /** On begin: the room left on the computer, so the app can say "4.2 GB. 118 GB are free on this computer." for a big file. */
  freeBytes: z.number().int().nonnegative().optional(),
  /** On begin: this call came over the relay (or the daemon could not tell), so a big file can say so. */
  viaRelay: z.boolean().optional(),
});
export type UploadProgress = z.infer<typeof UploadProgressSchema>;

/** One file as the list shows it, newest first. `present` is false when the note stands and the file does not. */
export const StoredFileSchema = z.strictObject({
  id: z.string().min(1),
  filename: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().nonnegative(),
  createdAt: InstantSchema,
  large: z.boolean(),
  present: z.boolean(),
});
export type StoredFile = z.infer<typeof StoredFileSchema>;

export const StoredFilesSchema = z.strictObject({ files: z.array(StoredFileSchema) });

/** The note of a file above {@link SMALL_FILE_BYTES}: what was sent (the file itself lies in the ferret's own folder). */
export const LargeFileNoteSchema = z.strictObject({
  format: z.literal(1),
  id: z.string().regex(/^att_[0-9a-f]{64}$/u),
  filename: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().positive(),
  sha256: Sha256,
  createdAt: InstantSchema,
});
export type LargeFileNote = z.infer<typeof LargeFileNoteSchema>;

/** An upload that has begun and is not finished: it survives a restart of the daemon. */
export const UploadRecordSchema = z.strictObject({
  format: z.literal(1),
  uploadId: UploadId,
  filename: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().positive(),
  first: Sha256,
  /** The file's `lastModified`: it stands in the record, so a file changed further in is never taken for this one. */
  modified: z.number().int().nonnegative(),
  createdAt: InstantSchema,
  /** The daemon's clock (epoch ms) at the last piece, or at begin: the idle sweep reads it. */
  touchedMs: z.number().int().nonnegative(),
  /** `checking` goes on after a restart of the daemon (the check starts again); `failed` carries its sentence. */
  phase: z.enum(['receiving', 'checking', 'failed', 'done']),
  failure: z.string().optional(),
  /** The check met a fault that is not the file's (a disk full for a moment): the bytes are kept, this says why, and it tries again. */
  trouble: z.string().optional(),
  /** Written BEFORE the move onto the name: after a stop between the move and the note, the file at its place is the answer. */
  landed: z
    .string()
    .regex(/^att_[0-9a-f]{64}$/u)
    .optional(),
  /** Set once the file is stored: the id it was stored under. A repeated finish (a lost answer) answers it again. */
  done: z
    .string()
    .regex(/^att_[0-9a-f]{64}$/u)
    .optional(),
});
export type UploadRecord = z.infer<typeof UploadRecordSchema>;

/**
 * Two small files per ferret and file, named `<ferret>~<id>` like the manifests: `attachments/*.large.json` (the note of
 * a large file) and `attachments/*.upload.json` (an unfinished upload). Neither is ever a field of today's manifest, and
 * the update scripts never look at them.
 */
export const ATTACHMENT_LARGE_STATE = defineState({
  name: 'attachment-large',
  path: 'attachments/*.large.json',
  store: 'json',
  format: 1,
  schema: LargeFileNoteSchema,
  onDamaged: {
    narrower: 'a note that does not parse lists no file: the file stays where it is, and nothing is granted',
  },
});
export const ATTACHMENT_UPLOAD_STATE = defineState({
  name: 'attachment-upload',
  path: 'attachments/*.upload.json',
  store: 'json',
  format: 1,
  schema: UploadRecordSchema,
  onDamaged: { narrower: 'an upload record that does not parse is a upload that never began: the person sends again' },
});

/** The relay's day as files used it: `mark` is always AHEAD of the encoded bytes counted that UTC day (`day` is its start, epoch ms). */
export const RelayDaySchema = z.strictObject({
  format: z.literal(1),
  day: z.number().int().nonnegative(),
  mark: z.number().int().nonnegative(),
});
export const RELAY_DAY_STATE = defineState({
  name: 'relay-day',
  path: 'relay-day.json',
  store: 'json',
  format: 1,
  schema: RelayDaySchema,
  onDamaged: {
    narrower: 'a mark that does not parse counts the day as nearly full, so files wait and the chats are safe',
  },
});
