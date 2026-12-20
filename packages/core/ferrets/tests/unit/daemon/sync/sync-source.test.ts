import { describe, expect, test } from 'bun:test';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { ferretSyncObjects, ferretSyncSources } from '../../../../daemon/modules/sync-source.ts';
import { ferretSummary } from '../../../../contract/testing/index.ts';

const device = { principal: { kind: 'device' } } as unknown as ApiRequest;

describe('ferretSyncSources', () => {
  const live = ferretSummary({ id: 'live' });
  const gone = ferretSummary({ id: 'gone', state: 'stopped' });
  const timers: (() => void)[] = [];
  const delays: number[] = [];
  const sources = ferretSyncSources({
    registry: { list: () => [live, gone], summary: ferret => [live, gone].find(each => each.id === ferret) },
    isArchived: ferret => ferret === 'gone',
    clock: {
      nowMs: () => 41,
      after: (delay, run) => {
        delays.push(delay);
        timers.push(run);
        return () => undefined;
      },
    },
  });

  test('lists the live summaries and hides an archived stopped one from list and lookup', () => {
    expect(Object.keys(sources.fleet.snapshot('fleet:rows', 100_000)?.page as object)).toEqual(['live']);
    expect(sources.ferret.head('ferret:live')).toBeDefined();
    expect(sources.ferret.head('ferret:gone')).toBeUndefined();
    expect(sources.ferret.head('ferret:unknown')).toBeUndefined();
    expect(sources.fleet.allows('fleet:rows', device)).toBe(true);
  });

  test("the epoch is the clock's reading, and a change is told on its timer", () => {
    expect(sources.fleet.head('fleet:rows')?.epoch).toBe(41);
    sources.changed('live');
    expect(delays).toEqual([25]);
    for (const run of timers.splice(0)) run();
  });

  test('contributes the fleet before the single ferret', () => {
    expect(ferretSyncObjects(sources)().map(entry => [entry.id, entry.order, entry.item.kind])).toEqual([
      ['fleet', 0, 'fleet'],
      ['ferret', 1, 'ferret'],
    ]);
  });
});
