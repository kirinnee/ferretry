/**
 * WHICH OF THE OWNER'S MESSAGES IS A WISH (docs/board.md "Every wish gets its task"). A yes, a thank you and a slash command are none, so
 * they never become the words of a task and nothing is said beside them. Pure and total.
 */

/** One message a ferret was sent, as the send ledger holds it. */
export interface Sent {
  /** What the sender typed: no title and no sentence of the program's around it. */
  readonly text: string;
  readonly at: string;
  /** The owner typed it: not a ferret's, not a notice, and not a press on the agenda alone. */
  readonly byOwner: boolean;
}

/** Only these words, in any order: a yes, a thank you, or "commit it and open the PR", which hands over what is made already. */
const SMALL_TALK =
  /^(?:(?:thanks?|thank|thx|ty|you|yes|yep|yeah|ya|no|nope|ok|okay|k|great|perfect|nice|good|cool|super|sure|got|it|that|is|was|very|much|so|a|lot|well|done|all|sounds|looks|lgtm|noted|awesome|understood|please|go|on|ahead|continue|proceed|carry|do|build|approved?|correct|right|exactly|appreciated?|and|now|this|the|a|to|commit|push|open|create|make|pr|pull|request|merge|ship|branch|main|changes)\b|[\s\p{P}]|\p{Extended_Pictographic}|\u{FE0F}|[\u{1F3FB}-\u{1F3FF}])+$/iu;

/** Whether a message asks for something that may be work. */
export const mayBeWish = (text: string): boolean => {
  const words = text.trim();
  return words !== '' && !words.startsWith('/') && !SMALL_TALK.test(words);
};

/** Whether every sentence of it asks: a plain question after a job is over is no new work, though it may be a wish politely put. */
const onlyAsks = (text: string): boolean => /^[^.!?\n]*(?:\?[^.!?\n]*)*\?\s*$/u.test(text.trim());

const byTime = (one: Sent, other: Sent): number => Date.parse(one.at) - Date.parse(other.at);

/** The owner's newest message that may be a wish. */
export const lastWish = (sent: readonly Sent[]): Sent | undefined =>
  sent
    .filter(each => each.byOwner && mayBeWish(each.text))
    .toSorted(byTime)
    .at(-1);

/** The newest one that is more than a question: what a task that is over no longer covers. */
export const lastOrder = (sent: readonly Sent[]): Sent | undefined =>
  lastWish(sent.filter(each => !onlyAsks(each.text)));

/** The last words of the owner's, whatever they say. */
export const lastWords = (sent: readonly Sent[]): Sent | undefined =>
  sent
    .filter(each => each.byOwner && each.text.trim() !== '')
    .toSorted(byTime)
    .at(-1);

/**
 * Whether the message that goes in now may hold a wish of the owner's. The newest one the ledger knows is the one that goes in; a ferret
 * nobody has written to reads the message it was started with.
 */
export const wishGoesIn = (sent: readonly Sent[]): boolean => {
  const newest = sent.toSorted(byTime).at(-1);
  return newest === undefined || (newest.byOwner && mayBeWish(newest.text));
};

const folded = (text: string): string => text.replace(/\s+/gu, ' ').trim().toLowerCase();

/** Fewer words than this stand in any message by chance. */
const FEWEST_WORDS = 3;

/** Whether these words stand in something the owner wrote: three at least, or the whole of a message. */
export const standIn = (words: string, written: readonly string[]): boolean => {
  const wanted = folded(words);
  const enough = wanted.split(' ').length >= FEWEST_WORDS;
  return wanted !== '' && written.some(each => folded(each) === wanted || (enough && folded(each).includes(wanted)));
};
