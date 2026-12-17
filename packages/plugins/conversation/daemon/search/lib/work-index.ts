/**
 * THE WORK SEARCH INDEX: an inverted index over {@link WorkDocument}s, in memory, updated one document at
 * a time (docs/work-search.md § Ranking).
 *
 * It is a projection and nothing else. It holds no truth of its own — the task files and the asks
 * ledgers do — and it is rebuilt from them at every boot; {@link WorkSearchService} decides when a
 * document is stale. Every operation is synchronous, so a search never sees half an update.
 *
 * RANKING, in one place so every client agrees:
 * 1. An exact id (`F303`, `&F303`, `#F303`, `A3`, `!A3`) beats any text.
 * 2. Every word must match somewhere (the last as a prefix, so a half-typed word already finds); a word
 *    counts by the best field it is in — title ≫ summary and ask ≫ premise and context ≫ the rest — and the
 *    whole query read as one phrase in the title adds more.
 * 3. Open work, then recent work, is lifted: a match on last week's task beats the same match on one
 *    closed a month ago.
 * 4. Closed, dropped and addressed work older than the window is left out — except an exact id, which
 *    names one thing and finds it at any age, and a query that asks for `all`. What the window left out is
 *    counted, so a client can say so instead of looking like the work does not exist.
 *
 * DECLARED GAP (asks on v2): the asks source lists only the newest 5,000 asks, and a row carries a title and a 200
 * character summary, not the premise, history or resolution. An ask older than that is not found by WORDS; it is still
 * found by its reference (`^A12`), which the service reads with a point `show` (`WorkSource.lookup`).
 */
import { ASK_REFERENCE_SIGIL_CLASS } from '@ferretry/core-asks/contract/v2';
import { type WorkHit, type WorkSearchQuery, WORK_SEARCH_CLOSED_WINDOW_DAYS } from '../../../contract/index.ts';
import type { WorkDocument, WorkField } from './documents.ts';
import { foldedText, matchLine, meaningfulTokens, normalizePhrase, tokensOf } from './text.ts';

/** How surely a document is the one asked about. */
type WorkRelatedStrength = 'strong' | 'weak';

/**
 * Where a related check takes the rarity of a word it reads that was NOT asked (a candidate's own title, summary and
 * ask words) — see {@link WorkIndex.relatedAmong}:
 *
 * - `index`: the index's own count. Honest only when the index is rebuilt every time the set of secret values changes
 *   (a redaction generation that moves), because then the index was built from text scrubbed with the values known now.
 * - `unknown`: every such word weighs as if no other item held it (frequency 1). Nothing the index counted before a
 *   value became a secret can then move a score or an order. This is the only honest choice while the kernel's
 *   `Redaction` announces no generation; it costs some ranking quality (a common word weighs like a rare one).
 */
export type UnaskedRarity = 'index' | 'unknown';

const DAY_MS = 86_400_000;
const CLOSED_WINDOW_MS = WORK_SEARCH_CLOSED_WINDOW_DAYS * DAY_MS;

/** How much a word counts in each field. */
const FIELD_WEIGHT: Readonly<Record<WorkField, number>> = {
  id: 20,
  title: 10,
  summary: 6,
  ask: 5,
  premise: 3,
  context: 3,
  brief: 2,
  howToTest: 2,
  progress: 2,
  body: 2,
  note: 1.5,
  history: 1.5,
  resolution: 1.5,
};
/** Fields in the order a match line is looked for. */
const MATCH_ORDER: readonly WorkField[] = (Object.keys(FIELD_WEIGHT) as WorkField[]).filter(field => field !== 'id');
/** The fields a related check weighs: what a piece of work is ABOUT, not every word said near it. */
const CORE_FIELDS: ReadonlySet<WorkField> = new Set(['title', 'summary', 'ask']);

const ID_SCORE = 1_000;
const PHRASE_BONUS = 15;
/** A word matched only as a prefix counts for this much of a whole-word match. */
const PREFIX_FACTOR = 0.8;
const OPEN_BOOST = 1.25;
const RECENCY_HALF_LIFE_DAYS = 14;
const RECENCY_BOOST = 0.5;

/** Where a related check draws its lines (see {@link WorkIndex.related}); tuned on a real board of ~500 tasks. */
const RELATED_STRONG_TITLE = 0.6;
const RELATED_STRONG_BODY = 0.45;
const RELATED_STRONG_BODY_TITLE = 0.25;
const RELATED_WEAK_TITLE = 0.3;
const RELATED_WEAK_BODY = 0.25;

const TASK_ID = /^[bfic][1-9][0-9]{0,8}$/iu;
const AGENDA_ID = /^a[1-9][0-9]{0,8}$/iu;
const SIGILS = new RegExp(`^(?:[&#@]|${ASK_REFERENCE_SIGIL_CLASS})+`, 'u');

/** What one document contributes, kept so it can be taken back out exactly. */
interface Indexed {
  readonly document: WorkDocument;
  /** token → the best weight it has in this document. */
  readonly weights: ReadonlyMap<string, number>;
  /** The meaningful tokens of title, summary and ask. */
  readonly core: ReadonlySet<string>;
  readonly title: ReadonlySet<string>;
  readonly phrase: string;
}

export interface WorkSearchResult {
  readonly hits: readonly WorkHit[];
  readonly total: number;
  /** Matches only the closed-work window kept out (zero when the query asked for `all`). */
  readonly olderHidden: number;
}

export interface WorkRelatedMatch {
  readonly strength: WorkRelatedStrength;
  readonly hit: WorkHit;
}

export class WorkIndex {
  private readonly documents = new Map<string, Indexed>();
  private readonly postings = new Map<string, Map<string, number>>();
  /** How many documents hold each core token, for how much a shared word says. */
  private readonly coreFrequency = new Map<string, number>();
  private readonly byId = new Map<string, Set<string>>();
  /**
   * Every token, sorted, for prefix lookups. A new token waits in {@link added} and is merged in by the next
   * lookup (linear, not a re-sort); a removed one stays as a harmless stale entry with no posting until
   * stale entries are half the list, when the next lookup rebuilds it.
   */
  private vocabulary: readonly string[] = [];
  private added: string[] = [];
  private stale = 0;

  get size(): { readonly cards: number; readonly asks: number } {
    let tasks = 0;
    for (const { document } of this.documents.values()) if (document.kind === 'card') tasks += 1;
    return { cards: tasks, asks: this.documents.size - tasks };
  }

  keys(): IterableIterator<string> {
    return this.documents.keys();
  }

  /** How many indexed documents hold a word in their title, summary or ask. */
  private readonly indexedFrequency = (token: string): number => this.coreFrequency.get(token) ?? 0;

  /** Adds or replaces a document. */
  put(document: WorkDocument): void {
    this.remove(document.key);
    const indexed = indexedOf(document);
    const { weights, core } = indexed;
    this.documents.set(document.key, indexed);
    for (const [token, weight] of weights) {
      let posting = this.postings.get(token);
      if (posting === undefined) {
        posting = new Map();
        this.postings.set(token, posting);
        this.added.push(token);
      }
      posting.set(document.key, weight);
    }
    for (const token of core) this.coreFrequency.set(token, (this.coreFrequency.get(token) ?? 0) + 1);
    const id = document.identity.id.toUpperCase();
    let keys = this.byId.get(id);
    if (keys === undefined) {
      keys = new Set();
      this.byId.set(id, keys);
    }
    keys.add(document.key);
  }

  remove(key: string): void {
    const indexed = this.documents.get(key);
    if (indexed === undefined) return;
    this.documents.delete(key);
    for (const token of indexed.weights.keys()) {
      const posting = this.postings.get(token);
      posting?.delete(key);
      if (posting?.size === 0) {
        this.postings.delete(token);
        this.stale += 1;
      }
    }
    for (const token of indexed.core) {
      const count = (this.coreFrequency.get(token) ?? 1) - 1;
      if (count <= 0) this.coreFrequency.delete(token);
      else this.coreFrequency.set(token, count);
    }
    const id = indexed.document.identity.id.toUpperCase();
    this.byId.get(id)?.delete(key);
    if (this.byId.get(id)?.size === 0) this.byId.delete(id);
  }

  /**
   * Every document the query matches as it was indexed, of any age and before the window: the set the service
   * re-checks against text scrubbed now, so an answer never rests on text indexed before a value became a secret.
   */
  matchingKeys(query: WorkSearchQuery): readonly string[] {
    const { scores } = this.scored(query);
    return [...scores.keys()].filter(key => {
      const indexed = this.documents.get(key);
      return indexed !== undefined && passes(query, indexed.document);
    });
  }

  /**
   * The ranked answer to a query over what is indexed here AND over `direct`: documents a store already found for this very
   * search (its own index named them), scored one by one with the same rules and never put into the index, so a search over
   * hundreds of candidates builds no postings and no vocabulary. Every document is ranked in ONE order.
   */
  // read-scoped: none — an index over documents already scrubbed at index time; it holds no unmasked text
  search(query: WorkSearchQuery, nowMs: number, direct: readonly WorkDocument[] = []): WorkSearchResult {
    const { tokens, scores, named: indexedNames } = this.scored(query);
    const named = new Set(indexedNames);
    const raw = new Map(scores);
    const found: { document: WorkDocument; score: number }[] = [];
    for (const [key, score] of scores) {
      const indexed = this.documents.get(key);
      if (indexed !== undefined) found.push({ document: indexed.document, score });
    }
    if (direct.length > 0) {
      const asked = directQuery(query.q, tokens);
      for (const document of direct) {
        const score = directScore(document, asked);
        if (score === undefined) continue;
        raw.set(document.key, score);
        if (score >= ID_SCORE) named.add(document.key);
        found.push({ document, score });
      }
    }
    const candidates = found.filter(({ document }) => passes(query, document));
    const visible = candidates.filter(
      ({ document }) => query.all === true || named.has(document.key) || withinWindow(document, nowMs),
    );
    const ranked = visible
      .map(({ document, score }) => ({ document, score: boosted(score, document, nowMs) }))
      // One order: score, then the newest, then the key, so equal hits never swap places between two searches.
      .sort(
        (left, right) =>
          right.score - left.score ||
          right.document.updatedAtMs - left.document.updatedAtMs ||
          (left.document.key < right.document.key ? -1 : left.document.key > right.document.key ? 1 : 0),
      );
    return {
      total: ranked.length,
      olderHidden: candidates.length - visible.length,
      hits: ranked
        .slice(query.offset, query.offset + query.limit)
        .map(({ document, score }) => hitOf(document, score, tokens, raw.get(document.key) ?? 0)),
    };
  }

  /**
   * The open (and recently closed) work a new title and ask are near, by two similarities weighted by how
   * rare each shared word is: TITLE to title (weighted Jaccard — the share of both titles' words they have
   * in common), and the new title and ask to what the document is about (cosine over title, summary and
   * ask). `strong` — near enough that filing it is probably a duplicate — needs a close title, or a close
   * body with some title in common; a long ask that merely mentions a short title's words is `weak`.
   * Closed work is at most `weak`: a near copy of finished work is more often a follow-up than a mistake.
   */
  related(title: string, ask: string, nowMs: number, limit: number): readonly WorkRelatedMatch[] {
    return this.relatedMatches(title, ask, nowMs, key => this.documents.get(key), this.indexedFrequency).slice(
      0,
      limit,
    );
  }

  /**
   * Every piece of work a related check on this title and ask could weigh: each one whose title, summary or ask held one
   * of the asked words when it was indexed. The service scrubs them all again before {@link relatedAmong} judges them,
   * because those are also the documents that say how rare each asked word is.
   */
  relatedCandidates(title: string, ask: string): readonly string[] {
    const asked = meaningfulTokens(`${title}\n${ask}`);
    const keys = new Set<string>();
    for (const token of asked)
      for (const key of this.postings.get(token)?.keys() ?? [])
        if (this.documents.get(key)?.core.has(token) === true) keys.add(key);
    return [...keys];
  }

  /**
   * {@link related}, judged on the documents given instead of the ones indexed (the same pieces of work, scrubbed again
   * now, every one {@link relatedCandidates} named): a piece of work missing from `documents` is not an answer.
   *
   * NOTHING ABOUT A VALUE THAT BECAME A SECRET MAY MOVE THE ANSWER. A document's words are the ones it held both when it
   * was indexed AND now, so a word the scrub took away stops counting and a word the mask put in never starts (it would
   * make a document a candidate only because the asked secret named it). And how rare an ASKED word is comes from those
   * same documents, never from the index: the index's count still holds every item the secret was written in, and that
   * count steers the score of every other hit. A secret therefore reads exactly like a word no item holds.
   *
   * The rarity of a document's own words that were NOT asked is `unaskedRarity` ({@link UnaskedRarity}). Those words
   * were not re-scrubbed in every item that holds them, so the index's count of them still includes every item a
   * secret was written in when it was indexed: `tokensOf` splits `sk-zqbody` into words, the vault masks the whole
   * value only, and an ordinary task holding `zqbody` would rank by how many items hold a key containing it. Unless the
   * index is rebuilt on every change of the values (`index`), such a word weighs as if no other item held it.
   */
  relatedAmong(
    title: string,
    ask: string,
    nowMs: number,
    limit: number,
    documents: ReadonlyMap<string, WorkDocument>,
    unaskedRarity: UnaskedRarity,
  ): readonly WorkRelatedMatch[] {
    const held = new Map<string, Indexed>();
    for (const [key, document] of documents) {
      const indexed = this.documents.get(key);
      if (indexed === undefined) continue;
      const now = indexedOf(document);
      held.set(key, { ...now, core: new Set([...now.core].filter(token => indexed.core.has(token))) });
    }
    const asked = new Set(meaningfulTokens(`${title}\n${ask}`));
    const askedFrequency = new Map<string, number>();
    for (const { core } of held.values())
      for (const token of core) if (asked.has(token)) askedFrequency.set(token, (askedFrequency.get(token) ?? 0) + 1);
    const unasked = unaskedRarity === 'index' ? this.indexedFrequency : (): number => 1;
    const frequency = (token: string): number => (asked.has(token) ? (askedFrequency.get(token) ?? 0) : unasked(token));
    return this.relatedMatches(title, ask, nowMs, key => held.get(key), frequency).slice(0, limit);
  }

  private relatedMatches(
    title: string,
    ask: string,
    nowMs: number,
    documentOf: (key: string) => Indexed | undefined,
    frequency: (token: string) => number,
  ): readonly WorkRelatedMatch[] {
    const newTitle = meaningfulTokens(title);
    const asked = meaningfulTokens(`${title}\n${ask}`);
    if (asked.length === 0) return [];
    const phrase = normalizePhrase(title);
    const total = this.documents.size;
    const idf = (token: string): number => Math.log(1 + total / Math.max(1, frequency(token)));
    const squared = (tokens: Iterable<string>): number => {
      let sum = 0;
      for (const token of tokens) sum += idf(token) ** 2;
      return sum;
    };
    const askedNorm = Math.sqrt(squared(asked));
    const candidates = new Set<string>();
    for (const token of asked) for (const key of this.postings.get(token)?.keys() ?? []) candidates.add(key);
    const matches: { strength: WorkRelatedStrength; closeness: number; indexed: Indexed }[] = [];
    for (const key of candidates) {
      const indexed = documentOf(key);
      if (indexed === undefined || !withinWindow(indexed.document, nowMs)) continue;
      const shared = asked.filter(token => indexed.core.has(token));
      if (shared.length === 0) continue;
      const bodySimilarity = squared(shared) / (askedNorm * Math.sqrt(squared(indexed.core)) || 1);
      const titleSimilarity = weightedJaccard(newTitle, indexed.title, idf);
      const samePhrase = phrase.length > 0 && phrase === indexed.phrase;
      const open = indexed.document.identity.state === 'open';
      const strong =
        open &&
        (samePhrase ||
          (titleSimilarity >= RELATED_STRONG_TITLE && new Set([...newTitle, ...indexed.title]).size >= 2) ||
          (bodySimilarity >= RELATED_STRONG_BODY && titleSimilarity >= RELATED_STRONG_BODY_TITLE));
      const weak = samePhrase || titleSimilarity >= RELATED_WEAK_TITLE || bodySimilarity >= RELATED_WEAK_BODY;
      if (!strong && !weak) continue;
      matches.push({
        strength: strong ? 'strong' : 'weak',
        closeness: Math.max(titleSimilarity, bodySimilarity),
        indexed,
      });
    }
    return matches
      .sort(
        (left, right) =>
          rank(right.strength) - rank(left.strength) ||
          right.closeness - left.closeness ||
          right.indexed.document.updatedAtMs - left.indexed.document.updatedAtMs,
      )
      .map(({ strength, closeness, indexed }) => ({
        strength,
        hit: hitOf(indexed.document, Math.round(closeness * 100), asked, 0),
      }));
  }

  /** The query's scores per document: an exact id first, then every word matched. */
  private scored(query: WorkSearchQuery): {
    readonly tokens: readonly string[];
    readonly scores: ReadonlyMap<string, number>;
    readonly named: ReadonlySet<string>;
  } {
    const text = query.q.trim();
    const bare = text.replace(SIGILS, '');
    const tokens = tokensOf(text);
    const scores = new Map<string, number>();
    const named = new Set<string>();
    if (TASK_ID.test(bare) || AGENDA_ID.test(bare))
      for (const key of this.byId.get(bare.toUpperCase()) ?? []) {
        scores.set(key, ID_SCORE);
        named.add(key);
      }
    if (tokens.length > 0)
      for (const [key, score] of this.textScores(tokens, normalizePhrase(text))) {
        scores.set(key, (scores.get(key) ?? 0) + score);
      }
    return { tokens, scores, named };
  }

  /** Every document matching every token, with its text score. */
  private textScores(tokens: readonly string[], phrase: string): Map<string, number> {
    const perToken = tokens.map((token, index) => this.matching(token, index === tokens.length - 1));
    perToken.sort((left, right) => left.size - right.size);
    const [first, ...rest] = perToken;
    const scores = new Map<string, number>();
    if (first === undefined) return scores;
    for (const [key, weight] of first) {
      let score = weight;
      let everywhere = true;
      for (const other of rest) {
        const next = other.get(key);
        if (next === undefined) {
          everywhere = false;
          break;
        }
        score += next;
      }
      if (!everywhere) continue;
      if (tokens.length > 1 && this.documents.get(key)?.phrase.includes(phrase) === true) score += PHRASE_BONUS;
      scores.set(key, score);
    }
    return scores;
  }

  /** Documents holding a token (or, for the last word, a token it begins), with its weight in each. */
  private matching(token: string, prefix: boolean): ReadonlyMap<string, number> {
    const exact = this.postings.get(token);
    if (!prefix || token.length < 2) return exact ?? new Map();
    const found = new Map<string, number>(exact ?? []);
    const vocabulary = this.sortedVocabulary();
    for (let at = lowerBound(vocabulary, token); at < vocabulary.length; at += 1) {
      const candidate = vocabulary[at] ?? '';
      if (!candidate.startsWith(token)) break;
      if (candidate === token) continue;
      for (const [key, weight] of this.postings.get(candidate) ?? []) {
        const partial = weight * PREFIX_FACTOR;
        if ((found.get(key) ?? 0) < partial) found.set(key, partial);
      }
    }
    return found;
  }

  private sortedVocabulary(): readonly string[] {
    if (this.stale * 2 > this.vocabulary.length + this.added.length) {
      this.vocabulary = [...this.postings.keys()].sort();
      this.added = [];
      this.stale = 0;
    } else if (this.added.length > 0) {
      this.vocabulary = mergeSorted(this.vocabulary, [...new Set(this.added)].sort());
      this.added = [];
    }
    return this.vocabulary;
  }
}

const rank = (strength: WorkRelatedStrength): number => (strength === 'strong' ? 1 : 0);

/**
 * What a query asks of one document that is scored directly: how each of its words is found in a text, the phrase they make,
 * and the id it names. A word is found by a pattern made ONCE for the search, so scoring a document is a few native scans of its
 * folded text and not a tokenization of it (a search scores hundreds of candidates).
 */
interface DirectQuery {
  readonly tokens: readonly string[];
  /** Per word: it, as a whole word (a plural `s` allowed in the text), and, for the last word, as the start of one. */
  readonly matchers: readonly { readonly whole: RegExp; readonly start: RegExp | undefined }[];
  readonly phrase: string;
  /** The upper-case id the query names (`F303`, `^A3`), if it names one. */
  readonly id: string | undefined;
}

const WORD_CHARS = '\\p{L}\\p{N}';

const directQuery = (q: string, tokens: readonly string[]): DirectQuery => {
  const bare = q.trim().replace(SIGILS, '');
  const last = tokens.length - 1;
  return {
    tokens,
    matchers: tokens.map((token, at) => ({
      // `foldPlural` takes one `s` off a word longer than three letters that does not end in `ss`: the text's "alerts" is the word "alert".
      whole: new RegExp(
        `(?<![${WORD_CHARS}])${token}${token.length >= 3 && !token.endsWith('s') ? 's?' : ''}(?![${WORD_CHARS}])`,
        'u',
      ),
      start: at === last && token.length >= 2 ? new RegExp(`(?<![${WORD_CHARS}])${token}`, 'u') : undefined,
    })),
    phrase: normalizePhrase(q.trim()),
    id: TASK_ID.test(bare) || AGENDA_ID.test(bare) ? bare.toUpperCase() : undefined,
  };
};

/**
 * One document's score for a query, by the rules of the index (docs/work-search.md § Matching): an exact id beats any text;
 * every word must be somewhere, the last as a prefix (a prefix counts for less), each by the best field it is in, and the whole
 * query as a phrase in the title adds more. `undefined` when the document is not an answer at all.
 */
const directScore = (document: WorkDocument, asked: DirectQuery): number | undefined => {
  const { tokens } = asked;
  const named = asked.id !== undefined && document.identity.id.toUpperCase() === asked.id;
  let text = 0;
  let everywhere = tokens.length > 0;
  if (everywhere) {
    const best = new Array<number>(tokens.length).fill(0);
    for (const field of document.fields) {
      const weight = FIELD_WEIGHT[field.field];
      const folded = foldedText(field.text);
      for (let at = 0; at < tokens.length; at += 1) {
        const matcher = asked.matchers[at] as DirectQuery['matchers'][number];
        const reach = matcher.whole.test(folded)
          ? weight
          : matcher.start?.test(folded) === true
            ? weight * PREFIX_FACTOR
            : 0;
        if (reach > (best[at] as number)) best[at] = reach;
      }
    }
    everywhere = best.every(weight => weight > 0);
    if (everywhere) {
      text = best.reduce((sum, weight) => sum + weight, 0);
      if (tokens.length > 1) {
        const title = document.fields.find(field => field.field === 'title')?.text ?? '';
        if (normalizePhrase(title).includes(asked.phrase)) text += PHRASE_BONUS;
      }
    }
  }
  if (named) return ID_SCORE + text;
  return everywhere ? text : undefined;
};

/** What one document contributes: each token's best weight, and the words its title, summary and ask are about. */
const indexedOf = (document: WorkDocument): Indexed => {
  const weights = new Map<string, number>();
  const core = new Set<string>();
  for (const field of document.fields) {
    const weight = FIELD_WEIGHT[field.field];
    for (const token of tokensOf(field.text)) if ((weights.get(token) ?? 0) < weight) weights.set(token, weight);
    if (CORE_FIELDS.has(field.field)) for (const token of meaningfulTokens(field.text)) core.add(token);
  }
  const title = document.fields.find(field => field.field === 'title')?.text ?? '';
  return { document, weights, core, title: new Set(meaningfulTokens(title)), phrase: normalizePhrase(title) };
};

/** Two sorted lists as one, a word in both kept once. */
const mergeSorted = (left: readonly string[], right: readonly string[]): readonly string[] => {
  const merged: string[] = [];
  let at = 0;
  let other = 0;
  while (at < left.length || other < right.length) {
    const next =
      other >= right.length || (at < left.length && (left[at] ?? '') <= (right[other] ?? ''))
        ? left[at++]
        : right[other++];
    if (next !== undefined && merged[merged.length - 1] !== next) merged.push(next);
  }
  return merged;
};

const lowerBound = (sorted: readonly string[], value: string): number => {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((sorted[middle] ?? '') < value) low = middle + 1;
    else high = middle;
  }
  return low;
};

// Closed work ages out between sweeps too, not only when its document is next rebuilt.
const withinWindow = (document: WorkDocument, nowMs: number): boolean =>
  document.identity.state === 'open' || nowMs - document.updatedAtMs <= CLOSED_WINDOW_MS;

const passes = (query: WorkSearchQuery, document: WorkDocument): boolean => {
  if (query.kind !== undefined && document.kind !== query.kind) return false;
  if (query.state === 'open' && document.identity.state !== 'open') return false;
  if (query.state === 'closed' && document.identity.state === 'open') return false;
  if (query.project !== undefined && document.identity.kind === 'card' && document.identity.project !== query.project)
    return false;
  return true;
};

const boosted = (score: number, document: WorkDocument, nowMs: number): number => {
  const ageDays = Math.max(0, nowMs - document.updatedAtMs) / DAY_MS;
  const recency = 1 + RECENCY_BOOST * 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS);
  return score * recency * (document.identity.state === 'open' ? OPEN_BOOST : 1);
};

/** The answer row: who it is, and the one line that shows why it matched. */
const hitOf = (document: WorkDocument, score: number, tokens: readonly string[], raw: number): WorkHit => {
  const match =
    raw >= ID_SCORE && tokens.length <= 1
      ? { field: 'id' as const, line: document.identity.title }
      : matchOf(document, tokens);
  return { ...document.identity, match, score: Math.round(score * 100) / 100 } as WorkHit;
};

const matchOf = (document: WorkDocument, tokens: readonly string[]): WorkHit['match'] => {
  for (const field of MATCH_ORDER) {
    const found = document.fields.find(candidate => candidate.field === field);
    const line = found === undefined ? undefined : matchLine(found.text, tokens);
    if (line !== undefined) return { field, line };
  }
  return { field: 'title', line: document.identity.title };
};

/** The weight two token sets share over the weight of both together. */
const weightedJaccard = (
  left: readonly string[],
  right: ReadonlySet<string>,
  idf: (token: string) => number,
): number => {
  const union = new Set([...left, ...right]);
  if (union.size === 0) return 0;
  let shared = 0;
  let all = 0;
  for (const token of union) {
    const weight = idf(token);
    all += weight;
    if (right.has(token) && left.includes(token)) shared += weight;
  }
  return all === 0 ? 0 : shared / all;
};
