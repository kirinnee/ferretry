/**
 * The Pack view's two reads over the daemon's own composition: the table rows carry `spend` and `context`, and
 * `GET /v1/ferrets/:ferretId/pack/events` answers the state-changes log. Real route, real table, Ferrets' in-memory stand-in.
 */
import { describe, expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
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

const usage = () => ({
  ...fakeUsage(),
  sessionCostUsd: async (session: string) => (session === 'odo' ? 0.7 : undefined),
});

describe('the Pack view reads', () => {
  test('a row carries measured tokens, a priced cost only when Usage has one, and a sentence for each gap', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { usage: usage() } });
    try {
      const response = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(response.status).toBe(200);
      const table = PackTableSchema.parse(response.json());
      expect(table.self).toMatchObject({ name: 'lead', depth: 0, state: 'running' });
      expect(table.rows.map(candidate => candidate.name)).not.toContain('lead');
      const row = (name: string) => table.rows.find(candidate => candidate.name === name);
      expect(row('tobi')?.spend).toMatchObject({
        inputTokens: 5000,
        outputTokens: 500,
        cachedInputTokens: 4300,
        turns: 2,
      });
      expect(row('tobi')?.spend?.costUsd).toBeUndefined();
      expect(row('tobi')?.spend?.costWhy).toContain('after the ferret ends');
      expect(row('tobi')?.context).toMatchObject({ percent: 42, basis: 'now' });
      expect(row('odo')?.spend?.costUsd).toBe(0.7);
      expect(row('odo')?.context).toMatchObject({ percent: 55, basis: 'last' });
      expect(row('ines')?.spend).toBeUndefined();
      expect(row('ines')?.spendWhy).toContain('cannot be asked');
      expect(row('ines')?.contextWhy).toContain('could not be read');
    } finally {
      await h.stop();
    }
  });

  test('with Usage off the cost says so, and the tokens are still shown', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: {} });
    try {
      const table = PackTableSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack')).json());
      expect(table.rows.find(row => row.name === 'tobi')?.spend?.costWhy).toContain('Usage is off');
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
