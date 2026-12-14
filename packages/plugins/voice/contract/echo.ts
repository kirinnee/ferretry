/**
 * WHEN HEARD WORDS ARE THE REPLY COMING BACK (voice echo fix). The phone's microphone can pick up the machine's own voice and
 * speech recognition turns it into words, MISHEARD ("blubber" → "blood rubber", "fur" → "for", "sea otter" → "these otter").
 * Both ends know the reply's text, so both ask this one question and agree. {@link splitEcho} answers one of three:
 *
 *   - `echo`    the turn is the reply and nothing of the person's worth sending: the page ignores it and the machine drops it.
 *   - `mixed`   the reply and the person, in one turn ("…all along the Pacific. No, Mario, North America."): `kept` is the
 *               person's words alone, original spelling and order, and that is all the page decides on and the machine sends.
 *   - `person`  nothing of the reply in it (or too little to say so): every word is the person's, as it was heard.
 *
 * LOSING THE PERSON'S WORDS IS WORSE THAN AN OCCASIONAL ECHO, so every doubtful case leans to `person`:
 *
 *   - One heard word is always `person`: a standalone command or answer ("Yes", "Continue", "Stop") must get through.
 *   - A negation or a number left over from the echo ("don't switch to staging", "8081" over "8080") makes the whole turn `person`.
 *   - A changed word INSIDE a stretch of echo ("switch to production then run" over "switch to staging, then run"): that word is what the person said.
 *   - Words of a hesitation ("um") are neither echo nor the person's: they are left out of `kept`.
 *
 * HOW A WORD IS MATCHED. Each word is reduced to a KEY, a rough spelling of its sound (lower case; letters and digits; the
 * number words 0–20 become digits; ph→f, ck→k, c→s before e/i/y else k, q→k, x→ks, z→s, wh→w, th→t; doubled letters collapse).
 * Two keys are as alike as `1 − d / longer`, with `d` an edit distance whose changes cost less when the sounds are near: one vowel
 * for another 0.4; b/p, d/t, g/k, f/v, s/z and m/n 0.5; any other change 1. A heard word is compared with one reply word, or
 * with two reply words run together, or two heard words run together with one reply word (recognition splits and joins words);
 * a pair is joined only when both halves have at least three letters of sound, and a word of one or two letters is the same
 * as another only when identical.
 *
 * HOW THE REPLY IS FOUND IN WHAT WAS HEARD. A local alignment over WORDS (Smith-Waterman): a match scores `sim − 0.55`, a heard
 * word with no partner −0.6 (it is the person's; −0.2 when it only repeats its neighbour, "all all"), a reply word with no partner −0.25 (recognition drops words). A run is a
 * stretch scoring at least {@link RUN_MIN}; runs are taken best first and never overlap. A heard word is ECHO when it is matched
 * (sim ≥ {@link MATCHED}) inside a run; so is one unmatched word of at most three letters between two matched ones
 * ("all all along"), unless it is a stop word. A turn whose every word is matched may be a shorter run ({@link WHOLE_TURN_MIN}),
 * so "only mammals" is an echo. A stop word INSIDE a run is echo (a reply that says "no reason" must not stop itself); a stop
 * word outside a run is the person's and is kept.
 *
 * THE VERDICT. `person`: no run, one word, or either case above. `echo`: at least two words, at least {@link ECHO_SHARE} of them
 * echo, and the kept words hold fewer than two real words and no stop word. Otherwise `mixed`.
 *
 * The numbers (match floor 0.55, heard skip 0.6, reply skip 0.25, run 1.2, whole turn 0.8, matched 0.5, echo share 0.7) are the
 * design's starting points and held on the corpus in `tests/unit/contract/echo.test.ts`. What trying it added, and why:
 *   - the 1.2 bar keeps two repeated reply words inside a long sentence of the person's own from reading as a run (two exact
 *     matches score only 0.9), and the 0.8 bar for a turn that is ENTIRELY matched keeps a short two-word echo ("only mammals");
 *   - a heard word that repeats its neighbour costs 0.2 to skip, not 0.6 ("live all all along": without it the stutter cut the run);
 *   - a word of one or two letters, or any word with a digit, is the same as another only when identical, and a pair is joined
 *     only when both halves have three letters of sound: otherwise "no" matched the front of "north", "pacific no" matched
 *     "pacific", and a stop word was taken for echo.
 * KNOWN COST: one vowel of difference reads as the same word, and a single odd word at the edge of a run is left over, so a
 * correction that changes only a vowel ("Mario" for "Maria"), or one word after a whole echoed sentence, is taken as echo;
 * alone it is one word and always passes.
 *
 * Pure and total. The words of the reply are given already read by {@link wordsOf}; the caller keeps the window of them (the
 * reply heard in the last {@link ECHO_TAIL_MS}, at most {@link ECHO_WORDS_KEPT} words).
 */
import { countRealWords, hasStopWord, wordsOf } from './backchannel.ts';

/** How long after the reply's last sound its words still count as heard (reverb, the canceller's tail). */
export const ECHO_TAIL_MS = 2_000;
/** The most reply words remembered. */
export const ECHO_WORDS_KEPT = 120;

/** What recognition writes for a hesitation; it is neither echo nor not-echo. */
const FILLERS: ReadonlySet<string> = new Set(['uh', 'um', 'er', 'mm']);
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
/** The least score of a run that covers every word of the turn. */
const WHOLE_TURN_MIN = 0.8;
/** The least similarity at which a heard word is "the same word" as a reply word. */
const MATCHED = 0.5;
/** The share of a turn's words that must be echo for the turn to be dropped. */
const ECHO_SHARE = 0.7;
/** Words that turn the reply's meaning round: never dropped with the echo around them. */
const NEGATIONS: ReadonlySet<string> = new Set([
  'not',
  'never',
  'dont',
  'doesnt',
  'didnt',
  'cant',
  'cannot',
  'wont',
  'isnt',
  'arent',
  'shouldnt',
]);
/** An unmatched word this short between two matched ones is echo too. */
const SHORT_BETWEEN = 3;

export type EchoVerdict = 'echo' | 'mixed' | 'person';

export interface EchoSplit {
  readonly verdict: EchoVerdict;
  /** The person's words (original spelling and order) when `mixed`; the whole turn when `person`; empty when `echo`. */
  readonly kept: string;
}

// ─── the sound of a word ───────────────────────────────────────────────────────────────────────────────────────────────
const NUMBER_WORDS: readonly string[] = [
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
  'twenty',
];
const VOWELS = 'aeiou';
const NEAR_PAIRS: ReadonlySet<string> = new Set(['bp', 'dt', 'gk', 'fv', 'sz', 'mn']);

/** A rough spelling of how a word sounds ({@link NUMBER_WORDS} become digits). */
function keyOf(word: string): string {
  const number = NUMBER_WORDS.indexOf(word);
  if (number >= 0) return String(number);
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
  return sounds.replace(/(.)\1+/gu, '$1');
}

/** What changing `from` into `to` costs: nothing, a near sound, or a whole letter. */
function change(from: string, to: string): number {
  if (from === to) return 0;
  if (VOWELS.includes(from) && VOWELS.includes(to)) return 0.4;
  return NEAR_PAIRS.has(from + to) || NEAR_PAIRS.has(to + from) ? 0.5 : 1;
}

/**
 * How alike two keys sound, 0 to 1. A key with a digit in it, or one of one or two letters, is the same only when identical: a
 * number changed is a change, and a short word ("no") is not the front of a long one ("north").
 */
function similarity(first: string, second: string): number {
  if (first === second) return 1;
  if (/\d/u.test(first) || /\d/u.test(second) || Math.min(first.length, second.length) <= 2) return 0;
  const width = second.length + 1;
  let previous = Array.from({ length: width }, (_, at) => at);
  for (let row = 1; row <= first.length; row += 1) {
    const current = [row];
    for (let col = 1; col < width; col += 1)
      current.push(
        Math.min(
          (previous[col] ?? 0) + 1,
          (current[col - 1] ?? 0) + 1,
          (previous[col - 1] ?? 0) + change(first[row - 1] ?? '', second[col - 1] ?? ''),
        ),
      );
    previous = current;
  }
  return 1 - (previous[second.length] ?? 0) / Math.max(first.length, second.length);
}

// ─── reading the heard text ────────────────────────────────────────────────────────────────────────────────────────────
interface Heard {
  /** The word as `wordsOf` reads it. */
  readonly word: string;
  /** Where its spelling begins in the text. */
  readonly start: number;
}

/** The heard words with where each begins: the same words `wordsOf` finds. */
function heardWords(text: string): readonly Heard[] {
  const found: Heard[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    const word = match[0].toLowerCase().replace(/['’]/gu, '');
    if (word.length > 0) found.push({ word, start: match.index });
  }
  return found;
}

// ─── the alignment ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Step = 'one' | 'two-heard' | 'two-reply' | 'skip-heard' | 'skip-reply';

interface Run {
  readonly score: number;
  /** Heard word indices matched to reply words. */
  readonly matched: readonly number[];
  /** Heard word indices aligned to a reply word they are not alike (a changed word). */
  readonly changed: readonly number[];
  /** Heard word indices with no partner inside the run. */
  readonly skipped: readonly number[];
  /** The heard and reply word indices the run spans, so no later run uses them. */
  readonly heard: readonly number[];
  readonly reply: readonly number[];
}

interface Sides {
  readonly heard: readonly string[];
  readonly reply: readonly string[];
  readonly heardKeys: readonly string[];
  readonly replyKeys: readonly string[];
}

const NEG = Number.NEGATIVE_INFINITY;
/** The shortest key that may be one half of a joined pair: a stray "no" must not be swallowed by the long word before it. */
const JOIN_MIN = 3;
const stutters = (keys: readonly string[], at: number): boolean =>
  keys[at] === keys[at - 1] || keys[at] === keys[at + 1];
const joins = (first: string | undefined, second: string | undefined): boolean =>
  (first?.length ?? 0) >= JOIN_MIN && (second?.length ?? 0) >= JOIN_MIN;

/** The best local alignment among the words not yet `used`, or undefined when none scores at least `least`. */
function bestRun(
  sides: Sides,
  usedHeard: ReadonlySet<number>,
  usedReply: ReadonlySet<number>,
  least: number,
): Run | undefined {
  const { heardKeys, replyKeys } = sides;
  const n = heardKeys.length;
  const m = replyKeys.length;
  const grid: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const how: (Step | undefined)[][] = Array.from({ length: n + 1 }, () => new Array<Step | undefined>(m + 1));
  const free = (heard: number, reply: number): boolean => !usedHeard.has(heard) && !usedReply.has(reply);
  const at = (i: number, j: number): number => grid[i]?.[j] ?? 0;
  let best = 0;
  let bi = 0;
  let bj = 0;
  for (let i = 1; i <= n; i += 1)
    for (let j = 1; j <= m; j += 1) {
      const options: [number, Step][] = [];
      const h = i - 1;
      const r = j - 1;
      if (free(h, r))
        options.push([at(i - 1, j - 1) + similarity(heardKeys[h] ?? '', replyKeys[r] ?? '') - MATCH_FLOOR, 'one']);
      if (i >= 2 && free(h, r) && !usedHeard.has(h - 1) && joins(heardKeys[h - 1], heardKeys[h]))
        options.push([
          at(i - 2, j - 1) + similarity(`${heardKeys[h - 1]}${heardKeys[h]}`, replyKeys[r] ?? '') - MATCH_FLOOR,
          'two-heard',
        ]);
      if (j >= 2 && free(h, r) && !usedReply.has(r - 1) && joins(replyKeys[r - 1], replyKeys[r]))
        options.push([
          at(i - 1, j - 2) + similarity(heardKeys[h] ?? '', `${replyKeys[r - 1]}${replyKeys[r]}`) - MATCH_FLOOR,
          'two-reply',
        ]);
      options.push([
        usedHeard.has(h) ? NEG : at(i - 1, j) - (stutters(heardKeys, h) ? SKIP_STUTTER : SKIP_HEARD),
        'skip-heard',
      ]);
      options.push([usedReply.has(r) ? NEG : at(i, j - 1) - SKIP_REPLY, 'skip-reply']);
      let top = 0;
      let step: Step | undefined;
      for (const [score, kind] of options)
        if (score > top) {
          top = score;
          step = kind;
        }
      (grid[i] as number[])[j] = top;
      (how[i] as (Step | undefined)[])[j] = step;
      if (top > best) {
        best = top;
        bi = i;
        bj = j;
      }
    }
  if (best < least) return undefined;
  const matched: number[] = [];
  const changed: number[] = [];
  const skipped: number[] = [];
  const heard: number[] = [];
  const reply: number[] = [];
  let i = bi;
  let j = bj;
  while (i > 0 && j > 0 && at(i, j) > 0) {
    const step = how[i]?.[j];
    if (step === undefined) break;
    const h = i - 1;
    const r = j - 1;
    if (step === 'skip-heard') {
      skipped.push(h);
      heard.push(h);
      i -= 1;
    } else if (step === 'skip-reply') {
      reply.push(r);
      j -= 1;
    } else {
      const span = step === 'two-heard' ? [h - 1, h] : [h];
      const over = step === 'two-reply' ? [r - 1, r] : [r];
      const heardKey = span.map(each => heardKeys[each]).join('');
      const replyKey = over.map(each => replyKeys[each]).join('');
      (similarity(heardKey, replyKey) >= MATCHED ? matched : changed).push(...span);
      heard.push(...span);
      reply.push(...over);
      i -= span.length;
      j -= over.length;
    }
  }
  return { score: best, matched, changed, skipped, heard, reply };
}

/** Every run of the reply in the heard words, best first and non-overlapping. */
function runsOf(sides: Sides): readonly Run[] {
  const usedHeard = new Set<number>();
  const usedReply = new Set<number>();
  const runs: Run[] = [];
  for (;;) {
    const run = bestRun(sides, usedHeard, usedReply, RUN_MIN);
    if (run === undefined) break;
    runs.push(run);
    // The words between a run's first and last word are its own, skipped ones included.
    const low = Math.min(...run.heard);
    const high = Math.max(...run.heard);
    for (let each = low; each <= high; each += 1) usedHeard.add(each);
    for (const each of run.reply) usedReply.add(each);
    for (let each = Math.min(...run.reply); each <= Math.max(...run.reply); each += 1) usedReply.add(each);
  }
  if (runs.length > 0) return runs;
  // A turn that is ALL echo may be as short as two words.
  const whole = bestRun(sides, usedHeard, usedReply, WHOLE_TURN_MIN);
  return whole !== undefined && whole.matched.length === sides.heard.length && whole.changed.length === 0
    ? [whole]
    : [];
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
  const reply = spoken.length > ECHO_WORDS_KEPT ? spoken.slice(spoken.length - ECHO_WORDS_KEPT) : spoken;
  const sides: Sides = {
    heard: words.map(each => each.word),
    reply,
    heardKeys: words.map(each => keyOf(each.word)),
    replyKeys: reply.map(keyOf),
  };
  const runs = runsOf(sides);
  if (runs.length === 0) return person;
  const echo = new Set<number>();
  for (const run of runs) for (const each of run.matched) echo.add(each);
  for (const run of runs)
    for (const each of run.skipped) {
      const word = sides.heard[each] ?? '';
      if (echo.has(each - 1) && echo.has(each + 1) && word.length <= SHORT_BETWEEN && !hasStopWord(word))
        echo.add(each);
    }
  // ONE word of the person's alone between two echo words is a changed value ("production" for "staging"): all of what was said
  // stands. Two or more together ("No, Mario") are an interruption and are kept on their own.
  for (const run of runs)
    for (const each of [...run.changed, ...run.skipped]) {
      const word = sides.heard[each] ?? '';
      if (!echo.has(each) && echo.has(each - 1) && echo.has(each + 1) && !hasStopWord(word)) return person;
    }
  const rest = sides.heard.filter((_, index) => !echo.has(index));
  // A number that is not the reply's is a changed value, and a negation changes what the echo means ("don't switch to staging").
  if (rest.some(word => /\d/u.test(keyOf(word)) || NEGATIONS.has(word))) return person;
  const restText = rest.join(' ');
  const mostlyEcho = echo.size >= ECHO_SHARE * words.length;
  if (mostlyEcho && countRealWords(restText) < 2 && !hasStopWord(restText)) return { verdict: 'echo', kept: '' };
  const keep = new Set<number>();
  const index = new Map(all.map((each, at) => [each, at] as const));
  words.forEach((each, at) => {
    if (!echo.has(at)) keep.add(index.get(each) ?? -1);
  });
  return { verdict: 'mixed', kept: keptText(heard, all, keep) };
}
