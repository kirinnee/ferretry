/**
 * What a session does with ONE frame a stream wants to send: queue it as a record, drop it, or close the stream. The
 * decision only; queueing and closing stay with the layer that owns the queue.
 */

import { SESSION_STREAM_CLOSES, SESSION_STREAM_MAX_BUFFERED_BYTES } from './limits.ts';
import { type DaemonRecord, streamDataRecord } from './wire/index.ts';

/** The answer `send` gives the stream: its size when queued, `0` when dropped, `-1` when the stream is over. */
export type StreamAdmission =
  | { readonly kind: 'queue'; readonly message: DaemonRecord; readonly size: number }
  | { readonly kind: 'drop' }
  | { readonly kind: 'close'; readonly close: { readonly code: number; readonly reason: string } };

/**
 * Bytes (a terminal redraw) are DROPPED when over budget or backed up; text (an event) may be neither dropped nor split, so
 * the stream closes `1009` (too large for a record, R550) or `1013` (the viewer fell behind, R554). `buffered` is what the
 * session already holds un-sent.
 */
export function admitStreamFrame(frame: string | Uint8Array, buffered: number): StreamAdmission {
  const droppable = typeof frame !== 'string';
  if (buffered > SESSION_STREAM_MAX_BUFFERED_BYTES)
    return droppable ? { kind: 'drop' } : { kind: 'close', close: SESSION_STREAM_CLOSES.slowReader };
  const message = streamDataRecord(frame);
  if (message === null) return droppable ? { kind: 'drop' } : { kind: 'close', close: SESSION_STREAM_CLOSES.oversize };
  return { kind: 'queue', message, size: droppable ? frame.byteLength : frame.length };
}
