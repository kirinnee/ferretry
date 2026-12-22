/** One price schema for the daemon and the browser, or they disagree only in front of an operator. A missing price is an explicit `null`, never a default: "unpriced" is actionable, "$0.00" is a lie that reconciles. Every write names the catalog fingerprint it was composed against, so two tabs cannot silently overwrite each other. */
import { z } from 'zod';
import { InstantSchema, NonEmptyStringSchema } from './common.ts';

// ── Model identity: how a spelling becomes one comparable identity (a price is found by it, and the browser must agree) ────────

export interface AnalyticsModelAliasGroup {
  readonly modelId: string;
  readonly aliases: readonly string[];
}

export interface AnalyticsModelIdentity {
  /** The exact selector or transcript spelling, kept as evidence. */
  readonly raw: string;
  /** Stable, case-folded identity used for comparison and pricing. */
  readonly modelId: string;
  /** Selector-only variant such as `1m`, kept out of the identity. */
  readonly variant: string | null;
  readonly contextWindow: number | null;
  /** Provider revision suffix, kept apart from the identity. */
  readonly revision: string | null;
}

const SELECTOR_VARIANT = /\s*\[([0-9]+(?:\.[0-9]+)?)m\]\s*$/i;
const MODEL_REVISION = /(?:-|@)([0-9]{8}|[0-9]{4}-[0-9]{2}-[0-9]{2})$/;
/** Bedrock's model version (`anthropic.claude-opus-4-5-20251101-v1:0`) is a revision too, or a Bedrock transcript could never match its price. */
const BEDROCK_VERSION = /-(v[0-9]+(?::[0-9]+)?)$/;

function parseModelSpelling(value: string) {
  const folded = value.trim().toLowerCase();
  const variantMatch = folded.match(SELECTOR_VARIANT);
  const million = variantMatch?.[1] === undefined ? null : Number(variantMatch[1]) * 1_000_000;
  // The variant is evidence even when its number is no usable analytics count; never let an overflow or fraction escape.
  const contextWindow = million !== null && Number.isSafeInteger(million) && million >= 0 ? million : null;
  const withoutVariant = variantMatch === null ? folded : folded.slice(0, variantMatch.index).trimEnd();
  const versionMatch = withoutVariant.match(BEDROCK_VERSION);
  const withoutVersion = versionMatch === null ? withoutVariant : withoutVariant.slice(0, versionMatch.index);
  const revisionMatch = withoutVersion.match(MODEL_REVISION);
  const revision = [revisionMatch?.[1], versionMatch?.[1]].filter(part => part !== undefined).join('-');
  return {
    base: revisionMatch === null ? withoutVersion : withoutVersion.slice(0, revisionMatch.index),
    variant: variantMatch?.[1] === undefined ? null : `${variantMatch[1]}m`,
    contextWindow,
    revision: revision === '' ? null : revision,
  };
}

const baseOf = (value: string): string => parseModelSpelling(value).base;

/** Makes selector and transcript spellings comparable without conflating their evidence; callers keep one identity per spelling. */
export function normalizeAnalyticsModelIdentity(
  raw: string | null | undefined,
  aliasGroups: readonly AnalyticsModelAliasGroup[] = [],
): AnalyticsModelIdentity | null {
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  const parsed = parseModelSpelling(raw);
  const matchingIds = new Set(
    aliasGroups
      .filter(
        group => baseOf(group.modelId) === parsed.base || group.aliases.some(alias => baseOf(alias) === parsed.base),
      )
      .map(group => baseOf(group.modelId)),
  );
  const [onlyMatch] = matchingIds;
  return {
    raw,
    modelId: matchingIds.size === 1 && onlyMatch !== undefined ? onlyMatch : parsed.base,
    variant: parsed.variant,
    contextWindow: parsed.contextWindow,
    revision: parsed.revision,
  };
}

// ── Rates ────────────────────────────────────────────────────────────────────────────────────────

/** WHOSE BILLING RULES a price follows (the model's maker): `anthropic` prices a cache write by how long it is kept, every other maker charges one price. */
export const ANALYTICS_PRICING_PROVIDERS = [
  'openai',
  'anthropic',
  'deepseek',
  'moonshot',
  'zai',
  'minimax',
  'alibaba',
] as const;
export const AnalyticsPricingProviderSchema = z.enum(ANALYTICS_PRICING_PROVIDERS);
export type AnalyticsPricingProvider = z.infer<typeof AnalyticsPricingProviderSchema>;

/** A literal, not a string: a catalog of `EUR` amounts nothing converts would total up and render as dollars. */
export const AnalyticsPricingCurrencySchema = z.literal('USD');
export type AnalyticsPricingCurrency = z.infer<typeof AnalyticsPricingCurrencySchema>;

export const AnalyticsPricingRateUnitSchema = z.enum(['million_tokens', 'image', 'tool_call']);
export type AnalyticsPricingRateUnit = z.infer<typeof AnalyticsPricingRateUnitSchema>;

/** Integers, because a rate table summed in floating-point dollars does not add up. */
const UsdMicrosSchema = z.number().int().nonnegative().safe();

/** TOTAL ON PURPOSE: an optional key would say "not stated" and "no such charge" in the same silence; only input/output/cachedInput are always charged. */
export const AnalyticsPricingRatesSchema = z.strictObject({
  input: UsdMicrosSchema,
  output: UsdMicrosSchema,
  cachedInput: UsdMicrosSchema,
  cacheWrite: UsdMicrosSchema.nullable(),
  cacheWrite5m: UsdMicrosSchema.nullable(),
  cacheWrite1h: UsdMicrosSchema.nullable(),
  reasoning: UsdMicrosSchema.nullable(),
  image: UsdMicrosSchema.nullable(),
  tool: UsdMicrosSchema.nullable(),
});
export type AnalyticsPricingRates = z.infer<typeof AnalyticsPricingRatesSchema>;

export const AnalyticsPricingRateSlotSchema = z.keyof(AnalyticsPricingRatesSchema);
export type AnalyticsPricingRateSlot = z.infer<typeof AnalyticsPricingRateSlotSchema>;
export const ANALYTICS_PRICING_RATE_SLOTS: readonly AnalyticsPricingRateSlot[] = AnalyticsPricingRateSlotSchema.options;

/** Each slot's unit belongs to the slot, not the value, and `image`/`tool` are STORED, NOT APPLIED (no per-image evidence to multiply by: applying would invent a cost). A new slot without a row is a compile error. */
const SLOT_FACTS = {
  input: ['million_tokens', true],
  output: ['million_tokens', true],
  cachedInput: ['million_tokens', true],
  cacheWrite: ['million_tokens', true],
  cacheWrite5m: ['million_tokens', true],
  cacheWrite1h: ['million_tokens', true],
  reasoning: ['million_tokens', true],
  image: ['image', false],
  tool: ['tool_call', false],
} as const satisfies { readonly [K in AnalyticsPricingRateSlot]: readonly [AnalyticsPricingRateUnit, boolean] };

export const ANALYTICS_PRICING_RATE_UNITS = Object.fromEntries(
  ANALYTICS_PRICING_RATE_SLOTS.map(slot => [slot, SLOT_FACTS[slot][0]]),
) as { readonly [K in AnalyticsPricingRateSlot]: (typeof SLOT_FACTS)[K][0] };

export const analyticsPricingRateUnit = (slot: AnalyticsPricingRateSlot): AnalyticsPricingRateUnit =>
  ANALYTICS_PRICING_RATE_UNITS[slot];

/** The slots an amount is multiplied by a token count for. */
export const ANALYTICS_PRICING_TOKEN_SLOTS = ANALYTICS_PRICING_RATE_SLOTS.filter(
  slot => ANALYTICS_PRICING_RATE_UNITS[slot] === 'million_tokens',
);

/** Exactly two values: a third would be a half-truth an operator cannot act on. */
export const AnalyticsPricingRateApplicabilitySchema = z.enum(['applied_when_evidenced', 'stored_not_applied']);
export type AnalyticsPricingRateApplicability = z.infer<typeof AnalyticsPricingRateApplicabilitySchema>;

export const ANALYTICS_PRICING_RATE_APPLICABILITY = Object.fromEntries(
  ANALYTICS_PRICING_RATE_SLOTS.map(slot => [
    slot,
    SLOT_FACTS[slot][1] ? 'applied_when_evidenced' : 'stored_not_applied',
  ]),
) as {
  readonly [K in AnalyticsPricingRateSlot]: (typeof SLOT_FACTS)[K][1] extends true
    ? 'applied_when_evidenced'
    : 'stored_not_applied';
};

export const analyticsPricingRateApplicability = (slot: AnalyticsPricingRateSlot): AnalyticsPricingRateApplicability =>
  ANALYTICS_PRICING_RATE_APPLICABILITY[slot];

/** TOTAL ON PURPOSE too: a slot left unsaid would read as "not applied", which is not "this build does not apply it". */
export const AnalyticsPricingRateApplicabilityRecordSchema = z.strictObject(
  Object.fromEntries(ANALYTICS_PRICING_RATE_SLOTS.map(slot => [slot, AnalyticsPricingRateApplicabilitySchema])) as {
    readonly [K in AnalyticsPricingRateSlot]: typeof AnalyticsPricingRateApplicabilitySchema;
  },
);
export type AnalyticsPricingRateApplicabilityRecord = z.infer<typeof AnalyticsPricingRateApplicabilityRecordSchema>;

// ── Provenance ───────────────────────────────────────────────────────────────────────────────────

/** HTTPS only, no userinfo, no fragment: `https://user:key@host/prices` would put a secret in a file that travels into backups. */
export const AnalyticsPricingSourceUrlSchema = z
  .url()
  .max(2_048)
  .superRefine((value, context) => {
    // Checks still run after the format check fails; a value that is no URL keeps `z.url()`'s own message.
    if (!URL.canParse(value)) return;
    const url = new URL(value);
    if (url.protocol !== 'https:')
      context.addIssue({ code: 'custom', message: 'pricing sources must be fetched over https' });
    if (url.username !== '' || url.password !== '')
      context.addIssue({ code: 'custom', message: 'pricing source URLs may not carry credentials' });
    if (url.hash !== '') context.addIssue({ code: 'custom', message: 'pricing source URLs may not carry a fragment' });
  });

/** A model catalog's id, as the fleet names one (`anthropic`, `amazon-bedrock`). */
export const AnalyticsPricingCatalogIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);

const PricingKey = NonEmptyStringSchema.max(128);
const SourceId = NonEmptyStringSchema.max(64);

/** Who last decided a price: `model_catalog` is DERIVED by the daemon (an operator catalog refuses it); `longContext` prices a request above a size WHOLE at those rates (GPT-6: over 272,000 input tokens), for the live cost only. */
export const AnalyticsPricingSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('manual') }),
  z.strictObject({
    kind: z.literal('provider_sync'),
    provider: AnalyticsPricingProviderSchema,
    sourceUrl: AnalyticsPricingSourceUrlSchema,
  }),
  z.strictObject({
    kind: z.literal('model_catalog'),
    catalog: AnalyticsPricingCatalogIdSchema,
    sourceUrl: AnalyticsPricingSourceUrlSchema,
    longContext: z
      .strictObject({ aboveInputTokens: z.number().int().positive(), rates: AnalyticsPricingRatesSchema })
      .optional(),
  }),
]);
export type AnalyticsPricingSource = z.infer<typeof AnalyticsPricingSourceSchema>;

/** `validThrough` and `lastSyncedAt` are nullable, not absent: an open window and a never-synced entry are facts, not an unfinished document. */
export const AnalyticsPricingRateSchema = z
  .strictObject({
    pricingKey: PricingKey,
    modelId: PricingKey,
    aliases: z.array(PricingKey).max(32).readonly().default([]),
    provider: AnalyticsPricingProviderSchema,
    currency: AnalyticsPricingCurrencySchema,
    rates: AnalyticsPricingRatesSchema,
    source: AnalyticsPricingSourceSchema,
    validFrom: InstantSchema,
    validThrough: InstantSchema.nullable().default(null),
    verifiedAt: InstantSchema,
    lastSyncedAt: InstantSchema.nullable().default(null),
  })
  .superRefine((rate, context) => {
    const issue = (path: (string | number)[], message: string) => context.addIssue({ code: 'custom', path, message });
    if (rate.validThrough !== null && Date.parse(rate.validThrough) < Date.parse(rate.validFrom))
      issue(['validThrough'], 'must not precede validFrom');
    if (rate.source.kind === 'provider_sync' && rate.source.provider !== rate.provider)
      issue(['source', 'provider'], `must match the rate provider ${JSON.stringify(rate.provider)}`);
    // Provenance and its evidence agree both ways: a "provider" row with no sync instant would read as freshly synced.
    if (rate.source.kind === 'manual' && rate.lastSyncedAt !== null)
      issue(['lastSyncedAt'], 'a manually entered rate was never synced from a provider');
    if (rate.source.kind === 'model_catalog' && rate.lastSyncedAt !== null)
      issue(['lastSyncedAt'], 'a rate read from a model catalog was never synced from a provider feed');
    if (rate.source.kind === 'provider_sync' && rate.lastSyncedAt === null)
      issue(['lastSyncedAt'], 'a provider-synced rate must record when it was synced');
    // One cache write, one price: both an undifferentiated and a per-duration rate give the same token two answers.
    if (rate.rates.cacheWrite !== null && (rate.rates.cacheWrite5m !== null || rate.rates.cacheWrite1h !== null))
      issue(['rates', 'cacheWrite'], 'must be null when a per-duration cache write rate is given');
  });
export type AnalyticsPricingRate = z.infer<typeof AnalyticsPricingRateSchema>;

/** Operator-owned per-model prices. Empty by default: a missing price is reported as unpriced, never guessed or turned into zero. */
export const AnalyticsPricingCatalogSchema = z
  .array(AnalyticsPricingRateSchema)
  .max(512)
  .readonly()
  .superRefine((catalog, context) => {
    const pricingKeys = new Set<string>();
    const effectiveRates = new Set<string>();
    const aliases = new Map<string, string>();
    for (const [index, rate] of catalog.entries()) {
      if (rate.source.kind === 'model_catalog')
        context.addIssue({
          code: 'custom',
          path: [index, 'source', 'kind'],
          message: 'a model catalog price is derived by the daemon; an operator catalog cannot hold one',
        });
      if (pricingKeys.has(rate.pricingKey))
        context.addIssue({ code: 'custom', path: [index, 'pricingKey'], message: 'must be unique' });
      pricingKeys.add(rate.pricingKey);

      const modelId = normalizeAnalyticsModelIdentity(rate.modelId)?.modelId ?? rate.modelId;
      const effectiveRate = `${modelId}\u0000${rate.validFrom}`;
      if (effectiveRates.has(effectiveRate))
        context.addIssue({
          code: 'custom',
          path: [index, 'validFrom'],
          message: 'must be unique for one normalized model',
        });
      effectiveRates.add(effectiveRate);

      for (const spelling of [rate.modelId, ...rate.aliases]) {
        const alias = normalizeAnalyticsModelIdentity(spelling)?.modelId ?? spelling;
        const owner = aliases.get(alias);
        if (owner !== undefined && owner !== modelId)
          context.addIssue({
            code: 'custom',
            path: [index, 'aliases'],
            message: `${JSON.stringify(spelling)} also identifies ${JSON.stringify(owner)}`,
          });
        aliases.set(alias, modelId);
      }
    }
  });
export type AnalyticsPricingCatalog = z.infer<typeof AnalyticsPricingCatalogSchema>;

/** THE ADDRESS IS CONFIGURED, NOT REQUESTED: a preview names a source by `id`, so nothing holding a browser's credential can aim this daemon's fetch somewhere unapproved. */
export const ConfiguredAnalyticsPricingSourceSchema = z.strictObject({
  id: SourceId.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u, 'must be a plain identifier'),
  provider: AnalyticsPricingProviderSchema,
  url: AnalyticsPricingSourceUrlSchema,
  /** Off stays readable rather than having to be retyped. */
  enabled: z.boolean().default(true),
  /** When the latest sync that took was applied: metadata, not fetch authority. A preview never writes it. */
  lastSyncedAt: InstantSchema.nullable().default(null),
});
export type ConfiguredAnalyticsPricingSource = z.infer<typeof ConfiguredAnalyticsPricingSourceSchema>;

/** Refuses duplicate keys (`must be unique`) at the given path in each entry. */
const uniqueBy =
  <T>(key: (item: T) => string, field: string) =>
  (items: readonly T[], context: z.RefinementCtx) => {
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (seen.has(key(item))) context.addIssue({ code: 'custom', path: [index, field], message: 'must be unique' });
      seen.add(key(item));
    }
  };

export const ConfiguredAnalyticsPricingSourcesSchema = z
  .array(ConfiguredAnalyticsPricingSourceSchema)
  .max(16)
  .readonly()
  .superRefine(uniqueBy(source => source.id, 'id'));
export type ConfiguredAnalyticsPricingSources = z.infer<typeof ConfiguredAnalyticsPricingSourcesSchema>;

/** A feed states no `source`, `lastSyncedAt` or `provider`: the daemon stamps them, so a served document cannot pose as somebody's official price. */
export const AnalyticsPricingFeedEntrySchema = z.strictObject({
  pricingKey: PricingKey,
  modelId: PricingKey,
  aliases: z.array(PricingKey).max(32).readonly().default([]),
  currency: AnalyticsPricingCurrencySchema,
  rates: AnalyticsPricingRatesSchema,
  validFrom: InstantSchema,
  validThrough: InstantSchema.nullable().default(null),
});
export type AnalyticsPricingFeedEntry = z.infer<typeof AnalyticsPricingFeedEntrySchema>;

export const AnalyticsPricingFeedSchema = z.strictObject({
  entries: z.array(AnalyticsPricingFeedEntrySchema).max(512).readonly(),
});
export type AnalyticsPricingFeed = z.infer<typeof AnalyticsPricingFeedSchema>;

// ── The pricing routes' shapes ───────────────────────────────────────────────────────────────────

/** An opaque digest of a catalog or source list, compared for equality and never parsed. */
export const AnalyticsPricingFingerprintSchema = NonEmptyStringSchema.max(128);
/** An opaque handle naming one computed preview. */
export const AnalyticsPricingPreviewIdSchema = NonEmptyStringSchema.max(128);

export const ModelCatalogAnalyticsPricingRateSchema = AnalyticsPricingRateSchema.refine(
  rate => rate.source.kind === 'model_catalog',
  {
    path: ['source', 'kind'],
    error: 'a derived rate names the model catalog it was read from',
  },
);

/** `modelCatalogRates` are read-only, one per model the operator's `catalog` does not price (an operator row WINS for its whole model), and outside `catalogFingerprint`. */
export const AnalyticsPricingViewSchema = z.strictObject({
  catalog: AnalyticsPricingCatalogSchema,
  modelCatalogRates: z.array(ModelCatalogAnalyticsPricingRateSchema).max(512).readonly(),
  catalogFingerprint: AnalyticsPricingFingerprintSchema,
  sources: ConfiguredAnalyticsPricingSourcesSchema,
  sourcesFingerprint: AnalyticsPricingFingerprintSchema,
  /** So an operator seeing a total also sees what it does not yet honour. */
  rateApplicability: AnalyticsPricingRateApplicabilityRecordSchema,
});
export type AnalyticsPricingView = z.infer<typeof AnalyticsPricingViewSchema>;

/** A CALLER CANNOT AWARD ITSELF PROVENANCE: a typed path submits only `manual` (editing a synced row's numbers converts it to manual, the editing surface's job). */
export const ManualAnalyticsPricingRateSchema = AnalyticsPricingRateSchema.refine(
  rate => rate.source.kind === 'manual',
  {
    path: ['source', 'kind'],
    error: 'a submitted rate is manual; a daemon alone records a sync',
  },
);

/** A structured operation says what the person meant; a replacement catalog would make "I removed this" and "my copy never had it" one request. */
export const AnalyticsPricingPatchOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('upsert'), rate: ManualAnalyticsPricingRateSchema }),
  z.strictObject({ op: z.literal('remove'), pricingKey: PricingKey }),
]);
export type AnalyticsPricingPatchOperation = z.infer<typeof AnalyticsPricingPatchOperationSchema>;

export const AnalyticsPricingPatchSchema = z
  .strictObject({
    expectedCatalogFingerprint: AnalyticsPricingFingerprintSchema,
    operations: z.array(AnalyticsPricingPatchOperationSchema).min(1).max(512).readonly(),
  })
  .superRefine((patch, context) => {
    const touched = new Set<string>();
    for (const [index, operation] of patch.operations.entries()) {
      const pricingKey = operation.op === 'upsert' ? operation.rate.pricingKey : operation.pricingKey;
      if (touched.has(pricingKey))
        context.addIssue({
          code: 'custom',
          path: ['operations', index],
          message: `${JSON.stringify(pricingKey)} is edited twice in one patch`,
        });
      touched.add(pricingKey);
    }
  });
export type AnalyticsPricingPatch = z.infer<typeof AnalyticsPricingPatchSchema>;

/** Names a configured feed by id: nothing in it can redirect the fetch. */
export const AnalyticsPricingSyncPreviewRequestSchema = z.strictObject({
  sourceId: SourceId,
  expectedCatalogFingerprint: AnalyticsPricingFingerprintSchema,
});
export type AnalyticsPricingSyncPreviewRequest = z.infer<typeof AnalyticsPricingSyncPreviewRequestSchema>;

/** Both sides are shown: whoever approves a sync is asked whether a number should change, and a row with only the new value cannot be checked. */
export const AnalyticsPricingSyncChangeSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('added'), pricingKey: PricingKey, after: AnalyticsPricingRateSchema }),
    z.strictObject({
      kind: z.literal('updated'),
      pricingKey: PricingKey,
      before: AnalyticsPricingRateSchema,
      after: AnalyticsPricingRateSchema,
    }),
    z.strictObject({ kind: z.literal('unchanged'), pricingKey: PricingKey, before: AnalyticsPricingRateSchema }),
  ])
  .superRefine((change, context) => {
    const sides = {
      before: 'before' in change ? change.before : undefined,
      after: 'after' in change ? change.after : undefined,
    };
    for (const [side, rate] of Object.entries(sides))
      if (rate !== undefined && rate.pricingKey !== change.pricingKey)
        context.addIssue({
          code: 'custom',
          path: [side, 'pricingKey'],
          message: 'must match the pricing key named by this change',
        });
  });
export type AnalyticsPricingSyncChange = z.infer<typeof AnalyticsPricingSyncChangeSchema>;

/** Both fingerprints pin an apply to exactly what was previewed. A sync NEVER removes a row: a feed that stopped listing a model is no instruction to delete a price historical sessions were costed with. */
export const AnalyticsPricingSyncPreviewSchema = z.strictObject({
  previewId: AnalyticsPricingPreviewIdSchema,
  sourceId: SourceId,
  provider: AnalyticsPricingProviderSchema,
  sourceUrl: AnalyticsPricingSourceUrlSchema,
  /** Stamped by this daemon, never read from the feed. */
  fetchedAt: InstantSchema,
  baseCatalogFingerprint: AnalyticsPricingFingerprintSchema,
  resultCatalogFingerprint: AnalyticsPricingFingerprintSchema,
  changes: z.array(AnalyticsPricingSyncChangeSchema).max(512).readonly(),
});
export type AnalyticsPricingSyncPreview = z.infer<typeof AnalyticsPricingSyncPreviewSchema>;

/** THE SELECTION IS CARRIED, NOT INFERRED, and an empty one is refused rather than read as "all"; whether each key was offered is the daemon's to answer. */
export const AnalyticsPricingSyncApplySchema = z
  .strictObject({
    previewId: AnalyticsPricingPreviewIdSchema,
    expectedCatalogFingerprint: AnalyticsPricingFingerprintSchema,
    expectedResultFingerprint: AnalyticsPricingFingerprintSchema,
    selectedPricingKeys: z.array(PricingKey).min(1).max(512).readonly(),
  })
  .superRefine((apply, context) => {
    const selected = new Set<string>();
    for (const [index, pricingKey] of apply.selectedPricingKeys.entries()) {
      if (selected.has(pricingKey))
        context.addIssue({
          code: 'custom',
          path: ['selectedPricingKeys', index],
          message: `${JSON.stringify(pricingKey)} is selected twice`,
        });
      selected.add(pricingKey);
    }
  });
export type AnalyticsPricingSyncApply = z.infer<typeof AnalyticsPricingSyncApplySchema>;
