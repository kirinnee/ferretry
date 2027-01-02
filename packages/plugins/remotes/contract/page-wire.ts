import { z } from 'zod';
import { CHUNK_MAX_CHARS, type WorkerFrame, WorkerFrameSchema } from './process-channel.ts';

/**
 * THE PAGES LANE: a browser on a worker, under the owner's yes. Not the `processes` lane on purpose: that one opens the owner's own browser
 * profiles and knows nothing of a yes, so neither can be reached through the other.
 *
 * `open` NAMES NO PROFILE, NO PROXY, NO PATH, NO PROGRAM AND NO MODE: the worker writes the launch itself, in a folder it makes for this one
 * yes. A field more ends the link. What goes on after `opened` are the browser program's own lines, and that program decides what it does.
 */
const channel = z.number().int().min(1).max(0x7fffffff);

export const PageHostFrameSchema = z.discriminatedUnion('t', [
  z.strictObject({
    t: z.literal('open'),
    ch: channel,
    /** Names this one browser for ever; a worker never opens one id twice. */
    id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/u),
    /** The ferret whose yes it runs under. */
    ferret: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/u),
    view: z.strictObject({ width: z.number().int().min(100).max(8_192), height: z.number().int().min(100).max(8_192) }),
    /** Put before every page's name, so two browsers never have one of the same name. */
    prefix: z.string().regex(/^[a-z0-9-]{1,80}$/u),
  }),
  z.strictObject({ t: z.literal('data'), ch: channel, text: z.string().max(CHUNK_MAX_CHARS) }),
  /** So many characters of what that browser said have arrived: the worker sends little ahead of it, so nothing else on the link waits long. */
  z.strictObject({ t: z.literal('took'), ch: channel, chars: z.number().int().min(1).max(CHUNK_MAX_CHARS) }),
  z.strictObject({ t: z.literal('close'), ch: channel }),
]);
export type PageHostFrame = z.infer<typeof PageHostFrameSchema>;

/** As on the other lane. `opened`: a page there has answered. `refused`: nothing stands. */
export const PageWorkerFrameSchema = WorkerFrameSchema;
export type PageWorkerFrame = WorkerFrame;

/** How many such browsers one worker runs at once: one for each yes. */
export const MAX_PAGE_BROWSERS = 4;
/** How long the browser program may take until a page has answered. */
export const PAGE_OPENS_WITHIN_MS = 45_000;
