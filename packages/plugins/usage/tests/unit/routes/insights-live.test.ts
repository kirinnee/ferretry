import { describe, expect, it } from 'bun:test';
import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import type { WholeSpend } from '../../../daemon/lib/analytics/spend-fold.ts';
import { insightsLive, type InsightsLiveSource } from '../../../daemon/routes/insights-live.ts';

const ferret = (id: string, state: string): FerretSummary =>
  ({
    id,
    state,
    createdAt: '2026-12-22T10:00:00.000Z',
    stateAt: '2026-12-22T11:00:00.000Z',
    harness: 'claude',
  }) as unknown as FerretSummary;

const spend: WholeSpend = { spend: { status: 'pending', note: 'queued' }, model: undefined };

function source(over: Partial<InsightsLiveSource> = {}) {
  const asked: string[][] = [];
  const parts: InsightsLiveSource = {
    ferrets: async () => [ferret('a', 'working'), ferret('b', 'stopped'), ferret('c', 'working')],
    peek: async ids => {
      asked.push([...ids]);
      return new Map(ids.map(id => [id, spend]));
    },
    catalog: async () => [],
    candidateFrom: summary => ({
      id: summary.id,
      createdAt: summary.createdAt,
      finishedAt: summary.state === 'stopped' ? summary.stateAt : null,
      status: summary.state === 'stopped' ? 'completed' : 'running',
    }),
    ...over,
  };
  return { parts, asked };
}

describe('the running ferrets of one answer', () => {
  it('are the registry’s ferrets the caller may read, running or ended, and the cache is asked about the running ones only', async () => {
    const { parts, asked } = source();
    const live = await insightsLive(parts, id => id !== 'c');

    expect(live.ferrets.map(entry => [entry.candidate.id, entry.running])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect(asked).toEqual([['a']]);
    expect([...live.spend.keys()]).toEqual(['a']);
  });

  it('asks the cache nothing when nothing is running', async () => {
    const { parts, asked } = source({ ferrets: async () => [ferret('b', 'stopped')] });
    const live = await insightsLive(parts, () => true);

    expect(asked).toEqual([]);
    expect(live.spend.size).toBe(0);
  });

  it('carries on with no price list when it cannot be read, rather than failing the answer', async () => {
    const { parts } = source({
      catalog: async () => {
        throw new Error('no catalog');
      },
    });

    expect((await insightsLive(parts, () => true)).catalog).toEqual([]);
  });
});
