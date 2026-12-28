/** Searching work and a ferret's own words (today's `work-search.ts`, `session-search.ts`). */
import { ASK_OBJECT_KINDS } from '@ferretry/core-asks/contract/v2';
import { type Deadline, InstantSchema } from '@ferretry/std';
import { z } from 'zod';

const NonNegativeInteger = z.number().int().nonnegative();

export const MAX_WORK_SEARCH_QUERY_LENGTH = 200;
export const MAX_WORK_SEARCH_LIMIT = 50;
export const DEFAULT_WORK_SEARCH_LIMIT = 20;
export const WORK_SEARCH_CLOSED_WINDOW_DAYS = 30;
/** The longest line a hit shows of the text it matched, in CHARACTERS (never tokens: one long token, an inline image or a hash, is one token). */
export const SNIPPET_MAX_CHARS = 300;
/** The furthest offset a caller may NAME (`offset`). A cursor is not bound by it: it reaches every candidate, see {@link MAX_WORK_SEARCH_REACH}. */
export const MAX_WORK_SEARCH_OFFSET = 250;
/**
 * How many hits one search can ever reach by following its cursors: every store's candidate window together (two stores of 300
 * today). `total` never counts past it, so a page that says there is more always names the next. A cursor offset is below it.
 */
export const MAX_WORK_SEARCH_REACH = 1_000;
/**
 * The version of the answer a caller asks for, as `v=2` in the query. WITHOUT IT the answer is exactly the one every earlier caller
 * parses (`hits`, `total`, `indexed`, `olderHidden`): those parse strictly and refuse a key they do not know. With it the
 * answer also names what a pager needs: `more`, `next`, `truncated`, `partial` and `building`.
 */
export const WORK_SEARCH_WIRE_VERSION = 2;
export const MAX_WORK_RELATED_TEXT_LENGTH = 4000;
export const MAX_WORK_RELATED_HITS = 5;

/** `card` is today's `task`; `ask` is today's `agenda` item (words of §1). Ids stay plain strings: Board and Asks own them. */
export const WorkKindSchema = z.enum(['card', 'ask']);
export type WorkKind = z.infer<typeof WorkKindSchema>;

/** The two objects of Asks a search can be limited to by the ask row's own kind. */
export const WorkAskKindSchema = z.enum(ASK_OBJECT_KINDS);
export type WorkAskKind = z.infer<typeof WorkAskKindSchema>;

/**
 * What a search is asked for by KIND: `task` is the other name of `card`; `ask` is every ask; `topic` and `agenda` are the asks
 * whose own row is a topic or an agenda (E22b: they read the row's real kind, they are no longer another name for `ask`). The answer
 * always says `card` or `ask`. {@link workKindOf} reads one.
 */
export const WorkKindInputSchema = z.enum(['card', 'ask', 'task', 'agenda', 'topic']);
export type WorkKindInput = z.infer<typeof WorkKindInputSchema>;

/** A kind as asked, resolved: the store that holds it, and the ask kind inside Asks when it names one. */
export const workKindOf = (kind: WorkKindInput): { readonly kind: WorkKind; readonly askKind?: WorkAskKind } =>
  kind === 'task' || kind === 'card'
    ? { kind: 'card' }
    : kind === 'topic' || kind === 'agenda'
      ? { kind: 'ask', askKind: kind }
      : { kind: 'ask' };
export const WorkStateSchema = z.enum(['open', 'closed', 'dropped']);
/** Which pieces of work a search is asked for by STATE: the open ones, the closed ones (closed, dropped, addressed) or both. */
export const WorkStateFilterSchema = z.enum(['open', 'closed', 'all']);
export type WorkStateFilter = z.infer<typeof WorkStateFilterSchema>;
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

const TOPIC = /^(?:([^\s/]+)\/)?(A[1-9][0-9]{0,8})$/iu;

/**
 * A topic is one agenda item. Its key is the board's own, `<ferret>/<ask id>` (`lead/A12`), and it is kept whole end to end; a
 * bare id (`A12`) names the item without its ferret and is resolved against the asks store by the daemon. The id is
 * read upper-case, the ferret as written.
 */
export const WorkTopicSchema = z
  .string()
  .trim()
  .regex(TOPIC, 'a topic is named by its number, like A12 or lead/A12 (in a command: T12 or lead/T12)')
  .transform(topic => {
    const found = TOPIC.exec(topic);
    const id = found?.[2]?.toUpperCase() ?? topic;
    return found?.[1] === undefined ? id : `${found[1]}/${id}`;
  });

/**
 * What a search carries besides its page: the query a cursor belongs to. A continuation is only good for the search that made
 * it, so a cursor names this and the daemon refuses one that was made for another.
 */
const signatureOf = (query: {
  readonly q: string;
  readonly kind?: WorkKind | undefined;
  readonly askKind?: WorkAskKind | undefined;
  readonly state: WorkStateFilter;
  readonly all?: boolean | undefined;
  readonly project?: string | undefined;
  readonly topic?: string | undefined;
}): string =>
  JSON.stringify([
    query.q,
    query.kind ?? null,
    query.askKind ?? null,
    query.state,
    query.all ?? null,
    query.project ?? null,
    query.topic ?? null,
  ]);

/** A short, stable digest of a text (cyrb53, base 36): it names a search inside a cursor; it is a consistency check, never a secret. */
const digest = (text: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
};

/**
 * The cursor of the page that starts at `offset`: opaque to a client, verified by the daemon (`<offset>.<asOf>.<digest>`). It carries
 * the instant (`asOf`, epoch ms) the search began at, and every page of the search is judged AT THAT INSTANT (the window of closed
 * work, how recent a hit is), so a page does not move because time did: the pages are disjoint and complete while the work is unchanged.
 */
export const workSearchCursor = (query: Parameters<typeof signatureOf>[0], offset: number, asOf: number): string =>
  `${String(offset)}.${String(asOf)}.${digest(`${signatureOf(query)}@${String(asOf)}`)}`;

const CURSOR = /^([0-9]{1,3})\.([0-9]{1,15})\.([0-9a-z]{1,16})$/u;

const WorkSearchInputSchema = z.strictObject({
  q: z.string().trim().min(1).max(MAX_WORK_SEARCH_QUERY_LENGTH),
  kind: WorkKindInputSchema.optional(),
  /** `open: true` is the earlier spelling of `state: open`. */
  open: z.boolean().optional(),
  state: WorkStateFilterSchema.optional(),
  all: z.boolean().optional(),
  project: z.string().min(1).optional(),
  /** Only the work of one agenda item: its tasks (and theirs) and the item itself. */
  topic: WorkTopicSchema.optional(),
  limit: z.number().int().min(1).max(MAX_WORK_SEARCH_LIMIT).default(DEFAULT_WORK_SEARCH_LIMIT),
  /** The answer asked for: `2` adds the paging metadata, see {@link WORK_SEARCH_WIRE_VERSION}. Absent: the answer every earlier caller parses. */
  v: z.literal(WORK_SEARCH_WIRE_VERSION).optional(),
  /** Hits skipped: the next page of the same search starts at `offset + limit`. */
  offset: z.number().int().min(0).max(MAX_WORK_SEARCH_OFFSET).optional(),
  /** The continuation an answer named (`next`), in place of an offset: it is only good for the search that made it. */
  cursor: z.string().min(1).max(1_024).optional(),
});

/** What a search is asked, resolved: the state spelled one way, the offset a cursor named, and the instant a cursor's search began at. */
export type WorkSearchQuery = Omit<
  z.output<typeof WorkSearchInputSchema>,
  'kind' | 'open' | 'state' | 'cursor' | 'offset'
> & {
  readonly kind?: WorkKind;
  /** `topic` or `agenda`: only the asks whose own row is of that kind (`kind` is then `ask`). */
  readonly askKind?: WorkAskKind;
  readonly state: WorkStateFilter;
  readonly offset: number;
  /** The instant (epoch ms) a cursor's search began at; absent for a first page, which begins now. */
  readonly asOf?: number;
};

export const WorkSearchQuerySchema = WorkSearchInputSchema.transform((input, context): WorkSearchQuery => {
  const { open, state: asked, cursor, offset: given, kind: askedKind, ...rest } = input;
  const refuse = (message: string, path: string): never => {
    context.addIssue({ code: 'custom', message, path: [path] });
    return z.NEVER;
  };
  if (open === true && asked !== undefined && asked !== 'open') return refuse('open means state=open', 'open');
  const state: WorkStateFilter = asked ?? (open === true ? 'open' : 'all');
  const query = { ...rest, ...(askedKind === undefined ? {} : workKindOf(askedKind)), state };
  if (cursor === undefined) return { ...query, offset: given ?? 0 };
  if (given !== undefined) return refuse('give an offset or a cursor, not both', 'cursor');
  const found = CURSOR.exec(cursor);
  const at = Number(found?.[1]);
  if (found === null || at >= MAX_WORK_SEARCH_REACH) return refuse('that cursor is not one this daemon made', 'cursor');
  if (found[3] !== digest(`${signatureOf(query)}@${found[2] ?? ''}`))
    return refuse('that cursor belongs to another search', 'cursor');
  return { ...query, offset: at, asOf: Number(found[2]) };
});

const hitBase = {
  id: z.string().min(1),
  title: z.string(),
  state: WorkStateSchema,
  standing: z.string().min(1),
  updatedAt: InstantSchema,
  match: z.strictObject({ field: WorkFieldSchema, line: z.string().max(SNIPPET_MAX_CHARS) }),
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
  /** Another page exists for this search, and `next` names it: `more` and `next` are present together or not at all. */
  more: z.boolean().optional(),
  /** The search looked at the best candidates of each store and more matched than that window holds: the pages end early, so narrow the query. */
  truncated: z.boolean().optional(),
  /** A store ran out of the search's time (or was busy): the answer holds what was read before, and the rest was not judged. */
  partial: z.boolean().optional(),
  /** The page after this one, for the same search (`cursor`): present only while another page exists and may be asked for. */
  next: z.string().min(1).max(1_024).optional(),
  /** A store's index is still being filled after an upgrade, so it was not searched yet: ask again in a moment. Goes with `partial`. */
  building: z.boolean().optional(),
});
export type WorkSearchResponse = z.infer<typeof WorkSearchResponseSchema>;

/**
 * The answer as every caller that did not ask for `v=2` parses it: the keys of the first shape and no other, whatever else the search
 * knows. A strict reader refuses a key it has not heard of, so a daemon that adds one must not send it to a caller that never asked.
 */
export const workSearchBaseShape = (answer: WorkSearchResponse): WorkSearchResponse => ({
  hits: answer.hits,
  total: answer.total,
  indexed: answer.indexed,
  ...(answer.olderHidden === undefined ? {} : { olderHidden: answer.olderHidden }),
});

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
  state: WorkStateFilterSchema.optional(),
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

/** What an INDEXED source is asked: the candidates for one search, best first. The words are the source's index's to match, never the service's to judge. */
export interface WorkSourceSearch {
  readonly q: string;
  readonly state: WorkStateFilter;
  /** Closed work last touched before this instant is left out of the window; absent: none is. */
  readonly closedSince?: string;
  /** The other side of the window: ONLY the closed work last touched before `closedSince` (what the window left out). */
  readonly olderOnly?: boolean;
  /** An exact id the query names (`F291`, `A3`): found whatever its age, the window never applies. */
  readonly named?: string;
  readonly project?: string;
  /** The ask kind inside Asks the search is limited to (`topic` or `agenda`); absent: every ask. */
  readonly askKind?: WorkAskKind;
  /** The topic's key: `lead/A12` when it stands on a ferret's board, else its bare id (`A12`), resolved already. */
  readonly topic?: string;
  /** The FERRET asking, when one is: what it may read of the work applies before anything is matched. Absent for the owner and a device. */
  readonly caller?: string;
  /** How many candidates, best first: the same window for every page of a search. */
  readonly limit: number;
  /** The one budget every read of this search shares. */
  readonly deadline: Deadline;
}

/** A piece of work an index found, with how the index ranked it. */
export interface RankedWork {
  readonly work: RawWork;
  /** The index's own rank, higher is better, never below 0. Comparable within one source's answer only: the service ranks each answer against its own best. */
  readonly relevance: number;
  /** An exact id named it: it ranks above any text. */
  readonly named?: true;
}

/**
 * An indexed source's candidates: the pieces of work its index matched, best first. The index holds MASKED text only (the vault masked
 * every field before it entered), and is the ONE matcher: the service ranks these (relevance, open, recent) and judges nothing, so
 * what the index matched, counted and carries is what a reader may read.
 */
export interface WorkSourceAnswer {
  readonly works: readonly RankedWork[];
  /** More match than `works` holds: the window was full. */
  readonly more: boolean;
  /** A read ran out of the search's time or found the store busy: `works` is what was read before, the rest was not judged. */
  readonly partial: boolean;
  /** The store's index cannot be trusted yet (it is being built, or was made under other secret values and is being made again): `works` is empty, and a later search answers. */
  readonly building?: true;
}

/** The excerpts of some pieces of work of one source, for an answer's page. */
export interface WorkSourceExcerpts {
  /** The ids of the pieces of work (`F303`, `A3`), as the source's own candidates named them. */
  readonly ids: readonly string[];
  readonly q: string;
  /** The FERRET asking, as in {@link WorkSourceSearch}: what it may read applies here too. */
  readonly caller?: string;
  readonly deadline: Deadline;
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
  /**
   * The excerpts of the long texts that matched, for the few pieces of work on an answer's page: each entry adds the field of the same
   * name, cut by the store's index around the words from text the vault already MASKED, so no cut can land inside a secret. A piece
   * whose excerpt could not be read in time is simply absent, and its hit then shows its title: an excerpt never decides what is a hit.
   */
  excerpts?(request: WorkSourceExcerpts): Promise<ReadonlyMap<string, RawWork['fields']>>;
  /** The pieces of work a query NAMES by id, read directly: an id finds its work at any age, however far `list` reads. */
  lookup?(query: string): Promise<readonly RawWork[]>;
}
