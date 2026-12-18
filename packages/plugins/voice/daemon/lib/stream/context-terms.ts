/**
 * THE CONVERSATION'S OWN RARE WORDS, PUT BACK IN WHAT THE ENGINE HEARD.
 *
 * The engine writes what it knows, and it does not know this person's files, branches or names: "parakeet-session.ts" comes
 * back "parakeet session dot ts", "Kokoro" comes back "cocoa row". The ferret was just talking about them, so they are in the
 * last few messages. Two pure steps, no model, no network, no clock:
 *  - EXTRACT: from the newest messages (8, ~2000 characters) pick the RARE terms: identifiers, file and branch names,
 *    CamelCase / snake_case / kebab-case words, words with digits, `code` words, names capitalised mid-sentence. Everyday
 *    English (`COMMON_WORDS`, the one list dictation reads too) is never a term.
 *  - REPAIR: rewrite a heard word, or a short run of them, to a term ONLY when it is a near miss of that term.
 *
 * THE RULE (the glossary's, kept): a wrong rewrite of correct everyday speech is worse than a mishearing left alone. So:
 *  - a heard everyday word on its own is NEVER rewritten, whatever it is near ("machine" stays next to "Machina");
 *  - a run of several words is one stretch of speech on ONE line: spaces or tabs between all its words, never a newline or a
 *    sentence mark (a repair never swallows the next sentence's first word);
 *  - a near miss is a few letters of SOUND ("cocoro" and "kokoro" sound alike), at most a quarter of the word, and a run of
 *    several words must also have the same consonants ("cocoa row" has Kokoro's k-k-r; "coke of" does not);
 *  - a compound identifier heard as several words needs a code cue ("class", a spoken mark or code punctuation);
 *  - a stop word (stop, wait, no, pause, cancel) or stop phrase (hold on, shut up) is never rewritten and never inside a run:
 *    the cut is the one thing a repair may not lose;
 *  - a term with digits ("Train2") is a target only when the person said a digit or a number word, and a single heard word is
 *    judged by its own length: "train" and "speaker" are everyday speech, not a mishearing of "Train2" and "speaker2";
 *  - a term that is nothing but everyday words ("user_id") is never a target, and a term the glossary would change is never one;
 *  - a heard word that shares a stem with a term and differs only by English endings ("boards", "renders", "generate" next to
 *    Generator, "written" next to Writer, "selection" next to Selector) is that word, not a mishearing;
 *  - a word that already IS a term is left as it is; a finalized turn is repaired once, then sent and displayed unchanged;
 *  - a term that is not in the conversation can never appear: the words come from the messages, nowhere else.
 * Bounded: at most 8 messages, 2000 characters, 64 terms of 120 characters, 600 heard words, runs of at most 8 words, and a
 * total work budget per turn: past it the rest of the turn is copied unchanged (a turn is never slow, only less repaired).
 */
import { COMMON_WORDS, STOPWORDS } from '../../../contract/common-words.ts';
import { parseFerretryNotice, parseHandoffPointer, parsePeerEnvelope } from '../../../contract/cleanup/plumbing.ts';
import { stopMarks, wordsOf } from '../../../contract/backchannel.ts';
import { applyGlossary } from './glossary.ts';

/** The newest messages read. */
export const CONTEXT_MAX_MESSAGES = 8;
/** The newest characters read, all messages together. */
export const CONTEXT_MAX_CHARS = 2_000;
const everyday = (word: string): boolean => COMMON_WORDS.has(word) || STOPWORDS.has(word);
const MAX_TERMS = 64;
/** A term shorter than this (letters and digits) is never a target: too little sound to tell a near miss from another word. */
const MIN_TERM = 5;
const MAX_CANDIDATE_CHARS = 120;
const MAX_HEARD_WORDS = 600;

const MAX_RUN = 8;
/** How far a run's letters may be from a term's, longer or shorter. */
const LENGTH_SLACK = 3;
/** Work a whole turn may spend (a unit is one distance cell, one term looked at, or ten for sounding out one run). */
const WORK_BUDGET = 20_000;
const SOUND_COST = 10;

/** What is left of a turn's work budget. */
interface Work {
  left: number;
}

/** One rare term of the conversation, with what the matching needs ready. */
interface Term {
  /** As the conversation spelled it: what a repair writes. */
  readonly text: string;
  /** Lower-case letters and digits only. */
  readonly norm: string;
  /** `norm` as it sounds (k for c/q/ck, f for ph, one letter for a double). */
  readonly sound: string;
  /** `sound` without its vowels: the consonants, in order. */
  readonly skeleton: string;
  /** Words joined by case or marks ("ReplyOut", "speaker_gate"): several heard words need a code cue. */
  readonly compound: boolean;
  /** A digit in it ("Train2"): only a heard digit or number word can ask for it. */
  readonly digits: boolean;
}

/** What a turn reads: the terms, ready to match. Immutable; built once per conversation snapshot. */
export interface ContextTerms {
  readonly terms: readonly Term[];
  readonly bySound: ReadonlyMap<string, readonly Term[]>;
  readonly spelled: ReadonlySet<string>;
  readonly longest: number;
}

const letters = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** How a run of letters sounds: enough to see that "cocoro" and "kokoro" are one word, and nothing more. */
const soundOf = (norm: string): string =>
  norm
    .replace(/ph/gu, 'f')
    .replace(/ck/gu, 'k')
    .replace(/c(?=[eiy])/gu, 's')
    .replace(/[cq]/gu, 'k')
    .replace(/z/gu, 's')
    .replace(/x/gu, 'ks')
    .replace(/(.)\1+/gu, '$1');

const skeletonOf = (sound: string): string => sound.replace(/[aeiouywh]/gu, '');

const termOf = (text: string): Term => {
  const norm = letters(text);
  const sound = soundOf(norm);
  return {
    text,
    norm,
    sound,
    skeleton: skeletonOf(sound),
    compound: text.split(PARTS).length > 1,
    digits: /\p{N}/u.test(text),
  };
};

/** Edits a near miss may have: none under 6 sounds, then a quarter, never more than 3. */
const allowedEdits = (length: number): number => (length < 6 ? 0 : Math.min(3, Math.floor(length / 4)));

/**
 * What English may put after the stem of a word: inflection ("boards", "rendered", "rendering"), the agent noun
 * ("reviewer", "generator"), the verb form ("generate"), the noun ("generation", "selection") and the adjective
 * ("selective", "written"). An ending is a general shape of the language, not a list of the words that went wrong:
 * the rule below is one rule for every stem.
 */
const ENDINGS = new Set([
  ...['', 'e', 's', 'es', 'd', 'ed', 'r', 'er', 'ers', 'or', 'ors', 'ing', 'ings', 'y', 'ly', 'ies', 'ied', 'ier'],
  ...['ion', 'ions', 'ation', 'ations', 'ition', 'itions', 'ive', 'ives', 'ively', 'ator', 'ators', 'ate', 'ates'],
  ...['ated', 'ating', 'ment', 'ments', 'ness', 'able', 'ible', 'ably', 'al', 'ally', 'ful', 'less', 'ity', 'ize'],
  ...[
    'ized',
    'izes',
    'izing',
    'ise',
    'ised',
    'ish',
    'ous',
    'ure',
    'ures',
    'ence',
    'ance',
    'ency',
    'ancy',
    'ant',
    'ants',
    'ent',
  ],
  ...['en', 'n', 'ten', 'est', 'ist', 'ists', 'ism', 'ic', 'ical', 'ify', 'ee', 'eer', 'age', 'ages', 'ship', 'hood'],
]);

/** The longest tail that can be an ending: the longest ending plus one doubled letter. */
const MAX_TAIL = Math.max(...[...ENDINGS].map(ending => ending.length)) + 1;

/** A tail is an ending, or an ending with the stem's last letter doubled in front of it ("plan" / "planned"). */
const isEnding = (tail: string, last: string): boolean =>
  ENDINGS.has(tail) || (tail.length > 1 && tail.startsWith(last) && ENDINGS.has(tail.slice(1)));

/**
 * One heard word that shares a stem with a term and differs only by English endings is the everyday word, not a mishearing
 * of the term: "generate" next to `Generator`, "written" next to `Writer`, "the reviews" next to `Review`. A slip INSIDE
 * the word ("snapshat", "kokono") leaves a tail that is no ending, and is still put right.
 */
const inflected = (heard: string, term: string, work: Work): boolean => {
  // The same letters is not an ending: a name heard in the wrong case is still put right.
  if (heard === term) return false;
  // The stem search is bounded by the longest ending (and one doubled letter): a tail longer than that is no ending.
  const lowest = Math.max(3, Math.max(heard.length, term.length) - MAX_TAIL);
  let shared = 0;
  while (shared < heard.length && shared < term.length && heard[shared] === term[shared]) shared += 1;
  // Try every stem down to the bound: "consistent" / "Consistency" share "consisten" but split cleanly at "consist".
  // Every letter compared is charged to the turn's work budget.
  work.left -= shared + Math.max(0, shared - lowest + 1);
  for (let stem = shared; stem >= lowest; stem -= 1) {
    const last = heard[stem - 1] ?? '';
    if (isEnding(heard.slice(stem), last) && isEnding(term.slice(stem), last)) return true;
  }
  return false;
};

/** Levenshtein inside the allowed-edit band. The caller already rejects lengths outside it; at most seven cells per row. */
const distance = (a: string, b: string, limit: number, work: Work): number => {
  const outside = limit + 1;
  let previous = new Array<number>(b.length + 1).fill(outside);
  let current = new Array<number>(b.length + 1).fill(outside);
  for (let at = 0; at <= Math.min(b.length, limit); at += 1) previous[at] = at;
  for (let row = 1; row <= a.length; row += 1) {
    const start = Math.max(1, row - limit);
    const end = Math.min(b.length, row + limit);
    work.left -= end - start + 1;
    current[start - 1] = row <= limit ? row : outside;
    current[end + 1] = outside;
    let best = outside;
    for (let column = start; column <= end; column += 1) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1;
      const value = Math.min(
        (previous[column] ?? outside) + 1,
        (current[column - 1] ?? outside) + 1,
        (previous[column - 1] ?? outside) + cost,
      );
      current[column] = value;
      if (value < best) best = value;
    }
    if (best > limit) return limit + 1;
    [previous, current] = [current, previous];
  }
  return previous[b.length] ?? limit + 1;
};

// ---------------------------------------------------------------- extraction

const FENCED = /```[\s\S]*?(?:```|$)/gu;
const URLS = /\bhttps?:\/\/\S+/giu;
const INLINE_CODE = /`([^`\n]{1,120})`/gu;
const TOKEN = /[\p{L}\p{N}_](?:[\p{L}\p{N}_./\\-]*[\p{L}\p{N}_])?/gu;
const PARTS = /[-_./\\]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;
/** Text that is not conversation: Ferretry's own notices and hand-off pointers; a peer's banner is peeled off. */
const spokenOf = (raw: string): string => {
  if (parseFerretryNotice(raw) !== null || parseHandoffPointer(raw) !== null) return '';
  return parsePeerEnvelope(raw.trimStart())?.body ?? raw;
};

/** A part that is not everyday English: a word with a digit and a letter, or four letters that are not on the common list. */
const rarePart = (part: string): boolean =>
  (/\p{N}/u.test(part) && /\p{L}/u.test(part)) || (part.length >= 4 && !everyday(part.toLowerCase()));

const startsSentence = (text: string, at: number): boolean => {
  let back = at - 1;
  while (back >= 0 && (text[back] === ' ' || text[back] === '\t')) back -= 1;
  const previous = back < 0 ? '\n' : (text[back] ?? '\n');
  return '\n.!?:;"\'(“*#>-'.includes(previous);
};

const isTermLike = (token: string, code: boolean, sentenceStart: boolean): boolean => {
  if (token.length > MAX_CANDIDATE_CHARS) return false;
  if (letters(token).length < MIN_TERM || !/\p{L}/u.test(token)) return false;
  if (/^\p{Lu}+$/u.test(token)) return false;
  const structured =
    /[-_./\\]/u.test(token) || /\p{Ll}\p{Lu}/u.test(token) || (/\p{L}/u.test(token) && /\p{N}/u.test(token));
  const name = !sentenceStart && /^\p{Lu}\p{Ll}+$/u.test(token);
  if (!structured && !name && !code) return false;
  return token.split(PARTS).some(rarePart);
};

/** The rare terms of these messages (the newest 8, the newest ~2000 characters), newest first, at most 64. */
export function extractTerms(messages: readonly string[]): ContextTerms {
  const text = messages
    .slice(-CONTEXT_MAX_MESSAGES)
    .map(spokenOf)
    .join('\n\n')
    .slice(-CONTEXT_MAX_CHARS * 4)
    .replace(FENCED, ' ')
    .replace(URLS, ' ')
    .slice(-CONTEXT_MAX_CHARS);
  const found = new Map<string, { term: Term; at: number }>();
  const note = (token: string, at: number, code: boolean): void => {
    for (const spelled of basenameToo(token)) {
      if (!isTermLike(spelled, code, startsSentence(text, at))) continue;
      const term = termOf(spelled);
      // The glossary would change it: it must never be a term, or the glossary and the repair would fight.
      if (term.norm.length < MIN_TERM || applyGlossary(spelled) !== spelled || !spelled.split(PARTS).some(rarePart))
        continue;
      found.set(term.norm, { term, at });
    }
  };
  const code = new Set<number>();
  for (const span of text.matchAll(INLINE_CODE)) {
    const from = (span.index ?? 0) + 1;
    for (const token of (span[1] ?? '').matchAll(TOKEN)) {
      code.add(from + (token.index ?? 0));
      note(token[0], from + (token.index ?? 0), true);
    }
  }
  for (const token of text.matchAll(TOKEN)) if (!code.has(token.index ?? 0)) note(token[0], token.index ?? 0, false);
  const terms = [...found.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_TERMS)
    .map(entry => entry.term);
  return indexOf(terms);
}

/** A path or a branch is also said by its last name ("session dot ts"): that name too, when it has a shape of its own. */
const basenameToo = (token: string): readonly string[] => {
  const last = token.split(/[/\\]/u).at(-1) ?? token;
  return last !== token && /[-_.]/u.test(last) && letters(last).length >= MIN_TERM ? [token, last] : [token];
};

const indexOf = (terms: readonly Term[]): ContextTerms => {
  const bySound = new Map<string, Term[]>();
  for (const term of terms) bySound.set(term.sound.charAt(0), [...(bySound.get(term.sound.charAt(0)) ?? []), term]);
  return {
    terms,
    bySound,
    spelled: new Set(terms.map(term => term.text)),
    longest: terms.reduce((most, term) => Math.max(most, term.sound.length), 0),
  };
};

// -------------------------------------------------------------------- repair

/** Words people say for a mark in a name: they take no letters in it. */
const NUMBER_WORDS = new Set([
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
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
  'hundred',
]);
const SPOKEN_MARKS = new Set(['dot', 'dash', 'hyphen', 'slash', 'underscore']);
const CODE_CUES = new Set([
  'class',
  'function',
  'method',
  'helper',
  'identifier',
  'variable',
  'constant',
  'property',
  'file',
  'module',
  'branch',
]);

interface Heard {
  readonly start: number;
  readonly end: number;
  readonly lead: string;
  readonly core: string;
  readonly trail: string;
  readonly norm: string;
  readonly mark: boolean;
  /** Only spaces or tabs between this word and the one before it: the same line. */
  readonly joined: boolean;
  readonly codeCue: boolean;
  /** A stop word, or a word of a stop phrase: never rewritten, never inside a run. */
  readonly stop: boolean;
}

/** The stops of the first words, read the way playback reads them: punctuation and hyphens split a word ("cancel-it" holds "cancel"). */
const stopWords = (raws: readonly string[]): readonly boolean[] => {
  const pieces = raws.flatMap((raw, owner) => wordsOf(raw).map(word => ({ word, owner })));
  const marks = stopMarks(pieces.map(piece => piece.word));
  const stops = raws.map(() => false);
  pieces.forEach((piece, at) => {
    if (marks[at] === true) stops[piece.owner] = true;
  });
  return stops;
};

const heardWords = (text: string): readonly Heard[] => {
  const matches: RegExpExecArray[] = [];
  for (const match of text.matchAll(/\S+/gu)) {
    if (matches.length >= MAX_HEARD_WORDS) break;
    matches.push(match);
  }
  const stops = stopWords(matches.map(match => match[0]));
  const words: Heard[] = [];
  for (const [at, match] of matches.entries()) {
    const raw = match[0];
    const lead = /^[^\p{L}\p{N}_]*/u.exec(raw)?.[0] ?? '';
    const rest = raw.slice(lead.length);
    const trail = /[^\p{L}\p{N}_]*$/u.exec(rest)?.[0] ?? '';
    const core = rest.slice(0, rest.length - trail.length);
    const start = match.index ?? 0;
    const previous = words.at(-1);
    const joined = previous !== undefined && /^[ \t]+$/u.test(text.slice(previous.end, start));
    words.push({
      start,
      end: start + raw.length,
      lead,
      core,
      trail,
      norm: core.length > MAX_CANDIDATE_CHARS ? '' : letters(core),
      stop: stops[at] === true,
      mark: SPOKEN_MARKS.has(core.toLowerCase()),
      joined,
      codeCue: previous !== undefined && previous.trail === '' && CODE_CUES.has(previous.norm) && joined,
    });
  }
  return words;
};

interface Pick {
  readonly term: Term;
  readonly edits: number;
  readonly size: number;
}

const better = (a: Pick | undefined, b: Pick): Pick =>
  a === undefined || b.edits < a.edits || (b.edits === a.edits && b.size > a.size) ? b : a;

/** The best term for the run of heard words starting at `from`, if any run there is a near miss of one. */
const matchAt = (words: readonly Heard[], from: number, context: ContextTerms, work: Work): Pick | undefined => {
  const first = words[from];
  if (first === undefined || first.core === '' || first.mark || first.stop) return undefined;
  let best: Pick | undefined;
  let norm = '';
  let spoken = 0;
  for (let size = 1; size <= MAX_RUN && from + size <= words.length; size += 1) {
    const word = words[from + size - 1];
    // A stop never joins a run: the cut must reach the ferret as it was said.
    if (word === undefined || word.norm === '' || word.stop) break;
    // A run is one stretch of speech on one line: spaces or tabs alone between ALL its words, and no punctuation.
    if (size > 1 && (!word.joined || words[from + size - 2]?.trail !== '' || word.lead !== '' || word.core === ''))
      break;
    if (!word.mark) {
      spoken += 1;
      norm += word.norm;
    }
    if (norm.length > MAX_CANDIDATE_CHARS) break;
    if (word.mark || norm.length < 4 || norm.length > context.longest + LENGTH_SLACK) continue;
    if (work.left <= 0) break;
    const found = nearest(words.slice(from, from + size), norm, spoken, context, first.codeCue, work);
    if (found !== undefined) best = better(best, found);
  }
  return best;
};

const nearest = (
  run: readonly Heard[],
  norm: string,
  spoken: number,
  context: ContextTerms,
  codeCue: boolean,
  work: Work,
): Pick | undefined => {
  work.left -= SOUND_COST;
  const sound = soundOf(norm);
  const bucket = context.bySound.get(sound.charAt(0));
  if (bucket === undefined) return undefined;
  const surface = run.map(word => word.core).join(' ');
  // One everyday word on its own is never rewritten, whatever it is near.
  if (spoken === 1 && (everyday(norm) || norm.length < 4)) return undefined;
  if (context.spelled.has(surface)) return undefined;
  const skeleton = skeletonOf(sound);
  // A digit or a number word was heard, or no term with digits can be meant: "train" is not "Train2".
  const counted = run.some(word => /\p{N}/u.test(word.core) || NUMBER_WORDS.has(word.norm));
  let best: Pick | undefined;
  for (const term of bucket) {
    work.left -= 1;
    if (term.digits && !counted) continue;
    // One heard word is judged by its own length; several words by the longer side. The cheap length reject comes first.
    const limit = allowedEdits(spoken === 1 ? sound.length : Math.max(term.sound.length, sound.length));
    if (Math.abs(term.sound.length - sound.length) > limit) continue;
    // "boards", "renders", "reviewing": the term with an ending is everyday speech, whatever the edit limit says.
    if (spoken === 1 && inflected(norm, term.norm, work)) continue;
    // "the worker is slow" next to Workers: the first word is already the term inflected, the rest is speech.
    if (spoken > 1 && inflected(run[0]?.norm ?? '', term.norm, work)) continue;
    const edits = distance(sound, term.sound, limit, work);
    if (edits > limit) continue;
    // Several words must keep the term's consonants: "cocoa row" is Kokoro's k-k-r, "coke of" is not.
    if (spoken > 1 && skeleton !== term.skeleton) continue;
    if (
      term.compound &&
      spoken > 1 &&
      !codeCue &&
      !run.some(word => word.mark || /[-_./\\]/u.test(word.core) || word.lead.includes('`'))
    )
      continue;
    best = better(best, { term, edits, size: run.length });
  }
  return best;
};

/** The text with every near miss of a conversation term put right; how many were. One pure, bounded repair pass. */
export function repairWithTerms(
  text: string,
  context: ContextTerms | undefined,
): { readonly text: string; readonly repairs: number } {
  if (context === undefined || context.terms.length === 0) return { text, repairs: 0 };
  const words = heardWords(text);
  let out = '';
  let copied = 0;
  let repairs = 0;
  const work: Work = { left: WORK_BUDGET };
  // Past the work budget the rest of the turn is copied as it was: a long turn is less repaired, never slow.
  for (let at = 0; at < words.length && work.left > 0; ) {
    const pick = matchAt(words, at, context, work);
    const first = words[at];
    const last = words[at + (pick?.size ?? 1) - 1];
    if (pick === undefined || first === undefined || last === undefined) {
      at += 1;
      continue;
    }
    out += text.slice(copied, first.start) + first.lead + pick.term.text + last.trail;
    copied = last.end;
    repairs += 1;
    at += pick.size;
  }
  return repairs === 0 ? { text, repairs } : { text: out + text.slice(copied), repairs };
}
