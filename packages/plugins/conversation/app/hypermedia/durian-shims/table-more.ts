/**
 * DURIAN'S OWN TABLE MARKS, WHICH WE DO NOT BUILD (`react/table-more.ts`, 0.7.0 and since).
 *
 * Durian marks every table that scrolls sideways (`data-more`, its fade), puts the line "Swipe the table to see all of it" under it,
 * and, one frame after a document appears, measures the room of a bordered box around it (`ui/frame-box.ts`, new in 0.12.0). It does that
 * with a MutationObserver, a resize observer on every table and a scroll listener of its own: the same work a second time, for every
 * message. Ours does it once for the whole page, once per frame, and writes only what changed (`app/hypermedia/use-wide-tables.ts`,
 * `data-fy-more`), so Durian's marks are left out and never run. The sheet rules for `data-more` and `.table-more` stay in the
 * stylesheet and match nothing, because nothing sets the attribute or makes the line.
 *
 * Nothing drawn here reads the room either: a wide table stays in the message's column (`--dh-table-max` in `dh-theme.css`), so
 * `ui/frame-box.ts` is never reached and has no stand-in.
 */

/** Durian's hook that keeps the tables of one document marked: here it marks nothing and watches nothing. */
export const useTableMore = (): void => undefined;
