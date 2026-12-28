/** THROWAWAY LOOK (never merged): invented prices through the real daemon functions into the real ledger, beside a hand sum. */
import { expect, it } from 'bun:test';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { settled, visualScene } from '@ferretry/app/testing/browser';
import type { AnalyticsIndexStatus, AnalyticsRawSession } from '../../../contract/index.ts';
import { withCostEvidence } from '../../../daemon/lib/analytics/cost-evidence.ts';
import { type AnalyticsPricingRate, snapshotAnalyticsUsagePricing } from '../../../daemon/lib/analytics/pricing.ts';
import { queryAnalyticsRecords } from '../../../daemon/lib/analytics/results.ts';
import type { AnalyticsStoredSession } from '../../../daemon/lib/analytics/store.ts';

const scene = visualScene({ entry: 'fixtures/floor-look-scene.tsx', from: join(import.meta.dir), shots: 'FLOOR' });
const dir = process.env.FY_FLOOR_SHOTS_DIR ?? '';

const rates = (input: number, output: number, cachedInput = 0) => ({
  input: input * 1_000_000, output: output * 1_000_000, cachedInput: cachedInput * 1_000_000,
  cacheWrite: null, cacheWrite5m: null, cacheWrite1h: null, reasoning: null, image: null, tool: null,
});
const rate = (patch: Partial<AnalyticsPricingRate>): AnalyticsPricingRate => ({
  pricingKey: 'k', modelId: 'm', aliases: [], provider: 'xai', currency: 'USD', rates: rates(3, 15, 0.75),
  source: { kind: 'manual' }, verifiedAt: '2026-12-26T00:00:00.000Z', validFrom: '1970-01-01T00:00:00.000Z',
  validThrough: null, lastSyncedAt: null, ...patch,
});
const GROK = rate({
  pricingKey: 'grok', modelId: 'grok-4.7',
  source: { kind: 'model_catalog', catalog: 'xai', sourceUrl: 'https://prices.example.test/xai',
    longContext: { aboveInputTokens: 199_999, rates: rates(6, 30, 1.5) } },
});
const G1 = rate({ pricingKey: 'g1', modelId: 'gemini-3.8-flash', provider: 'google', rates: rates(0.5, 2), validThrough: '2026-12-31T23:59:59.999Z' });
const G2 = rate({ pricingKey: 'g2', modelId: 'gemini-3.8-flash', provider: 'google', rates: rates(1, 4), validFrom: '2027-01-01T00:00:00.000Z' });
const CATALOG = [GROK, G1, G2];

const row = (patch: Partial<AnalyticsRawSession>): AnalyticsRawSession => ({
  id: 's', agent: 'a', model: null, contextWindow: null, harness: 'grok', mode: null, status: 'completed', label: null, cwd: null,
  parent: null, day: '2026-12-27', week: '2026-12-21', createdAt: '2026-12-27T10:00:00.000Z', pricingModel: null,
  equivalentApiCostUsdMicros: null, tokens: null, inputTokens: null, outputTokens: null, cachedInputTokens: 0,
  cacheWriteInputTokens: 0, cacheWrite5mInputTokens: 0, cacheWrite1hInputTokens: 0, reasoningTokens: null, turns: 1,
  durationMs: 1, activeDurationMs: 1, machine: null, timeToFirstOutputMs: 1, contextEndPercent: 1, stalled: false,
  failed: false, completed: true, ...patch,
});
function ended(id: string, model: string, input: number, output: number, from: string, to: string): AnalyticsStoredSession {
  const usage = { pricingModel: model, createdAt: from, inputTokens: input, cachedInputTokens: 0, cacheWriteInputTokens: 0,
    cacheWrite5mInputTokens: 0, cacheWrite1hInputTokens: 0, outputTokens: output };
  const pricing = snapshotAnalyticsUsagePricing(usage, CATALOG);
  if (pricing.kind !== 'priced') throw new Error('must price');
  return { raw: row({ id, model, pricingModel: model, createdAt: from, day: from.slice(0, 10), equivalentApiCostUsdMicros: pricing.equivalentApiCostUsdMicros,
    tokens: input + output, inputTokens: input, outputTokens: output }), finishedAt: to, usageRefusal: null, pricing, signature: 'x', ingestedAt: to };
}
// Hand sums. Grok: A 300,000 in + 1,000 out = 0.90 + 0.015 = $0.915 (a floor: a request may have been long);
// B 100,000 in + 500 out = 0.30 + 0.0075 = $0.3075 (cannot be long). Together $1.2225, at least.
// Gemini: 1,000,000 in + 100,000 out begun Dec 31 8 PM, ended Jan 3 = 0.50 + 0.20 = $0.70 (the price rose Jan 1): at least $0.70.
// All three together: $1.9225, at least.
const SESSIONS = [
  ended('a', 'grok-4.7', 300_000, 1_000, '2026-12-27T10:00:00.000Z', '2026-12-27T11:00:00.000Z'),
  ended('b', 'grok-4.7', 100_000, 500, '2026-12-27T12:00:00.000Z', '2026-12-27T13:00:00.000Z'),
  ended('c', 'gemini-3.8-flash', 1_000_000, 100_000, '2026-12-31T20:00:00.000Z', '2027-01-03T08:00:00.000Z'),
];
const index: AnalyticsIndexStatus = { schemaVersion: 4, sessions: 3, tokenSessions: 3, transcriptSources: 0, indexedTranscriptSources: 0,
  pendingTranscriptSources: 0, sourceErrors: 0, refreshing: false };
const rows = SESSIONS.map(each => withCostEvidence(each, CATALOG, '2027-01-04T00:00:00.000Z'));
const response = queryAnalyticsRecords(rows, 'sum by (model)', { index });

for (const width of [390, 1_280] as const)
  it(`${String(width)}: the ledger says at least beside a hand sum`, () =>
    scene.open({ width, height: 900, scheme: 'light' }, async (page, run) => {
      if (dir !== '') await mkdir(dir, { recursive: true });
      await page.addInitScript(`window.__FLOOR__ = ${JSON.stringify(response)};`);
      await run.goto('/?theme=studio-light');
      await page.locator('[data-analytics-floors]').locator('visible=true').first().waitFor({ timeout: 15_000 });
      await settled(page);
      const info = await page.evaluate(() => ({
        sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        text: (document.querySelector('main') as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 700),
      }));
      const note = `${String(width)} sideways=${String(info.sideways)} text=${info.text}`;
      console.log('FLOORLOOK ' + note);
      if (dir !== '') await appendFile(`${dir}/notes.txt`, note + '\n');
      await run.shot(page, `floor-${String(width)}`);
      expect(info.sideways).toBe(0);
      expect(info.text).toContain('≥ $1.2225');
      expect(info.text).toContain('≥ $0.70');
      expect(info.text).toContain('≥ $1.9225');
    }));
