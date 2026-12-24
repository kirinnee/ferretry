import { clipAtWord } from '../snapshot/agenda-task.ts';
import { oneLine } from './buzz-words.ts';

/**
 * The words of a notice the daemon or a plugin raises for the owner. Four rules, kept by every raiser:
 *   1. the title says who and what, in at most {@link NOTICE_TITLE_LENGTH} characters, and never holds an id;
 *   2. the first line of `why` is one short sentence: what happens now, and whether the owner has to do anything;
 *   3. everything else is `context`, one short point per line, with commands and ids in backticks;
 *   4. nothing is cut within a word (`clipAtWord`, never `slice`).
 * The checker the tests of every raiser run is `noticeWordFaults` (`contract/testing/notice-words.ts`).
 */

/** The most a notice's title says: one line of a card on a phone. A title that also buzzes is best at 40 or less (`AGENDA_PUSH_TITLE_LENGTH`). */
export const NOTICE_TITLE_LENGTH = 50;

/** The most the first line of `why` says: a list shows exactly this much of it. */
export const NOTICE_LINE_LENGTH = 160;

/** The most a ferret's name takes in a title, so the title still has room to say what happened. */
const NAME_IN_TITLE_LENGTH = 22;

/** The shape of a ferret's id (`mxko2u9z-c3d4b16d`). */
const FERRET_ID_SHAPE = /\b[a-z0-9]{8}-[0-9a-f]{8}\b/u;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu;
/** A commit or a digest: hex of seven or more with both a letter and a digit. */
const HEX = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/u;

/** The first id a text holds (a ferret's, a UUID, a commit or a digest), or `undefined`: the owner never meets one in a title. */
export const idInWords = (text: string): string | undefined =>
  (FERRET_ID_SHAPE.exec(text) ?? UUID.exec(text) ?? HEX.exec(text))?.[0];

/** The name every unnamed session starts with: it names nobody. */
const PLACEHOLDER_NAME = 'interactive';

/**
 * A ferret as a title names it: its callsign with a capital (`Willow`), cut at a word when it is long. `A ferret` when it has no
 * name, only the placeholder, or a name that is an id.
 */
export function ferretInTitle(name: string | undefined): string {
  const line = oneLine(name ?? '').replace(/^:/u, '');
  if (line === '' || line === PLACEHOLDER_NAME || FERRET_ID_SHAPE.test(line)) return 'A ferret';
  const short = clipAtWord(line, NAME_IN_TITLE_LENGTH);
  return short.charAt(0).toUpperCase() + short.slice(1);
}
