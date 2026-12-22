import { afterEach, describe, expect, test } from 'bun:test';
import {
  type AnalyticsPricingRate,
  type AnalyticsPricingSyncPreview,
  type AnalyticsPricingView,
  PRICING_STATE,
} from '../../contract/index.ts';
import { rate, setRates, usageAt } from '../support/usage-host.ts';

let stop: (() => Promise<void>) | undefined;
afterEach(async () => await stop?.());

const SOURCE = {
  id: 'prices',
  provider: 'openai',
  url: 'https://api.deepseek.com/prices.json',
  enabled: true,
  lastSyncedAt: null,
};
const entry = (more: Partial<AnalyticsPricingRate> = {}) => {
  const { provider: _provider, source: _source, verifiedAt: _verified, lastSyncedAt: _synced, ...rest } = rate(more);
  return rest;
};

async function machine(answer: () => Response | Promise<Response> = () => Response.json({ entries: [] })) {
  const asked: { readonly url: string; readonly init: RequestInit | undefined }[] = [];
  const { host } = await usageAt({
    fetch: async (url, init) => {
      asked.push({ url: String(url), init });
      return await answer();
    },
  });
  stop = async () => await host.stop();
  const call = async (method: string, path: string, body?: unknown) => {
    const answered = await host.request(method, `/v1/usage/pricing${path}`, body === undefined ? {} : { body });
    return {
      status: answered.status,
      body: answered.json<AnalyticsPricingView & AnalyticsPricingSyncPreview & { code?: string }>(),
    };
  };
  /** The owner's file, with sources: nothing on the wire can add one. */
  const plant = (catalog: readonly AnalyticsPricingRate[], sources: readonly unknown[] = [SOURCE]): void =>
    host.state('usage').plant(PRICING_STATE, JSON.stringify({ format: 1, catalog, sources }));
  const view = async () => (await call('GET', '')).body;
  const preview = async (sourceId = 'prices') =>
    await call('POST', '/sync/preview', { sourceId, expectedCatalogFingerprint: (await view()).catalogFingerprint });
  const apply = async (from: AnalyticsPricingSyncPreview, keys: readonly string[], more: object = {}) =>
    await call('POST', '/sync/apply', {
      previewId: from.previewId,
      expectedCatalogFingerprint: from.baseCatalogFingerprint,
      expectedResultFingerprint: from.resultCatalogFingerprint,
      selectedPricingKeys: keys,
      ...more,
    });
  return { host, asked, call, plant, view, preview, apply };
}

describe('the owner’s rates', () => {
  test('an edit is written only over the catalog it was made against, and only as a whole valid one', async () => {
    const { host, call, view } = await machine();
    await setRates(host, rate(), rate({ pricingKey: 'other', modelId: 'gpt-6' }));
    const { catalogFingerprint } = await view();
    const patch = async (operations: unknown, expectedCatalogFingerprint = catalogFingerprint) => {
      const { status, body } = await call('PATCH', '', { expectedCatalogFingerprint, operations });
      return [status, body.code];
    };
    const remove = (pricingKey: string) => ({ op: 'remove', pricingKey });
    expect(await patch([remove('opus')], 'what-it-was')).toEqual([409, 'pricing_stale_catalog']);
    expect(await patch([remove('nobody')])).toEqual([409, 'pricing_invalid_selection']);
    // Two prices for one model on one day.
    expect(await patch([{ op: 'upsert', rate: rate({ pricingKey: 'again' }) }])).toEqual([
      409,
      'pricing_invalid_catalog',
    ]);
    expect((await view()).catalog).toHaveLength(2);
    expect(await patch([remove('opus')])).toEqual([200, undefined]);
    const started = await host.restart();
    stop = async () => await started.stop();
    const after = (await started.request('GET', '/v1/usage/pricing')).json<AnalyticsPricingView>();
    expect(after.catalog.map(each => each.pricingKey)).toEqual(['other']);
  });

  test('a damaged file is unavailable, never a catalog of nothing, and is not written over', async () => {
    const { host, call } = await machine();
    host.state('usage').plant(PRICING_STATE, '{ damaged');
    expect(await call('GET', '')).toMatchObject({ status: 503, body: { code: 'pricing_configuration_unavailable' } });
    const body = { expectedCatalogFingerprint: 'any', operations: [{ op: 'remove', pricingKey: 'x' }] };
    expect((await call('PATCH', '', body)).status).toBe(503);
    expect(host.state('usage').raw(PRICING_STATE)).toBe('{ damaged');
  });
});

describe('a sync from a source the owner configured', () => {
  test('shows every change, then applies only the picked ones, and stamps the source', async () => {
    const feed = {
      entries: [
        entry({ rates: { ...rate().rates, input: 1 } }),
        entry({ pricingKey: 'new', modelId: 'gpt-6' }),
        entry({ pricingKey: 'newer', modelId: 'gpt-7' }),
      ],
    };
    const { asked, plant, view, preview, apply } = await machine(() => Response.json(feed));
    plant([rate(), rate({ pricingKey: 'unlisted', modelId: 'old' })]);
    const { body: shown } = await preview();
    expect(shown.changes.map(change => [change.kind, change.pricingKey])).toEqual([
      ['updated', 'opus'],
      ['added', 'new'],
      ['added', 'newer'],
    ]);
    expect((await view()).catalog).toHaveLength(2);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      url: SOURCE.url,
      init: { method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store' },
    });

    expect((await apply(shown, ['unlisted'])).body.code).toBe('pricing_invalid_selection');
    expect((await apply(shown, ['new'], { expectedResultFingerprint: 'other' })).body.code).toBe(
      'pricing_preview_mismatch',
    );
    const { body: applied } = await apply(shown, ['new']);
    expect(applied.catalog.map(each => each.pricingKey)).toEqual(['opus', 'unlisted', 'new']);
    expect(applied.catalog[2]).toMatchObject({
      source: { kind: 'provider_sync', provider: 'openai', sourceUrl: SOURCE.url },
      lastSyncedAt: shown.fetchedAt,
    });
    expect(applied.sources[0]?.lastSyncedAt).toBe(shown.fetchedAt);
    expect((await apply(shown, ['newer'])).body.code).toBe('pricing_unknown_preview');
    // What was just synced is unchanged now, though it was read at another instant.
    expect((await preview()).body.changes.map(change => change.kind)).toEqual(['updated', 'unchanged', 'added']);
  });

  test('a preview is refused once the catalog or the sources moved, or ten minutes passed', async () => {
    const { host, plant, preview, apply } = await machine(() => Response.json({ entries: [entry()] }));
    plant([]);
    const { body: first } = await preview();
    plant([], [{ ...SOURCE, url: 'https://api.deepseek.com/elsewhere.json' }]);
    expect((await apply(first, ['opus'])).body.code).toBe('pricing_stale_sources');
    plant([rate({ pricingKey: 'x', modelId: 'x' })]);
    expect((await apply(first, ['opus'])).body.code).toBe('pricing_stale_catalog');
    plant([]);
    await host.clock.advance(10 * 60_000);
    expect(await apply(first, ['opus'])).toMatchObject({ status: 410, body: { code: 'pricing_expired_preview' } });
    const { body: second } = await preview();
    await host.clock.advance(10 * 60_000);
    await preview();
    expect((await apply(second, ['opus'])).body.code).toBe('pricing_unknown_preview');
  });

  test('only the last eight previews are held', async () => {
    const { plant, preview, apply } = await machine(() => Response.json({ entries: [entry()] }));
    plant([]);
    const { body: first } = await preview();
    for (let n = 0; n < 8; n += 1) await preview();
    expect((await apply(first, ['opus'])).body.code).toBe('pricing_unknown_preview');
  });

  test('a source that is unknown, or switched off, is never asked', async () => {
    const { asked, plant, preview } = await machine();
    plant([], [{ ...SOURCE, enabled: false }]);
    expect(await preview('nobody')).toMatchObject({ status: 404, body: { code: 'pricing_unknown_source' } });
    expect(await preview()).toMatchObject({ status: 409, body: { code: 'pricing_disabled_source' } });
    expect(asked).toEqual([]);
  });

  const endless = () =>
    new ReadableStream({
      pull: stream => stream.enqueue(new Uint8Array(64 * 1024)),
      cancel: () => new Promise(() => {}),
    });
  for (const [what, answer, status, code] of [
    ['is down', () => Promise.reject(new TypeError('no route')), 502, 'source_unreachable'],
    ['answers an error', () => new Response('secret detail', { status: 500 }), 502, 'source_status'],
    [
      'answers more than it may, and says so',
      () => new Response('{}', { headers: { 'content-length': '600000' } }),
      502,
      'source_oversized',
    ],
    ['never ends', () => new Response(endless()), 502, 'source_oversized'],
    [
      'breaks half way',
      () => new Response(new ReadableStream({ pull: stream => stream.error(new Error('cut')) })),
      502,
      'source_unreachable',
    ],
    ['answers no JSON', () => new Response('<html>'), 502, 'source_invalid_json'],
    [
      'answers bytes that are not text',
      () => new Response(new Uint8Array([0x22, 0xff, 0x22])),
      502,
      'source_invalid_json',
    ],
    ['answers nothing', () => new Response(null), 502, 'source_invalid_json'],
    ['answers something else', () => Response.json({ prices: [] }), 502, 'source_invalid_schema'],
    ['names one key twice', () => Response.json({ entries: [entry(), entry()] }), 409, 'invalid_catalog'],
    [
      'prices one model twice',
      () => Response.json({ entries: [entry(), entry({ pricingKey: 'b' })] }),
      409,
      'invalid_catalog',
    ],
  ] as const)
    test(`a source that ${what} changes nothing: ${code}`, async () => {
      const { plant, preview, view } = await machine(answer);
      plant([]);
      const refused = await preview();
      expect(refused).toMatchObject({ status, body: { code: `pricing_${code}` } });
      expect(JSON.stringify(refused.body)).not.toContain('secret detail');
      expect((await view()).catalog).toEqual([]);
    });

  test('J-0181 a source that never answers is given up on after ten seconds', async () => {
    const { host, asked, plant, preview } = await machine(() => new Promise(() => {}));
    plant([]);
    const waiting = preview();
    while (asked.length === 0) await new Promise(resolve => setTimeout(resolve, 1));
    const signal = asked[0]?.init?.signal;
    await host.clock.advance(10_000);
    expect(await waiting).toMatchObject({ status: 504, body: { code: 'pricing_source_timeout' } });
    expect(signal?.aborted).toBe(true);
  });
});
