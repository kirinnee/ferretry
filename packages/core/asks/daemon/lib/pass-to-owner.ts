import { createHash } from 'node:crypto';
import { clipText } from '../../contract/v2/text.ts';
import { MAX_TITLE, MAX_WHY } from '../../contract/v2/input.ts';

/** The raise key of a ferret's ONE standing item of Ferretry's own: a ferret that works by itself has no way to the owner but this. */
export const passKey = (ferret: string): string => `${PASS_PREFIX}${ferret}`;

const PASS_PREFIX = 'autonomous:';

/**
 * The ferret a program item's answer is typed into: ONLY the one raised by Ferretry (`daemon`) under an `autonomous:<ferret>` key.
 * Any other program item, with any other key or none, names no ferret, so nothing else ever starts typing into one.
 */
export const passedFerret = (raisedBy: string, raiseKey: string | null): string | null =>
  raisedBy === 'daemon' && raiseKey !== null && raiseKey.startsWith(PASS_PREFIX) && raiseKey.length > PASS_PREFIX.length
    ? raiseKey.slice(PASS_PREFIX.length)
    : null;

/**
 * The one line the item carries for the owner: the answer is typed into the ferret as TEXT, so it lands in the ferret's transcript. A value, a
 * code or a phone approval is never asked through this item (it has no input ask); this line says so where the owner types.
 */
export const PASS_SAFETY_LINE = 'Never type a password or code here: this answer goes to the ferret as text.';

/** A repeat of a question must not be a new request: its id is made from the ferret and the words. */
export const passRequestId = (ferret: string, question: string): string =>
  `pass:${createHash('sha256')
    .update(JSON.stringify([ferret, question]))
    .digest('hex')
    .slice(0, 32)}`;

/** What the item is called: the ferret by its address, and the job it serves when it has one. */
export const passTitle = (name: string, job: string | undefined): string =>
  clipText(job === undefined ? `${name} works by itself and needs you` : `${name} needs you, for ${job}`, MAX_TITLE);

/**
 * The item's words: the question as the ferret wrote it, and every later question joined under it (the first is kept; a question
 * already in the words is not said twice). The oldest words give way first when the room runs out, so the newest question is always whole.
 */
export const passWords = (open: string | undefined, question: string): string => {
  const asked = question.trim();
  if (open === undefined) return clipText(asked, MAX_WHY);
  if (open.includes(asked)) return open;
  const joined = `${open}\n\n${asked}`;
  return joined.length <= MAX_WHY ? joined : joined.slice(joined.length - MAX_WHY);
};
