/**
 * Running ferrets in an Insights answer over the REAL Usage daemon half: rows made at question time from the cached folds, a
 * poll that reads no transcript, the cost route that fills the cache behind it, and a ferret that is never in two rows or none
 * as it ends, is indexed and is revived. Conversation is a fake whose transcript is one invented page.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import { type AnalyticsResponse, LiveCostSchema } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { message, turn, usage as usageEvent } from '../support/context-fixtures.ts';

const PAGE: ContextEventPage = {
  v: 1,
  spendFromOffset: 0,
  file: 'file-1',
  checkpoint: 'prefix-1',
  from: 0,
  end: 4_000,
  size: 4_000,
  events: [turn(1, 'started'), message(1, 'user', 800), usageEvent(4, { messageId: 'm1' }), turn(5, 'completed')],
};

const RUNNING = 60;

async function boot(running: number, ended: number) {
  const ferrets = new FakeFerrets();
  for (let n = 0; n < running; n += 1)
    ferrets.add({ id: ferretId(`run-${String(n)}`), state: 'working', login: 'work' });
  for (let n = 0; n < ended; n += 1) ferrets.add({ id: ferretId(`end-${String(n)}`), state: 'stopped', login: 'work' });
  const reads = { transcripts: 0 };
  const conversation = {
    ...fakeConversation(),
    events: async (_ferret: string, options?: { from?: number }) => {
      reads.transcripts += 1;
      return ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] });
    },
  };
  const h = await testHost({
    plugins: [usage],
    fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
  });
  return { h, ferrets, reads };
}

type World = Awaited<ReturnType<typeof boot>>;

const insights = async (w: World, q: string, running = true): Promise<AnalyticsResponse> =>
  (
    await w.h.request('GET', '/v1/usage/insights', { query: { q, ...(running ? { running: 'true' } : {}) } })
  ).json<AnalyticsResponse>();

/** One read of the cost route, then wait until the background reader has drained what it queued. */
const costRead = async (w: World): Promise<void> => {
  let cost = LiveCostSchema.parse((await w.h.request('GET', '/v1/usage/cost')).json());
  for (let tries = 0; tries < 400 && cost.coverage.pending > 0; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    cost = LiveCostSchema.parse((await w.h.request('GET', '/v1/usage/cost')).json());
  }
};

const rowsOf = async (w: World): Promise<readonly { id: string; state?: string; tokens: number | null }[]> => {
  const answer = await w.h.request('GET', '/v1/usage/insights', { query: { q: 'tokens', running: 'true' } });
  const raw = answer.json<{ results: { id: string; state?: string; tokens: number | null }[] }>();
  return raw.results;
};

describe('GET /v1/usage/insights?running=true over the real index', () => {
  test('counts 60 running ferrets nobody asked about as not counted, reads no transcript, and the cost route then fills them in', async () => {
    // Arrange
    const w = await boot(RUNNING, 3);
    await w.h.runJob('usage-ingest');
    const before = w.reads.transcripts;

    // Act: refreshes of the page with nothing else asking.
    const cold = [await insights(w, 'sum(tokens)'), await insights(w, 'sum(tokens)')];
    const readsByPolls = w.reads.transcripts - before;
    await costRead(w);
    const series: number[] = [];
    let warm = await insights(w, 'sum(tokens)');
    series.push(warm.running?.notCounted ?? -1);
    for (let refreshes = 0; refreshes < 20 && (warm.running?.notCounted ?? 0) > 0; refreshes += 1) {
      warm = await insights(w, 'sum(tokens)');
      series.push(warm.running?.notCounted ?? -1);
    }

    // Assert
    expect(cold[0]?.running).toEqual({ running: RUNNING, counted: 0, partlyRead: 0, notCounted: RUNNING, ending: 0 });
    expect(cold[1]?.running).toEqual(cold[0]?.running);
    expect(readsByPolls).toBe(0);
    // After ONE cost read the next insights answer counts all 60: no refresh is needed beyond that one.
    expect(series).toEqual([0]);
    expect(warm.running).toEqual({ running: RUNNING, counted: RUNNING, partlyRead: 0, notCounted: 0, ending: 0 });
    expect(warm.scope.indexed).toBe(63);
    expect(warm.kind === 'aggregate' ? warm.results[0]?.sessions : undefined).toBe(63);
    await w.h.stop();
  });

  test('is the answer it always was when running is not asked for', async () => {
    const w = await boot(5, 2);
    await w.h.runJob('usage-ingest');
    await costRead(w);

    const plain = await insights(w, 'sum(tokens)', false);

    expect(plain.running).toBeUndefined();
    expect(plain.scope.indexed).toBe(2);
    expect(plain.kind === 'aggregate' ? plain.results[0]?.sessions : undefined).toBe(2);
    await w.h.stop();
  });

  test('splits running from ended by the state label', async () => {
    const w = await boot(4, 2);
    await w.h.runJob('usage-ingest');
    await costRead(w);

    const answer = await insights(w, 'sum(tokens) by (state)');

    const groups = answer.kind === 'aggregate' ? answer.results.map(r => [r.labels.state, r.sessions]) : [];
    expect(groups).toEqual([
      ['ended', 2],
      ['running', 4],
    ]);
    await w.h.stop();
  });

  test('has a ferret in exactly one row through ending, indexing and a revive', async () => {
    const w = await boot(1, 0);
    await costRead(w);
    const id = 'run-0';
    const once = async (state: string, ending: number) => {
      const rows = (await rowsOf(w)).filter(row => row.id === id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.state).toBe(state);
      expect((await insights(w, 'sum(tokens)')).running?.ending).toBe(ending);
    };

    await once('running', 0);
    // It ends: in the registry, not in the index yet.
    w.ferrets.setState(ferretId(id), 'stopped');
    await once('ended', 1);
    // The index takes it: the same one row, now the index's.
    await w.h.runJob('usage-ingest');
    await once('ended', 0);
    // A revive: running again, the index still holding the old row until its next pass.
    w.ferrets.setState(ferretId(id), 'working');
    await once('running', 0);
    await w.h.runJob('usage-ingest');
    await once('running', 0);
    await w.h.stop();
  });
});
