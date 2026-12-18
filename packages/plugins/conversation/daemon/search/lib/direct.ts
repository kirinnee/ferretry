/**
 * THE CANDIDATES A STORE'S INDEX FOUND, shaped and scored (docs/work-search.md § Indexed search).
 *
 * The store's index is the one matcher and it holds MASKED text only: the vault masked the whole of every field before it entered
 * the index, so a candidate is a hit exactly when a reader may read the words that matched it. Nothing is judged here at read
 * time: no hit is dropped for what its text says, and nothing is counted from text that was not masked.
 *
 * What this module does is shape: each candidate becomes a document whose title and fields are masked once more for DISPLAY (a short
 * row text the store hands over as stored), and, for the few hits of the answer's page, the excerpts the store's index cut around the
 * words are added to it so a hit can show the line it matched on.
 */
import type { RankedWork, WorkSource, WorkSourceAnswer } from '../../../contract/index.ts';
import { type RawWork, type ScrubText, type WorkDocument, type WorkField, scrubbedWorkDocument } from './documents.ts';
import { type DirectHit, ID_SCORE } from './work-index.ts';

/** What an answer's best match scores once its relevance is read against its own best: a store's BM25 is comparable only within the store. */
const SCORE_SCALE = 10;

/** One candidate: where it came from, and what it is as a document masked for display. */
export interface Entry {
  readonly source: WorkSource;
  readonly ranked: RankedWork;
  readonly document: WorkDocument;
  /** The fields whose text is the store's own excerpt: the store's index matched words in them (an excerpt is empty where nothing matched). */
  readonly excerpted?: readonly WorkField[];
}

/** The candidates of every store as documents masked for display. */
export const entriesOf = async (
  answered: readonly { readonly source: WorkSource; readonly answer: WorkSourceAnswer }[],
  scrub: ScrubText,
): Promise<readonly Entry[]> => {
  const entries: Entry[] = [];
  for (const { source, answer } of answered)
    for (const ranked of answer.works)
      entries.push({ source, ranked, document: await scrubbedWorkDocument(ranked.work, scrub) });
  return entries;
};

/** The entries as ranked hits: each read against the best of ITS store, so a store's relevance is compared only within itself. */
export const hitsOf = (entries: readonly Entry[]): readonly DirectHit[] => {
  const best = new Map<WorkSource, number>();
  for (const { source, ranked } of entries) best.set(source, Math.max(best.get(source) ?? 0, ranked.relevance));
  return entries.map(({ source, ranked, document, excerpted }) => ({
    document,
    ...(excerpted === undefined ? {} : { excerpted }),
    named: ranked.named === true,
    score:
      ranked.named === true
        ? ID_SCORE
        : SCORE_SCALE * ((best.get(source) ?? 0) > 0 ? ranked.relevance / (best.get(source) ?? 1) : 1),
  }));
};

/** The fields of a candidate with the excerpts added (a field of the same name is replaced by its excerpt). */
const withExcerpts = (fields: RawWork['fields'], excerpts: RawWork['fields']): RawWork['fields'] => [
  ...fields.map(([field, text]) => [field, excerpts.find(([name]) => name === field)?.[1] ?? text] as const),
  ...excerpts.filter(([name]) => !fields.some(([field]) => field === name)),
];

/**
 * The entries on the answer's page with the excerpts their store's index cut (`excerpts`, per source, by id), masked for display like the
 * rest. An entry whose excerpt was not read keeps what it has: its line is then cut from its other fields, else its title. An excerpt
 * never decides what is a hit; it only says where the words are.
 */
export const excerpted = async (
  entries: readonly Entry[],
  onPage: ReadonlySet<string>,
  excerpts: ReadonlyMap<WorkSource, ReadonlyMap<string, RawWork['fields']>>,
  scrub: ScrubText,
): Promise<readonly Entry[]> =>
  await Promise.all(
    entries.map(async entry => {
      const found = onPage.has(entry.ranked.work.key)
        ? excerpts.get(entry.source)?.get(entry.ranked.work.identity.id)
        : undefined;
      if (found === undefined) return entry;
      const work: RawWork = { ...entry.ranked.work, fields: withExcerpts(entry.ranked.work.fields, found) };
      const matched = found.filter(([, text]) => (text ?? '').trim().length > 0).map(([field]) => field);
      return { ...entry, document: await scrubbedWorkDocument(work, scrub), excerpted: matched };
    }),
  );
