import { SOCKET_MAX_FRAME_BYTES, STREAM_CATCH_UP } from '../../../contract/socket.ts';
import { MAX_PLAINTEXT_BYTES } from '../../session/wire/constants.ts';

/** Every number Device Sync bounds itself with. Each is a named choice with the sentence for what happens over it. */

/** A frame a DEVICE sends is one text record of the socket: the session layer's own frame cap. */
export const SYNC_FRAME_MAX_BYTES = SOCKET_MAX_FRAME_BYTES;

/**
 * What one frame the daemon sends may take ONCE CARRIED: the stream wraps it as `{"t":"data","text":"<frame>"}`, which
 * escapes every quote and backslash a second time, and the whole record must fit one session record. A frame is sized by
 * that record, never by its own JSON. Over it a change becomes a reset.
 */
export const SYNC_CARRIED_MAX_BYTES = MAX_PLAINTEXT_BYTES;

/**
 * Room kept for a frame's envelope beside its page, carried: the widest `sync-reset` (a 128-byte id of nothing but quotes,
 * two 16-digit versions, `more`) takes about 760 bytes once carried; this rounds up. A test pins that it holds.
 */
export const SYNC_ENVELOPE_RESERVE_BYTES = 1024;

/**
 * One reset page, in JSON bytes. A page's JSON is escaped AGAIN when it is carried, and the worst case (a page of
 * quotes or backslashes) doubles it, so the page is cut to half of what one record can hold beside the envelope: a source
 * that honours it can never produce a frame the stream would close over. `more` says older state exists.
 */
export const SYNC_RESET_PAGE_MAX_BYTES = Math.floor((SYNC_CARRIED_MAX_BYTES - SYNC_ENVELOPE_RESERVE_BYTES) / 2);

/** A resume more than this many changes behind is a reset, not a replay (the one catch-up policy, shared with the event stream). */
export const SYNC_CATCH_UP_MAX_CHANGES = STREAM_CATCH_UP.maxEvents;

/** A resume whose replay would pass this many CARRIED bytes (what the reader takes off the stream) is a reset instead. */
export const SYNC_CATCH_UP_MAX_BYTES = STREAM_CATCH_UP.maxBytes;

/** Live changes one feed holds while its catch-up is worked out; over it the held ones are superseded by a reset. */
export const SYNC_MAX_PENDING_CHANGES = STREAM_CATCH_UP.maxPending;

/** Objects one socket follows at once; one more is refused with a close, never silently dropped. */
export const SYNC_MAX_OBJECTS = 64;

/** Objects one socket remembers having told of after they are let go. Over it nothing is joined for one it does not know, so nothing is guessed. */
export const SYNC_MAX_TOLD = 1024;

/** The longest object id (bytes), kind included. */
export const SYNC_MAX_ID_BYTES = 128;

/** A slow reader may hold at most this much in the host socket; past it the socket closes (the event feed's bound). */
export const SYNC_MAX_BUFFER_BYTES = STREAM_CATCH_UP.maxBufferBytes;

/**
 * The most the handler lets sit in the downstream's own queue while it paces a catch-up: one more frame is written only
 * when it fits under this (or nothing is queued), and the rest waits in the handler until the downstream drains.
 */
export const SYNC_PACE_BYTES = 256 * 1024;

/**
 * The most the handler itself holds, carried: one admitted catch-up (at most {@link SYNC_CATCH_UP_MAX_BYTES}) plus a
 * buffer's worth of live changes. Past it the reader is closed.
 */
export const SYNC_MAX_QUEUE_BYTES = SYNC_MAX_BUFFER_BYTES + SYNC_CATCH_UP_MAX_BYTES;

export const SYNC_CLOSES = {
  badFrame: { code: 1008, reason: 'sync frame not understood' },
  binary: { code: 1003, reason: 'sync frames are text' },
  tooMany: { code: 1008, reason: 'too many sync objects followed at once' },
  slowReader: { code: 1013, reason: 'sync reader fell behind' },
} as const;
