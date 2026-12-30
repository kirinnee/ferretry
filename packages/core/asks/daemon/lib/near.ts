/**
 * NEAR ITEMS (pure): is a new ask the same thing as one that this ferret has open already, or one the owner just answered?
 *
 * The caller (`add`, `topic new`) reads the open ones of the ferret that writes and asks {@link nearItems}. ONLY ITS OWN: an item belongs to its ferret, and
 * two ferrets that ask the same are two questions. Nothing here reads a store, a clock or a network.
 *
 * TWO BANDS, one way on. A REPEAT is a word overlap (Jaccard) of the TITLES, stop words, ids and numbers left out, and of title + the
 * first words of the ask ({@link nearItem}). What only LOOKS ALIKE is the same thing in other words, judged by `alikeTo` of
 * `@ferretry/std`, the one judge a new task is told by too. The numbers are computed by `tests/unit/daemon/near.test.ts` and
 * `packages/std/tests/unit/looks-alike.test.ts`; none is written here from memory.
 */
import { ALIKE_SCORE, aboutOf, alikeTo, namesOf, wordsOf } from '@ferretry/std';

/** How the first message of an item starts that was raised beside a near one: what its ferret said with `--new` follows. */
export const NEW_ITEM_REASON = 'Why this is a new item: ';

/** What is compared of one item. */
export interface NearText {
  readonly title: string;
  /** The ask (premise), read up to {@link ASK_WORDS_READ} characters. */
  readonly ask: string;
}

/** An open item the new one is compared with. */
export interface NearCandidate extends NearText {
  readonly id: string;
  /** The card it is about (`F12`), when it is about one. */
  readonly card: string | undefined;
  /** An agenda written as an item (it has a page): its sentences name the `fy agenda` verbs, not `fy agenda doc`. */
  readonly page?: boolean;
  /** The owner answered it (it sleeps, with or without a result on it): no repeat but the very same question ({@link sameQuestion}). */
  readonly answered?: boolean;
  /** The owner's answer was "Not needed". Such a one is `answered` too. */
  readonly putAway?: boolean;
  /** When they did. */
  readonly answeredAt?: string | undefined;
}

/** The new item. */
export interface NearNew extends NearText {
  readonly card: string | undefined;
  /** It asks nothing: a result, a notice. */
  readonly tells?: boolean;
}

export interface NearVerdict {
  readonly item: NearCandidate;
  readonly score: number;
  /** It only looks alike (the lower band): the same thing in other words, perhaps. */
  readonly alike?: true;
}

const ASK_WORDS_READ = 300;

// Only compared, never stored: a plain cut is fine.
const head = (words: string): string => words.slice(0, ASK_WORDS_READ);
/** Titles this near are the same question. */
const NEAR_SCORE = 0.6;
/** On the same card, the same kind of thing needs less. */
const NEAR_SCORE_SAME_CARD = 0.3;

/** Jaccard overlap of two word lists; two empty lists share nothing (0, never 1). */
export function overlap(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const rightSet = new Set(right);
  const shared = left.filter(word => rightSet.has(word)).length;
  return shared / (left.length + right.length - shared);
}

/** Both titles differ in exactly one word on each side (and share the rest, at least one word). */
export function differByOneWord(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  const onlyLeft = left.filter(word => !rightSet.has(word)).length;
  const onlyRight = right.filter(word => !leftSet.has(word)).length;
  return onlyLeft === 1 && onlyRight === 1 && left.length - onlyLeft >= 1;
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

/** The score of two texts: the better of the titles alone and title + the start of the ask. */
export function nearScore(left: NearText, right: NearText): number {
  const titles = overlap(wordsOf(left.title), wordsOf(right.title));
  const whole = overlap(wordsOf(`${left.title} ${head(left.ask)}`), wordsOf(`${right.title} ${head(right.ask)}`));
  return Math.max(titles, whole);
}

/**
 * The open item the new one repeats, or `undefined`. The best score wins. Rules, in order, for each candidate:
 * 1. same card: near from {@link NEAR_SCORE_SAME_CARD}, or when one title's words are all in the other's;
 * 2. otherwise near from {@link NEAR_SCORE}, except that two titles differing in exactly one meaningful word on each side are
 *    different questions (unless they are on the same card, rule 1).
 * An item the owner answered is compared by {@link sameQuestion} alone: the next question of a kind (the next pull request) is a new one.
 */
export function nearItem(created: NearNew, open: readonly NearCandidate[]): NearVerdict | undefined {
  const mine = wordsOf(created.title);
  let best: NearVerdict | undefined;
  for (const item of open) {
    const theirs = wordsOf(item.title);
    const score = nearScore(created, item);
    const sameCard = created.card !== undefined && created.card === item.card;
    const subset =
      sameCard &&
      mine.length > 0 &&
      theirs.length > 0 &&
      (mine.every(word => theirs.includes(word)) || theirs.every(word => mine.includes(word)));
    const likely = sameCard
      ? score >= NEAR_SCORE_SAME_CARD || subset
      : score >= NEAR_SCORE && !differByOneWord(mine, theirs);
    const near = item.answered === true ? sameQuestion(created, item) : likely;
    if (!near) continue;
    if (best === undefined || score > best.score) best = { item, score };
  }
  return best;
}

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

/** The most open ones one refusal names. */
const NEAR_NAMED = 3;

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

/**
 * The open ones a new one may be: what {@link nearItem} calls a repeat, and what only looks alike. The likely three at most, a repeat
 * before one that looks alike and then the best score. One the owner answered is never refused for its likeness alone ({@link answeredLike}); one they
 * put away as not needed only when the new one says nothing new.
 */
export function nearItems(created: NearNew, open: readonly NearCandidate[]): readonly NearVerdict[] {
  const found: NearVerdict[] = [];
  const scoreOf = alikeTo(created);
  for (const item of open) {
    // What is told of something they did not need asks them nothing.
    if (item.putAway === true && created.tells === true) continue;
    const repeat = nearItem(created, [item]);
    if (repeat !== undefined) found.push(repeat);
    if (repeat !== undefined) continue;
    const again = item.putAway === true && saysNothingNew(created, item);
    if (item.answered === true && !again) continue;
    const score = scoreOf(item);
    if (score >= ALIKE_SCORE) found.push({ item, score, alike: true });
  }
  return found
    .sort((one, other) => Number(one.alike === true) - Number(other.alike === true) || other.score - one.score)
    .slice(0, NEAR_NAMED);
}

/** What a ferret reads under the line that says its question was made, when it looks like one of its own that the owner answered. */
export function likeSentence(made: string, item: NearCandidate, binary = 'fy'): string {
  const when = item.answeredAt === undefined ? '' : ` on ${item.answeredAt.slice(0, 16).replace('T', ' ')} UTC`;
  const did = item.putAway === true ? `put away as not needed${when}` : `answered${when}`;
  return `${made} looks like ^${item.id} «${oneLine(item.title)}», which the owner ${did}: that was about that question alone and says nothing for this one. If yours is the very same, take it back (${binary} agenda dismiss ${made}) and read theirs: ${binary} agenda show ${item.id}`;
}

export type NearNoun = 'item' | 'topic' | 'agenda';

/** How a refusal speaks: what kind of thing each one is, how it is named, and the door the writer used. */
export interface NearWords {
  readonly noun: NearNoun;
  /** An item file is added again and never through `topic new`; an old-shape topic or agenda keeps its own verb. */
  readonly door?: 'item' | 'old';
  readonly binary?: string;
}

/** Words of a title or an ask on one line: no line break or control sign of theirs stands in the sentence. */
export const oneLine = (words: string): string =>
  words.replaceAll(/[\p{Cc}\s\u2028-\u202E\u2066-\u2069]+/gu, ' ').trim();

const LINE_LENGTH = 100;
/** The first line of what it asks, cut: enough to see whether it is the same thing. Nothing when it only says its title again. */
const lineOf = (item: NearCandidate): string => {
  const line = oneLine(item.ask.trim().split('\n')[0] ?? '');
  if (line === '' || line === oneLine(item.title)) return '';
  return line.length <= LINE_LENGTH ? line : `${line.slice(0, LINE_LENGTH - 1).trimEnd()}…`;
};

const againWith = (noun: NearNoun, door: 'item' | 'old'): string =>
  door === 'item'
    ? 'add the item file again'
    : noun === 'topic'
      ? 'run topic new again'
      : noun === 'agenda'
        ? 'run agenda doc new again'
        : 'add it again';

const verbsOf = (noun: NearNoun): { readonly read: string; readonly write: string } =>
  noun === 'topic'
    ? { read: 'topic show', write: 'topic put' }
    : noun === 'agenda'
      ? { read: 'agenda doc show', write: 'agenda doc put' }
      : { read: 'agenda show', write: 'agenda put' };

/** `^A12` as a command takes it is `A12`, a topic's `#T12` is `T12`. */
const bare = (ref: string): string => ref.replace(/^[\^#]/u, '');
/** The refusal sentence for one: the command that rewrites it. */
export function nearSentence(verdict: NearVerdict, ref: string, words: NearWords): string {
  const { noun, door = 'old', binary = 'fy' } = words;
  const id = bare(ref);
  const answered = verdict.item.answered === true;
  const line = lineOf(verdict.item);
  const how =
    verdict.item.putAway === true
      ? 'the owner put away as not needed'
      : answered
        ? 'the owner already answered'
        : 'is open';
  const what = `${ref} «${oneLine(verdict.item.title)}», which ${how}${line === '' ? '' : ` ("${line}")`}`;
  const { read, write } = verbsOf(noun);
  const again = againWith(noun, door);
  const ontoIt =
    door === 'item' && noun === 'topic'
      ? ` (or put the item on that topic: \`topic: ${id}\` instead of \`newTopic:\`)`
      : '';
  const rewrite = `${binary} ${read} ${id} --yaml > f; edit f; ${binary} ${write} ${id} --file f`;
  if (verdict.item.putAway === true)
    return `This looks like ${what}. What they said: ${binary} ${read} ${id}. Do not ask it again, unless they asked for it. If something is new that they could not know then, or it is a different question: ${again} with --new --reason "<what is new>".`;
  if (answered)
    return `This looks like ${what}. What they said, to that question alone: ${binary} ${read} ${id}. What came of it goes on it: ${binary} agenda done ${id} --result "<what came out>". Something NEW you need goes on it too, never beside it (${rewrite}). If it is a different question: ${again} with --new --reason "<why>".`;
  return `This looks like ${what}: rewrite it instead (${rewrite}). If it is a different ${noun === 'topic' ? 'topic' : 'question'}: ${again} with --new --reason "<why>"${ontoIt}.`;
}

/**
 * The refusal of a write that looks like open ones: {@link nearSentence} for one, a short list for two or three, each with its title, its
 * first line and the one command that puts the words there. The same write goes through with `--new --reason`.
 */
export function nearRefusal(
  verdicts: readonly NearVerdict[],
  refOf: (item: NearCandidate) => string,
  nounOf: (item: NearCandidate) => NearNoun,
  door: 'item' | 'old' = 'old',
  binary = 'fy',
): string | undefined {
  const [first] = verdicts;
  if (first === undefined) return undefined;
  if (verdicts.length === 1) return nearSentence(first, refOf(first.item), { noun: nounOf(first.item), door, binary });
  const rows = verdicts.map(({ item }, at) => {
    const ref = refOf(item);
    const id = bare(ref);
    const noun = nounOf(item);
    const { read, write } = verbsOf(noun);
    const line = lineOf(item);
    const whose = `yours, ${item.putAway === true ? 'put away by the owner as not needed' : item.answered === true ? 'answered by the owner' : 'open'}`;
    const way =
      item.putAway === true
        ? `what they said: ${binary} ${read} ${id}; do not ask it again, unless they asked for it`
        : item.answered === true
          ? `what they said: ${binary} ${read} ${id}; what came of it goes on it: ${binary} agenda done ${id} --result "<what came out>"`
          : door === 'item' && noun === 'topic'
            ? `put the item on it: \`topic: ${id}\` instead of \`newTopic:\``
            : `put it there: ${binary} ${read} ${id} --yaml > f; edit f; ${binary} ${write} ${id} --file f`;
    return `${String(at + 1)}. ${ref} «${oneLine(item.title)}» (${whose})${line === '' ? '' : `: ${line}`}\n   ${way}`;
  });
  return [
    'Nothing was made yet: this looks like one that is there already.',
    ...rows,
    `If yours is another thing: ${againWith(nounOf(first.item), door)} with --new --reason "<why it is another>".`,
  ].join('\n');
}
