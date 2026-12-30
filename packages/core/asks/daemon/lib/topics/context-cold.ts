import { COMMIT_LABEL, type ItemDocument, needOf, paragraphs } from '../../../contract/v2/index.ts';

/**
 * CAN SOMEBODY WITH NO CLUE READ THIS ITEM? (owner point 112; 2026-12-26: "context should really give the person with NO CLUE what's happening
 * what's happening here"). The schema only sees that `now` says something before what they do; this sees that it is POOR, with plain rules and no model call: a program that costs nothing and answers the same way twice. It returns ONE sentence that says what
 * is missing, or `undefined` when the item may go. The route sends a poor item back to its ferret ONCE (`SentBack`), then lets it through, so a
 * rule that is wrong costs one more try, never a lost item. What it cannot see: whether the facts are true, or whether the "why now" is a good one.
 */
type Reading = Pick<ItemDocument, 'type' | 'title' | 'overview' | 'now' | 'options' | 'urgency'>;

/** What the item says before it says what they do: all of `now` but its last paragraph. */
const contextOf = (now: string): string => paragraphs(now).slice(0, -1).join('\n\n');
const askedIn = ({ title, overview, now }: Pick<Reading, 'title' | 'overview' | 'now'>): string =>
  `${title} ${(overview ?? []).map(line => line.text).join(' ')} ${needOf(now) ?? ''}`;

/** Words after which a reader who was not there understands nothing: they point at a place only the writer has seen. */
const POINTS_AWAY =
  /\b(as (we )?(discussed|said|agreed(?! with\b)|before|usual|mentioned)|see (above|below|the (chat|thread|earlier))|like last time|the usual|as you (know|saw|remember)|earlier today|in the other (chat|session))\b/iu;

/** A name only the project knows: an item or task number, a pull request number, a commit (a commit has a letter a-f AND a digit: a big number is a number). */
const BARE_REFERENCE = /(?:\b[ABCFIT][1-9]\d{1,5}\b|#\d{2,}|\bPR ?\d{2,}\b|\b[0-9a-f]{7,40}\b)/gu;
/** A found word of 7 to 40 hex signs is a commit only with a letter a-f AND a digit: a big number or a plain word is not. */
const isCommit = (word: string): boolean => /[a-f]/u.test(word) && /\d/u.test(word);
const isShaLike = (word: string): boolean => /^[0-9a-f]{7,40}$/u.test(word);

/** Short forms that anybody knows; every other ALL-CAPS word of three or more letters is one only the project knows. */
const KNOWN_SHORT = new Set([
  'API',
  'URL',
  'CPU',
  'RAM',
  'CSS',
  'HTML',
  'JSON',
  'YAML',
  'SSH',
  'TLS',
  'DNS',
  'PDF',
  'USB',
  'SQL',
  'GPU',
  'HTTP',
  'HTTPS',
  'LAN',
  'VPN',
  'CLI',
  'PWA',
  'CSV',
  'PNG',
  'JPG',
  'GIT',
  'NASA',
  'ESA',
  'USA',
  'FAQ',
  'SMS',
  'GPS',
  'LED',
  'PIN',
  'VAT',
  'NOT',
  'AND',
  'THE',
  'OK',
]);

/** What a person does not hold back: a sign-in, a password, a key, a code. The word is enough; a false match costs nothing. */
const NEVER_HELD =
  /\b(password|passkey|secret|token|api key|sign[- ]?in|log[- ]?in|2fa|one[- ]time code|verification code)\b/iu;

// A letter of Chinese, Japanese or Korean is a word of its own: those scripts do not put spaces between words.
const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}']+/gu) ?? [];
// A sentence ends at . ! ? (also the full stops of Chinese and Japanese) and at a new line, so a list of points is a list of sentences.
const sentences = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/u).filter(part => part.trim().length > 0);

const STOP = new Set([
  'the',
  'a',
  'an',
  'is',
  'are',
  'was',
  'were',
  'be',
  'to',
  'of',
  'in',
  'on',
  'for',
  'and',
  'or',
  'it',
  'this',
  'that',
  'we',
  'you',
  'i',
  'my',
  'your',
  'with',
  'at',
  'by',
  'as',
  'do',
  'does',
  'should',
  'can',
  'will',
  'so',
  'if',
  'not',
  'has',
  'have',
  'had',
  'from',
]);
const content = (text: string): Set<string> => new Set(words(text).filter(word => !STOP.has(word) && word.length > 2));

/** How much of `part` stands in `whole`: 1 when everything said is a repeat of it. */
const shareOf = (part: Set<string>, whole: Set<string>): number => {
  if (part.size === 0) return 0;
  let held = 0;
  for (const word of part) if (whole.has(word)) held += 1;
  return held / part.size;
};

/** Whether this item is never held back: urgent, or about a sign-in or a password. */
export function neverHeld(item: Pick<Reading, 'urgency' | 'title' | 'overview' | 'now'>): boolean {
  return (item.urgency ?? 0) >= 2 || NEVER_HELD.test(askedIn(item));
}

/**
 * How many things stand only by a number or a short code. A number with a plain word right before it ("the frame (task F1234)") is explained: it counts only
 * when no plain word stands before it other than task, item, PR (and the small words of a sentence).
 */
function bareReferences(text: string): number {
  // References are read in one pass: every run of spaces and new lines is one space first, and only the last 60 signs before a number are looked at.
  const context = text.replace(/\s+/gu, ' ');
  let bare = 0;
  for (const found of context.matchAll(BARE_REFERENCE)) {
    const word = found[0];
    if (isShaLike(word) && !isCommit(word)) continue;
    const before = context
      .slice(Math.max(0, (found.index ?? 0) - 60), found.index)
      .replace(/\s*\(?\s*(?:task|item|ticket|ask|pr|pull request)\s*$/iu, '');
    const last = before.match(/([\p{L}]+)\s*\(?\s*$/u)?.[1]?.toLowerCase();
    const explained = last !== undefined && !STOP.has(last) && !/[.!?]\s*$/u.test(before);
    if (!explained) bare += 1;
  }
  return bare;
}

export function contextTooPoor(item: Reading): string | undefined {
  if (item.type === 'got-it' || item.options?.some(option => option.label === COMMIT_LABEL)) return undefined;
  const context = contextOf(item.now);
  if (context === '' || neverHeld(item)) return undefined;
  const lines = sentences(context);
  const count = words(context).length;
  const say = (missing: string): string =>
    `now is too thin for somebody who knows nothing of it: ${missing}. Write it again, or send the same item once more and it goes through (\`fy agenda guide\` shows a good one)`;

  if (lines.length < 2 || count < 14)
    return say(
      'it is one short line; write what this is, what happened until now and why it comes up now, in 2 to 3 short sentences',
    );
  if (POINTS_AWAY.test(context))
    return say('it points at something the reader never saw ("as discussed", "see above"); write that thing out');
  // A number inside brackets after words that say what it is ("the frame (task F1234)") is explained.
  const references = bareReferences(context);
  if (references >= 2 || (references === 1 && count < 25))
    return say('it names things only by number or short code; say what each one is in words');
  const shorts = new Set((context.match(/\b[A-Z]{3,}\b(?!:)/gu) ?? []).filter(word => !KNOWN_SHORT.has(word)));
  // NASA, ESA and the like are said in passing: only from three different ones on does a text read as shorthand.
  if (shorts.size >= 3)
    return say(
      `short forms nobody told them (${[...shorts].slice(0, 3).join(', ')}); say what they stand for or leave them out`,
    );
  const asked = content(askedIn(item));
  if (shareOf(content(context), asked) >= 0.75)
    return say('it says again what the question says; write what it is about before the question, and why now');
  if (
    /^(it|they|he|she)\b|^(this|that|these|those)\s+(is|was|has|are|were|have|had|will|did|does)\b/iu.test(
      context.trim(),
    )
  )
    return say('it begins with "it" or "this" and nothing has been named yet; start with what the thing is');
  return undefined;
}

/**
 * The items sent back once. Bounded and held in memory: a restart forgets, which lets one more through, never one more refusal. Never a port that
 * persists, since "once" is a courtesy and not a record.
 */
export class SentBack {
  readonly #seen = new Set<string>();
  constructor(private readonly limit = 500) {}
  /** Whether this key was sent back before; it notes nothing. */
  has(key: string): boolean {
    return this.#seen.has(key);
  }
  /** `true` the first time this key is asked: send it back; `false` after: let it through. */
  first(key: string): boolean {
    if (this.#seen.has(key)) return false;
    if (this.#seen.size >= this.limit) this.#seen.delete(this.#seen.values().next().value as string);
    this.#seen.add(key);
    return true;
  }
}
