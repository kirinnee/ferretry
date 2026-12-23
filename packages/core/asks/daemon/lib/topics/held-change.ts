/**
 * A HELD CONFIGURATION CHANGE's ask (lizzette, 2026-12-23: opened, never answered in the agenda). The kernel raises one per held edit; by
 * its own words its Allow and Refuse change nothing, so an answer is refused here, for every place that can send one (the page, the
 * rows, the topic's Decisions, the command line, an older open page). Allowing or refusing is Settings › Files or the Requests screen,
 * which end the ask through `endRequest`, never through an answer. Later still works.
 */
import type { AskDb } from '../store/rows.ts';

/** The plugin the kernel raises under. */
const HELD_RAISER = 'kernel';
/** Every held-edit key starts with this; the kernel's own `HELD_KEY_PREFIX` is compared with it in a test. */
export const HELD_CHANGE_KEY_PREFIX = 'config-held:';

/** What the machine says to an answer it will not take. */
export const HELD_ANSWER_REFUSED =
  'Open Settings › Files to allow or refuse this change: an answer here changes nothing.';

/** Whether an ask is a held change's: the kernel raised it AND its raise key is a held-change key. */
export const isHeldChangeRow = (row: Pick<AskDb, 'raiser' | 'raise_key'>): boolean =>
  row.raiser === HELD_RAISER && row.raise_key?.startsWith(HELD_CHANGE_KEY_PREFIX) === true;
