/**
 * LOADING A STORED FILE WHOLE, in ranges, so a picture, a clip, a song or a document can be shown.
 *
 * Nothing streams: the bytes are fetched first, 4 MiB at a time, with the progress told as they come, and only then given to
 * the page (a clip is played from what was loaded). The daemon sets the pace over a relay: a piece it answers "slow down"
 * to is asked for again after the wait it names, and a day that is full says so in its own sentence and stops.
 *
 * A file above {@link ASK_ABOVE_BYTES} is not loaded until the person says so (the panel asks first).
 */

import { isTransientUploadFailure } from '../composer/attachments.ts';
import { type ConversationCaller, DaemonCallError } from '../composer/seam.ts';

/** The range one piece asks for; the daemon never answers more. */
export const READ_PIECE_BYTES = 4 * 1024 * 1024;
/** Above this size the panel asks before it loads the file. */
export const ASK_ABOVE_BYTES = 100_000_000;
/** How long a refused piece waits before it is asked for again when the daemon names no time. */
const SLOW_DOWN_MS = 1_500;
/** Slow answers IN A ROW before the load gives up (one that goes through starts the count again). */
const GIVE_UP_AFTER_SLOW_DOWNS = 60;
/** Breaks of the connection in a row on ONE piece before the load stops (and offers Try again, which goes on from what is loaded). */
const BREAKS_PER_PIECE = 5;
const BREAK_WAITS_MS: readonly number[] = [1_000, 3_000, 8_000, 15_000, 30_000];

export interface ReadHooks {
  /**
   * What is already loaded, in order, one Blob per piece (the browser may keep a Blob on its disk, so 2 GB do not stand in the page's
   * memory). The load goes on from the end of it and adds to it, so a Try again after a break loses nothing.
   */
  readonly parts?: Blob[];
  readonly signal?: AbortSignal;
  readonly progress?: (loaded: number, total: number) => void;
  readonly wait?: (milliseconds: number) => Promise<void>;
}

const sleep = async (milliseconds: number): Promise<void> => await new Promise(done => setTimeout(done, milliseconds));

const codeOf = (error: unknown): string | undefined =>
  error !== null && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : undefined;

/** The wait the daemon names in a "slow down" answer, kept to a sensible range; 1.5 s when it names none. */
const namedWait = (error: unknown): number => {
  const named = (error as { body?: { retryAfterMs?: unknown } }).body?.retryAfterMs;
  return typeof named === 'number' && Number.isFinite(named)
    ? Math.min(60_000, Math.max(50, Math.ceil(named)))
    : SLOW_DOWN_MS;
};

/** Every byte of one stored file, in order, as Blobs (one per piece). Adds to `hooks.parts` when it is given. */
export async function readStoredFile(
  client: ConversationCaller,
  ferretId: string,
  attachmentId: string,
  size: number,
  hooks: ReadHooks = {},
): Promise<readonly Blob[]> {
  const wait = hooks.wait ?? sleep;
  const parts: Blob[] = hooks.parts ?? [];
  let have = parts.reduce((sum, part) => sum + part.size, 0);
  let slowedInARow = 0;
  let breaks = 0;
  hooks.progress?.(have, size);
  while (have < size) {
    hooks.signal?.throwIfAborted();
    const last = Math.min(have + READ_PIECE_BYTES, size) - 1;
    let piece: unknown;
    try {
      piece = await client.call<unknown>('GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes', {
        headers: { range: `bytes=${have}-${last}` },
        params: { ferretId, attachmentId },
        ...(hooks.signal === undefined ? {} : { signal: hooks.signal }),
      });
    } catch (error) {
      if (hooks.signal?.aborted === true) throw error;
      // The daemon says the pace is full: the same piece again after the wait. A full day is its own sentence and ends here.
      if ((error as { status?: unknown }).status === 429 && codeOf(error) === 'pace') {
        slowedInARow += 1;
        if (slowedInARow <= GIVE_UP_AFTER_SLOW_DOWNS) {
          await wait(namedWait(error));
          continue;
        }
        throw error;
      }
      // A break of the connection: the same piece again after a wait, a few times; the load then stops with its sentence.
      if (isTransientUploadFailure(error) && codeOf(error) !== 'upload_paused') {
        breaks += 1;
        if (breaks < BREAKS_PER_PIECE) {
          await wait(BREAK_WAITS_MS[breaks - 1] ?? 30_000);
          continue;
        }
      }
      throw error;
    }
    hooks.signal?.throwIfAborted();
    slowedInARow = 0;
    breaks = 0;
    if (!(piece instanceof Uint8Array) || piece.byteLength === 0 || have + piece.byteLength > size)
      throw new DaemonCallError(502, '', 'the daemon answered the read with the wrong bytes');
    parts.push(new Blob([new Uint8Array(piece)]));
    have += piece.byteLength;
    hooks.progress?.(have, size);
  }
  return parts;
}
