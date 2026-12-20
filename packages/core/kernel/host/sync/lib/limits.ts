import { SOCKET_MAX_FRAME_BYTES } from '../../../contract/socket.ts';

/** Every number Device Sync bounds itself with. Each is a named choice with the sentence for what happens over it. */

/** A frame (either way) is one text record of the socket: the session layer's own frame cap. Over it a change becomes a reset. */
export const SYNC_FRAME_MAX_BYTES = SOCKET_MAX_FRAME_BYTES;

/**
 * One reset page, in JSON bytes. The bus's reset page is 256 KiB, but a reset here rides ONE socket frame
 * ({@link SYNC_FRAME_MAX_BYTES}), so the page is cut to what leaves room for the envelope and `more` says older state exists.
 */
export const SYNC_RESET_PAGE_MAX_BYTES = 48 * 1024;

/** A resume more than this many changes behind is a reset, not a replay (the bounded catch-up of the ferret event stream). */
export const SYNC_CATCH_UP_MAX_CHANGES = 128;

/** A resume whose replay would pass this many bytes of frames is a reset instead. */
export const SYNC_CATCH_UP_MAX_BYTES = 1024 * 1024;

/** Objects one socket follows at once; one more is refused with a close, never silently dropped. */
export const SYNC_MAX_OBJECTS = 64;

/** The longest object id (bytes), kind included. */
export const SYNC_MAX_ID_BYTES = 128;

/** A slow reader may hold at most this much in the host socket; past it the socket closes (the event feed's bound). */
export const SYNC_MAX_BUFFER_BYTES = 1024 * 1024;

export const SYNC_CLOSES = {
  badFrame: { code: 1008, reason: 'sync frame not understood' },
  binary: { code: 1003, reason: 'sync frames are text' },
  tooMany: { code: 1008, reason: 'too many sync objects followed at once' },
  slowReader: { code: 1013, reason: 'sync reader fell behind' },
} as const;
