/**
 * THE CANDIDATES A STORE'S INDEX FOUND, judged against the vault and scored (docs/work-search.md § Secrets).
 *
 * The index is the one matcher: a candidate stays whether or not this module can read the words in it. The ONE judgement made here
 * is the secret guard: a candidate whose text the vault CHANGED (it held a secret value) must still hold every word once masked, so
 * a hit never tells that a secret appears in a piece of work. Text the vault left alone is never judged.
 *
 * A candidate whose text did not travel whole (`long`: a store never cuts a text, because a cut can land inside a secret) is not
 * judged on what it carried, which is not all of its words: an unrelated secret in a short field must not take away a hit that
 * matched on public words. It is judged when it reaches the answer's page ({@link settle}): its text is read WHOLE, masked as a whole,
 * and only then cut into a line, so a cut can never expose part of a secret; if masking took the words away it is removed
 * there and then, and everything is scored again as if it had never been a candidate.
 */
import { holdsTerms } from '@ferretry/std';
import type { RankedWork, WorkSource, WorkSourceAnswer } from '../../../contract/index.ts';
import { type RawWork, type ScrubText, type WorkDocument, scrubbedWorkDocument } from './documents.ts';
import { type DirectHit, ID_SCORE } from './work-index.ts';

/** What an answer's best match scores once its relevance is read against its own best: a store's BM25 is comparable only within the store. */
const SCORE_SCALE = 10;
/** How many times a page is settled: each round judges the long candidates that reached it, and a removal can bring the next into view. */
export const MAX_SETTLE_ROUNDS = 4;

/** One candidate: where it came from, what it is as a masked document, and whether its long text is still unread. */
interface Entry {
  readonly source: WorkSource;
  readonly ranked: RankedWork;
  readonly document: WorkDocument;
  /** The candidate's long text has not been read whole yet. */
  readonly pending: boolean;
}

/** Whether masking changed the title or any field of a piece of work. */
const changed = (raw: RawWork, document: WorkDocument): boolean =>
  raw.identity.title !== document.identity.title ||
  raw.fields.some(([field, text]) => {
    const trimmed = text?.trim() ?? '';
    return trimmed.length > 0 && document.fields.find(candidate => candidate.field === field)?.text !== trimmed;
  });

/** The words of a document the guard reads: its id, its title and every field. */
const textOf = (document: WorkDocument): string =>
  [document.identity.id, document.identity.title, ...document.fields.map(field => field.text)].join(' ');

/** The candidates of every store, masked with the values known now; those the guard takes away are not among them. */
export const judged = async (
  answered: readonly { readonly source: WorkSource; readonly answer: WorkSourceAnswer }[],
  scrub: ScrubText,
  terms: readonly string[],
): Promise<readonly Entry[]> => {
  const entries: Entry[] = [];
  for (const { source, answer } of answered)
    for (const ranked of answer.works) {
      const document = await scrubbedWorkDocument(ranked.work, scrub);
      const long = ranked.long === true;
      if (ranked.named !== true && !long && changed(ranked.work, document) && !holdsTerms(textOf(document), terms))
        continue;
      entries.push({ source, ranked, document, pending: long });
    }
  return entries;
};

/** The entries as ranked hits: each read against the best of ITS store that is still here, so a candidate taken away moves no other score. */
export const hitsOf = (entries: readonly Entry[]): readonly DirectHit[] => {
  const best = new Map<WorkSource, number>();
  for (const { source, ranked } of entries) best.set(source, Math.max(best.get(source) ?? 0, ranked.relevance));
  return entries.map(({ source, ranked, document }) => ({
    document,
    named: ranked.named === true,
    score:
      ranked.named === true
        ? ID_SCORE
        : SCORE_SCALE * ((best.get(source) ?? 0) > 0 ? ranked.relevance / (best.get(source) ?? 1) : 1),
  }));
};

/** The fields of a candidate with the whole texts in place of the ones it did not carry (a field of the same name), or added when it had none. */
const withTexts = (fields: RawWork['fields'], whole: RawWork['fields']): RawWork['fields'] => [
  ...fields.map(([field, text]) => [field, whole.find(([name]) => name === field)?.[1] ?? text] as const),
  ...whole.filter(([name]) => !fields.some(([field]) => field === name)),
];

/** What settling a page came to. */
interface Settled {
  readonly entries: readonly Entry[];
  /** A candidate was taken away: the ranking, and with it the page, moved. */
  readonly removed: boolean;
}

/**
 * Judges the long candidates on the page: reads their texts whole (`read`, per source, by id), masks each as a whole, and keeps the
 * candidate with its text read whole when it still holds every word, else takes it away. A candidate whose text could not be read
 * (late, or too large for one read) is kept as it stands: its hit shows a line from its short texts, else its title, and is never
 * cut from text that was not masked. `undefined` when no long candidate is on the page.
 */
export const settle = async (
  entries: readonly Entry[],
  onPage: ReadonlySet<string>,
  context: {
    readonly scrub: ScrubText;
    readonly terms: readonly string[];
    readonly read: (
      source: WorkSource,
      ids: readonly string[],
    ) => Promise<ReadonlyMap<string, RawWork['fields'] | null>>;
  },
): Promise<Settled | undefined> => {
  const wanted = entries.filter(entry => entry.pending && onPage.has(entry.ranked.work.key));
  if (wanted.length === 0) return undefined;
  const wholes = new Map<WorkSource, ReadonlyMap<string, RawWork['fields'] | null>>();
  await Promise.all(
    [...new Set(wanted.map(entry => entry.source))].map(async source => {
      const ids = wanted.filter(entry => entry.source === source).map(entry => entry.ranked.work.identity.id);
      wholes.set(source, await context.read(source, ids));
    }),
  );
  const decided = new Map<Entry, Entry | null>();
  for (const entry of wanted) {
    const whole = wholes.get(entry.source)?.get(entry.ranked.work.identity.id);
    if (whole === undefined || whole === null) {
      // Not read: the hit stands as it is. Judged by the source on the masked text and found wanting: it is taken away.
      decided.set(entry, whole === null ? null : { ...entry, pending: false });
      continue;
    }
    const raw: RawWork = {
      ...entry.ranked.work,
      fields: withTexts(entry.ranked.work.fields, whole),
    };
    const document = await scrubbedWorkDocument(raw, context.scrub);
    decided.set(
      entry,
      entry.ranked.named !== true && changed(raw, document) && !holdsTerms(textOf(document), context.terms)
        ? null
        : { ...entry, document, pending: false },
    );
  }
  return {
    entries: entries.flatMap(entry => {
      const next = decided.get(entry);
      return next === undefined ? [entry] : next === null ? [] : [next];
    }),
    removed: [...decided.values()].some(next => next === null),
  };
};
