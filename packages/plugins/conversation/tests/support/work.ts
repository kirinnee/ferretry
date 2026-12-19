import { type Instant, searchTerms } from '@ferretry/std';
import {
  WorkSearchQuerySchema,
  type WorkKind,
  type WorkSearchQuery,
  type RankedWork,
  type WorkSourceAnswer,
  type WorkSourceSearch,
  type WorkSourceExcerpts,
} from '../../contract/index.ts';
import { askKey, cardKey, workDocument, type RawWork, type WorkDocument } from '../../daemon/search/lib/documents.ts';
import type { WorkField } from '../../daemon/search/lib/documents.ts';
import type { WorkRedaction, WorkSource } from '../../daemon/search/lib/service.ts';

export const NOW_MS = Date.parse('2026-10-30T10:00:00.000Z');
export const DAY_MS = 86_400_000;
const at = (ms: number): Instant => new Date(ms).toISOString() as Instant;
const same = (text: string): string => text;

export const query = (q: string, rest: Record<string, unknown> = {}): WorkSearchQuery =>
  WorkSearchQuerySchema.parse({ q, ...rest });

interface WorkInput {
  readonly id: string;
  readonly title: string;
  readonly state?: 'open' | 'closed' | 'dropped';
  readonly standing?: string;
  readonly updatedAtMs?: number;
  readonly fields?: Partial<Record<WorkField, string>>;
}

/** A task as its source hands it over. */
export const taskWork = (
  input: WorkInput & { readonly project?: string; readonly ferret?: string | null },
): RawWork => ({
  key: cardKey(input.id),
  kind: 'card',
  updatedAtMs: input.updatedAtMs ?? NOW_MS,
  identity: {
    kind: 'card',
    id: input.id,
    project: input.project ?? 'p1',
    ferret: input.ferret ?? null,
    title: input.title,
    state: input.state ?? 'open',
    standing: input.standing ?? 'Todo',
    updatedAt: at(input.updatedAtMs ?? NOW_MS),
  },
  fields: [['id', input.id], ['title', input.title], ...(Object.entries(input.fields ?? {}) as [WorkField, string][])],
});

/** An ask as its source hands it over. */
export const askWork = (input: WorkInput & { readonly ferret?: string }): RawWork => ({
  key: askKey(input.id),
  kind: 'ask',
  updatedAtMs: input.updatedAtMs ?? NOW_MS,
  identity: {
    kind: 'ask',
    id: input.id,
    ferret: input.ferret ?? 'lead',
    title: input.title,
    state: input.state ?? 'open',
    standing: input.standing ?? 'open',
    updatedAt: at(input.updatedAtMs ?? NOW_MS),
  },
  fields: [['id', input.id], ['title', input.title], ...(Object.entries(input.fields ?? {}) as [WorkField, string][])],
});

export const doc = (work: RawWork, scrub: (text: string) => string = same): WorkDocument => workDocument(work, scrub);

/** A source under the test's control: replace a piece of work's object to "write" it. */
export class FakeSource implements WorkSource {
  readonly works = new Map<string, RawWork>();
  reads = 0;
  failing = false;

  constructor(
    readonly id: string,
    works: readonly RawWork[] = [],
    readonly cheap?: true,
  ) {
    for (const work of works) this.works.set(work.key, work);
  }

  async list(): Promise<readonly RawWork[]> {
    this.reads += 1;
    if (this.failing) throw new Error('the source is unreadable');
    return [...this.works.values()];
  }
}

/** A redactor that masks the values it is given, with an epoch the test moves. */
export class FakeRedaction implements WorkRedaction {
  values: readonly string[] = [];
  generation = 1;
  batches = 0;
  /** As the daemon is wired today: the kernel's redaction announces no generation, so the index's counts are not trusted. */
  epochTracksValues = false;

  async batch<T>(work: (scrub: (text: string) => Promise<string>) => Promise<T>): Promise<T> {
    this.batches += 1;
    const values = this.values;
    return await work(async text => values.reduce((masked, value) => masked.split(value).join('[redacted]'), text));
  }

  async epoch(): Promise<string> {
    return String(this.generation);
  }
}

/** What a fake index holds of a piece of work: its id, title and every field. The index holds MASKED text, so a test puts masked text in. */
const storedText = (work: RawWork): string =>
  [work.identity.id, work.identity.title, ...work.fields.map(([, text]) => text ?? '')].join(' ');

/** Whether every term starts a word of the text: how a real index matches (a word as the start of a word, the case folded). */
const holds = (text: string, terms: readonly string[]): boolean => {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) as string[];
  return terms.every(term => words.some(word => word.startsWith(term.toLowerCase())));
};

/** The pieces of work a fake index holds, and whether it is partial or has more: the test's to set. */
export interface FakeIndexAnswer {
  readonly works: readonly RawWork[];
  readonly more: boolean;
  readonly partial: boolean;
  readonly building?: true;
}

/**
 * A source with its own index: a search asks it for candidates and never lists it. `found` is what its index holds (the
 * test's to set); the fake index MATCHES like a real one does: on the indexed text, whole query, a word as the start of a word,
 * with the title above the rest, and the id it is asked for first. The index holds MASKED text, so what it matches, counts and
 * cuts an excerpt from is what a reader may read. `asked` records every request, so a test can say what the service sent.
 */
export class IndexedSource extends FakeSource {
  readonly asked: WorkSourceSearch[] = [];
  /** What the answer's page asked for as excerpts, by request. */
  readonly excerptsAsked: WorkSourceExcerpts[] = [];
  /** The excerpts the index cuts around the words, by id: what a hit shows of a long text. */
  readonly excerptsOf = new Map<string, RawWork['fields']>();
  /** Text the index holds of a piece of work that the candidate does not carry (a long field: the store's rows hold no long text), by id. */
  readonly indexedOnly = new Map<string, string>();
  found: FakeIndexAnswer;
  searchFails = false;
  excerptsFail = false;
  /** The ids whose excerpt the source could not cut (late, or too large for one read). */
  readonly excerptsMissing = new Set<string>();

  constructor(
    id: string,
    readonly holds?: WorkKind,
    works: readonly RawWork[] = [],
  ) {
    super(id, works);
    this.found = { works, more: false, partial: false };
  }

  async search(request: WorkSourceSearch): Promise<WorkSourceAnswer> {
    this.asked.push(request);
    if (this.searchFails) throw new Error('the index is unreadable');
    const terms = searchTerms(request.q);
    const works: RankedWork[] = [];
    for (const work of this.found.works) {
      const named = request.named !== undefined && work.identity.id === request.named;
      if (!named && !holds(`${storedText(work)} ${this.indexedOnly.get(work.identity.id) ?? ''}`, terms)) continue;
      const inTitle = holds(work.identity.title, terms);
      works.push({ work, relevance: inTitle ? 2 : 1, ...(named ? { named: true as const } : {}) });
    }
    return {
      works,
      more: this.found.more,
      partial: this.found.partial,
      ...(this.found.building === true ? { building: true as const } : {}),
    };
  }

  async excerpts(request: WorkSourceExcerpts): Promise<ReadonlyMap<string, RawWork['fields']>> {
    this.excerptsAsked.push(request);
    if (this.excerptsFail) throw new Error('the excerpts are unreadable');
    return new Map(
      request.ids.flatMap((id): [string, RawWork['fields']][] => {
        const cut = this.excerptsOf.get(id);
        return cut === undefined || this.excerptsMissing.has(id) ? [] : [[id, cut]];
      }),
    );
  }
}
