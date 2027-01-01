import { z } from 'zod';

/**
 * CHANNELS: what rides a worker link after the welcome. A channel is one process the daemon asked the worker machine to
 * run (today: one remote browser), carried as two streams of text, so the daemon drives it exactly as it drives a child it
 * started itself. Frames are length-prefixed JSON over the link's bus bytes; the daemon numbers the channels.
 *
 * On THESE channels the daemon never sends a path, a command or an environment (commands have a lane and a rule of their own,
 * `command-wire.ts`): a channel names a KIND the worker offered in its hello, and
 * the worker's own program for that kind decides what to run. `launch` is the one opaque text that kind's program reads.
 */

/** What a channel can run. A name here is a name in {@link REMOTE_CAPABILITIES} the worker offered in its hello. */
export const CHANNEL_KINDS = ['browser'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** One text chunk of a channel's stream: bounded, so no frame is large and no line has to fit in one. */
export const CHUNK_MAX_CHARS = 32 * 1024;
/** The most a `launch` text may be (a proxy's sign-in rides it, so it is one small document). */
export const LAUNCH_MAX_CHARS = 16 * 1024;
const SENTENCE_MAX = 400;
/** The largest frame either end accepts: a chunk of 6-byte JSON escapes plus its envelope. Anything bigger ends the link. */
export const FRAME_MAX_BYTES = 6 * CHUNK_MAX_CHARS + 1_024;
/** The most channels one worker link carries at once (a browser per identity). */
export const MAX_CHANNELS = 8;

const channel = z.number().int().min(1).max(0x7fffffff);

/** Daemon → worker. */
export const HostFrameSchema = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('open'),
    ch: channel,
    kind: z.enum(CHANNEL_KINDS),
    launch: z.string().max(LAUNCH_MAX_CHARS),
  }),
  z.strictObject({ t: z.literal('data'), ch: channel, text: z.string().max(CHUNK_MAX_CHARS) }),
  z.strictObject({ t: z.literal('close'), ch: channel }),
]);
export type HostFrame = z.infer<typeof HostFrameSchema>;

/** Worker → daemon. `ended` carries the exit code (`null`: stopped by a signal) and, when there is one, why. */
export const WorkerFrameSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('opened'), ch: channel }),
  z.strictObject({ t: z.literal('refused'), ch: channel, sentence: z.string().max(SENTENCE_MAX) }),
  z.strictObject({ t: z.literal('data'), ch: channel, text: z.string().max(CHUNK_MAX_CHARS) }),
  z.strictObject({
    t: z.literal('ended'),
    ch: channel,
    code: z.number().int().nullable(),
    sentence: z.string().max(SENTENCE_MAX).optional(),
  }),
]);
export type WorkerFrame = z.infer<typeof WorkerFrameSchema>;

/** Text of any length as chunks no longer than {@link CHUNK_MAX_CHARS}. */
export function* chunksOf(text: string): Generator<string> {
  for (let at = 0; at < text.length; at += CHUNK_MAX_CHARS) yield text.slice(at, at + CHUNK_MAX_CHARS);
}
