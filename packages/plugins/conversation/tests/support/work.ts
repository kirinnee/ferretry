import { holdsTerms, type Instant, searchTerms } from '@ferretry/std';
import {
  WorkSearchQuerySchema,
  type WorkKind,
  type WorkSearchQuery,
  type RankedWork,
  type WorkSourceAnswer,
  type WorkSourceSearch,
  type WorkSourceTexts,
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

/** What a fake index holds of a piece of work: its id, title and every field, as STORED (nothing masked). */
const storedText = (work: RawWork): string =>
  [work.identity.id, work.identity.title, ...work.fields.map(([, text]) => text ?? '')].join(' ');

/** The pieces of work a fake index holds, and whether it is partial or has more: the test's to set. */
export interface FakeIndexAnswer {
  readonly works: readonly RawWork[];
  readonly more: boolean;
  readonly partial: boolean;
  readonly building?: true;
}

/**
 * A source with its own index: a search asks it for candidates and never lists it. `found` is what its index holds (the
 * test's to set); the fake index MATCHES like a real one does: on the stored text, whole query, a word as the start of a word,
 * with the title above the rest, and the id it is asked for first. `asked` records every request, so a test can say what the
 * service sent.
 */
export class IndexedSource extends FakeSource {
  readonly asked: WorkSourceSearch[] = [];
  /** What the answer's page asked for whole, by request. */
  readonly textsAsked: WorkSourceTexts[] = [];
  /**
   * The WHOLE texts of the pieces of work whose texts are too long to travel with a candidate, by id: such a candidate is carried
   * as `found` holds it (its long text absent), said `long`, and matched on its whole text, as the real index does.
   */
  readonly whole = new Map<string, RawWork['fields']>();
  found: FakeIndexAnswer;
  searchFails = false;
  textsFail = false;
  /** The ids whose whole text the source cannot give (late, or too large for one read). */
  readonly textsMissing = new Set<string>();
  /** The ids the source judged on their masked whole text and found no longer holding the words (as Asks does). */
  readonly textsGone = new Set<string>();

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
      const whole = this.whole.get(work.identity.id);
      const stored = whole === undefined ? work : { ...work, fields: [...work.fields, ...whole] };
      if (!named && !holdsTerms(storedText(stored), terms)) continue;
      const inTitle = holdsTerms(work.identity.title, terms);
      works.push({
        work,
        relevance: inTitle ? 2 : 1,
        ...(named ? { named: true as const } : {}),
        ...(whole === undefined ? {} : { long: true as const }),
      });
    }
    return {
      works,
      more: this.found.more,
      partial: this.found.partial,
      ...(this.found.building === true ? { building: true as const } : {}),
    };
  }

  async texts(request: WorkSourceTexts): Promise<ReadonlyMap<string, RawWork['fields'] | null>> {
    this.textsAsked.push(request);
    if (this.textsFail) throw new Error('the texts are unreadable');
    return new Map(
      request.ids.flatMap((id): [string, RawWork['fields'] | null][] => {
        const whole = this.whole.get(id);
        return whole === undefined || this.textsMissing.has(id) ? [] : [[id, this.textsGone.has(id) ? null : whole]];
      }),
    );
  }
}
