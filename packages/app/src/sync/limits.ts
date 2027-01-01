/**
 * Every number Device Sync bounds the DEVICE with, in one place. Each is a named choice with the sentence for what happens
 * over it; none grows without end. (The daemon's own are `host/sync/lib/limits.ts`; the 64 is shared on purpose.)
 */

/** The most objects one link follows: the daemon's own bound (§14), so a device never has a sixty-fifth refused. */
export const MAX_FOLLOWED = 64;

/** Changes are written to the cache this long after the last one: a burst is one transaction. */
export const FLUSH_AFTER_MS = 250;

/** One flush finishes its current commit and one coalesced commit; later arrivals wait for the next flush. */
export const MAX_FLUSH_COMMITS = 2;

/** A saved copy gets this long before the live link is dialled; a late read may still fill a blank copy. */
export const CACHE_READ_MS = 300;

/** The most rows the cache keeps for one daemon: the followed ones and as many more again. Over it, least recently used out. */
export const MAX_HELD_ROWS = 128;

/** The most sealed bytes the cache keeps for one daemon. Over it, least recently used out; a followed object is never one. */
export const MAX_HELD_BYTES = 8 * 1024 * 1024;

/** The longest one row may be (its JSON, before sealing). A larger one is not kept, and an older copy of it goes. */
export const MAX_ROW_BYTES = 128 * 1024;

/** The most copies of objects nobody follows that stay in memory. Over it, least recently used out (never a followed one). */
export const MAX_IDLE_ENTRIES = 64;

/** The longest a list grows by `append` before the device asks for it again as a fresh, bounded page. */
export const MAX_APPEND_ITEMS = 1_000;

/** What an object missed is worked in row by row and told once, when the daemon says it is caught up, or after this long on a slow link. */
export const CATCH_UP_TELL_MS = 250;

/** The gap reasons one object remembers: the newest. */
export const MAX_GAPS = 16;

/** The actions the echo ledger remembers at once: settled ones go first, then the oldest. */
export const MAX_ECHOES = 64;

/** The longest text an echo keeps to draw. A longer one is not kept (the caller draws its own). */
export const MAX_ECHO_BODY_CHARS = 16 * 1024;
