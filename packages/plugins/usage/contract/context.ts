/**
 * `GET /v1/ferrets/:ferretId/context?scope=pack|self` — where a ferret's (or a whole pack's) tokens went, turn by turn
 * (the Context view; plan "View B", phase C1).
 *
 * EVERY NUMBER IS MEASURED OR ESTIMATED, AND THE SHAPE SAYS WHICH.
 * - MEASURED: read from the transcript's usage records, timestamps and compaction events, priced from the rate catalog.
 * - ESTIMATED: a size attributed to a part of the context (a tool result, a file read, a message) by counting bytes at
 *   {@link ESTIMATE_BYTES_PER_TOKEN} per token. Each is an {@link EstimatedTokens}, whose `estimated: true` cannot be
 *   dropped by a client that reads the type, and the app draws every one with a `~`. {@link CONTEXT_ESTIMATED_FIELDS}
 *   lists them all, so the claim is checkable in one place.
 *
 * NOTHING MISSING IS A ZERO. A number the transcript could not state is `null` with a sentence beside it (`why`, `note`),
 * and a limit that cut the work short is `partial` with its sentence, never a silent short answer.
 */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';
import { CommandCostSchema } from './command-cost.ts';

/** How many bytes of text or JSON stand for one token in an estimate: the usual rule of thumb for code and prose. */
export const ESTIMATE_BYTES_PER_TOKEN = 4;

export const ContextScopeSchema = z.enum(['pack', 'self']);
export type ContextScope = z.infer<typeof ContextScopeSchema>;

const Count = z.number().int().nonnegative();

/** A token figure attributed to a part of the context by counting bytes. Always estimated; the flag is the type's. */
export const EstimatedTokensSchema = z.strictObject({ tokens: Count, estimated: z.literal(true) });
export type EstimatedTokens = z.infer<typeof EstimatedTokensSchema>;

/** What the calls cost at the rate catalog's list prices, and how many calls could not be priced. */
export const ContextCostSchema = z.strictObject({
  /** Whole USD micros of the priced calls. */
  usdMicros: Count,
  /** Calls with no price (no rate for their model, or no model named): their cost is NOT in `usdMicros`. */
  unpricedCalls: Count,
  /** Why the first unpriced call could not be priced, in a sentence; absent when every call was priced. */
  why: z.string().optional(),
});
export type ContextCost = z.infer<typeof ContextCostSchema>;

export const CACHE_MISS_REASONS = [
  'first-call',
  'model-switch',
  'compaction',
  'ttl-gap',
  'settings-change',
  'unknown',
] as const;
export const CacheMissReasonSchema = z.enum(CACHE_MISS_REASONS);
export type CacheMissReason = z.infer<typeof CacheMissReasonSchema>;

/** A turn's cache miss: the reason (by the rules in `cache-miss.ts`), the sentence that names its evidence and how many calls missed. */
export const CacheMissSchema = z.strictObject({
  reason: CacheMissReasonSchema,
  /** The input of the turn's largest missed call that was written to the cache again instead of read (measured). */
  tokens: Count,
  detail: z.string(),
  calls: Count,
});

export const ADDED_KINDS = ['file-read', 'tool-result', 'message'] as const;
export const AddedItemSchema = z.strictObject({
  kind: z.enum(ADDED_KINDS),
  /** The tool and the short masked name of what it acted on ("Read /work/a.ts"), or "Messages". At most 96 characters. */
  label: z.string(),
  tokens: EstimatedTokensSchema,
});
export type AddedItem = z.infer<typeof AddedItemSchema>;

export const ContextTurnSchema = z.strictObject({
  ferret: FerretIdSchema,
  /** The turn's number in its ferret, from 1. */
  n: Count,
  at: InstantSchema,
  /** First event to last event of the turn, in ms. */
  durationMs: Count.nullable(),
  /** The model of the turn's last call, and how many different models its calls ran on. */
  model: z.string().nullable(),
  models: Count,
  /** Model requests in the turn (a reply split over several records is one). */
  calls: Count,
  /** Billed input read from the cache, and billed input that was not (uncached plus cache writes). */
  inCache: Count,
  inNew: Count,
  out: Count,
  /** Share of the turn's billed input read from the cache, 0–100; `null` when it billed no input. */
  hitPercent: z.number().min(0).max(100).nullable(),
  costUsdMicros: Count.nullable(),
  /** Why `costUsdMicros` is null (or covers only some calls). */
  costWhy: z.string().optional(),
  /** The context the last call of the turn stated, and the window it is set against. */
  contextAfter: Count.nullable(),
  contextWindow: Count.nullable(),
  /** How much the context grew over the turn, measured (it is negative across a compaction); `null` with no figure. */
  added: z.number().int().nullable(),
  /** The largest things the turn added, by estimated size. */
  items: z.array(AddedItemSchema).readonly(),
  miss: CacheMissSchema.nullable(),
  compacted: z.boolean(),
  toolCalls: Count,
});
export type ContextTurn = z.infer<typeof ContextTurnSchema>;

export const ContextCompactionSchema = z.strictObject({
  ferret: FerretIdSchema,
  at: InstantSchema,
  /** The turn it fell in. */
  turn: Count,
  trigger: z.enum(['auto', 'manual']).nullable(),
  /** The sizes the harness recorded, or `null` where it recorded none. */
  before: Count.nullable(),
  after: Count.nullable(),
});
export type ContextCompaction = z.infer<typeof ContextCompactionSchema>;

export const ContextToolSchema = z.strictObject({
  tool: z.string(),
  /** The MCP server of an `mcp__server__tool` name; `null` for a built-in. */
  server: z.string().nullable(),
  calls: Count,
  errors: Count,
  /** What its results added to the context. */
  returned: EstimatedTokensSchema,
  /** Share of all tool results' estimated size, 0–100. */
  sharePercent: z.number().min(0).max(100),
});
export type ContextTool = z.infer<typeof ContextToolSchema>;

export const INPUT_SOURCES = ['fixed', 'file-reads', 'tool-results', 'messages'] as const;
export const InputSourceSchema = z.strictObject({
  source: z.enum(INPUT_SOURCES),
  tokens: EstimatedTokensSchema,
  sharePercent: z.number().min(0).max(100),
});
export type InputSourceRow = z.infer<typeof InputSourceSchema>;

export const ContextMemberSchema = z.strictObject({
  id: FerretIdSchema,
  /** The ferret that started it; absent for the root of the pack. */
  parent: FerretIdSchema.optional(),
  name: z.string(),
  harness: z.string(),
  /** `read`: every byte was read. `partial` and `unreadable` say why in `note`. */
  status: z.enum(['read', 'partial', 'unreadable']),
  note: z.string().optional(),
  turns: Count,
  calls: Count,
});
export type ContextMember = z.infer<typeof ContextMemberSchema>;

/** The growth chart: each ferret's context size after each of its requests, set against the window. */
export const ContextGrowthSchema = z.strictObject({
  /** The largest window any ferret in the scope states; `null` when none did. */
  window: Count.nullable(),
  series: z
    .array(
      z.strictObject({
        ferret: FerretIdSchema,
        /** `[epoch ms, context tokens]`, oldest first, thinned to at most 600 points that keep every peak. */
        points: z.array(z.tuple([z.number().int().nonnegative(), Count])).readonly(),
      }),
    )
    .readonly(),
  /**
   * Ferrets with a curve that are NOT in `series`: a pack of 300 draws only the few with the largest context, one colour each,
   * and says how many it left out.
   */
  omittedSeries: Count,
  /** Requests whose cache was missed: where the chart marks a cache miss. */
  misses: z
    .array(z.strictObject({ ferret: FerretIdSchema, t: z.number().int().nonnegative(), tokens: Count }))
    .readonly(),
});

export const ContextKpisSchema = z.strictObject({
  ferrets: Count,
  turns: Count,
  calls: Count,
  cost: ContextCostSchema,
  /** Billed input (cache reads + cache writes + uncached) and the part of it that was not read from the cache. */
  tokensIn: Count,
  tokensInNew: Count,
  tokensOut: Count,
  /** Share of billed input read from the cache, 0–100; `null` when none was billed. */
  cacheHitPercent: z.number().min(0).max(100).nullable(),
  /** Mean billed input a turn sent; `null` with no turns. */
  inPerTurn: Count.nullable(),
  peak: z
    .strictObject({
      tokens: Count,
      window: Count.nullable(),
      ferret: FerretIdSchema,
      turn: Count,
    })
    .nullable(),
  /** First to last event across the scope, in ms. */
  wallMs: Count.nullable(),
});

/** A limit cut the work short: what was read, what was owed, and the sentence that says why. */
export const ContextPartialSchema = z.strictObject({
  why: z.string(),
  readFerrets: Count,
  ofFerrets: Count,
});

/** A file range, URL or read-only command read more than once across the scope: how often, by how many ferrets, and what the extra reads added. */
export const REPEAT_KINDS = ['file', 'url', 'command'] as const;
export const ContextRepeatSchema = z.strictObject({
  /** What was read again: a file (by whole path and range), a URL, or a command that only reads. A command that changes anything never appears. */
  kind: z.enum(REPEAT_KINDS),
  /** The tool and the short masked name of the file ("Read handlers.ts"); the same file means the same whole path, never the same name. */
  label: z.string(),
  times: Count,
  ferrets: Count,
  /** What every read after the first added to a context (the mean result times the reads beyond one). */
  extra: EstimatedTokensSchema,
  /** The part of `extra` that came within one stretch of one ferret's context, where the earlier read was still there. */
  avoidable: EstimatedTokensSchema,
  /** The turns it was read in (at most 8), the first read included. */
  turns: z.array(z.strictObject({ ferret: FerretIdSchema, turn: Count })).readonly(),
});
export type ContextRepeat = z.infer<typeof ContextRepeatSchema>;

/** A large file read after which no call acted on the same file again. Informational: it never starts an insight or an action. */
export const ContextUnreferencedSchema = z.strictObject({
  ferret: FerretIdSchema,
  turn: Count,
  label: z.string(),
  tokens: EstimatedTokensSchema,
});
export type ContextUnreferenced = z.infer<typeof ContextUnreferencedSchema>;

/** A helper's brief down, result up and what it spent. Sizes are counted from bytes (estimated). */
export const ContextSubFerretSchema = z.strictObject({
  ferret: FerretIdSchema,
  name: z.string(),
  parent: FerretIdSchema,
  brief: EstimatedTokensSchema.nullable(),
  result: EstimatedTokensSchema.nullable(),
  turns: Count,
  costUsdMicros: Count.nullable(),
  peak: Count.nullable(),
});
export type ContextSubFerret = z.infer<typeof ContextSubFerretSchema>;

/**
 * One turn that EARNED an insight's figure (a read that repeated one still in the context; a request whose cache was
 * rewritten), with the sentence that says what it did. The sentence and size travel with the citation, so a citation opens its
 * evidence even when the turn is older than the turns the table keeps. `tokens` is estimated for a repeated read and measured for a miss.
 */
export const ContextEvidenceSchema = z.strictObject({
  ferret: FerretIdSchema,
  turn: Count,
  detail: z.string().max(300),
  tokens: z.strictObject({ tokens: Count, estimated: z.boolean() }).nullable(),
});
export type ContextEvidence = z.infer<typeof ContextEvidenceSchema>;

export const INSIGHT_KINDS = ['repeat-read', 'cache-miss', 'unused-mcp', 'unused-skill'] as const;

/**
 * One thing to change, from a measured count or an exact match and never from a guess about wording. `savings` is in tokens;
 * `estimated` says whether the figure is counted from bytes (a repeated read) or measured (a rewritten cache), and `null`
 * says the size is not known. `evidence` names the turns that show it. `rule` is the sentence a lesson could carry: the
 * person edits it before filing, and nothing files it for them.
 */
export const ContextInsightSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(INSIGHT_KINDS),
  title: z.string(),
  detail: z.string(),
  savings: z.strictObject({ tokens: Count, estimated: z.boolean() }).nullable(),
  evidence: z.array(ContextEvidenceSchema).readonly(),
  evidenceTotal: Count,
  rule: z.string().min(1).max(500),
});
export type ContextInsight = z.infer<typeof ContextInsightSchema>;

/** How many ended packs the median is over, and the fewest that make one. */
export const MEDIAN_PACKS = 30;
export const MEDIAN_PACKS_NEEDED = 5;
export const COMPARE_METRICS = ['inPerTurn', 'cacheHitPercent', 'costPerTurnUsdMicros'] as const;

/** This scope against the middle of the machine's last ended packs (p25 · median · p75), or why there is no such middle yet. */
export const ContextCompareSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not-enough'), packs: Count, needed: Count }),
  z.strictObject({
    status: z.literal('ok'),
    packs: Count,
    metrics: z
      .array(
        z.strictObject({
          key: z.enum(COMPARE_METRICS),
          thisPack: z.number().nonnegative().nullable(),
          p25: z.number().nonnegative(),
          median: z.number().nonnegative(),
          p75: z.number().nonnegative(),
        }),
      )
      .readonly(),
  }),
]);
export type ContextCompare = z.infer<typeof ContextCompareSchema>;

export const FIXED_LOAD_KINDS = ['instruction', 'mcp', 'skill', 'instruction-file', 'brief'] as const;
/**
 * `used`/`never-used`: the ferret's own calls SINCE THIS LAUNCH say so. `not-tracked`: nothing in a transcript can say (an
 * instruction, a file, the brief; or a harness whose calls name no server or skill: Codex's MCP and skill use). `unknown`: the
 * calls could say, but the evidence for this launch is partial, unreadable, or its table was full, so absence proves nothing.
 */
export const FIXED_USES = ['used', 'never-used', 'not-tracked', 'unknown'] as const;

/** One part a launch loaded: what every request of the ferret carries. */
export const FixedLoadRowSchema = z.strictObject({
  kind: z.enum(FIXED_LOAD_KINDS),
  name: z.string(),
  /** Where it came from, when the launch said (a file's name, a skill's folder). */
  source: z.string().optional(),
  /** Its size counted from the bytes the launch recorded; `null` when the launch recorded none (a skill, an unstated size). */
  size: EstimatedTokensSchema.nullable(),
  use: z.enum(FIXED_USES),
  /** Calls the ferret made to it since this launch: an MCP server's tools, a skill's loads. `null` where it is used but the count is not known (a resumed ferret whose earlier calls cannot be told apart). */
  calls: Count.nullable(),
});
export type FixedLoadRow = z.infer<typeof FixedLoadRowSchema>;

/**
 * WHAT EVERY TURN PAYS FOR, for the ferret the page is opened on. `firstRequest` is MEASURED (the context its first request
 * stated); the rows are the launch's own record, sized by counting bytes (estimated). `unrecorded` is what the first request
 * held beyond the recorded parts: the harness's system prompt and built-in tool definitions, which no launch records.
 * A ferret launched without a record has `record.status: 'none'` and no rows: today's settings are never put in its place.
 */
export const ContextFixedLoadSchema = z.strictObject({
  ferret: FerretIdSchema,
  record: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('recorded'), at: InstantSchema }),
    z.strictObject({ status: z.literal('none'), why: z.string() }),
  ]),
  firstRequest: Count.nullable(),
  rows: z.array(FixedLoadRowSchema).readonly(),
  recorded: EstimatedTokensSchema,
  unrecorded: EstimatedTokensSchema.nullable(),
});
export type ContextFixedLoad = z.infer<typeof ContextFixedLoadSchema>;

export const ContextAnalysisSchema = z.strictObject({
  v: z.literal(1),
  ferret: FerretIdSchema,
  scope: ContextScopeSchema,
  computedAt: InstantSchema,
  partial: ContextPartialSchema.nullable(),
  members: z.array(ContextMemberSchema).readonly(),
  kpis: ContextKpisSchema,
  growth: ContextGrowthSchema,
  /** The newest compactions (at most 6); `compactionsTotal` counts them all. */
  compactions: z.array(ContextCompactionSchema).readonly(),
  compactionsTotal: Count,
  /** The newest turns, newest last; `turnsTotal` counts them all. */
  turns: z.array(ContextTurnSchema).readonly(),
  turnsTotal: Count,
  /** The costliest turns of the whole scope, costliest first, even where the newest rows do not reach them. */
  costliest: z.array(ContextTurnSchema).readonly(),
  tools: z.array(ContextToolSchema).readonly(),
  fixedLoad: ContextFixedLoadSchema,
  /** Files read more than once (the largest by what the extra reads added); `repeatsTotal` counts them all, `repeatsPartial` says a table was full. */
  repeats: z.array(ContextRepeatSchema).readonly(),
  repeatsTotal: Count,
  repeatsPartial: z.boolean(),
  unreferenced: z.array(ContextUnreferencedSchema).readonly(),
  subFerrets: z.array(ContextSubFerretSchema).readonly(),
  subFerretsTotal: Count,
  /** What to change, largest saving first; see {@link ContextInsightSchema}. */
  insights: z.array(ContextInsightSchema).readonly(),
  compare: ContextCompareSchema,
  /** Where the billed input went, by source; the shares add to 100. */
  inputSources: z.array(InputSourceSchema).readonly(),
  /** What each kind of command's output cost (this ferret, or the whole pack): see command-cost.ts. */
  commands: CommandCostSchema,
  /** The paths in this document that are estimated. Everything else is measured. */
  estimatedFields: z.array(z.string()).readonly(),
});
export type ContextAnalysis = z.infer<typeof ContextAnalysisSchema>;

/** Every field of {@link ContextAnalysis} that is estimated (an {@link EstimatedTokens} or a list of them). */
/**
 * WHAT ONE SESSION HAS SPENT, for readers that list many (Packs): the Context view's own figures for a ferret, read from the
 * same cached fold, so both show the same number. `read` is a fold at the end of the transcript; `partial` is read so far
 * (still being read, or cut by a limit: `note` says which); `pending` is not read yet (queued, no numbers); `unreadable`
 * will not be read (`note` says why). Counts and cost are present only for `read` and `partial`, and are never a made-up 0.
 * `inputTokens` is the gross billed input (cache reads + cache writes + uncached), the same meaning for Claude and Codex.
 */
/**
 * The one named reason a session's figures are a floor or old, for readers that decide on money (an absent field says nothing; a reader
 * that does not know a word treats it like any other unknown):
 *  - `earlier-conversation`: the ferret went on in a new conversation; read to its END, what is missing never comes back (settled).
 *  - `price-list`: the last good read, kept with its OWN old `readAtMs` because the price list could not be read just now; it heals
 *    by itself and is asked again.
 *  - `inner-agents`: the ferret's own agents inside it spent where its transcript cannot see (filled by the reader of inner agents).
 */
export type IncompleteBecause = 'earlier-conversation' | 'price-list' | 'inner-agents';
/**
 * How a caller asks for session spend. `first`: these ferrets are read BEFORE every other one that is waiting (the one read longest ago
 * first). Only the reader whose limit depends on how fresh a figure is (Loops' money look) says so: pages and lists never do, so forty
 * running ferrets that a page asks for every second cannot keep a loop's members unread for minutes.
 */
export interface SessionSpendOptions {
  readonly first?: true;
}
export type SessionSpend =
  | {
      readonly status: 'read' | 'partial';
      /** When this cached read began. Consumers settling a stopped session must read after its last state change. */
      readonly readAtMs?: number;
      readonly note?: string;
      /** Why the figures are not the whole, current truth, as a NAMED reason (never a sentence): see {@link IncompleteBecause}. */
      readonly incompleteBecause?: IncompleteBecause;
      readonly turns: number;
      readonly calls: number;
      readonly inputTokens: number;
      readonly cachedInputTokens: number;
      /** The cache writes inside `inputTokens`; absent when the fold behind it cannot split them from uncached input. */
      readonly cacheWriteInputTokens?: number;
      readonly outputTokens: number;
      readonly cost: ContextCost;
    }
  | {
      readonly status: 'pending' | 'unreadable';
      readonly note: string;
      /** Why there is no figure at all, by the same names: `price-list` when nothing was read yet because the prices could not be. */
      readonly incompleteBecause?: IncompleteBecause;
    };

export const CONTEXT_ESTIMATED_FIELDS: readonly string[] = [
  'turns[].items[].tokens',
  'tools[].returned',
  'inputSources[].tokens',
  'fixedLoad.rows[].size',
  'fixedLoad.recorded',
  'fixedLoad.unrecorded',
  'repeats[].extra',
  'repeats[].avoidable',
  'unreferenced[].tokens',
  'subFerrets[].brief',
  'subFerrets[].result',
  'commands.rows[].outputTokens',
  'commands.rows[].usdFirst',
  'commands.rows[].usdCarried',
  'commands.otherInputUsdMicros',
];
