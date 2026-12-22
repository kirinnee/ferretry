import { createHash } from 'node:crypto';
import { ApiError, type KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import {
  ANALYTICS_PRICING_RATE_APPLICABILITY,
  ANALYTICS_PRICING_RATE_SLOTS,
  type AnalyticsPricingCatalog,
  AnalyticsPricingCatalogSchema,
  type AnalyticsPricingFeed,
  type AnalyticsPricingFeedEntry,
  type AnalyticsPricingPatch,
  type AnalyticsPricingRate,
  AnalyticsPricingRateSchema,
  type AnalyticsPricingSyncApply,
  type AnalyticsPricingSyncChange,
  type AnalyticsPricingSyncPreview,
  type AnalyticsPricingSyncPreviewRequest,
  type AnalyticsPricingView,
  type ConfiguredAnalyticsPricingSource,
  type ConfiguredAnalyticsPricingSources,
  PRICING_STATE,
  type PricingFile,
} from '../../../contract/index.ts';
import { readPriceFeed } from './feed.ts';
import { unclaimedListPrices } from './list-prices.ts';

const PREVIEW_TTL_MS = 10 * 60_000;
const PREVIEWS_KEPT = 8;
/** Part of every stored row's signature: moving it re-prices the whole index. */
const FINGERPRINT_VERSION = 5;

const digest = (parts: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

/** The same rates in any order are the same catalog. */
export function catalogFingerprint(catalog: readonly AnalyticsPricingRate[]): string {
  const entries = catalog.map(({ source, ...rate }) =>
    digest([
      rate.pricingKey,
      rate.modelId,
      ...[...rate.aliases].sort(),
      rate.provider,
      rate.currency,
      ...ANALYTICS_PRICING_RATE_SLOTS.map(slot => rate.rates[slot]),
      source.kind,
      source.kind === 'manual' ? null : source.sourceUrl,
      source.kind === 'model_catalog' ? source.catalog : null,
      rate.verifiedAt,
      rate.validFrom,
      rate.validThrough,
      rate.lastSyncedAt,
    ]),
  );
  return digest([FINGERPRINT_VERSION, ...entries.sort()]);
}

/** When a source last synced is not part of what it is allowed to say, so it is left out. */
const sourcesFingerprint = (sources: ConfiguredAnalyticsPricingSources): string =>
  digest([
    'analytics-pricing-sources-v1',
    ...sources.map(({ id, provider, url, enabled }) => JSON.stringify([id, provider, url, enabled])).sort(),
  ]);

const refuse = (status: number, reason: string, message: string): ApiError =>
  new ApiError(status, message, `pricing_${reason}`);

/** The feed's row as this daemon would keep it: its origin is stamped here, never read from the feed. */
const syncedRate = (
  entry: AnalyticsPricingFeedEntry,
  source: ConfiguredAnalyticsPricingSource,
  at: string,
): AnalyticsPricingRate =>
  AnalyticsPricingRateSchema.parse({
    ...entry,
    provider: source.provider,
    source: { kind: 'provider_sync', provider: source.provider, sourceUrl: source.url },
    verifiedAt: at,
    lastSyncedAt: at,
  });

/** Equal but for the instants it was read at, or every sync would report every price as changed. */
const sameRate = (left: AnalyticsPricingRate, right: AnalyticsPricingRate): boolean => {
  const facts = ({ verifiedAt: _verified, lastSyncedAt: _synced, ...rate }: AnalyticsPricingRate): string =>
    catalogFingerprint([{ ...rate, verifiedAt: '', lastSyncedAt: null }]);
  return facts(left) === facts(right);
};

/** A model the feed no longer lists is not a removal: old sessions were priced with it. */
function changesFrom(
  catalog: AnalyticsPricingCatalog,
  feed: AnalyticsPricingFeed,
  source: ConfiguredAnalyticsPricingSource,
  at: string,
): readonly AnalyticsPricingSyncChange[] {
  const current = new Map(catalog.map(rate => [rate.pricingKey, rate]));
  const seen = new Set<string>();
  return feed.entries.map(entry => {
    const { pricingKey } = entry;
    if (seen.has(pricingKey))
      throw refuse(
        409,
        'invalid_catalog',
        `the fetched prices name pricing key ${JSON.stringify(pricingKey)} more than once`,
      );
    seen.add(pricingKey);
    const before = current.get(pricingKey);
    const after = syncedRate(entry, source, at);
    if (before === undefined) return { kind: 'added', pricingKey, after };
    return sameRate(before, after)
      ? { kind: 'unchanged', pricingKey, before }
      : { kind: 'updated', pricingKey, before, after };
  });
}

/** The catalog with rows put in or taken out (`undefined`), checked as a whole. */
function edited(
  catalog: AnalyticsPricingCatalog,
  edits: ReadonlyMap<string, AnalyticsPricingRate | undefined>,
  invalid: (why: string) => string,
): AnalyticsPricingCatalog {
  const rates = new Map(catalog.map(rate => [rate.pricingKey, rate]));
  for (const [key, rate] of edits) {
    if (rate === undefined) rates.delete(key);
    else rates.set(key, rate);
  }
  const parsed = AnalyticsPricingCatalogSchema.safeParse([...rates.values()]);
  if (!parsed.success) throw refuse(409, 'invalid_catalog', invalid(parsed.error.message));
  return parsed.data;
}

const changed = (
  changes: readonly AnalyticsPricingSyncChange[],
): ReadonlyMap<string, AnalyticsPricingRate | undefined> =>
  new Map(changes.flatMap(change => (change.kind === 'unchanged' ? [] : [[change.pricingKey, change.after] as const])));

const unusableFeed = (why: string): string => `the fetched prices cannot form a valid catalog: ${why}`;

/** The owner's rates, the list prices under them, and the two-step sync from a source the owner configured. */
export function rateCatalog(
  kernel: Pick<KernelPorts, 'state' | 'fetch' | 'clock' | 'ids'>,
  listPrices: () => Promise<readonly AnalyticsPricingRate[]>,
) {
  const isExpired = ({ fetchedAt }: AnalyticsPricingSyncPreview): boolean =>
    kernel.clock.nowMs() >= Date.parse(fetchedAt) + PREVIEW_TTL_MS;
  const previews = new Map<string, { readonly preview: AnalyticsPricingSyncPreview; readonly sources: string }>();

  const read = async (): Promise<PricingFile> => {
    const file = await kernel.state.read(PRICING_STATE);
    // A damaged file is not an empty catalog: every session would read as unpriced.
    if (!file.ok) throw refuse(503, 'configuration_unavailable', file.error.sentence);
    return file.value ?? { catalog: [], sources: [] };
  };

  /** Read, decide and write as one step, so two edits can never both win. */
  const write = async (decide: (file: PricingFile) => PricingFile): Promise<AnalyticsPricingView> => {
    const written = await kernel.state.update(PRICING_STATE, file => decide(file ?? { catalog: [], sources: [] }));
    if (!written.ok) throw refuse(503, 'configuration_unavailable', written.error.sentence);
    return await viewOf(written.value);
  };

  const viewOf = async ({ catalog, sources }: PricingFile): Promise<AnalyticsPricingView> => ({
    catalog,
    modelCatalogRates: unclaimedListPrices(catalog, await listPrices()),
    catalogFingerprint: catalogFingerprint(catalog),
    sources,
    sourcesFingerprint: sourcesFingerprint(sources),
    rateApplicability: ANALYTICS_PRICING_RATE_APPLICABILITY,
  });

  const mustBeCurrent = (file: PricingFile, catalog: string, sources: string | undefined, when: string): void => {
    if (catalogFingerprint(file.catalog) !== catalog)
      throw refuse(409, 'stale_catalog', `the pricing catalog changed ${when}`);
    if (sources !== undefined && sourcesFingerprint(file.sources) !== sources)
      throw refuse(409, 'stale_sources', `the configured pricing sources changed ${when}`);
  };

  return {
    /** Every rate a session can be priced at: the owner's first, then list prices. */
    effective: async (): Promise<readonly AnalyticsPricingRate[]> => {
      const { catalog } = await read();
      return [...catalog, ...unclaimedListPrices(catalog, await listPrices())];
    },

    view: async (): Promise<AnalyticsPricingView> => await viewOf(await read()),

    patch: async ({ expectedCatalogFingerprint, operations }: AnalyticsPricingPatch): Promise<AnalyticsPricingView> =>
      await write(file => {
        mustBeCurrent(file, expectedCatalogFingerprint, undefined, 'after this edit was composed');
        const known = new Set(file.catalog.map(rate => rate.pricingKey));
        for (const operation of operations)
          if (operation.op === 'remove' && !known.has(operation.pricingKey))
            throw refuse(
              409,
              'invalid_selection',
              `pricing key ${JSON.stringify(operation.pricingKey)} is not in the current catalog`,
            );
        const edits = new Map(
          operations.map(operation =>
            operation.op === 'remove'
              ? ([operation.pricingKey, undefined] as const)
              : ([operation.rate.pricingKey, operation.rate] as const),
          ),
        );
        return {
          ...file,
          catalog: edited(file.catalog, edits, () => 'the requested edits do not form a valid pricing catalog'),
        };
      }),

    /** The request names a configured source by id: a caller can never aim this daemon's fetch at an address. */
    preview: async (request: AnalyticsPricingSyncPreviewRequest): Promise<AnalyticsPricingSyncPreview> => {
      const base = await read();
      mustBeCurrent(base, request.expectedCatalogFingerprint, undefined, 'before this preview began');
      const source = base.sources.find(candidate => candidate.id === request.sourceId);
      const named = `pricing source ${JSON.stringify(request.sourceId)}`;
      if (source === undefined) throw refuse(404, 'unknown_source', `${named} is not configured on this daemon`);
      if (!source.enabled) throw refuse(409, 'disabled_source', `${named} is disabled in this daemon's configuration`);
      const feed = await readPriceFeed(
        async (url, init) => await kernel.fetch.request(url, init),
        (run, ms) => kernel.clock.after(milliseconds(ms), run),
        source.url,
      );
      if ('failure' in feed) throw refuse(feed.status, `source_${feed.failure}`, feed.message);

      const sources = sourcesFingerprint(base.sources);
      const current = await read();
      mustBeCurrent(current, request.expectedCatalogFingerprint, sources, 'while its source was fetched');
      const fetchedAt = kernel.clock.now();
      const changes = changesFrom(current.catalog, feed.feed, source, fetchedAt);
      const preview: AnalyticsPricingSyncPreview = {
        previewId: kernel.ids.mint('preview'),
        sourceId: source.id,
        provider: source.provider,
        sourceUrl: source.url,
        fetchedAt,
        baseCatalogFingerprint: request.expectedCatalogFingerprint,
        resultCatalogFingerprint: catalogFingerprint(edited(current.catalog, changed(changes), unusableFeed)),
        changes,
      };
      for (const [id, held] of previews) if (isExpired(held.preview)) previews.delete(id);
      const [oldest] = previews.keys();
      if (previews.size >= PREVIEWS_KEPT && oldest !== undefined) previews.delete(oldest);
      previews.set(preview.previewId, { preview, sources });
      return preview;
    },

    /** Applies only rows picked from a preview this process issued, and never fetches again. */
    apply: async (request: AnalyticsPricingSyncApply): Promise<AnalyticsPricingView> => {
      const held = previews.get(request.previewId);
      if (held === undefined) throw refuse(404, 'unknown_preview', 'this daemon did not issue that pricing preview');
      const { preview } = held;
      if (isExpired(preview)) {
        previews.delete(request.previewId);
        throw refuse(410, 'expired_preview', 'that pricing preview expired; fetch and review it again');
      }
      if (
        request.expectedCatalogFingerprint !== preview.baseCatalogFingerprint ||
        request.expectedResultFingerprint !== preview.resultCatalogFingerprint
      )
        throw refuse(409, 'preview_mismatch', 'the apply request does not identify the reviewed preview');
      const offered = changed(preview.changes);
      const picked = new Map(request.selectedPricingKeys.map(key => [key, offered.get(key)] as const));
      for (const [key, rate] of picked)
        if (rate === undefined)
          throw refuse(
            409,
            'invalid_selection',
            `pricing key ${JSON.stringify(key)} is not an applicable add or update in this preview`,
          );
      const view = await write(file => {
        mustBeCurrent(file, preview.baseCatalogFingerprint, held.sources, 'after this preview was reviewed');
        return {
          catalog: edited(file.catalog, picked, unusableFeed),
          sources: file.sources.map(source =>
            source.id === preview.sourceId ? { ...source, lastSyncedAt: preview.fetchedAt } : source,
          ),
        };
      });
      previews.delete(request.previewId);
      return view;
    },
  };
}
export type RateCatalog = ReturnType<typeof rateCatalog>;
