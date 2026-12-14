/**
 * WHEN HEARD WORDS ARE THE REPLY COMING BACK (voice echo fix). The phone's microphone can pick up the machine's own voice and
 * speech recognition turns it into words, MISHEARD ("blubber" → "blood rubber", "fur" → "for", "sea otter" → "these otter").
 * Both ends know the reply's text, so both ask this one question and agree. {@link splitEcho} answers one of three:
 *
 *   - `echo`    every word of the turn that carries meaning is the reply's: the page ignores it and the machine drops it.
 *   - `mixed`   the reply and the person, in one turn ("…all along the Pacific. No, Mario, not Maria. North America…"): `kept` is
 *               the person's words alone, original spelling and order, and that is all the page decides on and the machine sends.
 *   - `person`  nothing of the reply in it, or the reply's words are part of what the person said: the turn as it was heard.
 *
 * This is the BACKUP. The echo canceller and the double-talk gate are the main defence; text alone cannot tell a person who
 * repeats the reply's words from the reply heard back. So DROPPING A PERSON'S REAL WORDS IS WORSE THAN LETTING A LITTLE ECHO
 * THROUGH, and every doubt leans to `person`:
 *
 *   - A turn is dropped only when EVERY word that carries meaning has its own evidence of being the reply's. The only words that
 *     need none are a few joining words ("the", "of", "and"). One word of the person's left over ("Yes", "Continue", "Mario",
 *     "production") keeps the turn.
 *   - Some words change what is meant and are LOCKED: a number (compared by value, "forty" = "40", "twenty five" = "25", "80" ≠
 *     "800"), a negation ("not", "never", "don't"…), a stop word ("pause") and a name (a capital inside a sentence, "Karla"). A
 *     locked word is the reply's only when it is the same word, checked before any sound: a number by value, any other by its
 *     spelling ("Karla" is not "Carla"). It is never matched by sound, never run together with a neighbour, never taken as echo
 *     for being short.
 *   - A word matched by sound keeps its FIRST LETTER as written, so opposites and changed values never match ("disable" /
 *     "enable", "download" / "upload", "orders" / "users", "evening" / "morning"), and a name's changed ending never matches
 *     even without a capital ("Maria" / "Mario", "Julia" / "Julian"). The turn's last word that carries meaning is the reply's
 *     by sound only when it is {@link STRONG}ly alike; a weaker one is a changed value and the turn stands whole.
 *   - A word or two of the person's INSIDE the reply's words, or at their edge where the reply goes on ("switch to production
 *     then run" over "switch to staging, then run"; "send the invite to Mario" over "…to Maria, then…") is a changed value: the
 *     whole turn stands, because those words need the reply's words around them.
 *   - The reply's words are taken out of a turn only where they are clearly apart from the person's: at the turn's start or
 *     end, six or more of them, or a sentence break between, or the person's words in the middle with the reply's on both
 *     sides, or the person said only a stop word; between the person's words, only with a sentence break on both sides. A
 *     person who quotes the reply inside one request ("I would rather open the staging database tomorrow", "Please do not open
 *     the staging database and run the maintenance script after Noah signs off") is sent whole.
 *   - Words of a hesitation ("um") are neither the reply's nor the person's.
 *
 * FIRST, THE CHEAP CHECK: every heard word, as written, a word of one stretch of the reply in order passing over at most
 * {@link EXACT_SLACK} of its words ("lower floors" over "…the lower and upper floors…"), with no stop word: echo.
 *
 * HOW A WORD IS MATCHED. Each word is reduced to a KEY, a rough spelling of its sound (lower case; letters and digits; a number
 * word becomes its value in digits; ph→f, ck→k, c→s before e/i/y else k, q→k, x→ks, z→s, wh→w, th→t; doubled LETTERS collapse,
 * digits never). Two keys are as alike as `1 − d / longer`, with `d` an edit distance whose changes cost less when the sounds are
 * near: one vowel for another 0.4; b/p, d/t, g/k, f/v, s/z and m/n 0.5; any other change 1. A word of one or two letters, or a
 * locked word, is the same only when identical, and a key of three letters needs {@link MATCHED_SHORT}. A heard word is compared
 * with one reply word, or with two reply words run together, or two heard words run together with one reply word (recognition
 * splits and joins words); a pair is joined only when both halves have three letters of sound, neither is locked, the join
 * keeps the word's first AND last letter, and NEITHER HALF ALONE IS ALREADY THE WORD ({@link SAME}): a join explains a split,
 * it never stretches an exact word over the person's next ("Mario" is not "Maria then").
 *
 * HOW THE REPLY IS FOUND IN WHAT WAS HEARD. A local alignment over WORDS (Smith-Waterman): a match scores `sim − 0.55`, a heard
 * word with no partner −0.6 (it is the person's; −0.2 when it only repeats its neighbour, "all all"), a reply word with no
 * partner −0.25 (recognition drops words). A run is a stretch scoring at least {@link RUN_MIN}; runs are taken best first over
 * heard words not yet used, and a later run MAY reuse the reply's words (a reply heard back twice is still the reply). A heard
 * word is ECHO when it is matched (sim ≥ {@link MATCHED}) inside a run, when it repeats an echo word beside it ("very very"),
 * or when it carries on a run with the reply's very next words (just after it, or, exactly, at the turn's edge after a word or
 * two of the person's: "…the Pacific. Wait. coast"); a match by sound and a stutter never reach across a sentence break ("…was
 * no. No." is an answer). The FIRST word of a turn, before six or more of the reply's in the same sentence, that sounds somewhat
 * like the reply's word before them ({@link EDGE_ALIKE}: "these" for "sea") is echo too: recognition garbles the word the echo
 * cuts into. A turn of at most {@link SHORT_TURN} words with no run may still be ALL echo: every word matched, one of them
 * exactly, and at most one reply word missing ("dense for", "fur thick" over "fur grows thick"). A stop word inside the reply's
 * words, said as the reply said it, is echo (a reply that says "no reason" must not stop itself); a stop word of the person's is
 * kept.
 *
 * KNOWN COST: a person who repeats the reply's words exactly, soon after it ("Green light" to "say green light to confirm"), is
 * the reply heard back as far as text can tell; only the audio defences can keep it. A correction that changes only a vowel
 * inside a word ("for" for "fur") or a near word with the same start ("service" for "server") reads as the same word.
 *
 * Pure and total; each call keeps its own scores, so a pair of words is compared once, and a pair with different first letters
 * is never compared at all (about 3 ms for 119 distinct words against 119 on a desktop host). The words of the reply are given already
 * read by `wordsOf`; the caller keeps the window of them (the reply heard in the last {@link ECHO_TAIL_MS}, at most
 * {@link ECHO_WORDS_KEPT} words).
 */
import { hasStopWord, isStopWordOnly } from './backchannel.ts';

/** How long after the reply's last sound its words still count as heard (reverb, the canceller's tail). */
export const ECHO_TAIL_MS = 2_000;
/** The most reply words remembered. */
export const ECHO_WORDS_KEPT = 120;

/** What recognition writes for a hesitation; it is neither echo nor not-echo. */
const FILLERS: ReadonlySet<string> = new Set(['uh', 'um', 'er', 'mm']);
/** Joining words: left over beside the reply's words they carry no meaning of their own, so they need no evidence of echo. */
const JOINING: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'of',
  'to',
  'in',
  'on',
  'at',
  'for',
  'with',
  'so',
  'it',
  'is',
  'are',
]);
/** Words that turn the meaning round: locked, never matched by sound and never dropped with the echo around them. */
const NEGATIONS: ReadonlySet<string> = new Set([
  'not',
  'no',
  'nor',
  'never',
  'none',
  'nothing',
  'nobody',
  'neither',
  'dont',
  'doesnt',
  'didnt',
  'cant',
  'cannot',
  'wont',
  'isnt',
  'arent',
  'wasnt',
  'werent',
  'shouldnt',
  'wouldnt',
  'couldnt',
  'havent',
  'hasnt',
  'hadnt',
  'aint',
]);
/** A match scores its similarity minus this. */
const MATCH_FLOOR = 0.55;
/** A heard word with no partner in the reply. */
const SKIP_HEARD = 0.6;
/** A heard word that only repeats the word beside it ("all all"): recognition stutters, so it costs little to pass over. */
const SKIP_STUTTER = 0.2;
/** A reply word with no partner in the heard words. */
const SKIP_REPLY = 0.25;
/** The least score of a run of echo. */
const RUN_MIN = 1.2;
/** The least similarity at which a heard word is "the same word" as a reply word. */
const MATCHED = 0.5;
/** The same, when either key is three letters or fewer ("use" is not "are"). */
const MATCHED_SHORT = 0.6;
/** A word this alike its target already IS the target: it is not run together with a neighbour to match it. */
const SAME = 0.9;
/** How alike the turn's LAST word that carries meaning must be to be the reply's by sound: a weaker one is a changed value. */
const STRONG = 0.8;
/** Reply words the exact check may pass over between heard words: recognition drops a word now and then. */
const EXACT_SLACK = 2;
/** The most words of a turn that may be all echo with no run ("dense for"). */
const SHORT_TURN = 3;
/** The shortest key that may be one half of a joined pair. */
const JOIN_MIN = 3;
/** How alike the first or last word of a turn must sound to the reply's word beside the echo to be that word, garbled. */
const EDGE_ALIKE = 0.35;
/** Short answers: never taken for a garbled edge word of the echo. */
const ANSWERS: ReadonlySet<string> = new Set([
  'yes',
  'yeah',
  'yep',
  'yup',
  'okay',
  'sure',
  'right',
  'fine',
  'done',
  'please',
]);
/** The least letters of a turn's edge word that may be a garbled word of the echo. */
const EDGE_LETTERS = 4;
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

// ─── the sound of a word ───────────────────────────────────────────────────────────────────────────────────────────────
const NUMBER_VALUES: ReadonlyMap<string, number> = new Map([
  ...[
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine',
    'ten',
    'eleven',
    'twelve',
    'thirteen',
    'fourteen',
    'fifteen',
    'sixteen',
    'seventeen',
    'eighteen',
    'nineteen',
  ].map((word, value) => [word, value] as const),
  ['twenty', 20],
  ['thirty', 30],
  ['forty', 40],
  ['fifty', 50],
  ['sixty', 60],
  ['seventy', 70],
  ['eighty', 80],
  ['ninety', 90],
  ['hundred', 100],
  ['thousand', 1_000],
  ['million', 1_000_000],
]);
const DIGIT = /\d/u;

/** A rough spelling of how a word sounds. A number (a word or digits) is its value in digits, never respelled or collapsed. */
function keyOf(word: string): string {
  const value = NUMBER_VALUES.get(word);
  if (value !== undefined) return String(value);
  if (DIGIT.test(word)) return word;
  const sounds = word
    .replace(/ph/gu, 'f')
    .replace(/ck/gu, 'k')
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
function distance(first: string, second: string, limit = Number.POSITIVE_INFINITY): number {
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

/** How alike two keys sound, 0 to 1. */
function alike(first: string, second: string): number {
  if (first === second) return 1;
  if (first.length === 0 || second.length === 0) return 0;
  const longer = Math.max(first.length, second.length);
  const shorter = Math.min(first.length, second.length);
  // `d` is at least the difference in length: a pair that cannot reach MATCHED is not worth the distance.
  if (longer - shorter > longer * (1 - MATCHED)) return 0;
  const sim = 1 - distance(first, second, longer * (1 - MATCHED)) / longer;
  return sim < MATCHED || (shorter <= 3 && sim < MATCHED_SHORT) ? 0 : sim;
}

// ─── reading the heard text ────────────────────────────────────────────────────────────────────────────────────────────
interface Heard {
  /** The word as `wordsOf` reads it. */
  readonly word: string;
  /** Where its spelling begins and ends in the text. */
  readonly start: number;
  readonly end: number;
  /** Written with a capital inside a sentence: a name. */
  readonly name: boolean;
}

/** A sentence ends in this gap between two words. */
const SENTENCE_BREAK = /[.?!;:]/u;

/** "twenty five" is one number, 25, as recognition writes it: a tens word and a unit word are read as their sum. */
function compound(tens: string | undefined, unit: string): string | undefined {
  const high = tens === undefined ? undefined : NUMBER_VALUES.get(tens);
  const low = NUMBER_VALUES.get(unit);
  return high !== undefined && low !== undefined && high >= 20 && high <= 90 && low >= 1 && low <= 9
    ? String(high + low)
    : undefined;
}

/** The reply's words with each compound number read as one ({@link compound}). */
function replyWords(spoken: readonly string[]): readonly string[] {
  const words: string[] = [];
  for (const word of spoken) {
    const sum = compound(words.at(-1), word);
    if (sum === undefined) words.push(word);
    else words[words.length - 1] = sum;
  }
  return words;
}

/** The heard words with where each begins and ends: the same words `wordsOf` finds, a compound number read as one. */
function heardWords(text: string): readonly Heard[] {
  const found: Heard[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    const word = match[0].toLowerCase().replace(/['’]/gu, '');
    if (word.length === 0) continue;
    const before = found.at(-1);
    const between = before === undefined ? '' : text.slice(before.end, match.index);
    const sum = /^[\s-]*$/u.test(between) ? compound(before?.word, word) : undefined;
    if (before !== undefined && sum !== undefined) {
      found[found.length - 1] = { ...before, word: sum, end: match.index + match[0].length };
      continue;
    }
    // "I", "I'm", "I'll" are capitals inside a sentence that are not names.
    const name =
      /^\p{Lu}/u.test(match[0]) &&
      before !== undefined &&
      !SENTENCE_BREAK.test(between) &&
      !/^i(m|ll|d|ve)?$/u.test(word);
    found.push({ word, start: match.index, end: match.index + match[0].length, name });
  }
  return found;
}

// ─── the two sides and their scores ────────────────────────────────────────────────────────────────────────────────────
interface Sides {
  readonly heard: readonly Heard[];
  readonly reply: readonly string[];
  readonly heardKeys: readonly string[];
  readonly replyKeys: readonly string[];
  /** Compared only for being identical: locked, or one or two letters. */
  readonly heardExact: readonly boolean[];
  readonly replyExact: readonly boolean[];
  /** May be one half of a joined pair. */
  readonly heardJoins: readonly boolean[];
  readonly replyJoins: readonly boolean[];
  /** A number: compared by its value alone. */
  readonly heardNumber: readonly boolean[];
  readonly replyNumber: readonly boolean[];
}

/** A number, a negation, or a stop word (a stop word is the person's unless it is literally the reply's word). */
const locked = (word: string, key: string): boolean => DIGIT.test(key) || NEGATIONS.has(word) || hasStopWord(word);

function sidesOf(heard: readonly Heard[], reply: readonly string[]): Sides {
  const heardKeys = heard.map(each => keyOf(each.word));
  const replyKeys = reply.map(keyOf);
  const heardLocked = heard.map((each, at) => each.name || locked(each.word, heardKeys[at] ?? ''));
  const replyLocked = reply.map((word, at) => locked(word, replyKeys[at] ?? ''));
  return {
    heard,
    reply,
    heardKeys,
    replyKeys,
    heardExact: heard.map((each, at) => (heardLocked[at] ?? true) || each.word.length <= 2),
    replyExact: reply.map((word, at) => (replyLocked[at] ?? true) || word.length <= 2),
    heardJoins: heardKeys.map((key, at) => !(heardLocked[at] ?? true) && key.length >= JOIN_MIN),
    replyJoins: replyKeys.map((key, at) => !(replyLocked[at] ?? true) && key.length >= JOIN_MIN),
    heardNumber: heardKeys.map(key => DIGIT.test(key)),
    replyNumber: replyKeys.map(key => DIGIT.test(key)),
  };
}

/** Scores of one call, each pair worked out once: one heard word to one reply word, and the two joins. `-1` is "no join". */
interface Scores {
  one(heard: number, reply: number): number;
  /** Heard words `heard - 1` and `heard` run together, against reply word `reply`. */
  twoHeard(heard: number, reply: number): number;
  /** Heard word `heard` against reply words `reply - 1` and `reply` run together. */
  twoReply(heard: number, reply: number): number;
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

function scoresOf(sides: Sides): Scores {
  const m = sides.reply.length;
  const size = sides.heard.length * m;
  const ones = new Float64Array(size).fill(Number.NaN);
  // The same two keys meet often ("the", "they"): each pair is worked out once.
  const byKeys = new Map<string, number>();
  const alikeOnce = (first: string, second: string): number => {
    if (first === second) return 1;
    const pair = `${first} ${second}`;
    let value = byKeys.get(pair);
    if (value === undefined) {
      value = alike(first, second);
      byKeys.set(pair, value);
    }
    return value;
  };
  const heardWord = (h: number): string => sides.heard[h]?.word ?? '';
  const replyWord = (r: number): string => sides.reply[r] ?? '';
  // A word heard by sound keeps its first letter, as written: "disable" is not "enable", "Karla" is not "Carla".
  const sameStart = (heard: string, reply: string): boolean => heard.charCodeAt(0) === reply.charCodeAt(0);
  // A join explains a split word, so it keeps the first letter AND the last ("blood rubber" / "blubber"): "Mario" is not "Maria then".
  const sameEnds = (from: string, to: string, target: string): boolean =>
    sameStart(from, target) && to.charCodeAt(to.length - 1) === target.charCodeAt(target.length - 1);
  const heardPairs = new Float64Array(size).fill(Number.NaN);
  const replyPairs = new Float64Array(size).fill(Number.NaN);
  const one = (h: number, r: number): number => {
    const at = h * m + r;
    let value = ones[at] ?? Number.NaN;
    if (Number.isNaN(value)) {
      const heard = heardWord(h);
      const reply = replyWord(r);
      const heardKey = sides.heardKeys[h] ?? '';
      const replyKey = sides.replyKeys[r] ?? '';
      // A locked word first, before any key: a number by its value, any other only by its spelling.
      if (sides.heardNumber[h] === true || sides.replyNumber[r] === true) value = heardKey === replyKey ? 1 : 0;
      else if (heard === reply) value = 1;
      else if ((sides.heardExact[h] ?? true) || (sides.replyExact[r] ?? true)) value = 0;
      else if (!sameStart(heard, reply) || endChanged(heard, reply)) value = 0;
      else value = alikeOnce(heardKey, replyKey);
      ones[at] = value;
    }
    return value;
  };
  const twoHeard = (h: number, r: number): number => {
    const at = h * m + r;
    let value = heardPairs[at] ?? Number.NaN;
    if (Number.isNaN(value)) {
      value =
        h >= 1 &&
        sides.heardJoins[h - 1] === true &&
        sides.heardJoins[h] === true &&
        sides.replyExact[r] !== true &&
        sameEnds(heardWord(h - 1), heardWord(h), replyWord(r)) &&
        one(h - 1, r) < SAME &&
        one(h, r) < SAME
          ? alikeOnce(`${sides.heardKeys[h - 1]}${sides.heardKeys[h]}`, sides.replyKeys[r] ?? '')
          : -1;
      heardPairs[at] = value;
    }
    return value;
  };
  const twoReply = (h: number, r: number): number => {
    const at = h * m + r;
    let value = replyPairs[at] ?? Number.NaN;
    if (Number.isNaN(value)) {
      value =
        r >= 1 &&
        sides.replyJoins[r - 1] === true &&
        sides.replyJoins[r] === true &&
        sides.heardExact[h] !== true &&
        sameEnds(replyWord(r - 1), replyWord(r), heardWord(h)) &&
        one(h, r - 1) < SAME &&
        one(h, r) < SAME
          ? alikeOnce(sides.heardKeys[h] ?? '', `${sides.replyKeys[r - 1]}${sides.replyKeys[r]}`)
          : -1;
      replyPairs[at] = value;
    }
    return value;
  };
  return { one, twoHeard, twoReply };
}

// ─── the alignment ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Step = 'one' | 'two-heard' | 'two-reply' | 'skip-heard' | 'skip-reply';

interface Run {
  readonly score: number;
  /** Heard word indices matched to reply words. */
  readonly matched: readonly number[];
  /** How many of them are the very same word. */
  readonly exact: number;
  /** Heard word indices with no partner inside the run (`changed`: aligned to a reply word they are not alike). */
  readonly unmatched: readonly number[];
  /** The first and last heard and reply word the run spans. */
  readonly heardLow: number;
  readonly heardHigh: number;
  readonly replyLow: number;
  readonly replyHigh: number;
  /** How alike its last heard word is to its reply word, when that word was matched alone (1 for a join or none). */
  readonly endSim: number;
}

const STEPS: readonly Step[] = ['one', 'two-heard', 'two-reply', 'skip-heard', 'skip-reply'];

/** The best local alignment among the heard words not yet `used`, or undefined when none scores above `least`. */
function bestRun(sides: Sides, scores: Scores, used: readonly boolean[], least: number): Run | undefined {
  const { heardKeys } = sides;
  const n = sides.heard.length;
  const m = sides.reply.length;
  const width = m + 1;
  const grid = new Float64Array((n + 1) * width);
  const how = new Int8Array((n + 1) * width).fill(-1);
  const skipCost = heardKeys.map((key, at) =>
    key === heardKeys[at - 1] || key === heardKeys[at + 1] ? SKIP_STUTTER : SKIP_HEARD,
  );
  let best = 0;
  let bestAt = 0;
  for (let i = 1; i <= n; i += 1) {
    const h = i - 1;
    if (used[h] === true) continue;
    const pairOk = i >= 2 && used[h - 1] !== true;
    const skip = skipCost[h] ?? SKIP_HEARD;
    const row = i * width;
    const up = row - width;
    for (let j = 1; j <= m; j += 1) {
      const r = j - 1;
      let top = 0;
      let step = -1;
      // The five steps, best kept (ties go to the earlier).
      const one = (grid[up + j - 1] ?? 0) + scores.one(h, r) - MATCH_FLOOR;
      if (one > top) [top, step] = [one, 0];
      if (pairOk) {
        const joined = scores.twoHeard(h, r);
        const score = (grid[up - width + j - 1] ?? 0) + joined - MATCH_FLOOR;
        if (joined >= 0 && score > top) [top, step] = [score, 1];
      }
      if (j >= 2) {
        const joined = scores.twoReply(h, r);
        const score = (grid[up + j - 2] ?? 0) + joined - MATCH_FLOOR;
        if (joined >= 0 && score > top) [top, step] = [score, 2];
      }
      const passHeard = (grid[up + j] ?? 0) - skip;
      if (passHeard > top) [top, step] = [passHeard, 3];
      const passReply = (grid[row + j - 1] ?? 0) - SKIP_REPLY;
      if (passReply > top) [top, step] = [passReply, 4];
      grid[row + j] = top;
      how[row + j] = step;
      if (top > best) {
        best = top;
        bestAt = row + j;
      }
    }
  }
  if (best <= least) return undefined;
  const matched: number[] = [];
  const unmatched: number[] = [];
  let exact = 0;
  let endSim = 1;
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
      unmatched.push(h);
      heardLow = h;
      i -= 1;
    } else if (step === 'skip-reply') {
      replyLow = r;
      j -= 1;
    } else {
      const sim =
        step === 'one' ? scores.one(h, r) : step === 'two-heard' ? scores.twoHeard(h, r) : scores.twoReply(h, r);
      const span = step === 'two-heard' ? [h - 1, h] : [h];
      (sim >= MATCHED ? matched : unmatched).push(...span);
      if (sim === 1) exact += 1;
      if (step === 'one' && h === heardHigh) endSim = sim;
      heardLow = span[0] ?? h;
      replyLow = step === 'two-reply' ? r - 1 : r;
      i -= span.length;
      j -= step === 'two-reply' ? 2 : 1;
    }
  }
  return { score: best, matched, exact, unmatched, heardLow, heardHigh, replyLow, replyHigh, endSim };
}

/**
 * Whether every heard word is, as written (a number by its value), a word of one stretch of the reply, in order, that passes
 * over at most {@link EXACT_SLACK} of the reply's words ("lower floors" over "the lower and upper floors"). Taking the earliest
 * match each time is optimal for "is it a subsequence"; the work is the reply's length times the turn's, with no scores.
 */
function exactEcho(sides: Sides): boolean {
  const n = sides.heard.length;
  const m = sides.reply.length;
  const same = (h: number, r: number): boolean =>
    sides.heard[h]?.word === sides.reply[r] ||
    (sides.heardNumber[h] === true && sides.heardKeys[h] === sides.replyKeys[r]);
  for (let from = 0; from < m; from += 1) {
    if (!same(0, from)) continue;
    const end = Math.min(m, from + n + EXACT_SLACK);
    let at = 1;
    for (let to = from + 1; to < end && at < n; to += 1) if (same(at, to)) at += 1;
    if (at === n) return true;
  }
  return false;
}

/** Every run of the reply in the heard words, best first; no heard word is in two, a reply word may be. */
function runsOf(sides: Sides, scores: Scores): readonly Run[] {
  const used = sides.heard.map(() => false);
  const runs: Run[] = [];
  for (;;) {
    const run = bestRun(sides, scores, used, RUN_MIN - Number.EPSILON);
    if (run === undefined) break;
    runs.push(run);
    for (let each = run.heardLow; each <= run.heardHigh; each += 1) used[each] = true;
  }
  const n = sides.heard.length;
  if (runs.length > 0 || n > SHORT_TURN) return runs;
  // A short turn with no run may still be ALL echo: every word matched, one exactly, at most one reply word missing.
  const whole = bestRun(sides, scores, used, 0);
  return whole !== undefined &&
    whole.matched.length === n &&
    whole.exact >= 1 &&
    whole.replyHigh - whole.replyLow + 1 <= n + 1
    ? [whole]
    : [];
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
  // A word that repeats an echo word beside it, in the same sentence, is a stutter of it ("very very", "all all"); "…was no.
  // No." is an answer.
  for (let again = true; again; ) {
    again = false;
    for (let at = 0; at < n; at += 1) {
      const key = sides.heardKeys[at];
      if (echo[at] === true) continue;
      if (
        (echo[at - 1] === true && key === sides.heardKeys[at - 1] && !broken(at - 1, at)) ||
        (echo[at + 1] === true && key === sides.heardKeys[at + 1] && !broken(at, at + 1))
      ) {
        echo[at] = true;
        again = true;
      }
    }
  }
  return echo;
}

/** A turn's edge word that may be the echo's word garbled: long enough, not locked, not an answer. */
const garbled = (word: string, exact: boolean): boolean => !exact && word.length >= EDGE_LETTERS && !ANSWERS.has(word);
/** How alike, with no floor for short keys: only for {@link EDGE_ALIKE}. */
const edgeAlike = (first: string, second: string): number =>
  first.length === 0 || second.length === 0 ? 0 : 1 - distance(first, second) / Math.max(first.length, second.length);

const stopWord = (word: string | undefined): boolean => word !== undefined && hasStopWord(word);

/**
 * Carries a run on with the reply's next words (and back with its words before). Just beside the run, up to {@link CARRY}
 * matched words (by sound only inside one sentence, and the turn's last word that carries meaning only when {@link STRONG});
 * at the turn's edge, after up to {@link CARRY} words of the person's, the reply's next words exactly ("…the Pacific. Wait.
 * coast"); and the turn's FIRST word, garbled, against the reply's word before a long run in the same sentence ("these otters").
 */
function carryOn(sides: Sides, scores: Scores, run: Run, echo: boolean[], broken: Broken): void {
  const n = sides.heard.length;
  const m = sides.reply.length;
  for (const way of [1, -1] as const) {
    const heardEdge = way === 1 ? run.heardHigh : run.heardLow;
    const replyEdge = way === 1 ? run.replyHigh : run.replyLow;
    const inTurn = (h: number): boolean => h >= 0 && h < n;
    const inReply = (r: number): boolean => r >= 0 && r < m;
    const free = (h: number): boolean => inTurn(h) && echo[h] !== true && !stopWord(sides.heard[h]?.word);
    const crosses = (h: number): boolean => (way === 1 ? broken(h - 1, h) : broken(h, h + 1));
    const carries = (h: number, r: number): boolean => {
      const sim = scores.one(h, r);
      if (sim === 1) return true;
      if (sim < MATCHED || crosses(h)) return false;
      return h !== n - 1 || JOINING.has(sides.heard[h]?.word ?? '') || sim >= STRONG;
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
    // The turn's first word, garbled where the echo cut into it, before a long run of the reply in the same sentence.
    if (
      way === -1 &&
      heardEdge === 1 &&
      run.matched.length >= LONG_ECHO &&
      free(0) &&
      !broken(0, 1) &&
      inReply(r) &&
      garbled(sides.heard[0]?.word ?? '', sides.heardExact[0] === true) &&
      sides.replyExact[r] !== true &&
      edgeAlike(sides.heardKeys[0] ?? '', sides.replyKeys[r] ?? '') >= EDGE_ALIKE
    ) {
      echo[0] = true;
      continue;
    }
    // After a word or two of the person's, the reply's next words exactly, up to the turn's edge.
    for (let gap = 1; gap <= CARRY; gap += 1) {
      const from = heardEdge + way * (gap + 1);
      const words: number[] = [];
      let at = from;
      let to = replyEdge + way;
      while (words.length < CARRY && free(at) && inReply(to) && scores.one(at, to) === 1) {
        words.push(at);
        at += way;
        to += way;
      }
      if (words.length > 0 && !inTurn(at)) {
        for (const each of words) echo[each] = true;
        break;
      }
    }
  }
}

// ─── the person's words, as they were written ──────────────────────────────────────────────────────────────────────────
/** The heard text with only the words at `keep` left, each stretch whole and the punctuation left dangling trimmed. */
function keptText(text: string, words: readonly Heard[], keep: ReadonlySet<number>): string {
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
 * Whether `heard` (a turn's words, as the machine wrote them) is the reply's own `spoken` words coming back, the person's, or both.
 * `kept` is what to act on: the person's words of a `mixed` turn, the whole of a `person` turn, nothing of an `echo`.
 */
export function splitEcho(heard: string, spoken: readonly string[]): EchoSplit {
  const person: EchoSplit = { verdict: 'person', kept: heard.trim() };
  const all = heardWords(heard);
  const words = all.filter(each => !FILLERS.has(each.word));
  // One word is a command or an answer; more than the reply could hold is a person; with no reply there is nothing to hear back.
  if (words.length < 2 || words.length > ECHO_WORDS_KEPT || spoken.length === 0) return person;
  const sides = sidesOf(
    words,
    replyWords(spoken.length > ECHO_WORDS_KEPT ? spoken.slice(spoken.length - ECHO_WORDS_KEPT) : spoken),
  );
  // Every word the reply's own, in order, as written: echo, before anything is compared by sound (and cheaply).
  if (!hasStopWord(heard) && exactEcho(sides)) return { verdict: 'echo', kept: '' };
  const scores = scoresOf(sides);
  const runs = runsOf(sides, scores);
  if (runs.length === 0) return person;
  const n = words.length;
  // The turn's last word that carries meaning, only somewhat like the reply's word: a changed value, the turn stands whole.
  const lastWord = words[n - 1]?.word ?? '';
  if (!JOINING.has(lastWord) && runs.some(run => run.heardHigh === n - 1 && run.endSim < STRONG)) return person;
  const breakBetween = (left: number, right: number): boolean =>
    left >= 0 && right < n && SENTENCE_BREAK.test(heard.slice(words[left]?.end ?? 0, words[right]?.start ?? 0));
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
    if (!stretch.person || meaningOf(stretch) > CHANGED_VALUE || stopWord(words[stretch.low]?.word)) continue;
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
  const last = stretches.at(-1);
  const personInMiddle = first?.person === false && last?.person === false;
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
