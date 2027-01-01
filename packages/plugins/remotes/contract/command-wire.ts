import { z } from 'zod';
import { FRAME_MAX_BYTES } from './process-channel.ts';
import { WORKER_NAME_MAX } from './wire.ts';
import { REACHES_MAX, WHY_MAX, YES_MAX_MINUTES } from './yes.ts';

/**
 * COMMANDS: what rides the `commands` lane of a worker link, and only on a worker that was STARTED with `--offer terminal`.
 *
 * It is a lane with frames of its own, never a kind of the `processes` channels: those frames are strict at both ends, so an
 * older end that met a new kind there would end the whole link, its browsers with it. A worker that did not offer commands is
 * never sent a byte on this lane.
 *
 * The daemon sends the command as the WORDS it was given (argv) and never as a line for a shell. THE WORKER HOLDS THE GRANT: it
 * makes one only from the owner's own signature (`yes.ts`), for one ferret, and counts its time by its own clocks. Which ferret a
 * command comes from, and that a helper belongs to it, is the daemon's word, asked there each time (the `worker-access` plugin).
 *
 * This file is read by this package's own two ends alone, so it is not part of the contract's index.
 */

const COMMAND_ARGV_MAX = 64;
const COMMAND_WORD_MAX_BYTES = 8 * 1024;
const COMMAND_TOTAL_MAX_BYTES = 64 * 1024;
const COMMAND_DIR_MAX = 1024;
/** The raw bytes of output one frame carries (base64 makes a third more of them; still far inside a frame). */
export const COMMAND_CHUNK_BYTES = 32 * 1024;
/** The most output one command may send back, both streams together. Past it the command runs on and the rest is counted. */
export const COMMAND_OUTPUT_MAX_BYTES = 4 * 1_048_576;
/** The most commands one worker runs at once. */
export const MAX_COMMANDS = 8;
/** The most live terminals beside them. */
export const MAX_TERMINALS = 8;
/** The raw bytes one frame carries into a terminal. */
export const TERMINAL_INPUT_MAX_BYTES = 16 * 1024;

const SENTENCE_MAX = 400;
/** Names one run, or one press of the owner's, for ever. */
const once = z.string().regex(/^[a-z0-9]{16,64}$/u);
/** A ferret's id. It is part of a mark in an environment, so nothing else may stand in it. */
const ferret = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u);
const proof = z.strictObject({
  clientDataJSON: z.string().min(1).max(5_462),
  authenticatorData: z.string().min(1).max(5_462),
  signature: z.string().min(1).max(1_366),
});
const channel = z.number().int().min(1).max(0x7fffffff);
const size = { cols: z.number().int().min(1).max(1_000), rows: z.number().int().min(1).max(1_000) };

/** Daemon to worker. */
export const CommandHostFrameSchema = z.discriminatedUnion('t', [
  /**
   * The first frame on every link: whose grants this daemon still counts as running. The worker drops every other one, so a grant that
   * was ended while the link was away is over there too, whatever anybody writes down afterwards.
   */
  z.strictObject({ t: z.literal('live'), ferrets: z.array(ferret).max(1_024) }),
  /** The owner pressed: the worker draws a number for this one press. */
  z.strictObject({ t: z.literal('number'), press: once }),
  /** The owner's yes for a ferret. A second one for the same ferret sets a new end, from now. */
  z.strictObject({
    t: z.literal('yes'),
    press: once,
    ferret,
    minutes: z.number().int().min(1).max(YES_MAX_MINUTES),
    why: z.string().max(WHY_MAX * 8),
    /** What the card said it allows. Sent only to a worker that says it can more than run commands; an older one knows no such field. Read loosely, so
     * that a list the worker does not know is a No with its sentence and not a broken link. */
    allows: z.array(z.string().max(16)).max(8).optional(),
    proof,
  }),
  /** The owner's new line of what this worker reaches. */
  z.strictObject({ t: z.literal('reaches'), press: once, next: z.string().max(REACHES_MAX), proof }),
  /** The grant is over: everything under it ends, what a finished command left running too. It needs no signature: it only takes away. */
  z.strictObject({ t: z.literal('over'), ferret }),
  z.strictObject({
    t: z.literal('run'),
    ch: channel,
    /** Names this one run for ever: a worker that has seen it never runs it again, over a new link either. */
    id: once,
    /** Whose grant it runs under. */
    ferret,
    argv: z.array(z.string()).min(1).max(COMMAND_ARGV_MAX),
    dir: z.string().min(1).max(COMMAND_DIR_MAX).optional(),
  }),
  /**
   * A live terminal: that user's own login shell, so no program is named here. Sent, as the two after it, only to a worker that says
   * `terminal`. What it prints comes as `out` on stream 1, and its end as a command's.
   */
  z.strictObject({
    t: z.literal('open'),
    ch: channel,
    id: once,
    ferret,
    ...size,
    dir: z.string().min(1).max(COMMAND_DIR_MAX).optional(),
  }),
  /** What is typed into it. */
  z.strictObject({
    t: z.literal('in'),
    ch: channel,
    b64: z.base64().max(Math.ceil(TERMINAL_INPUT_MAX_BYTES / 3) * 4),
  }),
  z.strictObject({ t: z.literal('size'), ch: channel, ...size }),
  /** Ends one command or terminal and what it started. */
  z.strictObject({ t: z.literal('stop'), ch: channel }),
]);
export type CommandHostFrame = z.infer<typeof CommandHostFrameSchema>;

/** Worker to daemon. `refused` means nothing ran. `ended` follows every `started`, once, unless the link goes first. */
export const CommandWorkerFrameSchema = z.discriminatedUnion('t', [
  /** The number, and what the worker says of itself now: the card of this press shows these and no older ones. */
  z.strictObject({
    t: z.literal('number'),
    press: once,
    number: once,
    name: z.string().min(1).max(WORKER_NAME_MAX),
    user: z.string().min(1).max(WORKER_NAME_MAX),
    reaches: z.string().max(REACHES_MAX),
  }),
  /** The yes held. `leftMs`: how long the grant lasts from now on. */
  z.strictObject({ t: z.literal('granted'), press: once, leftMs: z.number().int().min(0) }),
  /** The new line is kept. */
  z.strictObject({ t: z.literal('kept'), press: once }),
  z.strictObject({ t: z.literal('denied'), press: once, sentence: z.string().min(1).max(SENTENCE_MAX) }),
  /** A grant ended there by itself: its time, or its key was taken away. */
  z.strictObject({ t: z.literal('over'), ferret }),
  z.strictObject({ t: z.literal('started'), ch: channel }),
  z.strictObject({ t: z.literal('refused'), ch: channel, sentence: z.string().min(1).max(SENTENCE_MAX) }),
  z.strictObject({
    t: z.literal('out'),
    ch: channel,
    fd: z.union([z.literal(1), z.literal(2)]),
    b64: z.base64().max(Math.ceil(COMMAND_CHUNK_BYTES / 3) * 4),
  }),
  z.strictObject({
    t: z.literal('ended'),
    ch: channel,
    /** `null`: a signal ended it, named by `signal`. */
    code: z.number().int().nullable(),
    signal: z
      .string()
      .regex(/^SIG[A-Z0-9]{1,12}$/u)
      .optional(),
    /** Bytes of output that were not sent. */
    dropped: z.number().int().min(0),
    /** What it started and still runs: `ours` ends with the grant, `theirs` is another user's, whom the worker may not signal. */
    left: z.enum(['ours', 'theirs']).optional(),
  }),
]);
export type CommandWorkerFrame = z.infer<typeof CommandWorkerFrameSchema>;

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** Why a command cannot be sent at all, in one sentence; both ends ask it, so neither trusts the other's count. */
export function commandWordsRefusal(argv: readonly string[], dir?: string): string | undefined {
  if (argv.length === 0 || argv[0] === '') return 'There is no command to run.';
  if (argv.length > COMMAND_ARGV_MAX) return `A command is at most ${COMMAND_ARGV_MAX} words.`;
  if ([...argv, dir ?? ''].some(word => word.includes('\0'))) return 'A command cannot hold a zero byte.';
  if (argv.some(word => bytes(word) > COMMAND_WORD_MAX_BYTES))
    return `One word of a command is at most ${COMMAND_WORD_MAX_BYTES / 1024} KiB.`;
  if (dir !== undefined && (dir === '' || dir.length > COMMAND_DIR_MAX)) return 'The folder name is empty or too long.';
  // Measured as it travels: signs that JSON writes as six letters must not make a frame the link would refuse.
  const sent = bytes(JSON.stringify(argv));
  if (argv.reduce((sum, word) => sum + bytes(word), 0) > COMMAND_TOTAL_MAX_BYTES || sent > FRAME_MAX_BYTES / 2)
    return `A command is at most ${COMMAND_TOTAL_MAX_BYTES / 1024} KiB in all. Put long text into a file on that computer.`;
  return undefined;
}
