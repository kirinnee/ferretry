import { createHash } from 'node:crypto';
import { type ModelPriceCatalog, ModelPriceCatalogSchema } from '@ferretry/plugin-logins/contract';
import {
  type AnalyticsPricingRate,
  AnalyticsPricingRateSchema,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';

/** The comparable identity of a model id, as a turn's spelling of it would normalize. */
const identityOf = (spelling: string): string => normalizeAnalyticsModelIdentity(spelling)?.modelId ?? spelling;

/**
 * The catalog rates a session can still be charged at once the operator's own rates are laid over them: each one for a
 * model no operator rate names by id or alias. An operator who stated a price stated the whole of it, so mixing their
 * windows with a catalog's would answer "what did this cost" from two authorities at once.
 */
export function unclaimedModelCatalogRates(
  operator: readonly AnalyticsPricingRate[],
  catalog: readonly AnalyticsPricingRate[],
): readonly AnalyticsPricingRate[] {
  const claimed = new Set(operator.flatMap(rate => [rate.modelId, ...rate.aliases].map(identityOf)));
  // A spelling a person has claimed (by id or by alias) is theirs: the list rate keeps its own id but gives up that alias, so no
  // spelling is claimed by two rows (which would make the lookup take neither).
  return catalog
    .filter(rate => !claimed.has(identityOf(rate.modelId)))
    .map(rate => {
      const kept = rate.aliases.filter(alias => !claimed.has(identityOf(alias)));
      return kept.length === rate.aliases.length ? rate : { ...rate, aliases: kept };
    });
}

/** The whole catalog analytics prices a session from: the operator's rates, then the model catalogs' list prices. */
export function effectiveAnalyticsPricing(
  operator: readonly AnalyticsPricingRate[],
  catalogRates: readonly AnalyticsPricingRate[],
): readonly AnalyticsPricingRate[] {
  return [...operator, ...unclaimedModelCatalogRates(operator, catalogRates)];
}

// ── list prices: the model catalogs' prices as the rates analytics charges ──────────────────────────────────────────────
//
// One rate per model identity. A model several catalogs list (Anthropic's ids are also a gateway's and Vertex AI's) takes
// its MAKER's catalog's price (`anthropic` for an Anthropic-billed model, `openai` for OpenAI's), otherwise the first
// catalog by id, so the answer never depends on file order. Claude Code records the short names `opus`, `sonnet`, `haiku`;
// Anthropic's own catalog pins each to a model, so they are ALIASES of that model (one model, one row, one price). Only the
// MAKER's catalog may do that: a gateway re-pins the same slot names to its own models. Operator rates still win per model
// (`unclaimedModelCatalogRates`). Pure.

/** A list price applies to every session however old: the "equivalent API cost" of the tokens, not the record of a bill. */
const MODEL_CATALOG_PRICE_VALID_FROM = '1970-01-01T00:00:00.000Z';

/** The catalog each maker publishes its own prices in. */
const MAKER_CATALOGS: Readonly<Record<AnalyticsPricingRate['provider'], string>> = {
  anthropic: 'anthropic',
  openai: 'openai',
  deepseek: 'deepseek',
  moonshot: 'kimi',
  zai: 'zai',
  minimax: 'minimax',
  alibaba: 'qwen',
  google: 'google-gemini',
  mistral: 'mistral-codex',
  xai: 'xai',
};

/** The harness halves a priced catalog carries: whatever Logins' own price wire declares, so a half added there is read here. */
type PriceHalf = Exclude<keyof ModelPriceCatalog, 'id'>;
export const PRICED_HALVES: readonly PriceHalf[] = (
  Object.keys(ModelPriceCatalogSchema.shape) as (keyof ModelPriceCatalog)[]
).filter((key): key is PriceHalf => key !== 'id');
const TIER_NAMES = ['opus', 'sonnet', 'haiku'] as const;

/**
 * The other spelling of a Claude id: Anthropic writes `claude-opus-5-5`, GitHub Copilot (and some gateways) `claude-opus-5.5`.
 * One model, one price, so the dotted spelling is an ALIAS of the dashed id, not a second entry or a second price.
 */
export function dottedSpellings(modelId: string): readonly string[] {
  const match = /^(claude-.+)-(\d+)-(\d+)$/u.exec(modelId);
  return match === null ? [] : [`${match[1]}-${match[2]}.${match[3]}`];
}

/** The first instant of the UTC day after `day` (YYYY-MM-DD): where a price that held "until day" stops holding. */
function dayAfter(day: string): string {
  const next = new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000);
  return next.toISOString();
}

const micros = (usd: number): number => Math.round(usd * 1_000_000);

/** A stable key under the contract's bound, however long the model id. */
function pricingKey(catalog: string, modelId: string, part = ''): string {
  const key = `model-catalog:${catalog}:${modelId}${part}`;
  return key.length <= 128
    ? key
    : `model-catalog:${catalog}:${createHash('sha256').update(modelId).digest('hex').slice(0, 32)}${part}`;
}

interface Candidate {
  readonly catalog: string;
  readonly rate: AnalyticsPricingRate;
  /** The introductory rate that holds until the day before `rate` begins, when the price states one. */
  readonly earlier?: AnalyticsPricingRate;
}

/** Each tier name Anthropic's own catalog pins, mapped to the identity of the model it pins it to. */
function anthropicTierAliases(catalogs: readonly ModelPriceCatalog[]): ReadonlyMap<string, string> {
  const tiers = catalogs.find(catalog => catalog.id === MAKER_CATALOGS.anthropic)?.claude?.tiers;
  const aliases = new Map<string, string>();
  for (const name of TIER_NAMES) {
    const pinned = tiers?.[name];
    if (pinned !== undefined) aliases.set(name, identityOf(pinned));
  }
  return aliases;
}

/** Whether two rates state the same numbers (the day, the page and the key do not matter to the money). */
function sameNumbers(a: AnalyticsPricingRate, b: AnalyticsPricingRate): boolean {
  return (
    JSON.stringify([a.rates, a.source.kind === 'model_catalog' ? a.source.longContext : null, a.validFrom]) ===
    JSON.stringify([b.rates, b.source.kind === 'model_catalog' ? b.source.longContext : null, b.validFrom])
  );
}

/**
 * The price a model takes: its MAKER's catalog's when that lists it, else every other listing. When the listings that decide
 * disagree (two halves of one list, or two shops, no row of the maker) NO price is taken: a letter-order winner would be a number
 * nobody chose. The rate is kept with `source.conflict`, and every reader that prices a session refuses it and says why.
 */
function pickCandidate(
  candidates: readonly Candidate[],
):
  | { readonly kind: 'one'; readonly chosen: Candidate; readonly maker: Candidate | undefined }
  | { readonly kind: 'conflict' } {
  const maker = candidates.find(candidate => candidate.catalog === MAKER_CATALOGS[candidate.rate.provider]);
  const deciding = maker === undefined ? candidates : candidates.filter(c => c.catalog === maker.catalog);
  const first = deciding[0] as Candidate;
  if (deciding.some(candidate => !sameNumbers(candidate.rate, first.rate))) return { kind: 'conflict' };
  return { kind: 'one', chosen: first, maker };
}

/**
 * The models no catalog prices, each with its maker's own reason in one sentence (the catalog's `noPrice`), keyed by model identity.
 * A model any catalog DOES price is not here: its price decides, and a reason beside a price would contradict it.
 */
export function modelCatalogNoPriceReasons(catalogs: readonly ModelPriceCatalog[]): ReadonlyMap<string, string> {
  const halves = catalogs.flatMap(catalog => PRICED_HALVES.flatMap(name => catalog[name] ?? []));
  const priced = new Set(halves.flatMap(half => half.models.map(model => identityOf(model.id))));
  const reasons = new Map<string, string>();
  for (const half of halves)
    for (const { id, why } of half.unpriced ?? []) {
      const key = identityOf(id);
      if (!priced.has(key) && !reasons.has(key)) reasons.set(key, why);
    }
  return reasons;
}

/** Every catalog model's price as an analytics rate, one per model identity. */
export function modelCatalogPricingRates(catalogs: readonly ModelPriceCatalog[]): readonly AnalyticsPricingRate[] {
  const byIdentity = new Map<string, Candidate[]>();
  for (const catalog of [...catalogs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    for (const half of PRICED_HALVES) {
      for (const { id: modelId, price } of catalog[half]?.models ?? []) {
        const anthropic = price.provider === 'anthropic';
        // The rate schema is checked again so a rate built here can never be one the analytics contract would refuse.
        const parsed = AnalyticsPricingRateSchema.safeParse({
          pricingKey: pricingKey(catalog.id, modelId),
          modelId,
          aliases: dottedSpellings(modelId),
          provider: price.provider,
          currency: 'USD',
          rates: {
            input: micros(price.input),
            output: micros(price.output),
            cachedInput: micros(price.cacheRead),
            cacheWrite: anthropic || price.cacheWrite === undefined ? null : micros(price.cacheWrite),
            cacheWrite5m: anthropic && price.cacheWrite5m !== undefined ? micros(price.cacheWrite5m) : null,
            cacheWrite1h: anthropic && price.cacheWrite1h !== undefined ? micros(price.cacheWrite1h) : null,
            // Every maker these catalogs price bills reasoning tokens as output; a price that differs says so.
            reasoning: micros(price.reasoning ?? price.output),
            image: null,
            tool: null,
          },
          source: {
            kind: 'model_catalog',
            catalog: catalog.id,
            sourceUrl: price.source,
            ...(price.longContext === undefined
              ? {}
              : {
                  longContext: {
                    aboveInputTokens: price.longContext.above,
                    rates: {
                      input: micros(price.longContext.input),
                      output: micros(price.longContext.output),
                      cachedInput: micros(price.longContext.cacheRead),
                      cacheWrite:
                        price.longContext.cacheWrite === undefined ? null : micros(price.longContext.cacheWrite),
                      cacheWrite5m: null,
                      cacheWrite1h: null,
                      // The same rule as the short price: reasoning is billed as output unless a price says otherwise.
                      reasoning: micros(price.longContext.output),
                      image: null,
                      tool: null,
                    },
                  },
                }),
          },
          validFrom:
            price.introductory === undefined ? MODEL_CATALOG_PRICE_VALID_FROM : dayAfter(price.introductory.until),
          validThrough: null,
          verifiedAt: `${price.verified}T00:00:00.000Z`,
          lastSyncedAt: null,
        });
        if (!parsed.success) continue;
        const intro = price.introductory;
        const earlier =
          intro === undefined
            ? undefined
            : AnalyticsPricingRateSchema.safeParse({
                ...parsed.data,
                pricingKey: pricingKey(catalog.id, modelId, ':introductory'),
                rates: {
                  ...parsed.data.rates,
                  input: micros(intro.input),
                  output: micros(intro.output),
                  cachedInput: micros(intro.cacheRead),
                  reasoning: micros(intro.output),
                },
                // The introductory rate holds for the days before the list price; the long-context tier is the list price's own.
                source: { ...parsed.data.source, longContext: undefined },
                validFrom: MODEL_CATALOG_PRICE_VALID_FROM,
                validThrough: `${intro.until}T23:59:59.999Z`,
              });
        if (earlier !== undefined && !earlier.success) continue;
        const identity = identityOf(modelId);
        const candidates = byIdentity.get(identity) ?? [];
        // A catalog listing a model in two halves with the SAME price is one price, read once; a different one stays a candidate,
        // so the disagreement is seen (see `pickCandidate`).
        if (!candidates.some(candidate => candidate.catalog === catalog.id && sameNumbers(candidate.rate, parsed.data)))
          candidates.push({
            catalog: catalog.id,
            rate: parsed.data,
            ...(earlier?.success === true ? { earlier: earlier.data } : {}),
          });
        byIdentity.set(identity, candidates);
      }
    }
  }
  const tierAliases = anthropicTierAliases(catalogs);
  return [...byIdentity.entries()]
    .filter(([identity]) => !tierAliases.has(identity))
    .flatMap(([identity, candidates]) => {
      const picked = pickCandidate(candidates);
      if (picked.kind === 'conflict') {
        // Kept as a rate that says so, never dropped: a dropped one reads "no list price" with no reason.
        // Every candidate was built from a catalog price, so its source is the catalog's own: the flag rides on it.
        const first = (candidates[0] as Candidate).rate;
        return [{ ...first, source: { ...first.source, conflict: true as const } }] as AnalyticsPricingRate[];
      }
      const { chosen, maker } = picked;
      const aliases = [...tierAliases.entries()].filter(([, target]) => target === identity).map(([name]) => name);
      const named = (rate: AnalyticsPricingRate): AnalyticsPricingRate =>
        maker !== undefined && aliases.length > 0 ? { ...rate, aliases: [...rate.aliases, ...aliases] } : rate;
      return [named(chosen.rate), ...(chosen.earlier === undefined ? [] : [named(chosen.earlier)])];
    });
}
