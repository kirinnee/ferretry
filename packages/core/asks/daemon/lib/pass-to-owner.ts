import { createHash } from 'node:crypto';
import { clipText } from '../../contract/v2/text.ts';
import { MAX_TITLE, MAX_WHY } from '../../contract/v2/input.ts';

const PASS_PREFIX = 'autonomous:';

/** Who raises the item: Asks itself. A raise under the same key by any other plugin names no ferret to type into. */
export const PASS_RAISER = 'asks';

/** The raise key of a ferret's ONE standing item of Ferretry's own: a ferret that works by itself has no way to the owner but this. */
export const passKey = (ferret: string): string => `${PASS_PREFIX}${ferret}`;

/**
 * The ferret a program item's answer is typed into: ONLY the one raised by Ferretry (`daemon`) BY ASKS ITSELF under an `autonomous:<ferret>`
 * key. Any other program item, with any other key or none, or the same key raised by another plugin, names no ferret, so nothing else ever
 * starts typing into one.
 */
export const passedFerret = (raisedBy: string, raiseKey: string | null, raiser: string): string | null =>
  raisedBy === 'daemon' &&
  raiser === PASS_RAISER &&
  raiseKey !== null &&
  raiseKey.startsWith(PASS_PREFIX) &&
  raiseKey.length > PASS_PREFIX.length
    ? raiseKey.slice(PASS_PREFIX.length)
    : null;

/**
 * The one line the item carries for the owner: the answer is typed into the ferret as TEXT, so it lands in the ferret's transcript. A value, a
 * code or a phone approval is never asked through this item (it has no input ask); this line says so where the owner types.
 */
export const PASS_SAFETY_LINE = 'Never type a password or code here: this answer goes to the ferret as text.';

/**
 * A repeat of a question must not be a new request, and a question that comes back must not be taken for its own replay: the id is made from
 * the ferret, the words AND the item they go to (its id, state and version, or none). The same words after the owner answered or dismissed
 * the item go to no open item, so they are a new request; A, B, A while it is open reads the item's version each time, so none is refused as
 * a changed replay; and a retry of a lost response reads the same item the same way and is the same request.
 */
export const passRequestId = (
  ferret: string,
  question: string,
  item: { readonly id: number; readonly state: string; readonly version: number } | undefined,
): string =>
  `pass:${createHash('sha256')
    .update(JSON.stringify([ferret, question, item === undefined ? null : [item.id, item.state, item.version]]))
    .digest('hex')
    .slice(0, 32)}`;

/** What the item is called: the ferret by its address, and the job it serves when it has one. */
export const passTitle = (name: string, job: string | undefined): string =>
  clipText(job === undefined ? `${name} works by itself and needs you` : `${name} needs you, for ${job}`, MAX_TITLE);

/** The line the ferret's words stand under, so what a ferret wrote is never read as Ferretry's own voice. */
export const passHeader = (name: string): string => `${name} asks:`;

/**
 * The ferret's words, every line quoted ("> "), so nothing it writes can read as Ferretry's own word. A line with words that another line
 * follows ends with two spaces (a hard break), because Markdown joins soft line ends and the question would run together on the page.
 */
export const passQuoted = (question: string): string => {
  const lines = question.trim().split(/\r\n?|\n/u);
  return lines
    .map((line, index) => {
      const words = line.trimEnd();
      return words.trim() === '' ? '>' : `> ${words}${index < lines.length - 1 ? '  ' : ''}`;
    })
    .join('\n');
};

/** The most characters of a question the item can carry beside its header: the item's words are `MAX_WHY` at most. */
export const passRoom = (name: string): number => MAX_WHY - passHeader(name).length - 1;

/**
 * The item's words: "<name> asks:", then the question as the ferret wrote it, and every later question joined under it (a question
 * already in the words is not said twice). NOTHING a ferret wrote is cut: when the words do not fit there are no words (`undefined`), and the
 * caller says so (a question too long to stand alone is refused with the length it must come under; one that does not fit beside an unanswered
 * question says the owner's answer is pending and the ferret must wait).
 */
export const passWords = (open: string | undefined, question: string, name: string): string | undefined => {
  const asked = passQuoted(question);
  const header = passHeader(name);
  if (open === undefined) {
    const first = `${header}\n${asked}`;
    return first.length <= MAX_WHY ? first : undefined;
  }
  if (open.includes(asked)) return open;
  const joined = `${open}\n\n${asked}`;
  return joined.length <= MAX_WHY ? joined : undefined;
};
