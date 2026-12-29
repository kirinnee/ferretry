/**
 * The Pack view's two reads over the daemon's own composition: the table rows carry `spend` and `context`, and
 * `GET /v1/ferrets/:ferretId/pack/events` answers the state-changes log. Real route, real table, Ferrets' in-memory stand-in.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';
import { fakeUsage } from '@ferretry/plugin-usage/contract/testing';
import type { Instant } from '@ferretry/std';
import { PackEventsSchema, PackTableSchema } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';

const iso = (minutesAgo: number): Instant => new Date(Date.now() - minutesAgo * 60_000).toISOString() as Instant;

function pack() {
  const ferrets = new FakeFerrets();
  const base = { harness: 'claude-code', runner: 'tmux', folder: '/work', createdAt: iso(200) } as const;
  ferrets.add({ ...base, id: ferretId('lead'), name: 'lead', role: 'lead', state: 'working', stateAt: iso(1) });
  ferrets.add({
    ...base,
    id: ferretId('tobi'),
    name: 'tobi',
    parent: ferretId('lead'),
    state: 'working',
    stateAt: iso(5),
  });
  ferrets.add({
    ...base,
    id: ferretId('odo'),
    name: 'odo',
    parent: ferretId('lead'),
    state: 'stopped',
    stateAt: iso(20),
  });
  ferrets.add({
    ...base,
    id: ferretId('ines'),
    name: 'ines',
    parent: ferretId('tobi'),
    state: 'idle',
    stateAt: iso(9),
  });
  ferrets.setTurnUsage(ferretId('tobi'), [
    { turn: 1, at: iso(30), inputTokens: 2000, outputTokens: 200, cacheReadTokens: 1500 },
    { turn: 2, at: iso(10), inputTokens: 3000, outputTokens: 300, cacheReadTokens: 2800 },
  ]);
  ferrets.setTurnUsage(ferretId('odo'), [{ turn: 1, at: iso(60), inputTokens: 500, outputTokens: 50 }]);
  ferrets.forgetTurnUsage(ferretId('ines'));
  ferrets.setIngestEvidence(ferretId('tobi'), { contextTokens: 84_000, contextWindow: 200_000 });
  ferrets.setIngestEvidence(ferretId('odo'), { contextEndPercent: 55 });
  return ferrets;
}

const reading = (inputTokens: number, usdMicros: number): SessionSpend => ({
  status: 'read',
  turns: 2,
  calls: 5,
  inputTokens,
  cachedInputTokens: Math.round(inputTokens * 0.86),
  outputTokens: 500,
  cost: { usdMicros, unpricedCalls: 0 },
});

/** Usage as the Context view's fold answers it: read, read, unreadable, and still queued. */
const usage = () => ({
  ...fakeUsage(),
  sessionSpend: async (sessions: readonly string[]) =>
    new Map<string, SessionSpend>(
      sessions.map(session => [
        session,
        session === 'tobi'
          ? reading(5_000, 1_500_000)
          : session === 'odo'
            ? reading(500, 700_000)
            : session === 'ines'
              ? { status: 'unreadable', note: 'Its transcript is gone.' }
              : { status: 'pending', note: 'Queued: Usage has not read this session yet.' },
      ]),
    ),
});

describe('the Pack view reads', () => {
  test('a row carries what Usage read for its session, and a sentence for each session it has not', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { usage: usage() } });
    try {
      const response = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(response.status).toBe(200);
      const table = PackTableSchema.parse(response.json());
      expect(table.self).toMatchObject({ name: 'lead', depth: 0, state: 'running' });
      expect(table.self?.spend).toBeUndefined();
      expect(table.self?.spendWhy).toContain('Queued');
      expect(table.rows.map(candidate => candidate.name)).not.toContain('lead');
      const row = (name: string) => table.rows.find(candidate => candidate.name === name);
      expect(row('tobi')?.spend).toMatchObject({
        inputTokens: 5000,
        outputTokens: 500,
        cachedInputTokens: 4300,
        turns: 2,
        costUsd: 1.5,
      });
      expect(row('tobi')?.context).toMatchObject({ percent: 42, basis: 'now' });
      expect(row('odo')?.spend?.costUsd).toBe(0.7);
      expect(row('odo')?.context).toMatchObject({ percent: 55, basis: 'last' });
      expect(row('ines')?.spend).toBeUndefined();
      expect(row('ines')?.spendWhy).toBe('Its transcript is gone.');
      expect(row('ines')?.contextWhy).toContain('could not be read');
    } finally {
      await h.stop();
    }
  });

  test('with Usage off every row says so, and nothing is read from a transcript', async () => {
    const ferrets = pack();
    let transcripts = 0;
    const turnUsage = ferrets.turnUsage.bind(ferrets);
    ferrets.turnUsage = async (...args) => {
      transcripts += 1;
      return await turnUsage(...args);
    };
    const h = await testHost({ plugins: [daemon], fakes: { ferrets }, uses: {} });
    try {
      const table = PackTableSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack')).json());
      expect(table.rows.every(row => row.spend === undefined && row.spendWhy?.includes('Usage is off'))).toBe(true);
      expect(transcripts).toBe(0);
    } finally {
      await h.stop();
    }
  });

  test('one ferret’s own switch is read as it stands: on until somebody switches it, then what they chose', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { usage: usage() } });
    try {
      const stands = async (ferret: string) => await h.request('GET', `/v1/ferrets/${ferret}/pack/switch`);
      expect((await stands('tobi')).json()).toEqual({ enabled: true });
      expect((await h.request('PATCH', '/v1/ferrets/tobi/pack', { body: { enabled: false } })).status).toBe(200);
      expect((await stands('tobi')).json()).toEqual({ enabled: false });
      expect((await stands('odo')).json()).toEqual({ enabled: true });
      expect((await stands('nobody')).status).toBe(404);
    } finally {
      await h.stop();
    }
  });

  test('the events route lists state changes newest first, counts the whole, and honours limit', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { usage: usage() } });
    try {
      const all = PackEventsSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack/events')).json());
      expect(all.root.name).toBe('lead');
      expect(all.events.map(event => event.text)).toEqual(
        expect.arrayContaining([
          'lead started tobi',
          'lead started odo',
          'tobi started ines',
          'odo finished',
          'ines is at its prompt',
        ]),
      );
      expect(all.total).toBe(all.events.length);
      const times = all.events.map(event => Date.parse(event.at));
      expect(times).toEqual([...times].sort((a, b) => b - a));
      const limited = await h.request('GET', '/v1/ferrets/lead/pack/events', { query: { limit: '2' } });
      const two = PackEventsSchema.parse(limited.json());
      expect(two.events).toHaveLength(2);
      expect(two.total).toBe(all.total);
    } finally {
      await h.stop();
    }
  });

  test('an unknown ferret has no pack and no events', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: {} });
    try {
      expect((await h.request('GET', '/v1/ferrets/nobody/pack/events')).status).toBe(404);
    } finally {
      await h.stop();
    }
  });
});

describe('the events read is built from the minimal facts', () => {
  test('it reads no transcript figures, and two viewers at once share one pass over the pack', async () => {
    const ferrets = pack();
    let transcripts = 0;
    let sitreps = 0;
    const turnUsage = ferrets.turnUsage.bind(ferrets);
    const sitrep = ferrets.sitrep.bind(ferrets);
    ferrets.turnUsage = async (...args) => {
      transcripts += 1;
      return await turnUsage(...args);
    };
    ferrets.sitrep = async id => {
      sitreps += 1;
      return await sitrep(id);
    };
    const h = await testHost({ plugins: [daemon], fakes: { ferrets }, uses: { usage: usage() } });
    try {
      const [one, two] = await Promise.all([
        h.request('GET', '/v1/ferrets/lead/pack/events'),
        h.request('GET', '/v1/ferrets/lead/pack/events'),
      ]);
      expect(one.status).toBe(200);
      expect(PackEventsSchema.parse(two.json()).total).toBe(PackEventsSchema.parse(one.json()).total);
      expect(transcripts).toBe(0);
      // lead + tobi + odo + ines, read once for both viewers.
      expect(sitreps).toBe(4);
    } finally {
      await h.stop();
    }
  });
});

describe('a pack of 60 live and 300 ended ferrets, two viewers', () => {
  test('each daemon call answers in milliseconds, reads no transcript, asks Usage once for the pack, and shares the read', async () => {
    const ferrets = new FakeFerrets();
    const base = { harness: 'claude-code', runner: 'tmux', folder: '/work', createdAt: iso(500) } as const;
    ferrets.add({ ...base, id: ferretId('lead'), name: 'lead', role: 'lead', state: 'working', stateAt: iso(1) });
    for (let index = 0; index < 60; index += 1)
      ferrets.add({
        ...base,
        id: ferretId(`w${index}`),
        name: `w${index}`,
        parent: ferretId('lead'),
        state: 'working',
        stateAt: iso(5),
      });
    for (let index = 0; index < 300; index += 1)
      ferrets.add({
        ...base,
        id: ferretId(`d${index}`),
        name: `d${index}`,
        parent: ferretId('lead'),
        state: 'stopped',
        stateAt: iso(30 + (index % 60)),
      });
    let transcripts = 0;
    const turnUsage = ferrets.turnUsage.bind(ferrets);
    ferrets.turnUsage = async (...args) => {
      transcripts += 1;
      return await turnUsage(...args);
    };
    const asked: number[] = [];
    const counting = usage();
    const answer = counting.sessionSpend;
    counting.sessionSpend = async sessions => {
      asked.push(sessions.length);
      return await answer(sessions);
    };
    const h = await testHost({ plugins: [daemon], fakes: { ferrets }, uses: { usage: counting } });
    try {
      const times: number[] = [];
      // One viewer is ONE request at a time: the table, then the log.
      const viewer = async () => {
        for (const route of ['/v1/ferrets/lead/pack', '/v1/ferrets/lead/pack/events']) {
          const started = performance.now();
          const response = await h.request('GET', route);
          times.push(performance.now() - started);
          expect(response.status).toBe(200);
        }
      };
      await Promise.all([viewer(), viewer()]);
      expect(times).toHaveLength(4);
      for (const ms of times) expect(ms).toBeLessThan(1_500);
      expect(transcripts).toBe(0);
      // The whole pack in one call (361 sessions), shared by the two viewers' table reads when they overlap.
      expect(asked.length).toBeGreaterThanOrEqual(1);
      expect(asked.length).toBeLessThanOrEqual(2);
      expect(asked.every(count => count === 361)).toBe(true);
    } finally {
      await h.stop();
    }
  });
});

/** The ferret a request's `x-test-ferret` header names, else the owner: the stand-in for who Gate admitted. */
const admitted = () =>
  new StandInAdmission(request => {
    const named = request.headers.get('x-test-ferret');
    return named === undefined ? ownerStanding() : ferretStanding(named as FerretId);
  });
const asFerret = (id: string) => ({ headers: { 'x-test-ferret': id } });

describe('a caller reads the spend of the members it may read, and no others', () => {
  /** Usage that records which sessions it was asked for, and holds its answer until `release` when asked to. */
  function holdingUsage() {
    const asked: string[][] = [];
    let release: () => void = () => {};
    const held = new Promise<void>(done => {
      release = done;
    });
    const base = usage();
    return {
      asked,
      release: () => release(),
      port: {
        ...base,
        sessionSpend: async (sessions: readonly string[]) => {
          asked.push([...sessions]);
          await held;
          return await base.sessionSpend(sessions);
        },
      },
    };
  }

  test('a ferret in the pack sees its own and its helpers’ spend; the owner sees all, at the same time', async () => {
    const held = holdingUsage();
    const h = await testHost({
      plugins: [daemon],
      gate: admitted(),
      fakes: { ferrets: pack() },
      uses: { usage: held.port },
    });
    try {
      // The owner asks first and is held; the helper asks while that read is still under way.
      const person = h.request('GET', '/v1/ferrets/lead/pack');
      const helper = h.request('GET', '/v1/ferrets/lead/pack', asFerret('tobi'));
      await Bun.sleep(20);
      held.release();
      const [ownerTable, helperTable] = [
        PackTableSchema.parse((await person).json()),
        PackTableSchema.parse((await helper).json()),
      ];
      const spendOf = (table: typeof ownerTable, name: string) =>
        [table.self, ...table.rows].find(row => row?.name === name);
      for (const name of ['lead', 'tobi', 'odo', 'ines'])
        expect(spendOf(ownerTable, name)?.spendHidden).toBeUndefined();
      expect(spendOf(ownerTable, 'odo')?.spend?.costUsd).toBe(0.7);
      // tobi touches itself and ines (its helper); it does not touch its lead or its sibling.
      expect(spendOf(helperTable, 'tobi')?.spend?.costUsd).toBe(1.5);
      expect(spendOf(helperTable, 'ines')?.spendWhy).toBe('Its transcript is gone.');
      for (const name of ['lead', 'odo']) {
        const row = spendOf(helperTable, name);
        expect(row?.spend).toBeUndefined();
        expect(row?.spendHidden).toBe(true);
        expect(row?.spendWhy).toBe('Not shown to this device.');
      }
      // Usage was asked for the whole pack once (the owner) and for the helper's two only: never for the two it may not read.
      const asked = held.asked.map(sessions => [...sessions].sort().join(','));
      expect(asked.sort()).toEqual(['ines,lead,odo,tobi', 'ines,tobi']);
    } finally {
      await h.stop();
    }
  });

  test('two callers with the same identity still share one read', async () => {
    const held = holdingUsage();
    const h = await testHost({
      plugins: [daemon],
      gate: admitted(),
      fakes: { ferrets: pack() },
      uses: { usage: held.port },
    });
    try {
      const first = h.request('GET', '/v1/ferrets/lead/pack');
      const second = h.request('GET', '/v1/ferrets/lead/pack');
      await Bun.sleep(20);
      held.release();
      expect((await first).status).toBe(200);
      expect((await second).status).toBe(200);
      expect(held.asked).toHaveLength(1);
    } finally {
      await h.stop();
    }
  });
});
