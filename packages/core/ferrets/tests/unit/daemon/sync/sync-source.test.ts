import { describe, expect, test } from 'bun:test';
import type { ApiRequest } from '@ferretry/kernel/contract';
import { ferretSyncSources } from '../../../../daemon/modules/sync-source.ts';
import { ferretSummary } from '../../../../contract/testing/index.ts';

const device = { principal: { kind: 'device' } } as unknown as ApiRequest;

describe('ferretSyncSources', () => {
  test('lists the live summaries and hides an archived stopped one from list and lookup', () => {
    const live = ferretSummary({ id: 'live' });
    const gone = ferretSummary({ id: 'gone', state: 'stopped' });
    const archived = new Set(['gone']);
    const sources = ferretSyncSources({
      list: () => [live, gone],
      summary: ferret => [live, gone].find(each => each.id === ferret),
      isArchived: ferret => archived.has(ferret),
      epoch: 1,
      defer: () => {},
    });
    expect(Object.keys(sources.fleet.snapshot('fleet:rows', 100_000)?.page as object)).toEqual(['live']);
    expect(sources.ferret.head('ferret:live')).toBeDefined();
    expect(sources.ferret.head('ferret:gone')).toBeUndefined();
    expect(sources.ferret.head('ferret:unknown')).toBeUndefined();
    expect(sources.fleet.allows('fleet:rows', device)).toBe(true);
  });
});
