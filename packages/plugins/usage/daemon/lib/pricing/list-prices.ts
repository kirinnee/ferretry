import { createHash } from 'node:crypto';
import { type ModelPriceCatalog, ModelPriceCatalogSchema } from '@ferretry/plugin-logins/contract';
import {
  type AnalyticsPricingRate,
  AnalyticsPricingRateSchema,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';

const identityOf = (spelling: string): string => normalizeAnalyticsModelIdentity(spelling)?.modelId ?? spelling;

/** The list prices of models the owner did not price: an owner's rate answers for its whole model. */
export function unclaimedListPrices(
  owner: readonly AnalyticsPricingRate[],
  list: readonly AnalyticsPricingRate[],
): readonly AnalyticsPricingRate[] {
  const claimed = new Set(owner.flatMap(rate => [rate.modelId, ...rate.aliases].map(identityOf)));
  return list.filter(rate => !claimed.has(identityOf(rate.modelId)));
}

/** The catalog each maker publishes its own prices in. */
const MAKER_CATALOGS: Readonly<Record<AnalyticsPricingRate['provider'], string>> = {
  anthropic: 'anthropic',
  openai: 'openai',
  deepseek: 'deepseek',
  moonshot: 'kimi',
  zai: 'zai',
  minimax: 'minimax',
  alibaba: 'qwen',
};
const TIERS = ['opus', 'sonnet', 'haiku'] as const;

/** Every harness half Logins' price wire declares, so a half added there is priced here. */
const HALVES = (Object.keys(ModelPriceCatalogSchema.shape) as (keyof ModelPriceCatalog)[]).filter(
  (key): key is Exclude<keyof ModelPriceCatalog, 'id'> => key !== 'id',
);
type ModelPrice = NonNullable<ModelPriceCatalog[(typeof HALVES)[number]]>['models'][number]['price'];

const micros = (usd: number): number => Math.round(usd * 1_000_000);
const maybeMicros = (usd: number | undefined): number | null => (usd === undefined ? null : micros(usd));

function keyOf(catalog: string, modelId: string): string {
  const key = `model-catalog:${catalog}:${modelId}`;
  // The contract bounds a key at 128 characters.
  if (key.length <= 128) return key;
  return `model-catalog:${catalog}:${createHash('sha256').update(modelId).digest('hex').slice(0, 32)}`;
}

function rateOf(catalog: string, modelId: string, price: ModelPrice): AnalyticsPricingRate | undefined {
  const anthropic = price.provider === 'anthropic';
  const long = price.longContext;
  const unpricedSlots = { cacheWrite5m: null, cacheWrite1h: null, image: null, tool: null };
  const parsed = AnalyticsPricingRateSchema.safeParse({
    pricingKey: keyOf(catalog, modelId),
    modelId,
    provider: price.provider,
    currency: 'USD',
    rates: {
      ...unpricedSlots,
      input: micros(price.input),
      output: micros(price.output),
      cachedInput: micros(price.cacheRead),
      cacheWrite: anthropic ? null : maybeMicros(price.cacheWrite),
      ...(anthropic
        ? { cacheWrite5m: maybeMicros(price.cacheWrite5m), cacheWrite1h: maybeMicros(price.cacheWrite1h) }
        : {}),
      // Every maker bills reasoning as output unless its price says otherwise.
      reasoning: micros(price.reasoning ?? price.output),
    },
    source: {
      kind: 'model_catalog',
      catalog,
      sourceUrl: price.source,
      ...(long === undefined
        ? {}
        : {
            longContext: {
              aboveInputTokens: long.above,
              rates: {
                ...unpricedSlots,
                input: micros(long.input),
                output: micros(long.output),
                cachedInput: micros(long.cacheRead),
                cacheWrite: maybeMicros(long.cacheWrite),
                reasoning: micros(long.output),
              },
            },
          }),
    },
    // A list price applies to a session of any age: it is an equivalent cost, not a bill.
    validFrom: '1970-01-01T00:00:00.000Z',
    verifiedAt: `${price.verified}T00:00:00.000Z`,
  });
  return parsed.success ? parsed.data : undefined;
}

/** One rate per model the catalogs price: its maker's own price, else the first catalog's by id. */
export function listPriceRates(catalogs: readonly ModelPriceCatalog[]): readonly AnalyticsPricingRate[] {
  const byModel = new Map<string, Map<string, AnalyticsPricingRate>>();
  for (const catalog of [...catalogs].sort((left, right) => (left.id < right.id ? -1 : 1)))
    for (const half of HALVES)
      for (const { id, price } of catalog[half]?.models ?? []) {
        const rate = rateOf(catalog.id, id, price);
        if (rate === undefined) continue;
        const offers = byModel.get(identityOf(id)) ?? new Map<string, AnalyticsPricingRate>();
        if (!offers.has(catalog.id)) offers.set(catalog.id, rate);
        byModel.set(identityOf(id), offers);
      }

  // Claude Code records `opus`: Anthropic's catalog says which model that is. A gateway pins the same words elsewhere.
  const pins = catalogs.find(catalog => catalog.id === MAKER_CATALOGS.anthropic)?.claude?.tiers;
  const tiers = TIERS.flatMap(name => (pins?.[name] === undefined ? [] : [{ name, model: identityOf(pins[name]) }]));
  return [...byModel].flatMap(([model, offers]) => {
    if (tiers.some(tier => tier.name === model)) return [];
    const maker = [...offers].find(([catalog, rate]) => catalog === MAKER_CATALOGS[rate.provider])?.[1];
    const aliases = tiers.filter(tier => tier.model === model).map(tier => tier.name);
    if (maker !== undefined) return [{ ...maker, aliases }];
    return [...offers.values()].slice(0, 1);
  });
}
