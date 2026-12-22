/** `GET /v1/ferrets/:ferretId/context?scope=pack|self`. EVERY NUMBER IS MEASURED OR ESTIMATED AND THE SHAPE SAYS WHICH (estimates are `EstimatedTokens`, listed in CONTEXT_ESTIMATED_FIELDS, at ESTIMATE_BYTES_PER_TOKEN); NOTHING MISSING IS A ZERO: a number the transcript could not state is `null` with a sentence, a cut-short read is `partial`. */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';
import { InstantSchema } from './common.ts';

/** The usual rule of thumb for code and prose. */
export const ESTIMATE_BYTES_PER_TOKEN = 4;

const ContextScopeSchema = z.enum(['pack', 'self']);
export type ContextScope = z.infer<typeof ContextScopeSchema>;

const Count = z.number().int().nonnegative();
const Percent = z.number().min(0).max(100);
const Text = z.string();
const Turns = z.array(z.strictObject({ ferret: FerretIdSchema, turn: Count })).readonly();

const EstimatedTokensSchema = z.strictObject({ tokens: Count, estimated: z.literal(true) });
/** A saving or evidence size: estimated when counted from bytes, measured otherwise (e.g. a rewritten cache). */
const Tokens = z.strictObject({ tokens: Count, estimated: z.boolean() });

const ContextCostSchema = z.strictObject({
  usdMicros: Count,
  /** Calls with no price: their cost is NOT in `usdMicros`. */
  unpricedCalls: Count,
  /** Why the first unpriced call could not be priced; absent when every call was priced. */
  why: Text.optional(),
});

const CacheMissReasonSchema = z.enum([
  'first-call',
  'model-switch',
  'compaction',
  'ttl-gap',
  'settings-change',
  'unknown',
]);
export type CacheMissReason = z.infer<typeof CacheMissReasonSchema>;

const CacheMissSchema = z.strictObject({
  reason: CacheMissReasonSchema,
  /** The input of the turn's largest missed call that was written to the cache again instead of read (measured). */
  tokens: Count,
  /** The sentence naming its evidence. */
  detail: Text,
  calls: Count,
});

const AddedItemSchema = z.strictObject({
  kind: z.enum(['file-read', 'tool-result', 'message']),
  /** The tool and the short masked name of what it acted on ("Read /work/a.ts"), or "Messages". At most 96 characters. */
  label: Text,
  tokens: EstimatedTokensSchema,
});
export type AddedItem = z.infer<typeof AddedItemSchema>;

const ContextTurnSchema = z.strictObject({
  ferret: FerretIdSchema,
  /** From 1, in its ferret. */
  n: Count,
  at: InstantSchema,
  /** First event to last, ms. */
  durationMs: Count.nullable(),
  /** The model of the turn's last call, and how many different models its calls ran on. */
  model: Text.nullable(),
  models: Count,
  /** Model requests (a reply split over several records is one). */
  calls: Count,
  /** Billed input read from the cache, and billed input that was not (uncached plus cache writes). */
  inCache: Count,
  inNew: Count,
  out: Count,
  /** Share of billed input read from the cache; `null` when it billed no input. */
  hitPercent: Percent.nullable(),
  costUsdMicros: Count.nullable(),
  /** Why `costUsdMicros` is null (or covers only some calls). */
  costWhy: Text.optional(),
  /** The context the last call stated, and the window it is set against. */
  contextAfter: Count.nullable(),
  contextWindow: Count.nullable(),
  /** Measured growth over the turn (negative across a compaction); `null` with no figure. */
  added: z.number().int().nullable(),
  /** The largest things the turn added, by estimated size. */
  items: z.array(AddedItemSchema).readonly(),
  miss: CacheMissSchema.nullable(),
  compacted: z.boolean(),
  toolCalls: Count,
});
export type ContextTurn = z.infer<typeof ContextTurnSchema>;

const ContextCompactionSchema = z.strictObject({
  ferret: FerretIdSchema,
  at: InstantSchema,
  turn: Count,
  trigger: z.enum(['auto', 'manual']).nullable(),
  /** Sizes the harness recorded, `null` where it recorded none. */
  before: Count.nullable(),
  after: Count.nullable(),
});
export type ContextCompaction = z.infer<typeof ContextCompactionSchema>;

const ContextToolSchema = z.strictObject({
  tool: Text,
  /** The MCP server of an `mcp__server__tool` name; `null` for a built-in. */
  server: Text.nullable(),
  calls: Count,
  errors: Count,
  returned: EstimatedTokensSchema,
  /** Share of all tool results' estimated size. */
  sharePercent: Percent,
});
export type ContextTool = z.infer<typeof ContextToolSchema>;

export const InputSourceSchema = z.strictObject({
  source: z.enum(['fixed', 'file-reads', 'tool-results', 'messages']),
  tokens: EstimatedTokensSchema,
  sharePercent: Percent,
});
export type InputSourceRow = z.infer<typeof InputSourceSchema>;

const ContextMemberSchema = z.strictObject({
  id: FerretIdSchema,
  /** Absent for the root of the pack. */
  parent: FerretIdSchema.optional(),
  name: Text,
  harness: Text,
  /** `partial` and `unreadable` say why in `note`. */
  status: z.enum(['read', 'partial', 'unreadable']),
  note: Text.optional(),
  turns: Count,
  calls: Count,
});
export type ContextMember = z.infer<typeof ContextMemberSchema>;

const ContextGrowthSchema = z.strictObject({
  /** The largest window any ferret in the scope states. */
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
  /** Ferrets with a curve that are NOT in `series`: a pack of 300 draws only the few with the largest context. */
  omittedSeries: Count,
  /** Requests whose cache was missed. */
  misses: z
    .array(z.strictObject({ ferret: FerretIdSchema, t: z.number().int().nonnegative(), tokens: Count }))
    .readonly(),
});

const ContextKpisSchema = z.strictObject({
  ferrets: Count,
  turns: Count,
  calls: Count,
  cost: ContextCostSchema,
  /** Billed input (cache reads + writes + uncached) and the part of it not read from the cache. */
  tokensIn: Count,
  tokensInNew: Count,
  tokensOut: Count,
  cacheHitPercent: Percent.nullable(),
  /** Mean billed input a turn sent. */
  inPerTurn: Count.nullable(),
  peak: z.strictObject({ tokens: Count, window: Count.nullable(), ferret: FerretIdSchema, turn: Count }).nullable(),
  /** First to last event across the scope, ms. */
  wallMs: Count.nullable(),
});

/** A limit cut the work short: what was read, what was owed, and why. */
const ContextPartialSchema = z.strictObject({ why: Text, readFerrets: Count, ofFerrets: Count });

/** A file range, URL or read-only command read more than once across the scope. A command that changes anything never appears. */
const ContextRepeatSchema = z.strictObject({
  kind: z.enum(['file', 'url', 'command']),
  /** The tool and the short masked name ("Read handlers.ts"); the same file means the same whole path, never the same name. */
  label: Text,
  times: Count,
  ferrets: Count,
  /** What every read after the first added (the mean result times the reads beyond one). */
  extra: EstimatedTokensSchema,
  /** The part of `extra` within one stretch of one ferret's context, where the earlier read was still there. */
  avoidable: EstimatedTokensSchema,
  /** The turns it was read in (at most 8), the first included. */
  turns: Turns,
});
export type ContextRepeat = z.infer<typeof ContextRepeatSchema>;

/** A large file read after which no call acted on the same file again. Informational: it never starts an insight or an action. */
const ContextUnreferencedSchema = z.strictObject({
  ferret: FerretIdSchema,
  turn: Count,
  label: Text,
  tokens: EstimatedTokensSchema,
});
export type ContextUnreferenced = z.infer<typeof ContextUnreferencedSchema>;

/** A helper's brief down, result up and what it spent. */
const ContextSubFerretSchema = z.strictObject({
  ferret: FerretIdSchema,
  name: Text,
  parent: FerretIdSchema,
  brief: EstimatedTokensSchema.nullable(),
  result: EstimatedTokensSchema.nullable(),
  turns: Count,
  costUsdMicros: Count.nullable(),
  peak: Count.nullable(),
});
export type ContextSubFerret = z.infer<typeof ContextSubFerretSchema>;

/** One turn that EARNED an insight's figure; the sentence and size travel with it, so the citation opens even when the turn is older than the table keeps. */
const ContextEvidenceSchema = z.strictObject({
  ferret: FerretIdSchema,
  turn: Count,
  detail: Text.max(300),
  tokens: Tokens.nullable(),
});
export type ContextEvidence = z.infer<typeof ContextEvidenceSchema>;

/** One change to make, from a measured count or an exact match, never a guess; `rule` is a lesson's wording the person edits before filing, and nothing files it for them. */
const ContextInsightSchema = z.strictObject({
  id: Text,
  kind: z.enum(['repeat-read', 'cache-miss', 'unused-mcp', 'unused-skill']),
  title: Text,
  detail: Text,
  savings: Tokens.nullable(),
  evidence: z.array(ContextEvidenceSchema).readonly(),
  evidenceTotal: Count,
  rule: Text.min(1).max(500),
});
export type ContextInsight = z.infer<typeof ContextInsightSchema>;

/** The median is over this many ended packs, and needs at least this many. */
export const MEDIAN_PACKS = 30;
export const MEDIAN_PACKS_NEEDED = 5;
export const COMPARE_METRICS = ['inPerTurn', 'cacheHitPercent', 'costPerTurnUsdMicros'] as const;

/** This scope against the middle of the machine's last ended packs (p25 · median · p75), or why there is none yet. */
const ContextCompareSchema = z.discriminatedUnion('status', [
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

/** `used`/`never-used` come from the ferret's own calls SINCE THIS LAUNCH; `not-tracked`: no transcript can say; `unknown`: the evidence is partial or its table was full, so absence proves nothing. */
const FixedLoadRowSchema = z.strictObject({
  kind: z.enum(['instruction', 'mcp', 'skill', 'instruction-file', 'brief']),
  name: Text,
  /** Where it came from, when the launch said (a file's name, a skill's folder). */
  source: Text.optional(),
  /** Counted from the bytes the launch recorded; `null` when it recorded none. */
  size: EstimatedTokensSchema.nullable(),
  use: z.enum(['used', 'never-used', 'not-tracked', 'unknown']),
  /** Calls since this launch; `null` where used but not countable (a resumed ferret). */
  calls: Count.nullable(),
});
export type FixedLoadRow = z.infer<typeof FixedLoadRowSchema>;

/** WHAT EVERY TURN PAYS FOR: `firstRequest` is MEASURED, the rows are the launch's own record (bytes counted), `unrecorded` is the rest. A ferret launched without a record has no rows: today's settings are never put in its place. */
export const ContextFixedLoadSchema = z.strictObject({
  ferret: FerretIdSchema,
  record: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('recorded'), at: InstantSchema }),
    z.strictObject({ status: z.literal('none'), why: Text }),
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
  /** The largest by what the extra reads added; `repeatsTotal` counts them all, `repeatsPartial` says a table was full. */
  repeats: z.array(ContextRepeatSchema).readonly(),
  repeatsTotal: Count,
  repeatsPartial: z.boolean(),
  unreferenced: z.array(ContextUnreferencedSchema).readonly(),
  subFerrets: z.array(ContextSubFerretSchema).readonly(),
  subFerretsTotal: Count,
  /** Largest saving first. */
  insights: z.array(ContextInsightSchema).readonly(),
  compare: ContextCompareSchema,
  /** Where the billed input went; the shares add to 100. */
  inputSources: z.array(InputSourceSchema).readonly(),
  /** The paths in this document that are estimated. Everything else is measured. */
  estimatedFields: z.array(Text).readonly(),
});
export type ContextAnalysis = z.infer<typeof ContextAnalysisSchema>;

/** What one session has spent, from the same cached fold as the Context view so both show one number: `partial` is read so far, `pending` not yet, `unreadable` never; counts and cost exist only for read/partial, never a made-up 0. `inputTokens` is gross billed input. */
export type SessionSpend =
  | {
      readonly status: 'read' | 'partial';
      readonly note?: string;
      readonly turns: number;
      readonly calls: number;
      readonly inputTokens: number;
      readonly cachedInputTokens: number;
      readonly outputTokens: number;
      readonly cost: z.infer<typeof ContextCostSchema>;
    }
  | { readonly status: 'pending' | 'unreadable'; readonly note: string };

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
];
