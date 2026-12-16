/**
 * WHEN HEARD WORDS ARE THE REPLY COMING BACK (voice echo fix). The phone's microphone can pick up the machine's own voice and
 * speech recognition turns it into words, MISHEARD ("blubber" → "blood rubber", "fur" → "for", "whole" → "hole"). Both ends
 * know the reply's text, so both ask this one question and agree. {@link splitEcho} answers one of three:
 *
 *   - `echo`    every word of the turn that carries meaning is the reply's: the page ignores it and the machine drops it.
 *   - `mixed`   the reply and the person, in one turn ("…all along the Pacific. No, Mario, not Maria. North America…"): `kept` is
 *               the person's words alone, original spelling and order, and that is all the page decides on and the machine sends.
 *   - `person`  nothing of the reply in it, or the reply's words are part of what the person said: the turn as it was heard.
 *
 * This is the BACKUP. The echo canceller and the double-talk gate are the main defence; text alone cannot tell a person who
 * repeats the reply's words from the reply heard back. So DROPPING A PERSON'S REAL WORDS IS WORSE THAN LETTING A LITTLE ECHO
 * THROUGH: WHEN UNSURE, SEND. The rule (review 3397 r3) is one alignment, not a list of examples:
 *
 *   A. ALIGNMENT. Heard words are echo only where they line up IN ORDER with one stretch of the reply. Inside that stretch the
 *      reply may lose an ordinary word now and then (recognition drops words: "lower floors" over "lower and upper floors"), but
 *      NEVER a LOCKED word: a reply that said "not", "2.5", "Marco" or "stop" where the heard words did not, was CHANGED by the
 *      person ("Do send the invoice" over "Do not send the invoice"), also between two runs side by side. A heard word that carries meaning and lines up with
 *      nothing is the person's, and decides by where it sits (a word or two inside or at the reply's edge: the whole turn is the
 *      person's; apart by a sentence break: only it is kept).
 *   B. WORD EQUALITY. Two words are the same when they are spelled the same, sound the same ({@link keyOf}: "whole" / "hole",
 *      "café" / "cafe"), or are STRONGLY alike by sound and keep their first letter ({@link STRONG}, 0.8, for words of four
 *      letters of sound; "warm" / "worm", "harbor" / "harbour"). "rename" / "remove", "deploy" / "destroy", "ship" / "skip",
 *      "charger" / "chart" are different words, wherever they sit. A LOCKED word is the same only as itself: a NUMBER (by its
 *      value: "forty five" = "45", "one hundred twenty five" = "125", "two point five" = "2.5" ≠ "2"), a NEGATION, a STOP word, and a NAME (a
 *      capital inside a sentence, or a capital starting one that is not a common word: "Marco" ≠ "Marcos", "Lily" ≠ "Lila").
 *      The reply's names are read from its own text ({@link echoWordsOf}), so "marcos" over "Marco." is a change too.
 *   C. CUTS. A stop phrase ("hold on", "shut up", "hang on", "wait a sec") is read as one locked unit before anything is lined
 *      up, and is the reply's only where the reply said the same phrase. A stop word or phrase said apart (a sentence break on
 *      each side) is the person's, never echo.
 *   D. MISHEARD ECHO is caught by B: the spelling is normalised (accents, case, punctuation) and sound-alike words that keep
 *      their first letter and are strongly alike pass. A slip that B cannot pass without breaking A-C is SENT (the cost).
 *
 * The reply's words are taken out of a turn only where they are clearly apart from the person's: at the turn's start or end,
 * six or more of them, or a sentence break between, or the person's words in the middle with the reply's on both sides, or
 * the person said only a stop word; between the person's words, only with a sentence break on both sides. A person who quotes
 * the reply inside one request ("Please do not open the staging database … after Noah signs off") is sent whole. A word of a
 * hesitation ("um") is neither the reply's nor the person's.
 *
 * FIRST, THE CHEAP CHECK: every heard word, as written, a word of one stretch of the reply in order, passing over at most
 * {@link EXACT_SLACK} of its ordinary words and none of its locked ones, with no stop word: echo.
 *
 * HOW A WORD IS MATCHED. Each word is reduced to a KEY, a rough spelling of its sound (letters and digits; a number is its value;
 * ph→f, ck→k, c→s before e/i/y else k, q→k, x→ks, z→s, wh→h before o else w, th→t; doubled LETTERS collapse, digits never). Two
 * keys are as alike as `1 − d / longer`, with `d` an edit distance whose changes cost less when the sounds are near: one vowel
 * for another 0.4; b/p, d/t, g/k, f/v, s/z and m/n 0.5; any other change 1. A word of one or two letters is the same only when
 * identical, and a key of three letters needs {@link MATCHED_SHORT}. A heard word may also be two reply words run together, or
 * two heard words one reply word (recognition splits and joins words: "blood rubber" / "blubber", "note book" / "notebook"); a
 * pair is joined only when both halves have three letters of sound, neither is locked, the join keeps the word's first AND last
 * letter, and neither half alone is already the word ({@link SAME}).
 *
 * HOW THE REPLY IS FOUND IN WHAT WAS HEARD. A local alignment over WORDS (Smith-Waterman): a match scores `sim − 0.55`, a heard
 * word with no partner −0.6 (−0.2 when it only repeats its neighbour, "all all"), an ordinary reply word with no partner −0.25,
 * a locked one cannot be passed over. A run is a stretch scoring at least {@link RUN_MIN}; runs are taken best first over heard
 * words not yet used, and a later run MAY reuse the reply's words (a reply heard back twice is still the reply). A heard word is
 * ECHO when it is matched inside a run, when it repeats an echo word beside it word for word ("very very"), or when it carries
 * on a run with the reply's very next words (just after it, or, exactly, at the turn's edge after a word or two of the
 * person's: "…the Pacific. Wait. coast"); a match by sound and a stutter never reach across a sentence break. The turn's last
 * word that carries meaning is the reply's by sound only when {@link STRONG}ly alike. A turn of at most {@link SHORT_TURN} words
 * with no run may still be ALL echo: every word matched, one of them exactly, at most one reply word missing ("dense for").
 *
 * KNOWN COST: a person who repeats the reply's words exactly, soon after it ("Green light" to "say green light to confirm"), is
 * the reply heard back as far as text can tell; only the audio defences can keep it. A change that keeps the sound ("look" /
 * "lock", "their" / "there"), or one strongly alike that keeps the first letter ("restore" / "restart", "close" / "clone"),
 * reads as the same word. Echo of a misheard locked word ("See otters" over "Sea otters", a garbled first word) is sent.
 *
 * Pure and total; each call keeps its own scores, so a pair of words is compared once, and a pair with different first letters
 * is never worked out. The words of the reply are given already read by {@link echoWordsOf}; the caller keeps the window of
 * them (the reply heard in the last {@link ECHO_TAIL_MS}, at most {@link ECHO_WORDS_KEPT} words).
 */
import { hasStopWord, isStopWordOnly, wordsOf } from './backchannel.ts';

/**
 * The phrases the matcher reads as one locked unit. Local to the matcher: what stops a reply is `backchannel.ts`, which this
 * file never widens (the matcher is log-only, so it must not change a single stop-word outcome).
 */
const STOP_PHRASES: readonly (readonly string[])[] = [
  ['hold', 'on'],
  ['hang', 'on'],
  ['shut', 'up'],
  ['wait', 'a', 'sec'],
  ['wait', 'a', 'second'],
  ['wait', 'a', 'moment'],
  ['wait', 'a', 'minute'],
];

/** How many words of `words` from `at` are one of `phrases`, word for word (0: none). */
const phraseAt = (words: readonly string[], at: number, phrases: readonly (readonly string[])[]): number =>
  phrases.find(phrase => phrase.every((word, step) => words[at + step] === word))?.length ?? 0;

/** How long after the reply's last sound its words still count as heard (reverb, the canceller's tail). */
export const ECHO_TAIL_MS = 2_000;
/** The most reply words remembered. */
export const ECHO_WORDS_KEPT = 120;

/**
 * THE EXACT-WORD CHECK (#3378), the one that DECIDES: heard words that are exactly a run of the reply's own words (read by
 * {@link wordsOf}), in order, are the reply coming back and are not sent. It is deliberately blunt (identical words only, never a
 * stop word, never one word alone), and unchanged. {@link splitEcho} below is the newer, fuzzier matcher; it is only measured.
 */
/** Reply words a run may skip between heard words: recognition drops a word now and then. */
const WINDOW_SLACK = 2;
/** Whether every heard word lies, in order, in the reply run that starts at `from` (its first word is the run's first). */
function runFrom(words: readonly string[], reply: readonly string[], from: number): boolean {
  const end = Math.min(reply.length, from + words.length + WINDOW_SLACK);
  let at = 1;
  // Taking the earliest match each time is optimal for "is it a subsequence", whatever the match rule is.
  for (let to = from + 1; to < end && at < words.length; to += 1) if (words[at] === reply[to]) at += 1;
  return at === words.length;
}

/** Whether `heard` (a turn's words, as the machine wrote them) is only the reply's own `spoken` words coming back. */
export function isEchoOf(heard: string, spoken: readonly string[]): boolean {
  const words = wordsOf(heard).filter(word => !FILLERS.has(word));
  // One word is a command or an answer; more than the reply could hold is a person.
  if (words.length < 2 || words.length > ECHO_WORDS_KEPT) return false;
  // A stop word or phrase always reaches barge-in, even when the reply said it too.
  if (hasStopWord(heard)) return false;
  const reply = spoken.length > ECHO_WORDS_KEPT ? spoken.slice(spoken.length - ECHO_WORDS_KEPT) : spoken;
  const first = words[0] ?? '';
  for (let from = 0; from < reply.length; from += 1)
    if (first === reply[from] && runFrom(words, reply, from)) return true;
  return false;
}

/** What recognition writes for a hesitation; it is neither echo nor not-echo. */
export const FILLERS: ReadonlySet<string> = new Set(['uh', 'um', 'er', 'mm']);
/** Joining words: left over beside the reply's words they carry no meaning of their own, so they need no evidence of echo. */
const JOINING: ReadonlySet<string> = new Set('a an the and or of to in on at for with so it is are'.split(' '));
/** Words that turn the meaning round: locked, never matched by sound and never passed over in the reply. */
const NEGATIONS: ReadonlySet<string> = new Set(
  'not no nor never none nothing nobody neither dont doesnt didnt cant cannot wont isnt arent wasnt werent shouldnt wouldnt couldnt havent hasnt hadnt aint'.split(
    ' ',
  ),
);
/** Common words that start a sentence with a capital without being a name: any other capitalised first word is locked. */
const COMMON: ReadonlySet<string> = new Set(
  `a an the this that these those there here then so and but or if when what which who whom whose why how where while i we you
  they it he she my our your their his her its is are was were be been do does did can could will would should shall may might
  must have has had please yes yeah yep no not ok okay sure right well oh hi hello thanks thank sorry now next first also just
  let lets after before once all some any each every both as at in on for to of with from by about maybe actually still even
  only again because since until though although instead otherwise however`
    .split(/\s+/u)
    .filter(each => each.length > 0),
);
/** A match scores its similarity minus this. */
const MATCH_FLOOR = 0.55;
/** A heard word with no partner in the reply. */
const SKIP_HEARD = 0.6;
/** A heard word that only repeats the word beside it ("all all"): recognition stutters, so it costs little to pass over. */
const SKIP_STUTTER = 0.2;
/** An ordinary reply word with no partner in the heard words (a locked one is never passed over). */
const SKIP_REPLY = 0.25;
/** The least score of a run of echo. */
const RUN_MIN = 1.2;
/** The least similarity at which a heard word is "the same word" as a reply word: run together (a join). */
const MATCHED = 0.5;
/** The same, one word to one word, when either key is three letters or fewer ("use" is not "are"). */
const MATCHED_SHORT = 0.6;
/** One word to one word of four letters of sound or more: a weaker likeness is a changed word ("rename" / "remove"). */
const STRONG = 0.8;
/** A word this alike its target already IS the target: it is not run together with a neighbour to match it. */
const SAME = 0.9;
/** Ordinary reply words the exact check may pass over between heard words: recognition drops a word now and then. */
const EXACT_SLACK = 2;
/** The most words of a turn that may be all echo with no run ("dense for"). */
const SHORT_TURN = 3;
/** The shortest key that may be one half of a joined pair. */
const JOIN_MIN = 3;
/** Echo words in one stretch that are clearly apart from the person's words beside them. */
const LONG_ECHO = 6;
/** The most words of the person's (that carry meaning) that read as a changed value inside or at the edge of the reply's. */
const CHANGED_VALUE = 2;
/** The most words a run is carried on by ({@link carryOn}), and the most of the person's it may step over at the turn's edge. */
const CARRY = 2;

export type EchoVerdict = 'echo' | 'mixed' | 'person';

export interface EchoSplit {
  readonly verdict: EchoVerdict;
  /** The person's words (original spelling and order) when `mixed`; the whole turn when `person`; empty when `echo`. */
  readonly kept: string;
}

// ─── reading text into words ───────────────────────────────────────────────────────────────────────────────────────────
const NUMBER_VALUES: ReadonlyMap<string, number> = new Map([
  ...'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
    .split(' ')
    .map((word, value) => [word, value] as const),
  ...'twenty thirty forty fifty sixty seventy eighty ninety'
    .split(' ')
    .map((word, at) => [word, (at + 2) * 10] as const),
  ['hundred', 100],
  ['thousand', 1_000],
  ['million', 1_000_000],
]);
const DIGIT = /\d/u;
/** A sentence ends in this gap between two words. */
const SENTENCE_BREAK = /[.?!;:]/u;
/** A number with a point or a separator is one word ("2.5", "1,000", "10:30"); any other word is letters, digits, apostrophes. */
const WORD = /\d+(?:[.,:]\d+)+|[\p{L}\p{N}'’]+/gu;

interface Word {
  /** Normalised: lower case, no accents or apostrophes; a number is its value in digits. */
  readonly word: string;
  /** Where its spelling begins and ends in the text. */
  readonly start: number;
  readonly end: number;
  /** A name: locked ({@link COMMON}). */
  readonly name: boolean;
  /** One word of a stop phrase: the phrase and its place in it ("hold on#0"), or empty. */
  readonly cut: string;
  /** A stop word or phrase said apart, a sentence break (or the turn's edge) on each side: the person's, never echo. */
  readonly apart: boolean;
}

const plain = (raw: string): string =>
  raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/gu, '')
    .replace(/^(\d{1,3}(?:,\d{3})+)$/u, all => all.replace(/,/gu, ''));

/** A whole number written as one word or plain digits. */
const numberOf = (word: string): number | undefined =>
  NUMBER_VALUES.get(word) ?? (/^\d+$/u.test(word) ? Number(word) : undefined);

/**
 * Number words run together into one value, as said: "twenty five" 25, "one hundred and twenty" 120, "2 thousand 5 hundred"
 * 2500, "two point five" 2.5 (as the reply's voice reads "2.5"). A word joins only where it fits the number so far, and never
 * across a sentence break ("forty. Two" is 40 and 2).
 */
function numbersOf(text: string, words: readonly Word[]): Word[] {
  const out: Word[] = [];
  const plainGap = (left: Word | undefined, right: Word | undefined): boolean =>
    left !== undefined && right !== undefined && /^[\s-]*$/u.test(text.slice(left.end, right.start));
  for (let at = 0; at < words.length; ) {
    const first = words[at];
    const firstValue = first === undefined ? undefined : numberOf(first.word);
    if (first === undefined || firstValue === undefined) {
      if (first !== undefined) out.push(first);
      at += 1;
      continue;
    }
    let total = 0;
    let current = 0;
    // Set by `take`: widened so the checks below are not narrowed to its first value.
    let last = 'unit' as 'unit' | 'tens' | 'scale';
    const take = (value: number): void => {
      if (value === 100) [current, last] = [(current || 1) * 100, 'scale'];
      else if (value >= 1_000) [total, current, last] = [total + (current || 1) * value, 0, 'scale'];
      else [current, last] = [current + value, value >= 20 && value <= 90 && value % 10 === 0 ? 'tens' : 'unit'];
    };
    const fits = (value: number): boolean =>
      value === 100
        ? current >= 1 && current <= 99 && last !== 'scale'
        : value >= 1_000
          ? current > 0 && value > total
          : last === 'scale'
            ? value < 100
            : last === 'tens' && value >= 1 && value <= 9;
    take(firstValue);
    let next = at + 1;
    for (;;) {
      const word = words[next];
      const value = word === undefined ? undefined : numberOf(word.word);
      if (plainGap(words[next - 1], word) && value !== undefined && fits(value)) {
        take(value);
        next += 1;
        continue;
      }
      // "one hundred and twenty": an "and" after a hundred or a thousand, before the rest of the number.
      const after = words[next + 1];
      const afterValue = after === undefined ? undefined : numberOf(after.word);
      if (
        last === 'scale' &&
        word?.word === 'and' &&
        plainGap(words[next - 1], word) &&
        plainGap(word, after) &&
        afterValue !== undefined &&
        fits(afterValue)
      ) {
        take(afterValue);
        next += 2;
        continue;
      }
      break;
    }
    // "point" and single digits after a whole number: its decimals.
    let decimals = '';
    if (words[next]?.word === 'point' && plainGap(words[next - 1], words[next])) {
      let digitAt = next + 1;
      for (;;) {
        const digit = numberOf(words[digitAt]?.word ?? '');
        if (digit === undefined || digit > 9 || !plainGap(words[digitAt - 1], words[digitAt])) break;
        decimals += String(digit);
        digitAt += 1;
      }
      if (decimals !== '') next = digitAt;
    }
    const end = words[next - 1]?.end ?? first.end;
    const whole = next === at + 1 ? String(firstValue) : String(total + current);
    out.push({ ...first, word: decimals === '' ? whole : `${whole}.${decimals}`, end, name: false });
    at = next;
  }
  return out;
}

/** The words of a text: normalised, numbers read as one value, names and stop phrases found. */
function readWords(text: string): readonly Word[] {
  const found: Word[] = [];
  const capital: boolean[] = [];
  for (const match of text.matchAll(WORD)) {
    const word = plain(match[0]);
    if (word.length === 0) continue;
    found.push({ word, start: match.index, end: match.index + match[0].length, name: false, cut: '', apart: false });
    capital.push(/^\p{Lu}/u.test(match[0]));
  }
  const capitals = new Set(found.filter((_, at) => capital[at] === true).map(each => each.start));
  const words = numbersOf(text, found);
  const broken = (at: number): boolean =>
    at <= 0 || at >= words.length || SENTENCE_BREAK.test(text.slice(words[at - 1]?.end ?? 0, words[at]?.start ?? 0));
  const plainWords = words.map(each => each.word);
  const cuts = words.map(() => '');
  const aparts = words.map(() => false);
  for (let at = 0; at < words.length; at += 1) {
    const length = phraseAt(plainWords, at, STOP_PHRASES) || (hasStopWord(plainWords[at] ?? '') ? 1 : 0);
    if (length === 0) continue;
    const phrase = plainWords.slice(at, at + length).join(' ');
    for (let step = 0; step < length; step += 1) {
      if (length > 1) cuts[at + step] = `${phrase}#${step}`;
      aparts[at + step] = broken(at) && broken(at + length);
    }
    at += length - 1;
  }
  return words.map((each, at) => ({
    ...each,
    name:
      capitals.has(each.start) &&
      !DIGIT.test(each.word) &&
      !/^i(m|ll|d|ve)?$/u.test(each.word) &&
      (!broken(at) || !COMMON.has(each.word)),
    cut: cuts[at] ?? '',
    apart: aparts[at] ?? false,
  }));
}

/**
 * The reply's words as {@link splitEcho} reads them: normalised, a number as one value (never run across a sentence break),
 * and a name with its capital, so the reply's names are locked too. Read each piece of the reply on its own.
 */
export function echoWordsOf(text: string): readonly string[] {
  return readWords(text).map(each =>
    each.name ? `${each.word.charAt(0).toUpperCase()}${each.word.slice(1)}` : each.word,
  );
}

// ─── the sound of a word ───────────────────────────────────────────────────────────────────────────────────────────────
/** A rough spelling of how a word sounds. A number (digits) is its value, never respelled or collapsed. */
function keyOf(word: string): string {
  if (DIGIT.test(word)) return word;
  const sounds = word
    .replace(/ph/gu, 'f')
    .replace(/ck/gu, 'k')
    .replace(/wh(?=o)/gu, 'h')
    .replace(/wh/gu, 'w')
    .replace(/th/gu, 't')
    .replace(/c(?=[eiy])/gu, 's')
    .replace(/c/gu, 'k')
    .replace(/q/gu, 'k')
    .replace(/x/gu, 'ks')
    .replace(/z/gu, 's');
  return sounds.replace(/(\p{L})\1+/gu, '$1');
}

/** What changing one letter (code below 128) into another costs: nothing, a near sound (one vowel for another 0.4; b/p, d/t,
 * g/k, f/v, s/z, m/n 0.5), or a whole letter. Built once; a letter outside the table costs a whole letter. */
const CHANGE: Float64Array = (() => {
  const table = new Float64Array(128 * 128).fill(1);
  for (let code = 0; code < 128; code += 1) table[code * 128 + code] = 0;
  const vowels = [...'aeiou'].map(letter => letter.charCodeAt(0));
  for (const from of vowels) for (const to of vowels) if (from !== to) table[from * 128 + to] = 0.4;
  for (const [from, to] of ['bp', 'dt', 'gk', 'fv', 'sz', 'mn']) {
    const x = (from ?? '').charCodeAt(0);
    const y = (to ?? '').charCodeAt(0);
    table[x * 128 + y] = 0.5;
    table[y * 128 + x] = 0.5;
  }
  return table;
})();

const change = (from: number, to: number): number =>
  from === to ? 0 : from < 128 && to < 128 ? (CHANGE[from * 128 + to] ?? 1) : 1;

/**
 * The weighted edit distance between two keys (two rows; the keys are short). Past `limit` it stops and says `Infinity`: a
 * row's least cost never falls, so a pair already too far apart is not worked out to the end.
 */
function distance(first: string, second: string, limit: number): number {
  const width = second.length + 1;
  let previous = new Float64Array(width);
  let current = new Float64Array(width);
  for (let col = 0; col < width; col += 1) previous[col] = col;
  for (let row = 1; row <= first.length; row += 1) {
    current[0] = row;
    const letter = first.charCodeAt(row - 1);
    let least = row;
    for (let col = 1; col < width; col += 1) {
      const across = (previous[col] ?? 0) + 1;
      const down = (current[col - 1] ?? 0) + 1;
      const swap = (previous[col - 1] ?? 0) + change(letter, second.charCodeAt(col - 1));
      const cost = across < down ? (across < swap ? across : swap) : down < swap ? down : swap;
      current[col] = cost;
      if (cost < least) least = cost;
    }
    if (least > limit) return Number.POSITIVE_INFINITY;
    [previous, current] = [current, previous];
  }
  return previous[second.length] ?? 0;
}

/** How alike two keys sound, 0 to 1; 0 below `least`. */
function alike(first: string, second: string, least: number): number {
  if (first === second) return 1;
  if (first.length === 0 || second.length === 0) return 0;
  const longer = Math.max(first.length, second.length);
  // The most change `least` allows (a hair over, so "coast" / "cost", exactly 0.8, is not lost to rounding).
  const room = longer * (1 - least) + 1e-9;
  // `d` is at least the difference in length: a pair that cannot reach `least` is not worth the distance.
  if (longer - Math.min(first.length, second.length) > room) return 0;
  const d = distance(first, second, room);
  return d > room ? 0 : 1 - d / longer;
}

/**
 * A name's ending changed: the two spellings agree up to their last letter or two, and one of them ends in a vowel ("Maria" /
 * "Mario", "Julia" / "Julian", "Paul" / "Paula"). A plural "s" is the same word heard ("otter" / "otters").
 */
function endChanged(first: string, second: string): boolean {
  const [shorter, longer] = first.length <= second.length ? [first, second] : [second, first];
  if (shorter.length < 4 || longer === `${shorter}s`) return false;
  let same = 0;
  while (same < shorter.length && shorter[same] === longer[same]) same += 1;
  return longer.length + shorter.length - 2 * same <= 2 && (/[aeio]$/u.test(shorter) || /[aeio]$/u.test(longer));
}

// ─── the two sides and their scores ────────────────────────────────────────────────────────────────────────────────────
interface Sides {
  readonly heard: readonly Word[];
  /** The reply's words, lower case. */
  readonly reply: readonly string[];
  readonly heardKeys: readonly string[];
  readonly replyKeys: readonly string[];
  /** Locked: a number, a negation, a stop word or phrase, a name. Never matched by sound; a locked reply word never passed over. */
  readonly heardLocked: readonly boolean[];
  readonly replyLocked: readonly boolean[];
  /** A stop phrase's word: the phrase and its place, or empty. */
  readonly replyCut: readonly string[];
  /** May be one half of a joined pair. */
  readonly heardJoins: readonly boolean[];
  readonly replyJoins: readonly boolean[];
}

const lockedWord = (word: string): boolean => DIGIT.test(word) || NEGATIONS.has(word) || hasStopWord(word);

function sidesOf(heard: readonly Word[], given: readonly string[]): Sides {
  const reply = given.map(word => word.toLowerCase());
  const heardKeys = heard.map(each => keyOf(each.word));
  const replyKeys = reply.map(keyOf);
  const replyCut = reply.map(() => '');
  for (let at = 0; at < reply.length; at += 1) {
    const length = phraseAt(reply, at, STOP_PHRASES);
    const phrase = reply.slice(at, at + length).join(' ');
    for (let step = 0; step < length; step += 1) replyCut[at + step] = `${phrase}#${step}`;
    at += Math.max(0, length - 1);
  }
  const heardLocked = heard.map(each => each.name || each.cut !== '' || each.apart || lockedWord(each.word));
  const replyLocked = given.map(
    (word, at) => /^\p{Lu}/u.test(word) || replyCut[at] !== '' || lockedWord(reply[at] ?? ''),
  );
  return {
    heard,
    reply,
    heardKeys,
    replyKeys,
    heardLocked,
    replyLocked,
    replyCut,
    heardJoins: heardKeys.map((key, at) => !(heardLocked[at] ?? true) && key.length >= JOIN_MIN),
    replyJoins: replyKeys.map((key, at) => !(replyLocked[at] ?? true) && key.length >= JOIN_MIN),
  };
}

/**
 * Scores of one call, every pair worked out once and up front: one heard word to one reply word (`ones`, 0 when not alike), and
 * the two joins (`heardPairs`: heard words `h - 1` and `h` against reply word `r`; `replyPairs`: heard word `h` against reply
 * words `r - 1` and `r`; -1 when not a join, or not alike), each at `h * m + r`. Only a pair that could be alike is worked out at all: the same
 * first letter, or the same key.
 */
interface Scores {
  readonly ones: Float64Array;
  readonly heardPairs: Float64Array;
  readonly replyPairs: Float64Array;
  one(heard: number, reply: number): number;
}

/** A word heard by sound keeps its first letter, as written: "disable" is not "enable". */
const sameStart = (heard: string, reply: string): boolean => heard.charCodeAt(0) === reply.charCodeAt(0);
/** A join explains a split word, so it keeps the last letter too ("blood rubber" / "blubber"): "Mario" is not "Maria then". */
const sameEnd = (from: string, to: string): boolean =>
  from.charCodeAt(from.length - 1) === to.charCodeAt(to.length - 1);

/** How alike heard word `h` is to reply word `r` (B). */
function oneOf(sides: Sides, h: number, r: number): number {
  const heard = sides.heard[h];
  const reply = sides.reply[r] ?? '';
  if (heard === undefined) return 0;
  const heardKey = sides.heardKeys[h] ?? '';
  const replyKey = sides.replyKeys[r] ?? '';
  // A locked word first, before any key: a stop phrase only as the same phrase, any other only by its spelling (a number's
  // spelling is its value).
  if (heard.cut !== '' || sides.replyCut[r] !== '') return heard.cut === sides.replyCut[r] ? 1 : 0;
  if (heard.apart) return 0;
  if (heard.word === reply) return 1;
  if (sides.heardLocked[h] === true || sides.replyLocked[r] === true || heard.word.length <= 2 || reply.length <= 2)
    return 0;
  if (heardKey === replyKey) return 1;
  if (!sameStart(heard.word, reply) || endChanged(heard.word, reply)) return 0;
  return alike(heardKey, replyKey, Math.min(heardKey.length, replyKey.length) > 3 ? STRONG : MATCHED_SHORT);
}

function scoresOf(sides: Sides): Scores {
  const n = sides.heard.length;
  const m = sides.reply.length;
  const ones = new Float64Array(n * m);
  const heardPairs = new Float64Array(n * m).fill(-1);
  const replyPairs = new Float64Array(n * m).fill(-1);
  const byFirst = new Map<string, number[]>();
  const byKey = new Map<string, number[]>();
  const add = (map: Map<string, number[]>, key: string, r: number): void => {
    const list = map.get(key);
    if (list === undefined) map.set(key, [r]);
    else list.push(r);
  };
  sides.reply.forEach((word, r) => {
    add(byFirst, word.charAt(0), r);
    add(byKey, sides.replyKeys[r] ?? '', r);
  });
  const heardWord = (h: number): string => sides.heard[h]?.word ?? '';
  for (let h = 0; h < n; h += 1) {
    for (const r of byFirst.get(heardWord(h).charAt(0)) ?? []) ones[h * m + r] = oneOf(sides, h, r);
    for (const r of byKey.get(sides.heardKeys[h] ?? '') ?? []) ones[h * m + r] = oneOf(sides, h, r);
  }
  // A join: neither half locked or short, the first letter and the last kept, and neither half alone already the word.
  for (let h = 0; h < n; h += 1) {
    if (sides.heardJoins[h] !== true) continue;
    const word = heardWord(h);
    if (h >= 1 && sides.heardJoins[h - 1] === true) {
      const joined = `${sides.heardKeys[h - 1]}${sides.heardKeys[h]}`;
      for (const r of byFirst.get(heardWord(h - 1).charAt(0)) ?? []) {
        const alone = Math.max(ones[(h - 1) * m + r] ?? 0, ones[h * m + r] ?? 0);
        const sim =
          sides.replyJoins[r] === true && sameEnd(word, sides.reply[r] ?? '') && alone < SAME
            ? alike(joined, sides.replyKeys[r] ?? '', MATCHED)
            : 0;
        if (sim > 0) heardPairs[h * m + r] = sim;
      }
    }
    for (const before of byFirst.get(word.charAt(0)) ?? []) {
      const r = before + 1;
      if (r >= m || sides.replyJoins[before] !== true || sides.replyJoins[r] !== true) continue;
      const alone = Math.max(ones[h * m + before] ?? 0, ones[h * m + r] ?? 0);
      const sim =
        sameEnd(sides.reply[r] ?? '', word) && alone < SAME
          ? alike(sides.heardKeys[h] ?? '', `${sides.replyKeys[before]}${sides.replyKeys[r]}`, MATCHED)
          : 0;
      if (sim > 0) replyPairs[h * m + r] = sim;
    }
  }
  const one = (h: number, r: number): number => (h >= 0 && h < n && r >= 0 && r < m ? (ones[h * m + r] ?? 0) : 0);
  return { ones, heardPairs, replyPairs, one };
}

// ─── the alignment ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Step = 'one' | 'two-heard' | 'two-reply' | 'skip-heard' | 'skip-reply';

interface Run {
  readonly score: number;
  /** Heard word indices matched to reply words. */
  readonly matched: readonly number[];
  /** How many of them are the very same word. */
  readonly exact: number;
  /** How alike each heard word aligned alone is to its reply word. */
  readonly sims: ReadonlyMap<number, number>;
  /** The first and last heard and reply word the run spans. */
  readonly heardLow: number;
  readonly heardHigh: number;
  readonly replyLow: number;
  readonly replyHigh: number;
}

const STEPS: readonly Step[] = ['one', 'two-heard', 'two-reply', 'skip-heard', 'skip-reply'];

/**
 * Every run of the reply in the heard words, best first; no heard word is in two, a reply word may be. One grid is kept from
 * run to run (Waterman-Eggert): once a run's heard words are used, only the rows after it are worked out again, and only until
 * two rows come out as they were.
 */
function runsOf(sides: Sides, scores: Scores): readonly Run[] {
  const n = sides.heard.length;
  const m = sides.reply.length;
  const width = m + 1;
  const grid = new Float64Array((n + 1) * width);
  const how = new Int8Array((n + 1) * width).fill(-1);
  const rowBest = new Float64Array(n + 1);
  const rowAt = new Int32Array(n + 1);
  const used = new Uint8Array(n);
  const { ones, heardPairs, replyPairs } = scores;
  const word = (at: number): string | undefined => sides.heard[at]?.word;
  const skipCost = sides.heard.map((each, at) =>
    each.word === word(at - 1) || each.word === word(at + 1) ? SKIP_STUTTER : SKIP_HEARD,
  );
  // A locked reply word is never passed over: the heard words that went on past it changed it.
  const passable = Uint8Array.from(sides.replyLocked, locked => (locked ? 0 : 1));
  // A row with no step that scores above nothing by itself stays all nothing after a row of nothing: it is not worked out.
  const starts = Uint8Array.from(sides.heard, (_, h) => {
    for (let r = 0; r < m; r += 1) {
      const at = h * m + r;
      if ((ones[at] ?? 0) > MATCH_FLOOR || (heardPairs[at] ?? -1) >= 0 || (replyPairs[at] ?? -1) > MATCH_FLOOR)
        return 1;
    }
    return 0;
  });
  /** Works out row `i` (heard word `i - 1`), best of the five steps per cell (ties to the earlier); whether a cell changed. */
  const fill = (i: number): boolean => {
    const h = i - 1;
    const row = i * width;
    const up = row - width;
    const live = used[h] === 0 && (starts[h] === 1 || (rowBest[i - 1] ?? 0) > 0);
    // Nothing, and already nothing: unchanged.
    if (!live && (rowBest[i] ?? 0) === 0) return false;
    const pairOk = live && i >= 2 && used[h - 1] === 0;
    const skip = skipCost[h] ?? SKIP_HEARD;
    let changed = false;
    let best = 0;
    let bestAt = 0;
    for (let j = 1; j <= m; j += 1) {
      let top = 0;
      let step = -1;
      if (live) {
        const at = h * m + j - 1;
        const one = (grid[up + j - 1] ?? 0) + (ones[at] ?? 0) - MATCH_FLOOR;
        if (one > top) {
          top = one;
          step = 0;
        }
        const joinedHeard = pairOk ? (heardPairs[at] ?? -1) : -1;
        const byHeard = (grid[up - width + j - 1] ?? 0) + joinedHeard - MATCH_FLOOR;
        if (joinedHeard >= 0 && byHeard > top) {
          top = byHeard;
          step = 1;
        }
        const joinedReply = j >= 2 ? (replyPairs[at] ?? -1) : -1;
        const byReply = (grid[up + j - 2] ?? 0) + joinedReply - MATCH_FLOOR;
        if (joinedReply >= 0 && byReply > top) {
          top = byReply;
          step = 2;
        }
        const passHeard = (grid[up + j] ?? 0) - skip;
        if (passHeard > top) {
          top = passHeard;
          step = 3;
        }
        const passReply = (grid[row + j - 1] ?? 0) - SKIP_REPLY;
        if (passable[j - 1] === 1 && passReply > top) {
          top = passReply;
          step = 4;
        }
      }
      if (grid[row + j] !== top || how[row + j] !== step) {
        changed = true;
        grid[row + j] = top;
        how[row + j] = step;
      }
      if (top > best) {
        best = top;
        bestAt = row + j;
      }
    }
    rowBest[i] = best;
    rowAt[i] = bestAt;
    return changed;
  };
  const traceback = (bestAt: number, score: number): Run => {
    const matched: number[] = [];
    const sims = new Map<number, number>();
    let exact = 0;
    let i = Math.floor(bestAt / width);
    let j = bestAt % width;
    const heardHigh = i - 1;
    const replyHigh = j - 1;
    let heardLow = heardHigh;
    let replyLow = replyHigh;
    while (i > 0 && j > 0 && (grid[i * width + j] ?? 0) > 0) {
      const step = STEPS[how[i * width + j] ?? -1];
      if (step === undefined) break;
      const h = i - 1;
      const r = j - 1;
      if (step === 'skip-heard') {
        heardLow = h;
        i -= 1;
      } else if (step === 'skip-reply') {
        replyLow = r;
        j -= 1;
      } else {
        const sim = (step === 'one' ? ones : step === 'two-heard' ? heardPairs : replyPairs)[h * m + r] ?? 0;
        const span = step === 'two-heard' ? [h - 1, h] : [h];
        if (sim >= MATCHED) matched.push(...span);
        if (sim === 1) exact += 1;
        if (step === 'one') sims.set(h, sim);
        heardLow = span[0] ?? h;
        replyLow = step === 'two-reply' ? r - 1 : r;
        i -= span.length;
        j -= step === 'two-reply' ? 2 : 1;
      }
    }
    return { score, matched, exact, sims, heardLow, heardHigh, replyLow, replyHigh };
  };
  const bestRow = (): number => {
    let at = 0;
    for (let i = 1; i <= n; i += 1) if ((rowBest[i] ?? 0) > (rowBest[at] ?? 0)) at = i;
    return at;
  };
  for (let i = 1; i <= n; i += 1) fill(i);
  const runs: Run[] = [];
  for (;;) {
    const at = bestRow();
    const score = rowBest[at] ?? 0;
    if (score < RUN_MIN - Number.EPSILON) break;
    const run = traceback(rowAt[at] ?? 0, score);
    runs.push(run);
    for (let each = run.heardLow; each <= run.heardHigh; each += 1) used[each] = 1;
    let quiet = 0;
    for (let i = run.heardLow + 1; i <= n && quiet < 2; i += 1) {
      const changed = fill(i);
      if (i > run.heardHigh + 1) quiet = changed ? 0 : quiet + 1;
    }
  }
  if (runs.length > 0 || n > SHORT_TURN) return runs;
  // A short turn with no run may still be ALL echo: every word matched, one exactly, at most one reply word missing.
  const at = bestRow();
  const score = rowBest[at] ?? 0;
  const whole = score > 0 ? traceback(rowAt[at] ?? 0, score) : undefined;
  return whole !== undefined &&
    whole.matched.length === n &&
    whole.exact >= 1 &&
    whole.replyHigh - whole.replyLow + 1 <= n + 1
    ? [whole]
    : [];
}

/**
 * Whether every heard word, as written (a number by its value), is a word of one stretch of the reply, in order, that passes
 * over at most {@link EXACT_SLACK} of the reply's ordinary words and none of its locked ones. Taking the earliest match each
 * time is optimal for "is it a subsequence"; the work is the reply's length times the turn's, with no scores.
 */
function exactEcho(sides: Sides): boolean {
  const n = sides.heard.length;
  const m = sides.reply.length;
  const same = (h: number, r: number): boolean => sides.heard[h]?.word === sides.reply[r];
  for (let from = 0; from < m; from += 1) {
    if (!same(0, from)) continue;
    const end = Math.min(m, from + n + EXACT_SLACK);
    let at = 1;
    for (let to = from + 1; to < end && at < n; to += 1) {
      if (same(at, to)) at += 1;
      else if (sides.replyLocked[to] === true) break;
    }
    if (at === n) return true;
  }
  return false;
}

// ─── which words are the reply's ───────────────────────────────────────────────────────────────────────────────────────
/** Whether a sentence ends between heard words `left` and `right`. */
type Broken = (left: number, right: number) => boolean;

/** Each heard word that has its own evidence of being the reply's. */
function echoOf(sides: Sides, scores: Scores, runs: readonly Run[], broken: Broken): readonly boolean[] {
  const n = sides.heard.length;
  const echo = sides.heard.map(() => false);
  for (const run of runs) for (const each of run.matched) echo[each] = true;
  for (const run of runs) carryOn(sides, scores, run, echo, broken);
  // A word that repeats an echo word beside it word for word, in the same sentence, is a stutter of it ("very very", "all
  // all"); "…was no. No." is an answer, and "Ana, Anna" two people.
  const word = (at: number): string | undefined => sides.heard[at]?.word;
  for (let again = true; again; ) {
    again = false;
    for (let at = 0; at < n; at += 1) {
      if (echo[at] === true || sides.heard[at]?.apart === true) continue;
      if (
        (echo[at - 1] === true && word(at) === word(at - 1) && !broken(at - 1, at)) ||
        (echo[at + 1] === true && word(at) === word(at + 1) && !broken(at, at + 1))
      ) {
        echo[at] = true;
        again = true;
      }
    }
  }
  return echo;
}

const stopWord = (word: string | undefined): boolean => word !== undefined && hasStopWord(word);

/**
 * Carries a run on with the reply's next words (and back with its words before). Just beside the run, up to {@link CARRY}
 * matched words (by sound only inside one sentence); and at the turn's edge, after up to {@link CARRY} words of the person's,
 * the reply's next words exactly ("…the Pacific. Wait. coast").
 */
function carryOn(sides: Sides, scores: Scores, run: Run, echo: boolean[], broken: Broken): void {
  const n = sides.heard.length;
  const m = sides.reply.length;
  for (const way of [1, -1] as const) {
    const heardEdge = way === 1 ? run.heardHigh : run.heardLow;
    const replyEdge = way === 1 ? run.replyHigh : run.replyLow;
    const inTurn = (h: number): boolean => h >= 0 && h < n;
    const inReply = (r: number): boolean => r >= 0 && r < m;
    const free = (h: number): boolean =>
      inTurn(h) && echo[h] !== true && !stopWord(sides.heard[h]?.word) && sides.heard[h]?.cut === '';
    const crosses = (h: number): boolean => (way === 1 ? broken(h - 1, h) : broken(h, h + 1));
    const carries = (h: number, r: number): boolean => {
      const sim = scores.one(h, r);
      return sim === 1 || (sim >= MATCHED && !crosses(h));
    };
    // Just beside: matched words of the reply's next words.
    let h = heardEdge + way;
    let r = replyEdge + way;
    let carried = 0;
    while (carried < CARRY && free(h) && inReply(r) && carries(h, r)) {
      echo[h] = true;
      h += way;
      r += way;
      carried += 1;
    }
    if (carried > 0) continue;
    // After a word or two of the person's, the reply's next words exactly, up to the turn's edge. A cut said apart may stand
    // in for as many ordinary reply words ("The operator. Hold on. Until…" over "The operator held on until…").
    for (let gap = 1; gap <= CARRY; gap += 1) {
      const from = heardEdge + way * (gap + 1);
      let cut = true;
      for (let step = 1; step <= gap; step += 1) cut &&= sides.heard[heardEdge + way * step]?.apart === true;
      let replaced = 0;
      while (replaced < (cut ? gap : 0) && sides.replyLocked[replyEdge + way * (replaced + 1)] === false) replaced += 1;
      if (edgeCarry(sides, scores, echo, way, from, replyEdge, replaced, free)) break;
    }
  }
}

/** Marks the heard words from `from` to the turn's edge as echo when they are, exactly, the reply's next words past `replyEdge`,
 * after any number up to `replaced` of its words stood in for by the person's. */
function edgeCarry(
  sides: Sides,
  scores: Scores,
  echo: boolean[],
  way: 1 | -1,
  from: number,
  replyEdge: number,
  replaced: number,
  free: (h: number) => boolean,
): boolean {
  for (let skip = 0; skip <= replaced; skip += 1) {
    const words: number[] = [];
    let at = from;
    let to = replyEdge + way * (skip + 1);
    while (words.length < CARRY && free(at) && to >= 0 && to < sides.reply.length && scores.one(at, to) === 1) {
      words.push(at);
      at += way;
      to += way;
    }
    if (words.length > 0 && (at < 0 || at >= sides.heard.length)) {
      for (const each of words) echo[each] = true;
      return true;
    }
  }
  return false;
}

// ─── the person's words, as they were written ──────────────────────────────────────────────────────────────────────────
/** The heard text with only the words at `keep` left, each stretch whole and the punctuation left dangling trimmed. */
function keptText(text: string, words: readonly Word[], keep: ReadonlySet<number>): string {
  const stretches: string[] = [];
  let from: number | undefined;
  const close = (last: number): void => {
    if (from === undefined) return;
    const end = words[last + 1]?.start ?? text.length;
    const raw = text.slice(from, end);
    // Punctuation after a stretch that is followed by echo points at nothing now; the turn's own last stretch keeps its stop.
    stretches.push(last + 1 < words.length ? raw.replace(/[^\p{L}\p{N}]+$/u, '') : raw.trim());
    from = undefined;
  };
  words.forEach((word, index) => {
    if (keep.has(index)) from ??= word.start;
    else close(index - 1);
  });
  close(words.length - 1);
  return stretches.join(' ').replace(/^[^\p{L}\p{N}]+/u, '');
}

interface Stretch {
  /** The person's (carries meaning and is not echo) or the reply's. */
  readonly person: boolean;
  readonly low: number;
  readonly high: number;
}

/** The turn as alternating stretches: the person's (each holds a word that carries meaning) and the reply's (all the rest). */
function stretchesOf(sides: Sides, echo: readonly boolean[]): readonly Stretch[] {
  const n = sides.heard.length;
  const own = sides.heard.map(() => false);
  // A run of non-echo words is the person's when one of them carries meaning; joining words alone go with the reply's.
  for (let low = 0; low < n; ) {
    if (echo[low] === true) {
      low += 1;
      continue;
    }
    let high = low;
    while (high + 1 < n && echo[high + 1] !== true) high += 1;
    let meaningful = false;
    for (let at = low; at <= high; at += 1) meaningful ||= !JOINING.has(sides.heard[at]?.word ?? '');
    for (let at = low; at <= high; at += 1) own[at] = meaningful;
    low = high + 1;
  }
  const stretches: Stretch[] = [];
  for (let low = 0; low < n; ) {
    let high = low;
    while (high + 1 < n && own[high + 1] === own[low]) high += 1;
    stretches.push({ person: own[low] === true, low, high });
    low = high + 1;
  }
  return stretches;
}

/**
 * Whether `heard` (a turn's words, as the machine wrote them) is the reply's own `spoken` words coming back, the person's, or
 * both. `spoken` is the reply's words as {@link echoWordsOf} reads them. `kept` is what to act on: the person's words of a
 * `mixed` turn, the whole of a `person` turn, nothing of an `echo`.
 */
export function splitEcho(heard: string, spoken: readonly string[]): EchoSplit {
  const person: EchoSplit = { verdict: 'person', kept: heard.trim() };
  const all = readWords(heard);
  const words = all.filter(each => !FILLERS.has(each.word));
  // One word is a command or an answer; more than the reply could hold is a person; with no reply there is nothing to hear back.
  if (words.length < 2 || words.length > ECHO_WORDS_KEPT || spoken.length === 0) return person;
  const sides = sidesOf(
    words,
    spoken.length > ECHO_WORDS_KEPT ? spoken.slice(spoken.length - ECHO_WORDS_KEPT) : spoken,
  );
  // Every word the reply's own, in order, as written: echo, before anything is compared by sound (and cheaply).
  if (!hasStopWord(heard) && exactEcho(sides)) return { verdict: 'echo', kept: '' };
  const scores = scoresOf(sides);
  const runs = runsOf(sides, scores);
  if (runs.length === 0) return person;
  const n = words.length;
  // The turn's last word that carries meaning (a joining word after it is passed over: "the charger in"), matched by sound but
  // not strongly: a changed value, the turn stands whole.
  let last = n - 1;
  while (last > 0 && JOINING.has(words[last]?.word ?? '')) last -= 1;
  if (runs.some(run => (run.sims.get(last) ?? 1) < STRONG)) return person;
  const breakBetween = (left: number, right: number): boolean =>
    left >= 0 && right < n && SENTENCE_BREAK.test(heard.slice(words[left]?.end ?? 0, words[right]?.start ?? 0));
  // A, across runs: two runs side by side in one sentence of the heard words that jump over a locked reply word changed it.
  const ordered = [...runs].sort((a, b) => a.heardLow - b.heardLow);
  for (let at = 1; at < ordered.length; at += 1) {
    const left = ordered[at - 1];
    const right = ordered[at];
    if (left === undefined || right === undefined || right.heardLow !== left.heardHigh + 1) continue;
    if (breakBetween(left.heardHigh, right.heardLow)) continue;
    for (let r = left.replyHigh + 1; r < right.replyLow; r += 1) if (sides.replyLocked[r] === true) return person;
  }
  const echo = echoOf(sides, scores, runs, breakBetween);
  const stretches = stretchesOf(sides, echo);
  if (stretches.every(each => !each.person)) return { verdict: 'echo', kept: '' };

  const textOf = (stretch: Stretch): string =>
    words
      .slice(stretch.low, stretch.high + 1)
      .map(each => each.word)
      .join(' ');
  const meaningOf = (stretch: Stretch): number =>
    words.slice(stretch.low, stretch.high + 1).filter(each => !JOINING.has(each.word)).length;
  const runAt = (at: number): Run | undefined => runs.find(run => run.heardLow <= at && at <= run.heardHigh);

  // A word or two of the person's that change a value of the reply's words: the whole turn stands, with its context.
  for (const stretch of stretches) {
    if (!stretch.person || meaningOf(stretch) > CHANGED_VALUE) continue;
    // A cut beside the reply's words is the cut, unless it starts the turn joined to them ("Stop the staging cluster tonight").
    const lead = words[stretch.low];
    const cut = stopWord(lead?.word) || lead?.cut !== '';
    if (cut && !(stretch.low === 0 && lead?.apart === false)) continue;
    if (breakBetween(stretch.low - 1, stretch.low) || breakBetween(stretch.high, stretch.high + 1)) continue;
    const inside = runs.some(run => run.heardLow < stretch.low && stretch.high < run.heardHigh);
    // At the turn's edge, against reply words the reply goes on past ("send the invite to Mario" over "…to Maria, then…").
    const before = stretch.low === 0 ? runAt(stretch.high + 1) : undefined;
    const after = stretch.high === n - 1 ? runAt(stretch.low - 1) : undefined;
    const edge =
      (before !== undefined && before.replyLow > 0) ||
      (after !== undefined && after.replyHigh < sides.reply.length - 1);
    if (inside || edge) return person;
  }

  // The reply's words go only where they are clearly apart from the person's.
  const first = stretches[0];
  const lastStretch = stretches.at(-1);
  const personInMiddle = first?.person === false && lastStretch?.person === false;
  const stripped = new Set<number>();
  stretches.forEach((stretch, at) => {
    if (stretch.person) return;
    const left = stretches[at - 1];
    const right = stretches[at + 1];
    const long = stretch.high - stretch.low + 1 >= LONG_ECHO;
    let apart: boolean;
    // In the middle of the person's words, only between two sentence breaks: a long quote inside one request is part of it
    // ("Please do not open the staging database … after Noah signs off").
    if (left !== undefined && right !== undefined)
      apart = breakBetween(stretch.low - 1, stretch.low) && breakBetween(stretch.high, stretch.high + 1);
    else {
      const beside = left ?? right;
      apart =
        long ||
        personInMiddle ||
        (left !== undefined && breakBetween(stretch.low - 1, stretch.low)) ||
        (right !== undefined && breakBetween(stretch.high, stretch.high + 1)) ||
        (beside !== undefined && isStopWordOnly(textOf(beside)));
    }
    if (apart) for (let each = stretch.low; each <= stretch.high; each += 1) stripped.add(each);
  });
  if (stripped.size === 0) return person;

  // Keep the person's words, and a hesitation only where it sits between two of them.
  const keep = new Set<number>();
  let previous = false;
  const position = new Map(words.map((each, at) => [each, at] as const));
  const keptWord = all.map(each => {
    const at = position.get(each);
    return at === undefined ? undefined : !stripped.has(at);
  });
  keptWord.forEach((kept, at) => {
    if (kept === undefined) {
      const next = keptWord.slice(at + 1).find(each => each !== undefined);
      if (previous && next === true) keep.add(at);
      return;
    }
    previous = kept;
    if (kept) keep.add(at);
  });
  return { verdict: 'mixed', kept: keptText(heard, all, keep) };
}
