/**
 * NEAR ITEMS (pure): is a new ask one that this ferret has open already, or one the owner just answered?
 *
 * ONLY ITS OWN: an item belongs to its ferret, and two ferrets that ask the same are two questions. Nothing here reads a store, a clock or a network.
 *
 * - The very same open question or notice, word for word ({@link openTwin}): the new words go onto that one, and the ferret is told.
 * - The very same question that the owner answered or put away in the last days: it is not asked a second time. {@link askedAlready} finds by title and ask
 *   which ones it may be; whoever refuses compares the rest (`refusedAsAsked`), for two questions may share a title.
 * - What only looks alike is made, and the ferret is told of its own other one ({@link likeOpen}, {@link likeNotice}, {@link answeredLike}), judged by `alikeTo` of `@ferretry/std`.
 */
import { clipAtWord } from '../../contract/snapshot/agenda-task.ts';
import { ALIKE_SCORE, aboutOf, alikeTo, namesOf, stemOf, wordsOf } from '@ferretry/std';

/** How the first message of an item starts that was raised beside a near one: what its ferret said with `--new` follows. */
export const NEW_ITEM_REASON = 'Why this is a new item: ';

/** What is compared of one item. */
export interface NearText {
  readonly title: string;
  /** The ask (premise). */
  readonly ask: string;
}

/** An open item the new one is compared with. */
export interface NearCandidate extends NearText {
  readonly id: string;
  /** An agenda written as an item (it has a page): its sentences name the `fy agenda` verbs, not `fy agenda doc`. */
  readonly page?: boolean;
  /** The owner answered it (it sleeps, with or without a result on it): no repeat but the very same question ({@link sameQuestion}). */
  readonly answered?: boolean;
  /** The owner's answer was "Not needed". Such a one is `answered` too. */
  readonly putAway?: boolean;
  /** When they did. */
  readonly answeredAt?: string | undefined;
  /** It asks nothing: a Got it. */
  readonly tells?: boolean;
}

/** The new item. */
export interface NearNew extends NearText {
  /** It asks nothing: a result, a notice. */
  readonly tells?: boolean;
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every(entry => right.includes(entry));

/** The tasks, items and pull requests a text points at. */
const pointsAt = (text: string): readonly string[] =>
  (text.toLowerCase().match(/[\^&#!][a-z]?\d+|pull\/\d+/gu) ?? []).map(id => id.replace(/^(?:pull\/|[#!])/u, '#'));

/**
 * The very same question, asked again: the same meaningful words AND the same numbers and ids in the title ("Merge PR 5143?" is not
 * "Merge PR 5144?", "Delete the backup" is not "Delete the old backup"), and not one title about two things (each ask points at tasks or
 * pull requests and they share none). No score: a reworded repeat gets through, a real new question is never refused for its likeness.
 */
function sameQuestion(left: NearText, right: NearText): boolean {
  const words = wordsOf(left.title);
  if (words.length === 0 || !sameSet(words, wordsOf(right.title))) return false;
  if (!sameSet(namesOf(left.title), namesOf(right.title))) return false;
  const mine = pointsAt(left.ask);
  const theirs = pointsAt(right.ask);
  return mine.length === 0 || theirs.length === 0 || mine.some(id => theirs.includes(id));
}

const stemsOf = (text: string): readonly string[] => [...new Set(wordsOf(text).map(stemOf))];

/** Two asks are nearly the same words from this share of the words of the shorter one. */
const SAME_ASK = 0.6;
/** Two titles are, above this share of the words of the longer one: of four words none may be another, for it may be the thing itself. */
const SAME_TITLE = 0.75;

/**
 * The same question in nearly the same words: every meaningful word of each title (what is done with the thing too, "merge" is not "release") stands in the
 * other's title or ask, both name the same numbers, files, tasks and pull requests, and most of what they ask is the same. One other subject, number or name
 * and it is another question: in doubt it is asked, for a question that never reaches the owner is worse than one they see twice.
 */
export function nearlySame(left: NearText, right: NearText): boolean {
  const whole = ({ title, ask }: NearText): string => `${title} ${ask}`;
  const [mine, theirs] = [stemsOf(left.title), stemsOf(right.title)];
  if (mine.length < 2 || theirs.length < 2) return false;
  if (mine.filter(word => theirs.includes(word)).length / Math.max(mine.length, theirs.length) <= SAME_TITLE) return false;
  if (!sameSet(namesOf(whole(left)), namesOf(whole(right)))) return false;
  if (!sameSet([...new Set(pointsAt(whole(left)))], [...new Set(pointsAt(whole(right)))])) return false;
  const [inMine, inTheirs] = [stemsOf(whole(left)), stemsOf(whole(right))];
  if (!mine.every(word => inTheirs.includes(word)) || !theirs.every(word => inMine.includes(word))) return false;
  const [one, other] = [stemsOf(left.ask), stemsOf(right.ask)];
  const shorter = Math.min(one.length, other.length);
  return shorter === 0 || one.filter(word => other.includes(word)).length / shorter >= SAME_ASK;
}

/** Every word of a title in its order: only spaces, signs and capitals are left out. */
const inOrder = (title: string): string => (title.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

/** The open one that says this very thing, word for word, title and ask: a question, or a notice they have not pressed yet. */
export function openTwin(created: NearText, open: readonly NearCandidate[]): NearCandidate | undefined {
  return open.find(
    item =>
      item.answered !== true &&
      inOrder(item.title) === inOrder(created.title) &&
      inOrder(item.ask) === inOrder(created.ask) &&
      sameQuestion(created, item),
  );
}

/** The open one with this very title. */
export const sameTitled = (title: string, open: readonly NearCandidate[]): NearCandidate | undefined =>
  inOrder(title) === '' ? undefined : open.find(item => inOrder(item.title) === inOrder(title));

/** Two quotes are one message when this share of the words of the shorter one stands in the other. */
const ONE_MESSAGE = 0.6;

/** An item with the owner's own words quoted in it. */
export interface Quoting extends NearText {
  readonly said: string;
}

/**
 * How near others stand to this one, 0 to 1, to ORDER a list and for nothing else: too many pairs of different things score high for a refusal
 * to rest on it (the table in `near-quoted.test.ts`). It is the better of what the two say themselves and what the owner's words quoted in
 * them say, never both glued together. TWO QUOTES OF ONE MESSAGE ARE NO EVIDENCE: a message with three wishes stands in the three items made
 * of it, and would make them all the same. Then only their own words count.
 */
export function likenessTo(created: Quoting): (other: Quoting) => number {
  const byAsk = alikeTo(created);
  const bySaid = alikeTo({ title: created.title, ask: created.said });
  const about = new Set(aboutOf(created.said));
  return other => {
    const quoted = aboutOf(other.said);
    const shared = quoted.filter(word => about.has(word)).length;
    const own = byAsk(other);
    if (shared > 0 && shared / Math.min(about.size, quoted.length) >= ONE_MESSAGE) return own;
    const words = { title: other.title, ask: other.said };
    return Math.max(own, byAsk(words), bySaid(other), bySaid(words));
  };
}

const everyWord = (item: NearText): readonly string[] =>
  `${item.title} ${item.ask}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
/** Whether title and ask hold no word, a small one included, that was not in the other: the same question turned round. */
const saysNothingNew = (created: NearText, item: NearText): boolean => {
  const said = new Set(everyWord(item));
  return everyWord(created).every(word => said.has(word));
};

/**
 * The one of its own that the owner answered or put away and that a new question looks like, the likeliest. It is only TOLD ({@link likeSentence}) and never
 * refused: the next step of the same work shares its words ("Merge the login fix?", "Release the login fix?"), and an old yes must not be read as one to it.
 */
export function answeredLike(created: NearNew, open: readonly NearCandidate[]): NearCandidate | undefined {
  if (created.tells === true) return undefined;
  const scoreOf = alikeTo(created);
  let best: { readonly item: NearCandidate; readonly score: number } | undefined;
  for (const item of open) {
    if (item.answered !== true) continue;
    const score = scoreOf(item);
    if (score >= ALIKE_SCORE && (best === undefined || score > best.score)) best = { item, score };
  }
  return best?.item;
}

/** Those the owner answered that by title and ask may be the very same, or that they put away as not needed when the new one says nothing new there. What only tells asks nothing. */
export function askedAlready(created: NearNew, open: readonly NearCandidate[]): readonly NearCandidate[] {
  if (created.tells === true) return [];
  return open.filter(
    item =>
      item.answered === true &&
      (sameQuestion(created, item) || (item.putAway === true && saysNothingNew(created, item))),
  );
}

/** The open one a new one looks like, the likeliest: told, never refused. */
export function likeOpen(created: NearText, open: readonly NearCandidate[]): NearCandidate | undefined {
  const scoreOf = alikeTo(created);
  let best: { readonly item: NearCandidate; readonly score: number } | undefined;
  for (const item of open) {
    const score = scoreOf(item);
    if (score >= ALIKE_SCORE && (best === undefined || score > best.score)) best = { item, score };
  }
  return best?.item;
}

/** What a ferret reads under the line that says its notice was made, when it looks like one of its own that the owner has not pressed yet. */
export const likeNotice = (made: string, item: NearCandidate, binary = 'fy'): string =>
  `${made} looks like your ^${item.id} «${oneLine(item.title)}», which the owner has not read yet. If it tells the same: write what is new there (${binary} agenda show ${item.id} --yaml > f; edit f; ${binary} agenda put ${item.id} --file f), then ${binary} agenda dismiss ${made} --note "now in ^${item.id}"`;

/** What a ferret reads under the line that says its question was made, when it looks like one of its own that the owner answered. */
export function likeSentence(made: string, item: NearCandidate, binary = 'fy'): string {
  const when = item.answeredAt === undefined ? '' : ` on ${item.answeredAt.slice(0, 16).replace('T', ' ')} UTC`;
  const did = item.putAway === true ? `put away as not needed${when}` : `answered${when}`;
  return `${made} looks like ^${item.id} «${oneLine(item.title)}», which the owner ${did}: that was about that question alone and says nothing for this one. If yours is the very same, take it back (${binary} agenda dismiss ${made}) and read theirs: ${binary} agenda show ${item.id}`;
}

/** Words of a title or an ask on one line: no line break or control sign of theirs stands in the sentence. */
export const oneLine = (words: string): string =>
  words.replaceAll(/[\p{Cc}\s\u2028-\u202E\u2066-\u2069]+/gu, ' ').trim();

/** What a ferret reads when it asks again in other words: what they said and when. Nothing is made; the same call with what is new in it goes through. */
export const nearlyAskedSentence = (item: NearCandidate, said: string | undefined, binary = 'fy'): string =>
  `The owner replied to this on ${(item.answeredAt ?? '').slice(0, 16).replace('T', ' ')} UTC, on ^${item.id} «${oneLine(item.title)}»${said === undefined ? '' : `: «${clipAtWord(oneLine(said), 300)}»`}. Nothing was made. Go on with their answer; what came of it goes on it: ${binary} agenda done ${item.id} --result "<what came out>". If you ask something else, or something changed: the same call with --new --reason "<one line: what is new>".`;

/** What a ferret reads when it asks again what the owner answered: where their answer is, and where what came of it goes. */
export function askedSentence(item: NearCandidate, binary = 'fy'): string {
  const show = `${binary} ${item.page === true ? 'agenda' : 'agenda doc'} show ${item.id}`;
  const what = `^${item.id} «${oneLine(item.title)}»`;
  return item.putAway === true
    ? `The owner put ${what} away as not needed: ${show}. If yours is another question: add it with --new.`
    : `The owner answered ${what}: ${show}. What came of it goes on it: ${binary} agenda done ${item.id} --result "<what came out>". If yours is another question: add it with --new.`;
}
