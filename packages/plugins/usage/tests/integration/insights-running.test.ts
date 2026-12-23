/**
 * Running ferrets in an Insights answer over the REAL Usage daemon half: rows made at question time from the cached folds, a
 * poll that reads no transcript, the cost route that fills the cache behind it, and a ferret that is never in two rows or none
 * as it ends, is indexed and is revived. Conversation is a fake whose transcript is one invented page.
 */
import { describe, expect, test } from 'bun:test';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId, T0 } from '@ferretry/core-ferrets/contract/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { err, ok } from '@ferretry/std';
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

  test('gives an app of the build before no null rate and no running count: only an answer to running=true carries them', async () => {
    // Arrange: a group of ONLY running ferrets (the day they started) and ended ones the same day in another group
    const w = await boot(5, 2);
    await w.h.runJob('usage-ingest');
    await costRead(w);

    // Act
    const plain = await insights(w, 'count by (state)', false);
    const asked = await insights(w, 'count by (state)');

    // Assert: without the parameter every rate is a number, no group names a running count and no field of running appears anywhere
    if (plain.kind !== 'aggregate') throw new Error('expected aggregate');
    expect(plain.results.map(row => row.labels.state)).toEqual(['ended']);
    for (const row of plain.results) {
      expect(Object.keys(row)).not.toContain('runningSessions');
      for (const rate of Object.values(row.rates)) expect(typeof rate).toBe('number');
    }
    expect(JSON.stringify(plain)).not.toContain('runningSessions');
    expect(JSON.stringify(plain)).not.toContain('"running"');
    // With it: the group of running ferrets has no rate (null, never 0) and says how many of its sessions run
    if (asked.kind !== 'aggregate') throw new Error('expected aggregate');
    const running = asked.results.find(row => row.labels.state === 'running');
    expect(running?.rates).toEqual({ stall: null, failure: null, completion: null });
    expect(running?.runningSessions).toBe(5);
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

describe('the lineage rule on the real route', () => {
  test('shows a ferret caller its own lineage only: its rows, and every count of the running ferrets', async () => {
    // Arrange: a lead with a helper, a stranger running, a stranger that ended and is indexed.
    const ferrets = new FakeFerrets();
    const add = (id: string, state: string, parent?: string): void => {
      ferrets.add({
        id: ferretId(id),
        state: state as never,
        login: 'work',
        ...(parent === undefined ? {} : { parent: ferretId(parent) }),
      });
    };
    add('lead', 'working');
    add('helper', 'working', 'lead');
    add('stranger', 'working');
    add('stranger-ended', 'stopped');
    const conversation = {
      ...fakeConversation(),
      events: async (_ferret: string, options?: { from?: number }) =>
        ok(options?.from === undefined || options.from === 0 ? PAGE : { ...PAGE, from: options.from, events: [] }),
    };
    const h = await testHost({
      plugins: [usage],
      gate: new StandInAdmission(request => {
        const caller = request.headers.get('x-test-caller');
        return caller === null ? ownerStanding() : ferretStanding(caller as never);
      }),
      fakes: {
        gate: new FakeGate(),
        ferrets,
        conversation,
        logins: fakeLogins([sampleLogin('work')]),
        vault: new FakeVault(),
      },
    });
    await h.runJob('usage-ingest');
    for (let tries = 0; tries < 400; tries += 1) {
      const cost = (await h.request('GET', '/v1/usage/cost')).json<{ coverage: { pending: number } }>();
      if (cost.coverage.pending === 0) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const ask = async (caller?: string): Promise<AnalyticsResponse> =>
      (
        await h.request('GET', '/v1/usage/insights', {
          query: { q: 'tokens', running: 'true' },
          ...(caller === undefined ? {} : { headers: { 'x-test-caller': caller } }),
        })
      ).json<AnalyticsResponse>();

    // Act
    const asLead = await ask('lead');
    const asOwner = await ask();

    // Assert
    const idsOf = (answer: AnalyticsResponse): string[] =>
      answer.kind === 'raw' ? answer.results.map(row => row.id).sort() : [];
    expect(idsOf(asLead)).toEqual(['helper', 'lead']);
    expect(asLead.running).toEqual({ running: 2, counted: 2, partlyRead: 0, notCounted: 0, ending: 0 });
    expect(asLead.scope).toMatchObject({ indexed: 2, matched: 2 });
    expect(idsOf(asOwner)).toEqual(['helper', 'lead', 'stranger', 'stranger-ended']);
    expect(asOwner.running).toEqual({ running: 3, counted: 3, partlyRead: 0, notCounted: 0, ending: 0 });
    await h.stop();
  });
});

describe('a running ferret whose tool reports its use', () => {
  test('has unknown turns through the real route, never the one turn a report is folded into', async () => {
    // Arrange: Conversation has no transcript bytes for it ('unsupported', as for OpenCode), so its figures come from the tool's report.
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('tool-1'), state: 'working', login: 'work' });
    ferrets.setTurnUsage(ferretId('tool-1'), [
      { turn: 1, at: T0, model: 'claude-sonnet-4-5', inputTokens: 1_000, outputTokens: 500 },
      { turn: 2, at: T0, model: 'claude-sonnet-4-5', inputTokens: 2_000, outputTokens: 700 },
    ]);
    const h = await testHost({
      plugins: [usage],
      fakes: {
        ferrets,
        conversation: {
          ...fakeConversation(),
          events: async () => err({ code: 'unsupported', message: 'the harness keeps no transcript bytes' }),
        },
        logins: fakeLogins([sampleLogin('work')]),
        vault: new FakeVault(),
      },
    });
    const w = { h, ferrets, reads: { transcripts: 0 } } as unknown as World;

    // Act
    await costRead(w);
    const row = (await insights(w, 'tokens')) as Extract<AnalyticsResponse, { kind: 'raw' }>;

    // Assert
    expect(row.results).toHaveLength(1);
    expect(row.results[0]).toMatchObject({ id: 'tool-1', state: 'running', turns: null });
    expect(row.results[0]?.tokens).toBeGreaterThan(0);
    await h.stop();
  });
});

describe('a ferret that stops while idle', () => {
  test('is taken into the index by its own stop, within the settle time, not at the 15 minute backstop', async () => {
    const w = await boot(1, 0);
    await costRead(w);
    w.ferrets.setState(ferretId('run-0'), 'stopped');
    expect((await insights(w, 'sum(tokens)')).running?.ending).toBe(1);

    // The stop is announced the way Ferrets announces it, and 30 s pass: no turn ended, no job was run by hand.
    w.h.emit(FerretsChanged, { ferret: 'run-0', generation: 2, state: 'stopped' });
    // The announcement is delivered first: the 30 s are counted from when Usage hears it.
    await w.h.settle();
    await w.h.clock.advance(30_000);
    await w.h.settle();

    const answer = await insights(w, 'sum(tokens)');
    expect(answer.running?.ending).toBe(0);
    expect(answer.index.sessions).toBe(1);
    await w.h.stop();
  });
});
