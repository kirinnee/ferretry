import type { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Instant } from '@ferretry/std';
import { InsightsChanged, UsagePort } from '../../contract/index.ts';
import { ask, ended, rate, rows, setRates, turn, usageAt, version4 } from '../support/usage-host.ts';

let stop: (() => Promise<void>) | undefined;
afterEach(async () => await stop?.());

async function machine() {
  const made = await usageAt();
  stop = async () => await made.host.stop();
  const reads: string[] = [];
  const read = made.ferrets.turnUsage.bind(made.ferrets);
  made.ferrets.turnUsage = async (ferret, since) => {
    reads.push(ferret);
    return await read(ferret, since);
  };
  return { ...made, reads, ingest: async () => await made.host.runJob('usage-ingest') };
}
const AT = '2026-12-16T09:30:00.000Z';

describe('what an ended session is stored as', () => {
  test('its turns added up, priced at the rate of the day it began, beside what it would cost today', async () => {
    const { host, ferrets, ingest } = await machine();
    await setRates(
      host,
      rate({ pricingKey: 'then', validThrough: '2026-12-16T11:00:00.000Z' }),
      rate({
        pricingKey: 'now',
        validFrom: '2026-12-16T11:00:01.000Z',
        rates: { ...rate().rates, input: 30_000_000 },
      }),
    );
    ended(ferrets, 'a', [
      turn(AT, { cacheReadTokens: 40_000, cacheWriteTokens: 2_000 }),
      turn(AT, { turn: 2, model: 'claude-opus-5-20260101' }),
    ]);
    ferrets.setIngestEvidence(ferretId('a'), {
      selectedModel: 'claude-opus-5[1m]',
      startedAt: '2026-12-16T09:15:00.000Z',
      contextEndPercent: 41,
      turns: 9,
    });

    await ingest();

    expect((await rows(host)).get('a')).toMatchObject({
      status: 'completed',
      model: 'claude-opus-5',
      pricingModel: 'claude-opus-5',
      contextWindow: 1_000_000,
      inputTokens: 2_000,
      outputTokens: 200,
      cachedInputTokens: 40_000,
      cacheWriteInputTokens: 2_000,
      tokens: 44_200,
      // 2,000 x 15 + 200 x 75 + 40,000 x 1.5 + 2,000 x 20, then the same with the input at 30.
      equivalentApiCostUsdMicros: 145_000,
      equivalentApiCostCurrentUsdMicros: 175_000,
      costGap: null,
      turns: 2,
      durationMs: 45 * 60_000,
      contextEndPercent: 41,
    });
    expect(await host.provided(UsagePort).sessionCostUsd('a')).toBe(0.145);
  });

  test('a session with no trustworthy count or price is unknown and says why, never free', async () => {
    const { host, ferrets, ingest } = await machine();
    await setRates(host, rate());
    ended(ferrets, 'unread', undefined);
    ended(ferrets, 'empty', []);
    ended(ferrets, 'odd', [turn(AT, { inputTokens: -1 })]);
    ended(ferrets, 'two-models', [turn(AT), turn(AT, { turn: 2, model: 'gpt-6' })]);
    ended(ferrets, 'unpriced', [turn(AT, { model: 'gpt-6' })]);
    ended(ferrets, 'known', [turn(AT)]);

    await ingest();

    const stored = await rows(host);
    expect(Object.fromEntries([...stored].map(([id, row]) => [id, [row.tokens, row.costGap]]))).toEqual({
      unread: [null, 'transcript_unresolved'],
      empty: [null, 'no_usage_evidence'],
      odd: [null, 'ambiguous_token_accounting'],
      'two-models': [2_200, 'missing_pricing_model'],
      unpriced: [1_100, 'unknown_pricing_model'],
      known: [1_100, null],
    });
    expect(await host.provided(UsagePort).sessionCostUsd('unpriced')).toBeUndefined();
    const { body } = await ask(host, { q: 'sum' });
    const [all] = body.kind === 'aggregate' ? body.results : [];
    // One unknown makes the sum unknown: the rest is a floor, and the gaps are counted.
    expect(all?.equivalentApiCostUsdMicros).toEqual({ value: null, known: 1, total: 6, knownSum: 22_500 });
    expect(Object.values(all?.costGaps ?? {}).reduce((sum, gaps) => sum + gaps, 0)).toBe(5);
    expect(body.index).toMatchObject({ sessions: 6, tokenSessions: 3, pendingTranscriptSources: 3 });
  });
});

describe('when a transcript is read again', () => {
  test('never while nothing moved; at once when the record or the rates did; and a session that is gone is forgotten', async () => {
    const { host, ferrets, reads, ingest } = await machine();
    ended(ferrets, 'a', [turn(AT)]);
    ferrets.add({ id: ferretId('running'), state: 'working' });
    await ingest();
    await ingest();
    expect(reads).toEqual(['a']);

    await setRates(host, rate());
    await ingest();
    expect(reads).toHaveLength(2);
    expect((await rows(host)).get('a')?.equivalentApiCostUsdMicros).toBe(22_500);

    ferrets.setState(ferretId('a'), 'working');
    await ingest();
    expect([...(await rows(host)).keys()]).toEqual([]);
  });

  test('a transcript that proved nothing waits fifteen minutes; one whose harness was off is asked every pass', async () => {
    const { host, ferrets, reads, ingest } = await machine();
    ended(ferrets, 'empty', []);
    ended(ferrets, 'off', undefined);
    await ingest();
    await ingest();
    expect(reads.toSorted()).toEqual(['empty', 'off', 'off']);
    await host.clock.advance(15 * 60_000);
    await ingest();
    expect(reads.filter(id => id === 'empty').length).toBeGreaterThan(1);
  });

  test('a long backlog is read two hundred at a time, and the next pass comes a minute later', async () => {
    const { host, ferrets, ingest } = await machine();
    for (let n = 0; n < 201; n += 1) ended(ferrets, `f${String(n)}`, [turn(AT)]);
    await ingest();
    expect((await ask(host, { q: 'count' })).body.index.sessions).toBe(200);
    await host.clock.advance(60_000);
    await host.settle();
    expect((await ask(host, { q: 'count' })).body.index.sessions).toBe(201);
    expect(host.published.filter(({ event }) => event === InsightsChanged.name).length).toBeGreaterThan(1);
  });
});

test('a transcript read again after the counts changed meaning keeps the cost it was stored with', async () => {
  const { host, ferrets, ingest } = await machine();
  await setRates(host, rate());
  ended(ferrets, 'priced', [turn(AT)]);
  ended(ferrets, 'unpriced', [turn(AT, { model: 'gpt-6' })]);
  await ingest();
  const file = host.state('usage').databases.get('analytics.sqlite') as Database;
  version4(file, 'codex');
  file.exec("UPDATE analytics_sessions SET equivalent_api_cost_usd_micros = 47100 WHERE id = 'priced'");
  const started = await host.restart();
  stop = async () => await started.stop();
  await started.runJob('usage-ingest');
  const stored = await rows(started);
  expect(stored.get('priced')).toMatchObject({ inputTokens: 1_000, tokens: 1_100, equivalentApiCostUsdMicros: 47_100 });
  expect(stored.get('unpriced')).toMatchObject({ inputTokens: 1_000, equivalentApiCostUsdMicros: null });
});

describe('GET /v1/usage/insights', () => {
  test('refuses what it cannot answer, by code', async () => {
    const { host, ferrets, ingest } = await machine();
    for (let n = 0; n < 101; n += 1) ended(ferrets, `f${String(n)}`, [turn(AT)]);
    await ingest();
    const refused = async (query: Readonly<Record<string, string>>) => {
      const { status, body } = await ask(host, query);
      return [status, body.code];
    };
    expect(await refused({ q: 'sum(' })).toEqual([400, 'invalid_query']);
    expect(await refused({ session: ' ' })).toEqual([400, 'invalid_query']);
    expect(await refused({ who: 'me' })).toEqual([400, 'unknown_parameter']);
    expect(await refused({ tz: 'EST' })).toEqual([400, 'invalid_time_zone']);
    expect(await refused({ q: 'count by (id)' })).toEqual([400, 'too_many_groups']);
    const twice = await host.request('GET', '/v1/usage/insights', { query: { session: ['f1', 'f2'] } });
    expect(twice.json<{ code: string }>().code).toBe('repeated_parameter');
    const { body } = await ask(host, { q: 'cost_usd' });
    expect(body).toMatchObject({ kind: 'raw', limit: 100, truncated: true });
  });

  test('counts days and date ranges on the reader’s clock, and an instant as itself', async () => {
    const { host, ferrets, ingest } = await machine();
    // 23:30 on the 14th in UTC is the 15th in Kathmandu.
    ended(ferrets, 'late', [turn(AT)], { createdAt: '2026-12-14T23:30:00.000Z' as Instant });
    ended(ferrets, 'noon', [turn(AT)], { createdAt: '2026-12-15T12:00:00.000Z' as Instant });
    await ingest();
    const days = async (q: string, tz?: string) => {
      const { body } = await ask(host, { q, ...(tz === undefined ? {} : { tz }) });
      return body.kind === 'aggregate' ? body.results.map(row => [row.labels['day'], row.sessions]) : [];
    };
    expect(await days('count by (day)')).toEqual([
      ['2026-12-14', 1],
      ['2026-12-15', 1],
    ]);
    expect(await days('count by (day)', 'Asia/Kathmandu')).toEqual([['2026-12-15', 2]]);
    expect(await days('count by (day) {day=2026-12-14}', 'Asia/Kathmandu')).toEqual([]);
    const count = async (range: string, tz?: string) =>
      (await ask(host, { q: `count ${range}`, ...(tz === undefined ? {} : { tz }) })).body.scope.matched;
    expect(await count('[2026-12-15..2026-12-15]')).toBe(1);
    expect(await count('[2026-12-15..2026-12-15]', 'Asia/Kathmandu')).toBe(2);
    expect(await count('[2026-12-15T00:00:00Z..2026-12-16T00:00:00Z]', 'Asia/Kathmandu')).toBe(1);
    expect(await count('[36h]')).toBe(1);
    // The 15th in Los Angeles starts eight hours after the 15th in UTC.
    const inverted = { q: 'count [2026-12-15..2026-12-15T05:00:00Z]', tz: 'America/Los_Angeles' };
    expect((await ask(host, inverted)).body.code).toBe('invalid_query');
  });

  test('a pattern matches as a glob, and a dot in it is a dot', async () => {
    const { host, ferrets, ingest } = await machine();
    ended(ferrets, 'a', [turn(AT)], { folder: '/work/a.b' });
    ended(ferrets, 'b', [turn(AT)], { folder: '/work/axb' });
    await ingest();
    const matched = async (pattern: string) => (await ask(host, { q: `count {cwd=~"${pattern}"}` })).body.scope.matched;
    expect([await matched('/work/a.*'), await matched('/work/a?b'), await matched('a?b')]).toEqual([1, 2, 0]);
  });

  test('a ferret reads its own lineage, whatever its query names, and nothing about the rest of the index', async () => {
    const { host, ferrets, ingest } = await machine();
    ended(ferrets, 'lead', [turn(AT)]);
    ended(ferrets, 'helper', [turn(AT)], { parent: ferretId('lead') });
    ended(ferrets, 'stranger', undefined);
    await ingest();
    const own = await ask(host, { q: 'count by (id)' }, 'lead');
    expect(own.body.kind === 'aggregate' && own.body.results.map(row => row.labels['id'])).toEqual(['helper', 'lead']);
    expect(own.body.index).toEqual({
      schemaVersion: 5,
      sessions: 2,
      tokenSessions: 2,
      transcriptSources: 2,
      indexedTranscriptSources: 2,
    });
    expect((await ask(host, { q: 'count {id=stranger}' }, 'lead')).body.scope.matched).toBe(0);
    expect((await ask(host, { session: 'stranger' }, 'lead')).status).toBe(403);
    expect((await ask(host, { session: 'lead' }, 'helper')).status).toBe(403);
  });
});

test('spent today counts whole folders once, in the zone asked about', async () => {
  const { host, ferrets, ingest } = await machine();
  await setRates(host, rate());
  ended(ferrets, 'a', [turn(AT)], { folder: '/work/app' });
  ended(ferrets, 'below', [turn(AT)], { folder: '/work/app/web' });
  ended(ferrets, 'sibling', [turn(AT)], { folder: '/work/app-two' });
  ended(ferrets, 'yesterday', [turn(AT)], { folder: '/work/app', createdAt: '2026-12-15T23:00:00.000Z' as Instant });
  await ingest();
  const { spentToday } = host.provided(UsagePort);
  expect(await spentToday({ tz: 'UTC', folders: ['/work/app', '/work/app/web'] })).toEqual({
    micros: 45_000,
    unpriced: 0,
  });
  expect(await spentToday({ tz: 'Asia/Kathmandu', folders: ['/work/app'] })).toEqual({ micros: 67_500, unpriced: 0 });
  expect(await spentToday({ tz: 'UTC' })).toEqual({ micros: 67_500, unpriced: 0 });
  expect(await spentToday({ tz: 'EST' })).toHaveProperty('unknown');
  expect(await spentToday({ tz: 'UTC', folders: [] })).toHaveProperty('unknown');
  expect(await spentToday({ tz: 'UTC', folders: Array.from({ length: 65 }, () => '/work') })).toHaveProperty('unknown');
});
