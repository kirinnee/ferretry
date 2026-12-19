/**
 * The attribute a prose view carries while it is still being made (Conversation's engine chunk loading, the Durian worker
 * reading): the text on screen is then a stand-in that the finished document replaces at another height. Conversation's
 * `PENDING_READING_ATTRIBUTE` is this same name (a parity test holds them together). `WorkProse` reads it to know when to hold
 * the box at the height it had last time (`rendered-height.ts`).
 */
export const PENDING_PROSE_ATTRIBUTE = 'data-fy-hm-pending';
