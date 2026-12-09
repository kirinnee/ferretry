/**
 * WHAT A RETURNING CHAT HOLDS AGAIN. The held tail is the tail this device read last, joined to every page appended since
 * (`readAppended`), so left alone it only ever grows: each return adds what came in, and past the device store's entry
 * cap (512 KiB) the whole held copy is refused and the next return reads everything. So what is held again is bounded to
 * the newest {@link HELD_TAIL_EVENTS} events, cut where a record begins, which is a tail's own size.
 */

import type { LogPage } from './transcript-history.ts';

/** The header line of one event of the daemon's rendered log: `[10:11:12] assistant/message: text`. */
export const LOG_HEADER =
  /^(?:\[(\d{2}:\d{2}:\d{2})\] )?(user|assistant|developer|system|tool)\/([a-z-]+):(?: (.*))?$/u;

/** How many events a held tail keeps: the daemon's own tail size (`DEFAULT_LOG_TAIL`). */
const HELD_TAIL_EVENTS = 200;

/**
 * The newest whole records of `tail`, at most `keep` events unless one record holds more, as a tail of its own: its log
 * from a record header on, its `start` the byte that record begins at, its offsets cut to match. The page itself when it
 * is already small enough. `undefined` when it cannot be cut safely — no offsets, or not one offset per header — and a
 * tail that cannot be bounded is not held at all rather than held without bound.
 */
export const newestHeldTail = (tail: LogPage, keep: number = HELD_TAIL_EVENTS): LogPage | undefined => {
  const offsets = tail.offsets;
  if (offsets === undefined) return undefined;
  const lines = tail.log.split('\n');
  const heads: number[] = [];
  lines.forEach((line, index) => {
    if (LOG_HEADER.test(line)) heads.push(index);
  });
  if (heads.length !== offsets.length) return undefined;
  if (heads.length <= keep) return tail;
  let cut = heads.length - keep;
  // The events of one record share its offset and are never split: the cut moves back to where the record begins.
  while (cut > 0 && offsets[cut - 1] === offsets[cut]) cut -= 1;
  if (cut === 0) return tail;
  const start = offsets[cut];
  const first = heads[cut];
  if (start === undefined || first === undefined) return undefined;
  return { ...tail, log: lines.slice(first).join('\n'), start, offsets: offsets.slice(cut) };
};
