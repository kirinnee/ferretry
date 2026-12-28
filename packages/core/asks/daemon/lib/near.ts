/**
 * NEAR ITEMS (pure): is a new ask the same thing as one that is already open, or one the owner just answered?
 *
 * The caller (`add`, `topic new`) reads the open items it may compare with (the caller's own, and any ferret's on the same card or
 * topic) and asks {@link nearItem}. Nothing here reads a store, a clock or a network.
 *
 * The score is a word overlap (Jaccard) of the TITLES, stop words, ids and numbers left out, and of title + the first words of the
 * ask. The numbers are computed by `tests/unit/daemon/near.test.ts`; none is written here from memory.
 */

/** What is compared of one item. */
export interface NearText {
  readonly title: string;
  /** The ask (premise), read up to {@link ASK_WORDS_READ} characters. */
  readonly ask: string;
}

/** An open item the new one is compared with. */
export interface NearCandidate extends NearText {
  readonly id: string;
  /** The ferret that raised it. */
  readonly from: string | undefined;
  /** The card it is about (`F12`), when it is about one. */
  readonly card: string | undefined;
  /** An agenda written as an item (it has a page): its sentences name the `fy agenda` verbs, not `fy agenda doc`. */
  readonly page?: boolean;
  /** The owner answered it (it sleeps, with or without a result on it): near only when the new one is the very same question ({@link sameQuestion}). */
  readonly answered?: boolean;
}

/** The new item. */
export interface NearNew extends NearText {
  readonly from: string;
  readonly card: string | undefined;
}

export interface NearVerdict {
  readonly item: NearCandidate;
  readonly score: number;
  /** Whose it is: the caller can rewrite it only when it is its own. */
  readonly own: boolean;
}

const ASK_WORDS_READ = 300;

// Only compared, never stored: a plain cut is fine.
const head = (words: string): string => words.slice(0, ASK_WORDS_READ);
/** Titles this near are the same question. */
const NEAR_SCORE = 0.6;
/** On the same card, the same kind of thing needs less. */
const NEAR_SCORE_SAME_CARD = 0.3;

const STOP = new Set(
  'a an and are as at be by do does for from has have how i in is it its of on or our should that the their then there these this those to us we what when where which who will with you your can could would shall may might must not no yes so if than too very'.split(
    ' ',
  ),
);

/** The meaningful words of a text: lowercase, ids (`^A12`, `&F12`, `#3`), backticked text, numbers and stop words removed. */
export function wordsOf(text: string): readonly string[] {
  const plain = text
    .toLowerCase()
    .replace(/`[^`]*`/gu, ' ')
    .replace(/[\^&#!%@][a-z]?\d+(?::\w+)?/gu, ' ')
    .replace(/[^a-z0-9]+/gu, ' ');
  const seen = new Set<string>();
  for (const word of plain.split(' ')) {
    if (word === '' || STOP.has(word) || /^\d+$/u.test(word)) continue;
    seen.add(word);
  }
  return [...seen];
}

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

/** What a title NAMES and {@link wordsOf} leaves out: numbers, versions, ids, backticked text, words not in plain letters. */
function namesOf(title: string): readonly string[] {
  const text = title.toLowerCase();
  const quoted = text.match(/`[^`]*`/gu) ?? [];
  const tokens = text.match(/[\p{L}\p{N}]+(?:[._-][\p{L}\p{N}]+)*/gu) ?? [];
  return [...new Set([...quoted, ...tokens.filter(token => /[^a-z._-]/u.test(token))])];
}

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
    if (best === undefined || score > best.score) best = { item, score, own: item.from === created.from };
  }
  return best;
}

/**
 * The refusal sentence. Own item: the command that rewrites it. Another ferret's: whose it is and to tell that ferret, never a
 * command the daemon would refuse.
 */
export function nearSentence(
  verdict: NearVerdict,
  ref: string,
  binary = 'fy',
  noun: 'item' | 'topic' | 'agenda' = 'item',
  /** The door the writer used: an item file is added again and never through `topic new`; an old-shape topic or agenda keeps its own verb. */
  door: 'item' | 'old' = 'old',
): string {
  // As a command takes it: `^A12` is `A12`, a topic's `#T12` is `T12`.
  const id = ref.replace(/^[\^#]/u, '');
  const answered = verdict.item.answered === true;
  const what = `${ref} «${verdict.item.title}», which ${answered ? 'the owner already answered' : 'is open'}`;
  const read = noun === 'topic' ? 'topic show' : noun === 'agenda' ? 'agenda doc show' : 'agenda show';
  const write = noun === 'topic' ? 'topic put' : noun === 'agenda' ? 'agenda doc put' : 'agenda put';
  const again =
    door === 'item'
      ? 'add the item file again'
      : noun === 'topic'
        ? 'run topic new again'
        : noun === 'agenda'
          ? 'run agenda doc new again'
          : 'add it again';
  const ontoIt =
    door === 'item' && noun === 'topic' && verdict.own
      ? ` (or put the item on that topic: \`topic: ${id}\` instead of \`newTopic:\`)`
      : '';
  const rewrite = `${binary} ${read} ${id} --yaml > f; edit f; ${binary} ${write} ${id} --file f`;
  if (verdict.own && answered)
    return `This looks like ${what}. What came of it goes on it: ${binary} agenda done ${id} --result "<what came out>". Something NEW you need goes on it too, never beside it (${rewrite}). If it is a different question: ${again} with --new --reason "<why>".`;
  if (verdict.own)
    return `This looks like ${what}: rewrite it instead (${rewrite}). If it is a different ${noun === 'topic' ? 'topic' : 'question'}: ${again} with --new --reason "<why>"${ontoIt}.`;
  return `This looks like ${what}, and it is ${verdict.item.from ?? 'another ferret'}'s: you cannot rewrite it. Tell them (${binary} send ${verdict.item.from ?? '<ferret>'} "…"). If yours is different: ${again} with --new --reason "<why>".`;
}
