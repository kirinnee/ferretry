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

/** A plugin or a setting a ferret asks for (the kernel's `FERRET_ASK_KEY_PREFIX`): decided on its request alone, for the same reason. */
export const FERRET_ASK_ROW_PREFIX = 'ferret-ask:';

/** What the machine says to an answer it will not take. */
export const HELD_ANSWER_REFUSED =
  'Open Settings › Files to allow or refuse this change: an answer here changes nothing.';

/** The same, for what a ferret asks for. */
export const FERRET_ASK_ANSWER_REFUSED = 'Open the request to allow or refuse this: an answer here changes nothing.';

/** What an answer to such a row is told. */
export const heldAnswerRefused = (row: Pick<AskDb, 'raise_key'>): string =>
  row.raise_key?.startsWith(FERRET_ASK_ROW_PREFIX) === true ? FERRET_ASK_ANSWER_REFUSED : HELD_ANSWER_REFUSED;

/** Whether an ask is a held change's: the kernel raised it AND its raise key is a held-change key. */
export const isHeldChangeRow = (row: Pick<AskDb, 'raiser' | 'raise_key'>): boolean =>
  row.raiser === HELD_RAISER &&
  [HELD_CHANGE_KEY_PREFIX, FERRET_ASK_ROW_PREFIX].some(prefix => row.raise_key?.startsWith(prefix) === true);
