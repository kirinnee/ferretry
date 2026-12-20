/** The Tail host's own file in its state folder: its tail log. */
export const TAIL_STATE_FILE = 'tails.sqlite';
/** How long one `redaction.mask` request may take before it counts as not answered (the bus allows up to 30 s). */
export const TAIL_MASK_DEADLINE_MS = 5_000;
