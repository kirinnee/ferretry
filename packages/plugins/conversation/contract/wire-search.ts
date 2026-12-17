/** Searching work and a ferret's own words (today's `work-search.ts`, `session-search.ts`). */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

const NonNegativeInteger = z.number().int().nonnegative();

export const MAX_WORK_SEARCH_QUERY_LENGTH = 200;
export const MAX_WORK_SEARCH_LIMIT = 50;
export const DEFAULT_WORK_SEARCH_LIMIT = 20;
export const WORK_SEARCH_CLOSED_WINDOW_DAYS = 30;
export const MAX_WORK_SEARCH_OFFSET = 250;
export const MAX_WORK_RELATED_TEXT_LENGTH = 4000;
export const MAX_WORK_RELATED_HITS = 5;

/** `card` is today's `task`; `ask` is today's `agenda` item (words of §1). Ids stay plain strings: Board and Asks own them. */
export const WorkKindSchema = z.enum(['card', 'ask']);
export type WorkKind = z.infer<typeof WorkKindSchema>;

/**
 * What a search is asked for by KIND: today's own spellings (`task`, `agenda`) are accepted beside `card` and `ask` and
 * mean the same, so a v4 script or an agent's old instructions (`--kind agenda`, `search_work kind: task`) still work.
 * The answer always says `card` or `ask`.
 */
export const WorkKindInputSchema = z
  .enum(['card', 'ask', 'task', 'agenda'])
  .transform((kind): WorkKind => (kind === 'task' ? 'card' : kind === 'agenda' ? 'ask' : kind));
export const WorkStateSchema = z.enum(['open', 'closed', 'dropped']);
export const WorkFieldSchema = z.enum([
  'id',
  'title',
  'summary',
  'ask',
  'premise',
  'context',
  'brief',
  'howToTest',
  'progress',
  'note',
  'body',
  'history',
  'resolution',
]);

const TOPIC = /^[\^!&]?(?:[^\s/]+\/)?(A[1-9][0-9]{0,8})$/iu;

/** A topic is one agenda item, named by its id: `A12`, `^A12` or `lead/A12`; it is read as the bare, upper-case id. */
export const WorkTopicSchema = z
  .string()
  .trim()
  .regex(TOPIC, 'a topic is an agenda item: A12, ^A12 or lead/A12')
  .transform(topic => (TOPIC.exec(topic)?.[1] ?? topic).toUpperCase());

export const WorkSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(MAX_WORK_SEARCH_QUERY_LENGTH),
  kind: WorkKindInputSchema.optional(),
  open: z.boolean().default(false),
  all: z.boolean().optional(),
  project: z.string().min(1).optional(),
  /** Only the work of one agenda item: its tasks (and theirs) and the item itself. */
  topic: WorkTopicSchema.optional(),
  limit: z.number().int().min(1).max(MAX_WORK_SEARCH_LIMIT).default(DEFAULT_WORK_SEARCH_LIMIT),
  /** Hits skipped: the next page of the same search starts at `offset + limit`. */
  offset: z.number().int().min(0).max(MAX_WORK_SEARCH_OFFSET).default(0),
});
export type WorkSearchQuery = z.infer<typeof WorkSearchQuerySchema>;

const hitBase = {
  id: z.string().min(1),
  title: z.string(),
  state: WorkStateSchema,
  standing: z.string().min(1),
  updatedAt: InstantSchema,
  match: z.strictObject({ field: WorkFieldSchema, line: z.string() }),
  score: z.number().nonnegative(),
};
export const WorkHitSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('card'),
    project: z.string().min(1),
    ferret: z.string().min(1).nullable(),
    ...hitBase,
  }),
  z.strictObject({ kind: z.literal('ask'), ferret: z.string().min(1), ...hitBase }),
]);
export type WorkHit = z.infer<typeof WorkHitSchema>;

export const WorkSearchResponseSchema = z.strictObject({
  hits: z.array(WorkHitSchema).max(MAX_WORK_SEARCH_LIMIT),
  total: NonNegativeInteger,
  indexed: z.strictObject({ cards: NonNegativeInteger, asks: NonNegativeInteger }),
  olderHidden: NonNegativeInteger.optional(),
  /** There is more than this answer holds: another page, or a search that ran out of its time and answered what it had. */
  more: z.boolean().optional(),
});
export type WorkSearchResponse = z.infer<typeof WorkSearchResponseSchema>;

export const WorkRelatedRequestSchema = z.strictObject({
  kind: WorkKindSchema,
  title: z.string().trim().min(1).max(MAX_WORK_RELATED_TEXT_LENGTH),
  ask: z.string().trim().max(MAX_WORK_RELATED_TEXT_LENGTH).optional(),
});
export type WorkRelatedRequest = z.infer<typeof WorkRelatedRequestSchema>;

export const WorkRelatedResponseSchema = z.strictObject({
  matches: z
    .array(z.strictObject({ strength: z.enum(['strong', 'weak']), hit: WorkHitSchema }))
    .max(MAX_WORK_RELATED_HITS),
});
export type WorkRelatedResponse = z.infer<typeof WorkRelatedResponseSchema>;

/** The `search_work` agent tool's input (today's MCP schema). */
export const SearchWorkToolInputSchema = z.strictObject({
  query: z.string().min(1).max(MAX_WORK_SEARCH_QUERY_LENGTH),
  kind: WorkKindInputSchema.optional(),
  open: z.boolean().optional(),
  all: z.boolean().optional(),
});

/** A hit without its match and score: who a piece of work is, as every answer about it says. */
export type WorkIdentity = WorkHit extends infer Hit
  ? Hit extends WorkHit
    ? Omit<Hit, 'match' | 'score'>
    : never
  : never;

/**
 * A piece of work as its source knows it, nothing scrubbed yet: Conversation scrubs every text before it is indexed or
 * shown. A source hands back the same object while the piece of work has not changed, so the search re-indexes by
 * identity.
 */
export interface RawWork {
  /** `card:F303`, or `ask:A3`. */
  readonly key: string;
  readonly kind: WorkKind;
  readonly identity: WorkIdentity;
  readonly updatedAtMs: number;
  /** In a fixed order; empties are dropped. Only the fields named here are searchable. */
  readonly fields: readonly (readonly [z.infer<typeof WorkFieldSchema>, string | null | undefined])[];
}

/** What an INDEXED source is asked: the candidates for one search, best first. The words are the source's to find, never to judge. */
export interface WorkSourceSearch {
  readonly q: string;
  readonly open: boolean;
  /** Closed work last touched before this instant is left out; absent: none is. */
  readonly closedSince?: string;
  readonly project?: string;
  /** A bare agenda id (`A12`). */
  readonly topic?: string;
  /** How many candidates, best first. */
  readonly limit: number;
}

/** An indexed source's candidates: the pieces of work whose stored text holds the words (the service judges them on masked text). */
export interface WorkSourceAnswer {
  readonly works: readonly RawWork[];
  /** How many pieces of work match (a source may cap the count). */
  readonly total: number;
  /** More match than `works` holds, or the source ran out of its time. */
  readonly more: boolean;
}

/** Where some of the work comes from (Board hands over its cards through `search.sources`). */
export interface WorkSource {
  readonly id: string;
  /** Read on every search (a source held in memory) rather than only when it changed or a sweep runs. */
  readonly cheap?: true;
  /** The one kind of work it holds, so a search for the other kind never asks it. */
  readonly holds?: WorkKind;
  list(): Promise<readonly RawWork[]>;
  /**
   * Finds the candidates of a search in the source's own index, in a bounded read. A source that has it is NEVER listed for
   * a search (it may be listed for the related check): a search must not read the whole of what it searches.
   */
  search?(request: WorkSourceSearch): Promise<WorkSourceAnswer>;
  /** The pieces of work a query NAMES by id, read directly: an id finds its work at any age, however far `list` reads. */
  lookup?(query: string): Promise<readonly RawWork[]>;
}
