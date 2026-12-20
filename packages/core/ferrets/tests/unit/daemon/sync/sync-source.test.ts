import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SessionPrincipal } from '@ferretry/kernel/contract';
import { ferretSyncSources, fleetAudience } from '../../../../daemon/modules/sync-source.ts';
import { ferretSummary } from '../../../../contract/testing/index.ts';

const principal = (kind: SessionPrincipal['kind']) => ({ kind }) as unknown as SessionPrincipal;
const local = { kind: 'local', privileged: false } as ApiRequest['arrival'];
const request = (over: Partial<ApiRequest>): ApiRequest => ({ arrival: local, ...over }) as ApiRequest;

describe('fleetAudience', () => {
  test('a paired device and the host may follow; a member, a link, a door and a delegated arrival may not', () => {
    expect(fleetAudience(request({ principal: principal('device'), arrival: { kind: 'carried' } as never }))).toBe(
      true,
    );
    expect(fleetAudience(request({}))).toBe(true);
    expect(fleetAudience(request({ principal: principal('member') }))).toBe(false);
    expect(fleetAudience(request({ principal: principal('link') }))).toBe(false);
    expect(fleetAudience(request({ arrival: { kind: 'door', door: 'tunnel' } as never }))).toBe(false);
    expect(fleetAudience(request({ arrival: { kind: 'delegated', by: 'connector', grant: 'g' } as never }))).toBe(
      false,
    );
  });
});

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
    expect(sources.fleet.allows('fleet:rows', request({}))).toBe(true);
  });
});
