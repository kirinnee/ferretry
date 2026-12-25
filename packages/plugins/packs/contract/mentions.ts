/**
 * MODEL NAMES IN THE MODELS GUIDE'S PROSE: which words name a model the fleet knows, which name one
 * that is known but not on this machine, and which look like a model name nobody lists — plus the
 * suggestions a field offers while somebody types one.
 *
 * The vocabulary is every model in every catalog in effect (`GET /v1/pack` › `models`), so a guide
 * may recommend a model another machine runs. A word is recognised by its id or its label, ignoring
 * case: `gpt-oss:20b`, `deepseek-flash[1m]`, `~anthropic/claude-opus-latest` and `Claude Opus 5.5`
 * are each one name. A recognised name must stand alone — `gpt-6-astra` inside `gpt-6-astra-mini` is
 * not a mention of `gpt-6-astra`, it is an unknown name that starts the same way.
 *
 * Pure: text and models in, segments out.
 */

import { MAX_ROUTING_PROMPT_CHARS, type PackFleetModel } from './wire.ts';

/** `known`: a model a runtime here can run. `absent`: listed, but nowhere on this machine. */
export type MentionKind = 'text' | 'known' | 'absent' | 'unknown';

export interface MentionSegment {
  readonly kind: MentionKind;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  /** The model a `known` or `absent` segment names. */
  readonly model?: PackFleetModel;
}

interface Term {
  readonly text: string;
  readonly model: PackFleetModel;
}

/** The names a field recognises, longest first so `Claude Opus 5.5` wins over a shorter label. */
export interface ModelVocabulary {
  readonly models: readonly PackFleetModel[];
  readonly terms: readonly Term[];
}

const available = (model: PackFleetModel): boolean => model.runtimes.length > 0;

/** One stable key per catalog entry: the same id may be listed by two providers, or for both CLIs. */
export const modelKey = (model: PackFleetModel): string => `${model.provider}:${model.harness}:${model.id}`;

/** Every id and label, each naming its best model: the one a runtime here can run, when two share it. */
export function modelVocabulary(models: readonly PackFleetModel[]): ModelVocabulary {
  const byTerm = new Map<string, PackFleetModel>();
  for (const model of models) {
    for (const name of [model.id, model.label]) {
      const term = name.trim().toLocaleLowerCase();
      if (term === '') continue;
      const held = byTerm.get(term);
      if (held === undefined || (!available(held) && available(model))) byTerm.set(term, model);
    }
  }
  const terms = [...byTerm].map(([text, model]) => ({ text, model })).sort((a, b) => b.text.length - a.text.length);
  return { models, terms };
}

const TOKEN_CHAR = /[\p{L}\p{N}_\-[\]~@/]/u;
const ALNUM = /[\p{L}\p{N}]/u;

/** Whether the character at `index` belongs to a name: `.` and `:` only between two of its characters. */
const inToken = (text: string, index: number): boolean => {
  const char = text[index];
  if (char === undefined) return false;
  if (TOKEN_CHAR.test(char)) return true;
  if (char !== '.' && char !== ':') return false;
  const before = text[index - 1];
  const after = text[index + 1];
  return before !== undefined && after !== undefined && TOKEN_CHAR.test(before) && ALNUM.test(after);
};

/** Model families whose names a person writes, so `claude-foo` or `glm5` reads as a model name. */
const FAMILY =
  /^~?(?:[\w-]+\/)?(?:gpt|claude|glm|gemini|gemma|llama|qwen|deepseek|mistral|mixtral|kimi|minimax|sonnet|opus|haiku|fable|codex|grok|phi)[-.:_\d[]/iu;
/** Letters, a dash and a digit, or the other way round: how model versions are spelled (`astra-6`, `5-mini`). */
const DIGIT_DASH = /\p{L}-\d|\d-\p{L}/u;
const INTRODUCER = /^(?:--)?models?$/iu;

/** Whether a word nobody lists still looks like somebody meant a model by it. */
export function looksLikeModel(token: string, previousWord: string | null): boolean {
  if (!/\p{L}/u.test(token)) return false;
  if (FAMILY.test(token) || DIGIT_DASH.test(token)) return true;
  return previousWord !== null && INTRODUCER.test(previousWord) && /[\d\-:./[]/u.test(token);
}

/** The name at `start`, if one ends exactly on a word boundary. */
const termAt = (text: string, lower: string, start: number, vocabulary: ModelVocabulary): Term | undefined =>
  vocabulary.terms.find(term => lower.startsWith(term.text, start) && !inToken(text, start + term.text.length));

/**
 * The text cut into plain runs and mentions. Adjacent plain characters form one segment, so joining
 * every segment's text gives the input back unchanged — which is what lets an overlay mirror a field.
 */
export function modelMentions(text: string, vocabulary: ModelVocabulary): readonly MentionSegment[] {
  const lower = text.toLocaleLowerCase();
  const segments: MentionSegment[] = [];
  let plainStart = 0;
  let previousWord: string | null = null;
  const flush = (until: number): void => {
    if (until > plainStart)
      segments.push({ kind: 'text', text: text.slice(plainStart, until), start: plainStart, end: until });
  };
  let index = 0;
  while (index < text.length) {
    if (!inToken(text, index) || (index > 0 && inToken(text, index - 1))) {
      index += 1;
      continue;
    }
    const term = termAt(text, lower, index, vocabulary);
    if (term !== undefined) {
      const end = index + term.text.length;
      flush(index);
      segments.push({
        kind: available(term.model) ? 'known' : 'absent',
        text: text.slice(index, end),
        start: index,
        end,
        model: term.model,
      });
      plainStart = end;
      previousWord = null;
      index = end;
      continue;
    }
    let end = index;
    while (inToken(text, end)) end += 1;
    const word = text.slice(index, end);
    if (looksLikeModel(word, previousWord)) {
      flush(index);
      segments.push({ kind: 'unknown', text: word, start: index, end });
      plainStart = end;
    }
    previousWord = word;
    index = end;
  }
  flush(text.length);
  return segments;
}

/** The mentions alone, each model once, in the order they first appear. */
export function mentionedModels(segments: readonly MentionSegment[]): readonly MentionSegment[] {
  const seen = new Set<string>();
  return segments.filter(segment => {
    if (segment.kind === 'text') return false;
    const key = segment.model === undefined ? `?${segment.text.toLocaleLowerCase()}` : modelKey(segment.model);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Suggestions ──────────────────────────────────────────────────────────────────────────────────

/** The word the caret is in, as far as the caret: what a suggestion replaces, and what it is matched on. */
export interface MentionQuery {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

/** While typing, `.` and `:` count even at the end — `glm-5.` is a name half written. */
const LOOSE_CHAR = /[\p{L}\p{N}_\-[\]~@/.:]/u;

export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const at = Math.max(0, Math.min(text.length, caret));
  let start = at;
  while (start > 0 && LOOSE_CHAR.test(text[start - 1] ?? '')) start -= 1;
  let end = at;
  while (end < text.length && LOOSE_CHAR.test(text[end] ?? '')) end += 1;
  const query = text.slice(start, at);
  return query.length === 0 ? null : { start, end, query };
}

const TIER_ORDER: Readonly<Record<PackFleetModel['tier'], number>> = { best: 0, balanced: 1, fast: 2 };

/**
 * The models a query could mean, best first: an id that starts with it, then a label that does, then
 * either containing it; within each, a model this machine runs before one it does not, then by tier.
 * `minimum` characters must be typed first, so a field does not pop a list on every letter.
 */
export function suggestModels(
  models: readonly PackFleetModel[],
  query: string,
  { limit = 8, minimum = 2 }: { readonly limit?: number; readonly minimum?: number } = {},
): readonly PackFleetModel[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length < minimum) return [];
  const rank = (model: PackFleetModel): number => {
    const id = model.id.toLocaleLowerCase();
    const label = model.label.toLocaleLowerCase();
    if (id.startsWith(needle)) return 0;
    if (label.startsWith(needle)) return 1;
    if (id.includes(needle)) return 2;
    return label.includes(needle) ? 3 : -1;
  };
  return models
    .map(model => ({ model, rank: rank(model) }))
    .filter(entry => entry.rank >= 0)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(available(b.model)) - Number(available(a.model)) ||
        TIER_ORDER[a.model.tier] - TIER_ORDER[b.model.tier] ||
        a.model.label.localeCompare(b.model.label),
    )
    .slice(0, limit)
    .map(entry => entry.model);
}

/** Whether a list would only repeat what is already typed: the one suggestion IS the word. */
export const suggestionsAreSettled = (suggestions: readonly PackFleetModel[], word: string): boolean => {
  const typed = word.toLocaleLowerCase();
  return (
    suggestions.length > 0 &&
    suggestions.every(model => model.id.toLocaleLowerCase() === typed || model.label.toLocaleLowerCase() === typed)
  );
};

/** The text with the word replaced by a model's id, and where the caret goes after it. */
export function applyModelSuggestion(
  text: string,
  range: Pick<MentionQuery, 'start' | 'end'>,
  model: PackFleetModel,
): { readonly text: string; readonly caret: number } {
  const next = `${text.slice(0, range.start)}${model.id}${text.slice(range.end)}`;
  return { text: next, caret: range.start + model.id.length };
}

/** The model a candidate's model field names exactly, by id or label, preferring one this machine runs. */
export function modelNamed(vocabulary: ModelVocabulary, name: string): PackFleetModel | undefined {
  const term = name.trim().toLocaleLowerCase();
  return vocabulary.terms.find(entry => entry.text === term)?.model;
}

// ── What the prompt forbids ─────────────────────────────────────────────────────────────────────

/**
 * A negation: never, no, not, cannot, every `…n't` (with or without the apostrophe: dont, cant, shouldnt), avoid, without,
 * except, instead of, stop using, forbidden, banned, prohibited, excluded, off limits.
 */
const NEGATION =
  /(?<![\p{L}\p{N}'-])(?:never|no|not|cannot|avoid|without|except|instead of|stop using|forbidden|banned|prohibited|excluded|off[- ]limits|\p{L}+n't|(?:don|doesn|didn|can|couldn|shouldn|mustn|won|wouldn|isn|aren|wasn|weren|haven|hasn|hadn|needn)t)(?![\p{L}\p{N}-])/giu;
/** A word that gives permission again (`never X, then Y`, `not X, use Y`). */
/**
 * A condition Auto cannot meet by itself: the owner's yes comes first ("only with my yes", "ask me first", "only if I say so",
 * "only when I ask"). A model it is said of is never taken by Auto; a person who names the model starts it as before.
 */
const NEEDS_YES =
  /(?<![\p{L}\p{N}-])(?:(?<ahead>(?:ask|check\s+with)\s+me(?:\s+first)?\s+before)|only\s+(?:with|after)\s+my\s+(?:yes|ok|okay|approval|permission|say[- ]so|go[- ]ahead)|with\s+my\s+(?:yes|ok|okay|approval|permission)|ask\s+first|(?:(?:never|not)\s+)?without\s+(?:asking\s+me|my\s+(?:yes|ok|okay|approval|permission))|(?:needs?|requires?)\s+my\s+(?:approval|permission|ok|okay|yes)|only\s+on\s+my\s+request|only\s+if\s+i\s+(?:say\s+so|ask(?:\s+for\s+it)?|tell\s+you)|only\s+when\s+i\s+(?:ask|say\s+so|tell\s+you)(?:\s+for\s+it)?|(?:ask|check\s+with)\s+me\s+first)(?![\p{L}\p{N}-])/giu;
/** The doubt rule's two halves: "only", and a word that points at the owner (my, me, I, asked, request). */
const ONLY_WORD = /(?<![\p{L}\p{N}-])only(?![\p{L}\p{N}-])/iu;
const OWNER_WORD = /(?<![\p{L}\p{N}-])(?:my|me|i|asked|request)(?![\p{L}\p{N}-])/iu;
/** What may stand between the words of a condition and the name it is about, when it leads straight to it ("before", "for", ":"). */
const LEAD =
  /^\s*:?\s*(?:(?:before|for|on|with|using|use|you|we|i|start|starting|take|taking|pick|picking|run|running|try|trying|switch\s+to|go\s+to|move\s+to|want\s+to|need\s+to|plan\s+to|wish\s+to|decide\s+to|to|if|ever|the|any|an?)\s+)*/iu;
const leadLength = (words: string): number => LEAD.exec(words)?.[0].length ?? 0;
/** A bare "use X" right after the words, with a name already before them, is a new permission and leads to nothing: "kite-4 only with my yes use nova-6". */
/** The turned order: "Before you use X, ask me" holds X for the owner's yes. The words that start it, and what ends it. */
const BEFORE_USING = /(?<![\p{L}\p{N}-])before\s+/giu;
const ASK_AFTER =
  /(?<![\p{L}\p{N}-])(?:ask\s+me|check\s+with\s+me|i\s+(?:want\s+to\s+)?say\s+yes|get\s+my\s+(?:yes|approval|ok|okay|permission)|wait\s+for\s+my\s+(?:yes|approval|ok|okay|permission))(?![\p{L}\p{N}-])/iu;
const BARE_PERMISSION = /^\s*(?:use|take|try|pick|run|start|switch\s+to)\s/iu;
const PERMISSION = /(?<![\p{L}\p{N}-])(?:then|but|instead|prefer|take|try|use)(?![\p{L}\p{N}-])/giu;
/** An effort that the negation is about, and nothing more of the word: `never max`, `not at high`, `never at max or low`. */
const EFFORT_NEGATED =
  /^\s*(?:(?:at|on|with)\s+)?(?:max|xhigh|high|medium|low|minimal)(?![\p{L}\p{N}-])\s*(?=[,.;:)\]]|and\b|or\b|$)/iu;
/** A condition the `no`, `not` or `without` is about: `if no quota`, `not ready`, `without any model-a quota`. */
const CONDITION =
  /^\s*(?:\S+\s+){0,3}?(?:quota|limits?|credits?|ready|available|free|signed in|installed)(?![\p{L}\p{N}-])/iu;
/** What may follow a negation before the NEXT name, so that the negation belongs to that name (`A, never B`). */
const INTRODUCES = /^\s*(?:(?:to|ever|use|using|be|used|run|take|try|allowed|at|all|anything|for|with)\b\s*)*$/iu;
/** What may stand between two names that share one fate: `A, B and C`, `A/B`, `A & B`. */
const JOINED = /^\s*(?:,|\/|&|and|or)?\s*(?:(?:,|\/|&|and|or)\s*)?$/iu;
/** The words that are not a family: never read as a maker or a series. */
const FILLER = new Set([
  'model',
  'models',
  'the',
  'any',
  'all',
  'new',
  'big',
  'of',
  'to',
  'use',
  'using',
  'for',
  'and',
  'or',
  'it',
  'them',
  'this',
  'that',
  'one',
  'ones',
  'max',
  'xhigh',
  'high',
  'medium',
  'low',
  'minimal',
  'fast',
  'with',
  'than',
  'such',
  'like',
]);
/** `no`, `not` or `without` about a condition ("not ready", "if no quota") - but never when it goes straight on to use, run, take, try or start. */
const isCondition = (word: string, rest: string): boolean =>
  /^(?:no|not|without)$/u.test(word) &&
  !/^\s*(?:use|run|take|try|start)(?![\p{L}\p{N}-])/iu.test(rest) &&
  CONDITION.test(rest);
const ABBREVIATION = /(?:^|[\s(,])(?:e\.g|i\.e|etc|incl|vs|cf)$/iu;
const WAITING = /(?:^|\s)(?:never|not|use|any|or|and|of)$/iu;
const OWN_HEADING = /^[\s\-*•\d.)]*\p{L}[\p{L}\p{N} ]{0,24}:/u;

/** Where each clause of the prompt starts and ends (see {@link readBans}). */
function clauseRanges(text: string): readonly (readonly [number, number])[] {
  const ranges: (readonly [number, number])[] = [];
  let start = 0;
  let inList = false;
  const lineAt = (at: number): string => {
    const from = text.lastIndexOf('\n', at - 1) + 1;
    return text.slice(from, at);
  };
  const nextLine = (at: number): string => {
    const to = text.indexOf('\n', at + 1);
    return text.slice(at + 1, to === -1 ? text.length : to);
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    let cut = false;
    if (char === ';') cut = true;
    else if (
      char === '.' &&
      /^\s|^$/u.test(text.slice(index + 1, index + 2)) &&
      !ABBREVIATION.test(text.slice(Math.max(0, index - 6), index))
    )
      cut = true;
    else if (char === '\n') {
      const line = lineAt(index).trim();
      const next = nextLine(index);
      if (line === '' || next.trim() === '') {
        cut = true;
        inList = false;
      } else if (inList) {
        cut = OWN_HEADING.test(next);
        if (cut) inList = false;
      } else if (line.endsWith(':')) {
        inList = !OWN_HEADING.test(next);
        cut = !inList;
      } else cut = !(line.endsWith(',') || WAITING.test(line));
    }
    if (cut) {
      if (index > start) ranges.push([start, index]);
      start = index + 1;
    }
  }
  if (text.length > start) ranges.push([start, text.length]);
  return ranges;
}

/** The words (letters, digits, dash) of a text with where each one starts. */
function wordsOf(
  text: string,
  from = 0,
): readonly { readonly word: string; readonly start: number; readonly end: number }[] {
  return [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'-]*(?:\.[\p{L}\p{N}][\p{L}\p{N}'-]*)*/gu)].map(match => ({
    word: match[0].toLocaleLowerCase(),
    start: from + (match.index ?? 0),
    end: from + (match.index ?? 0) + match[0].length,
  }));
}

/** The words (letters and digits) of one model's id, label and maker, lower case. */
const modelWordSets = new WeakMap<PackFleetModel, ReadonlySet<string>>();
const wordsOfModel = (model: PackFleetModel): ReadonlySet<string> => {
  const kept = modelWordSets.get(model);
  if (kept !== undefined) return kept;
  const words = new Set(
    `${model.id} ${model.label} ${model.provider} ${model.providerLabel}`
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(word => word !== ''),
  );
  modelWordSets.set(model, words);
  return words;
};

/** Whether ONE model's own words hold every one of `parts` (the parts of a dashed word are never spread over several models). */
const carriesAll = (model: PackFleetModel, parts: readonly string[]): boolean => {
  const words = wordsOfModel(model);
  return parts.every(part => words.has(part));
};

/** The family words of the fleet: every whole word of a model's id, label or maker (not a filler, not a number). */
function familyWords(models: readonly PackFleetModel[]): ReadonlyMap<string, readonly PackFleetModel[]> {
  const found = new Map<string, PackFleetModel[]>();
  for (const model of models)
    for (const field of [model.id, model.label, model.provider, model.providerLabel])
      for (const word of field.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u))
        if (word.length >= 3 && !/^\p{N}+$/u.test(word) && !FILLER.has(word))
          found.set(word, [...(found.get(word) ?? []), model]);
  return found;
}

/**
 * The names the prompt tells a ferret NOT to use, read by CLAUSE. A clause ends at `;`, a full stop (not "e.g.", "i.e.",
 * "etc." or the dot in `gpt-6.2-sol`) or an empty line; a line end ends it unless the line ends with `:` (the lines below
 * belong to it up to an empty line or a line with its own `Word:`), with a comma, or with a word that waits for more.
 *
 * 1. Every name (and every family) after a negation is forbidden, until a word that gives permission again (then, but, use,
 *    take, try, prefer, instead) — and that counts only after a name was met or directly after a comma, never after "or".
 * 2. A negation about an effort ("never at max") or about a condition ("if no quota", "not ready") says nothing about a
 *    model, and only `no`, `not` and `without` can be about a condition.
 * 3. A name with a negation after it, up to the next name ("X: do not use", "X (never)", "X is too expensive, don't use it"),
 *    is forbidden, and so are the names joined to it by a comma, "and", "or", "/" or "&" — unless the negation introduces the
 *    next name ("A, never B").
 * 4. "Never use it / them / this / that" forbids the names of the clause before.
 * 5. A FAMILY is any whole word of a model's id, label or maker after a negation ("never Astra", "never any Acme model"),
 *    or the word before "models" ("never Zeta models"); it forbids every named model that has the word.
 *
 * In doubt a name is forbidden: that only makes the automatic choice smaller, and a model the owner ruled out must never
 * be started because it was "named".
 */
function readBans(
  rawText: string,
  segments: readonly MentionSegment[],
  models: readonly PackFleetModel[],
): {
  readonly keys: ReadonlySet<string>;
  readonly models: readonly PackFleetModel[];
  readonly families: readonly string[];
  readonly unknown: readonly string[];
  /** The models and families the prompt ties to the owner's yes: Auto never takes them. */
  readonly askFirst: readonly PackFleetModel[];
  readonly askFirstFamilies: readonly string[];
  readonly loose: readonly string[];
} {
  const text = rawText.replaceAll('’', "'").replaceAll('‘', "'");
  const mentions = segments.filter(segment => segment.kind !== 'text' && segment.model !== undefined);
  const forbidden = new Set<string>();
  const families = new Set<string>();
  const forbiddenModels = new Map<string, PackFleetModel>();
  const unknown = new Set<string>();
  const askFirstModels = new Map<string, PackFleetModel>();
  const askFirstFamilies = new Set<string>();
  const loose = new Set<string>();
  const forbid = (segment: MentionSegment): void => {
    if (segment.model === undefined) return;
    forbidden.add(modelKey(segment.model));
    forbiddenModels.set(modelKey(segment.model), segment.model);
  };
  const tokens = familyWords(models);
  const ranges = clauseRanges(text);
  const inside = (position: number, segment: MentionSegment): boolean =>
    position >= segment.start && position < segment.end;
  ranges.forEach(([clauseStart, clauseEnd], clauseIndex) => {
    const clauseText = text.slice(clauseStart, clauseEnd);
    const here = mentions.filter(segment => segment.start >= clauseStart && segment.end <= clauseEnd);
    // Read ONCE per clause: the words, and which of them stand inside a model's name. Each negation then only walks to the end of its own clause.
    const clauseWords = wordsOf(clauseText, clauseStart);
    const namesHere = segments.filter(
      segment => segment.kind !== 'text' && segment.start >= clauseStart && segment.end <= clauseEnd,
    );
    const insideName = clauseWords.map(entry => namesHere.some(segment => inside(entry.start, segment)));
    for (const negation of clauseText.matchAll(NEGATION)) {
      const unknownDashed: { readonly word: string; readonly start: number }[] = [];
      const word = negation[0].toLocaleLowerCase();
      const end = clauseStart + (negation.index ?? 0) + negation[0].length;
      const after = text.slice(end, clauseEnd);
      if (EFFORT_NEGATED.test(after)) continue;
      if (isCondition(word, after)) continue;
      // The words after it that name a family (a whole word of a model's id, label or maker; or the word before "models").
      const firstWord = clauseWords.findIndex(entry => entry.start >= end);
      const afterWords = firstWord === -1 ? [] : clauseWords.slice(firstWord);
      const hits = afterWords.filter(
        (entry, at) => !insideName[firstWord + at] && !FILLER.has(entry.word) && entry.word.length >= 3,
      );
      // A word is compared whole. A dashed word that is no family word itself ("Nova-Astra", "nova-9-old") names the models that carry
      // ALL its parts, the parts looked up in the words of ONE model; one that is no model of this fleet is a ban that was not understood.
      const family: {
        readonly word: string;
        readonly start: number;
        readonly end: number;
        readonly parts?: readonly string[];
      }[] = hits.flatMap(entry => {
        if (tokens.has(entry.word)) return [entry];
        const parts = entry.word.split(/[-.]/u).filter(part => part !== '');
        if (parts.length < 2 || !parts.some(part => tokens.has(part))) return [];
        if (models.some(model => carriesAll(model, parts))) return [{ ...entry, parts }];
        unknownDashed.push(entry);
        return [];
      });
      for (const [index, current] of afterWords.entries()) {
        const next = afterWords[index + 1];
        if (
          next !== undefined &&
          /^models?$/u.test(next.word) &&
          !FILLER.has(current.word) &&
          current.word.length >= 3
        ) {
          if (!family.some(known => known.start === current.start)) family.push(current);
        }
      }
      // Where permission is given again: after a name or a family was met, or directly after a comma, never after "or".
      let reach = clauseEnd;
      for (const permission of after.matchAll(PERMISSION)) {
        const at = end + (permission.index ?? 0);
        const before = text.slice(Math.max(clauseStart, at - 8), at).trimEnd();
        const afterComma = before.endsWith(',');
        const afterOr = /(?:^|\s)(?:or|nor)$/iu.test(before);
        const met =
          here.some(segment => segment.start >= end && segment.end <= at) || family.some(entry => entry.end <= at);
        if (!afterOr && (met || afterComma)) {
          reach = at;
          break;
        }
      }
      for (const segment of here) if (segment.start >= end && segment.start < reach) forbid(segment);
      for (const segment of segments)
        if (segment.kind === 'unknown' && segment.start >= end && segment.end <= reach && segment.start < clauseEnd)
          unknown.add(segment.text);
      for (const entry of unknownDashed.filter(known => known.start < reach)) unknown.add(entry.word);
      for (const entry of family.filter(known => known.start < reach)) {
        families.add(entry.word);
        for (const segment of mentions) {
          const model = segment.model;
          if (model === undefined) continue;
          if (carriesAll(model, entry.parts ?? [entry.word])) forbid(segment);
        }
      }
      // "Never use it / them / this / that": the names of the clause before.
      if (
        here.length === 0 &&
        /^\s*(?:(?:use|using|run|take|try)\s+)?(?:it|them|this|that)(?![\p{L}\p{N}-])/iu.test(after)
      ) {
        const previous = ranges[clauseIndex - 1];
        if (previous !== undefined)
          for (const segment of mentions)
            if (segment.start >= previous[0] && segment.end <= previous[1]) forbid(segment);
      }
    }
    // A name (or family) tied to the owner's yes: the list right before the words, or, when the words lead straight to a name
    // ("ask me first before X", "only with my yes X"), the list right after them.
    const askFirst = (segment: MentionSegment): void => {
      if (segment.model === undefined) {
        unknown.add(segment.text);
        return;
      }
      forbidden.add(modelKey(segment.model));
      askFirstModels.set(modelKey(segment.model), segment.model);
    };
    // What a clause names, in order: models (known or not) and family words, each a "name" for the owner's yes.
    const elementsOf = (
      from: number,
      to: number,
    ): readonly {
      readonly start: number;
      readonly end: number;
      readonly segment?: MentionSegment;
      readonly family?: string;
    }[] => {
      const named = segments
        .filter(segment => segment.kind !== 'text' && segment.start >= from && segment.end <= to)
        .map(segment => ({ start: segment.start, end: segment.end, segment }));
      const families = wordsOf(text.slice(from, to), from)
        .filter(
          entry =>
            !FILLER.has(entry.word) &&
            entry.word.length >= 3 &&
            tokens.has(entry.word) &&
            !named.some(each => entry.start >= each.start && entry.start < each.end),
        )
        .map(entry => ({ start: entry.start, end: entry.end, family: entry.word }));
      return [...named, ...families].toSorted((left, right) => left.start - right.start);
    };
    type Element = ReturnType<typeof elementsOf>[number];
    const tieElement = (element: Element): void => {
      if (element.segment !== undefined) {
        askFirst(element.segment);
        return;
      }
      if (element.family === undefined) return;
      askFirstFamilies.add(element.family);
      for (const segment of mentions) {
        const model = segment.model;
        if (model !== undefined && carriesAll(model, [element.family])) askFirst(segment);
      }
    };
    /** Words that only join ("any", "models") do not break a list "A, B or any Astra model". */
    const joinedBy = (from: number, to: number): boolean =>
      JOINED.test(
        text.slice(from, to).replaceAll(/(?<![\p{L}\p{N}-])(?:any|all|the|every|models?)(?![\p{L}\p{N}-])/giu, ' '),
      );
    const tieBack = (list: readonly Element[]): void => {
      const last = list.at(-1);
      if (last === undefined) return;
      tieElement(last);
      let joined = last;
      for (const earlier of list.slice(0, -1).toReversed()) {
        if (!joinedBy(earlier.end, joined.start)) break;
        tieElement(earlier);
        joined = earlier;
      }
    };
    const tieAhead = (list: readonly Element[]): void => {
      const first = list[0];
      if (first === undefined) return;
      tieElement(first);
      let joined = first;
      for (const later of list.slice(1)) {
        if (!joinedBy(joined.end, later.start)) break;
        tieElement(later);
        joined = later;
      }
    };
    let here2: ReturnType<typeof elementsOf> | undefined;
    // "Before you use X, ask me.": the names between the words and the asking are held for the owner's yes.
    for (const turned of clauseText.matchAll(BEFORE_USING)) {
      const begin = clauseStart + (turned.index ?? 0) + turned[0].length;
      const asking = ASK_AFTER.exec(text.slice(begin, clauseEnd));
      if (asking === null) continue;
      here2 ??= elementsOf(clauseStart, clauseEnd);
      const named = here2.filter(element => element.start >= begin && element.end <= begin + asking.index);
      // Only the words that lead to a name may stand before it ("you use", "starting", nothing): "Before lunch use X, ask me if stuck" is about lunch.
      const first = named[0];
      if (first === undefined) continue;
      const gap = text.slice(begin, first.start);
      if (leadLength(gap) === gap.length) tieAhead(named);
    }
    const conditions = [...clauseText.matchAll(NEEDS_YES)];
    // In doubt a name is ruled out: no words above matched, yet the clause says "only" together with my, me, I, asked or
    // request ("Only use X with my say", "X only when asked"): every name of the clause is held for the owner's yes.
    if (conditions.length === 0 && ONLY_WORD.test(clauseText) && OWNER_WORD.test(clauseText)) {
      here2 ??= elementsOf(clauseStart, clauseEnd);
      for (const element of here2) tieElement(element);
    }
    for (const condition of conditions) {
      const from = clauseStart + (condition.index ?? 0);
      const to = from + condition[0].length;
      here2 ??= elementsOf(clauseStart, clauseEnd);
      const before = here2.filter(element => element.end <= from);
      // Where permission is given again, the list that follows ends (the words that only lead to the name, "you use", "before taking", are no permission).
      const bare =
        condition.groups?.ahead === undefined && before.length > 0 && BARE_PERMISSION.test(text.slice(to, clauseEnd));
      const scanFrom = bare ? to : to + leadLength(text.slice(to, clauseEnd));
      const stop = (() => {
        // With no comma, semicolon or full stop after the words nobody can tell whether the name after "use" is the one held or the one allowed: both are held.
        if (bare) return clauseEnd;
        for (const permission of text.slice(scanFrom, clauseEnd).matchAll(PERMISSION))
          return scanFrom + (permission.index ?? 0);
        return clauseEnd;
      })();
      const after = here2.filter(element => element.start >= to && element.end <= stop);
      const between = after[0] === undefined ? '' : text.slice(to, after[0].start);
      const leads = !bare && after[0] !== undefined && leadLength(between) === between.length;
      if (condition.groups?.ahead !== undefined || leads) {
        if (after.length > 0) {
          tieAhead(after);
          continue;
        }
      }
      if (before.length > 0) {
        tieBack(before);
        if (bare && after.length > 0) tieAhead(after);
        continue;
      }
      if (after.length > 0) {
        tieAhead(after);
        continue;
      }
      // A sentence of its OWN ("Use Fable 5.2. Only with my yes."): it ties to the last names of the clause before, as "never use it" does.
      const previous = ranges[clauseIndex - 1];
      const earlier = previous === undefined ? [] : elementsOf(previous[0], previous[1]);
      if (earlier.length > 0) tieBack(earlier);
      // Tied to nothing: told, and Auto starts nothing, because what it must hold back is not known.
      else loose.add(condition[0].toLocaleLowerCase());
    }
    // A name with a negation after it, up to the next name of its clause.
    // (an unknown name is read here too: a ban that was not understood is told, not lost)
    const named = segments.filter(
      segment => segment.kind !== 'text' && segment.start >= clauseStart && segment.end <= clauseEnd,
    );
    const forbidNamed = (segment: MentionSegment): void => {
      if (segment.model === undefined) unknown.add(segment.text);
      else forbid(segment);
    };
    named.forEach((mention, index) => {
      const next = named[index + 1];
      const gapEnd = next?.start ?? clauseEnd;
      const gap = text.slice(mention.end, gapEnd);
      for (const negation of gap.matchAll(NEGATION)) {
        const word = negation[0].toLocaleLowerCase();
        const rest = gap.slice((negation.index ?? 0) + negation[0].length);
        if (EFFORT_NEGATED.test(rest)) continue;
        if (isCondition(word, rest)) continue;
        // `A, never B`: the negation belongs to the next name, which the first reading already forbade.
        if (next !== undefined && INTRODUCES.test(rest)) continue;
        forbidNamed(mention);
        let joined = mention;
        for (const before of named.slice(0, index).toReversed()) {
          if (!JOINED.test(text.slice(before.end, joined.start))) break;
          forbidNamed(before);
          joined = before;
        }
        break;
      }
    });
  });
  return {
    keys: forbidden,
    models: [...forbiddenModels.values()],
    families: [...families],
    unknown: [...unknown],
    askFirst: [...askFirstModels.values()],
    askFirstFamilies: [...askFirstFamilies],
    loose: [...loose],
  };
}

/** What a prompt rules out, from the one reading that also decides which models start: the names, the families, and what was not understood. */
export interface PromptBans {
  /** The models the prompt rules out (named by it). */
  readonly models: readonly PackFleetModel[];
  /** The family words it rules out, also ones no model here has. */
  readonly families: readonly string[];
  /** Names it rules out that are no model here: a ban that was not understood. */
  readonly unknown: readonly string[];
  /** The models the prompt ties to the owner's yes ("only with my yes", "ask me first"): Auto never takes them. */
  readonly askFirst: readonly PackFleetModel[];
  /** The family words it ties to the owner's yes. */
  readonly askFirstFamilies: readonly string[];
  /** Words that tie something to the owner's yes but to no model at all ("ask me first" with nothing before it): not understood, so Auto starts nothing. */
  readonly loose: readonly string[];
  /** More than {@link MAX_ROUTING_PROMPT_CHARS} characters stood in the prompt: a ban behind them was not read. */
  readonly cut: boolean;
}

const INVISIBLE = /\u200B|\u200C|\u200D|\u2060|\uFEFF|\u00AD/gu;

/**
 * The text as it is read: invisible characters out, at most {@link MAX_ROUTING_PROMPT_CHARS} characters (the ONE number: a routing
 * prompt may not be longer, but an old or hand-made file can be); `cut` says more stood there.
 */
export function readable(text: string): { readonly text: string; readonly cut: boolean } {
  const clean = text.replace(INVISIBLE, '');
  return clean.length > MAX_ROUTING_PROMPT_CHARS
    ? { text: clean.slice(0, MAX_ROUTING_PROMPT_CHARS), cut: true }
    : { text: clean, cut: false };
}

export function promptBans(raw: string, vocabulary: ModelVocabulary): PromptBans {
  const { text, cut } = readable(raw);
  const { models, families, unknown, askFirst, askFirstFamilies, loose } = readBans(
    text,
    modelMentions(text, vocabulary),
    vocabulary.models,
  );
  return { models, families, unknown, askFirst, askFirstFamilies, loose, cut };
}

// ── The models a routing prompt names, in order ─────────────────────────────────────────────────

/** One model a routing prompt names: where it first does, and the effort it names right after it. */
export interface NamedModel {
  readonly model: PackFleetModel;
  /** 1 for the first model the prompt names. */
  readonly position: number;
  /** One of the model's own efforts, written right after its name: `opus at max`, `opus @high`, `opus (low)`. */
  readonly effort?: string;
  /** The prompt tells a ferret NOT to use it: never started automatically, never "named" for ordering. */
  readonly forbidden?: true;
}

const EFFORT_AFTER = /^\s*(?:@\s*|\(\s*|at\s+|on\s+|,\s*)?([\p{L}]+)/iu;

/** The effort written right after a name, when it is one the model takes. */
function effortAfter(text: string, end: number, model: PackFleetModel): string | undefined {
  const word = EFFORT_AFTER.exec(text.slice(end, end + 32))?.[1]?.toLocaleLowerCase();
  return word === undefined ? undefined : model.efforts.find(effort => effort.toLocaleLowerCase() === word);
}

/**
 * Every model a routing prompt names — by id or label, as the editor highlights it — each once, in the order
 * it first appears, with the effort named after it. This order is what `fy new --auto` tries, so the
 * highlighter and the router can never disagree about which word named which model.
 */
export function namedModels(raw: string, vocabulary: ModelVocabulary): readonly NamedModel[] {
  const { text } = readable(raw);
  const segments = modelMentions(text, vocabulary);
  const forbidden = readBans(text, segments, vocabulary.models).keys;
  return mentionedModels(segments)
    .flatMap(segment => {
      const model = segment.model;
      if (model === undefined) return [];
      const effort = effortAfter(text, segment.end, model);
      return [{ model, effort }];
    })
    .map(({ model, effort }, index) => ({
      model,
      position: index + 1,
      ...(effort === undefined ? {} : { effort }),
      ...(forbidden.has(modelKey(model)) ? { forbidden: true as const } : {}),
    }));
}
